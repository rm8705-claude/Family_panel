"""APScheduler background jobs: ICS sync, IMAP poll, weather, HA poll.

Every job is idempotent and safe to re-run; failures are recorded via
db.mark_sync so /api/status always reflects reality. Logs go to stdout
(journald picks them up under systemd). A failed fetch never clears the
previous cache — the panel keeps rendering stale data offline.
"""
import logging
import time
from datetime import datetime, timedelta

import requests
from apscheduler.schedulers.background import BackgroundScheduler

import db

log = logging.getLogger("family-panel.jobs")
logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s %(name)s %(levelname)s %(message)s")

_scheduler: BackgroundScheduler | None = None

# Expansion window for recurring events: enough history to scroll back,
# ~13 months forward so "N sleeps" countdowns to next year's events work.
ICS_PAST_DAYS = 60
ICS_FUTURE_DAYS = 400

FETCH_TIMEOUT = 30


# ------------------------------------------------------------------ ICS sync

def store_feed_events(feed_name: str, person_id: str | None, ics_bytes: bytes) -> int:
    """Parse one ICS payload, expand recurrences, replace this feed's cache rows.

    Pure parse+store (no network) so tests can drive it with fixture files.
    Occurrence rows get uid = "<UID>@<start-utc>" because a recurring event's
    expanded instances share the calendar UID and the PK is (uid, feed).
    """
    import icalendar
    import recurring_ical_events

    cal = icalendar.Calendar.from_ical(ics_bytes)
    today = db.local_today()
    window_start = today - timedelta(days=ICS_PAST_DAYS)
    window_end = today + timedelta(days=ICS_FUTURE_DAYS)

    occurrences = recurring_ical_events.of(cal).between(window_start, window_end)

    rows = []
    for ev in occurrences:
        dtstart = ev.get("DTSTART")
        if dtstart is None:
            continue
        start = dtstart.dt
        dtend = ev.get("DTEND")
        end = dtend.dt if dtend is not None else None

        if hasattr(start, "hour"):           # timed event
            all_day = 0
            if start.tzinfo is None:         # floating time: treat as local
                start = start.replace(tzinfo=db.LOCAL_TZ)
            if end is None:
                end = start + timedelta(hours=1)
            elif end.tzinfo is None:
                end = end.replace(tzinfo=db.LOCAL_TZ)
            start_utc = db.to_utc_iso(start)
            end_utc = db.to_utc_iso(end)
        else:                                # DATE value: all-day
            all_day = 1
            if end is None:
                end = start + timedelta(days=1)   # DTEND is exclusive per RFC 5545
            start_utc = db.local_date_to_utc_iso(start)
            end_utc = db.local_date_to_utc_iso(end)

        uid = str(ev.get("UID", "no-uid"))
        rows.append((f"{uid}@{start_utc}", feed_name, person_id,
                     str(ev.get("SUMMARY", "(untitled)")),
                     str(ev["LOCATION"]) if ev.get("LOCATION") else None,
                     start_utc, end_utc, all_day))

    conn = db.connect()
    with conn:
        conn.execute("DELETE FROM ics_cache WHERE feed=?", (feed_name,))
        conn.executemany(
            "INSERT OR REPLACE INTO ics_cache"
            "(uid, feed, person_id, title, location, start_utc, end_utc, all_day)"
            " VALUES(?,?,?,?,?,?,?,?)", rows)
    return len(rows)


def sync_one_feed(feed: dict) -> None:
    name = feed["name"]
    headers = {"User-Agent": "family-panel/1.0"}
    etag = db.get_setting(f"etag:feed:{name}")
    lastmod = db.get_setting(f"lastmod:feed:{name}")
    if etag:
        headers["If-None-Match"] = etag
    if lastmod:
        headers["If-Modified-Since"] = lastmod

    resp = requests.get(feed["url"], headers=headers, timeout=FETCH_TIMEOUT)
    if resp.status_code == 304:
        db.mark_sync(f"feed:{name}", True, "not modified")
        return
    resp.raise_for_status()

    n = store_feed_events(name, feed.get("person"), resp.content)
    if resp.headers.get("ETag"):
        db.set_setting(f"etag:feed:{name}", resp.headers["ETag"])
    if resp.headers.get("Last-Modified"):
        db.set_setting(f"lastmod:feed:{name}", resp.headers["Last-Modified"])
    db.mark_sync(f"feed:{name}", True, f"{n} events")


