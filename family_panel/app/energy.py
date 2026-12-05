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
VOLTS = 230
EV_EFFICIENCY = 0.9          # battery -> inverter -> charger -> car, roughly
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


# ---------------------------------------------------------------- the plan
def house_need_kwh(base: dict, start: datetime, end: datetime) -> float:
    kwh, t = 0.0, start
    while t < end:
        step = min(end, t + timedelta(minutes=5))
        kw = normal_kw(base, t)
        kwh += (kw if kw is not None else 0.6) * (step - t).total_seconds() / 3600
        t = step
    return kwh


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


def plan(config: dict, soc: float | None, now: datetime | None = None, sunrise: str | None = None,
         amps_now: int | None = None) -> dict:
    now = now or datetime.now(db.LOCAL_TZ)
    base = baseline(now, config=config)
    days = len({_local(r["ts"]).date() for r in _rows(now - timedelta(days=60))})
    seen = detect(config, base, now)
    if amps_now is None and seen:
        amps_now = seen["amps"]
    until = solar_takes_over(now, sunrise)
    out = {"detected": bool(seen), "amps_now": amps_now, "excess_kw": (seen or {}).get("excess_kw"),
           "soc": soc, "until": _hhmm(until), "days_learned": days, "options": [], "advice": None,
           "free_window": str(config.get("free_window") or "11:00-14:00")}
    if soc is None:
        out["advice"] = "No battery level from the Sungrow yet."
        return out
    cap, res = _capacity(config), _reserve(config)
    avail = max(0.0, (soc - res) / 100 * cap)
    need = house_need_kwh(base, now, until)
    spare = avail - need
    out.update(available_kwh=round(avail, 1), house_kwh=round(need, 1), spare_kwh=round(spare, 1),
               capacity_kwh=cap, reserve_pct=res)
    hours_to_go = (until - now).total_seconds() / 3600
    for a in _cfg_amps(config):
        draw = ev_kw(a, config) / EV_EFFICIENCY          # what it takes from the battery
        hrs = max(0.0, spare / draw) if spare > 0 else 0.0
        all_night = hrs >= hours_to_go
        out["options"].append({
            "amps": a, "kw": round(ev_kw(a, config), 2),
            "hours": round(min(hrs, hours_to_go), 1), "all_night": all_night,
            "stop_by": None if all_night or hrs <= 0 else _hhmm(now + timedelta(hours=hrs)),
            "km": round(min(hrs, hours_to_go) * ev_kw(a, config) * 6.5)})   # ~6.5 km per kWh
    opts = {o["amps"]: o for o in out["options"]}
    fits = [o for o in out["options"] if o["all_night"]]
    if spare <= 0.3:
        out["advice"] = (f"Unplug — the house needs the battery until {_hhmm(until)}. "
                         f"Charge free {out['free_window'].replace('-', '–')} tomorrow instead.")
        out["suggest"] = None
    elif fits:
        best = max(fits, key=lambda o: o["amps"])
        out["suggest"] = best["amps"]
        out["advice"] = (f"{best['amps']} A is fine all night — the battery still lasts until {_hhmm(until)}.")
    else:
        low = opts[min(opts)]
        out["suggest"] = low["amps"]
        out["advice"] = (f"Charge at {low['amps']} A until {low['stop_by']}, then unplug — "
                         f"that keeps the battery going until {_hhmm(until)}.")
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
                kw = (normal_kw(base, t) or 0.6) + ev_kw(amps_now, config) / EV_EFFICIENCY
                left -= kw * 5 / 60
                t += timedelta(minutes=5)
            out["runs_out"] = _hhmm(t)
    return out
