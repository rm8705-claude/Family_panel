/* Dots and boxes — 5x5 boxes (6x6 dots), two to four players, or the panel
   (see games/core.js for the contract). Finishing a box gives another go. */
(function () {
  'use strict';
  var PG = typeof window !== 'undefined' ? window.PanelGames : null;

  var N = 5, NH = 30, NL = 60, NB = 25, EXACT = 18;
  /* Lines 0..29 are horizontal (row r 0..5, col c 0..4 -> r*5+c);
     lines 30..59 are vertical (row r 0..4, col c 0..5 -> 30+r*6+c). */
  var BOXL = [], LB = [];
  (function () {
    var i, r, c;
    for (i = 0; i < NL; i++) LB.push([]);
    for (r = 0; r < N; r++) for (c = 0; c < N; c++) {
      var b = r * N + c;
      BOXL[b] = [r * N + c, (r + 1) * N + c, NH + r * 6 + c, NH + r * 6 + c + 1];
      for (i = 0; i < 4; i++) LB[BOXL[b][i]].push(b);
    }
  })();

  /* ------------------------------------------------------------- rules */
  function rint(rng, n) { return Math.floor(rng() * n); }
  function pick(a, rng) { return a[rint(rng, a.length)]; }
  function sides(L, b) {
    var k = 0, l = BOXL[b];
    for (var j = 0; j < 4; j++) if (L[l[j]] >= 0) k++;
    return k;
  }
  function fill(n, v) { var a = []; for (var i = 0; i < n; i++) a.push(v); return a; }
  function newState(n) {
    return { n: n, L: fill(NL, -1), B: fill(NB, -1), turn: 0, scores: fill(n, 0), hist: [] };
  }
  function undrawn(L) {
    var a = [];
    for (var l = 0; l < NL; l++) if (L[l] < 0) a.push(l);
    return a;
  }
  function completes(L, l) {
    var k = 0;
    for (var j = 0; j < LB[l].length; j++) if (sides(L, LB[l][j]) === 3) k++;
    return k;
  }
  /* draw line l for the player to move; returns boxes claimed (0 = turn passes) */
  function apply(st, l) {
    var mover = st.turn, got = 0;
    st.L[l] = mover;
    st.hist.push([l, mover]);
    for (var j = 0; j < LB[l].length; j++) {
      var b = LB[l][j];
      if (st.B[b] < 0 && sides(st.L, b) === 4) { st.B[b] = mover; st.scores[mover]++; got++; }
    }
    if (!got) st.turn = (st.turn + 1) % st.n;
    return got;
  }
  function replay(hist, n) {
    var s = newState(n);
    for (var i = 0; i < hist.length; i++) apply(s, hist[i][0]);
    return s;
  }
  function isOver(st) { return st.scores.reduce(function (a, b) { return a + b; }, 0) === NB; }
  function result(st) {
    var top = Math.max.apply(null, st.scores), w = [];
    st.scores.forEach(function (s, i) { if (s === top) w.push(i); });
    return w.length === 1 ? { winner: w[0], scores: st.scores.slice() } : { draw: true, scores: st.scores.slice() };
  }

  /* ---------------------------------------------------------------- AI */
  function safeLines(L) {
    return undrawn(L).filter(function (l) {
      return LB[l].every(function (b) { return sides(L, b) <= 1; });
    });
  }
  /* take every box that can be taken, greedily */
  function greedy(L0) {
    var L = L0.slice(), n = 0, found = true;
    while (found) {
      found = false;
      for (var b = 0; b < NB; b++) {
        if (sides(L, b) !== 3) continue;
        var m = -1;
        for (var j = 0; j < 4; j++) if (L[BOXL[b][j]] < 0) m = BOXL[b][j];
        L[m] = 0; found = true;
        for (var k = 0; k < LB[m].length; k++) if (sides(L, LB[m][k]) === 4) n++;
      }
    }
    return { n: n, L: L };
  }
  function sacrifice(L, all, rng) {
    var best = 99, c = [];
    all.forEach(function (l) {
      var L2 = L.slice(); L2[l] = 0;
      var n = greedy(L2).n;
      if (n < best) { best = n; c = [l]; } else if (n === best) c.push(l);
    });
    return pick(c, rng);
  }
  function mediumPick(L, all, caps, rng) {
    if (caps.length) return pick(caps, rng);
    var safe = safeLines(L);
    if (safe.length) return pick(safe, rng);
    return sacrifice(L, all, rng);
  }

  /* Chains and loops among boxes with exactly two sides drawn. */
  function chainsOf(L) {
    var two = {}, seen = {}, out = [], b;
    for (b = 0; b < NB; b++) if (sides(L, b) === 2) two[b] = true;
    for (b = 0; b < NB; b++) {
      if (!two[b] || seen[b]) continue;
      var comp = [b], stack = [b]; seen[b] = true;
      while (stack.length) {
        var x = stack.pop();
        for (var j = 0; j < 4; j++) {
          var l = BOXL[x][j];
          if (L[l] >= 0) continue;
          for (var k = 0; k < LB[l].length; k++) {
            var y = LB[l][k];
            if (y !== x && two[y] && !seen[y]) { seen[y] = true; comp.push(y); stack.push(y); }
          }
        }
      }
      var cnt = {}, lines = [];
      comp.forEach(function (bx) {
        BOXL[bx].forEach(function (l) {
          if (L[l] >= 0) return;
          if (cnt[l] == null) { cnt[l] = 0; lines.push(l); }
          cnt[l]++;
        });
      });
      var shared = lines.filter(function (l) { return cnt[l] > 1; });
      var ends = lines.filter(function (l) { return cnt[l] === 1; });
      out.push({ n: comp.length, loop: ends.length === 0, lines: lines, shared: shared, ends: ends });
    }
    return out;
  }
  function openLine(c) {
    if (c.loop) return c.lines[0];
    if (c.n === 2) return c.shared[0];
    return c.ends[0];
  }
  /* Net score (mover minus other) for the player who has to open a chain,
     when only chains/loops are left and both sides play the control game. */
  var VMEMO = {};
  function canDecline(c) { return c.loop ? c.n >= 4 : c.n >= 3; }
  function openValue(c, r) {
    var take = -c.n - r;
    if (!canDecline(c)) return take;
    return Math.min(take, (c.loop ? 8 : 4) - c.n + r);
  }
  function V(S) {
    if (!S.length) return 0;
    var key = S.map(function (c) { return (c.loop ? 'L' : 'C') + c.n; }).sort().join(',');
    if (VMEMO[key] != null) return VMEMO[key];
    var best = -999;
    for (var i = 0; i < S.length; i++) {
      var rest = S.slice(0, i).concat(S.slice(i + 1));
      var v = openValue(S[i], V(rest));
      if (v > best) best = v;
    }
    VMEMO[key] = best;
    return best;
  }
  function openPick(L, all, rng) {
    var comps = chainsOf(L);
    if (!comps.length) return sacrifice(L, all, rng);
    var best = -999, c = [];
    comps.forEach(function (cp, i) {
      var rest = comps.filter(function (x, j) { return j !== i; });
      var v = openValue(cp, V(rest));
      if (v > best) { best = v; c = [cp]; } else if (v === best) c.push(cp);
    });
    return openLine(pick(c, rng));
  }
  /* The line that hands over the last two boxes of a chain instead of taking them. */
  function declineLine(L) {
    var a = -1, cnt = 0;
    for (var b = 0; b < NB; b++) if (sides(L, b) === 3) { cnt++; a = b; }
    if (cnt !== 1) return -1;
    var m1 = -1;
    for (var j = 0; j < 4; j++) if (L[BOXL[a][j]] < 0) m1 = BOXL[a][j];
    var other = -1;
    LB[m1].forEach(function (x) { if (x !== a) other = x; });
    if (other < 0 || sides(L, other) !== 2) return -1;
    for (j = 0; j < 4; j++) if (L[BOXL[other][j]] < 0 && BOXL[other][j] !== m1) return BOXL[other][j];
    return -1;
  }
  /* Exact search over the lines still to draw (two players). */
  function exactPick(L, all, rng) {
    var k = all.length, bit = {}, i, j;
    for (i = 0; i < k; i++) bit[all[i]] = i;
    var bm = {}, lb = [];
    for (var b = 0; b < NB; b++) {
      if (sides(L, b) >= 4) continue;
      var m = 0;
      for (j = 0; j < 4; j++) if (L[BOXL[b][j]] < 0) m |= 1 << bit[BOXL[b][j]];
      bm[b] = m;
    }
    for (i = 0; i < k; i++) lb.push(LB[all[i]]);
    var full = (1 << k) - 1, memo = new Int8Array(1 << k);
    for (i = 0; i < memo.length; i++) memo[i] = -128;
    function val(mask, i) {
      var m2 = mask | (1 << i), c = 0;
      for (var q = 0; q < lb[i].length; q++) { var mm = bm[lb[i][q]]; if ((m2 & mm) === mm) c++; }
      return c ? c + solve(m2) : -solve(m2);
    }
    function solve(mask) {
      if (mask === full) return 0;
      var v = memo[mask];
      if (v !== -128) return v;
      var best = -100;
      for (var q = 0; q < k; q++) if (!(mask & (1 << q))) { var x = val(mask, q); if (x > best) best = x; }
      memo[mask] = best;
      return best;
    }
    var top = -100, c = [];
    for (i = 0; i < k; i++) {
      var x = val(0, i);
      if (x > top) { top = x; c = [all[i]]; } else if (x === top) c.push(all[i]);
    }
    return pick(c, rng);
  }
  function hardPick(L, all, caps, rng) {
    if (all.length <= EXACT) return exactPick(L, all, rng);
    if (caps.length) {
      var g = greedy(L);
      if (g.n === 2 && safeLines(g.L).length === 0) {
        var d = declineLine(L);
        if (d >= 0) {
          var S = chainsOf(g.L);
          if (S.length && V(S) < -2) return d;
        }
      }
      return pick(caps, rng);
    }
    var safe = safeLines(L);
    if (safe.length) return pick(safe, rng);
    return openPick(L, all, rng);
  }
  /* level: 'easy' | 'medium' | 'hard' */
  function aiPick(st, level, rng) {
    rng = rng || Math.random;
    var L = st.L, all = undrawn(L);
    var caps = all.filter(function (l) { return completes(L, l) > 0; });
    if (level === 'easy') return pick(caps.length ? caps : all, rng);
    if (level === 'medium' || st.n !== 2) return mediumPick(L, all, caps, rng);
    return hardPick(L, all, caps, rng);
  }

  /* ---------------------------------------------------------------- UI */
  var S = 100, P = 36, VB = 5 * S + 2 * P;
  var CSS = '.g-dots{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.6rem}' +
    '.g-dots-s{display:flex;gap:.5rem;flex-wrap:wrap;justify-content:center}' +
    '.g-dots-p{display:flex;align-items:center;gap:.45rem;padding:.35rem .8rem;border-radius:999px;background:var(--card-2);color:var(--ink);font-weight:600;border:2px solid transparent}' +
    '.g-dots-p.is-on{border-color:var(--c)}' +
    '.g-dots-p i{width:.8rem;height:.8rem;border-radius:50%;background:var(--c);flex:none}' +
    '.g-dots-p b{font-size:1.15em;min-width:1.2ch;text-align:center}' +
    '.g-dots-b{width:var(--sz,min(100%,calc(100vh - 16rem),40rem));aspect-ratio:1;height:auto;display:block;touch-action:manipulation}' +
    '.g-dots-b text{font:700 46px system-ui,sans-serif;text-anchor:middle;dominant-baseline:central;pointer-events:none}' +
    '.g-dots-b .ln{stroke:var(--hair);stroke-width:7;stroke-linecap:round}' +
    '.g-dots-b .on{stroke-width:13;animation:g-dots-in .18s ease-out}' +
    '.g-dots-b .last{stroke-width:17}' +
    '.g-dots-b .e{cursor:pointer}' +
    '.g-dots-b .e:hover .ln{stroke:var(--ink-3)}' +
    '.g-dots-b .hit{fill:transparent}' +
    '.g-dots-b .dot{fill:var(--ink-2)}' +
    '@keyframes g-dots-in{from{opacity:.3}}' +
    '@media (prefers-reduced-motion: reduce){.g-dots-b .on{animation:none}}';

  function style() {
    if (document.getElementById('g-dots-css')) return;
    var s = document.createElement('style'); s.id = 'g-dots-css'; s.textContent = CSS;
    document.head.appendChild(s);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function create(ctx) {
    style();
    var n = ctx.players.length;
    var st = ctx.state && ctx.state.L ? ctx.state : newState(n);
    var done = false;
    ctx.el.innerHTML = '<div class="g-dots"><div class="g-dots-s"></div><svg class="g-dots-b" viewBox="0 0 ' + VB + ' ' + VB + '"></svg></div>';
    var wrap = ctx.el.firstChild, bar = wrap.firstChild, svg = wrap.lastChild;

    function initial(i) { var p = ctx.players[i]; return p.ai ? 'P' : String(p.name || '?').charAt(0).toUpperCase(); }
    function tint(i) { return 'color-mix(in srgb,' + ctx.players[i].colour + ' 24%,var(--card))'; }

    function fit() {
      var w = ctx.el.clientWidth, h = ctx.el.clientHeight;
      if (!w || !h) return;
      var sz = Math.max(160, Math.min(w, h - 64, 640));
      wrap.style.setProperty('--sz', sz + 'px');
    }

    function draw() {
      var s = '', b, l, r, c, x, y, col;
      var last = st.hist.length ? st.hist[st.hist.length - 1][0] : -1;
      for (b = 0; b < NB; b++) {
        if (st.B[b] < 0) continue;
        r = Math.floor(b / N); c = b % N;
        x = P + c * S; y = P + r * S;
        s += '<rect x="' + x + '" y="' + y + '" width="' + S + '" height="' + S + '" style="fill:' + tint(st.B[b]) + '"/>' +
          '<text x="' + (x + S / 2) + '" y="' + (y + S / 2) + '" style="fill:' + esc(ctx.players[st.B[b]].colour) + '">' + esc(initial(st.B[b])) + '</text>';
      }
      for (l = 0; l < NL; l++) {
        var x1, y1, x2, y2, hx, hy, hw, hh;
        if (l < NH) {
          r = Math.floor(l / 5); c = l % 5;
          x1 = P + c * S; y1 = P + r * S; x2 = x1 + S; y2 = y1;
          hx = x1 + 15; hy = y1 - 36; hw = S - 30; hh = 72;
        } else {
          r = Math.floor((l - NH) / 6); c = (l - NH) % 6;
          x1 = P + c * S; y1 = P + r * S; x2 = x1; y2 = y1 + S;
          hx = x1 - 36; hy = y1 + 15; hw = 72; hh = S - 30;
        }
        if (st.L[l] >= 0) {
          s += '<line class="ln on' + (l === last ? ' last' : '') + '" x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 +
            '" style="stroke:' + esc(ctx.players[st.L[l]].colour) + '"/>';
        } else {
          s += '<g class="e" data-l="' + l + '"><line class="ln" x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 +
            '"/><rect class="hit" x="' + hx + '" y="' + hy + '" width="' + hw + '" height="' + hh + '"/></g>';
        }
      }
      for (r = 0; r < 6; r++) for (c = 0; c < 6; c++)
        s += '<circle class="dot" cx="' + (P + c * S) + '" cy="' + (P + r * S) + '" r="9"/>';
      svg.innerHTML = s;
      bar.innerHTML = ctx.players.map(function (p, i) {
        return '<span class="g-dots-p' + (i === st.turn && !done ? ' is-on' : '') + '" style="--c:' + esc(p.colour) + '"><i></i>' +
          esc(p.name) + ' <b>' + st.scores[i] + '</b></span>';
      }).join('');
    }

    function next(got) {
      draw();
      if (isOver(st)) { done = true; ctx.note(''); ctx.end(result(st)); return; }
      ctx.note(got ? 'Extra turn' : '');
      ctx.turn(st.turn);
      var p = ctx.players[st.turn];
      if (p.ai) ctx.later(function () { if (!done) play(aiPick(st, p.ai)); }, got ? 450 : 600);
    }

    function play(l) {
      if (done || st.L[l] >= 0) return;
      var got = apply(st, l);
      ctx.save(st);
      next(got);
    }

    svg.addEventListener('click', function (e) {
      var g = e.target.closest ? e.target.closest('[data-l]') : null;
      if (!g || done || ctx.players[st.turn].ai) return;
      play(+g.getAttribute('data-l'));
    });

    var onResize = function () { fit(); };
    window.addEventListener('resize', onResize);
    fit();
    next(false);

    return {
      destroy: function () { done = true; window.removeEventListener('resize', onResize); },
      canUndo: function () {
        return !done && !ctx.players[st.turn].ai &&
          st.hist.some(function (h) { return !ctx.players[h[1]].ai; });
      },
      undo: function () {
        var h = st.hist.slice();
        while (h.length) { var e = h.pop(); if (!ctx.players[e[1]].ai) break; }
        st = replay(h, n);
        ctx.save(st);
        next(false);
      }
    };
  }

  PG && PG.register({
    id: 'dots', name: 'Dots and boxes', blurb: 'Close the most boxes', ages: '6+',
    players: [2, 4], ai: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="5" cy="5" r="1" fill="currentColor"/><circle cx="12" cy="5" r="1" fill="currentColor"/><circle cx="19" cy="5" r="1" fill="currentColor"/><circle cx="5" cy="12" r="1" fill="currentColor"/><circle cx="19" cy="12" r="1" fill="currentColor"/><circle cx="5" cy="19" r="1" fill="currentColor"/><circle cx="12" cy="19" r="1" fill="currentColor"/><circle cx="19" cy="19" r="1" fill="currentColor"/><path d="M5 5h7M12 5v7M5 12h7M5 12v7M12 12h7"/></svg>',
    create: create
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { newState: newState, apply: apply, replay: replay, aiPick: aiPick, isOver: isOver, result: result, undrawn: undrawn };
  }
})();
