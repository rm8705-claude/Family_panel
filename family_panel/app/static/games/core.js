/* Family Panel — games.
 *
 * The shell every game plugs into: the list of games, picking who plays
 * (a family member, or the panel at easy / medium / hard), the turn banner,
 * undo, the result, a saved game to carry on with, and a win tally per
 * person. Each game lives in its own file under static/games/ and calls
 * PanelGames.register({...}) — see the contract below.
 *
 * Everything stays on this panel (localStorage); nothing goes to the server.
 *
 * ---------------------------------------------------------------- contract
 * PanelGames.register({
 *   id: 'ttt',                     // short, unique, [a-z0-9]
 *   name: 'Noughts and crosses',
 *   blurb: 'Three in a row wins',  // one short line
 *   ages: '4+',
 *   players: [2, 2],               // min, max seats
 *   ai: true,                      // the panel can take a seat
 *   icon: '<svg viewBox="0 0 24 24">…</svg>',  // stroke="currentColor"
 *   create: function (ctx) { … return { destroy: fn, undo: fn?, canUndo: fn? }; }
 * });
 *
 * ctx.el        the element to draw in. It has a fixed size; fit the board
 *               inside it (use ctx.el.clientWidth / clientHeight, or CSS
 *               with aspect-ratio + max-width/max-height: 100%).
 * ctx.players   [{ name, colour, ai: null | 'easy' | 'medium' | 'hard' }]
 * ctx.state     the state you last passed to ctx.save(), or null for a new game
 * ctx.save(s)   call after every move with a JSON-able state
 * ctx.turn(i)   whose turn it is now (index into ctx.players)
 * ctx.note(t)   a short line under the banner ('Extra turn', 'Pass to Mel'), '' clears
 * ctx.end(r)    game over: { winner: i } | { draw: true } | { winner: i, scores: [..] }
 * ctx.later(fn, ms)  a timer that is cleared when the game is destroyed
 *                    (use it for the panel's moves: ~500–700 ms feels right)
 * ctx.reduced   true when the viewer prefers reduced motion
 * ========================================================================= */
