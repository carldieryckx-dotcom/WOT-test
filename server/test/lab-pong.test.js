// /lab/pong: rooms in memory, the room's own SSE stream, POST /lab/pong/input, the QR code (vendored,
// server-side, no network), the game core and the controller script against a tiny fake DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLabHandler, publicOrigin, PONG_RATE_LIMIT, PONG_BODY_LIMIT } from '../src/lab/app.js';
import { createStore } from '../src/lab/store.js';
import { createPong } from '../src/lab/pong-game.js';
import { renderPongCtrlPage, renderPongPage } from '../src/lab/pong.js';
import { qrMatrix, qrSvg } from '../src/lab/qr.js';
import { isRoomId } from '../src/lab/pong-rooms.js';

const SECRET = 'test-lab-secret-0123456789abcdef0123456789'; // dummy, only for tests

async function startLab(opts = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lab-pong-'));
  const logs = [];
  const handler = createLabHandler({ secret: SECRET, store: createStore(dir), log: (l) => logs.push(l), ...opts });
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => {
    handler.closeStreams();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await fs.rm(dir, { recursive: true, force: true });
  };
  /** GET /lab/pong and return the room id from the page. */
  const newRoom = async () => {
    const res = await fetch(`${base}/lab/pong`);
    assert.equal(res.status, 200);
    return /<body data-room="([^"]+)">/.exec(await res.text())[1];
  };
  return { base, logs, stop, handler, newRoom };
}

