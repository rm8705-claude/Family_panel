"""Home Assistant REST client.

The panel never talks to vendor APIs; HA is the universal adapter. Runs
against HA_BASE_URL + long-lived token, or — when shipped as an HA add-on —
the supervisor internal API (SUPERVISOR_TOKEN present).

State polling caches into the settings table so /api/ha/tiles can keep
serving the last-known state (greyed out) while HA is unreachable.
"""
import hashlib
import logging
import os
import re
import threading
import time
from datetime import datetime
from urllib.parse import quote

import requests

import db

log = logging.getLogger("family-panel.ha")

TIMEOUT = 10


class NotConfigured(Exception):
    pass


def _api_base() -> tuple[str, str]:
    sup = os.environ.get("SUPERVISOR_TOKEN")
    if sup:
        return "http://supervisor/core/api", sup
    base = os.environ.get("HA_BASE_URL", "").rstrip("/")
    token = os.environ.get("HA_TOKEN", "")
    if not base or not token:
        raise NotConfigured("HA_BASE_URL/HA_TOKEN not set")
    return base + "/api", token


def _headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


SOLAR_KEYS = ("pv_power", "load_power", "grid_power", "battery_power", "battery_level")


def solar_entities(tile: dict) -> dict:
    """The solar tile's several sensors, from either shape it can be written in.

    Hand-written config.yaml (the non-add-on path) nests them under `entities`.
    The add-on's Configuration tab writes them flat on the tile instead, because
    the Supervisor makes any nested schema object mandatory — nesting there
    would force every unrelated tile to carry an empty `entities: {}`.
    """
    nested = tile.get("entities")
    if isinstance(nested, dict) and nested:
        return nested
    return {k: tile[k] for k in SOLAR_KEYS if tile.get(k)}


def wanted_entities(tiles: list[dict]) -> set[str]:
    """Every entity any tile needs. Most tiles have one `entity`; the solar
    tile maps several sensors through `entities`/flat solar keys."""
    out = set()
    for t in tiles:
        if t.get("entity"):
            out.add(t["entity"])
        if t.get("type") == "bin_day" and t.get("entity"):
            out.add(bin_recycle_entity(t))
        for v in solar_entities(t).values():
            if v:
                out.add(v)
    return out


# Re-pairing a webOS television in Home Assistant does not replace its old
# entity, it adds a new one beside it. The house is then left with two or
# three media_players for one set, identical in name, and only the live one
# carries source_list. A tile pointed at one of the dead ones works for
# on/off (HA still routes the command to the TV) but reports no apps — so
# the app picker had nothing to show and no way to say why.
#
# Making somebody find the right entity by hand and edit it into the add-on
# config is a fix that only works if they can tell the entities apart, which
# is the exact thing that isn't possible from the names. So the panel does
# it: at every poll it looks for a sibling of each TV tile's entity that DOES
# carry apps, and lends the tile that list. Siblings are the entities whose
# id is the same once Home Assistant's uniquifying "_2"/"_3" suffix is off.
_TV_SUFFIX = re.compile(r"_\d+$")


def _tv_base(entity_id: str) -> str:
    """A TV entity id with HA's duplicate-suffix stripped, for matching
    siblings: media_player.lg_tv_2 and media_player.lg_tv share a base."""
    return _TV_SUFFIX.sub("", entity_id)


SELECT_SOURCE = 2048             # MediaPlayerEntityFeature.SELECT_SOURCE
TURN_ON = 128                    # MediaPlayerEntityFeature.TURN_ON


def _feats(attrs: dict) -> int:
    try:
        return int(attrs.get("supported_features") or 0)
    except (TypeError, ValueError):
        return 0


