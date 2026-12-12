/* Noughts and crosses — the reference game for the PanelGames contract
   (see games/core.js). Two players, or one against the panel. */
(function () {
  'use strict';
  var LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];

  function winner(b) {
    for (var i = 0; i < LINES.length; i++) {
      var l = LINES[i];
      if (b[l[0]] != null && b[l[0]] === b[l[1]] && b[l[1]] === b[l[2]]) return { p: b[l[0]], line: l };
    }
    return null;
  }
  function full(b) { return b.every(function (x) { return x != null; }); }

  /* minimax: +10 for a win by `me`, -10 for a loss, depth-adjusted */
  function best(b, me) {
    function score(bb, turn, depth) {
      var w = winner(bb);
      if (w) return w.p === me ? 10 - depth : depth - 10;
      if (full(bb)) return 0;
      var top = turn === me ? -99 : 99;
      for (var i = 0; i < 9; i++) if (bb[i] == null) {
        bb[i] = turn;
        var s = score(bb, 1 - turn, depth + 1);
        bb[i] = null;
        top = turn === me ? Math.max(top, s) : Math.min(top, s);
      }
      return top;
    }
    var pick = [], top = -99;
    for (var i = 0; i < 9; i++) if (b[i] == null) {
      b[i] = me;
      var s = score(b, 1 - me, 1);
      b[i] = null;
      if (s > top) { top = s; pick = [i]; } else if (s === top) pick.push(i);
    }
    return pick[Math.floor(Math.random() * pick.length)];
  }

  function aiMove(b, me, level) {
    var free = [];
    for (var i = 0; i < 9; i++) if (b[i] == null) free.push(i);
    var rnd = free[Math.floor(Math.random() * free.length)];
    if (level === 'easy') return Math.random() < 0.25 ? best(b, me) : rnd;
    if (level === 'medium') return Math.random() < 0.7 ? best(b, me) : rnd;
    return best(b, me);
  }

  var MARK = [
    '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="30" fill="none" stroke="currentColor" stroke-width="10"/></svg>',
    '<svg viewBox="0 0 100 100"><path d="M24 24L76 76M76 24L24 76" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round"/></svg>'
  ];

  var CSS = '.g-ttt{height:100%;display:grid;place-items:center}' +
    '.g-ttt-b{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;width:min(100%,calc(100vh - 14rem),36rem);aspect-ratio:1}' +
    '.g-ttt-c{border:0;border-radius:18px;background:var(--card);box-shadow:0 0 0 1px var(--hair);display:grid;place-items:center;padding:16%;cursor:pointer}' +
    '.g-ttt-c svg{width:100%;height:100%}' +
    '.g-ttt-c.is-win{background:color-mix(in srgb,var(--c) 18%,var(--card))}' +
    '.g-ttt-c .mk{width:100%;height:100%;display:block;animation:g-ttt-in .2s ease-out}' +
    '@keyframes g-ttt-in{from{transform:scale(.6);opacity:0}}' +
    '@media (prefers-reduced-motion: reduce){.g-ttt-c .mk{animation:none}}';

  function style() {
    if (document.getElementById('g-ttt-css')) return;
    var s = document.createElement('style'); s.id = 'g-ttt-css'; s.textContent = CSS;
    document.head.appendChild(s);
  }

  window.PanelGames && PanelGames.register({
    id: 'ttt', name: 'Noughts and crosses', blurb: 'Three in a row wins', ages: '4+',
    players: [2, 2], ai: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/></svg>',
    create: function (ctx) {
      style();
      var st = ctx.state || { b: [null, null, null, null, null, null, null, null, null], turn: 0, hist: [] };
      var done = false;
      ctx.el.innerHTML = '<div class="g-ttt"><div class="g-ttt-b"></div></div>';
      var board = ctx.el.querySelector('.g-ttt-b');

      function draw(win) {
        board.innerHTML = st.b.map(function (v, i) {
          var c = v == null ? '' : ctx.players[v].colour;
          return '<button class="g-ttt-c' + (win && win.line.indexOf(i) >= 0 ? ' is-win' : '') + '" data-i="' + i + '"' +
            (c ? ' style="color:' + c + ';--c:' + c + '"' : '') + ' aria-label="Square ' + (i + 1) + '">' +
            (v == null ? '' : '<span class="mk">' + MARK[v] + '</span>') + '</button>';
        }).join('');
      }

      function next() {
        var w = winner(st.b);
        draw(w);
        if (w) { done = true; ctx.end({ winner: w.p }); return; }
        if (full(st.b)) { done = true; ctx.end({ draw: true }); return; }
        ctx.turn(st.turn);
        var p = ctx.players[st.turn];
        if (p.ai) ctx.later(function () { play(aiMove(st.b, st.turn, p.ai)); }, 600);
      }

      function play(i) {
        if (done || st.b[i] != null) return;
        st.hist.push(i);
        st.b[i] = st.turn;
        st.turn = 1 - st.turn;
        ctx.save(st);
        next();
      }

      board.addEventListener('click', function (e) {
        var c = e.target.closest('.g-ttt-c');
        if (!c || ctx.players[st.turn].ai) return;
        play(+c.getAttribute('data-i'));
      });

      next();
      return {
        destroy: function () { done = true; },
        canUndo: function () {
          return !done && st.hist.length > 0 && ctx.players.some(function (p) { return !p.ai; }) && !ctx.players[st.turn].ai;
        },
        undo: function () {
          /* back to the last human move: against the panel that is two plies */
          var n = ctx.players.some(function (p) { return p.ai; }) ? 2 : 1;
          while (n-- > 0 && st.hist.length) {
            st.b[st.hist.pop()] = null;
            st.turn = 1 - st.turn;
          }
          ctx.save(st);
          next();
        }
      };
    }
  });
})();
