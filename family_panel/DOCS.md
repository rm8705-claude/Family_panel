# Family Panel

A self-hosted family wall calendar: shared Google-synced calendar, chores with
star rewards, lists, a weekly meal planner, "Magic Import" (forward an email —
it turns into a proposed calendar event), and Home Assistant tiles for
aircon, curtains, Sonos and cameras.

No cloud dependency of its own and no subscription — the only outside
services it talks to are the Google Calendar ICS feeds you give it, a
weather API, and (if you use Magic Import) an LLM provider.

If you haven't set this up yet, read `deploy/SETUP.md` in the family-panel
repository first — it's the full beginner's walkthrough from unboxing a
Raspberry Pi to a working panel. This page only covers the add-on's own
configuration options.

## Before you start

Family Panel needs at least one thing to be useful straight away:

- **A Google Calendar ICS feed** under `ics_feeds` — get the "Secret address
  in iCal format" for each calendar from Google Calendar's settings
  (Settings → *your calendar* → "Integrate calendar"). These are read-only —
  Family Panel never writes back to Google.

Everything else (`ha_tiles`, Magic Import, weather) can be added later.

## Configuration options

| Option | What it does |
|---|---|
| `people` | The people whose calendars/chores/stars this panel tracks. Each needs a short `id` (used internally, e.g. `rohan`), a display `name`, and a `colour` (hex, used for their events/chores). Include one entry with `id: family` for shared/whole-family events. |
| `ics_feeds` | One entry per Google Calendar to show. `name` is just a label, `url` is the calendar's secret ICS address, `person` must match one of the `id`s in `people`. |
| `weather.lat` / `weather.lon` | Coordinates for the weather strip (Open-Meteo, no API key needed). Defaults to Brisbane. |
| `ha_tiles` | Home Assistant entities to show as tiles. `entity` is the entity ID (find it under **Developer tools → States**), `label` is what's shown on the tile, `type` is one of `sensor`, `cover`, `switch`, `climate`, `media`, `tv`, `fan`, `camera_snapshot`, `presence`, `bin_day`. Set `allow_action: true` to let the tile control the entity (open/close, play/pause, setpoint) — every action still needs a confirm tap. The `solar` type is the exception: it has no single `entity`, and instead takes `pv_power`, `load_power`, `grid_power`, `battery_power` and `battery_level` flat on the tile (see `deploy/SETUP.md`). |
| `ha_tiles` — `tv` tiles | A television is `tv`, not `media`. The tile carries on/off, mute and an **Apps** key that opens the picker: every app the set reports, tap one and it starts. The picker opens whether the set is on or off — tapping an app on a sleeping TV switches it on, waits for it, and then opens the app. Switching a webOS set **on** over the network needs something that can wake it: enable Wake-on-LAN at the TV (**Settings → General → Mobile TV On**, or **Settings → Support → IP control settings** on 2025+ sets), or give the tile a `tv_mac` and add Home Assistant's **Wake on LAN** integration. |
| `sonos_night_cap` / `sonos_night_from` / `sonos_night_to` | Night volume limit for the speakers: between `sonos_night_from` and `sonos_night_to` (24-hour `HH:MM`), the panel won't set any speaker above `sonos_night_cap` percent. Defaults to 30% from 20:00 to 07:00. `0` turns it off. It only limits changes made from the panel — a speaker already louder, or turned up in the Sonos app, is left alone. |
| `sonos_tts` / `sonos_announce_volume` | The **Announce** key on the Sonos sheet reads a line out over the music, then the music carries on. `sonos_tts` is the text-to-speech entity that says it (from **Developer tools → States**, e.g. `tts.google_translate_en_com` or `tts.piper`); leave it empty to hide the key. `sonos_announce_volume` is how loud, in percent (default 40), and never above the night limit. |
| `screen.sleep` / `screen.wake` | 24-hour `HH:MM`. Between these times the screensaver runs dimmed (the same layout as the day). It still comes on after the idle minutes, and doesn't turn a tablet's backlight off; see SETUP.md for that. |
| `admin_pin` | 4-digit PIN for settings changes and redeeming stars, when `require_pin` is on. Change it from the default. |
| `santa_kids` | First names, comma separated, of the kids for the Christmas screensaver. They, Mum and Dad make up the Nice list, and their presents are always a mystery box. Toys that are shown go to made-up names. Optional. |
| `require_pin` | Ask for `admin_pin` before chore changes, star redemptions and tile arranging. Off by default. |
| `llm_provider` | `anthropic` (cloud, needs `anthropic_api_key`) or `lmstudio` (a local LLM server on your LAN, needs `lmstudio_base_url`) — used only for Magic Import. |
| `anthropic_api_key` | Your Anthropic API key. Only needed if `llm_provider` is `anthropic`. |
| `llm_model` | Defaults to `claude-haiku-4-5`. Leave as-is unless you know why you'd change it. |
| `lmstudio_base_url` | e.g. `http://192.168.1.50:1234/v1` — your LM Studio machine's address on the LAN. Only needed if `llm_provider` is `lmstudio`. |
| `lmstudio_model` | The model name as loaded in LM Studio. |
| `imap_host` / `imap_user` / `imap_app_password` | The dedicated inbox Magic Import polls for forwarded emails. Use a Gmail **App Password** (Google Account → Security → 2-Step Verification → App passwords) — not your normal Gmail password. |
| `sync_minutes` | How often each background job runs, in minutes (`ha` accepts fractions, e.g. `0.25` = 15 seconds). Defaults are sensible; only change these if you know why. |
| `photos.folder` / `photos.shared_album_url` / `photos.interval_s` | No longer used — the screensaver is a plain black screen (clock, battery and power, leave-by, the car, what's playing). Left in the options so existing installs don't fail validation. |
| `car_battery_kwh` / `car_kwh_per_100km` | The car sheet (Car button on the screensaver and in the solar menu): the car's usable battery in kWh (default 65, a bZ4X AWD) — for how long filling the car takes — and its average use from the trip computer (default 16 kWh/100 km), for the km a charge adds. |
| `car_schedule` | The car's own charging schedule, `HH:MM-HH:MM` (default `10:00-15:00`): it only draws inside it. The planner then plans the car for that window only — how long it can go before tonight is short, the days to fill it, the grid cost by the hour — and ignores car-like load outside it. Empty = the car can charge any time. |
| `car_notify` / `car_notify_url` | Push "Unplug the car by …" to your phone (15 minutes ahead, and "Unplug now" if it's already late) through the Home Assistant phone app. `car_notify` is the app's notify service — e.g. `notify.mobile_app_rohans_iphone` (Developer tools → Actions, search "mobile_app"); several, comma-separated. `car_notify_url` is what tapping it opens, e.g. the panel over Tailscale. Empty = off. |
| `auto_update` | On (default): every 15 minutes the panel has Home Assistant re-check this GitHub repo and installs a newer version by itself — the panel blanks for about a minute while it restarts. Off: update from Settings → Add-ons as before. Needs the add-on's Supervisor access (`hassio_role: manager`), which is used for nothing else. |
| `tariff_peak` / `peak_c_per_kwh`, `tariff_offpeak` / `offpeak_c_per_kwh`, `import_c_per_kwh` | Grid prices by time of day, as the bill lists them (defaults: an OVO plan on Energex — peak 4–9 pm, off-peak 2–4 pm, free 11 am–2 pm, shoulder 9 pm–11 am, every day) (cents a kWh, before GST): peak hours and price, off-peak hours and price, and `import_c_per_kwh` for every other hour (shoulder). The free window costs nothing. Hours are `HH:MM-HH:MM` and may run past midnight. The car sheet prices grid charging at the rate for the hour it happens. |
| `demand_c_per_kw_day` / `tariff_add_gst` | The demand charge (cents per kW per day, set by the month's highest draw in peak hours) — the car sheet warns what charging in peak hours could add. `tariff_add_gst` (default on) adds 10 % to the bill's prices. |
| `photos.idle_minutes` | How many touch-free minutes before the panel drops to the black screen (default 3). |

## Ports and data

- The panel's web UI is on port **8080** — browse to
  `http://homeassistant.local:8080` (or the add-on's **Open Web UI** button).
- Its database and generated `config.yaml` live in `/data`, which the
  Supervisor persists across add-on restarts and updates.
- It uses Home Assistant's own API internally (`homeassistant_api: true`
  above) — no separate long-lived access token needed, unlike the non-add-on
  deployment path.
- The add-on also maps Home Assistant's `/media` folder into the container,
  read-only (`map: media:ro` in `config.yaml`) — this is what lets the photo
  screensaver's `photos.folder` option read files placed under
  `media/family_panel_photos` on the Samba share. The add-on can only read
  from `/media`, never write to it.

## After starting

1. Open the **Log** tab and check for `Configuration written. Starting
   gunicorn on :8080` with no errors underneath.
2. Open the **Web UI** (or browse to `http://homeassistant.local:8080`) —
   you should see the Today view.
3. Check `http://homeassistant.local:8080/api/status` for per-feed and
   per-job last-sync times if something looks stale.

## Troubleshooting

**The TV's Apps list is empty.** A television only lists its apps over a live
connection, so a set that has never been on while the panel was watching has
nothing to show. Switch it on once — the picker has a **Turn on** key for
exactly this — and the panel remembers its apps from then on, including while
the set is off.

If it is on and the list is still empty: re-pairing a television in Home Assistant
adds a second entity beside the old one rather than replacing it, and only
the one actually connected to the set reports its apps — the others look
plausible and answer nothing. The panel finds the live one by itself where it
can, and remembers the last list a set reported so the picker still works
while the TV is off. When it genuinely has nothing, open
`http://homeassistant.local:8080/api/ha/tv_candidates`: it lists every
`media_player` with its app count, most apps first, and the top row is the
entity to put in the tile.

See the troubleshooting table at the end of `deploy/SETUP.md` in the
family-panel repository — it covers the add-on not starting, blank camera
tiles, stale feeds, and `homeassistant.local` not resolving.
