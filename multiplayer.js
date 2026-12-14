// Tower Dive multiplayer client: open sky + private rooms with ready-up and synced rounds.
// Needs window.towerDive = { getState, setRemotePlayers, onFinish, startRound, unlockAudio }.
(function () {
  const td = () => window.towerDive;
  let ws = null, myId = null, attempt = 0, timer = null, name = '', lastPos = null;
  let room = null, lastRound = null, board = [], errMsg = '', errTimer = null, skyCount = 0, online = false;
  const params = new URLSearchParams(location.search);
  let pendingJoin = (params.get('room') || '').toUpperCase().slice(0, 4);

  // ---------- styles ----------
  const css = `
  #mp{position:fixed;top:12px;right:12px;z-index:30;width:250px;background:rgba(9,12,15,.78);border:1px solid rgba(215,221,227,.16);
    color:#d7dde3;font:12px/1.6 "JetBrains Mono",ui-monospace,monospace;letter-spacing:.04em;backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
  #mp .hd{display:flex;justify-content:space-between;align-items:center;padding:7px 10px;border-bottom:1px solid rgba(215,221,227,.16);color:#ffb020;font-size:10px;letter-spacing:.22em;cursor:pointer}
  #mp .bd{padding:10px}
  #mp.min .bd{display:none}
  #mp input{width:100%;background:#0b0e11;border:1px solid rgba(215,221,227,.22);color:#d7dde3;font:inherit;padding:6px 8px;margin:0 0 8px;text-transform:uppercase;outline:none}
  #mp input:focus{border-color:#ffb020}
  #mp button{display:block;width:100%;background:transparent;border:1px solid rgba(215,221,227,.3);color:#d7dde3;font:700 11px "JetBrains Mono",monospace;letter-spacing:.18em;padding:8px;margin:0 0 8px;cursor:pointer;text-transform:uppercase}
  #mp button:hover{border-color:#ffb020;color:#ffb020}
  #mp button.go{border-color:#ffb020;color:#0b0e11;background:#ffb020}
  #mp button.go:disabled{background:transparent;color:#7b8590;border-color:rgba(215,221,227,.2);cursor:not-allowed}
  #mp button.ok{border-color:#5fe3ff;color:#5fe3ff}
  #mp .row{display:flex;gap:8px}
  #mp .row>*{flex:1}
  #mp .k{color:#7b8590;font-size:10px;letter-spacing:.2em}
  #mp .code{font:700 34px/1.1 Oswald,Impact,sans-serif;letter-spacing:.18em;color:#fff;margin:2px 0 4px}
  #mp .pl{display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px dashed rgba(215,221,227,.1)}
  #mp .pl .r{font-weight:700}
  #mp .pl .r.y{color:#5fe3ff}#mp .pl .r.n{color:#7b8590}
  #mp .err{color:#ff3b2f;margin:0 0 8px;font-size:11px}
  #mp .res{margin-top:6px}
  #mp .res .w{color:#5fe3ff}#mp .res .l{color:#ff3b2f}
  #mp .lb{margin-top:10px;padding-top:8px;border-top:1px solid rgba(215,221,227,.16)}
  #mp .small{font-size:10px;color:#7b8590}
  #mpCount{position:fixed;inset:0;z-index:40;display:none;align-items:center;justify-content:center;pointer-events:none;
    font:700 min(34vw,260px)/1 Oswald,Impact,sans-serif;color:#ffb020;text-shadow:0 0 40px rgba(255,176,32,.5)}
  @media (max-width:640px){#mp{width:200px;font-size:11px}#mp .code{font-size:26px}}
  `;

  // ---------- helpers ----------
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'disabled') e.disabled = !!v; else e.setAttribute(k, v);
    }
    for (const c of kids) if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return e;
  };
  const open = () => ws && ws.readyState === 1;
  function send(o) { if (open()) { try { ws.send(JSON.stringify(o)); } catch (e) {} } }
  const unlock = () => { try { td() && td().unlockAudio && td().unlockAudio(); } catch (e) {} };
  function getName() {
    let n = '';
    try { n = localStorage.getItem('towerDiveName') || ''; } catch (e) {}
    return n || 'DIVER' + Math.floor(100 + Math.random() * 900);
  }
  function setName(n) {
    n = String(n || '').replace(/\s+/g, ' ').trim().slice(0, 16);
    if (!n || n === name) return;
    name = n; try { localStorage.setItem('towerDiveName', n); } catch (e) {}
    send({ type: 'join', name });
  }
  function flashErr(msg) { errMsg = msg; clearTimeout(errTimer); errTimer = setTimeout(() => { errMsg = ''; render(); }, 4000); render(); }

  // ---------- UI ----------
  let panel, body, countEl, minimized = false;
  function build() {
    document.head.appendChild(el('style', {}, css));
    panel = el('div', { id: 'mp' });
    const hd = el('div', { class: 'hd', onclick: () => { minimized = !minimized; panel.classList.toggle('min', minimized); } }, el('span', { id: 'mpTitle' }, 'MULTIPLAYER'), el('span', { id: 'mpToggle' }, '—'));
    body = el('div', { class: 'bd' });
    panel.appendChild(hd); panel.appendChild(body);
    // keep clicks and keys inside the panel from reaching the game
    for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'keydown']) panel.addEventListener(ev, (e) => e.stopPropagation());
    document.body.appendChild(panel);
    countEl = el('div', { id: 'mpCount' }); document.body.appendChild(countEl);
  }
  function render() {
    if (!body) return;
    body.textContent = '';
    document.getElementById('mpTitle').textContent = room ? 'ROOM ' + room.code : 'MULTIPLAYER';
    if (errMsg) body.appendChild(el('div', { class: 'err' }, errMsg));
    if (!online) {
      body.appendChild(el('div', { class: 'small' }, 'Connecting to server… (solo play works meanwhile)'));
      return;
    }
    if (!room) {
      body.appendChild(el('div', { class: 'k' }, 'CALLSIGN'));
      const nameIn = el('input', { maxlength: '16', value: name, onchange: (e) => setName(e.target.value), onblur: (e) => setName(e.target.value) });
      body.appendChild(nameIn);
      body.appendChild(el('button', { class: 'go', onclick: () => { unlock(); setName(nameIn.value); send({ type: 'create' }); } }, 'Create room'));
      const codeIn = el('input', { maxlength: '4', placeholder: 'ROOM CODE', onkeydown: (e) => { if (e.key === 'Enter') joinBtn.click(); } });
      const joinBtn = el('button', { onclick: () => { unlock(); setName(nameIn.value); const c = codeIn.value.trim().toUpperCase(); if (c.length === 4) send({ type: 'joinRoom', code: c }); else flashErr('Enter a 4-character code'); } }, 'Join');
      body.appendChild(el('div', { class: 'row' }, codeIn, joinBtn));
      body.appendChild(el('div', { class: 'small' }, 'Open sky: ' + skyCount + ' diver' + (skyCount === 1 ? '' : 's') + ' online'));
    } else {
      const me = room.players.find((p) => p.id === myId) || {};
      const host = room.hostId === myId;
      body.appendChild(el('div', { class: 'k' }, 'ROOM CODE'));
      body.appendChild(el('div', { class: 'code' }, room.code));
      const link = location.origin + location.pathname + '?room=' + room.code;
      body.appendChild(el('button', { onclick: () => { try { navigator.clipboard.writeText(link); flashErr('Invite link copied'); } catch (e) { flashErr(link); } } }, 'Copy invite link'));
      body.appendChild(el('div', { class: 'k' }, 'DIVERS ' + room.players.length));
      for (const p of room.players) {
        const status = room.phase === 'lobby' ? (p.ready ? 'READY' : 'NOT READY') : (p.done ? 'LANDED' : 'IN AIR');
        body.appendChild(el('div', { class: 'pl' },
          el('span', {}, (p.id === room.hostId ? '★ ' : '') + p.name + (p.id === myId ? ' (you)' : '')),
          el('span', { class: 'r ' + (p.ready || p.done ? 'y' : 'n') }, status)));
      }
      body.appendChild(el('div', { style: 'height:8px' }));
      if (room.phase === 'lobby') {
        body.appendChild(el('button', { class: me.ready ? 'ok' : '', onclick: () => { unlock(); send({ type: 'ready', ready: !me.ready }); } }, me.ready ? '✓ Ready (click to cancel)' : 'Ready up'));
        if (host) {
          const allReady = room.players.every((p) => p.ready);
          body.appendChild(el('button', { class: 'go', disabled: !allReady, onclick: () => { unlock(); send({ type: 'start' }); } }, allReady ? 'Start round' : 'Waiting for ready…'));
        } else body.appendChild(el('div', { class: 'small' }, 'Host starts the round when everyone is ready.'));
      } else {
        body.appendChild(el('div', { class: 'small' }, room.phase === 'countdown' ? 'Round starting…' : 'Round live. Results when everyone lands.'));
      }
      body.appendChild(el('button', { onclick: () => send({ type: 'leaveRoom' }) }, 'Leave room'));
      if (lastRound) {
        const res = el('div', { class: 'res' }, el('div', { class: 'k' }, 'LAST ROUND'));
        lastRound.forEach((r, i) => res.appendChild(el('div', { class: 'pl' },
          el('span', {}, (i + 1) + '. ' + r.name),
          el('span', { class: r.win ? 'w' : 'l' }, r.dnf ? 'DNF' : r.win ? r.dist.toFixed(1) + 'M' : 'DEAD'))));
        body.appendChild(res);
      }
    }
    if (board.length) {
      const lb = el('div', { class: 'lb' }, el('div', { class: 'k' }, 'GLOBAL · BEST LANDINGS'));
      board.slice(0, 5).forEach((r, i) => lb.appendChild(el('div', { class: 'pl' },
        el('span', {}, (i + 1) + '. ' + r.name),
        el('span', {}, (r.wins ? r.wins + 'W · ' : '') + (isFinite(r.best) && r.best !== null ? Number(r.best).toFixed(1) + 'M' : '—')))));
      body.appendChild(lb);
    }
  }

  // ---------- countdown ----------
  let countTimers = [];
  function countdown(ms) {
    countTimers.forEach(clearTimeout); countTimers = [];
    const steps = Math.floor(ms / 1000);
    const show = (txt) => { countEl.textContent = txt; countEl.style.display = 'flex'; };
    const first = ms - steps * 1000;
    for (let i = 0; i < steps; i++) countTimers.push(setTimeout(() => show(String(steps - i)), first + i * 1000));
    countTimers.push(setTimeout(() => show('GO'), ms));
    countTimers.push(setTimeout(() => { countEl.style.display = 'none'; }, ms + 700));
  }

  // ---------- socket ----------
  function connect() {
    clearTimeout(timer);
    try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host); }
    catch (e) { return retry(); }
    ws.onopen = () => {
      attempt = 0; online = true; send({ type: 'join', name });
      if (pendingJoin.length === 4) { send({ type: 'joinRoom', code: pendingJoin }); pendingJoin = ''; }
      render();
    };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!m) return;
      switch (m.type) {
        case 'welcome': myId = m.id; break;
        case 'players':
          if (Array.isArray(m.list)) {
            skyCount = m.list.length;
            try { td() && td().setRemotePlayers && td().setRemotePlayers(m.list.filter((p) => p.id !== myId)); } catch (e) {}
            if (!room && panel && !document.activeElement?.closest?.('#mp')) render();
          }
          break;
        case 'leaderboard': if (Array.isArray(m.list)) { board = m.list; if (!document.activeElement?.closest?.('#mp')) render(); } break;
        case 'room':
          room = m.code ? m : null; if (!room) lastRound = null;
          try { if (room) history.replaceState(null, '', '?room=' + room.code); else history.replaceState(null, '', location.pathname); } catch (e) {}
          render(); break;
        case 'start':
          try { td() && td().startRound && td().startRound(m.seed, m.slot, m.in); } catch (e) {}
          countdown(m.in); break;
        case 'round': lastRound = m.results; render(); break;
        case 'error': flashErr(m.msg || 'Error'); break;
      }
    };
    ws.onclose = () => {
      online = false; room = null;
      try { td() && td().setRemotePlayers && td().setRemotePlayers([]); } catch (e) {}
      render(); retry();
    };
    ws.onerror = () => {};
  }
  function retry() {
    clearTimeout(timer);
    const d = Math.min(15000, 500 * Math.pow(2, attempt++)) + Math.random() * 300;
    timer = setTimeout(connect, d);
  }

  function start() {
    if (!window.towerDive || typeof WebSocket === 'undefined') return;
    if (location.protocol === 'file:') return; // opened as a plain file: no server, stay solo
    name = getName();
    build(); render(); connect();
    // only show the panel on the title and result screens, never mid-flight
    setInterval(() => {
      let st = ''; try { st = td().getState().state; } catch (e) {}
      const hide = st === 'flying' || (countEl && countEl.style.display === 'flex');
      panel.style.display = hide ? 'none' : '';
    }, 200);
    setInterval(() => {
      if (!open() || !td() || typeof td().getState !== 'function') return;
      let s; try { s = td().getState(); } catch (e) { return; }
      if (!s) return;
      const p = s.pos || s;
      lastPos = { x: p.x, z: p.z };
      send({ type: 'state', x: p.x, y: p.y, z: p.z, yaw: s.yaw, pitch: s.pitch, roll: s.roll, alive: s.alive !== undefined ? s.alive : s.state !== 'dead' });
    }, 1000 / 15);
    const prev = td().onFinish;
    td().onFinish = function (a, b) {
      try { if (typeof prev === 'function') prev.apply(this, arguments); } catch (e) {}
      const r = a && typeof a === 'object' ? a : { win: a, dist: b };
      let dist = Number(r.dist);
      if (!isFinite(dist)) {
        try { const pool = td().getPoolPosition && td().getPoolPosition(); if (pool && lastPos) dist = Math.hypot(lastPos.x - pool.x, lastPos.z - pool.z); } catch (e) {}
      }
      send({ type: 'result', win: !!r.win, dist: isFinite(dist) ? dist : 9999, kmh: Number(r.kmh) || 0 });
    };
  }

  let tries = 0;
  (function wait() {
    if (window.towerDive && document.body) return start();
    if (++tries < 150) setTimeout(wait, 100);
  })();
})();
