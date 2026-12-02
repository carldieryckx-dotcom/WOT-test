// iPhone as a remote: POST /lab/tilt -> `event: tilt` on GET /lab/events -> /lab shifts its text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLabHandler, TILT_RATE_LIMIT, TILT_BODY_LIMIT, TILT_REPEAT_MS } from '../src/lab/app.js';
import { createStore } from '../src/lab/store.js';
import { renderPage } from '../src/lab/page.js';

const SECRET = 'test-lab-secret-0123456789abcdef0123456789'; // dummy, only for tests

async function startLab(opts = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lab-tilt-'));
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
  const setText = async (text) => {
    const res = await fetch(`${base}/mcp/${SECRET}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_text', arguments: { text } } }),
    });
    assert.equal(res.status, 200);
  };
  return { base, logs, stop, setText };
}

let ipCounter = 1;
/** Every call gets its own client IP (trusted from loopback), so tests do not hit each other's rate limit. */
const tilt = (base, body, { ip = `198.51.100.${ipCounter++}`, type = 'application/json' } = {}) =>
  fetch(`${base}/lab/tilt`, {
    method: 'POST',
    headers: { 'content-type': type, 'x-forwarded-for': ip },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

async function openStream(base) {
  const ac = new AbortController();
  const res = await fetch(`${base}/lab/events`, { signal: ac.signal });
  let buf = '';
  const reader = res.body.getReader();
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
  const blocks = (type) => buf.split("\n\n").filter((b) => new RegExp(`(^|\\n)event: ${type}\\n`).test(b));
  const tilts = () => blocks('tilt').map((b) => JSON.parse(/^data: (.*)$/m.exec(b)[1]).gamma);
  const texts = () => blocks('text').map((b) => JSON.parse(/^data: (.*)$/m.exec(b)[1]).text);
  return { res, until, tilts, texts, close: () => ac.abort(), get raw() { return buf; } };
}

test('POST /lab/tilt: 204, no-store, noindex, no CORS; pushed as event: tilt next to event: text', async () => {
  const lab = await startLab();
  try {
    const s = await openStream(lab.base);
    await s.until(() => s.texts().length === 1, 'first text');
    const res = await tilt(lab.base, { gamma: 12.34 });
    assert.equal(res.status, 204);
    assert.equal(await res.text(), '');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    await s.until(() => s.tilts().length === 1, 'tilt event');
    assert.deepEqual(s.tilts(), [12.3]);
    assert.match(s.raw, /\nevent: tilt\ndata: \{"gamma":12\.3\}\n\n/); // one line of JSON

    // event: text still works, also after tilts, and a tilt never changes the text
    await lab.setText('Hallo');
    await s.until(() => s.texts().length === 2, 'text after tilt');
    assert.deepEqual(s.texts(), ['', 'Hallo']);
    await tilt(lab.base, { gamma: -5 });
    await s.until(() => s.tilts().length === 2, 'second tilt');
    assert.deepEqual(s.texts(), ['', 'Hallo']);
    const text = await (await fetch(`${lab.base}/lab/text`)).json();
    assert.equal(text.text, 'Hallo');
    s.close();
    assert.ok(lab.logs.includes('lab-mcp POST tilt 204'));
    assert.ok(lab.logs.every((l) => !l.includes('12.3') && !l.includes('gamma') && !l.includes(SECRET)));
  } finally {
    await lab.stop();
  }
});

test('POST /lab/tilt: gamma is clamped to [-90, 90] and rounded to 1 decimal', async () => {
  const lab = await startLab();
  try {
    const s = await openStream(lab.base);
    await s.until(() => s.texts().length === 1, 'first text');
    for (const g of [500, -1e9, -0.04, 45.66]) assert.equal((await tilt(lab.base, { gamma: g })).status, 204);
    await s.until(() => s.tilts().length === 4, 'tilts');
    assert.deepEqual(s.tilts(), [90, -90, 0, 45.7]);
    assert.ok(!s.raw.includes('-0}'));
  } finally {
    await lab.stop();
  }
});

test('POST /lab/tilt: bad bodies give 400/413/415 and no event', async () => {
  const lab = await startLab();
  try {
    const s = await openStream(lab.base);
    await s.until(() => s.texts().length === 1, 'first text');
    for (const body of ['{not json', '', '[]', 'null', '{}', '{"gamma":"10"}', '{"gamma":null}', '{"gamma":true}', '{"gamma":[1]}', '{"g":1}', '1e999']) {
      const res = await tilt(lab.base, body);
      assert.equal(res.status, 400, body);
      assert.equal(await res.text(), 'Bad request');
    }
    assert.equal((await tilt(lab.base, '{"gamma":1e999}')).status, 400); // Infinity
    const big = await tilt(lab.base, JSON.stringify({ gamma: 1, pad: 'x'.repeat(TILT_BODY_LIMIT) }));
    assert.equal(big.status, 413);
    assert.equal((await tilt(lab.base, '{"gamma":1}', { type: 'text/plain' })).status, 415);
    assert.equal((await tilt(lab.base, 'gamma=1', { type: 'application/x-www-form-urlencoded' })).status, 415);
    // a valid one afterwards proves the stream is alive and nothing slipped through before it
    await tilt(lab.base, { gamma: 7 });
    await s.until(() => s.tilts().length >= 1, 'valid tilt');
    assert.deepEqual(s.tilts(), [7]);
  } finally {
    await lab.stop();
  }
});

test('/lab/tilt: only POST (GET/HEAD/PUT 405), near-miss paths 404', async () => {
  const lab = await startLab();
  try {
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE']) {
      const res = await fetch(`${lab.base}/lab/tilt`, { method });
      assert.equal(res.status, 405, method);
      assert.equal(res.headers.get('allow'), 'POST');
    }
    for (const p of ['/lab/tilt/x', '/lab/tilts', '/lab/tilt/']) {
      const res = await fetch(lab.base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"gamma":1}' });
      assert.equal(res.status, 404, p);
    }
  } finally {
    await lab.stop();
  }
});

test('POST /lab/tilt: rate limit per client IP per second', async () => {
  let t = 1_000_000;
  const lab = await startLab({ now: () => t });
  try {
    for (let i = 0; i < TILT_RATE_LIMIT; i++) assert.equal((await tilt(lab.base, { gamma: i % 90 }, { ip: '203.0.113.9' })).status, 204);
    const limited = await tilt(lab.base, { gamma: 1 }, { ip: '203.0.113.9' });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '1');
    assert.equal((await tilt(lab.base, { gamma: 1 }, { ip: '203.0.113.10' })).status, 204); // other IP
    t += 1000;
    assert.equal((await tilt(lab.base, { gamma: 1 }, { ip: '203.0.113.9' })).status, 204); // next window
    assert.ok(TILT_RATE_LIMIT >= 30); // room for the ~20/s the remote sends
  } finally {
    await lab.stop();
  }
});

test('POST /lab/tilt: a repeated value is not re-broadcast, except as a periodic liveness tick', async () => {
  let t = 5_000_000;
  const lab = await startLab({ now: () => t });
  try {
    const s = await openStream(lab.base);
    await s.until(() => s.texts().length === 1, 'first text');
    await tilt(lab.base, { gamma: 10 });
    await tilt(lab.base, { gamma: 10.01 }); // same after rounding, too soon: skipped
    t += TILT_REPEAT_MS;
    await tilt(lab.base, { gamma: 10 }); // same, but a tick is due
    await tilt(lab.base, { gamma: 11 }); // changed
    await s.until(() => s.tilts().length === 3, 'tilts');
    assert.deepEqual(s.tilts(), [10, 10, 11]);
  } finally {
    await lab.stop();
  }
});

// ---- the /lab page script: tilt handling against a tiny fake DOM ----

function runLab(text, { reduced = false, viewport = 1000, width = 400 } = {}) {
  const html = renderPage(text, 'bm9uY2U=');
  const src = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1];
  let content = '';
  const classes = new Set();
  const main = {
    style: { transform: '' },
    offsetWidth: width,
    get textContent() { return content; },
    set textContent(v) { content = String(v); },
    set innerHTML(_) { throw new Error('innerHTML must not be used'); },
    classList: { add: (k) => classes.add(k), remove: (k) => classes.delete(k), contains: (k) => classes.has(k), toggle: (k, on) => (on ? classes.add(k) : classes.delete(k)) },
    setAttribute() {},
    removeAttribute() {},
  };
  const listeners = {};
  class FakeEventSource {
    constructor(url) { this.url = url; this.readyState = 1; }
    addEventListener(type, fn) { listeners[type] = fn; }
    close() {}
  }
  let mqReduced = reduced;
  const frames = [];
  const window = {
    EventSource: FakeEventSource,
    innerWidth: viewport,
    matchMedia: () => ({ get matches() { return mqReduced; } }),
    requestAnimationFrame: (fn) => frames.push(fn),
  };
  const document = { querySelector: (s) => (s === 'main' ? main : null), documentElement: { clientWidth: viewport } };
  const timers = [];
  new Function('window', 'document', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'fetch', 'EventSource', src)(
    window, document, (fn, ms) => timers.push({ fn, ms }), () => {}, () => 0, () => {}, () => Promise.reject(new Error('no')), FakeEventSource,
  );
  let ms = 0;
  return {
    main, listeners,
    text: () => content,
    tilt: (gamma) => listeners.tilt({ data: JSON.stringify({ gamma }) }),
    raw: (data) => listeners.tilt({ data }),
    pushText: (t) => listeners.text({ data: JSON.stringify({ text: t }) }),
    frame: (n = 1) => { for (let i = 0; i < n; i++) { const f = frames.shift(); ms += 1000 / 60; if (f) f(ms); } },
    pending: () => frames.length,
    x: () => Number((/translate3d\((-?[\d.]+)px/.exec(main.style.transform) || [0, 0])[1]),
    setReduced: (v) => { mqReduced = v; },
  };
}

test('/lab script: tilt shifts the text block (gamma*5, low-pass, rAF), clamped on screen', () => {
  const p = runLab('Hoi', { viewport: 1000, width: 400 }); // room: (1000-400)/2 = 300 px
  assert.equal(typeof p.listeners.tilt, 'function');
  assert.equal(p.pending(), 0); // no animation loop without tilt
  p.tilt(10); // goal 50 px
  assert.equal(p.pending(), 1);
  p.tilt(10); // no second loop
  assert.equal(p.pending(), 1);
  p.frame();
  assert.equal(p.x(), 10); // 0.8*0 + 0.2*50
  p.frame();
  assert.equal(p.x(), 18);
  for (let i = 0; i < 40; i++) { p.tilt(10); p.frame(); }
  assert.ok(Math.abs(p.x() - 50) < 0.1);
  for (let i = 0; i < 100; i++) { p.tilt(90); p.frame(); } // 450 px -> 300
  assert.equal(p.x(), 300);
  for (let i = 0; i < 100; i++) { p.tilt(-500); p.frame(); }
  assert.equal(p.x(), -300);
});

test('/lab script: without tilt for ~1 s it eases back to the centre and stops the loop', () => {
  const p = runLab('Hoi');
  for (let i = 0; i < 40; i++) { p.tilt(20); p.frame(); }
  const held = p.x();
  assert.ok(held > 99);
  p.frame(55); // < 1 s: holds position
  assert.ok(Math.abs(p.x() - 100) < 0.5);
  p.frame(10); // past 1 s: easing back, gradually (no jump)
  const easing = p.x();
  assert.ok(easing > 30 && easing < 100, `easing ${easing}`);
  p.frame(200);
  assert.equal(p.main.style.transform, '');
  assert.equal(p.pending(), 0);
  p.tilt(20); // remote comes back: loop restarts
  assert.equal(p.pending(), 1);
});

test('/lab script: invalid tilt data is ignored; tilt never touches the text; reduced motion: no shift', () => {
  const p = runLab('Hoi');
  for (const d of ['{bad', '{}', '{"gamma":"5"}', 'null']) p.raw(d);
  assert.equal(p.pending(), 0);
  p.pushText('<b>x</b>');
  for (let i = 0; i < 20; i++) { p.tilt(30); p.frame(); }
  assert.ok(p.x() > 0);
  p.frame(400); // the fake main throws on innerHTML: the typewriter still only uses textContent

  const r = runLab('Hoi', { reduced: true });
  r.tilt(30);
  r.frame(10);
  assert.equal(r.main.style.transform, '');
  assert.equal(r.pending(), 0);

  const live = runLab('Hoi'); // reduced motion switched on while shifted: back to the centre
  for (let i = 0; i < 20; i++) { live.tilt(30); live.frame(); }
  live.setReduced(true);
  live.tilt(30);
  live.frame(200);
  assert.equal(live.main.style.transform, '');
});

test('/lab HTML: listens for tilt on the same EventSource, low-pass/rAF/spring-back, no innerHTML', () => {
  const html = renderPage('x', 'bm9uY2U=');
  assert.equal((html.match(/new EventSource\(/g) || []).length, 1);
  for (const s of ["es.addEventListener('tilt',onTilt)", "es.addEventListener('text'", '*5', '0.8*tx+0.2*limit(goal)', 'requestAnimationFrame', 'ts-last>1000', '0.92*tx', 'translate3d(']) {
    assert.ok(html.includes(s), s);
  }
  assert.doesNotMatch(html, /innerHTML|https?:\/\//);
});
