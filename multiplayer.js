// Tower Dive multiplayer client. Plain ES module, no imports.
// Needs window.towerDive = { getState(), setRemotePlayers(list), onFinish }.
(function () {
  const td = () => window.towerDive;
  let ws = null, myId = null, attempt = 0, timer = null, stateTimer = null, name = '', lastPos = null;

  function getName() {
    let n = '';
    try { n = localStorage.getItem('towerDiveName') || ''; } catch (e) {}
    if (!n) {
      try { n = window.prompt('Pick a nickname (max 16 chars):', '') || ''; } catch (e) {}
      n = n.replace(/\s+/g, ' ').trim().slice(0, 16) || 'Diver' + Math.floor(Math.random() * 1000);
      try { localStorage.setItem('towerDiveName', n); } catch (e) {}
    }
    return n;
  }

  // Leaderboard overlay
  let box = null;
  function ui() {
    if (box) return box;
    if (!document.body) return null;
    box = document.createElement('div');
    box.style.cssText = 'position:fixed;top:206px;left:12px;z-index:20;min-width:200px;max-width:240px;padding:8px 12px;' +
      'background:rgba(9,12,15,.66);border:1px solid rgba(215,221,227,.16);color:#d7dde3;font:11px/1.7 "JetBrains Mono",ui-monospace,monospace;letter-spacing:.04em;pointer-events:none;';
    document.body.appendChild(box);
    return box;
  }
  function render(list) {
    const b = ui(); if (!b) return;
    b.textContent = '';
    const h = document.createElement('div');
    h.style.cssText = 'font-weight:700;margin-bottom:2px';
    h.textContent = 'Best landings';
    b.appendChild(h);
    if (!list.length) { const e = document.createElement('div'); e.textContent = 'No landings yet'; b.appendChild(e); }
    list.slice(0, 10).forEach((r, i) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;justify-content:space-between;gap:8px;white-space:nowrap';
      const a = document.createElement('span');
      a.style.cssText = 'overflow:hidden;text-overflow:ellipsis';
      a.textContent = (i + 1) + '. ' + r.name;
      const c = document.createElement('span');
      c.textContent = Number(r.best).toFixed(1) + 'm' + (r.wins ? ' (' + r.wins + 'W)' : '');
      row.appendChild(a); row.appendChild(c); b.appendChild(row);
    });
  }

  const open = () => ws && ws.readyState === 1;
  function send(o) { if (open()) { try { ws.send(JSON.stringify(o)); } catch (e) {} } }

  function connect() {
    clearTimeout(timer);
    try {
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
    } catch (e) { return retry(); }
    ws.onopen = () => { attempt = 0; send({ type: 'join', name }); };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!m) return;
      if (m.type === 'welcome') myId = m.id;
      else if (m.type === 'players' && Array.isArray(m.list)) {
        try { if (td() && typeof td().setRemotePlayers === 'function') td().setRemotePlayers(m.list.filter((p) => p.id !== myId)); } catch (e) {}
      } else if (m.type === 'leaderboard' && Array.isArray(m.list)) render(m.list);
    };
    ws.onclose = () => { try { if (td() && td().setRemotePlayers) td().setRemotePlayers([]); } catch (e) {} retry(); };
    ws.onerror = () => {};
  }
  function retry() {
    clearTimeout(timer);
    const d = Math.min(15000, 500 * Math.pow(2, attempt++)) + Math.random() * 300;
    timer = setTimeout(connect, d);
  }

  function start() {
    if (!window.towerDive || typeof WebSocket === 'undefined') return;
    name = getName();
    render([]);
    connect();
    stateTimer = setInterval(() => {
      if (!open() || !td() || typeof td().getState !== 'function') return;
      let s; try { s = td().getState(); } catch (e) { return; }
      if (!s) return;
      const p = s.pos || s; // game exposes {pos:{x,y,z}, state}; also accept flat {x,y,z}
      lastPos = { x: p.x, z: p.z };
      send({ type: 'state', x: p.x, y: p.y, z: p.z, yaw: s.yaw, pitch: s.pitch, roll: s.roll,
        alive: s.alive !== undefined ? s.alive : s.state !== 'dead' });
    }, 1000 / 15);
    // onFinish: assigned callback; accepts (result) or (win, dist).
    const prev = td().onFinish;
    td().onFinish = function (a, b) {
      try { if (typeof prev === 'function') prev.apply(this, arguments); } catch (e) {}
      const r = a && typeof a === 'object' ? a : { win: a, dist: b };
      let dist = Number(r.dist);
      if (!isFinite(dist)) { // game only reports win/loss: derive distance from last position and pool centre
        try {
          const pool = td().getPoolPosition && td().getPoolPosition();
          if (pool && lastPos) dist = Math.hypot(lastPos.x - pool.x, lastPos.z - pool.z);
        } catch (e) {}
      }
      send({ type: 'result', win: !!r.win, dist: isFinite(dist) ? dist : 9999 });
    };
  }

  // The game script may define window.towerDive slightly later; wait briefly.
  let tries = 0;
  (function wait() {
    if (window.towerDive) return start();
    if (++tries < 100) setTimeout(wait, 100);
  })();
})();
