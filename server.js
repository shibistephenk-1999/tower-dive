'use strict';
// Tower Dive server: static files + WebSocket multiplayer on one port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const ROOT = __dirname;
const PORT = process.env.PORT || 3000;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.txt': 'text/plain; charset=utf-8',
};
// Only these top-level things are public (keeps server.js, package.json etc. private).
const BLOCKED = new Set(['server.js', 'package.json', 'package-lock.json', 'render.yaml']);

const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
  catch (e) { res.writeHead(400); return res.end('Bad request'); }
  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, players: players.size }));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end('Method not allowed'); }
  if (pathname.includes('\0')) { res.writeHead(400); return res.end('Bad request'); }
  if (pathname === '/') pathname = '/index.html';
  const file = path.resolve(ROOT, '.' + path.posix.normalize(pathname));
  const rel = path.relative(ROOT, file);
  const first = rel.split(path.sep)[0];
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || first.startsWith('.') ||
      first === 'node_modules' || BLOCKED.has(rel)) {
    res.writeHead(404); return res.end('Not found');
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size, 'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
});

// ---- multiplayer ----
const wss = new WebSocketServer({ server, maxPayload: 4096 });
const players = new Map(); // id -> {id,name,x,y,z,yaw,pitch,roll,alive,ws,joined}
const board = new Map();   // key -> {name,best,wins,plays}
let nextId = 1;
const MAX_PLAYERS = 64;

const num = (v, lim, d = 0) => {
  v = Number(v);
  if (!Number.isFinite(v)) return d;
  return Math.max(-lim, Math.min(lim, v));
};
const cleanName = (n) => {
  n = String(n == null ? '' : n).replace(/[\u0000-\u001f\u007f<>&"'`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
  return n || 'Anon';
};
const send = (ws, obj) => { if (ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); } catch (e) {} } };
const broadcast = (obj) => { const s = JSON.stringify(obj); for (const p of players.values()) if (p.ws.readyState === 1) { try { p.ws.send(s); } catch (e) {} } };

function topBoard() {
  return [...board.values()]
    .sort((a, b) => a.best - b.best || b.wins - a.wins)
    .slice(0, 10)
    .map((e) => ({ name: e.name, best: Math.round(e.best * 100) / 100, wins: e.wins, plays: e.plays }));
}

wss.on('connection', (ws) => {
  let me = null;
  ws.on('error', () => {});
  ws.on('message', (data) => {
    let m;
    try { m = JSON.parse(data.toString()); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'join') {
      if (me) { me.name = cleanName(m.name); return; }
      if (players.size >= MAX_PLAYERS) { ws.close(1013, 'full'); return; }
      me = { id: nextId++, name: cleanName(m.name), x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, alive: true, ws };
      players.set(me.id, me);
      send(ws, { type: 'welcome', id: me.id });
      send(ws, { type: 'leaderboard', list: topBoard() });
    } else if (!me) {
      return;
    } else if (m.type === 'state') {
      me.x = num(m.x, 1e5); me.y = num(m.y, 1e5); me.z = num(m.z, 1e5);
      me.yaw = num(m.yaw, 1e3); me.pitch = num(m.pitch, 1e3); me.roll = num(m.roll, 1e3);
      me.alive = m.alive !== false;
    } else if (m.type === 'result') {
      const dist = num(m.dist, 1e6, NaN);
      if (!Number.isFinite(dist) || dist < 0) return;
      const key = me.name.toLowerCase();
      let e = board.get(key);
      if (!e) { e = { name: me.name, best: Infinity, wins: 0, plays: 0 }; board.set(key, e); }
      e.plays++;
      if (m.win === true) e.wins++;
      if (dist < e.best) e.best = dist;
      if (board.size > 2000) { // keep memory bounded: drop worst
        const worst = [...board.entries()].sort((a, b) => b[1].best - a[1].best)[0];
        board.delete(worst[0]);
      }
      broadcast({ type: 'leaderboard', list: topBoard() });
    }
  });
  ws.on('close', () => { if (me) players.delete(me.id); });
});

setInterval(() => {
  if (!players.size) return;
  const list = [];
  for (const p of players.values()) list.push({ id: p.id, name: p.name, x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, roll: p.roll });
  broadcast({ type: 'players', list });
}, 100);

server.listen(PORT, () => console.log('Tower Dive listening on port ' + PORT));
