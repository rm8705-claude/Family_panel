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
    yield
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
    assert p["suggest"] == 6 and "until" in p["advice"]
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