(function () {
  'use strict';

  var GAMES = [];
  var ORDER = ['ttt', 'four', 'dots', 'memory', 'reversi', 'draughts', 'mancala', 'sea', 'snakes'];
  var TALLY_KEY = 'panel-games-tally';
  var SAVE_KEY = 'panel-game-';
  var LAST_KEY = 'panel-games-last';
  var AI_COLOUR = '#0EA5A0';
  /* The panel plays in a strong colour: whichever of these sits furthest
     from the family's own colours, so its pieces never look like theirs. */
  var AI_CHOICES = ['#0EA5A0', '#E5484D', '#2FA84F', '#D6409F', '#E8A317', '#3B82F6'];
  function rgb(h) {
    h = String(h || '').replace('#', '');
    if (h.length === 3) h = h.replace(/./g, '$&$&');
    var n = parseInt(h, 16);
    return isNaN(n) ? null : [n >> 16 & 255, n >> 8 & 255, n & 255];
  }
  function pickAi(colours) {
    var them = colours.map(rgb).filter(Boolean), best = AI_CHOICES[0], top = -1;
    AI_CHOICES.forEach(function (c) {
      var a = rgb(c), d = Infinity;
      them.forEach(function (b) {
        d = Math.min(d, Math.pow(a[0] - b[0], 2) * 2 + Math.pow(a[1] - b[1], 2) * 4 + Math.pow(a[2] - b[2], 2) * 3);
      });
      if (d > top) { top = d; best = c; }
    });
    return best;
  }
  var LEVELS = [['easy', 'Easy'], ['medium', 'Medium'], ['hard', 'Hard']];

  function read(k, d) {
    try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; }
  }
  function write(k, v) {
    try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { }
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function byId(id) { return document.getElementById(id); }
  function game(id) { for (var i = 0; i < GAMES.length; i++) if (GAMES[i].id === id) return GAMES[i]; return null; }

  var S = {
    host: null, people: [], mode: 'list', gameId: null, seats: null,
    inst: null, timers: [], over: null
  };

  /* ------------------------------------------------------------ registry */
  function register(def) {
    if (!def || !def.id || game(def.id)) return;
    GAMES.push(def);
    GAMES.sort(function (a, b) {
      var x = ORDER.indexOf(a.id), y = ORDER.indexOf(b.id);
      return (x < 0 ? 99 : x) - (y < 0 ? 99 : y);
    });
    if (S.host && S.mode === 'list') paint();
  }

  /* --------------------------------------------------------------- tally */
  function seatKey(seat) { return seat.ai ? 'panel-' + seat.ai : 'p-' + seat.id; }
  function addWin(gid, seats, r) {
    var t = read(TALLY_KEY, {});
    if (r.winner == null) return;
    var k = seatKey(seats[r.winner]);
    t[k] = t[k] || { all: 0, games: {} };
    t[k].all++;
    t[k].games[gid] = (t[k].games[gid] || 0) + 1;
    write(TALLY_KEY, t);
  }
  function tallyHtml() {
    var t = read(TALLY_KEY, {});
    var rows = S.people.map(function (p) {
      return { name: p.name, colour: p.colour, n: (t['p-' + p.id] || {}).all || 0 };
    });
    var panel = 0;
    LEVELS.forEach(function (l) { panel += (t['panel-' + l[0]] || {}).all || 0; });
    rows.push({ name: 'Panel', colour: AI_COLOUR, n: panel });
    return '<div class="gm-tally"><span class="gm-k">Wins</span>' + rows.map(function (r) {
      return '<span class="gm-tl"><i style="background:' + esc(r.colour) + '"></i>' + esc(r.name) +
        ' <b>' + r.n + '</b></span>';
    }).join('') + '</div>';
  }

  /* ---------------------------------------------------------------- list */
  function listHtml() {
    return '<div class="gm-list"><div class="gm-head"><h2 class="gm-title">Games</h2>' + tallyHtml() + '</div>' +
      '<div class="gm-grid">' + GAMES.map(function (g) {
        var saved = read(SAVE_KEY + g.id, null);
        return '<button class="gm-card" data-gm="pick" data-id="' + esc(g.id) + '">' +
          '<span class="gm-ic">' + (g.icon || '') + '</span>' +
          '<span class="gm-name">' + esc(g.name) + '</span>' +
          '<span class="gm-blurb">' + esc(g.blurb || '') + '</span>' +
          '<span class="gm-meta">' + esc(g.ages || '') +
          (g.ai ? ' · vs panel' : '') + (saved ? ' · <b>in progress</b>' : '') + '</span></button>';
      }).join('') + '</div></div>';
  }

  /* --------------------------------------------------------------- setup */
  function defaultSeats(g) {
    var last = read(LAST_KEY, {})[g.id];
    if (last && last.length >= g.players[0] && last.length <= g.players[1]) {
      var okAll = last.every(function (s) { return s.ai || S.people.some(function (p) { return p.id === s.id; }); });
      if (okAll) return last;
    }
    var seats = [];
    for (var i = 0; i < g.players[0]; i++) {
      var p = S.people[i % Math.max(1, S.people.length)];
      seats.push(p ? { id: p.id } : { ai: 'medium' });
    }
    return seats;
  }

  function setupHtml(g) {
    var saved = read(SAVE_KEY + g.id, null);
    var seats = S.seats;
    var rows = seats.map(function (s, i) {
      var opts = S.people.map(function (p) {
        return '<button class="gm-chip' + (s.id === p.id && !s.ai ? ' is-on' : '') + '" data-gm="seat" data-i="' + i +
          '" data-id="' + esc(p.id) + '"><i style="background:' + esc(p.colour) + '"></i>' + esc(p.name) + '</button>';
      }).join('');
      if (g.ai) {
        opts += LEVELS.map(function (l) {
          return '<button class="gm-chip is-ai' + (s.ai === l[0] ? ' is-on' : '') + '" data-gm="seat" data-i="' + i +
            '" data-ai="' + l[0] + '"><i style="background:' + AI_COLOUR + '"></i>Panel · ' + l[1] + '</button>';
        }).join('');
      }
      return '<div class="gm-seat"><span class="gm-k">Player ' + (i + 1) + '</span><div class="gm-chips">' + opts + '</div></div>';
    }).join('');
    var more = g.players[1] > g.players[0] ?
      '<div class="gm-seatbtns">' +
      (seats.length < g.players[1] ? '<button class="gm-btn" data-gm="addseat">Add a player</button>' : '') +
      (seats.length > g.players[0] ? '<button class="gm-btn" data-gm="dropseat">Remove a player</button>' : '') +
      '</div>' : '';
    return '<div class="gm-setup"><div class="gm-bar"><button class="gm-back" data-gm="list" aria-label="All games">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg></button>' +
      '<h2 class="gm-title">' + esc(g.name) + '</h2></div>' +
      '<p class="gm-blurb2">' + esc(g.blurb || '') + '</p>' + rows + more +
      '<div class="gm-go">' +
      (saved ? '<button class="gm-btn is-main" data-gm="resume">Carry on</button><button class="gm-btn" data-gm="start">New game</button>'
             : '<button class="gm-btn is-main" data-gm="start">Start</button>') +
      '</div></div>';
  }

  /* ---------------------------------------------------------------- play */
  function playersFor(seats) {
    var aiN = seats.filter(function (s) { return s.ai; }).length;
    var ai = pickAi(seats.filter(function (s) { return !s.ai; }).map(function (s) {
      var p = S.people.filter(function (x) { return x.id === s.id; })[0];
      return p && p.colour;
    }));
    return seats.map(function (s) {
      if (s.ai) {
        var lv = LEVELS.filter(function (l) { return l[0] === s.ai; })[0];
        return { name: aiN > 1 ? 'Panel ' + lv[1] : 'Panel', colour: ai, ai: s.ai };
      }
      var p = S.people.filter(function (x) { return x.id === s.id; })[0] || { name: '?', colour: AI_COLOUR };
      return { name: p.name, colour: p.colour, ai: null };
    });
  }

  function playHtml(g) {
    return '<div class="gm-play"><div class="gm-bar">' +
      '<button class="gm-back" data-gm="list" aria-label="All games">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg></button>' +
      '<h2 class="gm-title">' + esc(g.name) + '</h2>' +
      '<div class="gm-turn" id="gmTurn"></div><span class="gm-note" id="gmNote"></span>' +
      '<span class="gm-sp"></span>' +
      '<button class="gm-btn" data-gm="undo" id="gmUndo" hidden>Undo</button>' +
      '<button class="gm-btn" data-gm="restart">New game</button></div>' +
      '<div class="gm-board" id="gmBoard"></div><div class="gm-over" id="gmOver" hidden></div></div>';
  }

  function clearTimers() { S.timers.forEach(clearTimeout); S.timers = []; }

  function stopGame() {
    clearTimers();
    if (S.inst && S.inst.destroy) { try { S.inst.destroy(); } catch (e) { } }
    S.inst = null;
  }

  function startGame(resume) {
    var g = game(S.gameId);
    if (!g) return;
    stopGame();
    var saved = resume ? read(SAVE_KEY + g.id, null) : null;
    if (saved && saved.seats) S.seats = saved.seats;
    if (!resume) write(SAVE_KEY + g.id, null);
    var last = read(LAST_KEY, {}); last[g.id] = S.seats; write(LAST_KEY, last);
    S.mode = 'play'; S.over = null;
    S.host.innerHTML = playHtml(g);
    var players = playersFor(S.seats);
    var seats = S.seats;
    var ctx = {
      el: byId('gmBoard'),
      players: players,
      state: saved ? saved.state : null,
      reduced: window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches,
      save: function (st) { if (!S.over) write(SAVE_KEY + g.id, { seats: seats, state: st }); paintUndo(); },
      turn: function (i) {
        var p = players[i]; var el = byId('gmTurn');
        if (!p || !el) return;
        el.innerHTML = '<i style="background:' + esc(p.colour) + '"></i>' + esc(p.name) +
          (p.ai ? ' is thinking' : '’s turn');
        el.style.setProperty('--c', p.colour);
        paintUndo();
      },
      note: function (t) { var el = byId('gmNote'); if (el) el.textContent = t || ''; },
      end: function (r) {
        if (S.over) return;
        S.over = r || {};
        write(SAVE_KEY + g.id, null);
        addWin(g.id, seats, S.over);
        var el = byId('gmOver'); if (!el) return;
        var head = S.over.winner != null ? esc(players[S.over.winner].name) + ' wins' : 'A draw';
        var sc = S.over.scores ? '<p class="gm-scores">' + S.over.scores.map(function (s, i) {
          return '<span><i style="background:' + esc(players[i].colour) + '"></i>' + esc(players[i].name) + ' ' + esc(s) + '</span>';
        }).join('') + '</p>' : '';
        el.innerHTML = '<div class="gm-over-in"><div class="gm-over-h"' +
          (S.over.winner != null ? ' style="color:' + esc(players[S.over.winner].colour) + '"' : '') + '>' + head + '</div>' + sc +
          '<div class="gm-go"><button class="gm-btn is-main" data-gm="restart">Play again</button>' +
          '<button class="gm-btn" data-gm="setup">Change players</button>' +
          '<button class="gm-btn" data-gm="list">All games</button></div></div>';
        S.timers.push(setTimeout(function () { el.hidden = false; }, 700));
        var t = byId('gmTurn'); if (t) t.innerHTML = '';
        paintUndo();
      },
      later: function (fn, ms) {
        var id = setTimeout(function () { S.timers = S.timers.filter(function (x) { return x !== id; }); if (S.inst || true) fn(); }, ms || 600);
        S.timers.push(id);
        return id;
      }
    };
    try {
      S.inst = g.create(ctx) || {};
    } catch (e) {
      byId('gmBoard').innerHTML = '<p class="gm-err">This game hit a problem: ' + esc(e.message) + '</p>';
      S.inst = null;
    }
    paintUndo();
  }

  function paintUndo() {
    var b = byId('gmUndo');
    if (!b) return;
    var can = !S.over && S.inst && S.inst.undo && (!S.inst.canUndo || S.inst.canUndo());
    b.hidden = !can;
  }

  /* ---------------------------------------------------------------- paint */
  function paint() {
    if (!S.host) return;
    if (S.mode === 'list') S.host.innerHTML = listHtml();
    else if (S.mode === 'setup') S.host.innerHTML = setupHtml(game(S.gameId));
  }

  function onTap(ev) {
    var b = ev.target.closest('[data-gm]');
    if (!b || !S.host.contains(b)) return;
    var a = b.getAttribute('data-gm');
    if (a === 'pick') {
      S.gameId = b.getAttribute('data-id');
      S.seats = defaultSeats(game(S.gameId)).map(function (s) { return Object.assign({}, s); });
      S.mode = 'setup'; paint();
    } else if (a === 'seat') {
      var i = +b.getAttribute('data-i');
      S.seats[i] = b.hasAttribute('data-ai') ? { ai: b.getAttribute('data-ai') } : { id: b.getAttribute('data-id') };
      paint();
    } else if (a === 'addseat') {
      var used = S.seats.map(function (s) { return s.id; });
      var p = S.people.filter(function (x) { return used.indexOf(x.id) < 0; })[0];
      S.seats.push(p ? { id: p.id } : { ai: 'medium' }); paint();
    } else if (a === 'dropseat') {
      S.seats.pop(); paint();
    } else if (a === 'start') startGame(false);
    else if (a === 'resume') startGame(true);
    else if (a === 'restart') startGame(false);
    else if (a === 'undo') { if (S.inst && S.inst.undo) S.inst.undo(); paintUndo(); }
    else if (a === 'setup') { stopGame(); S.mode = 'setup'; paint(); }
    else if (a === 'list') { stopGame(); S.mode = 'list'; paint(); }
  }

  /* ------------------------------------------------------------- mounting */
  /* Called by app.js every time the Games view is shown. Mounts once; after
     that it only refreshes the family list, so a game in progress is never
     torn down by the panel's own re-renders. */
  function show(host, opts) {
    var famCol = ((opts && opts.people) || []).map(function (p) { return p && p.colour; });
    AI_COLOUR = pickAi(famCol);
    var ppl = ((opts && opts.people) || []).filter(function (p) {
      return p && p.id && String(p.id).toLowerCase() !== 'family' && String(p.name || '').toLowerCase() !== 'family';
    }).map(function (p) { return { id: p.id, name: p.name || p.id, colour: p.colour || AI_COLOUR }; });
    var changed = JSON.stringify(ppl) !== JSON.stringify(S.people);
    S.people = ppl;
    if (S.host !== host) {
      S.host = host;
      host.addEventListener('click', onTap);
      S.mode = 'list';
      paint();
    } else if (changed && S.mode !== 'play') paint();
  }

  window.PanelGames = { register: register, show: show, list: function () { return GAMES.slice(); } };
})();