def sync_ics(config: dict) -> None:
    feeds = config.get("ics_feeds", []) or []
    ok = True
    for feed in feeds:
        try:
            sync_one_feed(feed)
        except Exception as e:          # one bad feed must not kill the rest
            ok = False
            log.warning("ICS feed %s failed: %s", feed.get("name"), e)
            db.mark_sync(f"feed:{feed.get('name')}", False, str(e)[:200])
    db.mark_sync("ics", ok, f"{len(feeds)} feeds")


# ------------------------------------------------------------------ other jobs
# Lazy imports so a missing optional config (e.g. no IMAP creds) can no-op
# cleanly and app.py stays importable in tests without these modules loaded.

def poll_imap(config: dict) -> None:
    import magic_import
    try:
        n, gave_up = magic_import.poll_inbox()
        detail = f"{n} new"
        if gave_up:
            detail += f", {gave_up} gave up"
        db.mark_sync("imap", True, detail)
    except magic_import.NotConfigured:
        db.mark_sync("imap", True, "not configured")
    except Exception as e:
        log.warning("IMAP poll failed: %s", e)
        db.mark_sync("imap", False, str(e)[:200])


def fetch_weather(config: dict) -> None:
    import weather
    try:
        import trips
        weather.refresh(trips.weather_spot(config))
        db.mark_sync("weather", True)
    except Exception as e:
        log.warning("weather fetch failed: %s", e)
        db.mark_sync("weather", False, str(e)[:200])


def fetch_bom(config: dict) -> None:
    import bom
    try:
        import trips
        items = bom.refresh(trips.weather_spot(config))
        db.mark_sync("bom", True, f"{len(items)} warning(s)")
    except Exception as e:
        log.warning("BOM warnings fetch failed: %s", e)
        db.mark_sync("bom", False, str(e)[:200])


def fetch_fuel(config: dict) -> None:
    import fuel
    import trips
    try:
        out = fuel.refresh(config, trips.home(config))
        db.mark_sync("fuel", True, f"{out['count']} servos within {out['radius_km']:g} km ({out['fuel']})")
    except fuel.NotConfigured:
        db.mark_sync("fuel", True, "not configured (qld_fuel_token)")
    except Exception as e:
        log.warning("fuel prices failed: %s", e)
        db.mark_sync("fuel", False, str(e)[:200])


def fetch_radar(config: dict) -> None:
    import radar
    import trips
    import weather
    try:
        w = weather.latest() or {}
        now_code = (w.get("current") or {}).get("code")
        out = radar.refresh(config, trips.home(config), now_code,
                            soon=radar.rain_soon(w.get("hourly") or []))
        db.mark_sync("radar", True, f"{out['radar']}: {len(out['frames'])} frames, "
                                    f"{'rain about' if out['rain_about'] else 'no rain about'}")
    except Exception as e:
        log.warning("radar fetch failed: %s", e)
        db.mark_sync("radar", False, str(e)[:200])


def announce_leave(config: dict) -> None:
    """Every minute: say "leave in 10 minutes" / "time to leave" on the Sonos
    for any trip that's due (see trips.announce_due)."""
    import trips
    try:
        from app import _event_window_rows
        today = db.local_today()
        said = trips.announce_due(config, _event_window_rows(today, today))
        if said:
            log.info("leave announcements: %s", said)
            db.mark_sync("announce", True, said[-1][:200])
    except Exception as e:
        log.warning("leave announcement failed: %s", e)
        db.mark_sync("announce", False, str(e)[:200])


