"""Family Panel — self-hosted family wall calendar.

Flask backend + JSON API. Frontend is a single-page vanilla-JS app in static/.
Not an icubed work tool: domestic design system, no icubed branding.
"""
import json
import os
import re
from datetime import date, datetime, time, timedelta

from flask import Flask, jsonify, request, send_from_directory

import db
from config import BASE_DIR, load_config, env

APP_VERSION = "0.87.1"

CONFIG = load_config()
db.init_db(CONFIG)

import recipes as _recipes_mod
_recipes_mod.seed_starters()
_recipes_mod.upgrade_starter_methods()

# static_folder=None: Flask's automatic static handler doesn't set the
# Cache-Control our versioned-URL scheme needs, so /api_static below (mounted
# at the same /static/<path> URL) fully replaces it rather than sitting
# alongside it.
app = Flask(__name__, static_folder=None)


def pin_required() -> bool:
    """The PIN is off unless the add-on's require_pin option turns it on: on
    a family wall the pad (and the keyboard it pulled up) was more nuisance
    than protection."""
    return env("REQUIRE_PIN", "false").strip().lower() in ("1", "true", "yes", "on")


def admin_pin_ok() -> bool:
    if not pin_required():
        return True
    pin = env("ADMIN_PIN", "0000")
    return request.headers.get("X-Admin-Pin", "") == pin


def require_pin():
    if not admin_pin_ok():
        return jsonify({"error": "Admin PIN required"}), 403
    return None


@app.post("/api/pin/check")
def api_pin_check():
    """Lets the PIN pad say straight away whether the PIN is right, instead
    of finding out on the first protected save (and losing the form)."""
    if (resp := require_pin()) is not None:
        return resp
    return jsonify({"ok": True})


# ------------------------------------------------------------------ shell

@app.get("/")
def index():
    """Serve the shell with every asset URL stamped ?v=<APP_VERSION>.

    A kiosk tablet is rarely closed, so its browser cache is rarely cleared
    either — after an update it kept running last release's app.js while the
    server had already moved on, invisibly, until someone happened to notice
    a stale feature. Versioning the URL means a new release is a genuinely
    different URL, so there is nothing STALE to serve; the browser is free to
    cache each version's asset forever (see api_static below) since it will
    never be asked for that exact URL again after the next release.
    """
    path = os.path.join(BASE_DIR, "static", "index.html")
    with open(path, encoding="utf-8") as f:
        html = f.read().replace("{{V}}", APP_VERSION)
    resp = app.response_class(html, mimetype="text/html")
    # The shell itself must always be re-fetched — it's the one file whose
    # URL never changes, so it's the one thing that's actually allowed to be
    # cached is nothing.
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/static/<path:filename>")
def api_static(filename):
    resp = send_from_directory(os.path.join(BASE_DIR, "static"), filename)
    # Safe to cache hard: a version bump changes the referring ?v= URL, so a
    # cached copy is never asked for again once it's actually stale.
    resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return resp


@app.get("/healthz")
def healthz():
    return f"ok v{APP_VERSION}"


# ------------------------------------------------------------------ status

@app.get("/api/status")
def api_status():
    jobs = {}
    for job in ("ics", "imap", "weather", "ha", "photos", "sports"):
        jobs[job] = db.get_json_setting(f"sync:{job}")
    feeds = {}
    for feed in CONFIG.get("ics_feeds", []):
        feeds[feed["name"]] = db.get_json_setting(f"sync:feed:{feed['name']}")
    return jsonify({
        "version": APP_VERSION,
        "now_utc": db.utc_now_iso(),
        "today_local": db.local_today().isoformat(),
        "jobs": jobs,
        "feeds": feeds,
        "config": {
            "people": CONFIG.get("people", []),
            "screen": CONFIG.get("screen", {}),
            # feed metadata only — the secret URLs never leave the backend
            "feeds": [
                {"name": f.get("name"), "person": f.get("person"),
                 "kind": f.get("kind", "calendar")}
                for f in CONFIG.get("ics_feeds", []) or []
            ],
            "ha_tiles": [
                {k: v for k, v in t.items() if k != "token"}
                for t in CONFIG.get("ha_tiles", [])
            ],
            "assist": _assist_available(),
            "pin_required": pin_required(),
            # first names for the Santa scene's gift tags (add-on option)
            "santa_kids": [n.strip() for n in str(CONFIG.get("santa_kids") or "").split(",") if n.strip()],
        },
    })


def _assist_available():
    import assist
    return assist.available(CONFIG)


# ------------------------------------------------------------------ agenda

def _parse_date(s, fallback: date | None = None) -> date:
    if not s:
        if fallback is None:
            raise ValueError("date required")
        return fallback
    return date.fromisoformat(s)


def _event_window_rows(from_d: date, to_d: date):
    """All ICS + local events overlapping the inclusive local date range."""
    win_start = db.local_date_to_utc_iso(from_d)
    win_end = db.local_date_to_utc_iso(to_d + timedelta(days=1))
    conn = db.connect()
    events = []
    for row in conn.execute(
            "SELECT * FROM ics_cache WHERE start_utc < ? AND end_utc > ?",
            (win_end, win_start)):
        events.append(db.event_local_shape(row, "ics", feed=row["feed"]))
    for row in conn.execute(
            "SELECT * FROM events_local WHERE start_utc < ? AND end_utc > ?",
            (win_end, win_start)):
        events.append(db.event_local_shape(row, "local"))
    # within a date: all-day first, then by start time, then title
    events.sort(key=lambda e: (e["date"], 0 if e["all_day"] else 1,
                               e["start"] or "", e["title"].lower()))
    return events


@app.get("/api/agenda")
def api_agenda():
    try:
        from_d = _parse_date(request.args.get("from"), db.local_today())
        to_d = _parse_date(request.args.get("to"), from_d + timedelta(days=1))
    except ValueError:
        return jsonify({"error": "Bad date — use YYYY-MM-DD"}), 400
    return jsonify({
        "from": from_d.isoformat(), "to": to_d.isoformat(),
        "events": _event_window_rows(from_d, to_d),
        "last_sync": db.get_json_setting("sync:ics"),
    })


# ------------------------------------------------------------------ local events

def _event_times_from_payload(body: dict, existing: dict | None = None):
    """Turn {date, all_day, start, end, end_date} into stored UTC strings."""
    cur = existing or {}
    d = _parse_date(body.get("date") or cur.get("date"))
    all_day = bool(body.get("all_day", cur.get("all_day", False)))
    if all_day:
        end_raw = body.get("end_date") or cur.get("end_date")
        end_d = _parse_date(end_raw, d)
        if end_d < d:
            end_d = d
        return (db.local_date_to_utc_iso(d),
                db.local_date_to_utc_iso(end_d + timedelta(days=1)), 1)
    start_s = body.get("start", cur.get("start")) or "09:00"
    end_s = body.get("end", cur.get("end"))
    start_t = time.fromisoformat(start_s)
    start_dt = datetime.combine(d, start_t, tzinfo=db.LOCAL_TZ)
    if end_s:
        end_dt = datetime.combine(d, time.fromisoformat(end_s), tzinfo=db.LOCAL_TZ)
        if end_dt <= start_dt:                    # crosses midnight
            end_dt += timedelta(days=1)
    else:
        end_dt = start_dt + timedelta(hours=1)
    return db.to_utc_iso(start_dt), db.to_utc_iso(end_dt), 0


def _local_event_json(event_id: int):
    row = db.connect().execute(
        "SELECT * FROM events_local WHERE id=?", (event_id,)).fetchone()
    return db.event_local_shape(row, "local") if row else None


@app.post("/api/events")
def api_event_create():
    body = request.get_json(force=True, silent=True) or {}
    if not (body.get("title") or "").strip():
        return jsonify({"error": "Title is required"}), 400
    try:
        start_utc, end_utc, all_day = _event_times_from_payload(body)
    except (ValueError, TypeError):
        return jsonify({"error": "Bad date or time — use YYYY-MM-DD and HH:MM"}), 400
    conn = db.connect()
    with conn:
        cur = conn.execute(
            "INSERT INTO events_local(title, person_id, start_utc, end_utc, all_day,"
            " location, notes, countdown, source) VALUES(?,?,?,?,?,?,?,?, 'manual')",
            (body["title"].strip(), body.get("person_id"), start_utc, end_utc, all_day,
             body.get("location"), body.get("notes"),
             1 if body.get("countdown") else 0))
    return jsonify(_local_event_json(cur.lastrowid)), 201