let ipCounter = 1;
const input = (base, body, { ip = `198.51.100.${ipCounter++ % 250}`, type = 'application/json' } = {}) =>
  fetch(`${base}/lab/pong/input`, {
    method: 'POST',
    headers: { 'content-type': type, 'x-forwarded-for': ip },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

async function openStream(url) {
  const ac = new AbortController();
  const res = await fetch(url, { signal: ac.signal });
  let buf = '';
  const reader = res.body ? res.body.getReader() : null;
  const decoder = new TextDecoder();
  async function until(pred, label) {
    const deadline = Date.now() + 5000;
    while (!pred(buf)) {
      if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}; got: ${JSON.stringify(buf)}`);
      const { value, done } = await reader.read();
      if (done) throw new Error(`stream ended waiting for ${label}`);
      buf += decoder.decode(value, { stream: true });
    }
  }
  const blocks = (type) => buf.split('\n\n').filter((b) => new RegExp(`(^|\\n)event: ${type}\\n`).test(b));
  const data = (type) => blocks(type).map((b) => JSON.parse(/^data: (.*)$/m.exec(b)[1]));
  return { res, until, data, close: () => ac.abort(), get raw() { return buf; } };
}

const PAGE_CHECKS = (res) => {
  assert.match(res.headers.get('content-type'), /^text\/html; charset=utf-8/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive, nosnippet');
  assert.equal(res.headers.get('access-control-allow-origin'), null);
};

test('GET /lab/pong: new room per GET, headers, CSP nonce, inline SVG QR to the controller, URL as text', async () => {
  const lab = await startLab();
  try {
    const rooms = new Set();
    for (const p of ['/lab/pong', '/lab/pong/', '/lab/pong?x=1']) {
      const res = await fetch(lab.base + p);
      assert.equal(res.status, 200, p);
      PAGE_CHECKS(res);
      const csp = res.headers.get('content-security-policy');
      assert.match(csp, /^default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-[A-Za-z0-9+/=]+'; connect-src 'self'; /);
      assert.doesNotMatch(csp, /img-src|https?:/);
      const nonce = /script-src 'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)[1];
      const html = await res.text();
      assert.equal((html.match(/<script/g) || []).length, 1);
      assert.ok(html.includes(`<script nonce="${nonce}">`));
      assert.match(html, /<meta name="robots" content="noindex,nofollow">/);
      const room = /<body data-room="([^"]+)">/.exec(html)[1];
      assert.ok(isRoomId(room), room);
      rooms.add(room);
      const ctrl = `https://carldrx.io/lab/pong/ctrl?room=${room}`;
      // QR: inline SVG whose encoded value is the controller URL, and the URL as plain text next to it
      assert.match(html, /<aside id="q"><svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"[^>]*role="img"/);
      assert.ok(html.includes(`data-qr="${ctrl}"`));
      assert.ok(html.includes(`<p id="u">${ctrl}</p>`));
      assert.ok(html.includes(qrSvg(ctrl, { label: 'QR-code naar de controller' })));
      // no external requests: no img/src/link, and the only URLs are the controller and the SVG namespace
      assert.doesNotMatch(html, /<img|src=|<link|@import|url\(|data:image|innerHTML/);
      const urls = html.match(/https?:\/\/[^\s"'<)]+/g);
      assert.deepEqual([...new Set(urls)].sort(), [ctrl, 'http://www.w3.org/2000/svg'].sort());
      assert.ok(html.includes("new EventSource('/lab/pong/events?room='+encodeURIComponent(room))"));
      assert.doesNotMatch(html, /\/lab\/events|\/lab\/tilt/);
    }
    assert.equal(rooms.size, 3);
    assert.equal(lab.handler.pongRooms.size, 3);
    assert.ok(lab.logs.includes('lab-mcp GET pong 200'));
    assert.ok(lab.logs.every((l) => ![...rooms].some((r) => l.includes(r))));
  } finally {
    await lab.stop();
  }
});

test('/lab/pong: HEAD makes no room, other methods 405, near-miss paths 404; LAB_PUBLIC_ORIGIN is used', async () => {
  const lab = await startLab({ publicOrigin: 'http://192.168.1.20:8789' });
  try {
    const head = await fetch(lab.base + '/lab/pong', { method: 'HEAD' });
    assert.equal(head.status, 200);
    PAGE_CHECKS(head);
    assert.equal(lab.handler.pongRooms.size, 0);
    const post = await fetch(lab.base + '/lab/pong', { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
    for (const p of ['/lab/pong/x', '/lab/pongg', '/lab/pong/events/', '/lab/pong/input/x']) assert.equal((await fetch(lab.base + p)).status, 404, p);
    const html = await (await fetch(lab.base + '/lab/pong')).text();
    assert.match(html, /<p id="u">http:\/\/192\.168\.1\.20:8789\/lab\/pong\/ctrl\?room=[A-Za-z0-9_-]{16}<\/p>/);
  } finally {
    await lab.stop();
  }
  assert.equal(publicOrigin(undefined), 'https://carldrx.io');
  assert.equal(publicOrigin('https://example.test/'), 'https://example.test');
  for (const bad of ['javascript:alert(1)', 'https://x.test/path', 'https://x.test?a', 'ftp://x.test', 'https://"x']) {
    assert.throws(() => publicOrigin(bad), /LAB_PUBLIC_ORIGIN/);
  }
});

test('room flow: input reaches the room stream as event: tilt, not /lab/events and not another room', async () => {
  const lab = await startLab();
  try {
    const room = await lab.newRoom();
    const other = await lab.newRoom();
    const s = await openStream(`${lab.base}/lab/pong/events?room=${room}`);
    assert.equal(s.res.status, 200);
    assert.equal(s.res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    assert.equal(s.res.headers.get('cache-control'), 'no-store');
    assert.equal(s.res.headers.get('x-robots-tag'), 'noindex');
    assert.equal(s.res.headers.get('x-accel-buffering'), 'no');
    await s.until((b) => b.startsWith('retry: 3000\n\n'), 'retry');
    const o = await openStream(`${lab.base}/lab/pong/events?room=${other}`);
    const lab0 = await openStream(`${lab.base}/lab/events`);
    await lab0.until(() => lab0.data('text').length === 1, 'first /lab text');

    const res = await input(lab.base, { room, beta: -12.34 });
    assert.equal(res.status, 204);
    assert.equal(await res.text(), '');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    await s.until(() => s.data('tilt').length === 1, 'tilt');
    assert.deepEqual(s.data('tilt'), [{ beta: -12.3 }]);
    assert.match(s.raw, /\nevent: tilt\ndata: \{"beta":-12\.3\}\n\n/);

    // a marker on /lab/tilt proves the /lab stream is live and saw nothing from Pong before it
    await fetch(`${lab.base}/lab/tilt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"gamma":7}' });
    await lab0.until(() => lab0.data('tilt').length === 1, '/lab tilt marker');
    assert.deepEqual(lab0.data('tilt'), [{ gamma: 7 }]);
    assert.ok(!lab0.raw.includes('beta'));
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(!s.raw.includes('gamma'));
    assert.equal(o.data('tilt').length, 0);
    s.close();
    o.close();
    lab0.close();
    assert.ok(lab.logs.includes('lab-mcp POST pong-input 204'));
    assert.ok(lab.logs.every((l) => !l.includes('beta') && !l.includes('12.3') && !l.includes(room)));
  } finally {
    await lab.stop();
  }
});

test('POST /lab/pong/input: clamp to [-90, 90], 1 decimal, no -0; repeats within 250 ms are skipped', async () => {
  let t = 1_000_000;
  const lab = await startLab({ now: () => t });
  try {
    const room = await lab.newRoom();
    const s = await openStream(`${lab.base}/lab/pong/events?room=${room}`);
    await s.until((b) => b.startsWith('retry'), 'retry');
    for (const beta of [500, -1e9, -0.04, 45.66, 45.66]) assert.equal((await input(lab.base, { room, beta })).status, 204);
    t += 250;
    assert.equal((await input(lab.base, { room, beta: 45.66 })).status, 204); // keepalive after 250 ms
    await s.until(() => s.data('tilt').length === 5, 'tilts');
    assert.deepEqual(s.data('tilt').map((d) => d.beta), [90, -90, 0, 45.7, 45.7]);
    assert.ok(!s.raw.includes('-0}'));
    s.close();
  } finally {
    await lab.stop();
  }
});

test('POST /lab/pong/input: 400 / 404 / 405 / 413 / 415 and no event', async () => {
  const lab = await startLab();
  try {
    const room = await lab.newRoom();
    const s = await openStream(`${lab.base}/lab/pong/events?room=${room}`);
    await s.until((b) => b.startsWith('retry'), 'retry');
    for (const body of ['{not json', '', '[]', 'null', '{}', `{"room":"${room}"}`, `{"room":"${room}","beta":"10"}`,
      `{"room":"${room}","beta":null}`, `{"room":"${room}","gamma":10}`, '{"beta":10}', '{"room":"short","beta":1}',
      '{"room":"../../etc/passwd!","beta":1}', `{"room":["${room}"],"beta":1}`, `{"room":"${room}","beta":1e999}`]) {
      const res = await input(lab.base, body);
      assert.equal(res.status, 400, body);
    }
    assert.equal((await input(lab.base, { room: 'AAAAAAAAAAAAAAAA', beta: 1 })).status, 404); // well-formed, unknown
    assert.equal((await input(lab.base, { room, beta: 1 }, { type: 'text/plain' })).status, 415);
    assert.equal((await input(lab.base, { room, beta: 1 }, { type: 'application/x-www-form-urlencoded' })).status, 415);
    const big = JSON.stringify({ room, beta: 1, pad: 'x'.repeat(PONG_BODY_LIMIT) });
    assert.equal((await input(lab.base, big)).status, 413);
    const get = await fetch(`${lab.base}/lab/pong/input`);
    assert.equal(get.status, 405);
    assert.equal(get.headers.get('allow'), 'POST');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.data('tilt').length, 0);
    s.close();
  } finally {
    await lab.stop();
  }
});

test('POST /lab/pong/input: rate limit per IP (40/s), other IPs unaffected', async () => {
  const lab = await startLab();
  try {
    const room = await lab.newRoom();
    const statuses = [];
    for (let i = 0; i < PONG_RATE_LIMIT + 3; i++) statuses.push((await input(lab.base, { room, beta: i }, { ip: '203.0.113.9' })).status);
    assert.ok(statuses.slice(0, PONG_RATE_LIMIT).every((st) => st === 204));
    assert.deepEqual(statuses.slice(PONG_RATE_LIMIT), [429, 429, 429]);
    const limited = await input(lab.base, { room, beta: 1 }, { ip: '203.0.113.9' });
    assert.equal(limited.headers.get('retry-after'), '1');
    assert.equal((await input(lab.base, { room, beta: 1 }, { ip: '203.0.113.10' })).status, 204);
  } finally {
    await lab.stop();
  }
});

test('GET /lab/pong/events: unknown/missing/bad room 404, cap per room 503, only GET', async () => {
  const lab = await startLab({ pong: { maxClients: 2 } });
  try {
    for (const q of ['', '?room=', '?room=AAAAAAAAAAAAAAAA', '?room=x', '?room=%00']) {
      assert.equal((await fetch(`${lab.base}/lab/pong/events${q}`)).status, 404, q);
    }
    const room = await lab.newRoom();
    const a = await openStream(`${lab.base}/lab/pong/events?room=${room}`);
    const b = await openStream(`${lab.base}/lab/pong/events?room=${room}`);
    const c = await fetch(`${lab.base}/lab/pong/events?room=${room}`);
    assert.equal(c.status, 503);
    assert.equal(c.headers.get('retry-after'), '30');
    assert.equal(lab.handler.pongRooms.streams, 2);
    a.close();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(lab.handler.pongRooms.streams, 1);
    const d = await openStream(`${lab.base}/lab/pong/events?room=${room}`);
    assert.equal(d.res.status, 200);
    b.close();
    d.close();
    assert.equal((await fetch(`${lab.base}/lab/pong/events?room=${room}`, { method: 'POST' })).status, 405);
  } finally {
    await lab.stop();
  }
});

test('heartbeat: the room stream gets ": ping"', async () => {
  const lab = await startLab({ pong: { heartbeatMs: 30 } });
  try {
    const room = await lab.newRoom();
    const s = await openStream(`${lab.base}/lab/pong/events?room=${room}`);
    await s.until((b) => b.includes(': ping\n\n'), 'ping');
    s.close();
  } finally {
    await lab.stop();
  }
});

test('expiry: a room without stream and without input expires after the TTL (injected clock)', async () => {
  let t = 5_000_000;
  const TTL = 20 * 60_000;
  const lab = await startLab({ now: () => t, pong: { ttlMs: TTL } });
  try {
    const room = await lab.newRoom();
    t += TTL - 1;
    assert.equal((await input(lab.base, { room, beta: 1 })).status, 204); // input keeps it alive
    t += TTL - 1;
    assert.equal((await fetch(`${lab.base}/lab/pong/ctrl?room=${room}`)).status, 200);
    // an open stream keeps it alive however long
    const s = await openStream(`${lab.base}/lab/pong/events?room=${room}`);
    await s.until((b) => b.startsWith('retry'), 'retry');
    t += 10 * TTL;
    assert.equal((await input(lab.base, { room, beta: 2 })).status, 204);
    s.close();
    await new Promise((r) => setTimeout(r, 50));
    t += TTL; // no stream, no input
    assert.equal((await input(lab.base, { room, beta: 3 })).status, 404);
    const ctrl = await fetch(`${lab.base}/lab/pong/ctrl?room=${room}`);
    assert.equal(ctrl.status, 404);
    assert.equal((await fetch(`${lab.base}/lab/pong/events?room=${room}`)).status, 404);
    assert.equal(lab.handler.pongRooms.size, 0);
  } finally {
    await lab.stop();
  }
});

test('room cap: the oldest room without a stream is evicted; all rooms live -> calm 503', async () => {
  let t = 1_000;
  const lab = await startLab({ now: () => t, pong: { maxRooms: 2 } });
  try {
    const r1 = await lab.newRoom();
    t += 1;
    const r2 = await lab.newRoom();
    const s2 = await openStream(`${lab.base}/lab/pong/events?room=${r2}`);
    t += 1;
    const r3 = await lab.newRoom(); // evicts r1 (no stream), not r2
    assert.equal((await fetch(`${lab.base}/lab/pong/ctrl?room=${r1}`)).status, 404);
    assert.equal((await fetch(`${lab.base}/lab/pong/ctrl?room=${r2}`)).status, 200);
    const s3 = await openStream(`${lab.base}/lab/pong/events?room=${r3}`);
    const full = await fetch(`${lab.base}/lab/pong`);
    assert.equal(full.status, 503);
    PAGE_CHECKS(full);
    const html = await full.text();
    assert.match(html, /Even te druk/);
    assert.doesNotMatch(html, /<script/);
    s2.close();
    s3.close();
  } finally {
    await lab.stop();
  }
});

test('GET /lab/pong/ctrl: valid room -> controller with CSP nonce; unknown room -> calm 404 without script', async () => {
  const lab = await startLab();
  try {
    const room = await lab.newRoom();
    for (const p of [`/lab/pong/ctrl?room=${room}`, `/lab/pong/ctrl/?room=${room}`]) {
      const res = await fetch(lab.base + p);
      assert.equal(res.status, 200, p);
      PAGE_CHECKS(res);
      const nonce = /script-src 'nonce-([A-Za-z0-9+/=]+)'/.exec(res.headers.get('content-security-policy'))[1];
      const html = await res.text();
      assert.ok(html.includes(`<script nonce="${nonce}">`));
      assert.ok(html.includes(`<body data-room="${room}">`));
      assert.match(html, /<button id="start" type="button" hidden>Start<\/button>/);
      for (const s of ['requestPermission', 'deviceorientation', 'e.beta', '0.8*filtered+0.2*raw', 'requestAnimationFrame',
        "fetch('/lab/pong/input',{method:'POST'", "'Content-Type':'application/json'", 'prefers-reduced-motion: reduce', '.textContent=']) {
        assert.ok(html.includes(s), s);
      }
      assert.doesNotMatch(html, /innerHTML|https?:\/\/|<link|@import|src=|<canvas|<svg/);
    }
    for (const q of ['', '?room=', '?room=AAAAAAAAAAAAAAAA', '?room=<script>']) {
      const res = await fetch(`${lab.base}/lab/pong/ctrl${q}`);
      assert.equal(res.status, 404, q);
      PAGE_CHECKS(res);
      const html = await res.text();
      assert.match(html, /<p>Deze kamer bestaat niet \(meer\)\. Scan de QR-code opnieuw\.<\/p>/);
      assert.doesNotMatch(html, /<script|Error|\n\s+at /);
      assert.ok(html.length < 1200);
    }
    const head = await fetch(`${lab.base}/lab/pong/ctrl?room=${room}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal((await fetch(`${lab.base}/lab/pong/ctrl?room=${room}`, { method: 'POST' })).status, 405);
  } finally {
    await lab.stop();
  }
});

test('existing /lab, /lab/beweeg, /lab/tilt and /mcp still work next to Pong', async () => {
  const lab = await startLab();
  try {
    assert.equal((await fetch(`${lab.base}/lab`)).status, 200);
    assert.equal((await fetch(`${lab.base}/lab/beweeg`)).status, 200);
    const tilt = await fetch(`${lab.base}/lab/tilt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"gamma":1}' });
    assert.equal(tilt.status, 204);
    const mcp = await fetch(`${lab.base}/mcp/${SECRET}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_text', arguments: {} } }),
    });
    assert.equal(mcp.status, 200);
  } finally {
    await lab.stop();
  }
});

// ---- QR ----

test('QR: valid symbol for the controller URL (finder patterns, size, format info for level M)', () => {
  const url = 'https://carldrx.io/lab/pong/ctrl?room=AbCdEfGh_-012345';
  const m = qrMatrix(url);
  const n = m.length;
  assert.equal((n - 17) % 4, 0);
  assert.ok(n >= 21 && n <= 41, `size ${n}`);
  const finder = (r0, c0) => {
    for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) {
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      assert.equal(m[r0 + r][c0 + c], ring !== 2, `finder ${r0},${c0} at ${r},${c}`);
    }
  };
  finder(0, 0);
  finder(0, n - 7);
  finder(n - 7, 0);
  for (let i = 8; i < n - 8; i++) assert.equal(m[6][i], i % 2 === 0); // timing pattern
  // format information: both copies equal, valid BCH(15,5), error correction level M (00)
  let v = 0;
  let h = 0;
  for (let i = 0; i < 15; i++) {
    const vr = i < 6 ? i : i < 8 ? i + 1 : n - 15 + i;
    const hc = i < 8 ? n - i - 1 : i < 9 ? 15 - i : 15 - i - 1;
    v |= (m[vr][8] ? 1 : 0) << i;
    h |= (m[8][hc] ? 1 : 0) << i;
  }
  assert.equal(v, h);
  const data = v ^ 0x5412;
  let rem = data;
  for (let bit = 14; bit >= 10; bit--) if (rem & (1 << bit)) rem ^= 0x537 << (bit - 10);
  assert.equal(rem, 0);
  assert.equal(data >> 13, 0); // M
  assert.ok(m[n - 8][8]); // dark module
  const svg = qrSvg(url);
  assert.ok(svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 8} ${n + 8}"`));
  assert.ok(svg.includes(`data-qr="${url}"`));
  assert.throws(() => qrMatrix('héllo'), /ASCII/);
});

test('QR: the vendored encoder ships with its MIT license and makes no network calls', async () => {
  const dir = new URL('../src/lab/', import.meta.url);
  const lic = await fs.readFile(new URL('qrcode.LICENSE', dir), 'utf8');
  assert.match(lic, /MIT License/);
  assert.match(lic, /Copyright \(c\) 2009 Kazuhiko Arase/);
  const src = await fs.readFile(new URL('qrcode.mjs', dir), 'utf8');
  assert.match(src, /Licensed under the MIT license/);
  assert.doesNotMatch(src, /\bfetch\(|XMLHttpRequest|\bimport\s*\(|require\(/);
});

// ---- game core ----

function seeded(seed) {
  let x = seed >>> 0;
  return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test('game: serve after a pause, ball bounces off the walls and stays in the field vertically', () => {
  const g = createPong({ random: seeded(1) });
  assert.equal(g.state().serving, true);
  g.step(100);
  assert.equal(g.state().vx, 0);
  for (let i = 0; i < 10; i++) g.step(100);
  const st = g.state();
  assert.equal(st.serving, false);
  assert.ok(Math.abs(st.vx) > 0);
  for (let i = 0; i < 2000; i++) {
    g.step(16);
    const s = g.state();
    assert.ok(s.by >= s.r - 1e-9 && s.by <= s.h - s.r + 1e-9, `ball y ${s.by}`);
    assert.ok(s.py >= s.ph / 2 && s.py <= s.h - s.ph / 2);
    assert.ok(s.cy >= s.ph / 2 && s.cy <= s.h - s.ph / 2);
  }
});

test('game: a player who tracks the ball beats the CPU; an idle player loses points', () => {
  const g = createPong({ random: seeded(7) });
  for (let i = 0; i < 60 * 120; i++) {
    g.setTarget(g.state().by);
    g.step(1000 / 60);
  }
  const st = g.state();
  assert.ok(st.player >= 1, `player ${st.player}`);
  assert.equal(st.cpu, 0);

  const idle = createPong({ random: seeded(3) });
  for (let i = 0; i < 60 * 60; i++) idle.step(1000 / 60);
  assert.ok(idle.state().cpu >= 1);
});

test('game: no target (controller gone) -> the player paddle stays where it is; long frames are capped', () => {
  const g = createPong({ random: seeded(2) });
  g.setTarget(0);
  for (let i = 0; i < 30; i++) g.step(16);
  const top = g.state().py;
  assert.equal(top, g.state().ph / 2);
  g.setTarget(null);
  for (let i = 0; i < 100; i++) g.step(16);
  assert.equal(g.state().py, top);
  g.setTarget(NaN);
  g.step(16);
  assert.equal(g.state().py, top);
  const h = createPong({ random: seeded(4) });
  h.step(1e9); // a tab that was hidden for ages: only 100 ms are simulated
  assert.equal(h.state().serving, true);
});

// ---- controller script against a fake DOM ----

function runCtrl({ reduced = false, permission = 'granted', noSensor = false } = {}) {
  const room = 'AbCdEfGh_-012345';
  const html = renderPongCtrlPage({ room, nonce: 'bm9uY2U=' });
  const src = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1];
  const clicks = [];
  const bodyClicks = [];
  const b = { hidden: true, addEventListener: (type, fn) => type === 'click' && clicks.push(fn), blur() {} };
  const lvl = { hidden: true, offsetHeight: 200 };
  const dotClasses = new Set();
  const dot = { style: { transform: '' }, classList: { toggle: (k, on) => (on ? dotClasses.add(k) : dotClasses.delete(k)) } };
  let msg = '';
  const m = { get textContent() { return msg; }, set textContent(v) { msg = String(v); }, set innerHTML(_) { throw new Error('no innerHTML'); } };
  const winListeners = {};
  const frames = [];
  const permissionCalls = [];
  const DeviceOrientationEvent = noSensor
    ? undefined
    : Object.assign(function DeviceOrientationEvent() {}, {
        requestPermission: () => { permissionCalls.push(1); return Promise.resolve(permission); },
      });
  let clockMs = 0;
  const window = {
    DeviceOrientationEvent,
    matchMedia: (q) => ({ matches: reduced && /prefers-reduced-motion: reduce/.test(q) }),
    addEventListener: (type, fn) => { winListeners[type] = fn; },
    screen: {},
  };
  const document = {
    body: { getAttribute: (k) => (k === 'data-room' ? room : null), addEventListener: (type, fn) => type === 'click' && bodyClicks.push(fn) },
    getElementById: (id) => ({ start: b, lvl, dot, m })[id] || null,
  };
  const posts = [];
  let status = 204;
  const fakeFetch = (url, opts) => {
    posts.push({ url, opts, body: JSON.parse(opts.body) });
    return Promise.resolve({ ok: status < 300, status });
  };
  const performance = { now: () => clockMs };
  new Function('window', 'document', 'fetch', 'requestAnimationFrame', 'performance', src)(
    window, document, fakeFetch, (fn) => frames.push(fn), performance,
  );
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    room, b, lvl, dot, dotClasses, posts, permissionCalls, msg: () => msg,
    setStatus: (s) => { status = s; },
    tap: async () => { for (const fn of clicks) fn(); await flush(); },
    tapScreen: () => bodyClicks.forEach((fn) => fn({ target: {} })),
    tilt: (beta) => winListeners.deviceorientation && winListeners.deviceorientation({ beta }),
    hasSensorListener: () => typeof winListeners.deviceorientation === 'function',
    run: async (n) => { for (let i = 0; i < n; i++) { const f = frames.shift(); clockMs += 1000 / 60; if (f) f(clockMs); await flush(); } },
    dotY: () => Number((/translate3d\(0,(-?[\d.]+)px/.exec(dot.style.transform) || [0, 0])[1]),
    pendingFrames: () => frames.length,
  };
}

test('controller: Start -> permission; beta relative to the start position, ~20/s plus keepalive, dot lights up', async () => {
  const p = runCtrl();
  assert.equal(p.b.hidden, false);
  await p.tap();
  assert.equal(p.permissionCalls.length, 1);
  assert.equal(p.lvl.hidden, false);
  p.tilt(50); // how the phone is held at Start = neutral
  await p.run(5);
  assert.ok(p.posts.length >= 1);
  assert.deepEqual(p.posts[0].body, { room: p.room, beta: 0 });
  assert.equal(p.posts[0].url, '/lab/pong/input');
  assert.equal(p.posts[0].opts.headers['Content-Type'], 'application/json');
  assert.equal(p.posts[0].opts.credentials, 'omit');
  p.posts.length = 0;
  for (let i = 0; i < 60; i++) { p.tilt(50 - i * 0.5); await p.run(1); } // 1 s tilting forward
  assert.ok(p.posts.length >= 15 && p.posts.length <= 21, `sent ${p.posts.length}`);
  assert.ok(p.posts.every((x) => x.body.beta <= 0));
  assert.ok(p.dotY() < 0); // forward = up
  assert.ok(p.dotClasses.has('tx'));
  await p.run(300);
  p.posts.length = 0;
  await p.run(60); // still: only keepalives
  assert.ok(p.posts.length >= 3 && p.posts.length <= 5, `keepalives ${p.posts.length}`);
  p.tilt(50 + 400); // wraps and clamps to [-90, 90]
  await p.run(400);
  assert.ok(p.posts.at(-1).body.beta >= -90 && p.posts.at(-1).body.beta <= 90);
  p.tapScreen(); // re-centre
  p.tilt(10);
  await p.run(400);
  assert.equal(p.posts.at(-1).body.beta, 0);
});

test('controller: room gone (404) -> stops sending, short calm message', async () => {
  const p = runCtrl();
  await p.tap();
  p.setStatus(404);
  p.tilt(20);
  await p.run(10);
  const n = p.posts.length;
  assert.ok(n >= 1 && n <= 2);
  assert.equal(p.msg(), 'Kamer verlopen. Scan de QR opnieuw.');
  assert.equal(p.lvl.hidden, true);
  await p.run(60);
  assert.equal(p.posts.length, n);
});

test('controller: refused, no sensor or reduced motion -> no POST, one short line', async () => {
  for (const opts of [{ permission: 'denied' }, { noSensor: true }]) {
    const p = runCtrl(opts);
    await p.tap();
    assert.equal(p.hasSensorListener(), false);
    assert.equal(p.pendingFrames(), 0);
    assert.equal(p.posts.length, 0);
    assert.equal(p.msg(), 'Kantelen staat uit.');
  }
  const r = runCtrl({ reduced: true });
  assert.equal(r.b.hidden, true);
  await r.tap();
  assert.equal(r.permissionCalls.length, 0);
  assert.equal(r.posts.length, 0);
  assert.equal(r.msg(), 'Kantelen staat uit.');
});

// ---- laptop script against a fake DOM ----

function runField({ reduced = false } = {}) {
  const room = 'AbCdEfGh_-012345';
  const html = renderPongPage({ room, ctrlUrl: `https://carldrx.io/lab/pong/ctrl?room=${room}`, qr: '<svg></svg>', nonce: 'bm9uY2U=' });
  const src = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1];
  const rects = [];
  const ctx = { setTransform() {}, fillRect: (x, y, w, h) => rects.push({ x, y, w, h }), set fillStyle(_) {} };
  const cv = { getContext: () => ctx, clientWidth: 800, clientHeight: 500, width: 0, height: 0 };
  const text = (initial) => { let v = initial; return { get textContent() { return v; }, set textContent(x) { v = String(x); }, set innerHTML(_) { throw new Error('no innerHTML'); } }; };
  const sp = text('0');
  const sc = text('0');
  const n = text('');
  const qClasses = new Set();
  const q = { classList: { add: (k) => qClasses.add(k) } };
  const frames = [];
  const sources = [];
  function EventSource(url) { this.url = url; this.readyState = 0; this.listeners = {}; sources.push(this); }
  EventSource.prototype.addEventListener = function (type, fn) { this.listeners[type] = fn; };
  EventSource.prototype.close = function () { this.readyState = 2; };
  let clockMs = 0;
  const window = {
    EventSource,
    devicePixelRatio: 1,
    requestAnimationFrame: (fn) => frames.push(fn),
    matchMedia: (qq) => ({ matches: reduced && /prefers-reduced-motion: reduce/.test(qq) }),
    addEventListener() {},
  };
  const document = {
    body: { getAttribute: (k) => (k === 'data-room' ? room : null) },
    getElementById: (id) => ({ f: cv, sp, sc, q, n })[id] || null,
  };
  new Function('window', 'document', 'EventSource', 'performance', src)(window, document, EventSource, { now: () => clockMs });
  // the left paddle is the 10-wide rect at x = 24
  const paddle = () => rects.filter((r) => r.x === 24 && r.w === 10).at(-1);
  return {
    sources, n, q, qClasses, sp, sc, paddle, pendingFrames: () => frames.length,
    frame: (k = 1) => { for (let i = 0; i < k; i++) { const f = frames.shift(); clockMs += 1000 / 60; if (f) f(clockMs); } },
    tilt: (beta) => sources[0].listeners.tilt({ data: JSON.stringify({ beta }) }),
  };
}

test('laptop script: room stream, tilt moves the left paddle, then it stays put without input; room gone -> note', () => {
  const p = runField();
  assert.equal(p.sources.length, 1);
  assert.equal(p.sources[0].url, '/lab/pong/events?room=AbCdEfGh_-012345');
  p.frame(2);
  const mid = p.paddle().y;
  p.tilt(-25); // forward = up, full range
  assert.ok(p.qClasses.has('live'));
  p.frame(30);
  assert.equal(p.paddle().y, 0); // top of the field
  p.tilt(10);
  p.frame(120); // > 1.5 s without new input: the paddle stopped somewhere and stays there
  const stopped = p.paddle().y;
  assert.equal(stopped, mid + 100); // centre 250 + 10/25 * 250 = 350, top edge 310
  p.frame(60);
  assert.equal(p.paddle().y, stopped);
  p.tilt('x'); // ignored
  p.sources[0].readyState = 2;
  p.sources[0].onerror();
  assert.equal(p.n.textContent, 'Kamer verlopen. Herlaad de pagina voor een nieuwe code.');
});

test('laptop script: prefers-reduced-motion -> field drawn once, no animation loop', () => {
  const p = runField({ reduced: true });
  assert.equal(p.pendingFrames(), 0);
  assert.ok(p.paddle());
  assert.equal(p.sp.textContent, '0');
});
