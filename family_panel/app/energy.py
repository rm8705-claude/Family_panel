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
import math
import time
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
# The car is "seen" when the last 15 minutes sit at least this far above the
# usual load AND the extra matches one of the charger's steps closely and
# steadily. At 240 V the steps are 1.44 / 1.92 / 2.40 kW, 0.48 kW apart, so a
# match within 0.22 kW is unambiguous, and an aircon pulling 1.6 or 2.2 kW
# (which a loose match would happily call 6 or 10 A) doesn't qualify.
DETECT_EXCESS_W = 850
DETECT_TOL_KW = 0.15           # the fallback (no start seen) has to match closely
DETECT_SPREAD_KW = 0.35


def _cfg_amps(config: dict) -> list[int]:
    raw = str(config.get("ev_amps") or "6,8,10")
    out = sorted({int(x) for x in raw.replace(" ", "").split(",") if x.isdigit() and 4 <= int(x) <= 32})
    return out or [6, 8, 10]


def ev_kw(amps: int, config: dict | None = None) -> float:
    return amps * float((config or {}).get("ev_volts") or VOLTS) / 1000


CAL_KEY = "energy:calibration"   # what calibrate() learned from this house's own nights


def _calibration() -> dict:
    return db.get_json_setting(CAL_KEY) or {}


def _capacity_cfg(config: dict) -> float:
    try:
        return float(config.get("battery_kwh") or 30)
    except (TypeError, ValueError):
        return 30.0


def _capacity(config: dict) -> float:
    """The battery's size: the option, corrected by what a percent has
    actually been delivering at night once that has been measured."""
    return _capacity_cfg(config) * float(_calibration().get("cap") or 1.0)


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
STEP_TOL_KW = 0.2            # how close a jump must be to a charger step (they're 0.48 apart)
STEP_LEVEL_TOL_KW = 0.3      # and the stretch must sit at about that step above where it started
MIN_CHARGE_SAMPLES = 6       # half an hour at least


def find_stretches(rows: list, config: dict | None = None) -> list[dict]:
    """Car-charging stretches: a jump of one charger step (within 5 or 10
    minutes), then at least half an hour whose level sits at about that step
    above where it started — steady, the way a car charger is and an
    inverter aircon isn't. [{amps, ts: [...]}]"""
    amps_list = _cfg_amps(config or {})
    steps = [ev_kw(a, config) for a in amps_list]
    found_list, i, n = [], 1, len(rows)

    def gap(x, y):
        return _local(rows[y]["ts"]) - _local(rows[x]["ts"])

    while i < n:
        b = rows[i]
        if b["load_w"] is None:
            i += 1
            continue
        found = None
        for back in (1, 2):                       # a car can ramp over two samples
            if i - back < 0 or rows[i - back]["load_w"] is None:
                continue
            if gap(i - back, i) > timedelta(minutes=5 * back + 2):
                continue
            pre = rows[i - back]["load_w"] / 1000
            jump = b["load_w"] / 1000 - pre
            step = next((st for st in steps if abs(jump - st) <= STEP_TOL_KW), None)
            if step is not None:
                found = (pre, step)
                break
        if not found:
            i += 1
            continue
        pre, step = found
        floor = pre + step - 0.6                  # still carrying the car
        j, run = i, []
        while j < n and rows[j]["load_w"] is not None and rows[j]["load_w"] / 1000 >= floor:
            if j > i and gap(j - 1, j) > timedelta(minutes=7):
                break
            run.append(j)
            j += 1
        levels = sorted(rows[x]["load_w"] / 1000 - pre for x in run)
        steady = levels and abs(levels[len(levels) // 2] - step) <= STEP_LEVEL_TOL_KW
        if len(run) >= MIN_CHARGE_SAMPLES and steady:
            found_list.append({"amps": amps_list[steps.index(step)], "ts": [rows[x]["ts"] for x in run]})
            i = j
        else:
            i += 1
    return found_list


CAR_LOG_KEY = "energy:car_log"   # [[since, off], ...] as told on the car sheet
CAR_LOG_KEEP = 200


def _told_plugged() -> list[tuple[str, str]]:
    """When the household has said the car was plugged in, as UTC strings."""
    out = [(a, b) for a, b in (db.get_json_setting(CAR_LOG_KEY) or []) if a and b]
    st = db.get_json_setting("energy:car") or {}
    if st.get("plugged") and st.get("since"):
        out.append((st["since"], "9999"))
    return out


def car_loads(rows: list, config: dict | None = None) -> dict:
    """{ts: kW} the car took — only stretches that are surely the car. An
    aircon can step up by exactly one charger setting and hold it, and
    calling that "the car" drops real house use out of the usual. So with a
    charging schedule set, a stretch counts when it's mostly inside the
    schedule or the household said the car was plugged in; anything else
    stays house load. Without a schedule there's only the shape to go on."""
    sch, told, out = car_schedule(config or {}), _told_plugged(), {}
    for st in find_stretches(rows, config):
        ts = st["ts"]
        sure = sch is None or any(a <= ts[-1] and ts[0] <= b for a, b in told) or \
            sum(_wrap_in(_local(x), sch) for x in ts) * 2 > len(ts)
        if sure:
            for x in ts:
                out[x] = ev_kw(st["amps"], config)
    return out


def ev_stretches(rows: list, config: dict | None = None) -> set:
    """The timestamps that surely belong to the car."""
    return set(car_loads(rows, config))



FIRST_CAR_KEY = "energy:first_car"


def first_car_date(config: dict | None) -> str | None:
    """The day the car was first charged here ("YYYY-MM-DD"): the add-on
    option ev_first_charge, else the first day the panel saw it. Before it
    there's no car in the history, so nothing there is filtered out as "car"
    — a bedroom aircon that happens to look like a charger stays in."""
    own = str((config or {}).get("ev_first_charge") or "").strip()
    if own:
        try:
            return datetime.strptime(own, "%Y-%m-%d").strftime("%Y-%m-%d")   # "2026-12-5" -> "2026-12-05"
        except ValueError:
            log.warning("ev_first_charge %r isn't a YYYY-MM-DD date — ignored", own)
    return (db.get_json_setting(FIRST_CAR_KEY) or {}).get("date")


def _night_of(t: datetime) -> str:
    """The evening a moment belongs to: before noon it's last night's."""
    return (t - timedelta(days=1) if t.hour < 12 else t).strftime("%Y-%m-%d")


def _weekend(t: datetime) -> bool:
    """Saturday and Sunday, by the clock: Friday evening is still a working
    week's evening and Monday morning a working morning."""
    return t.weekday() >= 5


NIGHT_HOURS = set(range(16, 24)) | set(range(0, 11))   # where "similar nights" apply


# Overnight is planned at the MIDDLE of nights like tonight (similar
# temperature): the two-aircon nights at the top end are about a week in a
# month, and planning every night as one of them cried wolf (the household's
# call, Dec 2026). Without a temperature to match on, it stays at the upper
# quarter of all nights: then a mild night and a hot one can't be told apart.
NIGHT_Q = 0.5
NIGHT_Q_ALL = 0.75
NIGHT_MIN_COVER = 0.6        # a night counts once 60 % of its half-hours have readings


def _q(vals: list, q: float) -> float:
    v = sorted(vals)
    return v[min(len(v) - 1, int(q * len(v)))]


def night_coverage(rows: list) -> set:
    """Evenings with readings for at least 60 % of their overnight half-hours
    — a patchy night can't stand in for a whole one."""
    slots = {}
    for r in rows:
        if r["load_w"] is None:
            continue
        t = _local(r["ts"])
        if t.hour in NIGHT_HOURS:
            slots.setdefault(_night_of(t), set()).add(_slot(t))
    need = NIGHT_MIN_COVER * len(NIGHT_HOURS) * 60 / SLOT_MIN
    return {d for d, ss in slots.items() if len(ss) >= need}


def _night_means(rows: list, car: dict) -> dict:
    """{(evening, slot): (weekend?, mean kW)} for the overnight half-hours,
    the car's share taken off."""
    acc = {}
    for r in rows:
        if r["load_w"] is None:
            continue
        t = _local(r["ts"])
        if t.hour in NIGHT_HOURS:
            acc.setdefault((_night_of(t), _slot(t)), [_weekend(t), []])[1].append(
                max(0.0, r["load_w"] / 1000 - car.get(r["ts"], 0.0)))
    return {k: (w, sum(v) / len(v)) for k, (w, v) in acc.items()}


CORE_SLOTS = [s % 48 for s in range(42, 58)]     # 9 pm to 5 am


def _night_profile(nm: dict, nights: set, q: float) -> dict:
    """The load to PLAN on: {(weekend?, slot): kW} and {slot: kW}. The shape
    is the average of those nights; its size is set so the whole night comes
    to the q-th of their totals. (Taking the middle of each half-hour and
    adding those up loses any load that cycles: an aircon on 40 % of the
    time is "off" in the middle of every half-hour.)"""
    by, wk = {}, {}
    for (d, sl), (w, kw) in nm.items():
        if d in nights:
            by.setdefault(sl, []).append(kw)
            wk.setdefault((w, sl), []).append(kw)
    prof = {sl: sum(v) / len(v) for sl, v in by.items() if len(v) >= 2}
    prof.update({k: sum(v) / len(v) for k, v in wk.items() if len(v) >= 2})
    ratios = []
    for d in nights:
        got = want = n = 0
        for sl in CORE_SLOTS:
            w, kw = nm.get((d, sl), (None, None))
            e = prof.get((w, sl), prof.get(sl))
            if kw is not None and e is not None:
                got, want, n = got + kw, want + e, n + 1
        if n >= 12 and want > 0:
            ratios.append(got / want)
    size = _q(ratios, q) if q > 0.5 else median(ratios) if ratios else 1.0
    return {k: v * size for k, v in prof.items()}


def baseline(now: datetime, weeks: int = 8, config: dict | None = None,
             nights: set | None = None, rows: list | None = None) -> dict:
    """{(weekday, slot): kW} median house load, and {slot: kW} for any day —
    learned from car-free time only (see ev_stretches) — and {"night":
    {slot: kW}} for the overnight half-hours: the MIDDLE over `nights`
    (evenings of similar temperature) or, without them, the UPPER QUARTER
    over all well-covered nights (see NIGHT_Q)."""
    by_day, by_slot, day_dates, by_night, night_dates = {}, {}, {}, {}, {}
    by_wk, wk_dates = {}, {}
    rows = rows if rows is not None else _rows(now - timedelta(weeks=weeks))
    covered = night_coverage(rows)
    use_nights = (nights & covered) if nights else covered
    first = first_car_date(config)
    car = car_loads([r for r in rows if _local(r["ts"]).strftime("%Y-%m-%d") >= first], config) if first else {}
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
        if t.hour in NIGHT_HOURS and _night_of(t) in use_nights:
            by_night.setdefault(_slot(t), []).append(r["load_w"] / 1000)
            night_dates.setdefault(_slot(t), set()).add(_night_of(t))
            # weekends apart: a Saturday evening against Saturday and
            # Sunday evenings, a Monday morning against weekday mornings
            wk = (_weekend(t), _slot(t))
            by_wk.setdefault(wk, []).append(r["load_w"] / 1000)
            wk_dates.setdefault(wk, set()).add(_night_of(t))
    # a weekday half-hour is trusted once it has been seen on two days or more
    nm = _night_means([r for r in rows if r["ts"] < cutoff], car)
    return {"plan": _night_profile(nm, use_nights, NIGHT_Q if nights else NIGHT_Q_ALL),
            "day_mean": {k: sum(v) / len(v) for k, v in by_day.items() if len(v) >= 3 and len(day_dates[k]) >= 2},
            "day": {k: median(v) for k, v in by_day.items() if len(v) >= 3 and len(day_dates[k]) >= 2},
            "slot": {k: median(v) for k, v in by_slot.items() if v},
            "night": {k: _q(v, NIGHT_Q if nights else NIGHT_Q_ALL) for k, v in by_night.items()
                      if len(v) >= 3 and len(night_dates[k]) >= 2},
            "night_wk": {k: _q(v, NIGHT_Q if nights else NIGHT_Q_ALL) for k, v in by_wk.items()
                         if len(v) >= 3 and len(wk_dates[k]) >= 2},
            "covered_nights": covered}


def normal_kw(base: dict, when: datetime) -> float | None:
    """The TYPICAL load at `when` (middle readings) — what a jump is judged
    against when looking for the car. Planning uses _kw_at, which counts
    loads that come and go. Typical is: overnight, from nights like tonight (similar
    temperature — the bedroom aircons) when there are some; else that
    weekday's half-hour; else that half-hour on any day."""
    if when.hour in NIGHT_HOURS:
        # weekend or weekday nights like tonight first, then all of them
        v = (base.get("night_wk") or {}).get((_weekend(when), _slot(when)))
        if v is None:
            v = (base.get("night") or {}).get(_slot(when))
        if v is not None:
            return v
    v = base["day"].get((when.weekday(), _slot(when)))
    return v if v is not None else base["slot"].get(_slot(when))


# ------------------------------------------------------- warm nights
# Overnight use swings with the bedroom aircons: ~13 kWh on a mild night,
# 19–28 on a hot one (the household's Oct–Nov Sungrow reports). A median
# over every night would plan a hot night as a mild one — the unsafe way.
# So tonight is compared with nights of similar temperature.
NIGHT_TEMP_TOL = (1.5, 2.5)      # °C: try close first, widen once
MIN_SIMILAR_NIGHTS = 4


def night_temps(fc: dict | None) -> dict:
    """{evening date: mean temperature at 19:00…06:00} from the forecast store
    (which carries the last 60 days as well as the next three)."""
    if not fc:
        return {}
    acc = {}
    for k, v in fc.get("hours", {}).items():
        if v.get("temp") is None:
            continue
        try:
            t = datetime.strptime(k, "%Y-%m-%dT%H:%M")
        except ValueError:
            continue
        if t.hour >= 19 or t.hour <= 6:              # hour-ending 19:00 … 06:00
            acc.setdefault(_night_of(t), []).append(float(v["temp"]))
    return {d: sum(v) / len(v) for d, v in acc.items() if len(v) >= 10}


def similar_nights(fc: dict | None, tonight: str, have: set) -> tuple[set, float | None, float]:
    """(evening dates like tonight among those with history, tonight's
    temperature, the tolerance used). Empty set when there aren't enough."""
    temps = night_temps(fc)
    t0 = temps.get(tonight)
    if t0 is None:
        return set(), None, 0.0
    for tol in NIGHT_TEMP_TOL:
        hit = {d for d, t in temps.items() if d != tonight and d in have and abs(t - t0) <= tol}
        if len(hit) >= MIN_SIMILAR_NIGHTS:
            return hit, t0, tol
    return set(), t0, 0.0


def solar_takes_over(now: datetime, sunrise: str | None = None,
                     sunrises: dict | None = None) -> datetime:
    """Tomorrow's (or this morning's) time PV first covers the house load:
    the median over the last fortnight, else that morning's sunrise + 90
    minutes (sunrises: {"YYYY-MM-DD": "HH:MM"})."""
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
        def at(day):
            raw = (sunrises or {}).get(day.strftime("%Y-%m-%d")) or sunrise or "05:00"
            try:
                h, mm = (int(x) for x in str(raw).split(":"))
            except ValueError:
                h, mm = 5, 0
            return h * 60 + mm + 90
        m = at(now)
        if now.hour * 60 + now.minute >= m:
            m = at(now + timedelta(days=1))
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
        "hourly": "shortwave_radiation,cloud_cover,temperature_2m",
        "past_days": 60, "forecast_days": 3, "timezone": "Australia/Brisbane"})
    r.raise_for_status()
    h = (r.json() or {}).get("hourly") or {}
    hours = {}
    for i, t in enumerate(h.get("time") or []):
        try:
            rad = (h.get("shortwave_radiation") or [])[i]
            cloud = (h.get("cloud_cover") or [])[i]
            temp = (h.get("temperature_2m") or [None] * (i + 1))[i]
        except IndexError:
            continue
        if rad is not None:
            hours[t] = {"rad": float(rad), "cloud": cloud, "temp": temp}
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


