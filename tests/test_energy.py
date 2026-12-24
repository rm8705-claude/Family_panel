"""EV charging from the home battery: detection and the overnight plan."""
from datetime import datetime, timedelta

import pytest

import db
import energy

CFG = {"battery_kwh": 30, "battery_reserve_pct": 10, "ev_amps": "6,8,10"}


@pytest.fixture(autouse=True)
def fresh():
    conn = db.connect()
    with conn:
        conn.execute("DELETE FROM energy_samples")
    db.set_json_setting(energy.SOLAR_FC_KEY, None)
    db.set_json_setting(energy.FIRST_CAR_KEY, None)
    db.set_json_setting(energy.NIGHT_LOG_KEY, None)
    db.set_json_setting(energy.CAR_KEY, None)
    db.set_json_setting(energy.CAL_KEY, None)
    db.set_json_setting(energy.CAR_LOG_KEY, None)
    energy._OUTLOOK.update(at=float("-inf"), key=None, data=None)
    yield
    db.set_json_setting(energy.CAL_KEY, None)
    db.set_json_setting(energy.CAR_LOG_KEY, None)
    db.set_json_setting(energy.CAR_KEY, None)
    db.set_json_setting(energy.SOLAR_FC_KEY, None)
    db.set_json_setting(energy.FIRST_CAR_KEY, None)
    db.set_json_setting(energy.NIGHT_LOG_KEY, None)
    with conn:
        conn.execute("DELETE FROM energy_samples")


def seed(now, days=14, night_kw=0.6, solar_from=(6, 30)):
    """A fortnight of a quiet house: 0.6 kW overnight, solar covering it from 6:30."""
    t = (now - timedelta(days=days)).replace(minute=0, second=0, microsecond=0)
    while t < now - timedelta(minutes=20):
        mins = t.hour * 60 + t.minute
        pv = 3000 if solar_from[0] * 60 + solar_from[1] <= mins < 17 * 60 else 0
        energy.record({"load_w": night_kw * 1000, "pv_w": pv, "battery_w": 0, "soc": 70}, t)
        t += timedelta(minutes=5)


def test_car_spotted_at_8_amps_and_the_plan():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now)
    for m in (15, 10, 5):                        # the last 15 minutes: house + car at 8 A
        energy.record({"load_w": 600 + 1840, "pv_w": 0, "battery_w": -2400, "soc": 70},
                      now - timedelta(minutes=m))
    p = energy.plan(CFG, 70, now)
    assert p["detected"] and p["amps_now"] == 8
    assert p["until"] == "06:30"
    assert p["available_kwh"] == 18.0                     # (70 - 10) % of 30 kWh
    assert 5.5 <= p["house_kwh"] <= 6.0                   # 9.5 h at 0.6 kW
    by = {o["amps"]: o for o in p["options"]}
    assert not by[8]["all_night"] and by[8]["stop_by"]
    assert p["suggest"] == 6 and "stop by" in p["advice"] and "charging timer" in p["advice"]
    # the car gets the same energy whichever setting; only the stop time moves
    kwhs = [o["car_kwh"] for o in p["options"]]
    assert max(kwhs) - min(kwhs) < 0.2 and p["same_energy_kwh"] == by[6]["car_kwh"]
    # the extra range also as a share of the car's battery (wall kWh x 0.88 / 65 kWh)
    assert all(o["pct"] == round(o["car_kwh"] * 0.88 / 65 * 100) for o in p["options"])
    assert all(o["km"] == round(o["car_kwh"] * 0.88 / 16 * 100) for o in p["options"])   # 16 kWh/100 km
    assert by[6]["stop_by"] > by[10]["stop_by"]
    assert p["runs_out"] < "06:30" or p["runs_out"] > "12:00"   # runs low before solar
    assert "unplug at the car" in p["switch"]


def test_no_car_when_load_is_normal_or_something_else_big():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now)
    for m in (15, 10, 5):
        energy.record({"load_w": 600 + 3500, "pv_w": 0, "battery_w": 0, "soc": 70}, now - timedelta(minutes=m))
    assert energy.plan(CFG, 70, now)["detected"] is False       # 3.5 kW extra is no charger step


def test_all_night_when_the_battery_is_full():
    now = datetime(2026, 12, 4, 23, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=0.4)
    p = energy.plan(CFG, 100, now)
    assert p["suggest"] == 10 and "all night" in p["advice"]


def test_unplug_when_there_is_nothing_spare():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=1.2)
    p = energy.plan(CFG, 30, now)                          # 6 kWh above reserve, house needs ~11
    assert p["suggest"] is None and p["advice"].startswith("Unplug") and "11:00–14:00" in p["advice"]


def test_ev_endpoint_without_solar(client):
    import app as app_module
    old = app_module.CONFIG.get("ha_tiles")
    app_module.CONFIG["ha_tiles"] = []
    try:
        assert client.get("/api/energy/ev").get_json() == {"available": False}
    finally:
        app_module.CONFIG["ha_tiles"] = old


def test_learns_the_house_even_when_the_car_is_on_most_nights():
    """Car at 8 A from 20:00 to 01:00 on 10 of the last 14 nights: the usual
    load for those half-hours must still come out as the house alone."""
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    t = (now - timedelta(days=14)).replace(minute=0, second=0, microsecond=0)
    car_nights = {(now - timedelta(days=d)).date() for d in range(1, 11)}
    while t < now - timedelta(minutes=20):
        evening = t.hour >= 20 and t.date() in car_nights
        early = t.hour < 1 and (t - timedelta(days=1)).date() in car_nights
        load = 600 + (1840 if evening or early else 0)
        pv = 3000 if 6 * 60 + 30 <= t.hour * 60 + t.minute < 17 * 60 else 0
        energy.record({"load_w": load, "pv_w": pv, "battery_w": 0, "soc": 70}, t)
        t += timedelta(minutes=5)
    for m in (15, 10, 5):
        energy.record({"load_w": 600 + 1840, "pv_w": 0, "battery_w": 0, "soc": 70}, now - timedelta(minutes=m))
    cfg = {**CFG, "ev_first_charge": "2026-11-01"}       # the car's been here all fortnight
    base = energy.baseline(now, config=cfg)
    assert abs(energy.normal_kw(base, now.replace(hour=22, minute=0)) - 0.6) < 0.05
    p = energy.plan(cfg, 70, now)
    assert p["detected"] and p["amps_now"] == 8
    assert 5.5 <= p["house_kwh"] <= 6.0


def test_an_oven_is_not_a_car():
    rows = []
    t = datetime(2026, 12, 4, 17, 0, tzinfo=db.LOCAL_TZ)
    for i, kw in enumerate([0.6, 0.6, 2.6, 2.6, 0.6, 0.6, 2.6, 0.6]):     # cycling element
        rows.append({"ts": db.to_utc_iso(t + timedelta(minutes=5 * i)), "load_w": kw * 1000})
    assert energy.ev_stretches(rows, CFG) == set()


def test_backfill_from_home_assistant_statistics_once():
    db.set_json_setting(energy.BACKFILL_KEY, None)
    tile = {"type": "solar", "load_power": "sensor.load", "pv_power": "sensor.pv",
            "battery_level": "sensor.soc"}
    now = datetime(2026, 12, 5, 12, 0, tzinfo=db.UTC)
    h1, h2 = now - timedelta(hours=10), now - timedelta(hours=9)
    asked = {}

    def fetch(config, ids, start, end):
        asked.update(ids=ids, start=start)
        return {"sensor.load": [{"start": h1.timestamp() * 1000, "mean": 650.0},
                                {"start": h2.isoformat(), "mean": 700.0}],
                "sensor.pv": [{"start": h1.timestamp() * 1000, "mean": 0.0}],
                "sensor.soc": [{"start": h1.timestamp() * 1000, "mean": 72.0}]}
    # a real 5-minute sample already there wins
    energy.record({"load_w": 999, "pv_w": 0, "battery_w": 0, "soc": 70}, h1)
    added = energy.backfill({}, tile, now, fetch)
    assert added == 4                                     # 2 hours x 2 half-hour middles
    assert set(asked["ids"]) == {"sensor.load", "sensor.pv", "sensor.soc"}
    assert (now - asked["start"]).days == 56
    rows = {r["ts"]: r for r in db.connect().execute("SELECT * FROM energy_samples")}
    assert rows[db.to_utc_iso(h1)]["load_w"] == 999            # the live sample is untouched
    assert rows[db.to_utc_iso(h1 + timedelta(minutes=15))]["load_w"] == 650
    assert rows[db.to_utc_iso(h1 + timedelta(minutes=45))]["load_w"] == 650
    assert rows[db.to_utc_iso(h2 + timedelta(minutes=15))]["load_w"] == 700
    # both halves fall in the hour "ending" h1 + 1h, the forecast's convention
    assert energy._hour_end(h1 + timedelta(minutes=15)) == energy._hour_end(h1 + timedelta(minutes=45))
    assert energy.backfill({}, tile, now, fetch) == 0       # only ever once
    db.set_json_setting(energy.BACKFILL_KEY, None)


