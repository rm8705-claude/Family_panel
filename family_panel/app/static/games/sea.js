/* Sea battle — two 8x8 seas, a fleet of 4,3,3,2,2, two players or one against
   the panel (see games/core.js for the contract). Two humans share one panel,
   so every shot is followed by a cover screen that hides the boards. */
(function () {
  'use strict';
  var PG = typeof window !== 'undefined' ? window.PanelGames : null;

  var SZ = 8, NC = 64, FLEET = [4, 3, 3, 2, 2];

  /* ------------------------------------------------------------- rules */
  function rint(rng, n) { return Math.floor(rng() * n); }
  function fill(n, v) { var a = []; for (var i = 0; i < n; i++) a.push(v); return a; }

  function placeFleet(rng) {
    rng = rng || Math.random;
    for (;;) {
      var ships = [], taken = {}, ok = true;
      for (var k = 0; k < FLEET.length && ok; k++) {
        var len = FLEET[k], placed = false;
        for (var t = 0; t < 200 && !placed; t++) {
          var h = rng() < 0.5;
          var r = rint(rng, SZ - (h ? 0 : len - 1)), c = rint(rng, SZ - (h ? len - 1 : 0));
          var cells = [], free = true;
          for (var j = 0; j < len; j++) {
            var cell = (r + (h ? 0 : j)) * SZ + c + (h ? j : 0);
            if (taken[cell]) { free = false; break; }
            cells.push(cell);
          }
          if (!free) continue;
          cells.forEach(function (x) { taken[x] = true; });
          ships.push({ len: len, cells: cells });
          placed = true;
        }
        if (!placed) ok = false;
      }
      if (ok) return ships;
    }
  }
  function shipIndex(ships, cell) {
    for (var i = 0; i < ships.length; i++) if (ships[i].cells.indexOf(cell) >= 0) return i;
    return -1;
  }
  function isSunk(ship, sh) { return ship.cells.every(function (c) { return sh[c] === 2; }); }

  /* st.sh[i] holds the shots fired at board i: 0 untried, 1 miss, 2 hit. */
  function newGame(aiFlags) {
    var g = {
      phase: 'setup', ships: [placeFleet(), placeFleet()], sh: [fill(NC, 0), fill(NC, 0)],
      ready: [!!aiFlags[0], !!aiFlags[1]], turn: 0, cover: null, setupFor: -1, last: null
    };
    g.setupFor = g.ready[0] ? (g.ready[1] ? -1 : 1) : 0;
    if (g.setupFor < 0) g.phase = 'play';
    return g;
  }
  /* fire the shooter's shot at the other board */
  function shoot(st, shooter, cell) {
    var t = 1 - shooter, sh = st.sh[t];
    if (sh[cell]) return null;
    var i = shipIndex(st.ships[t], cell);
    if (i < 0) { sh[cell] = 1; return { r: 'miss', won: false }; }
    sh[cell] = 2;
    var ship = st.ships[t][i];
    if (!isSunk(ship, sh)) return { r: 'hit', won: false };
    return { r: 'sunk', len: ship.len, won: st.ships[t].every(function (s) { return isSunk(s, sh); }) };
  }

  /* ---------------------------------------------------------------- AI */
  function know(sh, ships) {
    var sunkCell = {}, left = [], live = [];
    ships.forEach(function (s) {
      if (isSunk(s, sh)) s.cells.forEach(function (c) { sunkCell[c] = true; });
      else left.push(s.len);
    });
    for (var i = 0; i < NC; i++) if (sh[i] === 2 && !sunkCell[i]) live.push(i);
    return { sunkCell: sunkCell, left: left, live: live };
  }
  function untried(sh) {
    var a = [];
    for (var i = 0; i < NC; i++) if (!sh[i]) a.push(i);
    return a;
  }
  function pick(a, rng) { return a[rint(rng, a.length)]; }
  var DIRS = [[0, 1], [0, -1], [1, 0], [-1, 0]];

  function aiShot(sh, ships, level, rng) {
    rng = rng || Math.random;
    var free = untried(sh);
    if (level === 'easy') return pick(free, rng);
    var k = know(sh, ships);
    if (level === 'medium') {
      var best = 0, c = [];
      k.live.forEach(function (h) {
        var r = Math.floor(h / SZ), col = h % SZ;
        DIRS.forEach(function (d) {
          var nr = r + d[0], nc = col + d[1];
          if (nr < 0 || nr >= SZ || nc < 0 || nc >= SZ) return;
          var n = nr * SZ + nc;
          if (sh[n]) return;
          var orr = r - d[0], oc = col - d[1];
          var along = orr >= 0 && orr < SZ && oc >= 0 && oc < SZ && sh[orr * SZ + oc] === 2 && !k.sunkCell[orr * SZ + oc];
          var v = along ? 3 : 1;
          if (v > best) { best = v; c = [n]; } else if (v === best && c.indexOf(n) < 0) c.push(n);
        });
      });
      if (c.length) return pick(c, rng);
      var par = free.filter(function (i) { return (Math.floor(i / SZ) + i % SZ) % 2 === 0; });
      return pick(par.length ? par : free, rng);
    }
    /* hard: how many ways can the remaining ships cover each cell? */
    var dens = fill(NC, 0);
    k.left.forEach(function (len) {
      for (var h = 0; h < 2; h++) {
        for (var r = 0; r < SZ - (h ? 0 : len - 1); r++) {
          for (var c0 = 0; c0 < SZ - (h ? len - 1 : 0); c0++) {
            var cells = [], ok = true, hits = 0;
            for (var j = 0; j < len; j++) {
              var cell = (r + (h ? 0 : j)) * SZ + c0 + (h ? j : 0);
              if (sh[cell] === 1 || k.sunkCell[cell]) { ok = false; break; }
              if (sh[cell] === 2) hits++;
              cells.push(cell);
            }
            if (!ok) continue;
            var w = hits ? 100 * hits : 1;
            cells.forEach(function (x) { if (!sh[x]) dens[x] += w; });
          }
        }
      }
    });
    var top = -1, pk = [];
    free.forEach(function (i) {
      if (dens[i] > top) { top = dens[i]; pk = [i]; } else if (dens[i] === top) pk.push(i);
    });
    return pick(pk, rng);
  }

  /* ---------------------------------------------------------------- UI */
  var CSS = '.g-sea{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.4rem}' +
    '.g-sea-msg{min-height:1.5rem;font-weight:600;color:var(--ink);text-align:center}' +
    '.g-sea-main{display:flex;gap:1rem;align-items:flex-start;justify-content:center}' +
    '.g-sea.is-col .g-sea-main{flex-direction:column;align-items:center;gap:.5rem}' +
    '.g-sea-pane{display:flex;flex-direction:column;gap:.25rem;align-items:center}' +
    '.g-sea-cap{font-size:.85rem;color:var(--ink-2);text-align:center;min-height:1.2rem}' +
    '.g-sea-g{display:grid;grid-template-columns:repeat(8,1fr);gap:2px;padding:2px;box-sizing:border-box;aspect-ratio:1;background:color-mix(in srgb,var(--ink) 22%,transparent);border-radius:10px}' +
    '.g-sea-c{border:0;padding:0;margin:0;border-radius:4px;background:var(--card-2);display:grid;place-items:center;position:relative;font:inherit;color:var(--ink);min-width:0;min-height:0}' +
    '.g-sea-c.is-ok{cursor:pointer}.g-sea-c.is-ok:active{background:var(--card)}' +
    '.g-sea-c.is-ship{background:color-mix(in srgb,var(--c) 55%,var(--card-2))}' +
    '.g-sea-c.is-sunk{background-image:repeating-linear-gradient(45deg,transparent 0 5px,color-mix(in srgb,var(--ink) 16%,transparent) 5px 7px)}' +
    '.g-sea-c.is-hit:not(.is-ship){background:color-mix(in srgb,var(--warn) 22%,var(--card-2))}' +
    '.g-sea-c.is-last{box-shadow:inset 0 0 0 2px var(--ink)}' +
    '.g-sea-c svg{width:70%;height:70%;display:block;stroke:var(--warn)}' +
    '.g-sea-c.is-ship svg{stroke:var(--ink)}' +
    '.g-sea-c i{width:26%;height:26%;border-radius:50%;background:var(--ink-3);display:block}' +
    '.g-sea-ctl{display:flex;gap:.6rem;flex-wrap:wrap;justify-content:center;align-items:center}' +
    '.g-sea.is-row .g-sea-ctl{flex-direction:column;align-items:stretch;min-width:9rem}' +
    '.g-sea-btn{min-height:48px;padding:0 1.2rem;border-radius:14px;border:1px solid var(--hair);background:var(--card-2);color:var(--ink);font:inherit;font-weight:600;cursor:pointer}' +
    '.g-sea-btn.is-main{background:var(--ink);color:var(--card);border-color:var(--ink)}' +
    '.g-sea-cover{width:100%;height:100%;border:0;border-radius:24px;background:var(--card-2);color:var(--ink);font:inherit;display:grid;place-content:center;gap:.6rem;text-align:center;cursor:pointer;padding:1rem;box-sizing:border-box}' +
    '.g-sea-cover b{font-size:1.8rem;color:var(--c)}' +
    '.g-sea-cover span{color:var(--ink-2)}';

  function style() {
    if (document.getElementById('g-sea-css')) return;
    var s = document.createElement('style'); s.id = 'g-sea-css'; s.textContent = CSS;
    document.head.appendChild(s);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var X = '<svg viewBox="0 0 24 24" fill="none" stroke-width="3.2" stroke-linecap="round"><path d="M5 5l14 14M19 5L5 19"/></svg>';

  function create(ctx) {
    style();
    var P = ctx.players;
    var humans = [0, 1].filter(function (i) { return !P[i].ai; });
    var twoHumans = humans.length === 2;
    var st = ctx.state && ctx.state.phase ? ctx.state : newGame([!!P[0].ai, !!P[1].ai]);
    var done = false, busy = false, reveal = false, msg = '', lastHuman = '';
    var big = 300, small = 140, row = true;
    ctx.el.innerHTML = '<div class="g-sea"></div>';
    var root = ctx.el.firstChild;

    function viewer() {
      if (st.phase === 'setup') return st.setupFor;
      if (twoHumans) return reveal ? 1 - st.turn : st.turn;
      return humans.length ? humans[0] : 0;
    }

    function fit() {
      var w = ctx.el.clientWidth || 360, h = ctx.el.clientHeight || 520;
      var msgH = 32, capH = 26, setup = st.phase === 'setup';
      row = w >= h * 1.25;
      if (row) {
        big = Math.min(h - msgH - capH - 8, (w - 24) * (setup ? 0.6 : 0.64));
        small = Math.min(big * 0.6, w - 24 - big - 16);
      } else if (setup) {
        big = Math.min(w, h - msgH - capH - 100);
      } else {
        small = Math.min(w * 0.5, (h - msgH - 2 * capH) * 0.3);
        big = Math.min(w, h - msgH - 2 * capH - small - 16);
      }
      big = Math.max(128, Math.floor(big)); small = Math.max(96, Math.floor(small));
    }

    function gridHtml(owner, mode, size, live) {
      var sh = st.sh[owner], ships = st.ships[owner];
      var s = '<div class="g-sea-g" style="--c:' + esc(P[owner].colour) + ';width:' + size + 'px">';
      for (var i = 0; i < NC; i++) {
        var si = shipIndex(ships, i), cls = 'g-sea-c', inner = '';
        var sunk = si >= 0 && isSunk(ships[si], sh);
        var show = si >= 0 && (mode === 'own' || sunk || (st.phase === 'over' && mode === 'target'));
        if (show) cls += ' is-ship';
        if (sunk) cls += ' is-sunk';
        if (sh[i] === 2) { cls += ' is-hit'; inner = X; }
        else if (sh[i] === 1) { cls += ' is-miss'; inner = '<i></i>'; }
        if (st.last && st.last.t === owner && st.last.cell === i) cls += ' is-last';
        if (live && !sh[i]) s += '<button class="' + cls + ' is-ok" data-i="' + i + '" aria-label="Fire at square ' + (i + 1) + '">' + inner + '</button>';
        else s += '<div class="' + cls + '">' + inner + '</div>';
      }
      return s + '</div>';
    }
    function afloat(owner) {
      return st.ships[owner].filter(function (s) { return !isSunk(s, st.sh[owner]); }).length;
    }

    function draw() {
      fit();
      root.className = 'g-sea ' + (row ? 'is-row' : 'is-col');
      var v = viewer(), o = 1 - v, s;
      if (st.cover != null && !reveal && !done) {
        root.className = 'g-sea';
        root.innerHTML = '<button class="g-sea-cover" style="--c:' + esc(P[st.cover].colour) + '" data-act="cover">' +
          '<b>Pass to ' + esc(P[st.cover].name) + '</b><span>Tap when ready</span></button>';
        return;
      }
      if (st.phase === 'setup') {
        s = '<div class="g-sea-msg">' + esc(P[v].name) + ': place your fleet</div><div class="g-sea-main"><div class="g-sea-pane">' +
          '<div class="g-sea-cap">Your fleet</div>' + gridHtml(v, 'own', big, false) + '</div>' +
          '<div class="g-sea-ctl"><button class="g-sea-btn" data-act="shuffle">Shuffle</button>' +
          '<button class="g-sea-btn is-main" data-act="ready">Ready</button></div></div>';
        root.innerHTML = s;
        return;
      }
      var myTurn = st.phase === 'play' && !busy && !done && !P[st.turn].ai && st.turn === v && st.cover == null;
      s = '<div class="g-sea-msg">' + esc(msg) + '</div><div class="g-sea-main"><div class="g-sea-pane">' +
        '<div class="g-sea-cap">' + (st.phase === 'over' ? esc(P[o].name) + ' fleet' : 'Fire at ' + esc(P[o].name)) + ' - ' + (5 - afloat(o)) + ' of 5 sunk</div>' +
        gridHtml(o, 'target', big, myTurn) + '</div><div class="g-sea-pane">' +
        '<div class="g-sea-cap">Your fleet - ' + afloat(v) + ' afloat</div>' + gridHtml(v, 'own', small, false) + '</div></div>';
      root.innerHTML = s;
    }

    function schedule() {
      if (done || st.phase !== 'play' || st.cover != null || busy) return;
      var p = P[st.turn];
      if (p.ai) ctx.later(function () {
        if (done || st.phase !== 'play') return;
        fire(aiShot(st.sh[1 - st.turn], st.ships[1 - st.turn], p.ai));
      }, 600);
    }

    function fire(cell) {
      if (done || busy || st.phase !== 'play' || st.cover != null) return;
      var p = st.turn, res = shoot(st, p, cell);
      if (!res) return;
      st.last = { t: 1 - p, cell: cell };
      var m = P[p].name + ': ' + (res.r === 'miss' ? 'Miss' : res.r === 'hit' ? 'Hit' : 'Sunk a ship of ' + res.len);
      msg = P[p].ai && lastHuman ? lastHuman + '; ' + m : m;
      if (!P[p].ai) lastHuman = m;
      if (res.won) {
        st.phase = 'over'; done = true;
        draw(); ctx.note(''); ctx.end({ winner: p });
        return;
      }
      st.turn = 1 - p;
      if (twoHumans) {
        st.cover = st.turn; reveal = true; busy = true;
        ctx.save(st); draw();
        ctx.turn(st.turn); ctx.note('Pass to ' + P[st.turn].name);
        ctx.later(function () { reveal = false; busy = false; if (!done) draw(); }, 1500);
      } else {
        ctx.save(st); draw();
        ctx.turn(st.turn);
        schedule();
      }
    }

    function afterReady(i) {
      st.ready[i] = true;
      var nx = st.ready[0] ? (st.ready[1] ? -1 : 1) : 0;
      if (nx >= 0) {
        st.setupFor = nx;
        if (twoHumans) { st.cover = nx; ctx.note('Pass to ' + P[nx].name); }
        ctx.turn(nx);
      } else {
        st.phase = 'play'; st.turn = 0; st.setupFor = -1; msg = '';
        if (twoHumans) { st.cover = 0; ctx.note('Pass to ' + P[0].name); } else ctx.note('');
        ctx.turn(0);
      }
      ctx.save(st); draw(); schedule();
    }

    root.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-act],[data-i]') : null;
      if (!t || done) return;
      var act = t.getAttribute('data-act');
      if (act === 'cover') {
        if (busy) return;
        st.cover = null; ctx.note('');
        ctx.save(st); draw();
        ctx.turn(st.phase === 'setup' ? st.setupFor : st.turn);
        schedule();
      } else if (act === 'shuffle' && st.phase === 'setup') {
        st.ships[st.setupFor] = placeFleet(); ctx.save(st); draw();
      } else if (act === 'ready' && st.phase === 'setup') {
        afterReady(st.setupFor);
      } else if (t.hasAttribute('data-i') && st.phase === 'play' && !P[st.turn].ai) {
        fire(+t.getAttribute('data-i'));
      }
    });

    var onResize = function () { if (!done || st.phase === 'over') draw(); };
    window.addEventListener('resize', onResize);

    if (st.phase === 'over') { done = true; draw(); ctx.end({ winner: st.last ? 1 - st.last.t : 0 }); }
    else {
      draw();
      ctx.turn(st.phase === 'setup' ? st.setupFor : st.turn);
      if (st.cover != null) ctx.note('Pass to ' + P[st.cover].name);
      schedule();
    }

    return {
      destroy: function () { done = true; window.removeEventListener('resize', onResize); },
      canUndo: function () { return false; },
      undo: function () { }
    };
  }

  PG && PG.register({
    id: 'sea', name: 'Sea battle', blurb: 'Find and sink the hidden fleet', ages: '7+',
    players: [2, 2], ai: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 15l2 4h14l2-4z"/><path d="M12 15V5l5 7"/><path d="M12 8l-4 4"/><path d="M3 21c2 0 2-1 4.5-1s2.5 1 4.5 1 2.5-1 4.5-1 2.5 1 4.5 1" stroke-width="1.2"/></svg>',
    create: create
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { FLEET: FLEET, placeFleet: placeFleet, newGame: newGame, shoot: shoot, aiShot: aiShot };
  }
})();