PV_FORECAST_UNTIL_H = 12      # the morning factor isn't applied to the afternoon sun


def pv_forecast_w(fc: dict | None, k: float | None, t: datetime,
                  any_hour: bool = False) -> float | None:
    """Predicted PV at t. Each Open-Meteo value is the mean over the hour
    ending at its label, so it stands for that hour's middle; between two
    middles the value is drawn as a straight line — a morning ramp, not a
    staircase that jumps a whole hour's sun in at X:05. Mornings only,
    unless any_hour (the day-ahead outlook, which brings its own afternoon
    factor)."""
    if not fc or k is None:
        return None
    if t.hour >= PV_FORECAST_UNTIL_H and not any_hour:
        return 0.0
    hours = fc.get("hours", {})
    # the hour whose middle is at or just before t, and the one after
    x = t - timedelta(minutes=30)
    hb = x.replace(minute=0, second=0, microsecond=0)
    end1, end2 = hb + timedelta(hours=1), hb + timedelta(hours=2)
    v1, v2 = hours.get(_key(end1)), hours.get(_key(end2))
    if v1 is None and v2 is None:
        return None
    frac = (x - hb).total_seconds() / 3600
    r1 = v1["rad"] if v1 else v2["rad"]
    r2 = v2["rad"] if v2 else r1
    return k * (r1 + (r2 - r1) * frac)



def _morning(now: datetime) -> datetime:
    """The coming morning's date at midnight: today before noon, else tomorrow."""
    d = now if now.hour < 12 else now + timedelta(days=1)
    return d.replace(hour=0, minute=0, second=0, microsecond=0)


def forecast_takeover(base: dict, fc: dict | None, k: float | None, now: datetime,
                      morning: datetime | None = None) -> datetime | None:
    """First time on the given morning (default: the coming one) the
    forecast PV covers the usual load for 15 minutes running; None without
    a forecast. Noon if it never does."""
    if not fc or k is None:
        return None
    m = morning or _morning(now)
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
    return end



def dull_tomorrow(fc: dict | None, now: datetime, morning: datetime | None = None) -> dict | None:
    """The coming day's sunlight against the fortnight's usual (daily sums
    of radiation, so the roof factor cancels out)."""
    if not fc:
        return None
    sums = {}
    for k, v in fc.get("hours", {}).items():
        sums[k[:10]] = sums.get(k[:10], 0.0) + v["rad"]
    day = (morning or _morning(now)).strftime("%Y-%m-%d")
    # "usual" = the last fortnight (the store reaches back 60 days, which
    # would mix in another season's sun)
    since = (now - timedelta(days=14)).strftime("%Y-%m-%d")
    past = [v for d, v in sums.items() if since <= d < now.strftime("%Y-%m-%d")]
    if day not in sums or len(past) < 5:
        return None
    usual = median(past)
    ratio = sums[day] / usual if usual else 1.0
    word = "today" if day == now.strftime("%Y-%m-%d") else "tomorrow"
    return {"ratio": round(ratio, 2), "dull": ratio < 0.5, "day": word}


# ---------------------------------------------------------------- the plan
# An unknown half-hour, until there's history. ~1 kW: the household's own
# Sungrow reports (Oct–Nov 2026) put an ordinary night at ~13 kWh of battery
# over the ~12 h from sunset to solar take-over, evening cooking included —
# 0.6 kW would have been optimistic.
DEFAULT_KW = 1.0


LIVE_TAU_H = 3.0             # how slowly the load right now fades back to the usual
LIVE_TAU_HI_H = 8.0          # ... in the cautious version: a hot night stays hot
BUFFER = {"lo": 0.85, "mid": 1.0, "hi": 1.25}      # until calibrate() has measured it


def _kw_at(base: dict, t: datetime) -> float:
    """The house load to plan on at t: the average of nights like this one
    (or of that weekday's half-hour), sized by base["scale"], plus what the
    house is drawing over its usual right now (base["live"]), fading out."""
    kw = None
    if t.hour in NIGHT_HOURS:
        prof = base.get("plan") or {}
        kw = prof.get((_weekend(t), _slot(t)), prof.get(_slot(t)))
        if kw is not None:
            kw *= base.get("scale", 1.0)
    if kw is None:
        kw = (base.get("day_mean") or {}).get((t.weekday(), _slot(t)))
    if kw is None:
        kw = normal_kw(base, t)
    if kw is None:
        kw = DEFAULT_KW
    live = base.get("live")
    if live and t >= live["at"]:
        kw = max(0.3 * kw, kw + live["kw"] * math.exp(-(t - live["at"]).total_seconds() / 3600 / live["tau"]))
    return kw


def _variant(base: dict, which: str) -> dict:
    """The same night three ways: "mid" (expected), "hi" (a heavy one — what
    the car's share is worked out on) and "lo" (a light one). The sizes come
    from how this house's past nights compared with the plan."""
    cal = _calibration()
    out = {**base, "scale": float(cal.get(which) or BUFFER[which])}
    live = base.get("live")
    if live:
        kw = max(0.0, live["kw"]) if which == "hi" else live["kw"]
        out["live"] = {**live, "kw": kw,
                       "tau": LIVE_TAU_HI_H if which == "hi" else float(cal.get("tau") or LIVE_TAU_H)}
    return out


def live_extra(config: dict, base: dict, now: datetime, seen: dict | None) -> dict | None:
    """What the house is drawing over (or under) its usual, averaged over the
    last hour so a cycling aircon or a kettle doesn't swing it, the car taken
    off. Under the usual counts half: a quiet hour is a weaker promise than a
    busy one is a warning."""
    rows = [r for r in _rows(now - timedelta(hours=4)) if r["load_w"] is not None]
    car = car_loads(rows, config)
    last = rows[-1]["ts"] if rows else None
    for st in find_stretches(rows, config):
        if st["ts"][-1] != last:             # a step that has since gone off: not running now
            car.update({x: ev_kw(st["amps"], config) for x in st["ts"]})
    since = db.to_utc_iso((now - timedelta(minutes=61)).astimezone(db.UTC))
    now_ts = db.to_utc_iso(now.astimezone(db.UTC))
    trust = seen and (seen.get("how") == "manual" or car_schedule(config) is None)
    diff = []
    for i, r in enumerate(rows):
        if not since <= r["ts"] <= now_ts:
            continue
        kw = r["load_w"] / 1000
        c = car.get(r["ts"], 0.0)
        if not c and trust and i >= len(rows) - 3:
            step = ev_kw(seen["amps"], config)
            c = step if kw >= step else 0.0
        diff.append(max(0.0, kw - c) - _kw_at({**base, "live": None}, _local(r["ts"])))
    if len(diff) < 3:
        return None
    kw = sum(diff) / len(diff)
    return {"at": now, "kw": kw if kw > 0 else kw / 2, "tau": LIVE_TAU_H}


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
    """The car. First choice: a charging stretch that's still going — the
    jump when it started, measured against the minutes just before, which
    is what tells a charger from an aircon (a quieter or busier house
    doesn't move it). Fallback, for a charge already under way when the
    panel started: the last 15 minutes steadily above usual by very nearly
    one charger step."""
    recent = _rows(now - timedelta(hours=4))
    if recent:
        last = recent[-1]["ts"]
        fresh = _local(last) >= now - timedelta(minutes=12)
        for st in reversed(find_stretches(recent, config)):
            if fresh and st["ts"][-1] == last:
                return {"amps": st["amps"], "excess_kw": round(ev_kw(st["amps"], config), 2), "how": "start"}
    rows = _rows(now - timedelta(minutes=16))
    if len(rows) < 3:
        return None
    excess = []
    for r in rows[-3:]:
        n = normal_kw(base, _local(r["ts"]))
        if r["load_w"] is None or n is None:
            return None
        excess.append(r["load_w"] / 1000 - n)
    if min(excess) * 1000 < DETECT_EXCESS_W or max(excess) - min(excess) > DETECT_SPREAD_KW:
        return None
    avg = sum(excess) / len(excess)
    amps = min(_cfg_amps(config), key=lambda a: abs(ev_kw(a, config) - avg))
    if abs(ev_kw(amps, config) - avg) > DETECT_TOL_KW:
        return None                          # something else is on (aircon, oven)
    return {"amps": amps, "excess_kw": round(avg, 2), "how": "level"}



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