def test_backfill_derives_load_when_there_is_no_load_sensor():
    db.set_json_setting(energy.BACKFILL_KEY, None)
    tile = {"type": "solar", "pv_power": "sensor.pv", "grid_power": "sensor.grid",
            "battery_power": "sensor.batt", "invert_grid": True}
    now = datetime(2026, 12, 5, 12, 0, tzinfo=db.UTC)
    h = now - timedelta(hours=3)
    fetch = lambda c, ids, s, e: {"sensor.pv": [{"start": h.isoformat(), "mean": 0}],       # noqa: E731
                                  "sensor.grid": [{"start": h.isoformat(), "mean": 0}],
                                  "sensor.batt": [{"start": h.isoformat(), "mean": -800}]}
    energy.backfill({}, tile, now, fetch)
    row = db.connect().execute("SELECT load_w FROM energy_samples WHERE ts=?",
                               (db.to_utc_iso(h + timedelta(minutes=15)),)).fetchone()
    assert row["load_w"] == 800                             # battery discharging 800 W into the house
    db.set_json_setting(energy.BACKFILL_KEY, None)



def test_a_car_ramping_up_over_two_samples_is_still_a_car():
    t = datetime(2026, 12, 4, 20, 0, tzinfo=db.LOCAL_TZ)
    loads = [0.6, 0.6, 1.5, 2.5] + [2.5] * 8 + [0.6]          # +0.9 then +1.0 = 8 A in two steps
    rows = [{"ts": db.to_utc_iso(t + timedelta(minutes=5 * i)), "load_w": kw * 1000}
            for i, kw in enumerate(loads)]
    assert len(energy.ev_stretches(rows, CFG)) >= 9


def test_afternoon_figures_flagged_while_solar_still_charging():
    now = datetime(2026, 12, 4, 15, 0, tzinfo=db.LOCAL_TZ)
    seed(now)
    assert energy.plan(CFG, 60, now, pv_w=4000, load_w=800)["solar_charging"] is True
    assert energy.plan(CFG, 60, now.replace(hour=20), pv_w=0, load_w=800)["solar_charging"] is False


def test_free_window_today_or_tomorrow():
    early = datetime(2026, 12, 4, 2, 0, tzinfo=db.LOCAL_TZ)
    seed(early, night_kw=1.5)
    assert "today" in energy.plan(CFG, 20, early)["advice"]


def test_stale_home_assistant_states_are_not_recorded(monkeypatch):
    import ha
    import jobs
    tile = {"type": "solar", "load_power": "sensor.load", "battery_level": "sensor.soc"}
    db.set_json_setting(energy.BACKFILL_KEY, {"done": True})
    old = (datetime.now(db.UTC) - timedelta(minutes=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
    monkeypatch.setattr(ha, "cached_states", lambda: {"at": old, "states": {
        "sensor.load": {"state": "700"}, "sensor.soc": {"state": "60"}}})
    jobs.sample_energy({"ha_tiles": [tile]})
    assert db.connect().execute("SELECT COUNT(*) AS n FROM energy_samples").fetchone()["n"] == 0
    fresh = datetime.now(db.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    monkeypatch.setattr(ha, "cached_states", lambda: {"at": fresh, "states": {
        "sensor.load": {"state": "700"}, "sensor.soc": {"state": "60"}}})
    jobs.sample_energy({"ha_tiles": [tile]})
    assert db.connect().execute("SELECT COUNT(*) AS n FROM energy_samples").fetchone()["n"] == 1
    db.set_json_setting(energy.BACKFILL_KEY, None)



def _fc_days(now, days_back=14, days_fwd=2, peak=900, tomorrow_peak=None, cloudy_until=None):
    """Synthetic hourly radiation: a sine from 06:00 to 18:00."""
    import math
    hours = {}
    start = (now - timedelta(days=days_back)).replace(hour=0, minute=0, second=0, microsecond=0)
    t = start
    morning = energy._morning(now).date()
    while t < start + timedelta(days=days_back + days_fwd + 1):
        p = tomorrow_peak if (tomorrow_peak is not None and t.date() == morning) else peak
        rad = max(0.0, p * math.sin(math.pi * (t.hour - 6) / 12)) if 6 <= t.hour <= 18 else 0.0
        if cloudy_until and t.date() == morning and t.hour <= cloudy_until:
            rad *= 0.1
        hours[t.strftime("%Y-%m-%dT%H:00")] = {"rad": rad, "cloud": 0}
        t += timedelta(hours=1)
    return {"at": "x", "hours": hours}


def seed_with_pv(now, fc, k=6.0, night_kw=0.6):
    """Samples whose PV follows the radiation x k (W per W/m²)."""
    t = (now - timedelta(days=14)).replace(minute=0, second=0, microsecond=0)
    while t < now - timedelta(minutes=20):
        pv = energy.pv_forecast_w(fc, k, t) or 0.0
        energy.record({"load_w": night_kw * 1000, "pv_w": pv, "battery_w": 0, "soc": 70}, t)
        t += timedelta(minutes=5)


def test_roof_factor_is_learned_from_mornings():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    fc = _fc_days(now)
    seed_with_pv(now, fc, k=6.0)
    assert abs(energy.roof_factor(fc, now) - 6.0) < 0.3


def test_cloudy_morning_pushes_takeover_later_and_needs_more_battery():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    clear = _fc_days(now)
    seed_with_pv(now, clear, k=6.0)
    db.set_json_setting(energy.SOLAR_FC_KEY, clear)
    p_clear = energy.plan(CFG, 70, now)
    cloudy = _fc_days(now, cloudy_until=10)
    db.set_json_setting(energy.SOLAR_FC_KEY, cloudy)
    p_cloudy = energy.plan(CFG, 70, now)
    assert p_clear["forecast"] and p_cloudy["forecast"]
    assert p_cloudy["until"] > p_clear["until"]
    assert p_cloudy["house_kwh"] > p_clear["house_kwh"]
    assert p_cloudy["spare_kwh"] < p_clear["spare_kwh"]
    assert p_cloudy.get("until_dir") == "later"


def test_dull_tomorrow_cautions_against_draining_tonight():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    fc = _fc_days(now, tomorrow_peak=250)
    seed_with_pv(now, fc, k=6.0, night_kw=0.4)
    db.set_json_setting(energy.SOLAR_FC_KEY, fc)
    p = energy.plan(CFG, 95, now)
    assert p["tomorrow"]["dull"] is True and "Tomorrow looks dull" in p["caution"]


def test_free_window_says_charge_at_full_speed():
    """The household's Sungrow doesn't discharge in the free window, so
    there's no battery warning — just 'free power, full speed'."""
    now = datetime(2026, 12, 4, 12, 0, tzinfo=db.LOCAL_TZ)
    seed(now)
    for m in (15, 10, 5):
        energy.record({"load_w": 600 + 1920, "pv_w": 0, "battery_w": 0, "soc": 70}, now - timedelta(minutes=m))
    p = energy.plan(CFG, 70, now)
    assert p["free_now"] and p["free_until"] == "14:00" and p["suggest"] == 10
    assert p["advice"].startswith("Free power until 14:00") and "warning" not in p
    assert "runs_out" not in p and p["switch"].startswith("Free power: switch to 10 A")


def test_spare_solar_suggests_plugging_in():
    now = datetime(2026, 12, 4, 13, 30, tzinfo=db.LOCAL_TZ)        # outside the free window
    seed(now)
    for m in (15, 10, 5):
        energy.record({"load_w": 700, "pv_w": 3300, "battery_w": 0, "soc": 99}, now - timedelta(minutes=m))
    cfg = {**CFG, "free_window": "11:00-13:00"}
    p = energy.plan(cfg, 99, now)
    assert p["surplus"] == {"spare_kw": 2.6, "amps": 10}



# ---- from the review: the morning, the free window, aircon, the curve

def test_after_the_sun_takes_over_it_plans_for_tomorrow_not_now():
    now = datetime(2026, 12, 4, 9, 0, tzinfo=db.LOCAL_TZ)
    fc = _fc_days(now)
    seed_with_pv(now, fc, k=6.0)
    db.set_json_setting(energy.SOLAR_FC_KEY, fc)
    p = energy.plan(CFG, 80, now, pv_w=3000, load_w=600)
    assert p["solar_now"] is True and p["advice"].startswith("Solar is covering the house")
    assert p["house_kwh"] > 3                         # tonight's need, not ~0 for "until 09:00"
    assert "all night" not in p["advice"]


def test_a_dark_morning_only_has_to_last_until_the_free_window():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    fc = _fc_days(now, cloudy_until=13)               # sun never covers the house before noon
    seed_with_pv(now, _fc_days(now), k=6.0)
    db.set_json_setting(energy.SOLAR_FC_KEY, fc)
    p = energy.plan(CFG, 70, now)
    assert p["until"] == "11:00" and p["until_reason"] == "free power"


def test_switch_only_asked_for_when_the_current_setting_does_not_last():
    now = datetime(2026, 12, 4, 23, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=0.4)
    for m in (15, 10, 5):
        energy.record({"load_w": 400 + 1440, "pv_w": 0, "battery_w": 0, "soc": 100}, now - timedelta(minutes=m))
    p = energy.plan(CFG, 100, now)
    assert p["amps_now"] == 6 and p["now"]["all_night"] and p["suggest"] == 10
    assert "switch" not in p                        # 6 A already lasts: no unplug-replug for nothing


def test_aircon_is_not_taken_for_the_car():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now)
    for extra in (1.65, 2.15):                      # between the 6/8 and 8/10 A steps
        for m in (15, 10, 5):
            energy.record({"load_w": 600 + extra * 1000, "pv_w": 0, "battery_w": 0, "soc": 70},
                          now - timedelta(minutes=m))
        assert energy.plan(CFG, 70, now)["detected"] is False
    # an inverter aircon ramping around isn't a steady charger either
    t = datetime(2026, 12, 3, 19, 0, tzinfo=db.LOCAL_TZ)
    levels = [0.6, 2.5, 1.4, 2.9, 1.2, 2.6, 1.3, 2.8, 1.5, 0.6]
    rows = [{"ts": db.to_utc_iso(t + timedelta(minutes=5 * i)), "load_w": kw * 1000} for i, kw in enumerate(levels)]
    assert energy.ev_stretches(rows, CFG) == set()


def test_six_amps_still_seen_when_the_house_is_quieter_than_usual():
    """The house went quiet (0.5 kW against a usual 0.8) before the car was
    plugged in at 6 A: against 'usual' that's only 1.14 kW extra, but the
    jump at plug-in is the full 1.44 kW step."""
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=0.8)
    for m in range(80, 40, -5):
        energy.record({"load_w": 500, "pv_w": 0, "battery_w": 0, "soc": 70}, now - timedelta(minutes=m))
    for m in range(40, 0, -5):
        energy.record({"load_w": 500 + 1440, "pv_w": 0, "battery_w": 0, "soc": 70}, now - timedelta(minutes=m))
    p = energy.plan(CFG, 70, now)
    assert p["detected"] and p["amps_now"] == 6


def test_forecast_ramps_between_hours_not_in_steps():
    fc = {"hours": {"2026-12-05T07:00": {"rad": 100}, "2026-12-05T08:00": {"rad": 300}}}
    at = lambda h, m: energy.pv_forecast_w(fc, 1.0, datetime(2026, 12, 5, h, m, tzinfo=db.LOCAL_TZ))  # noqa: E731
    assert at(6, 30) == 100 and at(7, 0) == 200 and at(7, 30) == 300
    assert energy.pv_forecast_w(fc, 1.0, datetime(2026, 12, 5, 13, 0, tzinfo=db.LOCAL_TZ)) == 0.0   # mornings only


def test_runs_out_counts_the_forecast_sun_like_the_plan_does():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    fc = _fc_days(now)
    seed_with_pv(now, fc, k=6.0)
    db.set_json_setting(energy.SOLAR_FC_KEY, fc)
    for m in (15, 10, 5):
        energy.record({"load_w": 600 + 2400, "pv_w": 0, "battery_w": 0, "soc": 45}, now - timedelta(minutes=m))
    p = energy.plan(CFG, 45, now)
    after = lambda hhmm: (int(hhmm[:2]) * 60 + int(hhmm[3:]) - (now.hour * 60 + now.minute)) % 1440  # noqa: E731
    assert "runs_out" in p and p["now"]["stop_by"]
    # left on at 10 A the battery reaches its reserve no earlier than "stop by" says
    assert after(p["runs_out"]) >= after(p["now"]["stop_by"])


# ---- from the verification review

def test_a_wrong_forecast_doesnt_say_running_on_solar():
    """Forecast says the sun took over at 7; at 8 the meters say 1 kW of PV
    against 2.5 kW of house + car. The battery is feeding the car."""
    now = datetime(2026, 12, 4, 8, 0, tzinfo=db.LOCAL_TZ)
    fc = _fc_days(now)
    seed_with_pv(now, fc, k=6.0)
    db.set_json_setting(energy.SOLAR_FC_KEY, fc)
    p = energy.plan(CFG, 60, now, pv_w=1000, load_w=2500)
    assert p["solar_now"] is False
    assert p["until"] == "11:00" and p["until_reason"] == "free power"     # this morning, not tomorrow
    assert not p["advice"].startswith("Solar is covering")


def test_afternoon_figures_dont_send_anyone_to_unplug():
    now = datetime(2026, 12, 4, 14, 30, tzinfo=db.LOCAL_TZ)
    seed(now)
    for m in range(40, 0, -5):
        energy.record({"load_w": 600 + 1920, "pv_w": 1500, "battery_w": -1000, "soc": 50},
                      now - timedelta(minutes=m))
    p = energy.plan({**CFG, "free_window": "11:00-13:00"}, 50, now, pv_w=1500, load_w=2520)
    assert p["detected"] and p["afternoon_sun"] is True
    assert "switch" not in p and "runs_out" not in p


def test_sunrise_fallback_uses_the_right_morning():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)          # no history at all
    t = energy.solar_takes_over(now, "04:40", {"2026-12-04": "04:40", "2026-12-05": "04:41"})
    assert t.strftime("%Y-%m-%d %H:%M") == "2026-12-05 06:11"
    early = datetime(2026, 12, 5, 3, 0, tzinfo=db.LOCAL_TZ)
    t = energy.solar_takes_over(early, "04:40", {"2026-12-05": "04:41"})
    assert t.strftime("%Y-%m-%d %H:%M") == "2026-12-05 06:11"


