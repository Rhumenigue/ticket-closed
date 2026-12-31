// Ticket Closed - pool shooter server. No dependencies.
// Online hosts set PORT. On your own machine: node server.js [port]
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const hosted = Boolean(process.env.PORT);
let port = Number(process.env.PORT || process.argv[2]) || 8080;
const lastPort = hosted ? port : port + 5, MAX_SOCKETS = 40, MAX_RATE = 120, MAX_PLAYERS = 16;
const files = {
  '/': ['text/html; charset=utf-8', fs.readFileSync(path.join(__dirname, 'index.html'))],
  '/crates.js': ['text/javascript', fs.readFileSync(path.join(__dirname, 'crates.js'))],
  '/three.min.js': ['text/javascript', fs.readFileSync(path.join(__dirname, 'three.min.js'))],
};
const clients = new Set();

// Crates: 3 hits break one, and it comes back later. Only blue ones leave a power.
const CRATE_HITS = 3, CRATE_BACK = 30000, DOUBLE_TIME = 10000, MAX_HP = 150;
const crates = require('./crates.js').map(b => ({ b, state: 0, hits: 0, power: 0, back: 0 }));
for (const c of crates) c.under = crates.filter(o => o !== c && Math.abs(o.b[4] - c.b[1]) < .01 && o.b[0] < c.b[3] && o.b[3] > c.b[0] && o.b[2] < c.b[5] && o.b[5] > c.b[2]);
const crateMsg = (i, quiet) => { const c = crates[i]; return `C|${i}|${c.state}|${c.state === 0 ? c.hits : c.state === 1 ? c.power : 0}|${quiet ? 1 : 0}`; };
function breakCrate(i) {
  const c = crates[i], blue = c.b[6] === 'blue';
  Object.assign(c, { state: blue ? 1 : 2, hits: 0, power: blue ? 1 + Math.floor(Math.random() * 5) : 0, back: Date.now() + CRATE_BACK });
  broadcast(crateMsg(i));
  crates.forEach((o, j) => { if (o.state === 0 && o.under.length && o.under.every(u => u.state !== 0)) breakCrate(j); });
}
const nobodyIn = c => ![...clients].some(p => p.joined && p.alive && p.pos && p.pos[0] > c.b[0] - .6 && p.pos[0] < c.b[3] + .6 && p.pos[2] > c.b[2] - .6 && p.pos[2] < c.b[5] + .6 && p.pos[1] < c.b[4] && p.pos[1] + 1.8 > c.b[1]);
let nextId = 0;

