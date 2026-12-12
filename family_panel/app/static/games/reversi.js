/* Reversi — 8x8, standard flipping rules. Plugs into the PanelGames
   contract (see games/core.js). Player 0 moves first. */
(function () {
  'use strict';
  var DIRS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
  var WT = [
    100, -20, 10, 5, 5, 10, -20, 100,
    -20, -50, -2, -2, -2, -2, -50, -20,
    10, -2, 1, 1, 1, 1, -2, 10,
    5, -2, 1, 0, 0, 1, -2, 5,
    5, -2, 1, 0, 0, 1, -2, 5,
    10, -2, 1, 1, 1, 1, -2, 10,
    -20, -50, -2, -2, -2, -2, -50, -20,
    100, -20, 10, 5, 5, 10, -20, 100
  ];
  var CORNERS = [0, 7, 56, 63];

  function newBoard() {
    var b = []; for (var i = 0; i < 64; i++) b.push(null);
    b[27] = 1; b[36] = 1; b[28] = 0; b[35] = 0;
    return b;
  }

  function flipsAt(b, i, p) {
    if (b[i] != null) return [];
    var r = i >> 3, c = i & 7, out = [];
    for (var d = 0; d < 8; d++) {
      var tmp = [], rr = r + DIRS[d][0], cc = c + DIRS[d][1];
      while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && b[rr * 8 + cc] === 1 - p) {
        tmp.push(rr * 8 + cc); rr += DIRS[d][0]; cc += DIRS[d][1];
      }
      if (tmp.length && rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && b[rr * 8 + cc] === p) out = out.concat(tmp);
    }
    return out;
  }
  function moves(b, p) {
    var o = [];
    for (var i = 0; i < 64; i++) {
      if (b[i] != null) continue;
      var f = flipsAt(b, i, p);
      if (f.length) o.push({ i: i, f: f });
    }
    return o;
  }
  function applyMove(b, m, p) {
    var nb = b.slice(); nb[m.i] = p;
    for (var k = 0; k < m.f.length; k++) nb[m.f[k]] = p;
    return nb;
  }
  function count(b) {
    var n = [0, 0];
    for (var i = 0; i < 64; i++) if (b[i] != null) n[b[i]]++;
    return n;
  }

  function evalB(b, p) {
    var s = 0, e = 0;
    for (var i = 0; i < 64; i++) {
      var v = b[i];
      if (v == null) { e++; continue; }
      s += v === p ? WT[i] : -WT[i];
    }
    if (e === 0) { var n = count(b); return (n[p] - n[1 - p]) * 100; }
    s += 6 * (moves(b, p).length - moves(b, 1 - p).length);
    return s;
  }

  function nm(b, p, d, a, beta) {
    var ms = moves(b, p);
    if (!ms.length) {
      if (!moves(b, 1 - p).length) { var n = count(b); return (n[p] - n[1 - p]) * 100; }
      return -nm(b, 1 - p, d - 1, -beta, -a);
    }
    if (d <= 0) return evalB(b, p);
    ms.sort(function (x, y) { return WT[y.i] - WT[x.i]; });
    var best = -1e9;
    for (var k = 0; k < ms.length; k++) {
      var v = -nm(applyMove(b, ms[k], p), 1 - p, d - 1, -beta, -a);
      if (v > best) best = v;
      if (best > a) a = best;
      if (a >= beta) break;
    }
    return best;
  }

  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }

  function aiMove(b, me, level) {
    var ms = moves(b, me);
    if (!ms.length) return null;
    if (level === 'easy') return pick(ms).i;
    var best = -1e9, bs = [], k, v;
    if (level === 'medium') {
      for (k = 0; k < ms.length; k++) {
        v = ms[k].f.length + WT[ms[k].i] / 5 + (CORNERS.indexOf(ms[k].i) >= 0 ? 10 : 0) + Math.random() * 0.5;
        if (v > best) { best = v; bs = [ms[k]]; }
      }
      return bs[0].i;
    }
    var empties = 0;
    for (k = 0; k < 64; k++) if (b[k] == null) empties++;
    var depth = empties <= 7 ? empties + 1 : 4;
    for (k = 0; k < ms.length; k++) {
      v = -nm(applyMove(b, ms[k], me), 1 - me, depth - 1, -1e9, 1e9);
      if (v > best) { best = v; bs = [ms[k]]; } else if (v === best) bs.push(ms[k]);
    }
    return pick(bs).i;
  }

  var CSS = '.g-rev{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.6rem}' +
    '.g-rev-s{display:flex;gap:1.6rem;align-items:center;font-size:1.1rem;color:var(--ink)}' +
    '.g-rev-s span{display:flex;align-items:center;gap:.5rem}' +
    '.g-rev-s b{font-size:1.4rem;min-width:1.6ch}' +
    '.g-rev-s i{width:1.3rem;height:1.3rem;border-radius:50%;box-sizing:border-box;display:block}' +
    '.g-rev-b{box-sizing:border-box;display:grid;grid-template-columns:repeat(8,1fr);grid-template-rows:repeat(8,1fr);gap:3px;padding:4px;' +
    'background:var(--card);border:1px solid var(--hair);border-radius:14px;width:min(100%,calc(100vh - 17rem),40rem);aspect-ratio:1}' +
    '.g-rev-c{position:relative;border:0;padding:0;margin:0;border-radius:8px;background:var(--card-2);min-width:0;min-height:0;cursor:default}' +
    '.g-rev-c.is-legal{cursor:pointer}' +
    '.g-rev-c.is-legal::after{content:"";position:absolute;left:36%;top:36%;width:28%;height:28%;border-radius:50%;background:var(--c);opacity:.55}' +
    '.g-rev-c.is-last{box-shadow:inset 0 0 0 2px var(--star)}' +
    '.g-rev-d{position:absolute;inset:9%;border-radius:50%;box-sizing:border-box;background:var(--c)}' +
    '.g-rev-d.r{background:color-mix(in srgb,var(--c) 70%,var(--card));border:max(3px,.2rem) solid var(--c)}' +
    '.g-rev-d.pop{animation:g-rev-pop .18s ease-out}' +
    '.g-rev-d.flip{animation:g-rev-flip .3s ease-out}' +
    '@keyframes g-rev-pop{from{transform:scale(.4);opacity:0}}' +
    '@keyframes g-rev-flip{0%{transform:scaleX(1)}45%{transform:scaleX(.05)}100%{transform:scaleX(1)}}' +
    '@media (prefers-reduced-motion: reduce){.g-rev-d.pop,.g-rev-d.flip{animation:none}}';

  function style() {
    if (document.getElementById('g-reversi-css')) return;
    var s = document.createElement('style'); s.id = 'g-reversi-css'; s.textContent = CSS;
    document.head.appendChild(s);
  }

  var def = {
    id: 'reversi', name: 'Reversi', blurb: 'Flip your rival’s discs', ages: '7+',
    players: [2, 2], ai: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2.5"/><circle cx="9" cy="9" r="2.8"/><circle cx="15" cy="15" r="2.8" fill="currentColor"/></svg>',
    create: function (ctx) {
      style();
      var st = ctx.state || { b: newBoard(), turn: 0, hist: [] };
      var done = false, fx = null;
      ctx.el.innerHTML = '<div class="g-rev"><div class="g-rev-s"></div><div class="g-rev-b"></div></div>';
      var board = ctx.el.querySelector('.g-rev-b');
      var score = ctx.el.querySelector('.g-rev-s');

      function disc(v, cls) {
        return '<span class="g-rev-d' + (v === 1 ? ' r' : '') + (cls ? ' ' + cls : '') +
          '" style="--c:' + ctx.players[v].colour + '"></span>';
      }

      function draw(ms) {
        var legal = {};
        if (ms && !ctx.players[st.turn].ai && !done) ms.forEach(function (m) { legal[m.i] = 1; });
        var tc = ctx.players[st.turn].colour, html = '';
        for (var i = 0; i < 64; i++) {
          var v = st.b[i], cls = '';
          if (fx && v != null) cls = fx.p === i ? 'pop' : (fx.f.indexOf(i) >= 0 ? 'flip' : '');
          var lg = legal[i] === 1;
          html += '<button class="g-rev-c' + (lg ? ' is-legal' : '') + (fx && fx.p === i ? ' is-last' : '') +
            '" data-i="' + i + '"' + (lg ? ' style="--c:' + tc + '"' : '') + (lg ? '' : ' tabindex="-1"') +
            ' aria-label="Row ' + ((i >> 3) + 1) + ' column ' + ((i & 7) + 1) + '">' +
            (v == null ? '' : disc(v, cls)) + '</button>';
        }
        board.innerHTML = html;
        var n = count(st.b);
        score.innerHTML = [0, 1].map(function (p) {
          return '<span><i style="' + (p === 1
            ? 'background:color-mix(in srgb,' + ctx.players[p].colour + ' 25%,var(--card));border:3px solid ' + ctx.players[p].colour
            : 'background:' + ctx.players[p].colour) + '"></i>' + ctx.players[p].name + ' <b>' + n[p] + '</b></span>';
        }).join('');
        fx = null;
      }

      function finish() {
        done = true;
        draw(null);
        var n = count(st.b);
        if (n[0] === n[1]) ctx.end({ draw: true, scores: n });
        else ctx.end({ winner: n[0] > n[1] ? 0 : 1, scores: n });
      }

      function next() {
        if (done) return;
        var ms = moves(st.b, st.turn);
        if (!ms.length) {
          if (!moves(st.b, 1 - st.turn).length) { finish(); return; }
          ctx.note(ctx.players[st.turn].name + ' has no move — passes');
          st.turn = 1 - st.turn;
          ctx.save(st);
          ms = moves(st.b, st.turn);
        }
        draw(ms);
        ctx.turn(st.turn);
        var p = ctx.players[st.turn];
        if (p.ai) ctx.later(function () {
          if (done) return;
          var i = aiMove(st.b, st.turn, p.ai);
          if (i != null) play(i);
        }, 600);
      }

      function play(i) {
        if (done) return;
        var f = flipsAt(st.b, i, st.turn);
        if (!f.length) return;
        st.hist.push({ b: st.b.slice(), turn: st.turn });
        st.b = applyMove(st.b, { i: i, f: f }, st.turn);
        fx = { p: i, f: f };
        st.turn = 1 - st.turn;
        ctx.note('');
        ctx.save(st);
        next();
      }

      board.addEventListener('click', function (e) {
        var c = e.target.closest('.g-rev-c');
        if (!c || done || ctx.players[st.turn].ai) return;
        play(+c.getAttribute('data-i'));
      });

      next();
      return {
        destroy: function () { done = true; },
        canUndo: function () {
          return !done && !ctx.players[st.turn].ai && st.hist.some(function (h) { return !ctx.players[h.turn].ai; });
        },
        undo: function () {
          while (st.hist.length) {
            var h = st.hist.pop();
            st.b = h.b.slice(); st.turn = h.turn;
            if (!ctx.players[h.turn].ai) break;
          }
          fx = null;
          ctx.note('');
          ctx.save(st);
          next();
        }
      };
    },
    _t: { newBoard: newBoard, moves: moves, applyMove: applyMove, count: count, aiMove: aiMove }
  };

  window.PanelGames && PanelGames.register(def);
})();
