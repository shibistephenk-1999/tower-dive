'use strict';
// Tower Dive server: static files + WebSocket multiplayer on one port.
// Zero dependencies: run with `node server.js`, no npm install needed.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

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

// ---- minimal WebSocket (RFC 6455) server, text frames only ----
const MAX_PAYLOAD = 4096;
class Socket extends EventEmitter {
  constructor(sock) {
    super(); this.sock = sock; this.readyState = 1; this.buf = Buffer.alloc(0);
    sock.setNoDelay(true);
    sock.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); if (this.buf.length > 65536) return this.destroy(); this.parse(); });
    sock.on('close', () => this.finish());
    sock.on('error', (e) => { this.emit('error', e); this.finish(); });
  }
  parse() {
    for (;;) {
      const b = this.buf; if (b.length < 2) return;
      const op = b[0] & 15, masked = (b[1] & 128) !== 0; let len = b[1] & 127, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) return this.destroy();
      if (len > MAX_PAYLOAD) return this.close(1009);
      const start = off + (masked ? 4 : 0), end = start + len;
      if (b.length < end) return;
      const payload = Buffer.from(b.subarray(start, end));
      if (masked) { const mk = b.subarray(off, off + 4); for (let i = 0; i < payload.length; i++) payload[i] ^= mk[i & 3]; }
      this.buf = b.subarray(end);
      if (op === 1) this.emit('message', payload);
      else if (op === 8) return this.close();
      else if (op === 9) this.frame(10, payload);
    }
  }
  frame(op, data) {
    if (this.readyState !== 1) return;
    const n = data.length; let h;
    if (n < 126) h = Buffer.from([0x80 | op, n]);
    else { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(n, 2); }
    try { this.sock.write(Buffer.concat([h, data])); } catch (e) {}
  }
  send(str) { const d = Buffer.from(str); if (d.length < 65536) this.frame(1, d); }
  close(code = 1000) {
    if (this.readyState !== 1) return;
    const b = Buffer.alloc(2); b.writeUInt16BE(code); this.frame(8, b);
    this.readyState = 2; this.sock.end(); setTimeout(() => this.destroy(), 2000).unref();
  }
  destroy() { this.sock.destroy(); this.finish(); }
  finish() { if (this.readyState === 3) return; this.readyState = 3; this.emit('close'); }
}
const wss = new EventEmitter();
server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') return sock.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  wss.emit('connection', new Socket(sock));
});

// ---- multiplayer ----
// Players with no room share an "open sky". Rooms: create -> share code -> everyone readies up -> host starts a synced round.
const players = new Map(); // id -> {id,name,x,y,z,yaw,pitch,roll,alive,ready,room,ws}
const board = new Map();   // key -> {name,best,wins,plays}
const rooms = new Map();   // code -> {code,hostId,phase,members:Set,results:Map,timer}
let nextId = 1;
const MAX_PLAYERS = 200, ROOM_MAX = 16, COUNTDOWN_MS = 3500, ROUND_MAX_MS = 150000;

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
const roomSend = (r, obj) => { const s = JSON.stringify(obj); for (const id of r.members) { const p = players.get(id); if (p && p.ws.readyState === 1) { try { p.ws.send(s); } catch (e) {} } } };

function topBoard() {
  return [...board.values()]
    .sort((a, b) => b.wins - a.wins || a.best - b.best)
    .slice(0, 10)
    .map((e) => ({ name: e.name, best: Math.round(e.best * 100) / 100, wins: e.wins, plays: e.plays }));
}
function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) { let c = ''; for (let i = 0; i < 4; i++) c += A[crypto.randomInt(A.length)]; if (!rooms.has(c)) return c; }
}
function roomView(r) {
  return {
    type: 'room', code: r.code, hostId: r.hostId, phase: r.phase,
    players: [...r.members].map((id) => { const p = players.get(id); return { id, name: p.name, ready: !!p.ready, done: r.results.has(id) }; }),
  };
}
function leaveRoom(p) {
  const r = rooms.get(p.room); p.room = null; p.ready = false;
  if (!r) return;
  r.members.delete(p.id);
  if (!r.members.size) { clearTimeout(r.timer); rooms.delete(r.code); return; }
  if (r.hostId === p.id) r.hostId = [...r.members][0];
  if (r.phase !== 'lobby') maybeEndRound(r);
  roomSend(r, roomView(r));
}
function maybeEndRound(r) {
  if (r.phase === 'lobby') return;
  for (const id of r.members) if (!r.results.has(id)) return;
  endRound(r);
}
function endRound(r) {
  if (r.phase === 'lobby') return;
  clearTimeout(r.timer);
  const results = [...r.members].map((id) => r.results.get(id) || { name: players.get(id).name, win: false, dist: null, kmh: null, dnf: true });
  results.sort((a, b) => (b.win - a.win) || ((a.dist ?? 1e9) - (b.dist ?? 1e9)));
  roomSend(r, { type: 'round', code: r.code, results });
  r.phase = 'lobby'; r.results = new Map();
  for (const id of r.members) players.get(id).ready = false;
  roomSend(r, roomView(r));
}

