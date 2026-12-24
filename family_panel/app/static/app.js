/* ===========================================================================
   Family Panel — single-page frontend (vanilla JS, no build step).

   Codes strictly to API.md. Everything the API returns is already local
   (Australia/Brisbane) — we never do timezone maths here, we just format.
   "Now" comes from the device clock.

   Demo/integration mode: append ?mock=1 to serve every endpoint from the
   fixture layer at the bottom of this file. Completely inert otherwise.
   =========================================================================== */
(function () {
  'use strict';

  var Q = new URLSearchParams(location.search);
  var MOCK = location.search.includes('mock=1');
  var FORCE_SLEEP = Q.get('sleep') === '1';

  /* ----------------------------------------------------------- utilities - */

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function ymd(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function todayStr() { return ymd(new Date()); }

  function addDays(s, n) {
    var p = s.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  function dowOf(s) {                       // 0 = Sunday
    var p = s.split('-').map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
  }

  function mondayOf(s) { return addDays(s, -((dowOf(s) + 6) % 7)); }

  function diffDays(a, b) {
    var pa = a.split('-').map(Number), pb = b.split('-').map(Number);
    return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
  }

  var DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var DOW_CODE = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  var MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MON_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];

  function fmtDMY(s) { var p = s.split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }

  function fmtLongDate(s) {
    var p = s.split('-').map(Number);
    return DOW_SHORT[dowOf(s)] + ' ' + p[2] + ' ' + MON_LONG[p[1] - 1];
  }

  function fmtTime(t) {                     // "07:30" -> "7:30 am"
    if (!t) return '';
    var p = t.split(':').map(Number);
    var ap = p[0] < 12 ? 'am' : 'pm';
    var h = p[0] % 12 === 0 ? 12 : p[0] % 12;
    return h + ':' + pad2(p[1]) + ' ' + ap;
  }

  function fmtTimeShort(t) {                // "07:30" -> "7:30a"
    if (!t) return '';
    var p = t.split(':').map(Number);
    var ap = p[0] < 12 ? 'a' : 'p';
    var h = p[0] % 12 === 0 ? 12 : p[0] % 12;
    return h + (p[1] ? ':' + pad2(p[1]) : '') + ap;
  }

  function mins(t) { if (!t) return 0; var p = t.split(':').map(Number); return p[0] * 60 + p[1]; }

  /* This household is fixed in Queensland: no daylight saving, so "Brisbane
     time" is always exactly UTC+10 — no calendar-dependent DST math needed,
     matching the timezone weather.py already hardcodes for sunrise/sunset. */
  var BRISBANE_UTC_OFFSET_MIN = 10 * 60;

  /* Learned once per /api/status response: how far the server's own clock
     (NTP-synced, since HA depends on it) sits from this device's Date.now().
     A kiosk tablet's OS timezone can be wrong — commonly on WiFi-only
     Android devices, where "automatic timezone" has nothing to detect it
     from — which used to feed straight into getHours()/getMinutes() and
     silently flip day/night (and the sleep schedule, which reads the same
     nowMins()) at the wrong real-world time. Correcting via the server's
     absolute clock plus a fixed Brisbane offset sidesteps the device's own
     timezone belief entirely, right or wrong. */
  var clockOffsetMs = 0;

  function noteServerTime(iso) {
    var serverMs = iso && Date.parse(iso);
    if (serverMs) clockOffsetMs = serverMs - Date.now();
  }

  /* A Date whose UTC getters read as Brisbane wall-clock digits, regardless
     of what timezone this device's OS/browser resolves to. */
  function brisbaneNow() {
    return new Date(Date.now() + clockOffsetMs + BRISBANE_UTC_OFFSET_MIN * 60000);
  }

  function nowMins() {
    var d = brisbaneNow();
    return d.getUTCHours() * 60 + d.getUTCMinutes();
  }

  function clockNow() {
    var d = brisbaneNow();
    return fmtTime(pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()));
  }

  /* the rail clock: the am / pm set small, so 10:09 am stays on one line */
  function paintRailClock() {
    var el = byId('railClock');
    if (!el) return;
    var t = clockNow(), m = /^(.*?)\s*([ap]\.?m\.?)$/i.exec(t);
    var html = m ? esc(m[1]) + '<small class="rc-ap">' + esc(m[2]) + '</small>' : esc(t);
    if (el.innerHTML !== html) el.innerHTML = html;
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  /* Debug-footer timestamps: render whatever the API gives us in house style,
     falling back to the raw string if it is not a date we can parse. */
  function fmtStamp(s) {
    if (!s) return '—';
    var d = new Date(s);
    if (isNaN(d.getTime())) return String(s);
    return fmtDMY(ymd(d)) + ' ' + fmtTime(pad2(d.getHours()) + ':' + pad2(d.getMinutes()));
  }

  /* "4 mins ago" — the sync surfaces read as human time, not timestamps. */
  function relTime(s) {
    if (!s) return 'never';
    var d = new Date(s);
    if (isNaN(d.getTime())) return String(s);
    var secs = Math.round((Date.now() - d.getTime()) / 1000);
    if (secs < 0) secs = 0;
    if (secs < 45) return 'just now';
    var m = Math.round(secs / 60);
    if (m < 60) return plural(m, 'min', 'mins') + ' ago';
    var h = Math.round(m / 60);
    if (h < 24) return plural(h, 'hour', 'hours') + ' ago';
    return plural(Math.round(h / 24), 'day', 'days') + ' ago';
  }

  function byId(id) { return document.getElementById(id); }

  /* ---------------------------------------------------------- colour maths */
  /* The four family accents come from /api/status, so every tint has to be
     derived at runtime rather than written into the stylesheet. Night mode
     lifts each accent ~15-20% toward white so it survives a charcoal ground. */

  function hex2rgb(h) {
    h = String(h == null ? '' : h).trim().replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (h.length !== 6 || isNaN(n)) return [142, 145, 153];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function rgb2hex(c) {
    return '#' + c.map(function (v) {
      var s = Math.max(0, Math.min(255, Math.round(v))).toString(16);
      return s.length < 2 ? '0' + s : s;
    }).join('');
  }

  /* mixHex(a, b, t) — t of the way from a to b */
  function mixHex(a, b, t) {
    var x = hex2rgb(a), y = hex2rgb(b);
    return rgb2hex([0, 1, 2].map(function (i) { return x[i] + (y[i] - x[i]) * t; }));
  }

  function relLum(h) {
    var c = hex2rgb(h).map(function (v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }

  /* ---------------------------------------------------------------- skins - */
  /* A skin is a full replacement of both token sets in styles.css. This table
     is the JS half of the same palette: the handful of values the accent maths
     needs, per skin per theme, and they MUST match the CSS blocks or the
     tinted pills will sit a shade off their own cards.

       card    the surface tints are mixed onto
       ink     the type colour on that surface
       chrome  the page ground (meta theme-color + the pre-paint background)
       hero    the signature colour — only used to draw the picker swatch
       tint    how much accent goes into a wash
       lift    how far an accent is pulled toward white before use
       dark    true when the surface is dark, so accents are used neat

     `dark` is what lets Slate work as a DAY theme: the accent handling keys
     off how light the card is, not off which theme is running. */

  var SKINS = [
    {
      id: 'studio', name: 'Studio', note: 'Clean, Apple Home style',
      day:   { card: '#FFFFFF', ink: '#16161A', chrome: '#F2F1EE', hero: '#C8642A', tint: 0.12, lift: 0,    dark: false },
      night: { card: '#161618', ink: '#F5F5F7', chrome: '#000000', hero: '#FF9F45', tint: 0.20, lift: 0.20, dark: true }
    },
    {
      id: 'paper', name: 'Warm paper', note: 'The original stock',
      day:   { card: '#FDFBF5', ink: '#1F2228', chrome: '#EFE9DD', hero: '#9E4B2C', tint: 0.13, lift: 0,    dark: false },
      night: { card: '#1E212A', ink: '#F2EDE3', chrome: '#111319', hero: '#E9A05A', tint: 0.20, lift: 0.20, dark: true }
    },
    {
      id: 'slate', name: 'Slate', note: 'Charcoal wallboard',
      day:   { card: '#2C3037', ink: '#F1EEE7', chrome: '#23262B', hero: '#E39A57', tint: 0.22, lift: 0.22, dark: true },
      night: { card: '#1C1F25', ink: '#EAE6DD', chrome: '#15171B', hero: '#DB9152', tint: 0.22, lift: 0.22, dark: true }
    },
    {
      id: 'eucalypt', name: 'Eucalypt', note: 'Sage and gum leaf',
      day:   { card: '#FAFBF3', ink: '#1C231D', chrome: '#E4E7DB', hero: '#3F6B4A', tint: 0.13, lift: 0,    dark: false },
      night: { card: '#1C211A', ink: '#EDF0E3', chrome: '#12160F', hero: '#86B87F', tint: 0.20, lift: 0.20, dark: true }
    },
    {
      id: 'coast', name: 'Coast', note: 'Sand and ocean',
      day:   { card: '#FDFAF2', ink: '#1D2A33', chrome: '#EEE5D3', hero: '#0F6478', tint: 0.13, lift: 0,    dark: false },
      night: { card: '#17222B', ink: '#EAF1F3', chrome: '#0E161C', hero: '#5FB0CE', tint: 0.20, lift: 0.20, dark: true }
    },
    {
      id: 'ink', name: 'Ink', note: 'Gallery white, one accent',
      day:   { card: '#FFFFFF', ink: '#0B0B0D', chrome: '#F1F1EE', hero: '#9E4B2C', tint: 0.12, lift: 0,    dark: false },
      night: { card: '#17171A', ink: '#F4F4F1', chrome: '#0B0B0D', hero: '#E0824F', tint: 0.20, lift: 0.20, dark: true }
    },
    {
      id: 'christmas', name: 'Christmas', note: 'Red, pine and fairy lights',
      day:   { card: '#FFFDF7', ink: '#22201C', chrome: '#EFE6D5', hero: '#B3262E', tint: 0.13, lift: 0,    dark: false },
      night: { card: '#18241D', ink: '#F3EEE2', chrome: '#0F1A14', hero: '#E5484D', tint: 0.20, lift: 0.20, dark: true }
    }
  ];

  var SKIN_KEY = 'panel-skin';
  var THEME_MODE_KEY = 'panel-theme-mode';
  var SONOS_PIN_KEY = 'panel-sonos-pin';
  var SONOS_SHUFFLE_KEY = 'panel-sonos-shuffle';

  function skinDef(id) {
    for (var i = 0; i < SKINS.length; i++) if (SKINS[i].id === id) return SKINS[i];
    return SKINS[0];
  }

  /* The surface pair for a named skin + theme. */
  function surfaceOf(skin, theme) {
    return skinDef(skin)[theme === 'night' ? 'night' : 'day'];
  }

  /* The surface actually on screen right now — the one every accent helper
     below asks for. */
  function surf() { return surfaceOf(state.skin, state.theme); }

  /* --------------------------------------------------------------- icons - */

  function svg(inner, extra) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
      'stroke-linecap="round" stroke-linejoin="round" ' + (extra || '') + '>' + inner + '</svg>';
  }

  var ICON = {
    tick: svg('<path d="M4.5 12.5l5 5 10-11"/>', 'stroke-width="2.6"'),
    star: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.5 6.1 20.6l1.2-6.5L2.5 9.5l6.6-.9z"/></svg>',
    left: svg('<path d="M15 5l-7 7 7 7"/>'),
    right: svg('<path d="M9 5l7 7-7 7"/>'),
    close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    edit: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/>'),
    trash: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
    pin: svg('<rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 018 0v3"/>'),
    play: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M7.5 4.8v14.4L19.2 12z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none">' +
      '<rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/></svg>',
    prev: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none">' +
      '<path d="M19.5 5.4v13.2L9.6 12z"/><rect x="4.8" y="5.2" width="3.2" height="13.6" rx="1.4"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none">' +
      '<path d="M4.5 5.4v13.2L14.4 12z"/><rect x="16" y="5.2" width="3.2" height="13.6" rx="1.4"/></svg>',
    speaker: svg('<rect x="4" y="2.5" width="16" height="19" rx="3"/><circle cx="12" cy="15" r="4"/>' +
      '<circle cx="12" cy="7" r="1.6"/>'),
    radio: svg('<rect x="2.5" y="8.5" width="19" height="11.5" rx="2.5"/><path d="M8 8.5l10.5-4.2"/>' +
      '<circle cx="16" cy="14.2" r="2.8"/><path d="M6.5 12.4v3.6"/>'),
    playlist: svg('<path d="M3.5 6.5h11M3.5 11.5h11M3.5 16.5h6.5"/><circle cx="17.5" cy="16.8" r="2.6"/>' +
      '<path d="M20.1 16.8V8.4l1.9.8"/>'),
    dots: svg('<circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none"/>' +
      '<circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/>' +
      '<circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none"/>'),
    /* public holidays: a small pennant, never a person's colour */
    flag: svg('<path d="M6.5 21.5V3.2"/><path d="M6.5 4.2h11l-2.1 3.6 2.1 3.6h-11z"/>'),
    mic: svg('<rect x="9" y="2.5" width="6" height="11.5" rx="3"/>' +
      '<path d="M5.5 11.5a6.5 6.5 0 0013 0"/><path d="M12 18v3.5"/>'),
    search: svg('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M20 20l-4.8-4.8"/>'),
    swap: svg('<path d="M7 7h13m0 0l-4-4m4 4l-4 4"/><path d="M17 17H4m0 0l4-4m-4 4l4 4"/>'),
    together: svg('<rect x="2.5" y="4.5" width="8.5" height="15" rx="2.2"/>' +
      '<rect x="13" y="4.5" width="8.5" height="15" rx="2.2"/>' +
      '<circle cx="6.75" cy="13.5" r="2.1"/><circle cx="17.25" cy="13.5" r="2.1"/>'),
    /* House marks, not the real ATP/F1 logos — those are trademarks the panel
       has no rights to and no way to fetch on a box with no internet access
       to speak of, so these are drawn in the same stroke language as every
       other icon here rather than pulled from anywhere. */
    tennis: svg('<circle cx="12" cy="12" r="9"/>' +
      '<path d="M6.3 4.8c2.6 3.4 2.6 11 0 14.4M17.7 4.8c-2.6 3.4-2.6 11 0 14.4"/>'),
    chequered: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">' +
      '<path d="M5 3v18"/>' +
      '<g fill="currentColor" stroke="none">' +
      '<rect x="5" y="4" width="3.5" height="3.5"/><rect x="12" y="4" width="3.5" height="3.5"/>' +
      '<rect x="8.5" y="7.5" width="3.5" height="3.5"/><rect x="15.5" y="7.5" width="3.5" height="3.5"/>' +
      '<rect x="5" y="11" width="3.5" height="3.5"/><rect x="12" y="11" width="3.5" height="3.5"/>' +
      '</g></svg>'
  };

  /* The power-flow family. These are kept as bare path markup rather than
     finished <svg>s because the overlay draws the same four glyphs again,
     scaled up, inside the diagram's own coordinate system. */
  var GLYPH = {
    sun: '<circle cx="12" cy="12" r="4.6"/>' +
      '<path d="M12 2.2v2.4M12 19.4v2.4M2.2 12h2.4M19.4 12h2.4' +
      'M5.1 5.1l1.7 1.7M17.2 17.2l1.7 1.7M18.9 5.1l-1.7 1.7M6.8 17.2l-1.7 1.7"/>',
    house: '<path d="M3.2 11L12 3.4l8.8 7.6"/><path d="M5.6 9.6V20.6h12.8V9.6"/>' +
      '<path d="M9.9 20.6v-5.4h4.2v5.4"/>',
    /* a transmission pylon: two splayed legs, cross-brace, cross-arm */
    pylon: '<path d="M6.8 21L10.9 3.4h2.2L17.2 21"/><path d="M9.3 11.6h5.4M8.2 16.2h7.6"/>' +
      '<path d="M6.2 7h11.6"/><path d="M10.1 7l3.8 4.6M13.9 7l-3.8 4.6"/>'
  };
  ICON.sun = svg(GLYPH.sun);
  /* solid triangles: charge up / discharge down on the battery pill */
  ICON.up = '<svg viewBox="0 0 12 12" fill="currentColor" stroke="none"><path d="M6 2.2L10.4 9.4H1.6z"/></svg>';
  ICON.down = '<svg viewBox="0 0 12 12" fill="currentColor" stroke="none"><path d="M6 9.8L1.6 2.6h8.8z"/></svg>';

  /* Kerbside wheelie bins: real bin-coloured artwork, not a drawn icon — a
     fixed, real-world colour code (red general, yellow recycling, green
     garden organics), the same way a person's colour doesn't shift with
     the skin either. Cache-busted the same way index.html busts app.js:
     ?v=<version>, since /static/* is served immutable-forever otherwise. */
  var BIN_FILES = { Red: 'red', Yellow: 'yellow', Green: 'green' };

  function binIcon(name) {
    var file = BIN_FILES[name];
    if (!file) return '';
    var v = (D.status && D.status.version) || '';
    return '<img class="bin-icon-img" alt="' + esc(name) + ' bin" src="/static/bins/' + file + '.png' +
      (v ? '?v=' + esc(v) : '') + '">';
  }

  /* Weather — WMO code to glyph + description */

  function wmoGroup(code) {
    if (code === 0) return 'clear';
    if (code === 1) return 'mostly';
    if (code === 2) return 'partly';
    if (code === 3) return 'cloud';
    if (code === 45 || code === 48) return 'fog';
    if (code >= 51 && code <= 57) return 'drizzle';
    if (code >= 61 && code <= 67) return 'rain';
    if (code >= 71 && code <= 77) return 'snow';
    if (code >= 80 && code <= 82) return 'showers';
    if (code === 85 || code === 86) return 'snow';
    if (code >= 95) return 'storm';
    return 'cloud';
  }

  var WMO_TEXT = {
    clear: 'Clear', mostly: 'Mostly clear', partly: 'Partly cloudy', cloud: 'Overcast',
    fog: 'Fog', drizzle: 'Drizzle', rain: 'Rain', showers: 'Showers',
    storm: 'Thunderstorms', snow: 'Snow'
  };

  var CLOUD = '<path d="M7.5 18.5h9.2a3.6 3.6 0 00.3-7.2 5.2 5.2 0 00-9.9-1.3 3.8 3.8 0 00.4 8.5z"/>';

  function wxGlyph(code) {
    var g = wmoGroup(code);
    if (g === 'clear' || g === 'mostly') {
      return svg('<circle cx="12" cy="12" r="4.2"/><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2' +
        'M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6"/>');
    }
    if (g === 'partly') {
      return svg('<circle cx="8.6" cy="8.4" r="3"/><path d="M8.6 2.9v1.6M3.1 8.4h1.6M4.7 4.5l1.1 1.1M12.5 4.5l-1.1 1.1"/>' +
        '<path d="M9.4 19.5h8a3.3 3.3 0 00.3-6.6 4.8 4.8 0 00-9.1-1.2 3.5 3.5 0 00.8 7.8z"/>');
    }
    if (g === 'fog') return svg(CLOUD + '<path d="M4 21h9M15.5 21h4.5"/>');
    if (g === 'drizzle') return svg(CLOUD + '<path d="M9.5 21v1M13 20.6v1.4M16.5 21v1"/>');
    if (g === 'rain' || g === 'showers') return svg(CLOUD + '<path d="M9 20.2l-.8 2.2M13 20.2l-.8 2.2M17 20.2l-.8 2.2"/>');
    if (g === 'storm') return svg(CLOUD + '<path d="M13 20l-3.2 2.4h3l-1 2"/>');
    if (g === 'snow') return svg(CLOUD + '<path d="M9 21.4h.01M13 21.9h.01M17 21.4h.01"/>', 'stroke-width="2.4"');
    return svg(CLOUD);
  }

  function wxText(code, fallback) {
    return fallback || WMO_TEXT[wmoGroup(code)] || 'Unknown';
  }

  /* ------------------------------------------------------------ api layer - */

  var state = {
    afterPin: '',               // what to open once a PIN is entered ('arrange' | 'chores' | 'paste')
    chorePasteDraft: '',        // the pasted chore list, kept through a PIN prompt
    arrange: null,              // arrange-tiles mode: {order:[key], pick, saving}
    view: 'today',
    cursor: todayStr(),         // day/week/month/meals navigation anchor
    today: todayStr(),
    pin: '',
    online: true,
    lastGoodAt: null,
    rolling: false,             // a midnight rollover is waiting on its agenda
    showOtherMeals: false,
    booted: false,
    wakeUntil: 0,
    np: null,                   // entity of the open now-playing overlay
    npStart: null,              // {entity, name, at} — favourite we just asked for
    climate: false,             // the whole-house aircon sheet is open
    sonos: false,               // the multi-speaker sheet is open
    weather: false,             // the weather detail sheet is open
    camIdx: 0,                  // which channel the grouped Cameras tile shows
    camLive: null,              // entity playing live on the camera wall
    sonosTarget: null,          // speaker a favourite starts on
    srcFilter: '',              // search text, Sonos favourites and the TV app list
    sonosPin: null,             // entity pinned to the grouped Home tile, or auto
    sonosShare: false,          // the play-together sheet is open
    music: null,                // Music Assistant Discover picks {available, items, loading}
    sports: false,              // the standings sheet is open
    tvApps: false,              // the TV app picker is open
    tvAppsEntity: null,         // which TV it's showing (only ever one, but…)
    tvStart: null,              // {entity, name, at} — app we just asked for
    solar: false,               // the power-flow overlay is open
    wgScrolled: false,          // the week grid has found its scroll position
    theme: 'day',               // the theme actually applied right now
    themeMode: 'auto',          // 'auto' | 'day' | 'night'
    skin: 'paper'               // which material the panel is wearing
  };

  var D = {
    status: null, agenda: null, chores: null, imports: null, ha: null,
    weather: null, lists: null, recipes: null, mealplan: null, stars: null,
    photos: null, sports: null,
    byDate: {}, agendaFrom: null, agendaTo: null
  };

  /* A wall panel on house Wi-Fi loses the backend without being told: the
     socket just sits there. Without a deadline the pollers stack requests
     while the link is down and then all land at once when it comes back, so
     every request carries its own abort timer. */
  var API_TIMEOUT_MS = 10000;
  var API_AUDIO_TIMEOUT_MS = 35000;

  /* Arm an abort timer on a fetch options object. Returns a disarm function —
     always call it, on both arms of the promise. */
  function armTimeout(opts, ms) {
    if (!window.AbortController) return function () { };
    var ctl = new AbortController();
    opts.signal = ctl.signal;
    var timer = setTimeout(function () {
      try { ctl.abort(); } catch (e) { /* already settled */ }
    }, ms);
    return function () { clearTimeout(timer); };
  }

  function timedOut(err) {
    var e = new Error('The panel timed out reaching the backend.');
    e.timeout = true;
    if (!(err && err.name === 'AbortError')) return err;
    return e;
  }

  function api(method, path, body, ms) {
    if (window.__mock && window.__mock.enabled) return mockRequest(method, path, body);
    var opts = { method: method, headers: {}, cache: 'no-store' };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    if (state.pin) opts.headers['X-Admin-Pin'] = state.pin;
    var disarm = armTimeout(opts, ms || API_TIMEOUT_MS);
    return fetch(path, opts).then(function (res) {
      disarm();
      if (!res.ok) {
        return res.json().catch(function () { return null; }).then(function (d) {
          var err = new Error((d && d.error) || ('Request failed (' + res.status + ')'));
          err.status = res.status;
          throw err;
        });
      }
      return res.json();
    }, function (err) {
      disarm();
      throw timedOut(err);
    });
  }

  /* One poll of a given kind at a time. A slow or hung request must not let
     the next beat of the same timer queue a second one behind it — that is
     how a thirty-second dropout turns into a burst of eight renders. */
  var POLLING = {};

  /* Only the timer callbacks go through this — a refetch that follows a tap
     must never be swallowed, so user-initiated loads call the loaders direct. */
  function solo(key, fn) {
    if (POLLING[key]) return Promise.resolve(null);
    POLLING[key] = true;
    return fn().then(function (d) {
      delete POLLING[key];
      return d;
    }, function (err) {
      delete POLLING[key];
      throw err;
    });
  }

  var GET = function (p, ms) { return api('GET', p, undefined, ms); };
  var POST = function (p, b, ms) { return api('POST', p, b === undefined ? {} : b, ms); };
  /* Music Assistant asks Spotify / YouTube Music in turn, which can take a
     while — the music calls get longer than the usual 10 s before the panel
     gives up on them. */
  var MUSIC_MS = 30000;
  var PATCH = function (p, b) { return api('PATCH', p, b); };
  var PUT = function (p, b) { return api('PUT', p, b); };
  var DEL = function (p) { return api('DELETE', p); };

  function markOnline() { state.online = true; state.lastGoodAt = new Date(); }

  /* Only a genuine dropout (no HTTP response at all) counts as offline —
     a 4xx means the panel reached the backend and got an answer. */
  function markOffline(err) {
    if (err && err.status !== undefined) return;
    state.online = false;
  }

  /* Wrap a background load so a failure never surfaces as an unhandled
     rejection and never wipes cached data. */
  function bg(promise, onOk) {
    return promise.then(function (d) {
      markOnline();
      if (onOk) onOk(d);
      renderSyncNote();
      return d;
    }, function (err) {
      markOffline(err);
      renderSyncNote();
      return null;
    });
  }

  /* Wrap a user-initiated action: report failures as a toast. */
  function act(promise, onOk) {
    return promise.then(function (d) {
      markOnline();
      if (onOk) onOk(d);
      return d;
    }, function (err) {
      markOffline(err);
      /* A 403 about the PIN means the one we hold is wrong — drop it and ask
         again with the pad shaking. Other 403s (a read-only HA tile) just say
         what happened. */
      if (err && err.status === 403 && /pin/i.test(err.message || '')) {
        state.pin = '';
        openPin('That PIN didn’t work — try again.', { shake: true });
      } else if (err && err.status === 403) {
        toast(err.message || 'That one is read-only.');
      } else {
        toast((err && err.message) || 'Could not reach the panel. It will retry.');
      }
      renderSyncNote();
      return null;
    });
  }

  /* ------------------------------------------------------ self-recovery --- */
  /* Nobody is going to walk over and pull the plug. One uncaught throw inside
     a view builder used to leave the wall frozen on whatever it last painted,
     with the clock stopped, for as long as it took somebody to notice. So the
     panel watches itself: three failures in a row, or twenty minutes without a
     single good answer from the backend, and it reloads.

     Never in the demo — the artifact has no backend to be stale against — and
     never inside the first two minutes of a load, so a fault that survives the
     reload cannot turn into a reload loop. */

  var BOOT_AT = Date.now();
  var RELOAD_FLOOR_MS = 120000;
  var STALE_MS = 20 * 60000;
  var failStreak = 0;

  function hardReload(why) {
    if (MOCK) return false;
    if (Date.now() - BOOT_AT < RELOAD_FLOOR_MS) return false;
    try { console.warn('panel reloading:', why); } catch (e) { }
    try { location.reload(); } catch (e) { }
    return true;
  }

  function panelFailure(where, err) {
    failStreak++;
    try { console.warn('panel failure in ' + where + ':', (err && (err.message || err)) || err); } catch (e) { }
    if (failStreak >= 3) { failStreak = 0; hardReload(where); }
  }

  /* Anything that got as far as throwing past every handler counts. Nothing is
     swallowed — the browser still logs it, this only keeps the tally. */
  window.onerror = function (msg, src, line, col, err) {
    panelFailure('script', err || msg);
  };
  window.addEventListener('unhandledrejection', function (e) {
    panelFailure('promise', e && e.reason);
  });

  /* Liveness: the pollers keep marking the panel online, so a lastGoodAt that
     has not moved in twenty minutes means the page itself has stopped asking. */
  function watchdog() {
    var last = state.lastGoodAt ? state.lastGoodAt.getTime() : BOOT_AT;
    if (Date.now() - last > STALE_MS) hardReload('stale');
  }

  /* ------------------------------------------------------------- loaders - */

  function neededRange(today, cursor) {
    today = today || state.today;
    cursor = cursor || state.cursor;
    var from = addDays(today, -1);
    var to = addDays(today, 45);
    var a, b;
    if (state.view === 'week' || state.view === 'meals') {
      a = mondayOf(cursor); b = addDays(a, 6);
    } else if (state.view === 'month') {
      var p = cursor.split('-').map(Number);
      var first = p[0] + '-' + pad2(p[1]) + '-01';
      a = mondayOf(first); b = addDays(a, 41);
    } else if (state.view === 'day') {
      a = cursor; b = cursor;
    }
    if (a && a < from) from = a;
    if (b && b > to) to = b;
    return [from, to];
  }

  function indexAgenda() {
    var map = {};
    var evs = (D.agenda && D.agenda.events) || [];
    evs.forEach(function (e) {
      var d = e.date, end = e.end_date || e.date, guard = 0;
      while (d <= end && guard++ < 90) {
        (map[d] = map[d] || []).push(e);
        d = addDays(d, 1);
      }
    });
    Object.keys(map).forEach(function (k) { map[k].sort(evCmp); });
    D.byDate = map;
  }

  function evCmp(a, b) {
    if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
    if (a.all_day) return (a.title || '').localeCompare(b.title || '');
    var d = mins(a.start) - mins(b.start);
    return d || (a.title || '').localeCompare(b.title || '');
  }

  /* The un-guarded fetch, so the midnight rollover can ask for the new day's
     range without being swallowed by a poll that happens to be in flight. */
  function fetchAgenda(r) {
    return bg(GET('/api/agenda?from=' + r[0] + '&to=' + r[1]), function (d) {
      D.agenda = d; D.agendaFrom = r[0]; D.agendaTo = r[1];
      indexAgenda();
    });
  }

  function loadAgenda() {
    return fetchAgenda(neededRange());
  }

  function loadStatus() {
    return bg(GET('/api/status'), function (d) {
      D.status = d;
      noteServerTime(d && d.now_utc);
      watchdogBuild(d && d.version);
    });
  }

  /* THE STALE-KIOSK WATCHDOG.
     A wall panel is never closed, so its page is never reloaded and its
     browser cache is never cleared. Updating the add-on moves the server on
     while the tablet keeps executing whatever app.js it loaded weeks ago —
     and nothing on screen says so, because the version in Settings comes
     from /api/status, a live call the OLD code makes quite happily. Every
     symptom is "the update didn't work" when the update never arrived.

     index.html is served no-cache with the build stamped into a meta tag, so
     the running code knows which build it IS; /api/status says which build
     the server is. Different means stale, and the fix is a reload — the
     assets are versioned by URL, so a fresh index.html pulls fresh code.

     Reload at most once per server version: if a reload somehow does not
     take, this notices the same mismatch again and would otherwise loop. */
  var BUILD = (function () {
    var m = document.querySelector('meta[name="panel-build"]');
    return (m && m.getAttribute('content')) || '';
  })();

  function watchdogBuild(serverVersion) {
    /* The demo answers /api/status itself with a version of its own, which
       matches no build there has ever been — left in, this reloads the demo
       on sight. */
    if (MOCK) return;
    if (!BUILD || !serverVersion || BUILD === serverVersion) return;
    if (BUILD.indexOf('{{') === 0) return;      // opened un-stamped, e.g. off disk
    var key = 'panel-reloaded-for';
    try {
      if (sessionStorage.getItem(key) === serverVersion) return;
      sessionStorage.setItem(key, serverVersion);
    } catch (e) { /* private mode: accept the small risk of a second reload */ }
    location.reload();
  }

  function loadChores() {
    return bg(GET('/api/chores/today?date=' + state.today), function (d) { D.chores = d; });
  }

  function loadImports() {
    return bg(GET('/api/imports/pending'), function (d) { D.imports = d; });
  }

  /* How many HA polls in a row have come back empty-handed. The 15 s beat
     backs off against this rather than hammering a house that is off. */
  var haFail = 0;

  /* What a tap just asked for, held on screen until HA agrees. Sonos takes a
     second or two to report a new volume or group, and a poll that lands in
     between used to paint the old value back: the bar went up, dropped back,
     then went up again, and a Play-together switch flipped itself off so it
     read as a failed tap. A hold goes as soon as HA reports the same value,
     and after HOLD_MS regardless, so a speaker that ignored the command still
     shows the truth. */
  var HOLD_MS = 8000;
  var holds = [];

  function holdValue(entity, attr, value) {
    holds = holds.filter(function (h) { return !(h.entity === entity && h.attr === attr); });
    holds.push({ entity: entity, attr: attr, value: value, until: Date.now() + HOLD_MS });
  }

  function dropHolds(entity) {
    holds = holds.filter(function (h) { return h.entity !== entity; });
  }

  /* group_members lists the speaker itself when HA reports it and not when
     the panel predicts it, so the speaker's own name is left out of both. */
  function heldMatches(a, b, self) {
    if (Array.isArray(a) || Array.isArray(b)) {
      var norm = function (v) { return (v || []).filter(function (x) { return x !== self; }).sort(); };
      a = norm(a); b = norm(b);
      return a.length === b.length && a.every(function (x, i) { return x === b[i]; });
    }
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 0.011;
    return a === b;
  }

  function applyHolds(d) {
    if (!holds.length || !d || !d.tiles) return;
    var now = Date.now();
    holds = holds.filter(function (h) {
      if (now > h.until) return false;
      var t = d.tiles.filter(function (x) { return x.entity === h.entity; })[0];
      if (!t || !t.attrs) return false;
      if (heldMatches(t.attrs[h.attr], h.value, h.entity)) return false;
      t.attrs[h.attr] = Array.isArray(h.value) ? h.value.slice() : h.value;
      return true;
    });
  }

  /* Re-read the tiles after a tap: once when the backend's own post-action
     refresh (1 s, see ha.refresh_after_action) should have landed, and once
     after its second. A burst of taps restarts the clock. */
  var haReloadTimers = [];

  function reloadHaAfterTap() {
    haReloadTimers.forEach(clearTimeout);
    haReloadTimers = [1500, 3800].map(function (ms) {
      return setTimeout(function () { loadHa().then(renderSoon); }, ms);
    });
  }

  function loadHa() {
    return GET('/api/ha/tiles').then(function (d) {
      applyHolds(d);
      markOnline(); D.ha = d; haFail = 0; renderSyncNote();
      if (!byId('sleep').hidden) { paintSleepPower(); paintSleepEv(); }
      return d;
    }, function (err) {
      markOffline(err); haFail++; renderSyncNote();
      return null;
    });
  }

  function loadWeather() {
    return bg(GET('/api/weather'), function (d) { D.weather = d; });
  }

  function loadFuel() {
    return bg(GET('/api/fuel'), function (d) { D.fuel = d; });
  }

  function loadRadar() {
    return bg(GET('/api/radar'), function (d) { D.radar = d; paintRadar(); });
  }

  function loadSports() {
    return bg(GET('/api/sports'), function (d) { D.sports = d; });
  }

  function loadPhotos() {
    return bg(GET('/api/photos'), function (d) { D.photos = d; });
  }

  function loadMealplan(week) {
    return bg(GET('/api/mealplan?week=' + (week || mealAnchor())), function (d) { D.mealplan = d; });
  }

  /* Which week the meal plan should be loaded for, given the current view. */
  function mealAnchor() {
    return (state.view === 'meals' || state.view === 'week') ? state.cursor : state.today;
  }

  function loadRecipes() {
    return bg(GET('/api/recipes'), function (d) { D.recipes = d; });
  }

  function loadLists() {
    return bg(GET('/api/lists'), function (d) { D.lists = d; });
  }

  function loadStars() {
    return bg(GET('/api/stars'), function (d) { D.stars = d; });
  }

  /* --------------------------------------------------------------- people - */

  function people() {
    return (D.status && D.status.config && D.status.config.people) || [];
  }

  function person(id) {
    var list = people();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function colourRaw(id) {
    var p = person(id);
    return p ? p.colour : (surf().dark ? '#7E8894' : '#8E9199');
  }

  /* The accent as it should appear on the current skin + theme. */
  function colourOf(id) {
    var base = colourRaw(id);
    var lift = surf().lift;
    return lift ? mixHex(base, '#FFFFFF', lift) : base;
  }

  /* Soft wash of the accent over the card colour — for pills and sections. */
  function tintOf(id) {
    var s = surf();
    return mixHex(s.card, colourOf(id), s.tint);
  }

  /* The accent, made safe to set type in on a card (mango needs darkening on
     light stock; on a dark card the lifted accent is already bright enough,
     which is why this asks the surface and not the theme — Slate is a dark
     card in broad daylight). */
  function inkOf(id) {
    var s = surf();
    var a = colourOf(id);
    if (s.dark) return a;
    return relLum(a) > 0.32 ? mixHex(a, s.ink, 0.42) : a;
  }

  /* What reads on top of a solid accent disc. The threshold sits low so
     mango — bright but not quite "light" by luminance — gets dark ink. */
  function onOf(id) {
    return relLum(colourOf(id)) > 0.36 ? '#1A1C21' : '#FFFFFF';
  }

  /* Every custom property a person-coloured element wants. */
  function pstyle(id) {
    var s = surf();
    var c = colourOf(id);
    return '--c:' + c + ';--c-tint:' + tintOf(id) +
      ';--c-wash:' + mixHex(s.card, c, s.tint * 0.45) +
      ';--c-ink:' + inkOf(id) + ';--c-on:' + onOf(id) +
      ';--c-line:' + mixHex(s.card, c, 0.38);
  }

  function nameOf(id) {
    var p = person(id);
    return p ? p.name : '';
  }

  function initialsOf(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  /* person chip: tinted pill + initials disc. `bare` drops the pill. */
  function personChip(id, opts) {
    opts = opts || {};
    var name = nameOf(id);
    if (!name) return '';
    return '<span class="who-chip' + (opts.bare ? ' bare' : '') + '" style="' + pstyle(id) + '">' +
      '<span class="av">' + esc(initialsOf(name)) + '</span>' +
      (opts.initialsOnly ? '' : esc(name)) + '</span>';
  }

  /* --------------------------------------------------------------- theme -- */
  /* Day theme by default; night from today's sunset until sunrise (API.md
     "Theme"), falling back to 18:00–06:00 when weather is unavailable. That
     auto pick leans on the device clock and the weather sync both being
     right, which won't hold on every panel — Settings -> Day / Night locks
     it to Day or Night instead, stuck in localStorage (readThemeMode/
     setThemeMode) same as the skin. ?theme=night / ?theme=day and
     window.__theme.set() still force it one-off for screenshots and console
     poking, same precedence as ?skin=: they win over the stored choice but
     don't persist. The sleep overlay is separate and sits above whichever
     theme is running. */

  function sunTimes() {
    var w = D.weather;
    var s = (w && w.sun) || null;
    var rise = s && s.sunrise, set = s && s.sunset;
    if (!rise || !set) {
      var d0 = (w && w.daily && w.daily[0]) || null;   // stale cache without sun{}
      if (d0 && d0.sunrise && d0.sunset) { rise = d0.sunrise; set = d0.sunset; }
    }
    return {
      sunrise: rise || '06:00',
      sunset: set || '18:00',
      real: !!(rise && set)
    };
  }

  function autoTheme() {
    var s = sunTimes(), n = nowMins();
    var rise = mins(s.sunrise), set = mins(s.sunset);
    if (set <= rise) return 'day';                     // nonsense data: stay light
    return (n >= set || n < rise) ? 'night' : 'day';
  }

  var themeFadeTimer = null;

  function applyTheme(next, animate) {
    if (next !== 'night') next = 'day';
    var root = document.documentElement;
    var changed = next !== state.theme;
    if (animate && changed && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      root.classList.add('theme-fading');
      clearTimeout(themeFadeTimer);
      themeFadeTimer = setTimeout(function () {
        root.classList.remove('theme-fading');
      }, 1150);
    }
    state.theme = next;
    root.setAttribute('data-theme', next);
    paintChrome();
    if (changed && typeof mapRetheme === 'function') mapRetheme();
    if (changed) render();            // every accent is computed per theme
    /* Say it once, only when dusk or dawn actually flipped it live — boot and
       the ?theme= override pass animate:false and stay quiet. */
    if (changed && animate && state.booted && state.themeMode === 'auto') {
      toast(next === 'night'
        ? 'Good evening — night mode on.'
        : 'Good morning — back to the day theme.', 4200);
    }
  }

  function updateTheme(animate) {
    var want = state.themeMode === 'auto' ? autoTheme() : state.themeMode;
    if (want !== state.theme) applyTheme(want, animate !== false);
    renderThemeDebug();
  }

  /* Manual override for the auto sunset/sunrise pick — some panels sit
     somewhere the device clock or weather's sun times can't be trusted, so
     the choice is a plain on/off/auto switch in Settings, not just the
     ?theme= debug override. Sticks in localStorage, like the skin, since
     it's a preference for this physical panel rather than the household's
     shared config. */
  function readThemeMode() {
    try {
      var v = localStorage.getItem(THEME_MODE_KEY);
      return (v === 'day' || v === 'night') ? v : 'auto';
    } catch (e) { return 'auto'; }        // private mode / storage disabled
  }

  function setThemeMode(mode, persist) {
    state.themeMode = (mode === 'day' || mode === 'night') ? mode : 'auto';
    if (persist !== false) {
      try { localStorage.setItem(THEME_MODE_KEY, state.themeMode); } catch (e) { /* nothing to do */ }
    }
    updateTheme(true);
    return state.theme;
  }

  /* ?debugtheme=1 — a small on-screen readout of every input the day/night
     decision runs on, for diagnosing "it says night but it isn't" on a
     kiosk tablet where there is no realistic way to open devtools. Shows the
     device's own clock, what it thinks sunrise/sunset are and where that
     data came from, and the theme that follows from them — so a wrong
     device clock, stale/missing weather, and an actual logic bug each look
     different at a glance instead of all presenting as "stuck on night". */
  var THEME_DEBUG = Q.get('debugtheme') === '1';
  function renderThemeDebug() {
    if (!THEME_DEBUG) return;
    var el = byId('themeDebug');
    if (!el) {
      el = document.createElement('div');
      el.id = 'themeDebug';
      el.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:99999;' +
        'background:#000;color:#0f0;font:12px/1.5 monospace;padding:.5rem .75rem;' +
        'white-space:pre-wrap;pointer-events:none;';
      document.body.appendChild(el);
    }
    var s = sunTimes(), n = nowMins();
    var d = new Date();
    el.textContent =
      'device clock:  ' + d.toString() + '  (raw — NOT what the theme decision uses)\n' +
      'device tz:     ' + Intl.DateTimeFormat().resolvedOptions().timeZone +
      '  (ignored on purpose — see clockOffsetMs below)\n' +
      'server offset: ' + clockOffsetMs + ' ms' +
      (clockOffsetMs ? '' : '  (0 = /api/status hasn\'t answered yet this boot)') + '\n' +
      'brisbaneNow(): ' + brisbaneNow().toISOString() + '  (Brisbane digits in a UTC-labelled Date)\n' +
      'nowMins():     ' + n + '  (' + Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0') + ' Brisbane, corrected)\n' +
      'sun source:    ' + (s.real ? 'weather API' : 'FALLBACK (no weather data)') + '\n' +
      'sunrise/set:   ' + s.sunrise + ' / ' + s.sunset + '\n' +
      'D.weather:     ' + (D.weather ? 'loaded' : 'NULL — never fetched or fetch failed') + '\n' +
      'themeMode:     ' + state.themeMode + '\n' +
      'autoTheme():   ' + autoTheme() + '\n' +
      'state.theme:   ' + state.theme + '\n' +
      'data-theme:    ' + document.documentElement.getAttribute('data-theme') + '\n' +
      'data-skin:     ' + document.documentElement.getAttribute('data-skin') +
      '  (a dark SKIN, e.g. Slate/“Charcoal wallboard”, looks like ' +
      'night even when data-theme above says day — these are two separate settings)';
  }

  /* Push the family accents into CSS so the rail strip can use them. */
  /* THE WHO'S-BUSY BAR — the coloured pills down the rail edge.

     One pill per person, its length proportional to how much that person has
     on today. Everyone carries a base share on top of their count, so the
     family always reads as a family and nobody disappears on a quiet day;
     the events are what stretch a pill out. Counts every entry on today's
     agenda assigned to that person, timed or all-day — a camping trip is a
     commitment the same as a swim lesson. Unassigned and holiday-feed events
     belong to nobody, so they don't move the bar. */

  var BUSY_BASE = 0.7;

  /* --fam1..4 are no longer what draws the strip, but the now-playing record
     still cuts its grooves in the family's colours — so keep the tokens in
     step with the configured people (and lifted on a dark surface). */
  function syncFamilyTokens() {
    var list = people();
    var root = document.documentElement;
    var lift = surf().lift;
    var fallback = ['#3D5A80', '#7C5CBF', '#E8A13D', '#4F7B58'];
    for (var i = 0; i < 4; i++) {
      var p = list[i];
      root.style.setProperty('--fam' + (i + 1),
        p ? colourOf(p.id)
          : (lift ? mixHex(fallback[i], '#FFFFFF', lift) : fallback[i]));
    }
  }

  function renderFamilyStrip() {
    syncFamilyTokens();

    var el = byId('famStrip');
    if (!el) return;

    var list = people();
    if (!list.length) { el.innerHTML = ''; return; }

    var counts = {};
    list.forEach(function (p) { counts[p.id] = 0; });
    (D.byDate[state.today] || []).forEach(function (e) {
      if (e.person_id && Object.prototype.hasOwnProperty.call(counts, e.person_id)) {
        counts[e.person_id]++;
      }
    });

    var total = 0;
    list.forEach(function (p) { total += BUSY_BASE + counts[p.id]; });

    var said = [];
    el.innerHTML = list.map(function (p) {
      var n = counts[p.id];
      var pct = ((BUSY_BASE + n) / total) * 100;
      var what = n ? n + (n === 1 ? ' event' : ' events') : 'nothing on';
      said.push(p.name + ' ' + what);
      return '<div class="fam-seg' + (n ? '' : ' is-quiet') + '" style="flex-basis:' +
        pct.toFixed(2) + '%;--c:' + esc(colourOf(p.id)) + ';--on-c:' + esc(onOf(p.id)) +
        '" title="' + esc(p.name + ' — ' + what + ' today') + '">' +
        '<span class="fam-i">' + esc(initialsOf(p.name).slice(0, 1)) + '</span></div>';
    }).join('');

    el.setAttribute('aria-label', 'Today — ' + said.join(', '));
  }

  /* ---------------------------------------------------------------- skin -- */
  /* The skin is a local choice — one panel in the kitchen, one wall, one
     taste — so it lives in localStorage rather than in the config the backend
     owns. index.html reads the same key before the first paint; this is the
     runtime half. Day/night keeps running underneath, unchanged: the skin
     picks the material, dusk still turns the lights off. */

  function readSkin() {
    try {
      var v = localStorage.getItem(SKIN_KEY);
      return v && skinDef(v).id === v ? v : 'studio';
    } catch (e) { return 'studio'; }         // private mode / storage disabled
  }

  /* Studio's layout (Apple Home style) is shared by the skins that wear it;
     their colours stay their own. */
  var STUDIO_LOOK = { studio: 1, christmas: 1 };
  function studioLook() { return !!STUDIO_LOOK[state.skin]; }

  /* the Christmas skin counts the sleeps (1-25 December); '' otherwise */
  function xmasText() {
    var p = String(state.today || '').split('-'), d = +p[2];
    if (state.skin !== 'christmas' || +p[1] !== 12 || !(d <= 25)) return '';
    return d === 25 ? 'Merry Christmas' : (25 - d) + (d === 24 ? ' sleep' : ' sleeps') + ' till Christmas';
  }

  function applySkin(id, opts) {
    opts = opts || {};
    var def = skinDef(id);
    var changed = def.id !== state.skin;
    var root = document.documentElement;
    if (changed && opts.animate !== false &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      root.classList.add('theme-fading');
      clearTimeout(themeFadeTimer);
      themeFadeTimer = setTimeout(function () {
        root.classList.remove('theme-fading');
      }, 1150);
    }
    state.skin = def.id;
    root.setAttribute('data-skin', def.id);
    if (STUDIO_LOOK[def.id]) root.setAttribute('data-look', 'studio'); else root.removeAttribute('data-look');
    if (opts.persist !== false) {
      try { localStorage.setItem(SKIN_KEY, def.id); } catch (e) { /* nothing to do */ }
    }
    paintChrome();
    if (changed && opts.render !== false) render();   // every accent is per skin
    return def.id;
  }

  /* meta theme-color + the html background behind the app — both follow the
     skin's ground so the browser chrome and any overscroll match the panel. */
  function paintChrome() {
    var s = surf();
    var mc = document.querySelector('meta[name="theme-color"]');
    if (mc) mc.setAttribute('content', s.chrome);
    var cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.setAttribute('content', s.dark ? 'dark' : 'light');
    document.documentElement.style.background = s.chrome;
  }

  window.__skin = {
    set: function (id) { return applySkin(id, { animate: false }); },
    get: function () { return state.skin; },
    list: function () {
      return SKINS.map(function (s) { return { id: s.id, name: s.name }; });
    }
  };

  window.__theme = {
    set: function (mode) { return setThemeMode(mode, false); },
    get: function () { return { mode: state.themeMode, theme: state.theme, sun: sunTimes() }; }
  };

  /* ---------------------------------------------------------------- toast - */

  function toast(msg, ms) {
    var host = byId('toastHost');
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, ms || 3200);
  }

  /* ------------------------------------------------------------- the rail - */

  var TABS = [
    { id: 'today', label: 'Today' },
    { id: 'day', label: 'Day' },
    { id: 'week', label: 'Week' },
    { id: 'month', label: 'Month' },
    { id: 'chores', label: 'Chores' },
    { id: 'lists', label: 'Lists' },
    { id: 'meals', label: 'Meals' },
    { id: 'games', label: 'Games' }
  ];

  var tabsHtml = null;         // what renderRail last wrote into #tabs

  function renderRail() {
    var t = state.today;
    var p = t.split('-').map(Number);
    byId('railWeekday').textContent = DOW_SHORT[dowOf(t)];
    byId('railDay').textContent = pad2(p[2]);
    byId('railMonth').textContent = MON_SHORT[p[1] - 1];
    byId('railFull').textContent = studioLook()
      ? (+p[2]) + ' ' + MON_LONG[p[1] - 1] : fmtDMY(t);
    /* the Christmas skin counts the sleeps */
    var xm = byId('railXmas');
    if (xm) {
      var xt = xmasText();
      xm.hidden = !xt;
      if (xt) xm.textContent = xt;
    }

    var n = (D.imports && D.imports.imports && D.imports.imports.length) || 0;

    var tabs = byId('tabs');
    var html = TABS.map(function (tab) {
      return '<button class="tab tab-' + tab.id + (state.view === tab.id ? ' is-on' : '') +
        '" data-act="view" data-view="' + tab.id + '">' + tab.label + '</button>';
    }).join('');
    html += '<button class="tab tab-add" data-act="add-event" style="border-color:var(--hair)">' +
      '<span style="display:inline-flex;align-items:center;gap:.35rem">' +
      '<span style="width:1rem;height:1rem;display:inline-block">' + ICON.plus + '</span>Add</span></button>';
    /* Portrait only (CSS hides it in landscape): the drawer that holds Day,
       Month, Add, Magic import and Settings once the rail is a top bar. */
    html += '<button class="tab tab-more" data-act="more">More' +
      (n ? '<span class="tab-badge mono">' + n + '</span>' : '') + '</button>';
    /* Reading .innerHTML back serialises the whole nav to a string on every
       rail repaint — compare against what we last wrote instead. */
    if (tabsHtml !== html) { tabs.innerHTML = html; tabsHtml = html; }

    var btn = byId('btnImports');
    btn.hidden = n === 0;
    byId('importBadge').textContent = n;

    /* Assist only exists when the backend has a Home Assistant to ask — the
       same gate the HA tiles use, read off /api/status. */
    var ab = byId('btnAssist');
    ab.hidden = !assistOn();
    if (!ab.hidden && !byId('btnAssistIc').innerHTML) {
      byId('btnAssistIc').innerHTML = ICON.mic;
    }

    renderSpine();
    renderSyncNote();
    renderFamilyStrip();
  }

  var SPINE_START = 6 * 60, SPINE_END = 22 * 60;

  function spinePct(m) {
    var v = (m - SPINE_START) / (SPINE_END - SPINE_START);
    return Math.max(0, Math.min(1, v)) * 100;
  }

  function renderSpine() {
    /* The big clock is set here, beside the spine's own time, so the two can
       never disagree: renderRail() repaints the spine whenever a load lands,
       and when only the spine moved the clock sat a minute behind it until
       the next 30 s tick. */
    paintRailClock();
    var el = byId('spine');
    var now = nowMins();
    var pct = spinePct(now);
    var out = '<div class="spine-line"></div><div class="spine-fill" style="height:' + pct.toFixed(2) + '%"></div>';

    var live = now >= SPINE_START && now <= SPINE_END;
    [[6, '6a'], [9, '9a'], [12, '12p'], [15, '3p'], [18, '6p'], [21, '9p']].forEach(function (t) {
      var p = spinePct(t[0] * 60);
      if (live && Math.abs(p - pct) < 3.5) return;   // don't collide with the now marker
      out += '<div class="spine-tick" style="top:' + p.toFixed(2) + '%">' + t[1] + '</div>';
    });

    var evs = (D.byDate[state.today] || []).filter(function (e) { return !e.all_day && e.start; });
    evs.forEach(function (e) {
      var m = mins(e.start);
      out += '<div class="spine-dot' + (m < now ? ' is-past' : '') + '" style="top:' +
        spinePct(m).toFixed(2) + '%;--c:' + esc(colourOf(e.person_id)) + '"></div>';
    });

    if (live) {
      out += '<div class="spine-now" style="top:' + pct.toFixed(2) + '%"><span class="knob"></span>' +
        '<span class="spine-now-time">' + esc(clockNow()) + '</span></div>';
    }
    el.innerHTML = out;
  }

  function lastSyncLabel() {
    var best = null;
    var jobs = (D.status && D.status.jobs) || {};
    Object.keys(jobs).forEach(function (k) {
      var j = jobs[k];
      if (j && j.at) {
        var d = new Date(j.at);
        if (!isNaN(d) && (!best || d > best)) best = d;
      }
    });
    if (!best) best = state.lastGoodAt;
    if (!best) return null;
    return fmtTime(pad2(best.getHours()) + ':' + pad2(best.getMinutes()));
  }

  function renderSyncNote() {
    var el = byId('syncNote');
    var txt = byId('syncText');
    if (!el || !txt) return;
    var when = lastSyncLabel();
    if (!state.online) {
      el.classList.add('is-stale');
      txt.textContent = when ? 'Offline — last synced ' + when : 'Offline — retrying';
    } else {
      el.classList.remove('is-stale');
      txt.textContent = when ? 'Last synced ' + when : 'Syncing…';
    }
  }

  /* ------------------------------------------------------------ holidays - */
  /* API.md: /api/status `config.feeds` names every ICS feed and its kind.
     A kind:"holiday" feed (the Australian + Queensland public holidays the
     owner asked for) is nobody's diary, so its events never wear a person's
     colour — they read as a quiet hairline chip, sit in the all-day row, and
     are never counted against a month cell's four pills. */

  var feedKindCache = { src: null, map: {} };

  function feedKinds() {
    var list = (D.status && D.status.config && D.status.config.feeds) || null;
    if (feedKindCache.src !== list) {
      var m = {};
      (list || []).forEach(function (f) {
        if (f && f.name) m[f.name] = f.kind || 'calendar';
      });
      feedKindCache = { src: list, map: m };
    }
    return feedKindCache.map;
  }

  function isHoliday(e) {
    return !!(e && e.feed && feedKinds()[e.feed] === 'holiday');
  }

  function splitHolidays(evs) {
    var hol = [], rest = [];
    (evs || []).forEach(function (e) { (isHoliday(e) ? hol : rest).push(e); });
    return { hol: hol, rest: rest };
  }

  function holidaysOn(date) { return (D.byDate[date] || []).filter(isHoliday); }

  /* The chip itself — hairline pill, pennant glyph, no accent anywhere. */
  function holidayChip(e, cls) {
    return '<button class="hol' + (cls ? ' ' + cls : '') + '" data-act="event" data-id="' +
      esc(e.id) + '"><span class="hol-g">' + ICON.flag + '</span>' +
      '<span class="hol-n">' + esc(e.title) + '</span></button>';
  }

  /* Today and Day lead with a quiet full-width strip above the schedule. */
  function holidayStrip(date) {
    var hs = holidaysOn(date);
    if (!hs.length) return '';
    return '<div class="hol-strip">' + hs.map(function (e) {
      return holidayChip(e, 'wide');
    }).join('') + '</div>';
  }

  /* ---------------------------------------------------------- orientation - */
  /* The week view is the one screen whose layout cannot be a media query:
     landscape gets a real time grid, portrait keeps the stacked day cards
     (a 14-hour axis at 390 px is unreadable). Rendering both and hiding one
     doubles the DOM for nothing, so the JS picks — and re-renders when the
     panel is turned. */

  var PORTRAIT_MQ = window.matchMedia
    ? window.matchMedia('(orientation: portrait), (max-width: 700px)') : null;

  function isPortrait() { return !!(PORTRAIT_MQ && PORTRAIT_MQ.matches); }

  /* ------------------------------------------------------- shared pieces - */

  function eventRow(e, opts) {
    opts = opts || {};
    var past = opts.date === state.today && !e.all_day && e.end && mins(e.end) < nowMins();
    var time = e.all_day ? 'All day' : fmtTime(e.start);
    var sub = e.end && !e.all_day ? 'until ' + fmtTime(e.end) : '';
    var bits = [];
    if (e.location) bits.push(esc(e.location));
    if (sub) bits.push(esc(sub));
    return '<button class="ev' + (past ? ' is-past' : '') + (opts.next ? ' is-next' : '') +
      (e.all_day ? ' is-allday' : '') +
      '" data-act="event" data-id="' + esc(e.id) + '" style="' + pstyle(e.person_id) + '">' +
      '<span class="ev-bar"></span>' +
      '<span class="ev-time mono">' + esc(time) + '</span>' +
      '<span class="ev-body"><span class="ev-title">' + esc(e.title) + '</span>' +
      (bits.length ? '<span class="ev-sub">' + bits.join(' · ') + '</span>' : '') + '</span>' +
      '<span class="ev-who">' + personChip(e.person_id) + '</span></button>';
  }

  function scheduleList(date, withNowRule) {
    /* holidays are lifted out into the strip above the list */
    var evs = splitHolidays(D.byDate[date] || []).rest;
    if (!evs.length) {
      return '<div class="empty">Nothing on — enjoy the quiet.</div>';
    }
    var now = nowMins();
    var out = '', ruleDone = !withNowRule || date !== state.today || now < 5 * 60;
    evs.forEach(function (e) {
      /* the row that lands directly under the now line is what is next up */
      var isNext = false;
      if (!ruleDone && !e.all_day && e.start && mins(e.start) > now) {
        out += '<div class="now-rule"><span></span><span class="now-label mono">' + esc(clockNow()) +
          '</span><span class="now-bar"></span></div>';
        ruleDone = true;
        isNext = true;
      }
      out += eventRow(e, { date: date, next: isNext });
    });
    if (!ruleDone) {
      out += '<div class="now-rule"><span></span><span class="now-label mono">' + esc(clockNow()) +
        '</span><span class="now-bar"></span></div>';
    }
    return out;
  }

  function countdownChips() {
    var evs = (D.agenda && D.agenda.events) || [];
    var picks = evs.filter(function (e) {
      return e.countdown && e.date >= state.today;
    }).sort(function (a, b) { return a.date < b.date ? -1 : 1; }).slice(0, 3);
    if (!picks.length) return '';
    return '<div class="chips">' + picks.map(function (e) {
      var n = diffDays(state.today, e.date);
      var label = n === 0 ? 'today' : (n === 1 ? '1 sleep' : n + ' sleeps');
      return '<span class="chip">' + esc(e.title) + ' <b>' + esc(label) + '</b></span>';
    }).join('') + '</div>';
  }

  /* ------------------------------------------------------------ today view */

  function viewToday() {
    /* .pd-* are the portrait-only header pieces: the rail's date block
       shrinks to a strip at the top of the phone, so Today carries the full
       date and the countdown chips itself. Both are display:none in
       landscape, where the rail and the schedule card already hold them. */
    var chips = countdownChips();
    return '<div class="today">' +
      '<div class="pd-strip"><span class="pd-dow">' + esc(fmtLongDate(state.today)) + '</span>' +
      '<span class="pd-date mono">' + esc(fmtDMY(state.today)) + '</span></div>' +
      (chips ? '<div class="pd-chips">' + chips + '</div>' : '') +
      todayScheduleCard() +
      weatherCard() +
      choresCard() +
      tomorrowCard() +
      binDayCard() +
      dinnerCard() +
      haCard() +
      '</div>';
  }

  function todayScheduleCard() {
    return '<section class="card a-sched">' +
      '<div class="card-head"><h2 class="lbl">Events</h2><span class="spacer"></span>' +
      countdownChips() + '</div>' +
      holidayStrip(state.today) +
      '<div class="scroll">' + scheduleList(state.today, true) + '</div>' +
      '</section>';
  }

  function tomorrowCard() {
    var d = addDays(state.today, 1);
    var evs = D.byDate[d] || [];
    var body;
    if (!evs.length) {
      body = '<div class="muted2" style="font-size:.9375rem">Nothing on yet.</div>';
    } else {
      body = '<div class="tmw-list">' + evs.slice(0, 8).map(function (e) {
        return '<button class="tmw-item" data-act="event" data-id="' + esc(e.id) +
          '" style="' + pstyle(e.person_id) + '">' +
          '<span class="dot"></span>' +
          '<span class="t mono">' + esc(e.all_day ? 'All day' : fmtTime(e.start)) + '</span>' +
          '<span class="n">' + esc(e.title) + '</span></button>';
      }).join('') + '</div>';
    }
    return '<section class="card a-tomorrow">' +
      '<div class="tmw"><h2 class="lbl">Tomorrow<br><span class="mono" style="letter-spacing:.02em;text-transform:none">' +
      esc(fmtDMY(d)) + '</span></h2>' + body + '</div></section>';
  }

  /* The day's sun path: a shallow arc from sunrise to sunset with the sun
     sitting where it actually is. The arc is a quadratic bezier whose x is
     exactly linear in t, so the time fraction maps straight onto it. */
  function sunArc(sun) {
    var rise = mins(sun.sunrise), set = mins(sun.sunset), now = nowMins();
    var span = Math.max(1, set - rise);
    var raw = (now - rise) / span;
    var down = raw < 0 || raw > 1;
    var t = Math.max(0, Math.min(1, raw));
    var y = 34 - 80 * t + 80 * t * t;                 // bezier y at t, viewBox units
    return '<div class="wx-arc">' +
      '<svg viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">' +
      '<path d="M4 34 Q 50 -6 96 34" fill="none" stroke-width="1.4" ' +
      'stroke-linecap="round" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/></svg>' +
      '<span class="sun' + (down ? ' is-down' : '') + '" style="left:' +
      (4 + 92 * t).toFixed(1) + '%;top:calc(var(--arch) * ' + (y / 36).toFixed(4) + ')"></span>' +
      /* The <i> labels only surface when the arc folds flat on a short screen. */
      '<span class="end a mono"><i>Sunrise</i>' + esc(fmtTimeShort(sun.sunrise)) + '</span>' +
      '<span class="end b mono"><i>Sunset</i>' + esc(fmtTimeShort(sun.sunset)) + '</span>' +
      '</div>';
  }

  /* ------------------------------------------------------ weather detail -- */
  /* Tapping the weather card opens today and tomorrow properly: the hourly
     run of temperature and rain chance, plus the numbers the card has no
     room for (feels-like, humidity, wind, expected rainfall, UV, sun times).
     Hourly comes from /api/weather trimmed to these two days — see
     weather.py, which deliberately doesn't ship seven days of it. */

  function wxHourStrip(rows) {
    if (!rows.length) return '';
    var temps = rows.map(function (r) { return r.temp; })
      .filter(function (t) { return typeof t === 'number'; });
    if (!temps.length) return '';
    var lo = Math.min.apply(null, temps), hi = Math.max.apply(null, temps);
    var span = Math.max(1, hi - lo);
    var nowH = new Date().getHours();
    var todayStr = state.today;
    return '<div class="wxd-hours">' + rows.map(function (r) {
      var t = typeof r.temp === 'number' ? r.temp : null;
      /* height is proportional within the day's own range, so a flat day
         still reads as flat rather than being stretched to fill */
      var h = t == null ? 0 : 18 + Math.round(((t - lo) / span) * 46);
      var rain = Math.round(r.rain_prob || 0);
      var isNow = r.date === todayStr && parseInt(r.time, 10) === nowH;
      return '<div class="wxd-hr' + (isNow ? ' is-now' : '') + '">' +
        '<div class="wxd-t mono">' + (t == null ? '–' : Math.round(t) + '°') + '</div>' +
        '<div class="wxd-bar" style="height:' + h + 'px"></div>' +
        /* only flag hours where rain is actually worth planning around —
           a number on all 24 turns the strip into noise */
        (rain >= 30 ? '<div class="wxd-rain mono">' + rain + '</div>' : '<div class="wxd-rain"></div>') +
        '<div class="wxd-h mono">' + esc(String(parseInt(r.time, 10))) + '</div>' +
        '</div>';
    }).join('') + '</div>';
  }

  function wxStat(label, value) {
    if (value == null || value === '') return '';
    return '<div class="wxd-stat"><div class="k">' + esc(label) + '</div>' +
      '<div class="v mono">' + esc(value) + '</div></div>';
  }

  function wxDayBlock(d, hourly, title) {
    if (!d) return '';
    var rows = hourly.filter(function (h) { return h.date === d.date; });
    return '<div class="wxd-day">' +
      '<div class="wxd-head"><span class="wxd-glyph">' + wxGlyph(d.code) + '</span>' +
      '<div><div class="wxd-title">' + esc(title) + '</div>' +
      '<div class="wxd-desc">' + esc(d.description || '') + '</div></div>' +
      '<span class="spacer"></span>' +
      '<div class="wxd-range mono">' + Math.round(d.max) + '° <i>/ ' +
      Math.round(d.min) + '°</i></div></div>' +
      wxHourStrip(rows) +
      '<div class="wxd-stats">' +
      wxStat('Rain chance', d.rain_prob != null ? Math.round(d.rain_prob) + '%' : null) +
      wxStat('Rainfall', d.rain_mm != null ? (Math.round(d.rain_mm * 10) / 10) + ' mm' : null) +
      wxStat('UV max', d.uv != null ? Math.round(d.uv) : null) +
      wxStat('Wind max', d.wind_max != null ? Math.round(d.wind_max) + ' km/h' : null) +
      wxStat('Sunrise', d.sunrise ? fmtTimeShort(d.sunrise) : null) +
      wxStat('Sunset', d.sunset ? fmtTimeShort(d.sunset) : null) +
      '</div></div>';
  }

  /* ---- UV, the Australian way ----
     Categories and colours are ARPANSA's. Sun protection is needed at UV 3
     and above (ARPANSA / BOM); the window is read off today's hourly UV
     forecast. The burn time is an estimate for fair skin: the usual
     sunburn dose (about 250 J/m² erythemal) over the dose rate the index
     stands for (1 UV = 0.025 W/m², so 1.5 J/m² a minute) — which puts
     extreme UV at the 10–15 minutes Cancer Council Queensland quotes for a
     Queensland summer day. */
  var UV_BANDS = [
    [2, 'Low', '#3EA72D'], [5, 'Moderate', '#E8C300'], [7, 'High', '#F18B00'],
    [10, 'Very high', '#E53210'], [99, 'Extreme', '#B567A4']];

  function uvBand(uv) {
    for (var i = 0; i < UV_BANDS.length; i++) if (uv <= UV_BANDS[i][0] + 0.49) return UV_BANDS[i];
    return UV_BANDS[UV_BANDS.length - 1];
  }

  function uvBurnMin(uv) { return uv >= 3 ? Math.round(167 / uv) : null; }

  /* today's sun protection window: the hours forecast at UV 3 or more */
  function uvWindow(w) {
    var hrs = (w.hourly || []).filter(function (h) { return h.date === state.today && h.uv != null && h.uv >= 2.5; });
    if (!hrs.length) return null;
    var last = hrs[hrs.length - 1].time.split(':').map(Number);
    return { from: hrs[0].time, to: pad2((last[0] + 1) % 24) + ':00' };
  }

  function uvHtml(w, big) {
    var cur = w.current || {};
    var today = (w.daily || [])[0] || {};
    var now = cur.uv != null ? cur.uv : null;
    var peak = today.uv != null ? today.uv : null;
    if (now == null && peak == null) return '';
    var shown = now != null ? now : peak;
    var b = uvBand(Math.round(shown));
    var pb = peak != null ? uvBand(Math.round(peak)) : null;
    var win = uvWindow(w);
    var mins = uvBurnMin(Math.round(shown));
    var peakMins = peak != null ? uvBurnMin(Math.round(peak)) : null;
    var advice;
    if (Math.round(shown) < 3 && !(peak != null && Math.round(peak) >= 3)) {
      advice = 'Low all day — minimal sun protection needed.';
    } else if (Math.round(shown) < 3) {
      advice = 'Low right now. Peaks at ' + Math.round(peak) + ' (' + pb[1].toLowerCase() + ')' +
        (peakMins ? ' — fair skin can burn in about ' + peakMins + ' min then.' : '.');
    } else {
      advice = 'Fair skin can burn in about <b>' + mins + ' min</b>.' +
        (peak != null && Math.round(peak) > Math.round(shown) && peakMins
          ? ' Peaks at ' + Math.round(peak) + ' (~' + peakMins + ' min).' : '');
    }
    return '<div class="uv' + (big ? ' is-big' : '') + '" style="--uv:' + b[2] + '">' +
      '<div class="uv-top">' +
      '<span class="uv-badge mono">' + Math.round(shown) + '</span>' +
      '<span class="uv-cat"><span class="k">UV ' + (now != null ? 'now' : 'peak today') + '</span>' +
      '<span class="v">' + esc(b[1]) + '</span></span>' +
      (win ? '<span class="uv-win"><span class="k">Sun protection</span>' +
        '<span class="v mono">' + esc(fmtTimeShort(win.from)) + '–' + esc(fmtTimeShort(win.to)) + '</span></span>' : '') +
      '</div>' +
      '<div class="uv-adv">' + advice + '</div>' +
      (big ? '<div class="uv-scale">' + UV_BANDS.map(function (x, i) {
        var lo = i === 0 ? 0 : UV_BANDS[i - 1][0] + 1;
        var hi = x[0] === 99 ? '11+' : (lo === x[0] ? lo : lo + '–' + x[0]);
        var m = i === 0 ? 'unlikely' : x[0] === 99 ? '≤' + uvBurnMin(lo) + ' min'
          : '~' + uvBurnMin(x[0]) + '–' + uvBurnMin(lo) + ' min';
        return '<div class="uv-row' + (x === b ? ' is-now' : '') + '" style="--uv:' + x[2] + '">' +
          '<span class="sw"></span><span class="n">' + esc(x[1]) + '</span>' +
          '<span class="r mono">' + esc(hi) + '</span><span class="m mono">' + esc(m) + '</span></div>';
      }).join('') +
      '<p class="uv-note">Use a hat, sunscreen, sunglasses, clothing and shade whenever UV is 3 or above ' +
      '(ARPANSA). On a Queensland summer day skin can burn in as little as 10–15 minutes (Cancer Council ' +
      'Queensland). Burn times are estimates for fair skin; olive and darker skin take longer, but still burn.</p>' +
      '</div>' : '') +
      '</div>';
  }

  function weatherSheetHtml() {
    var w = D.weather;
    if (!w || !w.available || !w.daily || !w.daily.length) {
      return '<div class="empty">Weather unavailable — it will retry.</div>';
    }
    var cur = w.current || {};
    var hourly = w.hourly || [];
    var now = '';
    if (cur.temp != null) {
      now = '<div class="wxd-now">' +
        '<span class="wxd-now-t mono">' + Math.round(cur.temp) + '°</span>' +
        '<div class="wxd-now-s">' +
        (cur.feels_like != null ? '<div>Feels like <b>' + Math.round(cur.feels_like) + '°</b></div>' : '') +
        (cur.humidity != null ? '<div>Humidity <b>' + Math.round(cur.humidity) + '%</b></div>' : '') +
        (cur.wind != null ? '<div>Wind <b>' + Math.round(cur.wind) + ' km/h</b></div>' : '') +
        '</div></div>';
    }
    return now + uvHtml(w, true) +
      wxDayBlock(w.daily[0], hourly, 'Today') +
      wxDayBlock(w.daily[1], hourly, 'Tomorrow') +
      (hourly.length ? '' :
        '<p class="muted2" style="font-size:.8125rem">Hour-by-hour arrives on the ' +
        'next weather sync.</p>');
  }

  function openWeatherSheet() {
    openSheet('<div id="weatherCard">' + weatherSheetHtml() + '</div>', {
      title: 'Weather', focus: false,
      foot: (radarHave() ? '<button class="btn" data-act="radar">Rain radar</button>' : '') +
        '<span style="flex:1 1 auto"></span>' +
        '<button class="btn ghost" data-act="close-sheet">Close</button>'
    });
    state.weather = true;
  }

  function updateWeatherSheet() {
    if (!state.weather) return;
    var host = byId('weatherCard');
    if (!host) { state.weather = false; return; }
    host.innerHTML = weatherSheetHtml();
  }

  function weatherCard() {
    var w = D.weather;
    if (!w || !w.available || !w.daily || !w.daily.length) {
      return '<section class="card a-weather"><div class="card-head"><h2 class="lbl">Weather</h2></div>' +
        '<div class="empty">Weather unavailable — it will retry.</div></section>';
    }
    var today = w.daily[0];
    var cur = w.current || {};
    var code = cur.code != null ? cur.code : today.code;
    var group = wmoGroup(code);
    var temp = cur.temp != null ? Math.round(cur.temp) : Math.round(today.max);
    var sun = sunTimes();
    var week = w.daily.slice(0, 7).map(function (d, i) {
      var g = wmoGroup(d.code);
      var sunny = g === 'clear' || g === 'mostly' || g === 'partly';
      return '<div class="wx-day' + (i === 0 ? ' is-today' : '') + (sunny ? ' is-sun' : '') + '">' +
        '<div class="wd">' + esc(DOW_SHORT[dowOf(d.date)].slice(0, 3)) + '</div>' +
        wxGlyph(d.code) +
        '<div class="hi mono">' + Math.round(d.max) + '°</div>' +
        '<div class="lo mono">' + Math.round(d.min) + '°</div></div>';
    }).join('');
    var rain = Math.round(today.rain_prob || 0);
    var uv = today.uv != null ? Math.round(today.uv) : null;
    return '<section class="card wx a-weather" data-act="weather-open" role="button" tabindex="0">' +
      '<div class="wx-sky is-' + group + '">' +
      '<div class="card-head" style="margin-bottom:.5rem"><h2 class="lbl">Weather</h2>' +
      '<span class="spacer"></span><span class="muted2" style="font-size:.75rem">' +
      (state.theme === 'night' ? 'Sunrise ' + esc(fmtTimeShort(sun.sunrise)) : 'Sunset ' + esc(fmtTimeShort(sun.sunset))) +
      '</span></div>' +
      '<div class="wx-now"><span class="wx-glyph">' + wxGlyph(code) + '</span>' +
      '<span class="wx-temp mono">' + temp + '°</span>' +
      '<span class="wx-meta"><span class="d">' + esc(wxText(code, cur.description)) + '</span><br>' +
      '<span class="mono">' + Math.round(today.min) + '° / ' + Math.round(today.max) + '°</span></span></div>' +
      sunArc(sun) +
      '</div>' +
      '<div class="wx-body">' +
      '<div class="wx-stats">' +
      '<div class="wx-stat' + (rain >= 50 ? ' is-wet' : '') + '"><div class="k">Rain</div><div class="v mono">' + rain + '%</div></div>' +

      '<div class="wx-stat"><div class="k">Min</div><div class="v mono">' + Math.round(today.min) + '°</div></div>' +
      '<div class="wx-stat"><div class="k">Max</div><div class="v mono">' + Math.round(today.max) + '°</div></div>' +
      '</div>' + uvHtml(w, false) + wxHoursHtml(w) + '<div class="wx-week">' + week + '</div></div></section>';
  }

  /* The next six hours: time, sky, temperature and the chance of rain. */
  function wxHoursHtml(w) {
    var now = nowMins();
    var hrs = (w.hourly || []).filter(function (h) {
      if (h.date === state.today) return mins(h.time) >= now - 59;
      return h.date === addDays(state.today, 1);
    }).slice(0, 6);
    if (!hrs.length) return '';
    return '<div class="wx-hours">' + hrs.map(function (h, i) {
      var rp = Math.round(h.rain_prob || 0);
      return '<div class="wx-hr' + (i === 0 ? ' is-now' : '') + '">' +
        '<div class="wd">' + esc(i === 0 ? 'Now' : fmtTimeShort(h.time)) + '</div>' +
        wxGlyph(h.code) +
        '<div class="hi mono">' + (h.temp != null ? Math.round(h.temp) + '°' : '–') + '</div>' +
        '<div class="lo mono' + (rp >= 50 ? ' is-wet' : '') + '">' + rp + '%</div></div>';
    }).join('') + '</div>';
  }

  /* Stars spelled out in gold — the kid reads this from across the kitchen.
     One star per star earned, capped so a big week stays on one line; a
     single hollow star stands in for a week that hasn't started yet. */
  function starPips(n, cap, big) {
    n = Math.max(0, n | 0);
    var shown = Math.min(cap, n);
    var pips = '';
    for (var i = 0; i < Math.max(1, shown); i++) {
      pips += ICON.star.replace('<svg ', '<svg class="' + (i < shown ? 'on' : 'off') + '" ');
    }
    return '<span class="star-row' + (big ? ' big' : '') + '"><span class="pips">' + pips +
      '</span><span class="n">' + n + '</span></span>';
  }

  function choreRow(c, personId, compact) {
    return '<button class="chore' + (compact ? ' compact' : '') + (c.done ? ' is-done' : '') +
      '" data-act="chore" data-id="' + esc(c.id) + '" data-person="' + esc(personId) + '"' +
      ' style="' + pstyle(personId) + '">' +
      '<span class="tick">' + ICON.tick + '</span>' +
      '<span><span class="chore-name">' + esc(c.title) + '</span>' +
      (compact ? '' : '<br><span class="chore-slot">' + esc(c.slot) + '</span>') + '</span>' +
      '<span class="chore-stars mono">' + ICON.star + (c.stars || 1) + '</span></button>';
  }

  function choresCard() {
    var ch = D.chores;
    var body;
    if (!ch || !ch.people) {
      body = '<div class="empty">' + waitingCopy('Chores') + '</div>';
    } else {
      var withChores = ch.people.filter(function (p) { return p.chores && p.chores.length; });
      if (!withChores.length) {
        body = '<div class="empty">No chores today — nice one.</div>';
      } else {
        body = withChores.map(function (p) {
          return '<div class="chore-person" style="' + pstyle(p.id) + '"><div class="chore-head">' +
            '<span class="who">' + personChip(p.id, { bare: true }) + '</span>' +
            starPips(p.stars_week || 0, 6) + '</div>' +
            p.chores.map(function (c) { return choreRow(c, p.id, true); }).join('') +
            '</div>';
        }).join('');
      }
    }
    return '<section class="card a-chores"><div class="card-head"><h2 class="lbl">Chores</h2>' +
      '<span class="spacer"></span><span class="muted2" style="font-size:.75rem">This week</span></div>' +
      '<div class="scroll">' + body + '</div></section>';
  }

  /* One card for every bin_day tile — two houses, two rows, each under its
     own label (the tile’s label: "Corinda", "Graceville"). */
  function binDayCard() {
    var ts = ((D.ha && D.ha.tiles) || []).filter(function (x) { return x.type === 'bin_day'; });
    var body;
    if (!ts.length) body = '<div class="empty">' + waitingCopy('Bin day') + '</div>';
    else if (ts.length === 1) body = tileBody(ts[0]);
    else body = ts.map(function (t) {
      return '<div class="bin-house"><div class="bin-where">' + esc(t.label) + '</div>' + tileBody(t) + '</div>';
    }).join('');
    return '<section class="card a-binday"><div class="card-head"><h2 class="lbl">' +
      esc(ts.length === 1 ? ts[0].label : 'Bin Day') + '</h2></div>' + body + '</section>';
  }

  /* Copy for a panel that has finished booting but still has no data for a
     card — say what is happening, don't apologise, don't sit on "Loading…". */
  function waitingCopy(what) {
    return state.booted
      ? what + " haven't synced yet — they'll appear here as soon as they do."
      : 'Loading…';
  }

  function mealFor(date, slot) {
    var mp = D.mealplan;
    if (!mp || !mp.days) return null;
    for (var i = 0; i < mp.days.length; i++) {
      if (mp.days[i].date === date) return mp.days[i][slot] || null;
    }
    return null;
  }

  function mealLabel(m) {
    if (!m) return null;
    return m.recipe_name || m.free_text || null;
  }

  /* -------------------------------------------------------- recipe bits -- */

  function recipeById(id) {
    var list = (D.recipes && D.recipes.recipes) || [];
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i];
    return null;
  }

  /* "https://www.recipetineats.com/x/" -> "recipetineats.com" */
  function recipeHost(r) {
    var u = r && r.source_url;
    if (!u) return null;
    var m = String(u).match(/^https?:\/\/([^/?#]+)/i);
    return m ? m[1].replace(/^www\./i, '') : null;
  }

  function recipeMinutes(r) {
    var m = (r && r.meta) || {};
    if (m.total_minutes) return m.total_minutes;
    var sum = (m.prep_minutes || 0) + (m.cook_minutes || 0);
    return sum || null;
  }

  /* Meta chips: time, servings, source. Falls back to the ingredient count
     so hand-entered recipes still say something useful. */
  function recipeChips(r, opts) {
    opts = opts || {};
    var m = (r && r.meta) || {}, out = [];
    var t = recipeMinutes(r);
    if (t) out.push('<span class="mchip warm">' + t + ' min</span>');
    if (m.servings) out.push('<span class="mchip">Serves ' + esc(m.servings) + '</span>');
    if (!opts.noSource) {
      var host = recipeHost(r);
      if (host) out.push('<span class="mchip src">' + esc(host) + '</span>');
    }
    if (!out.length && !opts.quiet) {
      out.push('<span class="mchip">' +
        plural((r.ingredients || []).length, 'ingredient', 'ingredients') + '</span>');
    }
    return out.join('');
  }

  /* ------------------------------------------------------- recipe photos -- */
  /* API.md: `meta.image_cached` means the backend holds a copy of the photo
     at /api/recipes/<id>/image. Everything else — the fourteen starters and
     anything typed in by hand — gets an illustrated tile instead of a hole in
     the grid. The demo fixtures carry `meta.image_data` (a data URI) so the
     mock never reaches for the network. */

  function recipePhotoSrc(r) {
    var m = (r && r.meta) || {};
    if (m.image_data) return m.image_data;
    if (m.image_cached && r.id != null) return '/api/recipes/' + encodeURIComponent(r.id) + '/image';
    return null;
  }

  /* FNV-1a with an avalanche finish — stable across reloads, so a recipe
     keeps its illustration for good. The finish matters: raw FNV's low bits
     barely move between strings as alike as recipe names, and `% 4` on them
     put eleven of the fourteen starters on the same accent. */
  function strHash(s) {
    var h = 2166136261;
    s = String(s == null ? '' : s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= h >>> 15;
    h = Math.imul(h, 2246822507) >>> 0;
    h ^= h >>> 13;
    h = Math.imul(h, 3266489909) >>> 0;
    h ^= h >>> 16;
    return h >>> 0;
  }

  /* The illustrated stand-in: theme tokens for the ground, one family accent
     picked by name-hash for the dish. Inline (not a data URI) so the CSS
     custom properties resolve — the same markup redraws itself at night. */
  function recipePlaceholder(r) {
    var name = (r && r.name) || 'recipe';
    var h = strHash(name);
    /* colour and dish come off two independent hashes — one string's bits
       shifted are not random enough, and "three blue plates in a row" is
       exactly what makes a grid look broken rather than designed. */
    var c = 'var(--fam' + ((h % 4) + 1) + ')';
    /* the dish cycles with the id where there is one, so a fresh grid never
       lands three identical plates side by side; name-hashed otherwise */
    var dish = (r && typeof r.id === 'number' && isFinite(r.id))
      ? (Math.abs(r.id) % 4) : (strHash('dish:' + name) % 4);
    var art;
    if (dish === 0) {                                   // plate + cutlery
      art =
        '<circle cx="60" cy="46" r="26" fill="' + c + '" fill-opacity=".16" stroke="' + c + '" stroke-width="2.4"/>' +
        '<circle cx="60" cy="46" r="16" fill="none" stroke="' + c + '" stroke-width="1.4" stroke-opacity=".55"/>' +
        '<path d="M22 30v12a3 3 0 003 3h0v21M25 30v9M28 30v9M95 30c-3 0-5 4-5 8s2 6 5 6v22" ' +
        'fill="none" stroke="' + c + '" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" stroke-opacity=".7"/>';
    } else if (dish === 1) {                            // bowl + steam
      art =
        '<path d="M52 24c0-4 5-4 5-8M60.5 22c0-4 5-4 5-8M69 24c0-4 5-4 5-8" fill="none" stroke="' + c +
        '" stroke-width="2.2" stroke-linecap="round" stroke-opacity=".55"/>' +
        '<path d="M32 44h56a28 28 0 01-56 0z" fill="' + c + '" fill-opacity=".18" stroke="' + c +
        '" stroke-width="2.4" stroke-linejoin="round"/>' +
        '<path d="M27 44h66" stroke="' + c + '" stroke-width="2.6" stroke-linecap="round"/>' +
        '<path d="M45 52h30" stroke="' + c + '" stroke-width="1.6" stroke-linecap="round" stroke-opacity=".5"/>';
    } else if (dish === 2) {                            // pan + two eggs
      art =
        '<rect x="76" y="42" width="26" height="6.5" rx="3.25" fill="' + c + '" fill-opacity=".85"/>' +
        '<circle cx="52" cy="46" r="24" fill="' + c + '" fill-opacity=".16" stroke="' + c + '" stroke-width="2.4"/>' +
        '<circle cx="45" cy="41" r="7" fill="var(--card)" stroke="' + c + '" stroke-width="1.4" stroke-opacity=".5"/>' +
        '<circle cx="45" cy="41" r="2.6" fill="' + c + '" fill-opacity=".8"/>' +
        '<circle cx="58" cy="52" r="7" fill="var(--card)" stroke="' + c + '" stroke-width="1.4" stroke-opacity=".5"/>' +
        '<circle cx="58" cy="52" r="2.6" fill="' + c + '" fill-opacity=".8"/>';
    } else {                                            // pot + lid
      art =
        '<rect x="56" y="19" width="10" height="4.5" rx="2.25" fill="' + c + '" fill-opacity=".85"/>' +
        '<path d="M30 27h62" stroke="' + c + '" stroke-width="3" stroke-linecap="round"/>' +
        '<rect x="37" y="30" width="48" height="34" rx="7" fill="' + c + '" fill-opacity=".16" stroke="' + c +
        '" stroke-width="2.4"/>' +
        '<path d="M31 38h6M85 38h6" stroke="' + c + '" stroke-width="2.6" stroke-linecap="round"/>' +
        '<path d="M46 47h30M46 55h20" stroke="' + c + '" stroke-width="1.6" stroke-linecap="round" stroke-opacity=".5"/>';
    }
    return '<svg class="rp-ph" viewBox="0 0 120 90" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
      '<rect width="120" height="90" fill="var(--card-2)"/>' +
      '<circle cx="60" cy="45" r="41" fill="' + c + '" fill-opacity=".06"/>' +
      '<ellipse cx="60" cy="76" rx="34" ry="4.5" fill="' + c + '" fill-opacity=".12"/>' +
      art + '</svg>';
  }

  /* Photo over illustration: when the cached photo 404s the <img> removes
     itself and the drawn tile underneath is what you see — never a broken
     image icon on a wall panel. */
  function recipeMedia(r, cls) {
    var src = recipePhotoSrc(r);
    return '<span class="rp-media' + (cls ? ' ' + cls : '') + '">' + recipePlaceholder(r) +
      (src ? '<img src="' + esc(src) + '" alt="" onerror="this.remove()">' : '') + '</span>';
  }

  function dinnerCard() {
    var m = mealFor(state.today, 'dinner');
    var label = mealLabel(m);
    var sub = '', chips = '';
    if (m && m.recipe_id) {
      var r = recipeById(m.recipe_id);
      if (r) {
        sub = r.notes || '';
        chips = recipeChips(r);
      }
    } else if (m && m.free_text) {
      sub = 'Planned by hand';
    }
    return '<section class="card dinner-card a-dinner" data-act="meal" data-date="' + esc(state.today) +
      '" data-slot="dinner" role="button" tabindex="0">' +
      '<div class="card-head"><h2 class="lbl">Dinner tonight</h2></div>' +
      (label
        ? '<div class="dinner-name">' + esc(label) + '</div>' +
          (sub ? '<div class="dinner-sub">' + esc(sub) + '</div>' : '') +
          (chips ? '<div class="dinner-meta">' + chips + '</div>' : '')
        : '<div class="empty" style="padding:0">Nothing planned — tap to add one.</div>') +
      '</section>';
  }

  /* --------------------------------------------------------------- HA row - */

  function tileBody(t) {
    var a = t.attrs || {};
    switch (t.type) {
      case 'sensor':
        return '<div class="t-value mono">' + esc(a.value != null ? a.value : '–') +
          (a.unit ? '<span style="font-size:.6em"> ' + esc(a.unit) + '</span>' : '') + '</div>';
      case 'climate':
        /* One room configured: the tile is that room, and still opens the
           whole-house sheet. Two or more and haCard() never draws this —
           it draws the single grouped Aircon tile instead. */
        return '<div class="t-value mono">' + esc(a.current_temp != null ? a.current_temp + '°' : '–') + '</div>' +
          '<div class="t-sub">Set ' + esc(a.setpoint != null ? a.setpoint + '°' : '–') +
          ' · ' + esc(hvacLabel(a.hvac_mode || t.state || 'off')) + '</div>';
      case 'cover':
        return '<div class="t-value mono" style="font-size:1.125rem">' + esc(capitalise(t.state || 'unknown')) + '</div>';
      case 'switch':
        return '<div class="t-value mono" style="font-size:1.125rem">' + esc(capitalise(t.state || 'unknown')) + '</div>';
      case 'media': {
        var vol = typeof a.volume === 'number' ? Math.max(0, Math.min(1, a.volume)) : null;
        return '<div class="t-value mono" style="font-size:1rem">' + esc(a.playing ? 'Playing' : 'Paused') + '</div>' +
          '<div class="t-sub">' + esc(a.title || '—') + (a.artist ? ' · ' + esc(a.artist) : '') + '</div>' +
          (vol == null ? '' :
            '<div class="vol-wrap"><span class="vol-bar"><i style="width:' +
            Math.round(vol * 100) + '%"></i></span>' +
            '<span class="vol-pct">' + Math.round(vol * 100) + '%</span></div>');
      }
      case 'fan': {
        var on = a.on != null ? !!a.on : t.state === 'on';
        var fp = typeof a.percentage === 'number' ? Math.round(a.percentage) : null;
        var sub = [];
        if (a.oscillating) sub.push('<span class="t-badge">Oscillating</span>');
        if (a.preset_mode) sub.push(esc(capitalise(a.preset_mode)));
        return '<div class="t-value mono" style="font-size:1.125rem">' + (on ? 'On' : 'Off') +
          (on && fp != null ? '<span class="t-pct mono"> · ' + fp + '%</span>' : '') + '</div>' +
          '<div class="t-sub">' + (sub.length ? sub.join(' ') : '—') + '</div>';
      }
      case 'tv': {
        var tvOn = !!a.on;
        /* Also while it's off: an app tapped on a sleeping set wakes it, and
           the thirty-odd seconds that takes are the ones where the tile has
           to show something is happening. */
        var tvStarting = tvStartingSource(t);
        return '<div class="t-value mono" style="font-size:1.125rem">' +
          (tvOn ? 'On' : (tvStarting ? 'Waking' : 'Off')) + '</div>' +
          '<div class="t-sub">' +
          esc(tvStarting ? 'Starting ' + tvStarting : (tvOn ? (a.source || 'On') : 'Off')) +
          (tvOn && a.muted ? ' <span class="t-badge">Muted</span>' : '') + '</div>';
      }
      case 'solar':
        return solarTileBody(t);
      case 'presence':
        return '<div class="t-value" style="display:flex;align-items:center;gap:.5rem;font-size:1.125rem">' +
          '<span class="presence-dot" style="background:' + (a.home ? 'var(--ok)' : 'var(--hair)') + '"></span>' +
          (a.home ? 'Home' : 'Out') + '</div>';
      case 'bin_day': {
        var bins = a.bins || [];
        var label = bins.length ? bins.join(' + ') + ' bin' + (bins.length > 1 ? 's' : '') : null;
        var when = [a.day, a.approx_time ? 'approx ' + a.approx_time : null]
          .filter(Boolean).join(', ');
        return '<div class="bin-row">' +
          '<div class="bin-text">' +
          '<div class="t-value mono" style="font-size:1rem">' + esc(label || '–') + '</div>' +
          '<div class="t-sub">' + esc(when || '—') + '</div>' +
          '</div>' +
          (bins.length ? '<div class="bin-icons">' + bins.map(binIcon).join('') + '</div>' : '') +
          '</div>';
      }
      default:
        return '<div class="t-value mono" style="font-size:1.125rem">' + esc(capitalise(t.state || '–')) + '</div>';
    }
  }

  function capitalise(s) { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1); }

  function tileActions(t) {
    if (!t.allow_action) {
      /* A television is the one tile where read-only reads as broken rather
         than deliberate — the whole reason it's up there is the keys. Say
         which line of config is missing instead of drawing a dead card. */
      return t.type === 'tv'
        ? '<div class="tile-acts"><span class="t-ro">Read-only — add ' +
          '<span class="mono">allow_action: true</span> to this tile to switch ' +
          'it on and pick an app.</span></div>'
        : '';
    }
    var b = [];
    var mk = function (action, label, value, cls) {
      return '<button class="t-btn' + (cls ? ' ' + cls : '') + '" data-act="ha" data-entity="' +
        esc(t.entity) + '" data-action="' + esc(action) + '"' +
        (value != null ? ' data-value="' + esc(value) + '"' : '') +
        ' data-label="' + esc(label) + '">' + esc(label) + '</button>';
    };
    if (t.type === 'cover') { b.push(mk('open', 'Open')); b.push(mk('close', 'Close')); }
    else if (t.type === 'tv') {
      /* On/off first, always — for when the remote is under a cushion.
         Which way it reads follows the set, so there is never a guess about
         what the tap will do. Mute and the app picker only make sense once
         it's actually on. */
      var tvOn = !!(t.attrs && t.attrs.on);
      b.push(tvOn ? mk('turn_off', 'Turn off') : mk('turn_on', 'Turn on'));
      if (tvOn) {
        var tvMuted = !!(t.attrs && t.attrs.muted);
        b.push(tvMuted ? mk('unmute', 'Unmute', null, 'osc') : mk('mute', 'Mute', null, 'osc'));
      }
      /* On or off, and never gated on source_list. Gating it on the set
         being on meant that walking up to a dark panel to put something on
         took a tap, a wait and then a hunt — and gating it on the app list
         meant the one case that needed explaining (wrong entity, so no
         apps) was also the case where the button vanished without trace.
         Tapping an app on a set that's off now wakes it and starts the app;
         the sheet says so, and says what went wrong when nothing can. */
      b.push('<button class="t-btn" data-act="tv-apps-open" data-entity="' +
        esc(t.entity) + '">Apps</button>');
    }
    else if (t.type === 'switch') {
      b.push(t.state === 'on' ? mk('turn_off', 'Turn off') : mk('turn_on', 'Turn on'));
    } else if (t.type === 'climate') {
      /* With more than one Sensibo the tile drops its keys entirely and
         becomes a read-out: three sets of steppers in one row is a thicket,
         and the sheet has the room. */
      if (climateTiles().length > 1) return '';
      var sp = (t.attrs && t.attrs.setpoint) != null ? t.attrs.setpoint : 23;
      b.push(mk('set_temperature', '−', sp - 1, 'vol'));
      b.push(mk('set_temperature', '+', sp + 1, 'vol'));
    } else if (t.type === 'media') {
      b.push((t.attrs && t.attrs.playing) ? mk('pause', 'Pause') : mk('play', 'Play'));
      b.push(mk('next', 'Skip', null, 'osc'));
      var vol = t.attrs && typeof t.attrs.volume === 'number' ? t.attrs.volume : null;
      if (vol != null) {
        b.push(mk('volume_set', '−', volStep(vol, -1), 'vol'));
        b.push(mk('volume_set', '+', volStep(vol, +1), 'vol'));
      }
    } else if (t.type === 'fan') {
      var fa = t.attrs || {};
      var fon = fa.on != null ? !!fa.on : t.state === 'on';
      b.push(fon ? mk('turn_off', 'Turn off') : mk('turn_on', 'Turn on'));
      b.push(fa.oscillating
        ? mk('oscillate_off', 'Osc off', null, 'osc')
        : mk('oscillate_on', 'Osc on', null, 'osc'));
      var fp = typeof fa.percentage === 'number' ? fa.percentage : 0;
      b.push(mk('set_percentage', '−', pctStep(fp, -1), 'vol'));
      b.push(mk('set_percentage', '+', pctStep(fp, +1), 'vol'));
    }
    return b.length ? '<div class="tile-acts">' + b.join('') + '</div>' : '';
  }

  /* 10-point steps for fan speed, clamped to the 0-100 the contract allows. */
  function pctStep(v, dir) {
    return Math.max(0, Math.min(100, Math.round((Number(v) || 0) / 10) * 10 + dir * 10));
  }

  /* 0.05 steps, clamped, rounded to kill float dust (0.35000000000000003). */
  function volStep(v, dir) {
    var next = Math.max(0, Math.min(1, (Number(v) || 0) + dir * 0.05));
    return Math.round(next * 100) / 100;
  }

  /* How often a still camera frame is re-fetched, and how often the grouped
     Home-row tile steps to the next channel — they ride the same beat so the
     thumbnail and the image behind it move together. Was 10 s, which on a
     wall panel reads as a constant flicker in the corner of your eye and
     churns the tablet's disk for frames nobody asked for. A still that is up
     to half a minute old is fine for glancing at; the moment you actually
     want live pictures you tap the tile and get a real stream. */
  var CAM_REFRESH_MS = 30000;

  /* One counter, shared by everything that asks for a camera frame. The tile
     painter used to stamp Date.now() and the refresher used its own, so
     the two asked for different URLs for the same frame and the tablet cached
     both — around 8,600 disk writes a day per channel on eMMC. */
  var camStamp = 1;

  function camBust(url) {
    url = String(url || '');
    if (url.indexOf('data:') === 0) return url;      // the demo's inline frames
    /* Take our own stamp back off and leave any other query alone — a
       snapshot_url that carries a token has to survive the round trip. */
    var clean = url.replace(/([?&])t=\d+&?/, '$1').replace(/[?&]$/, '');
    return clean + (clean.indexOf('?') >= 0 ? '&' : '?') + 't=' + camStamp;
  }

  function camSrc(t) {
    var url = (t.attrs && t.attrs.snapshot_url) || ('/api/ha/camera/' + encodeURIComponent(t.entity));
    return camBust(url);
  }

  /* ------------------------------------------------- the grouped tiles ---- */
  /* The owner's ask, twice over: "group the AC's… same thing will happen with
     the Swann cameras, just need one button to open a view of all of them."
     So the HA row never grows a tile per room or per channel again — the
     climate entities collapse into one Aircon tile and the cameras into one
     Cameras tile, and each opens the panel that holds the whole set. */

  function cameraTiles() {
    return ((D.ha && D.ha.tiles) || []).filter(function (t) { return t.type === 'camera_snapshot'; });
  }

  /* A channel the DVR has stopped answering for. Nothing about the tile is
     wrong — the feed is — so it greys out and says so rather than vanishing. */
  function camOffline(t) {
    var s = String(t.state || '').toLowerCase();
    return s === 'unavailable' || s === 'offline' || s === 'unknown';
  }

  /* AIRCON — rooms-on count, the warmest room's temperature as the figure,
     and a three-row room·temp read-out underneath. Everything you would walk
     over to check, without walking over. */
  function airconTileBody(list) {
    var on = list.filter(function (t) {
      var s = String(t.state || (t.attrs && t.attrs.hvac_mode) || '').toLowerCase();
      return s && s !== 'off' && s !== 'unavailable';
    });
    var temps = list.map(function (t) { return t.attrs && t.attrs.current_temp; })
      .filter(function (v) { return typeof v === 'number' && isFinite(v); });
    var hot = temps.length ? Math.max.apply(null, temps) : null;

    var rows = list.slice(0, 3).map(function (t) {
      var s = String(t.state || (t.attrs && t.attrs.hvac_mode) || '').toLowerCase();
      var live = s && s !== 'off' && s !== 'unavailable';
      var ct = t.attrs && t.attrs.current_temp;
      return '<div class="ac-row' + (live ? ' is-on' : '') + '">' +
        '<span class="ac-dot"></span>' +
        '<span class="ac-n">' + esc(t.label) + '</span>' +
        '<span class="ac-t mono">' +
        esc(typeof ct === 'number' ? Math.round(ct * 10) / 10 + '°' : '–') + '</span></div>';
    }).join('');

    return '<div class="ac-head">' +
      '<span class="t-value mono">' + esc(hot != null ? Math.round(hot * 10) / 10 + '°' : '–') + '</span>' +
      '<span class="ac-on' + (on.length ? ' is-live' : '') + '">' +
      esc(on.length ? on.length + ' on' : 'All off') + '</span></div>' +
      '<div class="ac-rows">' + rows +
      (list.length > 3 ? '<div class="ac-more">+' + (list.length - 3) + ' more</div>' : '') +
      '</div>';
  }

  function acIsOn(t) {
    var s = String(t.state || (t.attrs && t.attrs.hvac_mode) || '').toLowerCase();
    return !!s && s !== 'off' && s !== 'unavailable';
  }

  function airconTile(list, off) {
    /* One room and it is simply that room's tile — same tap, same sheet. */
    if (list.length === 1) {
      var t = list[0];
      return '<div class="tile is-climate' + (off ? ' is-off' : '') + '"' +
        (off ? '' : ' data-act="climate-open" role="button" tabindex="0"') + '>' +
        '<div class="t-label">' + esc(t.label) + '</div>' + tileBody(t) +
        (off ? '' : tileActions(t)) + '</div>';
    }
    /* Double width, so each unit gets its own on/off key on the tile — the
       everyday "turn the kids' room on" without opening the sheet. A tap
       anywhere else on the tile still opens the full climate sheet. */
    var anyOn = list.some(acIsOn);
    return '<div class="tile is-aircon' + (list.length >= 3 ? ' is-ac3' : '') + (off ? ' is-off' : '') + '"' +
      (off ? '' : ' data-act="climate-open" role="button" tabindex="0"') + '>' +
      '<div class="t-label">Aircon<span class="t-count">' + list.length + '</span>' +
      (off || !anyOn ? '' : '<button class="ac-alloff" data-act="ac-all-off">All off</button>') + '</div>' +
      '<div class="ac-units">' + list.slice(0, 4).map(function (t) {
        var on = acIsOn(t);
        var ct = t.attrs && t.attrs.current_temp;
        var can = !off && t.allow_action;
        return '<div class="ac-unit' + (on ? ' is-on' : '') + '">' +
          '<span class="ac-un"><span class="ac-dot"></span>' + esc(t.label) + '</span>' +
          '<span class="ac-ut mono">' + esc(typeof ct === 'number' ? Math.round(ct * 10) / 10 + '°' : '–') + '</span>' +
          (can ? '<button class="ac-key' + (on ? ' is-on' : '') + '" data-act="ha" data-entity="' + esc(t.entity) +
            '" data-action="' + (on ? 'turn_off' : 'turn_on') + '" data-label="' + esc(t.label + (on ? ' off' : ' on')) +
            '" aria-pressed="' + on + '">' + (on ? 'On' : 'Off') + '</button>' : '') +
          '</div>';
      }).join('') + '</div></div>';
  }

  /* CAMERAS — one tile carrying a thumbnail that steps through the channels
     on the CAM_REFRESH_MS beat (the same one the snapshots refresh on), with
     the channel count as a badge. Tapping opens the wall of all of them. */
  function camCycleTile(list, off) {
    var i = list.length ? (state.camIdx % list.length) : 0;
    var t = list[i];
    var dead = off || camOffline(t);
    return '<div class="tile is-cams' + (off ? ' is-off' : '') + '">' +
      '<button class="cam-wrap" data-act="cams" data-entity="' + esc(t.entity) + '"' +
      ' aria-label="Cameras — ' + esc(list.length) + ' channels">' +
      (dead
        ? '<span class="cam-dead"><span>No signal</span></span>'
        : '<img data-cam="' + esc(t.entity) + '" decoding="async" src="' + esc(camSrc(t)) +
          '" alt="' + esc(t.label) + ' camera">') +
      '<span class="cam-label">' + esc(t.label) + '</span>' +
      (list.length > 1 ? '<span class="cam-count mono">' + list.length + '</span>' : '') +
      '</button></div>';
  }

  /* The cycle rides the camera refresh timer, so the thumbnail and the image
     behind it move together instead of fighting. */
  function stepCameraCycle() {
    var list = cameraTiles();
    if (list.length < 2) return;
    state.camIdx = (state.camIdx + 1) % list.length;
    var host = document.querySelector('.tile.is-cams');
    if (!host) return;
    var t = list[state.camIdx];
    var img = host.querySelector('img[data-cam]');
    /* A live thumbnail swapping to a live thumbnail is a one-line change; any
       crossing of the offline boundary redraws the tile from scratch. */
    if (img && !camOffline(t)) {
      host.querySelector('.cam-wrap').dataset.entity = t.entity;
      host.querySelector('.cam-label').textContent = t.label;
      img.dataset.cam = t.entity;
      img.src = camSrc(t);
      img.alt = t.label + ' camera';
    } else {
      host.outerHTML = camCycleTile(list, !!(D.ha && D.ha.available === false));
    }
  }

  /* THE CAMERA WALL — every configured channel at once, which is the thing
     the owner actually asked for. Labels on, cache-busted refresh on the
     CAM_REFRESH_MS beat (the shared refreshCameras() timer finds these images
     too), and any one of them opens full size and live with a way back. */
  /* Fit the whole wall on screen rather than letting auto-fit push half the
     channels below the fold — with eight cameras the point is seeing all
     eight at once. 16:10 cells, so wide-and-short beats tall-and-narrow. */
  function camGridCols(n) {
    if (n <= 1) return 1;
    if (n <= 4) return 2;
    if (n <= 6) return 3;
    return 4;
  }

  /* Blank every live stream's src before its element goes away. Removing the
     <img> alone usually aborts the request, but "usually" would leave the Pi
     running ffmpeg for channels nobody is watching — so this is explicit. */
  /* The live-stream URL, or the snapshot in demo mode — ?mock=1 has no real
     cameras behind it, so asking for a stream just 404s eight times and
     falls back anyway. Returning the demo frame directly is both quieter
     and a truthful representation of what the demo actually has. */
  function camLiveSrc(t) {
    if (MOCK) return camSrc(t);
    /* A tile that names its own stream_url is read straight off the LAN by
       the browser — see ha.py. That is the only way to get real live video
       out of an RTSP camera: proxied through HA it arrives as stills at the
       Generic Camera's frame rate, however fast the panel asks for it. */
    var direct = t.attrs && t.attrs.stream_url;
    return direct || ('/api/ha/camera/' + encodeURIComponent(t.entity) + '/stream');
  }

  function stopLiveCameras() {
    Array.prototype.forEach.call(
      document.querySelectorAll('img[data-cam-live]'), function (img) {
        img.removeAttribute('onerror');    // teardown must not trip the fallback
        img.src = '';
      });
  }

  function cameraGridHtml() {
    var list = cameraTiles();
    if (!list.length) return '<div class="empty">No cameras are configured on the panel yet.</div>';
    var off = !!(D.ha && D.ha.available === false);
    var live = list.filter(function (t) { return !off && !camOffline(t); }).length;
    return '<div class="cam-wall" id="camWall">' +
      '<button class="close-x cam-wall-close" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button>' +
      '<div class="cam-wall-head"><span class="np-label">Cameras</span>' +
      '<span class="cam-wall-n mono">' + esc(live + ' of ' + list.length + ' live') + '</span></div>' +
      /* Snapshots on every cell — decoding a stream is the expensive half
         (see camLiveSrc), and a stream in a cell this size is unreadable
         anyway, so the wall costs no streams at all. Tapping a cell opens
         that one channel full screen and live: one stream, the size you can
         actually see. Playback/recall stays in the Swann app; this is a live
         wall, not a DVR client. */
      '<div class="cam-grid" style="grid-template-columns:repeat(' +
      camGridCols(list.length) + ',minmax(0,1fr))">' + list.map(function (t) {
        var dead = off || camOffline(t);
        var live = !dead && !MOCK && state.camLive === t.entity;
        return '<button class="cam-cell' + (dead ? ' is-dead' : '') +
          (live ? ' is-live' : '') + '"' +
          (dead ? ' disabled' : ' data-act="cam" data-entity="' + esc(t.entity) + '" data-from="grid"') + '>' +
          (dead
            ? '<span class="cam-dead"><span>No signal</span></span>'
            : '<img data-cam="' + esc(t.entity) + '"' + (live ? ' data-cam-live="1"' : '') +
              ' decoding="async" src="' +
              esc(live ? '/api/ha/camera/' + encodeURIComponent(t.entity) + '/stream' : camSrc(t)) + '"' +
              (live ? ' onerror="window.__camLiveFail(this)" data-fallback="' + esc(camSrc(t)) + '"' : '') +
              ' alt="' + esc(t.label) + ' camera">') +
          '<span class="cam-label">' + esc(t.label) + '</span>' +
          (live ? '<span class="cam-live-tag">LIVE</span>' : '') +
          '</button>';
      }).join('') + '</div>' +
      (off ? '<p class="cam-wall-note">Home Assistant is offline — these are the last frames it sent.</p>' : '') +
      '</div>';
  }

  /* One tap on a wall cell opens that channel full screen and live. It used
     to take two — the first made the cell itself live, the second went full
     screen — but a live feed in a wall cell is a postage stamp on a kitchen
     panel, and nobody wants the intermediate step when the point of the tap
     is to SEE the thing.

     Going straight there also stops the full-screen view landing on a still.
     The old two-tap flow had the wall cell streaming a channel and then, on
     the second tap, tore that stream down and asked for a stream of THE SAME
     channel again a few milliseconds later. RTSP teardown is not instant, so
     that back-to-back reopen is exactly the request most likely to fail —
     and a failed live <img> trips __camLiveFail into the snapshot fallback,
     which is the "it goes big but stops being live" you see. Now the wall
     never streams, so the full-screen request is the only one in flight and
     has nothing to race. */
  function camTap(el) {
    stopLiveCameras();          // belt and braces; openSheet does this too
    state.camLive = '';
    openCamera(el.dataset.entity, el.dataset.from === 'grid');
  }

  function openCameraGrid() {
    var list = cameraTiles();
    /* One channel in the house and the wall would be a wall of one — go
       straight to the big picture, which is what the tap meant anyway. */
    if (list.length === 1 && !camOffline(list[0])) { openCamera(list[0].entity); return; }
    openSheet(cameraGridHtml(), { raw: true, centre: true });
  }

  /* ---------------------------------------------------- arrange home tiles -- */
  /* Settings -> "Arrange home tiles" puts the Home card into arrange mode:
     tile keys stop working (a tap must never switch something on by
     accident), tap one tile then another and the two swap. Done saves the
     order on the server (PUT /api/ha/order, admin PIN), so it survives a
     browser reset and is the same on every screen. Grouped tiles (aircon,
     cameras, Sonos) move as one — their key is the group's. */

  function arrangeItems(items, order) {
    if (!order || !order.length) return items;
    var pos = {};
    order.forEach(function (k, i) { pos[k] = i; });
    return items.map(function (it, i) { return { it: it, i: i }; })
      .sort(function (a, b) {
        var pa = a.it.key in pos ? pos[a.it.key] : 1e6 + a.i;
        var pb = b.it.key in pos ? pos[b.it.key] : 1e6 + b.i;
        return pa - pb;
      }).map(function (x) { return x.it; });
  }

  function arrangeBarHtml(arr) {
    return '<div class="arr-bar">' +
      '<span class="arr-hint">' + (arr.pick
        ? 'Now tap the tile to swap it with.'
        : 'Tap a tile, then tap where it should go.') + '</span>' +
      '<button class="btn ghost" data-arr="reset">Reset</button>' +
      '<button class="btn ghost" data-arr="cancel">Cancel</button>' +
      '<button class="btn primary" data-arr="done"' + (arr.saving ? ' disabled' : '') + '>' +
      (arr.saving ? 'Saving…' : 'Done') + '</button></div>';
  }

  function startArrange() {
    var row = document.querySelector('.a-ha .ha-row');
    var keys = row ? Array.prototype.map.call(row.querySelectorAll('[data-key]'),
      function (e) { return e.dataset.key; }) : [];
    state.arrange = { order: keys, pick: null, saving: false };
    closeSheet();
    if (state.view !== 'today') switchView('today'); else render();
  }

  function arrangeTap(target) {
    var arr = state.arrange;
    var b = target.closest('[data-arr]');
    if (b) {
      var what = b.dataset.arr;
      if (what === 'cancel') { state.arrange = null; render(); return; }
      if (what === 'reset') {
        act(DEL('/api/ha/order'), function () {
          state.arrange = null;
          if (D.ha) D.ha.order = [];
          toast('Back to the config.yaml order.');
          loadHa().then(renderSoon);
        });
        return;
      }
      if (what === 'done' && !arr.saving) {
        arr.saving = true; render();
        act(PUT('/api/ha/order', { order: arr.order }), function (d) {
          state.arrange = null;
          if (D.ha) D.ha.order = (d && d.order) || arr.order;
          toast('Tile order saved.');
          loadHa().then(renderSoon);
        }).then(function () {
          if (state.arrange) { state.arrange.saving = false; render(); }
        });
      }
      return;
    }
    var tile = target.closest('.ha-row [data-key]');
    if (!tile) return;
    var k = tile.dataset.key;
    if (!arr.pick) arr.pick = k;
    else if (arr.pick === k) arr.pick = null;
    else {
      var a = arr.order.indexOf(arr.pick), c = arr.order.indexOf(k);
      if (a >= 0 && c >= 0) { arr.order[a] = k; arr.order[c] = arr.pick; }
      arr.pick = null;
    }
    render();
  }

  /* arrange mode owns every tap inside the Home card: caught on the way down
     so no tile key, sheet opener or camera ever sees it */
  document.addEventListener('click', function (e) {
    if (!state.arrange) return;
    var card = e.target.closest && e.target.closest('.a-ha');
    if (!card) return;
    e.preventDefault();
    e.stopPropagation();
    arrangeTap(e.target);
  }, true);

  function haCard() {
    var ha = D.ha;
    var tiles = (ha && ha.tiles) || [];
    var off = ha && ha.available === false;
    if (!tiles.length) {
      return '<section class="card a-ha">' +
        '<div class="ha-row is-empty"><span class="lbl">Home</span>' +
        '<span class="muted2" style="font-size:.875rem;align-self:center;padding-left:1rem">' +
        (ha ? 'No tiles configured yet — add them to config.yaml.' : waitingCopy('Home tiles')) +
        '</span></div></section>';
    }
    /* Climate entities, camera channels and media players each collapse to a
       single tile, drawn where the first one of its kind sat so the row
       keeps the order config.yaml asked for. Everything else is one tile
       per entity. */
    var clims = climateTiles();
    var cams = cameraTiles();
    var meds = mediaTiles();
    var drawnClim = false, drawnCam = false, drawnMedia = false;

    var items = [];
    tiles.forEach(function (t) {
      var html = tileHtml(t);
      if (html) items.push({ key: t.key || t.entity || t.label, html: html });
    });
    /* The sports tile is the panel's own, not Home Assistant's, so it is
       unaffected by HA being down — but it can be arranged like the rest. */
    var sp = sportsTile();
    if (sp) items.push({ key: 'sports', html: sp });
    var fu = fuelTile();
    if (fu) items.push({ key: 'fuel', html: fu });
    /* straight to the black screen, no waiting out the idle timer */
    items.push({ key: 'saver', html: saverTile() });
    /* the saved order (Settings -> Arrange home tiles) — the server already
       sorts the HA tiles by it; this places the sports tile too, and in
       arrange mode the order being edited wins */
    var arr = state.arrange;
    items = arrangeItems(items, arr ? arr.order : ((ha && ha.order) || []));
    var body = items.map(function (it) {
      /* every tile carries its order key; in arrange mode the picked one is
         marked so it can be told apart from across the room */
      return it.html.replace(/^<(\w+)/, '<$1 data-key="' + esc(it.key) + '"' +
        (arr && arr.pick === it.key ? ' data-pick="1"' : ''));
    }).join('');
    /* two rows, never a sideways scroll: as many columns as it takes to fit
       every tile in two rows, the fan, the TV, the speakers and the cameras
       counting double */
    var slots = (body.match(/class="tile[ "]/g) || []).length +
      (body.match(/class="tile[^"]* is-(fan|tv|sonos|media|cams|aircon)[ "]/g) || []).length +
      (studioLook() ? (body.match(/class="tile[^"]* is-solar[ "]/g) || []).length : 0) +
      (body.match(/class="tile[^"]* is-ac3[ "]/g) || []).length;
    /* three rows once there are enough tiles to need them: wider keys
       beat a row of slivers whose buttons cut off */
    var rows = slots > 8 ? 3 : 2, cols = Math.max(1, Math.ceil(slots / rows));
    return '<section class="card a-ha' + (arr ? ' is-arranging' : '') + (rows === 3 ? ' is-tall' : '') + '">' +
      (arr ? arrangeBarHtml(arr) : '') +
      '<div class="ha-row' + (cols >= 7 ? ' is-dense' : '') +
      '" style="--ha-cols:' + cols + '">' + body +
      (off ? '<span class="ha-offline">HA offline — showing last known</span>' : '') +
      '</div></section>';

    function tileHtml(t) {
      if (t.type === 'climate') {
        if (drawnClim) return '';
        drawnClim = true;
        return airconTile(clims, off);
      }
      if (t.type === 'camera_snapshot') {
        if (drawnCam) return '';
        drawnCam = true;
        return camCycleTile(cams, off);
      }
      /* bin_day gets its own card (binDayCard) in the today grid, not a
         tile in this generic Home row. */
      if (t.type === 'bin_day') return '';
      if (t.type === 'media') {
        if (drawnMedia) return '';
        drawnMedia = true;
        return sonosTile(meds, off);
      }
      /* the solar tile is read-only everywhere — its whole tap is the
         power-flow overlay, and it carries no buttons at all */
      var sol = t.type === 'solar' && !off;
      return '<div class="tile' + (off ? ' is-off' : '') +
        (t.type === 'fan' ? ' is-fan' : '') +
        (t.type === 'tv' ? ' is-tv' : '') +
        (t.type === 'solar' ? ' is-solar' : '') + '"' +
        (sol ? ' data-act="solar-open" role="button" tabindex="0"' : '') + '>' +
        '<div class="t-label">' + esc(t.type === 'solar' && studioLook() ? 'Energy' : t.label) +
        '</div>' + tileBody(t) +
        (off ? '' : tileActions(t)) + '</div>';
    }
  }

  /* ------------------------------------------------------------- sports --- */
  /* ATP men's singles and the F1 championship — both drivers' and
     constructors'. Not a Home Assistant tile — the panel fetches these
     itself (see sports.py) — but it lives on the same shelf because that row
     is where the house's small read-outs are, and a card of its own in the
     today grid would cost a row the schedule currently uses.

     The tile shows each leader; the tables belong behind a tap, because ten
     rows of anything is unreadable at tile size. */

  function atpRows() {
    var s = D.sports && D.sports.atp;
    return (s && s.rows) || [];
  }
  function atpError() { return (D.sports && D.sports.atp && D.sports.atp.error) || null; }

  function f1DriverRows() {
    var s = D.sports && D.sports.f1 && D.sports.f1.drivers;
    return (s && s.rows) || [];
  }
  function f1DriverError() {
    var s = D.sports && D.sports.f1 && D.sports.f1.drivers;
    return (s && s.error) || null;
  }
  function f1ConsRows() {
    var s = D.sports && D.sports.f1 && D.sports.f1.constructors;
    return (s && s.rows) || [];
  }
  function f1ConsError() {
    var s = D.sports && D.sports.f1 && D.sports.f1.constructors;
    return (s && s.error) || null;
  }

  function sportsHave() {
    return !!(atpRows().length || f1DriverRows().length);
  }

  /* ---- cheapest fuel nearby (Queensland Fuel Price Reporting) ---- */
  function saverTile() {
    return '<div class="tile is-saver" data-act="saver-now" role="button" tabindex="0" aria-label="Screensaver now">' +
      '<div class="t-label">Screen</div>' +
      '<div class="sv-tile-ic">' + svg('<path d="M20 14.5A8.5 8.5 0 019.5 4a8.5 8.5 0 1010.5 10.5z"/>') + '</div>' +
      '<div class="t-sub">Screensaver</div></div>';
  }

  /* The tile: the screensaver now (dimmed in the sleep hours, like the
     wall would have gone to by itself). */
  function saverNow() {
    closeSheet();
    svStart();
  }

  function fuelTile() {
    var f = D.fuel;
    if (!f || !f.available || !(f.cheapest || []).length) return '';
    var c = f.cheapest[0];
    return '<div class="tile is-fuel" data-act="fuel-open" role="button" tabindex="0">' +
      '<div class="t-label">Fuel · ' + esc(f.fuel) + '</div>' +
      '<div class="t-value mono">' + esc(c.price.toFixed(1)) + '<span class="fu-unit">¢</span></div>' +
      '<div class="t-sub">' + esc(c.name) + ' · ' + esc(c.km) + ' km</div></div>';
  }

  function openFuel() {
    var f = D.fuel;
    if (!f || !f.available) return;
    var rows = (f.cheapest || []).map(function (c, i) {
      var addr = c.address + (c.postcode ? ' ' + c.postcode : '') + ' QLD';
      return '<div class="fu-row' + (i === 0 ? ' is-best' : '') + '">' +
        '<span class="fu-price mono">' + esc(c.price.toFixed(1)) + '</span>' +
        '<span class="fu-site"><b>' + esc(c.name) + '</b>' +
        '<span class="muted2">' + esc(c.address) + ' · ' + esc(c.km) + ' km</span></span>' +
        (mapKeyKnown() ? '<button class="btn sm" data-act="fuel-go" data-addr="' + esc(addr) + '">Directions</button>' : '') +
        '</div>';
    }).join('');
    openSheet('<p class="muted" style="margin-top:0">' + esc(f.fuel) + ', cents a litre, within ' +
      esc(f.radius_km) + ' km of home' + (f.average != null ? ' — the average nearby is ' + esc(f.average.toFixed(1)) + '¢' : '') +
      '. Servos report within 30 minutes of a change.</p>' +
      '<div class="fu-list">' + (rows || '<p class="muted">No servos found nearby.</p>') + '</div>' +
      '<p class="muted2" style="font-size:.8125rem">Source: Queensland Fuel Price Reporting · updated ' +
      esc(fmtIsoLocal(f.at)) + '</p>', { title: 'Cheapest fuel nearby', wide: true });
  }

  /* ---- rain radar ----
     Never parked on the screensaver for hours (burn-in, and drizzle isn't
     news):
       - a severe BOM warning covering the house puts it up unasked, 15 min
         on / 15 min off for as long as the warning stands;
       - rain about (within ~25 km on radar, raining now, or likely in the
         next two hours) only offers it: a chip on the screensaver — tap it
         and the radar fills the frame for a minute;
       - the rail's Radar key and the weather sheet open it any time. */
  var RADAR = { timer: null, idx: 0, severeSince: 0, bigUntil: 0 };
  var RADAR_ON_MS = 15 * 60000;

  function radarHave() { var r = D.radar; return !!(r && (r.frames || []).length); }

  function radarSevere() {
    return (D.alerts || []).some(function (w) { return w.severity === 'major'; });
  }

  /* 15 minutes up, 15 minutes down, counted from when the warning appeared */
  function radarAutoOn() {
    if (!radarSevere()) { RADAR.severeSince = 0; return false; }
    if (!RADAR.severeSince) RADAR.severeSince = Date.now();
    return Math.floor((Date.now() - RADAR.severeSince) / RADAR_ON_MS) % 2 === 0;
  }

  function radarHtml(r) {
    var layer = function (url) { return '<img src="' + esc(url) + '" alt="">'; };
    var L = r.layers || [];
    return '<div class="rd-box" data-key="' + esc(r.frames.map(function (f) { return f.name; }).join(',')) + '">' +
      L.filter(function (u) { return /background|topography/.test(u); }).map(layer).join('') +
      r.frames.map(function (f, i) {
        return '<img class="rd-f" src="' + esc(f.url) + '" alt=""' + (i === r.frames.length - 1 ? '' : ' hidden') + '>';
      }).join('') +
      L.filter(function (u) { return /locations|range/.test(u); }).map(layer).join('') +
      (r.home ? '<span class="rd-home" style="left:' + (r.home.x * 100).toFixed(2) + '%;top:' +
        (r.home.y * 100).toFixed(2) + '%"></span>' : '') +
      '</div><div class="rd-cap"><span>Rain radar · ' + esc(r.radar) + '</span><span class="rd-t mono"></span></div>';
  }

  /* fill a host with the loop, unless it already holds these frames */
  function radarInto(host) {
    var r = D.radar;
    if (!host || !radarHave()) return;
    var key = r.frames.map(function (f) { return f.name; }).join(',');
    var box = host.querySelector('.rd-box');
    if (!box || box.dataset.key !== key) host.innerHTML = radarHtml(r);
    if (!RADAR.timer) RADAR.timer = setTimeout(stepRadar, 600);
  }

  function paintRadar() {
    var host = byId('svRadar'), chip = byId('svRainChip');
    var rb = byId('btnRadar');
    if (rb) rb.hidden = !radarHave();
    if (!host || !chip) return;
    var r = D.radar || {};
    var saverOn = !!(SV && SV.on);
    var big = saverOn && Date.now() < RADAR.bigUntil;
    var severe = radarSevere();
    var auto = saverOn && radarHave() && radarAutoOn();
    var show = saverOn && radarHave() && (big || auto);
    host.classList.toggle('is-big', big);
    if (show) { radarInto(host); host.hidden = false; }
    else host.hidden = true;
    var offer = saverOn && radarHave() && !show && (r.rain_about || severe);
    chip.hidden = !offer;
    if (offer) {
      chip.className = 'sv-rainchip' + (severe ? ' is-severe' : '');
      chip.textContent = severe ? 'Storm warning — tap for radar' : 'Rain nearby — tap for radar';
    }
  }

  /* one beat for every loop on screen: the screensaver's, and the sheet's */
  function stepRadar() {
    RADAR.timer = null;
    var r = D.radar;
    var boxes = Array.prototype.filter.call(document.querySelectorAll('.rd-box'), function (b) {
      return b.offsetParent !== null;
    });
    if (!r || !radarHave() || !boxes.length) return;
    var n = r.frames.length;
    RADAR.idx = (RADAR.idx + 1) % n;
    boxes.forEach(function (box) {
      Array.prototype.forEach.call(box.querySelectorAll('.rd-f'), function (im, i) { im.hidden = i !== RADAR.idx; });
      var t = box.parentNode.querySelector('.rd-t');
      if (t) t.textContent = fmtIsoLocal(r.frames[RADAR.idx].at).replace(/^\w+ /, '');
    });
    /* a beat on each frame, and a longer hold on the newest */
    RADAR.timer = setTimeout(stepRadar, RADAR.idx === n - 1 ? 2000 : 550);
  }

  function openRadarSheet() {
    if (!radarHave()) { toast('No radar pictures yet — they load every 10 minutes.'); return; }
    openSheet('<div class="rd-sheet" id="rdSheet"></div>', { title: 'Rain radar', wide: true, focus: false });
    radarInto(byId('rdSheet'));
  }

  function sportsTile() {
    if (!sportsHave()) return '';
    var leaders = [atpRows()[0], f1DriverRows()[0]].filter(Boolean);
    var lines = leaders.map(function (top) {
      return '<div class="sp-line">' +
        '<span class="sp-who">' + (top.flag ? '<span class="sp-flag">' + esc(top.flag) + '</span>' : '') +
        esc(top.name) + '</span>' +
        '<span class="sp-pts mono">' + esc(top.points == null ? '—' : top.points) + '</span></div>';
    }).join('');
    return '<div class="tile is-sports" data-act="sports-open" role="button" tabindex="0">' +
      '<div class="t-label">Sports</div>' + lines + '</div>';
  }

  /* +n rose, -n fell, 0 held, null not known yet (a cold start, before there
     is anything to compare against). */
  function moveHtml(move) {
    if (move == null) return '<span class="sp-move"></span>';
    if (move === 0) return '<span class="sp-move is-hold">–</span>';
    var up = move > 0;
    return '<span class="sp-move ' + (up ? 'is-up' : 'is-down') + '">' +
      (up ? '▲' : '▼') + Math.abs(move) + '</span>';
  }

  /* One position/flag/name/movement/points table — ATP, WDC and CWC all use
     this, since a constructor is just a row with no code and no team of its
     own to show. */
  function sportsRowsHtml(rows) {
    return '<div class="sp-table">' + rows.map(function (r) {
      return '<div class="sp-row">' +
        '<span class="sp-pos mono">' + esc(r.pos) + '</span>' +
        '<span class="sp-flag">' + esc(r.flag || '') + '</span>' +
        '<span class="sp-name">' + esc(r.name) +
        (r.team ? '<span class="sp-team">' + esc(r.team) + '</span>' : '') + '</span>' +
        moveHtml(r.move) +
        '<span class="sp-pts mono">' + esc(r.points == null ? '—' : r.points) + '</span>' +
        '</div>';
    }).join('') + '</div>';
  }

  function sportsEmptyHtml(err) {
    return '<p class="np-none muted2">' +
      esc(err ? 'Couldn’t reach the standings — ' + err : 'No standings yet.') + '</p>';
  }

  function sportsSectionHead(icon, label, err) {
    return '<div class="np-sec sp-sec-head"><span class="sp-sec-ic">' + icon + '</span>' +
      esc(label) + (err ? ' <span class="sp-stale">· last known</span>' : '') + '</div>';
  }

  /* "Rankings of 17 Nov · checked 2:10 pm", or why it couldn't update and
     since when — so a quiet table reads as quiet, not as broken */
  function atpWhenHtml() {
    var s = (D.sports && D.sports.atp) || {}, bits = [];
    if (s.as_of) bits.push('Rankings of ' + new Date(s.as_of + 'T12:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }));
    if (s.error) bits.push('not updated since ' + (s.updated_at ? relTime(s.updated_at) : 'it started') + ' — ' + s.error.replace(/^atp: /, ''));
    else if (s.checked_at) bits.push('checked ' + relTime(s.checked_at));
    return bits.length ? '<p class="sp-when muted2' + (s.error ? ' is-err' : '') + '">' + esc(bits.join(' · ')) + '</p>' : '';
  }

  function atpBlockHtml() {
    var rows = atpRows(), err = atpError();
    return '<div class="sp-block">' + sportsSectionHead(ICON.tennis, 'ATP Rankings', err) + atpWhenHtml() +
      (rows.length ? sportsRowsHtml(rows) : sportsEmptyHtml(err)) + '</div>';
  }

  function f1ColHtml(heading, rows, err) {
    return '<div class="sp-col"><div class="sp-col-h">' + esc(heading) +
      (err ? ' <span class="sp-stale">· last known</span>' : '') + '</div>' +
      (rows.length ? sportsRowsHtml(rows) : sportsEmptyHtml(err)) + '</div>';
  }

  function f1BlockHtml() {
    return '<div class="sp-block">' + sportsSectionHead(ICON.chequered, 'Formula 1', null) +
      '<div class="sp-f1-cols">' +
      f1ColHtml('Drivers (WDC)', f1DriverRows(), f1DriverError()) +
      f1ColHtml('Constructors (CWC)', f1ConsRows(), f1ConsError()) +
      '</div></div>';
  }

  function sportsSheetHtml() {
    return '<button class="close-x np-close" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button>' +
      '<div class="np-label sp-head">Standings</div>' +
      '<div class="sp-blocks">' + atpBlockHtml() + f1BlockHtml() + '</div>' +
      '<p class="sp-note muted2">Movement is since the table last changed — ' +
      'ATP publishes on Mondays (frozen from the Finals in November to the first January events), F1 after each race.</p>';
  }

  function openSportsSheet() {
    openSheet('<div class="sp-sheet" id="sportsCard" role="dialog" aria-modal="true" ' +
      'aria-label="Standings">' + sportsSheetHtml() + '</div>', { raw: true, centre: true });
    state.sports = true;
  }

  function updateSportsSheet() {
    if (!state.sports) return;
    var host = byId('sportsCard');
    if (!host) { state.sports = false; return; }
    host.innerHTML = sportsSheetHtml();
  }

  /* ------------------------------------------------------- now playing ---- */
  /* The media tile blown up to arm's length: title, artist, one big transport
     key and a volume bar you can hit from across the kitchen. HA may start
     sending `entity_picture` later — until then the art well draws a vinyl
     disc in the family's own four colours rather than pulling an image. */

  function mediaTiles() {
    return ((D.ha && D.ha.tiles) || []).filter(function (t) { return t.type === 'media'; });
  }

  /* Which speaker's title/artist the grouped Home tile leads with is normally
     automatic (whoever's actually playing) — but "Sonos" and "Roam" are both
     often idle at once, and which one then wins by list order isn't the one
     you actually want to glance at. Pin sticks until swapped again, and
     persists like the skin/theme choice: it's this physical panel's
     preference, not the household's shared config. */
  /* Playlists start shuffled, on a random track, unless someone turns it
     off — on by default, because a favourite always opening on track 1 of
     the same order is exactly the "it's always the same stuff" complaint.
     Remembered per panel, like the pin. */
  function sonosShuffle() {
    try { return localStorage.getItem(SONOS_SHUFFLE_KEY) !== '0'; }
    catch (e) { return true; }
  }

  function setSonosShuffle(on) {
    try { localStorage.setItem(SONOS_SHUFFLE_KEY, on ? '1' : '0'); } catch (e) { /* nothing to do */ }
  }

  function isRadioSource(name) {
    return /\b(fm|am|radio|abc|triple|double j|classic|news|jazz|kids listen)\b/i.test(String(name || ''));
  }

  /* "Surprise me": a random favourite playlist (any favourite if none look
     like playlists), never the one already on, started shuffled. */
  function surprisePick(t) {
    var a = t.attrs || {};
    var all = (a.source_list || []).filter(function (x) { return x; });
    var lists = all.filter(function (x) { return !isRadioSource(x); });
    var pool = (lists.length ? lists : all).filter(function (x) { return x !== a.source; });
    if (!pool.length) pool = lists.length ? lists : all;
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
  }

  /* ---- Music Assistant: Discover + the library-wide Surprise me ----
     The Sonos favourites never change, so the Discover row deals a fresh
     handful from the whole Spotify / YouTube Music library (via the Music
     Assistant add-on) every time the sheet opens, and on the refresh key.
     No Music Assistant -> {available:false} and none of this draws. */
  function musicOn() { return !!(state.music && state.music.available); }

  /* Where "Play something" plays from: each streaming account connected in
     Music Assistant (two Spotify logins are two buttons, named by the
     music_source_names option), or the Sonos favourites. Remembered per
     panel; anything not on offer any more falls back to the favourites. */
  var MUSIC_SRC_KEY = 'panel-music-src';

  function storedMusicSrc() {
    try { return localStorage.getItem(MUSIC_SRC_KEY) || 'favs'; } catch (e) { return 'favs'; }
  }

  function setMusicSrc(v) {
    try { localStorage.setItem(MUSIC_SRC_KEY, v); } catch (e) { /* nothing to do */ }
  }

  function musicSources() { return (state.music && state.music.sources) || []; }

  function curSrc() {
    if (!musicOn()) return 'favs';
    var v = storedMusicSrc();
    return musicSources().some(function (x) { return x.id === v; }) ? v : 'favs';
  }

  /* which service the chosen tab is (spotify / ytmusic), for items that
     don't say so themselves */
  function curSrcDomain() {
    var v = curSrc();
    var hit = musicSources().filter(function (x) { return x.id === v; })[0];
    return hit ? hit.domain : '';
  }

  function curSrcLabel() {
    var v = curSrc();
    var hit = musicSources().filter(function (x) { return x.id === v; })[0];
    return hit ? hit.label : 'Sonos favourites';
  }

  function musicTabsHtml() {
    if (!musicOn()) return '';
    var cur = curSrc();
    var opts = musicSources().map(function (x) { return [x.id, x.label, x.domain]; })
      .concat([['favs', 'Sonos favourites', 'favs']]);
    return '<div class="mu-src" role="group" aria-label="Play from">' + opts.map(function (o) {
      var on = o[0] === cur;
      return '<button class="sn-wbtn mu-src-b is-' + esc(o[2]) + (on ? ' is-on' : '') +
        '" data-act="music-src" data-src="' + esc(o[0]) + '" aria-pressed="' + on + '">' +
        (o[2] === 'favs' ? ICON.star : ICON.playlist) + '<span>' + esc(o[1]) + '</span></button>';
    }).join('') + '</div>';
  }

  /* The tabs, then whatever the picked one offers: fresh picks from an
     account, or the favourites list with its search and shuffle switch. */
  function playChoiceHtml(t) {
    if (curSrc() === 'favs') return musicTabsHtml() + sourceRows(t);
    if (!musicOn() || !t || !t.allow_action) return musicTabsHtml();
    return '<div class="mu-bar">' + musicTabsHtml() + discoverToolsHtml(t) + '</div>' +
      '<div class="mu-discover"><div class="mu-body" data-entity="' + esc(t.entity) + '">' +
      musicBodyHtml(t.entity) + '</div></div>';
  }

  function loadMusic() {
    if (state.music && state.music.loading) return;
    var prev = state.music || {};
    state.music = { available: !!prev.available, sources: prev.sources || [],
                    items: prev.items || [], loading: true, q: prev.q || '', results: prev.results || null };
    refreshMusicViews();
    var src = storedMusicSrc();
    GET('/api/ha/music?source=' + encodeURIComponent(src), MUSIC_MS).then(function (d) {
      var was = state.music || {};
      state.music = { available: !!(d && d.available), sources: (d && d.sources) || [],
                      items: (d && d.items) || [], loading: false, q: was.q || '', results: was.results || null };
      refreshMusicViews();
    }, function () {
      state.music = { available: false, sources: [], items: [], loading: false };
      refreshMusicViews();
    });
  }

  function refreshMusicViews() { updateNowPlaying(); updateSonosSheet(); }

  var MUSIC_KIND_ICON = { artist: 'mic', playlist: 'playlist', album: 'radio', track: 'play' };

  /* One cover tile: artwork (through the panel's own /api/ha/music/art),
     falling back to the kind's icon; artists get a round picture, like the
     streaming apps. */
  function musicTileHtml(it, entity) {
    var art = it.image
      ? '<img src="' + esc(it.image) + '" alt="" loading="lazy" onerror="this.parentNode.classList.add(\'no-art\');this.remove()">'
      : '';
    return '<button class="mu-tile is-' + esc(it.media_type) + (art ? '' : ' no-art') + '" data-act="music-play" data-entity="' +
      esc(entity) + '" data-uri="' + esc(it.uri) + '" data-type="' + esc(it.media_type) +
      '" data-name="' + esc(it.name) + '"' + (it.spotify ? ' data-sp="' + esc(it.spotify) + '"' : '') +
      ' data-src="' + esc(it.account || it.source || curSrcDomain()) + '"' +
      (it.media_type === 'album' || it.media_type === 'track' ? ' data-artist="' + esc(it.sub || '') + '"' : '') + '>' +
      '<span class="mu-art">' + art + '<span class="mu-ic">' +
      (ICON[MUSIC_KIND_ICON[it.media_type]] || ICON.playlist) + '</span></span>' +
      '<span class="mu-n">' + esc(it.name) + '</span>' +
      '<span class="mu-s">' + esc(it.sub || '') + '</span>' +
      '</button>';
  }

  function shelfHtml(title, items, entity) {
    if (!items || !items.length) return '';
    return (title ? '<div class="mu-shelf-h">' + esc(title) + '</div>' : '') +
      '<div class="mu-shelf">' + items.map(function (it) { return musicTileHtml(it, entity); }).join('') + '</div>';
  }

  /* What sits under the search box: search results while there's a query,
     otherwise the fresh Discover picks. Its own function so a search can
     repaint just this box without touching the input being typed in. */
  function musicBodyHtml(entity) {
    var m = state.music || {};
    if (m.q && m.q.trim().length >= 2) {
      if (m.searching && !m.results) return '<p class="muted2 mu-empty">Searching ' + esc(curSrcLabel()) + '…</p>';
      var r = m.results || {};
      if (r.error) return '<p class="mu-empty trip-err">' + esc(r.error) + '</p>';
      var out = shelfHtml('Artists', r.artists, entity) + shelfHtml('Playlists', r.playlists, entity) +
        shelfHtml('Albums', r.albums, entity) + shelfHtml('Songs', r.tracks, entity);
      return out || '<p class="muted2 mu-empty">Nothing on ' + esc(curSrcLabel()) + ' matches “' + esc(m.q) + '”.</p>';
    }
    if (m.items && m.items.length) {
      return '<div class="' + (m.loading ? 'is-loading' : '') + '">' + shelfHtml('', m.items, entity) + '</div>';
    }
    return '<p class="muted2 mu-empty">' + (m.loading ? 'Finding something new…'
      : 'Nothing from ' + esc(curSrcLabel()) + ' in the Music Assistant library yet.') + '</p>';
  }

  function discoverToolsHtml(t) {
    var m = state.music;
    var q = m.q || '';
    return '<div class="np-src-tools mu-tools">' +
      '<button class="sn-wbtn np-surprise" data-act="sonos-surprise" data-entity="' + esc(t.entity) +
      '" data-label="Surprise me">' + ICON.playlist + '<span>Surprise me</span></button>' +
      '<div class="np-src-search mu-search">' +
      '<span class="np-src-search-ic">' + ICON.search + '</span>' +
      '<input class="inp mu-search-in" type="text" inputmode="search" autocomplete="off" enterkeyhint="search" ' +
      'placeholder="Search ' + esc(curSrcLabel()) + '" aria-label="Search ' + esc(curSrcLabel()) + '" value="' + esc(q) + '">' +
      '<button class="np-src-search-x" data-act="music-search-clear" aria-label="Clear search"' +
      (q ? '' : ' hidden') + '>' + ICON.close + '</button></div>' +
      '<button class="mu-refresh" data-act="music-refresh" aria-label="Deal new picks"' +
      (m.loading ? ' disabled' : '') + '>' + ICON.swap + '</button></div>';
  }

  function paintMusicBody() {
    Array.prototype.forEach.call(document.querySelectorAll('.mu-body'), function (b) {
      b.innerHTML = musicBodyHtml(b.dataset.entity);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.mu-search .np-src-search-x'), function (x) {
      x.hidden = !(state.music && state.music.q);
    });
  }

  var musicSearchTimer = null, musicSearchSeq = 0;

  function musicSearch(q) {
    if (!state.music) return;
    state.music.q = q;
    clearTimeout(musicSearchTimer);
    if (q.trim().length < 2) { state.music.results = null; state.music.searching = false; paintMusicBody(); return; }
    musicSearchTimer = setTimeout(function () {
      var seq = ++musicSearchSeq;
      state.music.searching = true;
      state.music.results = null;
      paintMusicBody();
      GET('/api/ha/music/search?source=' + encodeURIComponent(curSrc()) + '&q=' + encodeURIComponent(q.trim()), MUSIC_MS)
        .then(function (d) {
          if (seq !== musicSearchSeq || !state.music) return;
          state.music.searching = false;
          state.music.results = d || {};
          paintMusicBody();
        }, function (err) {
          if (seq !== musicSearchSeq || !state.music) return;
          state.music.searching = false;
          state.music.results = { error: (err && err.message) || 'Search didn’t work.' };
          paintMusicBody();
        });
    }, 450);
  }

  function musicPlay(el) {
    if (el.disabled) return;
    el.disabled = true;
    el.classList.add('is-busy');
    act(POST('/api/ha/music/play', { entity: el.dataset.entity, uri: el.dataset.uri,
                                     media_type: el.dataset.type, name: el.dataset.name,
                                     spotify: el.dataset.sp || null, source: el.dataset.src || null,
                                     artist: el.dataset.artist || null }, MUSIC_MS), function () {
      toast('Starting ' + el.dataset.name + '…');
      markMusicStarting(el.dataset.entity, el.dataset.name);
      reloadHaAfterTap();
    }).then(function () { el.disabled = false; el.classList.remove('is-busy'); });
  }

  function musicSurprise(el) {
    if (el.disabled) return;
    el.disabled = true;
    act(POST('/api/ha/music/surprise', { entity: el.dataset.entity, source: curSrc() }, MUSIC_MS), function (d) {
      var p = d && d.pick;
      if (p) {
        toast('Surprise: ' + p.name + (p.media_type === 'artist' ? ' radio' : '') +
          ' (' + curSrcLabel() + ').', 4500);
        markMusicStarting(el.dataset.entity, p.name);
      }
      reloadHaAfterTap();
    }).then(function () { el.disabled = false; });
  }

  function sourceToolsHtml(t) {
    if (!(t.attrs && (t.attrs.source_list || []).length)) return '';
    var on = sonosShuffle();
    return '<div class="np-src-tools">' +
      '<button class="sn-wbtn np-surprise" data-act="sonos-surprise" data-entity="' + esc(t.entity) +
      '" data-label="Surprise me">' + ICON.playlist + '<span>Surprise me</span></button>' +
      '<button class="sn-wbtn np-shuf' + (on ? ' is-on' : '') + '" data-act="sonos-shuffle" aria-pressed="' + on + '">' +
      'Shuffle playlists: ' + (on ? 'on' : 'off') + '</button>' +
      '</div>';
  }

  function readSonosPin() {
    try { return localStorage.getItem(SONOS_PIN_KEY) || null; }
    catch (e) { return null; }               // private mode / storage disabled
  }

  function setSonosPin(entity) {
    state.sonosPin = entity;
    try { localStorage.setItem(SONOS_PIN_KEY, entity); } catch (e) { /* nothing to do */ }
  }

  /* SONOS — one speaker and the Home card tile IS that speaker, same as
     before. Two or more and it collapses into a single "Sonos" tile, same
     pattern as the aircon and camera groups: a count badge and whichever
     speaker is actually playing (or pinned), tapping opens every speaker at
     once. The swap button cycles the pin to the next configured speaker. */
  function sonosTile(list, off) {
    if (list.length <= 1) {
      var only = list[0];
      if (!only) return '';
      return '<div class="tile' + (off ? ' is-off' : '') + ' is-media"' +
        (off ? '' : ' data-act="media-open" data-entity="' + esc(only.entity) + '" role="button" tabindex="0"') + '>' +
        '<div class="t-label">' + esc(only.label) + '</div>' + tileBody(only) +
        (off ? '' : tileActions(only)) + '</div>';
    }
    var playing = list.filter(function (t) { return t.attrs && t.attrs.playing; });
    /* two rooms playing one song together is one thing playing, not two */
    var playingGroups = sonosGroups(list).filter(function (g) {
      return g.some(function (t) { return t.attrs && t.attrs.playing; });
    }).length;
    var pinned = list.filter(function (t) { return t.entity === state.sonosPin; })[0];
    var primary = pinned || playing[0] ||
      list.filter(function (t) { return t.attrs && t.attrs.title; })[0] || list[0];
    var a = primary.attrs || {};
    var next = list[(list.indexOf(primary) + 1) % list.length];
    return '<div class="tile is-sonos' + (off ? ' is-off' : '') + '"' +
      (off ? '' : ' data-act="sonos-open" role="button" tabindex="0"') + '>' +
      '<div class="t-label">Sonos<span class="t-count">' + list.length + '</span>' +
      /* Pause every room without opening the sheet — "turn it all off,
         we're heading out" is one tap from the Home screen. */
      (off || !playingGroups ? '' : '<button class="t-swap t-pause" data-act="sonos-pause-all"' +
        ' aria-label="Pause every room">' + ICON.pause + '</button>') +
      (off ? '' : '<button class="t-swap" data-act="sonos-swap" data-entity="' + esc(next.entity) +
        '" aria-label="Show ' + esc(next.label) + ' instead">' + ICON.swap + '</button>') +
      '</div>' +
      '<div class="t-value sn-tsong">' + esc(a.title || 'Nothing playing') + '</div>' +
      '<div class="t-sub">' + esc(playingGroups > 1 ? playingGroups + ' playing' : (playing.length ? 'Playing' : 'Paused')) +
      ' · ' + esc(groupName(sonosGroupOf(primary, list))) + (a.artist ? ' · ' + esc(a.artist) : '') + '</div>' +
      (off ? '' : sonosTileKeys(primary, list)) +
      '</div>';
  }

  /* Play/pause and skip for the speaker the tile is showing (its whole
     group), same idea as the aircon keys: the everyday tap without opening
     the sheet. Anywhere else on the tile still opens every speaker. */
  function sonosTileKeys(primary, list) {
    var g = sonosGroupOf(primary, list), lead = g[0];
    if (!g.every(function (t) { return t.allow_action; })) return '';
    var a = lead.attrs || {}, on = !!a.playing;
    var key = function (action, label, inner, cls) {
      return '<button class="sn-key' + (cls ? ' ' + cls : '') + '" data-act="ha" data-entity="' + esc(lead.entity) +
        '" data-action="' + action + '" data-label="' + esc(label) + '" aria-label="' + esc(label) + '">' + inner + '</button>';
    };
    return '<div class="sn-keys">' +
      key(on ? 'pause' : 'play', on ? 'Pause' : 'Play', (on ? ICON.pause : ICON.play) + '<span>' + (on ? 'Pause' : 'Play') + '</span>', on ? 'is-on' : '') +
      (a.title ? key('next', 'Next track', ICON.next + '<span>Skip</span>') : '') +
      '</div>';
  }

  /* Every speaker, stacked: art, transport, volume and its own favourites —
     the same controls the single-speaker overlay has, once per speaker. */
  /* Which speaker a favourite starts on. Defaults to whatever is already
     playing, since "put this on instead" is the common intent; falls back to
     the first configured speaker. */
  function sonosTarget(list) {
    var chosen = list.filter(function (t) { return t.entity === state.sonosTarget; })[0];
    if (chosen) return chosen;
    return list.filter(function (t) { return (t.attrs || {}).playing; })[0] || list[0];
  }

  /* ONE favourites list for the household, not one per speaker. They come
     from the same My Sonos and were identical on every card — eight
     identical stations repeated per speaker is noise, and it pushed the
     actual controls off the screen. The target picker above it says which
     speaker a tap will start on. */
  function sonosFavouritesHtml(list) {
    var target = sonosTarget(list);
    if (!target) return '';
    /* A room in a group plays whatever its group plays, so a favourite goes
       to the group's coordinator and the heading names the whole group. */
    var group = sonosGroupOf(target, list);
    /* Room pills and the grouping keys share one row, directly under the
       "Play something on X" heading. Grouping used to be a button at the foot
       of each speaker card, where the card list's own scroll hid it — the one
       control you go looking for was the one you had to find first. Then it
       was one key to a second sheet with a switch per room; "put it on
       everywhere" and "just in here" are the two things actually wanted, so
       they are one tap each, and Pick rooms is the second sheet for the rest. */
    var row = list.length < 2 ? '' :
      '<div class="sn-target-row">' +
      '<div class="np-sec sn-row-h">Play on</div>' +
      '<div class="sn-target">' + list.map(function (t) {
        return '<button class="sn-tgt' + (t.entity === target.entity ? ' is-on' :
          (group.indexOf(t) !== -1 ? ' is-with' : '')) +
          '" data-act="sonos-target" data-entity="' + esc(t.entity) + '">' +
          esc(t.label) + '</button>';
      }).join('') + '</div>' +
      sonosWhereHtml(list) +
      '</div>';
    return '<div class="np-sources sn-favs">' +
      (row || '<div class="np-sec">Play something</div>') + playChoiceHtml(group[0]) + '</div>';
  }

  function sonosSheetHtml() {
    var list = mediaTiles();
    if (!list.length) return '<div class="empty">No speakers are configured on the panel yet.</div>';
    return '<button class="close-x np-close" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button>' +
      '<div class="sn-head">' +
      '<div class="np-label">Sonos · ' + list.length + ' speaker' + (list.length === 1 ? '' : 's') + '</div>' +
      '<span class="spacer"></span>' +
      (D.ha && D.ha.sonos && D.ha.sonos.announce ?
        '<button class="btn ghost sn-hbtn" data-act="announce-open">' + ICON.mic + '<span>Announce</span></button>' : '') +
      (sonosPlayingGroups(list).length ?
        '<button class="btn ghost sn-hbtn" data-act="sonos-pause-all">' + ICON.pause + '<span>Pause all</span></button>' : '') +
      /* Everything the panel deliberately doesn't do — grouping, alarms,
         search, EQ — lives in the Sonos app. The intent URL opens it
         directly on Android and falls back to the Play Store listing if it
         isn't installed. */
      '<a class="btn ghost sn-app" href="intent://#Intent;package=com.sonos.acr2;' +
      'S.browser_fallback_url=https%3A%2F%2Fplay.google.com%2Fstore%2Fapps%2Fdetails%3Fid%3Dcom.sonos.acr2;end">' +
      'Open Sonos app</a>' +
      '</div>' +
      /* Now playing and volume first, what to play underneath. */
      '<div class="sn-list">' + sonosGroups(list).map(function (g) {
        return g.length > 1 ? sonosGroupCard(g, list) : sonosSpeakerCard(g[0], list);
      }).join('') + '</div>' +
      sonosFavouritesHtml(list);
  }

  /* The speakers as Sonos has them grouped: one list per group, the group's
     coordinator first (HA lists it first in group_members), a speaker on its
     own as a group of one. Otherwise panel order, so cards don't reshuffle
     as things start and stop. */
  function sonosGroups(list) {
    var seen = {};
    var out = [];
    list.forEach(function (t) {
      if (seen[t.entity]) return;
      var order = (t.attrs || {}).group_members || [];
      var rank = function (x) { var i = order.indexOf(x.entity); return i === -1 ? 999 : i; };
      var g = [t].concat(groupedWith(t, list)).filter(function (x) { return !seen[x.entity]; });
      g.sort(function (x, y) { return rank(x) - rank(y); });
      g.forEach(function (x) { seen[x.entity] = true; });
      out.push(g);
    });
    return out;
  }

  /* The group a speaker is in, coordinator first — itself alone if none. */
  function sonosGroupOf(t, list) {
    return sonosGroups(list).filter(function (g) { return g.indexOf(t) !== -1; })[0] || [t];
  }

  function groupName(g) {
    return g.map(function (t) { return t.label; }).join(' + ');
  }

  /* Rooms playing together are one card: what's playing, one set of
     transport keys aimed at the coordinator, one volume for the whole group,
     and a slim row per room to balance it or take it out of the group. The
     old layout drew a full card per room with its own Play/Pause, which made
     two rooms playing one song look like two things playing. */
  function sonosGroupCard(g, list) {
    var lead = g[0];
    var a = lead.attrs || {};
    var playing = !!a.playing;
    var starting = startingSource(lead);
    var can = g.every(function (t) { return t.allow_action; });
    var key = 'group:' + g.map(function (t) { return t.entity; }).join(',');
    var gvol = volOf(key);
    var btn = function (action, label, cls) {
      return '<button class="' + cls + '" data-act="ha" data-entity="' + esc(lead.entity) +
        '" data-action="' + action + '" data-label="' + esc(label) + '" aria-label="' + esc(label) + '">';
    };
    var out = '<div class="sn-speaker sn-group' + (playing ? ' is-playing' : '') + '">' +
      '<div class="sn-sp-head"><div class="sn-sp-art">' + npArt(lead) + '</div>' +
      '<div class="sn-sp-info">' +
      '<div class="sn-sp-name">' + esc(groupName(g)) + ' · ' +
      (starting ? 'Starting' : (playing ? 'Now playing' : 'Paused')) + '</div>' +
      '<div class="sn-sp-title">' + esc(starting ? starting : (a.title || 'Nothing playing')) + '</div>' +
      '<div class="sn-sp-artist">' + esc(starting ? 'Starting…' : (a.artist || (a.source || '—'))) + '</div>' +
      '</div></div>';
    if (!can) {
      return out + '<p class="muted2 np-ro">One of these speakers is read-only on the panel.</p></div>';
    }
    out += '<div class="np-transport">' +
      btn('previous', 'Previous track', 'np-skip') + ICON.prev + '</button>' +
      btn(playing ? 'pause' : 'play', playing ? 'Pause' : 'Play', 'np-play') +
      (playing ? ICON.pause : ICON.play) + '<span>' + (playing ? 'Pause' : 'Play') + '</span></button>' +
      btn('next', 'Next track', 'np-skip') + ICON.next + '</button>' +
      '</div>';
    if (gvol != null) out += volRowHtml(key, gvol, 'Group volume');
    out += '<div class="sn-rooms">' + g.map(function (t) {
      var v = (t.attrs || {}).volume;
      return '<div class="sn-room">' +
        '<span class="sn-room-n">' + esc(t.label) + '</span>' +
        (typeof v === 'number' ? volRowHtml(t.entity, Math.max(0, Math.min(1, v)), t.label + ' volume') : '') +
        '<button class="sn-leave" data-act="ha" data-entity="' + esc(t.entity) + '" data-action="unjoin"' +
        ' data-label="' + esc(t.label) + '" aria-label="Take ' + esc(t.label) + ' out of the group">Leave</button>' +
        '</div>';
    }).join('') + '</div>';
    return out + '</div>';
  }

  /* − bar + % for one speaker or a whole group. The keys go through
     vol-step rather than a baked-in volume_set, so a group steps every
     speaker in it by the same amount. */
  function volRowHtml(key, vol, label) {
    var pct = Math.round(vol * 100);
    return '<div class="np-vol">' +
      '<button class="np-vbtn" data-act="vol-step" data-entity="' + esc(key) + '" data-dir="-1" aria-label="' + esc(label) + ' down">−</button>' +
      '<div class="np-bar" data-act="np-seek" data-entity="' + esc(key) + '" role="slider" tabindex="0" ' +
      'aria-label="' + esc(label) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '">' +
      '<i style="width:' + pct + '%"></i>' + capMarkHtml() + '</div>' +
      '<button class="np-vbtn" data-act="vol-step" data-entity="' + esc(key) + '" data-dir="1" aria-label="' + esc(label) + ' up">+</button>' +
      '<span class="np-pct mono">' + pct + '%</span></div>';
  }

  /* Where the playing starts from when rooms are pulled together: the group
     of the room picked in the pills if that's playing, else whatever is,
     else the picked room. Always that group's coordinator, since join is
     called on the speaker whose audio spreads. */
  function sonosLeader(list) {
    var target = sonosTarget(list);
    if (!target) return null;
    var from = (target.attrs || {}).playing ? target :
      (list.filter(function (t) { return (t.attrs || {}).playing; })[0] || target);
    return sonosGroupOf(from, list)[0];
  }

  /* "Everywhere": every other room into the leader's group, one call. */
  function sonosEverywhere() {
    var list = mediaTiles();
    var lead = sonosLeader(list);
    if (!lead) return;
    var inGroup = sonosGroupOf(lead, list);
    var add = list.filter(function (t) { return inGroup.indexOf(t) === -1 && t.allow_action; })
      .map(function (t) { return t.entity; });
    if (!add.length) return;
    regroup(function (all) { applyGroupLocally(all, 'join', lead.entity, add); });
    render();
    groupSend([{ entity: lead.entity, action: 'join', value: add }]);
  }

  /* "Just <room>": the picked room keeps playing, every other room in its
     group is taken out. */
  function sonosJustHere() {
    var list = mediaTiles();
    var target = sonosTarget(list);
    if (!target) return;
    var others = groupedWith(target, list);
    if (!others.length) return;
    regroup(function (all) {
      others.forEach(function (o) { applyGroupLocally(all, 'unjoin', o.entity); });
    });
    render();
    groupSend(others.map(function (o) { return { entity: o.entity, action: 'unjoin' }; }));
  }

  /* Several calls from one tap. If any fails, the holds they made are let
     go so the next read shows what really happened. */
  function groupSend(calls, attrs) {
    attrs = attrs || ['group_members', 'playing'];
    Promise.all(calls.map(function (c) { return act(POST('/api/ha/action', c)); })).then(function (res) {
      if (res.every(Boolean)) { reloadHaAfterTap(); return; }
      holds = holds.filter(function (h) { return attrs.indexOf(h.attr) === -1; });
      loadHa().then(renderSoon);
    });
  }

  function sonosPlayingGroups(list) {
    return sonosGroups(list).filter(function (g) {
      return g.some(function (t) { return (t.attrs || {}).playing; });
    });
  }

  /* Pause every room: one pause per group, aimed at its coordinator. */
  function sonosPauseAll() {
    var groups = sonosPlayingGroups(mediaTiles()).filter(function (g) { return g[0].allow_action; });
    if (!groups.length) return;
    groups.forEach(function (g) {
      g.forEach(function (t) {
        t.attrs.playing = false;
        holdValue(t.entity, 'playing', false);
      });
    });
    render();
    groupSend(groups.map(function (g) { return { entity: g[0].entity, action: 'pause' }; }), ['playing']);
  }

  /* ------------------------------------------------------------ announce */
  /* A line read out over the music on the rooms picked — Sonos lowers what's
     playing for it and brings it back after (see ha.announce). The presets
     go in one tap; typing is for anything else. */
  var ANNOUNCE_PRESETS = ['Dinner’s ready', 'Time to go', 'Shoes on, we’re leaving',
    'Bedtime', 'Come here please'];

  function announceHtml() {
    var list = mediaTiles().filter(function (t) { return t.allow_action; });
    var rooms = state.announceRooms || [];
    return '<button class="close-x np-close" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button>' +
      '<button class="sh-back" data-act="sonos-open" aria-label="Back to the speakers">' + ICON.left + '</button>' +
      '<div class="np-label sh-head">Announce</div>' +
      '<p class="an-note muted2">Said over the music in the rooms picked, then the music carries on.</p>' +
      '<div class="an-presets">' + ANNOUNCE_PRESETS.map(function (m) {
        return '<button class="an-pre" data-act="announce-send" data-msg="' + esc(m) + '">' + esc(m) + '</button>';
      }).join('') + '</div>' +
      '<form class="an-form" data-act="announce-form">' +
      '<input class="inp an-in" id="anText" type="text" maxlength="200" autocomplete="off" ' +
      'enterkeyhint="send" placeholder="Or type what to say" aria-label="What to say">' +
      '<button class="btn primary an-say" type="submit">Say it</button></form>' +
      (list.length > 1 ?
        '<div class="np-sec an-sec">Rooms</div><div class="sn-target an-rooms">' + list.map(function (t) {
          var on = rooms.indexOf(t.entity) !== -1;
          return '<button class="sn-tgt' + (on ? ' is-on' : '') + '" data-act="announce-room" data-entity="' +
            esc(t.entity) + '" aria-pressed="' + on + '">' + esc(t.label) + '</button>';
        }).join('') + '</div>' : '');
  }

  function openAnnounce() {
    openSheet('<div class="sh-sheet an-sheet" id="announceCard" role="dialog" aria-modal="true" ' +
      'aria-label="Announce">' + announceHtml() + '</div>', { raw: true, centre: true });
    /* after openSheet, which clears the per-sheet state */
    state.announceRooms = mediaTiles().filter(function (t) { return t.allow_action; })
      .map(function (t) { return t.entity; });
    var host = byId('announceCard');
    if (host) host.innerHTML = announceHtml();
  }

  /* Toggled in place rather than rebuilt, so a half-typed message stays. */
  function toggleAnnounceRoom(el) {
    var rooms = state.announceRooms || [];
    var i = rooms.indexOf(el.dataset.entity);
    if (i === -1) rooms.push(el.dataset.entity); else rooms.splice(i, 1);
    state.announceRooms = rooms;
    el.classList.toggle('is-on', i === -1);
    el.setAttribute('aria-pressed', String(i === -1));
  }

  function sendAnnounce(message) {
    message = String(message || '').trim();
    if (!message) { toast('Type something to say first.'); return; }
    var rooms = state.announceRooms || [];
    if (!rooms.length) { toast('Pick at least one room.'); return; }
    act(POST('/api/ha/announce', { message: message, entities: rooms }), function () {
      toast('Announced: “' + message + '”');
      closeSheet();
    });
  }

  function sonosWhereHtml(list) {
    var target = sonosTarget(list);
    var groups = sonosGroups(list);
    var all = groups.length === 1;
    var alone = !groupedWith(target, list).length;
    return '<div class="sn-where">' +
      '<button class="sn-wbtn' + (all ? ' is-on' : '') + '" data-act="sonos-all" aria-pressed="' + all + '">' +
      ICON.together + '<span>Everywhere</span></button>' +
      '<button class="sn-wbtn' + (alone ? ' is-on' : '') + '" data-act="sonos-only" aria-pressed="' + alone + '">' +
      '<span>Just ' + esc(target.label) + '</span></button>' +
      '<button class="sn-wbtn is-more" data-act="sonos-share">Pick rooms</button>' +
      '</div>';
  }

  /* Which other configured speakers this one is currently synced with —
     Sonos (and most multiroom systems) list every member of the group in
     group_members, itself included, so "grouped" means that list contains
     someone else the panel also knows about. */
  function groupedWith(t, list) {
    var members = (t.attrs || {}).group_members || [];
    return list.filter(function (o) { return o.entity !== t.entity && members.indexOf(o.entity) !== -1; });
  }

  /* The play-together sheet: what is playing, where it is playing from, and a
     switch per room. Reached from Pick rooms beside the room pills — see
     sonosWhereHtml. join is called ON the speaker whose audio spreads (the
     leader), with the room being added as the value; unjoin is called on the
     room leaving. Getting those two round the wrong way is the easy mistake,
     so the row builds each direction explicitly. */
  function sonosShareHtml() {
    var list = mediaTiles();
    if (list.length < 2) {
      return '<button class="close-x np-close" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button>' +
        '<div class="empty">Only one speaker is set up on the panel.</div>';
    }
    var leader = list.filter(function (t) { return (t.attrs || {}).playing; })[0] || sonosTarget(list);
    var a = leader.attrs || {};
    return '<button class="close-x np-close" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button>' +
      '<button class="sh-back" data-act="sonos-open" aria-label="Back to the speakers">' + ICON.left + '</button>' +
      '<div class="np-label sh-head">Play together</div>' +
      '<div class="sh-now">' +
      '<div class="sh-track">' + esc(a.title || 'Nothing playing') + '</div>' +
      '<div class="sh-from">' + (a.artist ? esc(a.artist) + ' · ' : '') +
      'playing on <b>' + esc(leader.label) + '</b></div>' +
      '</div>' +
      '<div class="sh-rooms">' +
      list.map(function (t) { return sonosShareRoomHtml(t, leader, list); }).join('') +
      '</div>' +
      '<p class="sh-note muted2">Rooms switched on play the same thing, in sync. ' +
      'Switch one off and it stops playing there.</p>';
  }

  function sonosShareRoomHtml(t, leader, list) {
    if (t.entity === leader.entity) {
      return '<div class="sh-room is-src"><span class="sh-room-n">' + esc(t.label) + '</span>' +
        '<span class="sh-room-tag">Source</span></div>';
    }
    var on = groupedWith(t, list).some(function (o) { return o.entity === leader.entity; });
    return '<button class="sh-room' + (on ? ' is-on' : '') + '" data-act="ha"' +
      ' data-entity="' + esc(on ? t.entity : leader.entity) + '"' +
      ' data-action="' + (on ? 'unjoin' : 'join') + '"' +
      (on ? '' : ' data-value="' + esc(t.entity) + '" data-vstr="1"') +
      ' data-label="' + esc(t.label) + '"' +
      ' aria-pressed="' + (on ? 'true' : 'false') + '">' +
      '<span class="sh-room-n">' + esc(t.label) + '</span>' +
      '<span class="sh-sw" aria-hidden="true"><i></i></span></button>';
  }

  function openSonosShare() {
    openSheet('<div class="sh-sheet" id="sonosShareCard" role="dialog" aria-modal="true" ' +
      'aria-label="Play together">' + sonosShareHtml() + '</div>', { raw: true, centre: true });
    state.sonosShare = true;
  }

  function updateSonosShare() {
    if (!state.sonosShare) return;
    var host = byId('sonosShareCard');
    if (!host) { state.sonosShare = false; return; }
    host.innerHTML = sonosShareHtml();
  }

  /* Group/ungroup in the local copy so a switch moves under the finger rather
     than a poll later — the same shape the next refresh will confirm. The
     demo's fake backend has to model exactly this, so it calls it too. */
  function applyGroupLocally(tiles, action, entity, value) {
    var find = function (e) { return tiles.filter(function (x) { return x.entity === e; })[0]; };
    var lead = find(entity);
    if (!lead || !lead.attrs) return;
    if (action === 'join') {
      /* value is one room or a list of them ("Everywhere"). They are added
         to whatever group the leader already has: a third room joining
         mustn't drop the second from the picture. */
      [].concat(value).forEach(function (fe) {
        var follower = find(fe);
        if (!follower || !follower.attrs || follower === lead) return;
        /* leaving whatever group it was in on the way */
        (follower.attrs.group_members || []).forEach(function (e) {
          var m = find(e);
          if (m && m.attrs && m !== follower) {
            m.attrs.group_members = (m.attrs.group_members || []).filter(function (x) { return x !== follower.entity; });
          }
        });
        var members = (lead.attrs.group_members || []).filter(function (e) {
          return e !== lead.entity && e !== follower.entity;
        });
        members = [lead.entity].concat(members, [follower.entity]);
        members.forEach(function (e) {
          var m = find(e);
          if (m && m.attrs) m.attrs.group_members = members.slice();
        });
        follower.attrs.title = lead.attrs.title;
        follower.attrs.artist = lead.attrs.artist;
        follower.attrs.source = lead.attrs.source;
        follower.attrs.playing = lead.attrs.playing;
        follower.state = lead.state;
      });
      return;
    }
    (lead.attrs.group_members || []).forEach(function (e) {
      var m = find(e);
      if (m && m.attrs) {
        m.attrs.group_members = (m.attrs.group_members || []).filter(function (x) { return x !== lead.entity; });
      }
    });
    lead.attrs.group_members = [];
    /* Sonos stops a room that is taken out of a group; the rest carry on. */
    lead.attrs.playing = false;
    lead.state = 'paused';
  }

  /* Apply a grouping change to the local copy and hold every speaker whose
     group it changed, not just the one a call is aimed at: joining the
     kitchen changes the lounge's list too. */
  function regroup(fn) {
    var tiles = (D.ha && D.ha.tiles) || [];
    var before = {};
    tiles.forEach(function (x) {
      if (x.type === 'media' && x.attrs) {
        before[x.entity] = { g: (x.attrs.group_members || []).join('|'), p: !!x.attrs.playing };
      }
    });
    fn(tiles);
    tiles.forEach(function (x) {
      if (x.type !== 'media' || !x.attrs || !before[x.entity]) return;
      var now = x.attrs.group_members || [];
      if (now.join('|') !== before[x.entity].g) holdValue(x.entity, 'group_members', now.slice());
      if (!!x.attrs.playing !== before[x.entity].p) holdValue(x.entity, 'playing', !!x.attrs.playing);
    });
  }

  function sonosSpeakerCard(t, list) {
    var a = t.attrs || {};
    var vol = typeof a.volume === 'number' ? Math.max(0, Math.min(1, a.volume)) : null;
    var pct = vol == null ? null : Math.round(vol * 100);
    var playing = !!a.playing;
    var can = !!t.allow_action;
    var starting = startingSource(t);
    var withOthers = groupedWith(t, list);
    var btn = function (action, label, value, cls) {
      return '<button class="' + cls + '" data-act="ha" data-entity="' + esc(t.entity) +
        '" data-action="' + action + '"' + (value != null ? ' data-value="' + value + '"' : '') +
        ' data-label="' + esc(label) + '" aria-label="' + esc(label) + '">';
    };
    var out = '<div class="sn-speaker' + (playing ? ' is-playing' : '') + '">' +
      '<div class="sn-sp-head"><div class="sn-sp-art">' + npArt(t) + '</div>' +
      '<div class="sn-sp-info">' +
      '<div class="sn-sp-name">' + esc(t.label) + ' · ' +
      (starting ? 'Starting' : (playing ? 'Now playing' : 'Paused')) +
      (withOthers.length ? ' · with ' + esc(withOthers.map(function (o) { return o.label; }).join(', ')) : '') +
      '</div>' +
      '<div class="sn-sp-title">' + esc(starting ? starting : (a.title || 'Nothing playing')) + '</div>' +
      '<div class="sn-sp-artist">' + esc(starting ? 'Starting…' : (a.artist || (a.source || '—'))) + '</div>' +
      '</div></div>';
    if (!can) {
      out += '<p class="muted2 np-ro">This speaker is read-only on the panel.</p>';
    } else {
      out += '<div class="np-transport">' +
        btn('previous', 'Previous track', null, 'np-skip') + ICON.prev + '</button>' +
        btn(playing ? 'pause' : 'play', playing ? 'Pause' : 'Play', null, 'np-play') +
        (playing ? ICON.pause : ICON.play) + '<span>' + (playing ? 'Pause' : 'Play') + '</span></button>' +
        btn('next', 'Next track', null, 'np-skip') + ICON.next + '</button>' +
        '</div>';
      if (vol != null) out += volRowHtml(t.entity, vol, 'Volume');
    }
    return out + '</div>';
  }

  function openSonosSheet() {
    var list = mediaTiles();
    /* One speaker in the house and this would be a list of one — the
       existing single-speaker overlay already does that, better. */
    if (list.length <= 1) { if (list[0]) openNowPlaying(list[0].entity); return; }
    openSheet('<div class="sn-sheet" id="sonosCard">' + sonosSheetHtml() + '</div>', { raw: true, centre: true });
    state.sonos = true;
    loadMusic();
  }

  /* Keep every speaker's card in step with the 15 s HA poll, the same way
     the climate sheet does — but hold each speaker's favourites list where
     the reader left it scrolled, exactly as the single-speaker overlay does. */
  function updateSonosSheet() {
    if (!state.sonos) return;
    var host = byId('sonosCard');
    if (!host) { state.sonos = false; return; }
    if (volDrag) return;                   // a finger is on a volume bar
    /* Same reasoning as updateNowPlaying(): don't yank the search box out
       from under a reader who is mid-word. */
    if (document.activeElement && (document.activeElement.classList.contains('np-src-search-in') ||
        document.activeElement.classList.contains('mu-search-in'))) return;
    var lists = host.querySelectorAll('.np-src-list');
    var tops = Array.prototype.map.call(lists, function (l) { return l.scrollTop; });
    host.innerHTML = sonosSheetHtml();
    var lists2 = host.querySelectorAll('.np-src-list');
    Array.prototype.forEach.call(lists2, function (l, i) { if (tops[i]) l.scrollTop = tops[i]; });
  }

  function mediaTile(entity) {
    var tiles = (D.ha && D.ha.tiles) || [];
    for (var i = 0; i < tiles.length; i++) if (tiles[i].entity === entity) return tiles[i];
    return null;
  }

  /* --------------------------------------------------------------- tv apps */
  /* "Click one and go direct to it" — every app the TV itself reports,
     started through launch_app, which is select_source with the waking of a
     sleeping set wrapped around it. Reuses the .np-src-list/.np-src grid
     wholesale rather than inventing a second one: it is already exactly
     this — a scrollable grid of "tap this, it starts playing" buttons — and
     this way the two never drift apart in how a "starting" row looks.

     Two things the sheet used to get wrong, and the whole reason for the
     shape below. It only opened on a set that was already on, and a set
     that's off reports no apps — so the panel showed nothing to watch in
     exactly the state where "put something on" is what you walked up to it
     for. Now: the picker opens whether the set is on or off, the backend
     remembers the list the TV last reported (see _tv_apps_map in ha.py), and
     tapping an app wakes the set and starts it — one tap, the panel does the
     waiting (see tv_launch). */

  /* Which app was just tapped, if the TV hasn't caught up yet — same shape
     and same reasoning as Sonos's startingSource(): a smart TV can take a
     couple of seconds to actually switch, longer from cold, and the 15 s
     poll is slower still. Generous, because a set being woken from cold has
     to boot before the app even starts. */
  function tvStartingSource(t) {
    var s = state.tvStart;
    /* Launches are aimed at the tile now — the backend works out which
       entity actually has to take select_source — but a sheet left open
       across a reload could still carry the old lender, so match on both. */
    if (!s || (s.entity !== t.entity && s.entity !== (t.attrs || {}).apps_entity)) return null;
    if (Date.now() - s.at > 45000) { state.tvStart = null; return null; }
    if ((t.attrs || {}).source === s.name) { state.tvStart = null; return null; }
    return s.name;
  }

  /* The app list runs to forty-odd entries on a modern set — every app
     installed on it, plus its inputs — so once it is past a screenful the
     search box earns its place. Under that it is just a box in the way. */
  var TVA_SEARCH_FROM = 12;

  function tvAppsHtml(entity) {
    var t = mediaTile(entity);
    var close = '<button class="close-x np-close" data-act="close-sheet" aria-label="Close">' +
      ICON.close + '</button>';
    if (!t) return close + '<div class="empty">That TV isn’t on the panel anymore.</div>';
    var a = t.attrs || {};
    var list = a.source_list || [];
    /* An empty list with nothing remembered either is nearly always the tile
       pointing at the wrong entity. A webOS TV that's been re-paired leaves
       duplicates behind — same set, two or three entities — and only the one
       actually talking to the TV reports its apps; the others sit there
       looking plausible and answer nothing. Say so, and name what was asked,
       rather than showing a blank sheet that leaves you guessing from three
       metres away. */
    if (!list.length) {
      /* Off and never seen: not a fault, just a set that has never been on
         while the panel was watching. A television lists its apps over a live
         connection and nowhere else, so the remedy is one evening's use — say
         that, and put the key to start it right here rather than sending
         anyone back out to the tile. */
      var fix = a.on
        ? '<p class="muted2">The panel asked <span class="mono">' + esc(entity) + '</span>, ' +
          'which is on but reports no apps.</p>'
        : '<p>A television only lists its apps while it is on. Switch it on once — ' +
          'from here, the tile, or the remote — and the panel will remember them ' +
          'from then on, including while the set is off.</p>' +
          (a.can_turn_on
            ? '<p class="tva-none-act"><button class="btn" data-act="ha" data-entity="' +
              esc(entity) + '" data-action="turn_on" data-label="Turn on">Turn on</button></p>'
            : '<p class="muted2">Nothing here can switch it on, so it has to be the ' +
              'remote. To fix that: enable Wake-on-LAN at the set, or give the tile a ' +
              '<span class="mono">tv_mac</span> and add Home Assistant’s Wake on LAN ' +
              'integration.</p>');
      return close +
        '<div class="np-label tva-head">' + esc(t.label) + '</div>' +
        '<div class="tva-none">' +
        '<p><b>' + (a.on ? 'No app list from this TV.' : 'Nothing to show yet.') + '</b></p>' +
        fix +
        '<p class="muted2">If this set has more than one entity in Home Assistant, ' +
        'only the one actually connected to it reports apps. Open ' +
        '<span class="mono">/api/ha/tv_candidates</span> on the panel to see ' +
        'which of them does, then point the tile at that one.</p>' +
        '</div>';
    }
    var current = a.on ? a.source : null;
    var starting = tvStartingSource(t);
    var q = (state.srcFilter || '').trim().toLowerCase();
    var anyMatch = false;
    var rows = list.map(function (name) {
      var on = !starting && name === current;
      var busy = starting === name;
      var hide = q && name.toLowerCase().indexOf(q) === -1;
      if (!hide) anyMatch = true;
      /* Aimed at the tile, always. Which entity can actually take the call —
         the tile's own, the sibling a re-pairing left behind, or the one
         other television in the house — is the backend's to work out, and it
         has to work it out again at launch time anyway now that the set may
         be off when the tap lands. */
      return '<button class="np-src' + (on ? ' is-on' : '') + (busy ? ' is-starting' : '') + '"' +
        (hide ? ' hidden' : '') +
        ' data-act="ha" data-entity="' + esc(entity) +
        '" data-action="launch_app" data-value="' + esc(name) + '" data-vstr="1"' +
        ' data-label="' + esc(name) + '">' +
        '<span class="np-src-n">' + esc(name) + '</span>' +
        (busy ? '<span class="np-src-tag">Starting…</span>'
              : (on ? '<span class="np-src-tag is-on">Playing</span>' : '')) +
        '</button>';
    }).join('');
    /* What a tap is about to do, said before it happens — from three metres
       away "it's off" and "it's on and this will switch channel" are the
       same picture otherwise. */
    var note = a.on
      ? (a.source ? 'On · ' + a.source : 'On')
      : (a.can_turn_on
          ? 'The TV is off — tapping an app switches it on and opens it.'
          : 'The TV is off, and nothing here can switch it on. ' +
            'Turn it on at the set, or give the tile its MAC address (tv_mac) ' +
            'and add Home Assistant’s Wake on LAN integration.');
    return close +
      '<div class="np-label tva-head">' + esc(t.label) + '</div>' +
      '<p class="tva-note' + (a.on ? ' is-on' : '') + '">' + esc(note) + '</p>' +
      (a.apps_remembered && !a.on
        ? '<p class="tva-note muted2">Last seen on this set — anything since uninstalled ' +
          'simply won’t start.</p>'
        : '') +
      (list.length >= TVA_SEARCH_FROM ? srcSearchHtml('apps') : '') +
      '<div class="np-src-list tva-list">' + rows +
      '<p class="np-src-empty muted2"' + (q && !anyMatch ? '' : ' hidden') +
      '>Nothing matches “' + esc(state.srcFilter) + '”.</p>' +
      '</div>';
  }

  function openTvApps(entity) {
    openSheet('<div class="tva-sheet" id="tvAppsCard" role="dialog" aria-modal="true" aria-label="Apps">' +
      tvAppsHtml(entity) + '</div>', { raw: true, centre: true });
    state.tvApps = true;
    state.tvAppsEntity = entity;
  }

  function updateTvApps() {
    if (!state.tvApps) return;
    var host = byId('tvAppsCard');
    if (!host) { state.tvApps = false; return; }
    /* Same as the Sonos sheets: never rebuild under a reader who is mid-word
       in the search box, and keep the list where they left it scrolled. */
    if (document.activeElement && (document.activeElement.classList.contains('np-src-search-in') ||
        document.activeElement.classList.contains('mu-search-in'))) return;
    var list = host.querySelector('.np-src-list');
    var top = list ? list.scrollTop : 0;
    host.innerHTML = tvAppsHtml(state.tvAppsEntity);
    list = host.querySelector('.np-src-list');
    if (list && top) list.scrollTop = top;
  }

  function npArt(t) {
    var a = t.attrs || {};
    if (a.entity_picture) {
      /* The art is proxied through the panel (HA's own entity_picture path is
         relative to HA's origin and 404s here). If that proxy fails anyway —
         art pulled mid-track, a stream with none — drop back to the record
         sleeve rather than leaving a broken-image glyph on the wall. */
      return '<img class="np-img" src="' + esc(a.entity_picture) + '" alt="" ' +
        'data-entity="' + esc(t.entity) + '" onerror="window.__artFail(this)">';
    }
    /* Nothing queued: a plain speaker glyph rather than a record of silence. */
    if (!a.title) return '<span class="np-glyph">' + ICON.speaker + '</span>';
    var rings = ['--fam1', '--fam2', '--fam3', '--fam4'].map(function (v, i) {
      return '<circle cx="100" cy="100" r="' + (86 - i * 13) + '" fill="none" stroke="var(' + v + ')" ' +
        'stroke-width="' + (7 - i) + '" opacity="' + (0.78 - i * 0.08).toFixed(2) + '"/>';
    }).join('');
    return '<div class="np-disc' + (a.playing ? ' is-spin' : '') + '" aria-hidden="true">' +
      '<svg viewBox="0 0 200 200">' +
      '<circle cx="100" cy="100" r="98" class="np-vinyl"/>' + rings +
      '<circle cx="100" cy="100" r="30" fill="var(--fam3)" opacity="0.92"/>' +
      '<circle cx="100" cy="100" r="7" class="np-spindle"/></svg></div>';
  }

  /* Which favourite we just asked for, if the speaker hasn't caught up yet.
     Sonos takes a couple of seconds to swap a stream, and the 15 s poll is
     slower still, so the row says "Starting…" until `attrs.source` agrees. */
  function startingSource(t) {
    var s = state.npStart;
    if (!s || s.entity !== t.entity) return null;
    var a = t.attrs || {};
    /* Music Assistant plays (Spotify / YouTube Music) don't show up as a
       favourite in `source`, and YouTube Music can take 20 s to get going —
       so those wait longer, and count as started once the track changes or
       the speaker starts playing. */
    if (Date.now() - s.at > (s.ma ? 80000 : 20000)) { state.npStart = null; return null; }
    if (a.source === s.name) { state.npStart = null; return null; }
    if (s.ma && ((a.title && a.title !== s.prevTitle) || (a.playing && !s.wasPlaying))) {
      state.npStart = null;
      return null;
    }
    return s.name;
  }

  /* A music tap returns at once (the backend starts it behind the scenes),
     so the speaker shows "Starting <name>…" until it's actually playing —
     and if nothing has happened after a while, ask how it went. */
  function markMusicStarting(entity, name) {
    var t = mediaTile(entity) || { attrs: {} };
    var a = t.attrs || {};
    var mark = { entity: entity, name: name, at: Date.now(), ma: true,
                 prevTitle: a.title || null, wasPlaying: !!a.playing };
    state.npStart = mark;
    updateNowPlaying();
    updateSonosSheet();
    render();
    /* the backend now waits to see the speaker actually start (up to ~50 s
       when a song's radio has to be retried plain), so ask after that */
    [35000, 65000].forEach(function (ms) {
      setTimeout(function () {
        if (state.npStart !== mark) return;           // started, or a newer tap
        GET('/api/ha/music/play_status?entity=' + encodeURIComponent(entity)).then(function (d) {
          if (state.npStart !== mark) return;
          if (d && d.state === 'error') {
            state.npStart = null;
            toast('Couldn’t play ' + name + ': ' + (d.error || 'Music Assistant gave up') + '.', 7000);
            updateNowPlaying(); updateSonosSheet(); render();
          } else if (ms === 65000) {
            toast('Still waiting on ' + name + ' — Music Assistant is slow to start it.', 5000);
          }
          reloadHaAfterTap();
        }, function () { /* the next poll will tell */ });
      }, ms);
    });
  }

  /* A saved radio station reads differently from a playlist, so the row
     glyph says which — guessed from the name, since HA doesn't tell us. */
  function sourceIcon(name) {
    return isRadioSource(name) ? ICON.radio : ICON.playlist;
  }

  /* A box above the favourites to jump straight to one instead of hunting
     through however many are saved in the Sonos app. Every row still renders
     (just hidden when it doesn't match) so a keystroke can hide/show them
     directly — see the 'input' handler — without rebuilding the sheet and
     losing focus and the keyboard along with it. */
  function srcSearchHtml(what) {
    var q = state.srcFilter || '';
    what = what || 'favourites';
    /* The clear button is always in the markup (just hidden when there's no
       query) rather than added/removed on the fly — patchSrcFilter only
       ever toggles what's already there so a keystroke never touches the
       input node itself and loses focus/the on-screen keyboard. */
    return '<div class="np-src-search">' +
      '<span class="np-src-search-ic">' + ICON.search + '</span>' +
      '<input class="inp np-src-search-in" type="text" inputmode="search" autocomplete="off" ' +
      'enterkeyhint="search" placeholder="Search ' + esc(what) + '" ' +
      'aria-label="Search ' + esc(what) + '" ' +
      'data-act="src-filter" value="' + esc(q) + '">' +
      '<button class="np-src-search-x" data-act="src-filter-clear" aria-label="Clear search"' +
      (q ? '' : ' hidden') + '>' + ICON.close + '</button>' +
      '</div>';
  }

  /* Re-hides/shows favourite rows in place for every keystroke — no rebuild,
     so the input never loses focus or the caret mid-word. Mirrors exactly
     what sourceRows() computes at render time, just applied to DOM already
     on screen instead of freshly generated markup. */
  function patchSrcFilter(root) {
    var q = (state.srcFilter || '').trim().toLowerCase();
    Array.prototype.forEach.call(root.querySelectorAll('.np-src-list'), function (list) {
      var any = false;
      Array.prototype.forEach.call(list.querySelectorAll('.np-src'), function (r) {
        var n = r.querySelector('.np-src-n');
        var show = !q || (n && n.textContent.toLowerCase().indexOf(q) !== -1);
        r.hidden = !show;
        if (show) any = true;
      });
      var empty = list.querySelector('.np-src-empty');
      if (empty) {
        empty.hidden = !(q && !any);
        empty.textContent = 'Nothing matches “' + (state.srcFilter || '') + '”.';
      }
    });
    Array.prototype.forEach.call(root.querySelectorAll('.np-src-search-x'), function (btn) {
      btn.hidden = !q;
    });
  }

  function sourceRows(t) {
    var a = t.attrs || {};
    var list = (a.source_list || []).filter(function (x) { return x; })
      .sort(function (x, y) { return x.localeCompare(y, undefined, { sensitivity: 'base' }); });
    if (!list.length) {
      return '<p class="np-none muted2">Add favourites in the Sonos app and they’ll appear here.</p>';
    }
    var starting = startingSource(t);
    var q = (state.srcFilter || '').trim().toLowerCase();
    var anyMatch = false;
    var shuffle = sonosShuffle();
    var rows = list.map(function (name) {
      var act = shuffle && !isRadioSource(name) ? 'play_shuffled' : 'select_source';
      var on = !starting && a.source === name;
      var busy = starting === name;
      var hide = q && name.toLowerCase().indexOf(q) === -1;
      if (!hide) anyMatch = true;
      return '<button class="np-src' + (on ? ' is-on' : '') + (busy ? ' is-starting' : '') + '"' +
        (hide ? ' hidden' : '') +
        ' data-act="ha" data-entity="' + esc(t.entity) +
        '" data-action="' + act + '" data-value="' + esc(name) + '" data-vstr="1" data-label="' + esc(name) + '">' +
        '<span class="np-src-ic">' + sourceIcon(name) + '</span>' +
        '<span class="np-src-n">' + esc(name) + '</span>' +
        (busy ? '<span class="np-src-tag">Starting…</span>'
              : (on ? '<span class="np-src-tag is-on">Playing</span>' : '')) +
        '</button>';
    }).join('');
    return sourceToolsHtml(t) + srcSearchHtml() + '<div class="np-src-list">' + rows +
      '<p class="np-src-empty muted2"' + (q && !anyMatch ? '' : ' hidden') + '>Nothing matches “' + esc(state.srcFilter) + '”.</p>' +
      '</div>';
  }

  function nowPlayingHtml(t) {
    var a = t.attrs || {};
    var vol = typeof a.volume === 'number' ? Math.max(0, Math.min(1, a.volume)) : null;
    var pct = vol == null ? null : Math.round(vol * 100);
    var playing = !!a.playing;
    var can = !!t.allow_action;
    var starting = startingSource(t);
    var btn = function (action, label, value, cls) {
      return '<button class="' + cls + '" data-act="ha" data-entity="' + esc(t.entity) +
        '" data-action="' + action + '"' + (value != null ? ' data-value="' + value + '"' : '') +
        ' data-label="' + esc(label) + '" aria-label="' + esc(label) + '">';
    };
    var out =
      '<button class="close-x np-close" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button>' +
      '<div class="np-art">' + npArt(t) + '</div>' +
      '<div class="np-info">' +
      '<div class="np-label">' + esc(t.label) + ' · ' +
      (starting ? 'Starting' : (playing ? 'Now playing' : 'Paused')) + '</div>' +
      '<div class="np-title">' + esc(starting ? starting : (a.title || 'Nothing playing')) + '</div>' +
      '<div class="np-artist">' + esc(starting ? 'Starting…' : (a.artist || (a.source || '—'))) + '</div>';

    if (!can) {
      out += '<p class="muted2 np-ro">This speaker is read-only on the panel.</p>';
    } else {
      out += '<div class="np-transport">' +
        btn('previous', 'Previous track', null, 'np-skip') + ICON.prev + '</button>' +
        btn(playing ? 'pause' : 'play', playing ? 'Pause' : 'Play', null, 'np-play') +
        (playing ? ICON.pause : ICON.play) + '<span>' + (playing ? 'Pause' : 'Play') + '</span></button>' +
        btn('next', 'Next track', null, 'np-skip') + ICON.next + '</button>' +
        '</div>';
      if (vol != null) out += volRowHtml(t.entity, vol, 'Volume');
      /* The owner's ask: pick what to play without leaving the panel. The
         favourites are whatever is saved in the Sonos app. */
      out += '<div class="np-sources"><div class="np-sec">Play something</div>' +
        playChoiceHtml(t) + '</div>';
    }
    return out + '</div>';
  }

  /* Called from the art <img>'s onerror — forget the picture for this track
     and redraw, which falls through to the record sleeve. The next poll will
     offer a fresh URL if the track changes. */
  window.__artFail = function (img) {
    var t = mediaTile(img.getAttribute('data-entity'));
    if (t && t.attrs) t.attrs.entity_picture = null;
    updateNowPlaying();
  };

  function openNowPlaying(entity) {
    var t = mediaTile(entity);
    if (!t) return;
    openSheet('<div class="np" id="npCard" role="dialog" aria-modal="true" aria-label="Now playing">' +
      nowPlayingHtml(t) + '</div>', { raw: true, centre: true });
    state.np = entity;
    if (t.allow_action) loadMusic();
  }

  /* Keep the overlay in step with the 15 s HA poll and with optimistic taps. */
  function updateNowPlaying() {
    if (!state.np) return;
    var host = byId('npCard');
    if (!host) { state.np = null; return; }
    if (volDrag) return;                   // a finger is on a volume bar
    /* A rebuild while the reader is mid-search would replace the input node
       under their finger — the caret and the on-screen keyboard would both
       go. patchSrcFilter already keeps the visible list correct without
       one; a real rebuild picks back up as soon as they tap away (the
       document-wide focusout -> renderCatchUp already does that). */
    if (document.activeElement && (document.activeElement.classList.contains('np-src-search-in') ||
        document.activeElement.classList.contains('mu-search-in'))) return;
    var t = mediaTile(state.np);
    if (!t) return;
    /* the 15 s poll redraws the whole card — hold the favourites list where
       the reader left it rather than snapping it back to the top */
    var list = host.querySelector('.np-src-list');
    var top = list ? list.scrollTop : 0;
    host.innerHTML = nowPlayingHtml(t);
    list = host.querySelector('.np-src-list');
    if (list && top) list.scrollTop = top;
  }

  /* The volume bar follows a finger: press anywhere on it and slide. Only
     the bar itself is repainted while the finger is down, and one volume_set
     goes when it lifts. A tap is just a drag that didn't move. The move and
     lift are listened for on the document, and the bar is looked up again by
     entity each time, so a poll that rebuilds the sheet mid-drag (it holds
     off while one is running, see updateNowPlaying/updateSonosSheet) can't
     strand the gesture. */
  var volDrag = null;

  function volBar(entity) {
    return document.querySelector('.np-bar[data-entity="' + entity + '"]');
  }

  function volAt(bar, clientX) {
    var r = bar.getBoundingClientRect();
    if (!r.width) return null;
    return Math.round(Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * 100) / 100;
  }

  function volPaint(entity, v) {
    var bar = volBar(entity);
    if (!bar) return;
    var pct = Math.round(v * 100);
    var fill = bar.querySelector('i');
    if (fill) fill.style.width = pct + '%';
    bar.setAttribute('aria-valuenow', pct);
    var label = bar.parentNode && bar.parentNode.querySelector('.np-pct');
    if (label) label.textContent = pct + '%';
  }

  /* The night volume limit (0-1) while it's on, from the backend (see
     ha.night_cap). The backend enforces it as well; this keeps the bar from
     promising what the speaker won't do, and says why. */
  function volCap() {
    var s = D.ha && D.ha.sonos;
    return s && typeof s.night_cap === 'number' ? s.night_cap : null;
  }

  var capToldAt = 0;
  function capNote() {
    if (Date.now() - capToldAt < 4000) return;
    capToldAt = Date.now();
    var s = D.ha.sonos;
    toast('Night volume limit: ' + Math.round(s.night_cap * 100) + '%' +
      (s.night_until ? ' until ' + s.night_until : '') + '.');
  }

  /* Where a change to v lands under the limit. Raising a speaker that is
     already above it (set before the limit started) leaves it where it is
     rather than pulling it down on a press of +; lowering one lands on the
     limit, which is what the backend would do with it anyway. */
  function capVol(v, cur) {
    var cap = volCap();
    if (cap == null || v <= cap) return v;
    capNote();
    return typeof cur === 'number' && cur > cap && v > cur ? cur : cap;
  }

  function capMarkHtml() {
    var cap = volCap();
    return cap == null ? '' : '<b class="np-cap" style="left:' + Math.round(cap * 100) + '%" aria-hidden="true"></b>';
  }

  /* A bar's key is a speaker's entity, or "group:a,b" for a group card's
     volume, which is the average of its speakers'. */
  function volSpeakers(key) {
    var ents = key.indexOf('group:') === 0 ? key.slice(6).split(',') : [key];
    return ents.map(mediaTile).filter(function (t) {
      return t && t.attrs && typeof t.attrs.volume === 'number';
    });
  }

  function volOf(key) {
    var sp = volSpeakers(key);
    if (!sp.length) return null;
    var sum = sp.reduce(function (n, t) { return n + Math.max(0, Math.min(1, t.attrs.volume)); }, 0);
    return Math.round(sum / sp.length * 100) / 100;
  }

  /* Setting a group's volume moves every speaker in it by the same amount,
     so a room that was set quieter than the others stays quieter. */
  function volCommit(key, v) {
    var sp = volSpeakers(key);
    var from = volOf(key);
    if (from == null) return;
    var delta = v - from;
    sp.forEach(function (t) {
      var next = sp.length > 1 ? Math.round(Math.max(0, Math.min(1, t.attrs.volume + delta)) * 100) / 100 : v;
      next = capVol(next, t.attrs.volume);
      if (next === t.attrs.volume) return;
      t.attrs.volume = next;
      holdValue(t.entity, 'volume', next);
      act(POST('/api/ha/action', { entity: t.entity, action: 'volume_set', value: next }), function () {
        reloadHaAfterTap();
      }).then(function (ok) {
        if (!ok) { dropHolds(t.entity); loadHa().then(renderSoon); }
      });
    });
    render();
  }

  document.addEventListener('pointerdown', function (e) {
    var bar = e.target.closest ? e.target.closest('.np-bar[data-act="np-seek"]') : null;
    if (!bar || volDrag) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var v = volAt(bar, e.clientX);
    if (v == null) return;
    e.preventDefault();
    volDrag = { entity: bar.dataset.entity, id: e.pointerId, v: v };
    bar.classList.add('is-drag');
    volPaint(volDrag.entity, Math.min(v, volCap() == null ? 1 : volCap()));
  });

  document.addEventListener('pointermove', function (e) {
    if (!volDrag || e.pointerId !== volDrag.id) return;
    var bar = volBar(volDrag.entity);
    var v = bar && volAt(bar, e.clientX);
    if (v == null) return;
    volDrag.v = v;
    volPaint(volDrag.entity, Math.min(v, volCap() == null ? 1 : volCap()));
  });

  function volEnd(e, commit) {
    if (!volDrag || e.pointerId !== volDrag.id) return;
    var d = volDrag;
    volDrag = null;
    var bar = volBar(d.entity);
    if (bar) bar.classList.remove('is-drag');
    if (commit) volCommit(d.entity, d.v);
    else { updateNowPlaying(); updateSonosSheet(); }
  }

  document.addEventListener('pointerup', function (e) { volEnd(e, true); });
  document.addEventListener('pointercancel', function (e) { volEnd(e, false); });

  /* Left/right arrows on the focused bar, same 5 % step as the − and + keys. */
  document.addEventListener('keydown', function (e) {
    var bar = e.target && e.target.classList && e.target.classList.contains('np-bar') ? e.target : null;
    if (!bar || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    var vol = volOf(bar.dataset.entity);
    if (vol == null) return;
    e.preventDefault();
    volCommit(bar.dataset.entity, volStep(vol, e.key === 'ArrowRight' ? 1 : -1));
    var again = volBar(bar.dataset.entity);
    if (again) again.focus();
  });

  /* ----------------------------------------------------- whole-house aircon */
  /* The house has three Sensibos, so "the aircon panel" is not one tile — it
     is a room list. Tapping any climate tile opens this sheet: every
     configured climate entity, one generous row each, current temperature
     large enough to read from the bench, a setpoint stepper that acts on the
     first tap, and an on/off that still arms before it fires. */

  function climateTiles() {
    return ((D.ha && D.ha.tiles) || []).filter(function (t) { return t.type === 'climate'; });
  }

  /* HA's hvac modes read like enum values; the wall says what it is doing. */
  var HVAC_TEXT = {
    cool: 'Cooling', heat: 'Heating', dry: 'Drying', fan_only: 'Fan only',
    auto: 'Auto', heat_cool: 'Auto', off: 'Off'
  };

  function hvacLabel(mode) {
    var k = String(mode || 'off').toLowerCase();
    return HVAC_TEXT[k] || capitalise(k.replace(/_/g, ' '));
  }

  function climateRow(t) {
    var a = t.attrs || {};
    var raw = String(t.state || a.hvac_mode || '').toLowerCase();
    var on = raw && raw !== 'off' && raw !== 'unavailable';
    var sp = a.setpoint != null ? Number(a.setpoint) : 23;
    var mode = a.hvac_mode || t.state || 'off';
    var step = function (label, value) {
      return '<button class="t-btn cl-step" data-act="ha" data-entity="' + esc(t.entity) +
        '" data-action="set_temperature" data-value="' + esc(value) +
        '" data-label="' + esc(label) + '" aria-label="' + esc(label) + '">' + esc(label) + '</button>';
    };
    var modes = Array.isArray(a.fan_modes) ? a.fan_modes : [];
    var fan = t.allow_action && modes.length
      ? '<div class="cl-fan"><span class="k">Fan</span>' + modes.map(function (m) {
          var cur = String(a.fan_mode || '').toLowerCase() === String(m).toLowerCase();
          return '<button class="t-btn cl-fanbtn' + (cur ? ' is-cur' : '') +
            '" data-act="ha" data-entity="' + esc(t.entity) + '" data-action="set_fan_mode" data-value="' +
            esc(m) + '" data-label="' + esc(fanLabel(m)) + '" aria-pressed="' + cur + '">' +
            esc(fanLabel(m)) + '</button>';
        }).join('') + '</div>'
      : '';
    var pow = t.allow_action
      ? '<button class="t-btn cl-pow" data-act="ha" data-entity="' + esc(t.entity) +
        '" data-action="' + (on ? 'turn_off' : 'turn_on') + '" data-label="' +
        (on ? 'Turn off' : 'Turn on') + '">' + (on ? 'Turn off' : 'Turn on') + '</button>'
      : '<span class="cl-ro muted2">Read-only</span>';

    return '<div class="cl-row' + (on ? ' is-on' : '') + '">' +
      '<div class="cl-id"><div class="cl-name">' + esc(t.label) + '</div>' +
      '<div class="cl-mode"><span class="cl-dot"></span>' +
      esc(on ? hvacLabel(mode) : 'Off') + '</div></div>' +
      '<div class="cl-now"><div class="v mono">' +
      esc(a.current_temp != null ? Math.round(a.current_temp * 10) / 10 + '°' : '–') +
      '</div><div class="k">Now</div></div>' +
      (t.allow_action
        ? '<div class="cl-set">' + step('−', sp - 1) +
          '<div class="cl-sp"><div class="v mono">' + esc(sp) + '°</div><div class="k">Set to</div></div>' +
          step('+', sp + 1) + '</div>'
        : '<div class="cl-set"><div class="cl-sp"><div class="v mono">' + esc(sp) +
          '°</div><div class="k">Set to</div></div></div>') +
      '<div class="cl-act">' + pow + '</div>' + fan + '</div>';
  }

  /* Sensibo fan modes come through as low, medium_high, auto … */
  function fanLabel(m) {
    var k = String(m || '').toLowerCase();
    return { medium_high: 'Med-high', medium_low: 'Med-low', medium: 'Med' }[k] ||
      capitalise(k.replace(/_/g, ' '));
  }

  function climateSheetHtml() {
    var list = climateTiles();
    if (!list.length) {
      return '<div class="empty">No aircon is configured on the panel yet.</div>';
    }
    return (D.ha && D.ha.available === false
      ? '<div class="note">Home Assistant is offline — this is the last it told us.</div>' : '') +
      '<div class="cl-list">' + list.map(climateRow).join('') + '</div>' +
      '<p class="muted2 cl-foot">Every tap goes straight through.</p>';
  }

  function openClimateSheet() {
    openSheet('<div id="climateCard">' + climateSheetHtml() + '</div>', {
      title: 'Aircon', focus: false,
      foot: '<span style="flex:1 1 auto"></span>' +
        '<button class="btn ghost" data-act="close-sheet">Close</button>'
    });
    state.climate = true;
  }

  /* Keep the sheet in step with the 15 s HA poll and with optimistic taps. */
  function updateClimateSheet() {
    if (!state.climate) return;
    var host = byId('climateCard');
    if (!host) { state.climate = false; return; }
    host.innerHTML = climateSheetHtml();
  }

  /* ------------------------------------------------------- solar + battery - */
  /* API.md: the solar tile carries `{pv_w, load_w, grid_w, battery_w,
     battery_pct}` — watts or null, **battery_w positive = charging, grid_w
     positive = exporting** — and is read-only, so nothing here ever posts an
     action. The compact tile is the glance; tapping it opens the power-flow
     overlay, which is where the house's energy story is actually told. */

  /* An inverter never sits at exactly zero: a few watts of self-consumption
     or measurement noise is "idle", not a flow. */
  var W_DEAD = 50;

  function solarTile() {
    var tiles = (D.ha && D.ha.tiles) || [];
    for (var i = 0; i < tiles.length; i++) if (tiles[i].type === 'solar') return tiles[i];
    return null;
  }

  function numOrNull(v) { return (typeof v === 'number' && isFinite(v)) ? v : null; }

  /* Watts in, one-decimal kilowatts out. Nulls read as an em-dash — the panel
     never invents a zero it wasn't told about. */
  function kwText(w) {
    if (w == null) return '—';
    return (Math.round(Math.abs(w) / 100) / 10).toFixed(1);
  }

  /* "5.2 kW" with a hard space: a wrapped figure reads as two numbers. */
  function kwUnit(w) { return kwText(w) + '\u00A0kW'; }

  /* Which way the power is moving, derived from the two signed numbers the
     contract gives us:
        battery_w > 0  charging   → solar feeds the battery
        battery_w < 0  discharging→ battery feeds the house
        grid_w    > 0  exporting  → solar feeds the grid
        grid_w    < 0  importing  → grid feeds the house
     whatever the roof makes that isn't charging or exporting is going to the
     house. When the panels are known to be dark the charge can only be coming
     off the mains, so the solar→battery arm stays quiet rather than claiming
     sunshine that isn't there. */
  function solarFlow(t) {
    var a = (t && t.attrs) || {};
    var pv = numOrNull(a.pv_w), load = numOrNull(a.load_w),
        grid = numOrNull(a.grid_w), bat = numOrNull(a.battery_w),
        pct = numOrNull(a.battery_pct);
    var f = {
      pv: pv, load: load, grid: grid, bat: bat, pct: pct,
      dead: pv == null && load == null && grid == null && bat == null && pct == null,
      producing: pv != null && pv > W_DEAD,
      charging: bat != null && bat > W_DEAD,
      discharging: bat != null && bat < -W_DEAD,
      exporting: grid != null && grid > W_DEAD,
      importing: grid != null && grid < -W_DEAD,
      sb: 0, sg: 0, sh: 0, bh: 0, gh: 0
    };
    if (f.charging) f.sb = pv == null ? bat : Math.min(bat, Math.max(pv, 0));
    if (f.discharging) f.bh = -bat;
    if (f.exporting) f.sg = grid;
    if (f.importing) f.gh = -grid;
    if (pv != null) {
      f.sh = Math.max(0, pv - f.sb - f.sg);
      if (load != null) f.sh = Math.min(f.sh, Math.max(load, 0));
    }
    f.amount = { sb: f.sb, sg: f.sg, sh: f.sh, bh: f.bh, gh: f.gh };
    return f;
  }

  function flowLive(f, k) { return f.amount[k] > W_DEAD; }

  /* One line under the chips naming whatever is worth noticing right now. ONE
     line, not a list: the tile is read at a glance from across the room, and
     three competing facts read as none. Ordered by what you would actually do
     about it — something big being on, then money going out the meter, then
     the good news.
     House load is the only figure here the tile doesn't already show, so the
     quiet default is that rather than nothing: the line always says something
     true instead of appearing only in emergencies.
     These watt thresholds suit a 10 kW inverter and the SBR battery; they are
     the one thing to retune if the hardware changes. */
  var SOL_NOTE = {
    heavyLoad:   5000,
    bigImport:   1500,
    bigPv:       6500,
    fastCharge:  3000,
    battFullPct:   98,
    battLowPct:    15
  };

  function solarNote(f) {
    if (f.dead) return null;
    if (f.load != null && f.load >= SOL_NOTE.heavyLoad) {
      return { tone: 'warn', text: 'Heavy use · ' + kwUnit(f.load) };
    }
    if (f.importing && -f.grid >= SOL_NOTE.bigImport) {
      return { tone: 'warn', text: 'Buying · ' + kwUnit(f.grid) };
    }
    if (f.pv != null && f.pv >= SOL_NOTE.bigPv) {
      return { tone: 'sun', text: 'Big sun · ' + kwUnit(f.pv) };
    }
    if (f.charging && f.bat >= SOL_NOTE.fastCharge) {
      return { tone: 'ok', text: 'Charging · ' + kwUnit(f.bat) };
    }
    if (f.pct != null && f.pct >= SOL_NOTE.battFullPct) {
      return { tone: 'ok', text: 'Battery full' };
    }
    if (f.pct != null && f.pct <= SOL_NOTE.battLowPct && !f.charging) {
      return { tone: 'warn', text: 'Battery low · ' + Math.round(f.pct) + '%' };
    }
    if (f.load != null) return { tone: '', text: 'House · ' + kwUnit(f.load) };
    return null;
  }

  /* ---- the compact tile ---- */

  /* Will the battery run out before the sun (or free power) takes over?
     From the planner: today's run to the evening plus tonight in the day,
     tonight from now at night — the usual load for nights like this one. */
  function batteryRunNote() {
    var e = evNow();
    if (!e || e.available_kwh == null && !e.outlook) return null;
    var o = evOutlook(e);
    if (o && o.low_at) return { tone: 'warn', run: 1, text: 'Runs out ~' + fmtTime(o.low_at) };
    var n = tonightOf(e);
    if (n && n.state) {
      if (n.state === 'short') return { tone: 'warn', run: 1, text: 'Runs out ~' + fmtTime(n.runs_out || n.early) };
      return n.state === 'maybe' ? { tone: 'warn', run: 1, text: 'Tonight is close' }
        : { tone: 'ok', run: 1, text: 'Should last tonight' };
    }
    if (o) {
      if (o.tonight && o.tonight.runs_out) return { tone: 'warn', run: 1, text: 'Runs out ~' + fmtTime(o.tonight.runs_out) };
      return { tone: 'ok', run: 1, text: 'Lasts the night' };
    }
    if (e.free_now || e.solar_now) return { tone: 'ok', run: 1, text: 'Won’t run out' };
    if (e.house_runs_out) return { tone: 'warn', run: 1, text: 'Runs out ~' + fmtTime(e.house_runs_out) };
    if (e.until) return { tone: 'ok', run: 1, text: 'Lasts the night' };
    return null;
  }

  function solarTileBody(t) {
    var f = solarFlow(t);
    var batCls = f.charging ? ' is-chg' : (f.discharging ? ' is-dis' : '');
    var arrow = f.charging ? ICON.up : (f.discharging ? ICON.down : '');
    var pill = '<span class="sol-batt' + batCls + '">' +
      (arrow ? '<span class="sol-arw">' + arrow + '</span>' : '') +
      '<b class="mono">' + (f.pct == null ? '—' : Math.round(f.pct) + '%') + '</b></span>';

    var grid;
    if (f.grid == null) {
      grid = '<span class="sol-grid"><span class="d">grid</span><b class="mono">—</b></span>';
    } else if (f.exporting || f.importing) {
      grid = '<span class="sol-grid' + (f.importing ? ' is-imp' : ' is-exp') + '">' +
        '<span class="d">' + (f.exporting ? '→ grid' : 'grid →') + '</span>' +
        '<b class="mono">' + kwText(f.grid) + '</b><span class="u">kW</span></span>';
    } else {
      grid = '<span class="sol-grid"><span class="d">grid idle</span></span>';
    }

    var note = f.dead ? null : (batteryRunNote() || solarNote(f));
    /* a shortcut straight to the car sheet (the tile itself opens energy) */
    var ev = D.ev, car = ev && ev.options ? '<button class="sol-car' +
      ((ev.car && ev.car.plugged) || ev.detected ? ' is-on' : '') + '" data-act="car-open">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M5 16V11l2-5h10l2 5v5M3 16h18v2.5H3zM7 11h10"/><circle cx="7.5" cy="16" r="1.4"/><circle cx="16.5" cy="16" r="1.4"/></svg>' +
      '<span>' + esc(carShort(ev)) + '</span></button>' : '';
    if (studioLook()) {
      return '<div class="sol-split"><div class="sol-txt">' +
        '<div class="sol-main"><span class="sol-pv mono">' + (f.pct == null ? '—' : Math.round(f.pct)) +
        '</span><span class="sol-u">%</span></div>' +
        (note ? '<div class="sol-note' + (note.tone ? ' is-' + note.tone : '') + (note.run ? ' is-run' : '') + '">' +
          esc(note.text) + '</div>' : '') + car +
        '</div>' + solMiniFlow(f) + '</div>';
    }
    return '<div class="sol-main">' +
      '<span class="sol-sun' + (f.producing ? ' is-on' : '') + '">' + ICON.sun + '</span>' +
      '<span class="sol-pv mono">' + kwText(f.pv) + '</span>' +
      '<span class="sol-u">kW</span></div>' +
      '<div class="sol-chips">' + pill + grid + '</div>' +
      (note ? '<div class="sol-note' + (note.tone ? ' is-' + note.tone : '') + (note.run ? ' is-run' : '') + '">' +
        esc(note.text) + '</div>' : '') + car;
  }

  /* The Studio skin's energy tile: the overlay's flow in miniature — solar
     on top, battery left, grid right, house at the foot, every arm through
     one hub. A live arm runs dashed in its source's colour, drawn in the
     direction the power goes, same rule as the big diagram. */
  function solMiniFlow(f) {
    var W = 124, H = 100, R = 14, c = [62, 50];
    var N = { s: [62, 15], h: [62, 85], b: [16, 50], g: [108, 50] };
    function cut(a, b, ra, rb) {
      var dx = b[0] - a[0], dy = b[1] - a[1], L = Math.sqrt(dx * dx + dy * dy) || 1;
      return 'M' + (a[0] + dx * ra / L).toFixed(1) + ' ' + (a[1] + dy * ra / L).toFixed(1) +
        ' L' + (b[0] - dx * rb / L).toFixed(1) + ' ' + (b[1] - dy * rb / L).toFixed(1);
    }
    /* node -> hub or hub -> node, whichever way it flows */
    function arm(n, out, live, cls) {
      var d = out ? cut(c, N[n], 0, R + 2) : cut(N[n], c, R + 2, 0);
      return '<path class="smf-path" d="' + d + '"/>' +
        (live ? '<path class="smf-live ' + cls + '" d="' + d + '"/>' : '');
    }
    var homeCls = flowLive(f, 'sh') ? 'f-sun' : flowLive(f, 'bh') ? 'f-bat' : 'f-grid';
    var dead = f.dead;
    function node(k, inner, on, cls) {
      var p = N[k];
      return '<g class="smf-node' + (on ? ' is-on' : '') + (cls ? ' ' + cls : '') + '">' +
        '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + R + '"/>' + inner + '</g>';
    }
    function glyph(k, g) {
      var p = N[k];
      return '<g transform="translate(' + (p[0] - 8.4) + ',' + (p[1] - 8.4) + ') scale(0.7)">' + g + '</g>';
    }
    var b = N.b, pct = f.pct == null ? 0 : Math.max(0, Math.min(100, f.pct));
    var bat = '<rect x="' + (b[0] - 6) + '" y="' + (b[1] - 7) + '" width="12" height="15" rx="2.5"/>' +
      '<rect class="smf-fill" x="' + (b[0] - 4) + '" y="' + (b[1] + 6 - 11 * pct / 100).toFixed(1) +
      '" width="8" height="' + (11 * pct / 100).toFixed(1) + '" rx="1"/>' +
      '<path d="M' + (b[0] - 2.5) + ' ' + (b[1] - 9) + 'h5"/>';
    return '<svg class="smf" viewBox="0 0 ' + W + ' ' + H + '" aria-hidden="true" fill="none" ' +
      'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
      arm('s', false, !dead && f.producing, 'f-sun') +
      arm('h', true, !dead && f.load != null && f.load > W_DEAD, homeCls) +
      arm('b', !f.discharging, !dead && (f.charging || f.discharging), f.charging ? 'f-sun' : 'f-bat') +
      arm('g', !f.importing, !dead && (f.exporting || f.importing), f.importing ? 'f-grid' : 'f-sun') +
      '<circle class="smf-hub" cx="' + c[0] + '" cy="' + c[1] + '" r="2.5"/>' +
      node('s', glyph('s', GLYPH.sun), f.producing, 'is-sun') +
      node('h', glyph('h', GLYPH.house), false, 'is-home') +
      node('b', bat, f.charging || f.discharging, 'is-bat') +
      node('g', glyph('g', GLYPH.pylon), f.exporting || f.importing, 'is-grid') +
      '</svg>';
  }

  /* ---- the power-flow overlay ---- */

  /* Four nodes on a diamond — sun at the top, house at the foot, battery and
     grid on the shoulders — and the five arms energy can actually take. Each
     arm is drawn once, in the direction it flows, so a single `is-live` class
     is all the animation needs and nothing ever has to run backwards. */
  var PF_NODES = [
    { k: 'solar', c: [190, 66], g: GLYPH.sun, label: 'Solar' },
    { k: 'bat', c: [58, 214], g: null, label: 'Battery' },
    { k: 'grid', c: [322, 214], g: GLYPH.pylon, label: 'Grid' },
    { k: 'home', c: [190, 358], g: GLYPH.house, label: 'Home' }
  ];
  var PF_R = 42;                 // node radius, in diagram units

  /* Each arm: the quadratic it is drawn along (start, control, end — always
     from source to destination), where its kW label sits along that curve,
     and where the arrowhead lands. lt/at are positions along the curve, so
     the labels stay clear of the node captions no matter the arm. */
  var PF_FLOWS = [
    { k: 'sb', p: [[162, 97], [108, 112], [86, 183]], lt: 0.7, at: 0.92, cls: 'f-bat' },
    { k: 'sg', p: [[218, 97], [272, 112], [294, 183]], lt: 0.7, at: 0.92, cls: 'f-sun' },
    { k: 'sh', p: [[190, 108], [190, 212], [190, 316]], lt: 0.5, at: 0.9, cls: 'f-sun' },
    { k: 'bh', p: [[86, 245], [96, 300], [162, 327]], lt: 0.62, at: 0.92, cls: 'f-bat' },
    { k: 'gh', p: [[294, 245], [284, 300], [218, 327]], lt: 0.62, at: 0.92, cls: 'f-grid' }
  ];

  /* point on the quadratic, and the direction it is heading there */
  function pfAt(p, t) {
    var u = 1 - t;
    return [u * u * p[0][0] + 2 * u * t * p[1][0] + t * t * p[2][0],
            u * u * p[0][1] + 2 * u * t * p[1][1] + t * t * p[2][1]];
  }

  function pfAngle(p, t) {
    var u = 1 - t;
    var dx = 2 * u * (p[1][0] - p[0][0]) + 2 * t * (p[2][0] - p[1][0]);
    var dy = 2 * u * (p[1][1] - p[0][1]) + 2 * t * (p[2][1] - p[1][1]);
    return Math.atan2(dy, dx) * 180 / Math.PI;
  }

  function pfNode(n) {
    var x = n.c[0], y = n.c[1];
    var inner = n.k === 'bat'
      /* the battery draws itself: a cell with a fill level, not a glyph */
      ? '<clipPath id="pfClip"><rect x="' + (x - 17) + '" y="' + (y - 18) +
        '" width="34" height="36" rx="6"/></clipPath>' +
        '<rect class="pf-cell" x="' + (x - 17) + '" y="' + (y - 18) + '" width="34" height="36" rx="6"/>' +
        '<rect class="pf-cap" x="' + (x - 6) + '" y="' + (y - 25) + '" width="12" height="7" rx="2.5"/>' +
        '<rect class="pf-fill" id="pfFill" clip-path="url(#pfClip)" x="' + (x - 17) +
        '" y="' + (y + 18) + '" width="34" height="0"/>'
      : '<g class="pf-gl" transform="translate(' + (x - 22.8) + ',' + (y - 22.8) + ') scale(1.9)" ' +
        'stroke-width="1.15">' + n.g + '</g>';
    return '<g class="pf-node" id="pfN_' + n.k + '">' +
      '<circle class="pf-ring" cx="' + x + '" cy="' + y + '" r="' + PF_R + '"/>' + inner +
      '<text class="pf-nlab" id="pfNL_' + n.k + '" x="' + x + '" y="' + (y + PF_R + 20) +
      '" text-anchor="middle">' + esc(n.label) + '</text></g>';
  }

  function pfFlow(f) {
    var p = f.p;
    var d = 'M' + p[0][0] + ' ' + p[0][1] + ' Q' + p[1][0] + ' ' + p[1][1] +
      ' ' + p[2][0] + ' ' + p[2][1];
    var a = pfAt(p, f.at), l = pfAt(p, f.lt);
    return '<g class="pf-arm ' + f.cls + '" id="pfG_' + f.k + '">' +
      '<path class="pf-path" id="pfP_' + f.k + '" d="' + d + '"/>' +
      '<polygon class="pf-arrow" points="-6,-6.5 8,0 -6,6.5" ' +
      'transform="translate(' + a[0].toFixed(1) + ',' + a[1].toFixed(1) + ') rotate(' +
      pfAngle(p, f.at).toFixed(1) + ')"/>' +
      '<g class="pf-lab" id="pfL_' + f.k + '">' +
      '<rect x="' + (l[0] - 31).toFixed(1) + '" y="' + (l[1] - 12).toFixed(1) +
      '" width="62" height="24" rx="12"/>' +
      '<text x="' + l[0].toFixed(1) + '" y="' + (l[1] + 5).toFixed(1) +
      '" text-anchor="middle">—</text></g></g>';
  }

  function pfSvg() {
    return '<svg class="pf-svg" viewBox="0 0 380 434" role="img" ' +
      'aria-label="Power flow between the solar panels, the battery, the grid and the house" ' +
      'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
      PF_FLOWS.map(pfFlow).join('') + PF_NODES.map(pfNode).join('') + '</svg>';
  }

  function pfFig(k, label) {
    return '<div class="pf-fig" id="pfF_' + k + '">' +
      '<div class="k">' + esc(label) + '</div>' +
      '<div class="v mono" id="pfV_' + k + '">—</div>' +
      '<div class="s" id="pfS_' + k + '">—</div></div>';
  }

  /* ---- EV charging from the home battery (energy.py) ----
     The charger is a plain one-button portable, invisible to Home
     Assistant, so the car is inferred from the house load against its
     usual level for that half-hour, and everything here is advice. */
  function loadEv() {
    return GET('/api/energy/ev').then(function (d) {
      D.ev = d && d.available ? d : null;
      if (D.ev) D.ev._at = Date.now();
      paintEvPlan();
      paintCarSheet();
      if (SV && SV.on) { paintEvCard(); paintMusicCard(); paintCarButton(); }
      /* the night screen too — otherwise it waits for the minute tick */
      if (!byId('sleep').hidden) { paintSleepEv(); paintSleepPower(); }
    }, function () { /* keep the last answer */ });
  }

  /* The planner's last answer, unless it's gone stale (backend down) — a
     "charging, lasts until…" card must not sit on the wall for hours. And
     the free window is checked against the panel's own clock, so "Free
     until 2 pm" goes at 2 pm, not up to two minutes later. */
  function evNow() {
    var e = D.ev;
    if (!e || !e._at || Date.now() - e._at > 10 * 60000) return null;
    if (e.free_now && e.free_until && nowMins() >= mins(e.free_until)) return null;
    return e;
  }



  function kw(w) {
    if (w == null) return '–';
    return Math.abs(w) < 50 ? '0' : (Math.abs(w) / 1000).toFixed(1);
  }

  /* one short line: what to do */
  /* ---- the car, as told (energy.py set_car / car_info) ----
     A button on the screensaver and in the battery widget opens one sheet:
     plugged in or not (and at which current), a 10 % slider for how full
     the car is, and what filling it takes — from the house battery, the
     free window, and what the rest would cost from the grid. */
  /* the energy tile's car button: the fewest words that say it */
  function carShort(e) {
    var c = (e && e.car) || {};
    if (c.plugged) return c.amps + ' A' + (c.soc != null ? ' · ' + c.soc + '%' : '');
    if (e && e.detected) return '~' + e.amps_now + ' A';
    return c.soc != null ? c.soc + '%' : 'Car';
  }

  function carLabel(e) {
    var c = (e && e.car) || {};
    if (c.plugged) return 'Car · ' + c.amps + ' A' + (c.soc != null ? ' · ~' + c.soc + '%' : '');
    if (e && e.detected) return 'Car · looks plugged in (~' + e.amps_now + ' A)';
    return 'Car · not plugged in' + (c.soc != null ? ' · ~' + c.soc + '%' : '');
  }

  function hrsShort(h) { return h >= 10 ? Math.round(h) + ' h' : h.toFixed(1).replace(/\.0$/, '') + ' h'; }

  function carSheetBody() {
    var e = D.ev || {}, c = e.car || {};
    var amps = (e.options || []).map(function (o) { return o.amps; });
    if (!amps.length) amps = [6, 8, 10];
    var on = c.plugged ? c.amps : 0;
    var seg = '<div class="car-seg">' +
      '<button class="car-opt' + (on === 0 ? ' is-on' : '') + '" data-act="car-plug" data-amps="0">Not plugged in</button>' +
      amps.map(function (a) {
        return '<button class="car-opt' + (on === a ? ' is-on' : '') + '" data-act="car-plug" data-amps="' + a + '">' + a + ' A</button>';
      }).join('') + '</div>' +
      (!c.plugged && e.detected ? '<p class="car-note">Looks plugged in at ~' + esc(e.amps_now) + ' A — tap to confirm.</p>' : '');
    var val = c.soc != null ? Math.min(95, Math.max(5, Math.round(c.soc / 5) * 5)) : 50;
    var slider = '<div class="car-soc"><div class="car-soc-head"><span class="lbl">Car battery</span>' +
      '<span class="car-soc-val mono" id="carSocVal">' + (c.soc != null ? '~' + c.soc + '%' : val + '%?') + '</span></div>' +
      '<input type="range" class="car-range" id="carSoc" min="5" max="95" step="5" value="' + val + '">' +
      '<div class="car-ticks mono">' + [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95].map(function (x) { return '<span>' + (x % 10 ? '·' : x) + '</span>'; }).join('') + '</div>' +
      (c.plugged && c.soc_said != null && c.soc !== Math.round(c.soc_said) ? '<p class="car-note">Rising as it charges.</p>' : '') +
      '</div>';
    var figs = '';
    if (c.to_full_kwh != null) {
      /* three figures, then one short line each — no sentences */
      var hf = c.hours_full || {};
      var at = c.plugged ? c.amps : amps[amps.length - 1];
      var d = c.days_full ? c.days_full[at] : null;
      var time = d != null ? (d <= 1 ? hrsShort(hf[at]) : '~' + Math.ceil(d) + ' days')
        : (hf[at] != null ? hrsShort(hf[at]) : '–');
      var stat = function (k, v, s) {
        return '<div class="car-st"><span class="car-k">' + esc(k) + '</span><span class="car-big mono">' + esc(v) +
          '</span><span class="car-s">' + esc(s) + '</span></div>';
      };
      var cl = c.cloud || {};
      var lines = [];
      lines.push(['Free power', 'up to ' + c.free_day_kwh.toFixed(1) + ' kWh a day', '']);
      lines.push(['House battery', c.battery_kwh > 0 ? c.battery_kwh.toFixed(1) + ' kWh spare' : 'nothing spare', '']);
      var cloudy = c.cloud ? cl.grid_kwh > 0 : c.import_kwh > 0;
      var cloudCost = c.cloud ? cl.cost : c.import_cost;
      lines.push(['If cloudy', cloudy ? '≈ $' + cloudCost.toFixed(2) + ' from the grid' : 'nothing from the grid', cloudy ? 'warn' : 'ok']);
      var bd = c.bands || [];
      if (bd.length) {
        var nb = bd[0], ch = bd.slice(1).filter(function (x) { return x.c < nb.c; })[0];
        lines.push(['Price now', (BAND_TXT[nb.band] || nb.band) + (nb.c > 0 ? ' ' + cents(nb.c) : '') +
          (ch ? ' · ' + (ch.band === 'free' ? 'free' : 'cheaper') + ' from ' + hm(ch.from) : ''), '']);
      }
      if (cl.demand_cost > 0) lines.push(['Peak 4–9 pm', 'unplug — demand charge up to ~$' + cl.demand_cost.toFixed(2), 'warn']);
      figs = '<div class="car-stats">' +
        stat('To full', c.to_full_kwh.toFixed(1) + ' kWh', '') +
        stat('Time', time, 'at ' + at + ' A' + (c.schedule ? ', ' + schedTxt(c.schedule) : '')) +
        stat('All from grid', '$' + c.full_cost.toFixed(2), '') + '</div>' +
        '<div class="car-lines">' + lines.map(function (l) {
          return '<div class="car-line"><span class="car-k">' + esc(l[0]) + '</span>' +
            '<span class="car-v' + (l[2] ? ' is-' + l[2] : '') + '">' + esc(l[1]) + '</span></div>';
        }).join('') + '</div>';
    } else {
      figs = '<p class="car-note">Set how full the car is to see what filling it takes.</p>';
    }
    var warn = carWarnLine(e);
    var be = byEndTxt(c);
    if (be) figs = '<div class="car-lines car-byend"><div class="car-line"><span class="car-k">' + esc(be[0]) + '</span>' +
      '<span class="car-v' + (be[2] ? ' is-ok' : '') + '">' + esc(be[1]) + '</span></div></div>' + figs;
    return seg + (warn ? '<p class="car-warn">' + esc(warn) + '</p>' : '') + slider + figs +
      '<div class="car-test"><button class="btn sm ghost" data-act="car-notify-test">Test phone alert</button></div>';
  }

  /* energy.car_by_end: what the car gains by the end of today's window
     (tomorrow's once it has closed) -> [label, text, full?] or null */
  function byEndTxt(c) {
    var b = c && c.by_end;
    if (!b || (!b.kwh && !b.soc)) return null;
    var k = 'By ' + fmtTime(b.at) + (b.day === 'tomorrow' ? ' tomorrow' : '');
    var add = '+' + b.added_pct + '% · ~' + b.km + ' km';
    var v = b.soc != null ? (b.full ? 'Full' : '~' + b.soc + '%') + ' (' + add + ')' : add;
    return [k, v + (b.told ? '' : ' if it’s on at ' + b.amps + ' A'), !!b.full];
  }

  /* grid prices by time of day (energy.car_info: cloud.parts, bands) */
  var BAND_TXT = { battery: 'house battery', free: 'free', 'off-peak': 'off-peak', shoulder: 'shoulder', peak: 'peak' };
  function cents(c) { return (Math.round(c * 10) / 10).toString().replace(/\.0$/, '') + 'c'; }
  function hm(s) { return s ? fmtTime(s) : ''; }
  /* daytime, car on: the cloud / rain heads-up in one line */
  /* stopping before the free window is a pause: back on from its start */
  function carPauseTxt(c) {
    var pz = c && c.pause;
    if (!pz) return '';
    return 'Off ' + fmtTime(pz.from) + '–' + fmtTime(pz.to) + ', then on till ' + fmtTime(pz.until) +
      (pz.until === pz.free_until ? ' (free)' : '');
  }
  function carWarnLine(e) {
    var o = evOutlook(e), c = o && o.car;
    if (!c || !e.detected) return '';
    if (!c.ok) return c.pause ? carPauseTxt(c) : c.stop_by ? 'Unplug by ' + fmtTime(c.stop_by) : 'Unplug now — tonight needs the battery';
    if (c.rain_near) return 'Rain nearby';
    if (c.sun_short_now) return 'Sun not covering it right now';
    if (c.sun_short_at) return 'Sun drops below it ~' + fmtTime(c.sun_short_at);
    return '';
  }

  function openCarSheet() {
    openSheet('<div id="carSheetBody">' + carSheetBody() + '</div>', { title: 'The car' });
    loadEv();
  }

  function paintCarSheet() {
    var host = byId('carSheetBody');
    if (!host) return;
    var focus = document.activeElement && document.activeElement.id === 'carSoc';
    if (!focus) host.innerHTML = carSheetBody();
  }

  function carSend(body) {
    return api('POST', '/api/energy/car', body).then(function () { return loadEv(); }, function (err) {
      toast(err.message || 'Couldn’t save that');
    });
  }

  function paintCarButton() {
    var b = byId('svCar');
    if (!b) return;
    var e = evNow();
    if (!e) { b.hidden = true; return; }
    b.textContent = carLabel(e);
    b.classList.toggle('is-on', !!(e.car && e.car.plugged) || !!e.detected);
    b.hidden = false;
  }

  /* ---- the day ahead (energy.py outlook): where the battery ends up by
     sunset on the forecast sun and the usual load, and what that leaves for
     tonight. Only while that evening is still ahead. ---- */
  function evOutlook(e) {
    var o = e && e.outlook;
    if (!o || !o.evening) return null;
    return nowMins() < mins(o.evening) ? o : null;
  }

  function hrsTxt(h) {
    return h >= 2 ? Math.round(h) + ' h' : (Math.round(h * 2) / 2) + ' h';
  }

  function olTonight(t) {
    if (!t || t.amps == null) return 'no car tonight';
    if (t.all_night) return t.amps + ' A all night';
    return t.amps + ' A for ~' + hrsTxt(t.hours);
  }

  function olLine(o) {
    if (o.low_at) return 'Down to reserve by ' + fmtTime(o.low_at) + ' — the house will import';
    if ((evNow() || {}).car_schedule) {
      return '~' + o.soc + '% by ' + fmtTime(o.evening) + ' · ' + Math.max(0, o.tonight.spare_kwh).toFixed(0) + ' kWh spare tonight';
    }
    return '~' + o.soc + '% by ' + fmtTime(o.evening) + ' · tonight ' + olTonight(o.tonight);
  }

  /* the car on its own schedule (10 am–3 pm): "12 to 3" from "10:00-15:00" */
  function schedTxt(w) {
    var p = String(w || '').split('-');
    return p.length === 2 ? fmtTime(p[0]) + '–' + fmtTime(p[1]) : '';
  }

  /* how long the car can charge today before tonight is short, if plugged
     in for the rest of its window (energy.outlook car_window) */
  /* Overnight on the battery: offered only when tonight's usual (nights of
     like temperature, so aircon nights count) leaves room for a slow charge */
  function overnightOffer(e, opt) {
    if (!opt || !opt.hours) return 'Car: not tonight — next charge ' + schedTxt(e.car_schedule);
    return 'Car: ' + carNightTxt(opt.amps, opt.all_night, opt.hours, opt.stop_by) +
      (opt.pct != null ? ' (+' + opt.pct + '%)' : '');
  }

  /* The car overnight only ever gets what the house won't need: say so, or
     "6 A for 2 h" next to "lasts the night" reads like a contradiction. */
  function carNightTxt(amps, allNight, hours, stopBy) {
    if (allNight) return amps + ' A all night — the battery still lasts';
    return amps + ' A for ~' + hrsTxt(hours) + (stopBy ? ' (stop by ' + fmtTime(stopBy) + ')' : '') +
      ' — that uses up tonight’s spare';
  }

  function carWindowTxt(e, o) {
    var w = o && o.car_window;
    var end = String(e.car_schedule).split('-')[1];
    if (!w && nowMins() >= mins(end) && o && o.tonight) {
      var t = o.tonight;
      return t.amps == null ? 'Car: not tonight — next charge ' + schedTxt(e.car_schedule) + ' tomorrow'
        : 'Car: ' + carNightTxt(t.amps, t.all_night, t.hours);
    }
    if (!w) {
      return nowMins() < mins(String(e.car_schedule).split('-')[1]) && nowMins() >= mins(String(e.car_schedule).split('-')[0])
        ? '' : 'Car: next charge ' + schedTxt(e.car_schedule) + (nowMins() >= mins(String(e.car_schedule).split('-')[1]) ? ' tomorrow' : '');
    }
    if (w.ok) return 'Car: fine to charge at ' + w.amps + ' A ' + (w.from !== o.at ? 'from ' + fmtTime(w.from) + ' ' : '') + 'until ' + fmtTime(w.until);
    if (w.stop_by) return 'Car: charge at ' + w.amps + ' A until ~' + fmtTime(w.stop_by) + ', then unplug';
    return 'Car: don’t charge today — tonight needs the battery';
  }

  function olBusyLine(o) {
    if (!o.busy) return '';
    var b = o.busy;
    return 'If the extra ' + o.extra_kw.toFixed(1) + ' kW keeps going: ' +
      (b.low_at ? 'reserve by ' + fmtTime(b.low_at) : '~' + b.soc + '% · tonight ' + olTonight(b.tonight));
  }

  function carBtnHtml(e) {
    return '<button class="btn sm evx-carbtn' + ((e.car && e.car.plugged) || e.detected ? ' is-on' : '') +
      '" data-act="car-open">' + esc(carLabel(e)) + '</button>';
  }

  /* The forecast under the power flow, one labelled line each:
       Battery tonight — where it starts the evening and whether it lasts
       Car now / Car today — only while there is something to do right now
       Car tonight — can it charge overnight on the battery, at what current
       Car by … — how full it'll be by the end of its next charging window
       Tomorrow, Last night.
     The detail (km, the slider, costs) lives behind the car button. */

  /* energy.tonight_plan: always there once the battery level is known */
  function tonightOf(e) { return (e && e.tonight) || null; }

  function batteryTonightRow(e, o) {
    if (o && o.low_at) return ['warn', 'Down to reserve by ' + fmtTime(o.low_at) + ' today — the house will import'];
    var n = tonightOf(e);
    if (!n) return null;
    var pre = '';
    if (!n.from_now) {
      pre = o && o.full_at && nowMins() < mins(o.full_at)
        ? 'Full by ~' + fmtTime(o.full_at) + ' · '
        : '~' + n.soc + '% at ' + fmtTime(n.from) + (n.basis === 'sun' && n.soc < 100 ? ' or more' : '') + ' · ';
    }
    var end = fmtTime(n.until), off = e.detected ? ' with the car off' : '';
    if (n.state === 'short') return ['warn', pre + 'runs out ' + runsOutTxt(n) + off, 'Then the house buys from the grid until ' + end];
    if (n.state === 'maybe') {
      return ['warn', pre + 'could be close' + off,
        'Should just reach ' + end + ', but on a heavy night it runs out from ~' + fmtTime(n.early)];
    }
    return ['ok', pre + 'should last till ' + end + off,
      '~' + Number(n.left_kwh || 0).toFixed(0) + ' kWh left on a usual night, ~' + Math.max(0, n.spare_kwh).toFixed(0) + ' on a heavy one'];
  }

  /* "between 11:30 pm and 2:00 am"; open-ended when a light night makes it */
  function runsOutTxt(n) {
    if (!n.late) return 'from ~' + fmtTime(n.early || n.runs_out);
    if (n.early === n.late) return '~' + fmtTime(n.late);
    return 'between ' + fmtTime(n.early) + ' and ' + fmtTime(n.late);
  }

  /* Can the car charge tonight on the battery, and at what current? */
  function carTonightRow(e) {
    var n = tonightOf(e);
    if (!n || !n.cars || !n.cars.length) return null;
    var cars = n.cars.slice().sort(function (x, y) { return x.amps - y.amps; });
    var start = n.from_now ? '' : ' from ' + fmtTime(n.from);
    if (n.spare_kwh <= 0.3) {
      return ['warn', 'No — the house may need all of the battery tonight' +
        (e.car_schedule ? ' · charge ' + schedTxt(e.car_schedule) + ' instead' : ''), ''];
    }
    var low = cars[0], top = cars[cars.length - 1];
    var put = function (c) {
      return 'Puts ~' + c.car_kwh.toFixed(1) + ' kWh in the car' + (c.pct != null ? ' (+' + c.pct + '%)' : '') +
        ' and still leaves enough for a heavy night in the house' +
        (e.car_schedule ? ' · override the car’s ' + schedTxt(e.car_schedule) + ' timer to start it' : '');
    };
    if (top.all_night) return ['ok', 'Yes — even ' + top.amps + ' A all night' + start, put(top)];
    var sub = put(low);
    return ['ok', 'Yes' + (start ? ',' + start : '') + ': ' + cars.map(function (c) {
      return c.all_night ? c.amps + ' A all night' : c.amps + ' A till ~' + fmtTime(c.stop_by);
    }).join(' · '), sub];
  }

  /* the car's line on the screensaver: the fewest words */
  function carTonightShort(e) {
    var n = tonightOf(e);
    if (!n || !n.cars || !n.cars.length) return '';
    if (n.spare_kwh <= 0.3) return 'Car tonight: not on the battery';
    var fits = n.cars.filter(function (c) { return c.all_night; });
    if (fits.length) return 'Car tonight: OK at ' + Math.max.apply(null, fits.map(function (c) { return c.amps; })) + ' A all night';
    var low = n.cars.slice().sort(function (x, y) { return x.amps - y.amps; })[0];
    return 'Car tonight: ' + low.amps + ' A till ~' + fmtTime(low.stop_by);
  }

  /* Something to do with the car right now, or null: it's on, it should
     go on now (battery full and spilling), or its window is still open. */
  function carNowRow(e, o) {
    var sug = (e.options || []).filter(function (x) { return x.amps === e.suggest; })[0];
    if (e.detected) {
      var c = o && o.car;
      if (c) {
        if (c.ok) return ['Car now', 'ok', 'Charging ' + c.amps + ' A · fine until ' + fmtTime(c.until)];
        if (c.pause) return ['Car now', 'warn', carPauseTxt(c)];
        if (c.stop_by) return ['Car now', 'warn', 'Charging ' + c.amps + ' A · unplug by ' + fmtTime(c.stop_by)];
        return ['Car now', 'warn', 'Unplug now — tonight needs the battery'];
      }
      if (e.free_now) return ['Car now', 'ok', 'Free power until ' + fmtTime(e.free_until)];
      if (e.solar_now) return ['Car now', 'ok', 'Charging ~' + e.amps_now + ' A on the sun'];
      if (sug && sug.all_night) return ['Car now', 'ok', 'Charging ~' + e.amps_now + ' A · fine all night'];
      if (sug && sug.hours) return ['Car now', 'warn', 'Charging ~' + e.amps_now + ' A · stop by ' + fmtTime(sug.stop_by)];
      return ['Car now', 'warn', 'Unplug — the house needs the battery tonight'];
    }
    if (e.free_now) return ['Car now', 'ok', 'Free power until ' + fmtTime(e.free_until) + ' — plug in at ' + e.suggest + ' A'];
    if (o && o.charge_now) return ['Car now', 'ok', 'Plug in now at ' + o.charge_now.amps + ' A — the battery fills anyway'];
    var w = o && o.car_window;
    if (w) {
      if (w.ok) return ['Car today', 'ok', 'Fine to charge at ' + w.amps + ' A ' +
        (w.from !== o.at ? 'from ' + fmtTime(w.from) + ' ' : '') + 'until ' + fmtTime(w.until)];
      if (w.stop_by) return ['Car today', 'warn', 'Charge at ' + w.amps + ' A until ~' + fmtTime(w.stop_by) + ', then unplug'];
      return ['Car today', 'warn', 'Don’t charge today — tonight needs the battery'];
    }
    return null;
  }

  /* energy.night_patterns tags ("Avg +21%", "Weekends +45%", "12am–1am +0.4
     kWh") as one plain sentence under the last-night line */
  function patternsTxt(pats) {
    var bits = (pats || []).map(function (p) {
      var m;
      if ((m = /^Avg ([+-]\d+)%$/.exec(p))) return m[1] + '% on average';
      if ((m = /^(Weekends|Warm nights) ([+-]\d+)%$/.exec(p))) return m[2] + '% on ' + m[1].toLowerCase();
      if ((m = /^(\S+) ([+-][\d.]+) kWh$/.exec(p))) return 'worst ' + m[1];
      return p;
    });
    return bits.length ? 'House use against the plan: ' + bits.join(', ') : '';
  }

  function evPlanHtml() {
    var e = evNow();
    if (!e) return '';
    var o = evOutlook(e), rows = [];
    var bt = batteryTonightRow(e, o);
    if (!bt) {                                // no battery level yet: the saver's line
      var sl = saverLines(), night = sl && sl.night ? sl.night.replace(/^Battery /, '') : '';
      if (night) bt = [/runs (out|low)/i.test(night) ? 'warn' : 'ok', night.charAt(0).toUpperCase() + night.slice(1)];
    }
    if (bt) rows.push(['Battery tonight', bt[0], cap1(bt[1]), '', bt[2]]);
    var now = carNowRow(e, o), tn = carTonightRow(e), btn = carBtnHtml(e);
    if (now) { rows.push([now[0], now[1], now[2], btn]); btn = ''; }
    /* charging already at night: "Car now" has it, tonight is now */
    if (tn && !(e.detected && tonightOf(e).from_now)) { rows.push(['Car tonight', tn[0], tn[1], btn, tn[2]]); btn = ''; }
    if (btn) rows.push(['Car', '', 'Tap the car to say if it’s plugged in', btn]);
    var be = (e.car && (e.car.plugged || e.detected)) ? byEndTxt(e.car) : null;
    if (be) rows.push(['Car ' + be[0].charAt(0).toLowerCase() + be[0].slice(1), be[2] ? 'ok' : '', be[1], '']);
    var t = e.tomorrow;
    if (t && t.ratio != null) {
      rows.push([t.day === 'today' ? 'Today' : 'Tomorrow', t.dull ? 'warn' : '',
        'Sun ~' + Math.round(t.ratio * 100) + '% of usual' +
        (e.until && e.until_reason === 'solar' ? ' · covers the house from ' + fmtTime(e.until) : ''), '']);
    }
    var n = e.last_night, pats = e.patterns || [];
    if (n && n.enough_data && n.left_planned_kwh != null && n.left_kwh != null) {
      rows.push(['Last night', n.left_kwh < n.left_planned_kwh - 1 ? 'warn' : '',
        'Planned ' + n.left_planned_kwh.toFixed(1) + ' kWh left by morning, had ' + n.left_kwh.toFixed(1) +
        (n.car_kwh >= 0.5 ? ' (the car took ' + n.car_kwh.toFixed(1) + ')' : ''), '', patternsTxt(pats)]);
    }
    var ck = e.check;                          // energy.calibrate: past nights replayed
    if (ck && ck.nights) {
      rows.push(['How accurate', '', 'Out by ~' + Number(ck.off_kwh).toFixed(1) + ' kWh a night, on average', '',
        'Checked against your last ' + ck.nights + ' nights. The old way was out by ~' + Number(ck.old_off_kwh).toFixed(1) + ' kWh']);
    }
    return '<div class="ev-plan evr">' + rows.map(function (r) {
      return '<div class="evr-row"><span class="evr-k">' + esc(r[0]) + '</span>' +
        '<span class="evr-v' + (r[1] ? ' is-' + r[1] : '') + '">' + esc(r[2]) +
        (r[4] ? '<span class="evr-sub">' + esc(r[4]) + '</span>' : '') + '</span>' +
        '<span class="evr-r">' + r[3] + '</span></div>';
    }).join('') + '</div>';
  }

  function cap1(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  /* ---- battery and power, on the screensaver and the sleep screen ---- */
  function powerSummary() {
    var t = solarTile();
    if (!t) return null;
    var f = solarFlow(t);
    if (f.dead) return null;
    var e = evNow();
    var line = '', line2 = '';
    var o = evOutlook(e);
    if (o) {
      line = (e.free_now ? 'Free power until ' + fmtTime(e.free_until) + ' · ' : '') + olLine(o);
      line2 = olBusyLine(o);
    } else if (e && e.available_kwh != null) {
      if (e.free_now) line = 'Free power until ' + fmtTime(e.free_until);
      else if (e.solar_now) line = 'Running on solar';
      else {
        /* e.until is when the sun (or free power) takes over — it moves with
           the forecast, not with the battery. The battery's own figure is
           what's spare, or when it runs low if it won't make it. */
        var to = (e.until_reason === 'free power' ? 'free power at ' : 'the sun at ') + fmtTime(e.until);
        if (e.house_runs_out) {
          line = 'Runs low ~' + fmtTime(e.house_runs_out) + ' at the usual' +
            (e.plan_kw != null ? ' ~' + e.plan_kw.toFixed(1) + ' kW' : '') + ' — short of ' + to;
          if (e.live_kw != null) {
            line2 = 'At the current ' + e.live_kw.toFixed(1) + ' kW: ' +
              (e.house_runs_out_now ? 'lasts until ~' + fmtTime(e.house_runs_out_now) : 'lasts until ' + to);
          }
        }
        else if (e.spare_kwh != null && e.spare_kwh <= 0.3) line = 'Just lasts until ' + to + ' · nothing spare';
        else line = 'Lasts until ' + to + ' · ' + Math.max(0, e.spare_kwh).toFixed(0) + ' kWh spare';
      }
    }
    var grid = f.exporting ? 'out ' + kw(f.grid) : (f.importing ? 'in ' + kw(-f.grid) : '0');
    return { f: f, line: line, line2: line2, grid: grid };
  }

  /* The black screen keeps to four things: the battery and the live flows,
     how long tonight lasts on the usual load, and how long the car can
     charge before tonight is short. When the car card on the right is up
     it already answers the car question, so that line steps aside. */
  function saverLines() {
    var p = powerSummary();
    if (!p) return null;
    var e = evNow(), o = evOutlook(e), night = '', car = '';
    var bt = e && batteryTonightRow(e, o);
    if (bt) {
      night = 'Battery ' + bt[1].charAt(0).toLowerCase() + bt[1].slice(1);
      var cn = carNowRow(e, o);
      car = cn ? 'Car: ' + cn[2] : carTonightShort(e);
    } else if (e && o) {
      var t = o.tonight || {};
      if (o.low_at) night = 'Battery runs out ~' + fmtTime(o.low_at) + ' today';
      else if (t.spare_kwh != null && t.spare_kwh < 0) {
        night = 'Battery runs out ~' + (t.runs_out ? fmtTime(t.runs_out) : 'before the sun') + ' tonight · ' +
          (o.full_at ? 'full ~' + fmtTime(o.full_at) : '~' + o.soc + '% at ' + fmtTime(o.evening));
      } else {
        night = 'Battery lasts the night · ' + (o.full_at ? 'full ~' + fmtTime(o.full_at) : '~' + o.soc + '% at ' + fmtTime(o.evening)) +
          (t.spare_kwh != null ? ' · ' + Math.max(0, t.spare_kwh).toFixed(0) + ' kWh spare' : '');
      }
      car = e.car_schedule ? carWindowTxt(e, o)
        : (t.amps == null ? 'Car: no spare tonight — charge free in the window'
          : 'Car tonight: ' + (t.all_night ? t.amps + ' A all night' : t.amps + ' A for ~' + hrsTxt(t.hours)));
    } else if (e && e.available_kwh != null) {
      var to = (e.until_reason === 'free power' ? 'free power at ' : 'the sun at ') + fmtTime(e.until);
      if (e.free_now) night = 'Free power until ' + fmtTime(e.free_until);
      else if (e.solar_now) night = 'Running on solar';
      else if (e.house_runs_out) {
        night = 'Battery runs out ~' + fmtTime(e.house_runs_out) + ' at the usual' +
          (e.plan_kw != null ? ' ~' + e.plan_kw.toFixed(1) + ' kW' : '') + ' — short of ' + to;
      } else {
        night = 'Battery lasts the night — until ' + to + (e.spare_kwh != null ? ' · ' + Math.max(0, e.spare_kwh).toFixed(0) + ' kWh spare' : '');
      }
      var sug = (e.options || []).filter(function (x) { return x.amps === e.suggest; })[0];
      if (e.car_schedule && !e.free_now && !e.solar_now) car = overnightOffer(e, sug);
      else if (e.car_schedule) car = '';
      else if (!e.free_now && !e.solar_now) {
        car = !sug || !sug.hours ? 'Car: no spare tonight'
          : (sug.all_night ? 'Car: ' + sug.amps + ' A all night' : 'Car: ' + sug.amps + ' A for ~' + hrsTxt(sug.hours) + ' · stop by ' + fmtTime(sug.stop_by));
      }
    }
    if (evCardState()) car = '';
    return { f: p.f, grid: p.grid, night: night, car: car };
  }

  function paintPowerCard() {
    var host = byId('svPower');
    if (!host) return;
    var p = saverLines();
    if (!p) { host.hidden = true; return; }
    var pct = p.f.pct != null ? Math.round(p.f.pct) : null;
    if (studioLook()) {
      /* labels over numbers, then one status line each for tonight and the car */
      var f = p.f;
      var st = function (k, v, u) {
        return '<div class="svs-st"><span class="svs-k">' + k + '</span><span class="svs-v mono">' + v +
          '<span class="svs-u">' + u + '</span></span></div>';
      };
      var gk = f.exporting ? 'Grid out' : (f.importing ? 'Grid in' : 'Grid');
      var bad = /runs (out|low)|reserve|close/i.test(p.night);
      host.innerHTML = '<div class="svs-row">' + st('Battery', pct != null ? pct : '–', '%') +
        st('Solar', kw(f.pv), 'kW') + st('House', kw(f.load), 'kW') +
        st(gk, f.exporting || f.importing ? kw(Math.abs(f.grid)) : '0.0', 'kW') + '</div>' +
        (p.night ? '<div class="svs-line"><span class="svs-dot' + (bad ? ' is-warn' : '') + '"></span>' +
          esc(p.night) + '</div>' : '') +
        (p.car ? '<div class="svs-line"><span class="svs-dot is-car"></span>' + esc(p.car.replace(/^Car: /, 'Car · ')) + '</div>' : '');
      host.hidden = false;
      return;
    }
    host.innerHTML = '<div class="svp-row">' +
      '<span class="svp-bat mono">' + (pct != null ? pct + '%' : '–') + '</span>' +
      '<span class="svp-bar"><i style="width:' + (pct || 0) + '%"></i></span>' +
      '<span class="svp-figs mono">Solar ' + kw(p.f.pv) + ' · House ' + kw(p.f.load) + ' · Grid ' + p.grid + ' kW</span></div>' +
      (p.night ? '<div class="svp-line">' + esc(p.night) + '</div>' : '') +
      (p.car ? '<div class="svp-line">' + esc(p.car) + '</div>' : '');
    host.hidden = false;
  }

  function paintSleepPower() {
    var host = byId('sleepPower');
    if (!host) return;
    var p = saverLines();
    if (!p) { host.hidden = true; return; }
    var pct = p.f.pct != null ? Math.round(p.f.pct) + '%' : '–';
    host.textContent = 'Battery ' + pct + (p.night ? ' · ' + p.night : '');
    host.hidden = false;
  }

  function paintEvPlan() {
    var host = byId('evPlan');
    if (host) host.innerHTML = evPlanHtml();
  }

  /* What's playing, on the screensaver: one line per Sonos group that is
     actually playing (rooms playing together are one), with the art. */
  function paintMusicCard() {
    var host = byId('svMusic');
    if (!host) return;
    var list = mediaTiles();
    var groups = list.length ? sonosGroups(list).filter(function (g) {
      return g.some(function (t) { return t.attrs && t.attrs.playing; });
    }).slice(0, 2) : [];
    if (!groups.length) { host.hidden = true; host.innerHTML = ''; return; }
    host.innerHTML = groups.map(function (g) {
      var t = g.filter(function (x) { return x.attrs && x.attrs.playing; })[0] || g[0];
      var a = t.attrs || {};
      return '<div class="svm-row">' +
        '<span class="svm-art">' + (a.entity_picture
          ? '<img src="' + esc(a.entity_picture) + '" alt="" onerror="this.remove()">' : '') +
        ICON.playlist + '</span>' +
        '<span class="svm-txt"><span class="svm-t">' + esc(a.title || a.source || 'Playing') + '</span>' +
        '<span class="svm-a">' + esc([a.artist, groupName(g)].filter(Boolean).join(' · ')) + '</span></span></div>';
    }).join('');
    host.hidden = false;
  }

  /* The screensaver card (and a dimmer line on the night sleep screen):
     what matters from across the room, with ONE time on it. */
  function evCardState() {
    var e = evNow();
    if (!e) return null;
    var o = evOutlook(e);
    if (!e.detected && e.surplus && !e.free_now) {
      return { cls: 'is-ok', k: 'Solar to spare · battery full', big: 'Good time to charge the car',
               sub: e.surplus.spare_kw.toFixed(1) + ' kW going to the grid — plug in at ' + e.surplus.amps + ' A' };
    }
    if (!e.detected && o && o.charge_now && !e.free_now) {
      return { cls: 'is-ok', k: 'Battery full by ' + fmtTime(o.full_at), big: 'Charge the car now at ' + o.charge_now.amps + ' A',
               sub: 'Still ~' + o.charge_now.soc + '% by sunset — tonight covered' };
    }
    if (!e.detected || e.available_kwh == null) return null;
    /* the battery % lives in the power line beside the clock — once */
    var head = 'EV charging · ~' + e.amps_now + ' A';
    var swap = e.switch ? 'Switch to ' + e.suggest + ' A — unplug, press, plug in' : '';
    if (e.free_now) {
      return { cls: 'is-ok', k: head, big: 'Free power until ' + fmtTime(e.free_until),
               sub: e.switch ? 'Set ' + e.suggest + ' A — unplug, press, plug in' : '' };
    }
    if (o && o.car) {
      var c = o.car;
      var sky = (c.rain_near ? 'Rain within 25 km' : '') +
        (c.sun_short_now ? (c.rain_near ? ' · ' : '') + 'sun not covering it now' :
          (c.sun_short_at ? (c.rain_near ? ' · ' : '') + 'sun drops below it ~' + fmtTime(c.sun_short_at) : ''));
      var ct = c.tonight || {};
      var more = e.car_schedule ? 'tonight still covered' : (ct.amps == null ? 'then stop for tonight'
        : (ct.all_night ? 'then ' + ct.amps + ' A all night' : 'then ' + ct.amps + ' A for ~' + hrsTxt(ct.hours) + ' more'));
      if (c.ok) return { cls: c.rain_near ? '' : 'is-ok', k: head,
                         big: e.car_schedule && c.until ? 'Fine until ' + fmtTime(c.until) + ' ✓' : 'Fine until sunset ✓',
                         sub: '~' + c.soc + '% by ' + fmtTime(c.evening) + ' · ' + more, sub2: sky };
      if (c.pause) return { cls: 'is-warn', k: head, big: 'Off ' + fmtTime(c.pause.from) + '–' + fmtTime(c.pause.to),
                            sub: 'then on till ' + fmtTime(c.pause.until) + (c.pause.until === c.pause.free_until ? ' (free power)' : ''), sub2: sky };
      return { cls: 'is-warn', k: head, big: c.stop_by ? 'Unplug by ' + fmtTime(c.stop_by) : 'Unplug now',
               sub: 'to keep tonight covered' + (c.stop_by ? '' : ' — the battery is needed'), sub2: sky };
    }
    if (e.solar_now) return { cls: 'is-ok', k: head, big: 'Running on solar', sub: '' };
    var cur = e.now;
    if (!cur) return null;                       // a step the planner doesn't know
    if (cur.all_night) {
      return { cls: 'is-ok', k: head, big: 'Fine until ' + fmtTime(e.until) + ' ✓', sub: e.caution_short || '' };
    }
    if (e.afternoon_sun) {
      /* there's sun still to come today that isn't counted: a time, not an alarm */
      return { cls: '', k: head, big: cur.stop_by ? 'For now: stop by ' + fmtTime(cur.stop_by) : 'Check again after sunset',
               sub: 'Today’s remaining sun isn’t counted — firmer after sunset.' };
    }
    return { cls: 'is-warn', k: head,
             big: cur.stop_by ? 'Stop charging by ' + fmtTime(cur.stop_by) : 'Unplug — not enough battery',
             sub: swap, sub2: e.caution_short || '' };
  }

  function evCardHtml(c) {
    return '<span class="ev-k">' + esc(c.k) + '</span><span class="ev-big">' + esc(c.big) + '</span>' +
      (c.sub ? '<span class="ev-sub">' + esc(c.sub) + '</span>' : '') +
      (c.sub2 ? '<span class="ev-sub ev-sub-c">' + esc(c.sub2) + '</span>' : '');
  }

  function paintEvCard() {
    var host = byId('svEv');
    if (!host) return;
    var c = evCardState();
    var mus = byId('svMusic');
    if (mus) mus.classList.toggle('is-compact', !!c);      // both fit: the music shrinks
    if (!c) { host.hidden = true; return; }
    host.className = 'sv-ev ' + c.cls;
    host.innerHTML = evCardHtml(c);
    host.hidden = false;
  }

  function paintSleepEv() {
    var host = byId('sleepEv');
    if (!host) return;
    var c = evCardState();
    if (!c || c.k.indexOf('EV charging') !== 0) { host.hidden = true; return; }   // the car only, at night
    host.className = 'sleep-ev ' + c.cls;
    host.innerHTML = evCardHtml(c);
    host.hidden = false;
  }

  /* The Studio energy panel's flow: the same hub layout as the energy tile,
     full size, with each node's figure beside it and the kW on every live
     arm. Redrawn on each poll. */
  function hubFlow(f) {
    var W = 400, H = 380, R = 34, c = [200, 190];
    var N = { s: [200, 50], h: [200, 330], b: [60, 190], g: [340, 190] };
    function cut(a, b, ra, rb) {
      var dx = b[0] - a[0], dy = b[1] - a[1], L = Math.sqrt(dx * dx + dy * dy) || 1;
      return 'M' + (a[0] + dx * ra / L).toFixed(1) + ' ' + (a[1] + dy * ra / L).toFixed(1) +
        ' L' + (b[0] - dx * rb / L).toFixed(1) + ' ' + (b[1] - dy * rb / L).toFixed(1);
    }
    var dead = f.dead;
    function arm(n, out, w, cls) {
      var live = !dead && w != null && w > W_DEAD;
      var d = out ? cut(c, N[n], 0, R + 4) : cut(N[n], c, R + 4, 0);
      var mx = (c[0] + N[n][0]) / 2, my = (c[1] + N[n][1]) / 2;
      var vert = N[n][0] === c[0];
      return '<path class="hf-path" d="' + d + '"/>' +
        (live ? '<path class="hf-live ' + cls + '" d="' + d + '"/>' +
          '<text class="hf-kw" x="' + (vert ? mx + 12 : mx) + '" y="' + (vert ? my + 5 : my - 12) +
          '" text-anchor="' + (vert ? 'start' : 'middle') + '">' + esc(kwUnit(w)) + '</text>' : '');
    }
    function node(k, g, on, cls) {
      var p = N[k];
      return '<g class="hf-node ' + cls + (on ? ' is-on' : '') + '"><circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + R + '"/>' +
        (k === 'b' ? g : '<g transform="translate(' + (p[0] - 16.8) + ',' + (p[1] - 16.8) + ') scale(1.4)">' + g + '</g>') + '</g>';
    }
    function lab(x, y, k, v, a) {
      return '<text class="hf-k" x="' + x + '" y="' + y + '" text-anchor="' + a + '">' + esc(k) + '</text>' +
        '<text class="hf-v" x="' + x + '" y="' + (y + 22) + '" text-anchor="' + a + '">' + esc(v) + '</text>';
    }
    var b = N.b, pct = f.pct == null ? 0 : Math.max(0, Math.min(100, f.pct)), fh = 24 * pct / 100;
    var bat = '<rect x="' + (b[0] - 11) + '" y="' + (b[1] - 13) + '" width="22" height="28" rx="4"/>' +
      '<path d="M' + (b[0] - 4) + ' ' + (b[1] - 16) + 'h8"/>' +
      '<rect class="hf-fill" x="' + (b[0] - 8) + '" y="' + (b[1] + 12 - fh).toFixed(1) + '" width="16" height="' + fh.toFixed(1) + '" rx="1.5"/>';
    var homeCls = flowLive(f, 'sh') ? 'f-sun' : flowLive(f, 'bh') ? 'f-bat' : 'f-grid';
    var houseW = f.load;
    var batW = f.charging ? f.bat : (f.discharging ? -f.bat : null);
    var gridW = f.exporting ? f.grid : (f.importing ? -f.grid : null);
    return '<svg class="hf" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Power flow" fill="none" ' +
      'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      arm('s', false, f.producing ? f.pv : null, 'f-sun') +
      arm('h', true, houseW, homeCls) +
      arm('b', !f.discharging, batW, f.charging ? 'f-sun' : 'f-bat') +
      arm('g', !f.importing, gridW, f.importing ? 'f-grid' : 'f-sun') +
      '<circle class="hf-hub" cx="' + c[0] + '" cy="' + c[1] + '" r="4"/>' +
      node('s', GLYPH.sun, f.producing, 'is-sun') + node('h', GLYPH.house, false, 'is-home') +
      node('b', bat, f.charging || f.discharging, 'is-bat') + node('g', GLYPH.pylon, f.exporting || f.importing, 'is-grid') +
      lab(N.s[0] + R + 14, N.s[1] - 4, 'Solar', f.pv == null ? '—' : kwUnit(f.pv), 'start') +
      lab(N.h[0] + R + 14, N.h[1] - 4, 'House', f.load == null ? '—' : kwUnit(f.load), 'start') +
      lab(b[0], b[1] + R + 24, 'Battery', f.pct == null ? '—' : Math.round(f.pct) + '%', 'middle') +
      lab(N.g[0], N.g[1] + R + 24, 'Grid', f.exporting ? 'Out' : f.importing ? 'In' : 'Idle', 'middle') +
      '</svg>';
  }

  function solarSheetHtml(t) {
    return '<button class="close-x pf-close" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button>' +
      '<div class="pf-diagram">' + (studioLook() ? '<div id="pfHub"></div>' : pfSvg()) + '</div>' +
      '<div class="pf-side">' +
      '<div class="pf-title">' + esc(t.label || 'Solar') + '</div>' +
      '<div class="pf-figs">' +
      pfFig('pv', 'Solar now') + pfFig('home', 'The house') +
      pfFig('bat', 'Battery') + pfFig('grid', 'Grid') +
      '</div>' +
      '<p class="pf-note" id="pfNote"></p></div>' +
      '<div class="ev-host" id="evPlan">' + evPlanHtml() + '</div>';
  }

  /* Where the house's power is coming from, in words. */
  function homeSources(f) {
    var from = [];
    if (flowLive(f, 'sh')) from.push('the sun');
    if (flowLive(f, 'bh')) from.push('the battery');
    if (flowLive(f, 'gh')) from.push('the mains');
    if (!from.length) return f.load == null ? 'no reading' : 'nothing drawing right now';
    if (from.length === 1) return 'from ' + from[0];
    return 'from ' + from.slice(0, -1).join(', ') + ' and ' + from[from.length - 1];
  }

  function setText(id, s) { var el = byId(id); if (el) el.textContent = s; }

  function setFig(k, value, sub, on) {
    setText('pfV_' + k, value);
    setText('pfS_' + k, sub);
    var box = byId('pfF_' + k);
    if (box) box.classList.toggle('is-on', !!on);
  }

  /* The 15 s poll lands here, not on innerHTML: the arms keep their CSS
     animation phase because their classes and geometry never change — only
     text, opacity and the battery's fill level are touched. */
  function paintSolar() {
    if (!state.solar) return;
    var host = byId('pfCard');
    if (!host) { state.solar = false; return; }
    var t = solarTile();
    if (!t) return;
    var f = solarFlow(t);
    var off = D.ha && D.ha.available === false;

    var hub = byId('pfHub');
    if (hub) hub.innerHTML = hubFlow(f);
    var svgEl = host.querySelector('.pf-svg');
    if (svgEl) svgEl.classList.toggle('is-ghost', f.dead);

    /* An export while the roof is known to be dark is the battery selling,
       not the sun: the arm is the only way out to the grid, so it stays —
       but it takes the battery's colour rather than claiming sunshine. */
    var altSg = f.exporting && f.pv != null && !f.producing;
    PF_FLOWS.forEach(function (arm) {
      var live = !f.dead && flowLive(f, arm.k);
      var g = byId('pfG_' + arm.k);
      if (g) {
        g.classList.toggle('is-live', live);
        if (arm.k === 'sg') g.classList.toggle('is-alt', !!altSg);
      }
      var lab = byId('pfL_' + arm.k);
      if (lab) {
        var txt = lab.querySelector('text');
        if (txt) txt.textContent = kwUnit(f.amount[arm.k]);
      }
    });

    /* battery cell fill: 36 units tall, filled from the bottom */
    var fill = byId('pfFill');
    if (fill) {
      var pct = f.pct == null ? 0 : Math.max(0, Math.min(100, f.pct));
      var h = 36 * pct / 100;
      fill.setAttribute('y', String(232 - h));
      fill.setAttribute('height', String(h));
    }
    setText('pfNL_bat', f.pct == null ? 'Battery' : 'Battery · ' + Math.round(f.pct) + '%');

    var nodeOn = { solar: f.producing, bat: f.charging || f.discharging,
                   grid: f.exporting || f.importing, home: f.load != null && f.load > W_DEAD };
    PF_NODES.forEach(function (n) {
      var el = byId('pfN_' + n.k);
      if (el) {
        el.classList.toggle('is-on', !f.dead && !!nodeOn[n.k]);
        el.classList.toggle('is-chg', n.k === 'bat' && !!f.charging);
      }
    });

    setFig('pv', f.pv == null ? '—' : kwUnit(f.pv),
      f.pv == null ? 'no reading'
        : (f.producing ? (flowLive(f, 'sh') ? kwUnit(f.sh) + ' straight to the house'
                                            : 'all of it going elsewhere')
                       : 'nothing off the roof right now'),
      f.producing);
    setFig('home', f.load == null ? '—' : kwUnit(f.load), homeSources(f), false);
    setFig('bat', f.pct == null ? '—' : Math.round(f.pct) + '%',
      f.charging ? 'charging at ' + kwUnit(f.bat)
        : f.discharging ? 'running the house at ' + kwUnit(f.bat)
        : (f.bat == null && f.pct == null ? 'no reading' : 'resting'),
      f.charging || f.discharging);
    setFig('grid', f.grid == null ? '—' : kwUnit(f.grid),
      f.exporting ? 'exporting' : f.importing ? 'importing' : (f.grid == null ? 'no reading' : 'idle'),
      f.exporting || f.importing);

    var note = byId('pfNote');
    if (note) {
      note.className = 'pf-note' + (f.dead ? ' is-warn' : '');
      note.textContent = f.dead
        ? 'Waiting for the inverter — check the Sungrow integration in Home Assistant.'
        : (off ? 'Home Assistant is offline — this is the last it told us.'
               : (D.ha && D.ha.updated_at ? 'Updated ' + relTime(D.ha.updated_at) : ''));
    }
  }

  function openSolarSheet() {
    var t = solarTile();
    if (!t) return;
    openSheet('<div class="pf" id="pfCard" role="dialog" aria-modal="true" aria-label="Power flow">' +
      solarSheetHtml(t) + '</div>', { raw: true, centre: true });
    state.solar = true;
    paintSolar();
    loadEv();
  }

  /* --------------------------------------------------------------- day view */

  function viewDay() {
    var d = state.cursor;
    return '<div class="stack">' + navHeader(fmtLongDate(d), fmtDMY(d)) +
      '<section class="card" style="flex:1 1 auto"><div class="card-head"><h2 class="lbl">Events</h2>' +
      '<span class="spacer"></span><button class="btn sm" data-act="add-event" data-date="' + esc(d) + '">Add event</button></div>' +
      holidayStrip(d) +
      '<div class="scroll">' + scheduleList(d, true) + '</div></section></div>';
  }

  function navHeader(title, sub) {
    return '<div class="hdr"><button class="btn" data-act="nav" data-delta="-1" aria-label="Previous">' + ICON.left + '</button>' +
      '<button class="btn" data-act="nav" data-delta="1" aria-label="Next">' + ICON.right + '</button>' +
      '<h2>' + esc(title) + '</h2><span class="sub mono">' + esc(sub || '') + '</span>' +
      '<span class="spacer"></span>' +
      '<button class="btn ghost" data-act="nav-today">Today</button></div>';
  }

  /* -------------------------------------------------------------- week view */
  /* The owner's ask: "show the events in their correct time slot, not just
     lumped one under the other". Landscape gets a real time grid — one shared
     vertical axis, blocks placed by start and sized by duration. Portrait
     keeps the stacked day cards below. */

  function viewWeek() {
    var mon = mondayOf(state.cursor);
    var sub = fmtDMY(mon) + ' – ' + fmtDMY(addDays(mon, 6));
    return '<div class="stack">' + navHeader('Week of ' + fmtLongDate(mon), sub) +
      (isPortrait() ? weekStacked(mon) : weekGrid(mon)) + '</div>';
  }

  /* Dinner is the one thing the week is planned around, so it keeps its own
     row under every column in both layouts. */
  function weekDinner(d) {
    var dinner = mealLabel(mealFor(d, 'dinner'));
    return '<div class="k">Dinner</div><div class="v">' +
      (dinner ? esc(dinner) : '<span class="muted2">Not planned</span>') + '</div>';
  }

  /* -------- portrait: unchanged stacked day cards, plus holiday chips ---- */

  function weekStacked(mon) {
    var cols = '';
    var now = nowMins();
    for (var i = 0; i < 7; i++) {
      var d = addDays(mon, i);
      var split = splitHolidays(D.byDate[d] || []);
      var evs = split.rest;
      var body = split.hol.map(function (e) { return holidayChip(e, 'wide'); }).join('');
      body += evs.map(function (e) {
        var past = d < state.today || (d === state.today && e.end && !e.all_day && mins(e.end) < now);
        return '<button class="wk-ev' + (past ? ' is-past' : '') + '" data-act="event" data-id="' + esc(e.id) +
          '" style="' + pstyle(e.person_id) + '">' +
          '<span class="t mono">' + esc(e.all_day ? 'All day' : fmtTimeShort(e.start)) + '</span>' +
          '<span class="n">' + esc(e.title) + '</span></button>';
      }).join('');
      if (!body) body = '<div class="muted2" style="font-size:.8125rem;padding:.25rem">—</div>';
      cols += '<div class="wk-col' + (d === state.today ? ' is-today' : '') + '">' +
        '<div class="wk-head"><span class="wd">' + DOW_SHORT[dowOf(d)] + '</span>' +
        '<span class="dd mono">' + pad2(Number(d.split('-')[2])) + '</span></div>' +
        '<div class="wk-body">' + body + '</div>' +
        '<div class="wk-foot">' + weekDinner(d) + '</div></div>';
    }
    return '<div class="week-grid">' + cols + '</div>';
  }

  /* ---------------------------- landscape: the time grid ----------------- */

  /* The axis is 7am–9pm unless the week runs outside it, in which case it
     grows to cover the earliest start and the latest end. Whole hours only —
     a grid whose ticks read 6:40 is a chart, not a calendar. */
  function weekAxis(mon) {
    var startH = 7, endH = 21;
    for (var i = 0; i < 7; i++) {
      (D.byDate[addDays(mon, i)] || []).forEach(function (e) {
        if (e.all_day || !e.start || isHoliday(e)) return;
        var s = mins(e.start);
        var en = e.end ? mins(e.end) : s + 60;
        if (en <= s) en = 24 * 60;                     // runs to midnight
        startH = Math.min(startH, Math.floor(s / 60));
        endH = Math.max(endH, Math.ceil(en / 60));
      });
    }
    startH = Math.max(0, startH);
    endH = Math.min(24, Math.max(endH, startH + 6));
    return { a: startH * 60, b: endH * 60, hours: endH - startH };
  }

  /* Greedy interval colouring, one overlap cluster at a time. Up to three
     events sit side by side; a cluster that needs a fourth lane keeps its
     first two and folds the rest into a "+N" chip that opens the day peek —
     three 5-rem blocks are readable from the kitchen, five are not. */
  function laneOut(items) {
    var out = [], cluster = [], clusterEnd = -1;

    function flush() {
      if (!cluster.length) { clusterEnd = -1; return; }
      var lanes = [];                                  // lane index -> end minute
      cluster.forEach(function (it) {
        var i = 0;
        while (i < lanes.length && lanes[i] > it.s) i++;
        it.lane = i;
        lanes[i] = it.e;
      });
      if (lanes.length <= 3) {
        cluster.forEach(function (it) { it.lanes = lanes.length; out.push(it); });
      } else {
        var spillS = null, spillE = null, spill = 0;
        cluster.forEach(function (it) {
          if (it.lane < 2) { it.lanes = 3; out.push(it); return; }
          spill++;
          if (spillS === null || it.s < spillS) spillS = it.s;
          if (spillE === null || it.e > spillE) spillE = it.e;
        });
        out.push({ more: spill, lane: 2, lanes: 3, s: spillS, e: spillE });
      }
      cluster = [];
      clusterEnd = -1;
    }

    items.forEach(function (it) {
      if (cluster.length && it.s >= clusterEnd) flush();
      cluster.push(it);
      clusterEnd = Math.max(clusterEnd, it.e);
    });
    flush();
    return out;
  }

  function weekBlocks(date, ax) {
    var split = splitHolidays(D.byDate[date] || []);
    var now = nowMins();
    var items = [];
    split.rest.forEach(function (e) {
      if (e.all_day || !e.start) return;
      var s = mins(e.start);
      var en = e.end ? mins(e.end) : s + 60;
      if (en <= s) en = 24 * 60;
      items.push({ ev: e, s: s, e: en });
    });
    items.sort(function (x, y) { return x.s - y.s || (y.e - y.s) - (x.e - x.s); });

    var span = ax.b - ax.a;
    return laneOut(items).map(function (it) {
      var top = ((Math.max(ax.a, it.s) - ax.a) / span) * 100;
      var hgt = ((Math.min(ax.b, it.e) - Math.max(ax.a, it.s)) / span) * 100;
      var w = 100 / it.lanes;
      var pos = 'top:' + top.toFixed(3) + '%;height:' + Math.max(hgt, 1.4).toFixed(3) +
        '%;left:calc(' + (it.lane * w).toFixed(3) + '% + 1px);width:calc(' + w.toFixed(3) + '% - 3px)';
      if (it.more) {
        return '<button class="wg-more" data-act="peek-day" data-date="' + esc(date) +
          '" style="' + pos + '"><span class="mono">+' + it.more + '</span></button>';
      }
      var e = it.ev;
      var dur = it.e - it.s;
      var past = date < state.today || (date === state.today && it.e < now);
      return '<button class="wg-ev' + (past ? ' is-past' : '') + (dur < 40 ? ' is-tiny' : '') +
        (dur < 75 ? ' is-short' : '') + (it.lanes > 2 ? ' is-narrow' : '') +
        '" data-act="event" data-id="' + esc(e.id) +
        '" style="' + pstyle(e.person_id) + ';' + pos + '">' +
        '<span class="wg-bar"></span>' +
        '<span class="wg-n">' + esc(e.title) + '</span>' +
        '<span class="wg-t mono">' + esc(fmtTimeShort(e.start)) +
        (e.end ? '–' + esc(fmtTimeShort(e.end)) : '') + '</span></button>';
    }).join('');
  }

  function weekGrid(mon) {
    var ax = weekAxis(mon);
    var span = ax.b - ax.a;
    var now = nowMins();

    var head = '<div class="wg-gut"></div>', allday = '<div class="wg-gut lbl">All day</div>';
    var cols = '<div class="wg-axis">', foot = '<div class="wg-gut lbl">Dinner</div>';

    for (var h = ax.a; h <= ax.b; h += 60) {
      var pct = ((h - ax.a) / span) * 100;
      if (h === ax.b) continue;                        // the closing hour needs no label
      cols += '<div class="wg-tick mono" style="top:' + pct.toFixed(3) + '%">' +
        esc(fmtTimeShort(pad2(Math.floor(h / 60)) + ':00')) + '</div>';
    }
    cols += '</div>';

    for (var i = 0; i < 7; i++) {
      var d = addDays(mon, i);
      var isToday = d === state.today;
      var split = splitHolidays(D.byDate[d] || []);

      head += '<div class="wg-hd' + (isToday ? ' is-today' : '') + '">' +
        '<span class="wd">' + DOW_SHORT[dowOf(d)] + '</span>' +
        '<span class="dd mono">' + pad2(Number(d.split('-')[2])) + '</span></div>';

      var chips = split.hol.map(function (e) { return holidayChip(e); }).join('');
      chips += split.rest.filter(function (e) { return e.all_day; }).map(function (e) {
        return '<button class="wg-ad" data-act="event" data-id="' + esc(e.id) +
          '" style="' + pstyle(e.person_id) + '">' + esc(e.title) + '</button>';
      }).join('');
      allday += '<div class="wg-adc' + (isToday ? ' is-today' : '') + '">' + chips + '</div>';

      var nowLine = '';
      if (isToday && now >= ax.a && now <= ax.b) {
        var nowPct = ((now - ax.a) / span) * 100;
        /* The base position is set once in `top`; every crawl after that is a
           transform off this base, so the tick never relays out the column. */
        nowLine = '<div class="wg-now" data-base="' + nowPct.toFixed(3) +
          '" style="top:' + nowPct.toFixed(3) + '%"><span class="wg-now-k"></span></div>';
      }
      cols += '<div class="wg-col' + (isToday ? ' is-today' : '') + '">' +
        weekBlocks(d, ax) + nowLine + '</div>';

      foot += '<div class="wg-ftc' + (isToday ? ' is-today' : '') + '">' + weekDinner(d) + '</div>';
    }

    return '<div class="wg" data-a="' + ax.a + '" data-b="' + ax.b + '" style="--wg-hrs:' + ax.hours + '">' +
      '<div class="wg-head">' + head + '</div>' +
      '<div class="wg-allday">' + allday + '</div>' +
      '<div class="wg-body"><div class="wg-canvas">' + cols + '</div></div>' +
      '<div class="wg-foot">' + foot + '</div></div>';
  }

  /* A week with a 5 am start and an 11 pm finish is taller than the stage, so
     the first paint of that week puts the now line in the middle rather than
     leaving the panel showing the small hours. Only the first paint — after
     that the reader's own scroll position is theirs to keep. */
  function centreWeekOnNow() {
    if (state.wgScrolled) return;
    var body = document.querySelector('.wg-body');
    if (!body) return;
    var over = body.scrollHeight - body.clientHeight;
    if (over <= 2) { state.wgScrolled = true; return; }
    var line = body.querySelector('.wg-now');
    var top = line
      ? line.offsetTop - body.clientHeight / 2
      : 0;
    body.scrollTop = Math.max(0, Math.min(over, top));
    state.wgScrolled = true;
  }

  /* The now line crawls on the same 30 s tick as the rail spine rather than
     waiting for the next full render. */
  function renderWeekNow() {
    var wg = document.querySelector('.wg');
    if (!wg) return;
    var line = wg.querySelector('.wg-now');
    var a = Number(wg.dataset.a), b = Number(wg.dataset.b), now = nowMins();
    if (!line) return;
    if (now < a || now > b) { line.style.display = 'none'; return; }
    line.style.display = '';
    var pct = ((now - a) / (b - a)) * 100;
    var base = Number(line.dataset.base);
    var col = line.parentNode;
    var h = col ? col.clientHeight : 0;
    if (!h || isNaN(base)) { line.style.top = pct.toFixed(3) + '%'; return; }
    line.style.transform = 'translateY(' + (((pct - base) / 100) * h).toFixed(1) + 'px)';
  }

  /* ------------------------------------------------------------- month view */

  function viewMonth() {
    var p = state.cursor.split('-').map(Number);
    var first = p[0] + '-' + pad2(p[1]) + '-01';
    var start = mondayOf(first);
    var cells = '';
    for (var i = 0; i < 42; i++) {
      var d = addDays(start, i);
      var out = Number(d.split('-')[1]) !== p[1];
      var split = splitHolidays(D.byDate[d] || []);
      var evs = split.rest;
      /* the holiday reads as a thin labelled band across the cell and does
         not eat one of the four pills the day gets */
      var shown = split.hol.map(function (e) {
        return '<div class="mo-hol" data-act="event" data-id="' + esc(e.id) + '">' +
          '<span class="g">' + ICON.flag + '</span>' + esc(e.title) + '</div>';
      }).join('');
      shown += evs.slice(0, 4).map(function (e) {
        return '<div class="mo-ev" style="' + pstyle(e.person_id) + '">' +
          (e.all_day ? '' : '<span class="mono">' + esc(fmtTimeShort(e.start)) + '</span> ') +
          esc(e.title) + '</div>';
      }).join('');
      if (evs.length > 4) shown += '<div class="mo-more">+' + (evs.length - 4) + ' more</div>';
      cells += '<button class="mo-cell' + (out ? ' is-out' : '') + (d === state.today ? ' is-today' : '') +
        '" data-act="peek-day" data-date="' + d + '">' +
        '<span class="mo-n mono">' + Number(d.split('-')[2]) + '</span>' + shown + '</button>';
    }
    var dow = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
      .map(function (x) { return '<div>' + x + '</div>'; }).join('');
    /* is-month lets the portrait stylesheet stretch the grid down the page —
       six rows of squares that stop half way up a phone look broken. */
    return '<div class="stack is-month">' + navHeader(MON_LONG[p[1] - 1] + ' ' + p[0], '') +
      '<div class="mo-dow">' + dow + '</div><div class="mo-grid">' + cells + '</div></div>';
  }

  /* A month cell holds four pills at most, so the rest of the day has to live
     somewhere: the first tap opens a peek beside the cell, and only "Open day"
     leaves the month behind. */

  function openDayPeek(date, anchor) {
    var split = splitHolidays(D.byDate[date] || []);
    var evs = split.rest;
    var body = split.hol.map(function (e) { return holidayChip(e, 'wide'); }).join('');
    body += evs.map(function (e) {
      return '<button class="peek-ev" data-act="event" data-id="' + esc(e.id) +
        '" style="' + pstyle(e.person_id) + '">' +
        '<span class="dot"></span>' +
        '<span class="t mono">' + esc(e.all_day ? 'All day' : fmtTime(e.start)) + '</span>' +
        '<span class="n">' + esc(e.title) + '</span></button>';
    }).join('');
    if (!body) body = '<div class="empty" style="padding:.75rem 0">Nothing on — enjoy the quiet.</div>';

    openSheet('<div class="peek" id="peekCard" role="dialog" aria-modal="true">' +
      '<div class="peek-head"><div><div class="peek-dow">' + esc(fmtLongDate(date)) + '</div>' +
      '<div class="peek-date mono">' + esc(fmtDMY(date)) + '</div></div><span class="spacer"></span>' +
      '<button class="close-x" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button></div>' +
      '<div class="peek-body">' + body + '</div>' +
      '<div class="peek-foot"><button class="btn sm primary" data-act="open-day" data-date="' + esc(date) +
      '">Open day</button><span style="flex:1 1 auto"></span>' +
      '<button class="btn sm" data-act="add-event" data-date="' + esc(date) + '">Add event</button></div></div>',
      { raw: true, cls: 'plain' });
    positionPeek(anchor);
  }

  /* Sit under the cell where there is room, above it where there isn't, and
     never off the edge of the screen. */
  function positionPeek(anchor) {
    var el = byId('peekCard');
    if (!el) return;
    var pad = 12;
    var w = el.offsetWidth, h = el.offsetHeight;
    var vw = window.innerWidth, vh = window.innerHeight;
    var left = (vw - w) / 2, top = (vh - h) / 2;
    var r = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
    if (r && r.width) {
      left = r.left + r.width / 2 - w / 2;
      top = r.bottom + 8;
      if (top + h > vh - pad) top = r.top - h - 8;
    }
    el.style.left = Math.max(pad, Math.min(left, vw - w - pad)) + 'px';
    el.style.top = Math.max(pad, Math.min(top, vh - h - pad)) + 'px';
  }

  /* ----------------------------------------------------------- chores view - */

  function viewChores() {
    var ch = D.chores;
    if (!ch || !ch.people) {
      return '<div class="stack"><div class="hdr"><h2>Chores</h2></div>' +
        '<div class="empty">' + waitingCopy('Chores') + '</div></div>';
    }
    var cols = ch.people.map(function (p) {
      var body = (p.chores && p.chores.length)
        ? p.chores.map(function (c) { return choreRow(c, p.id, false); }).join('')
        : '<div class="empty">No chores today — nice one.</div>';
      return '<section class="card person-card" style="' + pstyle(p.id) + '"><div class="card-head">' +
        '<span class="who" style="font-size:1.125rem;font-weight:700;display:flex;align-items:center;gap:.5rem">' +
        personChip(p.id) + '</span>' +
        '<span class="spacer"></span>' + starPips(p.stars_week || 0, 10, true) + '</div>' +
        '<div class="scroll">' + body + '</div>' +
        '<div style="display:flex;gap:.5rem;margin-top:.75rem;padding-top:.75rem;border-top:1px solid var(--hair-2)">' +
        '<button class="btn sm" data-act="redeem" data-person="' + esc(p.id) + '">Redeem stars</button></div>' +
        '</section>';
    }).join('');
    return '<div class="stack"><div class="hdr"><h2>Chores</h2>' +
      '<span class="sub mono">' + esc(fmtDMY(state.today)) + '</span><span class="spacer"></span>' +
      '<button class="btn" data-act="manage-chores">Manage chores</button></div>' +
      '<div class="cols" style="grid-template-columns:repeat(auto-fit,minmax(15rem,1fr))">' +
      cols + '</div></div>';
  }

  /* ------------------------------------------------------------ lists view - */

  function viewLists() {
    var ls = (D.lists && D.lists.lists) || [];
    if (!ls.length) {
      return '<div class="stack"><div class="hdr"><h2>Lists</h2><span class="spacer"></span>' +
        '<button class="btn" data-act="new-list">New list</button></div>' +
        '<div class="empty">No lists yet — make one and start adding.</div></div>';
    }
    var cols = ls.map(function (l) {
      var items = (l.items || []).slice().sort(function (a, b) {
        if (!!a.done !== !!b.done) return a.done ? 1 : -1;
        return (a.id || 0) - (b.id || 0);
      });
      var body = items.length ? items.map(function (it) {
        return '<div class="item' + (it.done ? ' is-done' : '') + '" data-act="item" data-id="' + esc(it.id) +
          '" data-long="item" data-text="' + esc(it.text) + '" role="button" tabindex="0">' +
          '<span class="box">' + ICON.tick + '</span>' +
          '<span class="item-text">' + esc(it.text) + '</span></div>';
      }).join('') : '<div class="empty">Empty — add the first thing.</div>';
      /* Groceries and To-do are the panel's furniture — only lists the family
         made themselves can be held down and removed. */
      var own = l.kind !== 'grocery' && l.kind !== 'todo';
      return '<section class="card"><div class="card-head"><h2 class="lbl' + (own ? ' holdable' : '') + '"' +
        (own ? ' data-long="list" data-id="' + esc(l.id) + '" data-name="' + esc(l.name) + '"' : '') +
        '>' + esc(l.name) + (own ? '<span class="hold-hint">hold to delete</span>' : '') + '</h2>' +
        '<span class="spacer"></span><span class="muted2" style="font-size:.75rem">' +
        items.filter(function (i) { return !i.done; }).length + ' left</span>' +
        (l.kind === 'grocery' ? woolworthsLinkHtml() : '') + '</div>' +
        '<form class="list-add" data-act="add-item" data-list="' + esc(l.id) + '">' +
        '<input class="inp" type="text" placeholder="Add to ' + esc(l.name.toLowerCase()) + '" ' +
        'data-keep="list-' + esc(l.id) + '" autocomplete="off" enterkeyhint="done">' +
        '<button class="btn primary" type="submit" aria-label="Add">' + ICON.plus + '</button></form>' +
        '<div class="scroll">' + body + '</div></section>';
    }).join('');
    return '<div class="stack"><div class="hdr"><h2>Lists</h2>' +
      '<span class="sub">Tick to cross off · hold an item, or your own list’s name, to delete</span>' +
      '<span class="spacer"></span><button class="btn" data-act="new-list">New list</button></div>' +
      '<div class="cols" style="grid-template-columns:repeat(auto-fit,minmax(19rem,1fr))">' +
      cols + '</div></div>';
  }

  /* ------------------------------------------------------------ meals view - */

  function viewMeals() {
    var mp = D.mealplan;
    var mon = (mp && mp.week_start) || mondayOf(state.cursor);
    var days = [];
    for (var i = 0; i < 7; i++) days.push(addDays(mon, i));

    var heads = '<div class="meal-rowlbl"></div>' + days.map(function (d) {
      return '<div class="meal-hd' + (d === state.today ? ' is-today' : '') + '">' +
        '<div class="wd">' + DOW_SHORT[dowOf(d)] + '</div>' +
        '<div class="dd mono">' + pad2(Number(d.split('-')[2])) + '</div></div>';
    }).join('');

    function ingredientsOf(m) {
      if (!m || !m.recipe_id) return null;
      var r = recipeById(m.recipe_id);
      return r && r.ingredients && r.ingredients.length ? r.ingredients : null;
    }

    function row(slot, cls, label) {
      return '<div class="meal-rowlbl"><span class="lbl">' + label + '</span></div>' +
        days.map(function (d) {
          var m = mealFor(d, slot);
          var name = mealLabel(m);
          var hasRecipe = m && m.recipe_id;
          var ing = slot === 'dinner' ? ingredientsOf(m) : null;
          var rec = hasRecipe ? recipeById(m.recipe_id) : null;
          var chips = (rec && slot === 'dinner') ? recipeChips(rec, { quiet: true, noSource: true }) : '';
          return '<div class="meal-cell ' + cls + (hasRecipe ? ' has-recipe' : '') +
            (d === state.today ? ' is-today' : '') + '">' +
            '<button class="meal-pick" data-act="meal" data-date="' + d + '" data-slot="' + slot + '">' +
            /* portrait stacks the grid one day per row, so each cell has to
               name its own day — hidden under the column headings otherwise */
            '<span class="meal-day">' + DOW_SHORT[dowOf(d)] + ' ' +
            pad2(Number(d.split('-')[2])) + '</span>' +
            (name ? '<span class="n' + (hasRecipe ? '' : ' free') + '">' + esc(name) + '</span>'
                  : '<span class="ph">Tap to plan</span>') +
            (chips ? '<span class="meal-meta">' + chips + '</span>' : '') +
            (ing ? '<span class="ing">' + esc(ing.join(' · ')) + '</span>' : '') +
            '</button>' +
            (hasRecipe && slot === 'dinner'
              ? '<button class="push" data-act="push-groceries" data-date="' + d + '" data-slot="dinner">' +
                '+ groceries</button>' : '') +
            '</div>';
        }).join('');
    }

    var rows = row('dinner', 'dinner', 'Dinner');
    var tmpl = 'auto minmax(13rem, 1fr)';
    if (state.showOtherMeals) {
      rows += row('lunch', 'small', 'Lunch') + row('other', 'small', 'Other');
      tmpl = 'auto minmax(11rem, 1fr) 6rem 6rem';
    }
    var sub = fmtDMY(mon) + ' – ' + fmtDMY(addDays(mon, 6));

    return '<div class="stack">' +
      '<div class="hdr"><button class="btn" data-act="nav" data-delta="-1" aria-label="Previous week">' + ICON.left + '</button>' +
      '<button class="btn" data-act="nav" data-delta="1" aria-label="Next week">' + ICON.right + '</button>' +
      '<h2>Meals</h2><span class="sub mono">' + esc(sub) + '</span><span class="spacer"></span>' +
      '<button class="btn" data-act="toggle-meals">' + (state.showOtherMeals ? 'Hide' : 'Show') + ' lunch &amp; other</button>' +
      '<button class="btn accent" data-act="recipes">Recipes</button>' +
      '<button class="btn ghost" data-act="nav-today">This week</button></div>' +
      '<div class="meal-grid" style="grid-template-rows:' + tmpl + '">' + heads + rows + '</div>' +
      '<p class="muted2" style="margin:1rem 0;font-size:.875rem">Tap a night to plan it. ' +
      'Recipes can push their ingredients straight onto the grocery list.</p>' +
      groceryStrip() + '</div>';
  }

  /* The panel keeps the list; the shopping itself happens in Woolworths. Same
     intent URL trick as the Sonos key: opens the Woolworths app directly on
     Android, and falls back to the website (not the Play Store) when the app
     isn't installed — either one gets the order placed. */
  function woolworthsLinkHtml() {
    return '<a class="btn sm ww-app" href="intent://#Intent;package=com.woolworths;' +
      'S.browser_fallback_url=https%3A%2F%2Fwww.woolworths.com.au%2F;end">Woolworths</a>';
  }

  /* Compact grocery list under the meal grid — planning and shopping in one place. */
  function groceryStrip() {
    var ls = (D.lists && D.lists.lists) || [];
    var g = ls.filter(function (l) { return l.kind === 'grocery'; })[0] || ls[0];
    if (!g) return '';
    var open = (g.items || []).filter(function (i) { return !i.done; });
    return '<section class="card" style="flex:0 0 auto;max-height:16rem"><div class="card-head">' +
      '<h2 class="lbl">' + esc(g.name) + '</h2><span class="spacer"></span>' +
      '<span class="muted2" style="font-size:.75rem">' + plural(open.length, 'thing', 'things') + ' to get</span>' +
      woolworthsLinkHtml() + '</div>' +
      (open.length
        ? '<div class="scroll item-grid">' + open.map(function (it) {
            return '<div class="item" data-act="item" data-id="' + esc(it.id) +
              '" data-long="item" data-text="' + esc(it.text) + '" role="button" tabindex="0">' +
              '<span class="box">' + ICON.tick + '</span>' +
              '<span class="item-text">' + esc(it.text) + '</span></div>';
          }).join('') + '</div>'
        : '<div class="empty">Nothing to get — the list is clear.</div>') +
      '</section>';
  }

  /* ------------------------------------------------------------- rendering - */

  function viewHtml() {
    switch (state.view) {
      case 'day': return viewDay();
      case 'week': return viewWeek();
      case 'month': return viewMonth();
      case 'chores': return viewChores();
      case 'lists': return viewLists();
      case 'meals': return viewMeals();
      default: return viewToday();
    }
  }

  var camTimer = null;

  /* ---------------------------------------------------------- scheduling -- */
  /* Every poll used to call render() the moment its answer landed, so a 60 s
     tick chain rebuilt the whole view three times over and a tab switch up to
     five. One dirty flag and one frame-deferred pass collapses all of that
     into a single rebuild.

     Two things hold a rebuild off, and both set the flag instead of dropping
     the work: a finger in a text field (the caret and the soft keyboard
     belong to the reader), and the panel being behind the sleep overlay or
     the picture frame. Each has a wake-up that flushes the flag, so nothing
     waits forever. */

  var renderDirty = false;
  var renderQueued = false;

  /* Behind the sleep overlay or the screensaver, nothing on the wall is
     visible — rebuilding the view all night is pure heat. */
  function panelDark() {
    var sl = byId('sleep');
    return !!(SV && SV.on) || !!(sl && !sl.hidden);
  }

  function typingInView() {
    var a = document.activeElement;
    if (!a || (a.tagName !== 'INPUT' && a.tagName !== 'TEXTAREA')) return false;
    var v = byId('view');
    return !!(v && v.contains(a));
  }

  /* force = the rebuild was asked for by a tap, so only the dark-panel hold
     applies; a poll additionally yields to typing. */
  function scheduleRender(force) {
    renderDirty = true;
    if (renderQueued) return;
    renderQueued = true;
    var ran = false;
    var run = function () {
      if (ran) return;
      ran = true;
      renderQueued = false;
      if (!renderDirty) return;
      if (panelDark()) return;                         // stays dirty
      if (!force && typingInView()) return;            // stays dirty
      renderDirty = false;
      render();
    };
    if (window.requestAnimationFrame) window.requestAnimationFrame(run);
    /* A frame callback never arrives while the tablet's screen is off, and a
       queue that never drains is a queue that never accepts another render —
       the timer is the floor under it. Whichever lands first wins. */
    setTimeout(run, 250);
  }

  function renderSoon() { scheduleRender(true); }      // after a tap
  function renderPoll() { scheduleRender(false); }     // after a timer

  /* Whatever was held off — a blur, a sheet closing, a confirm resolving, the
     wall waking up — comes through here. */
  function renderCatchUp() {
    if (renderDirty) scheduleRender(true);
  }

  function render() {
    try {
      renderNow();
      failStreak = 0;
    } catch (err) {
      renderDirty = true;
      panelFailure('render', err);
    }
  }

  function renderNow() {
    var v = byId('view');
    if (!v) return;
    /* Games keep their own DOM (a game in progress must survive the panel's
       re-renders): they live in #gamesHost, mounted once by games/core.js. */
    var gh = byId('gamesHost');
    if (gh) {
      var games = state.view === 'games' && window.PanelGames;
      gh.hidden = !games;
      v.hidden = !!games;
      if (games) window.PanelGames.show(gh, { people: people() });
    }
    if (!v.hidden) {
      var keep = {};
      Array.prototype.forEach.call(v.querySelectorAll('[data-keep]'), function (el) {
        keep[el.dataset.keep] = {
          v: el.value,
          f: document.activeElement === el,
          s: el.selectionStart,
          e: el.selectionEnd
        };
      });
      var sels = '.scroll,.wk-body,.wg-body';
      var scrolls = Array.prototype.map.call(v.querySelectorAll(sels), function (e) { return e.scrollTop; });

      v.innerHTML = viewHtml();

      Array.prototype.forEach.call(v.querySelectorAll('[data-keep]'), function (el) {
        var k = keep[el.dataset.keep];
        if (!k) return;
        el.value = k.v;
        if (!k.f) return;
        el.focus();
        /* .focus() alone drops the caret at the end, which on a tablet reads as
           the panel eating your place in the word — put it back. */
        if (k.s != null && el.setSelectionRange) {
          try { el.setSelectionRange(k.s, k.e == null ? k.s : k.e); } catch (e) { }
        }
      });
      Array.prototype.forEach.call(v.querySelectorAll(sels), function (e, i) {
        if (scrolls[i] != null) e.scrollTop = scrolls[i];
      });
      centreWeekOnNow();
      /* the chores list only wears its fade-out when there is more below it */
      var cs = v.querySelector('.a-chores .scroll');
      if (cs) cs.classList.toggle('can-scroll', cs.scrollHeight - cs.clientHeight > 2);
    }
    renderRail();
    updateNowPlaying();
    updateSonosSheet();
    updateSonosShare();
    updateSportsSheet();
    updateTvApps();
    updateWeatherSheet();
    updateClimateSheet();
    paintSolar();
  }

  function refreshCameras() {
    camStamp++;
    Array.prototype.forEach.call(document.querySelectorAll('img[data-cam]'), function (img) {
      var base = img.getAttribute('src') || '';
      if (base.indexOf('data:') === 0) return;
      /* A live MJPEG <img> is a single request that never completes — it is
         already showing new frames. Re-stamping its src would kill the
         connection and start a fresh one every beat, which reads as a
         stutter and leaves the DVR opening a new session each time. */
      if (img.hasAttribute('data-cam-live')) return;
      img.src = camBust(base);
    });
  }

  /* ---------------------------------------------------------------- sheets - */

  function closeSheet() {
    var host = byId('sheetHost');
    assistRelease();
    mapsStopRec(true);
    stopLiveCameras();          // before innerHTML='', so the src is blanked
    state.camLive = null;
    state.sonosTarget = null;
    state.srcFilter = '';
    host.innerHTML = '';
    state.np = null;
    state.climate = false;
    state.solar = false;
    state.sonos = false;
    state.sonosShare = false;
    state.sports = false;
    state.tvApps = false;
    state.weather = false;
    stopStatusRefresh();
    renderCatchUp();
  }

  function openSheet(html, opts) {
    opts = opts || {};
    var host = byId('sheetHost');
    assistRelease();
    mapsStopRec(true);
    stopLiveCameras();          // one sheet replacing another must not leak
    state.camLive = null;
    state.sonosTarget = null;
    state.srcFilter = '';

    state.np = null;
    state.climate = false;
    state.solar = false;
    state.sonos = false;
    state.sonosShare = false;
    state.sports = false;
    state.tvApps = false;
    state.weather = false;
    stopStatusRefresh();
    host.innerHTML = '<div class="scrim' + (opts.centre ? ' centre' : '') +
      (opts.cls ? ' ' + opts.cls : '') + '" data-act="scrim">' +
      (opts.raw ? html :
        '<div class="sheet' + (opts.wide ? ' wide' : '') + '" role="dialog" aria-modal="true">' +
        '<div class="sheet-head"><h2>' + esc(opts.title || '') + '</h2><span class="spacer"></span>' +
        (opts.headExtra || '') +
        '<button class="close-x" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button></div>' +
        '<div class="sheet-body">' + html + '</div>' +
        (opts.foot ? '<div class="sheet-foot">' + opts.foot + '</div>' : '') +
        '</div>') +
      '</div>';
    var first = host.querySelector('.sheet-body input[type=text], .sheet-body input[type=password]');
    if (first && opts.focus !== false) first.focus();
  }

  function findEvent(id) {
    var evs = (D.agenda && D.agenda.events) || [];
    for (var i = 0; i < evs.length; i++) if (String(evs[i].id) === String(id)) return evs[i];
    return null;
  }

  function openEventDetail(id) {
    var e = findEvent(id);
    if (!e) { toast('That event is no longer in view.'); return; }

    /* A public holiday has nothing to edit and nobody to assign — the sheet
       says what it is, which day it falls on and which feed it came off. */
    if (isHoliday(e)) {
      openSheet('<h3 class="hol-h">' + esc(e.title) + '</h3>' +
        detailRow('When', fmtLongDate(e.date) + ' · ' + fmtDMY(e.date)) +
        detailRow('What', 'Public holiday') +
        detailRow('Calendar', e.feed || 'Holidays') +
        '<div class="note">Public holidays are read-only — they come from the ' +
        '<b>' + esc(e.feed || 'Holidays') + '</b> feed.</div>',
        {
          title: 'Public holiday', focus: false,
          foot: '<span style="flex:1 1 auto"></span>' +
            '<button class="btn ghost" data-act="close-sheet">Close</button>'
        });
      return;
    }

    var rows = '';
    var when = e.all_day
      ? 'All day' + (e.end_date && e.end_date !== e.date ? ' · ' + fmtDMY(e.date) + ' – ' + fmtDMY(e.end_date) : '')
      : fmtTime(e.start) + (e.end ? ' – ' + fmtTime(e.end) : '');
    rows += detailRow('When', fmtLongDate(e.date) + ' · ' + fmtDMY(e.date));
    rows += detailRow('Time', when);
    if (e.location) rows += detailRow('Where', whereHtml(e), true);
    rows += detailRow('Who', e.person_id ? personChip(e.person_id) : 'Not assigned', true);
    if (e.notes) rows += detailRow('Notes', e.notes);
    if (e.source === 'ics') rows += detailRow('Calendar', e.feed || 'Google');

    /* Name the feed the event came off — "the Work calendar" is the answer to
       the question people actually ask when an event looks wrong. */
    var note = e.editable === false || e.source === 'ics'
      ? '<div class="note">From the <b>' + esc(e.feed || 'Google') + '</b> calendar — edit it there ' +
        'and it will update here within 5 minutes.</div>'
      : '';
    var foot = (e.editable !== false && e.source !== 'ics')
      ? '<button class="btn primary" data-act="edit-event" data-id="' + esc(e.id) + '">Edit</button>' +
        '<button class="btn danger" data-act="delete-event" data-id="' + esc(e.id) + '">Delete</button>' +
        '<span style="flex:1 1 auto"></span><button class="btn ghost" data-act="close-sheet">Close</button>'
      : '<span style="flex:1 1 auto"></span><button class="btn ghost" data-act="close-sheet">Close</button>';

    openSheet('<h3 style="font-size:1.75rem;font-weight:700;line-height:1.15;margin-bottom:1rem">' +
      esc(e.title) + '</h3>' + rows + note, { title: 'Event', foot: foot, focus: false });
  }

  /* Tap an event's address to see the drive from home: in traffic now, or
     Google's predicted traffic for a later day, with when to leave to be
     there by the start. Links, Zoom, "Home" and the like get no key. */
  var NOT_A_PLACE = /(https?:\/\/|www\.|zoom|teams|meet\.google|google meet|webex|skype|facetime|online|virtual|video call|phone|^call\b|\btb[acd]\b|^home$|^at home$|^house$)/i;

  var CAR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 17h14v-5l-2-5H7l-2 5z"/>' +
    '<path d="M3 12h18"/><circle cx="7.5" cy="17.5" r="1.5"/><circle cx="16.5" cy="17.5" r="1.5"/></svg>';

  function whereHtml(e) {
    var loc = String(e.location || '').trim();
    if (loc.length < 4 || NOT_A_PLACE.test(loc)) return esc(loc);
    return '<span class="where-loc">' + esc(loc) + '</span>' +
      '<button class="btn accent where-drive" data-act="drive-check" data-dest="' + esc(loc) + '"' +
      (e.all_day || !e.start ? '' : ' data-date="' + esc(e.date) + '" data-start="' + esc(e.start) + '"') +
      '>' + CAR_ICON + '<span>' + (e.all_day || !e.start ? 'Check drive time' : 'When do we leave?') +
      '</span></button><span class="where-out" aria-live="polite"></span>';
  }

  function driveCheck(el) {
    var out = el.parentNode.querySelector('.where-out');
    el.disabled = true;
    if (out) out.textContent = 'Checking traffic…';
    var q = '/api/trips/drive?dest=' + encodeURIComponent(el.dataset.dest) +
      (el.dataset.date ? '&date=' + el.dataset.date + '&start=' + el.dataset.start : '');
    GET(q).then(function (d) {
      el.disabled = false;
      if (!out) return;
      if (!d || d.minutes == null) {
        out.textContent = (d && d.error) || 'No drive time came back.';
        out.className = 'where-out is-err';
        return;
      }
      var drive = d.minutes + ' min drive' + (d.predicted ? ' (predicted traffic)' : ' in traffic now') +
        (d.route ? ' via ' + d.route : '');
      var big = d.minutes + ' min drive';
      var late = false;
      if (d.leave_at) {
        var other = d.leave_date && d.leave_date !== state.today;
        late = !other && d.leave_in_min != null && d.leave_in_min < 0;
        big = late ? 'Already running late' : 'Leave by ' + (other ? DOW_SHORT[dowOf(d.leave_date)] + ' ' : '') +
          fmtTime(d.leave_at) + (!other && d.leave_in_min != null ? ' (in ' + d.leave_in_min + ' min)' : '');
      }
      if (d.leave_at && d.early_min && !late) drive += ' · to be there ' + d.early_min + ' min early';
      out.innerHTML = '<span class="wo-big">' + esc(big) + '</span><span class="wo-sub">' + esc(drive) + '</span>';
      out.className = 'where-out is-card' + (late ? ' is-late' : '');
    }, function (err) {
      el.disabled = false;
      if (out) { out.textContent = (err && err.message) || 'Could not check the drive.'; out.className = 'where-out is-err'; }
    });
  }

  function detailRow(k, v, raw) {
    return '<div class="detail-row"><div class="k">' + esc(k) + '</div><div class="v">' +
      (raw ? v : esc(v)) + '</div></div>';
  }

  /* 'family' is the natural owner for a bin night or a payday, but it is just
     a row in `people` that anyone is free to rename or delete — and an event
     assigned to an id that no longer exists gets no colour, no name and no
     place in the who's-busy bar. Fall back to whoever actually exists. */
  function defaultPersonId() {
    var ppl = (D.status && D.status.config && D.status.config.people) || [];
    for (var i = 0; i < ppl.length; i++) if (ppl[i].id === 'family') return 'family';
    return ppl.length ? ppl[0].id : 'family';
  }

  function personPicker(selected, name) {
    return '<div class="pick">' + people().map(function (p) {
      return '<button type="button" class="pick-btn' + (p.id === selected ? ' is-on' : '') +
        '" data-act="pick-person" data-name="' + esc(name) + '" data-value="' + esc(p.id) + '">' +
        '<span class="dot" style="background:' + esc(colourOf(p.id)) + '"></span>' + esc(p.name) + '</button>';
    }).join('') + '<input type="hidden" id="' + esc(name) + '" value="' + esc(selected || '') + '"></div>';
  }

  function openEventForm(ev, date) {
    var e = ev || {
      title: '', person_id: defaultPersonId(), date: date || state.today, all_day: false,
      start: '09:00', end: '10:00', location: '', notes: '', countdown: false
    };
    var body =
      '<div class="field"><label for="f-title">Title</label>' +
      '<input class="inp" id="f-title" type="text" value="' + esc(e.title) + '" placeholder="What is it?"></div>' +
      '<div class="field"><label>Who</label>' + personPicker(e.person_id || defaultPersonId(), 'f-person') + '</div>' +
      '<div class="field-row' + (e.all_day ? ' is-allday' : '') + '" id="f-when">' +
      '<div class="field"><label for="f-date">Date</label>' +
      '<input class="inp mono" id="f-date" type="date" value="' + esc(e.date) + '">' +
      '<div class="hint mono" id="f-date-hint">' + esc(fmtDMY(e.date)) + '</div></div>' +
      '<div class="field timed"><label for="f-start">Start</label>' +
      '<input class="inp mono" id="f-start" type="time" value="' + esc(e.start || '09:00') + '"></div>' +
      '<div class="field timed"><label for="f-end">End</label>' +
      '<input class="inp mono" id="f-end" type="time" value="' + esc(e.end || '10:00') + '"></div>' +
      '</div>' +
      '<div class="field"><button type="button" class="switch' + (e.all_day ? ' is-on' : '') +
      '" data-act="toggle" data-name="f-allday"><span class="track"></span>All day' +
      '<input type="hidden" id="f-allday" value="' + (e.all_day ? '1' : '') + '"></button></div>' +
      '<div class="field"><label for="f-location">Where</label>' +
      '<input class="inp" id="f-location" type="text" value="' + esc(e.location || '') + '" placeholder="Optional"></div>' +
      '<div class="field"><label for="f-notes">Notes</label>' +
      '<textarea class="inp" id="f-notes" placeholder="Optional">' + esc(e.notes || '') + '</textarea></div>' +
      '<div class="field"><button type="button" class="switch' + (e.countdown ? ' is-on' : '') +
      '" data-act="toggle" data-name="f-countdown"><span class="track"></span>Count the sleeps on Today' +
      '<input type="hidden" id="f-countdown" value="' + (e.countdown ? '1' : '') + '"></button></div>';

    openSheet(body, {
      title: ev ? 'Edit event' : 'Add event',
      foot: '<button class="btn primary" data-act="save-event"' + (ev ? ' data-id="' + esc(ev.id) + '"' : '') +
        '>Save</button><button class="btn ghost" data-act="close-sheet">Cancel</button>'
    });
  }

  function readForm(id) { var el = byId(id); return el ? el.value : ''; }

  function saveEvent(id) {
    var body = {
      title: readForm('f-title').trim(),
      person_id: readForm('f-person') || null,
      date: readForm('f-date'),
      all_day: readForm('f-allday') === '1',
      location: readForm('f-location').trim() || null,
      notes: readForm('f-notes').trim() || null,
      countdown: readForm('f-countdown') === '1'
    };
    if (!body.title) { toast('Give the event a title first.'); return; }
    if (!body.date) { toast('Pick a date first.'); return; }
    if (body.all_day) { body.start = null; body.end = null; }
    else { body.start = readForm('f-start'); body.end = readForm('f-end'); }

    var p = id ? PATCH('/api/events/' + id, body) : POST('/api/events', body);
    act(p, function () {
      closeSheet();
      toast(id ? 'Event updated.' : 'Event added.');
      loadAgenda().then(renderSoon);
    });
  }

  function deleteEvent(id) {
    confirmDialog('Delete this event?', 'It will be removed from the panel.', 'Delete').then(function (ok) {
      if (!ok) return;
      act(DEL('/api/events/' + id), function () {
        closeSheet();
        toast('Event deleted.');
        loadAgenda().then(renderSoon);
      });
    });
  }

  function confirmDialog(title, msg, label) {
    return new Promise(function (resolve) {
      var host = byId('sheetHost');
      var prev = host.innerHTML;
      host.innerHTML = '<div class="scrim centre"><div class="sheet" style="width:min(30rem,90vw);height:auto;border:1px solid var(--hair);border-radius:var(--radius)">' +
        '<div class="sheet-head"><h2>' + esc(title) + '</h2></div>' +
        '<div class="sheet-body"><p style="font-size:1rem;color:var(--ink-2)">' + esc(msg) + '</p></div>' +
        '<div class="sheet-foot"><button class="btn primary" id="cfm-yes">' + esc(label || 'Confirm') + '</button>' +
        '<button class="btn ghost" id="cfm-no">Cancel</button></div></div></div>';
      byId('cfm-yes').addEventListener('click', function () { host.innerHTML = prev; resolve(true); });
      byId('cfm-no').addEventListener('click', function () { host.innerHTML = prev; resolve(false); });
    });
  }

  /* -------------------------------------------------------------- PIN gate - */

  /* The PIN is off unless the add-on's require_pin option is on. */
  function pinNeeded() {
    var c = (D.status && D.status.config) || {};
    return c.pin_required === true;
  }
  function locked() { return pinNeeded() && !state.pin; }

  function openPin(msg, opts) {
    opts = opts || {};
    var pad = '';
    [1, 2, 3, 4, 5, 6, 7, 8, 9].forEach(function (n) {
      pad += '<button class="btn" style="min-height:4rem;font-size:1.5rem;font-family:var(--mono)" data-act="pin-key" data-key="' + n + '">' + n + '</button>';
    });
    /* The pad shakes once when a PIN comes back rejected; under
       prefers-reduced-motion the same class flashes a warn border instead. */
    pad = '<div class="pinpad' + (opts.shake ? ' is-wrong' : '') + '" id="pinPad">' + pad +
      '<button class="btn" data-act="pin-key" data-key="clear">Clear</button>' +
      '<button class="btn" style="min-height:4rem;font-size:1.5rem;font-family:var(--mono)" data-act="pin-key" data-key="0">0</button>' +
      '<button class="btn" data-act="pin-key" data-key="del">Back</button></div>';
    openSheet('<p class="' + (opts.shake ? 'pin-wrong' : 'muted') + '" style="margin-bottom:1rem">' +
      esc(msg || 'Enter the admin PIN to change chores or redeem stars.') + '</p>' +
      '<div class="field"><label for="pin-val">PIN</label>' +
      '<input class="inp mono" id="pin-val" type="password" inputmode="numeric" value="' + esc(state.pin) +
      '" style="max-width:20rem;font-size:1.5rem;letter-spacing:.4em"></div>' + pad,
      {
        title: 'Admin PIN',
        foot: '<button class="btn primary" data-act="pin-save">Unlock</button>' +
          '<button class="btn ghost" data-act="close-sheet">Cancel</button>'
      });
  }

  function pinKey(k) {
    var el = byId('pin-val');
    if (!el) return;
    if (k === 'clear') el.value = '';
    else if (k === 'del') el.value = el.value.slice(0, -1);
    else el.value += k;
  }

  /* --------------------------------------------------------- imports sheet - */

  var impSel = {};   // importId -> { index: {on, person_id} }

  function openImports() {
    var list = (D.imports && D.imports.imports) || [];
    if (!list.length) {
      openSheet('<div class="empty">Nothing waiting — forward an email to the panel address and it will appear here.</div>',
        { title: 'Magic import', focus: false });
      return;
    }
    list.forEach(function (imp) {
      if (!impSel[imp.id]) {
        impSel[imp.id] = {};
        (imp.events || []).forEach(function (ev) {
          impSel[imp.id][ev.index] = { on: true, person_id: ev.person_hint || defaultPersonId() };
        });
      }
    });
    openSheet(list.map(importBlock).join(''), {
      title: 'Magic import — ' + plural(list.length, 'email', 'emails') + ' to review',
      wide: true, focus: false
    });
  }

  function importBlock(imp) {
    var sel = impSel[imp.id] || {};
    var evs = (imp.events || []).map(function (ev) {
      var s = sel[ev.index] || { on: true, person_id: defaultPersonId() };
      var when = fmtDMY(ev.date) + (ev.all_day ? ' · all day'
        : (ev.start_time ? ' · ' + fmtTime(ev.start_time) + (ev.end_time ? ' – ' + fmtTime(ev.end_time) : '') : ''));
      return '<div class="imp-ev' + (s.on ? '' : ' is-off') + '">' +
        '<button class="box" style="width:var(--tap);height:var(--tap);border-radius:var(--radius-s)' +
        (s.on ? ';background:var(--ok);border-color:var(--ok);color:var(--on-accent)' : '') +
        '" data-act="imp-toggle" data-imp="' + esc(imp.id) + '" data-index="' + esc(ev.index) +
        '" aria-label="Include">' + ICON.tick + '</button>' +
        '<div><div class="n">' + esc(ev.title) + '</div><div class="when mono">' + esc(when) +
        (ev.location ? ' · ' + esc(ev.location) : '') + '</div></div>' +
        '<select class="inp" data-act="imp-person" data-imp="' + esc(imp.id) + '" data-index="' + esc(ev.index) + '">' +
        people().map(function (p) {
          return '<option value="' + esc(p.id) + '"' + (p.id === s.person_id ? ' selected' : '') + '>' + esc(p.name) + '</option>';
        }).join('') + '</select></div>';
    }).join('');

    return '<div class="imp"><div class="imp-head"><span class="subj">' + esc(imp.subject) + '</span>' +
      '<span class="from mono">' + esc(imp.from_addr) + '</span>' +
      '<span class="from mono">' + esc(imp.received_at || '') + '</span></div>' +
      '<div class="imp-excerpt">' + esc(imp.body_excerpt || '') + '</div>' +
      (evs || '<div class="empty">No events found in this email.</div>') +
      '<div class="imp-acts"><button class="btn primary" data-act="imp-approve" data-imp="' + esc(imp.id) + '">Approve selected</button>' +
      '<button class="btn" data-act="imp-dismiss" data-imp="' + esc(imp.id) + '">Dismiss</button></div></div>';
  }

  function approveImport(id) {
    var imp = ((D.imports && D.imports.imports) || []).filter(function (i) { return String(i.id) === String(id); })[0];
    if (!imp) return;
    var sel = impSel[id] || {};
    var chosen = (imp.events || []).filter(function (ev) { return sel[ev.index] && sel[ev.index].on; })
      .map(function (ev) { return { index: ev.index, person_id: sel[ev.index].person_id }; });
    if (!chosen.length) { toast('Tick at least one event, or dismiss the email.'); return; }
    act(POST('/api/imports/' + id + '/approve', { events: chosen }), function (r) {
      var n = (r && r.created && r.created.length) || chosen.length;
      toast(plural(n, 'event', 'events') + ' added to the calendar.');
      delete impSel[id];
      loadImports().then(function () {
        loadAgenda().then(renderSoon);
        if ((D.imports && D.imports.imports || []).length) openImports(); else closeSheet();
      });
    });
  }

  function dismissImport(id) {
    act(POST('/api/imports/' + id + '/dismiss'), function () {
      toast('Email dismissed.');
      delete impSel[id];
      loadImports().then(function () {
        render();
        if ((D.imports && D.imports.imports || []).length) openImports(); else closeSheet();
      });
    });
  }

  /* ------------------------------------------------------------ more ------ */
  /* Portrait only. Five tabs fit across the bottom of a phone; the rest of
     the panel lives behind this one, as full-width rows you can hit with a
     thumb. Nothing here is new — it is the rail's leftovers. */

  function moreRow(act, label, sub, extra) {
    return '<button class="more-row" data-act="' + act + '"' + (extra || '') + '>' +
      '<span class="more-n">' + esc(label) + '</span>' +
      (sub ? '<span class="more-s">' + sub + '</span>' : '') + '</button>';
  }

  function openMoreSheet() {
    var n = (D.imports && D.imports.imports && D.imports.imports.length) || 0;
    var body =
      '<div class="more-grid">' +
      moreRow('more-view', 'Day', 'One day at a time', ' data-view="day"') +
      moreRow('more-view', 'Month', 'The whole month', ' data-view="month"') +
      moreRow('add-event', 'Add an event', 'Straight onto the calendar') +
      moreRow('more-view', 'Games', 'Play the family or the panel', ' data-view="games"') +
      moreRow('recipes', 'Recipes', 'The recipe book') +
      moreRow('imports', 'Magic import', n
        ? '<b class="more-badge">' + n + ' waiting</b>' : 'Nothing waiting') +
      (assistOn() ? moreRow('assist', 'Assist', 'Ask the house, out loud or typed') : '') +
      moreRow('settings', 'Settings', 'PIN, screen, sync status') +
      '</div>';
    openSheet(body, { title: 'More', focus: false });
  }

  /* -------------------------------------------------------- settings sheet - */

  /* ------------------------------------------------------- sync status ---- */
  /* /api/status is the panel's debug surface: which job ran when, whether it
     worked, and — the one everybody asks about — how far behind each ICS feed
     is. Refreshed in place every 30 s while the sheet is open. */

  var JOB_LABEL = {
    ics: 'Calendar sync', imap: 'Magic import mailbox',
    weather: 'Weather', ha: 'Home Assistant', bom: 'BOM warnings',
    fuel: 'Fuel prices', radar: 'Rain radar', energy: 'EV planner history',
    announce: 'Sonos leave reminders'
  };

  var statusTimer = null;

  function statusRow(name, o, feed) {
    var cls = !o ? 'is-idle' : (o.ok ? 'is-ok' : 'is-fail');
    var detail = !o ? 'Not run yet' : (o.detail || (o.ok ? 'ok' : 'Failed'));
    return '<div class="sync-row' + (feed ? ' is-feed' : '') + '">' +
      '<span class="sd ' + cls + '"></span>' +
      '<span class="n">' + esc(name) + '</span>' +
      '<span class="t mono">' + esc(o ? relTime(o.at) : 'never') + '</span>' +
      '<span class="d ' + cls + '">' + esc(detail) + '</span></div>';
  }

  function syncStatusHtml() {
    var s = D.status || {};
    var jobs = s.jobs || {}, feeds = s.feeds || {};
    var jk = Object.keys(jobs), fk = Object.keys(feeds);
    if (!jk.length && !fk.length) {
      return '<p class="muted2" style="font-size:.9375rem">Nothing has synced yet — the jobs run on a timer.</p>';
    }
    var out = jk.map(function (k) { return statusRow(JOB_LABEL[k] || capitalise(k), jobs[k]); }).join('');
    if (fk.length) {
      out += '<div class="sync-sub">Calendar feeds</div>' +
        fk.map(function (k) { return statusRow(k, feeds[k], true); }).join('');
    }
    return out;
  }

  function startStatusRefresh() {
    stopStatusRefresh();
    statusTimer = setInterval(function () {
      if (!byId('syncStatus')) { stopStatusRefresh(); return; }
      loadStatus().then(function () {
        var h = byId('syncStatus');
        if (h) h.innerHTML = syncStatusHtml();
      });
    }, 30000);
  }

  function stopStatusRefresh() {
    if (statusTimer) { clearInterval(statusTimer); statusTimer = null; }
  }

  /* The skin picker: five little three-band swatches — ground, card, hero —
     drawn from the same table the accent maths uses, so a swatch can never
     claim a colour the panel does not actually wear. Shown in whichever theme
     is running, because that is the panel you are looking at. */
  function skinPickerHtml() {
    return '<div class="skin-pick">' + SKINS.map(function (sk) {
      var v = sk[state.theme === 'night' ? 'night' : 'day'];
      return '<button class="skin-sw' + (sk.id === state.skin ? ' is-on' : '') +
        '" data-act="pick-skin" data-skin="' + esc(sk.id) + '"' +
        (sk.id === state.skin ? ' aria-current="true"' : '') + '>' +
        '<span class="skin-bands" style="--sw-1:' + esc(v.chrome) +
        ';--sw-2:' + esc(v.card) + ';--sw-3:' + esc(v.hero) + '">' +
        '<i></i><i></i><i></i></span>' +
        '<span class="skin-n">' + esc(sk.name) + '</span>' +
        '<span class="skin-s">' + esc(sk.note) + '</span></button>';
    }).join('') + '</div>';
  }

  var THEME_MODES = [
    { id: 'auto', label: 'Auto' },
    { id: 'day', label: 'Day' },
    { id: 'night', label: 'Night' }
  ];

  function themeModePickerHtml() {
    return '<div class="sn-target">' + THEME_MODES.map(function (m) {
      return '<button class="sn-tgt' + (m.id === state.themeMode ? ' is-on' : '') +
        '" data-act="pick-theme-mode" data-mode="' + m.id + '"' +
        (m.id === state.themeMode ? ' aria-current="true"' : '') + '>' + m.label + '</button>';
    }).join('') + '</div>';
  }

  function openSettings() {
    state.afterPin = '';
    var s = D.status || {};
    var screen = (s.config && s.config.screen) || {};
    var body = (!pinNeeded() ? '' :
      '<div class="field"><label>Admin</label>' +
      '<p class="muted" style="margin-bottom:.625rem">' +
      (state.pin ? 'PIN entered — chore changes and star redemptions are unlocked.' :
        'Enter the PIN to change chores or redeem stars.') + '</p>' +
      '<div style="display:flex;gap:.625rem"><button class="btn" data-act="open-pin">' +
      (state.pin ? 'Change PIN' : 'Enter PIN') + '</button>' +
      (state.pin ? '<button class="btn ghost" data-act="pin-clear">Lock again</button>' : '') + '</div></div>') +

      '<div class="field"' + (pinNeeded() ? ' style="margin-top:1.5rem"' : '') + '><label>Theme</label>' +
      '<p class="muted" style="margin-bottom:.75rem">The same panel in a different ' +
      'material. Day and night keep swapping underneath whichever you pick.</p>' +
      skinPickerHtml() + '</div>' +

      '<div class="field" style="margin-top:1.5rem"><label>Day / Night</label>' +
      '<p class="muted" style="margin-bottom:.75rem">Auto switches at sunset and ' +
      'sunrise. If that ever picks the wrong one for where this panel actually ' +
      'sits, lock it to Day or Night here instead.</p>' +
      themeModePickerHtml() + '</div>' +

      '<div class="field" style="margin-top:1.5rem"><label>Screen</label>' +
      '<p class="muted">Sleeps at <span class="mono">' + esc(fmtTime(screen.sleep || '21:00')) +
      '</span>, wakes at <span class="mono">' + esc(fmtTime(screen.wake || '05:45')) +
      '</span>. Touch the sleep screen to wake it for a minute.</p></div>' +

      '<div class="field" style="margin-top:1.5rem"><label>Sync status</label>' +
      '<div class="sync-list" id="syncStatus">' + syncStatusHtml() + '</div>' +
      '<p class="muted2" style="font-size:.8125rem;margin-top:.625rem">' +
      'Updates itself every 30 seconds. A feed that lags is the feed’s own schedule, ' +
      'not the panel — the last run tells you which.</p></div>' +

      '<div class="field" style="margin-top:1.5rem"><label>About</label>' +
      '<p class="muted mono" style="font-size:.875rem">Panel v' + esc(s.version || '—') +
      ' · today ' + esc(fmtDMY(state.today)) +
      ' · last good ' + esc(fmtStamp(state.lastGoodAt)) +
      (MOCK ? ' · demo data' : '') + '</p></div>';

    openSheet(body, {
      title: 'Settings',
      foot: '<button class="btn" data-act="manage-chores">Manage chores</button>' +
        (((D.ha && D.ha.tiles) || []).length
          ? '<button class="btn" data-act="arrange-tiles">Arrange home tiles</button>' : '') +
        '<button class="btn" data-act="recipes">Recipes</button>' +
        '<button class="btn" data-act="trips">Trips</button>' +
        '<span style="flex:1 1 auto"></span>' +
        '<button class="btn ghost" data-act="close-sheet">Close</button>',
      focus: false
    });
    startStatusRefresh();
  }

  /* --------------------------------------------------------------- assist - */
  /* Ask the house something, out loud or in writing. Everything goes through
     the backend — the browser has no Home Assistant token and never gets one.

     Two paths into the same conversation:

       text   POST /api/assist/text with {text}. Always available. This is not
              the fallback: on a wall panel in a loud kitchen it is often the
              faster one, so it sits in the sheet foot where it is always to
              hand.
       voice  getUserMedia -> AudioContext -> raw 16-bit mono PCM, posted as
              one body on release. Deliberately NOT MediaRecorder: it hands
              back a compressed stream inside a container, and the endpoint
              reads neither — it wants the bare samples.

     getUserMedia needs a secure context. A tablet hitting the panel over
     plain http has no microphone at all, and the honest thing to do there is
     say so once, quietly, next to a mic key that is visibly out of service —
     not to offer a button that throws. */

  var AS = {
    log: [],          // [{who:'you'|'panel', text, kind}] — kept for the session
    busy: false,      // a request is in flight
    rec: null,        // the live capture rig, while recording
    capTimer: null,   // the 12 s hard cap
    audio: null       // the <audio> playing the last spoken reply
  };

  var AS_CAP_MS = 12000;
  var AS_RATE = 16000;

  function assistOn() {
    var c = (D.status && D.status.config) || {};
    return !!c.assist || MOCK;
  }

  /* The demo has a microphone in the same sense that it has a Sonos. */
  function micUsable() {
    if (MOCK) return true;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    /* The capture rig is built on createScriptProcessor. It is deprecated and
       a browser that has dropped it would throw halfway through opening the
       microphone, so the key says "voice is off" rather than dying mid-tap. */
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && Ctx &&
      Ctx.prototype && typeof Ctx.prototype.createScriptProcessor === 'function');
  }

  var AS_LOG_MAX = 40;

  function asSay(who, text, kind) {
    AS.log.push({ who: who, text: text, kind: kind || '' });
    /* The whole transcript is rebuilt on every paint, and a panel that is up
       for weeks would otherwise grow it without limit. */
    if (AS.log.length > AS_LOG_MAX) AS.log.splice(0, AS.log.length - AS_LOG_MAX);
    asPaint();
  }

  function asLogHtml() {
    if (!AS.log.length) {
      return '<p class="as-empty">Ask about today, or tell the house what to do — ' +
        '“what’s on today”, “turn on the porch light”.</p>';
    }
    return AS.log.map(function (m) {
      return '<div class="as-b is-' + m.who + (m.kind ? ' is-' + m.kind : '') + '">' +
        (m.kind === 'heard' ? '<span class="as-tag">Heard</span>' : '') +
        '<p>' + esc(m.text) + '</p></div>';
    }).join('');
  }

  function asState() {
    if (AS.rec) return { cls: 'is-live', hint: 'Listening… tap to send' };
    if (AS.busy) return { cls: 'is-busy', hint: 'Thinking…' };
    if (!micUsable()) {
      return {
        cls: 'is-off',
        hint: 'Voice needs the HTTPS setup — see the guide. Typing works now.'
      };
    }
    return { cls: '', hint: 'Tap to talk' };
  }

  /* Repaint in place rather than reopening the sheet: reopening would blow
     away whatever is half-typed in the text field. */
  function asPaint() {
    var log = byId('asLog');
    if (!log) return;
    log.innerHTML = asLogHtml();
    log.scrollTop = log.scrollHeight;

    var st = asState();
    var key = byId('asKey');
    key.className = 'as-key' + (st.cls ? ' ' + st.cls : '');
    key.disabled = st.cls === 'is-off' || AS.busy;
    byId('asHint').textContent = st.hint;

    var send = byId('asSend');
    if (send) send.disabled = AS.busy;
  }

  function openAssist() {
    var body =
      '<div class="as-log" id="asLog">' + asLogHtml() + '</div>' +
      '<div class="as-key-wrap">' +
      '<button class="as-key" id="asKey" data-act="assist-mic" aria-label="Tap to talk">' +
      '<span class="as-ring"></span>' + ICON.mic + '</button>' +
      '<p class="as-hint" id="asHint"></p></div>';

    openSheet(body, {
      title: 'Assist',
      cls: 'as-scrim',
      focus: false,
      foot: '<form class="as-form" data-act="assist-send">' +
        '<input class="inp" id="asText" data-keep="asText" type="text" autocomplete="off" ' +
        'placeholder="Type a question…">' +
        '<button class="btn primary" id="asSend" type="submit">Send</button></form>' +
        '<button class="btn ghost" data-act="close-sheet">Close</button>'
    });
    asPaint();
    var box = byId('asText');
    if (box) box.focus();
  }

  /* ---- text ---- */

  function assistSend(text) {
    text = String(text || '').trim();
    if (!text || AS.busy) return;
    asSay('you', text);
    AS.busy = true;
    asPaint();
    POST('/api/assist/text', { text: text }).then(function (d) {
      AS.busy = false;
      if (d && d.ok) asSay('panel', d.response_text || 'Done.');
      else asSay('panel', (d && d.error) || 'That did not get through.', 'warn');
      asAfterReply(d);
    }, function (err) {
      AS.busy = false;
      asSay('panel', err.message || 'The panel could not reach the house.', 'warn');
      asPaint();
    });
  }

  /* A spoken reply comes back as an HA-relative path. It is handed straight
     back to our own proxy — the browser must never fetch HA directly, it has
     no token and no business knowing the address. */
  function asAfterReply(d) {
    asPaint();
    if (!d || !d.tts_path) return;
    try {
      if (AS.audio) { AS.audio.pause(); AS.audio = null; }
      AS.audio = new Audio('/api/assist/tts?path=' + encodeURIComponent(d.tts_path));
      var p = AS.audio.play();
      /* autoplay can be refused before the panel has been touched; the text
         of the reply is already on screen, so there is nothing to recover */
      if (p && p.catch) p.catch(function () { });
    } catch (e) { /* no audio element: the transcript still stands */ }
  }

  /* ---- voice ---- */

  /* Bumped every time the panel asks for the microphone, and every time it
     lets one go. The permission prompt can sit on screen for as long as it
     likes; if the sheet is shut in the meantime, the stream that eventually
     arrives belongs to nobody and has to be handed straight back. */
  var asGen = 0;

  function assistMic() {
    if (AS.rec) { asStopRec(); return; }
    if (AS.busy || !micUsable()) return;
    if (MOCK) { asMockListen(); return; }

    asGen++;
    var gen = asGen;

    navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
    }).then(function (stream) {
      function dropStream() {
        try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { }
      }
      /* Stale grant: another tap superseded this one, or the sheet is gone. */
      if (gen !== asGen || AS.rec || !byId('asKey')) { dropStream(); return; }

      var ctx = null;
      try {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        /* ask for 16 kHz outright; some platforms quietly ignore it, which is
           why the rate the context actually chose is what gets resampled from
           below rather than the rate we asked for */
        try { ctx = new Ctx({ sampleRate: AS_RATE }); }
        catch (e) { ctx = new Ctx(); }

        var src = ctx.createMediaStreamSource(stream);
        var node = ctx.createScriptProcessor(4096, 1, 1);
        var chunks = [], total = 0;

        node.onaudioprocess = function (ev) {
          if (!AS.rec) return;
          var d = ev.inputBuffer.getChannelData(0);
          chunks.push(new Float32Array(d));
          total += d.length;
        };

        /* a ScriptProcessor only runs while it is connected to something, and
           the only thing to connect it to is the output — so it goes through a
           silent gain, otherwise the kitchen hears itself */
        var mute = ctx.createGain();
        mute.gain.value = 0;
        src.connect(node);
        node.connect(mute);
        mute.connect(ctx.destination);

        AS.rec = {
          ctx: ctx, stream: stream, node: node, src: src, mute: mute,
          chunks: chunks, rate: ctx.sampleRate,
          count: function () { return total; }
        };
      } catch (err) {
        /* Anything at all going wrong while the rig is being built has to give
           the microphone back — a wall panel holding it open is the one
           outcome that is worse than voice not working. */
        AS.rec = null;
        try { if (ctx) ctx.close(); } catch (e) { }
        dropStream();
        asSay('panel', 'The panel could not open the microphone. Typing still works.', 'warn');
        return;
      }
      clearTimeout(AS.capTimer);
      AS.capTimer = setTimeout(asStopRec, AS_CAP_MS);
      asPaint();
    }, function (err) {
      asSay('panel', err && err.name === 'NotAllowedError'
        ? 'The panel needs permission to use the microphone.'
        : 'No microphone the panel can use. Typing still works.', 'warn');
    });
  }

  function asTeardown(r) {
    try { r.node.onaudioprocess = null; r.src.disconnect(); r.node.disconnect(); r.mute.disconnect(); } catch (e) { }
    try { r.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { }
    try { r.ctx.close(); } catch (e) { }
  }

  function asStopRec() {
    var r = AS.rec;
    if (!r) return;
    if (r.mock) { clearTimeout(AS.capTimer); asMockReply(); return; }
    AS.rec = null;
    clearTimeout(AS.capTimer);
    asTeardown(r);

    var pcm = asToPcm16(r.chunks, r.rate);
    if (!pcm || pcm.length < AS_RATE / 4) {        // under a quarter second
      asSay('panel', 'That was too short to hear. Hold the key while you talk.', 'warn');
      return;
    }
    AS.busy = true;
    asPaint();
    assistAudio(pcm).then(function (d) {
      AS.busy = false;
      if (d && d.ok) {
        if (d.heard) asSay('you', d.heard, 'heard');
        asSay('panel', d.response_text || 'Done.');
      } else {
        asSay('panel', (d && d.error) || 'That did not get through.', 'warn');
      }
      asAfterReply(d);
    }, function (err) {
      AS.busy = false;
      asSay('panel', err.message || 'The panel could not reach the house.', 'warn');
      asPaint();
    });
  }

  /* Float32 frames -> the one thing the endpoint accepts: raw 16-bit signed
     little-endian mono PCM, no container, at 16 kHz. If the context handed
     back a different rate we resample here rather than lying in the query
     string about what is in the body. */
  function asToPcm16(chunks, rate) {
    var n = 0, i, j;
    for (i = 0; i < chunks.length; i++) n += chunks[i].length;
    if (!n) return null;

    var flat = new Float32Array(n), at = 0;
    for (i = 0; i < chunks.length; i++) { flat.set(chunks[i], at); at += chunks[i].length; }

    var out = flat;
    if (rate && Math.abs(rate - AS_RATE) > 1) {
      var ratio = rate / AS_RATE;
      var m = Math.floor(n / ratio);
      out = new Float32Array(m);
      for (j = 0; j < m; j++) {
        var pos = j * ratio, lo = Math.floor(pos), hi = Math.min(lo + 1, n - 1);
        out[j] = flat[lo] + (flat[hi] - flat[lo]) * (pos - lo);   // linear, plenty for speech
      }
    }

    var pcm = new Int16Array(out.length);
    for (j = 0; j < out.length; j++) {
      var x = out[j];
      if (x > 1) x = 1; else if (x < -1) x = -1;
      pcm[j] = x < 0 ? x * 0x8000 : x * 0x7FFF;
    }
    return pcm;
  }

  /* The one request in the panel that is not JSON, so it does not go through
     api() — but it still has to answer to the mock layer. */
  function assistAudio(pcm, extra) {
    if (window.__mock && window.__mock.enabled) {
      return mockRequest('POST', '/api/assist/audio?sample_rate=' + AS_RATE, { bytes: pcm.length * 2 });
    }
    var opts = {
      method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: pcm.buffer
    };
    if (state.pin) opts.headers['X-Admin-Pin'] = state.pin;
    /* Speech-to-text plus a conversation turn is slow — this one gets far
       longer than the ten seconds every other request is held to. */
    var disarm = armTimeout(opts, API_AUDIO_TIMEOUT_MS);
    return fetch('/api/assist/audio?sample_rate=' + AS_RATE + (extra || ''), opts).then(function (res) {
      disarm();
      return res.json().catch(function () { return null; }).then(function (d) {
        if (!res.ok && !(d && d.error)) {
          throw new Error('The panel could not send that (' + res.status + ').');
        }
        return d;
      });
    }, function (err) {
      disarm();
      throw timedOut(err);
    });
  }

  /* The demo has no microphone and no speech to recognise, so it acts out the
     two seconds of listening and then hands over a line it "heard". */
  function asMockListen() {
    AS.rec = { mock: true };
    asPaint();
    clearTimeout(AS.capTimer);
    AS.capTimer = setTimeout(asMockReply, 2000);
  }

  function asMockReply() {
    if (!AS.rec) return;
    AS.rec = null;
    AS.busy = true;
    asPaint();
    mockRequest('POST', '/api/assist/audio?sample_rate=' + AS_RATE, { demo: true })
      .then(function (d) {
        AS.busy = false;
        if (d.heard) asSay('you', d.heard, 'heard');
        asSay('panel', d.response_text);
        asPaint();
      });
  }

  /* A sheet closing mid-sentence must let go of the microphone — a wall panel
     holding the mic open after you walked away is exactly the wrong thing. */
  function assistRelease() {
    asGen++;                     // any getUserMedia still in the air is stale
    var r = AS.rec;
    if (!r) return;
    AS.rec = null;
    clearTimeout(AS.capTimer);
    if (!r.mock) asTeardown(r);
    if (AS.audio) { try { AS.audio.pause(); } catch (e) { } AS.audio = null; }
  }

  /* --------------------------------------------------------- chore manager - */

  var DAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
  var SLOTS = ['morning', 'afternoon', 'evening'];

  /* One set of fields for both jobs: blank for a new chore, filled for an
     edit. Only ever one of them is on screen, so the ids can be shared. */
  function choreFields(c) {
    c = c || {};
    var days = String(c.days || '').split(',').filter(Boolean);
    var slot = c.slot || 'morning';
    return '<div class="field"><label for="c-title">Title</label>' +
      '<input class="inp" id="c-title" type="text" placeholder="Feed the dog" value="' + esc(c.title || '') + '"></div>' +
      '<div class="field"><label>Who</label>' + personPicker(c.person_id || 'kid', 'c-person') + '</div>' +
      '<div class="field"><label>Days</label><div class="pick">' +
      DAY_CODES.map(function (d) {
        return '<button type="button" class="pick-btn sm' + (days.indexOf(d) !== -1 ? ' is-on' : '') +
          '" data-act="toggle-day" data-day="' + d + '">' + d + '</button>';
      }).join('') + '<input type="hidden" id="c-days" value="' + esc(days.join(',')) + '"></div></div>' +
      '<div class="field-row"><div class="field"><label for="c-slot">Slot</label>' +
      '<select class="inp" id="c-slot">' + SLOTS.map(function (s) {
        return '<option value="' + s + '"' + (s === slot ? ' selected' : '') + '>' + capitalise(s) + '</option>';
      }).join('') + '</select></div>' +
      '<div class="field"><label for="c-repeat">Repeat</label>' +
      '<select class="inp" id="c-repeat">' + REPEAT_OPTS.map(function (o) {
        return '<option value="' + o[0] + '"' + (o[0] === repeatValue(c) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
      }).join('') + '</select></div>' +
      '<div class="field"><label for="c-stars">Stars</label>' +
      '<input class="inp mono" id="c-stars" type="number" min="0" max="5" value="' +
      (c.stars == null ? 1 : c.stars) + '"></div></div>' +
      '<p class="muted2" style="font-size:.8125rem;margin-top:-.25rem">Fortnightly: “this week” or “next week” ' +
      'sets which weeks it lands on, so two fortnightly jobs can take turns. Monthly: the first of the chosen ' +
      'day(s) each month. 0 stars for grown-up jobs.</p>';
  }

  /* weekly / fortnightly (on this week or next) / monthly (first week) */
  var REPEAT_OPTS = [['weekly', 'Every week'], ['fortnightly:this', 'Fortnightly — this week'],
                     ['fortnightly:next', 'Fortnightly — next week'], ['monthly', 'Monthly — first week']];

  function mondayOf(ymdStr) { return addDays(ymdStr, -((dowOf(ymdStr) + 6) % 7)); }

  function repeatValue(c) {
    var r = (c && c.repeat) || 'weekly';
    if (r !== 'fortnightly') return r;
    if (!c.anchor) return 'fortnightly:this';
    var a = Date.parse(mondayOf(c.anchor) + 'T00:00:00Z');
    var t = Date.parse(mondayOf(state.today) + 'T00:00:00Z');
    return Math.round((t - a) / 604800000) % 2 === 0 ? 'fortnightly:this' : 'fortnightly:next';
  }

  function repeatLabel(c) {
    var r = (c && c.repeat) || 'weekly';
    if (r === 'monthly') return 'monthly';
    if (r === 'fortnightly') return repeatValue(c) === 'fortnightly:this' ? 'fortnightly (on this wk)' : 'fortnightly (on next wk)';
    return '';
  }

  function readChoreForm() {
    var title = readForm('c-title').trim();
    var days = readForm('c-days');
    if (!title) { toast('Give the chore a name first.'); return null; }
    if (!days) { toast('Pick at least one day.'); return null; }
    var rv = (readForm('c-repeat') || 'weekly').split(':');
    var st = Number(readForm('c-stars'));
    return {
      title: title, person_id: readForm('c-person') || 'kid', days: days,
      slot: readForm('c-slot') || 'morning', stars: isNaN(st) ? 1 : st,
      repeat: rv[0], start: rv[1] || undefined
    };
  }

  function openChoreManager() {
    if (locked()) { state.afterPin = 'chores'; openPin('Enter the admin PIN to manage chores.'); return; }
    act(GET('/api/chores'), function (d) {
      var list = (d && d.chores) || [];
      D.choreDefs = list;
      var body = (list.length ? '<p class="muted" style="margin-bottom:.75rem">Tap a chore to change it.</p>' +
        list.map(function (c) {
          return '<div class="item chore-def" data-act="chore-edit" data-id="' + esc(c.id) +
            '" role="button" tabindex="0" style="gap:.875rem;' + pstyle(c.person_id) + '">' +
            '<span class="cd-dot"></span>' +
            '<span class="item-text" style="flex:1 1 auto">' + esc(c.title) + '</span>' +
            '<span class="mono muted2" style="font-size:.8125rem">' + esc(c.days) + ' · ' + esc(c.slot) +
            (repeatLabel(c) ? ' · ' + esc(repeatLabel(c)) : '') + (c.stars ? ' · ' + c.stars + '★' : '') + '</span>' +
            '<span class="cd-edit">Edit</span>' +
            '<button class="btn sm danger" data-act="chore-delete" data-id="' + esc(c.id) + '">Delete</button></div>';
        }).join('') : '<div class="empty">No chores set up yet — add the first one below.</div>') +

        '<h3 class="lbl" style="margin:1.5rem 0 .75rem">Add a chore</h3>' + choreFields(null);

      openSheet(body, {
        title: 'Manage chores',
        foot: '<button class="btn primary" data-act="chore-add">Add chore</button>' +
          '<button class="btn" data-act="chores-paste">Paste a list</button>' +
          '<span style="flex:1 1 auto"></span><button class="btn ghost" data-act="close-sheet">Close</button>',
        focus: false
      });
    });
  }

  function openChoreForm(id) {
    var c = (D.choreDefs || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!c) { toast('That chore is no longer here.'); return; }
    openSheet('<p class="muted" style="margin-bottom:1.25rem">Changes take effect today. ' +
      'Stars already earned stay where they are.</p>' + choreFields(c), {
      title: 'Edit chore',
      foot: '<button class="btn primary" data-act="chore-save" data-id="' + esc(c.id) + '">Save</button>' +
        '<button class="btn ghost" data-act="manage-chores">Cancel</button>' +
        '<span style="flex:1 1 auto"></span>' +
        '<button class="btn danger" data-act="chore-delete" data-id="' + esc(c.id) + '">Delete</button>',
      focus: false
    });
  }

  /* Paste a whole list at once: one chore per line,
       Title | Who | Days | Time | Repeat | Stars
     Check first (nothing saved), then Add all. */
  function openChorePaste(text) {
    if (locked()) {
      state.afterPin = 'paste';
      openPin('Enter the admin PIN to add chores.');
      return;
    }
    openSheet('<p class="muted" style="margin-top:0">One chore per line: ' +
      '<span class="mono">Title | Who | Days | Time | Repeat | Stars</span>. ' +
      'Only the first three are needed. Days: Mon, Tue… or Weekdays / Weekends. ' +
      'Time: morning, afternoon or evening (evening if left out). Repeat: weekly, fortnightly, ' +
      'fortnightly next or monthly (weekly if left out). Stars: 0 if left out.</p>' +
      '<textarea class="inp mono chore-paste" id="cb-text" rows="12" spellcheck="false" ' +
      'placeholder="Take out bins | ' + esc((people()[0] || {}).name || 'Name') + ' | Mon | evening | weekly">' +
      esc(text || '') + '</textarea>' +
      '<div id="cbResult" class="cb-result"></div>',
      { title: 'Paste a list of chores', wide: true, focus: false,
        foot: '<button class="btn" data-act="chores-paste-check">Check</button>' +
          '<button class="btn primary" data-act="chores-paste-add">Add all</button>' +
          '<button class="btn ghost" data-act="manage-chores">Back</button>' +
          '<span style="flex:1 1 auto"></span><button class="btn ghost" data-act="close-sheet">Close</button>' });
  }

  function choresPaste(dry) {
    var text = readForm('cb-text');
    if (!text.trim()) { toast('Paste the list in first.'); return; }
    /* If the PIN is turned down mid-way, the pad comes back to this list
       rather than throwing it away. */
    state.chorePasteDraft = text;
    state.afterPin = 'paste';
    act(POST('/api/chores/bulk', { text: text, dry_run: dry }), function (d) {
      state.afterPin = '';
      if (!dry && d && d.created && !d.errors) state.chorePasteDraft = '';
      var rows = (d && d.rows) || [];
      var host = byId('cbResult');
      if (!dry && d && d.created) {
        toast('Added ' + d.created + ' chore' + (d.created === 1 ? '' : 's') +
          (d.errors ? ' — ' + d.errors + ' line(s) skipped' : '') + '.', 5000);
        loadChores().then(renderSoon);
        if (!d.errors) { openChoreManager(); return; }
      }
      if (!host) return;
      host.innerHTML = '<p class="muted">' + (rows.length - d.errors) + ' ready' +
        (d.errors ? ', ' + d.errors + ' to fix' : '') + (dry ? ' — nothing saved yet.' : '.') + '</p>' +
        rows.map(function (r) {
          if (!r.ok) return '<div class="cb-row is-bad"><span class="mono">Line ' + r.line + '</span> ' +
            esc(r.text) + ' — <b>' + esc(r.error) + '</b></div>';
          var c = r.chore;
          return '<div class="cb-row" style="' + pstyle(c.person_id) + '"><span class="cd-dot"></span>' +
            esc(c.title) + ' <span class="muted2 mono">' + esc(nameOf(c.person_id)) + ' · ' + esc(c.days) +
            ' · ' + esc(c.slot) + ' · ' + esc(c.repeat) + (c.stars ? ' · ' + c.stars + '★' : '') + '</span></div>';
        }).join('');
    });
  }

  function addChore() {
    var body = readChoreForm();
    if (!body) return;
    act(POST('/api/chores', body), function () {
      toast('Chore added.');
      loadChores().then(renderSoon);
      openChoreManager();
    });
  }

  function saveChore(id) {
    var body = readChoreForm();
    if (!body) return;
    act(PATCH('/api/chores/' + id, body), function () {
      toast('Chore updated.');
      loadChores().then(renderSoon);
      openChoreManager();
    });
  }

  function deleteChore(id) {
    confirmDialog('Delete this chore?', 'It disappears from everyone\'s list from today.', 'Delete').then(function (ok) {
      if (!ok) return;
      act(DEL('/api/chores/' + id), function () {
        toast('Chore deleted.');
        loadChores().then(renderSoon);
        openChoreManager();
      });
    });
  }

  /* ------------------------------------------------------------- redeem ---- */

  function openRedeem(personId) {
    if (locked()) { openPin('Enter the admin PIN to redeem stars.'); return; }
    act(GET('/api/stars'), function (d) {
      D.stars = d;
      var row = ((d && d.people) || []).filter(function (p) { return p.id === personId; })[0] || { balance: 0 };
      openSheet('<p class="muted" style="margin-bottom:1rem">' + esc(nameOf(personId)) +
        ' has <b class="mono">' + (row.balance || 0) + '</b> stars saved up.</p>' +
        '<div class="field"><label for="r-stars">Stars to redeem</label>' +
        '<input class="inp mono" id="r-stars" type="number" min="1" max="' + (row.balance || 0) +
        '" value="' + Math.min(5, row.balance || 1) + '" style="max-width:10rem;font-size:1.5rem"></div>' +
        '<div class="field"><label for="r-note">What for</label>' +
        '<input class="inp" id="r-note" type="text" placeholder="Ice cream at the shops"></div>',
        {
          title: 'Redeem stars',
          foot: '<button class="btn primary" data-act="redeem-save" data-person="' + esc(personId) + '">Redeem</button>' +
            '<button class="btn ghost" data-act="close-sheet">Cancel</button>'
        });
    });
  }

  function saveRedeem(personId) {
    var n = Number(readForm('r-stars'));
    if (!n || n < 1) { toast('Enter how many stars to redeem.'); return; }
    act(POST('/api/stars/redeem', { person_id: personId, stars: n, note: readForm('r-note').trim() || null }),
      function (r) {
        closeSheet();
        toast(plural(n, 'star', 'stars') + ' redeemed — ' + ((r && r.balance) || 0) + ' left.');
        loadChores().then(renderSoon);
      });
  }

  /* --------------------------------------------------------- meal assigning */

  function openMealPicker(date, slot) {
    var current = mealFor(date, slot) || {};
    var recipes = (D.recipes && D.recipes.recipes) || [];
    var body = '<p class="muted" style="margin-bottom:1rem">' + esc(fmtLongDate(date)) + ' · ' +
      esc(fmtDMY(date)) + ' · ' + esc(slot) + '</p>' +
      '<div class="field"><label>Pick a recipe</label><div class="pick">' +
      (recipes.length ? recipes.map(function (r) {
        var t = recipeMinutes(r);
        return '<button type="button" class="pick-btn' + (current.recipe_id === r.id ? ' is-on' : '') +
          '" data-act="pick-recipe" data-value="' + esc(r.id) + '">' + esc(r.name) +
          (t ? '<span class="mchip warm">' + t + ' min</span>' : '') + '</button>';
      }).join('') : '<span class="muted2">No recipes saved yet.</span>') +
      '<input type="hidden" id="m-recipe" value="' + esc(current.recipe_id || '') + '"></div></div>' +
      '<div class="field"><label for="m-free">Or just type it</label>' +
      '<input class="inp" id="m-free" type="text" value="' + esc(current.free_text || '') +
      '" placeholder="Leftovers"></div>';

    openSheet(body, {
      title: 'Plan ' + slot,
      foot: '<button class="btn primary" data-act="meal-save" data-date="' + esc(date) + '" data-slot="' + esc(slot) + '">Save</button>' +
        (current.recipe_id ? '<button class="btn" data-act="push-groceries" data-date="' + esc(date) +
          '" data-slot="' + esc(slot) + '">Add ingredients to groceries</button>' : '') +
        '<span style="flex:1 1 auto"></span>' +
        '<button class="btn danger" data-act="meal-clear" data-date="' + esc(date) + '" data-slot="' + esc(slot) + '">Clear</button>' +
        '<button class="btn ghost" data-act="close-sheet">Cancel</button>',
      focus: false
    });
  }

  function saveMeal(date, slot, clear) {
    var rid = clear ? null : (readForm('m-recipe') ? Number(readForm('m-recipe')) : null);
    var free = clear ? null : (readForm('m-free').trim() || null);
    act(PUT('/api/mealplan', { date: date, slot: slot, recipe_id: rid, free_text: rid ? null : free }), function () {
      closeSheet();
      toast(clear ? 'Cleared.' : 'Meal saved.');
      loadMealplan(mealAnchor()).then(renderSoon);
    });
  }

  function pushGroceries(date, slot) {
    act(POST('/api/mealplan/push_groceries', { date: date, slot: slot }), function (r) {
      var added = (r && r.added) || [], skipped = (r && r.skipped) || [];
      var msg;
      if (!added.length && !skipped.length) msg = 'That meal has no ingredients saved.';
      else if (!added.length) msg = 'Nothing new — all ' + skipped.length + ' already on the list.';
      else msg = added.length + ' added' + (skipped.length ? ', ' + skipped.length + ' already on the list' : '') + '.';
      toast(msg);
      loadLists();
    });
  }

  /* ------------------------------------------------------- recipe library - */

  function recipeCard(r) {
    var host = recipeHost(r);
    return '<button class="rp-card' + (host ? ' is-imported' : '') +
      '" data-act="recipe-open" data-id="' + esc(r.id) + '">' +
      recipeMedia(r) +
      (host ? '<span class="rp-badge">Imported</span>' : '') +
      '<span class="rp-body">' +
      '<span class="rp-name">' + esc(r.name) + '</span>' +
      (r.notes ? '<span class="rp-notes">' + esc(r.notes) + '</span>' : '') +
      '<span class="rp-chips">' + recipeChips(r) + '</span></span></button>';
  }

  function openRecipes() {
    var recipes = ((D.recipes && D.recipes.recipes) || []).slice();
    var imported = recipes.filter(function (r) { return !!r.source_url; }).length;
    var body =
      '<div class="rp-bar">' +
      '<button class="btn accent" data-act="recipe-import-open">Import from the web</button>' +
      '<button class="btn" data-act="recipe-new">Add by hand</button>' +
      '<span style="flex:1 1 auto"></span>' +
      '<span class="muted2" style="font-size:.8125rem">' +
      plural(recipes.length, 'recipe', 'recipes') +
      (imported ? ' · ' + imported + ' imported' : '') + '</span></div>' +
      (recipes.length
        ? '<div class="rp-grid">' + recipes.map(recipeCard).join('') + '</div>'
        : '<div class="empty">No recipes yet — import one from the web or add it by hand.</div>');
    openSheet(body, { title: 'Recipes', wide: true, focus: false });
  }

  function openRecipeDetail(id) {
    var r = recipeById(id);
    if (!r) { toast('That recipe is no longer here.'); return; }
    var host = recipeHost(r);
    var m = r.meta || {};
    var ing = (r.ingredients || []);
    /* API.md: meta.steps is the method — three brisk steps on the starters,
       the site's own on an import. The kiosk never navigates away, so the
       method has to be readable here or it may as well not exist. */
    var steps = (m.steps || []).filter(function (s) { return String(s || '').trim(); });
    /* Photo first, ingredients second — the owner's ask is "click a recipe,
       see what's in it and what it looks like", so nothing else goes above. */
    var body =
      recipeMedia(r, 'rp-hero') +
      '<h3 class="rp-h">' + esc(r.name) + '</h3>' +
      '<div class="rp-chips" style="margin:.75rem 0 0">' + recipeChips(r, { quiet: true }) +
      (m.author ? '<span class="mchip src">' + esc(m.author) + '</span>' : '') + '</div>' +
      '<h4 class="lbl" style="margin:1.5rem 0 .5rem">Ingredients</h4>' +
      (ing.length
        ? '<ul class="ing-list">' + ing.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>'
        : '<div class="empty" style="padding:.5rem 0">No ingredients saved.</div>') +
      (steps.length
        ? '<h4 class="lbl" style="margin:1.5rem 0 .5rem">Method</h4>' +
          '<ol class="step-list">' + steps.map(function (s, i) {
            return '<li><span class="sn mono">' + (i + 1) + '</span>' +
              '<span class="st">' + esc(s) + '</span></li>';
          }).join('') + '</ol>'
        : '') +
      (r.notes ? '<p class="muted rp-note">' + esc(r.notes) + '</p>' : '') +
      /* Credit, not an instruction: the method above is the site's work, so
         the panel names the site and the author and prints the address. It is
         a kiosk locked to this app, so the URL is shown, never linked. */
      (host
        ? '<div class="rp-source-note"><div class="k">From ' + esc(host) +
          (m.author ? ' by ' + esc(m.author) : '') + ' — full original at:</div>' +
          '<div class="v">' + esc(r.source_url) + '</div></div>'
        : '');
    openSheet(body, {
      title: 'Recipe',
      wide: true,
      focus: false,
      foot: '<button class="btn" data-act="recipes">All recipes</button>' +
        '<button class="btn primary" data-act="recipe-edit" data-id="' + esc(r.id) + '">Edit</button>' +
        '<span style="flex:1 1 auto"></span>' +
        '<button class="btn danger" data-act="recipe-delete" data-id="' + esc(r.id) + '">Delete</button>' +
        '<button class="btn ghost" data-act="close-sheet">Close</button>'
    });
  }

  function openRecipeImport() {
    openSheet(
      '<div class="field"><label for="ri-url">Recipe link</label>' +
      '<input class="inp rp-url" id="ri-url" type="url" inputmode="url" autocomplete="off" ' +
      'placeholder="https://www.recipetineats.com/…">' +
      '<div class="hint">Works with RecipeTin Eats and most recipe sites.</div></div>' +
      '<p class="muted2" style="font-size:.875rem">The panel keeps the name, ingredients, times ' +
      'and the method, and credits the site it came from.</p>' +
      '<div id="ri-err"></div>',
      {
        title: 'Import a recipe',
        foot: '<button class="btn accent" data-act="recipe-import-run">Import</button>' +
          '<span style="flex:1 1 auto"></span>' +
          '<button class="btn ghost" data-act="recipes">Cancel</button>'
      });
  }

  function importError(msg) {
    var host = byId('ri-err');
    if (!host) { toast(msg); return; }
    host.innerHTML = '<div class="err-note">' + esc(msg) + '</div>';
  }

  /* Deliberately not routed through act(): a 422 from the importer is already
     a human-readable sentence and belongs in the sheet, not a toast. */
  function runRecipeImport() {
    var url = readForm('ri-url').trim();
    if (!url) { importError('Paste a recipe link first.'); return; }
    var btn = document.querySelector('[data-act="recipe-import-run"]');
    if (btn) { btn.textContent = 'Importing…'; btn.setAttribute('disabled', ''); }
    var host = byId('ri-err');
    if (host) host.innerHTML = '';
    POST('/api/recipes/import', { url: url }).then(function (r) {
      markOnline();
      renderSyncNote();
      loadRecipes().then(function () {
        render();
        openImportedRecipe(r);
      });
    }, function (err) {
      markOffline(err);
      renderSyncNote();
      if (btn) { btn.textContent = 'Import'; btn.removeAttribute('disabled'); }
      importError((err && err.message) || 'Could not reach the panel. It will retry.');
    });
  }

  function openImportedRecipe(r) {
    if (!r) { openRecipes(); return; }
    openSheet(
      '<p class="muted" style="margin-bottom:1rem">Imported and saved to the recipe book.</p>' +
      '<div class="rp-grid" style="grid-template-columns:minmax(0,22rem)">' + recipeCard(r) + '</div>',
      {
        title: 'Imported',
        focus: false,
        foot: '<button class="btn primary" data-act="recipes">Done</button>' +
          '<button class="btn" data-act="recipe-import-open">Import another</button>'
      });
  }

  /* Hand-entered and imported recipes share this form. PATCH only carries
     name/notes/ingredients, so an imported recipe keeps its source link,
     servings and times however it is edited.

     No method field on purpose: API.md's PATCH accepts name/notes/ingredients
     only — `meta.steps` is written by the importer and the starter pack, and
     a textarea here would silently throw the edit away. If the backend ever
     accepts steps, add it here and to readRecipeForm() together. */
  function openRecipeForm(r) {
    var host = r ? recipeHost(r) : null;
    openSheet(
      '<div class="field"><label for="rp-name">Name</label>' +
      '<input class="inp" id="rp-name" type="text" placeholder="Spag bol" value="' +
      esc(r ? r.name : '') + '"></div>' +
      '<div class="field"><label for="rp-ing">Ingredients (one per line)</label>' +
      '<textarea class="inp" id="rp-ing" style="min-height:11rem" ' +
      'placeholder="Beef mince&#10;Tinned tomatoes">' +
      esc(r ? (r.ingredients || []).join('\n') : '') + '</textarea></div>' +
      '<div class="field"><label for="rp-notes">Notes</label>' +
      '<input class="inp" id="rp-notes" type="text" placeholder="Optional" value="' +
      esc(r && r.notes ? r.notes : '') + '"></div>' +
      (host ? '<p class="muted2" style="font-size:.875rem">The link to ' + esc(host) +
        ', the method, the times and the servings stay as they were imported.</p>' : ''),
      {
        title: r ? 'Edit recipe' : 'Add a recipe',
        foot: (r
          ? '<button class="btn primary" data-act="recipe-save" data-id="' + esc(r.id) + '">Save changes</button>' +
            '<span style="flex:1 1 auto"></span>' +
            '<button class="btn ghost" data-act="recipe-open" data-id="' + esc(r.id) + '">Cancel</button>'
          : '<button class="btn primary" data-act="recipe-add">Add recipe</button>' +
            '<span style="flex:1 1 auto"></span>' +
            '<button class="btn ghost" data-act="recipes">Cancel</button>')
      });
  }

  function readRecipeForm() {
    var name = readForm('rp-name').trim();
    if (!name) { toast('Give the recipe a name first.'); return null; }
    return {
      name: name,
      ingredients: readForm('rp-ing').split('\n').map(function (s) { return s.trim(); })
        .filter(function (s) { return s; }),
      notes: readForm('rp-notes').trim() || null
    };
  }

  function addRecipe() {
    var body = readRecipeForm();
    if (!body) return;
    act(POST('/api/recipes', body),
      function () { toast('Recipe added.'); loadRecipes().then(openRecipes); });
  }

  function saveRecipe(id) {
    var body = readRecipeForm();
    if (!body) return;
    act(PATCH('/api/recipes/' + id, body), function () {
      toast('Recipe updated.');
      loadRecipes().then(function () { render(); openRecipeDetail(id); });
    });
  }

  /* ------------------------------------------------------------- camera ---- */

  /* One channel, full size. Opened from the wall it gets a Back key that
     returns to the wall; opened from a single-camera house it just closes. */
  /* Live feed unreachable — the add-on can't reach HA's stream endpoint, or
     the DVR dropped the channel. Fall back to the still snapshot and let
     refreshCameras() take over, so the view degrades to what it did before
     live streaming existed rather than to a broken-image icon. */
  window.__camLiveFail = function (img) {
    var fb = img.getAttribute('data-fallback');
    img.removeAttribute('onerror');          // never loop on a dead fallback
    img.removeAttribute('data-cam-live');
    if (fb) img.src = fb;
  };

  function openCamera(entity, fromGrid) {
    var tiles = (D.ha && D.ha.tiles) || [];
    var t = tiles.filter(function (x) { return x.entity === entity; })[0];
    if (!t) return;
    /* Full screen is where you actually want moving pictures, so this one is
       the live MJPEG feed rather than the periodic snapshot the tiles carry.
       data-cam-live keeps refreshCameras() from re-stamping it — see there.
       If the stream can't be reached the <img> errors and we fall back to the
       snapshot, so a dead feed degrades to a still rather than a blank box. */
    openSheet('<div style="text-align:center">' +
      '<div class="cam-full-lab">' + esc(t.label) + '</div>' +
      '<img class="cam-full" data-cam="' + esc(entity) + '"' + (MOCK ? '' : ' data-cam-live="1"') +
      ' decoding="async" src="' + esc(camLiveSrc(t)) + '"' +
      ' onerror="window.__camLiveFail(this)"' +
      ' data-fallback="' + esc(camSrc(t)) + '" alt="' + esc(t.label) + '">' +
      '<div class="cam-full-acts">' +
      (fromGrid ? '<button class="btn" data-act="cam-grid">' + ICON.left + 'All cameras</button>' : '') +
      '<button class="btn" data-act="close-sheet">Close</button></div></div>',
      { raw: true, centre: true });
  }

  /* --------------------------------------------------------------- chores -- */

  /* THE GOAL MOMENT — every chore on one person's list ticked off. A short,
     unmissable full-screen cheer in that person's own colour, then it clears
     itself. Deliberately not a sheet: nothing to dismiss, nothing to tap
     wrong, and it can't strand a kid in a modal. Tapping skips it. */
  function cheerAllDone(p) {
    var host = byId('cheerHost');
    if (!host) return;
    var stars = '';
    for (var i = 0; i < 18; i++) {
      stars += '<i style="left:' + (3 + (i * 5.4) % 94).toFixed(1) + '%;' +
        'animation-delay:' + (i * 55) + 'ms;' +
        'animation-duration:' + (1500 + (i % 4) * 260) + 'ms">' + ICON.star + '</i>';
    }
    host.innerHTML = '<div class="cheer" style="' + pstyle(p.id) + '">' +
      '<div class="cheer-stars">' + stars + '</div>' +
      '<div class="cheer-card">' +
      '<div class="cheer-tick">' + ICON.tick + '</div>' +
      '<div class="cheer-name">' + esc(p.name) + '</div>' +
      '<div class="cheer-sub">All chores done!</div>' +
      '<div class="cheer-stars-won">' + starPips(p.stars_week || 0, 10, true) + '</div>' +
      '</div></div>';
    host.hidden = false;
    clearTimeout(cheerTimer);
    cheerTimer = setTimeout(clearCheer, 4200);
  }

  var cheerTimer = null;
  function clearCheer() {
    var host = byId('cheerHost');
    if (!host || host.hidden) return;
    host.hidden = true;
    host.innerHTML = '';
    clearTimeout(cheerTimer);
  }

  function toggleChore(el, choreId, personId) {
    var ch = D.chores;
    var p = null, c = null;
    if (ch && ch.people) {
      ch.people.forEach(function (pp) {
        (pp.chores || []).forEach(function (cc) {
          if (String(cc.id) === String(choreId)) { p = pp; c = cc; }
        });
      });
    }
    if (!c) return;
    var nowDone = !c.done;
    c.done = nowDone;
    p.stars_week = Math.max(0, (p.stars_week || 0) + (nowDone ? (c.stars || 1) : -(c.stars || 1)));
    el.classList.toggle('is-done', nowDone);

    var calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (nowDone && !calm) {
      /* A tick is worth celebrating at kid-legible scale: 14 pieces over a
         wider arc, a couple of them stars, and the row itself pops. The old
         8 thin bars read as a rendering glitch from across the kitchen. */
      var burst = document.createElement('span');
      burst.className = 'burst';
      var html = '';
      for (var i = 0; i < 14; i++) {
        var ang = Math.round((i * 360 / 14) + (i % 2 ? 9 : 0));
        html += '<i class="' + (i % 3 === 0 ? 'star' : '') + '" style="--r:' + ang +
          'deg;--d:' + (2.6 + (i % 3) * 0.55).toFixed(2) + 'rem;animation-delay:' +
          (i * 9) + 'ms"></i>';
      }
      burst.innerHTML = html;
      el.appendChild(burst);
      el.classList.remove('just-done');
      void el.offsetWidth;                       // replay the pop
      el.classList.add('just-done');
      setTimeout(function () {
        if (burst.parentNode) burst.parentNode.removeChild(burst);
        el.classList.remove('just-done');
      }, 1100);

      /* The actual goal: everything on their list, done. That deserves more
         than the same burst the fifth-last chore got. */
      var list = p.chores || [];
      if (list.length > 1 && list.every(function (x) { return x.done; })) {
        cheerAllDone(p);
      }
    }

    act(POST('/api/chores/' + choreId + '/toggle?date=' + state.today), function () {
      setTimeout(function () { loadChores().then(renderSoon); }, 900);
    });
  }

  /* --------------------------------------------------------------- lists --- */

  function addItem(listId, input) {
    var text = input.value.trim();
    if (!text) return;
    input.value = '';
    act(POST('/api/lists/' + listId + '/items', { text: text }), function () {
      loadLists().then(renderSoon);
    });
  }

  function toggleItem(id) {
    var lists = (D.lists && D.lists.lists) || [];
    var it = null;
    lists.forEach(function (l) {
      (l.items || []).forEach(function (i) { if (String(i.id) === String(id)) it = i; });
    });
    if (!it) return;
    it.done = !it.done;
    render();
    act(PATCH('/api/items/' + id, { done: !!it.done }), function () { loadLists(); });
  }

  function deleteItem(id, text) {
    confirmDialog('Delete “' + text + '”?', 'It will be removed from the list.', 'Delete').then(function (ok) {
      if (!ok) return;
      act(DEL('/api/items/' + id), function () { toast('Deleted.'); loadLists().then(renderSoon); });
    });
  }

  /* Only lists the family added themselves offer this — the affordance is not
     rendered on Groceries or To-do at all. */
  function deleteList(id, name) {
    confirmDialog('Delete “' + name + '”?', 'The list and everything on it goes with it.', 'Delete')
      .then(function (ok) {
        if (!ok) return;
        act(DEL('/api/lists/' + id), function () { toast('List deleted.'); loadLists().then(renderSoon); });
      });
  }

  function newList() {
    openSheet('<div class="field"><label for="l-name">List name</label>' +
      '<input class="inp" id="l-name" type="text" placeholder="Hardware"></div>' +
      '<div class="field"><label for="l-kind">Kind</label>' +
      '<select class="inp" id="l-kind"><option value="custom">Custom</option>' +
      '<option value="grocery">Grocery</option><option value="todo">To-do</option></select></div>',
      {
        title: 'New list',
        foot: '<button class="btn primary" data-act="list-create">Create</button>' +
          '<button class="btn ghost" data-act="close-sheet">Cancel</button>'
      });
  }

  /* ------------------------------------------------------------ HA actions - */

  /* ---- press feedback: a tapped key changes colour so nobody taps twice ----
     Sending (filled) -> Done (green, with a tick) or Didn't go (warn), then
     back to normal. The view is rebuilt by every poll and every optimistic
     update, so the state lives here keyed by entity + action + label, and
     paintPresses() puts it back on whichever button now carries that key.
     A key that is sending or showing Done ignores further taps — that is the
     double press this exists to stop. Steppers (− / +, volume) only flash:
     tapping them repeatedly is the point. */
  var PRESS = {};
  var PRESS_HOLD = { sending: 15000, done: 2000, fail: 3000, flash: 450 };
  var PRESS_TEXT = { sending: 'Sending…', done: '✓ Done', fail: 'Didn’t go' };
  /* a toggle's key swaps itself when it lands (Turn on -> Turn off, Osc off
     -> Osc on, Play -> Pause, Mute -> Unmute): both halves share one key so
     the tick stays on the button that took its place */
  var PRESS_PAIR = { turn_on: 'power', turn_off: 'power', oscillate_on: 'osc',
    oscillate_off: 'osc', play: 'playpause', pause: 'playpause',
    mute: 'mute', unmute: 'mute' };

  function pressKey(btn) {
    var a = btn.dataset.action || '';
    return (btn.dataset.entity || '') + '|' +
      (PRESS_PAIR[a] || (a + '|' + (btn.dataset.label || '')));
  }

  function setPress(key, phase) {
    var p = PRESS[key];
    if (p) clearTimeout(p.timer);
    if (!phase) { delete PRESS[key]; paintPresses(); return; }
    PRESS[key] = {
      phase: phase,
      timer: setTimeout(function () { delete PRESS[key]; paintPresses(); }, PRESS_HOLD[phase])
    };
    paintPresses();
  }

  function paintPresses() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-act="ha"]'), function (b) {
      var p = PRESS[pressKey(b)];
      var phase = p ? p.phase : '';
      if ((b.dataset.press || '') === phase) return;
      if (phase) b.dataset.press = phase; else delete b.dataset.press;
      /* swap the words only on a plain text key whose words are its label —
         icon keys (Sonos transport, the pause on the card) keep their icon */
      var lbl = b.dataset.label;
      var plain = lbl && b.children.length === 0 && !b.classList.contains('vol') &&
        !b.classList.contains('cl-step');
      if (plain) b.textContent = PRESS_TEXT[phase] || lbl;
    });
  }

  /* a poll or optimistic render rebuilds the buttons — repaint after it */
  new MutationObserver(function () {
    if (Object.keys(PRESS).length) paintPresses();
  }).observe(document.body, { childList: true, subtree: true });

  function haSend(btn, quiet) {
    var body = { entity: btn.dataset.entity, action: btn.dataset.action };
    if (btn.dataset.value !== undefined && btn.dataset.value !== '') {
      /* select_source and launch_app carry a name — a Sonos favourite, or a
         TV app — and are the only string values in the contract, so they
         must not go through Number(). */
      body.value = btn.dataset.vstr === '1' ? btn.dataset.value : Number(btn.dataset.value);
    }
    var key = pressKey(btn);
    var step = !!STEP_ATTR[body.action];
    setPress(key, step ? 'flash' : 'sending');
    act(POST('/api/ha/action', body), function () {
      if (!step) setPress(key, 'done');
      /* the key itself says Done now; the toast is only for keys that can't
         carry the words (icon-only keys) */
      if (!quiet && !step && btn.children.length) toast('Sent.');
      reloadHaAfterTap();
    }).then(function (ok) {
      if (!ok && !step) setPress(key, 'fail');
      /* It didn't go through, so stop holding what it would have done. */
      if (!ok) {
        if (body.action === 'join' || body.action === 'unjoin') {
          holds = holds.filter(function (h) { return h.attr !== 'group_members'; });
        } else {
          dropHolds(body.entity);
        }
        loadHa().then(renderSoon);
      }
      /* No-op if render() already replaced this node (the optimistic
         branches above, or a poll landing mid-flight) — only next/previous
         actually still needs the flag lifted. */
      btn.disabled = false;
      btn.classList.remove('is-busy');
    });
  }

  /* Actions whose value is just a number on the tile: tapping one paints the
     new value straight away so repeat taps step instead of fighting the poll.
     set_temperature joined them when the confirm-tap came off the aircon. */
  var STEP_ATTR = { volume_set: 'volume', set_percentage: 'percentage', set_temperature: 'setpoint' };

  /* Every tap acts at once. There used to be a tap-again-to-confirm arm on the
     appliance keys — covers, switches, heating on/off — on the theory that
     those are the ones you would hate to hit by accident. On a wall panel it
     read as the button being broken: the owner's call is that a finger on a
     panel in your own hallway means what it says. */
  function haTap(btn) {
    /* on its way, or just landed: a second tap here is the "did it work?"
       press, not a new request — let the colour answer it instead */
    var held = PRESS[pressKey(btn)];
    if (held && (held.phase === 'sending' || held.phase === 'done')) return;
    var action = btn.dataset.action;
    var attr = STEP_ATTR[action];
    var tiles = (D.ha && D.ha.tiles) || [];
    var t = tiles.filter(function (x) { return x.entity === btn.dataset.entity; })[0];
    var playPause = action === 'play' || action === 'pause';
    if (action === 'volume_set' && t && t.type === 'media') {
      var capped = capVol(Number(btn.dataset.value), t.attrs && t.attrs.volume);
      btn.dataset.value = String(capped);
    }
    if (attr) {                           // optimistic, so repeat taps step
      if (t && t.attrs) {
        t.attrs[attr] = Number(btn.dataset.value);
        holdValue(t.entity, attr, t.attrs[attr]);
        if (attr === 'percentage' && t.attrs.percentage > 0) { t.attrs.on = true; t.state = 'on'; }
        render();
      }
    } else if (action === 'set_fan_mode') {   // light the new speed at once
      if (t && t.attrs) {
        t.attrs.fan_mode = btn.dataset.value;
        holdValue(t.entity, 'fan_mode', t.attrs.fan_mode);
        render();
      }
    } else if (action === 'select_source' || action === 'play_shuffled' || action === 'launch_app') {
      /* Shared by Sonos favourites and the TV app picker — both slots are set
         unconditionally and each consumer (startingSource/tvStartingSource)
         checks its own entity, so the one that doesn't apply here is just
         inert rather than something to branch on. render() covers the TV
         tile itself; the two update*() calls cover whichever sheet is open. */
      state.npStart = { entity: btn.dataset.entity, name: btn.dataset.value, at: Date.now() };
      state.tvStart = { entity: btn.dataset.entity, name: btn.dataset.value, at: Date.now() };
      updateNowPlaying();
      updateTvApps();
      render();
    } else if (playPause) {
      /* Optimistic, same reason as volume above: Sonos itself can take a
         couple of seconds to react, and with nothing changing on screen
         in the meantime a tap reads as dead rather than just slow. */
      if (t && t.attrs) {
        t.attrs.playing = action === 'play';
        holdValue(t.entity, 'playing', t.attrs.playing);
        render();
      }
    } else if (action === 'join' || action === 'unjoin') {
      regroup(function (all) { applyGroupLocally(all, action, btn.dataset.entity, btn.dataset.value); });
      render();
    } else if (action === 'oscillate_on' || action === 'oscillate_off') {
      if (t && t.attrs) { t.attrs.oscillating = action === 'oscillate_on'; render(); }
    } else if (action === 'next' || action === 'previous') {
      /* Nothing to predict here, so at least show the tap landed and
         stop a second tap piling on while this one is still in flight. */
      btn.disabled = true;
      btn.classList.add('is-busy');
    } else if ((action === 'turn_on' || action === 'turn_off') && t && t.type === 'tv') {
      /* Deliberately NOT optimistic, unlike the speakers. A television takes
         several seconds to actually come up, and turn_on fails outright on a
         set without Wake-on-LAN — painting "On" would flip to Off on the next
         refresh and back again if it did wake, which is worse than waiting.
         So: show the tap landed, and let the poll say what really happened. */
      btn.disabled = true;
      btn.classList.add('is-busy');
    }
    haSend(btn, !!attr || action === 'select_source' || action === 'play_shuffled' || action === 'launch_app' ||
      playPause || action === 'join' || action === 'unjoin');
  }

  /* ------------------------------------------------------- event delegation */

  function switchView(view) {
    state.view = view;
    state.wgScrolled = false;      // a fresh week centres itself on now again
    if (state.view === 'lists') loadLists().then(renderSoon);
    if (state.view === 'chores') loadChores().then(renderSoon);
    loadMealplan(mealAnchor()).then(renderSoon);
    loadAgenda().then(renderSoon);
    render();
    /* In portrait the stage is the page scroller, so a new view has to start
       at the top — in landscape nothing scrolls and this is a no-op. */
    if (window.scrollY) window.scrollTo(0, 0);
  }

  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    var a = el.dataset.act;

    switch (a) {
      case 'more': openMoreSheet(); break;
      case 'more-view': closeSheet(); switchView(el.dataset.view); break;
      case 'view': switchView(el.dataset.view); break;

      case 'nav': {
        var delta = Number(el.dataset.delta);
        state.wgScrolled = false;
        if (state.view === 'day') state.cursor = addDays(state.cursor, delta);
        else if (state.view === 'week' || state.view === 'meals') state.cursor = addDays(mondayOf(state.cursor), delta * 7);
        else if (state.view === 'month') {
          var p = state.cursor.split('-').map(Number);
          var m = p[1] - 1 + delta, y = p[0] + Math.floor(m / 12);
          m = ((m % 12) + 12) % 12;
          state.cursor = y + '-' + pad2(m + 1) + '-01';
        }
        loadMealplan(mealAnchor()).then(renderSoon);
        loadAgenda().then(renderSoon);
        render();
        break;
      }

      case 'nav-today':
        state.cursor = state.today;
        state.wgScrolled = false;
        loadMealplan(mealAnchor()).then(renderSoon);
        loadAgenda().then(renderSoon);
        render();
        break;

      case 'open-day':
        state.cursor = el.dataset.date;
        state.view = 'day';
        closeSheet();
        render();
        break;

      case 'peek-day': openDayPeek(el.dataset.date, el); break;

      case 'event': openEventDetail(el.dataset.id); break;
      case 'add-event': openEventForm(null, el.dataset.date || state.cursor || state.today); break;
      case 'edit-event': {
        var ev = findEvent(el.dataset.id);
        if (ev) openEventForm(ev);
        break;
      }
      case 'save-event': saveEvent(el.dataset.id); break;
      case 'delete-event': deleteEvent(el.dataset.id); break;

      case 'chore': toggleChore(el, el.dataset.id, el.dataset.person); break;
      case 'redeem': openRedeem(el.dataset.person); break;
      case 'redeem-save': saveRedeem(el.dataset.person); break;
      case 'manage-chores': openChoreManager(); break;
      case 'chores-paste': openChorePaste(); break;
      case 'chores-paste-check': choresPaste(true); break;
      case 'chores-paste-add': choresPaste(false); break;
      case 'chore-add': addChore(); break;
      case 'chore-edit': openChoreForm(el.dataset.id); break;
      case 'chore-save': saveChore(el.dataset.id); break;
      case 'chore-delete': deleteChore(el.dataset.id); break;

      case 'item': toggleItem(el.dataset.id); break;
      case 'add-item': break;   // handled on submit
      case 'new-list': newList(); break;
      case 'list-create': {
        var name = readForm('l-name').trim();
        if (!name) { toast('Give the list a name first.'); break; }
        act(POST('/api/lists', { name: name, kind: readForm('l-kind') || 'custom' }), function () {
          closeSheet(); loadLists().then(renderSoon);
        });
        break;
      }

      case 'meal': openMealPicker(el.dataset.date, el.dataset.slot); break;
      case 'meal-save': saveMeal(el.dataset.date, el.dataset.slot, false); break;
      case 'meal-clear': saveMeal(el.dataset.date, el.dataset.slot, true); break;
      case 'push-groceries':
        e.stopPropagation();
        pushGroceries(el.dataset.date, el.dataset.slot);
        break;
      case 'toggle-meals': state.showOtherMeals = !state.showOtherMeals; render(); break;
      case 'recipes': openRecipes(); break;
      case 'recipe-new': openRecipeForm(null); break;
      case 'recipe-open': openRecipeDetail(el.dataset.id); break;
      case 'recipe-edit': openRecipeForm(recipeById(el.dataset.id)); break;
      case 'recipe-save': saveRecipe(el.dataset.id); break;
      case 'recipe-import-open': openRecipeImport(); break;
      case 'recipe-import-run': runRecipeImport(); break;
      case 'recipe-add': addRecipe(); break;
      case 'recipe-delete': {
        var rid = el.dataset.id;
        var rr = recipeById(rid);
        confirmDialog('Delete “' + ((rr && rr.name) || 'this recipe') + '”?',
          'It will be removed from the recipe book. Meals already planned keep their name.',
          'Delete').then(function (ok) {
            if (!ok) return;
            act(DEL('/api/recipes/' + rid), function () {
              toast('Recipe deleted.');
              loadRecipes().then(function () { render(); openRecipes(); });
            });
          });
        break;
      }
      case 'pick-recipe': {
        var host = el.parentNode;
        Array.prototype.forEach.call(host.querySelectorAll('.pick-btn'), function (b) { b.classList.remove('is-on'); });
        var hid = host.querySelector('input[type=hidden]');
        if (hid.value === el.dataset.value) { hid.value = ''; }
        else { hid.value = el.dataset.value; el.classList.add('is-on'); byId('m-free').value = ''; }
        break;
      }

      case 'imports': openImports(); break;
      case 'imp-toggle': {
        var s = impSel[el.dataset.imp] && impSel[el.dataset.imp][el.dataset.index];
        if (s) {
          s.on = !s.on;
          var sb = document.querySelector('.sheet-body');
          var top = sb ? sb.scrollTop : 0;
          openImports();
          sb = document.querySelector('.sheet-body');
          if (sb) sb.scrollTop = top;
        }
        break;
      }
      case 'imp-approve': approveImport(el.dataset.imp); break;
      case 'imp-dismiss': dismissImport(el.dataset.imp); break;

      case 'settings': openSettings(); break;
      case 'assist': openAssist(); break;
      case 'assist-mic': assistMic(); break;
      case 'assist-send': break;   // handled on submit
      case 'pick-skin': {
        if (el.dataset.skin === state.skin) break;
        applySkin(el.dataset.skin);
        /* redraw the sheet in the new material, holding its scroll — the
           picker has to repaint anyway to move the ring */
        var sb = document.querySelector('.sheet-body');
        var top = sb ? sb.scrollTop : 0;
        openSettings();
        sb = document.querySelector('.sheet-body');
        if (sb) sb.scrollTop = top;
        break;
      }
      case 'pick-theme-mode': {
        if (el.dataset.mode === state.themeMode) break;
        setThemeMode(el.dataset.mode);
        var sbt = document.querySelector('.sheet-body');
        var topt = sbt ? sbt.scrollTop : 0;
        openSettings();
        sbt = document.querySelector('.sheet-body');
        if (sbt) sbt.scrollTop = topt;
        break;
      }
      case 'open-pin': openPin(); break;
      case 'pin-key': pinKey(el.dataset.key); break;
      case 'pin-save': {
        var tryPin = readForm('pin-val').trim();
        if (!tryPin) { state.pin = ''; closeSheet(); toast('PIN cleared.'); break; }
        /* Checked here, so a wrong PIN is caught on the pad — not on the
           first save, where the form you'd filled in was lost with it. */
        state.pin = tryPin;
        POST('/api/pin/check').then(function () {
          closeSheet();
          var next = state.afterPin;
          state.afterPin = '';
          if (next === 'arrange') startArrange();
          else if (next === 'chores') openChoreManager();
          else if (next === 'paste') openChorePaste(state.chorePasteDraft);
          else toast('PIN saved for this session.');
        }, function (err) {
          state.pin = '';
          openPin(err && err.status === 403
            ? 'That isn’t the admin PIN. It’s the admin_pin in the Family Panel add-on’s Configuration (0000 unless it was changed) — not your Home Assistant password.'
            : 'Couldn’t check the PIN — is the panel online?', { shake: true });
        });
        break;
      }
      case 'arrange-tiles':
        if (!locked()) startArrange();
        else { state.afterPin = 'arrange'; openPin('Enter the admin PIN to arrange the home tiles.'); }
        break;
      case 'pin-clear': state.pin = ''; closeSheet(); toast('Locked again.'); break;

      case 'pick-person': {
        var wrap = el.parentNode;
        Array.prototype.forEach.call(wrap.querySelectorAll('.pick-btn'), function (b) { b.classList.remove('is-on'); });
        el.classList.add('is-on');
        byId(el.dataset.name).value = el.dataset.value;
        break;
      }

      case 'warning-open': openWarning(el.dataset.id); break;
      case 'trip-detail': openTripDetail(el.dataset.id); break;
      case 'announce-toggle': toggleAnnounce(); break;
      case 'traffic-map': openTrafficMap(el.dataset.id); break;
      case 'maps': openMapsSheet(); break;
      case 'maps-go': mapsGo(); break;
      case 'maps-mic': mapsMic(); break;
      case 'trips': openTrips(); break;
      case 'trip-edit': openTrips(el.dataset.id); break;
      case 'trip-save': saveTrip(); break;
      case 'trip-day': el.classList.toggle('is-on'); break;
      case 'drive-check': driveCheck(el); break;
      case 'traffic-test':
        el.disabled = true;
        act(GET('/api/trips/test'), function (d) {
          D.traffic = (d && d.traffic) || D.traffic;
          var host = byId('trafficStatus');
          if (host) host.innerHTML = trafficStatusHtml();
          toast(d && d.minutes != null ? 'Google Maps works: ' + d.minutes + ' min to ' + d.destination + ' right now.'
            : (d && d.traffic && !d.traffic.configured
               ? 'No Google Maps key yet — add google_maps_api_key in the add-on options and restart it.'
               : 'Google Maps: ' + ((d && d.traffic && d.traffic.error) || 'no answer')), 9000);
        }).then(function () { el.disabled = false; });
        break;
      case 'trip-del':
        act(DEL('/api/trips/' + encodeURIComponent(el.dataset.id)), function () {
          openTrips();
          loadTripsNext();
        });
        break;
      case 'toggle-day': {
        el.classList.toggle('is-on');
        var box = el.parentNode;
        var days = Array.prototype.filter.call(box.querySelectorAll('.pick-btn'), function (b) {
          return b.classList.contains('is-on');
        }).map(function (b) { return b.dataset.day; });
        byId('c-days').value = days.join(',');
        break;
      }

      case 'toggle': {
        el.classList.toggle('is-on');
        var on = el.classList.contains('is-on');
        byId(el.dataset.name).value = on ? '1' : '';
        if (el.dataset.name === 'f-allday' && byId('f-when')) {
          byId('f-when').classList.toggle('is-allday', on);
        }
        break;
      }

      case 'ha': haTap(el); break;
      case 'cam': camTap(el); break;
      case 'cams': openCameraGrid(); break;
      case 'cam-grid': openCameraGrid(); break;
      case 'media-open': openNowPlaying(el.dataset.entity); break;
      case 'sonos-open': openSonosSheet(); break;
      case 'sonos-shuffle':
        setSonosShuffle(!sonosShuffle());
        updateNowPlaying();
        updateSonosSheet();
        break;
      case 'music-play': musicPlay(el); break;
      case 'music-search-clear':
        if (state.music) { state.music.q = ''; state.music.results = null; }
        Array.prototype.forEach.call(document.querySelectorAll('.mu-search-in'), function (i) { i.value = ''; });
        paintMusicBody();
        break;
      case 'music-src':
        setMusicSrc(el.dataset.src || 'favs');
        if (state.music) { state.music.q = ''; state.music.results = null; }
        if (el.dataset.src === 'favs') { refreshMusicViews(); break; }
        if (state.music) { state.music.items = []; state.music.loading = false; }
        loadMusic();
        break;
      case 'music-refresh': state.music && (state.music.loading = false); loadMusic(); break;
      case 'sonos-surprise': {
        if (curSrc() !== 'favs') { musicSurprise(el); break; }
        var st = mediaTile(el.dataset.entity);
        var pick = st && surprisePick(st);
        if (!pick) { toast('No favourites to pick from yet.'); break; }
        el.dataset.action = 'play_shuffled';
        el.dataset.value = pick;
        el.dataset.vstr = '1';
        haTap(el);
        toast('Playing ' + pick + ', shuffled.');
        break;
      }
      case 'sonos-target':
        state.sonosTarget = el.dataset.entity;
        updateSonosSheet();
        break;
      case 'sports-open': openSportsSheet(); break;
      case 'fuel-open': openFuel(); break;
      case 'ac-all-off':
        climateTiles().filter(function (t) { return acIsOn(t) && t.allow_action; }).forEach(function (t) {
          act(POST('/api/ha/action', { entity: t.entity, action: 'turn_off' }), function () { reloadHaAfterTap(); });
          t.state = 'off';
        });
        render();
        break;
      case 'radar': openRadarSheet(); break;
      case 'fuel-go':
        closeSheet();
        MAPS.from = '';
        openMapsSheet();
        mapsGo(el.dataset.addr);
        break;
      case 'tv-apps-open': openTvApps(el.dataset.entity); break;
      case 'sonos-share': openSonosShare(); break;
      case 'sonos-all': sonosEverywhere(); break;
      case 'sonos-pause-all': sonosPauseAll(); break;
      case 'announce-open': openAnnounce(); break;
      case 'announce-room': toggleAnnounceRoom(el); break;
      case 'announce-send': sendAnnounce(el.dataset.msg); break;
      case 'sonos-only': sonosJustHere(); break;
      case 'vol-step': {
        var volFrom = volOf(el.dataset.entity);
        if (volFrom != null) volCommit(el.dataset.entity, volStep(volFrom, Number(el.dataset.dir)));
        break;
      }
      case 'sonos-swap':
        setSonosPin(el.dataset.entity);
        renderSoon();
        break;
      case 'src-filter-clear': {
        state.srcFilter = '';
        var root = el.closest('.np, .sn-sheet, .tva-sheet');
        var input = root && root.querySelector('.np-src-search-in');
        if (input) input.value = '';
        if (root) patchSrcFilter(root);
        break;
      }
      case 'weather-open': openWeatherSheet(); break;
      case 'climate-open': openClimateSheet(); break;
      case 'solar-open': openSolarSheet(); break;
      case 'saver-now': saverNow(); break;
      case 'car-open': openCarSheet(); break;
      case 'car-notify-test':
        api('POST', '/api/energy/notify-test', {}).then(function (r) {
          toast('Sent to ' + ((r && r.sent) || []).join(', '));
        }, function (err) { toast(err.message || 'Couldn’t send it'); });
        break;
      case 'car-plug': {
        var am = Number(el.dataset.amps);
        carSend(am ? { plugged: true, amps: am } : { plugged: false });
        break;
      }
      case 'close-sheet': closeSheet(); break;
      case 'scrim': if (e.target === el) closeSheet(); break;
      default: break;
    }
  });

  document.addEventListener('submit', function (e) {
    var form = e.target.closest ? e.target.closest('form[data-act]') : null;
    if (!form) return;
    if (form.dataset.act === 'add-item') {
      e.preventDefault();
      addItem(form.dataset.list, form.querySelector('input'));
    } else if (form.dataset.act === 'announce-form') {
      e.preventDefault();
      var said = byId('anText');
      if (said) sendAnnounce(said.value);
    } else if (form.dataset.act === 'assist-send') {
      e.preventDefault();
      var box = byId('asText');
      if (box) { assistSend(box.value); box.value = ''; box.focus(); }
    }
  });

  document.addEventListener('change', function (e) {
    var el = e.target;
    if (!el || !el.dataset) return;
    if (el.dataset.act === 'imp-person') {
      var sel = impSel[el.dataset.imp] && impSel[el.dataset.imp][el.dataset.index];
      if (sel) sel.person_id = el.value;
    }
  });

  document.addEventListener('input', function (e) {
    if (e.target && e.target.id === 'f-date') {
      var h = byId('f-date-hint');
      if (h) h.textContent = e.target.value ? fmtDMY(e.target.value) : '';
    }
    if (e.target && e.target.classList && e.target.classList.contains('mu-search-in')) {
      musicSearch(e.target.value);
    }
    if (e.target && e.target.classList && e.target.classList.contains('np-src-search-in')) {
      state.srcFilter = e.target.value;
      var root = e.target.closest('.np, .sn-sheet, .tva-sheet');
      if (root) patchSrcFilter(root);
    }
  });

  /* the car slider: the label follows the thumb, the value is saved on release */
  document.addEventListener('input', function (e) {
    if (e.target && e.target.id === 'carSoc') {
      var v = byId('carSocVal');
      if (v) v.textContent = e.target.value + '%';
    }
  });
  document.addEventListener('change', function (e) {
    if (e.target && e.target.id === 'carSoc') {
      e.target.blur();
      carSend({ soc: Number(e.target.value) });
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeSheet();
    if (e.key === 'Enter' && e.target && e.target.id === 'mapsIn') { e.preventDefault(); mapsGo(); }
    if (e.key === 'Enter' && e.target && e.target.id === 'mapsFrom') {
      e.preventDefault();
      var to = byId('mapsIn');
      if (to && to.value.trim().length >= 3) mapsGo(); else if (to) to.focus();
    }
  });

  /* The moment the caret leaves a field, whatever the polls wanted to redraw
     while it was there is allowed through. focusout fires before the new
     focus settles, so ask on the next turn of the loop. */
  document.addEventListener('focusout', function () {
    setTimeout(renderCatchUp, 0);
  }, true);

  /* long-press to delete: list items, and the family's own lists */
  var lpTimer = null, lpEl = null;

  function lpClear() {
    clearTimeout(lpTimer);
    if (lpEl) lpEl.classList.remove('is-arm');
    lpEl = null;
  }

  document.addEventListener('pointerdown', function (e) {
    /* Two fingers down at once used to orphan the first timer — it was
       reassigned, never cleared, and both long-presses fired. */
    clearTimeout(lpTimer);
    if (lpEl) return;
    var el = e.target.closest ? e.target.closest('[data-long]') : null;
    if (!el) return;
    lpEl = el;
    el.classList.add('is-arm');
    lpTimer = setTimeout(function () {
      var kind = el.dataset.long, id = el.dataset.id;
      var text = el.dataset.text, name = el.dataset.name;
      lpClear();
      if (kind === 'list') deleteList(id, name);
      else deleteItem(id, text);
    }, 600);
  }, { passive: true });
  ['pointerup', 'pointercancel', 'pointerleave', 'scroll'].forEach(function (ev) {
    document.addEventListener(ev, lpClear, true);
  });

  /* ------------------------------------------------------------ sleep mode - */

  function parseHM(s) {
    var p = String(s || '').split(':').map(Number);
    return (p[0] || 0) * 60 + (p[1] || 0);
  }

  function inSleepWindow() {
    if (FORCE_SLEEP || Q.get('night') === '1') return true;
    var sc = (D.status && D.status.config && D.status.config.screen) || {};
    if (!sc.sleep || !sc.wake) return false;
    var s = parseHM(sc.sleep), w = parseHM(sc.wake), n = nowMins();
    return s < w ? (n >= s && n < w) : (n >= s || n < w);
  }

  function updateSleep() {
    var el = byId('sleep');
    /* The separate night screen is retired (Dec 2026): in the sleep hours
       the screensaver itself runs, dimmed (svPaintClock). The overlay is
       kept only for the ?sleep=1 demo. */
    var should = FORCE_SLEEP && Date.now() > state.wakeUntil;
    if (should) {
      var parts = clockNow().split(' ');
      byId('sleepClock').innerHTML = esc(parts[0]) + '<i>' + esc(parts[1]) + '</i>';
      byId('sleepDate').textContent = fmtLongDate(state.today) + ' · ' + fmtDMY(state.today);
      applyDrift(el);
      /* an early start still has to be seen before the wall wakes */
      var st = byId('sleepTrip'), trip = dueTrip();
      st.className = 'sleep-trip' + (trip ? ' is-on' : '') + (trip && leaveIn(trip) <= 5 ? ' is-urgent' : '');
      st.style.cssText = trip && trip.person ? pstyle(trip.person) : '';
      st.innerHTML = trip ? tripCardHtml(trip) : '';
      paintSleepEv();
      paintSleepPower();
    }
    paintTripMaps();
    var wasUp = !el.hidden;
    if (el.hidden === should) el.hidden = !should;
    /* The wall just came back. Everything held off behind the overlay catches
       up in one go rather than waiting out each timer's next beat. */
    if (wasUp && !should) { renderSoon(); kickLoaders(); }
  }

  byId('sleep').addEventListener('pointerdown', function () {
    state.wakeUntil = Date.now() + 60000;
    updateSleep();
  });

  /* ------------------------------------------- warnings + leave-by trips - */
  /* Two things the household needs to see without going looking, so they
     sit in the rail under the clock on every view (and on the screensaver):

       - BOM warnings covering the house (/api/alerts, refreshed by the
         backend every 10 min). Tap for the full text.
       - "Leave in 12 min" for the next trip — work, school, daycare drop-off
         or pick-up, swimming, soccer — with the live Google Maps drive time
         when the add-on has a google_maps_api_key (/api/trips/next). Trips
         are set up on the panel: Settings -> Trips. */

  function loadAlerts() {
    return GET('/api/alerts').then(function (d) { D.alerts = (d && d.items) || []; renderAlerts(); paintRadar(); },
      function () { /* keep what we had */ });
  }

  function loadTripsNext() {
    return GET('/api/trips/next').then(function (d) {
      D.tripsNext = (d && d.items) || [];
      D.announce = (d && d.announce) || null;
      D.traffic = (d && d.traffic) || null;
      D.tripsNextAt = Date.now();
      renderAlerts();
      if (!byId('sleep').hidden) updateSleep();   // the leave-by card, now
    }, function () { /* keep what we had */ });
  }

  /* Minutes until a trip's leave time, worked out locally so the countdown
     moves every tick between the two-minute server refreshes. */
  function leaveIn(t) {
    var p = String(t.leave_at || '').split(':').map(Number);
    if (p.length !== 2) return t.leave_in_min;
    return (p[0] * 60 + p[1]) - nowMins();
  }

  function leaveWords(n) {
    if (n <= 0) return 'Leave now';
    if (n < 60) return 'Leave in ' + n + ' min';
    return 'Leave in ' + Math.floor(n / 60) + ' h ' + (n % 60) + ' min';
  }

  /* Which drive time the countdown is using, said plainly: the forecast for
     when you'd leave, the traffic right now, or (no Google answer) the
     usual drive. */
  function trafficWord(t) {
    if (!t.live) return 'drive (usual — no live traffic)';
    return t.predicted ? 'drive (traffic forecast)' : 'drive (traffic now)';
  }

  /* Beside a forecast, what the same drive takes if you left right now. */
  function nowLine(t) {
    return t.live && t.predicted && t.now_min != null ? t.now_min + ' min if you left now' : '';
  }

  function activeTrips() {
    return (D.tripsNext || []).filter(function (t) { return leaveIn(t) >= -10; });
  }

  /* The one switch for "time to leave" on the Sonos — right under the
     countdown, so turning it off is one tap when it gets too much. */
  function announceKeyHtml(cls) {
    var a = D.announce;
    if (!a || !a.speakers) return '';
    return '<button class="ra-say' + (a.enabled ? ' is-on' : '') + (cls ? ' ' + cls : '') +
      '" data-act="announce-toggle" aria-pressed="' + !!a.enabled + '">' + ICON.speaker +
      '<span>' + (a.enabled ? 'Sonos reminders on' : 'Sonos reminders off') + '</span></button>';
  }

  function toggleAnnounce() {
    var on = !(D.announce && D.announce.enabled);
    act(PUT('/api/trips/announce', { enabled: on }), function (d) {
      D.announce = Object.assign({}, D.announce || {}, { enabled: !!(d && d.enabled) });
      renderAlerts();
      var host = byId('tripsAnnounce');
      if (host) host.innerHTML = announceKeyHtml('in-sheet');
      toast(D.announce.enabled ? 'The Sonos will say when it’s time to leave.'
        : 'Sonos leave reminders off — tap the speaker to turn them back on.', 4000);
    });
  }

  function renderAlerts() {
    var host = byId('railAlerts');
    if (!host) return;
    var trips = activeTrips().slice(0, 2);
    var warns = D.alerts || [];
    host.innerHTML = trips.map(function (t) {
      var n = leaveIn(t);
      var cls = n <= 5 ? ' is-urgent' : (n <= 15 ? ' is-soon' : '');
      return '<button class="ra-trip' + cls + '" data-act="trip-detail" data-id="' + esc(t.id) + '"' +
        (t.person ? ' style="' + pstyle(t.person) + '"' : '') + '>' +
        '<span class="ra-big">' + esc(leaveWords(n)) + '</span>' +
        '<span class="ra-sub">' + (t.person ? '<span class="dot"></span>' : '') +
        esc(t.label) + ' · ' + esc(t.drive_min) + ' min ' + esc(trafficWord(t)) + '</span>' +
        (nowLine(t) ? '<span class="ra-sub ra-now">' + esc(nowLine(t)) + '</span>' : '') +
        '</button>' +
        (mapKeyKnown() ? '<button class="ra-map" data-act="traffic-map" data-id="' + esc(t.id) + '">' +
          CAR_ICON + '<span>Traffic map</span></button>' : '');
    }).join('') + (trips.length ? announceKeyHtml('') : '') + warns.map(function (w) {
      return '<button class="ra-warn' + (w.severity === 'major' ? ' is-major' : '') +
        '" data-act="warning-open" data-id="' + esc(w.id) + '">' +
        '<span class="ra-ic">!</span><span class="ra-w">' + esc(w.short || w.title) + '</span></button>';
    }).join('');
    host.hidden = !host.innerHTML;
  }

  function fmtIsoLocal(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString('en-AU', { timeZone: 'Australia/Brisbane', weekday: 'short',
      hour: 'numeric', minute: '2-digit' });
  }

  function openWarning(id) {
    var w = (D.alerts || []).filter(function (x) { return x.id === id; })[0];
    if (!w) { toast('That warning has been lifted.'); return; }
    var paras = String(w.message || '').split('\n').filter(Boolean).map(function (p) {
      return '<p>' + esc(p) + '</p>';
    }).join('');
    openSheet('<div class="warn-sheet">' +
      '<p class="muted">' + (w.issued ? 'Issued ' + esc(fmtIsoLocal(w.issued)) : '') +
      (w.expires ? ' · until ' + esc(fmtIsoLocal(w.expires)) : '') + '</p>' +
      (paras || '<p class="muted">The full text isn’t available yet — check the BOM app.</p>') +
      '<p class="muted2" style="font-size:.8125rem">Source: Bureau of Meteorology.</p></div>',
      { title: w.title, wide: true });
  }

  function openTripDetail(id) {
    var t = (D.tripsNext || []).filter(function (x) { return x.id === id; })[0];
    if (!t) { openTrips(); return; }
    var n = leaveIn(t);
    openSheet('<p style="font-size:1.25rem;font-weight:700;margin:0 0 .5rem">' + esc(leaveWords(n)) +
      ' <span class="muted mono" style="font-weight:500">(' + esc(fmtTime(t.leave_at)) + ')</span></p>' +
      '<p class="muted">' + esc(t.label) + ' at <span class="mono">' + esc(fmtTime(t.arrive)) + '</span>' +
      (t.early_min ? ' — aiming to be there by <span class="mono">' + esc(fmtTime(t.target)) + '</span>, ' +
        esc(t.early_min) + ' min early' : '') +
      (t.person ? ' · ' + esc(nameOf(t.person)) : '') + '</p>' +
      '<p class="muted">' + (t.live ? (t.predicted ? 'Traffic forecast for ' + esc(fmtTime(t.leave_at)) + ': '
        : 'Traffic now: ') + esc(t.drive_min) + ' min' +
        (t.route ? ' via ' + esc(t.route) : '') + (t.usual_min != null ? ' (usually ' + esc(t.usual_min) + ')' : '')
        : 'Usual drive: ' + esc(t.drive_min) + ' min — live traffic isn’t available right now.') + '</p>' +
      (nowLine(t) ? '<p class="muted">Right now: ' + esc(nowLine(t)) + '.</p>' : '') +
      '<p class="muted2 mono" style="font-size:.875rem">' + esc(t.destination) + '</p>' +
      (t.from_calendar ? '<p class="muted2" style="font-size:.8125rem">From the calendar — the address ' +
        'in the event’s location.</p>' : '') +
      (mapKeyKnown() ? '<div class="trip-map" id="tripMap"></div>' : ''),
      { title: 'Trip', wide: true, focus: false,
        foot: (mapKeyKnown() ? '<button class="btn accent" data-act="traffic-map" data-id="' + esc(t.id) +
        '">Full-screen map</button>' : '') + '<button class="btn" data-act="trips">Manage trips</button>' +
        '<span style="flex:1 1 auto"></span><button class="btn ghost" data-act="close-sheet">Close</button>' });
    if (mapKeyKnown()) mapInto(byId('tripMap'), t, true);
  }

  /* ---- the traffic map ----
     A dark, low-contrast greyscale Google map with the live traffic layer
     on top — the colour is the point, so everything else is grey — and the
     route to the next trip drawn over it. One map, moved between the three
     places it shows: behind the screensaver while a trip is due, behind the
     night sleep screen, and full size in a sheet (the rail's Traffic map
     key). It's Google's Maps JavaScript API, so it needs that API on the
     key (/api/trips/mapconfig); without it nothing here draws. */
  var MAP = { cfg: null, loading: null, map: null, el: null, traffic: null, line: null,
              pins: [], tripId: null, poly: null, failed: false };
  var MAP_STYLE = [
    { elementType: 'geometry', stylers: [{ color: '#1c1e22' }] },
    { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
    { elementType: 'labels.text.fill', stylers: [{ color: '#5e636b' }] },
    { elementType: 'labels.text.stroke', stylers: [{ color: '#1c1e22' }] },
    { featureType: 'administrative', elementType: 'geometry', stylers: [{ color: '#2a2d32' }] },
    { featureType: 'poi', stylers: [{ visibility: 'off' }] },
    { featureType: 'transit', stylers: [{ visibility: 'off' }] },
    { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#2b2e34' }] },
    { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#383c43' }] },
    { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#6a6f77' }] },
    { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#101215' }] },
    { featureType: 'landscape.natural', elementType: 'geometry', stylers: [{ color: '#202226' }] }
  ];

  /* A map opened from a key follows the panel: light by day, the dark one
     at night. The screensaver / sleep-screen map is always the dark one. */
  var MAP_STYLE_LIGHT = [
    { elementType: 'geometry', stylers: [{ color: '#F2F1EE' }] },
    { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
    { elementType: 'labels.text.fill', stylers: [{ color: '#6E737B' }] },
    { elementType: 'labels.text.stroke', stylers: [{ color: '#F2F1EE' }] },
    { featureType: 'administrative', elementType: 'geometry', stylers: [{ color: '#D9D7D2' }] },
    { featureType: 'poi', stylers: [{ visibility: 'off' }] },
    { featureType: 'transit', stylers: [{ visibility: 'off' }] },
    { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#FFFFFF' }] },
    { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#E4E1DA' }] },
    { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#7A7F87' }] },
    { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#CFDCE4' }] },
    { featureType: 'landscape.natural', elementType: 'geometry', stylers: [{ color: '#E9E8E3' }] }
  ];

  function mapLook(interactive) {
    var light = interactive && state.theme !== 'night';
    return { styles: light ? MAP_STYLE_LIGHT : MAP_STYLE, backgroundColor: light ? '#F2F1EE' : '#1c1e22',
             line: light ? '#4A3575' : '#FFFFFF', lineOpacity: light ? 0.45 : 0.35 };
  }

  function mapRetheme() {
    if (!MAP.map || !MAP.el || !MAP.el.isConnected) return;
    var look = mapLook(MAP.interactive);
    MAP.map.setOptions({ styles: look.styles, backgroundColor: look.backgroundColor });
    if (MAP.line) MAP.line.setOptions({ strokeColor: look.line, strokeOpacity: look.lineOpacity });
  }

  function mapReady() { return !!(MAP.cfg && MAP.cfg.key) && !MAP.failed; }

  /* Asked for at boot and again every few minutes until a key turns up —
     it used to be asked only on waking from the screensaver, and a missing
     answer was kept for good, so the Maps key never appeared. */
  function loadMapConfig() {
    if (MAP.cfg && MAP.cfg.key) return Promise.resolve(MAP.cfg);
    return GET('/api/trips/mapconfig').then(function (d) {
      MAP.cfg = d || {};
      showMapsKey();
      renderAlerts();
      return MAP.cfg;
    }, function () { return MAP.cfg || {}; });
  }

  function mapKeyKnown() { return !!(MAP.cfg && MAP.cfg.key); }

  /* The rail's Maps key shows whenever there's a key — even if Google then
     refuses it, so the sheet can say why instead of the key just vanishing. */
  function showMapsKey() {
    var b = byId('btnMaps');
    if (b) b.hidden = !mapKeyKnown();
  }

  var MAP_REFUSED = 'Google wouldn’t draw the map with this key. In Google Cloud Console check that ' +
    'the Maps JavaScript API is enabled for the key’s project, and that the key’s restrictions allow it ' +
    '(API restrictions: Maps JavaScript API; website restrictions: none, or this panel’s address).';

  function mapProblem(host) {
    if (!host) return;
    host.innerHTML = '<div class="tmap-err">' + esc(MAP.failed ? MAP_REFUSED
      : 'The map couldn’t load — is the tablet online?') + '</div>';
  }

  function loadMapsApi() {
    if (window.google && window.google.maps) return Promise.resolve();
    if (MAP.loading) return MAP.loading;
    MAP.loading = new Promise(function (resolve, reject) {
      window.__fpMapsReady = function () { resolve(); };
      window.gm_authFailure = function () {
        MAP.failed = true;
        renderAlerts();
        Array.prototype.forEach.call(document.querySelectorAll('.tmap-host, .trip-map'), mapProblem);
      };
      var sc = document.createElement('script');
      sc.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(MAP.cfg.key) +
        '&libraries=geometry&loading=async&callback=__fpMapsReady';
      sc.async = true;
      sc.onerror = function () { MAP.failed = true; MAP.loading = null; reject(new Error('map script')); };
      document.head.appendChild(sc);
    });
    return MAP.loading;
  }

  function ensureMap() {
    if (!mapReady()) return Promise.reject(new Error('no map key'));
    return loadMapsApi().then(function () {
      if (MAP.map) return MAP.map;
      var g = window.google.maps;
      MAP.el = document.createElement('div');
      MAP.el.className = 'tmap';
      MAP.map = new g.Map(MAP.el, {
        center: { lat: MAP.cfg.home.lat, lng: MAP.cfg.home.lon }, zoom: 12,
        styles: MAP_STYLE, backgroundColor: '#1c1e22', disableDefaultUI: true,
        clickableIcons: false, keyboardShortcuts: false, gestureHandling: 'none'
      });
      MAP.traffic = new g.TrafficLayer();
      MAP.traffic.setMap(MAP.map);
      /* the traffic layer is a snapshot; nudge it every 5 minutes */
      setInterval(function () {
        if (!MAP.traffic || !MAP.el.isConnected) return;
        MAP.traffic.setMap(null);
        MAP.traffic.setMap(MAP.map);
      }, 300000);
      return MAP.map;
    });
  }

  function mapShowTrip(t) {
    var g = window.google && window.google.maps;
    if (!g || !MAP.map) return;
    var home = { lat: MAP.cfg.home.lat, lng: MAP.cfg.home.lon };
    if (t && t.polyline === MAP.poly && t.id === MAP.tripId) return;
    MAP.tripId = t ? t.id : null;
    MAP.poly = t ? t.polyline : null;
    if (MAP.line) { MAP.line.setMap(null); MAP.line = null; }
    MAP.pins.forEach(function (p) { p.setMap(null); });
    MAP.pins = [];
    var path = t && t.polyline && g.geometry ? g.geometry.encoding.decodePath(t.polyline) : null;
    var dot = function (pos, fill) {
      return new g.Marker({ position: pos, map: MAP.map, clickable: false,
        icon: { path: g.SymbolPath.CIRCLE, scale: 7, fillColor: fill, fillOpacity: 1,
                strokeColor: '#FFFFFF', strokeWeight: 2 } });
    };
    if (path && path.length) {
      /* a pale line under the traffic colours — the route without hiding them */
      var look = mapLook(MAP.interactive);
      MAP.line = new g.Polyline({ path: path, map: MAP.map, strokeColor: look.line,
        strokeOpacity: look.lineOpacity, strokeWeight: 9, zIndex: 1 });
      MAP.pins.push(dot(path[0], '#8A93A0'), dot(path[path.length - 1], '#E5484D'));
      var b = new g.LatLngBounds();
      path.forEach(function (p) { b.extend(p); });
      MAP.map.fitBounds(b, 80);
    } else {
      MAP.pins.push(dot(home, '#8A93A0'));
      MAP.map.setCenter(home);
      MAP.map.setZoom(12);
    }
  }

  /* Put the one map into `host` (or take it out of wherever it is). */
  function mapInto(host, t, interactive) {
    if (!host) return;
    ensureMap().then(function (m) {
      if (MAP.el.parentNode !== host) host.appendChild(MAP.el);
      MAP.interactive = !!interactive;
      m.setOptions({ gestureHandling: interactive ? 'greedy' : 'none' });
      mapRetheme();
      window.google.maps.event.trigger(m, 'resize');
      mapShowTrip(t);
      host.classList.add('has-map');
    }, function () {
      /* behind the saver / sleep screen just stay quiet; in a sheet, say why */
      if (host.classList.contains('tmap-host') || host.classList.contains('trip-map')) mapProblem(host);
    });
  }

  function mapOutOf(host) {
    if (!host) return;
    host.classList.remove('has-map');
    if (MAP.el && MAP.el.parentNode === host) host.removeChild(MAP.el);
  }

  function openTrafficMap(id) {
    var t = (D.tripsNext || []).filter(function (x) { return x.id === id; })[0] || activeTrips()[0] || null;
    openSheet('<div class="tmap-sheet">' +
      '<div class="tmap-host" id="tmapSheet"></div>' +
      (t ? '<div class="tmap-card">' + tripCardHtml(t) + '</div>' : '') +
      '<button class="close-x tmap-close" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button>' +
      '</div>', { raw: true, centre: true });
    mapInto(byId('tmapSheet'), t, true);
  }

  /* ---- Maps: look anywhere up from home ----
     The rail's Maps key: the same dark traffic map, full size, with a box
     to type (or say) an address. It answers with the distance, the drive in
     traffic right now, how much of that is traffic, and draws the route. */
  var MAPS = { q: '', from: '', res: null, busy: false, rec: null, timer: null };

  function mapsResultHtml() {
    var r = MAPS.res;
    if (MAPS.busy) return '<span class="tc-drive">Checking the traffic…</span>';
    if (!r) return '<span class="tc-drive">Type an address or a place — “Chermside Westfield”, ' +
      '“12 Smith St, Ascot” — or tap the mic and say it.</span>';
    if (r.error || r.minutes == null) {
      return '<span class="tc-drive maps-err">' + esc(r.error || 'Google couldn’t find a route there.') + '</span>';
    }
    var delay = r.no_traffic_min != null ? Math.max(0, r.minutes - r.no_traffic_min) : null;
    return '<span class="tc-big">' + esc(r.minutes) + ' min</span>' +
      '<span class="tc-line"><span class="tc-to">' + esc(MAPS.from ? MAPS.from + ' → ' + MAPS.q : MAPS.q) +
      '</span></span>' +
      '<span class="tc-drive">' + (r.distance_km != null ? esc(r.distance_km) + ' km · ' : '') +
      (delay == null ? 'in traffic now' : delay <= 1 ? 'traffic is clear'
        : esc(delay) + ' min of that is traffic') +
      (r.route ? ' · via ' + esc(r.route) : '') + '</span>';
  }

  function paintMaps() {
    var c = byId('mapsCard');
    if (c) c.innerHTML = mapsResultHtml();
    var m = byId('mapsMic');
    if (m) {
      m.classList.toggle('is-rec', !!MAPS.rec);
      m.setAttribute('aria-label', MAPS.rec ? 'Stop listening' : 'Say an address');
    }
  }

  function openMapsSheet() {
    var canTalk = assistOn() && micUsable();
    openSheet('<div class="tmap-sheet maps-sheet">' +
      '<div class="tmap-host" id="mapsHost"></div>' +
      '<div class="maps-bar">' +
      /* Leave From empty to start at home (Home Assistant's zone.home). */
      '<input class="inp maps-in maps-from" id="mapsFrom" type="text" enterkeyhint="next" autocomplete="off" ' +
      'placeholder="From: home" aria-label="Start from (empty = home)" value="' + esc(MAPS.from) + '">' +
      '<input class="inp maps-in" id="mapsIn" type="text" inputmode="search" enterkeyhint="go" autocomplete="off" ' +
      'placeholder="Where to?" aria-label="Where to?" value="' + esc(MAPS.q) + '">' +
      (canTalk ? '<button class="btn maps-mic" id="mapsMic" data-act="maps-mic" aria-label="Say an address">' +
        ICON.mic + '</button>' : '') +
      '<button class="btn accent" data-act="maps-go">Go</button>' +
      '</div>' +
      '<div class="tmap-card" id="mapsCard">' + mapsResultHtml() + '</div>' +
      '<button class="close-x tmap-close" data-act="close-sheet" aria-label="Close">' + ICON.close + '</button>' +
      '</div>', { raw: true, centre: true });
    mapInto(byId('mapsHost'), MAPS.res && MAPS.res.polyline
      ? { id: 'maps:' + MAPS.q, polyline: MAPS.res.polyline } : null, true);
  }

  function mapsGo(text) {
    var q = String(text == null ? readForm('mapsIn') : text).trim();
    if (q.length < 3) { toast('Type a bit more of the address.'); return; }
    MAPS.q = q;
    MAPS.from = String(readForm('mapsFrom') || MAPS.from || '').trim();
    MAPS.busy = true;
    MAPS.res = null;
    var inp = byId('mapsIn');
    if (inp) { inp.value = q; inp.blur(); }
    paintMaps();
    GET('/api/trips/drive?dest=' + encodeURIComponent(q) +
        (MAPS.from ? '&from=' + encodeURIComponent(MAPS.from) : ''), MUSIC_MS).then(function (d) {
      MAPS.busy = false;
      MAPS.res = d || {};
      paintMaps();
      if (d && d.polyline) mapInto(byId('mapsHost'), { id: 'maps:' + q, polyline: d.polyline }, true);
    }, function (err) {
      MAPS.busy = false;
      MAPS.res = { error: (err && err.message) || 'Couldn’t reach the panel.' };
      paintMaps();
    });
  }

  /* Tap the mic, say it, tap again (or it stops itself after 8 s). The
     speech goes to Home Assistant for text only — nothing is acted on. */
  function mapsMic() {
    if (MAPS.rec) { mapsStopRec(); return; }
    if (MOCK) { mapsGo('Chermside Westfield'); return; }
    navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
    }).then(function (stream) {
      if (!byId('mapsMic')) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      var Ctx = window.AudioContext || window.webkitAudioContext, ctx;
      try { ctx = new Ctx({ sampleRate: AS_RATE }); } catch (e) { ctx = new Ctx(); }
      var src = ctx.createMediaStreamSource(stream);
      var node = ctx.createScriptProcessor(4096, 1, 1);
      var mute = ctx.createGain();
      var chunks = [];
      mute.gain.value = 0;
      node.onaudioprocess = function (ev) { if (MAPS.rec) chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0))); };
      src.connect(node); node.connect(mute); mute.connect(ctx.destination);
      MAPS.rec = { ctx: ctx, stream: stream, node: node, src: src, mute: mute, chunks: chunks, rate: ctx.sampleRate };
      clearTimeout(MAPS.timer);
      MAPS.timer = setTimeout(mapsStopRec, 8000);
      paintMaps();
      toast('Listening — say the address, then tap the mic again.', 3000);
    }, function (err) {
      toast(err && err.name === 'NotAllowedError' ? 'The panel needs permission to use the microphone.'
        : 'No microphone the panel can use — the keyboard’s own mic key works too.', 5000);
    });
  }

  function mapsStopRec(discard) {
    var r = MAPS.rec;
    if (!r) return;
    MAPS.rec = null;
    clearTimeout(MAPS.timer);
    asTeardown(r);
    paintMaps();
    if (discard) return;
    var pcm = asToPcm16(r.chunks, r.rate);
    if (!pcm || pcm.length < AS_RATE / 4) { toast('That was too short to hear.'); return; }
    MAPS.busy = true;
    paintMaps();
    assistAudio(pcm, '&stt_only=1').then(function (d) {
      MAPS.busy = false;
      if (d && d.ok && d.heard) mapsGo(d.heard.replace(/[.?!]+$/, ''));
      else { paintMaps(); toast((d && d.error) || 'Didn’t catch that — try again or type it.', 5000); }
    }, function (err) {
      MAPS.busy = false;
      paintMaps();
      toast((err && err.message) || 'Couldn’t reach the house.', 5000);
    });
  }

  /* Behind the screensaver / sleep screen while a trip is due. */
  /* The map can be put away for the trip it's showing (the "Hide map"
     button on the saver); the next trip brings it back. */
  var MAP_OFF = { key: '' };
  function tripKey(t) { return t ? (t.id || t.label) + '@' + t.leave_at : ''; }
  function mapHiddenFor(t) { return !!t && MAP_OFF.key === tripKey(t); }

  function paintTripMaps() {
    var trip = dueTrip();
    var sv = byId('svMap'), sl = byId('sleepMap'), btn = byId('svMapX');
    var saverUp = SV && SV.on, sleepUp = !byId('sleep').hidden;
    var hidden = mapHiddenFor(trip);
    if (trip && mapReady() && saverUp && !hidden) { mapInto(sv, trip, false); byId('saver').classList.add('with-map'); }
    else { mapOutOf(sv); byId('saver').classList.remove('with-map'); }
    if (btn) {
      btn.hidden = !(trip && mapReady() && saverUp);
      btn.textContent = hidden ? 'Show map' : 'Hide map';
    }
    if (trip && mapReady() && sleepUp && !saverUp && !hidden) mapInto(sl, trip, false);
    else mapOutOf(sl);
  }

  /* ---- Settings -> Trips: the weekly routine, edited on the panel ---- */
  var TRIP_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  function tripDaysText(days) {
    var d = (days || []).slice().sort();
    var k = d.join(',');
    if (k === '0,1,2,3,4') return 'Weekdays';
    if (k === '5,6') return 'Weekends';
    if (k === '0,1,2,3,4,5,6') return 'Every day';
    return d.map(function (i) { return TRIP_DAYS[i]; }).join(' ');
  }

  function tripFormHtml(t) {
    t = t || { label: '', destination: '', time: '08:30', days: [0, 1, 2, 3, 4], minutes: 20, person: null };
    return '<div class="trip-form" data-id="' + esc(t.id || '') + '">' +
      '<div class="field-row"><div class="field"><label for="t-label">Name</label>' +
      '<input class="inp" id="t-label" type="text" placeholder="Work, Daycare pick-up, Soccer" value="' + esc(t.label) + '"></div>' +
      '<div class="field"><label for="t-time">Be there by</label>' +
      '<input class="inp mono" id="t-time" type="time" value="' + esc(t.time) + '"></div></div>' +
      '<div class="field"><label for="t-dest">Address</label>' +
      '<input class="inp" id="t-dest" type="text" placeholder="12 Example St, Suburb QLD" value="' + esc(t.destination) + '"></div>' +
      '<div class="field"><label>Days</label><div class="pick">' + TRIP_DAYS.map(function (d, i) {
        return '<button type="button" class="pick-btn sm' + (t.days.indexOf(i) !== -1 ? ' is-on' : '') +
          '" data-act="trip-day" data-day="' + i + '">' + d + '</button>';
      }).join('') + '</div></div>' +
      '<div class="field-row"><div class="field"><label>Who (optional)</label>' + personPicker(t.person || '', 't-person') + '</div>' +
      '<div class="field"><label for="t-min">Usual drive (min)</label>' +
      '<input class="inp mono" id="t-min" type="number" min="1" max="240" value="' + esc(t.minutes) + '"></div>' +
      '<div class="field"><label for="t-early">Arrive early (min)</label>' +
      '<input class="inp mono" id="t-early" type="number" min="0" max="60" placeholder="10" value="' +
      esc(t.early == null ? '' : t.early) + '"></div></div>' +
      '</div>';
  }

  /* One line saying whether live traffic is actually working, so a bad key
     or a disabled API shows here rather than as silently "usual" times. */
  function trafficStatusHtml() {
    var t = D.traffic;
    if (!t) return '';
    var txt, cls = 'muted2';
    if (!t.configured) txt = 'Live traffic: off — add google_maps_api_key in the add-on options.';
    else if (t.ok === true) txt = 'Live traffic: Google Maps, working.';
    else if (t.ok === false) { txt = 'Live traffic: Google Maps error — ' + (t.error || 'no answer'); cls = 'trip-err'; }
    else txt = 'Live traffic: Google Maps, ready (checks once a trip is coming up).';
    var h = MAP.cfg && MAP.cfg.home;
    var where = h ? 'Home: ' + (h.source === 'zone.home' ? 'Home Assistant’s home location'
      : h.source === 'home_override' ? 'the home_override add-on option'
      : 'the weather location (Home Assistant’s home couldn’t be read)') +
      ' — ' + Number(h.lat).toFixed(4) + ', ' + Number(h.lon).toFixed(4) + '.' : '';
    return '<p class="' + cls + '" style="font-size:.875rem">' + esc(txt) + '</p>' +
      (where ? '<p class="muted2" style="font-size:.875rem">' + esc(where) + '</p>' : '');
  }

  function tripsListHtml(list) {
    if (!list.length) return '<p class="muted">No trips yet. Add the ones you do every week — work, school, ' +
      'daycare drop-off and pick-up, weekend sport.</p>';
    return '<div class="trip-list">' + list.map(function (t) {
      return '<div class="trip-row"' + (t.person ? ' style="' + pstyle(t.person) + '"' : '') + '>' +
        '<span class="mono trip-t">' + esc(fmtTime(t.time)) + '</span>' +
        '<span class="trip-n">' + (t.person ? '<span class="dot"></span>' : '') + esc(t.label) +
        '<span class="muted2"> · ' + esc(tripDaysText(t.days)) + ' · ' + esc(t.destination) + '</span></span>' +
        '<button class="btn ghost sm" data-act="trip-edit" data-id="' + esc(t.id) + '">Edit</button>' +
        '<button class="btn ghost sm" data-act="trip-del" data-id="' + esc(t.id) + '">Delete</button>' +
        '</div>';
    }).join('') + '</div>';
  }

  function openTrips(editId) {
    GET('/api/trips').then(function (d) {
      var list = (d && d.trips) || [];
      D.trips = list;
      var edit = editId ? list.filter(function (t) { return t.id === editId; })[0] : null;
      openSheet('<p class="muted" style="margin-top:0">The panel shows “Leave in … min” in the corner ' +
        'before each trip, using live traffic from Google Maps. ' +
        'Calendar events with an address in their location get one automatically — these are ' +
        'for the regular runs.</p>' + '<div id="trafficStatus">' + trafficStatusHtml() + '</div>' +
        '<div id="tripsAnnounce" class="trips-say">' + announceKeyHtml('in-sheet') + '</div>' +
        tripsListHtml(list) +
        '<h3 class="trip-h">' + (edit ? 'Edit ' + esc(edit.label) : 'Add a trip') + '</h3>' +
        tripFormHtml(edit),
        { title: 'Trips', wide: true, focus: false,
          foot: '<button class="btn" data-act="trip-save">' + (edit ? 'Save changes' : 'Add trip') + '</button>' +
            '<button class="btn ghost" data-act="traffic-test">Test live traffic</button>' +
            (edit ? '<button class="btn ghost" data-act="trips">Cancel edit</button>' : '') +
            '<span style="flex:1 1 auto"></span><button class="btn ghost" data-act="close-sheet">Close</button>' });
    }, function () { toast('Could not load the trips.'); });
  }

  function saveTrip() {
    var form = document.querySelector('.trip-form');
    if (!form) return;
    var days = Array.prototype.filter.call(form.querySelectorAll('[data-act="trip-day"]'), function (b) {
      return b.classList.contains('is-on');
    }).map(function (b) { return Number(b.dataset.day); });
    var body = {
      id: form.dataset.id || undefined,
      label: byId('t-label').value, destination: byId('t-dest').value,
      time: byId('t-time').value, days: days,
      minutes: Number(byId('t-min').value) || 20,
      early: byId('t-early').value === '' ? null : Number(byId('t-early').value),
      person: (byId('t-person') && byId('t-person').value) || null
    };
    act(PUT('/api/trips', body), function () {
      toast('Saved.');
      openTrips();
      loadTripsNext();
    });
  }

  /* ----------------------------------------------------------- screensaver - */
  /* Leave the panel alone for a few minutes and it goes to the black
     screen: the time, the battery and power line, and the cards that matter
     (leave-by, the car, what's playing). Black on purpose — no photo
     slideshow; the household didn't want one, and a black screen is the
     kindest thing to leave on a wall tablet. idle_minutes still comes from
     the add-on's photos options (/api/photos), the one setting left there.

     It gives way to two things without argument: an open sheet (you were in
     the middle of something), and the sleep overlay (at 9 pm the wall goes
     dark, photos or not). */

  var SV = {
    on: false,
    clockTimer: null,
    goingTimer: null,
    lastInput: Date.now()
  };

  function svCfg() {
    return { idleMs: svIdleMs(D.photos || {}) };
  }

  /* ?idle=<seconds> shortens the wait — the only way to exercise the idle
     trigger inside a screenshot run without sitting there for three minutes.
     Without it the backend's own idle_minutes stands. */
  function svIdleMs(d) {
    var forced = Number(Q.get('idle'));
    if (forced > 0) return forced * 1000;
    return Math.max(1, Number(d.idle_minutes) || 3) * 60000;
  }

  function svBusy() {
    /* .innerHTML !== '' serialised an open sheet's whole subtree to a string
       thirty times a minute — asking whether it has a child is free. */
    return byId('sheetHost').firstChild !== null ||
      !!state.arrange ||
      !byId('sleep').hidden;
  }

  /* The one line of agenda the frame is allowed to carry: the next thing on
     today, or — once today is done — the first thing tomorrow. */
  function svNextUp() {
    var n = nowMins(), i;
    var today = D.byDate[state.today] || [];
    for (i = 0; i < today.length; i++) {
      var e = today[i];
      if (e.all_day || isHoliday(e)) continue;
      if (mins(e.start) > n) return { ev: e, when: 'Next up' };
    }
    var tmw = D.byDate[addDays(state.today, 1)] || [];
    for (i = 0; i < tmw.length; i++) {
      if (!isHoliday(tmw[i])) return { ev: tmw[i], when: 'Tomorrow' };
    }
    return null;
  }

  /* The trip worth a big card on the screensaver / sleep screen: due to
     leave within 45 minutes. */
  function dueTrip() {
    var t = activeTrips()[0];
    return t && leaveIn(t) <= 45 ? t : null;
  }

  /* Big enough to read from across the room: the countdown first, then
     when, where and how long the drive is. */
  function tripCardHtml(t) {
    return '<span class="tc-big">' + esc(leaveWords(leaveIn(t))) + '</span>' +
      '<span class="tc-line">' + (t.person ? '<span class="dot"></span>' : '') +
      '<span class="tc-at mono">' + esc(fmtTime(t.leave_at)) + '</span>' +
      '<span class="tc-to">' + esc(t.label) + '</span></span>' +
      '<span class="tc-drive">' + esc(t.drive_min) + ' min ' + esc(trafficWord(t)) +
      (t.live && t.route ? ' via ' + esc(t.route) : '') +
      (nowLine(t) ? ' · ' + esc(nowLine(t)) : '') +
      ' · there by ' + esc(fmtTime(t.target || t.arrive)) +
      (t.early_min ? ' (' + esc(t.early_min) + ' min early)' : '') + '</span>';
  }

  function svPaintChip() {
    var host = byId('svNext');
    paintTripMaps();
    paintRadar();
    paintEvCard();
    paintMusicCard();
    paintPowerCard();
    paintCarButton();
    var trip = dueTrip();
    if (trip) {
      host.className = 'sv-next is-on is-trip' + (leaveIn(trip) <= 5 ? ' is-urgent' : '');
      host.style.cssText = trip.person ? pstyle(trip.person) : '--c:#FFFFFF';
      host.innerHTML = tripCardHtml(trip);
      return;
    }
    var warn = (D.alerts || []).filter(function (w) { return w.severity === 'major'; })[0];
    if (warn) {
      host.className = 'sv-next is-on is-warn';
      host.style.cssText = '--c:#E5484D';
      host.innerHTML = '<span class="w">Warning</span><span class="dot"></span>' +
        '<span class="n">' + esc(warn.short || warn.title) + '</span>';
      return;
    }
    var up = svNextUp();
    if (!up) { host.className = 'sv-next'; host.innerHTML = ''; return; }
    var e = up.ev;
    host.className = 'sv-next is-on';
    host.style.cssText = e.person_id ? pstyle(e.person_id) : '--c:#FFFFFF';
    host.innerHTML = '<span class="w">' + esc(up.when) + '</span>' +
      (e.person_id ? '<span class="dot"></span>' : '') +
      '<span class="t">' + esc(e.all_day ? 'All day' : fmtTime(e.start)) + '</span>' +
      '<span class="n">' + esc(e.title) + '</span>';
  }

  /* Burn-in care: the clock, cards and radar drift a few pixels every few
     minutes, so nothing sits on the same pixels all night. Invisible from
     across the room. */
  var DRIFT = { at: 0, x: 0, y: 0 };

  function applyDrift(el) {
    if (Date.now() - DRIFT.at > 180000) {
      DRIFT.at = Date.now();
      DRIFT.x = Math.round(Math.random() * 28 - 14);
      DRIFT.y = Math.round(Math.random() * 20 - 10);
    }
    if (el) { el.style.setProperty('--dx', DRIFT.x + 'px'); el.style.setProperty('--dy', DRIFT.y + 'px'); }
  }

  /* ---- Santa on the Christmas screensaver ----
     Three acts, all worked out from the clock (UTC; the house is Brisbane,
     UTC+10, no daylight saving):
       - 1 Dec to 8 pm on the 24th: the North Pole workshop, elves at work
         and a "toys made" bar filling up towards Christmas Eve;
       - Christmas Eve night: the sleigh run. Santa is wherever it has just
         turned midnight, so he starts in Kiribati at 8 pm our time, reaches
         us around midnight and finishes over Samoa at 9 pm Christmas night;
       - after that, back at the Pole, fast asleep.
     A sleigh also flies across the top of the saver every few minutes (more
     often on Christmas Eve). ?santa=<ISO time> fakes the clock for testing. */
  var SANTA_STOPS = [
    [14, 'Kiribati'], [13, 'New Zealand'], [12, 'Fiji'], [11, 'Sydney'],
    [10, 'our street'], [9, 'Japan'], [8, 'Perth and China'], [7, 'Thailand'],
    [5.5, 'India'], [4, 'Dubai'], [3, 'Moscow'], [2, 'Egypt'], [1, 'Paris'],
    [0, 'London'], [-3, 'Brazil'], [-5, 'New York'], [-6, 'Chicago'],
    [-8, 'Los Angeles'], [-10, 'Hawaii'], [-11, 'Samoa']
  ];
  var SANTA_HOME = 10;            // Brisbane's UTC offset
  var SANTA = { key: '', flyAt: 0, line: 0, until: 0, offTimer: null };
  /* Santa is switched on with the saver's button, for SANTA_ON_MS, then he
     switches himself off: the animation drains a tablet on a slow charger. */
  var SANTA_ON_MS = 600000;
  function santaOn() { return Date.now() < SANTA.until; }
  function santaSwitch(on) {
    SANTA.until = on ? Date.now() + SANTA_ON_MS : 0;
    clearTimeout(SANTA.offTimer);
    if (on) SANTA.offTimer = setTimeout(paintSanta, SANTA_ON_MS + 500);
    SANTA.flyAt = 0;
    paintSanta();
  }

  function santaNow() {
    var q = /[?&]santa=([^&]+)/.exec(location.search);
    if (q) {
      if (!SANTA.fake) SANTA.fake = { at: Date.parse(decodeURIComponent(q[1])), from: Date.now() };
      return SANTA.fake.at + (Date.now() - SANTA.fake.from);
    }
    return Date.now();
  }

  /* hours from midnight starting Christmas Day UTC (negative before) */
  function santaPhase(ms) {
    var d = new Date(ms + SANTA_HOME * 3600000);       // Brisbane wall clock
    if (d.getUTCMonth() !== 11 || d.getUTCDate() > 25) return null;
    var t = (ms - Date.UTC(d.getUTCFullYear(), 11, 25)) / 3600000;
    var at = -t;                                       // offset where it's midnight now
    if (at > 14) return { act: 'workshop', t: t, d: d };
    if (at >= -11) return { act: 'flight', t: t, at: at, d: d };
    return { act: 'home', t: t, d: d };
  }

  var ELF_NEWS = [
    'the elves are painting rocking horses',
    'Mrs Claus is baking gingerbread for the workers',
    'Rudolph is doing practice laps round the Pole',
    'the elves are checking the Nice list. Twice.',
    'the bikes are being test-ridden down the hallway',
    'wrapping paper is running low, so more is on the way',
    'the reindeer are on extra carrots this week',
    'the teddy bears are getting their stitches checked',
    'Santa is reading letters by the fire',
    'the toy trains are doing laps of the workshop',
    'the elves are counting the chimneys in Queensland',
    'Comet has a new set of jingle bells',
    'the sleigh is getting a fresh coat of red paint',
    'an elf tested a trampoline and hit the ceiling',
    'Santa is trying on his big boots',
    'the North Pole post office is overflowing with letters',
    'Blitzen ate a whole bucket of carrots',
    'the elves are packing sunscreen for the trip to Australia',
    'Mrs Claus is knitting Santa a new scarf',
    'the elves practised landing on a hot tin roof'
  ];

  function sleighSvg() {
    var deer = function (x) {
      return '<g transform="translate(' + x + ',0)"><path d="M0 20 q10 -6 22 0 l3 -8 l4 1 l-3 9 l-2 9 h-3 l-1 -6 h-14 l-2 6 h-3 z" fill="#C08A5A"/>' +
        '<path d="M25 12 l-2 -7 M25 12 l3 -6 M23 8 l-3 -2" stroke="#E8CFA8" stroke-width="1.6" fill="none"/></g>';
    };
    return '<svg viewBox="0 0 190 40" aria-hidden="true">' +
      '<path d="M6 22 C40 20 70 18 98 16" stroke="#F7D774" stroke-width="0.8" fill="none" opacity=".7"/>' +
      '<g transform="translate(0,4)">' +
      '<path d="M2 26 q4 8 14 8 h30 q6 0 8 -4" stroke="#F7D774" stroke-width="2" fill="none"/>' +
      '<path d="M6 12 h34 q6 0 8 8 l-2 8 h-34 q-6 -6 -6 -16 z" fill="#C8202B"/>' +
      '<circle cx="24" cy="6" r="6" fill="#D7263D"/><circle cx="27" cy="5" r="3" fill="#F4C9A0"/>' +
      '<path d="M25 7 q3 6 6 0 z" fill="#FFFFFF"/><path d="M19 3 l8 -6 l4 4 z" fill="#D7263D"/><circle cx="31" cy="-2" r="1.8" fill="#FFF"/>' +
      '<rect x="10" y="4" width="9" height="9" rx="1.5" fill="#2FA84F"/></g>' +
      deer(96) + deer(128) + deer(160) +
      '<circle cx="190" cy="9" r="2.6" fill="#FF3B30"/>' +
      '</svg>';
  }

  function fmtBig(n) { return Math.round(n).toLocaleString('en-AU'); }

  /* The elf news, with the family worked in: every third line is about
     one of them (their first name only, from the panel's people). */
  /* Everyone the elves make presents for in the big picture and the news:
     the family (kids, Mum, Dad), whose presents are always a secret, then
     three made-up children whose toys are shown and named (a fresh three
     each day). */
  function santaRecipients() {
    var fam = santaFamily(), taken = fam.map(function (n) { return n.toLowerCase(); });
    var pool = MADE_UP.filter(function (n) { return taken.indexOf(n.toLowerCase()) < 0; });
    var day = Math.floor(santaNow() / 86400000), made = [];
    for (var i = 0; i < 3; i++) made.push(pool[(day * 7 + i * 5) % pool.length]);
    return fam.map(function (n) { return { name: n, surprise: true }; })
      .concat(made.map(function (n) { return { name: n, surprise: false }; }));
  }

  /* The news changes every 10 minutes. The family turns up once every
     three hours or so, and never about presents (so it doesn't sound like
     a mountain of them); every other line is about some other child
     somewhere in the world, to show how many kids Santa has. */
  function santaNews(k) {
    var fam = santaFamily().filter(function (n) { return !/^(mum|dad)$/i.test(n); });
    if (fam.length && k % 18 === 0) {
      var f = fam[Math.floor(k / 18) % fam.length];
      return Math.floor(k / 18) % 2 ? 'Santa just ticked ' + f + ' off the Nice list' : 'Santa says ' + f + ' has been a good helper this year';
    }
    if (k % 2 === 0) {
      var n = MADE_UP[(k * 7) % MADE_UP.length], pl = PLACES[(k * 5) % PLACES.length], w = WISHES[(k * 3) % WISHES.length];
      return [
        'the elves are building ' + w + ' for ' + n + ' in ' + pl,
        n + ' in ' + pl + ' wrote to ask for ' + w,
        'a present for ' + n + ' in ' + pl + ' just went into the sleigh',
        'Santa is checking ' + n + '\u2019s letter from ' + pl
      ][Math.floor(k / 2) % 4];
    }
    return ELF_NEWS[k % ELF_NEWS.length];
  }

  /* One wide picture that fills the empty middle of the saver. Drawn flat
     in a small palette: night sky, aurora, pines, the workshop with its
     windows lit, elves carrying presents out to the sleigh. `pile` (0-1)
     is how full the sleigh is; `asleep` puts the lights out. */
  function poleScene(pile, asleep) {
    var all = santaRecipients();
    var open = all.filter(function (r) { return !r.surprise; }).map(function (r) { return r.name; });
    /* a paper gift tag on a string, hung in the window above the toy */
    var tag = function (name, x, y) {
      if (!name) return '';
      var w = Math.max(30, name.length * 7.6 + 12);
      return '<g class="p-awake" transform="translate(' + x + ',' + y + ')"><g class="p-tag">' +
        '<path d="M0 -10 V2" stroke="#8B5A2B" stroke-width="1.2"/>' +
        '<path d="M' + (-w / 2) + ' 2 h' + w + ' v17 h-' + w + ' z" fill="#FBF6E8" stroke="#C8202B" stroke-width="1.4"/>' +
        '<text x="0" y="15" text-anchor="middle" font-family="Georgia, serif" font-size="12.5" font-weight="700" fill="#B3192A">' +
        esc(name) + '</text></g></g>';
    };
    var pine = function (x, s, c) {
      return '<g transform="translate(' + x + ',300) scale(' + s + ')">' +
        '<path d="M0 -120 L-34 -60 H-18 L-44 -16 H-24 L-52 28 H52 L24 -16 H44 L18 -60 H34 Z" fill="' + (c || '#173324') + '"/>' +
        '<path d="M0 -120 L-12 -98 L0 -102 L12 -98 Z M-18 -60 L-8 -64 L0 -58 L8 -64 L18 -60 L10 -74 L-10 -74 Z" fill="#AFC0D2" opacity=".75"/>' +
        '<rect x="-6" y="28" width="12" height="16" fill="#2A1A10"/></g>';
    };
    var elf = function (cls, delay, c) {
      return '<g class="pe ' + cls + '" style="animation-delay:' + delay + 's"><g transform="scale(1.6)">' +
        '<g class="pe-bob"><path d="M-7 -30 L0 -52 L9 -36 Z" fill="#C8202B"/><circle cx="9" cy="-36" r="2.6" fill="#F2F2F2"/>' +
        '<circle cx="0" cy="-26" r="6" fill="#E9BE97"/>' +
        '<path d="M-7 -20 h14 l3 16 h-20 z" fill="#2E7D4A"/>' +
        '<rect x="-14" y="-24" width="14" height="12" fill="' + c + '"/><rect x="-8" y="-24" width="2.5" height="12" fill="#F3D37A"/></g>' +
        '<path class="pe-legs" d="M-4 -4 v6 M4 -4 v6" stroke="#2A1A10" stroke-width="3" stroke-linecap="round"/></g></g>';
    };
    var gifts = '';
    var pal = ['#C8202B', '#2E7D4A', '#3B6FB6', '#E0B341', '#8E3B9C', '#E5484D'];
    var n = asleep ? 14 : Math.round(3 + 11 * pile);
    var spots = [[0, 0], [22, 0], [44, 0], [66, 0], [11, -18], [33, -18], [55, -18], [22, -36], [44, -36],
      [-4, -14], [74, -14], [33, -54], [8, -50], [58, -52]];
    for (var i = 0; i < n; i++) {
      gifts += '<g transform="translate(' + spots[i][0] + ',' + spots[i][1] + ')"><rect width="20" height="18" fill="' + pal[i % 6] + '"/>' +
        '<rect x="8.5" width="3" height="18" fill="#F3D37A" opacity=".85"/></g>';
    }
    var standElf = function (coat) {
      return '<path d="M-7 -20 h14 l3 16 h-20 z" fill="' + coat + '"/><circle cx="0" cy="-26" r="6" fill="#E9BE97"/>' +
        '<path d="M-8 -30 L0 -52 L9 -36 Z" fill="#C8202B"/><circle cx="9" cy="-36" r="2.4" fill="#F2F2F2"/>' +
        '<g class="p-throw"><path d="M5 -17 l9 -8" stroke="' + coat + '" stroke-width="4" stroke-linecap="round"/></g>' +
        '<path d="M-4 -4 v6 M4 -4 v6" stroke="#2A1A10" stroke-width="3" stroke-linecap="round"/>';
    };
    var lapSleigh = '<g transform="scale(-1.3,1.3)">' + sleighSvg().replace('<svg ', '<svg x="0" y="0" width="190" height="40" ') + '</g>';
    var win = function (x, y, w, h) {
      return '<rect class="pw" x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="#FFC861"/>' +
        '<path d="M' + (x + w / 2) + ' ' + y + 'v' + h + 'M' + x + ' ' + (y + h / 2) + 'h' + w + '" stroke="#5B3320" stroke-width="3"/>';
    };
    return '<svg class="pole' + (asleep ? ' is-asleep' : '') + '" viewBox="0 0 1000 350" preserveAspectRatio="xMidYMax meet" aria-hidden="true">' +
      '<defs><linearGradient id="pAur" x1="0" x2="1"><stop offset="0" stop-color="#3DDC97" stop-opacity="0"/>' +
      '<stop offset=".5" stop-color="#3DDC97" stop-opacity=".55"/><stop offset="1" stop-color="#7BD3F7" stop-opacity="0"/></linearGradient>' +
      '<filter id="pBlur"><feGaussianBlur stdDeviation="4"/></filter><radialGradient id="pGlow"><stop offset="0" stop-color="#FFC861" stop-opacity=".55"/><stop offset="1" stop-color="#FFC861" stop-opacity="0"/></radialGradient></defs>' +
      '<path class="p-aur" d="M60 70 C250 10 420 110 600 50 S880 20 980 80" stroke="url(#pAur)" stroke-width="34" fill="none" opacity=".45"/>' +
      '<path class="p-aur p-aur2" d="M120 110 C300 60 480 140 680 90 S900 70 960 120" stroke="url(#pAur)" stroke-width="18" fill="none" opacity=".3"/>' +
      '<path d="M0 300 C140 270 260 286 400 282 S700 268 820 280 S960 292 1000 286 V350 H0 Z" fill="#8FA2B7"/>' +
      '<path d="M0 318 C200 300 380 322 560 310 S860 300 1000 316 V350 H0 Z" fill="#A9B9CA"/>' +
      pine(40, 1.15) + pine(105, 0.8, '#1C3B2A') + pine(950, 1.2) + pine(890, 0.85, '#1C3B2A') +
      /* stable and reindeer */
      '<g transform="translate(150,0)"><path d="M0 300 V236 L60 206 L120 236 V300 Z" fill="#4A2A1A"/>' +
      '<path d="M-8 240 L60 200 L128 240" stroke="#AFC0D2" stroke-width="8" fill="none" stroke-linecap="round"/>' +
      '<rect x="36" y="250" width="48" height="50" fill="#1A0F09"/>' +
      '<g class="p-deer"><path d="M44 300 v-18 q0 -10 12 -10 h14 l6 -14 l6 2 l-4 16 v26 h-6 v-14 h-18 v14 z" fill="#B07B4E"/>' +
      '<path d="M78 258 l-4 -10 M78 258 l6 -9 M75 251 l-5 -2 M82 252 l4 -4" stroke="#E8CFA8" stroke-width="2.4" fill="none"/>' +
      '<circle class="p-nose" cx="84" cy="262" r="9" fill="#FF3B30" opacity=".35"/><circle cx="84" cy="262" r="3" fill="#FF3B30"/></g></g>' +
      '<g class="p-eat" transform="translate(104,0)"><path d="M0 300 v-18 q0 -10 12 -10 h14 l8 10 l4 2 v4 l-6 0 l-6 -6 v18 h-6 v-12 h-14 v12 z" fill="#9C6B3F"/>' +
      '<path d="M32 280 l2 -10 M32 280 l7 -7" stroke="#E8CFA8" stroke-width="2" fill="none"/></g>' +
      '<g class="p-awake"><g transform="translate(92,300) scale(1.5)"><path d="M-7 -20 h14 l3 16 h-20 z" fill="#3B6FB6"/>' +
      '<circle cx="0" cy="-26" r="6" fill="#E9BE97"/><path d="M-8 -30 L0 -52 L9 -36 Z" fill="#C8202B"/><circle cx="9" cy="-36" r="2.4" fill="#F2F2F2"/>' +
      '<g class="p-pat"><path d="M5 -17 l13 -2" stroke="#3B6FB6" stroke-width="4" stroke-linecap="round"/><circle cx="18.5" cy="-19" r="2.4" fill="#E9BE97"/></g>' +
      '<path d="M-4 -4 v6 M4 -4 v6" stroke="#2A1A10" stroke-width="3" stroke-linecap="round"/></g>' +
      '<path class="p-heart" d="M122 258 c-3 -4 -9 -1 -6 3 l6 5 l6 -5 c3 -4 -3 -7 -6 -3 z" fill="#E5484D"/>' +
      '<path class="p-heart p-heart2" d="M232 244 c-3 -4 -9 -1 -6 3 l6 5 l6 -5 c3 -4 -3 -7 -6 -3 z" fill="#E5484D"/></g>' +
      '<path d="M134 300 v-12 h30 v12 z" fill="#5B3A22"/><path d="M136 290 q6 -8 12 -2 q6 -8 14 0" stroke="#D9B44A" stroke-width="3" fill="none"/>' +
      '<g class="p-awake" transform="translate(268,300) scale(1.6)"><path d="M-7 -20 h14 l3 16 h-20 z" fill="#2E7D4A"/>' +
      '<circle cx="0" cy="-26" r="6" fill="#E9BE97"/><path d="M-8 -30 L0 -52 L9 -36 Z" fill="#C8202B" transform="scale(-1,1)"/>' +
      '<g class="p-feed"><path d="M-6 -16 l-12 -4" stroke="#2E7D4A" stroke-width="4" stroke-linecap="round"/>' +
      '<path class="p-carrot" d="M-18 -21 l-9 -2 l8 5 z" fill="#F08A24"/><path d="M-18 -21 l3 -4 M-17 -20 l4 -2" stroke="#3E9B4F" stroke-width="1.4"/></g>' +
      '<path d="M-4 -4 v6 M4 -4 v6" stroke="#2A1A10" stroke-width="3" stroke-linecap="round"/></g>' +
      '<path d="M276 300 h28 M276 288 h28" stroke="#6B4A33" stroke-width="3"/>' +
      '<path d="M300 300 v-22" stroke="#6B4A33" stroke-width="4"/>' +
      /* the workshop */
      '<ellipse cx="500" cy="300" rx="230" ry="26" fill="url(#pGlow)" class="pw-spill"/>' +
      '<rect x="574" y="120" width="26" height="70" fill="#4A2A1A"/>' +
      '<g class="p-smoke" filter="url(#pBlur)"><circle cx="587" cy="106" r="9"/><circle cx="592" cy="88" r="12"/><circle cx="584" cy="66" r="15"/></g>' +
      '<path d="M360 300 V196 H640 V300 Z" fill="#7A4128"/>' +
      '<path d="M360 220 H640 M360 244 H640 M360 268 H640" stroke="#6A3722" stroke-width="2"/>' +
      '<path d="M340 200 L500 128 L660 200 Z" fill="#3A2418"/>' +
      '<path d="M334 202 L500 124 L666 202" stroke="#C3D1DF" stroke-width="12" fill="none" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<rect x="430" y="168" width="140" height="26" rx="3" fill="#2A1A10"/>' +
      '<text x="500" y="186" text-anchor="middle" font-family="Georgia, serif" font-size="15" fill="#F3D37A" letter-spacing="1">SANTA’S WORKSHOP</text>' +
      /* left window: Santa at his desk, checking the list */
      '<rect class="pw" x="370" y="212" width="82" height="58" fill="#FFC861"/>' +
      '<g class="p-santa p-awake"><circle cx="404" cy="262" r="17" fill="#B3192A"/>' +
      '<circle cx="404" cy="236" r="9" fill="#E9BE97"/><path d="M394 239 q10 16 20 0 z" fill="#F4F4F4"/>' +
      '<path d="M394 231 L408 216 L416 230 Z" fill="#B3192A"/><circle cx="417" cy="230" r="3" fill="#F4F4F4"/>' +
      '<rect x="394" y="230" width="20" height="4" rx="2" fill="#F4F4F4"/>' +
      '<g transform="translate(422,0)"><path d="M0 263 q13 6 26 0" stroke="#8B5A2B" stroke-width="2.4" fill="none"/>' +
      '<path d="M5 264 v-8 M21 264 v-8" stroke="#C8202B" stroke-width="2.4"/><rect x="3" y="250" width="20" height="8" rx="3" fill="#C8202B"/>' +
      '<path d="M19 252 l5 -10 l5 2 l-3 9 z" fill="#C8202B"/><path d="M22 243 l-3 6" stroke="#F3D37A" stroke-width="2"/></g>' +
      tag(open[0], 436, 222) +
      '<g class="p-paint"><path d="M410 252 l14 -2" stroke="#B3192A" stroke-width="5" stroke-linecap="round"/>' +
      '<path d="M423 250 l9 -3" stroke="#8B5A2B" stroke-width="2"/><circle cx="433" cy="247" r="2.2" fill="#F3D37A"/></g></g>' +
      '<rect x="370" y="264" width="82" height="6" fill="#6B3A22"/>' +
      '<rect x="370" y="212" width="82" height="58" fill="none" stroke="#5B3320" stroke-width="4"/>' +
      /* right window: an elf at the bench, hammering a toy */
      '<rect class="pw" x="548" y="212" width="82" height="58" fill="#FFC861"/>' +
      '<g class="p-awake" transform="translate(574,0)"><path d="M-8 270 v-16 h16 v16 z" fill="#2E7D4A"/>' +
      '<circle cx="0" cy="246" r="7" fill="#E9BE97"/><path d="M-8 242 L0 226 L10 238 Z" fill="#C8202B"/><circle cx="10" cy="238" r="2.4" fill="#F4F4F4"/>' +
      '<g class="p-hammer"><rect x="4" y="252" width="16" height="4" rx="2" fill="#2E7D4A"/>' +
      '<rect x="18" y="242" width="3" height="14" fill="#8B5A2B"/><rect x="14" y="239" width="11" height="6" rx="1.5" fill="#8A9097"/></g></g>' +
      '<g transform="translate(600,250)"><circle cx="8" cy="8" r="7" fill="#A0663A"/><circle cx="3" cy="2" r="3" fill="#A0663A"/><circle cx="13" cy="2" r="3" fill="#A0663A"/>' +
      '<circle cx="8" cy="16" r="9" fill="#A0663A"/></g>' +
      '<g class="p-awake">' + [[592, 250, '#FFF3B0'], [598, 246, '#F3D37A'], [588, 246, '#FFFFFF']].map(function (k) {
        return '<circle class="p-spark" cx="' + k[0] + '" cy="' + k[1] + '" r="1.8" fill="' + k[2] + '" style="transform-box:fill-box;transform-origin:center"/>';
      }).join('') + '</g>' +
      tag(open[1] || open[0], 610, 222) +
      '<rect x="548" y="264" width="82" height="6" fill="#6B3A22"/>' +
      '<rect x="548" y="212" width="82" height="58" fill="none" stroke="#5B3320" stroke-width="4"/>' +
      '<path d="M470 300 V246 Q500 222 530 246 V300 Z" class="pw" fill="#FFB347"/>' +
      '<g class="p-awake p-mrs"><path d="M478 300 l5 -30 h14 l5 30 z" fill="#B3192A"/><rect x="484" y="276" width="12" height="18" rx="2" fill="#F4F4F4"/>' +
      '<circle cx="490" cy="262" r="7" fill="#E9BE97"/><circle cx="490" cy="254" r="5" fill="#ECECEC"/><path d="M482 260 q8 -8 16 0" stroke="#ECECEC" stroke-width="3" fill="none"/>' +
      '<g class="p-tray"><path d="M496 276 h18" stroke="#B3192A" stroke-width="4" stroke-linecap="round"/>' +
      '<rect x="502" y="270" width="18" height="2.5" fill="#B9BEC4"/><circle cx="506" cy="268" r="3" fill="#B0703C"/><circle cx="515" cy="268" r="3" fill="#B0703C"/></g></g>' +
      '<path d="M454 210 h92" stroke="#2E7D4A" stroke-width="6"/>' +
      '<circle cx="466" cy="214" r="3" fill="#E5484D"/><circle cx="500" cy="214" r="3" fill="#F3D37A"/><circle cx="534" cy="214" r="3" fill="#3B6FB6"/>' +
      /* lights along the eaves, and the elf up the ladder still hanging them */
      (function () {
        var out = '', c = ['#E5484D', '#F3D37A', '#3DDC97', '#5AA9F0'];
        for (var b = 0; b < 15; b++) {
          var t = b / 14, x = 352 + t * 290, y = (x < 500 ? 202 - (x - 340) * 0.47 : 124 + (x - 500) * 0.47) + 9;
          out += '<circle class="p-bulb" style="animation-delay:' + (-(b % 4) * 0.45).toFixed(2) + 's" cx="' + x.toFixed(0) +
            '" cy="' + y.toFixed(0) + '" r="3.2" fill="' + c[b % 4] + '"/>';
        }
        return out;
      })() +
      '<g class="p-awake"><path d="M648 300 L664 204 M662 300 L678 204" stroke="#8B5A2B" stroke-width="3"/>' +
      '<path d="M650 288 h14 M652 272 h14 M655 256 h14 M658 240 h14 M660 224 h14" stroke="#8B5A2B" stroke-width="2.5"/>' +
      '<g transform="translate(666,262) scale(1.5)"><path d="M-7 -20 h14 l3 16 h-20 z" fill="#2E7D4A"/>' +
      '<circle cx="0" cy="-26" r="6" fill="#E9BE97"/><path d="M-8 -30 L0 -52 L9 -36 Z" fill="#C8202B"/><circle cx="9" cy="-36" r="2.4" fill="#F2F2F2"/>' +
      '<g class="p-reach"><path d="M-4 -17 l-8 -14" stroke="#2E7D4A" stroke-width="4" stroke-linecap="round"/><circle cx="-12" cy="-33" r="2.6" fill="#5AA9F0"/></g>' +
      '<path d="M-4 -4 v6 M4 -4 v6" stroke="#2A1A10" stroke-width="3" stroke-linecap="round"/></g></g>' +
      /* lamp */
      '<rect x="318" y="236" width="4" height="64" fill="#2A1A10"/><circle cx="320" cy="232" r="7" class="pw" fill="#FFE2A0"/>' +
      '<circle cx="320" cy="232" r="22" fill="url(#pGlow)" class="pw-spill"/>' +
      /* elves on the path from the door to the sleigh */
      '<g transform="translate(0,300)">' +
        elf('pe-a', 0, '#C8202B') + elf('pe-a', -3.2, '#3B6FB6') + elf('pe-a', -6.4, '#E0B341') + '</g>' +
      /* a toy train on its loop through the snow */
      '<path d="M0 334 H1000" stroke="#6E7F92" stroke-width="2" stroke-dasharray="4 6"/>' +
      '<g class="p-train p-awake"><g transform="translate(0,316)">' +
        '<rect x="0" y="4" width="20" height="12" rx="2" fill="#3B6FB6"/><rect x="24" y="4" width="20" height="12" rx="2" fill="#E0B341"/>' +
        '<rect x="48" y="0" width="26" height="16" rx="2" fill="#C8202B"/><rect x="62" y="-8" width="6" height="10" fill="#2A1A10"/>' +
        '<rect x="50" y="2" width="9" height="7" fill="#FFC861"/>' +
        '<circle cx="6" cy="18" r="3" fill="#222"/><circle cx="16" cy="18" r="3" fill="#222"/><circle cx="30" cy="18" r="3" fill="#222"/>' +
        '<circle cx="40" cy="18" r="3" fill="#222"/><circle cx="55" cy="18" r="4" fill="#222"/><circle cx="68" cy="18" r="4" fill="#222"/></g></g>' +
      /* now and then two elves have a snowball fight in the front snow */
      '<g class="p-awake p-snow"><g transform="translate(250,338) scale(1.4)">' + standElf('#2E7D4A') + '</g>' +
      '<g transform="translate(440,338) scale(-1.4,1.4)">' + standElf('#3B6FB6') + '</g>' +
      '<circle class="p-ball" cx="0" cy="0" r="5" fill="#F4F8FC"/><circle class="p-ball p-ball2" cx="0" cy="0" r="5" fill="#F4F8FC"/></g>' +
      /* on the hour the sleigh does a lap over the workshop */
      '<g class="p-awake p-lap"><g class="p-lap-s">' + lapSleigh + '</g></g>' +
      /* sleigh and its growing pile */
      '<g transform="translate(720,0)">' +
        '<g transform="translate(18,240)">' + gifts + '</g>' +
        '<path d="M0 262 H110 Q132 262 128 240 L140 236 Q144 290 110 290 H10 Q-6 290 0 262 Z" fill="#B3192A"/>' +
        '<path d="M4 268 H118" stroke="#F3D37A" stroke-width="3"/>' +
        '<path d="M-8 302 H128 Q146 302 150 288" stroke="#E0B341" stroke-width="4" fill="none" stroke-linecap="round"/>' +
        '<path d="M20 290 v12 M100 290 v12" stroke="#E0B341" stroke-width="4"/></g>' +
      '</svg>';
  }

  /* Christmas Eve: rooftops in silhouette (a Queenslander, a palm, the Hills
     hoist), the moon, and the sleigh coming in from the east as Santa gets
     closer, then heading off west once he's been. */
  function eveScene(toUs) {
    var x, s, show = true;
    if (toUs > 0) { var k = Math.min(toUs, 6) / 6; x = 520 + 430 * k; s = 1 - 0.55 * k; }
    else { x = 520 + toUs * 330; s = 1; show = toUs > -1.8; }
    var house = function (tx, w, h, win) {
      return '<g transform="translate(' + tx + ',0)"><path d="M0 330 V' + (330 - h) + ' L' + w / 2 + ' ' + (330 - h - w * 0.32) +
        ' L' + w + ' ' + (330 - h) + ' V330 Z" fill="#1A2E22"/>' + (win ? '<rect x="' + (w * 0.3) + '" y="' + (330 - h + 14) +
        '" width="14" height="12" fill="#FFC861" opacity=".8"/>' : '') + '</g>';
    };
    var big = sleighSvg().replace('<svg ', '<svg x="0" y="0" width="190" height="40" ');
    return '<svg class="pole eve" viewBox="0 0 1000 350" preserveAspectRatio="xMidYMax meet" aria-hidden="true">' +
      '<defs><radialGradient id="eMoon"><stop offset=".55" stop-color="#F4F1E6" stop-opacity=".9"/><stop offset="1" stop-color="#F4F1E6" stop-opacity="0"/></radialGradient></defs>' +
      '<circle cx="170" cy="80" r="70" fill="url(#eMoon)"/><circle cx="170" cy="80" r="36" fill="#F4F1E6"/>' +
      '<circle cx="158" cy="72" r="6" fill="#DDD8C8"/><circle cx="182" cy="92" r="4" fill="#DDD8C8"/>' +
      /* a Queenslander: high-set, wide verandah, tin roof */
      '<g transform="translate(400,0)"><rect x="0" y="236" width="200" height="64" fill="#1A2E22"/>' +
      '<path d="M-14 240 L100 186 L214 240 Z" fill="#1A2E22"/>' +
      '<path d="M0 300 v30 M50 300 v30 M100 300 v30 M150 300 v30 M200 300 v30" stroke="#1A2E22" stroke-width="6"/>' +
      '<path d="M0 270 h200" stroke="#26402F" stroke-width="2"/>' +
      '<rect x="40" y="246" width="18" height="18" fill="#FFC861" opacity=".85"/><rect x="142" y="246" width="18" height="18" fill="#FFC861" opacity=".35"/>' +
      '<rect x="74" y="198" width="14" height="30" fill="#1A2E22"/></g>' +
      house(80, 130, 54, true) + house(230, 110, 40, false) + house(660, 120, 50, true) + house(820, 150, 44, false) +
      /* palm and Hills hoist */
      '<path d="M352 330 q-6 -70 6 -128" stroke="#1A2E22" stroke-width="7" fill="none"/>' +
      '<path d="M358 202 q-40 -6 -58 18 M358 202 q-30 -26 -60 -20 M358 202 q20 -30 52 -26 M358 202 q36 0 50 26 M358 202 q4 -34 -8 -50" stroke="#1A2E22" stroke-width="6" fill="none" stroke-linecap="round"/>' +
      '<path d="M640 330 v-56 M610 274 l60 0 M616 280 l48 -12 M616 268 l48 12" stroke="#1A2E22" stroke-width="3"/>' +
      '<rect x="0" y="328" width="1000" height="22" fill="#1A2E22"/>' +
      (show ? '<g class="eve-sleigh" transform="translate(' + x.toFixed(0) + ',' + (110 - 30 * s).toFixed(0) + ') scale(' + (1.9 * s).toFixed(2) + ')"><g class="eve-bob">' +
        '<path d="M190 22 q60 4 110 -6" stroke="#F3D37A" stroke-width="1.2" stroke-dasharray="2 5" fill="none" opacity=".7"/>' +
        '<g transform="translate(190,0) scale(-1,1)">' + big + '</g></g></g>' : '') +
      '</svg>';
  }

  /* "The sleigh leaves in 11 days, 6 hours" / "in 3 h 20 min" */
  function sleighLeaves(ms) {
    var m = Math.max(0, Math.round(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
    if (d >= 1) return 'The sleigh leaves in ' + d + (d === 1 ? ' day' : ' days') + (h ? ', ' + h + (h === 1 ? ' hour' : ' hours') : '');
    if (m >= 60) return 'The sleigh leaves in ' + h + ' h ' + (m % 60) + ' min';
    return m > 0 ? 'The sleigh leaves in ' + m + ' min' : 'The sleigh is leaving now';
  }

  function santaHtml(p) {
    if (p.act === 'workshop') {
      var dec1 = Date.UTC(p.d.getUTCFullYear(), 11, 1) - SANTA_HOME * 3600000;
      var eve = Date.UTC(p.d.getUTCFullYear(), 11, 24, 10);
      var done = Math.max(0, Math.min(1, (santaNow() - dec1) / (eve - dec1)));
      var pct = Math.min(99, Math.floor(40 + 60 * Math.pow(done, 0.8)));
      var day = p.d.getUTCDate();
      var line = day === 24
        ? (p.d.getUTCHours() < 12 ? 'The reindeer are being fed and harnessed.' : 'They’re loading the sleigh. Santa leaves at about 8 tonight.')
        : 'At the North Pole, ' + santaNews(day + SANTA.line) + '.';
      line = line.charAt(0).toUpperCase() + line.slice(1);
      return poleScene(done, false) +
        '<div class="santa-cap"><p>' + esc(line) + '</p><span>The toys are ' + pct + '% made \u00b7 ' +
        esc(sleighLeaves(eve - santaNow())) + '</span></div>';
    }
    if (p.act === 'flight') {
      var at = p.at, here = SANTA_STOPS[0], i;
      for (i = 0; i < SANTA_STOPS.length; i++) if (SANTA_STOPS[i][0] >= at - 0.25) here = SANTA_STOPS[i];
      var toUs = at - SANTA_HOME, head, sub;
      if (toUs > 0.25) {
        var h = Math.floor(toUs), m = Math.round((toUs - h) * 60);
        head = 'Santa is over ' + here[1] + '.';
        sub = 'About ' + (h ? h + ' h ' : '') + m + ' min from our place. Everyone in bed!';
      } else if (toUs > -0.4) {
        head = 'Santa is in our street.';
        sub = 'Shh. Lights off, eyes shut.';
      } else {
        head = 'He’s been! Santa is over ' + here[1] + ' now.';
        sub = fmtBig(2.2e9 * Math.max(0, Math.min(1, (14 - at) / 25))) + ' presents delivered so far';
      }
      return eveScene(toUs) + '<div class="santa-cap"><p>' + esc(head) + '</p><span>' + esc(sub) + '</span></div>';
    }
    return poleScene(1, true) +
      '<div class="santa-cap"><p>Santa is home and fast asleep.</p><span>Every present delivered. Merry Christmas.</span></div>';
  }

  /* Santa steps aside for anything that matters more: a trip that's due
     (its map and traffic fill the saver) or the radar on screen. */
  function santaYields() {
    var rd = byId('svRadar');
    var trip = dueTrip();
    return !!((trip && !mapHiddenFor(trip)) || (rd && !rd.hidden));
  }

  /* ---- inside the workshop: the close-up a tap on the workshop opens ----
     Top right of the saver, where there's room above the cards. Each tap
     shows the next of four scenes:
       - the wrapping room: one present at a time (toy, paper, ribbon, bow,
         tag), the Nice list on the wall;
       - the toy-testing lab: an elf in goggles tries out a car, a robot and
         a bouncy ball before they're passed;
       - the loading dock: tagged presents slide down a chute into the sack;
       - the stables: carrots, a brush, and Rudolph's nose check.
     The family (the kids, Mum and Dad) only ever get a mystery box; the
     toys you do see are for made-up children. Tap again, or wait a minute,
     and it closes. */
  var SANTA_TOYS = [
    ['rocking horse', function () {
      return '<path d="M178 222 q32 12 64 0" stroke="#8B5A2B" stroke-width="5" fill="none"/>' +
        '<path d="M190 222 v-18 M228 222 v-18" stroke="#C8202B" stroke-width="5"/>' +
        '<rect x="184" y="186" width="50" height="20" rx="8" fill="#C8202B"/>' +
        '<path d="M222 190 l12 -24 l12 5 l-8 22 z" fill="#C8202B"/><path d="M232 170 l-6 14" stroke="#F3D37A" stroke-width="4"/>' +
        '<circle cx="240" cy="173" r="2" fill="#2A1A10"/>';
    }],
    ['teddy', function () {
      return '<circle cx="210" cy="198" r="22" fill="#A0663A"/><circle cx="210" cy="172" r="15" fill="#A0663A"/>' +
        '<circle cx="198" cy="160" r="6" fill="#A0663A"/><circle cx="222" cy="160" r="6" fill="#A0663A"/>' +
        '<circle cx="210" cy="176" r="6" fill="#D9A877"/><circle cx="205" cy="169" r="1.8" fill="#2A1A10"/><circle cx="215" cy="169" r="1.8" fill="#2A1A10"/>' +
        '<path d="M202 184 l8 4 l8 -4 l-8 -4 z" fill="#E5484D"/>';
    }],
    ['scooter', function () {
      return '<circle cx="186" cy="214" r="8" fill="#2A1A10"/><circle cx="236" cy="214" r="8" fill="#2A1A10"/>' +
        '<path d="M186 210 h50" stroke="#3B6FB6" stroke-width="6" stroke-linecap="round"/>' +
        '<path d="M232 210 l-8 -48" stroke="#3B6FB6" stroke-width="5"/><path d="M214 162 h20" stroke="#2A1A10" stroke-width="5" stroke-linecap="round"/>';
    }],
    ['dolls house', function () {
      return '<rect x="182" y="180" width="58" height="44" fill="#F2B8C6"/><path d="M176 182 L211 152 L246 182 Z" fill="#C8202B"/>' +
        '<rect x="192" y="190" width="12" height="12" fill="#7BD3F7"/><rect x="218" y="190" width="12" height="12" fill="#7BD3F7"/>' +
        '<rect x="205" y="206" width="12" height="18" fill="#8E3B9C"/>';
    }]
  ];

  /* a family present: a plain box, so nobody sees what's inside */
  var SANTA_SECRET = ['surprise', function () {
    return '<rect x="180" y="170" width="62" height="54" rx="2" fill="#B88A55"/><path d="M180 186 h62" stroke="#9C7140" stroke-width="2"/>' +
      '<rect x="204" y="170" width="14" height="54" fill="#D9B98A" opacity=".7"/>' +
      '<text x="211" y="214" text-anchor="middle" font-family="Georgia, serif" font-size="22" font-weight="700" fill="#6B4A2A">?</text>';
  }];

  function shuffled(list) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }

  /* one of n turns of `per` seconds each, round and round */
  function zTurn(i, n, per) {
    return 'animation:z-turn' + n + ' ' + (per * n) + 's steps(1) infinite;animation-delay:' + (-(per * n - per * i) % (per * n)) + 's';
  }
  function zTurnCss(n) {
    return '@keyframes z-turn' + n + ' { 0% { visibility: visible; } ' + (100 / n).toFixed(3) + '% { visibility: hidden; } }';
  }

  function zTag(name, x, y, size) {
    var w = Math.max(size * 3.6, name.length * size * 0.62 + size * 1.4), h = size * 1.65;
    return '<rect x="' + x + '" y="' + y + '" width="' + w.toFixed(0) + '" height="' + h.toFixed(0) + '" rx="4" fill="#FBF6E8" stroke="#C8202B" stroke-width="2"/>' +
      '<text x="' + (x + w / 2).toFixed(0) + '" y="' + (y + h * 0.7).toFixed(0) + '" text-anchor="middle" font-family="Georgia, serif" font-size="' + size +
      '" font-weight="700" fill="#B3192A">' + esc(name) + '</text>';
  }

  var Z_WALL = '<rect width="480" height="300" fill="#6E3B24"/>' +
    '<path d="M0 40 H480 M0 80 H480 M0 120 H480 M0 160 H480 M0 200 H480" stroke="#62341F" stroke-width="2"/>' +
    '<circle cx="240" cy="40" r="190" fill="url(#zLamp)"/>';
  var Z_DEFS = '<defs><pattern id="zPaper" width="16" height="16" patternUnits="userSpaceOnUse"><rect width="16" height="16" fill="#C8202B"/>' +
    '<circle cx="4" cy="4" r="2" fill="#F3D37A"/><circle cx="12" cy="12" r="2" fill="#FFFFFF" opacity=".8"/></pattern>' +
    '<radialGradient id="zLamp"><stop offset="0" stop-color="#FFC861" stop-opacity=".45"/><stop offset="1" stop-color="#FFC861" stop-opacity="0"/></radialGradient></defs>';

  function zElf(x, y, s, coat, extra) {
    return '<g transform="translate(' + x + ',' + y + ') scale(' + s + ')"><path d="M-12 -36 h24 l4 26 h-32 z" fill="' + coat + '"/>' +
      '<rect x="-12" y="-24" width="24" height="4" fill="#7A4A1E"/>' +
      '<circle cx="0" cy="-46" r="10" fill="#E9BE97"/><circle cx="-3.5" cy="-47" r="1.3" fill="#2A1A10"/><circle cx="3.5" cy="-47" r="1.3" fill="#2A1A10"/>' +
      '<path d="M-3 -41 q3 2.5 6 0" stroke="#8A4B2F" stroke-width="1.1" fill="none"/>' +
      '<path d="M-12 -52 L2 -80 L18 -58 Z" fill="#C8202B"/><circle cx="18" cy="-58" r="3.6" fill="#F2F2F2"/>' +
      '<rect x="-12" y="-55" width="24" height="5" rx="2.5" fill="#F2F2F2"/>' + (extra || '') + '</g>';
  }

  /* who gets what: the family's presents are secrets; the shown toys go to
     made-up children, different every time */
  var MADE_UP = ['Oliver', 'Charlotte', 'Jack', 'Mia', 'Noah', 'Isla', 'Lucas', 'Ava', 'Leo', 'Grace',
    'Harry', 'Ruby', 'Archie', 'Matilda', 'Henry', 'Willow', 'Hudson', 'Sienna', 'Theo', 'Frankie',
    'Aiko', 'Kofi', 'Priya', 'Mateo', 'Freya', 'Arjun', 'Lena', 'Tane', 'Amara', 'Finn', 'Yuki', 'Sofia',
    'Hamish', 'Indi', 'Omar', 'Elsie', 'Kai', 'Nina', 'Jarrah', 'Lucia', 'Ivo', 'Maya', 'Ezra', 'Pip'];
  var PLACES = ['Perth', 'Darwin', 'Hobart', 'Cairns', 'Adelaide', 'Toowoomba', 'Townsville', 'Ballarat',
    'Alice Springs', 'Broome', 'Mackay', 'Bendigo', 'Auckland', 'Tokyo', 'London', 'Nairobi', 'Toronto',
    'Dublin', 'Suva', 'Oslo', 'Lima', 'Mumbai', 'Reykjavik', 'Cape Town'];
  var WISHES = ['a bike', 'a kite', 'a telescope', 'a skateboard', 'a train set', 'a puppy plush', 'a paint set',
    'a cricket bat', 'a drum kit', 'a microscope', 'a treehouse kit', 'a scooter', 'roller skates', 'a ukulele',
    'a magic set', 'a dinosaur', 'a doll\u2019s house', 'a robot', 'a soccer ball', 'a book about space'];
  function zoomPeople() {
    var fam = santaFamily(), taken = fam.map(function (n) { return n.toLowerCase(); });
    var places = shuffled(PLACES), wishes = shuffled(WISHES);
    var strangers = shuffled(MADE_UP.filter(function (n) { return taken.indexOf(n.toLowerCase()) < 0; }))
      .map(function (n, i) { return { name: n, place: places[i % places.length], wish: wishes[i % wishes.length] }; });
    return { family: fam, strangers: strangers };
  }

  function zoomWrapping(P) {
    /* five presents: four for children around the world, and just one
       for someone in the family (a mystery box), somewhere in the middle */
    var toys = shuffled(SANTA_TOYS), all = [];
    for (var k = 0; k < 4; k++) {
      var st = P.strangers[k];
      all.push({ name: st.name, label: st.name + ' in ' + st.place, surprise: false, toy: toys[k % toys.length] });
    }
    if (P.family.length) all.splice(1 + Math.floor(Math.random() * 3), 0, { name: shuffled(P.family)[0], surprise: true });
    var n = all.length, stations = '', caps = '';
    all.forEach(function (who, i) {
      var toy = who.surprise ? SANTA_SECRET : who.toy, show = zTurn(i, n, 8);
      stations += '<g class="z-set" style="' + show + '">' +
        '<g class="z-toy">' + toy[1]() + '</g>' +
        '<rect class="z-paper" x="172" y="152" width="78" height="72" rx="3" fill="url(#zPaper)"/>' +
        '<g class="z-ribbon"><rect x="207" y="152" width="8" height="72" fill="#F3D37A"/><rect x="172" y="184" width="78" height="8" fill="#F3D37A"/></g>' +
        '<g class="z-bow"><ellipse cx="200" cy="146" rx="12" ry="7" fill="#F3D37A" transform="rotate(-20 200 146)"/>' +
        '<ellipse cx="222" cy="146" rx="12" ry="7" fill="#F3D37A" transform="rotate(20 222 146)"/><circle cx="211" cy="149" r="5" fill="#E0B341"/></g>' +
        '<g class="z-tag"><path d="M244 170 q10 2 16 10" stroke="#8B5A2B" stroke-width="1.5" fill="none"/>' + zTag(who.name, 258, 176, 18) + '</g></g>';
      caps += '<span style="' + show + '">Wrapping ' + (who.surprise ? 'a surprise for ' + esc(who.name) : 'a ' + esc(toy[0]) + ' for ' + esc(who.label)) + '</span>';
    });
    var list = P.family.map(function (k, i) {
      var y = 60 + i * 18;
      return '<text x="168" y="' + y + '" font-family="Georgia, serif" font-size="14" fill="#3A2418">' + esc(k) + '</text>' +
        '<path class="z-tick" style="animation-delay:' + (i * 0.6) + 's" d="M246 ' + (y - 6) + ' l5 5 l10 -11" stroke="#2E7D4A" stroke-width="3" fill="none" stroke-linecap="round"/>';
    }).join('');
    var beltNames = [P.strangers[5].name, P.strangers[6].name, P.strangers[7].name];
    var belt = beltNames.map(function (nm, i) {
      var c = ['#3B6FB6', '#2E7D4A', '#8E3B9C'][i];
      return '<g class="z-belt" style="animation-delay:' + (-i * 3) + 's"><rect x="0" y="-34" width="38" height="34" rx="2" fill="' + c + '"/>' +
        '<rect x="16" y="-34" width="6" height="34" fill="#F3D37A"/><rect x="0" y="-20" width="38" height="6" fill="#F3D37A"/>' +
        '<g transform="translate(2,-56)">' + zTag(nm, 0, 0, 11) + '</g></g>';
    }).join('');
    var arms = '<g class="z-arm"><path d="M10 -30 l16 -6" stroke="#2E7D4A" stroke-width="6" stroke-linecap="round"/><circle cx="27" cy="-36.5" r="3" fill="#E9BE97"/></g>' +
      '<g class="z-arm z-arm2"><path d="M8 -24 l18 2" stroke="#2E7D4A" stroke-width="6" stroke-linecap="round"/><circle cx="27" cy="-22" r="3" fill="#E9BE97"/></g>';
    return {
      css: zTurnCss(n), caps: caps,
      svg: Z_WALL +
        '<rect x="24" y="24" width="96" height="78" fill="#173A5E"/><path d="M72 24 v78 M24 63 h96" stroke="#4A2A1A" stroke-width="5"/>' +
        '<rect x="24" y="24" width="96" height="78" fill="none" stroke="#4A2A1A" stroke-width="6"/>' +
        '<circle cx="40" cy="40" r="2" fill="#FFF"/><circle cx="96" cy="52" r="1.6" fill="#FFF"/><circle cx="58" cy="84" r="1.4" fill="#FFF"/>' +
        '<g transform="translate(34,0) rotate(-2 210 70)"><rect x="156" y="16" width="118" height="' + (66 + P.family.length * 18) + '" fill="#FBF6E8"/>' +
        '<circle cx="215" cy="20" r="4" fill="#C8202B"/>' +
        '<text x="215" y="42" text-anchor="middle" font-family="Georgia, serif" font-size="17" font-style="italic" font-weight="700" fill="#B3192A">Nice list</text>' +
        list + '<text x="168" y="' + (60 + P.family.length * 18) + '" font-family="Georgia, serif" font-size="11.5" font-style="italic" fill="#6B5A44">+ 2 billion more</text></g>' +
        '<path d="M330 92 H470" stroke="#4A2A1A" stroke-width="7"/>' +
        '<circle cx="350" cy="76" r="13" fill="#3B6FB6"/><path d="M337 76 h26" stroke="#F3D37A" stroke-width="3"/>' +
        '<rect x="376" y="62" width="26" height="26" fill="#E0B341"/><rect x="404" y="70" width="18" height="18" fill="#2E7D4A"/>' +
        '<circle cx="448" cy="74" r="13" fill="#A0663A"/><circle cx="448" cy="56" r="9" fill="#A0663A"/>' +
        zElf(112, 236, 2.6, '#2E7D4A', arms) +
        '<rect x="0" y="224" width="480" height="16" fill="#8B5A2B"/><rect x="0" y="240" width="480" height="60" fill="#4A2A1A"/>' +
        stations +
        '<rect x="330" y="224" width="150" height="10" fill="#2A1A10"/>' +
        '<g transform="translate(0,224)">' + belt + '</g>'
    };
  }

  function zoomTesting(P) {
    var tests = [
      ['remote-control car', '<g class="zt-car"><rect x="0" y="-18" width="44" height="14" rx="4" fill="#C8202B"/>' +
        '<path d="M8 -18 l6 -10 h16 l6 10 z" fill="#C8202B"/><rect x="16" y="-26" width="12" height="7" fill="#7BD3F7"/>' +
        '<circle cx="10" cy="-3" r="6" fill="#222"/><circle cx="34" cy="-3" r="6" fill="#222"/></g>'],
      ['walking robot', '<g class="zt-robot"><rect x="0" y="-52" width="30" height="30" rx="3" fill="#9AA0A6"/>' +
        '<rect x="5" y="-78" width="20" height="18" rx="3" fill="#B9BEC4"/><circle cx="11" cy="-70" r="2.5" fill="#3DDC97"/><circle cx="19" cy="-70" r="2.5" fill="#3DDC97"/>' +
        '<path d="M15 -78 v-8" stroke="#8A9097" stroke-width="2"/><circle class="zt-blink" cx="15" cy="-88" r="3" fill="#E5484D"/>' +
        '<g class="zt-leg"><rect x="4" y="-22" width="8" height="22" fill="#8A9097"/></g><g class="zt-leg zt-leg2"><rect x="18" y="-22" width="8" height="22" fill="#8A9097"/></g></g>'],
      ['bouncy ball', '<g class="zt-ball"><circle cx="0" cy="-16" r="16" fill="#3B6FB6"/><path d="M-16 -16 h32" stroke="#F3D37A" stroke-width="4"/>' +
        '<path d="M0 -32 v32" stroke="#E5484D" stroke-width="4"/></g>']
    ];
    var n = tests.length, stations = '', caps = '';
    tests.forEach(function (t, i) {
      var show = zTurn(i, n, 7), kid = P.strangers[i].name, from = P.strangers[i].name + ' in ' + P.strangers[i].place;
      stations += '<g class="z-set" style="' + show + '"><g transform="translate(0,224)">' + t[1] + '</g>' +
        '<g class="zt-pass"><g transform="translate(250,90)">' + zTag(kid, 0, 0, 16) + '</g>' +
        '<text x="292" y="152" text-anchor="middle" font-family="Georgia, serif" font-size="20" font-weight="700" fill="#2FA84F">Passed!</text></g></g>';
      caps += '<span style="' + show + '">Testing a ' + esc(t[0]) + ' for ' + esc(from) + '</span>';
    });
    var goggles = '<rect x="-9" y="-51" width="8" height="6" rx="2" fill="#7BD3F7" stroke="#2A1A10" stroke-width="1.2"/>' +
      '<rect x="1" y="-51" width="8" height="6" rx="2" fill="#7BD3F7" stroke="#2A1A10" stroke-width="1.2"/>' +
      '<g class="z-arm"><path d="M10 -30 l14 -4" stroke="#3B6FB6" stroke-width="6" stroke-linecap="round"/>' +
      '<rect x="22" y="-40" width="10" height="12" rx="2" fill="#2A1A10"/><path d="M29 -40 v-10" stroke="#2A1A10" stroke-width="1.5"/></g>';
    return {
      css: zTurnCss(n), caps: caps,
      svg: Z_WALL +
        '<rect x="150" y="18" width="180" height="34" rx="4" fill="#2A1A10"/>' +
        '<text x="240" y="42" text-anchor="middle" font-family="Georgia, serif" font-size="18" fill="#F3D37A" letter-spacing="2">TOY TESTING</text>' +
        '<g transform="translate(372,64) rotate(3)"><rect width="88" height="64" fill="#FBF6E8"/>' +
        '<text x="44" y="18" text-anchor="middle" font-family="Georgia, serif" font-size="12" font-weight="700" fill="#3A2418">Checklist</text>' +
        '<path d="M10 30 h52 M10 42 h44 M10 54 h48" stroke="#B9A98A" stroke-width="2"/>' +
        '<path class="z-tick" d="M66 26 l4 4 l8 -9 M66 38 l4 4 l8 -9 M66 50 l4 4 l8 -9" stroke="#2E7D4A" stroke-width="2.5" fill="none"/></g>' +
        zElf(70, 236, 2.4, '#3B6FB6', goggles) +
        '<rect x="0" y="224" width="480" height="16" fill="#8B5A2B"/><rect x="0" y="240" width="480" height="60" fill="#4A2A1A"/>' +
        '<path d="M150 224 h300" stroke="#F3D37A" stroke-width="2" stroke-dasharray="10 8"/>' +
        stations
    };
  }

  function zoomLoading(P) {
    /* family secrets and made-up children, in turn, down the chute */
    var who = P.strangers.slice(8, 12).map(function (st) { return st.name; }), where = {};
    P.strangers.slice(8, 12).forEach(function (st) { where[st.name] = st.place; });
    if (P.family.length) who.splice(1 + Math.floor(Math.random() * 3), 0, shuffled(P.family)[0]);
    var n = who.length, per = 4, gifts = '', caps = '';
    var cols = ['#C8202B', '#2E7D4A', '#3B6FB6', '#8E3B9C'];
    who.forEach(function (nm, i) {
      var show = zTurn(i, n, per);
      gifts += '<g class="zl-gift" style="animation-delay:' + (-(per * n - per * i) % (per * n)) + 's;animation-duration:' + (per * n) + 's;animation-name:zl-slide' + n + '">' +
        '<rect x="-20" y="-34" width="40" height="34" rx="2" fill="' + cols[i % 4] + '"/><rect x="-3" y="-34" width="6" height="34" fill="#F3D37A"/>' +
        '<rect x="-20" y="-20" width="40" height="6" fill="#F3D37A"/><g transform="translate(-22,-56)">' + zTag(nm, 0, 0, 12) + '</g></g>';
      caps += '<span style="' + show + '">Into the sack: ' + (P.family.indexOf(nm) >= 0 ? 'a secret for ' + esc(nm) : 'a present for ' + esc(nm) + ' in ' + esc(where[nm])) + '</span>';
    });
    var x = (100 / n);
    var slide = '@keyframes zl-slide' + n + ' {' +
      ' 0% { transform: translate(70px, 92px) rotate(0); opacity: 1; }' +
      ' ' + (x * 0.6).toFixed(2) + '% { transform: translate(300px, 196px) rotate(8deg); opacity: 1; }' +
      ' ' + (x * 0.85).toFixed(2) + '% { transform: translate(352px, 214px) rotate(20deg) scale(0.5); opacity: 1; }' +
      ' ' + (x * 0.95).toFixed(2) + '%, 100% { transform: translate(360px, 230px) scale(0.2); opacity: 0; } }';
    var push = '<g class="z-arm"><path d="M10 -30 l16 2" stroke="#2E7D4A" stroke-width="6" stroke-linecap="round"/><circle cx="27" cy="-28" r="3" fill="#E9BE97"/></g>';
    return {
      css: zTurnCss(n) + slide, caps: caps,
      svg: '<rect width="480" height="300" fill="#0E2238"/>' +
        '<circle cx="60" cy="40" r="1.6" fill="#FFF"/><circle cx="150" cy="24" r="1.2" fill="#FFF"/><circle cx="420" cy="30" r="1.6" fill="#FFF"/><circle cx="300" cy="60" r="1" fill="#FFF"/>' +
        '<path d="M0 262 C120 250 300 258 480 248 V300 H0 Z" fill="#AFC0D2"/>' +
        /* the loft door and chute */
        '<rect x="0" y="40" width="70" height="110" fill="#6E3B24"/><rect x="14" y="62" width="50" height="60" fill="#FFC861"/>' +
        zElf(36, 122, 1.4, '#2E7D4A', push) +
        '<path d="M62 120 L330 214" stroke="#8B5A2B" stroke-width="14" stroke-linecap="round"/>' +
        '<path d="M62 112 L330 206" stroke="#B07B4E" stroke-width="3"/><path d="M90 160 v100 M250 186 v74" stroke="#5B3320" stroke-width="6"/>' +
        /* the sleigh and Santa's sack */
        '<g class="zl-sack"><path d="M318 236 q-10 -60 44 -66 q54 6 44 66 z" fill="#8B5A2B"/>' +
        '<path d="M330 178 q32 -12 64 0" stroke="#5B3320" stroke-width="5" fill="none"/></g>' +
        '<path d="M300 236 H440 Q470 236 466 206 L480 202 Q486 262 440 262 H310 Q290 262 300 236 Z" fill="#B3192A"/>' +
        '<path d="M304 244 H452" stroke="#F3D37A" stroke-width="3"/>' +
        '<path d="M292 276 H448 Q470 276 474 260" stroke="#E0B341" stroke-width="5" fill="none" stroke-linecap="round"/>' +
        gifts
    };
  }

  /* the stables: three stalls, a reindeer looking over each gate, and an
     elf going down the row: carrots, a brush, then Rudolph's nose check */
  var REINDEER = ['Dasher', 'Dancer', 'Prancer', 'Vixen', 'Comet', 'Cupid', 'Donner', 'Blitzen'];

  function zDeer(cx, cy, red, cls) {
    var antler = function (s) {
      return '<path d="M' + (cx + 8 * s) + ' ' + (cy - 18) + ' q' + (10 * s) + ' -18 ' + (6 * s) + ' -34 M' + (cx + 13 * s) + ' ' + (cy - 32) +
        ' l' + (12 * s) + ' -6 M' + (cx + 15 * s) + ' ' + (cy - 44) + ' l' + (-8 * s) + ' -8" stroke="#E8CFA8" stroke-width="4" fill="none" stroke-linecap="round"/>';
    };
    return '<g class="zs-head ' + (cls || '') + '">' +
      '<rect x="' + (cx - 11) + '" y="' + (cy + 6) + '" width="22" height="40" fill="#8E5E37"/>' +
      antler(-1) + antler(1) +
      '<ellipse cx="' + (cx - 20) + '" cy="' + (cy - 12) + '" rx="10" ry="5" fill="#8E5E37" transform="rotate(-25 ' + (cx - 20) + ' ' + (cy - 12) + ')"/>' +
      '<ellipse cx="' + (cx + 20) + '" cy="' + (cy - 12) + '" rx="10" ry="5" fill="#8E5E37" transform="rotate(25 ' + (cx + 20) + ' ' + (cy - 12) + ')"/>' +
      '<ellipse cx="' + cx + '" cy="' + cy + '" rx="18" ry="22" fill="#A9744A"/>' +
      '<ellipse cx="' + cx + '" cy="' + (cy + 14) + '" rx="12" ry="9" fill="#C99A6E"/>' +
      '<circle cx="' + (cx - 7) + '" cy="' + (cy - 4) + '" r="2.6" fill="#2A1A10"/><circle cx="' + (cx + 7) + '" cy="' + (cy - 4) + '" r="2.6" fill="#2A1A10"/>' +
      (red ? '<circle class="zs-glow" cx="' + cx + '" cy="' + (cy + 12) + '" r="16" fill="#FF3B30" opacity=".35"/>' : '') +
      '<circle cx="' + cx + '" cy="' + (cy + 12) + '" r="' + (red ? 6 : 5) + '" fill="' + (red ? '#FF3B30' : '#2A1A10') + '"/>' +
      '</g>';
  }

  function zoomStables(P) {
    var names = shuffled(REINDEER).slice(0, 2).concat(['Rudolph']);
    var xs = [90, 240, 390], stalls = '', deer = '';
    xs.forEach(function (x, i) {
      stalls += '<rect x="' + (x - 44) + '" y="56" width="88" height="24" rx="3" fill="#2A1A10"/>' +
        '<text x="' + x + '" y="73" text-anchor="middle" font-family="Georgia, serif" font-size="14" fill="#F3D37A" letter-spacing="1">' +
        names[i].toUpperCase() + '</text>';
      deer += zDeer(x, 168, i === 2, 'zs-h' + i);
    });
    var gates = xs.map(function (x) {
      return '<g transform="translate(' + (x - 62) + ',200)"><rect width="124" height="60" fill="#8B5A2B"/>' +
        '<path d="M0 0 L124 60 M124 0 L0 60" stroke="#6B4423" stroke-width="7"/><rect width="124" height="60" fill="none" stroke="#5B3320" stroke-width="6"/></g>';
    }).join('');
    var carrot = '<g class="z-arm"><path d="M10 -30 l16 -6" stroke="#2E7D4A" stroke-width="6" stroke-linecap="round"/>' +
      '<path d="M26 -37 l14 -3 l-13 7 z" fill="#F08A24"/><path d="M26 -37 l-4 -5 M27 -36 l-5 -1" stroke="#3E9B4F" stroke-width="1.6"/></g>';
    var brush = '<g class="zs-brush"><path d="M10 -32 l14 -16" stroke="#3B6FB6" stroke-width="6" stroke-linecap="round"/>' +
      '<rect x="22" y="-56" width="14" height="8" rx="2" fill="#8B5A2B"/><path d="M23 -48 v3 M27 -48 v3 M31 -48 v3 M35 -48 v3" stroke="#D9B44A" stroke-width="1.4"/></g>';
    var board = '<g class="z-arm"><path d="M10 -28 l14 -2" stroke="#8E3B9C" stroke-width="6" stroke-linecap="round"/>' +
      '<rect x="22" y="-44" width="16" height="22" rx="1.5" fill="#FBF6E8" stroke="#8B5A2B" stroke-width="1.5"/>' +
      '<path class="z-tick" d="M25 -34 l3 3 l7 -8" stroke="#2E7D4A" stroke-width="2" fill="none"/></g>';
    var turns = [
      [zElf(40, 262, 1.9, '#2E7D4A', carrot), 'Carrots for ' + names[0]],
      [zElf(172, 262, 1.9, '#3B6FB6', brush), 'Brushing ' + names[1] + '’s coat'],
      [zElf(340, 262, 1.9, '#8E3B9C', board), 'Rudolph’s nose check: bright!']
    ];
    var elves = '', caps = '';
    turns.forEach(function (t, i) {
      var show = zTurn(i, 3, 7);
      elves += '<g class="z-set zs-t' + i + '" style="' + show + '">' + t[0] + '</g>';
      caps += '<span style="' + show + '">' + esc(t[1]) + '</span>';
    });
    var bells = [150, 175, 200, 280, 305, 330].map(function (x, i) {
      return '<g class="zs-bell" style="animation-delay:' + (-i * 0.3) + 's;transform-origin:' + x + 'px 34px"><path d="M' + x + ' 34 v8" stroke="#5B3320" stroke-width="2"/>' +
        '<circle cx="' + x + '" cy="48" r="7" fill="#E0B341"/><circle cx="' + x + '" cy="51" r="1.8" fill="#6B4A2A"/></g>';
    }).join('');
    return {
      css: zTurnCss(3), caps: caps,
      svg: '<rect width="480" height="300" fill="#5A3420"/>' +
        '<path d="M40 0 V300 M100 0 V300 M160 0 V300 M220 0 V300 M280 0 V300 M340 0 V300 M400 0 V300 M460 0 V300" stroke="#4E2C1B" stroke-width="3"/>' +
        '<circle cx="240" cy="30" r="200" fill="url(#zLamp)"/>' +
        '<rect x="0" y="26" width="480" height="10" fill="#3A2418"/>' + bells +
        '<path d="M165 50 V262 M315 50 V262" stroke="#3A2418" stroke-width="10"/>' +
        stalls + deer + gates +
        '<rect x="0" y="260" width="480" height="40" fill="#C9A24A"/>' +
        '<path d="M10 266 l14 -4 M60 272 l18 -2 M120 268 l12 -5 M200 274 l16 -3 M280 266 l14 -4 M350 272 l18 -2 M430 268 l12 -5" stroke="#E3C36A" stroke-width="2"/>' +
        elves
    };
  }

  /* the mail room: letters shoot out of a pipe into country bins, an elf
     stamps them, and a board counts the day's letters */
  var COUNTRIES = ['Australia', 'Japan', 'Kenya', 'Canada', 'Brazil', 'India', 'Ireland', 'Fiji', 'Mexico', 'Norway', 'Egypt', 'Iceland'];

  function zoomMail(P) {
    var bins = shuffled(COUNTRIES).slice(0, 3);
    if (bins.indexOf('Australia') < 0) bins[0] = 'Australia';
    var bx = [300, 362, 424];
    var basket = bx.map(function (x, i) {
      return '<text x="' + (x + 25) + '" y="186" text-anchor="middle" font-family="Georgia, serif" font-size="10.5" font-weight="700" fill="#F3D37A">' +
        bins[i].toUpperCase() + '</text>' +
        '<path d="M' + x + ' 196 h50 l-5 60 h-40 z" fill="#A0703F"/><path d="M' + (x + 4) + ' 210 h42 M' + (x + 6) + ' 226 h38 M' + (x + 8) + ' 242 h34" stroke="#7E5530" stroke-width="2"/>' +
        '<rect x="' + (x + 8) + '" y="190" width="14" height="10" fill="#FBF6E8"/><rect x="' + (x + 26) + '" y="188" width="14" height="10" fill="#FBF6E8" transform="rotate(10 ' + (x + 33) + ' 193)"/>';
    }).join('');
    var env = '<rect x="-9" y="-6" width="18" height="12" fill="#FBF6E8"/><path d="M-9 -6 l9 7 l9 -7" stroke="#B9A98A" stroke-width="1.2" fill="none"/>' +
      '<rect x="4" y="-5" width="4" height="4" fill="#C8202B"/>';
    var letters = [0, 1, 2, 3, 4, 5].map(function (i) {
      return '<g class="zm-l zm-l' + (i % 3) + '" style="animation-delay:' + (-i * 0.55) + 's">' + env + '</g>';
    }).join('');
    var b = new Date(santaNow() + SANTA_HOME * 3600000);
    var count = fmtBig(1800000 + (b.getUTCHours() * 60 + b.getUTCMinutes()) * 2311);
    var stamp = '<g class="zm-stamp"><path d="M10 -30 l14 0" stroke="#2E7D4A" stroke-width="6" stroke-linecap="round"/>' +
      '<rect x="20" y="-44" width="8" height="12" rx="2" fill="#8B5A2B"/><rect x="17" y="-33" width="14" height="5" rx="1" fill="#C8202B"/></g>';
    var s0 = P.strangers[0];
    var turns = [
      'Sorting letters from ' + bins[0] + ', ' + bins[1] + ' and ' + bins[2],
      s0.name + ' in ' + s0.place + ' asked for ' + s0.wish,
      count + ' letters so far today'
    ];
    var caps = turns.map(function (t, i) { return '<span style="' + zTurn(i, 3, 6) + '">' + esc(t) + '</span>'; }).join('');
    return {
      css: zTurnCss(3), caps: caps,
      svg: Z_WALL +
        '<rect x="150" y="14" width="200" height="32" rx="4" fill="#2A1A10"/>' +
        '<text x="250" y="36" text-anchor="middle" font-family="Georgia, serif" font-size="16" fill="#F3D37A" letter-spacing="1.5">LETTERS TO SANTA</text>' +
        /* the pipe the post arrives by */
        '<path d="M0 70 H96 q20 0 24 16" stroke="#8A9097" stroke-width="22" fill="none"/><path d="M0 62 H96" stroke="#B9BEC4" stroke-width="3"/>' +
        /* letters today board */
        '<rect x="372" y="60" width="96" height="56" rx="4" fill="#1C2B22"/>' +
        '<text x="420" y="80" text-anchor="middle" font-family="Georgia, serif" font-size="10" fill="#B9D6C3" letter-spacing="1">TODAY</text>' +
        '<text x="420" y="104" text-anchor="middle" font-family="Georgia, serif" font-size="15" font-weight="700" fill="#FFFFFF">' + count + '</text>' +
        '<rect x="0" y="256" width="480" height="44" fill="#4A2A1A"/>' +
        /* the elf with the stamp at a desk */
        zElf(66, 236, 2.0, '#2E7D4A', stamp) +
        '<rect x="40" y="212" width="190" height="12" fill="#8B5A2B"/><path d="M52 224 v32 M218 224 v32" stroke="#6B4423" stroke-width="8"/>' +
        '<g transform="translate(150,204)">' + env + '</g><g transform="translate(176,206) rotate(-8)">' + env + '</g>' +
        basket + letters
    };
  }

  /* Mrs Claus's kitchen: trays of gingerbread out of the oven, an elf
     icing buttons, cocoa steaming for the night shift */
  function zoomKitchen() {
    var gb = function (x, y, s, iced) {
      return '<g transform="translate(' + x + ',' + y + ') scale(' + s + ')"><circle cx="0" cy="-22" r="8" fill="#B0703C"/>' +
        '<path d="M0 -14 v18 M-11 -8 h22 M-5 4 l-5 12 M5 4 l5 12" stroke="#B0703C" stroke-width="8" stroke-linecap="round"/>' +
        (iced ? '<g class="zk-ice"><circle cx="-3" cy="-24" r="1.3" fill="#FFF"/><circle cx="3" cy="-24" r="1.3" fill="#FFF"/>' +
          '<path d="M-3 -19 q3 2 6 0" stroke="#FFF" stroke-width="1.2" fill="none"/><circle cx="0" cy="-6" r="1.8" fill="#E5484D"/><circle cx="0" cy="0" r="1.8" fill="#2FA84F"/></g>' : '') +
        '</g>';
    };
    var pipe = '<g class="z-arm"><path d="M10 -30 l14 8" stroke="#8E3B9C" stroke-width="6" stroke-linecap="round"/>' +
      '<path d="M22 -26 l12 6 l-9 5 z" fill="#FBF6E8"/></g>';
    var tray = gb(14, -4, 0.8) + gb(40, -4, 0.8) + gb(66, -4, 0.8);
    var turns = ['Mrs Claus is baking gingerbread', 'Icing buttons on the gingerbread men', 'Hot cocoa for the night shift'];
    var caps = turns.map(function (t, i) { return '<span style="' + zTurn(i, 3, 6) + '">' + esc(t) + '</span>'; }).join('');
    var mug = function (x) {
      return '<rect x="' + x + '" y="196" width="18" height="18" rx="3" fill="#C8202B"/><path d="M' + (x + 18) + ' 200 q8 4 0 10" stroke="#C8202B" stroke-width="3" fill="none"/>' +
        '<path class="zk-steam" d="M' + (x + 5) + ' 190 q-4 -8 2 -14 q5 -6 0 -12 M' + (x + 12) + ' 190 q-4 -8 2 -14" stroke="#FFFFFF" stroke-width="2" fill="none" opacity=".6"/>';
    };
    return {
      css: zTurnCss(3), caps: caps,
      svg: '<rect width="480" height="300" fill="#F1E6D2"/>' +
        '<path d="M0 30 H480 M0 60 H480 M0 90 H480 M0 120 H480 M0 150 H480 M0 180 H480 M60 0 V214 M120 0 V214 M180 0 V214 M240 0 V214 M300 0 V214 M360 0 V214 M420 0 V214" stroke="#E2D3B8" stroke-width="2"/>' +
        '<path d="M0 0 H480 V24 H0 Z" fill="#C8202B"/><path d="M0 24 q20 14 40 0 q20 14 40 0 q20 14 40 0 q20 14 40 0 q20 14 40 0 q20 14 40 0 q20 14 40 0 q20 14 40 0 q20 14 40 0 q20 14 40 0 q20 14 40 0 q20 14 40 0" fill="#C8202B"/>' +
        /* oven */
        '<rect x="24" y="110" width="140" height="150" rx="6" fill="#2A2A2E"/><rect x="38" y="146" width="112" height="70" rx="4" class="pw" fill="#FF9F45"/>' +
        '<rect x="38" y="122" width="112" height="12" rx="3" fill="#4A4A52"/><circle cx="58" cy="128" r="4" fill="#B9BEC4"/><circle cx="78" cy="128" r="4" fill="#B9BEC4"/>' +
        '<g class="zk-tray"><rect x="0" y="0" width="80" height="5" fill="#9AA0A6"/>' + tray + '</g>' +
        /* table, iced gingerbread, mugs of cocoa */
        '<rect x="180" y="214" width="300" height="14" fill="#8B5A2B"/><rect x="180" y="228" width="300" height="72" fill="#6B4423"/>' +
        gb(236, 210, 1, true) + gb(276, 210, 1, false) + mug(390) + mug(424) +
        '<rect x="0" y="260" width="180" height="40" fill="#C9B79A"/>' +
        zElf(190, 236, 2.1, '#8E3B9C', pipe) +
        /* Mrs Claus with a fresh tray */
        '<g class="zk-mrs"><path d="M318 214 l8 -64 h28 l8 64 z" fill="#B3192A"/><rect x="328" y="160" width="24" height="44" rx="3" fill="#FFFFFF"/>' +
        '<circle cx="340" cy="132" r="15" fill="#E9BE97"/><circle cx="340" cy="114" r="10" fill="#ECECEC"/>' +
        '<path d="M324 128 q16 -20 32 0" stroke="#ECECEC" stroke-width="7" fill="none"/>' +
        '<circle cx="334" cy="134" r="4" fill="none" stroke="#6B4A2A" stroke-width="1.5"/><circle cx="346" cy="134" r="4" fill="none" stroke="#6B4A2A" stroke-width="1.5"/>' +
        '<path d="M335 142 q5 4 10 0" stroke="#A04A3A" stroke-width="1.6" fill="none"/>' +
        '<path d="M354 170 l26 -6" stroke="#B3192A" stroke-width="7" stroke-linecap="round"/>' +
        '<rect x="372" y="158" width="64" height="5" fill="#9AA0A6"/>' + gb(388, 154, 0.7) + gb(410, 154, 0.7) + '</g>'
    };
  }

  /* the kids from santa_kids, then Mum and Dad: the Nice list, and the only
     presents that stay a mystery */
  function santaFamily() {
    var c = (D.status && D.status.config) || {};
    return (c.santa_kids || []).map(function (n) { return String(n).trim(); }).filter(Boolean).concat(['Mum', 'Dad']);
  }

  var ZOOM = { timer: null, scene: Math.floor(Math.random() * 6) };
  function zoomHtml() {
    var P = zoomPeople();
    var s = [zoomWrapping, zoomTesting, zoomLoading, zoomStables, zoomMail, zoomKitchen][ZOOM.scene % 6](P);
    ZOOM.scene++;
    return '<svg viewBox="0 0 480 300" aria-hidden="true">' + Z_DEFS + s.svg + '</svg>' +
      '<style>' + s.css + '</style><div class="z-cap">' + s.caps + '<em>Tap to close</em></div>';
  }

  function zoomOpen(on) {
    var z = byId('svZoom');
    if (!z) return;
    clearTimeout(ZOOM.timer);
    if (on) {
      z.innerHTML = zoomHtml();
      z.hidden = false;
      ZOOM.timer = setTimeout(function () { zoomOpen(false); }, 60000);
    } else { z.hidden = true; z.innerHTML = ''; }
  }

  function paintSanta() {
    var host = byId('svSanta'), fly = byId('svSleigh');
    if (!host) return;
    var season = state.skin === 'christmas' && SV && SV.on ? santaPhase(santaNow()) : null;
    var yields = !!season && santaYields();
    var on = !!season && !yields && santaOn();
    var btn = byId('svSantaBtn');
    if (btn) {
      btn.hidden = !season || yields;
      var bt = on ? 'Back to normal' : 'Visit Santa';
      if (btn.textContent !== bt) btn.textContent = bt;
      btn.classList.toggle('is-on', on);
    }
    var sv = byId('saver');
    if (sv) sv.classList.toggle('santa-on', on);
    var p = on ? season : null;
    var off = !p;
    host.hidden = off;
    host.classList.toggle('can-zoom', !!p && p.act === 'workshop');
    if (off || p.act !== 'workshop') { var zz = byId('svZoom'); if (zz && !zz.hidden) zoomOpen(false); }
    if (fly && off) fly.classList.remove('is-flying');
    if (off) { SANTA.key = ''; return; }
    if (p.act === 'workshop') SANTA.line = Math.floor(santaNow() / 600000);   // new news every 10 min
    var html = santaHtml(p);
    if (html !== SANTA.key) { host.innerHTML = html; SANTA.key = html; }
    /* on the hour (Brisbane time), the workshop sleigh does a 20 s lap */
    var bris = new Date(santaNow() + SANTA_HOME * 3600000);
    var hourKey = bris.toISOString().slice(0, 13);
    if (p.act !== 'flight' && bris.getUTCMinutes() === 0 && SANTA.lapHour !== hourKey) {
      SANTA.lapHour = hourKey;
      host.classList.add('is-lap');
      clearTimeout(SANTA.lapTimer);
      SANTA.lapTimer = setTimeout(function () { host.classList.remove('is-lap'); }, 21000);
    }
    /* the fly-by: every ~4 minutes, every 90 s on Christmas Eve night */
    var every = p.act === 'flight' ? 90000 : 240000;
    if (fly && Date.now() - SANTA.flyAt > every) {
      SANTA.flyAt = Date.now();
      if (!fly.firstChild) fly.innerHTML = sleighSvg();
      fly.style.top = (3 + Math.random() * 4).toFixed(1) + 'rem';
      fly.classList.remove('is-flying'); void fly.offsetWidth; fly.classList.add('is-flying');
    }
  }

  function svPaintClock() {
    applyDrift(byId('saver'));
    /* the sleep hours: the same screensaver, dimmed */
    byId('saver').classList.toggle('is-night', inSleepWindow());
    var parts = clockNow().split(' ');
    byId('svClock').innerHTML = esc(parts[0]) + '<i>' + esc(parts[1]) + '</i>';
    byId('svDate').textContent = fmtLongDate(state.today);
    var xm = byId('svXmas'), xt = xmasText();
    xm.hidden = !xt;
    if (xt && xm.textContent !== xt) xm.textContent = xt;
    svPaintChip();
    paintSanta();
  }

  function svStart() {
    if (SV.on) return false;
    SV.on = true;
    clearTimeout(SV.goingTimer);
    var el = byId('saver');
    el.classList.remove('is-going');
    el.hidden = false;
    svPaintClock();
    clearInterval(SV.clockTimer);
    SV.clockTimer = setInterval(svPaintClock, 15000);
    return true;
  }

  function svStop() {
    if (!SV.on) return;
    SV.on = false;
    SANTA.until = 0; clearTimeout(SANTA.offTimer);   // Santa is off again next time
    paintTripMaps();            // the map comes off with the frame
    paintRadar();
    var evc = byId('svEv');
    if (evc) evc.hidden = true;
    var smc = byId('svMusic');
    if (smc) smc.hidden = true;
    /* Renders and camera refreshes were paused behind the frame — one pass
       now, so the wall is current by the time the fade finishes. */
    renderSoon();
    kickLoaders();
    clearInterval(SV.clockTimer); SV.clockTimer = null;
    SV.lastInput = Date.now();
    var el = byId('saver');
    /* fade out, but stay in front until the fade finishes: the tap that
       dismissed the frame must not also land on whatever is underneath */
    el.classList.add('is-going');
    clearTimeout(SV.goingTimer);
    SV.goingTimer = setTimeout(function () {
      el.hidden = true;
      el.classList.remove('is-going');
    }, 240);
  }

  /* The view underneath was never touched, so dismissing lands exactly where
     the panel was — a repaint is only here to catch up the clock and the
     now-rule after a few idle minutes. */
  function svDismiss(e) {
    if (!SV.on) return;
    if (e) { e.preventDefault(); e.stopPropagation(); }
    svStop();
    render();
  }

  byId('cheerHost').addEventListener('pointerdown', clearCheer);
  /* Taps on the screensaver while the radar is involved stay on the
     screensaver:
       - the chip, or the small corner radar  -> the radar fills the frame
       - anywhere while it's filling the frame -> it goes away again
     Any other tap wakes the panel, as always. */
  var radarBigTimer = null;

  function radarBig(on) {
    RADAR.bigUntil = on ? Date.now() + 60000 : 0;   // a minute, then the frame carries on
    clearTimeout(radarBigTimer);
    if (on) radarBigTimer = setTimeout(paintRadar, 60500);
    paintRadar();
  }

  byId('saver').addEventListener('pointerdown', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    var radarUp = Date.now() < RADAR.bigUntil;
    if (t && t.closest('#svCar')) {
      e.preventDefault();
      e.stopPropagation();
      svStop();
      openCarSheet();
      return;
    }
    /* the workshop opens its close-up; the close-up closes on a tap */
    if (t && t.closest('#svZoom')) { e.preventDefault(); e.stopPropagation(); zoomOpen(false); return; }
    if (t && t.closest('#svSantaBtn')) { e.preventDefault(); e.stopPropagation(); santaSwitch(!santaOn()); return; }
    if (t && t.closest('#svMapX')) {
      e.preventDefault(); e.stopPropagation();
      var due = dueTrip();
      MAP_OFF.key = mapHiddenFor(due) ? '' : tripKey(due);
      paintTripMaps();
      paintSanta();
      return;
    }
    if (t && t.closest('.sv-santa.can-zoom .pole')) { e.preventDefault(); e.stopPropagation(); zoomOpen(true); return; }
    var onChip = t && t.closest('#svRainChip');
    var onCorner = t && t.closest('#svRadar') && !radarUp;
    if (radarUp || onChip || onCorner) {
      e.preventDefault();
      e.stopPropagation();
      radarBig(!radarUp);
      return;
    }
    svDismiss(e);
  });
  byId('saver').addEventListener('click', function (e) {
    e.preventDefault(); e.stopPropagation();     // the tap's second half
  });

  document.addEventListener('pointerdown', function () {
    SV.lastInput = Date.now();
  }, { passive: true, capture: true });
  document.addEventListener('keydown', function () {
    SV.lastInput = Date.now();
    if (SV.on) svDismiss();
  }, true);

  /* An overlay left open — the camera wall, the Sonos sheet, the aircon —
     used to hold the screensaver off forever, live camera streams and all.
     After two untouched minutes it closes itself and the frame comes on.
     A sheet someone is filling in (an event, a list item, a recipe) is left
     alone: closing it would throw their typing away. The favourites search
     box doesn't count as a form. ?idle=<s> shortens this too, for testing. */
  var SHEET_IDLE_MS = 2 * 60000;

  function sheetIsForm(host) {
    return !!host.querySelector(
      'input:not(.np-src-search-in):not(.mu-search-in):not(.maps-in):not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select');
  }

  function sheetIdleMs() {
    var forced = Number(Q.get('idle'));
    return forced > 0 ? Math.min(SHEET_IDLE_MS, forced * 1000) : SHEET_IDLE_MS;
  }

  function closeIdleSheet() {
    var host = byId('sheetHost');
    if (!host.firstChild || state.arrange || !byId('sleep').hidden) return false;
    if (Date.now() - SV.lastInput < sheetIdleMs()) return false;
    if (sheetIsForm(host)) return false;
    if (volDrag) return false;
    closeSheet();
    return true;
  }

  function updateSaver() {
    renderSaverDebug();
    if (SV.on) {
      if (svBusy()) svStop();
      return;
    }
    if (closeIdleSheet()) {
      svStart();
      return;
    }
    if (svBusy()) return;
    if (Date.now() - SV.lastInput < svCfg().idleMs) return;
    svStart();
  }

  /* ?debugsaver=1 — same idea as ?debugtheme=1: a live readout of every
     input the idle-screensaver decision runs on, for a kiosk tablet with no
     realistic devtools access. Distinguishes "the 2 s poll isn't running at
     all", "svBusy()/inSleepWindow() is blocking it", and "the idle clock
     itself never crosses the threshold" — each a different fix. */
  var SAVER_DEBUG = Q.get('debugsaver') === '1';
  var saverDebugTicks = 0;
  function renderSaverDebug() {
    if (!SAVER_DEBUG) return;
    saverDebugTicks++;
    var el = byId('saverDebug');
    if (!el) {
      el = document.createElement('div');
      el.id = 'saverDebug';
      el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;' +
        'background:#000;color:#0f0;font:12px/1.5 monospace;padding:.5rem .75rem;' +
        'white-space:pre-wrap;pointer-events:none;';
      document.body.appendChild(el);
    }
    var idleMs = svCfg().idleMs;
    var sinceInput = Date.now() - SV.lastInput;
    var sheetOpen = byId('sheetHost').firstChild !== null;
    var sleepUp = !byId('sleep').hidden;
    el.textContent =
      'poll ticks (every 2s):  ' + saverDebugTicks + '\n' +
      'SV.on (saver running):  ' + SV.on + '\n' +
      'idle threshold:         ' + Math.round(idleMs / 1000) + 's\n' +
      'time since last input:  ' + Math.round(sinceInput / 1000) + 's\n' +
      'sheet open (blocks it): ' + sheetOpen + '\n' +
      'sleep overlay up:       ' + sleepUp + '  (own overlay takes over instead)\n' +
      'inSleepWindow():        ' + inSleepWindow() + '  (sleep=' +
      ((D.status && D.status.config && D.status.config.screen || {}).sleep) + ' wake=' +
      ((D.status && D.status.config && D.status.config.screen || {}).wake) + ')\n' +
      'would start now:        ' + (!sheetOpen && !sleepUp && sinceInput >= idleMs);
  }

  window.__saver = {
    start: function () { return svStart(); },
    stop: function () { svStop(); },
    running: function () { return SV.on; }
  };

  /* --------------------------------------------------------------- ticking - */

  /* Midnight. The date the panel calls "today" must not move until the new
     day's agenda is actually in hand — flipping first left a second or two of
     "Nothing on" on the wall while the fetch was still in the air, which on a
     day view (whose range is exactly one day) was a whole empty screen. */
  function rollOver(t) {
    if (state.rolling) return;
    state.rolling = true;
    var moveCursor = state.cursor === state.today;
    fetchAgenda(neededRange(t, moveCursor ? t : state.cursor)).then(function () {
      state.today = t;
      if (moveCursor) state.cursor = t;
      state.rolling = false;
      renderRail();
      loadChores().then(renderPoll);
      loadMealplan(mealAnchor());
      renderSoon();
    });
  }

  function tick() {
    var t = todayStr();
    if (t !== state.today) rollOver(t);      // midnight rollover
    renderAlerts();         // the leave-by countdown moves every tick
    renderSpine();          // and the rail clock with it
    renderWeekNow();
    // refresh the now rule + past-event dimming
    if (!panelDark() && (state.view === 'today' || state.view === 'day')) {
      var v = byId('view');
      if (v && v.querySelector('.now-rule')) renderPoll();
    }
    updateTheme();          // dusk/dawn is checked on the ordinary minute tick
    updateSleep();
    updateSaver();
    renderSyncNote();
    renderCatchUp();        // anything a text field or a confirm held off
    watchdog();
  }

  /* Coming back from screen-off, from the sleep overlay, or from the picture
     frame: the clock and the agenda can be a minute out, so ask for
     everything at once rather than waiting out the next beat of each timer. */
  function kickLoaders() {
    loadMapConfig();
    loadAlerts();
    loadTripsNext();
    loadHa().then(renderPoll);
    loadAgenda().then(renderPoll);
    loadChores().then(renderPoll);
    loadStatus().then(renderRail);
  }

  /* Android turns the kiosk's page hidden when the screen goes off — every
     timer in here is throttled or stopped while it is, so the first thing on
     waking is a full catch-up. */
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    tick();
    kickLoaders();
  });

  /* ------------------------------------------------------------------ boot - */

  function boot() {
    var v = Q.get('view');
    if (v && TABS.some(function (t) { return t.id === v; })) state.view = v;

    /* ?skin= beats the stored choice, for screenshots — it does not persist. */
    var wantSkin = Q.get('skin');
    applySkin(wantSkin && skinDef(wantSkin).id === wantSkin ? wantSkin : readSkin(),
      { animate: false, render: false, persist: false });

    /* ?theme= beats the stored choice too, same as ?skin= — it does not persist. */
    var forced = Q.get('theme');
    state.themeMode = (forced === 'night' || forced === 'day') ? forced : readThemeMode();
    applyTheme(state.themeMode === 'auto' ? autoTheme() : state.themeMode, false);
    renderThemeDebug();

    state.sonosPin = readSonosPin();

    render();
    paintRailClock();   // tick()'s first fire is 30s away

    updateSleep();

    // status first: people/colours and the screen schedule shape everything else
    loadStatus()
      .then(function (st) {
        /* A panel that boots while the add-on is still starting used to get
           one shot at /api/status and then wait five minutes with no people,
           no colours and no screen schedule. Keep asking, quickly at first. */
        if (!st) statusRetry(5000);
        render();
        updateSleep();
        loadMapConfig();
        loadAlerts();
        loadTripsNext();
        loadFuel().then(renderPoll);
        loadRadar();
        loadEv();
        return Promise.all([loadAgenda(), loadChores(), loadWeather(), loadHa(),
          loadPhotos(), loadSports()]);
      })
      .then(function () {
        updateTheme(false);      // real sunset/sunrise have landed by now
        render();
        return Promise.all([loadImports(), loadRecipes(), loadLists(), loadMealplan(mealAnchor())]);
      })
      .then(function () {
        state.booted = true;
        render();
        var sheet = Q.get('sheet');
        if (sheet === 'imports') openImports();
        else if (sheet === 'settings') openSettings();
        else if (sheet === 'event') {
          var first = (D.byDate[state.today] || [])[0];
          if (first) openEventDetail(first.id);
        } else if (sheet === 'add') openEventForm(null, state.today);
        else if (sheet === 'pin') openPin();
      })
      .catch(function (err) {
        console.warn('boot', err && err.message);
      });

    /* Turning the panel swaps the week between the time grid and the stacked
       cards — that choice is made in JS, so it needs a nudge to re-render. */
    if (PORTRAIT_MQ) {
      var onFlip = function () { render(); };
      if (PORTRAIT_MQ.addEventListener) PORTRAIT_MQ.addEventListener('change', onFlip);
      else if (PORTRAIT_MQ.addListener) PORTRAIT_MQ.addListener(onFlip);
    }

    /* The tiles poll. A house that is off, or a backend that has gone away,
       used to be asked again every 15 s for as long as the panel was up — so
       consecutive failures stretch the beat out to four minutes and it snaps
       straight back the moment one answer lands. */
    var haBeat = 0;
    setInterval(function () {
      haBeat++;
      var every = haFail < 2 ? 1 : Math.min(16, Math.pow(2, haFail - 1));
      if (haBeat % every !== 0) return;
      solo('poll:ha', loadHa).then(renderPoll);
    }, 15000);
    setInterval(function () {
      solo('poll:agenda', loadAgenda).then(renderPoll);
      solo('poll:chores', loadChores).then(renderPoll);
      solo('poll:imports', loadImports).then(renderRail);
    }, 60000);
    setInterval(function () {
      solo('poll:status', loadStatus).then(renderRail);
      solo('poll:weather', loadWeather).then(function () { updateTheme(); renderPoll(); });
      solo('poll:mealplan', function () { return loadMealplan(mealAnchor()); }).then(renderPoll);
      solo('poll:photos', loadPhotos);
      /* The backend only refreshes these hourly and neither sport can change
         faster than that, so this is just picking up what it already has. */
      solo('poll:sports', loadSports).then(renderPoll);
      solo('poll:fuel', loadFuel).then(renderPoll);
      /* Both of these are loaded once at boot and never again, so a boot that
         raced the add-on's start left the panel with no recipes and no lists
         for the rest of the week. */
      if (!D.recipes) solo('poll:recipes', loadRecipes).then(renderPoll);
      if (!D.lists) solo('poll:lists', loadLists).then(renderPoll);
    }, 300000);
    setInterval(tick, 30000);
    /* warnings change on the BOM's schedule (the backend checks every 10
       min); trips every 2 min so the traffic time stays current */
    setInterval(function () { solo('poll:alerts', loadAlerts); }, 120000);
    setInterval(function () { solo('poll:trips', loadTripsNext); }, 120000);
    setInterval(function () { solo('poll:radar', loadRadar); }, 120000);
    setInterval(function () { if (solarTile()) solo('poll:ev', loadEv); }, 120000);
    setInterval(function () { if (!mapKeyKnown()) solo('poll:mapcfg', loadMapConfig); }, 300000);
    /* the idle check runs on its own short beat — the 30 s tick would blur
       the moment the frame appears, and a sheet closing has to release it
       straight away */
    setInterval(updateSaver, 2000);
    camTimer = setInterval(function () {
      /* Behind the sleep overlay or the picture frame nobody can see a camera,
         and a view with no camera in it has nothing to refresh — either way
         this is 8,600 pointless fetches a day per channel on an eMMC tablet. */
      if (panelDark()) return;
      if (!document.querySelector('img[data-cam]')) return;
      stepCameraCycle();      // the grouped tile steps to the next channel…
      refreshCameras();       // …and every visible frame is re-fetched
    }, CAM_REFRESH_MS);
  }

  /* /api/status is the one boot load nothing else can stand in for. Back off
     5 s, 10 s, 20 s, 30 s and then hold at 30 s until it answers. */
  function statusRetry(wait) {
    if (D.status) return;
    setTimeout(function () {
      if (D.status) return;
      loadStatus().then(function (d) {
        if (!d) { statusRetry(Math.min(30000, wait * 2)); return; }
        updateSleep();
        updateTheme(false);
        renderRail();
        renderSoon();
        kickLoaders();
      });
    }, wait);
  }

  /* =========================================================================
     MOCK LAYER — demo data + integration-test hook.
     Active only with ?mock=1 in the URL; otherwise nothing below runs.
     ====================================================================== */

  var M = null;

  /* What the demo Sonos has queued up — the overlay steps through these. */
  var TRACKS = [
    { title: 'Gold Chains', artist: 'Angus & Julia Stone' },
    { title: 'Cattle and Cane', artist: 'The Go-Betweens' },
    { title: 'Elephant', artist: 'Tame Impala' },
    { title: 'Riptide', artist: 'Vance Joy' },
    { title: 'Throw Your Arms Around Me', artist: 'Hunters & Collectors' }
  ];

  /* The demo speaker's saved favourites — the shape a real Sonos hands HA:
     a couple of radio stations and a couple of playlists, no metadata. */
  var FAVOURITES = [
    'Triple J', 'ABC Kids listen', 'ABC Classic',
    'Double J', 'Kitchen Disco', 'Sunday Morning Coffee'
  ];

  var SOURCE_NOW = {
    'Triple J': { title: 'Like A Version', artist: 'triple j' },
    'ABC Kids listen': { title: 'Play School — Songtime', artist: 'ABC Kids listen' },
    'ABC Classic': { title: 'Clarinet Concerto in A', artist: 'Mozart' },
    'Double J': { title: 'The Arvo Shift', artist: 'Double J' },
    'Kitchen Disco': { title: 'September', artist: 'Earth, Wind & Fire' },
    'Sunday Morning Coffee': { title: 'Harvest Moon', artist: 'Neil Young' }
  };

  function foodPhoto(o) {
    var s =
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="0.75" y2="1">' +
      '<stop offset="0" stop-color="' + o.bg1 + '"/><stop offset="1" stop-color="' + o.bg2 + '"/></linearGradient>' +
      '<radialGradient id="v" cx="0.48" cy="0.42" r="0.78">' +
      '<stop offset="0.5" stop-color="#000" stop-opacity="0"/>' +
      '<stop offset="1" stop-color="#000" stop-opacity="0.3"/></radialGradient></defs>' +
      '<rect width="400" height="300" fill="url(#g)"/>' +
      '<g opacity="0.1" stroke="#2A1B10" stroke-width="3">' +
      '<path d="M0 236h400M0 264h400M0 292h400"/></g>' +
      '<ellipse cx="202" cy="160" rx="124" ry="98" fill="#000" opacity="0.16"/>' +
      '<ellipse cx="200" cy="150" rx="122" ry="96" fill="' + (o.plate || '#F4EFE6') + '"/>' +
      '<ellipse cx="200" cy="150" rx="98" ry="76" fill="none" stroke="#000" stroke-opacity="0.06" stroke-width="4"/>' +
      o.food +
      '<rect width="400" height="300" fill="url(#v)"/></svg>';
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(s);
  }

  var PHOTO = {
    pork: function () {
      return foodPhoto({
        bg1: '#4A2C18', bg2: '#2A1810',
        food:
          '<g transform="rotate(-7 200 150)">' +
          '<rect x="124" y="108" width="52" height="86" rx="8" fill="#8B4B26"/>' +
          '<rect x="124" y="108" width="52" height="21" rx="8" fill="#E3B673"/>' +
          '<rect x="182" y="102" width="52" height="92" rx="8" fill="#7C4222"/>' +
          '<rect x="182" y="102" width="52" height="21" rx="8" fill="#DCAC69"/>' +
          '<rect x="240" y="110" width="48" height="84" rx="8" fill="#8B4B26"/>' +
          '<rect x="240" y="110" width="48" height="20" rx="8" fill="#E3B673"/></g>' +
          '<circle cx="146" cy="206" r="9" fill="#5E8A46"/><circle cx="256" cy="212" r="7" fill="#6E9A50"/>'
      });
    },
    tikka: function () {
      return foodPhoto({
        bg1: '#53301A', bg2: '#2C1A12', plate: '#EFE7DA',
        food:
          '<ellipse cx="200" cy="150" rx="92" ry="70" fill="#C0521D"/>' +
          '<ellipse cx="200" cy="146" rx="88" ry="66" fill="#D8682A"/>' +
          '<g fill="#9E3D13">' +
          '<rect x="150" y="120" width="34" height="26" rx="10"/><rect x="196" y="112" width="36" height="26" rx="10"/>' +
          '<rect x="168" y="156" width="36" height="26" rx="10"/><rect x="216" y="152" width="32" height="26" rx="10"/>' +
          '</g>' +
          '<path d="M146 172c10-24 44-38 76-30 22 6 32 22 26 34" stroke="#F5E7D2" stroke-width="9" ' +
          'fill="none" stroke-linecap="round" opacity="0.9"/>' +
          '<circle cx="176" cy="188" r="6" fill="#57883F"/><circle cx="232" cy="118" r="5" fill="#57883F"/>'
      });
    },
    greek: function () {
      return foodPhoto({
        bg1: '#4C4128', bg2: '#241E14', plate: '#F6F1E4',
        food:
          '<ellipse cx="200" cy="158" rx="94" ry="66" fill="#E7D8AE"/>' +
          '<g fill="#DCC894" opacity="0.9">' +
          '<rect x="132" y="140" width="26" height="8" rx="4"/><rect x="238" y="150" width="26" height="8" rx="4"/>' +
          '<rect x="180" y="192" width="26" height="8" rx="4"/></g>' +
          '<path d="M150 122c22-22 62-24 84-6 16 14 12 40-8 50-24 12-58 6-72-12-8-12-8-24-4-32z" fill="#B4762F"/>' +
          '<path d="M162 126c18-14 48-16 66-2" stroke="#8E5A20" stroke-width="6" fill="none" stroke-linecap="round"/>' +
          '<path d="M254 176a26 26 0 0126 0 26 26 0 01-26 0z" fill="#F0C33C"/>' +
          '<path d="M118 172a24 24 0 0124 0 24 24 0 01-24 0z" fill="#F0C33C"/>' +
          '<circle cx="212" cy="196" r="6" fill="#4F7B58"/>'
      });
    },
    pie: function () {
      return foodPhoto({
        bg1: '#3D2A1B', bg2: '#211610', plate: '#EDE5D6',
        food:
          '<circle cx="200" cy="148" r="86" fill="#C68B3C"/>' +
          '<circle cx="200" cy="144" r="78" fill="#DFA954"/>' +
          '<circle cx="200" cy="144" r="60" fill="none" stroke="#B87C30" stroke-width="5" opacity="0.7"/>' +
          '<g stroke="#A96F28" stroke-width="6" stroke-linecap="round">' +
          '<path d="M186 128l28 12M186 152l28 12"/></g>' +
          '<g fill="#B87C30">' +
          '<circle cx="132" cy="112" r="9"/><circle cx="268" cy="112" r="9"/>' +
          '<circle cx="132" cy="180" r="9"/><circle cx="268" cy="180" r="9"/>' +
          '<circle cx="200" cy="70" r="9"/><circle cx="200" cy="222" r="9"/></g>'
      });
    }
  };

  function mockInit() {
    var T = todayStr();
    var nextId = 900;

    function mk(off, title, personId, start, end, extra) {
      var date = addDays(T, off);
      var e = {
        id: 0, source: 'ics', title: title, person_id: personId, location: null,
        all_day: !start, date: date, end_date: date, start: start || null, end: end || null,
        start_utc: null, end_utc: null, editable: false, notes: null, countdown: false, feed: 'Family'
      };
      if (extra) for (var k in extra) e[k] = extra[k];
      if (e.source === 'local') { e.editable = true; delete e.feed; e.id = nextId++; }
      else { e.id = 'ics:' + e.feed + ':uid' + (nextId++); }
      e.start_utc = utcish(e.date, e.start);
      e.end_utc = utcish(e.end_date, e.end);
      return e;
    }

    function utcish(date, hm) {          // Brisbane is UTC+10, no DST
      if (!hm) return null;
      var p = date.split('-').map(Number), q = hm.split(':').map(Number);
      var d = new Date(Date.UTC(p[0], p[1] - 1, p[2], q[0] - 10, q[1]));
      return d.toISOString().replace('.000', '');
    }

    var events = [];

    // the weekday rhythm: school runs and stand-ups, -14 .. +45 days
    for (var off = -14; off <= 45; off++) {
      var d = addDays(T, off), w = dowOf(d);
      if (w >= 1 && w <= 5) {
        events.push(mk(off, 'School drop-off', 'kid', '08:30', '08:50', { feed: 'Family' }));
        events.push(mk(off, 'School pick-up', 'partner', '15:00', '15:20', { feed: 'Family' }));
        if (w !== 3) events.push(mk(off, 'Team stand-up', 'rohan', '09:15', '09:30', { feed: 'Work' }));
      }
    }

    // this week's texture
    events.push(mk(0, 'Site visit — Ipswich rail bridge', 'rohan', '10:30', '13:00',
      { feed: 'Work', location: 'Ipswich' }));
    events.push(mk(0, 'Swim lesson', 'kid', '16:15', '17:00', { feed: 'Family', location: 'Corinda pool' }));
    events.push(mk(0, 'Bins out — yellow lid', 'family', '19:30', '19:45',
      { source: 'local', notes: 'Recycling week.' }));
    events.push(mk(0, 'Pilates', 'partner', '18:30', '19:30', { feed: 'Partner' }));

    events.push(mk(1, 'Dentist — checkup', 'kid', '09:30', '10:15',
      { source: 'local', location: 'Sherwood Dental', notes: 'Bring the referral letter.' }));
    events.push(mk(1, 'Lunch with Sam', 'partner', '12:00', '13:00', { feed: 'Partner' }));
    events.push(mk(1, 'Soccer training', 'kid', '17:30', '18:30', { feed: 'Family', location: 'Oxley oval' }));
    events.push(mk(1, 'Design review — Bremer culvert', 'rohan', '14:00', '15:30', { feed: 'Work' }));

    events.push(mk(2, 'Book week — dress up day', 'kid', null, null, { feed: 'Family' }));
    events.push(mk(2, 'Client workshop', 'rohan', '09:00', '12:00', { feed: 'Work', location: 'Brisbane CBD' }));
    events.push(mk(2, 'Guitar lesson', 'kid', '16:00', '16:45', { feed: 'Family' }));
    /* Wednesday morning is the week's pile-up — four things at once, which is
       what the time grid has to survive: three lanes and a "+N" chip. */
    events.push(mk(2, 'Physio', 'partner', '09:30', '10:30', { feed: 'Partner' }));
    events.push(mk(2, 'Vet — dog vaccination', 'family', '10:00', '10:45',
      { source: 'local', location: 'Corinda vet' }));
    events.push(mk(2, 'Council call — culvert RFI', 'rohan', '10:15', '11:00', { feed: 'Work' }));

    events.push(mk(3, 'Date night', 'family', '18:30', '21:30',
      { source: 'local', countdown: true, location: 'Sherwood', notes: 'Nan is babysitting.' }));
    events.push(mk(3, 'Book club', 'partner', '19:00', '20:30', { feed: 'Partner' }));
    events.push(mk(4, 'School assembly', 'kid', '09:00', '10:00', { feed: 'Family' }));
    events.push(mk(4, 'Payday', 'family', null, null, { feed: 'Family' }));

    events.push(mk(5, 'Nippers', 'kid', '07:30', '10:00', { feed: 'Family', location: 'Redcliffe' }));
    events.push(mk(5, 'Grandma visits', 'family', null, null, { source: 'local' }));
    events.push(mk(6, 'Parkrun', 'rohan', '07:00', '08:00', { feed: 'Rohan' }));
    events.push(mk(6, 'Roast lunch at Nan\'s', 'family', '12:00', '15:00', { feed: 'Family' }));

    events.push(mk(9, 'Swim carnival', 'kid', '08:30', '14:00', { source: 'local', countdown: true }));
    events.push(mk(12, 'Camping — Noosa North Shore', 'family', null, null,
      { source: 'local', countdown: true, end_date: addDays(T, 14) }));
    events.push(mk(19, 'Kid\'s birthday party', 'kid', '10:00', '13:00',
      { source: 'local', countdown: true, location: 'Oxley park' }));
    events.push(mk(23, 'Term 3 ends', 'family', null, null, { feed: 'Family' }));

    /* Public holidays, off the kind:"holiday" feed — no person, all day, and
       drawn as chips rather than pills. The Ekka show holiday lands on the
       coming Wednesday (never today, so both surfaces show one). */
    var toWed = (3 - dowOf(T) + 7) % 7 || 7;
    function hol(off, title) {
      events.push(mk(off, title, null, null, null, { feed: 'Holidays' }));
    }
    hol(0, 'King’s Birthday');
    hol(toWed, 'Royal Queensland Show (Brisbane)');
    hol(28, 'Labour Day');

    var lists = [
      {
        id: 1, name: 'Groceries', kind: 'grocery', items: [
          { id: 11, text: 'Milk', done: false, created_at: T },
          { id: 12, text: 'Sourdough', done: false, created_at: T },
          { id: 13, text: 'Beef mince', done: false, created_at: T },
          { id: 14, text: 'Bananas', done: true, created_at: T },
          { id: 15, text: 'Weet-Bix', done: false, created_at: T },
          { id: 16, text: 'Sunscreen', done: false, created_at: T }
        ]
      },
      {
        id: 2, name: 'To-do', kind: 'todo', items: [
          { id: 21, text: 'Book car service', done: false, created_at: T },
          { id: 22, text: 'Pay rates notice', done: false, created_at: T },
          { id: 23, text: 'Fix the gate latch', done: true, created_at: T }
        ]
      },
      {
        id: 3, name: 'School', kind: 'custom', items: [
          { id: 31, text: 'Library books back Thursday', done: false, created_at: T },
          { id: 32, text: 'Book week costume', done: false, created_at: T }
        ]
      }
    ];

    /* Hand-entered recipes have source_url null and an empty meta; imported
       ones carry the hostname and the times the parser found. */
    function hand(id, name, notes, ing, meta) {
      return { id: id, name: name, notes: notes, ingredients: ing, source_url: null, meta: meta || {} };
    }
    function web(id, name, notes, ing, slug, meta) {
      return {
        id: id, name: name, notes: notes, ingredients: ing,
        source_url: 'https://www.recipetineats.com/' + slug + '/',
        meta: meta
      };
    }

    /* Every recipe carries a method (API.md meta.steps): the starters get the
       three brisk steps the backend's starter pack ships, the imported
       fixtures get the longer method a real page would have handed over. */
    var recipes = [
      hand(1, 'Spag bol', 'The weeknight workhorse. Simmer longer on weekends if you can.',
        ['500g beef mince', '1 brown onion, diced', '2 garlic cloves', '1 grated carrot',
          '700g passata', '2 tbsp tomato paste', 'Spaghetti', 'Parmesan to serve'],
        { servings: '4-5', prep_minutes: 10, cook_minutes: 30, steps: [
          'Brown the mince in a big pot, then soften the onion, garlic and carrot in with it.',
          'Stir in the tomato paste and passata and simmer 20 minutes or longer — longer is better.',
          'Boil the spaghetti, toss it through the sauce and finish with parmesan.'] }),
      hand(2, 'Butter chicken (mild)', 'Kid-mild — add chilli at the table for the grown-ups.',
        ['700g chicken thigh, diced', '3 tbsp butter chicken paste', '400ml cooking cream',
          '400g tin crushed tomatoes', 'Basmati rice', 'Naan or pappadums'],
        { servings: '4', prep_minutes: 10, cook_minutes: 25, steps: [
          'Fry the paste for a minute, then brown the chicken in it.',
          'Add the tomatoes and cream and simmer 20 minutes until it thickens.',
          'Serve over basmati with naan or pappadums.'] }),
      hand(3, 'Tacos', 'Build-your-own keeps everyone happy.',
        ['500g beef mince', '1 packet taco seasoning', 'Taco shells', 'Iceberg lettuce, shredded',
          '2 tomatoes, diced', 'Grated cheese', 'Sour cream', '1 avocado'],
        { servings: '4', prep_minutes: 15, cook_minutes: 15, steps: [
          'Brown the mince, add the seasoning and a splash of water, simmer until sticky.',
          'Warm the shells and put every topping in its own bowl.',
          'Let everyone build their own at the table.'] }),
      hand(4, 'Barra and salad', 'From the fish shop at Sherwood.',
        ['4 barramundi fillets', 'Salad mix', '1 lemon', 'Chat potatoes', 'Olive oil'],
        { servings: '4', prep_minutes: 10, cook_minutes: 15, steps: [
          'Boil the chat potatoes until a knife slides in.',
          'Pan-fry the barra skin-side down 4 minutes, flip for 2 more.',
          'Dress the salad with oil and lemon and plate it all up.'] }),
      hand(5, 'Sausages, mash and gravy', 'Steam some greens while the mash is going.',
        ['8 thick beef sausages', '1kg potatoes', '50g butter', 'Gravy powder', 'Frozen peas'],
        { servings: '4', prep_minutes: 10, cook_minutes: 30, steps: [
          'Boil the potatoes, then mash with plenty of butter.',
          'Brown the sausages slowly so they cook through without splitting.',
          'Make the gravy, steam the peas and serve.'] }),
      hand(6, 'Pumpkin soup', null,
        ['1kg pumpkin', '1L chicken stock', '1 brown onion', '100ml cream', 'Crusty bread'],
        { servings: '4', prep_minutes: 10, cook_minutes: 25, steps: [
          'Soften the onion, add the pumpkin and stock and simmer until the pumpkin collapses.',
          'Blend smooth, then stir the cream through off the heat.',
          'Serve with crusty bread.'] }),
      hand(7, 'Fried rice', 'Best with day-old rice. Clears out the vegetable drawer.',
        ['3 cups cooked rice (cold)', '2 rashers bacon, diced', '2 eggs', '1 cup frozen peas and corn',
          '2 spring onions', '2 tbsp soy sauce', '1 tsp sesame oil'],
        { servings: '4', prep_minutes: 10, cook_minutes: 15, steps: [
          'Scramble the eggs in a hot wok and set them aside.',
          'Fry the bacon, then the vegetables, then the cold rice — keep it moving.',
          'Return the egg, splash in soy and sesame and finish with spring onion.'] }),
      hand(8, 'Homemade pizza night', 'Friday tradition. Shop-bought bases are fine.',
        ['4 pizza bases', 'Passata', '2 cups mozzarella', 'Ham or salami', 'Mushrooms', 'Pineapple'],
        { servings: '4', prep_minutes: 20, cook_minutes: 15, steps: [
          'Heat the oven as hot as it goes with the trays inside.',
          'Sauce the bases thinly, cheese them, then let everyone top their own.',
          'Bake 10-12 minutes until the edges blister.'] }),
      hand(9, 'Roast chicken and veg', 'Sunday. Keep the carcass for stock.',
        ['1.6kg whole chicken', '1kg potatoes', '2 carrots', '1 pumpkin wedge', 'Butter', 'Rosemary'],
        { servings: '5', prep_minutes: 15, cook_minutes: 90, steps: [
          'Butter the chicken all over, season it hard and sit it in a hot oven (200°C).',
          'Add the chopped vegetables around it after 20 minutes and roast another hour.',
          'Rest the bird 10 minutes before carving — it matters more than the cooking.'] }),
      hand(10, 'Chicken stir-fry', 'Sauce is 2:1:1 soy, oyster sauce, honey.',
        ['600g chicken breast, sliced', '1 broccoli head', '1 carrot', '1 capsicum',
          '2 tbsp soy sauce', '1 tbsp oyster sauce', '1 tbsp honey', 'Rice or hokkien noodles'],
        { servings: '4', prep_minutes: 15, cook_minutes: 12, steps: [
          'Mix the sauce first — there is no time once the wok is going.',
          'Sear the chicken in batches, then lift it out and fry the vegetables hard.',
          'Everything back in, sauce over, toss for a minute and serve on rice or noodles.'] }),

      web(11, 'Crispy Slow Roasted Pork Belly',
        'Ridiculously crispy crackling every single time, with juicy tender flesh underneath.',
        ['1.5 kg / 3 lb pork belly, skin on', '2 tsp cooking salt', '1 tbsp olive oil',
          '1 tsp fennel seeds', '2 garlic cloves, minced', 'Black pepper'],
        'crispy-slow-roasted-pork-belly',
        { servings: '6', prep_minutes: 15, cook_minutes: 165, total_minutes: 180,
          image_cached: true, image_data: PHOTO.pork(), author: 'Nagi', steps: [
            'Dry the skin thoroughly with paper towel, then leave it uncovered in the fridge overnight if you can.',
            'Rub the flesh (not the skin) with oil, garlic, fennel and pepper.',
            'Sit the belly on a rack, skin up, and rub the skin with salt only.',
            'Slow roast at 160°C for 2 1/2 hours — the flesh goes meltingly tender.',
            'Crank the oven to 240°C for 20-30 minutes until the skin puffs and crackles right across.',
            'Rest 10 minutes, then cut with a serrated knife, crackling side down.'] }),
      web(12, 'Chicken Tikka Masala',
        'A restaurant-standard tikka masala you can make on a Tuesday. Marinate ahead if you can.',
        ['800g chicken thigh, diced', '1 cup plain yoghurt', '2 tbsp tikka masala paste',
          '400g tin crushed tomatoes', '1 brown onion, diced', '3 garlic cloves',
          '1 tbsp fresh ginger, grated', '150ml cream', 'Basmati rice, to serve', 'Coriander'],
        'chicken-tikka-masala',
        { servings: '4-5', prep_minutes: 20, cook_minutes: 40, total_minutes: 60,
          image_cached: true, image_data: PHOTO.tikka(), author: 'Nagi', steps: [
            'Marinate the chicken in the yoghurt and half the paste — 20 minutes, or overnight.',
            'Sear the chicken in a hot pan in batches until charred at the edges, then set aside.',
            'Soften the onion, garlic and ginger, then fry the rest of the paste until fragrant.',
            'Add the tomatoes and simmer 15 minutes until the sauce darkens.',
            'Return the chicken with the cream and simmer another 10 minutes.',
            'Finish with coriander and serve over basmati.'] }),
      web(13, 'One Pot Greek Chicken and Lemon Rice',
        'The rice cooks in the chicken juices. One pan, no fuss, big flavour.',
        ['6 chicken thigh cutlets, skin on', '1 1/2 cups long grain rice',
          '2 3/4 cups chicken stock', '1 lemon, juiced', '3 garlic cloves, minced',
          '2 tsp dried oregano', '1 tbsp olive oil', 'Salt and pepper'],
        'greek-chicken-lemon-rice',
        { servings: '5', prep_minutes: 10, cook_minutes: 45, total_minutes: 55,
          image_cached: true, image_data: PHOTO.greek(), author: 'Nagi', steps: [
            'Toss the chicken with oil, oregano, lemon, salt and pepper.',
            'Brown it skin-side down in an ovenproof pan, then lift it out.',
            'Fry the garlic and rice in the chicken fat for a minute.',
            'Pour in the stock, sit the chicken back on top skin-side up.',
            'Bake uncovered at 180°C for 35 minutes until the rice has drunk the stock.',
            'Rest 5 minutes with a lid on, then fluff the rice around the chicken.'] }),
      web(14, 'Beef and Guinness Pie',
        'Slow-cooked beef in a rich stout gravy under golden puff pastry. Weekend cooking.',
        ['1.2 kg chuck beef, cut into 3cm cubes', '2 tbsp plain flour', '440ml Guinness',
          '2 cups beef stock', '2 carrots, diced', '1 brown onion', '2 tbsp tomato paste',
          '3 sheets puff pastry', '1 egg, for brushing'],
        'beef-and-guinness-pie',
        { servings: '6', prep_minutes: 30, cook_minutes: 150, total_minutes: 180,
          image_cached: true, image_data: PHOTO.pie(), author: 'Nagi', steps: [
            'Toss the beef in the flour and brown it hard in batches — crowding the pot steams it.',
            'Soften the onion and carrot, stir in the tomato paste.',
            'Deglaze with the Guinness, scraping the pot, then add the stock and the beef.',
            'Cover and simmer very gently for 2 hours until the beef shreds under a fork.',
            'Cool the filling (hot filling melts pastry), then fill the pie dish.',
            'Lid with puff pastry, brush with egg, cut a steam vent.',
            'Bake at 200°C for 30 minutes until deep golden.'] })
    ];

    var mon = mondayOf(T);
    var plan = {};
    [[0, 12], [1, 3], [2, 2], [3, null], [4, 5], [5, 4], [6, 9]].forEach(function (pair, i) {
      var date = addDays(mon, i);
      plan[date] = {
        dinner: pair[1] ? { recipe_id: pair[1], recipe_name: recipeName(recipes, pair[1]), free_text: null }
          : { recipe_id: null, recipe_name: null, free_text: 'Leftovers' },
        lunch: i < 5 ? { recipe_id: null, recipe_name: null, free_text: 'School lunchbox' } : null,
        other: null
      };
    });

    var chores = [
      { id: 1, title: 'Make your bed', person_id: 'kid', days: 'MO,TU,WE,TH,FR,SA,SU', slot: 'morning', stars: 1 },
      { id: 2, title: 'Feed the dog', person_id: 'kid', days: 'MO,TU,WE,TH,FR,SA,SU', slot: 'morning', stars: 1 },
      { id: 3, title: 'Pack the school bag', person_id: 'kid', days: 'MO,TU,WE,TH,FR', slot: 'evening', stars: 1 },
      { id: 4, title: 'Tidy the toys', person_id: 'kid', days: 'MO,WE,FR,SU', slot: 'afternoon', stars: 2 },
      { id: 5, title: 'Bins out', person_id: 'rohan', days: 'MO', slot: 'evening', stars: 1 },
      { id: 6, title: 'Water the herbs', person_id: 'partner', days: 'TU,SA', slot: 'afternoon', stars: 1 },
      { id: 7, title: 'Reading — 15 minutes', person_id: 'kid', days: 'MO,TU,WE,TH,FR,SA,SU', slot: 'evening', stars: 1 },
      { id: 8, title: 'Unpack the dishwasher', person_id: 'partner', days: 'MO,TU,WE,TH,FR,SA,SU', slot: 'morning', stars: 1 }
    ];

    var imports = [
      {
        id: 1,
        received_at: addDays(T, 0) + ' 07:12',
        from_addr: 'newsletter@corindass.eq.edu.au',
        subject: 'Corinda State School — Term 3, Week 6 newsletter',
        body_excerpt: 'Book week is coming up. Prep students will parade in the hall on Wednesday morning. ' +
          'A reminder that the athletics carnival has moved to Friday 4 September, and library books are due back Thursday.',
        events: [
          { index: 0, title: 'Book week parade', date: addDays(T, 2), start_time: '09:00', end_time: '10:00', all_day: false, person_hint: 'kid', location: 'School hall', notes: null },
          { index: 1, title: 'Athletics carnival', date: addDays(T, 18), start_time: '08:30', end_time: '14:30', all_day: false, person_hint: 'kid', location: 'Oxley athletics track', notes: 'Hat and water bottle.' },
          { index: 2, title: 'Library books due', date: addDays(T, 3), start_time: null, end_time: null, all_day: true, person_hint: 'kid', location: null, notes: null }
        ]
      },
      {
        id: 2,
        received_at: addDays(T, -1) + ' 18:40',
        from_addr: 'admin@corindaswimclub.org.au',
        subject: 'Swim club — presentation night and last lesson',
        body_excerpt: 'Presentation night is on Friday 5 September at the clubhouse from 6 pm. ' +
          'Please note the final lesson for the term is the week before.',
        events: [
          { index: 0, title: 'Swim club presentation night', date: addDays(T, 19), start_time: '18:00', end_time: '20:00', all_day: false, person_hint: null, location: 'Corinda pool clubhouse', notes: null },
          { index: 1, title: 'Last swim lesson of term', date: addDays(T, 14), start_time: '16:15', end_time: '17:00', all_day: false, person_hint: 'kid', location: null, notes: null }
        ]
      }
    ];

    var tiles = [
      {
        entity: 'device_tracker.rohan', label: 'Rohan', type: 'presence', allow_action: false,
        state: 'home', attrs: { home: true }
      },
      /* Three Sensibos, which is what the house actually has — the tiles stay
         read-outs and the whole-house sheet carries the controls. */
      {
        entity: 'climate.living_sensibo', label: 'Living', type: 'climate', allow_action: true,
        state: 'cool', attrs: { current_temp: 24.5, setpoint: 23, hvac_mode: 'cool',
          fan_mode: 'medium', fan_modes: ['quiet', 'low', 'medium', 'high', 'auto'] }
      },
      {
        entity: 'climate.master_sensibo', label: 'Master bed', type: 'climate', allow_action: true,
        state: 'heat', attrs: { current_temp: 19.2, setpoint: 21, hvac_mode: 'heat',
          fan_mode: 'auto', fan_modes: ['low', 'medium', 'high', 'auto'] }
      },
      {
        entity: 'climate.study_sensibo', label: 'Study', type: 'climate', allow_action: true,
        state: 'off', attrs: { current_temp: 22.8, setpoint: 24, hvac_mode: 'off',
          fan_mode: 'low', fan_modes: ['low', 'medium', 'high', 'auto'] }
      },
      {
        entity: 'cover.bedroom_curtains', label: 'Curtains', type: 'cover', allow_action: true,
        state: 'open', attrs: {}
      },
      {
        entity: 'switch.porch_light', label: 'Porch light', type: 'switch', allow_action: true,
        state: 'off', attrs: {}
      },
      {
        entity: 'media_player.living_room_tv', label: 'TV', type: 'tv', allow_action: true,
        state: 'on', attrs: {
          on: true, source: 'Netflix', muted: false, can_turn_on: true,
          apps_remembered: false, source_list: [
          'Netflix', 'Disney+', 'Prime Video', 'Stan.', 'Apple Music', 'YouTube',
          'ABC iview', 'SBS on Demand', '7plus', '9Now', 'Kayo', 'Live TV',
          'HDMI 2', 'HDMI 3', 'PS5 Game Console', 'Web Browser'
          ]
        }
      },
      {
        entity: 'media_player.living_sonos', label: 'Lounge', type: 'media', allow_action: true,
        state: 'playing',
        attrs: {
          title: 'Gold Chains', artist: 'Angus & Julia Stone', volume: 0.34, playing: true,
          source_list: FAVOURITES.slice(), source: 'Kitchen Disco', entity_picture: null,
          group_members: []
        }
      },
      /* A second speaker so the demo shows the grouped Sonos tile, not the
         single-speaker one — most real households have more than one. */
      {
        entity: 'media_player.roam', label: 'Kitchen', type: 'media', allow_action: true,
        state: 'paused',
        attrs: {
          title: null, artist: null, volume: 0.6, playing: false,
          source_list: FAVOURITES.slice(), source: null, entity_picture: null,
          group_members: []
        }
      },
      {
        entity: 'fan.bedroom_dyson', label: 'Dyson', type: 'fan', allow_action: true,
        state: 'on', attrs: { on: true, percentage: 40, oscillating: true, preset_mode: 'auto' }
      },
      { entity: 'binary_sensor.bin_a', label: 'Corinda', type: 'bin_day', state: 'off',
        attrs: { due: false, bins: ['Red', 'Yellow'], day: 'Tuesday', approx_time: '6am' } },
      { entity: 'binary_sensor.bin_b', label: 'Graceville', type: 'bin_day', state: 'off',
        attrs: { due: false, bins: ['Red', 'Green'], day: 'Thursday', approx_time: null } },
      /* Sungrow SH + SBR: a sunny Brisbane afternoon — the roof carrying the
         house, topping the battery up and still selling nearly 3 kW back.
         attrs follow API.md: watts, battery_w +ve = charging, grid_w +ve =
         exporting. mockSolarDrift() nudges these on every poll. */
      {
        entity: 'solar', label: 'Solar', type: 'solar', allow_action: false,
        state: 'ok',
        attrs: { pv_w: 5200, load_w: 1100, grid_w: 2900, battery_w: 1200, battery_pct: 84 }
      },
      {
        entity: 'sensor.outside_temp', label: 'Outside', type: 'sensor', allow_action: false,
        state: '26.3', attrs: { value: 26.3, unit: '°C' }
      },
      /* Eight DVR channels, matching a real Swann box — the camera wall opens
         every one of them live at once, so the demo has to exercise that
         layout rather than a comfortable four. Garage is deliberately
         unavailable: a channel dropping out is the normal failure on this
         kind of box, and the wall has to say "no signal" rather than show a
         hole. */
      {
        entity: 'camera.front_yard', label: 'Front yard', type: 'camera_snapshot', allow_action: false,
        state: 'idle', attrs: { snapshot_url: CAM_SCENE.front() }
      },
      {
        entity: 'camera.driveway', label: 'Driveway', type: 'camera_snapshot', allow_action: false,
        state: 'idle', attrs: { snapshot_url: CAM_SCENE.drive() }
      },
      {
        entity: 'camera.back_deck', label: 'Back deck', type: 'camera_snapshot', allow_action: false,
        state: 'idle', attrs: { snapshot_url: CAM_SCENE.deck() }
      },
      {
        entity: 'camera.garage', label: 'Garage', type: 'camera_snapshot', allow_action: false,
        state: 'unavailable', attrs: { snapshot_url: CAM_SCENE.garage() }
      },
      {
        entity: 'camera.side_gate', label: 'Side gate', type: 'camera_snapshot', allow_action: false,
        state: 'idle', attrs: { snapshot_url: CAM_SCENE.front() }
      },
      {
        entity: 'camera.carport', label: 'Carport', type: 'camera_snapshot', allow_action: false,
        state: 'idle', attrs: { snapshot_url: CAM_SCENE.drive() }
      },
      {
        entity: 'camera.back_fence', label: 'Back fence', type: 'camera_snapshot', allow_action: false,
        state: 'idle', attrs: { snapshot_url: CAM_SCENE.deck() }
      },
      {
        entity: 'camera.shed', label: 'Shed', type: 'camera_snapshot', allow_action: false,
        state: 'idle', attrs: { snapshot_url: CAM_SCENE.garage() }
      }
    ];

    var wxCodes = [1, 2, 80, 61, 3, 0, 1];
    var sunrises = ['06:12', '06:11', '06:10', '06:09', '06:08', '06:08', '06:07'];
    var sunsets = ['17:28', '17:29', '17:29', '17:30', '17:31', '17:31', '17:32'];
    var daily = [];
    for (var i = 0; i < 7; i++) {
      daily.push({
        date: addDays(T, i),
        min: [14, 15, 16, 14, 13, 12, 14][i],
        max: [26, 27, 24, 22, 25, 27, 28][i],
        rain_prob: [10, 20, 70, 80, 15, 5, 5][i],
        uv: [7, 8, 5, 4, 7, 8, 9][i],
        code: wxCodes[i],
        description: null,
        sunrise: sunrises[i],
        sunset: sunsets[i],
        rain_mm: [0, 0.4, 8.2, 11.5, 0, 0, 0][i],
        wind_max: [18, 22, 31, 28, 16, 14, 19][i]
      });
    }

    /* Two days of hourly so the demo exercises the weather detail sheet —
       a gentle overnight dip and an afternoon peak, with rain chance rising
       through day two to match its 70% daily figure. */
    var hourly = [];
    for (var hd = 0; hd < 2; hd++) {
      for (var hh = 0; hh < 24; hh++) {
        var swing = Math.sin((hh - 9) / 24 * Math.PI * 2);
        hourly.push({
          date: addDays(T, hd),
          time: (hh < 10 ? '0' : '') + hh + ':00',
          temp: Math.round((daily[hd].min + daily[hd].max) / 2 + swing * 6),
          rain_prob: Math.max(0, Math.min(100,
            Math.round(daily[hd].rain_prob * (0.5 + hh / 24)))),
          code: wxCodes[hd],
          description: null
        });
      }
    }

    M = {
      today: T, events: events, lists: lists, recipes: recipes, plan: plan,
      chores: chores, done: {}, redeemed: { kid: 6, rohan: 0, partner: 0, family: 0 },
      imports: imports, tiles: tiles,
      weather: {
        available: true, updated_at: T + 'T07:00:00+10:00',
        hourly: hourly,
        current: { temp: 25.8, code: 1, description: 'Mostly clear',
                   feels_like: 27.1, humidity: 58, wind: 19 },
        sun: { sunrise: sunrises[0], sunset: sunsets[0] },
        daily: daily
      },
      nextId: nextId, nextItemId: 500, nextRecipeId: 20, nextListId: 10, trackIx: 0,
      assistIx: 0
    };

    // a plausible amount of the week already ticked off
    M.done[key(1, addDays(T, -1))] = true;
    M.done[key(2, addDays(T, -1))] = true;
    M.done[key(1, addDays(T, -2))] = true;
    M.done[key(2, T)] = true;
  }

  function key(choreId, date) { return choreId + '|' + date; }

  function recipeName(recipes, id) {
    for (var i = 0; i < recipes.length; i++) if (recipes[i].id === id) return recipes[i].name;
    return null;
  }

  /* --------------------------------------------------------- demo cameras -- */
  /* Four channels off a Swann DVR, which is what the house will actually have
     once it is tied in: two daylight views, one after dark, one in the garage.
     Drawn as data URIs so ?mock=1 never reaches outside for an image, and
     each scene is deliberately different so the cycling thumbnail and the
     camera wall are obviously showing four different places. */

  function camFrame(o) {
    var s =
      '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300">' +
      '<rect width="480" height="300" fill="' + o.ground + '"/>' + o.scene +
      /* the DVR's own burn-in: channel on the left, clock on the right */
      '<rect y="0" width="480" height="26" fill="#000" opacity="0.42"/>' +
      '<text x="12" y="18" font-family="monospace" font-size="14" fill="#D8DEE6">' + o.ch + '</text>' +
      '<text x="468" y="18" text-anchor="end" font-family="monospace" font-size="14" ' +
      'fill="#D8DEE6">' + o.clock + '</text>' +
      (o.night ? '<rect width="480" height="300" fill="#0B1830" opacity="0.42"/>' : '') +
      '</svg>';
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(s);
  }

  var CAM_SCENE = {
    /* CH1 — front yard: fence, path to the letterbox, a jacaranda */
    front: function () {
      return camFrame({
        ch: 'CH1 FRONT YARD', clock: '15:42:07', ground: '#3E5A3A',
        scene:
          '<rect width="480" height="128" fill="#8FB0C9"/>' +
          '<rect y="128" width="480" height="172" fill="#4A6B44"/>' +
          '<path d="M196 300l24-172h40l60 172z" fill="#9A9182"/>' +
          '<g fill="#6E7A5E"><rect x="0" y="120" width="480" height="7"/></g>' +
          '<g fill="#B9AE96">' +
          '<rect x="24" y="112" width="9" height="46"/><rect x="52" y="112" width="9" height="46"/>' +
          '<rect x="80" y="112" width="9" height="46"/><rect x="108" y="112" width="9" height="46"/>' +
          '<rect x="136" y="112" width="9" height="46"/><rect x="18" y="122" width="132" height="7"/></g>' +
          '<rect x="236" y="150" width="12" height="52" fill="#5A5348"/>' +
          '<rect x="222" y="132" width="40" height="24" rx="4" fill="#C4553A"/>' +
          '<circle cx="392" cy="86" r="52" fill="#4C6B8C"/><circle cx="352" cy="104" r="34" fill="#42607F"/>' +
          '<rect x="382" y="132" width="14" height="60" fill="#4A4038"/>'
      });
    },
    /* CH2 — driveway: slab, roller door, the car nose-in, two bins */
    drive: function () {
      return camFrame({
        ch: 'CH2 DRIVEWAY', clock: '15:42:07', ground: '#8A8A86',
        scene:
          '<rect width="480" height="112" fill="#9EB6C6"/>' +
          '<rect y="112" width="480" height="188" fill="#8E8E8A"/>' +
          '<path d="M120 300L188 112h104l68 188z" fill="#A5A5A0"/>' +
          '<rect x="150" y="34" width="200" height="86" fill="#B6AE9C"/>' +
          '<rect x="164" y="52" width="172" height="66" fill="#8D8878"/>' +
          '<g stroke="#7C7767" stroke-width="3"><path d="M164 66h172M164 82h172M164 98h172"/></g>' +
          '<rect x="186" y="176" width="120" height="52" rx="12" fill="#33475E"/>' +
          '<rect x="204" y="152" width="84" height="34" rx="10" fill="#3E556F"/>' +
          '<rect x="212" y="158" width="68" height="22" rx="6" fill="#8FA6B8"/>' +
          '<circle cx="206" cy="230" r="14" fill="#20262C"/><circle cx="288" cy="230" r="14" fill="#20262C"/>' +
          '<rect x="396" y="176" width="44" height="62" rx="5" fill="#3E6B45"/>' +
          '<rect x="392" y="168" width="52" height="12" rx="4" fill="#2F5335"/>' +
          '<rect x="344" y="186" width="42" height="52" rx="5" fill="#7A4A2E"/>' +
          '<rect x="340" y="178" width="50" height="12" rx="4" fill="#603A24"/>'
      });
    },
    /* CH3 — back deck, after dark: boards, railing, two chairs, one lamp */
    deck: function () {
      return camFrame({
        ch: 'CH3 BACK DECK', clock: '21:07:33', ground: '#1B2430', night: true,
        scene:
          '<rect width="480" height="120" fill="#16233A"/>' +
          '<circle cx="404" cy="58" r="17" fill="#C9D6E8" opacity="0.8"/>' +
          '<rect y="120" width="480" height="180" fill="#5A4A38"/>' +
          '<g stroke="#42362A" stroke-width="4">' +
          '<path d="M0 150h480M0 182h480M0 214h480M0 246h480M0 278h480"/></g>' +
          '<g fill="#6B5A44"><rect x="30" y="96" width="10" height="56"/>' +
          '<rect x="150" y="96" width="10" height="56"/><rect x="270" y="96" width="10" height="56"/>' +
          '<rect x="390" y="96" width="10" height="56"/><rect x="0" y="104" width="480" height="9"/></g>' +
          '<rect x="70" y="164" width="76" height="60" rx="8" fill="#3C3A46"/>' +
          '<rect x="70" y="150" width="76" height="24" rx="8" fill="#494654"/>' +
          '<rect x="190" y="172" width="88" height="18" rx="6" fill="#4A4536"/>' +
          '<rect x="222" y="188" width="10" height="42" fill="#3E3A2E"/>' +
          '<circle cx="336" cy="164" r="26" fill="#E8B95C" opacity="0.55"/>' +
          '<rect x="328" y="158" width="16" height="22" rx="4" fill="#F2D28A"/>'
      });
    },
    /* CH4 — inside the garage: shelving, a bike, the car's back end */
    garage: function () {
      return camFrame({
        ch: 'CH4 GARAGE', clock: '15:42:07', ground: '#2A2C30',
        scene:
          '<rect width="480" height="300" fill="#33363C"/>' +
          '<rect y="196" width="480" height="104" fill="#43464C"/>' +
          '<g fill="#5A5044"><rect x="18" y="72" width="140" height="10"/>' +
          '<rect x="18" y="126" width="140" height="10"/><rect x="18" y="180" width="140" height="10"/>' +
          '<rect x="18" y="72" width="9" height="118"/><rect x="149" y="72" width="9" height="118"/></g>' +
          '<g fill="#7E6A4C"><rect x="30" y="46" width="30" height="26"/><rect x="68" y="52" width="24" height="20"/>' +
          '<rect x="100" y="42" width="34" height="30"/><rect x="34" y="100" width="40" height="26"/>' +
          '<rect x="86" y="104" width="28" height="22"/></g>' +
          '<circle cx="212" cy="212" r="30" fill="none" stroke="#6C7078" stroke-width="5"/>' +
          '<circle cx="286" cy="212" r="30" fill="none" stroke="#6C7078" stroke-width="5"/>' +
          '<path d="M212 212l32-56h26M244 156l42 56" stroke="#8A6A3C" stroke-width="6" fill="none"/>' +
          '<rect x="336" y="126" width="132" height="86" rx="10" fill="#4B3A3A"/>' +
          '<rect x="348" y="140" width="108" height="34" rx="6" fill="#6E5A5A"/>' +
          '<rect x="342" y="192" width="30" height="12" rx="4" fill="#C24A3A"/>' +
          '<rect x="432" y="192" width="30" height="12" rx="4" fill="#C24A3A"/>'
      });
    }
  };

  function mockChoresFor(date) {
    var code = DOW_CODE[dowOf(date)];
    var weekStart = mondayOf(date);
    return people().map(function (p) {
      var mine = M.chores.filter(function (c) {
        return c.person_id === p.id && c.days.split(',').indexOf(code) !== -1;
      }).sort(function (a, b) {
        var order = { morning: 0, afternoon: 1, evening: 2 };
        return order[a.slot] - order[b.slot];
      });
      var earned = 0;
      M.chores.filter(function (c) { return c.person_id === p.id; }).forEach(function (c) {
        for (var i = 0; i < 7; i++) {
          if (M.done[key(c.id, addDays(weekStart, i))]) earned += c.stars || 1;
        }
      });
      return {
        id: p.id, name: p.name, colour: p.colour, stars_week: earned,
        chores: mine.map(function (c) {
          return { id: c.id, title: c.title, slot: c.slot, stars: c.stars, done: !!M.done[key(c.id, date)] };
        })
      };
    });
  }

  /* The demo inverter. Daytime is a sunny Brisbane afternoon that wanders a
     little on every 15 s poll so the overlay's arms breathe; at night — which
     the demo reaches through its own theme toggle — the roof is dark, the
     battery is running the house and a couple of hundred watts trickle in off
     the mains, so the flow diagram reverses in front of you.

     Grid is never invented: it is whatever the balance leaves over, so the
     four numbers always agree (pv - load - battery = grid, +ve = exporting). */
  function mockSolarDrift() {
    var t = M.tiles.filter(function (x) { return x.type === 'solar'; })[0];
    if (!t || M.solarFrozen) return;      // frozen: tests pin a state to look at
    if (!M.solarPct) M.solarPct = { day: 84, night: 62 };
    var night = document.documentElement.getAttribute('data-theme') === 'night';
    var jit = function (span) { return (Math.random() * 2 - 1) * span; };
    var clamp = function (v, lo, hi) { return Math.max(lo, Math.min(hi, v)); };
    var r10 = function (v) { return Math.round(v / 10) * 10; };
    var pv, load, bat;

    if (night) {
      pv = 0;
      load = clamp(1100 + jit(250), 350, 2400);
      /* never let the battery out-run the house: at night the demo should
         be pulling a little off the mains, not exporting in the dark */
      bat = -clamp(900 + jit(200), 200, Math.max(200, load - 150));
      M.solarPct.night = clamp(M.solarPct.night - 0.09, 18, 100);
      t.attrs.battery_pct = Math.round(M.solarPct.night * 10) / 10;
    } else {
      pv = clamp(5200 + jit(300), 0, 9000);
      load = clamp(1100 + jit(250), 350, 3000);
      bat = clamp(1200 + jit(200), 0, Math.max(0, pv - load));   // charging
      M.solarPct.day = clamp(M.solarPct.day + 0.08, 0, 97);
      t.attrs.battery_pct = Math.round(M.solarPct.day * 10) / 10;
    }
    t.attrs.pv_w = r10(pv);
    t.attrs.load_w = r10(load);
    t.attrs.battery_w = r10(bat);
    t.attrs.grid_w = r10(pv - load - bat);
    t.state = 'ok';
  }

  /* What the demo microphone "hears" — one line per tap, in order, so a demo
     run shows the two interesting answers before it shows the polite one. */
  var MOCK_HEARD = [
    "What's on today?",
    'Turn on the porch light',
    'Is it going to rain tomorrow?'
  ];

  /* One answer function for both the typed and the spoken path, because the
     backend has one too. */
  function mockAssistAnswer(said) {
    var q = said.toLowerCase();

    if (/porch|light/.test(q)) {
      var on = !/\b(off|out)\b/.test(q);
      var tile = null;
      for (var i = 0; i < M.tiles.length; i++) {
        if (M.tiles[i].entity === 'switch.porch_light') tile = M.tiles[i];
      }
      if (tile) {
        tile.state = on ? 'on' : 'off';
        loadHa().then(renderSoon);
      }
      return on ? 'Porch light on.' : 'Porch light off.';
    }

    if (/today|on today|what's on|whats on|agenda|calendar/.test(q)) {
      var evs = (D.byDate[state.today] || []).filter(function (e) {
        return !isHoliday(e);
      });
      if (!evs.length) return 'Nothing on the calendar today.';
      var next = null, n = nowMins();
      for (var j = 0; j < evs.length; j++) {
        if (!evs[j].all_day && mins(evs[j].start) > n) { next = evs[j]; break; }
      }
      return evs.length + (evs.length === 1 ? ' thing' : ' things') + ' on today' +
        (next ? '. Next up is ' + next.title + ' at ' + fmtTime(next.start) + '.' : '.');
    }

    if (/rain|weather|hot|cold|temp/.test(q)) {
      var d1 = (M.weather && M.weather.daily && M.weather.daily[1]) || null;
      return d1
        ? 'Tomorrow looks like ' + Math.round(d1.min) + ' to ' + Math.round(d1.max) +
          ' degrees, ' + (d1.rain_prob || 0) + ' per cent chance of rain.'
        : 'I do not have the forecast just now.';
    }

    return 'I heard you, but that one is not wired up in the demo. Try ' +
      '“what’s on today” or “turn on the porch light”.';
  }

  function mockTileKey(t) {
    if (t.type === 'climate' || t.type === 'camera_snapshot' || t.type === 'media') return 'group:' + t.type;
    if (t.type === 'solar') return 'solar:' + (t.label || 'Solar');
    return t.entity || ('tile:' + (t.label || ''));
  }

  function mockRequest(method, url, body) {
    // fetching and parsing a real recipe page takes a beat — mimic it, so the
    // "Importing…" state is actually exercised in the demo.
    var delay = url.indexOf('/api/recipes/import') === 0 ? 800 : 45;
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        try { resolve(mockRoute(method, url, body)); }
        catch (err) { reject(err); }
      }, delay);
    });
  }

  function mockRoute(method, url, body) {
    var parts = url.split('?');
    var path = parts[0].replace(/\/+$/, '');
    var q = new URLSearchParams(parts[1] || '');
    var seg = path.split('/').filter(Boolean);      // ['api', ...]

    if (!M && path !== '/api/status') mockInit();

    /* ---- status ---- */
    if (path === '/api/status') {
      var stamp = new Date().toISOString().slice(0, 19) + 'Z';
      var res = {
        version: '0.1.0-demo',
        now_utc: stamp,
        today_local: todayStr(),
        jobs: {
          ics: { at: stamp, ok: true, detail: '4 feeds, 214 events' },
          imap: { at: stamp, ok: true, detail: '2 pending' },
          weather: { at: stamp, ok: true, detail: 'open-meteo' },
          ha: { at: stamp, ok: true, detail: '7 entities' }
        },
        feeds: {
          Rohan: { at: stamp, ok: true, detail: '38 events' },
          Work: { at: new Date(Date.now() - 5400000).toISOString().slice(0, 19) + 'Z', ok: true, detail: 'subscribed feed, lags' },
          Partner: { at: stamp, ok: true, detail: '21 events' },
          Family: { at: stamp, ok: true, detail: '96 events' },
          Holidays: { at: stamp, ok: true, detail: '31 events' }
        },
        config: {
          people: [
            { id: 'rohan', name: 'Rohan', colour: '#3D5A80' },
            { id: 'partner', name: 'Mel', colour: '#7C5CBF' },
            { id: 'kid', name: 'Ivy', colour: '#E8A13D' },
            { id: 'family', name: 'Family', colour: '#4F7B58' }
          ],
          screen: { sleep: '21:00', wake: '05:45' },
          /* the holiday feed is what makes the chips a distinct kind */
          feeds: [
            { name: 'Rohan', person: 'rohan', kind: 'calendar' },
            { name: 'Work', person: 'rohan', kind: 'calendar' },
            { name: 'Partner', person: 'partner', kind: 'calendar' },
            { name: 'Family', person: 'family', kind: 'calendar' },
            { name: 'Holidays', person: null, kind: 'holiday' }
          ],
          ha_tiles: [],
          santa_kids: ['Ivy', 'Sam']
        }
      };
      if (!M) { D.status = res; mockInit(); }
      return res;
    }

    /* ---- agenda + events ---- */
    if (path === '/api/agenda') {
      var from = q.get('from'), to = q.get('to');
      var evs = M.events.filter(function (e) {
        return (e.end_date || e.date) >= from && e.date <= to;
      }).slice().sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return evCmp(a, b);
      });
      return { from: from, to: to, events: evs, last_sync: new Date().toISOString() };
    }

    if (path === '/api/events' && method === 'POST') {
      var ne = {
        id: M.nextId++, source: 'local', title: body.title, person_id: body.person_id || null,
        location: body.location || null, all_day: !!body.all_day, date: body.date,
        end_date: body.end_date || body.date, start: body.all_day ? null : (body.start || '09:00'),
        end: body.all_day ? null : (body.end || null), start_utc: null, end_utc: null,
        editable: true, notes: body.notes || null, countdown: !!body.countdown
      };
      if (!ne.all_day && !ne.end) {
        var h = mins(ne.start) + 60;
        ne.end = pad2(Math.floor(h / 60) % 24) + ':' + pad2(h % 60);
      }
      M.events.push(ne);
      return ne;
    }

    if (seg[1] === 'events' && seg[2]) {
      var idx = -1;
      for (var i = 0; i < M.events.length; i++) if (String(M.events[i].id) === seg[2]) idx = i;
      if (idx < 0 || M.events[idx].source !== 'local') { var e404 = new Error('Not found'); e404.status = 404; throw e404; }
      if (method === 'DELETE') { M.events.splice(idx, 1); return { ok: true }; }
      if (method === 'PATCH') {
        var t = M.events[idx];
        Object.keys(body).forEach(function (k) { t[k] = body[k]; });
        if (t.all_day) { t.start = null; t.end = null; }
        t.end_date = t.end_date || t.date;
        return t;
      }
    }

    /* ---- chores + stars ---- */
    if (path === '/api/chores/today') {
      var date = q.get('date') || todayStr();
      return { date: date, weekday: DOW_CODE[dowOf(date)], people: mockChoresFor(date) };
    }

    if (path === '/api/chores' && method === 'GET') return { chores: M.chores };

    if (path === '/api/pin/check') return { ok: true };
    if (path === '/api/chores/bulk') {
      var brows = String(body.text || '').split('\n').map(function (l, i) {
        var p = l.split('|').map(function (x) { return x.trim(); });
        if (!l.trim()) return null;
        if (p.length < 3) return { line: i + 1, ok: false, text: l, error: 'Needs at least: Title | Who | Days' };
        return { line: i + 1, ok: true, chore: { title: p[0], person_id: (M.people || [{}])[0].id || 'kid',
          days: p[2], slot: p[3] || 'evening', repeat: p[4] || 'weekly', stars: Number(p[5]) || 0 } };
      }).filter(Boolean);
      var bad = brows.filter(function (r) { return !r.ok; }).length;
      if (!body.dry_run) brows.forEach(function (r, i) {
        if (r.ok) M.chores.push(Object.assign({ id: 900 + i }, r.chore));
      });
      return { rows: brows, created: body.dry_run ? 0 : brows.length - bad, errors: bad };
    }
    if (path === '/api/chores' && method === 'POST') {
      var nc = {
        id: Math.max.apply(null, M.chores.map(function (c) { return c.id; })) + 1,
        title: body.title, person_id: body.person_id, days: body.days,
        slot: body.slot, stars: body.stars || 1
      };
      M.chores.push(nc);
      return nc;
    }

    if (seg[1] === 'chores' && seg[2] && seg[3] === 'toggle') {
      var cid = Number(seg[2]), cdate = q.get('date') || todayStr();
      var k = key(cid, cdate);
      M.done[k] = !M.done[k];
      if (!M.done[k]) delete M.done[k];
      return { id: cid, date: cdate, done: !!M.done[k] };
    }

    if (seg[1] === 'chores' && seg[2] && method === 'PATCH') {
      var mc = M.chores.filter(function (c) { return String(c.id) === seg[2]; })[0];
      if (!mc) { var e405 = new Error('Chore not found'); e405.status = 404; throw e405; }
      ['title', 'person_id', 'days', 'slot', 'stars'].forEach(function (f) {
        if (body[f] !== undefined) mc[f] = body[f];
      });
      return mc;
    }

    if (seg[1] === 'chores' && seg[2] && method === 'DELETE') {
      M.chores = M.chores.filter(function (c) { return String(c.id) !== seg[2]; });
      return { ok: true };
    }

    if (path === '/api/stars') {
      return {
        people: people().map(function (p) {
          var earnedTotal = 0;
          Object.keys(M.done).forEach(function (kk) {
            var cid = Number(kk.split('|')[0]);
            var c = M.chores.filter(function (x) { return x.id === cid; })[0];
            if (c && c.person_id === p.id) earnedTotal += c.stars || 1;
          });
          var wk = mockChoresFor(todayStr()).filter(function (x) { return x.id === p.id; })[0];
          var red = M.redeemed[p.id] || 0;
          return {
            id: p.id, earned_week: (wk && wk.stars_week) || 0, earned_total: earnedTotal + 24,
            redeemed_total: red, balance: earnedTotal + 24 - red
          };
        })
      };
    }

    if (path === '/api/stars/redeem') {
      M.redeemed[body.person_id] = (M.redeemed[body.person_id] || 0) + body.stars;
      var st = mockRoute('GET', '/api/stars');
      var row = st.people.filter(function (p) { return p.id === body.person_id; })[0];
      return { ok: true, balance: row ? row.balance : 0 };
    }

    /* ---- lists ---- */
    if (path === '/api/lists' && method === 'GET') return { lists: M.lists };

    if (path === '/api/lists' && method === 'POST') {
      var nl = { id: M.nextListId++, name: body.name, kind: body.kind || 'custom', items: [] };
      M.lists.push(nl);
      return nl;
    }

    if (seg[1] === 'lists' && seg[2] && seg[3] === 'items' && method === 'POST') {
      var lst = M.lists.filter(function (l) { return String(l.id) === seg[2]; })[0];
      var it = { id: M.nextItemId++, text: body.text, done: 0, created_at: new Date().toISOString() };
      if (lst) lst.items.push(it);
      return it;
    }

    if (seg[1] === 'lists' && seg[2] && method === 'DELETE') {
      M.lists = M.lists.filter(function (l) { return String(l.id) !== seg[2]; });
      return { ok: true };
    }

    if (seg[1] === 'items' && seg[2]) {
      var found = null, owner = null;
      M.lists.forEach(function (l) {
        l.items.forEach(function (x) { if (String(x.id) === seg[2]) { found = x; owner = l; } });
      });
      if (!found) { var e = new Error('Not found'); e.status = 404; throw e; }
      if (method === 'DELETE') {
        owner.items = owner.items.filter(function (x) { return x !== found; });
        return { ok: true };
      }
      if (body.done !== undefined) found.done = body.done ? 1 : 0;
      if (body.text !== undefined) found.text = body.text;
      return found;
    }

    /* ---- recipes + meal plan ---- */
    if (path === '/api/recipes' && method === 'GET') return { recipes: M.recipes };

    if (path === '/api/recipes' && method === 'POST') {
      var nr = {
        id: M.nextRecipeId++, name: body.name, notes: body.notes || null,
        ingredients: body.ingredients || [], source_url: null, meta: {}
      };
      M.recipes.push(nr);
      return nr;
    }

    /* The importer: same shape and same 422 wording style as recipes.py. */
    if (path === '/api/recipes/import' && method === 'POST') {
      var iurl = String((body && body.url) || '').trim();
      if (!/^https?:\/\//i.test(iurl)) {
        var eu = new Error("That doesn't look like a web address");
        eu.status = 422;
        throw eu;
      }
      if (/nolink|example\.com/i.test(iurl)) {
        var enf = new Error('No recipe found on that page — it may be an index or a video page');
        enf.status = 422;
        throw enf;
      }
      var slug = (iurl.split('?')[0].replace(/\/+$/, '').split('/').pop() || 'imported-recipe');
      var title = slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, function (ch) { return ch.toUpperCase(); });
      var mr = {
        id: M.nextRecipeId++,
        name: title,
        notes: 'Imported from the web — ingredients, times and the method, credited to the site.',
        ingredients: [
          '1 kg chicken thigh fillets', '2 tbsp olive oil', '1 brown onion, finely diced',
          '3 garlic cloves, minced', '400g tin crushed tomatoes', '1 cup chicken stock',
          '1 tsp smoked paprika', '1/2 cup thickened cream', 'Salt and pepper', 'Parsley, to serve'
        ],
        source_url: iurl,
        meta: {
          servings: '4-5', prep_minutes: 15, cook_minutes: 30, total_minutes: 45,
          /* the backend caches the page's photo on import, so the demo does too */
          image_cached: true, image_data: PHOTO.tikka(), author: 'Nagi',
          /* and the page's own method comes across with it */
          steps: [
            'Season the chicken and brown it in a hot pan in two batches; set it aside.',
            'Soften the onion in the same pan, then add the garlic and paprika.',
            'Stir in the tomatoes and stock, scraping the base of the pan.',
            'Return the chicken and simmer 20 minutes until the sauce reduces.',
            'Stir the cream through and season to taste.',
            'Scatter with parsley and serve with rice or crusty bread.'
          ]
        }
      };
      M.recipes.push(mr);
      return mr;
    }

    /* Mirrors the backend: only name/notes/ingredients move, so an imported
       recipe keeps its source_url and meta through an edit. */
    if (seg[1] === 'recipes' && seg[2] && method === 'PATCH') {
      var mr2 = M.recipes.filter(function (r) { return String(r.id) === seg[2]; })[0];
      if (!mr2) { var e406 = new Error('Recipe not found'); e406.status = 404; throw e406; }
      if (body.name !== undefined) mr2.name = String(body.name).trim() || mr2.name;
      if (body.notes !== undefined) mr2.notes = body.notes;
      if (body.ingredients !== undefined) {
        mr2.ingredients = (body.ingredients || []).map(function (x) { return String(x).trim(); })
          .filter(function (x) { return x; });
      }
      // planned meals carry a denormalised name, exactly as the backend does
      Object.keys(M.plan).forEach(function (dt) {
        ['dinner', 'lunch', 'other'].forEach(function (sl) {
          var row = M.plan[dt][sl];
          if (row && row.recipe_id === mr2.id) row.recipe_name = mr2.name;
        });
      });
      return mr2;
    }

    if (seg[1] === 'recipes' && seg[2] && method === 'DELETE') {
      M.recipes = M.recipes.filter(function (r) { return String(r.id) !== seg[2]; });
      return { ok: true };
    }

    if (path === '/api/mealplan' && method === 'GET') {
      var ws = mondayOf(q.get('week') || todayStr());
      var days = [];
      for (var j = 0; j < 7; j++) {
        var dd = addDays(ws, j);
        var row = M.plan[dd] || {};
        days.push({ date: dd, dinner: row.dinner || null, lunch: row.lunch || null, other: row.other || null });
      }
      return { week_start: ws, days: days };
    }

    if (path === '/api/mealplan' && method === 'PUT') {
      var row2 = M.plan[body.date] || (M.plan[body.date] = { dinner: null, lunch: null, other: null });
      if (body.recipe_id == null && !body.free_text) row2[body.slot] = null;
      else row2[body.slot] = {
        recipe_id: body.recipe_id || null,
        recipe_name: body.recipe_id ? recipeName(M.recipes, body.recipe_id) : null,
        free_text: body.free_text || null
      };
      return row2[body.slot] || { recipe_id: null, recipe_name: null, free_text: null };
    }

    if (path === '/api/mealplan/push_groceries') {
      var pr = (M.plan[body.date] || {})[body.slot];
      if (!pr || !pr.recipe_id) return { added: [], skipped: [] };
      var rec = M.recipes.filter(function (r) { return r.id === pr.recipe_id; })[0];
      var groc = M.lists.filter(function (l) { return l.kind === 'grocery'; })[0] || M.lists[0];
      var added = [], skipped = [];
      (rec.ingredients || []).forEach(function (ing) {
        var dupe = groc.items.some(function (x) {
          return !x.done && x.text.toLowerCase() === ing.toLowerCase();
        });
        if (dupe) skipped.push(ing);
        else { groc.items.push({ id: M.nextItemId++, text: ing, done: 0, created_at: new Date().toISOString() }); added.push(ing); }
      });
      return { added: added, skipped: skipped };
    }

    /* ---- magic import ---- */
    if (path === '/api/imports/pending') return { imports: M.imports };

    if (seg[1] === 'imports' && seg[2] && seg[3] === 'approve') {
      var imp = M.imports.filter(function (x) { return String(x.id) === seg[2]; })[0];
      var created = [];
      if (imp) {
        (body.events || []).forEach(function (sel) {
          var src = imp.events.filter(function (x) { return x.index === sel.index; })[0];
          if (!src) return;
          var ce = {
            id: M.nextId++, source: 'local', title: sel.title || src.title,
            person_id: sel.person_id || 'family', location: src.location || null,
            all_day: sel.all_day !== undefined ? sel.all_day : !!src.all_day,
            date: sel.date || src.date, end_date: sel.date || src.date,
            start: src.all_day ? null : (sel.start_time || src.start_time),
            end: src.all_day ? null : (sel.end_time || src.end_time),
            start_utc: null, end_utc: null, editable: true, notes: src.notes || null, countdown: false
          };
          M.events.push(ce);
          created.push(ce);
        });
        M.imports = M.imports.filter(function (x) { return x !== imp; });
      }
      return { ok: true, created: created };
    }

    if (seg[1] === 'imports' && seg[2] && seg[3] === 'dismiss') {
      M.imports = M.imports.filter(function (x) { return String(x.id) !== seg[2]; });
      return { ok: true };
    }

    /* ---- home assistant ---- */
    if (path === '/api/ha/tiles') {
      // gentle drift so the panel looks alive
      var temp = M.tiles.filter(function (t) { return t.entity === 'sensor.outside_temp'; })[0];
      if (temp) {
        temp.attrs.value = Math.round((25.8 + Math.sin(Date.now() / 900000) * 1.6) * 10) / 10;
        temp.state = String(temp.attrs.value);
      }
      mockSolarDrift();
      /* keyed and ordered exactly as app.py ordered_tiles() does */
      var ord = M.haOrder || [];
      var opos = {};
      ord.forEach(function (k, i) { opos[k] = i; });
      M.tiles.forEach(function (t) { t.key = mockTileKey(t); });
      var sorted = M.tiles.map(function (t, i) { return { t: t, i: i }; }).sort(function (a, b) {
        var pa = a.t.key in opos ? opos[a.t.key] : ord.length, pb = b.t.key in opos ? opos[b.t.key] : ord.length;
        return pa - pb || a.i - b.i;
      }).map(function (x) { return x.t; });
      return { available: true, updated_at: new Date().toISOString(), tiles: sorted, order: ord,
        sonos: M.sonos || { night_cap: null, night_until: null, announce: true } };
    }

    if (path === '/api/ha/order') {
      if (method === 'PUT') {
        M.haOrder = (body.order || []).filter(function (k, i, a) { return a.indexOf(k) === i; });
        return { ok: true, order: M.haOrder };
      }
      if (method === 'DELETE') { M.haOrder = []; return { ok: true, order: [] }; }
      return { order: M.haOrder || [] };
    }

    /* the demo has nothing to say it on, so it just agrees */
    if (path === '/api/ha/announce') return { ok: true };

    if (path === '/api/fuel') {
      return { available: true, fuel: 'Unleaded', radius_km: 8, average: 189.4, at: new Date().toISOString(),
        cheapest: [
          { name: 'Example Servo Kedron', brand: 'Independent', address: '1 Example Rd', postcode: '4031', price: 174.9, km: 2.1 },
          { name: 'Example Servo Wooloowin', brand: 'Independent', address: '2 Sample St', postcode: '4030', price: 177.9, km: 3.4 },
          { name: 'Example Servo Nundah', brand: 'Independent', address: '3 Demo Ave', postcode: '4012', price: 179.5, km: 4.0 }] };
    }
    if (path === '/api/radar') return { show: false, frames: [] };
    /* ?outlook=1: the daytime "by sunset" figures — evening three hours on;
       ?outlook=busy adds the house running hot */
    function mockOutlook() {
      var hm = function (m) { m = (m + 1440) % 1440; return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60); };
      var n = nowMins(), busy = Q.get('outlook') === 'busy';
      return { at: hm(n), until: '06:30', soc: 92, evening: hm(n + 180), low_at: null, full_at: null,
        export_kwh: 0, nowcast: 0.95, roof: 'learned', extra_kw: busy ? 5.6 : null,
        tonight: { spare_kwh: 16.6, need_kwh: 8.0, amps: 6, all_night: false, hours: 10.9, car_kwh: 15.7 },
        busy: busy ? { soc: 68, evening: hm(n + 180), low_at: null,
          tonight: { spare_kwh: 9.4, need_kwh: 8.0, amps: 6, all_night: false, hours: 6.2, car_kwh: 8.9 } } : null,
        car: { amps: 8, soc: 74, evening: hm(n + 180), low_at: null, ok: !busy, stop_by: busy ? hm(n + 55) : null,
          rain_near: busy, sun_short_at: hm(n + 40), sun_short_now: false,
          until: hm(n + 120),
          tonight: { spare_kwh: 11.2, need_kwh: 8.0, amps: 6, all_night: false, hours: 7.4, car_kwh: 10.6 } },
        car_window: { amps: 10, from: hm(n), until: '15:00', ok: !busy, stop_by: busy ? hm(n + 75) : null },
        charge_now: null };
    }
    /* the car, as told: same shape as energy.car_info */
    function mockCar() {
      var c = M.car || (M.car = { plugged: true, amps: 8, soc: 50 });
      var out = { plugged: !!c.plugged, amps: c.plugged ? c.amps : null, soc: c.soc, soc_said: c.soc,
        usable_kwh: 65, rate_c: 45, pct_per_kwh: 1.35 };
      if (c.plugged) {
        var bh = 3.5, bk = Math.min(bh * c.amps * 0.24 * 0.88, c.soc != null ? (100 - c.soc) / 100 * 65 : 99);
        out.by_end = { at: '15:00', day: 'today', amps: c.amps, kwh: Math.round(bk * 10) / 10, told: true,
          added_pct: Math.round(bk / 65 * 100), km: Math.round(bk / 16 * 100 / 5) * 5,
          soc: c.soc != null ? Math.round(Math.min(100, c.soc + bk / 65 * 100)) : null, full: false };
      }
      if (c.soc == null) return out;
      var full = (100 - c.soc) / 100 * 65 / 0.88, bat = Math.min(6.4, full), rest = full - bat;
      out.to_full_kwh = Math.round(full * 10) / 10;
      out.hours_full = { 6: Math.round(full / 1.44 * 10) / 10, 8: Math.round(full / 1.92 * 10) / 10, 10: Math.round(full / 2.4 * 10) / 10 };
      out.battery_kwh = bat; out.battery_pct = Math.round(bat * 0.88 / 65 * 100);
      out.schedule = '10:00-15:00';
      out.days_full = { 6: Math.round(full / 7.2 * 10) / 10, 8: Math.round(full / 9.6 * 10) / 10, 10: Math.round(full / 12 * 10) / 10 };
      out.free_day_kwh = 7.2; out.free_days = Math.round(rest / 7.2 * 10) / 10;
      out.import_kwh = Math.round((rest - 7.2) * 10) / 10; out.import_cost = Math.round((rest - 7.2) * 54) / 100;
      out.full_cost = Math.round(full * 54) / 100;
      out.cloud = { grid_kwh: out.import_kwh, cost: out.import_cost, done_at: '15:40', done_days: 1, demand_cost: 0,
        parts: [{ band: 'battery', kwh: bat, c: 0, cost: 0 },
          { band: 'free', kwh: 7.2, c: 0, cost: 0 }, { band: 'shoulder', kwh: Math.round((rest - 7.2) * 10) / 10, c: 54, cost: Math.round((rest - 7.2) * 54) / 100 }] };
      out.bands = [{ band: 'shoulder', c: 54, from: '21:00', until: '11:00' },
        { band: 'free', c: 0, from: '11:00', until: '14:00' }, { band: 'off-peak', c: 42.82, from: '14:00', until: '16:00' }, { band: 'peak', c: 39.13, from: '16:00' }];
      out.band_now = 'shoulder'; out.c_now = 54;
      return out;
    }
    if (path === '/api/energy/notify-test') return { ok: true, sent: ['notify.mobile_app_demo_phone'] };
    if (path === '/api/energy/car') {
      var mc = M.car || (M.car = { plugged: true, amps: 8, soc: 50 });
      if (body.plugged === false) mc.plugged = false;
      if (body.plugged === true) { mc.plugged = true; mc.amps = body.amps || mc.amps; }
      if (body.soc != null) mc.soc = body.soc;
      return { ok: true, car: mc };
    }
    if (path === '/api/energy/ev') {
      if (Q.get('ev') === '0') return { available: false };      // ?ev=0: no car card
      /* ?evday=1: mid-afternoon, sun covering the house, battery full, car
         not plugged in, no day-ahead outlook — the case that used to say
         "Running on solar" / "Not tonight" */
      if (Q.get('evday') === '1') {
        return { available: true, detected: false, amps_now: null, soc: 100, available_kwh: 22.5, house_kwh: 14.8,
          spare_kwh: 7.7, reserve_pct: 10, until: '05:15', until_reason: 'solar', solar_now: true, free_now: false,
          free_window: '11:00-14:00', car_schedule: '10:00-15:00', options: [], suggest: null,
          tomorrow: { ratio: 1.2, dull: false, day: 'tomorrow' },
          car: { plugged: false, soc: 73, by_end: { at: '15:00', day: 'tomorrow', soc: 89, added_pct: 16, km: 65, amps: 10, told: false } },
          tonight: { from: '17:40', from_now: false, until: '05:15', soc: 100, basis: 'sun', state: 'lasts', left_kwh: 8.1, early: null, late: null, spare_kwh: 4.2, need_kwh: 16.3,
            runs_out: null, cars: [
              { amps: 6, all_night: false, hours: 2.9, stop_by: '20:35', car_kwh: 4.0, pct: 6 },
              { amps: 8, all_night: false, hours: 2.2, stop_by: '19:50', car_kwh: 4.0, pct: 6 },
              { amps: 10, all_night: false, hours: 1.7, stop_by: '19:25', car_kwh: 4.0, pct: 6 }] },
          patterns: ['Avg +20%', 'Weekends +45%', '12am–1am +0.4 kWh'],
          last_night: { night: '2026-12-23', until: '05:15', predicted_kwh: 12.6, house_kwh: 15.1, car_kwh: 0.7,
            left_planned_kwh: 14.6, left_kwh: 11.2, enough_data: true, diff_pct: 20 } };
      }
      /* ?evshort=1 / ?evmaybe=1: a night that won't, or might not, last */
      if (Q.get('evshort') === '1' || Q.get('evmaybe') === '1') {
        var sh = Q.get('evshort') === '1';
        return { available: true, detected: false, soc: 41, available_kwh: 9.3, house_kwh: sh ? 13 : 8.6, spare_kwh: -3,
          until: '05:15', until_reason: 'solar', free_window: '11:00-14:00', car_schedule: '10:00-15:00', options: [], suggest: null,
          car: { plugged: false, soc: 73 }, check: { nights: 21, off_kwh: 2.1, old_off_kwh: 5.4 },
          tonight: { from: '21:00', from_now: true, until: '05:15', soc: 41, basis: 'now', state: sh ? 'short' : 'maybe',
            left_kwh: sh ? 0 : 0.7, spare_kwh: -3, runs_out: sh ? '00:45' : null, early: sh ? '23:40' : '03:20',
            late: sh ? '02:10' : null, cars: [{ amps: 6, all_night: false, hours: 0, stop_by: null, car_kwh: 0, pct: 0 }] } };
      }
      return { available: true, detected: true, amps_now: 8, soc: 64, available_kwh: 16.2, house_kwh: 9.8,
        spare_kwh: 6.4, reserve_pct: 10, until: '06:50', until_reason: 'solar', usual_until: '06:20',
        until_dir: 'later', forecast: true, days_learned: 56, live_days: 3, suggest: 6, runs_out: '04:40',
        free_window: '11:00-14:00', free_now: false, free_until: null, solar_now: false, solar_charging: false,
        same_energy_kwh: 6.1, surplus: null, night_temp: 23.4,
        tomorrow: { ratio: 0.4, dull: true, day: 'tomorrow' }, similar_nights: 9, similar_tol: 1.5,
        patterns: ['Avg +12%', 'Weekends +24%', '7pm–8pm +0.6 kWh'],
        tonight: { from: '22:15', from_now: true, until: '06:50', soc: 64, basis: 'now', state: 'lasts', left_kwh: 9.2, early: null, late: null, spare_kwh: 6.4, need_kwh: 9.8,
          runs_out: null, cars: [
            { amps: 6, all_night: false, hours: 4.1, stop_by: '02:30', car_kwh: 5.9, pct: 8 },
            { amps: 8, all_night: false, hours: 3.0, stop_by: '01:15', car_kwh: 5.8, pct: 8 },
            { amps: 10, all_night: false, hours: 2.4, stop_by: '00:40', car_kwh: 5.8, pct: 8 }] },
        last_night: { night: '2026-12-04', until: '06:20', predicted_kwh: 12.6, house_kwh: 13.1, car_kwh: 6.2,
          left_planned_kwh: 5.0, left_kwh: 3.1, worst_hour: { h: 19, label: '7 pm–8 pm', kwh: 0.9 },
          battery_kwh: 20.1, night_temp: 22.1, enough_data: true, diff_pct: 4 },
        check_avg_pct: 6, check_bias_pct: 3, check_nights: 5,
        caution: 'Tomorrow looks dull (about 40% of the usual sun), so the battery may not refill — what the car takes now could come from the grid later. The free 11:00–14:00 window is the safer way to charge.',
        caution_short: 'Tomorrow looks dull — the free 11:00–14:00 window is safer.',
        switch: 'Switch to 6 A: unplug at the car, press the charger\'s button to 6 A, plug back in.',
        now: { amps: 8, kw: 1.92, hours: 3.0, all_night: false, stop_by: '01:20', car_kwh: 5.8, km: 35, pct: 8 },
        options: [{ amps: 6, kw: 1.44, hours: 4.1, all_night: false, stop_by: '02:30', car_kwh: 5.9, km: 35, pct: 8 },
                  { amps: 8, kw: 1.92, hours: 3.0, all_night: false, stop_by: '01:20', car_kwh: 5.8, km: 35, pct: 8 },
                  { amps: 10, kw: 2.4, hours: 2.4, all_night: false, stop_by: '00:45', car_kwh: 5.8, km: 35, pct: 8 }],
        car_schedule: Q.get('sched') === '0' ? null : '10:00-15:00',
        advice: 'About 5.9 kWh (~35 km) to spare tonight, whichever setting. At 6 A stop by 02:30 — set the car\'s charging timer to end then, or unplug.',
        outlook: Q.get('outlook') ? mockOutlook() : null,
        car: mockCar(),
        _mock: true };
    }
    if (path === '/api/alerts') {
      return { items: [{ id: 'IDQ20885', title: 'Severe Thunderstorm Warning for Brisbane and parts of Moreton Bay',
        short: 'Severe Thunderstorm Warning', severity: 'major', issued: new Date().toISOString(),
        expires: null, message: 'Severe thunderstorms are likely to produce damaging winds and large hail ' +
        'over the next several hours.\nMove your car under cover and stay indoors.' }] };
    }
    if (path === '/api/trips/drive') {
      return { minutes: 21, route: 'Gympie Rd', predicted: !!q.get('date') && q.get('date') !== todayStr(),
        leave_at: q.get('start') ? (function () { var p = q.get('start').split(':').map(Number);
          var m = p[0] * 60 + p[1] - 21; return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60); })() : null,
        leave_date: q.get('date') || null, leave_in_min: 40, error: null,
        distance_km: 14.2, no_traffic_min: 16, polyline: null };
    }
    if (path === '/api/trips/mapconfig') return { key: null, home: { lat: -27.47, lon: 153.02, source: 'zone.home' } };
    if (path === '/api/trips/test') {
      return { minutes: 23, destination: 'Brisbane City', traffic: { configured: true, ok: true } };
    }
    if (path === '/api/trips/announce') { M.announce = !!body.enabled; return { enabled: M.announce }; }
    if (path === '/api/trips/next') {
      var lvM = (nowMins() + 12) % 1440, arM = (lvM + 23) % 1440;
      var hm = function (m) { return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60); };
      if (Q.get('trip') === '0') return { items: [], announce: { enabled: true, speakers: 2 } };
      return { items: [{ id: 'w1', label: 'Work', destination: '1 Example St, Brisbane City', person: null,
        arrive: hm(arM), drive_min: 23, live: true, route: 'M3', usual_min: 20,
        leave_at: hm(lvM), leave_in_min: 12 }],
        announce: { enabled: M.announce !== false, speakers: 2 } };
    }
    if (path === '/api/trips') {
      M.trips = M.trips || [];
      if (method === 'PUT') {
        var tr = Object.assign({}, body, { id: body.id || ('t' + Date.now()) });
        M.trips = M.trips.filter(function (x) { return x.id !== tr.id; }).concat([tr]);
        return { ok: true, trip: tr };
      }
      return { trips: M.trips };
    }
    if (seg[1] === 'trips' && method === 'DELETE') {
      M.trips = (M.trips || []).filter(function (x) { return x.id !== seg[2]; });
      return { ok: true };
    }

    /* Music Assistant: a little pretend library, dealt at random */
    if (path === '/api/ha/music') {
      var lib = [
        { uri: 'spotify://artist/1', name: 'Khruangbin', media_type: 'artist', sub: 'Artist radio', provider: 'Spotify' },
        { uri: 'spotify://playlist/2', name: 'Discover Weekly', media_type: 'playlist', sub: 'Playlist', provider: 'Spotify' },
        { uri: 'ytmusic://album/3', name: 'Currents', media_type: 'album', sub: 'Tame Impala', provider: 'YouTube Music' },
        { uri: 'ytmusic://artist/4', name: 'Ocean Alley', media_type: 'artist', sub: 'Artist radio', provider: 'YouTube Music' },
        { uri: 'spotify://playlist/5', name: 'Sunday Arvo', media_type: 'playlist', sub: 'Playlist', provider: 'Spotify' },
        { uri: 'spotify://album/6', name: 'Rumours', media_type: 'album', sub: 'Fleetwood Mac', provider: 'Spotify' },
        { uri: 'spotify://artist/7', name: 'Lime Cordiale', media_type: 'artist', sub: 'Artist radio', provider: 'Spotify' },
        { uri: 'ytmusic://playlist/8', name: 'Aussie Summer', media_type: 'playlist', sub: 'Playlist', provider: 'YouTube Music' }
      ].sort(function () { return Math.random() - 0.5; });
      var srcs = [{ id: 'spotify--r', label: 'Rohan', domain: 'spotify' },
                  { id: 'spotify--m', label: 'Mel', domain: 'spotify' },
                  { id: 'ytmusic--y', label: 'YouTube Music', domain: 'ytmusic' }];
      var want = q.get('source') || 'favs';
      var hit = srcs.filter(function (x) { return x.id === want; })[0];
      if (!hit) return { available: true, items: [], sources: srcs, source: 'favs' };
      lib = lib.filter(function (i) { return i.uri.indexOf(hit.domain) === 0; });
      return { available: true, items: lib.slice(0, 6), sources: srcs, source: want };
    }
    if (path === '/api/ha/music/play') return { ok: true, started: true };
    if (path === '/api/ha/music/play_status') return { state: 'sent', name: 'Demo', error: null };
    if (path === '/api/ha/music/search') {
      var qq = q.get('q') || '';
      var mk = function (kind, n) {
        var out = [];
        for (var i = 1; i <= n; i++) out.push({ uri: 'spotify://' + kind + '/' + i, name: qq + ' ' + kind + ' ' + i,
          media_type: kind, sub: kind === 'artist' ? 'Artist radio' : 'Someone', image: null });
        return out;
      };
      return { query: qq, artists: mk('artist', 4), playlists: mk('playlist', 6), albums: mk('album', 5), tracks: mk('track', 8) };
    }
    if (path === '/api/ha/music/surprise') {
      return { ok: true, pick: { name: 'Khruangbin', media_type: 'artist', provider: 'Spotify' } };
    }

    if (path === '/api/ha/action') {
      var tile = M.tiles.filter(function (t) { return t.entity === body.entity; })[0];
      if (!tile) { var e2 = new Error('Unknown entity'); e2.status = 404; throw e2; }
      if (!tile.allow_action) { var e3 = new Error('That tile is read-only'); e3.status = 403; throw e3; }
      if (body.action === 'open') tile.state = 'open';
      else if (body.action === 'close') tile.state = 'closed';
      /* a Sensibo comes back in the mode it was switched off in, and its
         state and hvac_mode move together — exactly as HA reports them */
      else if (body.action === 'turn_on') {
        if (tile.type === 'climate') {
          tile.attrs.hvac_mode = tile.attrs.last_mode || 'cool';
          tile.state = tile.attrs.hvac_mode;
        } else {
          tile.state = 'on';
          if (tile.type === 'fan' || tile.type === 'tv') tile.attrs.on = true;
        }
      }
      else if (body.action === 'turn_off') {
        if (tile.type === 'climate') {
          if (tile.attrs.hvac_mode && tile.attrs.hvac_mode !== 'off') tile.attrs.last_mode = tile.attrs.hvac_mode;
          tile.attrs.hvac_mode = 'off';
        }
        tile.state = 'off';
        if (tile.type === 'fan' || tile.type === 'tv') tile.attrs.on = false;
      }
      else if (body.action === 'set_temperature') tile.attrs.setpoint = Number(body.value);
      else if (body.action === 'set_fan_mode') tile.attrs.fan_mode = String(body.value);
      /* the Dyson: speed steps switch it on, oscillation is independent */
      else if (body.action === 'set_percentage') {
        tile.attrs.percentage = Math.max(0, Math.min(100, Number(body.value) || 0));
        tile.attrs.on = tile.attrs.percentage > 0;
        tile.state = tile.attrs.on ? 'on' : 'off';
      }
      else if (body.action === 'oscillate_on') tile.attrs.oscillating = true;
      else if (body.action === 'oscillate_off') tile.attrs.oscillating = false;
      else if (body.action === 'mute') tile.attrs.muted = true;
      else if (body.action === 'unmute') tile.attrs.muted = false;
      /* The TV app picker: one tap puts the app on, switching the set on
         first when it's off — the real backend does the waiting in a thread
         (tv_launch in ha.py), the demo just arrives. */
      else if (body.action === 'launch_app') {
        tile.attrs.on = true;
        tile.state = 'on';
        tile.attrs.source = String(body.value == null ? '' : body.value);
      }
      /* the favourites list: picking one starts that station or playlist */
      else if (body.action === 'select_source' || body.action === 'play_shuffled') {
        var src = String(body.value == null ? '' : body.value);
        var now = SOURCE_NOW[src] || { title: src, artist: 'Sonos favourite' };
        tile.attrs.source = src;
        tile.attrs.title = now.title;
        tile.attrs.artist = now.artist;
        tile.attrs.playing = true;
        tile.state = 'playing';
      }
      else if (body.action === 'next' || body.action === 'previous') {
        var dir = body.action === 'next' ? 1 : -1;
        M.trackIx = (M.trackIx + dir + TRACKS.length) % TRACKS.length;
        tile.attrs.title = TRACKS[M.trackIx].title;
        tile.attrs.artist = TRACKS[M.trackIx].artist;
        tile.attrs.playing = true;
        tile.state = 'playing';
      }
      /* The demo Sonos works its way down a short playlist, so pressing play
         in the now-playing overlay actually changes what is on. */
      else if (body.action === 'play') {
        tile.attrs.playing = true;
        tile.state = 'playing';
        if (tile.type === 'media') {
          M.trackIx = (M.trackIx + 1) % TRACKS.length;
          tile.attrs.title = TRACKS[M.trackIx].title;
          tile.attrs.artist = TRACKS[M.trackIx].artist;
        }
      }
      else if (body.action === 'pause') { tile.attrs.playing = false; tile.state = 'paused'; }
      /* Same grouping rules the panel predicts with, so the demo cannot
         quietly disagree with the optimistic update drawn over it. */
      else if (body.action === 'join' || body.action === 'unjoin') {
        applyGroupLocally(M.tiles, body.action, body.entity, body.value);
      }
      else if (body.action === 'volume_set') {
        tile.attrs.volume = Math.max(0, Math.min(1, Number(body.value) || 0));
      }
      return { ok: true };
    }

    /* ---- assist ---- */
    /* Canned, but wired to the same demo data everything else reads, so
       "what's on today" answers with the agenda actually on screen and
       "turn on the porch light" really does flip the tile behind the sheet. */
    if (path === '/api/assist/text') {
      var said = String((body && body.text) || '').trim();
      if (!said) { var e400 = new Error('Nothing to ask.'); e400.status = 400; throw e400; }
      return { ok: true, response_text: mockAssistAnswer(said) };
    }

    if (path === '/api/assist/audio') {
      var heard = MOCK_HEARD[M.assistIx % MOCK_HEARD.length];
      M.assistIx++;
      return { ok: true, heard: heard, response_text: mockAssistAnswer(heard), tts_path: null };
    }

    /* ---- photos: only idle_minutes is still read (the screensaver is black) ---- */
    if (path === '/api/photos') {
      return { available: false, updated_at: null, interval_s: 45, idle_minutes: 3, photos: [] };
    }

    /* ---- weather ---- */
    if (path === '/api/weather') return M.weather;

    /* Standings as the backend shapes them (sports.py): flags already resolved
       to emoji, `move` already signed — +n rose, -n fell, 0 held, null not
       known yet. The demo carries one of each so the sheet can be read. */
    if (path === '/api/sports') {
      return {
        available: true, updated_at: new Date().toISOString(),
        atp: { error: null, rows: [
          { id: '1', pos: 1, name: 'Jannik Sinner', points: 11500, code: 'ITA', flag: '🇮🇹', team: null, move: 1 },
          { id: '2', pos: 2, name: 'Carlos Alcaraz', points: 9030, code: 'ESP', flag: '🇪🇸', team: null, move: -1 },
          { id: '3', pos: 3, name: 'Alexander Zverev', points: 7285, code: 'GER', flag: '🇩🇪', team: null, move: 0 },
          { id: '4', pos: 4, name: 'Novak Djokovic', points: 5560, code: 'SRB', flag: '🇷🇸', team: null, move: 2 },
          { id: '5', pos: 5, name: 'Alex de Minaur', points: 4315, code: 'AUS', flag: '🇦🇺', team: null, move: -2 },
          { id: '6', pos: 6, name: 'Taylor Fritz', points: 3985, code: 'USA', flag: '🇺🇸', team: null, move: null },
          { id: '7', pos: 7, name: 'Casper Ruud', points: 3720, code: 'NOR', flag: '🇳🇴', team: null, move: 1 },
          { id: '8', pos: 8, name: 'Holger Rune', points: 3410, code: 'DEN', flag: '🇩🇰', team: null, move: -1 },
          { id: '9', pos: 9, name: 'Grigor Dimitrov', points: 3105, code: 'BUL', flag: '🇧🇬', team: null, move: 0 },
          { id: '10', pos: 10, name: 'Ben Shelton', points: 2890, code: 'USA', flag: '🇺🇸', team: null, move: 2 }
        ] },
        f1: {
          drivers: { error: null, rows: [
            { id: 'norris', pos: 1, name: 'Lando Norris', points: 310, code: 'NOR', flag: '🇬🇧', team: 'McLaren', move: 1 },
            { id: 'verstappen', pos: 2, name: 'Max Verstappen', points: 285, code: 'VER', flag: '🇳🇱', team: 'Red Bull', move: -1 },
            { id: 'leclerc', pos: 3, name: 'Charles Leclerc', points: 240, code: 'LEC', flag: '🇲🇨', team: 'Ferrari', move: 0 },
            { id: 'piastri', pos: 4, name: 'Oscar Piastri', points: 232, code: 'PIA', flag: '🇦🇺', team: 'McLaren', move: 3 },
            { id: 'russell', pos: 5, name: 'George Russell', points: 198, code: 'RUS', flag: '🇬🇧', team: 'Mercedes', move: -1 },
            { id: 'hamilton', pos: 6, name: 'Lewis Hamilton', points: 176, code: 'HAM', flag: '🇬🇧', team: 'Ferrari', move: 0 },
            { id: 'sainz', pos: 7, name: 'Carlos Sainz', points: 154, code: 'SAI', flag: '🇪🇸', team: 'Williams', move: 1 },
            { id: 'alonso', pos: 8, name: 'Fernando Alonso', points: 98, code: 'ALO', flag: '🇪🇸', team: 'Aston Martin', move: -1 },
            { id: 'gasly', pos: 9, name: 'Pierre Gasly', points: 66, code: 'GAS', flag: '🇫🇷', team: 'Alpine', move: 0 },
            { id: 'albon', pos: 10, name: 'Alex Albon', points: 54, code: 'ALB', flag: '🇹🇭', team: 'Williams', move: null }
          ] },
          constructors: { error: null, rows: [
            { id: 'mclaren', pos: 1, name: 'McLaren', points: 542, code: null, flag: '🇬🇧', team: null, move: 0 },
            { id: 'ferrari', pos: 2, name: 'Ferrari', points: 416, code: null, flag: '🇮🇹', team: null, move: 0 },
            { id: 'red_bull', pos: 3, name: 'Red Bull', points: 298, code: null, flag: '🇦🇹', team: null, move: 1 },
            { id: 'mercedes', pos: 4, name: 'Mercedes', points: 264, code: null, flag: '🇩🇪', team: null, move: -1 },
            { id: 'williams', pos: 5, name: 'Williams', points: 108, code: null, flag: '🇬🇧', team: null, move: 0 },
            { id: 'aston_martin', pos: 6, name: 'Aston Martin', points: 98, code: null, flag: '🇬🇧', team: null, move: 1 },
            { id: 'alpine', pos: 7, name: 'Alpine', points: 66, code: null, flag: '🇫🇷', team: null, move: -1 },
            { id: 'haas', pos: 8, name: 'Haas', points: 41, code: null, flag: '🇺🇸', team: null, move: 0 },
            { id: 'sauber', pos: 9, name: 'Kick Sauber', points: 18, code: null, flag: '🇨🇭', team: null, move: 0 },
            { id: 'rb', pos: 10, name: 'Racing Bulls', points: 12, code: null, flag: '🇮🇹', team: null, move: 0 }
          ] }
        }
      };
    }

    var err404 = new Error('No mock for ' + method + ' ' + path);
    err404.status = 404;
    throw err404;
  }

  /* Expose the mock so integration tests can drive it. Inert without ?mock=1. */
  window.__mock = {
    enabled: MOCK,
    init: mockInit,
    route: function (method, url, body) { if (!M) mockInit(); return mockRoute(method, url, body); },
    data: function () { return M; }
  };

  /* ------------------------------------------------------------------ go -- */

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