def test_morning_advice_doesnt_say_all_night():
    now = datetime(2026, 12, 4, 5, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=0.4)
    p = energy.plan(CFG, 95, now)
    assert "all night" not in p["advice"] and " is fine" in p["advice"]



# ---- bedroom aircons: hot nights planned from hot nights

def _temps_fc(now, temps_by_evening):
    """A forecast store whose overnight temperatures follow the given
    {evening date: °C}; no sun (radiation 0) — only the temperatures matter."""
    hours = {}
    for d, temp in temps_by_evening.items():
        start = datetime.strptime(d, "%Y-%m-%d").replace(hour=12)
        for h in range(24):
            t = start + timedelta(hours=h)
            hours[t.strftime("%Y-%m-%dT%H:00")] = {"rad": 0.0, "cloud": 0, "temp": temp}
    return {"at": "x", "hours": hours}


def test_hot_night_is_planned_from_hot_nights():
    now = datetime(2026, 12, 4, 19, 0, tzinfo=db.LOCAL_TZ)
    temps, hot = {}, set()
    t = (now - timedelta(days=21)).replace(hour=0, minute=0, second=0, microsecond=0)
    while t < now - timedelta(minutes=20):
        evening = energy._night_of(t)
        warm = int(evening[-2:]) % 3 == 0                   # every third night is a hot one
        if warm:
            hot.add(evening)
        temps[evening] = 25.0 if warm else 19.0
        night = t.hour >= 21 or t.hour < 6
        load = (2.2 if warm else 0.6) if night else 0.6     # bedroom aircons on hot nights
        energy.record({"load_w": load * 1000, "pv_w": 0, "battery_w": 0, "soc": 90}, t)
        t += timedelta(minutes=5)
    temps["2026-12-04"] = 25.2                               # tonight: hot
    db.set_json_setting(energy.SOLAR_FC_KEY, _temps_fc(now, temps))
    p = energy.plan(CFG, 90, now)
    assert p["night_temp"] == 25.2 and p["similar_nights"] >= 4 and p["similar_tol"] == 1.5
    hot_need = p["house_kwh"]
    temps["2026-12-04"] = 19.1                               # same history, tonight mild
    db.set_json_setting(energy.SOLAR_FC_KEY, _temps_fc(now, temps))
    mild_need = energy.plan(CFG, 90, now)["house_kwh"]
    assert hot_need > mild_need + 10                         # ~9 h of aircon at 1.6 kW extra


def test_nothing_filtered_as_car_before_the_first_charge():
    """A bedroom aircon that starts with a charger-sized jump and holds stays
    in 'usual' until the car has actually been seen."""
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    t = (now - timedelta(days=10)).replace(hour=0, minute=0, second=0, microsecond=0)
    while t < now - timedelta(minutes=20):
        on_night = int(energy._night_of(t)[-2:]) % 10 < 7          # 7 nights in 10
        ac = (22 <= t.hour or t.hour < 2) and on_night
        energy.record({"load_w": 600 + (1920 if ac else 0), "pv_w": 0, "battery_w": 0, "soc": 80}, t)
        t += timedelta(minutes=5)
    base = energy.baseline(now, config=CFG)
    assert abs(energy.normal_kw(base, now.replace(hour=23)) - 2.52) < 0.05     # kept as house load
    base = energy.baseline(now, config={**CFG, "ev_first_charge": "2026-11-20"})
    assert abs(energy.normal_kw(base, now.replace(hour=23)) - 0.6) < 0.05      # once told, filtered


def test_first_sighting_of_the_car_is_remembered():
    now = datetime(2026, 12, 5, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now)
    for m in range(40, 0, -5):
        energy.record({"load_w": 600 + 1920, "pv_w": 0, "battery_w": 0, "soc": 80}, now - timedelta(minutes=m))
    assert energy.plan(CFG, 80, now)["detected"]
    assert energy.first_car_date(CFG) == "2026-12-05"
    assert energy.first_car_date({**CFG, "ev_first_charge": "2026-12-01"}) == "2026-12-01"


# ---- from the warm-night review: always lean cautious overnight

def _mixed_history(now, hot_share_every=3, days=24, hot_kw=1.4, mild_kw=0.5):
    t = (now - timedelta(days=days)).replace(hour=0, minute=0, second=0, microsecond=0)
    while t < now - timedelta(minutes=20):
        ev = energy._night_of(t)
        hot = int(ev[-2:]) % hot_share_every == 0
        night = t.hour >= 21 or t.hour < 6
        energy.record({"load_w": (hot_kw if (hot and night) else mild_kw) * 1000, "pv_w": 0,
                       "battery_w": 0, "soc": 90}, t)
        t += timedelta(minutes=5)


