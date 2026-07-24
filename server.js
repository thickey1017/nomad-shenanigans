'use strict';

/**
 * Nomad OS — Balloon Pop
 * A tiny zero-dependency realtime multiplayer server.
 *
 * Transport: Server-Sent Events (server -> clients) + POST /action (clients -> server).
 * This gives genuine cross-device multiplayer with no npm dependencies and a
 * trivial deploy story. The server is fully authoritative over game state.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

// ---- Config (all tweakable via env) ----------------------------------------
const PORT = Number(process.env.PORT || 3000);
const PASSCODE = String(process.env.PASSCODE || 'NOMADOS').toUpperCase();
const START_KEY = String(process.env.START_KEY || 'bread').toLowerCase();
const COUNTDOWN_MS = Number(process.env.COUNTDOWN_MS || 3000);
const SPAWN_INTERVAL_MS = Number(process.env.SPAWN_INTERVAL_MS || 150);
const MAX_ON_SCREEN = Number(process.env.MAX_ON_SCREEN || 600);
// Target pops needed to win. Scales with number of players at game start.
const TARGET_MIN = Number(process.env.TARGET_MIN || 1000);
const TARGET_PER_PLAYER = Number(process.env.TARGET_PER_PLAYER || 25);

// ---- State ------------------------------------------------------------------
const state = {
  phase: 'LOBBY', // LOBBY -> COUNTDOWN -> PLAYING -> REVEAL
  balloons: new Map(), // id -> { id, x, y, hue, size, sway }
  popped: 0,
  target: TARGET_MIN,
  countdownEndsAt: 0,
};

const clients = new Map(); // clientId -> { res }
const players = new Map(); // clientId -> { name, score }  (entered passcode + name)
let nextClientId = 1;
let nextBalloonId = 1;
let spawnTimer = null;
let countdownTimer = null;
let resetTimer = null;

const PALETTE = [4, 18, 45, 145, 175, 200, 260, 320, 340];

function log(...a) { console.log('[balloons]', ...a); }

function leaderboard() {
  return [...players.entries()]
    .map(([id, p]) => ({ id, name: p.name, score: p.score }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients.values()) {
    try { c.res.write(payload); } catch (_) { /* dropped */ }
  }
}

function sendTo(res, event, data) {
  try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch (_) {}
}

function snapshot() {
  return {
    phase: state.phase,
    popped: state.popped,
    target: state.target,
    players: players.size,
    leaderboard: leaderboard(),
    countdownMs: state.phase === 'COUNTDOWN' ? Math.max(0, state.countdownEndsAt - Date.now()) : 0,
    balloons: [...state.balloons.values()],
  };
}

function roster() {
  return { players: players.size, leaderboard: leaderboard() };
}

function makeBalloon() {
  const id = nextBalloonId++;
  return {
    id,
    x: 0.05 + Math.random() * 0.9, // 0..1 of viewport width
    y: 0.08 + Math.random() * 0.82, // 0..1 of viewport height
    hue: PALETTE[(Math.random() * PALETTE.length) | 0],
    size: 0.75 + Math.random() * 0.6, // scale factor
    sway: (Math.random() * 4).toFixed(2), // animation delay seconds
  };
}

function clearTimers() {
  if (spawnTimer) { clearInterval(spawnTimer); spawnTimer = null; }
  if (countdownTimer) { clearTimeout(countdownTimer); countdownTimer = null; }
}

function resetScores() {
  for (const p of players.values()) p.score = 0;
}

function resetToLobby() {
  clearTimers();
  state.phase = 'LOBBY';
  state.balloons.clear();
  state.popped = 0;
  state.target = TARGET_MIN;
  state.countdownEndsAt = 0;
  resetScores();
  log('-> LOBBY');
  broadcast('state', snapshot());
}

function startCountdown() {
  clearTimers();
  state.phase = 'COUNTDOWN';
  state.balloons.clear();
  state.popped = 0;
  resetScores();
  state.countdownEndsAt = Date.now() + COUNTDOWN_MS;
  log('-> COUNTDOWN, players', players.size);
  broadcast('state', snapshot());
  countdownTimer = setTimeout(startPlaying, COUNTDOWN_MS);
}

function startPlaying() {
  clearTimers();
  state.phase = 'PLAYING';
  state.popped = 0;
  state.balloons.clear();
  state.target = Math.max(TARGET_MIN, players.size * TARGET_PER_PLAYER);
  resetScores();
  log('-> PLAYING, target', state.target, 'players', players.size);
  broadcast('state', snapshot());
  spawnTimer = setInterval(spawnTick, SPAWN_INTERVAL_MS);
}

function spawnTick() {
  if (state.phase !== 'PLAYING') return;
  if (state.balloons.size >= MAX_ON_SCREEN) return; // let it stay full, don't grow unbounded
  const count = Math.min(1 + players.size, 6);
  const fresh = [];
  for (let i = 0; i < count && state.balloons.size < MAX_ON_SCREEN; i++) {
    const b = makeBalloon();
    state.balloons.set(b.id, b);
    fresh.push(b);
  }
  if (fresh.length) broadcast('spawn', { balloons: fresh });
}

