/* Snakes and ladders — roll, climb, slide, first to 100 wins.
   2 to 4 players; a panel seat just rolls for itself (no skill, so all levels play alike).
   Rules live in pure functions (bottom of the file exports them for tests). */
(function () {
  'use strict';

  var LADDERS = { 1: 38, 4: 14, 9: 31, 21: 42, 28: 84, 36: 44, 51: 67, 71: 91 };
  var SNAKES = { 16: 6, 47: 26, 49: 11, 62: 19, 64: 60, 87: 24, 93: 73, 98: 78 };
  var JUMPS = {};
  Object.keys(LADDERS).forEach(function (k) { JUMPS[k] = LADDERS[k]; });
  Object.keys(SNAKES).forEach(function (k) { JUMPS[k] = SNAKES[k]; });

  /* ----------------------------------------------------------- pure rules */
  /* centre of square n (1..100) in a 100x100 board, bottom-left start, zig-zag */
  function centre(n) {
    var n0 = n - 1, row = Math.floor(n0 / 10), c = n0 % 10, col = row % 2 === 0 ? c : 9 - c;
    return { x: (col + 0.5) * 10, y: (9 - row + 0.5) * 10 };
  }

  /* Walk `roll` squares from `pos`. Past 100 the token walks back the extra
     squares (so 98 + 5 ends on 97). Only exactly 100 wins. */
  function planMove(pos, roll) {
    var path = [], p = pos, dir = 1, bounced = false;
    for (var s = 0; s < roll; s++) {
      if (p === 100) { dir = -1; bounced = true; }
      p += dir; path.push(p);
    }
    var jump = JUMPS[p] != null ? { from: p, to: JUMPS[p] } : null;
    var end = jump ? jump.to : p;
    return { path: path, landed: p, jump: jump, end: end, bounced: bounced, need: 100 - pos, win: end === 100 };
  }

  /* apply a finished roll to a state (positions + whose turn); returns the plan */
  function applyRoll(st, roll) {
    var p = st.turn, plan = planMove(st.pos[p], roll);
    st.pos[p] = plan.end; st.last = roll;
    if (plan.win) return plan;
    if (roll !== 6) st.turn = (st.turn + 1) % st.pos.length;
    return plan;
  }
  function newState(n) {
    var pos = []; for (var i = 0; i < n; i++) pos.push(0);
    return { pos: pos, turn: 0, last: 1 };
  }
  function valid(s, n) {
    return !!(s && Array.isArray(s.pos) && s.pos.length === n && typeof s.turn === 'number' && s.turn >= 0 && s.turn < n &&
      s.pos.every(function (x) { return typeof x === 'number' && x >= 0 && x <= 100; }));
  }

  /* ------------------------------------------------------------- artwork */
  function f1(v) { return (Math.round(v * 10) / 10).toString(); }

  function ladderSvg(a, b, k) {
    var A = centre(a), B = centre(b), dx = B.x - A.x, dy = B.y - A.y, len = Math.sqrt(dx * dx + dy * dy);
    var ux = dx / len, uy = dy / len, px = -uy * 1.7, py = ux * 1.7;
    var rail = ['#B9772E', '#A5662A'][k % 2], rung = ['#E3AC4B', '#D99A3E'][k % 2];
    var out = '<g stroke-linecap="round">' +
      '<path d="M' + f1(A.x + px) + ' ' + f1(A.y + py) + 'L' + f1(B.x + px) + ' ' + f1(B.y + py) +
      'M' + f1(A.x - px) + ' ' + f1(A.y - py) + 'L' + f1(B.x - px) + ' ' + f1(B.y - py) + '" stroke="' + rail + '" stroke-width="1.3" fill="none"/>';
    var n = Math.max(2, Math.floor(len / 4.2)), d = '';
    for (var i = 1; i <= n; i++) {
      var t = (i - 0.5) / n, cx = A.x + dx * t, cy = A.y + dy * t;
      d += 'M' + f1(cx + px) + ' ' + f1(cy + py) + 'L' + f1(cx - px) + ' ' + f1(cy - py);
    }
    return out + '<path d="' + d + '" stroke="' + rung + '" stroke-width="1" fill="none"/></g>';
  }

  var SNAKE_COL = [['#2E9E4F', '#1B6B34'], ['#8E5BD6', '#5E348F'], ['#E0762B', '#A04E14'], ['#E04F8B', '#9A2A5B']];
  function snakeSvg(head, tail, k) {
    var H = centre(head), T = centre(tail), dx = T.x - H.x, dy = T.y - H.y, len = Math.sqrt(dx * dx + dy * dy);
    var ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
    var waves = Math.max(1.5, len / 16), segs = 30, pts = [];
    for (var i = 0; i <= segs; i++) {
      var t = i / segs, off = 2.3 * Math.sin(t * waves * 2 * Math.PI) * Math.min(1, t * 6) * (1 - 0.5 * t);
      pts.push((i ? 'L' : 'M') + f1(H.x + dx * t + nx * off) + ' ' + f1(H.y + dy * t + ny * off));
    }
    var d = pts.join(''), col = SNAKE_COL[k % SNAKE_COL.length];
    var ex = H.x - ux * 1.0, ey = H.y - uy * 1.0;
    return '<g stroke-linecap="round" stroke-linejoin="round" fill="none">' +
      '<path d="' + d + '" stroke="' + col[1] + '" stroke-width="3.6"/>' +
      '<path d="' + d + '" stroke="' + col[0] + '" stroke-width="2.4"/>' +
      '<path d="' + d + '" stroke="#fff" stroke-opacity=".35" stroke-width="1" stroke-dasharray="1.2 2.6"/>' +
      '<path d="M' + f1(H.x - ux * 2.4) + ' ' + f1(H.y - uy * 2.4) + 'L' + f1(H.x - ux * 4.4) + ' ' + f1(H.y - uy * 4.4) + '" stroke="#E5383B" stroke-width=".7"/></g>' +
      '<circle cx="' + f1(H.x) + '" cy="' + f1(H.y) + '" r="2.7" fill="' + col[0] + '" stroke="' + col[1] + '" stroke-width=".8"/>' +
      '<circle cx="' + f1(ex + nx * 1.2) + '" cy="' + f1(ey + ny * 1.2) + '" r=".85" fill="#fff"/><circle cx="' + f1(ex - nx * 1.2) + '" cy="' + f1(ey - ny * 1.2) + '" r=".85" fill="#fff"/>' +
      '<circle cx="' + f1(ex + nx * 1.2) + '" cy="' + f1(ey + ny * 1.2) + '" r=".4" fill="#222"/><circle cx="' + f1(ex - nx * 1.2) + '" cy="' + f1(ey - ny * 1.2) + '" r=".4" fill="#222"/>';
  }

  function artSvg() {
    var s = '', k = 0;
    Object.keys(LADDERS).forEach(function (a) { s += ladderSvg(+a, LADDERS[a], k++); });
    k = 0;
    Object.keys(SNAKES).forEach(function (a) { s += snakeSvg(+a, SNAKES[a], k++); });
    return s;
  }

  var PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  function dieHtml(v) {
    var h = '';
    for (var i = 0; i < 9; i++) h += '<i' + (PIPS[v].indexOf(i) >= 0 ? ' class="on"' : '') + '></i>';
    return h;
  }

  /* -------------------------------------------------------------- styling */
  var CSS = '.g-snakes{height:100%;display:flex;align-items:center;justify-content:center;gap:14px}' +
    '.g-snakes-board{position:relative;flex:none;border-radius:12px;overflow:hidden;background:var(--card-2);border:2px solid var(--hair);box-sizing:border-box}' +
    '.g-snakes-grid{position:absolute;inset:0;display:grid;grid-template-columns:repeat(10,1fr);grid-template-rows:repeat(10,1fr)}' +
    '.g-snakes-grid div{position:relative;color:var(--ink-3);line-height:1;padding:.25em .3em;box-sizing:border-box}' +
    '.g-snakes-grid div.alt{background:color-mix(in srgb,var(--ink-3) 14%,transparent)}' +
    '.g-snakes-grid div.end{background:color-mix(in srgb,var(--star) 45%,transparent);color:var(--ink);font-weight:700}' +
    '.g-snakes-art,.g-snakes-tk{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}' +
    '.g-snakes-tk div{position:absolute;width:5.8%;aspect-ratio:1;border-radius:50%;transform:translate(-50%,-50%);display:grid;place-items:center;' +
    'background:var(--c);color:#fff;font-weight:700;font-size:1.2em;border:2px solid #fff;box-sizing:border-box;text-shadow:0 1px 1px rgba(0,0,0,.45);' +
    'box-shadow:0 1px 3px rgba(0,0,0,.4);transition:left .1s linear,top .1s linear}' +
    '.g-snakes-tk div.is-turn{z-index:2}' +
    '.g-snakes.is-red .g-snakes-tk div{transition:none}' +
    '.g-snakes-side{display:flex;flex-direction:column;gap:12px;min-width:0;flex:none}' +
    '.g-snakes-roll{display:flex;align-items:center;justify-content:center;gap:16px;min-height:72px;border:0;border-radius:18px;background:var(--ink);color:var(--card);font-size:1.7rem;font-weight:700;cursor:pointer;padding:8px 16px}' +
    '.g-snakes-roll:disabled{opacity:.45;cursor:default}' +
    '.g-snakes-die{display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);width:54px;height:54px;padding:7px;box-sizing:border-box;border-radius:12px;background:#fff;gap:2px}' +
    '.g-snakes-die i{display:block;place-self:center;width:9px;height:9px;border-radius:50%}' +
    '.g-snakes-die i.on{background:#222}' +
    '.g-snakes-die.is-rolling{animation:g-snakes-wob .14s linear infinite}' +
    '@keyframes g-snakes-wob{0%{transform:rotate(-10deg)}50%{transform:rotate(10deg) scale(1.06)}100%{transform:rotate(-10deg)}}' +
    '.g-snakes.is-red .g-snakes-die.is-rolling{animation:none}' +
    '.g-snakes-pl{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}' +
    '.g-snakes-p{display:flex;align-items:center;gap:10px;min-height:44px;padding:4px 12px 4px 6px;border-radius:999px;background:var(--card-2);border:2px solid transparent;color:var(--ink);min-width:0}' +
    '.g-snakes-p.is-turn{border-color:var(--c)}' +
    '.g-snakes-p i{flex:none;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;font-style:normal;font-weight:700;color:#fff;background:var(--c);text-shadow:0 1px 1px rgba(0,0,0,.4)}' +
    '.g-snakes-p b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}' +
    '.g-snakes-p span{color:var(--ink-2);font-size:.9em;white-space:nowrap}';

  function style() {
    if (document.getElementById('g-snakes-css')) return;
    var s = document.createElement('style'); s.id = 'g-snakes-css'; s.textContent = CSS;
    document.head.appendChild(s);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function initial(n) { return String(n || '?').trim().charAt(0).toUpperCase() || '?'; }

  if (typeof window !== 'undefined' && window.PanelGames) PanelGames.register({
    id: 'snakes', name: 'Snakes and ladders', blurb: 'Climb ladders, dodge snakes', ages: '4+',
    players: [2, 4], ai: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3l-1 18M12 3l-1 18M4.6 8h7.4M4.2 13h7.4M3.9 18h7.4M19 3c-3 2.3 3 4.3 0 6.6s3 4.3 0 6.6"/><circle cx="19" cy="19" r="1.4"/></svg>',
    create: function (ctx) {
      style();
      var n = ctx.players.length;
      var st = valid(ctx.state, n) ? ctx.state : newState(n);
      var shown = st.pos.slice();
      var dead = false, busy = false, over = false;

      var cells = '';
      for (var r = 9; r >= 0; r--) for (var c = 0; c < 10; c++) {
        var num = r * 10 + (r % 2 === 0 ? c : 9 - c) + 1;
        cells += '<div class="' + (num === 100 ? 'end' : ((r + c) % 2 ? 'alt' : '')) + '">' + num + '</div>';
      }
      ctx.el.innerHTML = '<div class="g-snakes' + (ctx.reduced ? ' is-red' : '') + '">' +
        '<div class="g-snakes-board"><div class="g-snakes-grid">' + cells + '</div>' +
        '<svg class="g-snakes-art" viewBox="0 0 100 100" preserveAspectRatio="none">' + artSvg() + '</svg>' +
        '<div class="g-snakes-tk"></div></div>' +
        '<div class="g-snakes-side"><button class="g-snakes-roll"><span class="g-snakes-die"></span><span>Roll</span></button>' +
        '<div class="g-snakes-pl"></div></div></div>';
      var root = ctx.el.firstChild, board = root.children[0], tk = board.querySelector('.g-snakes-tk');
      var side = root.children[1], btn = side.children[0], die = btn.querySelector('.g-snakes-die'), list = side.children[1];
      var toks = ctx.players.map(function (p) {
        var t = document.createElement('div');
        t.style.setProperty('--c', p.colour); t.textContent = initial(p.name);
        tk.appendChild(t); return t;
      });

      function setDie(v) { die.innerHTML = dieHtml(v); die.setAttribute('aria-label', 'Dice ' + v); }
      var SLOTS = [[-2.4, -2.4], [2.4, -2.4], [-2.4, 2.4], [2.4, 2.4]];
      function paintTokens() {
        var groups = {};
        shown.forEach(function (p, i) { if (p > 0) (groups[p] = groups[p] || []).push(i); });
        toks.forEach(function (t, i) {
          if (shown[i] <= 0) { t.style.display = 'none'; return; }
          var g = groups[shown[i]], c = centre(shown[i]), dx = 0, dy = 0;
          if (g.length > 1) { var s = SLOTS[g.indexOf(i) % 4]; dx = s[0]; dy = s[1]; }
          t.style.display = '';
          t.style.left = (c.x + dx) + '%'; t.style.top = (c.y + dy) + '%';
          t.classList.toggle('is-turn', i === st.turn);
        });
      }
      function paintList() {
        list.innerHTML = ctx.players.map(function (p, i) {
          return '<div class="g-snakes-p' + (i === st.turn && !over ? ' is-turn' : '') + '" style="--c:' + esc(p.colour) + '"><i>' +
            esc(initial(p.name)) + '</i><b>' + esc(p.name) + '</b><span>' + (shown[i] ? 'Square ' + shown[i] : 'Start') + '</span></div>';
        }).join('');
      }
      function paintBtn() {
        btn.disabled = busy || over || !!ctx.players[st.turn].ai;
      }
      function paint() { paintTokens(); paintList(); paintBtn(); }

      function layout() {
        if (dead) return;
        var W = ctx.el.clientWidth, H = ctx.el.clientHeight;
        if (!W || !H) return;
        var gap = 14, S, sideW;
        if (W > H) {
          S = Math.floor(Math.min(H, W - gap - 220));
          sideW = Math.min(360, W - S - gap);
          root.style.flexDirection = 'row';
          side.style.width = sideW + 'px';
        } else {
          S = Math.floor(Math.min(W, H - gap - 180));
          root.style.flexDirection = 'column';
          side.style.width = S + 'px';
        }
        S = Math.max(S, 200);
        board.style.width = S + 'px'; board.style.height = S + 'px';
        board.style.fontSize = Math.max(8, S * 0.026) + 'px';
      }
      function onResize() { layout(); }
      window.addEventListener('resize', onResize);

      function finishMove(p, roll, plan) {
        if (dead) return;
        shown[p] = plan.end;
        if (plan.win) {
          over = true; busy = false; paint();
          ctx.end({ winner: p });
          return;
        }
        var again = roll === 6, note = null;
        if (plan.bounced) note = 'Need an exact ' + plan.need;
        else if (again) note = 'Six — roll again';
        else if (!plan.jump) note = '';
        busy = false;
        if (!again) st.turn = (st.turn + 1) % n;
        st.pos[p] = plan.end; st.last = roll;
        ctx.save(st);
        if (note !== null) ctx.note(note);
        ctx.turn(st.turn);
        paint();
        if (ctx.players[st.turn].ai) ctx.later(doRoll, 900);
      }

      function move(p, roll) {
        var plan = planMove(st.pos[p], roll), i = 0;
        if (plan.bounced) ctx.note('Need an exact ' + plan.need);
        function step() {
          if (dead) return;
          if (i < plan.path.length) {
            shown[p] = plan.path[i++];
            paintTokens(); paintList();
            ctx.later(step, 120);
          } else if (plan.jump) {
            ctx.note(plan.jump.to > plan.jump.from ? 'Up the ladder' : 'Down the snake');
            ctx.later(function () {
              if (dead) return;
              shown[p] = plan.jump.to; paintTokens(); paintList();
              ctx.later(function () { finishMove(p, roll, plan); }, 500);
            }, 350);
          } else finishMove(p, roll, plan);
        }
        step();
      }

      function doRoll() {
        if (dead || busy || over) return;
        busy = true; paintBtn();
        var p = st.turn, roll = 1 + Math.floor(Math.random() * 6);
        if (ctx.reduced) {
          setDie(roll);
          ctx.later(function () { move(p, roll); }, 250);
          return;
        }
        die.classList.add('is-rolling');
        var k = 0;
        (function frame() {
          if (dead) return;
          if (k++ < 7) { setDie(1 + Math.floor(Math.random() * 6)); ctx.later(frame, 70); }
          else {
            die.classList.remove('is-rolling'); setDie(roll);
            ctx.later(function () { move(p, roll); }, 350);
          }
        })();
      }

      btn.addEventListener('click', function () {
        if (ctx.players[st.turn].ai) return;
        doRoll();
      });

      setDie(st.last || 1);
      layout();
      ctx.turn(st.turn);
      paint();
      if (ctx.players[st.turn].ai) ctx.later(doRoll, 800);

      return {
        destroy: function () { dead = true; window.removeEventListener('resize', onResize); },
        canUndo: function () { return false; }
      };
    }
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { JUMPS: JUMPS, LADDERS: LADDERS, SNAKES: SNAKES, centre: centre, planMove: planMove, applyRoll: applyRoll, newState: newState, valid: valid, artSvg: artSvg, dieHtml: dieHtml };
  }
})();