def test_no_forecast_for_tonight_plans_cautiously_not_at_the_middle():
    now = datetime(2026, 12, 4, 20, 0, tzinfo=db.LOCAL_TZ)
    _mixed_history(now, hot_share_every=2)                 # about half the nights hot
    p = energy.plan(CFG, 90, now)                          # no forecast store at all
    assert p["night_temp"] is None and p["night_basis"].startswith("all nights")
    base = energy.baseline(now, config=CFG)
    assert energy.normal_kw(base, now.replace(hour=23)) == 1.4      # upper quarter, not ~0.95


def test_patchy_nights_dont_count_as_similar():
    now = datetime(2026, 12, 4, 20, 0, tzinfo=db.LOCAL_TZ)
    t = now - timedelta(days=3)
    for h in range(3):                                      # three readings is not a night
        energy.record({"load_w": 500, "pv_w": 0, "battery_w": 0, "soc": 90}, t + timedelta(hours=h))
    rows = energy._rows(now - timedelta(weeks=8))
    assert energy.night_coverage(rows) == set()


def test_a_bad_first_charge_date_is_ignored_and_a_short_one_fixed():
    assert energy.first_car_date({"ev_first_charge": "2026-12-5"}) == "2026-12-05"
    assert energy.first_car_date({"ev_first_charge": "5/12/2026"}) is None


def test_the_level_match_alone_doesnt_set_the_first_charge_date():
    now = datetime(2026, 12, 5, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now)
    for m in (15, 10, 5):                                   # 15 min at a step over usual, no switch-on seen
        energy.record({"load_w": 600 + 1920, "pv_w": 0, "battery_w": 0, "soc": 80}, now - timedelta(minutes=m))
    p = energy.plan(CFG, 80, now)
    assert p["detected"] and energy.first_car_date(CFG) is None



# ---- the morning check

def test_8pm_prediction_then_the_morning_check_with_the_car_apart():
    eve = datetime(2026, 12, 4, 20, 5, tzinfo=db.LOCAL_TZ)
    seed(eve, night_kw=0.6)                                     # usual night: 0.6 kW, solar from 6:30
    attrs = {"battery_pct": 90, "pv_w": 0, "load_w": 600, "battery_w": -630}
    e = energy.snapshot_tonight(CFG, attrs, eve)
    assert e and e["until_local"] == "06:30" and 6.0 <= e["predicted_kwh"] <= 7.0
    assert energy.snapshot_tonight(CFG, attrs, eve + timedelta(minutes=5)) is None     # once a night
    assert energy.snapshot_tonight(CFG, attrs, eve.replace(hour=21)) is None          # only around 8 pm
    # the night as it happened: house 0.7 kW, the car at 8 A from 21:00 to 23:00
    t = eve.replace(minute=0)
    while t < eve.replace(hour=6, minute=30) + timedelta(days=1):
        car = 1920 if eve.replace(hour=21, minute=0) <= t < eve.replace(hour=23, minute=0) else 0
        energy.record({"load_w": 700 + car, "pv_w": 0, "battery_w": -(700 + car) / 0.95, "soc": 60}, t)
        t += timedelta(minutes=5)
    morning = datetime(2026, 12, 5, 7, 0, tzinfo=db.LOCAL_TZ)
    chk = energy.night_check(CFG, morning)
    ln = chk["last_night"]
    assert ln["night"] == "2026-12-04" and ln["enough_data"]
    assert abs(ln["car_kwh"] - 3.84) < 0.2                       # 2 h at 1.92 kW, kept apart
    assert abs(ln["house_kwh"] - 7.7) < 0.4                      # ~10.4 h at 0.7 kW / 0.95
    assert ln["diff_pct"] > 0 and ln["battery_kwh"] > ln["house_kwh"]
    assert chk["check_nights"] == 1
    # the battery: planned to have (27 kWh - ~6.5) left at 6:30, had 60 % of 30 = 18
    assert ln["left_planned_kwh"] == round(27.0 - e["predicted_kwh"], 1) and ln["left_kwh"] == 18.0
    # 9-11 pm carried the car but the house's own hours each ran ~0.1 over: no big miss
    assert ln["worst_hour"] is None or abs(ln["worst_hour"]["kwh"]) < 0.5
    assert e["hours"] and e["hours"][0]["h"] == 20


def test_morning_check_waits_for_the_hand_over_and_needs_readings():
    eve = datetime(2026, 12, 4, 20, 0, tzinfo=db.LOCAL_TZ)
    seed(eve)
    energy.snapshot_tonight(CFG, {"battery_pct": 90, "pv_w": 0, "load_w": 600}, eve)
    assert energy.night_check(CFG, eve.replace(hour=23))["last_night"] is None      # not over yet
    chk = energy.night_check(CFG, datetime(2026, 12, 5, 9, 0, tzinfo=db.LOCAL_TZ))
    assert chk["last_night"]["enough_data"] is False and chk["last_night"]["diff_pct"] is None


def test_check_average_over_several_nights():
    log = []
    for d, pred, act in (("2026-11-30", 12.0, 13.2), ("2026-12-01", 12.0, 11.4), ("2026-12-02", 12.0, 12.6)):
        log.append({"night": d, "model": energy.MODEL, "from": "x", "until": d + "T19:00:00Z", "until_local": "06:30",
                    "predicted_kwh": pred, "actual": {"house_kwh": act, "car_kwh": 0, "battery_kwh": act,
                                                     "cover": 1.0}})
    db.set_json_setting(energy.NIGHT_LOG_KEY, log)
    chk = energy.night_check(CFG, datetime(2026, 12, 5, 9, 0, tzinfo=db.LOCAL_TZ))
    assert chk["check_nights"] == 3 and chk["check_avg_pct"] == 7 and chk["check_bias_pct"] == 3


# ------------------------------------------------------- the day ahead

def seed_all_day(now, fc, k=6.0, load_kw=0.6, soc=70, days=14):
    """Samples whose PV follows the radiation x k all day (not just mornings)."""
    t = (now - timedelta(days=days)).replace(minute=0, second=0, microsecond=0)
    while t < now - timedelta(minutes=20):
        pv = energy.pv_forecast_w(fc, k, t, any_hour=True) or 0.0
        energy.record({"load_w": load_kw * 1000, "pv_w": pv, "battery_w": 0, "soc": soc}, t)
        t += timedelta(minutes=5)


def recent(now, fc, load_kw, pv_scale=1.0, soc=60, k=6.0):
    for m in (15, 10, 5):
        t = now - timedelta(minutes=m)
        pv = (energy.pv_forecast_w(fc, k, t, any_hour=True) or 0.0) * pv_scale
        energy.record({"load_w": load_kw * 1000, "pv_w": pv, "battery_w": 0, "soc": soc}, t)


def _setup(now, **kw):
    fc = _fc_days(now)
    seed_all_day(now, fc, **kw)
    db.set_json_setting(energy.SOLAR_FC_KEY, fc)
    return fc


def test_afternoon_roof_factor_needs_room_in_the_battery():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    fc = _fc_days(now)
    seed_all_day(now, fc, k=5.0)
    assert abs(energy.roof_factor_pm(fc, now) - 5.0) < 0.3
    # a full battery throttles the roof: those hours don't count
    with db.connect() as c:
        c.execute("UPDATE energy_samples SET soc = 100")
    assert energy.roof_factor_pm(fc, now) is None


def test_sunny_afternoon_fills_the_battery_and_plans_tonight_from_there():
    now = datetime(2026, 12, 5, 13, 0, tzinfo=db.LOCAL_TZ)
    fc = _setup(now)
    recent(now, fc, 0.6, soc=70)
    o = energy.plan(CFG, 70, now)["outlook"]
    assert o["roof"] == "learned" and abs(o["nowcast"] - 1.0) < 0.05
    assert o["soc"] >= 95 and o["full_at"]
    assert "16:30" <= o["evening"] <= "18:30"
    assert o["tonight"]["amps"] and o["tonight"]["spare_kwh"] > 10
    assert o["busy"] is None and o["car"] is None


def test_a_busy_house_gets_a_second_figure():
    now = datetime(2026, 12, 5, 13, 0, tzinfo=db.LOCAL_TZ)
    fc = _setup(now)
    recent(now, fc, 6.8, soc=40)                   # aircon + oven + dryer
    o = energy.plan(CFG, 40, now)["outlook"]
    assert 5.5 <= o["extra_kw"] <= 6.5
    assert o["busy"]["soc"] < o["soc"] - 20
    assert o["busy"]["tonight"]["spare_kwh"] < o["tonight"]["spare_kwh"]


def test_cloud_the_forecast_missed_lowers_the_evening():
    now = datetime(2026, 12, 5, 13, 0, tzinfo=db.LOCAL_TZ)
    fc = _setup(now)
    recent(now, fc, 0.6, soc=40)
    sunny = energy.plan(CFG, 40, now)["outlook"]
    with db.connect() as c:
        c.execute("DELETE FROM energy_samples WHERE ts >= ?",
                  (db.to_utc_iso((now - timedelta(minutes=16)).astimezone(db.UTC)),))
    recent(now, fc, 0.6, pv_scale=0.3, soc=40)
    dull = energy.plan(CFG, 40, now)["outlook"]
    assert dull["nowcast"] < 0.4
    assert dull["soc"] < sunny["soc"]