def _days(now: datetime) -> tuple[int, int]:
    """(days with any history, days with live 5-minute data)."""
    per = {}
    for r in _rows(now - timedelta(days=60)):
        d = _local(r["ts"]).date()
        per[d] = per.get(d, 0) + 1
    return len(per), sum(1 for v in per.values() if v >= 100)


def _runs_out(base, fc, k, avail, amps, config, start, until) -> datetime | None:
    """When the battery would reach its reserve with the car on at `amps`
    from `start` — counting the forecast sun, like the plan does. None if it
    lasts to `until`."""
    t, left = start, avail
    while t < until:
        pv = (pv_forecast_w(fc, k, t) or 0.0) / 1000
        left -= max(0.0, _kw_at(base, t) + ev_kw(amps, config) - pv) / INVERTER_EFF * 5 / 60
        if left <= 0:
            return t
        t += timedelta(minutes=5)
    return None


# ------------------------------------------------------- the day ahead
# During the day the battery % on its own says little about tonight: the
# roof may still put 10 kWh in, or a 9 kW aircon may take it straight back
# out. outlook() runs the rest of the day forward in 5-minute steps —
# forecast sun (learned from this roof, nudged by what the panels are
# making right now) against the house's usual load for each half-hour —
# to the evening hand-over (the sun no longer covering the house), then
# plans tonight from that battery level. When the house is busy right now
# (oven, dryer, aircon) there's a second version with that extra load
# running until sunset. With the car on, when to unplug so tonight is
# still covered; with the battery going to fill and spill to the grid
# anyway, whether the car can take it now instead.
#
# Worked out at most every 15 minutes and held in memory only — nothing is
# written, so it costs the Pi's SD card nothing.
OUTLOOK_EVERY_S = 15 * 60
OUTLOOK_HOURS = (6, 18)          # from 6 am until 6 pm
PM_HOURS = range(13, 18)         # hours (ending) for the afternoon roof factor
PM_FALLBACK = 0.8                # morning factor, trimmed, until afternoons are learned
CHARGE_EFF = 0.95                # roof -> battery
EXTRA_MIN_KW = 0.8               # less than this above usual isn't "busy"
NOWCAST_HOURS = 2.0              # how far ahead the panels' own reading counts
EVENING_LATEST_H = 20
_OUTLOOK = {"at": float("-inf"), "key": None, "data": None}


def roof_factor_pm(fc: dict | None, now: datetime, rows: list | None = None) -> float | None:
    """Afternoon watts per W/m² — panels facing east make less of the same
    afternoon sunlight than of the morning's. Only from hours when the
    battery still had room (under 95 % throughout), so the inverter wasn't
    throttling the roof. None until there are five good hours."""
    if not fc:
        return None
    since = db.to_utc_iso((now - timedelta(days=15)).astimezone(db.UTC))
    by = {}
    for r in rows if rows is not None else _rows(now - timedelta(days=15)):
        if r["ts"] < since or r["pv_w"] is None or r["soc"] is None:
            continue
        by.setdefault(_key(_hour_end(_local(r["ts"]))), []).append(r)
    ratios = []
    for k_, v in fc.get("hours", {}).items():
        try:
            end = datetime.strptime(k_, "%Y-%m-%dT%H:%M").replace(tzinfo=db.LOCAL_TZ)
        except ValueError:
            continue
        if end >= now or end.hour not in PM_HOURS or v["rad"] < K_MIN_RAD:
            continue
        rs = by.get(k_)
        if not rs or len(rs) < 2 or max(r["soc"] for r in rs) >= 95:
            continue
        avg = sum(r["pv_w"] for r in rs) / len(rs)
        if avg < 100:                    # inverter off / no data, not a dim roof
            continue
        ratios.append(avg / v["rad"])
    return median(ratios) if len(ratios) >= 5 else None


def _k_at(t: datetime, k_am: float, k_pm: float) -> float:
    """Morning factor until 11, afternoon from 1 pm, blended between."""
    h = t.hour + t.minute / 60
    if h <= 11:
        return k_am
    if h >= 13:
        return k_pm
    return k_am + (k_pm - k_am) * (h - 11) / 2


def _nowcast(fc, k_am, k_pm, recent: list) -> float:
    """What the panels are making now against what the forecast said for
    now (last 15 minutes): a cloud bank the forecast missed. 1.0 when it
    can't tell — no readings, a dim hour, or a nearly full battery (the
    inverter may be holding the roof back)."""
    rs = [r for r in recent if r["pv_w"] is not None][-3:]
    if len(rs) < 3 or any(r["soc"] is None or r["soc"] >= 95 for r in rs):
        return 1.0
    want = []
    for r in rs:
        t = _local(r["ts"])
        want.append(pv_forecast_w(fc, _k_at(t, k_am, k_pm), t, any_hour=True))
    if any(w is None for w in want) or sum(want) / len(want) < 300:
        return 1.0
    return max(0.2, min(1.5, sum(r["pv_w"] for r in rs) / sum(want)))


def _run_day(base: dict, pv_at, config: dict, soc: float, start: datetime, free,
             extra_kw: float = 0.0, car_kw: float = 0.0, car_until: datetime | None = None,
             car_from: datetime | None = None, car_gap: tuple | None = None) -> dict:
    """The battery from `start` to the evening hand-over, 5 minutes at a
    time. The sun serves the house first; what's over charges the battery
    (then goes to the grid once it's full); a shortfall comes out of the
    battery, except in the free window (the Sungrow leaves it alone then,
    and the car's draw there is free grid power, not the battery's sun)."""
    cap, res = _capacity(config), _reserve(config)
    e, floor = soc / 100 * cap, res / 100 * cap
    t, run, export, full_at, low_at = start, 0, 0.0, None, None
    stop = start.replace(hour=EVENING_LATEST_H, minute=0, second=0, microsecond=0)
    h = 5 / 60
    while t < stop:
        pv = pv_at(t) / 1000
        usual = _kw_at(base, t)
        # in the free window the car runs on free grid power: the battery
        # keeps the sun (the panel already sends the car there to charge)
        car_on = car_until and t < car_until and (car_from is None or t >= car_from) and not free(t) \
            and not (car_gap and car_gap[0] <= t < car_gap[1])
        load = usual + extra_kw + (car_kw if car_on else 0.0)
        net = pv - load
        if net >= 0:
            put = min(max(0.0, cap - e), net * CHARGE_EFF * h)
            e += put
            export += net * h - put / CHARGE_EFF
            if full_at is None and e >= cap * 0.99:
                full_at = t
        elif not free(t):
            e += net / INVERTER_EFF * h
            if e <= floor:
                e = floor
                low_at = low_at or t
        run = run + 1 if (t.hour >= 14 and pv < usual) else 0
        if run >= 3:
            stop = t - timedelta(minutes=10)
            break
        t += timedelta(minutes=5)
    return {"soc": e / cap * 100, "at": stop, "export_kwh": export,
            "full_at": full_at, "low_at": low_at}


def _tonight(config: dict, base: dict, fc, k, soc: float, at: datetime, until: datetime) -> dict:
    """Tonight from an evening battery level: what's spare after the house,
    and the car setting that uses it."""
    cap, res = _capacity(config), _reserve(config)
    avail = max(0.0, (soc - res) / 100 * cap)
    base = _variant(base, "hi")                # the car only gets what a heavy night leaves
    need = house_need_kwh(base, at, until, fc, k)
    spare = avail - need
    hours = max(0.0, (until - at).total_seconds() / 3600)
    out = {"spare_kwh": round(spare, 1), "need_kwh": round(need, 1), "amps": None,
           "all_night": False, "hours": None, "car_kwh": 0.0, "runs_out": None}
    if spare < 0:
        ro = _runs_out(base, fc, k, avail, 0, config, at, until)
        out["runs_out"] = _hhmm(ro) if ro else None
    if spare <= 0.3:
        return out
    amps = _cfg_amps(config)
    fits = [a for a in amps if spare / (ev_kw(a, config) / INVERTER_EFF) >= hours]
    if fits:
        a = max(fits)
        out.update(amps=a, all_night=True, hours=round(hours, 1),
                   car_kwh=round(hours * ev_kw(a, config), 1))
    else:
        a = min(amps)
        hrs = spare / (ev_kw(a, config) / INVERTER_EFF)
        out.update(amps=a, hours=round(hrs, 1), car_kwh=round(hrs * ev_kw(a, config), 1))
    return out


def _evening_guess(base: dict, fc, k, now: datetime) -> datetime:
    """When the sun stops covering the usual load this afternoon — the first
    5-minute step the forecast falls below it — or 5:30 pm without one."""
    t, end = now, now.replace(hour=EVENING_LATEST_H, minute=0, second=0, microsecond=0)
    while fc and k and t < end:
        pv = pv_forecast_w(fc, k, t, any_hour=True)
        if pv is None:
            break
        if pv / 1000 < _kw_at(base, t):
            return t
        t += timedelta(minutes=5)
    return max(now, now.replace(hour=17, minute=30, second=0, microsecond=0))