wss.on('connection', (ws) => {
  let me = null;
  ws.on('error', () => {});
  ws.on('message', (data) => {
    let m;
    try { m = JSON.parse(data.toString()); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'join') {
      if (me) { me.name = cleanName(m.name); const r = rooms.get(me.room); if (r) roomSend(r, roomView(r)); return; }
      if (players.size >= MAX_PLAYERS) { ws.close(1013); return; }
      me = { id: nextId++, name: cleanName(m.name), x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, alive: true, ready: false, room: null, ws };
      players.set(me.id, me);
      send(ws, { type: 'welcome', id: me.id });
      send(ws, { type: 'leaderboard', list: topBoard() });
      return;
    }
    if (!me) return;
    switch (m.type) {
      case 'state':
        me.x = num(m.x, 1e5); me.y = num(m.y, 1e5); me.z = num(m.z, 1e5);
        me.yaw = num(m.yaw, 1e3); me.pitch = num(m.pitch, 1e3); me.roll = num(m.roll, 1e3);
        me.alive = m.alive !== false;
        break;
      case 'create': {
        if (me.room) leaveRoom(me);
        const r = { code: newCode(), hostId: me.id, phase: 'lobby', members: new Set([me.id]), results: new Map(), timer: null };
        rooms.set(r.code, r); me.room = r.code; me.ready = false;
        send(ws, roomView(r));
        break;
      }
      case 'joinRoom': {
        const code = String(m.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
        const r = rooms.get(code);
        if (!r) return send(ws, { type: 'error', msg: 'Room ' + (code || '?') + ' not found' });
        if (r.members.has(me.id)) return send(ws, roomView(r));
        if (r.phase !== 'lobby') return send(ws, { type: 'error', msg: 'Round in progress. Try again in a moment.' });
        if (r.members.size >= ROOM_MAX) return send(ws, { type: 'error', msg: 'Room is full' });
        if (me.room) leaveRoom(me);
        r.members.add(me.id); me.room = r.code; me.ready = false;
        roomSend(r, roomView(r));
        break;
      }
      case 'leaveRoom':
        leaveRoom(me); send(ws, { type: 'room', code: null });
        break;
      case 'ready': {
        const r = rooms.get(me.room);
        if (!r || r.phase !== 'lobby') return;
        me.ready = !!m.ready; roomSend(r, roomView(r));
        break;
      }
      case 'start': {
        const r = rooms.get(me.room);
        if (!r || r.hostId !== me.id || r.phase !== 'lobby') return;
        const notReady = [...r.members].filter((id) => !players.get(id).ready);
        if (notReady.length) return send(ws, { type: 'error', msg: 'Waiting on: ' + notReady.map((id) => players.get(id).name).join(', ') });
        r.phase = 'countdown'; r.results = new Map();
        const seed = crypto.randomInt(1, 2 ** 31), order = [...r.members];
        order.forEach((id, slot) => send(players.get(id).ws, { type: 'start', seed, slot, in: COUNTDOWN_MS }));
        roomSend(r, roomView(r));
        r.timer = setTimeout(() => { r.phase = 'running'; roomSend(r, roomView(r)); r.timer = setTimeout(() => endRound(r), ROUND_MAX_MS); }, COUNTDOWN_MS);
        break;
      }
      case 'result': {
        const dist = num(m.dist, 1e6, NaN);
        if (!Number.isFinite(dist) || dist < 0) return;
        const win = m.win === true, kmh = num(m.kmh, 2000, 0);
        const key = me.name.toLowerCase();
        let e = board.get(key);
        if (!e) { e = { name: me.name, best: Infinity, wins: 0, plays: 0 }; board.set(key, e); }
        e.plays++;
        if (win) { e.wins++; if (dist < e.best) e.best = dist; }
        if (board.size > 2000) { const worst = [...board.entries()].sort((a, b) => a[1].wins - b[1].wins)[0]; board.delete(worst[0]); }
        broadcast({ type: 'leaderboard', list: topBoard() });
        const r = rooms.get(me.room);
        if (r && r.phase !== 'lobby' && !r.results.has(me.id)) {
          r.results.set(me.id, { name: me.name, win, dist: Math.round(dist * 10) / 10, kmh: Math.round(kmh) });
          roomSend(r, roomView(r));
          maybeEndRound(r);
        }
        break;
      }
    }
  });
  ws.on('close', () => { if (me) { leaveRoom(me); players.delete(me.id); } });
});

// Positions: room members see their room; everyone else shares the open sky.
setInterval(() => {
  if (!players.size) return;
  const groups = new Map();
  for (const p of players.values()) {
    const k = p.room || '';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  for (const list of groups.values()) {
    const s = JSON.stringify({ type: 'players', list: list.map((p) => ({ id: p.id, name: p.name, x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, roll: p.roll })) });
    for (const p of list) if (p.ws.readyState === 1) { try { p.ws.send(s); } catch (e) {} }
  }
}, 100);

server.listen(PORT, () => console.log('Tower Dive listening on port ' + PORT));
