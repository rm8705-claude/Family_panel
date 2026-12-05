"""EV charging from the home battery: is the car on, and will the battery last?

The household charges a Toyota bZ4X from its JetCharge portable charger
(PZQ85-0011A, 230 V, 6 / 8 / 10 A — ev_amps). Its one button sets the current,
and only before the car end is plugged in. Home
Assistant knows nothing about the car or the charger, so the panel infers it:

  1. Every 5 minutes it records the Sungrow's house load, PV, battery power
     and charge level (energy_samples, kept 400 days).
  2. "Normal" is the median load for that half-hour on that weekday over the
     last eight weeks (falling back to every day at that half-hour while the
     history is short). A median shrugs off the nights the car was on.
  3. If the last 15 minutes sit > 1.1 kW above normal and the excess is
     within reach of one of the charger's steps, the car is charging, at
     roughly that step.

The plan: the battery above its reserve (battery_reserve_pct, 10 %) has to
carry the house's normal load until solar takes over in the morning (the
median time PV first covers the load, learned per the last fortnight; else
sunrise + 90 min) — the aim is never to import. What's left is what the car
can have; at each step that's so many hours of charging, and the advice says
whether it can stay on all night, until when, or not at all. OVO's Free 3
(free power 11:00–14:00, free_window) is offered as the fallback.

Everything is advice: the charger can't be driven.
"""
import logging
from datetime import datetime, timedelta
from statistics import median

import db

log = logging.getLogger("family-panel.energy")

SLOT_MIN = 30
KEEP_DAYS = 400
VOLTS = 240                  # Queensland mains usually sits ~240 V (230 V nominal)
# The Sungrow's load sensor already measures what the charger pulls from
# the wall, house and car alike. The loss between the battery and the wall
# (battery -> inverter, ~5 %) applies to all of that load equally.
INVERTER_EFF = 0.95
DETECT_EXCESS_W = 1100


def _cfg_amps(config: dict) -> list[int]:
    raw = str(config.get("ev_amps") or "6,8,10")
    out = sorted({int(x) for x in raw.replace(" ", "").split(",") if x.isdigit() and 4 <= int(x) <= 32})
    return out or [6, 8, 10]


def ev_kw(amps: int, config: dict | None = None) -> float:
    return amps * float((config or {}).get("ev_volts") or VOLTS) / 1000


def _capacity(config: dict) -> float:
    try:
        return float(config.get("battery_kwh") or 30)
    except (TypeError, ValueError):
        return 30.0


def _reserve(config: dict) -> float:
    try:
        return max(0.0, min(50.0, float(config.get("battery_reserve_pct") if config.get("battery_reserve_pct") is not None else 10)))
    except (TypeError, ValueError):
        return 10.0


# ------------------------------------------------------------------ samples
def record(sample: dict, now: datetime | None = None) -> None:
    """Keep one 5-minute sample: {load_w, pv_w, battery_w, soc}."""
    now = (now or datetime.now(db.UTC)).astimezone(db.UTC)
    ts = now.replace(minute=now.minute - now.minute % 5, second=0, microsecond=0)
    conn = db.connect()
    with conn:
        conn.execute("INSERT OR REPLACE INTO energy_samples(ts, load_w, pv_w, battery_w, soc) VALUES(?,?,?,?,?)",
                     (db.to_utc_iso(ts), sample.get("load_w"), sample.get("pv_w"),
                      sample.get("battery_w"), sample.get("soc")))
        conn.execute("DELETE FROM energy_samples WHERE ts < ?",
                     (db.to_utc_iso(now - timedelta(days=KEEP_DAYS)),))


def _rows(since: datetime) -> list:
    return db.connect().execute(
        "SELECT ts, load_w, pv_w, battery_w, soc FROM energy_samples WHERE ts >= ? ORDER BY ts",
        (db.to_utc_iso(since.astimezone(db.UTC)),)).fetchall()


def _local(ts: str) -> datetime:
    return db.utc_iso_to_local(ts)


def _slot(dt: datetime) -> int:
    return (dt.hour * 60 + dt.minute) // SLOT_MIN