def tonight_plan(config: dict, base: dict, fc, k, soc: float | None, now: datetime,
                 until: datetime, ol: dict | None, solar_now: bool) -> dict | None:
    """Tonight, always answered — afternoon, evening or the small hours: the
    battery at the evening hand-over (the day-ahead outlook's figure when it
    has one; with the sun covering the house and no outlook, today's level
    held until the forecast sun drops below the usual load — a floor, the
    roof may add more), what the house usually takes from then until the
    morning hand-over — expected, and on a heavy or a light night — and for
    each charger current whether the car can be on all night or until when,
    from what a heavy night would leave."""
    if soc is None:
        return None
    if ol and ol.get("evening"):
        at, s, basis = _at_today(now, ol["evening"]), float(ol["soc"]), "outlook"
    elif solar_now and now.hour < EVENING_LATEST_H:
        at, s, basis = _evening_guess(base, fc, k, now), float(soc), "sun"
    else:
        at, s, basis = now, float(soc), "now"
    at = min(max(at, now), until)
    cap, res = _capacity(config), _reserve(config)
    avail = max(0.0, (s - res) / 100 * cap)
    mid, hi, lo = (_variant(base, w) for w in ("mid", "hi", "lo"))
    need = house_need_kwh(mid, at, until, fc, k)
    spare = avail - max(need, house_need_kwh(hi, at, until, fc, k))
    ends = {w: _runs_out(b, fc, k, avail, 0, config, at, until) for w, b in
            (("mid", mid), ("hi", hi), ("lo", lo))}
    # lasts: even on a heavy night. maybe: on the expected one. short: neither.
    state = "lasts" if spare >= 0 else "maybe" if not ends["mid"] else "short"
    out = {"state": state, "early": _hhmm(ends["hi"]) if ends["hi"] else None,
           "late": _hhmm(ends["lo"]) if ends["lo"] else None,
           "left_kwh": round(max(0.0, avail - need), 1),
           "from": _hhmm(at), "from_now": at <= now + timedelta(minutes=5), "until": _hhmm(until),
           "soc": round(s), "basis": basis, "spare_kwh": round(spare, 1), "need_kwh": round(need, 1),
           "runs_out": _hhmm(ends["mid"]) if ends["mid"] else None, "cars": []}
    hours = max(0.0, (until - at).total_seconds() / 3600)
    for a in _cfg_amps(config):
        draw = ev_kw(a, config) / INVERTER_EFF
        hrs = spare / draw if spare > 0.3 else 0.0
        all_night = spare > 0.3 and hrs >= hours
        h = min(hrs, hours)
        car_kwh = h * ev_kw(a, config)
        out["cars"].append({
            "amps": a, "all_night": all_night, "hours": round(h, 1),
            "stop_by": None if all_night or hrs <= 0 else _hhmm(at + timedelta(hours=hrs)),
            "car_kwh": round(car_kwh, 1),
            "pct": round(car_kwh * CHG_EFF / _car_usable(config) * 100)})
    return out


def car_schedule(config: dict) -> str | None:
    """The car's own charging schedule ("10:00-15:00"): it only draws inside
    it. None when it isn't set — the car could charge any time."""
    w = str(config.get("car_schedule") or "").strip()
    try:
        a, b = w.split("-")
        [int(x) for x in a.split(":") + b.split(":")]
        return w
    except ValueError:
        return None


def _sched_today(config: dict, now: datetime) -> tuple[datetime, datetime] | None:
    w = car_schedule(config)
    if not w:
        return None
    a, b = w.split("-")
    at = lambda s: now.replace(hour=int(s.split(":")[0]), minute=int(s.split(":")[1]), second=0, microsecond=0)
    return at(a), at(b)


def _sched_hours(config: dict) -> float | None:
    w = car_schedule(config)
    if not w:
        return None
    a, b = w.split("-")
    m = lambda s: int(s.split(":")[0]) * 60 + int(s.split(":")[1])
    return ((m(b) - m(a)) % (24 * 60)) / 60 or 24.0


def outlook(config: dict, soc: float, now: datetime, base_day: dict, rows: list,
            fc: dict | None, k_am: float | None, seen: dict | None, free_now: bool,
            sunrise: str | None = None, sunrises: dict | None = None,
            rain_near: bool = False) -> dict | None:
    """The rest of today and what it means for tonight (see above). None
    outside 6 am–6 pm, without a forecast, or once evening has come."""
    if soc is None or not fc or not (OUTLOOK_HOURS[0] <= now.hour < OUTLOOK_HOURS[1]):
        return None
    k_pm = roof_factor_pm(fc, now, rows)
    learned_pm = k_pm is not None
    if k_am is None and k_pm is None:
        return None
    if k_am is None:
        k_am = k_pm
    if k_pm is None:
        k_pm = k_am * PM_FALLBACK
    recent = [r for r in rows if r["ts"] >= db.to_utc_iso((now - timedelta(minutes=16)).astimezone(db.UTC))]
    nc = _nowcast(fc, k_am, k_pm, recent)

    def pv_at(t):
        v = pv_forecast_w(fc, _k_at(t, k_am, k_pm), t, any_hour=True) or 0.0
        w = max(0.0, 1 - (t - now).total_seconds() / 3600 / NOWCAST_HOURS)
        return v * (1 + (nc - 1) * w)

    fw = str(config.get("free_window") or "11:00-14:00")
    try:
        a_, b_ = fw.split("-")
        fh, fm = (int(x) for x in a_.split(":"))
        eh, em = (int(x) for x in b_.split(":"))
    except ValueError:
        fh, fm, eh, em = 11, 0, 14, 0
    f0 = now.replace(hour=fh, minute=fm, second=0, microsecond=0)
    f1 = now.replace(hour=eh, minute=em, second=0, microsecond=0)

    def free(t):
        return f0 <= t < f1

    # tonight's usual comes from nights like tonight
    today = now.strftime("%Y-%m-%d")
    sim, _, _ = similar_nights(fc, today, night_coverage(rows))
    base_t = baseline(now, config=config, nights=sim or None, rows=rows)
    morning = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    sun = forecast_takeover(base_t, fc, k_am, now, morning)
    if sun is None:
        sun = solar_takes_over(now, sunrise, sunrises)
        if sun.date() <= now.date():
            sun = sun + timedelta(days=1)
    until = min(sun, morning.replace(hour=fh, minute=fm))

    day = _run_day(base_day, pv_at, config, soc, now, free)
    if day["at"] <= now + timedelta(minutes=10):
        return None                                   # evening already: the plan has it

    def plan_night(d):
        return _tonight(config, base_t, fc, k_am, d["soc"], d["at"], until)

    def pack(d):
        return {"soc": round(d["soc"]), "evening": _hhmm(d["at"]),
                "low_at": _hhmm(d["low_at"]) if d["low_at"] else None, "tonight": plan_night(d)}

    def ok(d):
        return d["low_at"] is None and plan_night(d)["spare_kwh"] >= 0.3

    # The car is judged against the same day without it: on a night that is
    # short anyway (a hot one, the aircons on), a car that leaves the
    # evening battery where it would have been is not the problem — the sun
    # fills it either way — so it isn't told to unplug for it.
    base_spare = plan_night(day)["spare_kwh"]

    # When tonight is short anyway, a kWh of sun in the car is worth about
    # what it is in the battery: the battery's shortfall comes off the grid
    # after midnight at the same rate the car would pay later. So then the
    # car is only a problem if it makes the battery give out in the evening
    # peak (or during the day).
    try:
        peak_end = str(config.get("tariff_peak") or "16:00-21:00").split("-")[1]
    except IndexError:
        peak_end = "21:00"

    def car_ok(d):
        if d["low_at"] is not None and day["low_at"] is None:
            return False
        if d["low_at"] is not None and d["low_at"] < day["low_at"] - timedelta(minutes=15):
            return False
        tn = plan_night(d)
        sp = tn["spare_kwh"]
        if sp >= 0.3 or sp >= base_spare - 0.3:
            return True
        if base_spare < 0.3:
            ro = tn.get("runs_out")
            return not (ro and "12:00" <= ro < peak_end)
        return False

    out = {"at": _hhmm(now), "until": _hhmm(until), **pack(day),
           "full_at": _hhmm(day["full_at"]) if day["full_at"] else None,
           "export_kwh": round(day["export_kwh"], 1),
           "nowcast": round(nc, 2), "roof": "learned" if learned_pm else "rough",
           "extra_kw": None, "busy": None, "car": None, "charge_now": None}

    # the house right now against its usual
    load_now = [r["load_w"] / 1000 for r in recent if r["load_w"] is not None][-3:]
    car_kw = ev_kw(seen["amps"], config) if seen else 0.0
    if len(load_now) >= 2:
        extra = sum(load_now) / len(load_now) - _kw_at(base_day, now) - car_kw
        if extra >= EXTRA_MIN_KW:
            out["extra_kw"] = round(extra, 1)
            out["busy"] = pack(_run_day(base_day, pv_at, config, soc, now, free, extra_kw=extra))

    sch = _sched_today(config, now)
    # the car stops at the end of its schedule, or at sunset without one
    car_end = min(day["at"], sch[1]) if sch else day["at"]
    if seen:
        # the car on until sunset: still fine for tonight? if not, unplug when?
        withcar = _run_day(base_day, pv_at, config, soc, now, free, car_kw=car_kw, car_until=car_end)
        car = {"amps": seen["amps"], **pack(withcar), "ok": car_ok(withcar), "stop_by": None,
               "rain_near": bool(rain_near), "until": _hhmm(car_end)}
        # when the sun stops covering the house and the car (cloud, or just
        # the afternoon): from then the car is drawing on the battery
        t = now
        while t < car_end:
            if pv_at(t) / 1000 < _kw_at(base_day, t) + car_kw:
                car["sun_short_at"] = _hhmm(t)
                car["sun_short_now"] = t <= now + timedelta(minutes=5)
                break
            t += timedelta(minutes=5)
        if not car["ok"]:
            t = car_end - timedelta(minutes=15)
            while t > now:
                if car_ok(_run_day(base_day, pv_at, config, soc, now, free, car_kw=car_kw, car_until=t)):
                    if f0 <= t < f1:
                        t = min(f1, car_end)    # free power until then: no reason to stop sooner
                    car["stop_by"] = _hhmm(t)
                    break
                t -= timedelta(minutes=15)
            # stopping before the free window is a pause, not the end of the
            # day: from its start the car is on free power again, and maybe
            # on past it while the sun still has some over
            if car["stop_by"] and t < f0 < car_end:
                gap = (t, f0)
                u = car_end
                while u > f1 and not car_ok(_run_day(base_day, pv_at, config, soc, now, free, car_kw=car_kw,
                                                     car_until=u, car_gap=gap)):
                    u -= timedelta(minutes=15)
                car["pause"] = {"from": _hhmm(t), "to": _hhmm(f0), "until": _hhmm(max(u, min(f1, car_end))),
                                "free_until": _hhmm(f1)}
        out["car"] = car
    elif not free_now and day["full_at"] and day["export_kwh"] >= 1.0 and \
            (not sch or sch[0] <= now < sch[1]):
        # the battery fills and the rest goes to the grid: the car can have
        # some of it now — the highest setting that still leaves tonight covered
        for a in sorted(_cfg_amps(config), reverse=True):
            d = _run_day(base_day, pv_at, config, soc, now, free, car_kw=ev_kw(a, config), car_until=car_end)
            if ok(d):
                out["charge_now"] = {"amps": a, "soc": round(d["soc"])}
                break
    if sch and not seen and max(now, sch[0]) < car_end:
        # on a schedule and not charging yet: if it's plugged in for what's
        # left of today's window, does tonight stay covered? until when?
        st = car_state()
        a = int(st["amps"]) if st.get("amps") in _cfg_amps(config) else max(_cfg_amps(config))
        frm = max(now, sch[0])
        run = lambda end: _run_day(base_day, pv_at, config, soc, now, free, car_kw=ev_kw(a, config),
                                   car_from=frm, car_until=end)
        w = {"amps": a, "from": _hhmm(frm), "until": _hhmm(car_end), "ok": car_ok(run(car_end)), "stop_by": None}
        if not w["ok"]:
            t = car_end - timedelta(minutes=15)
            while t > frm:
                if car_ok(run(t)):
                    if f0 <= t < f1:
                        t = min(f1, car_end)
                    w["stop_by"] = _hhmm(t)
                    break
                t -= timedelta(minutes=15)
        out["car_window"] = w
    return out