def _tv_apps_map(tv_entities: set[str], all_states: list[dict],
                 previous: dict | None = None) -> dict:
    """For each TV tile, which entity to aim its apps and its power at.

    Returns {tile_entity: {"apps_entity", "source_list", "on_entity",
    "remembered"}}.

    source_list is the best app list the panel can find for that tile, and
    apps_entity says where it came from: None when the tile's own entity
    reports it, otherwise the entity select_source has to be aimed at (the
    loan described above — the tile's own would take the call and do nothing,
    being the dead one).

    A television only reports its apps while it is switched on and talking:
    webOS builds source_list from a live connection, so the moment the set
    goes off the list goes with it. Walking up to a dark panel and being
    shown nothing to watch is the state the picker is MOST needed in, so the
    last list a tile had is remembered (that is `previous`, the map the last
    poll stored) and handed back flagged `remembered` until the set is up and
    reporting for itself again.

    on_entity is separate because the two capabilities do not travel together.
    A webOS set only gains TURN_ON when Home Assistant has a way to wake it —
    Wake-on-LAN — so an entity can report every app it has and still refuse to
    be switched on, and asking anyway is a 500 from Home Assistant rather than
    a polite refusal. So: the entity that actually declares TURN_ON, which may
    be the tile's own, a sibling, the one television in the house that does,
    or none of them.
    """
    by_id, apps, can_on, tvish = {}, {}, set(), set()
    for s in all_states:
        eid = s.get("entity_id", "")
        if not eid.startswith("media_player."):
            continue
        attrs = s.get("attributes") or {}
        by_id[eid] = attrs
        if attrs.get("source_list"):
            apps[eid] = attrs["source_list"]
        if _feats(attrs) & TURN_ON:
            can_on.add(eid)
        # device_class "tv" is how Home Assistant's television integrations
        # (webOS, Android TV, Samsung) mark themselves, and no speaker sets
        # it — so this is the set of entities that are a TV rather than a
        # Sonos with favourites in its source_list.
        if attrs.get("device_class") == "tv":
            tvish.add(eid)

    # The one television in the house that reports its apps, if there is
    # exactly one. Sibling matching (below) only finds the duplicates Home
    # Assistant leaves behind when a set is RE-paired — it shares the tile's
    # entity id. A set added fresh under a different id (media_player.lg_c4
    # beside a tile pointed at media_player.living_room_tv) is invisible to
    # it, and that is the other half of "the Apps button comes up empty".
    # One unambiguous candidate is safe to lend from; two would be a guess,
    # so with two the panel says nothing rather than aiming at the wrong set.
    lone = [e for e in sorted(tvish) if apps.get(e)]
    lone_tv = lone[0] if len(lone) == 1 else None

    out = {}
    for eid in tv_entities:
        own = by_id.get(eid) or {}
        entry = {"apps_entity": None, "source_list": [], "on_entity": None,
                 "remembered": False}

        if own.get("source_list"):
            entry["source_list"] = own["source_list"]
        else:
            base = _tv_base(eid)
            # Most apps wins, so a sibling with a stub list never beats the
            # real one; the id is the tiebreak purely so the choice is stable
            # between polls rather than flickering between two equal ones.
            best = sorted(((k, v) for k, v in apps.items() if _tv_base(k) == base),
                          key=lambda kv: (-len(kv[1]), kv[0]))
            if best:
                entry["apps_entity"], entry["source_list"] = best[0][0], best[0][1]
            elif lone_tv and lone_tv != eid:
                entry["apps_entity"], entry["source_list"] = lone_tv, apps[lone_tv]

        # Nothing live anywhere: the set is off, so show what it had last time.
        if not entry["source_list"]:
            was = (previous or {}).get(eid) or {}
            if was.get("source_list"):
                entry["source_list"] = was["source_list"]
                entry["apps_entity"] = was.get("apps_entity")
                entry["remembered"] = True

        if eid in can_on:
            entry["on_entity"] = eid
        else:
            base = _tv_base(eid)
            sibs = sorted(k for k in can_on if _tv_base(k) == base)
            # Same reasoning as the app list: the entity that can wake the set
            # is not always the one the tile names, and on a house with one
            # television there is no ambiguity about which set that is.
            entry["on_entity"] = (sibs[0] if sibs else
                                  (lone_tv if lone_tv in can_on else None))

        out[eid] = entry
    return out


def refresh(tiles: list[dict]) -> None:
    """Poll /api/states once and cache the configured entities' states."""
    if not tiles:
        raise NotConfigured("no tiles configured")
    base, token = _api_base()
    wanted = wanted_entities(tiles)
    r = requests.get(f"{base}/states", headers=_headers(token), timeout=TIMEOUT)
    r.raise_for_status()
    payload = r.json()
    states = {s["entity_id"]: {"state": s.get("state"),
                               "attributes": s.get("attributes", {})}
              for s in payload if s.get("entity_id") in wanted}
    db.set_json_setting("ha:states", {"at": db.utc_now_iso(), "states": states})
    # The whole payload is already here, so the sibling scan is free; doing it
    # at poll time keeps tile_shape() a pure read.
    tvs = {t["entity"] for t in tiles if t.get("type") == "tv" and t.get("entity")}
    # The previous map is the tile's memory of its apps, for the polls where
    # the set is off and reports none — see _tv_apps_map.
    was = db.get_json_setting("ha:tv_apps") or {}
    db.set_json_setting("ha:tv_apps", _tv_apps_map(tvs, payload, was) if tvs else {})


def _bin_day_fields(attrs: dict) -> dict:
    """The mark1foley Brisbane Bin Day integration's attrs, reduced to what
    the panel actually shows: which bin colours go out, the day name, and
    a rounded time — never the raw ISO timestamp+offset or the due_in hour
    count, which read as noise on a wall panel.

    General waste is always red-lidded in Brisbane and always goes out on
    collection day; `extra_bin` says which other bin (yellow recycling or
    green garden waste) also goes out that week, as "Yellow/Recycle" or
    "Green/Garden" — only the colour word is worth keeping.
    """
    extra = str(attrs.get("extra_bin") or "").split("/")[0].strip()
    bins = ["Red"] + ([extra] if extra else [])

    approx_time = None
    raw_date = str(attrs.get("next_collection_date") or "")
    if "T" in raw_date or " " in raw_date:   # has a time component, not just a date
        try:
            approx_time = datetime.fromisoformat(raw_date).strftime("%-I%p").lower()
        except ValueError:
            pass

    return {"bins": bins, "day": attrs.get("collection_day"), "approx_time": approx_time}