@app.patch("/api/events/<int:event_id>")
def api_event_update(event_id):
    existing = _local_event_json(event_id)
    if existing is None:
        return jsonify({"error": "Event not found (Google events are read-only)"}), 404
    body = request.get_json(force=True, silent=True) or {}
    try:
        start_utc, end_utc, all_day = _event_times_from_payload(body, existing)
    except (ValueError, TypeError):
        return jsonify({"error": "Bad date or time — use YYYY-MM-DD and HH:MM"}), 400
    fields = {
        "title": (body.get("title") or existing["title"]).strip(),
        "person_id": body.get("person_id", existing["person_id"]),
        "location": body.get("location", existing["location"]),
        "notes": body.get("notes", existing["notes"]),
        "countdown": 1 if body.get("countdown", existing["countdown"]) else 0,
        "start_utc": start_utc, "end_utc": end_utc, "all_day": all_day,
    }
    conn = db.connect()
    with conn:
        conn.execute(
            "UPDATE events_local SET title=?, person_id=?, location=?, notes=?,"
            " countdown=?, start_utc=?, end_utc=?, all_day=? WHERE id=?",
            (*fields.values(), event_id))
    return jsonify(_local_event_json(event_id))


@app.delete("/api/events/<int:event_id>")
def api_event_delete(event_id):
    conn = db.connect()
    with conn:
        cur = conn.execute("DELETE FROM events_local WHERE id=?", (event_id,))
    if cur.rowcount == 0:
        return jsonify({"error": "Event not found (Google events are read-only)"}), 404
    return jsonify({"ok": True})


# ------------------------------------------------------------------ chores + stars

WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]


def _monday(d: date) -> date:
    return d - timedelta(days=d.weekday())


REPEATS = ("weekly", "fortnightly", "monthly")