def test_car_on_with_a_low_battery_says_when_to_unplug():
    now = datetime(2026, 12, 5, 15, 0, tzinfo=db.LOCAL_TZ)
    fc = _setup(now, load_kw=1.0)
    rows = energy._rows(now - timedelta(weeks=8))
    base = energy.baseline(now, config=CFG, rows=rows)
    k = energy.roof_factor(fc, now)
    o = energy.outlook(CFG, 66, now, base, rows, fc, k, {"amps": 10}, False)
    car = o["car"]
    assert car["amps"] == 10 and car["soc"] < o["soc"]
    assert o["tonight"]["spare_kwh"] > 0.3          # without the car, tonight is covered
    assert not car["ok"] and car["stop_by"] and "15:00" < car["stop_by"] < o["evening"]
    assert o["charge_now"] is None


def test_battery_that_will_spill_to_the_grid_offers_the_car_now():
    now = datetime(2026, 12, 5, 9, 30, tzinfo=db.LOCAL_TZ)
    fc = _setup(now)
    recent(now, fc, 0.6, soc=85)
    o = energy.plan(CFG, 85, now)["outlook"]
    assert o["full_at"] and o["export_kwh"] >= 1
    assert o["charge_now"] and o["charge_now"]["amps"] in (6, 8, 10)


def test_no_outlook_at_night_or_without_a_forecast():
    now = datetime(2026, 12, 5, 21, 0, tzinfo=db.LOCAL_TZ)
    _setup(now)
    assert "outlook" not in energy.plan(CFG, 60, now)
    noon = datetime(2026, 12, 5, 13, 0, tzinfo=db.LOCAL_TZ)
    db.set_json_setting(energy.SOLAR_FC_KEY, None)
    assert "outlook" not in energy.plan(CFG, 60, noon)


def test_outlook_is_cached_for_live_calls(monkeypatch):
    calls = []
    energy._OUTLOOK.update(at=float("-inf"), key=None, data=None)
    assert energy._outlook_cached(None, lambda: calls.append(1) or {"x": 1}) == {"x": 1}
    assert energy._outlook_cached(None, lambda: calls.append(1) or {"x": 2}) == {"x": 1}
    assert energy._outlook_cached(8, lambda: calls.append(1) or {"x": 3}) == {"x": 3}   # car changed
    assert len(calls) == 2
    energy._OUTLOOK.update(at=float("-inf"), key=None, data=None)


def test_a_battery_that_wont_last_says_when_it_runs_low():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=1.2)
    p = energy.plan(CFG, 30, now)                 # ~6 kWh usable, the night needs ~11
    assert p["spare_kwh"] < 0 and p["house_runs_out"]
    assert "21:00" < p["house_runs_out"] or p["house_runs_out"] < "06:30"
    full = energy.plan(CFG, 100, now)
    assert "house_runs_out" not in full


def test_run_out_shown_at_the_usual_load_and_at_the_load_right_now():
    """29 % of 30 kWh, 10 % reserve: 5.7 kWh usable. History says hot
    nights pull ~2.3 kW; tonight the house is at 0.8 kW."""
    now = datetime(2026, 12, 5, 20, 11, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=2.3)
    for m in (15, 10, 5):
        energy.record({"load_w": 800, "pv_w": 0, "battery_w": 800, "soc": 29}, now - timedelta(minutes=m))
    p = energy.plan(CFG, 29, now)
    assert p["available_kwh"] == 5.7
    assert 2.1 <= p["plan_kw"] <= 2.5 and abs(p["live_kw"] - 0.8) < 0.05
    # usual load: 5.7 * 0.95 / 2.3 = ~2.4 h -> about 22:30
    assert "22:00" <= p["house_runs_out"] <= "23:00"
    # right now: 5.7 * 0.95 / 0.8 = ~6.8 h -> about 03:00
    assert "02:30" <= p["house_runs_out_now"] <= "03:30"


def test_similar_nights_are_planned_at_their_middle():
    """One night in four with both aircons on: a night like the others is
    planned as the usual one, not the two-aircon one."""
    now = datetime(2026, 12, 4, 20, 0, tzinfo=db.LOCAL_TZ)
    _mixed_history(now, hot_share_every=4, days=28, hot_kw=2.3, mild_kw=0.8)
    temps = {}
    t = (now - timedelta(days=28)).replace(hour=0)
    while t <= now:
        temps[energy._night_of(t)] = 22.0                 # every night alike in temperature
        t += timedelta(hours=1)
    db.set_json_setting(energy.SOLAR_FC_KEY, _temps_fc(now, temps))
    p = energy.plan(CFG, 90, now)
    assert p["similar_nights"] >= 4
    rows = energy._rows(now - timedelta(weeks=8))
    sim, _, _ = energy.similar_nights(_temps_fc(now, temps), "2026-12-04", energy.night_coverage(rows))
    base = energy.baseline(now, config=CFG, nights=sim, rows=rows)
    assert energy.normal_kw(base, now.replace(hour=23)) == 0.8          # the middle, not 2.3


# ------------------------------------------------------- the car, as told

def test_saying_plugged_in_beats_the_load_and_sets_the_current():
    now = datetime(2026, 12, 5, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now)                                            # a quiet house: nothing car-like
    assert energy.plan(CFG, 80, now)["detected"] is False
    energy.set_car(CFG, plugged=True, amps=8, now=now - timedelta(minutes=30))
    p = energy.plan(CFG, 80, now)
    assert p["detected"] and p["amps_now"] == 8 and p["detected_how"] == "manual"
    assert p["car"]["plugged"] and p["car"]["amps"] == 8
    energy.set_car(CFG, plugged=False, now=now)
    assert energy.plan(CFG, 80, now)["detected"] is False


def test_not_plugged_in_outranks_a_level_match_for_a_while():
    now = datetime(2026, 12, 4, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now)
    for m in (15, 10, 5):                                # steady 8 A worth above usual
        energy.record({"load_w": 600 + 1920, "pv_w": 0, "battery_w": 0, "soc": 70}, now - timedelta(minutes=m))
    assert energy.plan(CFG, 70, now)["detected"]
    energy.set_car(CFG, plugged=False, now=now - timedelta(hours=1))
    p = energy.plan(CFG, 70, now)
    if p["detected"]:
        assert p["detected_how"] == "start"              # only a fresh switch-on jump gets through


def test_car_level_moves_on_while_charging_and_clears_when_full():
    t0 = datetime(2026, 12, 5, 20, 0, tzinfo=db.LOCAL_TZ)
    energy.set_car(CFG, soc=50, now=t0)
    energy.set_car(CFG, plugged=True, amps=10, now=t0)
    st = energy.car_state()
    # 5 h at 2.4 kW, 88 % into a 65 kWh battery: +16.2 %
    assert abs(energy.car_soc_now(CFG, st, t0 + timedelta(hours=5)) - 66.2) < 0.2
    # switching current banks what's been added so far
    energy.set_car(CFG, plugged=True, amps=6, now=t0 + timedelta(hours=5))
    assert abs(energy.car_state()["soc"] - 66.2) < 0.2
    # long enough at 6 A to fill it: "plugged in" clears itself
    later = t0 + timedelta(hours=5 + 18)
    st = energy._car_said(CFG, later)
    assert st["plugged"] is False and st["soc"] >= 99.5


def test_plugged_in_clears_itself_after_a_day():
    t0 = datetime(2026, 12, 5, 20, 0, tzinfo=db.LOCAL_TZ)
    energy.set_car(CFG, plugged=True, amps=8, now=t0)                    # level never said
    assert energy._car_said(CFG, t0 + timedelta(hours=19))["plugged"] is True
    assert energy._car_said(CFG, t0 + timedelta(hours=21))["plugged"] is False


def test_filling_the_car_how_long_and_what_the_grid_share_costs():
    now = datetime(2026, 12, 5, 21, 0, tzinfo=db.LOCAL_TZ)
    cfg = {**CFG, "car_battery_kwh": 65, "import_c_per_kwh": 45, "tariff_add_gst": False,
           "peak_c_per_kwh": 45, "offpeak_c_per_kwh": 45}     # one flat price
    info = energy.car_info(cfg, {"soc": 50}, now, battery_kwh=6.0)
    assert info["to_full_kwh"] == 36.9                   # 32.5 kWh into the car / 0.88
    assert info["hours_full"]["10"] == 15.4 and info["hours_full"]["6"] == 25.6
    assert info["battery_kwh"] == 6.0
    assert info["free_day_kwh"] == 7.2 and info["free_days"] == 4.3
    # no sun: battery first, the free window costs nothing, the rest at 45c
    parts = {p["band"]: p for p in info["cloud"]["parts"]}
    assert parts["battery"]["kwh"] == 6.0 and parts["free"]["cost"] == 0
    assert abs(info["import_cost"] - info["import_kwh"] * 0.45) < 0.05
    assert info["import_kwh"] < 36.9 - 6.0               # the free window took some
    assert info["full_cost"] > info["import_cost"]