# ------------------------------------------------------- the car, as told
# The load can't tell a car from an aircon for certain, so the household can
# say: plugged in (and at which current), or not — and roughly how full the
# car is (a 10 % slider). What they say beats what the load suggests. From
# the charge level the panel works out what filling it takes, how long at
# each current, how much tonight's battery can give, and what the rest
# would cost from the grid if cloud stops the battery refilling.
#
# One small write per press. The level moves on by itself while plugged
# in (current x time x charging losses), and "plugged in" clears itself
# once the car would be full or after MANUAL_MAX_H — not on a drop in
# load, because an aircon switching off looks just the same.
CAR_KEY = "energy:car"
CHG_EFF = 0.88                   # wall -> car battery at 6-10 A on a portable charger
MANUAL_MAX_H = 20
LEVEL_OVERRIDE_H = 12            # "not plugged in" outranks the load's guess this long


def _car_usable(config: dict) -> float:
    try:
        return max(10.0, float(config.get("car_battery_kwh") or 65))
    except (TypeError, ValueError):
        return 65.0


# Grid prices by time of day (an OVO plan on the Energex network, from the
# bill): peak and off-peak hours as set, the free window at 0, and every
# other hour "shoulder". Bills list the unit prices before GST.
TARIFF = (("peak", "tariff_peak", "16:00-21:00", "peak_c_per_kwh", 35.574),
          ("off-peak", "tariff_offpeak", "14:00-16:00", "offpeak_c_per_kwh", 38.9235))
SHOULDER_C = 49.0875             # import_c_per_kwh: every hour not named
DEMAND_C = 25.3151               # c per kW per day, on the month's highest peak-hours draw
GST = 1.10


def _num(config: dict, key: str, default: float) -> float:
    try:
        v = config.get(key)
        return max(0.0, float(default if v is None or v == "" else v))
    except (TypeError, ValueError):
        return default


def _gst(config: dict) -> float:
    return GST if config.get("tariff_add_gst", True) else 1.0


def _car_use(config: dict) -> float:
    """The car's average use, kWh per 100 km, as its trip computer shows it
    (battery side, so charging losses come off before it)."""
    try:
        return max(5.0, float(config.get("car_kwh_per_100km") or 16))
    except (TypeError, ValueError):
        return 16.0


def _rate_c(config: dict) -> float:
    """The shoulder (any other hour) price, GST in."""
    return round(_num(config, "import_c_per_kwh", SHOULDER_C) * _gst(config), 2)


def _tariff(config: dict) -> list[tuple[str, str, float]]:
    """[(name, "HH:MM-HH:MM", c a kWh with GST)], free window first."""
    g = _gst(config)
    out = [("free", str(config.get("free_window") or "11:00-14:00"), 0.0)]
    for name, wkey, wdef, ckey, cdef in TARIFF:
        out.append((name, str(config.get(wkey) or wdef), round(_num(config, ckey, cdef) * g, 2)))
    return out


def _wrap_in(t: datetime, window: str) -> bool:
    """Inside an HH:MM-HH:MM window, which may run past midnight."""
    try:
        a, b = window.split("-")
        a = int(a.split(":")[0]) * 60 + int(a.split(":")[1])
        b = int(b.split(":")[0]) * 60 + int(b.split(":")[1])
    except (ValueError, IndexError):
        return False
    n = t.hour * 60 + t.minute
    return a <= n < b if a <= b else (n >= a or n < b)


def tariff_band(config: dict, t: datetime) -> tuple[str, float]:
    for name, win, c in _tariff(config):
        if _wrap_in(t, win):
            return name, c
    return "shoulder", _rate_c(config)


def _bands_ahead(config: dict, now: datetime, hours: int = 24) -> list[dict]:
    """The price now and each change over the next day."""
    t = now.replace(second=0, microsecond=0)
    t -= timedelta(minutes=t.minute % 5)
    out, end = [], now + timedelta(hours=hours)
    while t < end:
        name, c = tariff_band(config, t)
        if not out or out[-1]["band"] != name:
            if out:
                out[-1]["until"] = _hhmm(t)
            out.append({"band": name, "c": c, "from": _hhmm(max(t, now))})
        t += timedelta(minutes=5)
    return out


def _fill_cost(config: dict, now: datetime, kwh: float, kw: float, battery_kwh: float) -> dict:
    """Charge kwh at kw from now with no sun: the free window costs nothing,
    the house battery's share goes next, the rest is bought at the price of
    the hour it's drawn. Whether any of it lands in peak hours (the demand
    charge) comes out too."""
    dt = 5 / 60
    left, bat, t = kwh, battery_kwh, now
    per: dict[str, dict] = {}
    peak_kw = 0.0
    sch = car_schedule(config)
    for _ in range(int(14 * 24 / dt)):
        if left <= 1e-6:
            break
        if sch and not _wrap_in(t, sch):
            t += timedelta(hours=dt)              # the car's schedule: idle
            continue
        e = min(left, kw * dt)
        band, c = tariff_band(config, t)
        if band != "free" and bat > 1e-6:
            take = min(e, bat)
            bat -= take
            per.setdefault("battery", {"kwh": 0.0, "cost": 0.0, "c": 0.0})["kwh"] += take
            e_grid = e - take
        else:
            e_grid = e
        if e_grid > 1e-6:
            b = per.setdefault(band, {"kwh": 0.0, "cost": 0.0, "c": c})
            b["kwh"] += e_grid
            b["cost"] += e_grid * c / 100
            if band == "peak":
                peak_kw = kw
        left -= e
        t += timedelta(hours=dt)
    order = ["battery", "free", "off-peak", "shoulder", "peak"]
    parts = [{"band": k, "kwh": round(per[k]["kwh"], 1), "c": per[k]["c"],
              "cost": round(per[k]["cost"], 2)} for k in order if k in per and per[k]["kwh"] >= 0.05]
    grid = sum(v["kwh"] for k, v in per.items() if k not in ("battery", "free"))
    demand = round(peak_kw * _num(config, "demand_c_per_kw_day", DEMAND_C) * _gst(config) * 30 / 100, 2) \
        if peak_kw else 0.0
    return {"parts": parts, "grid_kwh": round(grid, 1),
            "cost": round(sum(v["cost"] for v in per.values()), 2),
            "done_at": _hhmm(t), "done_days": (t.date() - now.date()).days,
            "demand_cost": demand}


def car_state() -> dict:
    return db.get_json_setting(CAR_KEY) or {}


def _ts(iso: str | None) -> datetime | None:
    if not iso:
        return None
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(db.LOCAL_TZ)
    except ValueError:
        return None


def car_soc_now(config: dict, st: dict, now: datetime) -> float | None:
    """The car's level: what was last said, moved on by the charging since."""
    if st.get("soc") is None:
        return None
    soc = float(st["soc"])
    if st.get("plugged") and st.get("amps"):
        start = max(t for t in (_ts(st.get("soc_at")), _ts(st.get("since"))) if t) \
            if (st.get("soc_at") or st.get("since")) else now
        hrs = _charging_hours(config, st, start, now)
        soc += hrs * ev_kw(int(st["amps"]), config) * CHG_EFF / _car_usable(config) * 100
    return min(100.0, soc)


def _charging_hours(config: dict, st: dict, start: datetime, end: datetime) -> float:
    """Hours the car actually draws between start and end. On a schedule it
    only charges inside the window — plugged in at 7 am, nothing happens
    until 10 — unless "plugged in" was pressed after a window had closed
    (the overnight offer), which charges straight away."""
    if end <= start:
        return 0.0
    sch = _sched_today(config, start)
    if not sch:
        return (end - start).total_seconds() / 3600
    since = _ts(st.get("since"))
    total, day = 0.0, start.replace(hour=0, minute=0, second=0, microsecond=0)
    while day < end:
        a, b = _sched_today(config, day)
        if b <= a:
            b += timedelta(days=1)
        lo, hi = max(start, a), min(end, b)
        if hi > lo:
            total += (hi - lo).total_seconds() / 3600
        # the overnight offer: plugged in after this window closed, so it
        # charges from then until the next window opens
        if since and since >= b:
            lo, hi = max(start, since, b), min(end, a + timedelta(days=1))
            if hi > lo:
                total += (hi - lo).total_seconds() / 3600
        day += timedelta(days=1)
    return total


def car_by_end(config: dict, soc: float | None, amps: int, now: datetime) -> dict | None:
    """With the car on at `amps`: what it adds by the end of today's charging
    window (tomorrow's once today's has closed) — percent, km and, when the
    level is known, where it ends up."""
    sch = _sched_today(config, now)
    if not sch:
        return None
    a, b = sch
    day = "today"
    if now >= b:
        a, b, day = a + timedelta(days=1), b + timedelta(days=1), "tomorrow"
    hrs = max(0.0, (b - max(now, a)).total_seconds() / 3600)
    usable = _car_usable(config)
    kwh = hrs * ev_kw(amps, config) * CHG_EFF                       # into the car
    if soc is not None:
        kwh = min(kwh, max(0.0, (100 - soc) / 100 * usable))
    return {"at": _hhmm(b), "day": day, "amps": amps, "kwh": round(kwh, 1),
            "added_pct": round(kwh / usable * 100), "km": int(round(kwh / _car_use(config) * 100 / 5) * 5),
            "soc": round(min(100.0, soc + kwh / usable * 100)) if soc is not None else None,
            "full": soc is not None and soc + kwh / usable * 100 >= 99.5}


def _log_plugged(st: dict, stamp: str) -> None:
    """Keep when the car was said to be on, so those hours can be told from
    an aircon's later."""
    if st.get("plugged") and st.get("since"):
        log_ = db.get_json_setting(CAR_LOG_KEY) or []
        db.set_json_setting(CAR_LOG_KEY, (log_ + [[st["since"], stamp]])[-CAR_LOG_KEEP:])


def set_car(config: dict, plugged: bool | None = None, amps: int | None = None,
            soc: int | None = None, now: datetime | None = None) -> dict:
    now = now or datetime.now(db.LOCAL_TZ)
    st = car_state()
    stamp = db.to_utc_iso(now.astimezone(db.UTC))
    # bank the charging so far before anything changes
    est = car_soc_now(config, st, now)
    if est is not None:
        st["soc"], st["soc_at"] = round(est, 1), stamp
    if plugged is True:
        a = int(amps) if amps is not None else int(st.get("amps") or max(_cfg_amps(config)))
        if a not in _cfg_amps(config):
            raise ValueError(f"amps must be one of {_cfg_amps(config)}")
        _log_plugged(st, stamp)
        st.update(plugged=True, amps=a, since=stamp, off_at=None)
    elif plugged is False:
        _log_plugged(st, stamp)
        st.update(plugged=False, since=None, off_at=stamp)
    if soc is not None:
        soc = int(soc)
        if not 0 <= soc <= 100:
            raise ValueError("soc must be 0-100")
        st["soc"], st["soc_at"] = soc, stamp
    db.set_json_setting(CAR_KEY, st)
    return st


def _car_said(config: dict, now: datetime) -> dict:
    """The household's word, with the automatic clears applied."""
    st = car_state()
    if st.get("plugged"):
        since = _ts(st.get("since"))
        est = car_soc_now(config, st, now)
        if (since and now - since > timedelta(hours=MANUAL_MAX_H)) or (est is not None and est >= 99.5):
            st = set_car(config, plugged=False, now=now)
    return st