def chore_due(row, d: date) -> bool:
    """Is this chore on the list for date d?
    weekly       every chosen weekday
    fortnightly  chosen weekdays, every second week, counted from `anchor`
                 (the Monday of an "on" week) — two fortnightly chores with
                 anchors a week apart take turns
    monthly      the first of each chosen weekday in the month (day 1-7),
                 e.g. "first Saturday of the month"
    """
    if WEEKDAY_CODES[d.weekday()] not in str(row["days"] or "").split(","):
        return False
    rep = (row["repeat"] if "repeat" in row.keys() else None) or "weekly"
    if rep == "fortnightly":
        try:
            anchor = date.fromisoformat(row["anchor"]) if row["anchor"] else None
        except ValueError:
            anchor = None
        if anchor is None:
            return True
        return ((_monday(d) - _monday(anchor)).days // 7) % 2 == 0
    if rep == "monthly":
        return d.day <= 7
    return True


def _stars_earned(conn, person_id: str, from_d: date | None = None,
                  to_d: date | None = None) -> int:
    q = ("SELECT COALESCE(SUM(c.stars),0) AS s FROM chore_done cd"
         " JOIN chores c ON c.id = cd.chore_id WHERE c.person_id=?")
    args: list = [person_id]
    if from_d:
        q += " AND cd.date >= ?"
        args.append(from_d.isoformat())
    if to_d:
        q += " AND cd.date <= ?"
        args.append(to_d.isoformat())
    return conn.execute(q, args).fetchone()["s"]


@app.get("/api/chores/today")
def api_chores_today():
    try:
        d = _parse_date(request.args.get("date"), db.local_today())
    except ValueError:
        return jsonify({"error": "Bad date — use YYYY-MM-DD"}), 400
    weekday = WEEKDAY_CODES[d.weekday()]
    week_start = _monday(d)
    conn = db.connect()
    done_ids = {r["chore_id"] for r in conn.execute(
        "SELECT chore_id FROM chore_done WHERE date=?", (d.isoformat(),))}
    slot_order = {"morning": 0, "afternoon": 1, "evening": 2}
    people = []
    for p in CONFIG.get("people", []):
        chores = [
            {"id": r["id"], "title": r["title"], "slot": r["slot"],
             "stars": r["stars"], "done": r["id"] in done_ids}
            for r in conn.execute(
                "SELECT * FROM chores WHERE person_id=? AND days LIKE ?",
                (p["id"], f"%{weekday}%"))
            if chore_due(r, d)
        ]
        chores.sort(key=lambda c: (slot_order.get(c["slot"], 3), c["title"].lower()))
        people.append({
            "id": p["id"], "name": p["name"], "colour": p["colour"],
            "stars_week": _stars_earned(conn, p["id"], week_start,
                                        week_start + timedelta(days=6)),
            "chores": chores,
        })
    return jsonify({"date": d.isoformat(), "weekday": weekday, "people": people})


@app.post("/api/chores/<int:chore_id>/toggle")
def api_chore_toggle(chore_id):
    try:
        d = _parse_date(request.args.get("date"), db.local_today())
    except ValueError:
        return jsonify({"error": "Bad date — use YYYY-MM-DD"}), 400
    conn = db.connect()
    if not conn.execute("SELECT 1 FROM chores WHERE id=?", (chore_id,)).fetchone():
        return jsonify({"error": "Chore not found"}), 404
    with conn:
        cur = conn.execute("DELETE FROM chore_done WHERE chore_id=? AND date=?",
                           (chore_id, d.isoformat()))
        done = False
        if cur.rowcount == 0:
            conn.execute(
                "INSERT INTO chore_done(chore_id, date, done_at) VALUES(?,?,?)",
                (chore_id, d.isoformat(), db.utc_now_iso()))
            done = True
    return jsonify({"id": chore_id, "date": d.isoformat(), "done": done})


@app.get("/api/chores")
def api_chores_list():
    rows = db.connect().execute("SELECT * FROM chores ORDER BY person_id, slot").fetchall()
    return jsonify({"chores": [dict(r) for r in rows]})


def _chore_payload_ok(body):
    days = [x.strip().upper() for x in (body.get("days") or "").split(",") if x.strip()]
    if not (body.get("title") or "").strip():
        return None, "Title is required"
    if body.get("person_id") not in {p["id"] for p in CONFIG.get("people", [])}:
        return None, "Unknown person"
    if not days or any(x not in WEEKDAY_CODES for x in days):
        return None, "Days must be codes like MO,TU,WE"
    if body.get("slot", "morning") not in ("morning", "afternoon", "evening"):
        return None, "Slot must be morning, afternoon or evening"
    repeat = body.get("repeat") or "weekly"
    if repeat not in REPEATS:
        return None, "Repeat must be weekly, fortnightly or monthly"
    anchor = None
    if repeat == "fortnightly":
        # "start": "next" puts the first week a week later, so two
        # fortnightly chores can alternate; an existing anchor is kept.
        try:
            anchor = date.fromisoformat(body["anchor"]) if body.get("anchor") else None
        except ValueError:
            anchor = None
        if anchor is None or body.get("start") in ("this", "next"):
            anchor = _monday(db.local_today()) + timedelta(days=7 if body.get("start") == "next" else 0)
        anchor = _monday(anchor).isoformat()
    try:
        stars = max(0, int(body.get("stars", 1)))
    except (TypeError, ValueError):
        return None, "Stars must be a number"
    return {
        "title": body["title"].strip(), "person_id": body["person_id"],
        "days": ",".join(days), "slot": body.get("slot", "morning"),
        "stars": stars, "repeat": repeat, "anchor": anchor,
    }, None


@app.post("/api/chores")
def api_chore_create():
    if (resp := require_pin()) is not None:
        return resp
    payload, err = _chore_payload_ok(request.get_json(force=True, silent=True) or {})
    if err:
        return jsonify({"error": err}), 400
    conn = db.connect()
    with conn:
        cur = conn.execute(
            "INSERT INTO chores(title, person_id, days, slot, stars, repeat, anchor) "
            "VALUES(?,?,?,?,?,?,?)", tuple(payload.values()))
    row = conn.execute("SELECT * FROM chores WHERE id=?", (cur.lastrowid,)).fetchone()
    return jsonify(dict(row)), 201


# ---- paste a list of chores ----
_DAY_WORDS = {"mon": "MO", "monday": "MO", "tue": "TU", "tues": "TU", "tuesday": "TU",
              "wed": "WE", "wednesday": "WE", "thu": "TH", "thur": "TH", "thurs": "TH",
              "thursday": "TH", "fri": "FR", "friday": "FR", "sat": "SA", "saturday": "SA",
              "sun": "SU", "sunday": "SU"}
_DAY_GROUPS = {"weekdays": "MO,TU,WE,TH,FR", "weekends": "SA,SU", "weekend": "SA,SU",
               "every day": "MO,TU,WE,TH,FR,SA,SU", "daily": "MO,TU,WE,TH,FR,SA,SU"}


def _parse_days(text: str) -> str | None:
    t = text.strip().lower()
    if t in _DAY_GROUPS:
        return _DAY_GROUPS[t]
    out = []
    for part in re.split(r"[,\s/&+]+|\band\b", t):
        part = part.strip()
        if not part:
            continue
        code = _DAY_WORDS.get(part) or (part.upper() if part.upper() in WEEKDAY_CODES else None)
        if not code:
            return None
        if code not in out:
            out.append(code)
    return ",".join(out) or None


def parse_chore_line(line: str) -> dict:
    """Title | Who | Days | Time | Repeat | Stars — only the first three are
    required. Time: morning/afternoon/evening (default evening). Repeat:
    weekly, fortnightly, fortnightly next, monthly (default weekly).
    Stars default 0: these are jobs, not rewards, unless you say so."""
    parts = [p.strip() for p in line.split("|")]
    if len(parts) < 3:
        raise ValueError("Needs at least: Title | Who | Days")
    title, who, days_txt = parts[0], parts[1], parts[2]
    people = CONFIG.get("people", []) or []
    person = next((p for p in people if who.lower() in (str(p.get("name", "")).lower(),
                                                         str(p.get("id", "")).lower())), None)
    if person is None:
        raise ValueError(f"No one called “{who}” on the panel")
    days = _parse_days(days_txt)
    if not days:
        raise ValueError(f"Can't read the days “{days_txt}”")
    slot = (parts[3].lower() if len(parts) > 3 and parts[3] else "evening")
    rep_txt = (parts[4].lower() if len(parts) > 4 and parts[4] else "weekly")
    start = None
    if rep_txt.startswith("fortnightly"):
        start = "next" if "next" in rep_txt else "this"
        rep_txt = "fortnightly"
    stars = parts[5] if len(parts) > 5 and parts[5] else 0
    payload, err = _chore_payload_ok({"title": title, "person_id": person["id"], "days": days,
                                      "slot": slot, "repeat": rep_txt, "start": start,
                                      "stars": stars})
    if err:
        raise ValueError(err)
    return payload


@app.post("/api/chores/bulk")
def api_chores_bulk():
    """Paste a list (one chore per line). dry_run: true checks every line and
    saves nothing; otherwise all good lines are added in one go."""
    if (resp := require_pin()) is not None:
        return resp
    body = request.get_json(force=True, silent=True) or {}
    rows, good = [], []
    for n, raw in enumerate(str(body.get("text") or "").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        try:
            payload = parse_chore_line(line)
            rows.append({"line": n, "ok": True, "chore": payload})
            good.append(payload)
        except ValueError as e:
            rows.append({"line": n, "ok": False, "text": line, "error": str(e)})
    created = 0
    if not body.get("dry_run") and good:
        conn = db.connect()
        with conn:
            for p in good:
                conn.execute("INSERT INTO chores(title, person_id, days, slot, stars, repeat, anchor) "
                             "VALUES(?,?,?,?,?,?,?)", tuple(p.values()))
                created += 1
    return jsonify({"rows": rows, "created": created,
                    "errors": sum(1 for r in rows if not r["ok"])})


@app.patch("/api/chores/<int:chore_id>")
def api_chore_update(chore_id):
    if (resp := require_pin()) is not None:
        return resp
    conn = db.connect()
    row = conn.execute("SELECT * FROM chores WHERE id=?", (chore_id,)).fetchone()
    if row is None:
        return jsonify({"error": "Chore not found"}), 404
    body = {**dict(row), **(request.get_json(force=True, silent=True) or {})}
    payload, err = _chore_payload_ok(body)
    if err:
        return jsonify({"error": err}), 400
    with conn:
        conn.execute(
            "UPDATE chores SET title=?, person_id=?, days=?, slot=?, stars=?, repeat=?, anchor=? "
            "WHERE id=?",
            (*payload.values(), chore_id))
    return jsonify(dict(conn.execute(
        "SELECT * FROM chores WHERE id=?", (chore_id,)).fetchone()))


@app.delete("/api/chores/<int:chore_id>")
def api_chore_delete(chore_id):
    if (resp := require_pin()) is not None:
        return resp
    conn = db.connect()
    with conn:
        cur = conn.execute("DELETE FROM chores WHERE id=?", (chore_id,))
        conn.execute("DELETE FROM chore_done WHERE chore_id=?", (chore_id,))
    if cur.rowcount == 0:
        return jsonify({"error": "Chore not found"}), 404
    return jsonify({"ok": True})


@app.get("/api/stars")
def api_stars():
    conn = db.connect()
    week_start = _monday(db.local_today())
    people = []
    for p in CONFIG.get("people", []):
        earned_total = _stars_earned(conn, p["id"])
        redeemed = conn.execute(
            "SELECT COALESCE(SUM(stars),0) AS s FROM star_redemptions WHERE person_id=?",
            (p["id"],)).fetchone()["s"]
        people.append({
            "id": p["id"],
            "earned_week": _stars_earned(conn, p["id"], week_start,
                                         week_start + timedelta(days=6)),
            "earned_total": earned_total,
            "redeemed_total": redeemed,
            "balance": earned_total - redeemed,
        })
    return jsonify({"people": people})


@app.post("/api/stars/redeem")
def api_stars_redeem():
    if (resp := require_pin()) is not None:
        return resp
    body = request.get_json(force=True, silent=True) or {}
    person_id = body.get("person_id")
    try:
        stars = int(body.get("stars", 0))
    except (TypeError, ValueError):
        return jsonify({"error": "Stars must be a number"}), 400
    if person_id not in {p["id"] for p in CONFIG.get("people", [])}:
        return jsonify({"error": "Unknown person"}), 400
    if stars <= 0:
        return jsonify({"error": "Stars must be at least 1"}), 400
    conn = db.connect()
    balance = (_stars_earned(conn, person_id)
               - conn.execute("SELECT COALESCE(SUM(stars),0) AS s FROM star_redemptions"
                              " WHERE person_id=?", (person_id,)).fetchone()["s"])
    if stars > balance:
        return jsonify({"error": f"Only {balance} stars available"}), 400
    with conn:
        conn.execute(
            "INSERT INTO star_redemptions(person_id, stars, note, date) VALUES(?,?,?,?)",
            (person_id, stars, body.get("note"), db.local_today().isoformat()))
    return jsonify({"ok": True, "balance": balance - stars})


# ------------------------------------------------------------------ lists

def _list_json(conn, list_id: int):
    row = conn.execute("SELECT * FROM lists WHERE id=?", (list_id,)).fetchone()
    if row is None:
        return None
    items = [dict(r) for r in conn.execute(
        "SELECT * FROM list_items WHERE list_id=? ORDER BY done, id", (list_id,))]
    return {**dict(row), "items": items}


@app.get("/api/lists")
def api_lists():
    conn = db.connect()
    ids = [r["id"] for r in conn.execute("SELECT id FROM lists ORDER BY id")]
    return jsonify({"lists": [_list_json(conn, i) for i in ids]})


@app.post("/api/lists")
def api_list_create():
    body = request.get_json(force=True, silent=True) or {}
    if not (body.get("name") or "").strip():
        return jsonify({"error": "Name is required"}), 400
    kind = body.get("kind", "custom")
    if kind not in ("grocery", "todo", "custom"):
        kind = "custom"
    conn = db.connect()
    with conn:
        cur = conn.execute("INSERT INTO lists(name, kind) VALUES(?,?)",
                           (body["name"].strip(), kind))
    return jsonify(_list_json(conn, cur.lastrowid)), 201


@app.delete("/api/lists/<int:list_id>")
def api_list_delete(list_id):
    conn = db.connect()
    with conn:
        cur = conn.execute("DELETE FROM lists WHERE id=?", (list_id,))
        conn.execute("DELETE FROM list_items WHERE list_id=?", (list_id,))
    if cur.rowcount == 0:
        return jsonify({"error": "List not found"}), 404
    return jsonify({"ok": True})


@app.post("/api/lists/<int:list_id>/items")
def api_item_create(list_id):
    body = request.get_json(force=True, silent=True) or {}
    text = (body.get("text") or "").strip()
    if not text:
        return jsonify({"error": "Text is required"}), 400
    conn = db.connect()
    if not conn.execute("SELECT 1 FROM lists WHERE id=?", (list_id,)).fetchone():
        return jsonify({"error": "List not found"}), 404
    with conn:
        cur = conn.execute(
            "INSERT INTO list_items(list_id, text, done, created_at) VALUES(?,?,0,?)",
            (list_id, text, db.utc_now_iso()))
    row = conn.execute("SELECT * FROM list_items WHERE id=?", (cur.lastrowid,)).fetchone()
    return jsonify(dict(row)), 201


@app.patch("/api/items/<int:item_id>")
def api_item_update(item_id):
    conn = db.connect()
    row = conn.execute("SELECT * FROM list_items WHERE id=?", (item_id,)).fetchone()
    if row is None:
        return jsonify({"error": "Item not found"}), 404
    body = request.get_json(force=True, silent=True) or {}
    text = (body.get("text") or row["text"]).strip() or row["text"]
    done = 1 if body.get("done", bool(row["done"])) else 0
    with conn:
        conn.execute("UPDATE list_items SET text=?, done=? WHERE id=?",
                     (text, done, item_id))
    return jsonify(dict(conn.execute(
        "SELECT * FROM list_items WHERE id=?", (item_id,)).fetchone()))


@app.delete("/api/items/<int:item_id>")
def api_item_delete(item_id):
    conn = db.connect()
    with conn:
        cur = conn.execute("DELETE FROM list_items WHERE id=?", (item_id,))
    if cur.rowcount == 0:
        return jsonify({"error": "Item not found"}), 404
    return jsonify({"ok": True})


# ------------------------------------------------------------------ recipes + meal plan

def _recipe_json(row) -> dict:
    try:
        ingredients = json.loads(row["ingredients"] or "[]")
    except ValueError:
        ingredients = []
    try:
        meta = json.loads(row["meta"] or "{}")
    except (ValueError, KeyError, IndexError):
        meta = {}
    return {"id": row["id"], "name": row["name"], "notes": row["notes"],
            "ingredients": ingredients,
            "source_url": row["source_url"], "meta": meta}


@app.get("/api/recipes")
def api_recipes():
    rows = db.connect().execute("SELECT * FROM recipes ORDER BY name").fetchall()
    return jsonify({"recipes": [_recipe_json(r) for r in rows]})


@app.post("/api/recipes")
def api_recipe_create():
    body = request.get_json(force=True, silent=True) or {}
    if not (body.get("name") or "").strip():
        return jsonify({"error": "Name is required"}), 400
    ingredients = [str(x).strip() for x in body.get("ingredients", []) if str(x).strip()]
    conn = db.connect()
    with conn:
        cur = conn.execute("INSERT INTO recipes(name, notes, ingredients) VALUES(?,?,?)",
                           (body["name"].strip(), body.get("notes"),
                            json.dumps(ingredients)))
    return jsonify(_recipe_json(conn.execute(
        "SELECT * FROM recipes WHERE id=?", (cur.lastrowid,)).fetchone())), 201


@app.patch("/api/recipes/<int:recipe_id>")
def api_recipe_update(recipe_id):
    conn = db.connect()
    row = conn.execute("SELECT * FROM recipes WHERE id=?", (recipe_id,)).fetchone()
    if row is None:
        return jsonify({"error": "Recipe not found"}), 404
    body = request.get_json(force=True, silent=True) or {}
    current = _recipe_json(row)
    name = (body.get("name") or current["name"]).strip()
    notes = body.get("notes", current["notes"])
    ingredients = body.get("ingredients", current["ingredients"])
    ingredients = [str(x).strip() for x in ingredients if str(x).strip()]
    with conn:
        conn.execute("UPDATE recipes SET name=?, notes=?, ingredients=? WHERE id=?",
                     (name, notes, json.dumps(ingredients), recipe_id))
    return jsonify(_recipe_json(conn.execute(
        "SELECT * FROM recipes WHERE id=?", (recipe_id,)).fetchone()))


@app.delete("/api/recipes/<int:recipe_id>")
def api_recipe_delete(recipe_id):
    conn = db.connect()
    with conn:
        cur = conn.execute("DELETE FROM recipes WHERE id=?", (recipe_id,))
    if cur.rowcount == 0:
        return jsonify({"error": "Recipe not found"}), 404
    return jsonify({"ok": True})


@app.post("/api/recipes/import")
def api_recipe_import():
    import recipes as recipes_mod
    body = request.get_json(force=True, silent=True) or {}
    url = (body.get("url") or "").strip()
    try:
        parsed = recipes_mod.fetch_and_parse(url)
    except recipes_mod.ImportError_ as e:
        return jsonify({"error": str(e)}), 422
    conn = db.connect()
    with conn:
        cur = conn.execute(
            "INSERT INTO recipes(name, notes, ingredients, source_url, meta)"
            " VALUES(?,?,?,?,?)",
            (parsed["name"], parsed["notes"], json.dumps(parsed["ingredients"]),
             parsed["source_url"], json.dumps(parsed["meta"])))
    recipe_id = cur.lastrowid
    if parsed["meta"].get("image_url"):
        if recipes_mod.cache_image(recipe_id, parsed["meta"]["image_url"]):
            parsed["meta"]["image_cached"] = True
            with conn:
                conn.execute("UPDATE recipes SET meta=? WHERE id=?",
                             (json.dumps(parsed["meta"]), recipe_id))
    return jsonify(_recipe_json(conn.execute(
        "SELECT * FROM recipes WHERE id=?", (recipe_id,)).fetchone())), 201


@app.get("/api/recipes/<int:recipe_id>/image")
def api_recipe_image(recipe_id):
    import recipes as recipes_mod
    path = recipes_mod.cached_image_path(recipe_id)
    if path is None:
        return jsonify({"error": "No photo for this recipe"}), 404
    mime = {"jpg": "image/jpeg", "png": "image/png",
            "webp": "image/webp"}[path.rsplit(".", 1)[1]]
    with open(path, "rb") as f:
        return app.response_class(f.read(), mimetype=mime)


MEAL_SLOTS = ("dinner", "lunch", "other")


@app.get("/api/mealplan")
def api_mealplan():
    try:
        week_start = _monday(_parse_date(request.args.get("week"), db.local_today()))
    except ValueError:
        return jsonify({"error": "Bad date — use YYYY-MM-DD"}), 400
    conn = db.connect()
    days = []
    for i in range(7):
        d = (week_start + timedelta(days=i)).isoformat()
        day = {"date": d, "dinner": None, "lunch": None, "other": None}
        for r in conn.execute(
                "SELECT mp.*, rec.name AS recipe_name FROM meal_plan mp"
                " LEFT JOIN recipes rec ON rec.id = mp.recipe_id WHERE mp.date=?", (d,)):
            day[r["slot"]] = {"recipe_id": r["recipe_id"],
                              "recipe_name": r["recipe_name"],
                              "free_text": r["free_text"]}
        days.append(day)
    return jsonify({"week_start": week_start.isoformat(), "days": days})


@app.put("/api/mealplan")
def api_mealplan_put():
    body = request.get_json(force=True, silent=True) or {}
    try:
        d = _parse_date(body.get("date"))
    except (ValueError, TypeError):
        return jsonify({"error": "Bad date — use YYYY-MM-DD"}), 400
    slot = body.get("slot", "dinner")
    if slot not in MEAL_SLOTS:
        return jsonify({"error": "Slot must be dinner, lunch or other"}), 400
    recipe_id = body.get("recipe_id")
    free_text = (body.get("free_text") or "").strip() or None
    conn = db.connect()
    if recipe_id is not None and not conn.execute(
            "SELECT 1 FROM recipes WHERE id=?", (recipe_id,)).fetchone():
        return jsonify({"error": "Recipe not found"}), 404
    with conn:
        if recipe_id is None and free_text is None:
            conn.execute("DELETE FROM meal_plan WHERE date=? AND slot=?",
                         (d.isoformat(), slot))
            return jsonify({"date": d.isoformat(), "slot": slot, "cleared": True})
        conn.execute(
            "INSERT INTO meal_plan(date, slot, recipe_id, free_text) VALUES(?,?,?,?)"
            " ON CONFLICT(date, slot) DO UPDATE SET recipe_id=excluded.recipe_id,"
            " free_text=excluded.free_text",
            (d.isoformat(), slot, recipe_id, free_text))
    row = conn.execute(
        "SELECT mp.*, rec.name AS recipe_name FROM meal_plan mp"
        " LEFT JOIN recipes rec ON rec.id = mp.recipe_id"
        " WHERE mp.date=? AND mp.slot=?", (d.isoformat(), slot)).fetchone()
    return jsonify({"date": row["date"], "slot": row["slot"],
                    "recipe_id": row["recipe_id"], "recipe_name": row["recipe_name"],
                    "free_text": row["free_text"]})


@app.post("/api/mealplan/push_groceries")
def api_push_groceries():
    body = request.get_json(force=True, silent=True) or {}
    try:
        d = _parse_date(body.get("date"))
    except (ValueError, TypeError):
        return jsonify({"error": "Bad date — use YYYY-MM-DD"}), 400
    slot = body.get("slot", "dinner")
    conn = db.connect()
    row = conn.execute(
        "SELECT rec.* FROM meal_plan mp JOIN recipes rec ON rec.id = mp.recipe_id"
        " WHERE mp.date=? AND mp.slot=?", (d.isoformat(), slot)).fetchone()
    if row is None:
        return jsonify({"error": "No recipe planned for that slot"}), 404
    grocery = conn.execute(
        "SELECT id FROM lists WHERE kind='grocery' ORDER BY id LIMIT 1").fetchone()
    if grocery is None:
        return jsonify({"error": "No grocery list exists — add one first"}), 404
    existing = {r["text"].strip().casefold() for r in conn.execute(
        "SELECT text FROM list_items WHERE list_id=? AND done=0", (grocery["id"],))}
    added, skipped = [], []
    with conn:
        for ing in _recipe_json(row)["ingredients"]:
            if ing.casefold() in existing:
                skipped.append(ing)
                continue
            conn.execute(
                "INSERT INTO list_items(list_id, text, done, created_at) VALUES(?,?,0,?)",
                (grocery["id"], ing, db.utc_now_iso()))
            existing.add(ing.casefold())
            added.append(ing)
    return jsonify({"added": added, "skipped": skipped})


# ------------------------------------------------------------------ magic imports

@app.get("/api/imports/pending")
def api_imports_pending():
    conn = db.connect()
    imports = []
    for r in conn.execute(
            "SELECT * FROM magic_imports WHERE status='pending' ORDER BY id"):
        try:
            events = json.loads(r["extracted_json"] or "{}").get("events", [])
        except ValueError:
            events = []
        imports.append({
            "id": r["id"], "received_at": r["received_at"],
            "from_addr": r["from_addr"], "subject": r["subject"],
            "body_excerpt": r["body_excerpt"],
            "events": [{"index": i, **e} for i, e in enumerate(events)],
        })
    return jsonify({"imports": imports})


@app.post("/api/imports/<int:import_id>/approve")
def api_import_approve(import_id):
    conn = db.connect()
    row = conn.execute(
        "SELECT * FROM magic_imports WHERE id=? AND status='pending'",
        (import_id,)).fetchone()
    if row is None:
        return jsonify({"error": "Import not found or already handled"}), 404
    try:
        proposed = json.loads(row["extracted_json"] or "{}").get("events", [])
    except ValueError:
        proposed = []
    body = request.get_json(force=True, silent=True) or {}
    created = []
    with conn:
        for sel in body.get("events", []):
            idx = sel.get("index")
            if not isinstance(idx, int) or idx < 0 or idx >= len(proposed):
                continue
            src = proposed[idx]
            merged = {
                "title": sel.get("title", src.get("title")),
                "date": sel.get("date", src.get("date")),
                "start": sel.get("start_time", src.get("start_time")),
                "end": sel.get("end_time", src.get("end_time")),
                "all_day": sel.get("all_day", src.get("all_day", False)),
            }
            try:
                start_utc, end_utc, all_day = _event_times_from_payload(merged)
            except (ValueError, TypeError):
                continue
            person_id = sel.get("person_id") or src.get("person_hint") or "family"
            if person_id not in {p["id"] for p in CONFIG.get("people", [])}:
                person_id = "family"
            cur = conn.execute(
                "INSERT INTO events_local(title, person_id, start_utc, end_utc,"
                " all_day, location, notes, source, import_id)"
                " VALUES(?,?,?,?,?,?,?, 'magic_import', ?)",
                ((merged["title"] or "(untitled)").strip(), person_id,
                 start_utc, end_utc, all_day, src.get("location"),
                 src.get("notes"), import_id))
            created.append(_local_event_json(cur.lastrowid))
        conn.execute("UPDATE magic_imports SET status='approved' WHERE id=?",
                     (import_id,))
    return jsonify({"ok": True, "created": created})


@app.post("/api/imports/<int:import_id>/dismiss")
def api_import_dismiss(import_id):
    conn = db.connect()
    with conn:
        cur = conn.execute(
            "UPDATE magic_imports SET status='dismissed' WHERE id=? AND status='pending'",
            (import_id,))
    if cur.rowcount == 0:
        return jsonify({"error": "Import not found or already handled"}), 404
    return jsonify({"ok": True})


# ------------------------------------------------------------------ weather + HA

@app.get("/api/weather")
def api_weather():
    import weather
    data = weather.latest()
    if data is None:
        return jsonify({"available": False})
    return jsonify({"available": True, **data})


@app.get("/api/alerts")
def api_alerts():
    """BOM warnings covering the house's location (cached by the bom job)."""
    import bom
    data = bom.latest() or {}
    return jsonify({"items": data.get("items", []), "updated_at": data.get("at")})


@app.get("/api/fuel")
def api_fuel():
    """Cheapest servos near home for the fuel in fuel_type (refreshed by the
    fuel job every 30 min). {available: false} without a qld_fuel_token."""
    import fuel
    data = fuel.latest()
    if not data:
        return jsonify({"available": False})
    return jsonify({"available": True, **data})


@app.get("/api/radar")
def api_radar():
    """The rain radar loop for the screensaver: frames, map layers, where the
    house sits on it, and whether rain is about (show)."""
    import radar
    data = radar.latest()
    if not data:
        return jsonify({"show": False, "frames": []})
    return jsonify({**data,
                    "frames": [{**f, "url": f"/api/radar/img/{f['name']}"} for f in data.get("frames", [])],
                    "layers": [f"/api/radar/img/{n}" for n in data.get("layers", [])]})


@app.get("/api/radar/img/<name>")
def api_radar_img(name):
    import radar
    path = radar.image_path(name)
    if not path:
        return jsonify({"error": "No such radar image"}), 404
    with open(path, "rb") as f:
        resp = app.response_class(f.read(), mimetype="image/png")
    # frames never change once published; layers rarely
    resp.headers["Cache-Control"] = "public, max-age=86400"
    return resp


@app.get("/api/energy/ev")
def api_energy_ev():
    """EV charging from the home battery: is the car on (inferred from the
    load), will the battery last until solar takes over, and at 6 / 8 / 10 A
    how long the car can charge. Advice only."""
    try:
        amps = int(request.args["amps"]) if request.args.get("amps") else None
    except ValueError:
        amps = None
    p = ev_plan(amps)
    return jsonify({"available": False} if p is None else {"available": True, **p})


def ev_plan(amps: int | None = None) -> dict | None:
    """The EV plan from the cached HA states, weather and radar — shared by
    the endpoint above and the car-alert job. None with no solar tile."""
    import energy
    import ha
    import weather
    tile = next((t for t in CONFIG.get("ha_tiles", []) or [] if t.get("type") == "solar"), None)
    if not tile:
        return None
    attrs = ha.solar_shape(tile, (ha.cached_states() or {}).get("states", {})).get("attrs") or {}
    w = weather.latest() or {}
    daily = w.get("daily") or []
    # every sunrise the forecast has, by date — the planner picks its morning
    sunrises = {d.get("date"): d.get("sunrise") for d in daily if d.get("date") and d.get("sunrise")}
    sunrise = (daily[0] if daily else {}).get("sunrise")
    try:
        import radar
        rain_near = bool((radar.latest() or {}).get("rain_near"))
    except Exception:                    # noqa: BLE001 - no radar, no flag
        rain_near = False
    return energy.plan(CONFIG, attrs.get("battery_pct"), sunrise=sunrise, amps_now=amps,
                       pv_w=attrs.get("pv_w"), load_w=attrs.get("load_w"),
                       battery_w=attrs.get("battery_w"), sunrises=sunrises, rain_near=rain_near)


@app.post("/api/energy/notify-test")
def api_energy_notify_test():
    """Send a test push to the phones in car_notify, so setting it up can be
    checked without waiting for the car."""
    import ha
    svcs = CONFIG.get("car_notify") or ""
    if not str(svcs).strip():
        return jsonify({"ok": False, "error": "car_notify isn't set in the add-on options"}), 400
    try:
        sent = ha.notify(svcs, "Family Panel", "Test — car alerts will arrive like this.",
                         url=CONFIG.get("car_notify_url") or None, tag="car")
    except Exception as e:                       # noqa: BLE001 - shown to the user
        return jsonify({"ok": False, "error": str(e)[:200]}), 502
    return jsonify({"ok": True, "sent": sent})


@app.post("/api/energy/car")
def api_energy_car():
    """The household telling the panel about the car: {plugged: true|false,
    amps: 6|8|10, soc: 0-100}. Any of them; one small write."""
    import energy
    b = request.get_json(force=True, silent=True) or {}
    plugged = b.get("plugged")
    if plugged is not None and not isinstance(plugged, bool):
        return jsonify({"error": "plugged must be true or false"}), 400
    try:
        st = energy.set_car(CONFIG, plugged=plugged,
                            amps=int(b["amps"]) if b.get("amps") is not None else None,
                            soc=int(b["soc"]) if b.get("soc") is not None else None)
    except (TypeError, ValueError) as e:
        return jsonify({"error": str(e)}), 400
    return jsonify({"ok": True, "car": st})


@app.get("/api/trips")
def api_trips():
    import trips
    return jsonify({"trips": trips.all_trips()})


@app.put("/api/trips")
def api_trips_save():
    """Add a trip, or replace the one with the same id."""
    import trips
    try:
        return jsonify({"ok": True, "trip": trips.save(request.get_json(force=True, silent=True) or {})})
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.delete("/api/trips/<trip_id>")
def api_trips_delete(trip_id):
    import trips
    trips.delete(trip_id)
    return jsonify({"ok": True})


@app.get("/api/trips/mapconfig")
def api_trips_mapconfig():
    import trips
    return jsonify(trips.map_config(CONFIG))


@app.get("/api/trips/test")
def api_trips_test():
    """Check the Google Maps key now: one live lookup to the first saved trip
    (or the city), skipping the cache."""
    import trips
    saved = trips.all_trips()
    dest = saved[0]["destination"] if saved else "King George Square, Brisbane City QLD"
    trips._cache.pop(dest, None)
    mins, _ = trips.travel_minutes(CONFIG, dest)
    return jsonify({"minutes": None if mins is None else round(mins), "destination": dest,
                    "traffic": {"provider": "Google Maps",
                                "configured": bool(trips._api_key(CONFIG)),
                                **trips.traffic_status}})


@app.get("/api/trips/drive")
def api_trips_drive():
    """Drive time from home to an address (the event sheet's Drive time key).
    ?dest=<address>&date=YYYY-MM-DD&start=HH:MM — with date and start, also
    when to leave to arrive by then (predicted traffic for a future time)."""
    import trips
    dest = str(request.args.get("dest") or "").strip()
    if not trips.is_place(dest):
        return jsonify({"error": "That doesn't look like an address"}), 400
    arrive = None
    try:
        if request.args.get("date") and request.args.get("start"):
            arrive = datetime.strptime(f"{request.args['date']} {request.args['start']}",
                                       "%Y-%m-%d %H:%M").replace(tzinfo=db.LOCAL_TZ)
    except ValueError:
        arrive = None
    origin = str(request.args.get("from") or "").strip()
    if origin and not trips.is_place(origin):
        return jsonify({"error": "The starting point doesn't look like an address"}), 400
    return jsonify(trips.drive_to(CONFIG, dest, arrive, origin=origin or None))


@app.put("/api/trips/announce")
def api_trips_announce():
    """The one switch for the spoken "time to leave" on the Sonos."""
    import trips
    body = request.get_json(force=True, silent=True) or {}
    trips.set_announce(bool(body.get("enabled")))
    return jsonify({"enabled": trips.announce_enabled()})


@app.get("/api/trips/next")
def api_trips_next():
    """Today's trips due soon, with live Google Maps drive times: the leave-by
    countdown on the rail and the screensaver."""
    import trips
    today = db.local_today()
    return jsonify({"items": trips.upcoming(CONFIG, events=_event_window_rows(today, today)),
                    "announce": {"enabled": trips.announce_enabled(),
                                 "speakers": len(trips.announce_speakers(CONFIG))},
                    "traffic": {"provider": "Google Maps",
                                "configured": bool(trips._api_key(CONFIG)),
                                **trips.traffic_status}})


@app.get("/api/sports")
def api_sports():
    import sports
    data = sports.latest()
    if data is None:
        return jsonify({"available": False})
    return jsonify({"available": True, **data})


@app.get("/api/sports/raw")
def api_sports_raw():
    """What every ATP candidate endpoint actually said, last time it was tried.

    There is no documented ATP feed, so the panel works through a list of
    candidates (sports.ATP_URLS, plus atp_rankings_url from the config if
    set). This reports which one won, and for each that didn't: the status or
    exception, and enough of the body to see what came back. On a headless box
    it's the only way to tell "403 from that host" apart from "answered fine
    but the shape moved" — which are completely different fixes.
    """
    import sports
    log = sports.raw_debug()
    if not log:
        return jsonify({"note": "no ATP fetch recorded yet — the job runs "
                                "hourly, and on add-on start"})
    return jsonify({
        "at": log.get("at"),
        "winner": log.get("winner"),
        "note": ("serving from this endpoint" if log.get("winner")
                 else "every candidate failed; the tables below say how"),
        "tried": log.get("tried") or [],
        "candidates_in_order": sports.ATP_URLS,
        # The first rank row the winning source actually matched, after any
        # reference-following (see _unwrap_espn_collection /
        # _resolve_athlete_refs in sports.py) — real field names, not a
        # guess. Only present once a candidate has actually won.
        "sample_row": log.get("sample_row"),
    })


@app.get("/api/ha/tv_candidates")
def api_ha_tv_candidates():
    """Which media_player entity a `tv` tile should actually point at.

    A re-paired television leaves duplicate entities behind and only the live
    one reports its apps, so the Apps button comes up empty when the tile is
    wired to one of the ghosts. This lists every media_player with its app
    count, most apps first — the top row is the one to configure.
    """
    import ha
    try:
        return jsonify({"candidates": ha.tv_candidates(),
                        "note": "configure the tile with the entity reporting "
                                "the most apps; zero means it isn't the one "
                                "connected to the set"})
    except ha.NotConfigured:
        return jsonify({"error": "Home Assistant is not configured"}), 503
    except Exception as e:
        return jsonify({"error": f"Home Assistant did not respond ({e})"}), 502


# ---- tile order (Settings -> Arrange home tiles) -------------------------
# The wall draws climate, camera and media tiles as ONE grouped tile per type,
# so those move as a group; solar has no single entity, so it keys on its
# label. Everything else keys on its entity. The panel's own sports tile is
# not an HA tile: it keys as "sports" and the frontend places it.
GROUPED_TILE_TYPES = ("climate", "camera_snapshot", "media")
HA_ORDER_KEY = "ha:order"


def tile_key(t: dict) -> str:
    ttype = t.get("type", "sensor")
    if ttype in GROUPED_TILE_TYPES:
        return f"group:{ttype}"
    if ttype == "solar":
        return f"solar:{t.get('label', 'Solar')}"
    return t.get("entity") or f"tile:{t.get('label', '')}"


SWAP_AC_FAN_KEY = "ha:order:swapped-aircon-fan"


def swap_aircon_and_fan_once(tiles_cfg: list) -> None:
    """One-off (v0.43): the grouped aircon tile and the first fan tile trade
    places in the saved Home order — the aircon tile went double-width with
    a key per unit, and belongs where the Dyson was. Runs once; anything
    re-arranged afterwards (Settings > Arrange home tiles) stands."""
    if db.get_json_setting(SWAP_AC_FAN_KEY):
        return
    keys = list(dict.fromkeys(tile_key(t) for t in tiles_cfg))
    fan = next((tile_key(t) for t in tiles_cfg if t.get("type") == "fan"), None)
    ac = "group:climate" if any(t.get("type") == "climate" for t in tiles_cfg) else None
    if fan and ac:
        saved = [k for k in (db.get_json_setting(HA_ORDER_KEY) or []) if isinstance(k, str)]
        order = saved + [k for k in keys if k not in saved]
        i, j = order.index(ac), order.index(fan)
        order[i], order[j] = order[j], order[i]
        db.set_json_setting(HA_ORDER_KEY, order)
    db.set_json_setting(SWAP_AC_FAN_KEY, True)


def ordered_tiles(tiles_cfg: list) -> list:
    """config.yaml's tiles in the saved order. Tiles the saved order doesn't
    know (added to config.yaml since) go on the end in config order; keys
    for tiles since removed are simply never matched."""
    saved = db.get_json_setting(HA_ORDER_KEY) or []
    pos = {k: i for i, k in enumerate(saved) if isinstance(k, str)}
    return [t for _, t in sorted(
        enumerate(tiles_cfg),
        key=lambda it: (pos.get(tile_key(it[1]), len(pos)), it[0]))]


@app.get("/api/ha/order")
def api_ha_order_get():
    return jsonify({"order": db.get_json_setting(HA_ORDER_KEY) or []})


@app.put("/api/ha/order")
def api_ha_order_put():
    if (resp := require_pin()) is not None:
        return resp
    body = request.get_json(force=True, silent=True) or {}
    order = body.get("order")
    if (not isinstance(order, list) or len(order) > 200
            or not all(isinstance(k, str) and 0 < len(k) <= 200 for k in order)):
        return jsonify({"error": "order must be a list of tile keys"}), 400
    order = list(dict.fromkeys(order))          # drop repeats, keep first
    db.set_json_setting(HA_ORDER_KEY, order)
    return jsonify({"ok": True, "order": order})


@app.delete("/api/ha/order")
def api_ha_order_reset():
    if (resp := require_pin()) is not None:
        return resp
    db.set_json_setting(HA_ORDER_KEY, [])
    return jsonify({"ok": True, "order": []})


@app.get("/api/ha/tiles")
def api_ha_tiles():
    import ha
    swap_aircon_and_fan_once(CONFIG.get("ha_tiles", []) or [])
    tiles_cfg = ordered_tiles(CONFIG.get("ha_tiles", []) or [])
    cached = ha.cached_states() or {}
    states = cached.get("states", {})
    sync = db.get_json_setting("sync:ha") or {}
    available = bool(sync.get("ok")) and bool(states)
    def shape(t):
        if t.get("type") == "solar":
            out = ha.solar_shape(t, states)
        elif t.get("type") == "bin_day" and t.get("entity"):
            out = ha.bin_day_shape(t, states)
        else:
            out = ha.tile_shape(t, states.get(t.get("entity")))
        return {**out, "key": tile_key(t)}

    return jsonify({
        "available": available,
        "updated_at": cached.get("at"),
        "tiles": [shape(t) for t in tiles_cfg],
        "order": db.get_json_setting(HA_ORDER_KEY) or [],
        "sonos": ha.sonos_info(CONFIG),
    })


@app.post("/api/ha/action")
def api_ha_action():
    import ha
    body = request.get_json(force=True, silent=True) or {}
    entity = body.get("entity")
    tile = next((t for t in CONFIG.get("ha_tiles", []) or []
                 if t.get("entity") == entity), None)
    if tile is None:
        # One entity that is not a tile is still allowed to be driven: the
        # duplicate media_player a re-paired TV leaves behind, which is the
        # only one of the set's entities that carries the app list (see
        # _tv_apps_map in ha.py). Launching an app has to be aimed at it, so
        # the tile's own permission is lent to it — narrowly. It has to be a
        # lender the last poll actually recorded for a TV tile that allows
        # actions, and select_source is the only thing it may be asked to do;
        # everything else about the set is still driven through the tile.
        lenders = db.get_json_setting("ha:tv_apps") or {}
        owner = next((t for t in CONFIG.get("ha_tiles", []) or []
                      if t.get("type") == "tv" and t.get("allow_action")
                      and (lenders.get(t.get("entity")) or {}).get("apps_entity") == entity),
                     None)
        if owner is None or body.get("action") != "select_source":
            return jsonify({"error": "Unknown tile"}), 404
    elif not tile.get("allow_action"):
        return jsonify({"error": "Actions are not enabled for this tile"}), 403
    # Joining pulls other speakers into this one's group, so each of them has
    # to be a speaker on the panel that is allowed to be driven, not just the
    # one the call is aimed at.
    if body.get("action") == "join":
        media = {t.get("entity"): t for t in CONFIG.get("ha_tiles", []) or []
                 if t.get("type") == "media"}
        members = ha.join_members(body.get("value"))
        if not members:
            return jsonify({"error": "No speaker to join"}), 400
        for m in members:
            if m not in media:
                return jsonify({"error": f"Unknown speaker {m}"}), 404
            if not media[m].get("allow_action"):
                return jsonify({"error": f"{media[m].get('label') or m} is read-only"}), 403
    # The night volume limit is enforced here, not only on the panel, so a
    # stale page or a quick double-tap can't get past it.
    capped = None
    if (tile is not None and tile.get("type") == "media"
            and body.get("action") == "volume_set"):
        cap = ha.night_cap(CONFIG)
        try:
            asked = float(body.get("value"))
        except (TypeError, ValueError):
            return jsonify({"error": "Volume must be a number"}), 400
        if cap is not None and asked > cap:
            body["value"] = cap
            capped = cap
    try:
        # A television's Turn on is not a plain service call — which entity
        # (or whether a magic packet) can actually do it varies by house.
        if tile is not None and tile.get("type") == "tv" and body.get("action") == "turn_on":
            ha.tv_turn_on(tile)
        # Nor is picking an app: the set may be off, in which case "put the
        # cricket on" means wake it, wait for it, and then start the app —
        # one tap, not three. ha.tv_launch also works out which entity the
        # launch has to be aimed at, so the panel sends the tile's own.
        elif tile is not None and tile.get("type") == "tv" and body.get("action") == "launch_app":
            return jsonify({"ok": True,
                            "waking": not ha.tv_launch(tile, body.get("value"))})
        # A Sonos favourite playlist, shuffled and started on a random track
        # rather than track 1 of the saved order (see ha.play_shuffled).
        elif tile is not None and tile.get("type") == "media" and body.get("action") == "play_shuffled":
            ha.play_shuffled(entity, str(body.get("value") or ""))
        else:
            ha.call_action(entity, body.get("action", ""), body.get("value"))
        ha.refresh_after_action(CONFIG.get("ha_tiles", []) or [])
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except ha.NotConfigured:
        return jsonify({"error": "Home Assistant is not configured"}), 503
    except Exception as e:
        return jsonify({"error": f"Home Assistant did not respond ({e})"}), 502
    return jsonify({"ok": True, "capped": capped})


@app.post("/api/ha/announce")
def api_ha_announce():
    """Say a line on some or all of the speakers, over whatever is playing."""
    import ha
    body = request.get_json(force=True, silent=True) or {}
    message = " ".join(str(body.get("message") or "").split())
    if not message:
        return jsonify({"error": "Nothing to say"}), 400
    if len(message) > 200:
        return jsonify({"error": "That's too long to announce (200 characters at most)"}), 400
    speakers = {t.get("entity"): t for t in CONFIG.get("ha_tiles", []) or []
                if t.get("type") == "media" and t.get("allow_action")}
    wanted = body.get("entities") or list(speakers)
    if not isinstance(wanted, list) or not wanted:
        return jsonify({"error": "No speakers to announce on"}), 400
    for e in wanted:
        if e not in speakers:
            return jsonify({"error": f"{e} is not a speaker the panel can use"}), 403
    try:
        ha.announce(CONFIG, [str(e) for e in wanted], message)
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except ha.NotConfigured:
        return jsonify({"error": "Home Assistant is not configured"}), 503
    except Exception as e:
        return jsonify({"error": f"Home Assistant did not respond ({e})"}), 502
    return jsonify({"ok": True})


def _speaker_tile(entity):
    """A configured media tile that may be driven, or None."""
    return next((t for t in CONFIG.get("ha_tiles", []) or []
                 if t.get("entity") == entity and t.get("type") == "media"
                 and t.get("allow_action")), None)


def _music_call(fn):
    import ha
    try:
        return fn()
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except ha.NotConfigured:
        return jsonify({"error": "Home Assistant is not configured"}), 503
    except Exception as e:
        return jsonify({"error": f"Music Assistant did not respond ({e})"}), 502


@app.get("/api/ha/music")
def api_ha_music():
    """A fresh random handful from the Music Assistant library (Spotify,
    YouTube Music, ...) for the Sonos sheet's Discover row. Different every
    call. {available: false} when Music Assistant isn't set up."""
    import music
    try:
        return jsonify(music.discover(CONFIG, source=request.args.get("source")))
    except Exception as e:
        app.logger.info("music discover: %s", e)
        return jsonify({"available": False, "items": []})


@app.get("/api/ha/music/status")
def api_ha_music_status():
    """Open in a browser to see why the Discover row isn't showing."""
    import music
    return jsonify({"version": APP_VERSION, **music.status(CONFIG)})


@app.get("/api/ha/music/search")
def api_ha_music_search():
    """?source=<account id>&q=<text> — artists, playlists, albums, songs."""
    import music
    return _music_call(lambda: jsonify(music.search(
        CONFIG, str(request.args.get("source") or ""), str(request.args.get("q") or ""))))


@app.get("/api/ha/music/art")
def api_ha_music_art():
    """Cover art for the music sheet, fetched here so the wall never loads a
    picture from outside the house itself (allowed hosts: music.art_allowed)."""
    import music
    url = str(request.args.get("u") or "")
    try:
        content, ctype = music.fetch_art(url)
    except Exception:
        return jsonify({"error": "No artwork"}), 404
    resp = app.response_class(content, mimetype=ctype)
    resp.headers["Cache-Control"] = "public, max-age=604800"
    return resp


@app.post("/api/ha/music/play")
def api_ha_music_play():
    """Play one Discover pick: {entity: sonos tile, uri, media_type}."""
    import music
    body = request.get_json(force=True, silent=True) or {}
    if not _speaker_tile(body.get("entity")):
        return jsonify({"error": "Unknown or read-only speaker"}), 404

    def go():
        # returns once the order is checked; the playing carries on behind
        music.start_play(CONFIG, body["entity"], str(body.get("uri") or ""),
                         str(body.get("media_type") or ""), str(body.get("name") or ""),
                         str(body.get("spotify") or "") or None,
                         str(body.get("source") or "") or None, str(body.get("artist") or "") or None)
        return jsonify({"ok": True, "started": True})
    return _music_call(go)


@app.get("/api/ha/music/play_status")
def api_ha_music_play_status():
    """How the last music request on a speaker went: starting / sent / error."""
    import music
    return jsonify(music.play_status(str(request.args.get("entity") or "")))


@app.post("/api/ha/music/surprise")
def api_ha_music_surprise():
    """Random artist or playlist from the library, started as radio."""
    import music
    body = request.get_json(force=True, silent=True) or {}
    if not _speaker_tile(body.get("entity")):
        return jsonify({"error": "Unknown or read-only speaker"}), 404
    return _music_call(lambda: jsonify({"ok": True, "pick": music.surprise(
        CONFIG, body["entity"], body.get("source"))}))


@app.get("/api/ha/art/<entity>")
def api_ha_art(entity):
    """Album art for a configured media tile, proxied from Home Assistant."""
    import ha
    if not any(t.get("entity") == entity and t.get("type") == "media"
               for t in CONFIG.get("ha_tiles", []) or []):
        return jsonify({"error": "Unknown media player"}), 404
    try:
        content, ctype = ha.media_art(entity)
    except Exception:
        # No art for this track is completely normal (radio, local files) —
        # the panel falls back to its own spinning-record artwork.
        return jsonify({"error": "No album art"}), 404
    resp = app.response_class(content, mimetype=ctype)
    # The URL carries a hash of HA's own picture token, so it changes whenever
    # the track does. Within one track it's safe to cache hard.
    resp.headers["Cache-Control"] = "public, max-age=3600"
    return resp


@app.get("/api/ha/camera/<entity>/stream")
def api_ha_camera_stream(entity):
    """Live MJPEG for a configured camera, proxied from Home Assistant.

    Held open for the life of the view, which is why run.sh runs gunicorn with
    --threads: on the default single sync worker this one request would block
    the entire panel for as long as anyone was watching a camera.
    """
    import ha
    if not any(t.get("entity") == entity and t.get("type") == "camera_snapshot"
               for t in CONFIG.get("ha_tiles", []) or []):
        return jsonify({"error": "Unknown camera"}), 404
    try:
        upstream, ctype = ha.camera_stream(entity)
    except Exception:
        return jsonify({"error": "Camera unavailable"}), 502

    def relay():
        try:
            for chunk in upstream.iter_content(chunk_size=8192):
                if chunk:
                    yield chunk
        except Exception:
            pass          # viewer closed the tab, or the DVR dropped the feed
        finally:
            upstream.close()

    resp = app.response_class(relay(), mimetype=ctype)
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.get("/api/ha/camera/<entity>")
def api_ha_camera(entity):
    import ha
    if not any(t.get("entity") == entity and t.get("type") == "camera_snapshot"
               for t in CONFIG.get("ha_tiles", []) or []):
        return jsonify({"error": "Unknown camera"}), 404
    try:
        content, ctype = ha.camera_snapshot(entity)
    except Exception:
        return jsonify({"error": "Camera unavailable"}), 502
    resp = app.response_class(content, mimetype=ctype)
    # The panel re-asks every 10 s behind a fresh cache-buster; without this
    # the tablet writes every one of those frames to its own disk cache.
    resp.headers["Cache-Control"] = "no-store"
    return resp


# ------------------------------------------------------------------ photos
# The screensaver's manifest + images. Everything is served from the local
# cache photos.py maintains — the browser never touches Google.

@app.get("/api/photos")
def api_photos():
    import photos
    m = photos.manifest()
    sync = db.get_json_setting("sync:photos") or {}
    pcfg = CONFIG.get("photos") or {}
    return jsonify({
        "available": m["count"] > 0,
        "updated_at": sync.get("at"),
        "interval_s": int(pcfg.get("interval_s") or 45),
        "idle_minutes": int(pcfg.get("idle_minutes") or 3),
        "photos": m["photos"],
    })


@app.get("/api/photos/<int:photo_id>/image")
def api_photo_image(photo_id):
    import photos
    path = photos.image_path(photo_id)
    if path is None:
        return jsonify({"error": "No such photo"}), 404
    with open(path, "rb") as f:
        return app.response_class(f.read(), mimetype="image/jpeg")


# ------------------------------------------------------------------ assist
# Home Assistant's Assist, proxied for the wall. The browser never talks to
# HA directly (no token there); audio_query blocks for up to 30 s, which is
# fine under the one-worker gunicorn this app ships with.

@app.post("/api/assist/text")
def api_assist_text():
    import assist
    body = request.get_json(force=True, silent=True) or {}
    text = (body.get("text") or "").strip()
    if not text:
        return jsonify({"ok": False, "error": "Nothing to ask."}), 400
    return jsonify(assist.text_query(CONFIG, text))


@app.post("/api/assist/audio")
def api_assist_audio():
    import assist
    # raw 16-bit mono PCM, no container; ~100-160KB for a press-to-talk clip
    pcm = request.get_data(cache=False)
    if not pcm:
        return jsonify({"ok": False, "error": "No audio received."}), 400
    if len(pcm) > 2 * 1024 * 1024:
        return jsonify({"ok": False, "error": "That was too long — keep it under 15 seconds."}), 413
    try:
        rate = int(request.args.get("sample_rate", "16000"))
    except ValueError:
        rate = 16000
    return jsonify(assist.audio_query(CONFIG, pcm, sample_rate=rate,
                                      stt_only=request.args.get("stt_only") == "1"))


@app.get("/api/assist/tts")
def api_assist_tts():
    import assist
    try:
        content, ctype = assist.tts_fetch(CONFIG, request.args.get("path", ""))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    return app.response_class(content, mimetype=ctype)


# Background jobs start at import time so gunicorn workers get them too
# (run one worker under gunicorn). PANEL_JOBS=0 disables (tests, dev shells).
if env("PANEL_JOBS", "1") == "1":
    import jobs
    jobs.start(CONFIG)


if __name__ == "__main__":
    host = env("PANEL_HOST", "0.0.0.0")
    port = int(env("PANEL_PORT", "8080"))
    app.run(host=host, port=port, debug=False)