def bin_recycle_entity(tile: dict) -> str:
    """The recycle-week twin of a bin_day tile's sensor. The mark1foley
    integration makes it with the same name plus " (Recycle)", so by default
    its entity id is the tile's entity + "_recycle"; `recycle_entity` in the
    tile config overrides that if it was renamed."""
    return tile.get("recycle_entity") or f"{tile['entity']}_recycle"


def _collection_at(cached: dict | None):
    raw = ((cached or {}).get("attributes") or {}).get("next_collection_date")
    try:
        return datetime.fromisoformat(str(raw)) if raw else None
    except ValueError:
        return None


def bin_day_shape(tile: dict, states: dict) -> dict:
    """The bin_day tile from BOTH of the integration's sensors.

    The mark1foley Brisbane Bin Day integration does not have one sensor
    that says which bin goes out next. It has two: the main sensor always
    describes the next red + GREEN collection (extra_bin is fixed at
    Green/Garden, and on a recycle week its date is pushed a week on), and
    the "(Recycle)" sensor always describes the next red + YELLOW one.
    Reading only the main sensor showed green every week — wrong on every
    recycle week. The next collection is whichever of the two comes first.
    """
    general = states.get(tile["entity"])
    recycle = states.get(bin_recycle_entity(tile))
    g_at, r_at = _collection_at(general), _collection_at(recycle)
    if recycle and r_at and (not g_at or r_at < g_at):
        return tile_shape(tile, recycle)
    return tile_shape(tile, general)


def tile_shape(tile: dict, cached: dict | None) -> dict:
    """One tile's JSON per the API contract; attrs vary by tile type."""
    ttype = tile.get("type", "sensor")
    out = {
        "entity": tile["entity"],
        "label": tile.get("label", tile["entity"]),
        "type": ttype,
        "allow_action": bool(tile.get("allow_action")),
        "state": None,
        "attrs": {},
    }
    if not cached:
        return out
    state = cached.get("state")
    attrs = cached.get("attributes", {})
    out["state"] = state
    if ttype == "sensor":
        out["attrs"] = {"value": state,
                        "unit": attrs.get("unit_of_measurement", "")}
    elif ttype == "climate":
        out["attrs"] = {"current_temp": attrs.get("current_temperature"),
                        "setpoint": attrs.get("temperature"),
                        "hvac_mode": state,
                        # Sensibo: low / medium / high / auto / quiet / strong,
                        # whichever the unit supports — the sheet's fan row
                        "fan_mode": attrs.get("fan_mode"),
                        "fan_modes": attrs.get("fan_modes") or []}
    elif ttype == "media":
        out["attrs"] = {"title": attrs.get("media_title"),
                        "artist": attrs.get("media_artist"),
                        "volume": attrs.get("volume_level"),
                        "playing": state == "playing",
                        # Sonos favourites (radio, saved playlists) surface as
                        # the entity's source_list — the panel's "play something"
                        "source_list": attrs.get("source_list") or [],
                        "source": attrs.get("source"),
                        "shuffle": bool(attrs.get("shuffle")),
                        # Which other configured speakers are currently synced
                        # with this one, for the "play here too" / "play
                        # separately" grouping controls. HA lists every member
                        # of the group here, this entity included — solo just
                        # means the list is [itself] or empty depending on the
                        # integration.
                        "group_members": attrs.get("group_members") or [],
                        # Point at our own proxy, not HA's path — see media_art.
                        # The cache key rides along so the browser refetches
                        # when the track changes and caches within a track.
                        "entity_picture": (
                            f"/api/ha/art/{tile['entity']}"
                            f"?v={hashlib.sha1(attrs['entity_picture'].encode()).hexdigest()[:12]}"
                            if attrs.get("entity_picture") else None)}
    elif ttype == "tv":
        # A media_player, but deliberately NOT type "media": that one collapses
        # every speaker into the one grouped Sonos tile, and a television has
        # no business in there. The panel is still not a remote — no playback,
        # no volume slider, no channel list — but on/off, what's on, mute, and
        # jumping straight to an app are all things a wall panel earns its
        # keep on. "off" and "standby" are both off; anything the TV is
        # unreachable for (unavailable/unknown/None) is off too, since a set
        # the network can't see is not one anybody is watching.
        sources = attrs.get("source_list") or []
        # Where the apps come from, when this entity has none of its own —
        # a sibling, the one other television in the house, or the list this
        # tile had last time it was on. apps_entity is what select_source has
        # to be sent to; the panel resolves it again at launch time (see
        # tv_launch) so the tile never has to carry the routing.
        helper = (db.get_json_setting("ha:tv_apps") or {}).get(tile["entity"]) or {}
        apps_entity = None
        remembered = False
        if not sources and helper.get("source_list"):
            sources = helper["source_list"]
            apps_entity = helper.get("apps_entity")
            remembered = bool(helper.get("remembered"))
        # Whether anything at all can switch this set on — its own entity, a
        # sibling, or a magic packet. The tile keeps its Turn on key either
        # way (finding the remote is the whole point of it) but the panel can
        # say what is missing instead of relaying a 500.
        out["attrs"] = {"on": state not in ("off", "standby", "unavailable",
                                            "unknown", None),
                        "source": attrs.get("source"),
                        "source_list": sources,
                        "apps_entity": apps_entity,
                        # True when the list is the one the set reported last
                        # time it was on rather than one it is reporting now —
                        # the picker says so, since an app that has since been
                        # uninstalled would otherwise just fail silently.
                        "apps_remembered": remembered,
                        "can_turn_on": bool(helper.get("on_entity")
                                            or tile.get("tv_mac")),
                        "muted": bool(attrs.get("is_volume_muted"))}
    elif ttype == "fan":
        out["attrs"] = {"percentage": attrs.get("percentage"),
                        "oscillating": attrs.get("oscillating"),
                        "preset_mode": attrs.get("preset_mode"),
                        "on": state == "on"}
    elif ttype == "camera_snapshot":
        # A tile may name its own URLs to bypass Home Assistant for the
        # pictures. Worth doing for RTSP cameras: HA's Generic Camera has no
        # real MJPEG to hand out, so its "stream" is single frames grabbed by
        # ffmpeg and concatenated at the integration's frame rate — a
        # slideshow, not live video. A restreamer (go2rtc) pulls the RTSP
        # once and serves genuine MJPEG, and the browser can read that
        # straight off the LAN:
        #   stream_url:   http://<ha>:1984/api/stream.mjpeg?src=<name>
        #   snapshot_url: http://<ha>:1984/api/frame.jpeg?src=<name>
        # Both optional and independent; whatever is missing falls back to
        # proxying through HA, which is what every tile did before.
        out["attrs"] = {
            "snapshot_url": tile.get("snapshot_url") or f"/api/ha/camera/{tile['entity']}",
            "stream_url": tile.get("stream_url") or "",
        }
    elif ttype == "presence":
        out["attrs"] = {"home": state == "home"}
    elif ttype == "bin_day":
        # entity is a binary_sensor that's "on" inside the alert-hours window
        # before collection (e.g. the mark1foley Brisbane Bin Day integration).
        out["attrs"] = {"due": state == "on", **_bin_day_fields(attrs)}
    # cover / switch carry everything in state
    return out