def car_info(config: dict, st: dict, now: datetime, battery_kwh: float,
             amps_seen: int | None = None) -> dict:
    """Filling the car: how much, how long, from where, and what the grid
    share would cost."""
    soc = car_soc_now(config, st, now)
    usable, rate = _car_usable(config), _rate_c(config)
    out = {"plugged": bool(st.get("plugged")), "amps": st.get("amps") if st.get("plugged") else None,
           "soc": round(soc) if soc is not None else None, "soc_said": st.get("soc"),
           "soc_at": st.get("soc_at"), "usable_kwh": usable, "rate_c": rate,
           "pct_per_kwh": round(CHG_EFF / usable * 100, 2)}
    # by the end of the charging window: on the current it was told, or the
    # one the load suggests when nobody said
    on_amps = int(st["amps"]) if st.get("plugged") and st.get("amps") else amps_seen
    if on_amps:
        be = car_by_end(config, soc, int(on_amps), now)
        if be:
            be["told"] = bool(st.get("plugged"))
            out["by_end"] = be
    if soc is None:
        return out
    amps = _cfg_amps(config)
    to_full = max(0.0, (100 - soc) / 100 * usable / CHG_EFF)          # from the wall
    bat = max(0.0, min(battery_kwh or 0.0, to_full))
    fw = str(config.get("free_window") or "11:00-14:00")
    try:
        a_, b_ = fw.split("-")
        free_h = ((int(b_.split(":")[0]) * 60 + int(b_.split(":")[1])) -
                  (int(a_.split(":")[0]) * 60 + int(a_.split(":")[1]))) / 60
    except (ValueError, IndexError):
        free_h = 3.0
    kw = ev_kw(int(st["amps"]) if st.get("plugged") and st.get("amps") else max(amps), config)
    free_day = max(0.0, free_h) * ev_kw(max(amps), config)
    rest = max(0.0, to_full - bat)
    cloud = _fill_cost(config, now, to_full, kw, bat)
    allgrid = _fill_cost(config, now, to_full, kw, 0.0)
    sh = _sched_hours(config)
    if sh:
        out["schedule"] = car_schedule(config)
        out["days_full"] = {str(a): round(to_full / (ev_kw(a, config) * sh), 1) for a in amps}
    band, c_now = tariff_band(config, now)
    out.update(to_full_kwh=round(to_full, 1),
               hours_full={str(a): round(to_full / ev_kw(a, config), 1) for a in amps},
               battery_kwh=round(bat, 1),
               battery_pct=round(bat * CHG_EFF / usable * 100),
               free_day_kwh=round(free_day, 1),
               free_days=round(rest / free_day, 1) if free_day else None,
               kw=round(kw, 2),
               import_kwh=cloud["grid_kwh"], import_cost=cloud["cost"], cloud=cloud,
               full_cost=allgrid["cost"], all_grid=allgrid,
               band_now=band, c_now=c_now, bands=_bands_ahead(config, now),
               demand_c=round(_num(config, "demand_c_per_kw_day", DEMAND_C) * _gst(config), 2))
    return out


OUTLOOK_CAR_EVERY_S = 5 * 60     # with the car on, cloud matters sooner


def _outlook_cached(key, make):
    """At most one outlook every 15 minutes — every 5 with the car on — or
    straight away when the car changes."""
    ttl = OUTLOOK_CAR_EVERY_S if key not in (None, (None, False)) else OUTLOOK_EVERY_S
    if _OUTLOOK["key"] == key and time.monotonic() - _OUTLOOK["at"] < ttl:
        return _OUTLOOK["data"]
    data = make()
    _OUTLOOK.update(at=time.monotonic(), key=key, data=data)
    return data


def plan(config: dict, soc: float | None, now: datetime | None = None, sunrise: str | None = None,
         amps_now: int | None = None, pv_w: float | None = None, load_w: float | None = None,
         battery_w: float | None = None, sunrises: dict | None = None, _check: bool = True,
         rain_near: bool = False) -> dict:
    """Is the car on, and how should tonight go? The battery has to carry
    the house (and the car) until the EARLIER of: the forecast sun covering
    the usual load, or the free window opening (the Sungrow doesn't
    discharge in it — grid power is free then)."""
    live = now is None
    now = now or datetime.now(db.LOCAL_TZ)
    days, live_days = _days(now)
    fw = str(config.get("free_window") or "11:00-14:00")
    free_now, free_end = _in_window(now, fw)
    try:
        fh, fm = (int(x) for x in fw.split("-")[0].split(":"))
    except ValueError:
        fh, fm = 11, 0
    fc = _fc()
    k = roof_factor(fc, now)

    # Which morning are we planning for? Before noon it's this one — unless
    # the sun (or the free window) has already taken over, in which case
    # it's tomorrow's, and the answer for now is "solar is covering it".
    morning = _morning(now)
    # "Solar is covering the house" only on the meters' word — never on the
    # forecast's: a cloudier morning than forecast has the battery feeding
    # the car while the forecast says the sun took over an hour ago.
    covered_now = pv_w is not None and load_w is not None and pv_w >= load_w and 5 <= now.hour < 17
    solar_now = covered_now
    if now.hour < 12 and (covered_now or free_now or now >= morning.replace(hour=fh, minute=fm)):
        morning = morning + timedelta(days=1)

    # "Usual" for the night being planned comes from nights of similar
    # temperature, so a hot night counts the aircons.
    tonight = (morning - timedelta(days=1)).strftime("%Y-%m-%d")
    rows = _rows(now - timedelta(weeks=8))                 # read once, used twice
    sim, night_t, tol = similar_nights(fc, tonight, night_coverage(rows))
    base = baseline(now, config=config, nights=sim or None, rows=rows)
    seen = detect(config, base, now)
    # the household's word beats the load's guess
    said = _car_said(config, now)
    if said.get("plugged") and said.get("amps"):
        seen = {"amps": int(said["amps"]), "excess_kw": round(ev_kw(int(said["amps"]), config), 2),
                "how": "manual"}
    elif seen and seen.get("how") == "level" and said.get("off_at"):
        off = _ts(said["off_at"])
        if off and now - off < timedelta(hours=LEVEL_OVERRIDE_H):
            seen = None                  # told it's not plugged in; a fresh switch-on jump still counts
    # On a schedule the car normally only draws inside it. Outside it, a
    # steady car-sized load is more likely an aircon ("level" is dropped);
    # a real switch-on jump, or "plugged in" pressed after today's window
    # ended (taking up the overnight offer), still counts.
    sch = _sched_today(config, now)
    if sch and seen and not (sch[0] <= now < sch[1]):
        since = _ts(said.get("since")) if seen.get("how") == "manual" else None
        last_end = sch[1] if now >= sch[1] else sch[1] - timedelta(days=1)
        if seen.get("how") == "level" or (seen.get("how") == "manual" and not (since and since >= last_end)):
            seen = None
    # Only the charger's own switch-on jump sets the first-charge date — the
    # level match could be an aircon, and setting the date starts filtering.
    if seen and seen.get("how") in ("start", "manual") and not first_car_date(config):
        db.set_json_setting(FIRST_CAR_KEY, {"date": now.strftime("%Y-%m-%d")})
    if amps_now is None and seen:
        amps_now = seen["amps"]
    base_day = base                          # the outlook has its own nowcast
    base = {**base, "live": live_extra(config, base, now, seen)}
    mid, hi = _variant(base, "mid"), _variant(base, "hi")
    fc_until = forecast_takeover(base_day, fc, k, now, morning)
    if fc_until is not None and fc_until <= now + timedelta(minutes=5):
        fc_until = None          # the forecast says it's covered, the meters say it isn't
    usual_until = solar_takes_over(now, sunrise, sunrises)
    if usual_until <= now + timedelta(minutes=5):
        usual_until = usual_until + timedelta(days=1)
    sun_until = fc_until or usual_until
    free_start = morning.replace(hour=fh, minute=fm)
    until = min(sun_until, free_start)
    until_reason = "free power" if free_start < sun_until else "solar"

    out = {"detected": bool(seen), "amps_now": amps_now, "excess_kw": (seen or {}).get("excess_kw"),
           "soc": soc, "until": _hhmm(until), "until_reason": until_reason,
           "usual_until": _hhmm(usual_until), "forecast": fc_until is not None,
           "roof_w_per_wm2": round(k, 1) if k else None,
           "days_learned": days, "live_days": live_days, "options": [], "advice": None,
           "free_window": fw, "free_now": free_now, "free_until": _hhmm(free_end) if free_end else None,
           "solar_now": solar_now,
           "night_temp": round(night_t, 1) if night_t is not None else None,
           "similar_nights": len(sim), "similar_tol": tol,
           "night_basis": "similar" if sim else "all nights (cautious)"}
    # Afternoon: the roof is still filling the battery, so tonight's figures
    # are a floor, not the answer.
    out["solar_charging"] = bool(pv_w is not None and load_w is not None and pv_w > load_w + 200
                                 and 10 <= now.hour < 17)
    # Afternoon with real sun still on the roof: the forecast isn't counted
    # after noon, so tonight's figures are provisional — don't send anyone
    # out to unplug and change the current on the strength of them.
    out["afternoon_sun"] = bool(12 <= now.hour < 17 and pv_w is not None and pv_w > 500)
    out["tomorrow"] = dull_tomorrow(fc, now, morning)
    out["surplus"] = surplus_now(config, now) if not seen else None
    if fc_until and until_reason == "solar" and abs((fc_until - usual_until).total_seconds()) >= 30 * 60:
        out["until_dir"] = "later" if fc_until > usual_until else "earlier"
    if _check:
        out.update(night_check(config, now))
    if soc is None:
        out["advice"] = "No battery level from the Sungrow yet."
        out["car"] = car_info(config, said, now, 0.0)
        return out

    cap, res = _capacity(config), _reserve(config)
    avail = max(0.0, (soc - res) / 100 * cap)
    need = house_need_kwh(mid, now, until, fc, k)
    left_mid = avail - need
    spare = avail - max(need, house_need_kwh(hi, now, until, fc, k))   # after the buffer
    out.update(available_kwh=round(avail, 1), house_kwh=round(need, 1), spare_kwh=round(spare, 1),
               capacity_kwh=cap, reserve_pct=res)
    if not _check:
        # the night's plan hour by hour, for the morning review
        hrs, t = [], now
        while t < until:
            nxt = min(until, (t + timedelta(hours=1)).replace(minute=0, second=0, microsecond=0))
            hrs.append({"h": t.hour, "kwh": round(house_need_kwh(mid, t, nxt, fc, k), 2)})
            t = nxt
        out["need_by_hour"] = hrs
    # What the plan assumes, said out loud: the average the house is planned
    # to draw from the battery until the hand-over (the middle of
    # nights like tonight), against what it's drawing right now (the last
    # 15 minutes, less the car).
    hours_left = (until - now).total_seconds() / 3600
    if hours_left > 0.25:
        out["plan_kw"] = round(need * INVERTER_EFF / hours_left, 2)
    rec = [r["load_w"] for r in _rows(now - timedelta(minutes=16))[-3:] if r["load_w"] is not None]
    live_kw = None
    if len(rec) >= 2:
        live_kw = max(0.0, sum(rec) / len(rec) / 1000 - (ev_kw(seen["amps"], config) if seen else 0.0))
        out["live_kw"] = round(live_kw, 2)
    # Short of the hand-over even with no car: when the battery reaches its
    # reserve at the usual load — and, beside it, at the load right now (a
    # quiet night with the aircons off can be far from the usual one).
    if left_mid < 0 and not free_now and not solar_now:
        ro = _runs_out(mid, fc, k, avail, 0, config, now, until)
        out["house_runs_out"] = _hhmm(ro) if ro else None
        if live_kw is not None and live_kw > 0.05:
            t_now = now + timedelta(hours=avail * INVERTER_EFF / live_kw)
            out["house_runs_out_now"] = _hhmm(t_now) if t_now < until else None
    hours_to_go = max(0.0, (until - now).total_seconds() / 3600)
    for a in _cfg_amps(config):
        draw = ev_kw(a, config) / INVERTER_EFF           # battery kWh per hour of charging
        hrs = max(0.0, spare / draw) if spare > 0 else 0.0
        all_night = spare > 0 and hrs >= hours_to_go
        car_kwh = min(hrs, hours_to_go) * ev_kw(a, config)
        out["options"].append({
            "amps": a, "kw": round(ev_kw(a, config), 2),
            "hours": round(min(hrs, hours_to_go), 1), "all_night": all_night,
            "stop_by": None if all_night or hrs <= 0 else _hhmm(now + timedelta(hours=hrs)),
            "car_kwh": round(car_kwh, 1),
            "km": round(car_kwh * CHG_EFF / _car_use(config) * 100),   # trip-computer kWh/100 km
            "pct": round(car_kwh * CHG_EFF / _car_usable(config) * 100)})   # of the car's battery
    opts = {o["amps"]: o for o in out["options"]}
    fits = [o for o in out["options"] if o["all_night"]]
    fw_txt = fw.replace("-", "–")
    when = "today" if now < now.replace(hour=fh, minute=fm) else "tomorrow"
    until_txt = f"{_hhmm(until)} ({'free power from then' if until_reason == 'free power' else 'solar takes over'})"

    if free_now:
        top = max(opts)
        out["suggest"] = top
        out["advice"] = f"Free power until {out['free_until']} — charge at {top} A now."
    elif solar_now:
        out["suggest"] = None
        out["advice"] = "Solar is covering the house now — the battery isn't being drawn on."
    elif spare <= 0.3:
        out["advice"] = f"Unplug — the house needs the battery until {until_txt}. Charge free {fw_txt} {when} instead."
        out["suggest"] = None
    elif fits:
        best = max(fits, key=lambda o: o["amps"])
        out["suggest"] = best["amps"]
        span = "is fine" if 4 <= now.hour < 12 else "is fine all night"
        out["advice"] = f"{best['amps']} A {span} — the battery lasts until {until_txt}."
    else:
        # No setting lasts all night. The car gets the same energy whichever
        # current — the battery's spare is the spare — so the setting only
        # decides when charging has to stop. Lowest current = latest stop.
        low = opts[min(opts)]
        out["suggest"] = low["amps"]
        out["same_energy_kwh"] = low["car_kwh"]
        out["advice"] = (f"About {low['car_kwh']} kWh (~{low['km']} km, ~{low['pct']}% of the car) to spare tonight, whichever setting. "
                         f"At {low['amps']} A stop by {low['stop_by']} — set the car's charging timer "
                         f"to end then, or unplug.")
    t = out["tomorrow"]
    if t and t["dull"] and not free_now and not solar_now and spare > 0.3:
        out["caution"] = (f"{t['day'].capitalize()} looks dull (about {round(t['ratio'] * 100)}% of the usual "
                          f"sun), so the battery may not refill — what the car takes now could come from "
                          f"the grid later. The free {fw_txt} window is the safer way to charge.")
        out["caution_short"] = f"{t['day'].capitalize()} looks dull — the free {fw_txt} window is safer."
    def make():
        try:
            return outlook(config, soc, now, base_day, rows, fc, k, seen, free_now, sunrise, sunrises,
                           rain_near=rain_near)
        except Exception as e:           # noqa: BLE001 - the plan stands without it
            log.warning("energy outlook: %s", e)
            return None
    ol = _outlook_cached(((seen or {}).get("amps"), bool(rain_near)), make) if live else make()
    if ol:
        out["outlook"] = ol
    out["tonight"] = tonight_plan(config, base, fc, k, soc, now, until, ol, solar_now)
    out["detected_how"] = (seen or {}).get("how")
    out["car_schedule"] = car_schedule(config)
    cal = _calibration()
    if cal.get("nights"):
        out["check"] = {x: cal.get(x) for x in ("nights", "off_kwh", "old_off_kwh")}
    # filling the car: tonight's battery share is what's spare after the
    # house — from the sunset outlook in the day, the plan's own at night
    share = ol["tonight"]["spare_kwh"] if ol else spare
    out["car"] = car_info(config, said, now, max(0.0, share), amps_seen=(seen or {}).get("amps"))
    if amps_now and amps_now in opts:
        cur = opts[amps_now]
        out["now"] = cur
        # The JetCharge (PZQ85-0011A) only takes a new current before the
        # car end is plugged in, so a change means unplug, press, replug —
        # only worth asking for when the current setting doesn't last.
        if (not free_now and not solar_now and not out["afternoon_sun"] and not cur["all_night"]
                and out.get("suggest") and out["suggest"] != amps_now):
            out["switch"] = (f"Switch to {out['suggest']} A: unplug at the car, press the "
                             f"charger's button to {out['suggest']} A, plug back in.")
        elif free_now and out.get("suggest") and out["suggest"] != amps_now:
            out["switch"] = (f"Free power: switch to {out['suggest']} A (unplug at the car, press the "
                             f"button, plug back in).")
        if not free_now and not solar_now and not out["afternoon_sun"] and not cur["all_night"]:
            ro = _runs_out(mid, fc, k, avail, amps_now, config, now, until)
            if ro:
                out["runs_out"] = _hhmm(ro)
    return out