# ----------------------------------------------------------------- baseline
# The history the baseline learns from has the car in it, on whatever nights
# it happened to be plugged in. A median copes with the odd night, but not
# with a car that's on most Tuesdays — so charging stretches are found and
# left out first. The charger has a clear fingerprint: the load jumps by
# one of its steps within five minutes, stays up by about that much, and
# later falls back. An oven or a kettle doesn't hold a step like that.
STEP_TOL_KW = 0.35           # how close a jump must be to a charger step
MIN_CHARGE_SAMPLES = 6       # half an hour at least


def ev_stretches(rows: list, config: dict | None = None) -> set:
    """The timestamps that belong to a car-charging stretch."""
    steps = [ev_kw(a, config) for a in _cfg_amps(config or {})]
    marked, i, n = set(), 1, len(rows)
    while i < n:
        a, b = rows[i - 1], rows[i]
        if a["load_w"] is None or b["load_w"] is None:
            i += 1
            continue
        if (_local(b["ts"]) - _local(a["ts"])) > timedelta(minutes=10):
            i += 1
            continue
        jump = (b["load_w"] - a["load_w"]) / 1000
        step = next((s for s in steps if abs(jump - s) <= STEP_TOL_KW), None)
        if step is None and i >= 2 and rows[i - 2]["load_w"] is not None and \
                (_local(b["ts"]) - _local(rows[i - 2]["ts"])) <= timedelta(minutes=12):
            # a car can ramp up across two samples: try the 10-minute jump
            a = rows[i - 2]
            jump = (b["load_w"] - a["load_w"]) / 1000
            step = next((s for s in steps if abs(jump - s) <= STEP_TOL_KW), None)
        if step is None:
            i += 1
            continue
        floor = a["load_w"] / 1000 + step - 0.5      # still carrying the car
        j, run = i, []
        while j < n and rows[j]["load_w"] is not None and rows[j]["load_w"] / 1000 >= floor:
            if j > i and (_local(rows[j]["ts"]) - _local(rows[j - 1]["ts"])) > timedelta(minutes=10):
                break
            run.append(rows[j]["ts"])
            j += 1
        if len(run) >= MIN_CHARGE_SAMPLES:
            marked.update(run)
            i = j
        else:
            i += 1
    return marked


def baseline(now: datetime, weeks: int = 8, config: dict | None = None) -> dict:
    """{(weekday, slot): kW} median house load, and {slot: kW} for any day —
    learned from car-free time only (see ev_stretches)."""
    by_day, by_slot, day_dates = {}, {}, {}
    rows = _rows(now - timedelta(weeks=weeks))
    car = ev_stretches(rows, config)
    # The last hour is what's being judged against "normal", so it can't be
    # part of normal — a car on right now would otherwise look usual.
    cutoff = db.to_utc_iso((now - timedelta(hours=1)).astimezone(db.UTC))
    for r in rows:
        if r["load_w"] is None or r["ts"] in car or r["ts"] >= cutoff:
            continue
        t = _local(r["ts"])
        key = (t.weekday(), _slot(t))
        by_day.setdefault(key, []).append(r["load_w"] / 1000)
        day_dates.setdefault(key, set()).add(t.date())
        by_slot.setdefault(_slot(t), []).append(r["load_w"] / 1000)
    # a weekday half-hour is trusted once it has been seen on two days or more
    return {"day": {k: median(v) for k, v in by_day.items() if len(v) >= 3 and len(day_dates[k]) >= 2},
            "slot": {k: median(v) for k, v in by_slot.items() if v}}


def normal_kw(base: dict, when: datetime) -> float | None:
    v = base["day"].get((when.weekday(), _slot(when)))
    return v if v is not None else base["slot"].get(_slot(when))