# entity domain -> allowed action -> (service domain, service, payload builder)
ACTIONS = {
    "cover": {
        "open": ("cover", "open_cover", lambda v: {}),
        "close": ("cover", "close_cover", lambda v: {}),
        "stop": ("cover", "stop_cover", lambda v: {}),
    },
    "climate": {
        "set_temperature": ("climate", "set_temperature",
                            lambda v: {"temperature": float(v)}),
        "turn_on": ("climate", "turn_on", lambda v: {}),
        "turn_off": ("climate", "turn_off", lambda v: {}),
        # v = one of the entity's own fan_modes
        "set_fan_mode": ("climate", "set_fan_mode",
                         lambda v: {"fan_mode": str(v)}),
    },
    "switch": {
        "turn_on": ("switch", "turn_on", lambda v: {}),
        "turn_off": ("switch", "turn_off", lambda v: {}),
    },
    "media_player": {
        "play": ("media_player", "media_play", lambda v: {}),
        "pause": ("media_player", "media_pause", lambda v: {}),
        "next": ("media_player", "media_next_track", lambda v: {}),
        "previous": ("media_player", "media_previous_track", lambda v: {}),
        "volume_set": ("media_player", "volume_set",
                       lambda v: {"volume_level": max(0.0, min(1.0, float(v)))}),
        # v = a name from the tile's source_list (a Sonos favourite)
        "select_source": ("media_player", "select_source",
                          lambda v: {"source": str(v)}),
        # "join" is called ON the speaker whose audio should spread — HA's
        # own semantics, not the speaker being added — with v = the entity
        # being brought into its group, or a list of them ("Everywhere" adds
        # every other room in one call). "unjoin" is called on the speaker
        # leaving and takes no value.
        "join": ("media_player", "join", lambda v: {"group_members": join_members(v)}),
        "unjoin": ("media_player", "unjoin", lambda v: {}),
        # tv tiles. turn_on only reaches a set that is listening while "off":
        # on webOS that means Wake-on-LAN turned on at the TV, otherwise HA
        # can turn it off and then never get it back.
        "turn_on": ("media_player", "turn_on", lambda v: {}),
        "turn_off": ("media_player", "turn_off", lambda v: {}),
        # Two named actions rather than one boolean, same as turn_on/turn_off
        # above — the button already knows which way it wants to go, so there
        # is nothing to parse out of a value.
        # Sonos play mode. A favourite playlist otherwise starts at track 1
        # in saved order every time, which is why it "always plays the same
        # stuff" — see play_shuffled for the one-tap version.
        "shuffle_on": ("media_player", "shuffle_set", lambda v: {"shuffle": True}),
        "shuffle_off": ("media_player", "shuffle_set", lambda v: {"shuffle": False}),
        "mute": ("media_player", "volume_mute", lambda v: {"is_volume_muted": True}),
        "unmute": ("media_player", "volume_mute", lambda v: {"is_volume_muted": False}),
    },
    "fan": {
        "turn_on": ("fan", "turn_on", lambda v: {}),
        "turn_off": ("fan", "turn_off", lambda v: {}),
        "set_percentage": ("fan", "set_percentage",
                           lambda v: {"percentage": max(0, min(100, int(v)))}),
        "oscillate_on": ("fan", "oscillate", lambda v: {"oscillating": True}),
        "oscillate_off": ("fan", "oscillate", lambda v: {"oscillating": False}),
    },
}


