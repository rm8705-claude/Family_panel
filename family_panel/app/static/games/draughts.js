/* Draughts (English rules) — 8x8, compulsory captures, multi-jumps, kings.
   Plugs into the PanelGames contract (see games/core.js).
   Board: 64 cells, 0 empty, 1 man p0, 2 king p0, 3 man p1, 4 king p1.
   Player 0 starts at the bottom and moves up; player 1 moves down. */
(function () {
  'use strict';
  var ALL = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  var UP = [[-1, -1], [-1, 1]], DOWN = [[1, -1], [1, 1]];

  function owner(v) { return v ? (v - 1) >> 1 : -1; }
  function crownRow(p) { return p === 0 ? 0 : 7; }
  function dirsFor(v) { return v % 2 === 0 ? ALL : (owner(v) === 0 ? UP : DOWN); }

  function newBoard() {
    var b = [];
    for (var i = 0; i < 64; i++) {
      var r = i >> 3, c = i & 7, v = 0;
      if ((r + c) % 2 === 1) { if (r < 3) v = 3; else if (r > 4) v = 1; }
      b.push(v);
    }
    return b;
  }

  /* extend a jump chain from pos; returns nothing, pushes maximal chains to out */
  function walk(b, pos, v, path, caps, out) {
    var p = owner(v), king = v % 2 === 0, dirs = dirsFor(v), r = pos >> 3, c = pos & 7;
    for (var d = 0; d < dirs.length; d++) {
      var mr = r + dirs[d][0], mc = c + dirs[d][1], lr = r + 2 * dirs[d][0], lc = c + 2 * dirs[d][1];
      if (lr < 0 || lr > 7 || lc < 0 || lc > 7) continue;
      var m = mr * 8 + mc, l = lr * 8 + lc;
      if (b[m] && owner(b[m]) === 1 - p && caps.indexOf(m) < 0 && b[l] === 0) {
        var np = path.concat(l), nc = caps.concat(m);
        if (!king && lr === crownRow(p)) { out.push({ path: np, caps: nc }); continue; }
        var before = out.length;
        walk(b, l, v, np, nc, out);
        if (out.length === before) out.push({ path: np, caps: nc });
      }
    }
  }

  /* all legal moves for p; captures are compulsory */
  function gen(b, p) {
    var jumps = [], steps = [];
    for (var i = 0; i < 64; i++) {
      var v = b[i];
      if (!v || owner(v) !== p) continue;
      b[i] = 0;
      walk(b, i, v, [i], [], jumps);
      b[i] = v;
      var dirs = dirsFor(v), r = i >> 3, c = i & 7;
      for (var d = 0; d < dirs.length; d++) {
        var rr = r + dirs[d][0], cc = c + dirs[d][1];
        if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
        if (b[rr * 8 + cc] === 0) steps.push({ path: [i, rr * 8 + cc], caps: [] });
      }
    }
    return jumps.length ? jumps : steps;
  }

  function applyMove(b, m) {
    var nb = b.slice(), from = m.path[0], to = m.path[m.path.length - 1], v = nb[from], p = owner(v);
    nb[from] = 0;
    for (var k = 0; k < m.caps.length; k++) nb[m.caps[k]] = 0;
    if (v % 2 === 1 && (to >> 3) === crownRow(p)) v++;
    nb[to] = v;
    return nb;
  }

  /* board part-way through a chain (no crowning until the chain ends) */
  function partial(b, pre) {
    var nb = b.slice(), v = nb[pre[0]];
    nb[pre[0]] = 0;
    for (var k = 1; k < pre.length; k++) {
      var a = pre[k - 1], z = pre[k];
      if (Math.abs((z >> 3) - (a >> 3)) === 2) nb[(((a >> 3) + (z >> 3)) / 2) * 8 + (((a & 7) + (z & 7)) / 2)] = 0;
    }
    nb[pre[pre.length - 1]] = v;
    return nb;
  }

  function evalB(b, p) {
    var s = 0;
    for (var i = 0; i < 64; i++) {
      var v = b[i];
      if (!v) continue;
      var o = owner(v), val;
      if (v % 2 === 0) val = 1.5;
      else val = 1 + 0.05 * (o === 0 ? 7 - (i >> 3) : (i >> 3));
      s += o === p ? val : -val;
    }
    return s;
  }

  function nm(b, p, d, a, beta) {
    var ms = gen(b, p);
    if (!ms.length) return -(1000 + d);
    if (d === 0) return evalB(b, p);
    var best = -1e9;
    for (var k = 0; k < ms.length; k++) {
      var v = -nm(applyMove(b, ms[k]), 1 - p, d - 1, -beta, -a);
      if (v > best) best = v;
      if (best > a) a = best;
      if (a >= beta) break;
    }
    return best;
  }

  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }

  function aiMove(b, me, level) {
    var ms = gen(b, me), k, v;
    if (!ms.length) return null;
    if (level === 'easy') return pick(ms);
    var best = -1e9, bs = [];
    if (level === 'medium') {
      for (k = 0; k < ms.length; k++) {
        var nb = applyMove(b, ms[k]), reply = gen(nb, 1 - me), worst = 0;
        for (var j = 0; j < reply.length; j++) worst = Math.max(worst, reply[j].caps.length);
        var to = ms[k].path[ms[k].path.length - 1], crown = nb[to] !== b[ms[k].path[0]] ? 1 : 0;
        v = evalB(nb, me) - worst * 1.2 + crown * 0.5 + Math.random() * 0.15;
        if (v > best) { best = v; bs = [ms[k]]; }
      }
      return bs[0];
    }
    for (k = 0; k < ms.length; k++) {
      v = -nm(applyMove(b, ms[k]), 1 - me, 5, -1e9, 1e9);
      if (v > best + 1e-9) { best = v; bs = [ms[k]]; } else if (Math.abs(v - best) <= 1e-9) bs.push(ms[k]);
    }
    return pick(bs);
  }

  var CROWN = '<svg viewBox="0 0 24 24" width="58%" height="58%" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"><path d="M4 18l-1-10 5 4 4-7 4 7 5-4-1 10z"/></svg>';

  var CSS = '.g-dr{height:100%;display:grid;place-items:center}' +
    '.g-dr-b{box-sizing:border-box;display:grid;grid-template-columns:repeat(8,1fr);grid-template-rows:repeat(8,1fr);' +
    'border:2px solid var(--hair);border-radius:10px;overflow:hidden;width:min(100%,calc(100vh - 14rem),40rem);aspect-ratio:1}' +
    '.g-dr-c{position:relative;display:grid;place-items:center;border:0;padding:0;margin:0;min-width:0;min-height:0;background:var(--card-2);cursor:default}' +
    '.g-dr-c.dk{background:color-mix(in srgb,var(--ink-3) 45%,var(--card))}' +
    '.g-dr-c.can,.g-dr-c.is-tgt{cursor:pointer}' +
    '.g-dr-c.is-sel{box-shadow:inset 0 0 0 3px var(--star)}' +
    '.g-dr-c.is-tgt::after{content:"";position:absolute;left:34%;top:34%;width:32%;height:32%;border-radius:50%;background:var(--star);opacity:.8}' +
    '.g-dr-p{width:78%;height:78%;border-radius:50%;box-sizing:border-box;display:grid;place-items:center}' +
    '.g-dr-p.p0{background:var(--c);color:var(--card);box-shadow:0 2px 0 rgba(0,0,0,.28)}' +
    '.g-dr-p.p1{background:color-mix(in srgb,var(--c) 22%,var(--card));border:max(4px,.28rem) solid var(--c);color:var(--c)}' +
    '.g-dr-c.can .g-dr-p{outline:2px dashed var(--ink-3);outline-offset:2px}' +
    '.g-dr-c.is-sel .g-dr-p{outline:none}';

  function style() {
    if (document.getElementById('g-draughts-css')) return;
    var s = document.createElement('style'); s.id = 'g-draughts-css'; s.textContent = CSS;
    document.head.appendChild(s);
  }

  var def = {
    id: 'draughts', name: 'Draughts', blurb: 'Jump and crown your pieces', ages: '7+',
    players: [2, 2], ai: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/></svg>',
    create: function (ctx) {
      style();
      var st = ctx.state || { b: newBoard(), turn: 0, hist: [], pre: null, q: 0 };
      var done = false, sel = null, view = null;
      ctx.el.innerHTML = '<div class="g-dr"><div class="g-dr-b"></div></div>';
      var board = ctx.el.querySelector('.g-dr-b');

      function isHuman() { return !ctx.players[st.turn].ai; }
      function prefix() { return st.pre && st.pre.length ? st.pre : (sel != null ? [sel] : null); }
      function matches(m, pre) {
        if (m.path.length < pre.length) return false;
        for (var k = 0; k < pre.length; k++) if (m.path[k] !== pre[k]) return false;
        return true;
      }

      function draw() {
        var b = view || (st.pre && st.pre.length ? partial(st.b, st.pre) : st.b);
        var can = {}, tgt = {}, cur = null;
        if (!done && !view && isHuman()) {
          var ms = gen(st.b.slice(), st.turn), pre = prefix();
          if (!(st.pre && st.pre.length)) ms.forEach(function (m) { can[m.path[0]] = 1; });
          if (pre) {
            cur = pre[pre.length - 1];
            ms.forEach(function (m) { if (m.path.length > pre.length && matches(m, pre)) tgt[m.path[pre.length]] = 1; });
          }
        }
        var html = '';
        for (var i = 0; i < 64; i++) {
          var dark = (((i >> 3) + (i & 7)) % 2) === 1, v = b[i];
          if (!dark) { html += '<div class="g-dr-c"></div>'; continue; }
          var cls = 'g-dr-c dk' + (can[i] && !(st.pre && st.pre.length) ? ' can' : '') + (tgt[i] ? ' is-tgt' : '') + (cur === i ? ' is-sel' : '');
          html += '<button class="' + cls + '" data-i="' + i + '" aria-label="Row ' + ((i >> 3) + 1) + ' column ' + ((i & 7) + 1) + '">';
          if (v) {
            var o = owner(v);
            html += '<span class="g-dr-p p' + o + '" style="--c:' + ctx.players[o].colour + '">' + (v % 2 === 0 ? CROWN : '') + '</span>';
          }
          html += '</button>';
        }
        board.innerHTML = html;
      }

      function next() {
        if (done) return;
        var ms = gen(st.b.slice(), st.turn);
        if (!ms.length) { done = true; draw(); ctx.end({ winner: 1 - st.turn }); return; }
        if (st.q >= 80) { done = true; draw(); ctx.end({ draw: true }); return; }
        draw();
        ctx.turn(st.turn);
        if (st.pre && st.pre.length) ctx.note('Keep jumping');
        var p = ctx.players[st.turn];
        if (p.ai) ctx.later(function () { if (!done) aiPlay(p.ai); }, 600);
      }

      function commit(m) {
        st.hist.push({ b: st.b.slice(), turn: st.turn });
        var from = st.b[m.path[0]];
        st.q = (m.caps.length || from % 2 === 1) ? 0 : st.q + 1;
        st.b = applyMove(st.b, m);
        st.pre = null; sel = null; view = null;
        st.turn = 1 - st.turn;
        ctx.note('');
        ctx.save(st);
        next();
      }

      function aiPlay(level) {
        var m = aiMove(st.b, st.turn, level);
        if (!m) { next(); return; }
        var k = 1;
        function hop() {
          if (done) return;
          if (k >= m.path.length) { commit(m); return; }
          view = partial(st.b, m.path.slice(0, k + 1));
          draw();
          if (k < m.path.length - 1) ctx.note('Keep jumping');
          k++;
          ctx.later(hop, ctx.reduced ? 150 : 380);
        }
        hop();
      }

      board.addEventListener('click', function (e) {
        var c = e.target.closest('.g-dr-c.dk');
        if (!c || done || view || !isHuman()) return;
        var i = +c.getAttribute('data-i'), ms = gen(st.b.slice(), st.turn);
        var chain = st.pre && st.pre.length, pre = prefix();
        if (pre) {
          var np = pre.concat(i), cs = ms.filter(function (m) { return matches(m, np); });
          if (cs.length) {
            var exact = cs.filter(function (m) { return m.path.length === np.length; })[0];
            if (exact) { commit(exact); return; }
            st.pre = np; ctx.save(st); ctx.note('Keep jumping'); draw();
            return;
          }
        }
        if (chain) return;
        var mine = ms.some(function (m) { return m.path[0] === i; });
        sel = mine && sel !== i ? i : null;
        draw();
      });

      next();
      return {
        destroy: function () { done = true; },
        canUndo: function () {
          if (done || !isHuman()) return false;
          if (st.pre && st.pre.length) return true;
          return st.hist.some(function (h) { return !ctx.players[h.turn].ai; });
        },
        undo: function () {
          sel = null; view = null;
          if (st.pre && st.pre.length) { st.pre = null; }
          else {
            while (st.hist.length) {
              var h = st.hist.pop();
              st.b = h.b.slice(); st.turn = h.turn; st.pre = null;
              if (!ctx.players[h.turn].ai) break;
            }
          }
          ctx.note('');
          ctx.save(st);
          next();
        }
      };
    },
    _t: { newBoard: newBoard, gen: gen, applyMove: applyMove, aiMove: aiMove, owner: owner }
  };

  window.PanelGames && PanelGames.register(def);
})();