def test_grid_charging_is_priced_by_the_hour_it_happens():
    cfg = {**CFG, "car_battery_kwh": 65}                 # the bill's prices, GST added
    assert energy.tariff_band(cfg, datetime(2026, 12, 5, 17, 0, tzinfo=db.LOCAL_TZ)) == ("peak", 39.13)
    assert energy.tariff_band(cfg, datetime(2026, 12, 5, 15, 0, tzinfo=db.LOCAL_TZ)) == ("off-peak", 42.82)
    assert energy.tariff_band(cfg, datetime(2026, 12, 5, 10, 0, tzinfo=db.LOCAL_TZ)) == ("shoulder", 54.0)
    assert energy.tariff_band(cfg, datetime(2026, 12, 5, 12, 0, tzinfo=db.LOCAL_TZ)) == ("free", 0.0)
    assert energy.tariff_band(cfg, datetime(2026, 12, 5, 23, 0, tzinfo=db.LOCAL_TZ)) == ("shoulder", 54.0)
    assert energy.tariff_band({**cfg, "tariff_peak": "22:00-02:00"},
                              datetime(2026, 12, 5, 1, 0, tzinfo=db.LOCAL_TZ))[0] == "peak"
    # plugged in at 3 pm, no battery to spare: an hour off-peak, five peak, then shoulder
    now = datetime(2026, 12, 5, 15, 0, tzinfo=db.LOCAL_TZ)
    info = energy.car_info(cfg, {"soc": 50, "plugged": True, "amps": 10}, now, battery_kwh=0.0)
    parts = {p["band"]: p for p in info["cloud"]["parts"]}
    kw = energy.ev_kw(10, cfg)
    assert parts["off-peak"]["kwh"] == round(kw, 1) and parts["peak"]["kwh"] == round(5 * kw, 1)
    assert parts["shoulder"]["c"] == 54.0
    assert info["cloud"]["demand_cost"] == round(kw * 27.85 * 30 / 100, 2)   # peak draw sets the demand
    assert info["band_now"] == "off-peak" and info["bands"][1]["band"] == "peak"
    # overnight start finishing before 4 pm: no demand hit
    late = energy.car_info(cfg, {"soc": 80, "plugged": True, "amps": 10},
                           datetime(2026, 12, 5, 22, 0, tzinfo=db.LOCAL_TZ), battery_kwh=0.0)
    assert late["cloud"]["demand_cost"] == 0 and [p["band"] for p in late["cloud"]["parts"]] == ["shoulder"]


def test_the_plan_carries_the_car_figures():
    now = datetime(2026, 12, 4, 23, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=0.4)
    energy.set_car(CFG, soc=40, now=now)
    p = energy.plan(CFG, 100, now)
    c = p["car"]
    assert c["soc"] == 40 and c["to_full_kwh"] > 40
    assert 0 < c["battery_kwh"] <= p["spare_kwh"] + 0.05


def test_car_on_in_the_day_says_when_the_sun_stops_covering_it():
    now = datetime(2026, 12, 5, 14, 0, tzinfo=db.LOCAL_TZ)
    fc = _setup(now)
    rows = energy._rows(now - timedelta(weeks=8))
    base = energy.baseline(now, config=CFG, rows=rows)
    k = energy.roof_factor(fc, now)
    o = energy.outlook(CFG, 80, now, base, rows, fc, k, {"amps": 10}, False, rain_near=True)
    car = o["car"]
    assert car["rain_near"] is True
    # 0.6 kW house + 2.4 kW car = 3 kW: the sine roof (peak ~5.4 kW) falls
    # under that mid-afternoon
    assert "14:30" <= car["sun_short_at"] <= "16:30" and car["sun_short_now"] is False


def test_car_endpoint(client):
    r = client.post("/api/energy/car", json={"plugged": True, "amps": 8, "soc": 40})
    assert r.status_code == 200 and r.get_json()["car"]["amps"] == 8
    assert client.post("/api/energy/car", json={"amps": 9, "plugged": True}).status_code == 400
    assert client.post("/api/energy/car", json={"soc": 140}).status_code == 400
    assert client.post("/api/energy/car", json={"plugged": "yes"}).status_code == 400
    r = client.post("/api/energy/car", json={"plugged": False})
    assert r.get_json()["car"]["plugged"] is False


def _p(**kw):
    base = {"detected": True, "free_now": False, "solar_now": False, "outlook": None, "now": None}
    return {**base, **kw}


def test_car_alert_daytime_15_minutes_before_the_unplug_time():
    day = lambda stop, ok=False: {"evening": "16:30", "car": {"ok": ok, "stop_by": stop}}
    t = datetime(2026, 12, 12, 14, 0, tzinfo=db.LOCAL_TZ)
    assert energy.car_alert(_p(outlook=day("15:30")), t) is None               # too early
    a = energy.car_alert(_p(outlook=day("15:30")), t.replace(minute=0, hour=15, second=0) + timedelta(minutes=20))
    assert a["kind"] == "soon" and a["title"] == "Unplug the car by 3:30 pm"
    assert energy.car_alert(_p(outlook=day(None)), t)["kind"] == "now"
    assert energy.car_alert(_p(outlook=day(None, ok=True)), t) is None
    assert energy.car_alert(_p(detected=False, outlook=day(None)), t) is None   # car not on
    assert energy.car_alert(_p(free_now=True, outlook=day(None)), t) is None


def test_car_alert_at_night_and_past_midnight():
    t = datetime(2026, 12, 12, 23, 50, tzinfo=db.LOCAL_TZ)
    cur = {"hours": 0.4, "all_night": False, "stop_by": "00:02"}
    a = energy.car_alert(_p(now=cur), t)
    assert a["kind"] == "soon" and "12:02 am" in a["title"]
    assert energy.car_alert(_p(now={**cur, "all_night": True}), t) is None
    assert energy.car_alert(_p(now={"hours": 0, "all_night": False, "stop_by": None}), t)["kind"] == "now"


def test_car_alert_is_sent_once_not_every_five_minutes():
    t = datetime(2026, 12, 12, 23, 0, tzinfo=db.LOCAL_TZ)
    p = _p(now={"hours": 0, "all_night": False, "stop_by": None})
    assert energy.car_alert_due(p, t)["kind"] == "now"
    assert energy.car_alert_due(p, t + timedelta(minutes=5)) is None
    assert energy.car_alert_due(p, t + timedelta(hours=3, minutes=5))["kind"] == "now"


def test_notify_sends_to_each_phone(monkeypatch):
    import ha
    calls = []

    class R:
        def raise_for_status(self):
            pass
    monkeypatch.setattr(ha, "_api_base", lambda: ("http://ha/api", "tok"))
    monkeypatch.setattr(ha.requests, "post", lambda url, **kw: calls.append((url, kw["json"])) or R())
    sent = ha.notify("notify.mobile_app_a, mobile_app_b", "T", "M", url="http://x:8080", tag="car")
    assert sent == ["notify.mobile_app_a", "notify.mobile_app_b"]
    assert calls[0][0] == "http://ha/api/services/notify/mobile_app_a"
    assert calls[0][1]["data"]["url"] == "http://x:8080" and calls[0][1]["data"]["tag"] == "car"
    assert calls[0][1]["data"]["priority"] == "high" and calls[0][1]["data"]["channel"] == "Car"
    with pytest.raises(ValueError):
        ha.notify("notify.bad name", "T", "M")


def test_self_update_installs_only_when_github_is_newer(monkeypatch):
    import jobs
    monkeypatch.setattr(jobs, "update_quiet", lambda now=None: False)
    calls = []

    class R:
        def __init__(self, data=None):
            self.data = data

        def raise_for_status(self):
            pass

        def json(self):
            return {"data": self.data}
    info = {"slug": "abc_family_panel", "version": "0.64.0", "version_latest": "0.65.0", "update_available": True}
    monkeypatch.setenv("SUPERVISOR_TOKEN", "t")
    monkeypatch.setattr(jobs.requests, "post", lambda url, **kw: calls.append(url) or R())
    monkeypatch.setattr(jobs.requests, "get", lambda url, **kw: R(info))
    jobs.self_update({})
    assert calls == ["http://supervisor/store/reload", "http://supervisor/store/addons/abc_family_panel/update"]
    calls.clear()
    info["update_available"] = False
    jobs.self_update({})
    assert calls == ["http://supervisor/store/reload"]
    calls.clear()
    jobs.self_update({"auto_update": False})
    assert calls == []



def test_watch_github_updates_as_soon_as_main_moves(monkeypatch):
    import jobs
    monkeypatch.setattr(jobs, "update_quiet", lambda now=None: False)
    jobs._WATCH.update(etag=None, sha=None, quiet_until=0.0)
    ran, sent = [], []

    class R:
        def __init__(self, code, sha=""):
            self.status_code, self.text, self.headers = code, sha, {"ETag": '"' + sha + '"'}
    replies = [R(200, "aaa"), R(304), R(200, "bbb"), R(403)]
    monkeypatch.setenv("SUPERVISOR_TOKEN", "t")
    monkeypatch.setattr(jobs.requests, "get", lambda url, headers, **kw: sent.append(dict(headers)) or replies.pop(0))
    monkeypatch.setattr(jobs, "self_update", lambda cfg: ran.append(1))
    jobs.watch_github({})                  # first look: just remembers main
    jobs.watch_github({})                  # unchanged: a 304, nothing to do
    assert ran == [] and sent[1]["If-None-Match"] == '"aaa"'
    jobs.watch_github({})                  # main moved: update now
    assert ran == [1]
    jobs.watch_github({})                  # rate-limited: back off
    jobs.watch_github({})
    assert len(sent) == 4
    jobs.watch_github({"auto_update": False})
    assert len(sent) == 4



def test_no_update_checks_overnight_or_in_weekday_working_hours():
    import jobs
    at = lambda d, h: datetime(2026, 12, d, h, 0, tzinfo=db.LOCAL_TZ)   # 7 Dec 2026 is a Monday
    assert jobs.update_quiet(at(7, 3)) and jobs.update_quiet(at(7, 9)) and jobs.update_quiet(at(11, 17))
    assert not jobs.update_quiet(at(7, 18)) and not jobs.update_quiet(at(7, 23))
    assert jobs.update_quiet(at(12, 7)) and not jobs.update_quiet(at(12, 8)) and not jobs.update_quiet(at(13, 14))


