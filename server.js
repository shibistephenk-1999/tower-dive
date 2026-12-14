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
      if (players.size >= MAX_PLAYERS) { ws.close(1013); return; }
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