def join_members(value) -> list[str]:
    """The rooms a join brings in: one entity id, or a list of them."""
    members = value if isinstance(value, list) else [value]
    return [str(m) for m in members if m]


def call_action(entity: str, action: str, value=None) -> None:
    domain = entity.split(".", 1)[0]
    table = ACTIONS.get(domain, {})
    if action not in table:
        raise ValueError(f"Action '{action}' not allowed for {domain}")
    service_domain, service, payload = table[action]
    base, token = _api_base()
    body = {"entity_id": entity, **payload(value)}
    r = requests.post(f"{base}/services/{service_domain}/{service}",
                      headers=_headers(token), json=body, timeout=TIMEOUT)
    r.raise_for_status()


def notify(services, title: str, message: str, url: str | None = None, tag: str | None = None) -> list[str]:
    """Push a notification through the Home Assistant phone app: each
    `notify.mobile_app_*` service named (a list, or one comma-separated
    string). Time-sensitive on iPhone so it breaks through Focus; a tag so a
    newer one replaces the last; tapping it opens `url`. Returns the
    services that took it."""
    if isinstance(services, str):
        services = [x.strip() for x in services.split(",")]
    base, token = _api_base()
    # iPhone: time-sensitive breaks through Focus. Android: high priority
    # and ttl 0 so Doze doesn't hold it back, on its own channel ("Car")
    # whose sound can be set in the phone's notification settings.
    data = {"push": {"interruption-level": "time-sensitive"},
            "priority": "high", "ttl": 0}
    if tag:
        data["channel"] = tag.capitalize()
    if url:
        data.update(url=url, clickAction=url)
    if tag:
        data["tag"] = tag
    sent = []
    for svc in services or []:
        svc = str(svc).strip()
        if not svc:
            continue
        name = svc.split(".", 1)[1] if svc.startswith("notify.") else svc
        if not re.fullmatch(r"[a-z0-9_]+", name):
            raise ValueError(f"not a notify service: {svc}")
        r = requests.post(f"{base}/services/notify/{name}", headers=_headers(token),
                          json={"title": title, "message": message, "data": data}, timeout=TIMEOUT)
        r.raise_for_status()
        sent.append("notify." + name)
    return sent


def play_shuffled(entity: str, source: str) -> None:
    """Start a Sonos favourite playlist shuffled, from a random track.

    select_source alone loads the playlist and plays track 1 in saved order,
    every time. Turning shuffle on reorders the rest of the queue but leaves
    track 1 playing, so one skip lands somewhere random. The speaker needs a
    moment to load the new queue before it will take either, so that part
    runs in a thread and the tap returns as soon as the favourite is asked
    for. Radio stations can't shuffle or skip; failures there are ignored.
    """
    call_action(entity, "select_source", source)

    def settle():
        time.sleep(2.5)
        for action in ("shuffle_on", "next"):
            try:
                call_action(entity, action)
            except Exception as e:                      # noqa: BLE001
                log.info("play_shuffled %s on %s: %s", action, entity, e)
                return
            time.sleep(0.5)

    threading.Thread(target=settle, daemon=True).start()


# ------------------------------------------------------------ sonos extras
# Flat, optional options (the Supervisor treats a nested schema block as
# mandatory), with the defaults here so an install that never saved them
# still gets them. sonos_night_cap: 0 turns the night limit off; an empty
# sonos_tts turns announcements off.
SONOS_DEFAULTS = {
    "sonos_night_cap": 30,
    "sonos_night_from": "20:00",
    "sonos_night_to": "07:00",
    "sonos_tts": "tts.google_translate_en_com",
    "sonos_announce_volume": 40,
}
_HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def _opt(config: dict, key: str):
    v = config.get(key)
    return SONOS_DEFAULTS[key] if v is None else v


def _minutes(hhmm: str, fallback: str) -> int:
    m = _HHMM.match(str(hhmm or "").strip()) or _HHMM.match(fallback)
    return int(m.group(1)) * 60 + int(m.group(2))


def night_cap(config: dict, now: datetime | None = None) -> float | None:
    """The Sonos volume limit (0-1) if the night window is on right now."""
    try:
        cap = int(_opt(config, "sonos_night_cap"))
    except (TypeError, ValueError):
        cap = SONOS_DEFAULTS["sonos_night_cap"]
    if cap <= 0 or cap >= 100:
        return None
    start = _minutes(_opt(config, "sonos_night_from"), SONOS_DEFAULTS["sonos_night_from"])
    end = _minutes(_opt(config, "sonos_night_to"), SONOS_DEFAULTS["sonos_night_to"])
    now = now or datetime.now(db.LOCAL_TZ)
    t = now.hour * 60 + now.minute
    # 20:00 -> 07:00 runs over midnight; 13:00 -> 15:00 (a nap) doesn't.
    inside = (start <= t < end) if start < end else (t >= start or t < end)
    return cap / 100 if inside else None


