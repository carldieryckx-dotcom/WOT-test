// /pong: rooms in memory, the room's own SSE stream, POST /pong/input, the QR code (vendored,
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
import { renderPongCtrlPage, renderPongPage, PONG_WAIT_TEXT } from '../src/lab/pong.js';
import { qrMatrix, qrSvg } from '../src/lab/qr.js';
import { isRoomId, LIVE_MS } from '../src/lab/pong-rooms.js';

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
  /** GET /pong and return the room id from the page. */
  const newRoom = async (players = 1) => {
    const res = await fetch(`${base}/pong?spelers=${players}`);
    assert.equal(res.status, 200);
    return /<body data-room="([^"]+)" data-players="[12]">/.exec(await res.text())[1];
  };
  return { base, logs, stop, handler, newRoom };
}

let ipCounter = 1;
const input = (base, body, { ip = `198.51.100.${ipCounter++ % 250}`, type = 'application/json' } = {}) =>
  fetch(`${base}/pong/input`, {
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
  return { res, until, data, blocks, close: () => ac.abort(), get raw() { return buf; } };
}

const PAGE_CHECKS = (res) => {
  assert.match(res.headers.get('content-type'), /^text\/html; charset=utf-8/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive, nosnippet');
  assert.equal(res.headers.get('access-control-allow-origin'), null);
};

test('GET /pong?spelers=1: new room per GET, headers, CSP nonce, inline SVG QR to the controller, URL as text', async () => {
  const lab = await startLab();
  try {
    const rooms = new Set();
    for (const p of ['/pong?spelers=1', '/pong/?spelers=1', '/pong?x=1&spelers=1']) {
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
      const room = /<body data-room="([^"]+)" data-players="1">/.exec(html)[1];
      assert.ok(isRoomId(room), room);
      rooms.add(room);
      const ctrl = `https://carldrx.io/pong/ctrl?room=${room}`;
      // QR: inline SVG whose encoded value is the controller URL, and the URL as plain text next to it
      assert.match(html, /<aside class="q at-right" id="q-left"><svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"[^>]*role="img"/);
      assert.ok(html.includes(`data-qr="${ctrl}"`));
      assert.ok(html.includes(`<p class="u">${ctrl}</p>`));
      assert.equal((html.match(/<aside/g) || []).length, 1); // one QR
      assert.ok(html.includes(qrSvg(ctrl, { label: 'QR-code naar de controller' })));
      // no external requests: no img/src/link, and the only URLs are the controller and the SVG namespace
      assert.doesNotMatch(html, /<img|src=|<link|@import|url\(|data:image|innerHTML/);
      const urls = html.match(/https?:\/\/[^\s"'<)]+/g);
      assert.deepEqual([...new Set(urls)].sort(), [ctrl, 'http://www.w3.org/2000/svg'].sort());
      assert.ok(html.includes("new EventSource('/pong/events?room='+encodeURIComponent(room))"));
      assert.ok(html.includes(`<p class="w" id="w-left">${PONG_WAIT_TEXT}</p>`)); // waiting line next to the QR
      assert.equal(PONG_WAIT_TEXT, 'Scan de QR en druk op Start op je iPhone.');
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

test('/pong: HEAD makes no room, other methods 405, near-miss paths 404; LAB_PUBLIC_ORIGIN is used', async () => {
  const lab = await startLab({ publicOrigin: 'http://192.168.1.20:8789' });
  try {
    for (const p of ['/pong', '/pong?spelers=1', '/pong?spelers=2']) {
      const head = await fetch(lab.base + p, { method: 'HEAD' });
      assert.equal(head.status, 200);
      PAGE_CHECKS(head);
    }
    assert.equal(lab.handler.pongRooms.size, 0);
    const post = await fetch(lab.base + '/pong', { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
    for (const p of ['/pong/x', '/pongg', '/pong/events/', '/pong/input/x', '/lab/pong', '/lab/pong/ctrl', '/lab/pong/input', '/lab/pong/events']) assert.equal((await fetch(lab.base + p)).status, 404, p);
    const html = await (await fetch(lab.base + '/pong?spelers=1')).text();
    assert.match(html, /<p class="u">http:\/\/192\.168\.1\.20:8789\/pong\/ctrl\?room=[A-Za-z0-9_-]{16}<\/p>/);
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
    const s = await openStream(`${lab.base}/pong/events?room=${room}`);
    assert.equal(s.res.status, 200);
    assert.equal(s.res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    assert.equal(s.res.headers.get('cache-control'), 'no-store');
    assert.equal(s.res.headers.get('x-robots-tag'), 'noindex');
    assert.equal(s.res.headers.get('x-accel-buffering'), 'no');
    await s.until((b) => b.startsWith('retry: 3000\n\n'), 'retry');
    const o = await openStream(`${lab.base}/pong/events?room=${other}`);
    const lab0 = await openStream(`${lab.base}/lab/events`);
    await lab0.until(() => lab0.data('text').length === 1, 'first /lab text');

    const res = await input(lab.base, { room, beta: -12.34 });
    assert.equal(res.status, 204);
    assert.equal(await res.text(), '');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    await s.until(() => s.data('tilt').length === 1, 'tilt');
    assert.deepEqual(s.data('tilt'), [{ side: 'left', beta: -12.3 }]);
    assert.match(s.raw, /\nevent: tilt\ndata: \{"side":"left","beta":-12\.3\}\n\n/);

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

test('POST /pong/input: clamp to [-90, 90], 1 decimal, no -0; repeats within 250 ms are skipped', async () => {
  let t = 1_000_000;
  const lab = await startLab({ now: () => t });
  try {
    const room = await lab.newRoom();
    const s = await openStream(`${lab.base}/pong/events?room=${room}`);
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

test('POST /pong/input: 400 / 404 / 405 / 413 / 415 and no event', async () => {
  const lab = await startLab();
  try {
    const room = await lab.newRoom();
    const s = await openStream(`${lab.base}/pong/events?room=${room}`);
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
    const get = await fetch(`${lab.base}/pong/input`);
    assert.equal(get.status, 405);
    assert.equal(get.headers.get('allow'), 'POST');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.data('tilt').length, 0);
    s.close();
  } finally {
    await lab.stop();
  }
});

test('POST /pong/input: rate limit per IP (PONG_RATE_LIMIT/s), other IPs unaffected', async () => {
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

test('GET /pong/events: unknown/missing/bad room 404, cap per room 503, only GET', async () => {
  const lab = await startLab({ pong: { maxClients: 2 } });
  try {
    for (const q of ['', '?room=', '?room=AAAAAAAAAAAAAAAA', '?room=x', '?room=%00']) {
      assert.equal((await fetch(`${lab.base}/pong/events${q}`)).status, 404, q);
    }
    const room = await lab.newRoom();
    const a = await openStream(`${lab.base}/pong/events?room=${room}`);
    const b = await openStream(`${lab.base}/pong/events?room=${room}`);
    const c = await fetch(`${lab.base}/pong/events?room=${room}`);
    assert.equal(c.status, 503);
    assert.equal(c.headers.get('retry-after'), '30');
    assert.equal(lab.handler.pongRooms.streams, 2);
    a.close();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(lab.handler.pongRooms.streams, 1);
    const d = await openStream(`${lab.base}/pong/events?room=${room}`);
    assert.equal(d.res.status, 200);
    b.close();
    d.close();
    assert.equal((await fetch(`${lab.base}/pong/events?room=${room}`, { method: 'POST' })).status, 405);
  } finally {
    await lab.stop();
  }
});

test('heartbeat: the room stream gets ": ping"', async () => {
  const lab = await startLab({ pong: { heartbeatMs: 30 } });
  try {
    const room = await lab.newRoom();
    const s = await openStream(`${lab.base}/pong/events?room=${room}`);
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
    assert.equal((await fetch(`${lab.base}/pong/ctrl?room=${room}`)).status, 200);
    // an open stream keeps it alive however long
    const s = await openStream(`${lab.base}/pong/events?room=${room}`);
    await s.until((b) => b.startsWith('retry'), 'retry');
    t += 10 * TTL;
    assert.equal((await input(lab.base, { room, beta: 2 })).status, 204);
    s.close();
    await new Promise((r) => setTimeout(r, 50));
    t += TTL; // no stream, no input
    assert.equal((await input(lab.base, { room, beta: 3 })).status, 404);
    const ctrl = await fetch(`${lab.base}/pong/ctrl?room=${room}`);
    assert.equal(ctrl.status, 404);
    assert.equal((await fetch(`${lab.base}/pong/events?room=${room}`)).status, 404);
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
    const s2 = await openStream(`${lab.base}/pong/events?room=${r2}`);
    t += 1;
    const r3 = await lab.newRoom(); // evicts r1 (no stream), not r2
    assert.equal((await fetch(`${lab.base}/pong/ctrl?room=${r1}`)).status, 404);
    assert.equal((await fetch(`${lab.base}/pong/ctrl?room=${r2}`)).status, 200);
    const s3 = await openStream(`${lab.base}/pong/events?room=${r3}`);
    const full = await fetch(`${lab.base}/pong?spelers=2`);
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

test('GET /pong/ctrl: valid room -> controller with CSP nonce; unknown room -> calm 404 without script', async () => {
  const lab = await startLab();
  try {
    const room = await lab.newRoom();
    for (const p of [`/pong/ctrl?room=${room}`, `/pong/ctrl/?room=${room}`]) {
      const res = await fetch(lab.base + p);
      assert.equal(res.status, 200, p);
      PAGE_CHECKS(res);
      const nonce = /script-src 'nonce-([A-Za-z0-9+/=]+)'/.exec(res.headers.get('content-security-policy'))[1];
      const html = await res.text();
      assert.ok(html.includes(`<script nonce="${nonce}">`));
      assert.ok(html.includes(`<body data-room="${room}" data-side="left">`));
      assert.ok(!html.includes('id="who"')); // 1 player: no side label
      assert.match(html, /<button id="start" type="button" hidden>Start<\/button>/);
      for (const s of ['requestPermission', 'deviceorientation', 'e.beta', '0.8*filtered+0.2*raw', 'requestAnimationFrame',
        "fetch('/pong/input',{method:'POST'", "'Content-Type':'application/json'", 'prefers-reduced-motion: reduce', '.textContent=']) {
        assert.ok(html.includes(s), s);
      }
      assert.doesNotMatch(html, /innerHTML|https?:\/\/|<link|@import|src=|<canvas|<svg/);
    }
    for (const q of ['', '?room=', '?room=AAAAAAAAAAAAAAAA', '?room=<script>']) {
      const res = await fetch(`${lab.base}/pong/ctrl${q}`);
      assert.equal(res.status, 404, q);
      PAGE_CHECKS(res);
      const html = await res.text();
      assert.match(html, /<p>Deze kamer bestaat niet \(meer\)\. Scan de QR-code opnieuw\.<\/p>/);
      assert.doesNotMatch(html, /<script|Error|\n\s+at /);
      assert.ok(html.length < 1200);
    }
    const head = await fetch(`${lab.base}/pong/ctrl?room=${room}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal((await fetch(`${lab.base}/pong/ctrl?room=${room}`, { method: 'POST' })).status, 405);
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
  const url = 'https://carldrx.io/pong/ctrl?room=AbCdEfGh_-012345';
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

test('POST /pong/input start:true -> event: start in that room only; bad combinations 400; unknown room 404', async () => {
  const lab = await startLab();
  try {
    const room = await lab.newRoom();
    const other = await lab.newRoom();
    const s = await openStream(`${lab.base}/pong/events?room=${room}`);
    const o = await openStream(`${lab.base}/pong/events?room=${other}`);
    await s.until((b) => b.startsWith('retry'), 'retry');
    await o.until((b) => b.startsWith('retry'), 'retry');
    assert.ok(!s.raw.includes('event: start')); // nothing before Start
    const res = await input(lab.base, { room, start: true });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    await s.until(() => s.blocks('start').length === 1, 'start');
    assert.match(s.raw, /\nevent: start\ndata: \{"side":"left"\}\n\n/);
    assert.equal(s.data('tilt').length, 0);
    for (const body of [{ room, start: false }, { room, start: 'yes' }, { room, start: 1 }, { room, start: true, beta: 1 },
      { room, beta: 1, start: false }, { start: true }, { room: 'short', start: true }, { room, side: 'middle', start: true },
      { room, side: 1, beta: 1 }, { room, join: true, start: true }, { room, join: 1 }, { room }]) {
      assert.equal((await input(lab.base, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await input(lab.base, { room: 'AAAAAAAAAAAAAAAA', start: true })).status, 404);
    assert.equal((await input(lab.base, { room, side: 'right', start: true })).status, 404); // 1-player room has no right side
    assert.equal((await input(lab.base, { room, side: 'right', beta: 2 })).status, 404);
    assert.equal((await input(lab.base, { room, start: true }, { type: 'text/plain' })).status, 415);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.blocks('start').length, 1);
    assert.ok(!o.raw.includes('event: start'));
    s.close();
    o.close();
  } finally {
    await lab.stop();
  }
});

test('stream reconnect: event: start again only while the controller is live (Start pressed, input < 1 s)', async () => {
  let t = 1_000_000;
  const lab = await startLab({ now: () => t });
  try {
    const room = await lab.newRoom();
    const a = await openStream(`${lab.base}/pong/events?room=${room}`);
    await a.until((b) => b.startsWith('retry'), 'retry');
    assert.ok(!a.raw.includes('event: start')); // no Start yet
    assert.equal((await input(lab.base, { room, beta: 3 })).status, 204); // tilt alone does not count
    const b0 = await openStream(`${lab.base}/pong/events?room=${room}`);
    await b0.until((b) => b.startsWith('retry'), 'retry');
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(!b0.raw.includes('event: start'));
    b0.close();
    assert.equal((await input(lab.base, { room, start: true })).status, 204);
    t += 10;
    assert.equal((await input(lab.base, { room, beta: 4 })).status, 204);
    t += LIVE_MS - 20;
    const b1 = await openStream(`${lab.base}/pong/events?room=${room}`);
    await b1.until((b) => b.includes('event: start'), 'start on reconnect');
    b1.close();
    t += 100; // controller silent for > LIVE_MS
    const b2 = await openStream(`${lab.base}/pong/events?room=${room}`);
    await b2.until((b) => b.startsWith('retry'), 'retry');
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(!b2.raw.includes('event: start'));
    b2.close();
    a.close();
  } finally {
    await lab.stop();
  }
});

// ---- game core ----

function seeded(seed) {
  let x = seed >>> 0;
  return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test('game: waits without serve, CPU or player input until start(); then serves', () => {
  const g = createPong({ random: seeded(1) });
  const st0 = g.state();
  assert.equal(st0.playing, false);
  g.setTarget(0); // ignored while waiting
  for (let i = 0; i < 600; i++) g.step(16); // ~10 s
  const st = g.state();
  assert.equal(st.playing, false);
  assert.equal(st.serving, true);
  assert.deepEqual([st.bx, st.by, st.vx, st.vy, st.py, st.cy, st.player, st.cpu], [st0.bx, st0.by, 0, 0, st0.py, st0.cy, 0, 0]);
  g.start();
  g.step(100);
  assert.equal(g.state().vx, 0); // serve pause of 0.9 s
  for (let i = 0; i < 10; i++) g.step(100);
  assert.equal(g.state().serving, false);
  assert.ok(Math.abs(g.state().vx) > 0);
});

test('game: ball bounces off the walls and stays in the field vertically', () => {
  const g = createPong({ random: seeded(1) });
  g.start();
  for (let i = 0; i < 2000; i++) {
    g.step(16);
    const s = g.state();
    assert.ok(s.by >= s.r - 1e-9 && s.by <= s.h - s.r + 1e-9, `ball y ${s.by}`);
    assert.ok(s.py >= s.ph / 2 && s.py <= s.h - s.ph / 2);
    assert.ok(s.cy >= s.ph / 2 && s.cy <= s.h - s.ph / 2);
  }
});

test('game: pause() mid-rally -> ball back to the centre and still, CPU still, score kept; start() replays the point', () => {
  const g = createPong({ random: seeded(5) });
  g.start();
  g.setTarget(100);
  for (let i = 0; i < 90; i++) g.step(16);
  assert.equal(g.state().serving, false);
  g.pause();
  const p = g.state();
  assert.equal(p.playing, false);
  assert.equal(p.serving, true);
  assert.deepEqual([p.bx, p.by, p.vx, p.vy], [p.w / 2, p.h / 2, 0, 0]);
  for (let i = 0; i < 300; i++) g.step(16);
  const q = g.state();
  assert.deepEqual([q.bx, q.by, q.cy, q.py, q.player, q.cpu], [p.bx, p.by, p.cy, p.py, p.player, p.cpu]); // nothing moves
  g.start();
  for (let i = 0; i < 70; i++) g.step(16);
  assert.ok(Math.abs(g.state().vx) > 0);
});

test('game: a player who tracks the ball beats the CPU; an idle player loses points', () => {
  const g = createPong({ random: seeded(7) });
  g.start();
  for (let i = 0; i < 60 * 120; i++) {
    g.setTarget(g.state().by);
    g.step(1000 / 60);
  }
  const st = g.state();
  assert.ok(st.player >= 1, `player ${st.player}`);
  assert.ok(st.player > st.cpu, `player ${st.player} cpu ${st.cpu}`);

  const idle = createPong({ random: seeded(3) });
  idle.start();
  for (let i = 0; i < 60 * 60; i++) idle.step(1000 / 60);
  assert.ok(idle.state().cpu >= 1);
});

test('game: exponential smoothing (tau 75 ms) between two targets, frame-rate independent, no jumps', () => {
  const TAU = 75;
  const g = createPong({ random: seeded(2) });
  g.start();
  const y0 = g.state().py; // 250
  g.setTarget(y0 - 150);
  let prev = y0;
  const steps = [];
  for (let i = 1; i <= 30; i++) {
    g.step(1000 / 60);
    const y = g.state().py;
    const expected = (y0 - 150) + 150 * Math.exp(-(i * 1000 / 60) / TAU);
    assert.ok(Math.abs(y - expected) < 1e-6, `frame ${i}: ${y} vs ${expected}`);
    steps.push(prev - y);
    prev = y;
  }
  // smooth: every step smaller than the one before, the first one far from the full distance
  assert.ok(steps[0] < 150 * 0.21, `first step ${steps[0]}`);
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i] < steps[i - 1]);
  // same path at 144 Hz and at 30 Hz
  const at = (hz, ms) => { const h = createPong({ random: seeded(2) }); h.start(); h.setTarget(100); for (let i = 0; i < ms * hz / 1000; i++) h.step(1000 / hz); return h.state().py; };
  assert.ok(Math.abs(at(144, 250) - at(30, 300)) > 1); // sanity: the time matters
  assert.ok(Math.abs(at(144, 500) - at(30, 500)) < 0.01);
  assert.ok(Math.abs(at(60, 500) - at(30, 500)) < 0.01);
  // it settles exactly on the target and stays there while no new target comes in
  for (let i = 0; i < 120; i++) g.step(1000 / 60);
  assert.equal(g.state().py, y0 - 150);
});

test('game: a late or stuttering update only moves the target; no jump on any frame', () => {
  const g = createPong({ random: seeded(8) });
  g.start();
  const k = 1 - Math.exp(-(1000 / 60) / 75); // max share of the distance per 60 Hz frame
  let target = 250;
  let late = 0;
  for (let f = 0; f < 600; f++) {
    // bursty input: sometimes 3 events in one frame, sometimes nothing for 400 ms, big swings
    if (late > 0) late -= 1;
    else if (f % 37 === 0) late = 24;
    else if (f % 3 === 0) { target = 40 + ((f * 97) % 420); g.setTarget(target - 5); g.setTarget(target); }
    const before = g.state().py;
    g.step(1000 / 60);
    const after = g.state().py;
    const goal = Math.max(40, Math.min(460, target));
    // (+0.01: within 0.01 units of the target it snaps onto it)
    assert.ok(Math.abs(after - before) <= Math.abs(goal - before) * k + 0.01, `frame ${f}: jumped ${after - before}`);
    assert.ok(Math.abs(after - before) <= 3000 / 60 + 1e-9); // safety net
  }
});

test('game: a huge dt (hidden tab) is capped, the paddle does not teleport; null target = stay put', () => {
  const g = createPong({ random: seeded(2) });
  g.start();
  g.setTarget(0);
  g.step(1e9); // only 100 ms are simulated
  const y = g.state().py;
  const expected = 40 + 210 * Math.exp(-100 / 75);
  assert.ok(Math.abs(y - expected) < 1e-6, `${y} vs ${expected}`);
  assert.ok(y > 40 + 50, 'not at the target in one go');
  assert.equal(g.state().serving, true); // 100 ms < serve pause
  for (let i = 0; i < 60; i++) g.step(16);
  const top = g.state().py;
  assert.equal(top, g.state().ph / 2);
  g.setTarget(null);
  for (let i = 0; i < 100; i++) g.step(16);
  assert.equal(g.state().py, top);
  g.setTarget(NaN);
  g.step(16);
  assert.equal(g.state().py, top);
  g.step(-5);
  g.step('x');
  assert.equal(g.state().py, top);
});

// ---- controller script against a fake DOM ----

function runCtrl({ reduced = false, permission = 'granted', noSensor = false, side } = {}) {
  const room = 'AbCdEfGh_-012345';
  const html = renderPongCtrlPage({ room, side, label: !!side, nonce: 'bm9uY2U=' });
  const pageSide = /data-side="([^"]+)"/.exec(html)[1];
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
  const intervals = [];
  const window = {
    setInterval: (fn, ms) => intervals.push({ fn, ms }),
    DeviceOrientationEvent,
    matchMedia: (q) => ({ matches: reduced && /prefers-reduced-motion: reduce/.test(q) }),
    addEventListener: (type, fn) => { winListeners[type] = fn; },
    screen: {},
    performance: { now: () => clockMs },
  };
  const document = {
    body: { getAttribute: (k) => (k === 'data-room' ? room : k === 'data-side' ? pageSide : null), addEventListener: (type, fn) => type === 'click' && bodyClicks.push(fn) },
    getElementById: (id) => ({ start: b, lvl, dot, m })[id] || null,
  };
  const posts = [];
  let status = 204;
  let hang = false;
  const fakeFetch = (url, opts) => {
    posts.push({ url, opts, body: JSON.parse(opts.body) });
    if (hang) return new Promise(() => {});
    return Promise.resolve({ ok: status < 300, status });
  };
  const performance = { now: () => clockMs };
  new Function('window', 'document', 'fetch', 'requestAnimationFrame', 'performance', src)(
    window, document, fakeFetch, (fn) => frames.push(fn), performance,
  );
  const flush = () => new Promise((r) => setImmediate(r));
  const initial = posts.splice(0); // the join POSTed on load
  return {
    room, html, initial, intervals, side: pageSide, b, lvl, dot, dotClasses, posts, permissionCalls, msg: () => msg,
    setStatus: (s) => { status = s; },
    setHang: (h) => { hang = h; },
    tap: async () => { for (const fn of clicks) fn(); await flush(); },
    tapScreen: () => bodyClicks.forEach((fn) => fn({ target: {} })),
    tilt: (beta) => winListeners.deviceorientation && winListeners.deviceorientation({ beta }),
    hasSensorListener: () => typeof winListeners.deviceorientation === 'function',
    run: async (n) => { for (let i = 0; i < n; i++) { const f = frames.shift(); clockMs += 1000 / 60; if (f) f(clockMs); await flush(); } },
    sleep: (ms) => { clockMs += ms; }, // page frozen (screen locked): no frames, the clock runs on
    dotY: () => Number((/translate3d\(0,(-?[\d.]+)px/.exec(dot.style.transform) || [0, 0])[1]),
    pendingFrames: () => frames.length,
  };
}

const tilts = (p) => p.posts.filter((x) => 'beta' in x.body);
const starts = (p) => p.posts.filter((x) => x.body.start === true);

test('controller: Start -> permission -> start POST first; beta relative to Start, steady ~30/s, dot lights up', async () => {
  const p = runCtrl();
  assert.equal(p.b.hidden, false);
  await p.tap();
  assert.equal(p.permissionCalls.length, 1);
  assert.equal(p.lvl.hidden, false);
  assert.deepEqual(p.initial.map((x) => x.body), [{ room: p.room, join: true, side: 'left' }]); // connected, before Start
  assert.deepEqual(p.posts[0].body, { room: p.room, start: true, side: 'left' });
  assert.equal(p.posts[0].url, '/pong/input');
  assert.equal(p.posts[0].opts.headers['Content-Type'], 'application/json');
  assert.equal(p.posts[0].opts.credentials, 'omit');
  p.tilt(50); // how the phone is held at Start = neutral
  await p.run(5);
  assert.ok(tilts(p).length >= 1);
  assert.deepEqual(tilts(p)[0].body, { room: p.room, beta: 0, side: 'left' });
  p.posts.length = 0;
  for (let i = 0; i < 60; i++) { p.tilt(50 - i * 0.5); await p.run(1); } // 1 s tilting forward
  assert.ok(tilts(p).length >= 28 && tilts(p).length <= 31, `sent ${tilts(p).length}`);
  assert.ok(tilts(p).every((x) => x.body.beta <= 0));
  assert.ok(p.dotY() < 0); // forward = up
  assert.ok(p.dotClasses.has('tx'));
  await p.run(300);
  p.posts.length = 0;
  await p.run(60); // held still: still steady ~30/s (no burst-and-silence)
  assert.ok(tilts(p).length >= 28 && tilts(p).length <= 31, `still ${tilts(p).length}`);
  assert.equal(starts(p).length, 0);
  p.tilt(50 + 400); // wraps and clamps to [-90, 90]
  await p.run(400);
  assert.ok(p.posts.at(-1).body.beta >= -90 && p.posts.at(-1).body.beta <= 90);
  p.tapScreen(); // re-centre
  p.tilt(10);
  await p.run(400);
  assert.equal(p.posts.at(-1).body.beta, 0);
});

test('controller: no tilt is sent until the start POST succeeded; failed start -> Start again', async () => {
  const p = runCtrl();
  p.setStatus(500);
  await p.tap();
  p.tilt(5);
  await p.run(30);
  assert.equal(tilts(p).length, 0);
  assert.equal(starts(p).length, 1);
  assert.equal(p.b.hidden, false);
  assert.equal(p.msg(), 'Lukt niet. Druk opnieuw op Start.');
  p.setStatus(204);
  await p.tap();
  assert.equal(p.permissionCalls.length, 1); // permission is asked only once
  assert.equal(starts(p).length, 2);
  assert.equal(p.b.hidden, true);
  await p.run(10);
  assert.ok(tilts(p).length >= 3);
});

test('controller: page frozen > 1 s or no successful POST for 1.5 s -> stops, Start again resumes (re-centred)', async () => {
  const p = runCtrl();
  await p.tap();
  p.tilt(20);
  await p.run(30);
  p.sleep(5000); // screen locked
  p.posts.length = 0;
  await p.run(60);
  assert.equal(p.posts.length, 0);
  assert.equal(p.b.hidden, false);
  assert.equal(p.msg(), 'Gepauzeerd. Druk op Start om verder te spelen.');
  await p.tap();
  assert.equal(starts(p).length, 1);
  p.tilt(35); // new neutral after Start
  await p.run(5);
  assert.equal(tilts(p)[0].body.beta, 0);
  // network gone: requests hang
  p.setHang(true);
  p.posts.length = 0;
  await p.run(120);
  assert.ok(p.posts.length <= 2, `in flight ${p.posts.length}`);
  assert.equal(p.b.hidden, false);
  assert.equal(p.msg(), 'Verbinding weg. Druk op Start om verder te spelen.');
});

test('controller: room gone (404) -> stops sending, short calm message', async () => {
  const p = runCtrl();
  await p.tap();
  await p.run(2);
  p.setStatus(404);
  p.tilt(20);
  await p.run(10);
  const n = p.posts.length;
  assert.ok(n >= 2 && n <= 4, `posts ${n}`);
  assert.equal(p.msg(), 'Kamer verlopen. Scan de QR opnieuw.');
  assert.equal(p.lvl.hidden, true);
  assert.equal(p.b.hidden, true);
  await p.run(60);
  assert.equal(p.posts.length, n);
  // 404 on the start POST itself
  const q = runCtrl();
  q.setStatus(404);
  await q.tap();
  assert.equal(q.msg(), 'Kamer verlopen. Scan de QR opnieuw.');
  assert.equal(q.b.hidden, true);
});

test('controller: refused, no sensor or reduced motion -> no POST, one short line', async () => {
  for (const opts of [{ permission: 'denied' }, { noSensor: true }]) {
    const p = runCtrl(opts);
    await p.tap();
    assert.equal(p.hasSensorListener(), false);
    assert.equal(p.pendingFrames(), 0);
    assert.equal(p.posts.length, 0); // only the join on load, nothing after
    assert.equal(p.initial.length, 1);
    assert.equal(p.msg(), 'Kantelen staat uit.');
  }
  const r = runCtrl({ reduced: true });
  assert.equal(r.b.hidden, true);
  await r.tap();
  assert.equal(r.permissionCalls.length, 0);
  assert.equal(r.posts.length, 0);
  assert.equal(r.initial.length, 0);
  assert.equal(r.msg(), 'Kantelen staat uit.');
});

test('controller: join on load and every second until it plays; every POST carries its side (2 players: right)', async () => {
  const p = runCtrl({ side: 'right' });
  assert.match(p.html, /<body data-room="AbCdEfGh_-012345" data-side="right">/);
  assert.match(p.html, /<p id="who">Rechts<\/p>/);
  assert.deepEqual(p.initial.map((x) => x.body), [{ room: p.room, join: true, side: 'right' }]);
  assert.equal(p.intervals.length, 1);
  assert.equal(p.intervals[0].ms, 1000);
  p.intervals[0].fn();
  await p.run(1);
  assert.deepEqual(p.posts.map((x) => x.body), [{ room: p.room, join: true, side: 'right' }]);
  p.posts.length = 0;
  await p.tap();
  p.tilt(10);
  await p.run(10);
  p.intervals[0].fn(); // playing: no join, the tilt is the keepalive
  await p.run(1);
  assert.equal(p.posts.filter((x) => x.body.join).length, 0);
  assert.ok(starts(p).length === 1 && tilts(p).length >= 3);
  assert.ok(p.posts.every((x) => x.body.side === 'right'));
  // default: left, no side label
  const l = runCtrl();
  assert.equal(l.side, 'left');
  assert.ok(!l.html.includes('id="who"'));
});

// ---- laptop script against a fake DOM ----

function runField({ reduced = false, players = 1 } = {}) {
  const room = 'AbCdEfGh_-012345';
  const sides = players === 2 ? ['left', 'right'] : ['left'];
  const qrs = sides.map((side) => ({ side, url: `https://carldrx.io/pong/ctrl?room=${room}&side=${side}`, svg: '<svg></svg>' }));
  const html = renderPongPage({ room, players, qrs, nonce: 'bm9uY2U=' });
  const src = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1];
  let rects = [];
  const ctx = { setTransform() {}, fillRect: (x, y, w, h) => rects.push({ x, y, w, h }), set fillStyle(_) {} };
  const cv = { getContext: () => ctx, clientWidth: 800, clientHeight: 500, width: 0, height: 0 };
  const text = (initial) => { let v = initial; return { get textContent() { return v; }, set textContent(x) { v = String(x); }, set innerHTML(_) { throw new Error('no innerHTML'); } }; };
  const sp = text('0');
  const sc = text('0');
  const n = text('');
  const w = Object.assign(text(''), { hidden: false });
  const wr = Object.assign(text(''), { hidden: false });
  const qClasses = new Set();
  const q = { classList: { add: (k) => qClasses.add(k), remove: (k) => qClasses.delete(k) } };
  const qrClasses = new Set();
  const qr = { classList: { add: (k) => qrClasses.add(k), remove: (k) => qrClasses.delete(k) } };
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
    performance: { now: () => clockMs },
  };
  const document = {
    body: { getAttribute: (k) => (k === 'data-room' ? room : k === 'data-players' ? String(players) : null) },
    getElementById: (id) => ({ f: cv, sp, sc, n, 'q-left': q, 'w-left': w, ...(players === 2 ? { 'q-right': qr, 'w-right': wr } : {}) })[id] || null,
  };
  new Function('window', 'document', 'EventSource', 'performance', src)(window, document, EventSource, { now: () => clockMs });
  const last = () => { const i = rects.map((r) => r.w === 800 && r.h === 500).lastIndexOf(true); return rects.slice(i); };
  // the left paddle is the 10-wide rect at x = 24, the CPU the 10-wide one at x = 766, the ball the 12x12 one
  const paddle = () => last().filter((r) => r.x === 24 && r.w === 10).at(-1);
  const cpu = () => last().filter((r) => r.x === 766 && r.w === 10).at(-1);
  const ball = () => last().find((r) => r.w === 12 && r.h === 12) || null;
  return {
    html, sources, n, q, w, qClasses, qr, wr, qrClasses, sp, sc, paddle, cpu, right: cpu, ball, pendingFrames: () => frames.length,
    frame: (k = 1) => { for (let i = 0; i < k; i++) { const f = frames.shift(); clockMs += 1000 / 60; if (f) f(clockMs); rects = rects.slice(-40); } },
    start: (side = 'left') => sources[0].listeners.start({ data: JSON.stringify({ side }) }),
    join: (side = 'left') => sources[0].listeners.join({ data: JSON.stringify({ side }) }),
    tilt: (beta, side = 'left') => sources[0].listeners.tilt({ data: JSON.stringify({ side, beta }) }),
  };
}

test('laptop script: waits (no ball, no serve, tilt ignored, waiting line) until event: start', () => {
  const p = runField();
  assert.equal(p.sources.length, 1);
  assert.equal(p.sources[0].url, '/pong/events?room=AbCdEfGh_-012345');
  assert.equal(typeof p.sources[0].listeners.start, 'function');
  p.frame(2);
  assert.equal(p.w.hidden, false);
  assert.ok(!p.qClasses.has('live'));
  const mid = p.paddle().y;
  const cpu0 = p.cpu().y;
  for (let i = 0; i < 10; i++) { p.tilt(-25); p.frame(30); } // a loose tilt without start: nothing moves
  assert.equal(p.paddle().y, mid);
  assert.equal(p.cpu().y, cpu0);
  assert.equal(p.ball(), null);
  assert.equal(p.sp.textContent, '0');
  assert.equal(p.sc.textContent, '0');
  p.start();
  p.frame(1);
  assert.equal(p.w.hidden, true);
  assert.ok(p.qClasses.has('live'));
  let served = false;
  for (let i = 0; i < 80 && !served; i++) { p.tilt(0); p.frame(1); served = p.ball() !== null; }
  assert.ok(served, 'first serve after start');
});

test('laptop script: tilt glides the paddle (no jump), it rests on the target; controller gone -> waiting, score kept', () => {
  const p = runField();
  p.frame(1);
  p.start();
  const mid = p.paddle().y; // 210 (top edge)
  p.tilt(-25); // forward = up, full range: target top edge 0
  p.frame(1);
  const first = mid - p.paddle().y;
  assert.ok(first > 0 && first < 0.25 * mid, `first frame moved ${first}`);
  for (let i = 0; i < 40; i++) { p.tilt(-25); p.frame(2); }
  assert.equal(p.paddle().y, 0); // settles exactly on the target
  p.tilt(10);
  for (let i = 0; i < 30; i++) { p.tilt(10); p.frame(2); }
  assert.ok(Math.abs(p.paddle().y - (mid + 100)) < 0.02, `${p.paddle().y}`); // centre 250 + 10/25 * 250 = 350, top edge 310
  // no tilt for > 1.5 s: back to waiting; the paddle stays where it is, ball gone, CPU still
  p.frame(100);
  assert.equal(p.w.hidden, false);
  assert.ok(!p.qClasses.has('live'));
  assert.equal(p.ball(), null);
  const rest = p.paddle().y;
  const cpuRest = p.cpu().y;
  p.tilt(-25); // ignored while waiting
  p.frame(60);
  assert.equal(p.paddle().y, rest);
  assert.equal(p.cpu().y, cpuRest);
  // a new start resumes
  p.start();
  p.frame(1);
  assert.equal(p.w.hidden, true);
  p.tilt('x'); // ignored
});

test('laptop script: stream error -> waiting; room gone -> note', () => {
  const p = runField();
  p.frame(1);
  p.start();
  p.frame(2);
  assert.equal(p.w.hidden, true);
  p.sources[0].onerror(); // reconnecting
  p.frame(1);
  assert.equal(p.w.hidden, false);
  assert.equal(p.n.textContent, '');
  p.start(); // the server sends start again on reconnect while the controller is live
  p.frame(1);
  assert.equal(p.w.hidden, true);
  p.sources[0].readyState = 2;
  p.sources[0].onerror();
  p.frame(1);
  assert.equal(p.w.hidden, false);
  assert.equal(p.n.textContent, 'Kamer verlopen. Herlaad de pagina voor een nieuwe code.');
});

test('laptop script: prefers-reduced-motion -> field drawn once, no animation loop, start does not start it', () => {
  const p = runField({ reduced: true });
  assert.equal(p.pendingFrames(), 0);
  assert.ok(p.paddle());
  assert.equal(p.sp.textContent, '0');
  assert.equal(p.w.hidden, false);
  p.start();
  assert.equal(p.pendingFrames(), 0);
  assert.equal(p.w.hidden, false);
});

// ---- 1 or 2 players ----

test('GET /pong: calm choice (1 speler / 2 spelers), no script, no room; HEAD and unknown values too', async () => {
  const lab = await startLab();
  try {
    for (const p of ['/pong', '/pong/', '/pong?spelers=3', '/pong?spelers=', '/pong?x=1']) {
      const res = await fetch(lab.base + p);
      assert.equal(res.status, 200, p);
      PAGE_CHECKS(res);
      const html = await res.text();
      assert.ok(html.includes('<a href="/pong?spelers=1">1 speler</a><a href="/pong?spelers=2">2 spelers</a>'), p);
      assert.match(html, /<meta name="robots" content="noindex,nofollow">/);
      assert.doesNotMatch(html, /<script|<svg|data-room|https?:\/\//);
    }
    assert.equal(lab.handler.pongRooms.size, 0);
    assert.equal((await fetch(lab.base + '/pong?spelers=2', { method: 'HEAD' })).status, 200);
    assert.equal(lab.handler.pongRooms.size, 0);
  } finally {
    await lab.stop();
  }
});

test('GET /pong?spelers=2: one room, two QR codes (left and right) with their own controller URL, status per player', async () => {
  const lab = await startLab();
  try {
    const res = await fetch(`${lab.base}/pong?spelers=2`);
    assert.equal(res.status, 200);
    PAGE_CHECKS(res);
    const html = await res.text();
    const room = /<body data-room="([^"]+)" data-players="2">/.exec(html)[1];
    assert.ok(isRoomId(room));
    assert.equal(lab.handler.pongRooms.size, 1);
    assert.equal((html.match(/<aside/g) || []).length, 2);
    assert.equal((html.match(/<script/g) || []).length, 1);
    for (const [side, name] of [['left', 'Links'], ['right', 'Rechts']]) {
      const url = `https://carldrx.io/pong/ctrl?room=${room}&side=${side}`;
      const esc = url.replace('&', '&amp;');
      assert.ok(html.includes(`<aside class="q at-${side}" id="q-${side}">`), side);
      assert.ok(html.includes(qrSvg(url, { label: `QR-code naar de controller ${name.toLowerCase()}` })), side);
      assert.ok(html.includes(`<p class="w" id="w-${side}">${name} · niet verbonden</p>`), side);
      assert.ok(html.includes(`<p class="u">${esc}</p>`), side);
    }
    assert.ok(!html.includes(PONG_WAIT_TEXT));
    // controller pages: both sides exist; a 2-player room needs the side, a 1-player room has no right
    for (const side of ['left', 'right']) {
      const c = await fetch(`${lab.base}/pong/ctrl?room=${room}&side=${side}`);
      assert.equal(c.status, 200, side);
      const ch = await c.text();
      assert.ok(ch.includes(`<body data-room="${room}" data-side="${side}">`));
      assert.ok(ch.includes(`<p id="who">${side === 'left' ? 'Links' : 'Rechts'}</p>`));
    }
    const solo = await lab.newRoom(1);
    for (const q of [`room=${room}`, `room=${room}&side=middle`, `room=${solo}&side=right`]) {
      const c = await fetch(`${lab.base}/pong/ctrl?${q}`);
      assert.equal(c.status, 404, q);
      assert.doesNotMatch(await c.text(), /<script/);
    }
    assert.equal((await fetch(`${lab.base}/pong/ctrl?room=${solo}&side=left`)).status, 200);
  } finally {
    await lab.stop();
  }
});

test('2 players: join/start/tilt reach the stream tagged with their side; reconnect resends start for every live side', async () => {
  let t = 1_000_000;
  const lab = await startLab({ now: () => t });
  try {
    const room = await lab.newRoom(2);
    const s = await openStream(`${lab.base}/pong/events?room=${room}`);
    await s.until((b) => b.startsWith('retry'), 'retry');
    assert.equal((await input(lab.base, { room, side: 'left', join: true })).status, 204);
    assert.equal((await input(lab.base, { room, side: 'right', join: true })).status, 204);
    assert.equal((await input(lab.base, { room, side: 'left', start: true })).status, 204);
    assert.equal((await input(lab.base, { room, side: 'left', beta: 5 })).status, 204);
    assert.equal((await input(lab.base, { room, side: 'right', beta: 5 })).status, 204); // same value, other side: not skipped
    assert.equal((await input(lab.base, { room, side: 'right', start: true })).status, 204);
    await s.until(() => s.blocks('start').length === 2 && s.data('tilt').length === 2, 'events');
    assert.deepEqual(s.data('join'), [{ side: 'left' }, { side: 'right' }]);
    assert.deepEqual(s.data('start'), [{ side: 'left' }, { side: 'right' }]);
    assert.deepEqual(s.data('tilt'), [{ side: 'left', beta: 5 }, { side: 'right', beta: 5 }]);
    s.close();
    t += 10;
    const b1 = await openStream(`${lab.base}/pong/events?room=${room}`);
    await b1.until(() => b1.blocks('start').length === 2, 'both starts on reconnect');
    assert.deepEqual(b1.data('start'), [{ side: 'left' }, { side: 'right' }]);
    b1.close();
    // only the right one keeps sending: on reconnect only right is live
    t += LIVE_MS - 100;
    assert.equal((await input(lab.base, { room, side: 'right', beta: 6 })).status, 204);
    t += 200;
    const b2 = await openStream(`${lab.base}/pong/events?room=${room}`);
    await b2.until(() => b2.blocks('start').length === 1, 'one start');
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(b2.data('start'), [{ side: 'right' }]);
    b2.close();
    // a join alone does not make a side live
    const r2 = await lab.newRoom(2);
    assert.equal((await input(lab.base, { room: r2, side: 'left', join: true })).status, 204);
    const b3 = await openStream(`${lab.base}/pong/events?room=${r2}`);
    await b3.until((b) => b.startsWith('retry'), 'retry');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(b3.blocks('start').length, 0);
    b3.close();
  } finally {
    await lab.stop();
  }
});

test('POST /pong/input: two phones behind one IP (same wifi) fit in the rate limit', async () => {
  const lab = await startLab();
  try {
    assert.ok(PONG_RATE_LIMIT >= 2 * 35, `${PONG_RATE_LIMIT}`); // 2 controllers x ~30/s plus joins
    const room = await lab.newRoom(2);
    const ip = '203.0.113.77';
    const codes = await Promise.all(Array.from({ length: 60 }, (_, i) => input(lab.base, { room, side: i % 2 ? 'right' : 'left', beta: i }, { ip }).then((r) => r.status)));
    assert.ok(codes.every((c) => c === 204), codes.join(','));
  } finally {
    await lab.stop();
  }
});

test('game (2 players): no CPU; the right paddle eases with the same smoothing as the left, frame-rate independent', () => {
  const TAU = 75;
  const g = createPong({ random: seeded(3), players: 2 });
  assert.equal(g.state().players, 2);
  g.setTarget(0, 'right'); // ignored while waiting
  g.step(100);
  assert.equal(g.state().cy, 250);
  g.start();
  g.setTarget(100, 'left');
  g.setTarget(400, 'right');
  for (let i = 1; i <= 30; i++) {
    g.step(1000 / 60);
    const st = g.state();
    const k = Math.exp(-(i * 1000 / 60) / TAU);
    assert.ok(Math.abs(st.py - (100 + 150 * k)) < 1e-6, `left frame ${i}`);
    assert.ok(Math.abs(st.cy - (400 - 150 * k)) < 1e-6, `right frame ${i}`);
  }
  const at = (hz, ms) => { const h = createPong({ random: seeded(3), players: 2 }); h.start(); h.setTarget(120, 'right'); for (let i = 0; i < ms * hz / 1000; i++) h.step(1000 / hz); return h.state().cy; };
  assert.ok(Math.abs(at(144, 500) - at(30, 500)) < 0.01);
  // without a target the right paddle stays put, even when the ball comes its way (no CPU)
  const h = createPong({ random: seeded(4), players: 2 });
  h.start();
  for (let i = 0; i < 300; i++) h.step(16);
  assert.equal(h.state().cy, 250);
  // 1 player: setTarget(.., 'right') does nothing, the CPU still plays
  const one = createPong({ random: seeded(4) });
  assert.equal(one.state().players, 1);
  one.start();
  one.setTarget(0, 'right');
  for (let i = 0; i < 300; i++) one.step(16);
  assert.notEqual(one.state().cy, 0);
  assert.equal(one.state().py, 250); // the left target was never set
  // pause clears both targets
  g.setTarget(0, 'right');
  g.pause();
  g.start();
  const cy = g.state().cy;
  for (let i = 0; i < 30; i++) g.step(16);
  assert.equal(g.state().cy, cy);
});

test('laptop script (2 players): status per player; play only after both Starts; both paddles glide; one gone -> wait for that player', () => {
  const p = runField({ players: 2 });
  assert.ok(p.html.includes('data-players="2"'));
  p.frame(1);
  assert.equal(p.w.textContent, 'Links · niet verbonden');
  assert.equal(p.wr.textContent, 'Rechts · niet verbonden');
  p.join('left');
  p.join('right');
  p.frame(1);
  assert.equal(p.w.textContent, 'Links · verbonden');
  assert.equal(p.wr.textContent, 'Rechts · verbonden');
  // only left pressed Start: still waiting, no ball, nothing moves
  p.start('left');
  const r0 = p.right().y;
  for (let i = 0; i < 60; i++) { p.tilt(-25, 'left'); p.join('right'); p.frame(1); }
  assert.equal(p.w.textContent, 'Links · klaar');
  assert.equal(p.wr.textContent, 'Rechts · verbonden');
  assert.equal(p.ball(), null);
  assert.equal(p.paddle().y, 210);
  assert.equal(p.right().y, r0);
  assert.ok(!p.qClasses.has('live') && !p.qrClasses.has('live'));
  // second Start: play, both paddles glide towards their own target (no jump)
  p.start('right');
  p.tilt(-25, 'left');
  p.tilt(25, 'right');
  p.frame(1);
  assert.equal(p.wr.textContent, 'Rechts · klaar');
  assert.ok(p.qClasses.has('live') && p.qrClasses.has('live'));
  const dl = 210 - p.paddle().y, dr = p.right().y - r0;
  assert.ok(dl > 0 && dl < 0.25 * 210, `left ${dl}`);
  assert.ok(dr > 0 && dr < 0.25 * 210, `right ${dr}`);
  let served = false;
  for (let i = 0; i < 60; i++) { p.tilt(-25, 'left'); p.tilt(25, 'right'); p.frame(1); served = served || p.ball() !== null; }
  assert.ok(served);
  assert.equal(p.paddle().y, 0);
  assert.equal(p.right().y, 420); // bottom edge 500 - 80
  // right controller gone (> 1.5 s without tilt): pause; left stays ready, right must press Start again
  for (let i = 0; i < 100; i++) { p.tilt(-25, 'left'); p.frame(1); }
  assert.equal(p.ball(), null);
  assert.equal(p.w.textContent, 'Links · klaar');
  assert.equal(p.wr.textContent, 'Rechts · verbonden'); // not ready; still counted as connected for 3 s
  assert.ok(!p.qrClasses.has('live'));
  for (let i = 0; i < 90; i++) { p.tilt(-25, 'left'); p.frame(1); }
  assert.equal(p.wr.textContent, 'Rechts · niet verbonden');
  p.tilt(0, 'right'); // tilt without a new Start: connected, but not ready and the paddle stays
  p.frame(1);
  assert.equal(p.wr.textContent, 'Rechts · verbonden');
  assert.equal(p.right().y, 420);
  p.start('right');
  p.frame(1);
  assert.equal(p.wr.textContent, 'Rechts · klaar');
  assert.ok(p.qrClasses.has('live'));
  // an unknown side is ignored
  p.sources[0].listeners.start({ data: '{"side":"middle"}' });
  p.sources[0].listeners.tilt({ data: 'null' });
  // stream error: both not ready until the server resends their start
  p.sources[0].onerror();
  p.frame(1);
  assert.equal(p.w.textContent, 'Links · verbonden');
  assert.equal(p.wr.textContent, 'Rechts · verbonden');
  p.start('left');
  p.frame(1);
  assert.ok(!p.qClasses.has('live'));
  p.start('right');
  p.frame(1);
  assert.ok(p.qClasses.has('live'));
});

test('laptop script (1 player): one Start is enough; a right-side event does nothing', () => {
  const p = runField();
  assert.ok(p.html.includes('data-players="1"'));
  p.frame(1);
  p.start('right'); // not a side of this room
  p.frame(1);
  assert.equal(p.w.hidden, false);
  p.start('left');
  p.frame(1);
  assert.equal(p.w.hidden, true);
  assert.equal(p.w.textContent, ''); // 1 player: no status line, the static waiting text stays in the HTML
});
