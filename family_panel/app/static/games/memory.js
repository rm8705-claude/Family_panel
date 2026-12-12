/* Memory pairs — turn over two cards, keep the pair, go again.
   2 to 4 players; the panel can take any seat (it remembers more at higher levels).
   Rules live in pure functions (bottom of the file exports them for tests). */
(function () {
  'use strict';

  /* ------------------------------------------------------------- pictures */
  var FACES = [
    '<g stroke="#F28C28" stroke-width="4" stroke-linecap="round"><path d="M32 5v8M32 51v8M5 32h8M51 32h8M13 13l6 6M45 45l6 6M13 51l6-6M45 19l6-6"/></g><circle cx="32" cy="32" r="13" fill="#FFC21A"/>',
    '<path d="M38 7A25 25 0 1 0 57 40A20 20 0 0 1 38 7Z" fill="#7E8CE0"/><circle cx="48" cy="14" r="2.5" fill="#F5C518"/>',
    '<path d="M32 6l7.5 17.5 19 1.6-14.4 12.5 4.4 18.6L32 46.5 15.5 56.2l4.4-18.6L5.5 25.1l19-1.6z" fill="#FFD23F" stroke="#E0A800" stroke-width="2" stroke-linejoin="round"/>',
    '<path d="M32 56C10 41 6 27 12 19c6-8 16-6 20 2 4-8 14-10 20-2 6 8 2 22-20 37z" fill="#FF4D6D"/>',
    '<rect x="28" y="38" width="8" height="20" rx="2" fill="#8B5A2B"/><circle cx="21" cy="35" r="11" fill="#38B058"/><circle cx="43" cy="35" r="11" fill="#38B058"/><circle cx="32" cy="23" r="16" fill="#2E9E4F"/>',
    '<path d="M50 32l10-12v24z" fill="#1E88D6"/><ellipse cx="30" cy="32" rx="22" ry="14" fill="#2FA4E7"/><circle cx="20" cy="28" r="3.5" fill="#fff"/><circle cx="19" cy="28" r="1.8" fill="#222"/><path d="M31 20q6 12 0 24" fill="none" stroke="#1E88D6" stroke-width="2.5" stroke-linecap="round"/>',
    '<rect x="12" y="30" width="40" height="26" fill="#F2B04A"/><path d="M6 32L32 8l26 24z" fill="#D1495B"/><rect x="27" y="40" width="10" height="16" rx="1.5" fill="#8B5A2B"/><rect x="16" y="36" width="8" height="8" fill="#BEE3F8"/><rect x="40" y="36" width="8" height="8" fill="#BEE3F8"/>',
    '<rect x="6" y="32" width="52" height="14" rx="5" fill="#3D5AFE"/><path d="M17 32l6-12h18l7 12z" fill="#3D5AFE"/><path d="M22 32l4-9h6v9zM35 32v-9h5l5 9z" fill="#CFE8FF"/><circle cx="19" cy="47" r="6.5" fill="#333"/><circle cx="45" cy="47" r="6.5" fill="#333"/><circle cx="19" cy="47" r="2.5" fill="#bbb"/><circle cx="45" cy="47" r="2.5" fill="#bbb"/>',
    '<rect x="30" y="34" width="4" height="24" fill="#3A9B4B"/><path d="M32 50c-8-2-12-6-12-10 8 0 12 4 12 10z" fill="#3A9B4B"/><g fill="#FF6FB5"><circle cx="43" cy="24" r="8"/><circle cx="35.4" cy="34.5" r="8"/><circle cx="23.1" cy="30.5" r="8"/><circle cx="23.1" cy="17.5" r="8"/><circle cx="35.4" cy="13.5" r="8"/></g><circle cx="32" cy="24" r="6" fill="#FFC21A"/>',
    '<path d="M32 18c-8-6-22-2-22 14 0 14 10 24 16 24 3 0 4-1 6-1s3 1 6 1c6 0 16-10 16-24 0-16-14-20-22-14z" fill="#D7263D"/><path d="M32 18c0-6 2-10 6-12" stroke="#7A4A21" stroke-width="3.5" fill="none" stroke-linecap="round"/><path d="M36 14c4-6 12-6 16-4-2 6-9 8-16 4z" fill="#58B947"/>',
    '<rect x="30" y="6" width="3" height="38" fill="#7A4A21"/><path d="M28 10v30H12z" fill="#F25C54"/><path d="M36 16v24h16z" fill="#FFB703"/><path d="M6 44h52l-8 11H14z" fill="#1B6CA8"/><path d="M4 60q7-5 14 0t14 0 14 0 14 0" fill="none" stroke="#5EC2F2" stroke-width="3" stroke-linecap="round"/>',
    '<g fill="#8FB4E3"><circle cx="20" cy="38" r="12"/><circle cx="34" cy="28" r="15"/><circle cx="48" cy="38" r="11"/><rect x="20" y="38" width="28" height="11"/></g>',
    '<path d="M6 32A26 26 0 0 1 58 32z" fill="#9B5DE5"/><path d="M32 6v26M19 11l5 21M45 11l-5 21" stroke="#7B3FC4" stroke-width="2" fill="none"/><path d="M32 32v20a5 5 0 0 1-10 0" fill="none" stroke="#444" stroke-width="3.5" stroke-linecap="round"/>',
    '<circle cx="19" cy="22" r="11" fill="none" stroke="#D4A017" stroke-width="7"/><path d="M28 31l24 24M42 45l7-7M49 52l7-7" fill="none" stroke="#D4A017" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>',
    '<path d="M32 8c-12 0-16 10-16 22v8l-6 8h44l-6-8v-8c0-12-4-22-16-22z" fill="#F2A900"/><circle cx="32" cy="52" r="5" fill="#B87800"/><circle cx="32" cy="7" r="3" fill="#F2A900"/>',
    '<path d="M10 54C6 22 28 8 56 8c2 28-10 48-46 46z" fill="#52B788"/><path d="M10 54C26 38 38 26 50 14" fill="none" stroke="#2D8A5E" stroke-width="3" stroke-linecap="round"/>'
  ];
  var NAMES = ['sun', 'moon', 'star', 'heart', 'tree', 'fish', 'house', 'car', 'flower', 'apple', 'boat', 'cloud', 'umbrella', 'key', 'bell', 'leaf'];

  function faceSvg(f) { return '<svg viewBox="0 0 64 64" aria-hidden="true">' + FACES[f] + '</svg>'; }

  /* ----------------------------------------------------------- pure rules */
  var CHANCE = { easy: 0.2, medium: 0.6, hard: 1 };

  function shuffle(a, rng) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function makeDeck(pairs, rng) {
    var f = []; for (var i = 0; i < FACES.length; i++) f.push(i);
    shuffle(f, rng);
    var d = [];
    for (var k = 0; k < pairs; k++) d.push(f[k % f.length], f[k % f.length]);
    return shuffle(d, rng);
  }
  function newState(nPlayers, pairs, rng) {
    var deck = makeDeck(pairs, rng), owner = [], scores = [];
    for (var i = 0; i < deck.length; i++) owner.push(null);
    for (var p = 0; p < nPlayers; p++) scores.push(0);
    return { deck: deck, owner: owner, up: [], turn: 0, scores: scores, mem: {}, hist: [] };
  }
  function valid(s, np) {
    return !!(s && Array.isArray(s.deck) && Array.isArray(s.owner) && s.owner.length === s.deck.length &&
      Array.isArray(s.up) && Array.isArray(s.scores) && s.scores.length === np &&
      typeof s.turn === 'number' && s.turn >= 0 && s.turn < np && s.mem && Array.isArray(s.hist));
  }
  function finished(st) { return st.owner.every(function (o) { return o != null; }); }

  /* turn card i face up (caller checked it is allowed) */
  function reveal(st, i) { st.up.push(i); }

  /* two cards up: keep them (same player again) or flip back and pass */
  function resolve(st) {
    var a = st.up[0], b = st.up[1];
    var match = st.deck[a] === st.deck[b];
    if (match) { st.owner[a] = st.owner[b] = st.turn; st.scores[st.turn]++; }
    else st.turn = (st.turn + 1) % st.scores.length;
    st.up = [];
    return { match: match };
  }

  /* everyone watches every flip; only panel seats keep notes, and only some */
  function seen(st, levels, idx, rng) {
    for (var p = 0; p < levels.length; p++) {
      var lv = levels[p];
      if (!lv || rng() >= CHANCE[lv]) continue;
      (st.mem[p] = st.mem[p] || {})[idx] = st.deck[idx];
    }
  }
  /* an easy panel also loses what it knew now and then */
  function forget(st, levels, rng) {
    for (var p = 0; p < levels.length; p++) {
      if (levels[p] !== 'easy' || !st.mem[p]) continue;
      Object.keys(st.mem[p]).forEach(function (k) { if (rng() < 0.2) delete st.mem[p][k]; });
    }
  }
  function open(st, i) { return st.owner[i] == null && st.up.indexOf(i) < 0; }

  function knownCards(st, p) {
    var m = st.mem[p] || {}, out = [];
    Object.keys(m).forEach(function (k) { var i = +k; if (open(st, i) && st.deck[i] === m[k]) out.push(i); });
    return out;
  }
  function pickRandom(list, rng) { return list.length ? list[Math.floor(rng() * list.length)] : null; }

  function aiFirst(st, p, rng) {
    var known = knownCards(st, p), byFace = {};
    for (var i = 0; i < known.length; i++) {
      var f = st.deck[known[i]];
      if (byFace[f] != null) return byFace[f];
      byFace[f] = known[i];
    }
    var unknown = [], all = [];
    for (var c = 0; c < st.deck.length; c++) if (open(st, c)) {
      all.push(c);
      if (known.indexOf(c) < 0) unknown.push(c);
    }
    return pickRandom(unknown.length ? unknown : all, rng);
  }
  function aiSecond(st, p, first, rng) {
    var face = st.deck[first], known = knownCards(st, p);
    for (var i = 0; i < known.length; i++) if (known[i] !== first && st.deck[known[i]] === face) return known[i];
    var unknown = [], all = [];
    for (var c = 0; c < st.deck.length; c++) if (c !== first && open(st, c)) {
      all.push(c);
      if (known.indexOf(c) < 0) unknown.push(c);
    }
    return pickRandom(unknown.length ? unknown : all, rng);
  }
  function result(st) {
    var top = Math.max.apply(null, st.scores), w = [];
    st.scores.forEach(function (s, i) { if (s === top) w.push(i); });
    return w.length > 1 ? { draw: true, scores: st.scores.slice() } : { winner: w[0], scores: st.scores.slice() };
  }
  function snapshot(st) { return { owner: st.owner.slice(), scores: st.scores.slice(), turn: st.turn }; }

  /* -------------------------------------------------------------- styling */
  var CSS = '.g-memory{height:100%;display:flex;flex-direction:column;align-items:center;gap:8px}' +
    '.g-memory-s{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;width:100%}' +
    '.g-memory-p{display:flex;align-items:center;gap:8px;min-height:44px;padding:4px 14px 4px 8px;border-radius:999px;background:var(--card-2);border:2px solid transparent;color:var(--ink)}' +
    '.g-memory-p.is-turn{border-color:var(--c)}' +
    '.g-memory-p i{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;font-style:normal;font-weight:700;font-size:15px;color:#fff;background:var(--c);text-shadow:0 1px 1px rgba(0,0,0,.4)}' +
    '.g-memory-p b{font-weight:600;max-width:8em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.g-memory-p span{font-weight:700;font-size:1.25em;font-variant-numeric:tabular-nums}' +
    '.g-memory-g{display:grid;gap:8px;justify-content:center;align-content:center}' +
    '.g-memory-c{padding:0;border:0;background:none;perspective:700px;cursor:pointer;min-width:0;min-height:0}' +
    '.g-memory-in{position:relative;display:block;width:100%;height:100%;transition:transform .4s;transform-style:preserve-3d}' +
    '.g-memory-c.is-up .g-memory-in{transform:rotateY(180deg)}' +
    '.g-memory-k,.g-memory-f{position:absolute;inset:0;border-radius:14px;display:grid;place-items:center;backface-visibility:hidden;-webkit-backface-visibility:hidden}' +
    '.g-memory-k{background:color-mix(in srgb,var(--ink-3) 30%,var(--card-2));border:2px solid var(--hair)}' +
    '.g-memory-k svg{width:38%;height:38%;opacity:.55}' +
    '.g-memory-f{transform:rotateY(180deg);background:#FFFDF7;border:4px solid var(--hair);box-sizing:border-box}' +
    '.g-memory-f svg{width:74%;height:74%}' +
    '.g-memory-c.is-own .g-memory-f{border-color:var(--c)}' +
    '.g-memory-bd{position:absolute;top:3px;right:3px;width:22px;height:22px;border-radius:50%;background:var(--c);color:#fff;font:700 12px/22px sans-serif;text-align:center}' +
    '.g-memory.is-red .g-memory-in{transition:none}';

  function style() {
    if (document.getElementById('g-memory-css')) return;
    var s = document.createElement('style'); s.id = 'g-memory-css'; s.textContent = CSS;
    document.head.appendChild(s);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function initial(n) { return String(n || '?').trim().charAt(0).toUpperCase() || '?'; }

  if (typeof window !== 'undefined' && window.PanelGames) PanelGames.register({
    id: 'memory', name: 'Memory pairs', blurb: 'Find the matching pictures', ages: '3+',
    players: [2, 4], ai: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="9" height="12" rx="2"/><rect x="12" y="8" width="9" height="12" rx="2"/><path d="M7.5 8.5v3M6 10h3M16.5 12.5v4M14.5 14.5h4"/></svg>',
    create: function (ctx) {
      style();
      var np = ctx.players.length;
      var levels = ctx.players.map(function (p) { return p.ai || null; });
      var st = valid(ctx.state, np) ? ctx.state : newState(np, 12, Math.random);
      var N = st.deck.length;
      var dead = false, busy = false, over = false;

      ctx.el.innerHTML = '<div class="g-memory' + (ctx.reduced ? ' is-red' : '') + '"><div class="g-memory-s"></div><div class="g-memory-g"></div></div>';
      var root = ctx.el.firstChild, strip = root.children[0], grid = root.children[1];
      var cards = [], badges = [];
      var back = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="color:var(--ink-3)"><path d="M12 4l2.4 5.2 5.6.6-4.2 3.8 1.2 5.6L12 16.4 7 19.2l1.2-5.6L4 9.8l5.6-.6z"/></svg>';
      var html = '';
      for (var i = 0; i < N; i++) {
        html += '<button class="g-memory-c" data-i="' + i + '"><span class="g-memory-in"><span class="g-memory-k">' + back +
          '</span><span class="g-memory-f">' + faceSvg(st.deck[i]) + '</span></span></button>';
      }
      grid.innerHTML = html;
      cards = [].slice.call(grid.children);

      function paintStrip() {
        strip.innerHTML = ctx.players.map(function (p, i) {
          return '<div class="g-memory-p' + (i === st.turn && !over ? ' is-turn' : '') + '" style="--c:' + esc(p.colour) + '"><i>' +
            esc(initial(p.name)) + '</i><b>' + esc(p.name) + '</b><span>' + st.scores[i] + '</span></div>';
        }).join('');
      }
      function paint() {
        for (var i = 0; i < N; i++) {
          var c = cards[i], o = st.owner[i];
          var up = o != null || st.up.indexOf(i) >= 0;
          c.classList.toggle('is-up', up);
          c.classList.toggle('is-own', o != null);
          if (o != null) {
            c.style.setProperty('--c', ctx.players[o].colour);
            if (!badges[i]) {
              badges[i] = document.createElement('span'); badges[i].className = 'g-memory-bd';
              c.querySelector('.g-memory-f').appendChild(badges[i]);
            }
            badges[i].textContent = initial(ctx.players[o].name);
          }
          c.setAttribute('aria-label', up ? 'Card ' + (i + 1) + ': ' + NAMES[st.deck[i]] : 'Card ' + (i + 1) + ', face down');
        }
        paintStrip();
        layout();
      }

      function layout() {
        if (dead) return;
        var W = ctx.el.clientWidth, H = ctx.el.clientHeight;
        if (!W || !H) return;
        var land = W >= H, gap = 8;
        var cols = land ? Math.ceil(N / 4) : 4, rows = Math.ceil(N / cols);
        var gh = H - strip.offsetHeight - gap, gw = W;
        var cw = (gw - gap * (cols - 1)) / cols, ch = (gh - gap * (rows - 1)) / rows;
        if (cw > ch * 1.25) cw = ch * 1.25;
        if (ch > cw * 1.4) ch = cw * 1.4;
        cw = Math.max(20, Math.floor(cw)); ch = Math.max(20, Math.floor(ch));
        grid.style.gridTemplateColumns = 'repeat(' + cols + ',' + cw + 'px)';
        grid.style.gridTemplateRows = 'repeat(' + rows + ',' + ch + 'px)';
        grid.style.width = '100%';
      }
      function onResize() { layout(); }
      window.addEventListener('resize', onResize);

      function snap() {
        var s = snapshot(st), last = st.hist[st.hist.length - 1];
        if (last && JSON.stringify(last) === JSON.stringify(s)) return;
        st.hist.push(s);
        if (st.hist.length > 25) st.hist.shift();
      }

      function aiGo() {
        ctx.later(function () {
          if (dead || busy || over) return;
          var p = st.turn, lv = ctx.players[p].ai;
          if (!lv) return;
          var idx = st.up.length === 0 ? aiFirst(st, p, Math.random) : aiSecond(st, p, st.up[0], Math.random);
          if (idx != null) play(idx);
        }, 700);
      }

      function play(i) {
        if (dead || busy || over || st.up.length >= 2 || !open(st, i)) return;
        reveal(st, i);
        seen(st, levels, i, Math.random);
        ctx.save(st);
        paint();
        if (st.up.length === 2) {
          busy = true;
          ctx.later(finish, st.deck[st.up[0]] === st.deck[st.up[1]] ? 700 : 1100);
        } else if (ctx.players[st.turn].ai) aiGo();
      }

      function finish() {
        if (dead) return;
        var r = resolve(st);
        forget(st, levels, Math.random);
        busy = false;
        ctx.save(st);
        paint();
        next(r.match);
      }

      function next(matched) {
        if (dead) return;
        if (finished(st)) {
          over = true; paintStrip();
          ctx.end(result(st));
          return;
        }
        ctx.turn(st.turn);
        ctx.note(matched ? 'A pair — go again' : '');
        if (ctx.players[st.turn].ai) { if (!busy) aiGo(); }
        else if (st.up.length === 0) snap();
      }

      grid.addEventListener('click', function (e) {
        var c = e.target.closest('.g-memory-c');
        if (!c || dead || busy || over || ctx.players[st.turn].ai) return;
        play(+c.getAttribute('data-i'));
      });

      paint();
      if (st.up.length === 2) {
        busy = true; ctx.turn(st.turn);
        ctx.later(finish, 700);
      } else next(false);

      var api = {
        destroy: function () { dead = true; window.removeEventListener('resize', onResize); },
        canUndo: function () {
          return !dead && !over && !busy && st.up.length === 0 && st.hist.length >= 2 && !ctx.players[st.turn].ai;
        },
        undo: function () {
          if (!api.canUndo()) return;
          st.hist.pop();
          var s = st.hist.pop();
          st.owner = s.owner.slice(); st.scores = s.scores.slice(); st.turn = s.turn; st.up = [];
          ctx.save(st);
          paint();
          next(false);
        }
      };
      return api;
    }
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      FACES: FACES, makeDeck: makeDeck, newState: newState, valid: valid, finished: finished, reveal: reveal,
      resolve: resolve, seen: seen, forget: forget, aiFirst: aiFirst, aiSecond: aiSecond, result: result, open: open
    };
  }
})();