function popBalloon(id, byId) {
  if (state.phase !== 'PLAYING') return;
  if (!state.balloons.has(id)) return;
  state.balloons.delete(id);
  state.popped++;
  const p = players.get(byId);
  if (p) p.score++;
  broadcast('pop', {
    id,
    popped: state.popped,
    target: state.target,
    by: byId,
    byName: p ? p.name : '',
    byScore: p ? p.score : 0,
  });
  if (state.popped >= state.target) reveal();
}

function reveal() {
  clearTimers();
  state.phase = 'REVEAL';
  log('-> REVEAL at', state.popped);
  broadcast('reveal', { popped: state.popped, target: state.target, leaderboard: leaderboard() });
}

// ---- HTTP -------------------------------------------------------------------
const INDEX_PATH = path.join(__dirname, 'public', 'index.html');

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e5) req.destroy(); // basic guard
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch (_) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];

  if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
    // Read per-request so edits show up on reload without a server restart.
    fs.readFile(INDEX_PATH, (err, buf) => {
      if (err) { res.writeHead(500); res.end('index missing'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(buf);
    });
    return;
  }

  if (req.method === 'GET' && url === '/theme.mp3') {
    const file = path.join(__dirname, 'public', 'theme.mp3');
    fs.stat(file, (err, st) => {
      if (err) { res.writeHead(404); res.end('no audio'); return; }
      const range = req.headers.range;
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
        let start = m[1] ? parseInt(m[1], 10) : 0;
        let end = m[2] ? parseInt(m[2], 10) : st.size - 1;
        if (isNaN(start)) start = 0;
        if (isNaN(end) || end >= st.size) end = st.size - 1;
        if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return; }
        res.writeHead(206, {
          'Content-Type': 'audio/mpeg',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${st.size}`,
          'Content-Length': end - start + 1,
          'Cache-Control': 'public, max-age=3600',
        });
        fs.createReadStream(file, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Accept-Ranges': 'bytes',
          'Content-Length': st.size,
          'Cache-Control': 'public, max-age=3600',
        });
        fs.createReadStream(file).pipe(res);
      }
    });
    return;
  }

  if (req.method === 'GET' && url === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');

    const clientId = nextClientId++;
    clients.set(clientId, { res });
    if (resetTimer) { clearTimeout(resetTimer); resetTimer = null; }

    sendTo(res, 'welcome', { clientId, passLen: PASSCODE.length });
    sendTo(res, 'state', snapshot());

    // Heartbeat to keep proxies from closing the stream.
    const hb = setInterval(() => {
      try { res.write(': ping\n\n'); } catch (_) {}
    }, 20000);

    req.on('close', () => {
      clearInterval(hb);
      clients.delete(clientId);
      const wasPlayer = players.delete(clientId);
      if (wasPlayer) broadcast('players', roster());
      // If everyone left, reset the room shortly after.
      if (clients.size === 0) {
        resetTimer = setTimeout(resetToLobby, 5000);
      }
    });
    return;
  }

  if (req.method === 'POST' && url === '/action') {
    const body = await readBody(req);
    const id = Number(body.clientId);
    const type = body.type;
    const passOk = String(body.passcode || '').trim().toUpperCase() === PASSCODE;
    let out = { ok: true };

    if (type === 'checkpass') {
      // Gate to the name screen; does not join the room yet.
      out = { ok: passOk };
    } else if (type === 'join') {
      // Enter the waiting room. Does NOT start the game — someone must send the
      // start key from the lobby for that.
      if (passOk && clients.has(id)) {
        const name = String(body.name || '').trim().slice(0, 20) || 'Guest';
        const isNew = !players.has(id);
        if (isNew) players.set(id, { name, score: 0 });
        else players.get(id).name = name;
        broadcast('players', roster());
      }
      out = { ok: passOk, phase: state.phase };
    } else if (type === 'start') {
      // Any player in the waiting room can start the round with the start key.
      const keyOk = String(body.key || '').trim().toLowerCase() === START_KEY;
      if (players.has(id) && keyOk && state.phase === 'LOBBY') startCountdown();
      out = { ok: keyOk };
    } else if (type === 'pop') {
      if (players.has(id)) popBalloon(Number(body.balloonId), id);
    } else if (type === 'reset') {
      // "Run it again" — back to the waiting room for everyone still here.
      if (players.has(id)) resetToLobby();
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`\n🎈 Nomad OS — Balloon Pop`);
  console.log(`   Listening on http://localhost:${PORT}`);
  console.log(`   Passcode: ${PASSCODE}`);
  console.log(`   Start key: ${START_KEY}`);
  console.log(`   Share the URL + passcode with participants.\n`);
});
