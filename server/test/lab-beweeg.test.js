// /lab/beweeg: the tilt page for iPhone. HTTP (headers, CSP nonce, routes) and the inline script
// run against a tiny fake DOM (fetch, requestAnimationFrame, DeviceOrientationEvent are faked).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLabHandler } from '../src/lab/app.js';
import { createStore } from '../src/lab/store.js';
import { renderBeweegPage } from '../src/lab/beweeg.js';

const SECRET = 'test-lab-secret-0123456789abcdef0123456789'; // dummy, only for tests
let dir, srv, base, store, logs;

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lab-beweeg-'));
  logs = [];
  store = createStore(dir);
  srv = http.createServer(createLabHandler({ secret: SECRET, store, log: (l) => logs.push(l) }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  await new Promise((r) => srv.close(r));
  await fs.rm(dir, { recursive: true, force: true });
});

test('GET /lab/beweeg and /lab/beweeg/: 200, noindex, no-store, CSP with a fresh nonce, one script', async () => {
  const nonces = new Set();
  for (const p of ['/lab/beweeg', '/lab/beweeg/', '/lab/beweeg?x=1']) {
    const res = await fetch(base + p);
    assert.equal(res.status, 200, p);
    const html = await res.text();
    assert.match(res.headers.get('content-type'), /^text\/html; charset=utf-8/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive, nosnippet');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /^default-src 'none'; style-src 'unsafe-inline'; /);
    assert.match(csp, /(^|; )connect-src 'self'(;|$)/);
    assert.match(csp, /base-uri 'none'/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
    const nonce = /script-src 'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)[1];
    assert.equal((html.match(/<script/g) || []).length, 1);
    assert.ok(html.includes(`<script nonce="${nonce}">`));
    assert.match(html, /<meta name="robots" content="noindex,nofollow">/);
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">/);
    nonces.add(nonce);
  }
  assert.equal(nonces.size, 3);
  assert.ok(logs.includes('lab-mcp GET beweeg 200'));
});

test('/lab/beweeg: HEAD works, other methods 405, near-miss paths 404', async () => {
  const head = await fetch(base + '/lab/beweeg', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const post = await fetch(base + '/lab/beweeg', { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
  for (const p of ['/lab/beweeg/x', '/lab/beweegt', '/lab/__proto__']) assert.equal((await fetch(base + p)).status, 404, p);
});

test('/lab/beweeg HTML: start button, sensor, low-pass, rAF, fetch every 30 s, textContent only', async () => {
  const html = await (await fetch(base + '/lab/beweeg')).text();
  assert.match(html, /<button id="start" type="button" hidden>Start<\/button>/);
  for (const s of [
    'requestPermission',
    'deviceorientation',
    'gamma',
    'g*5',
    '0.8*filtered+0.2*goal',
    'requestAnimationFrame',
    "fetch('/lab/text',{cache:'no-store',credentials:'omit'})",
    'setInterval(load,30000)',
    'translate3d(',
    "lock('portrait')",
    'prefers-reduced-motion: reduce',
    '.textContent=',
    'background:#000',
    'overflow:hidden',
    '100dvh',
  ]) assert.ok(html.includes(s), s);
  assert.doesNotMatch(html, /innerHTML|https?:\/\/|<link|@import|src=/);
});

test('/lab/beweeg renders the stored text escaped; empty text gives the calm dash', async () => {
  let html = await (await fetch(base + '/lab/beweeg')).text();
  assert.match(html, /<p id="t" class="empty" aria-label="Geen tekst">—<\/p>/);
  await store.write('<script>alert(1)</script> & co');
  html = await (await fetch(base + '/lab/beweeg')).text();
  assert.ok(html.includes('<p id="t">&lt;script&gt;alert(1)&lt;/script&gt; &amp; co</p>'));
  assert.equal((html.match(/<script/g) || []).length, 1);
  await store.write('');
});

test('/lab is unchanged: still the live page with EventSource', async () => {
  const html = await (await fetch(base + '/lab')).text();
  assert.match(html, /new EventSource\('\/lab\/events'\)/);
  assert.doesNotMatch(html, /requestPermission/);
});

// ---- the inline script against a fake DOM ----

function runPage(text, { reduced = false, permission, noSensor = false, viewport = 400, textWidth = 100 } = {}) {
  const html = renderBeweegPage(text, 'bm9uY2U=');
  const src = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1];
  const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const initial = /<p id="t"([^>]*)>([\s\S]*?)<\/p>/.exec(html);
  const classes = new Set(/class="empty"/.test(initial[1]) ? ['empty'] : []);
  let content = unescape(initial[2]);
  const t = {
    style: { transform: '' },
    offsetWidth: textWidth,
    get textContent() { return content; },
    set textContent(v) { content = String(v); },
    set innerHTML(_) { throw new Error('innerHTML must not be used'); },
    classList: { add: (k) => classes.add(k), remove: (k) => classes.delete(k), contains: (k) => classes.has(k) },
    setAttribute() {},
    removeAttribute() {},
  };
  const clicks = [];
  const b = { hidden: true, addEventListener: (type, fn) => type === 'click' && clicks.push(fn), blur() {} };
  const winListeners = {};
  const frames = [];
  const intervals = [];
  const fetches = [];
  let answer = { ok: true, json: async () => ({ text }) };
  const permissionCalls = [];
  const locks = [];
  const DeviceOrientationEvent = noSensor
    ? undefined
    : permission === undefined
      ? function DeviceOrientationEvent() {}
      : Object.assign(function DeviceOrientationEvent() {}, {
          requestPermission: () => {
            permissionCalls.push(1);
            return permission instanceof Error ? Promise.reject(permission) : Promise.resolve(permission);
          },
        });
  const window = {
    DeviceOrientationEvent,
    innerWidth: viewport,
    matchMedia: (q) => ({ matches: reduced && /prefers-reduced-motion: reduce/.test(q) }),
    addEventListener: (type, fn) => { winListeners[type] = fn; },
    screen: { orientation: { lock: (o) => { locks.push(o); return Promise.reject(new Error('not allowed')); } } },
  };
  const document = {
    documentElement: { clientWidth: viewport },
    getElementById: (id) => (id === 't' ? t : id === 'start' ? b : null),
  };
  const fakeFetch = (url, opts) => {
    fetches.push({ url, opts });
    return typeof answer === 'function' ? answer() : Promise.resolve(answer);
  };
  new Function('window', 'document', 'fetch', 'setInterval', 'requestAnimationFrame', src)(
    window, document, fakeFetch, (fn, ms) => intervals.push({ fn, ms }), (fn) => frames.push(fn),
  );
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    t, b, fetches, intervals, permissionCalls, locks, flush,
    text: () => content,
    classes,
    tap: async () => { for (const fn of clicks) fn(); await flush(); },
    tilt: (gamma) => winListeners.deviceorientation && winListeners.deviceorientation({ gamma }),
    hasSensorListener: () => typeof winListeners.deviceorientation === 'function',
    frame: (n = 1) => { for (let i = 0; i < n; i++) { const f = frames.shift(); if (f) f(); } },
    pendingFrames: () => frames.length,
    x: () => Number((/translate3d\((-?[\d.]+)px/.exec(t.style.transform) || [0, 0])[1]),
    setAnswer: (a) => { answer = a; },
  };
}

test('script: fetches /lab/text on load and every 30 s, via textContent; failure keeps the old text', async () => {
  const p = runPage('hallo');
  assert.deepEqual(p.fetches[0], { url: '/lab/text', opts: { cache: 'no-store', credentials: 'omit' } });
  assert.equal(p.intervals.length, 1);
  assert.equal(p.intervals[0].ms, 30000);
  await p.flush();
  assert.equal(p.text(), 'hallo');

  p.setAnswer({ ok: true, json: async () => ({ text: '<b>nieuw</b>' }) });
  p.intervals[0].fn();
  await p.flush();
  assert.equal(p.text(), '<b>nieuw</b>'); // innerHTML on the fake throws, so this went via textContent

  p.setAnswer(() => Promise.reject(new Error('offline')));
  p.intervals[0].fn();
  await p.flush();
  p.setAnswer({ ok: false, json: async () => ({}) });
  p.intervals[0].fn();
  await p.flush();
  assert.equal(p.text(), '<b>nieuw</b>');

  p.setAnswer({ ok: true, json: async () => ({ text: '' }) });
  p.intervals[0].fn();
  await p.flush();
  assert.equal(p.text(), '—');
  assert.ok(p.classes.has('empty'));
});

test('script: Start shows, a tap asks permission; granted -> moves with gamma*5, low-pass, clamped', async () => {
  const p = runPage('hallo', { permission: 'granted', viewport: 400, textWidth: 100 });
  assert.equal(p.b.hidden, false);
  assert.equal(p.pendingFrames(), 0);
  await p.tap();
  assert.equal(p.permissionCalls.length, 1);
  assert.equal(p.b.hidden, true);
  assert.ok(p.hasSensorListener());
  assert.deepEqual(p.locks, ['portrait']); // lock rejected, quietly ignored
  p.tilt(10); // target 50 px
  p.frame();
  assert.equal(p.x(), 10); // 0.8*0 + 0.2*50
  p.frame();
  assert.equal(p.x(), 18); // 0.8*10 + 0.2*50
  p.frame(200);
  assert.ok(Math.abs(p.x() - 50) < 0.01);
  p.tilt(90); // 450 px, clamped to (400-100)/2 = 150
  p.frame(200);
  assert.equal(p.x(), 150);
  p.tilt(-90);
  p.frame(200);
  assert.equal(p.x(), -150);
  p.tilt(null); // no data: target stays
  p.frame(5);
  assert.equal(p.x(), -150);
});

test('script: refused or failing permission -> button gone, static text, no error', async () => {
  for (const permission of ['denied', new Error('boom')]) {
    const p = runPage('hallo', { permission });
    await p.tap();
    assert.equal(p.b.hidden, true);
    assert.equal(p.hasSensorListener(), false);
    assert.equal(p.pendingFrames(), 0);
    assert.equal(p.t.style.transform, '');
  }
});

test('script: no requestPermission but deviceorientation exists -> listens; no sensor at all -> static', async () => {
  const p = runPage('hallo');
  await p.tap();
  assert.equal(p.b.hidden, true);
  assert.ok(p.hasSensorListener());
  const q = runPage('hallo', { noSensor: true });
  await q.tap();
  assert.equal(q.b.hidden, true);
  assert.equal(q.hasSensorListener(), false);
});

test('script: prefers-reduced-motion -> no Start button, no sensor, text shown', async () => {
  const p = runPage('hallo', { reduced: true, permission: 'granted' });
  assert.equal(p.b.hidden, true);
  await p.tap();
  assert.equal(p.permissionCalls.length, 0);
  assert.equal(p.text(), 'hallo');
});

test('script: text wider than the screen does not move', async () => {
  const p = runPage('hallo', { permission: 'granted', viewport: 300, textWidth: 320 });
  await p.tap();
  p.tilt(30);
  p.frame(20);
  assert.equal(p.x(), 0);
});