def solar_takes_over(now: datetime, sunrise: str | None = None) -> datetime:
    """Tomorrow's (or this morning's) time PV first covers the house load:
    the median over the last fortnight, else sunrise + 90 minutes."""
    times = {}
    for r in _rows(now - timedelta(days=14)):
        if r["pv_w"] is None or r["load_w"] is None:
            continue
        t = _local(r["ts"])
        if 4 <= t.hour < 12 and r["pv_w"] >= r["load_w"] and t.date() not in times:
            times[t.date()] = t.hour * 60 + t.minute
    if times:
        m = int(median(times.values()))
    else:
        try:
            h, mm = (int(x) for x in str(sunrise or "05:00").split(":"))
        except ValueError:
            h, mm = 5, 0
        m = h * 60 + mm + 90
    day = now if now.hour * 60 + now.minute < m else now + timedelta(days=1)
    return day.replace(hour=m // 60, minute=m % 60, second=0, microsecond=0)


# ---------------------------------------------------------- solar forecast
# When solar takes over in the morning depends on tomorrow's sky, not on
# the fortnight's median — a cloudy morning can push it two hours later.
# Open-Meteo gives hourly shortwave radiation (W/m², the mean over the hour
# ENDING at the timestamp) and cloud cover, for the last 14 days and the
# next two. The panel learns how many watts this roof makes per W/m² from
# its own morning samples against the past radiation (mornings only: by
# midday a full battery and the export limit can curtail the inverter,
# which would make the roof look weaker than it is), then predicts PV for
# every five minutes of tomorrow morning. That gives:
#   - when PV will cover the usual load (the "until"),
#   - the early sun that helps before that (less taken from the battery),
#   - whether tomorrow is dull enough that the battery won't refill.
SOLAR_FC_KEY = "energy:solar_fc"
FC_URL = "https://api.open-meteo.com/v1/forecast"
FC_MAX_AGE_S = 3600
K_HOURS = range(7, 11)       # hours (ending) used to learn the roof's factor
K_MIN_RAD = 80               # W/m²: below this the ratio is mostly noise


def refresh_solar_forecast(home: dict, now: datetime | None = None, get=None) -> dict:
    import requests
    now = now or datetime.now(db.UTC)
    r = (get or requests.get)(FC_URL, timeout=20, params={
        "latitude": home["lat"], "longitude": home["lon"],
        "hourly": "shortwave_radiation,cloud_cover",
        "past_days": 14, "forecast_days": 3, "timezone": "Australia/Brisbane"})
    r.raise_for_status()
    h = (r.json() or {}).get("hourly") or {}
    hours = {}
    for i, t in enumerate(h.get("time") or []):
        try:
            rad = (h.get("shortwave_radiation") or [])[i]
            cloud = (h.get("cloud_cover") or [])[i]
        except IndexError:
            continue
        if rad is not None:
            hours[t] = {"rad": float(rad), "cloud": cloud}
    out = {"at": db.to_utc_iso(now.astimezone(db.UTC)), "hours": hours}
    db.set_json_setting(SOLAR_FC_KEY, out)
    return out


def _fc() -> dict | None:
    return db.get_json_setting(SOLAR_FC_KEY)


def _hour_end(t: datetime) -> datetime:
    """The Open-Meteo hour a moment falls in: labelled by the hour it ends."""
    base = t.replace(minute=0, second=0, microsecond=0)
    return base if t == base else base + timedelta(hours=1)


def _key(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:00")


def roof_factor(fc: dict | None, now: datetime) -> float | None:
    """Watts of PV per W/m² of sunlight, learned from the last fortnight's
    mornings (median). None until there are at least five good hours."""
    if not fc:
        return None
    pv_by_hour = {}
    for r in _rows(now - timedelta(days=15)):
        if r["pv_w"] is None:
            continue
        t = _local(r["ts"])
        pv_by_hour.setdefault(_key(_hour_end(t)), []).append(r["pv_w"])
    ratios = []
    for k, v in fc.get("hours", {}).items():
        try:
            end = datetime.strptime(k, "%Y-%m-%dT%H:%M").replace(tzinfo=db.LOCAL_TZ)
        except ValueError:
            continue
        if end >= now or end.hour not in K_HOURS or v["rad"] < K_MIN_RAD:
            continue
        pv = pv_by_hour.get(k)
        if pv and len(pv) >= 2:
            ratios.append((sum(pv) / len(pv)) / v["rad"])
    return median(ratios) if len(ratios) >= 5 else None


def pv_forecast_w(fc: dict | None, k: float | None, t: datetime) -> float | None:
    if not fc or k is None:
        return None
    v = fc.get("hours", {}).get(_key(_hour_end(t)))
    return None if v is None else k * v["rad"]


def _morning(now: datetime) -> datetime:
    """The coming morning's date at midnight: today before noon, else tomorrow."""
    d = now if now.hour < 12 else now + timedelta(days=1)
    return d.replace(hour=0, minute=0, second=0, microsecond=0)


def forecast_takeover(base: dict, fc: dict | None, k: float | None, now: datetime) -> datetime | None:
    """First time the coming morning the forecast PV covers the usual load
    for 15 minutes running; None without a forecast."""
    if not fc or k is None:
        return None
    m = _morning(now)
    t = max(now, m.replace(hour=4))
    end = m.replace(hour=12)
    run = 0
    while t < end:
        pv = pv_forecast_w(fc, k, t)
        if pv is None:
            return None
        run = run + 1 if pv >= _kw_at(base, t) * 1000 else 0
        if run >= 3:
            return t - timedelta(minutes=10)
        t += timedelta(minutes=5)
    return end                                # never covers it before noon: a dark morning


def dull_tomorrow(fc: dict | None, now: datetime) -> dict | None:
    """The coming day's sunlight against the fortnight's usual (daily sums
    of radiation, so the roof factor cancels out)."""
    if not fc:
        return None
    sums = {}
    for k, v in fc.get("hours", {}).items():
        sums[k[:10]] = sums.get(k[:10], 0.0) + v["rad"]
    day = _morning(now).strftime("%Y-%m-%d")
    past = [v for d, v in sums.items() if d < now.strftime("%Y-%m-%d")]
    if day not in sums or len(past) < 5:
        return None
    usual = median(past)
    ratio = sums[day] / usual if usual else 1.0
    return {"ratio": round(ratio, 2), "dull": ratio < 0.5}


# ---------------------------------------------------------------- the plan
DEFAULT_KW = 0.6            # an unknown half-hour, until there's history


def _kw_at(base: dict, t: datetime) -> float:
    kw = normal_kw(base, t)
    return DEFAULT_KW if kw is None else kw


def house_need_kwh(base: dict, start: datetime, end: datetime,
                   fc: dict | None = None, k: float | None = None) -> float:
    """Battery kWh the house's usual load takes from start to end (wall
    energy grossed up by the inverter loss), less whatever the forecast sun
    covers along the way."""
    kwh, t = 0.0, start
    while t < end:
        step = min(end, t + timedelta(minutes=5))
        pv = pv_forecast_w(fc, k, t) or 0.0
        kwh += max(0.0, _kw_at(base, t) - pv / 1000) * (step - t).total_seconds() / 3600
        t = step
    return kwh / INVERTER_EFF


def detect(config: dict, base: dict, now: datetime) -> dict | None:
    """The car, from the last 15 minutes of load against normal."""
    rows = _rows(now - timedelta(minutes=16))
    if len(rows) < 3:
        return None
    excess = []
    for r in rows[-3:]:
        n = normal_kw(base, _local(r["ts"]))
        if r["load_w"] is None or n is None:
            return None
        excess.append(r["load_w"] / 1000 - n)
    if min(excess) * 1000 < DETECT_EXCESS_W:
        return None
    avg = sum(excess) / len(excess)
    amps = min(_cfg_amps(config), key=lambda a: abs(ev_kw(a, config) - avg))
    if abs(ev_kw(amps, config) - avg) > 0.6:
        return None                          # something else big is on (oven, aircon)
    return {"amps": amps, "excess_kw": round(avg, 2)}


def _hhmm(dt: datetime) -> str:
    return dt.strftime("%H:%M")


def _in_window(now: datetime, window: str) -> tuple[bool, datetime | None]:
    try:
        a, b = window.split("-")
        ah, am = (int(x) for x in a.split(":"))
        bh, bm = (int(x) for x in b.split(":"))
    except ValueError:
        return False, None
    n = now.hour * 60 + now.minute
    inside = ah * 60 + am <= n < bh * 60 + bm
    return inside, (now.replace(hour=bh, minute=bm, second=0, microsecond=0) if inside else None)


def surplus_now(config: dict, now: datetime) -> dict | None:
    """Battery full and the roof making more than the house uses, steadily
    (the last 15 minutes): spare solar the car could take instead of it
    going to the grid. The largest step it covers."""
    rows = _rows(now - timedelta(minutes=16))[-3:]
    if len(rows) < 3 or any(r["pv_w"] is None or r["load_w"] is None or r["soc"] is None for r in rows):
        return None
    if min(r["soc"] for r in rows) < 95:
        return None
    spare = min(r["pv_w"] - r["load_w"] for r in rows) / 1000
    steps = [a for a in _cfg_amps(config) if ev_kw(a, config) <= spare]
    return {"spare_kw": round(spare, 2), "amps": max(steps)} if steps else None


def plan(config: dict, soc: float | None, now: datetime | None = None, sunrise: str | None = None,
         amps_now: int | None = None, pv_w: float | None = None, load_w: float | None = None,
         battery_w: float | None = None) -> dict:
    now = now or datetime.now(db.LOCAL_TZ)
    base = baseline(now, config=config)
    days = len({_local(r["ts"]).date() for r in _rows(now - timedelta(days=60))})
    seen = detect(config, base, now)
    if amps_now is None and seen:
        amps_now = seen["amps"]
    fc = _fc()
    k = roof_factor(fc, now)
    usual_until = solar_takes_over(now, sunrise)
    fc_until = forecast_takeover(base, fc, k, now)
    until = fc_until or usual_until
    out = {"detected": bool(seen), "amps_now": amps_now, "excess_kw": (seen or {}).get("excess_kw"),
           "soc": soc, "until": _hhmm(until), "usual_until": _hhmm(usual_until),
           "forecast": fc_until is not None, "roof_w_per_wm2": round(k, 1) if k else None,
           "days_learned": days, "options": [], "advice": None,
           "free_window": str(config.get("free_window") or "11:00-14:00")}
    # Before sunset the battery is still filling from the roof, so tonight's
    # figures are a floor, not the answer — say so rather than under-promise.
    out["solar_charging"] = bool(pv_w is not None and load_w is not None and pv_w > load_w + 200
                                 and now.hour >= 10)
    # Will the battery refill tomorrow? If the day looks dull, what the car
    # takes tonight may have to come from the grid tomorrow evening.
    out["tomorrow"] = dull_tomorrow(fc, now)
    # OVO Free 3: during the window grid power is free — but the Sungrow
    # will happily cover the car from the battery instead unless it's set
    # to charge from the grid then. Catch that.
    free_now, free_until = _in_window(now, out["free_window"])
    out["free_now"] = free_now
    out["free_until"] = _hhmm(free_until) if free_until else None
    out["surplus"] = surplus_now(config, now) if not seen else None
    if soc is None:
        out["advice"] = "No battery level from the Sungrow yet."
        return out
    cap, res = _capacity(config), _reserve(config)
    avail = max(0.0, (soc - res) / 100 * cap)
    need = house_need_kwh(base, now, until, fc, k)
    spare = avail - need
    out.update(available_kwh=round(avail, 1), house_kwh=round(need, 1), spare_kwh=round(spare, 1),
               capacity_kwh=cap, reserve_pct=res)
    hours_to_go = (until - now).total_seconds() / 3600
    for a in _cfg_amps(config):
        draw = ev_kw(a, config) / INVERTER_EFF           # battery kWh per hour of charging
        hrs = max(0.0, spare / draw) if spare > 0 else 0.0
        all_night = hrs >= hours_to_go
        car_kwh = min(hrs, hours_to_go) * ev_kw(a, config)
        out["options"].append({
            "amps": a, "kw": round(ev_kw(a, config), 2),
            "hours": round(min(hrs, hours_to_go), 1), "all_night": all_night,
            "stop_by": None if all_night or hrs <= 0 else _hhmm(now + timedelta(hours=hrs)),
            "car_kwh": round(car_kwh, 1),
            "km": round(car_kwh * 6)})                      # ~6 km per kWh from the wall
    opts = {o["amps"]: o for o in out["options"]}
    fits = [o for o in out["options"] if o["all_night"]]
    fw = out["free_window"]
    try:
        fw_start = int(fw.split("-")[0].split(":")[0])
    except (ValueError, IndexError):
        fw_start = 11
    when = "today" if now.hour < fw_start else "tomorrow"
    if free_now:
        top = max(opts)
        out["suggest"] = top
        out["advice"] = (f"Free power until {out['free_until']} — charge at {top} A now.")
        if seen and battery_w is not None and battery_w < -500:
            out["warning"] = ("The battery is feeding the car, not the free grid power — set the Sungrow "
                              f"to charge from the grid {fw.replace('-', '–')} so the car (and the battery) "
                              "fill up for free.")
    elif spare <= 0.3:
        out["advice"] = (f"Unplug — the house needs the battery until {_hhmm(until)}. "
                         f"Charge free {fw.replace('-', '–')} {when} instead.")
        out["suggest"] = None
    elif fits:
        best = max(fits, key=lambda o: o["amps"])
        out["suggest"] = best["amps"]
        out["advice"] = (f"{best['amps']} A is fine all night — the battery still lasts until {_hhmm(until)}.")
    else:
        # No setting lasts all night. The car gets the same energy whichever
        # current — the battery's spare is the spare — so the setting only
        # decides when charging has to stop. Lowest current = latest stop.
        low = opts[min(opts)]
        out["suggest"] = low["amps"]
        out["same_energy_kwh"] = low["car_kwh"]
        out["advice"] = (f"About {low['car_kwh']} kWh (~{low['km']} km) to spare tonight, whichever setting. "
                         f"At {low['amps']} A stop by {low['stop_by']} — set the car's charging timer "
                         f"to end then, or unplug.")
    if out["tomorrow"] and out["tomorrow"]["dull"] and not free_now and spare > 0.3:
        out["caution"] = (f"Tomorrow looks dull (about {round(out['tomorrow']['ratio'] * 100)}% of the usual "
                          f"sun), so the battery may not refill — what the car takes tonight could come "
                          f"from the grid tomorrow night. The free {fw.replace('-', '–')} window is the "
                          f"safer way to charge.")
    if fc_until and abs((fc_until - usual_until).total_seconds()) >= 30 * 60:
        out["until_note"] = (f"{'later' if fc_until > usual_until else 'earlier'} than usual "
                             f"({_hhmm(usual_until)}) — the forecast says "
                             f"{'cloud' if fc_until > usual_until else 'a clear start'}")
    if amps_now and amps_now in opts:
        cur = opts[amps_now]
        out["now"] = cur
        # The JetCharge (PZQ85-0011A) only takes a new current before the
        # car end is plugged in, so a change means unplug, press, replug.
        if out.get("suggest") and out["suggest"] != amps_now:
            out["switch"] = (f"Switch to {out['suggest']} A: unplug at the car, press the "
                             f"charger's button to {out['suggest']} A, plug back in.")
        if not cur["all_night"]:
            # when the battery would hit its reserve if left on at this rate
            t, left = now, avail
            while left > 0 and t < until + timedelta(hours=12):
                kw = (_kw_at(base, t) + ev_kw(amps_now, config)) / INVERTER_EFF
                left -= kw * 5 / 60
                t += timedelta(minutes=5)
            out["runs_out"] = _hhmm(t)
    return out


# ------------------------------------------------- back-fill from Home Assistant
# Home Assistant keeps hourly long-term statistics (mean) for measurement
# sensors, normally for as long as it has run. On the first start the panel
# asks for the last eight weeks of the Sungrow's load / PV / grid / battery
# sensors and lays each hour down as two half-hour samples — enough for the
# weekday half-hour medians to be useful on day one. Its own 5-minute
# samples always win (INSERT OR IGNORE), and it runs once.
BACKFILL_KEY = "energy:backfilled"
BACKFILL_WEEKS = 8


def _stat_start(v) -> datetime | None:
    try:
        if isinstance(v, (int, float)):
            return datetime.fromtimestamp(v / 1000 if v > 1e11 else v, db.UTC)
        return datetime.fromisoformat(str(v).replace("Z", "+00:00")).astimezone(db.UTC)
    except (TypeError, ValueError, OSError):
        return None


def fetch_statistics(config: dict, ids: list[str], start: datetime, end: datetime) -> dict:
    """{statistic_id: [{start, mean}]} hourly, power converted to W."""
    import json as _json
    import assist
    base, token = assist._resolve(config)
    ws = assist._ws_connect(assist._ws_url(base), timeout=60)
    try:
        err = assist._authenticate(ws, token)
        if err:
            raise RuntimeError(err)
        ws.send(_json.dumps({
            "id": 1, "type": "recorder/statistics_during_period",
            "start_time": start.astimezone(db.UTC).isoformat(),
            "end_time": end.astimezone(db.UTC).isoformat(),
            "statistic_ids": ids, "period": "hour", "types": ["mean"],
            "units": {"power": "W"},
        }))
        while True:
            msg = assist._recv_json(ws)
            if msg is False:
                raise RuntimeError("Home Assistant closed the connection")
            if isinstance(msg, dict) and msg.get("id") == 1 and msg.get("type") == "result":
                if not msg.get("success"):
                    raise RuntimeError(str((msg.get("error") or {}).get("message") or "statistics refused"))
                return msg.get("result") or {}
    finally:
        try:
            ws.close()
        except Exception:                   # noqa: BLE001
            pass


def backfill(config: dict, tile: dict, now: datetime | None = None, fetch=None) -> int:
    """Lay down the last eight weeks from HA's hourly statistics. Returns
    how many samples were added (0 if already done)."""
    if db.get_json_setting(BACKFILL_KEY):
        return 0
    import ha
    now = (now or datetime.now(db.UTC)).astimezone(db.UTC)
    ents = ha.solar_entities(tile)
    ids = [e for e in (ents.get(k) for k in ("load_power", "pv_power", "grid_power",
                                              "battery_power", "battery_level")) if e]
    if not ids:
        db.set_json_setting(BACKFILL_KEY, {"at": db.utc_now_iso(), "added": 0, "note": "no sensors"})
        return 0
    stats = (fetch or fetch_statistics)(config, ids, now - timedelta(weeks=BACKFILL_WEEKS), now)
    hours: dict = {}
    for key in ("load_power", "pv_power", "grid_power", "battery_power", "battery_level"):
        for point in stats.get(ents.get(key) or "", []) or []:
            t = _stat_start(point.get("start"))
            if t is None or point.get("mean") is None:
                continue
            hours.setdefault(t, {})[key] = float(point["mean"])
    added = 0
    conn = db.connect()
    with conn:
        for t, v in hours.items():
            batt = v.get("battery_power")
            if batt is not None and tile.get("invert_battery"):
                batt = -batt
            grid = v.get("grid_power")
            if grid is not None and tile.get("invert_grid"):
                grid = -grid
            load = v.get("load_power")
            if load is None and None not in (v.get("pv_power"), grid, batt):
                load = v["pv_power"] - grid - batt
            for half in (0, 30):
                ts = db.to_utc_iso(t + timedelta(minutes=half))
                cur = conn.execute(
                    "INSERT OR IGNORE INTO energy_samples(ts, load_w, pv_w, battery_w, soc) VALUES(?,?,?,?,?)",
                    (ts, load, v.get("pv_power"), batt, v.get("battery_level")))
                added += cur.rowcount
    db.set_json_setting(BACKFILL_KEY, {"at": db.utc_now_iso(), "added": added, "hours": len(hours)})
    return added