def car_notify(config: dict) -> None:
    """Every 5 minutes (with the energy sample): push "unplug the car" to the
    phones in car_notify when the plan says so. Off when car_notify is empty."""
    svcs = str(config.get("car_notify") or "").strip()
    if not svcs:
        return
    import energy
    import ha
    try:
        from app import ev_plan
        now = datetime.now(db.LOCAL_TZ)
        a = energy.car_alert_due(ev_plan(), now)
        if a:
            ha.notify(svcs, a["title"], a["message"], url=config.get("car_notify_url") or None, tag="car")
            db.mark_sync("car_notify", True, a["title"])
    except Exception as e:
        log.warning("car notification failed: %s", e)
        db.mark_sync("car_notify", False, str(e)[:200])


SUPERVISOR = "http://supervisor"
UPDATE_EVERY_MIN = 15
# The public repo Home Assistant installs the add-on from: watched once a
# minute so a push lands on the wall in a minute or two, not up to 15.
UPDATE_REPO = "rm8705-claude/family_panel"
_WATCH = {"etag": None, "sha": None, "quiet_until": 0.0}


def update_quiet(now: datetime | None = None) -> bool:
    """No update checks when nobody pushes: midnight to 8 am every night,
    and 8 am to 6 pm on weekdays (Brisbane time). A push then lands at the
    next open minute — 8 am on a weekend, 6 pm on a weekday."""
    now = now or datetime.now(db.LOCAL_TZ)
    return now.hour < 8 or (now.weekday() < 5 and now.hour < 18)


def self_update(config: dict) -> None:
    """Every 15 minutes: have the Supervisor re-read the add-on repo and, if
    GitHub has a newer version than the one running, install it — the same
    as pressing Update in Home Assistant. The Supervisor does the work, so
    this container being stopped part-way is expected. auto_update: false
    turns it off; outside the add-on (no SUPERVISOR_TOKEN) it does nothing."""
    import os
    token = os.environ.get("SUPERVISOR_TOKEN")
    if not token or config.get("auto_update") is False or update_quiet():
        return
    h = {"Authorization": f"Bearer {token}"}
    try:
        requests.post(f"{SUPERVISOR}/store/reload", headers=h, timeout=120).raise_for_status()
        r = requests.get(f"{SUPERVISOR}/addons/self/info", headers=h, timeout=20)
        r.raise_for_status()
        info = r.json().get("data") or {}
        if not info.get("update_available"):
            db.mark_sync("auto_update", True, f"up to date (v{info.get('version')})")
            return
        slug, new = info.get("slug"), info.get("version_latest")
        log.info("auto-update: v%s -> v%s", info.get("version"), new)
        db.mark_sync("auto_update", True, f"updating to v{new}")
        try:
            # the Supervisor stops this container to swap it, so the reply
            # may never come — that's the update working, not failing
            requests.post(f"{SUPERVISOR}/store/addons/{slug}/update", headers=h,
                          json={"backup": False}, timeout=600)
        except requests.RequestException:
            pass
    except Exception as e:
        log.warning("auto-update check failed: %s", e)
        db.mark_sync("auto_update", False, str(e)[:200])


def watch_github(config: dict) -> None:
    """Every minute: has main moved on GitHub? Asks for the newest commit
    with the last answer's ETag, so an unchanged repo is a cheap 304 that
    GitHub doesn't count against its hourly limit. When it moves, the
    full self_update runs straight away (the 15-minute one stays as the
    backstop). Same switches as self_update."""
    import os
    if not os.environ.get("SUPERVISOR_TOKEN") or config.get("auto_update") is False or update_quiet():
        return
    if time.time() < _WATCH["quiet_until"]:
        return
    h = {"Accept": "application/vnd.github.sha", "User-Agent": "family-panel"}
    if _WATCH["etag"]:
        h["If-None-Match"] = _WATCH["etag"]
    try:
        r = requests.get(f"https://api.github.com/repos/{UPDATE_REPO}/commits/main", headers=h, timeout=15)
    except requests.RequestException as e:
        log.debug("update watch: %s", e)
        return
    if r.status_code == 304:
        return
    if r.status_code in (403, 429):
        _WATCH["quiet_until"] = time.time() + 15 * 60      # rate-limited: back off
        return
    if r.status_code != 200:
        return
    sha, first = r.text.strip(), _WATCH["sha"] is None
    _WATCH.update(etag=r.headers.get("ETag"), sha=sha)
    if not first:
        log.info("update watch: main is now %s", sha[:7])
        self_update(config)