const urls = () => Object.values(os.networkInterfaces()).flat()
  .filter(a => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
  .map(a => `http://${a.address}:${port}`);

const server = http.createServer((req, res) => {
  let p = req.url.split('?')[0];
  if (p === '/index.html') p = '/';
  const f = p === '/info' ? ['text/plain', hosted ? 'online|' + [...clients].filter(c => c.joined).length : urls().join('|')] : files[p];
  res.writeHead(f ? 200 : 404, { 'Content-Type': f ? f[0] : 'text/plain', 'Cache-Control': 'no-cache' });
  res.end(f ? f[1] : 'Not found');
});

function frame(op, data) {
  const head = data.length < 126 ? Buffer.from([128 | op, data.length]) : Buffer.from([128 | op, 126, data.length >> 8, data.length & 255]);
  return Buffer.concat([head, data]);
}
const send = (c, msg) => { if (!c.closed) c.sock.write(frame(1, Buffer.from(msg))); };
const broadcast = (msg, except) => { for (const c of clients) if (c.joined && c !== except) send(c, msg); };
const roster = c => `N|${c.id}|${c.name}|${c.kills}|${c.deaths}|${c.alive ? 1 : 0}`;

function drop(c) {
  if (c.closed) return;
  c.closed = true;
  clients.delete(c);
  c.sock.destroy();
  if (c.joined) { broadcast('Q|' + c.id); console.log(`  - ${c.name} left`); }
}

function handle(c, msg) {
  const now = Date.now(), p = msg.split('|');
  c.seen = now;
  if (now - c.rateAt > 1000) { c.rateAt = now; c.rate = 0; }
  if (++c.rate > MAX_RATE) return;
  if (p[0] === 'J' && !c.joined) {
    if ([...clients].filter(o => o.joined).length >= MAX_PLAYERS) return send(c, 'F|');
    c.name = (p[1] || '').replace(/[\x00-\x1f\x7f-\x9f]/g, '').slice(0, 16).trim() || 'Player ' + c.id;
    c.joined = c.alive = true;
    c.safe = now + 1500;
    send(c, 'W|' + c.id);
    for (const o of clients) if (o.joined && o !== c) send(c, roster(o));
    broadcast(roster(c));
    crates.forEach((o, i) => { if (o.state !== 0 || o.hits) send(c, crateMsg(i, true)); });
    console.log(`  + ${c.name} joined`);
    return;
  }
  if (!c.joined || !c.alive) return;
  if (!p.slice(1).every(v => v.length > 0 && v.length < 24 && Number.isFinite(Number(v)))) return;
  if (p[0] === 'P' && p.length === 7) { c.pos = p.slice(1, 4).map(Number); broadcast(`P|${c.id}|${p.slice(1).join('|')}`, c); }
  else if (p[0] === 'G' && p.length === 2) {
    const o = crates[p[1]];
    if (!o || o.state !== 1 || !c.pos || Math.hypot(c.pos[0] - (o.b[0] + o.b[3]) / 2, c.pos[2] - (o.b[2] + o.b[5]) / 2) > 2.5) return;
    o.state = 2;
    if (o.power === 2) c.hp = Math.min(MAX_HP, c.hp + 50);
    if (o.power === 3) c.double = now + DOUBLE_TIME;
    broadcast(crateMsg(Number(p[1])));
    broadcast(`G|${c.id}|${o.power}|${c.hp}`);
  }
  else if (p[0] === 'S' && (p.length === 10 || p.length === 9)) {
    if (now - c.shot < 50) return;
    c.shot = now;
    broadcast(`S|${c.id}|${p.slice(1, 7).join('|')}`, c);
    const box = crates[Number(p[9]) - 1];
    if (box && box.state === 0) { box.hits += now < c.double ? 2 : 1; if (box.hits >= CRATE_HITS) breakCrate(Number(p[9]) - 1); else broadcast(crateMsg(Number(p[9]) - 1)); }
    const t = [...clients].find(o => o.joined && o !== c && String(o.id) === p[7]);
    if (!t || !t.alive || now < t.safe) return;
    t.hp = Math.max(0, t.hp - (p[8] === '2' ? 50 : p[8] === '1' ? 20 : 12) * (now < c.double ? 2 : 1));
    broadcast(`H|${t.id}|${t.hp}|${c.id}|${p[8]}`);
    if (t.hp > 0) return;
    t.alive = false; t.double = 0; t.deaths++; c.kills++; t.respawn = now + 3000;
    broadcast(`K|${t.id}|${c.id}|${t.deaths}|${c.kills}|${p[8]}`);
  }
}

server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (req.url !== '/ws' || !key || clients.size >= MAX_SOCKETS) return sock.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sock.setNoDelay(true);
  const c = { id: ++nextId, sock, hp: 100, kills: 0, deaths: 0, shot: 0, double: 0, pos: null, seen: Date.now(), rate: 0, rateAt: 0 };
  clients.add(c);
  let buf = Buffer.alloc(0);
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2 && !c.closed) {
      const op = buf[0] & 15;
      let len = buf[1] & 127, at = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
      if (len > 1024 || !(buf[1] & 128)) return drop(c);
      if (buf.length < at + 4 + len) return;
      const mask = buf.subarray(at, at + 4), data = Buffer.from(buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < len; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(at + 4 + len);
      if (op === 8) return drop(c);
      if (op === 9) sock.write(frame(10, data));
      if (op === 1) handle(c, data.toString());
    }
  });
  sock.on('error', () => drop(c));
  sock.on('close', () => drop(c));
});

setInterval(() => {
  const now = Date.now();
  for (const c of [...clients]) {
    if (now - c.seen > 120000) { drop(c); continue; }
    if (c.joined && !c.alive && now >= c.respawn) { c.alive = true; c.hp = 100; c.safe = now + 1500; broadcast('R|' + c.id); }
  }
  crates.forEach((o, i) => { if (o.state !== 0 && now >= o.back && o.under.every(u => u.state === 0) && nobodyIn(o)) { o.state = 0; o.hits = 0; broadcast(crateMsg(i)); } });
}, 100);

server.on('error', e => {
  if (e.code !== 'EADDRINUSE' || port >= lastPort) throw e;
  console.log(`Port ${port} is busy, trying the next one...`);
  server.listen(++port, '0.0.0.0');
});
server.on('listening', () => {
  console.log(`\n  TICKET CLOSED - server is running\n  You:        http://localhost:${port}`);
  for (const u of urls()) console.log(`  Colleagues: ${u}`);
  console.log('  Press Ctrl+C to stop.\n');
});
server.listen(port, '0.0.0.0');