# ------------------------------------------------- the morning check
# At 8 pm the panel writes down what it expects the house to take from the
# battery until the morning hand-over; once that time has passed it
# measures what actually happened over the same stretch from its own
# readings — the car kept separate — and the planner shows both. It's how
# much to trust the advice, in numbers.
MODEL = 2                        # the way nights are estimated; misses of an older one say nothing about it
NIGHT_LOG_KEY = "energy:night_log"
SNAPSHOT_AT = (20, 0)            # 8 pm
NIGHT_LOG_KEEP = 30
CHECK_MIN_COVER = 0.8            # need readings for 80 % of the stretch to judge it


def snapshot_tonight(config: dict, attrs: dict, now: datetime | None = None,
                     sunrises: dict | None = None) -> dict | None:
    """Once an evening, at or just after 8 pm: log tonight's prediction."""
    now = now or datetime.now(db.LOCAL_TZ)
    h, m = SNAPSHOT_AT
    if not (now.hour == h and m <= now.minute < m + 30):
        return None
    log_ = db.get_json_setting(NIGHT_LOG_KEY) or []
    night = now.strftime("%Y-%m-%d")
    if any(e.get("night") == night for e in log_):
        return None
    p = plan(config, attrs.get("battery_pct"), now, sunrises=sunrises,
             pv_w=attrs.get("pv_w"), load_w=attrs.get("load_w"), battery_w=attrs.get("battery_w"),
             _check=False)
    if p.get("house_kwh") is None:
        return None
    uh, um = (int(x) for x in p["until"].split(":"))
    until = now.replace(hour=uh, minute=um, second=0, microsecond=0)
    if until <= now:
        until += timedelta(days=1)
    cap = _capacity(config)
    soc = attrs.get("battery_pct")
    entry = {"night": night, "model": MODEL, "from": db.to_utc_iso(now.astimezone(db.UTC)),
             "until": db.to_utc_iso(until.astimezone(db.UTC)), "until_local": p["until"],
             "predicted_kwh": p["house_kwh"], "night_temp": p.get("night_temp"),
             "basis": p.get("night_basis"), "weekend": _weekend(now),
             # what the battery should have left at the hand-over, and the
             # plan hour by hour — to say afterwards where it went wrong
             "start_kwh": round(soc / 100 * cap, 1) if soc is not None else None,
             "left_kwh": round(soc / 100 * cap - p["house_kwh"], 1) if soc is not None else None,
             "hours": p.get("need_by_hour")}
    log_ = (log_ + [entry])[-NIGHT_LOG_KEEP:]
    db.set_json_setting(NIGHT_LOG_KEY, log_)
    return entry


def measure_night(entry: dict, config: dict | None = None) -> dict:
    """What the house (and, separately, the car) took over a logged stretch."""
    start, end = db.parse_utc(entry["from"]), db.parse_utc(entry["until"])
    rows = [r for r in _rows(start - timedelta(hours=1)) if r["ts"] < entry["until"]]
    car_kw = car_loads(rows, config)
    house = car = batt = 0.0
    n = 0
    by_hour: dict[int, float] = {}
    last_soc = None
    for r in rows:
        if r["ts"] < entry["from"] or r["load_w"] is None:
            continue
        n += 1
        if r["soc"] is not None:
            last_soc = r["soc"]
        c = car_kw.get(r["ts"], 0.0)
        pv = (r["pv_w"] or 0.0) / 1000
        h_kwh = max(0.0, r["load_w"] / 1000 - c - pv) / INVERTER_EFF * 5 / 60
        house += h_kwh
        hr = _local(r["ts"]).hour
        by_hour[hr] = by_hour.get(hr, 0.0) + h_kwh
        car += c * 5 / 60
        if r["battery_w"] is not None and r["battery_w"] < 0:
            batt += -r["battery_w"] / 1000 * 5 / 60
    expected = (end - start).total_seconds() / 300
    cap = _capacity(config or {})
    return {"house_kwh": round(house, 1), "car_kwh": round(car, 1), "battery_kwh": round(batt, 1),
            "cover": round(n / expected, 2) if expected else 0.0,
            "left_kwh": round(last_soc / 100 * cap, 1) if last_soc is not None else None,
            "hours": {str(h): round(v, 2) for h, v in by_hour.items()}}


def night_check(config: dict, now: datetime) -> dict:
    """{last_night, check_avg_pct} for the planner — the most recent logged
    night whose hand-over has passed, and the average miss over up to 7."""
    log_ = db.get_json_setting(NIGHT_LOG_KEY) or []
    now_utc = db.to_utc_iso(now.astimezone(db.UTC))
    done, changed = [], False
    for e in log_:
        if e["until"] > now_utc:
            continue
        if "actual" not in e:                # measured once, then kept
            e["actual"] = measure_night(e, config)
            changed = True
        done.append(e)
    if changed:
        db.set_json_setting(NIGHT_LOG_KEY, log_)
    good = [e for e in done if e["actual"]["cover"] >= CHECK_MIN_COVER and e["predicted_kwh"] > 0]
    out = {"last_night": None, "check_avg_pct": None, "check_nights": 0, "patterns": []}
    if done:
        e = done[-1]
        a = e["actual"]
        out["last_night"] = {
            "night": e["night"], "until": e["until_local"], "predicted_kwh": e["predicted_kwh"],
            "house_kwh": a["house_kwh"], "car_kwh": a["car_kwh"], "battery_kwh": a["battery_kwh"],
            "night_temp": e.get("night_temp"), "enough_data": a["cover"] >= CHECK_MIN_COVER,
            "diff_pct": round((a["house_kwh"] - e["predicted_kwh"]) / e["predicted_kwh"] * 100)
            if e["predicted_kwh"] > 0 and a["cover"] >= CHECK_MIN_COVER else None,
            "left_planned_kwh": e.get("left_kwh"), "left_kwh": a.get("left_kwh"),
            "worst_hour": _worst_hour(e)}
    good = [e for e in good if e.get("model") == MODEL]
    out["patterns"] = night_patterns(good)
    recent = good[-7:]
    if recent:
        out["check_avg_pct"] = round(sum(abs(x["actual"]["house_kwh"] - x["predicted_kwh"]) / x["predicted_kwh"]
                                         for x in recent) / len(recent) * 100)
        out["check_bias_pct"] = round(sum((x["actual"]["house_kwh"] - x["predicted_kwh"]) / x["predicted_kwh"]
                                          for x in recent) / len(recent) * 100)
        out["check_nights"] = len(recent)
    return out