def sonos_info(config: dict) -> dict:
    """What the panel needs to know about the night limit and announcements."""
    cap = night_cap(config)
    return {
        "night_cap": cap,
        "night_until": _opt(config, "sonos_night_to") if cap is not None else None,
        "announce": bool(str(_opt(config, "sonos_tts") or "").strip()),
    }


def announce(config: dict, entities: list[str], message: str) -> None:
    """Say `message` on the speakers over whatever is playing. Sonos lowers
    the music for it and puts it back afterwards (announce: true)."""
    tts = str(_opt(config, "sonos_tts") or "").strip()
    if not tts:
        raise ValueError("Announcements are turned off (sonos_tts is empty)")
    try:
        vol = int(_opt(config, "sonos_announce_volume"))
    except (TypeError, ValueError):
        vol = SONOS_DEFAULTS["sonos_announce_volume"]
    vol = max(1, min(100, vol)) / 100
    cap = night_cap(config)
    if cap is not None:
        vol = min(vol, cap)
    base, token = _api_base()
    body = {
        "entity_id": entities,
        "media_content_id": f"media-source://tts/{tts}?message={quote(message)}",
        "media_content_type": "music",
        "announce": True,
        "extra": {"volume": vol},
    }
    r = requests.post(f"{base}/services/media_player/play_media",
                      headers=_headers(token), json=body, timeout=TIMEOUT)
    r.raise_for_status()


# /api/ha/tiles serves the poll cache, which is up to 15 s old. The panel
# re-reads it just after a tap, so without this it got the state from before
# the tap and the volume bar dropped back, then jumped up again on the next
# poll; a Play-together switch flipped itself back off the same way. Sonos
# takes a second or two to report a change, hence two reads. A burst of taps
# (four clicks of +) restarts the clock rather than stacking up reads.
_after_lock = threading.Lock()
_after_timers: list[threading.Timer] = []
AFTER_ACTION_DELAYS = (1.0, 3.0)


def refresh_after_action(tiles: list[dict]) -> None:
    def run():
        try:
            refresh(tiles)
        except Exception as e:
            log.debug("post-action refresh failed: %s", e)

    with _after_lock:
        for t in _after_timers:
            t.cancel()
        _after_timers.clear()
        for delay in AFTER_ACTION_DELAYS:
            t = threading.Timer(delay, run)
            t.daemon = True
            t.start()
            _after_timers.append(t)


def tv_turn_on(tile: dict) -> None:
    """Switch a television on by whatever route the house actually has.

    media_player.turn_on is not a thing every TV entity can do. A webOS set
    is only switchable on over the network if something can wake it, so the
    LG integration declares TURN_ON solely when Wake-on-LAN is set up for it;
    without that the entity offers turn_off and not its opposite, and calling
    it anyway returns a 500 from Home Assistant with no hint as to why. The
    tile still has to carry a Turn on key — not being able to find the remote
    is the entire reason it exists — so the panel finds a route instead:

      1. the tile's own entity, if it declares TURN_ON;
      2. a sibling of it that does, since a re-paired set leaves entities
         behind and they do not all carry the same capabilities;
      3. the magic packet itself, if the tile config names the set's MAC —
         which is what the integration would be doing in case 1 anyway.

    Nothing left means the set genuinely cannot be woken over the network,
    and that is worth saying plainly rather than relaying a 500.
    """
    entity = tile.get("entity")
    helper = (db.get_json_setting("ha:tv_apps") or {}).get(entity) or {}
    on_entity = helper.get("on_entity")
    if on_entity:
        call_action(on_entity, "turn_on")
        return

    mac = str(tile.get("tv_mac") or "").strip()
    if mac:
        base, token = _api_base()
        r = requests.post(f"{base}/services/wake_on_lan/send_magic_packet",
                          headers=_headers(token), json={"mac": mac},
                          timeout=TIMEOUT)
        if r.status_code == 400:
            # The service only exists once the Wake on LAN integration is
            # added, and a missing service is a 400 that says nothing useful.
            raise ValueError(
                "Add the 'Wake on LAN' integration in Home Assistant "
                "(Settings > Devices & Services > Add Integration) — the "
                "panel has the TV's MAC but nothing to send the packet with.")
        r.raise_for_status()
        return

    raise ValueError(
        f"{entity} can't be switched on from Home Assistant — it only offers "
        "turn off. Put the TV's MAC address in the tile's tv_mac option and "
        "add the Wake on LAN integration, then this key will wake it.")


# A television takes its time. webOS answers a magic packet in a second or
# two, but the app that has to be launched on it is not listening until the
# set has finished coming up — sending select_source at a TV that is still
# booting is accepted and ignored. So: wait for it to say it is on, then ask,
# then ask again a couple of times if it still isn't ready.
TV_WAKE_WAIT_S = 45          # give up waiting for the set to come up
TV_WAKE_POLL_S = 2
TV_LAUNCH_TRIES = 6          # after it is up, while the app entity reconnects
TV_LAUNCH_GAP_S = 3
TV_OFF_STATES = ("off", "standby", "unavailable", "unknown", None)