SCH = {**CFG, "car_schedule": "10:00-15:00"}


def test_on_a_schedule_the_car_stops_at_the_end_of_it():
    now = datetime(2026, 12, 5, 11, 0, tzinfo=db.LOCAL_TZ)
    fc = _setup(now, load_kw=1.0)
    rows = energy._rows(now - timedelta(weeks=8))
    base = energy.baseline(now, config=SCH, rows=rows)
    k = energy.roof_factor(fc, now)
    any_time = energy.outlook(CFG, 60, now, base, rows, fc, k, {"amps": 10}, False)
    sched = energy.outlook(SCH, 60, now, base, rows, fc, k, {"amps": 10}, False)
    assert sched["car"]["until"] == "15:00" and any_time["car"]["until"] == any_time["evening"]
    assert sched["car"]["soc"] >= any_time["car"]["soc"]          # less car, more battery


def test_on_a_schedule_not_plugged_in_says_how_long_it_could_go():
    now = datetime(2026, 12, 5, 9, 0, tzinfo=db.LOCAL_TZ)
    fc = _setup(now, load_kw=1.0)
    recent(now, fc, 1.0, soc=60)
    o = energy.plan(SCH, 60, now)["outlook"]
    w = o["car_window"]
    assert w["from"] == "10:00" and w["until"] == "15:00" and w["amps"] == 10
    assert w["ok"] or w["stop_by"] is None or "10:00" < w["stop_by"] < "15:00"


def test_on_a_schedule_a_car_left_plugged_in_since_the_day_is_idle_at_night():
    now = datetime(2026, 12, 4, 23, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=0.4)
    energy.set_car(SCH, plugged=True, amps=10, soc=50, now=now.replace(hour=9))
    p = energy.plan(SCH, 60, now)
    assert p["detected"] is False and p["car_schedule"] == "10:00-15:00"
    assert energy.car_alert(p, now) is None
    # tonight's offer is still worked out from the usual night
    assert any(o["hours"] for o in p["options"])


def test_on_a_schedule_plugging_in_tonight_takes_up_the_offer():
    now = datetime(2026, 12, 4, 23, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=0.4)
    energy.set_car(SCH, plugged=True, amps=6, soc=50, now=now - timedelta(minutes=30))
    p = energy.plan(SCH, 60, now)
    assert p["detected"] is True and p["detected_how"] == "manual"


def test_on_a_schedule_filling_takes_days_and_only_charges_in_the_window():
    now = datetime(2026, 12, 5, 21, 0, tzinfo=db.LOCAL_TZ)
    info = energy.car_info({**SCH, "car_battery_kwh": 65}, {"soc": 50, "plugged": True, "amps": 10}, now, 0.0)
    kw = energy.ev_kw(10, SCH)
    assert info["days_full"]["10"] == round(info["to_full_kwh"] / (kw * 5), 1)
    bands = {p["band"] for p in info["cloud"]["parts"]}
    assert bands <= {"shoulder", "free", "off-peak"}               # never peak: it stops at 3
    assert info["cloud"]["demand_cost"] == 0


def test_tonight_says_when_the_battery_runs_out_if_it_will():
    now = datetime(2026, 12, 4, 18, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=1.0)
    base = energy.baseline(now, config=CFG)
    until = now.replace(hour=6) + timedelta(days=1)
    short = energy._tonight(CFG, base, None, None, 20, now, until)    # 3 kWh over reserve, ~12 needed
    assert short["spare_kwh"] < 0 and short["runs_out"] and "18:00" < short["runs_out"] <= "23:59"
    full = energy._tonight(CFG, base, None, None, 100, now, until)
    assert full["spare_kwh"] > 0 and full["runs_out"] is None



def test_weekend_nights_are_planned_from_weekend_nights():
    now = datetime(2026, 12, 7, 20, 0, tzinfo=db.LOCAL_TZ)           # a Monday
    t = (now - timedelta(days=14)).replace(minute=0)
    while t < now - timedelta(minutes=20):
        kw = 2.0 if t.weekday() >= 5 else 0.6                         # busy weekends
        energy.record({"load_w": kw * 1000, "pv_w": 0, "battery_w": 0, "soc": 70}, t)
        t += timedelta(minutes=5)
    base = energy.baseline(now, config=CFG)
    sat = datetime(2026, 12, 12, 21, 0, tzinfo=db.LOCAL_TZ)
    tue = datetime(2026, 12, 8, 21, 0, tzinfo=db.LOCAL_TZ)
    assert abs(energy.normal_kw(base, sat) - 2.0) < 0.05
    assert abs(energy.normal_kw(base, tue) - 0.6) < 0.05


def _night(d, pred, act, weekend=False, temp=20, hours=None, act_hours=None):
    return {"night": d, "model": energy.MODEL, "from": "x", "until": d + "T19:00:00Z", "until_local": "06:30",
            "predicted_kwh": pred, "weekend": weekend, "night_temp": temp, "hours": hours or [],
            "actual": {"house_kwh": act, "car_kwh": 0, "battery_kwh": act, "cover": 1.0,
                       "hours": act_hours or {}}}


def test_patterns_say_what_the_misses_have_in_common():
    hrs = [{"h": 19, "kwh": 1.0}, {"h": 20, "kwh": 1.0}]
    log = [_night("2026-11-28", 10, 13, weekend=True, hours=hrs, act_hours={"19": 1.8, "20": 1.0}),
           _night("2026-11-29", 10, 12.5, weekend=True, hours=hrs, act_hours={"19": 1.7, "20": 1.1}),
           _night("2026-12-01", 10, 10.2, hours=hrs, act_hours={"19": 1.1, "20": 1.0}),
           _night("2026-12-02", 10, 9.9, hours=hrs, act_hours={"19": 1.0, "20": 0.9})]
    db.set_json_setting(energy.NIGHT_LOG_KEY, log)
    pats = energy.night_check(CFG, datetime(2026, 12, 5, 9, 0, tzinfo=db.LOCAL_TZ))["patterns"]
    assert pats[0] == "Avg +14%" and "Weekends +28%" in pats and "7pm–8pm +0.4 kWh" in pats


def test_no_patterns_from_too_few_nights():
    db.set_json_setting(energy.NIGHT_LOG_KEY, [_night("2026-12-01", 10, 14)])
    assert energy.night_check(CFG, datetime(2026, 12, 5, 9, 0, tzinfo=db.LOCAL_TZ))["patterns"] == []


def test_morning_car_is_not_blamed_for_a_night_that_is_short_anyway():
    # A sunny day fills the battery with or without the car, but a heavy
    # night (aircon) is short regardless: the car isn't the problem, so
    # the morning must not say unplug.
    now = datetime(2026, 12, 5, 7, 0, tzinfo=db.LOCAL_TZ)
    cfg = dict(CFG, battery_kwh=10, car_schedule="10:00-15:00")   # small battery: short night anyway
    fc = _setup(now, load_kw=1.0)
    rows = energy._rows(now - timedelta(weeks=8))
    base = energy.baseline(now, config=cfg, rows=rows)
    k = energy.roof_factor(fc, now)
    o = energy.outlook(cfg, 60, now, base, rows, fc, k, {"amps": 8}, False)
    assert o["full_at"]                                   # the sun fills it anyway
    assert o["tonight"]["spare_kwh"] < 0.3                # tonight short without the car too
    assert o["car"]["ok"] and o["car"]["stop_by"] is None



def _car_morning(load_kw, k=6.0):
    now = datetime(2026, 12, 5, 7, 20, tzinfo=db.LOCAL_TZ)
    fc = _setup(now, k=k, load_kw=load_kw)
    rows = energy._rows(now - timedelta(weeks=8))
    base = energy.baseline(now, config=CFG, rows=rows)
    return energy.outlook(CFG, 26, now, base, rows, fc, energy.roof_factor(fc, now), {"amps": 10}, False)


def test_free_window_car_doesnt_take_the_batterys_sun():
    # 7:20 am, a low battery filling, the car on at 10 A, no schedule. Grid
    # power is free 11-2: the car costs the battery nothing then, so it
    # mustn't be told to unplug in the middle of it (it used to say 12:55).
    c = _car_morning(1.2)["car"]
    assert not c["ok"] and c["stop_by"] >= "14:00" and "pause" not in c


def test_car_stopping_before_the_free_window_is_a_pause():
    # The morning sun can't carry the car and fill the battery: off until
    # the free window opens, then back on - not "unplug" for the day.
    c = _car_morning(1.4)["car"]
    assert c["stop_by"] < "11:00"
    p = c["pause"]
    assert p["from"] == c["stop_by"] and p["to"] == "11:00" and p["until"] >= "14:00" and p["free_until"] == "14:00"


def test_car_isnt_blamed_when_tonight_runs_out_after_midnight_anyway():
    # 8 am, the car on its 10-3 schedule, a heavy house: tonight runs out in
    # the small hours with or without the car. Sun in the car is worth what
    # it is in the battery then, so no "unplug" - and never one inside the
    # free window.
    now = datetime(2026, 12, 5, 8, 0, tzinfo=db.LOCAL_TZ)
    cfg = dict(CFG, battery_kwh=30, car_schedule="10:00-15:00")
    fc = _setup(now, k=6.0, load_kw=1.9)
    rows = energy._rows(now - timedelta(weeks=8))
    base = energy.baseline(now, config=cfg, rows=rows)
    o = energy.outlook(cfg, 31, now, base, rows, fc, energy.roof_factor(fc, now), {"amps": 10}, False)
    assert o["tonight"]["spare_kwh"] < 0.3 and not ("12:00" <= o["tonight"]["runs_out"] < "21:00")
    c = o["car"]
    assert c["ok"] and c["stop_by"] is None


