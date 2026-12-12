/* Four in a row — 7 columns x 6 rows. Tap a column to drop a disc.
   Plugs into the PanelGames contract (see games/core.js). */
(function () {
  'use strict';
  var W = 7, H = 6, N = W * H;
  var ORDER = [3, 2, 4, 1, 5, 0, 6];
  var FWD = [[0, 1], [1, 0], [1, 1], [1, -1]];

  function newBoard() { var b = []; for (var i = 0; i < N; i++) b.push(null); return b; }
  function rowFor(b, c) { for (var r = H - 1; r >= 0; r--) if (b[r * W + c] == null) return r; return -1; }

  /* the run of 4+ discs through idx belonging to p, or null */
  function lineAt(b, idx, p) {
    var r0 = (idx / W) | 0, c0 = idx % W;
    for (var d = 0; d < 4; d++) {
      var line = [idx];
      for (var s = -1; s <= 1; s += 2) {
        var r = r0 + s * FWD[d][0], c = c0 + s * FWD[d][1];
        while (r >= 0 && r < H && c >= 0 && c < W && b[r * W + c] === p) {
          line.push(r * W + c); r += s * FWD[d][0]; c += s * FWD[d][1];
        }
      }
      if (line.length >= 4) return line;
    }
    return null;
  }
  function findWin(b) {
    for (var i = 0; i < N; i++) if (b[i] != null) {
      var l = lineAt(b, i, b[i]);
      if (l) return { p: b[i], line: l };
    }
    return null;
  }
  function isFull(b) { for (var c = 0; c < W; c++) if (b[c] == null) return false; return true; }

  /* every 4-cell window, for the heuristic */
  var WINDOWS = (function () {
    var out = [];
    for (var r = 0; r < H; r++) for (var c = 0; c < W; c++) for (var d = 0; d < 4; d++) {
      var er = r + 3 * FWD[d][0], ec = c + 3 * FWD[d][1];
      if (er < 0 || er >= H || ec < 0 || ec >= W) continue;
      var w = [];
      for (var k = 0; k < 4; k++) w.push((r + k * FWD[d][0]) * W + c + k * FWD[d][1]);
      out.push(w);
    }
    return out;
  })();

  function evalB(b, p) {
    var s = 0, i, k;
    for (i = 0; i < WINDOWS.length; i++) {
      var w = WINDOWS[i], me = 0, op = 0;
      for (k = 0; k < 4; k++) { var v = b[w[k]]; if (v === p) me++; else if (v != null) op++; }
      if (me && op) continue;
      if (me === 3) s += 5; else if (me === 2) s += 2;
      else if (op === 3) s -= 4; else if (op === 2) s -= 1;
    }
    for (var r = 0; r < H; r++) { var v2 = b[r * W + 3]; if (v2 === p) s += 3; else if (v2 != null) s -= 3; }
    return s;
  }

  /* negamax with alpha-beta; `last` is the cell just played by 1-p */
  function nm(b, p, d, a, beta, last) {
    if (last >= 0 && lineAt(b, last, 1 - p)) return -(1000 + d);
    if (d === 0) return evalB(b, p);
    var any = false, best = -1e9;
    for (var k = 0; k < W; k++) {
      var c = ORDER[k], r = rowFor(b, c);
      if (r < 0) continue;
      any = true;
      var idx = r * W + c;
      b[idx] = p;
      var v = -nm(b, 1 - p, d - 1, -beta, -a, idx);
      b[idx] = null;
      if (v > best) best = v;
      if (best > a) a = best;
      if (a >= beta) break;
    }
    return any ? best : 0;
  }

  function legalCols(b) { var o = []; for (var c = 0; c < W; c++) if (b[c] == null) o.push(c); return o; }
  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }

  function aiMove(b0, me, level) {
    var b = b0.slice(), cols = legalCols(b), i;
    for (i = 0; i < cols.length; i++) {         /* take an immediate win */
      var r = rowFor(b, cols[i]), idx = r * W + cols[i];
      b[idx] = me;
      var w = lineAt(b, idx, me);
      b[idx] = null;
      if (w) return cols[i];
    }
    if (level === 'easy') return pick(cols);
    var depth = level === 'medium' ? 3 : 7, best = -1e9, bestCols = [];
    for (i = 0; i < cols.length; i++) {
      var c = cols[i], rr = rowFor(b, c), ix = rr * W + c;
      b[ix] = me;
      var v = -nm(b, 1 - me, depth - 1, -1e9, 1e9, ix);
      b[ix] = null;
      if (v > best) { best = v; bestCols = [c]; } else if (v === best) bestCols.push(c);
    }
    return pick(bestCols);
  }

  var CSS = '.g-four{height:100%;display:grid;place-items:center}' +
    '.g-four-b{box-sizing:border-box;display:grid;grid-template-columns:repeat(7,1fr);gap:.4rem;padding:.5rem;' +
    'background:var(--card);border:1px solid var(--hair);border-radius:18px;overflow:hidden;' +
    'width:min(100%,calc((100vh - 14rem) * 7 / 6),44rem);aspect-ratio:7/6}' +
    '.g-four-col{display:grid;grid-template-rows:repeat(6,1fr);gap:.4rem;border:0;background:transparent;padding:0;margin:0;cursor:pointer;min-width:0}' +
    '.g-four-col:disabled{cursor:default}' +
    '.g-four-c{position:relative;border-radius:50%;background:var(--card-2)}' +
    '.g-four-c.is-win{box-shadow:0 0 0 .2rem var(--star)}' +
    '.g-four-d{position:absolute;inset:7%;border-radius:50%;box-sizing:border-box;background:var(--c)}' +
    '.g-four-d.r{background:color-mix(in srgb,var(--c) 70%,var(--card));border:max(4px,.28rem) solid var(--c)}' +
    '.g-four-d.drop{animation:g-four-fall calc(.12s + var(--n) * .05s) ease-in}' +
    '@keyframes g-four-fall{from{transform:translateY(calc(var(--n) * -112%))}}' +
    '@media (prefers-reduced-motion: reduce){.g-four-d.drop{animation:none}}';

  function style() {
    if (document.getElementById('g-four-css')) return;
    var s = document.createElement('style'); s.id = 'g-four-css'; s.textContent = CSS;
    document.head.appendChild(s);
  }

  var def = {
    id: 'four', name: 'Four in a row', blurb: 'Line up four discs', ages: '5+',
    players: [2, 2], ai: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8" cy="9" r="1.7"/><circle cx="12" cy="9" r="1.7"/><circle cx="16" cy="9" r="1.7"/><circle cx="8" cy="15" r="1.7"/><circle cx="12" cy="15" r="1.7"/><circle cx="16" cy="15" r="1.7"/></svg>',
    create: function (ctx) {
      style();
      var st = ctx.state || { b: newBoard(), turn: 0, hist: [] };
      var done = false, fx = -1;
      ctx.el.innerHTML = '<div class="g-four"><div class="g-four-b"></div></div>';
      var board = ctx.el.querySelector('.g-four-b');

      function draw(win) {
        var html = '';
        for (var c = 0; c < W; c++) {
          html += '<button class="g-four-col" data-c="' + c + '" aria-label="Column ' + (c + 1) + '"' +
            (done || st.b[c] != null ? ' disabled' : '') + '>';
          for (var r = 0; r < H; r++) {
            var i = r * W + c, v = st.b[i];
            html += '<span class="g-four-c' + (win && win.line.indexOf(i) >= 0 ? ' is-win' : '') + '">';
            if (v != null) {
              html += '<span class="g-four-d' + (v === 1 ? ' r' : '') + (i === fx ? ' drop' : '') +
                '" style="--c:' + ctx.players[v].colour + ';--n:' + (r + 1) + '"></span>';
            }
            html += '</span>';
          }
          html += '</button>';
        }
        board.innerHTML = html;
        fx = -1;
      }

      function next() {
        if (done) return;
        var w = findWin(st.b);
        if (w) { done = true; draw(w); ctx.end({ winner: w.p }); return; }
        if (isFull(st.b)) { done = true; draw(null); ctx.end({ draw: true }); return; }
        draw(null);
        ctx.turn(st.turn);
        var p = ctx.players[st.turn];
        if (p.ai) ctx.later(function () { if (!done) play(aiMove(st.b, st.turn, p.ai)); }, 600);
      }

      function play(c) {
        if (done) return;
        var r = rowFor(st.b, c);
        if (r < 0) return;
        st.hist.push({ b: st.b.slice(), turn: st.turn });
        st.b[r * W + c] = st.turn;
        fx = r * W + c;
        st.turn = 1 - st.turn;
        ctx.save(st);
        next();
      }

      board.addEventListener('click', function (e) {
        var col = e.target.closest('.g-four-col');
        if (!col || done || ctx.players[st.turn].ai) return;
        play(+col.getAttribute('data-c'));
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
          fx = -1;
          ctx.save(st);
          next();
        }
      };
    },
    _t: { newBoard: newBoard, rowFor: rowFor, lineAt: lineAt, findWin: findWin, isFull: isFull, aiMove: aiMove, W: W, H: H }
  };

  window.PanelGames && PanelGames.register(def);
})();