def _entity_state(entity: str) -> str | None:
    """One entity's state straight from Home Assistant, not the poll cache —
    waking a set and watching for it is a second-by-second business and the
    cache is 15 seconds behind."""
    base, token = _api_base()
    r = requests.get(f"{base}/states/{entity}", headers=_headers(token), timeout=TIMEOUT)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return (r.json() or {}).get("state")


def _tv_any_on(entities: list[str]) -> bool:
    """Whether any of a television's entities says the set is up.

    A set has more than one, and they do not agree while it is waking. The LG
    integration's entity — the one that carries the apps — goes `unavailable`
    rather than `off` when it loses the television, and it only reconnects
    once the set is properly up; the Cast entity beside it flips to `on` as
    soon as the panel is lit. Asking all of them means the launch starts at
    the first sign of life rather than at the slowest one's.
    """
    for e in entities:
        try:
            if _entity_state(e) not in TV_OFF_STATES:
                return True
        except Exception:                      # noqa: BLE001 - try the next
            continue
    return False


def tv_apps_entity(tile: dict) -> str:
    """Which entity a TV tile's app launches have to be aimed at — its own
    unless the last poll found the list on a sibling or on the one other
    television in the house (see _tv_apps_map)."""
    helper = (db.get_json_setting("ha:tv_apps") or {}).get(tile.get("entity")) or {}
    return helper.get("apps_entity") or tile["entity"]


def _tv_watch(tile: dict, target: str) -> list[str]:
    """Every entity of this set worth asking "are you up yet?".

    Which of them answers first depends on which one the tile names, and the
    household shouldn't have to pick the tile entity on that basis: the one
    that carries the apps can be the slow one (an LG's own entity reads
    `unavailable` until it has reconnected) and the one that can wake the set
    is usually the quick one. So ask all three — the tile's, the app list's,
    and whatever the wake was aimed at — and take the first sign of life.
    """
    helper = (db.get_json_setting("ha:tv_apps") or {}).get(tile.get("entity")) or {}
    out = []
    for e in (target, tile.get("entity"), helper.get("on_entity")):
        if e and e not in out:
            out.append(e)
    return out


def tv_launch(tile: dict, source) -> bool:
    """Put an app on the television, switching the set on first if it is off.

    "Netflix" from a dark panel used to be three separate acts — turn the set
    on, wait for it, then find the app — and the middle one is the panel's
    job, not the household's. Returns True when the app was selected there and
    then, False when the set had to be woken and the launch is following it up
    in the background (the tile paints "Starting…" either way).
    """
    name = str(source or "").strip()
    if not name:
        raise ValueError("No app was named")
    target = tv_apps_entity(tile)
    watch = _tv_watch(tile, target)
    if _tv_any_on(watch):
        call_action(target, "select_source", name)
        return True

    # Raises ValueError with a plain reason when nothing in the house can
    # wake this set, which is the answer the panel wants to show.
    tv_turn_on(tile)
    threading.Thread(target=_tv_launch_when_awake, args=(target, watch, name),
                     daemon=True, name="tv-launch").start()
    return False


def _tv_launch_when_awake(entity: str, watch: list[str], source: str) -> None:
    """Wait for a woken set to come up, then start the app on it. Runs off the
    request thread — nobody is waiting on the far end of the tap, and a minute
    is a long time to hold a gunicorn thread open.

    The set being up and the app entity being ready to take a request are two
    different moments: on a re-paired LG the entity that carries the apps
    reconnects a good few seconds after the panel lights. So the wait is on
    any of the set's entities, and then the request is simply retried at the
    one that has to take it until it does.
    """
    deadline = time.monotonic() + TV_WAKE_WAIT_S
    while time.monotonic() < deadline:
        time.sleep(TV_WAKE_POLL_S)
        if not _tv_any_on(watch):
            continue
        for _ in range(TV_LAUNCH_TRIES):
            try:
                call_action(entity, "select_source", source)
                return
            except Exception as e:             # noqa: BLE001 - it is waking
                log.info("%s not ready for %s yet (%s)", entity, source, e)
                time.sleep(TV_LAUNCH_GAP_S)
        log.warning("%s came up but would not start %s", entity, source)
        return
    log.warning("%s did not come up within %ss, so %s was not started",
                entity, TV_WAKE_WAIT_S, source)


def media_art(entity: str) -> tuple[bytes, str]:
    """Fetch a media player's album art through our own API connection.

    HA hands out `entity_picture` as a path relative to ITS origin, e.g.
    /api/media_player_proxy/media_player.lounge?token=...  The panel is served
    from a different port (and, as an add-on, reaches HA at http://supervisor
    which the browser can't resolve at all), so handing that path to an <img>
    resolves it against the panel and 404s. Proxy it instead, exactly as
    camera snapshots are.
    """
    cached = (db.get_json_setting("ha:states") or {}).get("states", {}).get(entity)
    pic = ((cached or {}).get("attributes") or {}).get("entity_picture")
    if not pic:
        raise NotConfigured(f"{entity} has no album art")
    base, token = _api_base()
    # base ends in /api and `pic` starts with /api — drop one so they join up.
    root = base[:-4] if base.endswith("/api") else base
    r = requests.get(root + pic, headers=_headers(token), timeout=TIMEOUT)
    r.raise_for_status()
    return r.content, r.headers.get("Content-Type", "image/jpeg")


