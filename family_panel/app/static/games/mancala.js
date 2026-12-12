/* Mancala (Kalah) — two players, or one against the panel
   (see games/core.js for the contract).
   Board: 14 slots. 0-5 are player 1's pits, 6 is their store; 7-12 are
   player 2's pits, 13 is their store. Seeds move anticlockwise. */
(function () {
  'use strict';
  var PG = typeof window !== 'undefined' ? window.PanelGames : null;

  /* ------------------------------------------------------------- rules */
  function store(p) { return p * 7 + 6; }
  function newBoard() {
    var b = [];
    for (var i = 0; i < 14; i++) b.push(i === 6 || i === 13 ? 0 : 4);
    return b;
  }
  function rint(rng, n) { return Math.floor(rng() * n); }

  /* Play pit `pit` for player p, changing b. Returns the pits that got a seed,
     whether it earns another turn, and how many seeds a capture took. */
  function sow(b, p, pit) {
    var seeds = b[pit], i = pit, path = [], skip = store(1 - p);
    b[pit] = 0;
    while (seeds > 0) {
      i = (i + 1) % 14;
      if (i === skip) continue;
      b[i]++; seeds--; path.push(i);
    }
    var extra = i === store(p), cap = 0;
    if (!extra && i >= p * 7 && i <= p * 7 + 5 && b[i] === 1 && b[12 - i] > 0) {
      cap = b[12 - i] + 1;
      b[store(p)] += cap;
      b[i] = 0; b[12 - i] = 0;
    }
    return { path: path, extra: extra, cap: cap };
  }
  function sideSum(b, p) {
    var s = 0;
    for (var i = p * 7; i < p * 7 + 6; i++) s += b[i];
    return s;
  }
  /* When one side is empty the other side's seeds go to their owner. */
  function sweep(b) {
    if (sideSum(b, 0) > 0 && sideSum(b, 1) > 0) return false;
    for (var p = 0; p < 2; p++) {
      for (var i = p * 7; i < p * 7 + 6; i++) { b[store(p)] += b[i]; b[i] = 0; }
    }
    return true;
  }
  function legal(b, p) {
    var a = [];
    for (var i = p * 7; i < p * 7 + 6; i++) if (b[i] > 0) a.push(i);
    return a;
  }
  function outcome(b) {
    var s = [b[6], b[13]];
    return s[0] === s[1] ? { draw: true, scores: s } : { winner: s[0] > s[1] ? 0 : 1, scores: s };
  }

  /* ---------------------------------------------------------------- AI */
  function mediumPick(b, p, rng) {
    var best = -1, c = [];
    legal(b, p).forEach(function (m) {
      var nb = b.slice(), r = sow(nb, p, m);
      var v = (r.extra ? 10 : 0) + r.cap * 2 + (nb[store(p)] - b[store(p)]) * 0.1 + rng() * 0.05;
      if (v > best) { best = v; c = [m]; } else if (v === best) c.push(m);
    });
    return c[rint(rng, c.length)];
  }

  /* value for the player to move: final-ish store difference, alpha-beta */
  function nega(b, p, d, a, bt) {
    if (d === 0) return b[store(p)] - b[store(1 - p)];
    var ms = legal(b, p);
    if (!ms.length) return b[store(p)] - b[store(1 - p)];
    /* look at extra-turn moves first: better pruning */
    var ord = ms.slice().sort(function (x, y) {
      return ((store(p) - y) === b[y] ? 1 : 0) - ((store(p) - x) === b[x] ? 1 : 0);
    });
    var best = -999;
    for (var k = 0; k < ord.length; k++) {
      var nb = b.slice(), r = sow(nb, p, ord[k]);
      var over = sweep(nb), v;
      if (over) v = nb[store(p)] - nb[store(1 - p)];
      else if (r.extra) v = nega(nb, p, d - 1, a, bt);
      else v = -nega(nb, 1 - p, d - 1, -bt, -a);
      if (v > best) best = v;
      if (best > a) a = best;
      if (a >= bt) break;
    }
    return best;
  }
  function hardPick(b, p, rng, depth) {
    var best = -999, c = [], a = -999;
    legal(b, p).forEach(function (m) {
      var nb = b.slice(), r = sow(nb, p, m), v;
      if (sweep(nb)) v = nb[store(p)] - nb[store(1 - p)];
      else if (r.extra) v = nega(nb, p, depth - 1, -999, 999);
      else v = -nega(nb, 1 - p, depth - 1, -999, 999);
      if (v > best) { best = v; c = [m]; } else if (v === best) c.push(m);
    });
    return c[rint(rng, c.length)];
  }
  function aiPick(b, p, level, rng) {
    rng = rng || Math.random;
    var ms = legal(b, p);
    if (level === 'easy') return ms[rint(rng, ms.length)];
    if (level === 'medium') return mediumPick(b, p, rng);
    return hardPick(b, p, rng, 7);
  }

  /* ---------------------------------------------------------------- UI */
  var CSS = '.g-man{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.5rem}' +
    '.g-man-l{display:flex;align-items:center;gap:.45rem;padding:.3rem .8rem;border-radius:999px;font-weight:600;color:var(--ink);background:color-mix(in srgb,var(--c) 18%,var(--card-2));border:2px solid transparent}' +
    '.g-man-l.is-on{border-color:var(--c)}' +
    '.g-man-l i{width:.8rem;height:.8rem;border-radius:50%;background:var(--c);flex:none}' +
    '.g-man-b{display:grid;grid-template-columns:1.15fr repeat(6,1fr) 1.15fr;grid-template-rows:1fr 1fr;gap:6px;' +
    'width:min(100%,calc((100vh - 17rem) * 2.8),62rem);aspect-ratio:8.4/3;padding:8px;border-radius:24px;background:var(--card);border:1px solid var(--hair);box-sizing:border-box}' +
    '.g-man-p,.g-man-s{border:0;border-radius:999px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-width:0;min-height:0;padding:2px;color:var(--ink);font:inherit;' +
    'background:color-mix(in srgb,var(--c) 14%,var(--card-2))}' +
    '.g-man-p b,.g-man-s b{font-size:1.15rem;line-height:1}' +
    '.g-man-s{grid-row:1/3;border-radius:40px;gap:6px}' +
    '.g-man-s b{font-size:1.7rem}' +
    '.g-man-s em{font-style:normal;font-size:.75rem;font-weight:700;color:var(--c)}' +
    '.g-man-p.is-ok{cursor:pointer;box-shadow:inset 0 0 0 3px var(--c)}' +
    '.g-man-p.is-hot{box-shadow:inset 0 0 0 3px var(--star)}' +
    '.g-man-d{display:flex;flex-wrap:wrap;justify-content:center;gap:3px;max-width:80%;min-height:6px}' +
    '.g-man-d u{width:7px;height:7px;border-radius:50%;background:var(--ink-2);display:block}' +
    '@media (max-width:600px){.g-man-b{aspect-ratio:8.4/4.8;width:100%;gap:4px;padding:5px}.g-man-p b{font-size:1rem}.g-man-s b{font-size:1.3rem}}';

  function style() {
    if (document.getElementById('g-man-css')) return;
    var s = document.createElement('style'); s.id = 'g-man-css'; s.textContent = CSS;
    document.head.appendChild(s);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function dots(n) {
    if (n < 1 || n > 8) return '<span class="g-man-d"></span>';
    var s = '<span class="g-man-d">';
    for (var i = 0; i < n; i++) s += '<u></u>';
    return s + '</span>';
  }

  function create(ctx) {
    style();
    var st = ctx.state && ctx.state.b ? ctx.state : { b: newBoard(), turn: 0, hist: [], over: false };
    var done = false, busy = false, disp = null, hot = -1;
    ctx.el.innerHTML = '<div class="g-man"><div class="g-man-l" data-p="1"></div><div class="g-man-b"></div><div class="g-man-l" data-p="0"></div></div>';
    var board = ctx.el.querySelector('.g-man-b');
    var labs = [ctx.el.querySelector('[data-p="0"]'), ctx.el.querySelector('[data-p="1"]')];

    function initial(i) { var p = ctx.players[i]; return p.ai ? 'P' : String(p.name || '?').charAt(0).toUpperCase(); }

    function draw() {
      var b = disp || st.b, s = '', i, p;
      var mine = !done && !busy && !st.over && !ctx.players[st.turn].ai;
      /* top row: player 2's pits, right to left across the board (12 .. 7) */
      s += storeHtml(1, b);
      for (i = 12; i >= 7; i--) s += pitHtml(i, b, mine);
      s += storeHtml(0, b);
      for (i = 0; i < 6; i++) s += pitHtml(i, b, mine);
      /* the grid places the stores in the first and last columns across both rows */
      board.innerHTML = s;
      for (p = 0; p < 2; p++) {
        labs[p].style.setProperty('--c', ctx.players[p].colour);
        labs[p].className = 'g-man-l' + (st.turn === p && !done ? ' is-on' : '');
        labs[p].innerHTML = '<i></i>' + esc(ctx.players[p].name);
      }
    }
    function pitHtml(i, b, mine) {
      var p = i < 7 ? 0 : 1, ok = mine && st.turn === p && b[i] > 0;
      var row = p === 1 ? 1 : 2, col = p === 1 ? 14 - i : i + 2;
      return '<button class="g-man-p' + (ok ? ' is-ok' : '') + (hot === i ? ' is-hot' : '') + '" data-i="' + i + '"' +
        (ok ? '' : ' tabindex="-1"') + ' style="--c:' + esc(ctx.players[p].colour) + ';grid-row:' + row + ';grid-column:' + col + '"' +
        ' aria-label="' + esc(ctx.players[p].name) + ' pit, ' + b[i] + ' seeds"><b>' + b[i] + '</b>' + dots(b[i]) + '</button>';
    }
    function storeHtml(p, b) {
      return '<div class="g-man-s" style="--c:' + esc(ctx.players[p].colour) + ';grid-column:' + (p === 1 ? 1 : 8) + '">' +
        '<em>' + esc(initial(p)) + '</em><b>' + b[store(p)] + '</b>' + dots(b[store(p)]) + '</div>';
    }

    function finish(r) {
      busy = false; disp = null; hot = -1;
      draw();
      if (st.over) { done = true; ctx.note(''); ctx.end(outcome(st.b)); return; }
      ctx.note(r && r.extra ? 'Extra turn' : (r && r.cap ? 'Captured ' + r.cap : ''));
      ctx.turn(st.turn);
      var p = ctx.players[st.turn];
      if (p.ai) ctx.later(function () { if (!done) play(aiPick(st.b, st.turn, p.ai)); }, 600);
    }

    function play(pit) {
      if (done || busy || st.over) return;
      var p = st.turn;
      if (!(pit >= p * 7 && pit <= p * 7 + 5) || st.b[pit] < 1) return;
      var prev = st.b.slice();
      st.hist.push({ b: prev, turn: p });
      var r = sow(st.b, p, pit);
      st.over = sweep(st.b);
      if (!r.extra) st.turn = 1 - p;
      ctx.save(st);
      if (ctx.reduced || !r.path.length) { finish(r); return; }
      busy = true;
      disp = prev.slice(); disp[pit] = 0; hot = pit;
      draw();
      r.path.forEach(function (idx, k) {
        ctx.later(function () {
          if (done) return;
          disp[idx]++; hot = idx;
          if (k === r.path.length - 1) finish(r); else draw();
        }, 80 * (k + 1));
      });
    }

    board.addEventListener('click', function (e) {
      var c = e.target.closest ? e.target.closest('.g-man-p') : null;
      if (!c || done || busy || ctx.players[st.turn].ai) return;
      play(+c.getAttribute('data-i'));
    });

    draw();
    if (st.over) { done = true; ctx.end(outcome(st.b)); }
    else { ctx.turn(st.turn); if (ctx.players[st.turn].ai) ctx.later(function () { if (!done) play(aiPick(st.b, st.turn, ctx.players[st.turn].ai)); }, 600); }

    return {
      destroy: function () { done = true; },
      canUndo: function () {
        return !done && !busy && !st.over && !ctx.players[st.turn].ai &&
          st.hist.some(function (h) { return !ctx.players[h.turn].ai; });
      },
      undo: function () {
        if (done || busy) return;
        while (st.hist.length) {
          var h = st.hist.pop();
          st.b = h.b; st.turn = h.turn; st.over = false;
          if (!ctx.players[h.turn].ai) break;
        }
        ctx.save(st);
        ctx.note('');
        draw();
        ctx.turn(st.turn);
      }
    };
  }

  PG && PG.register({
    id: 'mancala', name: 'Mancala', blurb: 'Sow seeds and bank the most', ages: '6+',
    players: [2, 2], ai: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="2.5" y="6" width="19" height="12" rx="6"/><circle cx="8" cy="10" r="1.2"/><circle cx="12" cy="10" r="1.2"/><circle cx="16" cy="10" r="1.2"/><circle cx="8" cy="14" r="1.2"/><circle cx="12" cy="14" r="1.2"/><circle cx="16" cy="14" r="1.2"/></svg>',
    create: create
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { newBoard: newBoard, sow: sow, sweep: sweep, legal: legal, outcome: outcome, aiPick: aiPick, store: store };
  }
})();