# Once a day the panel replays its own past nights: at 9 pm on each, with
# only what it knew by then, what would it have said the house needs until
# 5 am — and what did it take? From the misses come the size of the
# expected, heavy and light night and how long a busy evening tends to last.
# The old sums (the middle of every half-hour, added up) are replayed beside
# them, so the panel can show whether the new ones are really better.
REPLAY_NIGHTS = 21
REPLAY_MIN = 6
REPLAY_TAUS = (1.5, 3.0, 6.0)


def _delivered(rows: list, config: dict) -> float | None:
    """What a full battery has really been giving the house, against the
    battery_kwh option: load carried by the battery alone at night (no sun,
    no grid) over the percent it cost. None without 4 good nights."""
    nights = {}
    for a, b in zip(rows, rows[1:]):
        if None in (a["load_w"], a["battery_w"], a["soc"], b["soc"]):
            continue
        t = _local(a["ts"])
        if not (t.hour >= 19 or t.hour < 4) or (a["pv_w"] or 0) > 50 or a["load_w"] < 100:
            continue
        if a["battery_w"] >= 0 or abs(-a["battery_w"] - a["load_w"]) > 0.15 * a["load_w"] + 50:
            continue
        h = (_local(b["ts"]) - t).total_seconds() / 3600
        if 0 < h <= 0.15:
            n = nights.setdefault(_night_of(t), [0.0, 0.0])
            n[0] += a["load_w"] / 1000 * h
            n[1] += a["soc"] - b["soc"]
    got = [k / d * 100 / INVERTER_EFF for k, d in nights.values() if d >= 15]
    if len(got) < 4:
        return None
    return max(0.7, min(1.05, median(got) / _capacity_cfg(config)))


def replay(config: dict, now: datetime, rows: list | None = None) -> dict:
    """The past nights through the old and the new sums."""
    rows = rows if rows is not None else _rows(now - timedelta(weeks=8))
    first = first_car_date(config)
    late = [r for r in rows if first and _local(r["ts"]).strftime("%Y-%m-%d") >= first]
    nm = _night_means(rows, car_loads(late, config))
    old_car = {x for st in find_stretches(late, config) for x in st["ts"]}
    old = {}                                    # the old way: raw readings by half-hour
    for r in rows:
        if r["load_w"] is not None and r["ts"] not in old_car:
            t = _local(r["ts"])
            if t.hour in NIGHT_HOURS:
                old.setdefault((_night_of(t), _slot(t)), []).append(r["load_w"] / 1000)
    have, fc = night_coverage(rows), _fc()
    tonight, out = _night_of(now), []
    for d in sorted((x for x in have if x < tonight), reverse=True):
        if len(out) >= REPLAY_NIGHTS or not all((d, sl) in nm for sl in [40, 41] + CORE_SLOTS):
            continue
        before = {x for x in have if x < d}
        if len(before) < 5:
            break
        sim, _, _ = similar_nights(fc, d, before)
        use, q = sim or before, NIGHT_Q if sim else NIGHT_Q_ALL
        prof = _night_profile(nm, use, q)
        exp = lambda sl: prof.get((nm[(d, sl)][0], sl), prof.get(sl, DEFAULT_KW))
        extra = sum(nm[(d, sl)][1] - exp(sl) for sl in (40, 41)) / 2
        extra = extra if extra > 0 else extra / 2
        new = {}
        for tau in REPLAY_TAUS:
            new[tau] = sum(max(0.3 * exp(sl), exp(sl) + extra * math.exp(-(i + 0.5) / 2 / tau))
                           for i, sl in enumerate(CORE_SLOTS)) / 2 / INVERTER_EFF
        was = 0.0
        for sl in CORE_SLOTS:
            v = [x for n in use for x in old.get((n, sl), [])]
            was += (_q(v, q) if v else DEFAULT_KW) / 2 / INVERTER_EFF
        out.append({"night": d, "new": new, "old": was,
                    "actual": sum(nm[(d, sl)][1] for sl in CORE_SLOTS) / 2 / INVERTER_EFF})
    return {"nights": out}


def calibrate(config: dict, now: datetime | None = None) -> dict:
    """Run the replay and keep what it says (see above)."""
    now = now or datetime.now(db.LOCAL_TZ)
    rows = _rows(now - timedelta(weeks=8))
    ns = [n for n in replay(config, now, rows)["nights"] if n["actual"] > 0.5]
    out = {"at": now.strftime("%Y-%m-%d"), "nights": 0, "cap": _delivered(rows, config)}
    if len(ns) >= REPLAY_MIN:
        avg = lambda xs: sum(xs) / len(xs)
        tau = min(REPLAY_TAUS, key=lambda t: avg([abs(n["actual"] - n["new"][t]) for n in ns]))
        ratio = [n["actual"] / n["new"][tau] for n in ns]
        mid = max(0.6, min(1.6, median(ratio)))
        out.update(
            tau=tau, mid=round(mid, 3), nights=len(ns),
            hi=round(max(mid * 1.1, min(2.2, _q(ratio, 0.85))), 3),
            lo=round(min(mid * 0.95, max(0.5, _q(ratio, 0.15))), 3),
            off_kwh=round(avg([abs(n["actual"] - n["new"][tau] * mid) for n in ns]), 1),
            old_off_kwh=round(avg([abs(n["actual"] - n["old"]) for n in ns]), 1))
    db.set_json_setting(CAL_KEY, out)
    return out


def calibrate_daily(config: dict, now: datetime | None = None) -> None:
    now = now or datetime.now(db.LOCAL_TZ)
    at = _calibration().get("at")
    if at is None or (at != now.strftime("%Y-%m-%d") and 9 <= now.hour < 20):
        calibrate(config, now)


def _hour_misses(e: dict) -> dict[int, float]:
    """kWh over (+) or under (-) the plan, hour by hour, for one night."""
    plan_h = {x["h"]: x["kwh"] for x in (e.get("hours") or [])}
    act = (e.get("actual") or {}).get("hours") or {}
    return {h: act.get(str(h), 0.0) - p for h, p in plan_h.items()}


def _hhr(h: int) -> str:
    return datetime(2000, 1, 1, h).strftime("%-I %p").lower()


def _worst_hour(e: dict) -> dict | None:
    m = _hour_misses(e)
    if not m:
        return None
    h = max(m, key=lambda x: abs(m[x]))
    return {"h": h, "label": f"{_hhr(h)}–{_hhr((h + 1) % 24)}", "kwh": round(m[h], 1)} if abs(m[h]) >= 0.3 else None


PATTERN_MIN = 2                  # nights in a group before saying anything about it
PATTERN_GAP = 10                 # percentage points between groups worth a mention


def night_patterns(nights: list[dict]) -> list[str]:
    """Short tags for what the misses have in common: the overall lean,
    weekends or warm nights if they stand apart, and the hour the extra
    keeps landing in. e.g. ["Avg +12%", "Weekends +24%", "7–8 pm +0.6 kWh"]"""
    if len(nights) < 3:
        return []
    miss = lambda e: (e["actual"]["house_kwh"] - e["predicted_kwh"]) / e["predicted_kwh"] * 100
    avg = lambda xs: sum(xs) / len(xs)
    out = [f"Avg {round(avg([miss(e) for e in nights])):+d}%"]

    def stands_out(name, a, b):
        if len(a) >= PATTERN_MIN and len(b) >= PATTERN_MIN:
            ma = avg([miss(e) for e in a])
            if abs(ma - avg([miss(e) for e in b])) >= PATTERN_GAP:
                out.append(f"{name} {round(ma):+d}%")

    stands_out("Weekends", [e for e in nights if e.get("weekend")], [e for e in nights if not e.get("weekend")])
    temps = [e for e in nights if e.get("night_temp") is not None]
    stands_out("Warm nights", [e for e in temps if e["night_temp"] >= 22], [e for e in temps if e["night_temp"] < 22])
    per: dict[int, list] = {}
    for e in nights:
        for h, v in _hour_misses(e).items():
            per.setdefault(h, []).append(v)
    per = {h: avg(v) for h, v in per.items() if len(v) >= PATTERN_MIN}
    if per:
        h = max(per, key=lambda x: abs(per[x]))
        if abs(per[h]) >= 0.3:
            out.append(f"{_hhr(h).replace(' ', '')}–{_hhr((h + 1) % 24).replace(' ', '')} {per[h]:+.1f} kWh")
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
            # A statistics mean covers [t, t+1h); its two half-hour samples
            # sit at the middle of each half, so both fall in the hour
            # "ending t+1h" (the forecast's convention) and in the right
            # half-hour slot.
            for half in (15, 45):
                ts = db.to_utc_iso(t + timedelta(minutes=half))
                cur = conn.execute(
                    "INSERT OR IGNORE INTO energy_samples(ts, load_w, pv_w, battery_w, soc) VALUES(?,?,?,?,?)",
                    (ts, load, v.get("pv_power"), batt, v.get("battery_level")))
                added += cur.rowcount
    db.set_json_setting(BACKFILL_KEY, {"at": db.utc_now_iso(), "added": added, "hours": len(hours)})
    return added


# ---------------------------------------------------------- car alert ------
# A push to the phone when the car needs to come off the charger: the same
# call the screensaver makes ("Unplug by 3:30 pm" / "Stop charging by
# 1:20 am" / "Unplug now"), sent ALERT_LEAD_MIN ahead. One of each kind per
# ALERT_QUIET_H, so a time that wobbles by five minutes doesn't buzz twice.
ALERT_KEY = "energy:car_alert"
ALERT_LEAD_MIN = 15
ALERT_QUIET_H = 3


def _at_today(now: datetime, hhmm: str) -> datetime:
    h, m = (int(x) for x in hhmm.split(":"))
    t = now.replace(hour=h, minute=m, second=0, microsecond=0)
    return t + timedelta(days=1) if t < now - timedelta(hours=12) else t


def car_alert(p: dict, now: datetime) -> dict | None:
    """From a plan(): {kind, title, message} if the car should come off
    (or is about to have to), else None."""
    if not p or not p.get("detected") or p.get("free_now") or p.get("solar_now"):
        return None
    ol = p.get("outlook") or {}
    c = ol.get("car") if ol.get("evening") else None
    if c is not None:
        if c.get("ok"):
            return None
        stop = c.get("stop_by")
        why = "to keep tonight covered"
    else:
        cur = p.get("now")
        if not cur or cur.get("all_night"):
            return None
        stop = cur.get("stop_by") if cur.get("hours") else None
        why = "or the house battery won't last until the sun"
    if stop:
        at = _at_today(now, stop)
        if now < at - timedelta(minutes=ALERT_LEAD_MIN):
            return None
        if now < at:
            t = at.strftime("%-I:%M %p").lower()
            return {"kind": "soon", "title": "Unplug the car by " + t, "message": f"Unplug by {t} {why}."}
    return {"kind": "now", "title": "Unplug the car now",
            "message": "The house battery is needed for tonight — unplug the car now."}


def car_alert_due(p: dict, now: datetime) -> dict | None:
    """car_alert(), less anything already sent within ALERT_QUIET_H. Records
    what it hands back, so call it only when you will send."""
    a = car_alert(p, now)
    if not a:
        return None
    sent = db.get_json_setting(ALERT_KEY) or {}
    last = _ts(sent.get(a["kind"]))
    if last and now - last < timedelta(hours=ALERT_QUIET_H):
        return None
    sent[a["kind"]] = db.to_utc_iso(now.astimezone(db.UTC))
    db.set_json_setting(ALERT_KEY, sent)
    return a