def camera_stream(entity: str):
    """Open HA's live MJPEG stream for a camera. Returns (response, content_type).

    The caller must iterate and close the response — it stays open for as long
    as the viewer is watching, which is the whole point.

    MJPEG rather than HLS or WebRTC: an MJPEG multipart stream drops straight
    into an <img> tag with no player library, and — unlike WebRTC — needs no
    secure context, which matters because the panel is served over plain http
    (the same constraint that leaves Assist without a microphone).

    Note the read timeout is None: a live stream is *supposed* to never
    finish, so any read timeout would tear it down mid-view.
    """
    base, token = _api_base()
    r = requests.get(f"{base}/camera_proxy_stream/{entity}",
                     headers={"Authorization": f"Bearer {token}"},
                     stream=True, timeout=(TIMEOUT, None))
    r.raise_for_status()
    return r, r.headers.get("Content-Type", "multipart/x-mixed-replace")


def tv_candidates() -> list[dict]:
    """Every media_player Home Assistant knows, and whether it can drive a TV.

    Re-pairing a webOS set leaves its old entity behind rather than replacing
    it, so a house ends up with two or three plausible-looking entities for one
    television and only one of them is actually connected. They are impossible
    to tell apart by name — the dead one is often the tidier-looking id — but
    trivial to tell apart by what they report: the live one carries the app
    list, the others carry nothing.

    So: state, app count, and whether the entity claims SELECT_SOURCE, for each.
    The one with apps is the one to put in the tile.
    """
    base, token = _api_base()
    r = requests.get(f"{base}/states", headers=_headers(token), timeout=TIMEOUT)
    r.raise_for_status()
    out = []
    for s in r.json():
        eid = s.get("entity_id", "")
        if not eid.startswith("media_player."):
            continue
        attrs = s.get("attributes") or {}
        sources = attrs.get("source_list") or []
        feats = _feats(attrs)
        out.append({
            "entity": eid,
            "name": attrs.get("friendly_name"),
            "state": s.get("state"),
            "device_class": attrs.get("device_class"),
            "apps": len(sources),
            "can_select_source": bool(feats & SELECT_SOURCE),
            # The one that can be switched on is not always the one with the
            # apps, so both are worth seeing side by side.
            "can_turn_on": bool(feats & TURN_ON),
            "can_turn_off": bool(feats & 256),
            "sample_apps": sources[:6],
        })
    # Most apps first: the entity worth configuring sorts itself to the top.
    out.sort(key=lambda c: (-c["apps"], c["entity"]))
    return out


def camera_snapshot(entity: str) -> tuple[bytes, str]:
    base, token = _api_base()
    r = requests.get(f"{base}/camera_proxy/{entity}",
                     headers=_headers(token), timeout=TIMEOUT)
    r.raise_for_status()
    return r.content, r.headers.get("Content-Type", "image/jpeg")


def solar_shape(tile: dict, states: dict) -> dict:
    """The solar/battery power-flow tile (Sungrow SH + SBR via the mkaiser
    HACS integration's sensors — but any integration exposing equivalent
    power sensors works).

    Sign conventions in attrs (normalise the integration's signs with the
    tile's invert_* flags):
      battery_w  positive = charging, negative = discharging
      grid_w     positive = exporting, negative = importing
    Power values are watts; set power_unit: kW on the tile if the sensors
    report kilowatts and they'll be scaled up.
    """
    ents = solar_entities(tile)
    scale = 1000.0 if str(tile.get("power_unit", "W")).lower() == "kw" else 1.0

    def num(key, scaled=True):
        ent = ents.get(key)
        raw = (states.get(ent) or {}).get("state") if ent else None
        try:
            v = float(raw)
        except (TypeError, ValueError):
            return None
        return v * scale if scaled else v

    pv = num("pv_power")
    load = num("load_power")
    grid = num("grid_power")
    battery_w = num("battery_power")
    battery_pct = num("battery_level", scaled=False)
    if grid is not None and tile.get("invert_grid"):
        grid = -grid
    if battery_w is not None and tile.get("invert_battery"):
        battery_w = -battery_w

    # derive whichever of load/grid is missing when the rest are known
    if load is None and None not in (pv, grid, battery_w):
        load = pv - grid - battery_w

    return {
        "entity": tile.get("entity") or "solar",
        "label": tile.get("label", "Solar"),
        "type": "solar",
        "allow_action": False,           # read-only by design
        "state": "ok" if pv is not None or battery_pct is not None else None,
        "attrs": {
            "pv_w": pv, "load_w": load, "grid_w": grid,
            "battery_w": battery_w, "battery_pct": battery_pct,
        },
    }


def cached_states() -> dict | None:
    return db.get_json_setting("ha:states")