def sample_energy(config: dict) -> None:
    """Every 5 minutes: the Sungrow's house load, PV, battery and charge
    level, for the EV charging planner (energy.py). Read from the states the
    HA poll already holds — no extra calls to Home Assistant."""
    import energy
    import ha
    try:
        tile = next((t for t in config.get("ha_tiles", []) or [] if t.get("type") == "solar"), None)
        if not tile:
            return
        # first run: the last eight weeks from Home Assistant's statistics
        tried = db.get_json_setting(energy.BACKFILL_KEY + ":tried") or 0
        if not db.get_json_setting(energy.BACKFILL_KEY) and time.time() - tried > 6 * 3600:
            db.set_json_setting(energy.BACKFILL_KEY + ":tried", time.time())
            try:
                n = energy.backfill(config, tile)
                db.mark_sync("energy", True, f"back-filled {n} half-hours from Home Assistant")
            except Exception as e:
                log.warning("energy back-fill failed (tries again in 6 h): %s", e)
                db.mark_sync("energy", False, f"back-fill: {str(e)[:180]}")
        # the sunlight forecast (and the last fortnight's) for the morning plan, hourly
        fc = db.get_json_setting(energy.SOLAR_FC_KEY) or {}
        try:
            fc_age = (datetime.now(db.UTC) - db.parse_utc(fc["at"])).total_seconds() if fc.get("at") else None
        except Exception:
            fc_age = None
        fc_tried = db.get_json_setting(energy.SOLAR_FC_KEY + ":tried") or 0
        if (fc_age is None or fc_age > energy.FC_MAX_AGE_S) and time.time() - fc_tried > 900:
            db.set_json_setting(energy.SOLAR_FC_KEY + ":tried", time.time())
            try:
                import trips
                energy.refresh_solar_forecast(trips.home(config))
            except Exception as e:
                # tried again in 15 minutes, not on every 5-minute tick
                log.warning("solar forecast fetch failed: %s", e)
        cached = ha.cached_states() or {}
        # Home Assistant offline: the cache is the last thing it said, and
        # recording that every 5 minutes would teach a flat, false "normal".
        try:
            age = (datetime.now(db.UTC) - db.parse_utc(cached.get("at"))).total_seconds()
        except Exception:
            age = None
        if age is None or age > 120:
            return
        a = ha.solar_shape(tile, cached.get("states", {})).get("attrs") or {}
        if a.get("load_w") is None and a.get("battery_pct") is None:
            return
        energy.record({"load_w": a.get("load_w"), "pv_w": a.get("pv_w"),
                       "battery_w": a.get("battery_w"), "soc": a.get("battery_pct")})
        # once a day: check the night estimate against the nights that were
        try:
            energy.calibrate_daily(config)
        except Exception as e:
            log.warning("energy calibration failed: %s", e)
        # 8 pm: write down tonight's prediction, for the morning check
        try:
            import weather
            daily = (weather.latest() or {}).get("daily") or []
            sunrises = {d.get("date"): d.get("sunrise") for d in daily if d.get("date") and d.get("sunrise")}
            energy.snapshot_tonight(config, a, sunrises=sunrises)
        except Exception as e:
            log.warning("night prediction snapshot failed: %s", e)
        car_notify(config)
    except Exception as e:
        log.warning("energy sample failed: %s", e)


def poll_ha(config: dict) -> None:
    import ha
    try:
        ha.refresh(config.get("ha_tiles", []) or [])
        db.mark_sync("ha", True)
    except ha.NotConfigured:
        db.mark_sync("ha", True, "not configured")
    except Exception as e:
        # expected whenever HA is down; tiles grey out via /api/ha/tiles
        db.mark_sync("ha", False, str(e)[:200])