def test_car_by_three_pm_in_percent_and_km():
    # 10 A from 10 to 3 = 5 h x 2.4 kW x 0.88 into a 65 kWh car = +16 %,
    # ~65 km at 16 kWh/100 km; from 50 % that's ~66 % by 3 pm
    cfg = dict(CFG, ev_amps="6,8,10", car_schedule="10:00-15:00")
    now = datetime(2026, 12, 14, 8, 0, tzinfo=db.LOCAL_TZ)
    b = energy.car_by_end(cfg, 50.0, 10, now)
    kw = energy.ev_kw(10, cfg)
    kwh = 5 * kw * energy.CHG_EFF
    assert b["at"] == "15:00" and b["day"] == "today"
    assert b["added_pct"] == round(kwh / 65 * 100) and b["soc"] == round(50 + kwh / 65 * 100)
    assert abs(b["km"] - kwh / 16 * 100) <= 5
    # after 3 pm it's tomorrow's window; nearly full caps at full
    late = energy.car_by_end(cfg, 95.0, 10, now.replace(hour=16))
    assert late["day"] == "tomorrow" and late["soc"] == 100 and late["full"]
    # level unknown: still the % and km added
    assert energy.car_by_end(cfg, None, 10, now)["soc"] is None


def test_plugged_in_before_the_window_doesnt_count_as_charging():
    # pressed "plugged in" at 7 am with a 10-3 schedule: nothing until 10
    cfg = dict(CFG, car_schedule="10:00-15:00")
    t7 = datetime(2026, 12, 14, 7, 0, tzinfo=db.LOCAL_TZ)
    energy.set_car(cfg, soc=50, now=t7)
    energy.set_car(cfg, plugged=True, amps=10, now=t7)
    st = energy.car_state()
    assert round(energy.car_soc_now(cfg, st, t7.replace(hour=9, minute=59))) == 50
    at11 = energy.car_soc_now(cfg, st, t7.replace(hour=11))
    assert abs(at11 - (50 + energy.ev_kw(10, cfg) * energy.CHG_EFF / 65 * 100)) < 0.2
    # after 3 pm it stops rising
    assert abs(energy.car_soc_now(cfg, st, t7.replace(hour=17)) - energy.car_soc_now(cfg, st, t7.replace(hour=15))) < 0.01
    # the overnight offer: pressed after the window closed, it charges straight away
    db.set_json_setting(energy.CAR_KEY, None)
    t18 = t7.replace(hour=18)
    energy.set_car(cfg, soc=50, now=t18)
    energy.set_car(cfg, plugged=True, amps=10, now=t18)
    assert energy.car_soc_now(cfg, energy.car_state(), t18.replace(hour=20)) > 55


def test_afternoon_sun_still_plans_tonight_and_the_car():
    """3:35 pm, sun covering the house, battery full: tonight is answered
    (from the evening, not "running on solar") with a car check per current."""
    now = datetime(2026, 12, 4, 15, 35, tzinfo=db.LOCAL_TZ)
    fc = _fc_days(now)
    seed_with_pv(now, fc, k=6.0)
    db.set_json_setting(energy.SOLAR_FC_KEY, fc)
    p = energy.plan(CFG, 100, now, pv_w=6200, load_w=5100)
    n = p["tonight"]
    assert p["solar_now"] is True and n is not None
    assert n["from_now"] is False and n["soc"] == 100
    assert n["need_kwh"] > 3 and n["spare_kwh"] > 0
    assert [c["amps"] for c in n["cars"]] == [6, 8, 10]
    for c in n["cars"]:
        assert c["all_night"] or c["stop_by"]
        assert c["car_kwh"] <= n["spare_kwh"] * 1.0 + 0.1      # never more than the spare


def test_tonight_with_nothing_spare_offers_no_car():
    now = datetime(2026, 12, 4, 22, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=2.5)
    p = energy.plan(CFG, 20, now)
    n = p["tonight"]
    assert n["from_now"] is True and n["spare_kwh"] < 0.3
    assert all(c["car_kwh"] == 0 and not c["all_night"] for c in n["cars"])


# ---- Dec 2026: "it said the battery would last the night. It didn't."

SCHED = {**CFG, "car_schedule": "10:00-15:00", "ev_first_charge": "2026-11-01"}


def _put(rows):
    c = db.connect()
    with c:
        c.executemany("INSERT OR REPLACE INTO energy_samples(ts, load_w, pv_w, battery_w, soc) VALUES(?,?,?,?,?)",
                      [(db.to_utc_iso(t.astimezone(db.UTC)), kw * 1000, 0, bat, soc) for t, kw, bat, soc in rows])


def _cycling(now, days, on=2.0, bat=0, soc=70):
    """0.5 kW, plus an aircon on 25 minutes in every 60 — a different 25 each night."""
    t, out = now - timedelta(days=days), []
    while t < now:
        off = (t.toordinal() * 25) % 60
        out.append((t, 0.5 + (on if (t.minute + off) % 60 < 25 else 0), bat, soc))
        t += timedelta(minutes=5)
    return out


def test_a_cycling_aircon_counts_in_the_nights_total():
    now = datetime(2026, 12, 9, 21, 0, tzinfo=db.LOCAL_TZ)
    _put(_cycling(now, 21))
    base = energy.baseline(now, config=CFG)
    need = energy.house_need_kwh(base, now, now + timedelta(hours=8))
    real = 8 * (0.5 + 2.0 * 25 / 60) / energy.INVERTER_EFF
    assert abs(need - real) < real * 0.08            # the middle of each half-hour said ~4


def test_an_aircon_the_size_of_a_charger_step_stays_house_load():
    now = datetime(2026, 12, 9, 21, 0, tzinfo=db.LOCAL_TZ)
    rows, t = [], now - timedelta(hours=3)
    while t < now:
        rows.append((t, 0.6 + (1.92 if t >= now - timedelta(hours=2) else 0), 0, 70))
        t += timedelta(minutes=5)
    _put(rows)
    got = energy._rows(now - timedelta(hours=4))
    assert energy.car_loads(got, SCHED) == {}
    # unless the household said it was the car, then or since
    db.set_json_setting(energy.CAR_LOG_KEY, [[db.to_utc_iso((now - timedelta(hours=2)).astimezone(db.UTC)),
                                              db.to_utc_iso(now.astimezone(db.UTC))]])
    assert len(energy.car_loads(got, SCHED)) > 20


def test_pressing_unplugged_keeps_when_the_car_was_on():
    a = datetime(2026, 12, 9, 18, 0, tzinfo=db.LOCAL_TZ)
    energy.set_car(SCHED, plugged=True, amps=6, now=a)
    energy.set_car(SCHED, plugged=False, now=a + timedelta(hours=3))
    log = db.get_json_setting(energy.CAR_LOG_KEY)
    assert len(log) == 1 and log[0][0] < log[0][1]


def test_a_busy_house_right_now_changes_tonight():
    """9 pm, 46 %, 3.5 kW against a usual 1 kW: it used to say it lasts."""
    now = datetime(2026, 12, 9, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=1.0)
    calm = energy.plan(SCHED, 80, now)["tonight"]
    for m in range(5, 65, 5):
        energy.record({"load_w": 3500, "pv_w": 0, "battery_w": -3500, "soc": 46}, now - timedelta(minutes=m))
    n = energy.plan(SCHED, 46, now, load_w=3500, pv_w=0)["tonight"]
    assert calm["state"] == "lasts" and calm["cars"][0]["car_kwh"] > 0
    assert n["state"] == "short" and n["spare_kwh"] < 0
    assert n["early"] >= "23:30" or n["early"] <= "00:30"       # flat out it's 11:55 pm
    assert all(c["car_kwh"] == 0 for c in n["cars"])


def test_the_car_just_unplugged_isnt_taken_for_a_busy_house():
    now = datetime(2026, 12, 9, 21, 0, tzinfo=db.LOCAL_TZ)
    seed(now, night_kw=1.0)
    for m in range(5, 125, 5):
        energy.record({"load_w": 1000 + (1920 if m > 15 else 0), "pv_w": 0, "battery_w": 0, "soc": 70},
                      now - timedelta(minutes=m))
    base = energy.baseline(now, config=SCHED)
    assert abs(energy.live_extra(SCHED, base, now, None)["kw"]) < 0.15


def test_the_replay_measures_itself_and_the_battery():
    now = datetime(2026, 12, 9, 12, 0, tzinfo=db.LOCAL_TZ)
    rows, soc = [], 100.0
    for t, kw, _, _ in _cycling(now, 21):
        night = t.hour >= 18 or t.hour < 6
        soc = max(0.0, soc - kw / 12 / 24 * 100) if night else 100.0     # 24 kWh delivered, not 28.5
        rows.append((t, kw, -kw * 1000 if night else 0, soc))
    _put(rows)
    cal = energy.calibrate(CFG, now)
    assert cal["nights"] >= 6 and cal["off_kwh"] < cal["old_off_kwh"]
    assert cal["lo"] < cal["mid"] < cal["hi"]
    assert abs(cal["cap"] - 24 / 28.5) < 0.03
    assert abs(energy._capacity(CFG) - 30 * cal["cap"]) < 0.01
    assert energy.plan(CFG, 80, now.replace(hour=21))["check"]["nights"] == cal["nights"]