def fetch_sports(config: dict) -> None:
    import sports
    try:
        # The whole config, not a "sports" slice: the only option sports.py
        # reads is the flat, optional atp_rankings_url. Flat and optional on
        # purpose — a nested block in the schema would be mandatory, and that
        # would invalidate every config already pasted into the add-on.
        data = sports.refresh(config)
        f1 = data.get("f1", {})
        detail = (f"atp: {len(data.get('atp', {}).get('rows') or [])}, "
                 f"f1 drivers: {len(f1.get('drivers', {}).get('rows') or [])}, "
                 f"f1 constructors: {len(f1.get('constructors', {}).get('rows') or [])}")
        db.mark_sync("sports", True, detail)
    except Exception as e:
        # refresh() still cached whatever it did get, so a half-failure leaves
        # the working sport on screen; this only records why the other broke.
        log.warning("sports fetch failed: %s", e)
        db.mark_sync("sports", False, str(e)[:200])


def sync_photos(config: dict) -> None:
    import photos
    try:
        r = photos.refresh(config)
        db.mark_sync("photos", r["ok"], r["detail"])
    except Exception as e:
        log.warning("photo sync failed: %s", e)
        db.mark_sync("photos", False, str(e)[:200])


# ------------------------------------------------------------------ scheduler

def start(config: dict) -> BackgroundScheduler:
    global _scheduler
    if _scheduler is not None:
        return _scheduler
    sched = BackgroundScheduler(timezone="UTC")
    mins = config.get("sync_minutes", {})

    def add(name, fn, minutes):
        seconds = max(int(float(minutes) * 60), 5)
        sched.add_job(fn, "interval", args=[config], seconds=seconds,
                      id=name, max_instances=1, coalesce=True,
                      next_run_time=None)

    add("ics", sync_ics, mins.get("ics", 5))
    add("imap", poll_imap, mins.get("imap", 5))
    add("weather", fetch_weather, mins.get("weather", 30))
    # Severe weather warnings for the house's own spot. 10 minutes: a
    # thunderstorm warning is only useful while it's fresh. 0 turns it off.
    if float(mins.get("bom", 10)) > 0:
        add("bom", fetch_bom, mins.get("bom", 10))
    # Fuel prices: servos must report within 30 minutes of a change.
    if float(mins.get("fuel", 30)) > 0:
        add("fuel", fetch_fuel, mins.get("fuel", 30))
    # Rain radar: a new frame every 5-10 minutes.
    if float(mins.get("radar", 10)) > 0:
        add("radar", fetch_radar, mins.get("radar", 10))
    # "Time to leave" on the Sonos — checked every minute.
    add("announce", announce_leave, 1)
    # House energy every 5 minutes, for the EV charging planner.
    add("energy", sample_energy, 5)
    # new versions from GitHub, installed without a trip to Home Assistant
    add("auto_update", self_update, UPDATE_EVERY_MIN)
    add("update_watch", watch_github, 1)
    add("ha", poll_ha, mins.get("ha", 0.25))
    # photos change rarely; 6-hourly keeps a shared album fresh same-day
    # without hammering Google's share pages
    add("photos", sync_photos, mins.get("photos", 360))
    # ATP publishes on Mondays and F1 only moves after a race, so hourly is
    # already far more often than either can change. Unlike the other jobs
    # this one is skippable: it calls two services outside the house, and a
    # household that doesn't follow either shouldn't be doing that all year to
    # feed a tile it never wanted. sync_minutes.sports: 0 turns it off, and
    # with no standings cached the tile doesn't draw at all.
    if float(mins.get("sports", 60)) > 0:
        add("sports", fetch_sports, mins.get("sports", 60))
    sched.start()

    # First run of everything straight away (in the scheduler's thread pool).
    for job in sched.get_jobs():
        job.modify(next_run_time=__import__("datetime").datetime.now(db.UTC))

    log.info("scheduler started (intervals min: %s)", mins)
    _scheduler = sched
    return sched
