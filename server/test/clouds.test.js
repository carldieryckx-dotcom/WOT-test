import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { serve } from '@hono/node-server';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { leadingZeroBits, cleanText } from '../src/clouds.js';

let clock = Date.parse('2026-11-30T12:00:00Z');
let store, server, base;

before(async () => {
  store = openDb(':memory:');
  const app = createApp({
    store,
    now: () => clock,
    env: { DEV_BYPASS_AUTH: '1', ALLOWED_EMAIL: 'jij@voorbeeld.be', CLOUD_DIFFICULTY: '8', CLOUD_BLOCKLIST: 'verbodenwoord' },
  });
  server = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(() => { store.close(); r(); })));
beforeEach(() => { store.db.exec('DELETE FROM clouds; DELETE FROM cloud_nonces;'); clock += 48 * 3600_000; });

const call = async (path, opts = {}) => {
  const res = await fetch(base + path, opts);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const solve = (token, difficulty) => {
  for (let i = 0; ; i++) {
    if (leadingZeroBits(createHash('sha256').update(`${token}:${i}`).digest()) >= difficulty) return String(i);
  }
};
/** Gets a challenge, waits the minimum fill time on the fake clock, solves it and posts. */
async function post(fields, { ip = '203.0.113.7', wait = 4000, headers = {}, counter } = {}) {
  const ch = (await call('/public-api/clouds/challenge')).body;
  clock += wait;
  const body = { name: 'Carl', message: 'Hallo vanuit de wolken', website: '', token: ch.token, counter: counter ?? solve(ch.token, ch.difficulty), ...fields };
  return call('/public-api/clouds', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip, ...headers },
    body: JSON.stringify(body),
  });
}

test('post a message, list it, it disappears after 24 h', async () => {
  const r = await post({ name: '  Carl ', message: 'Hallo\nvanuit   de wolken' });
  assert.equal(r.status, 201);
  assert.equal(r.body.cloud.name, 'Carl');
  assert.equal(r.body.cloud.message, 'Hallo vanuit de wolken');
  const list = await call('/public-api/clouds');
  assert.equal(list.status, 200);
  assert.equal(list.body.clouds.length, 1);
  assert.equal(list.body.ttlMs, 24 * 3600_000);
  assert.equal(list.body.clouds[0].visitor, undefined, 'visitor hash is never exposed');
  clock += 24 * 3600_000 + 1;
  assert.equal((await call('/public-api/clouds')).body.clouds.length, 0);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM clouds').get().n, 0, 'old rows are deleted');
});

test('public routes need no login, /api still does', async () => {
  // DEV_BYPASS_AUTH only works for a direct local connection; through a proxy (x-forwarded-for) /api must refuse.
  const api = await call('/api/me', { headers: { 'x-forwarded-for': '198.51.100.1' } });
  assert.ok([401, 503].includes(api.status), `expected refusal, got ${api.status}`);
  const pub = await call('/public-api/clouds', { headers: { 'x-forwarded-for': '198.51.100.1' } });
  assert.equal(pub.status, 200);
});

test('bot protection: proof of work, minimum time, single use, honeypot, forged token', async () => {
  assert.equal((await post({}, { counter: 'abc' })).status, 400);
  // A counter that does not meet the difficulty (try until one fails).
  const ch = (await call('/public-api/clouds/challenge')).body;
  clock += 4000;
  let bad = 0;
  while (leadingZeroBits(createHash('sha256').update(`${ch.token}:${bad}`).digest()) >= ch.difficulty) bad++;
  const pow = await call('/public-api/clouds', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a', message: 'b', token: ch.token, counter: String(bad) }) });
  assert.equal(pow.status, 400);

  assert.equal((await post({}, { wait: 500 })).status, 429, 'too fast');
  assert.equal((await post({}, { wait: 31 * 60_000 })).status, 400, 'token expired');

  const forged = (await call('/public-api/clouds/challenge')).body.token.replace(/\.\d+\.8\./, `.${clock - 10_000}.0.`);
  assert.equal((await post({ token: forged }, { counter: '0' })).status, 400, 'difficulty cannot be lowered');

  // Replay of the same token + counter.
  const ch2 = (await call('/public-api/clouds/challenge')).body;
  clock += 4000;
  const body = JSON.stringify({ name: 'Carl', message: 'Eenmalig', token: ch2.token, counter: solve(ch2.token, ch2.difficulty) });
  const opts = { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9' }, body };
  assert.equal((await call('/public-api/clouds', opts)).status, 201);
  assert.equal((await call('/public-api/clouds', opts)).status, 409);

  // Honeypot: looks fine to the bot, nothing stored.
  const before = (await call('/public-api/clouds')).body.clouds.length;
  assert.equal((await post({ website: 'http://spam.example' }, { ip: '203.0.113.50' })).status, 201);
  assert.equal((await call('/public-api/clouds')).body.clouds.length, before);
});

test('content rules: length, links, blocklist, duplicates, cross-site', async () => {
  assert.equal((await post({ message: 'x'.repeat(181) }, { ip: '10.0.0.1' })).status, 400);
  assert.equal((await post({ message: '😀🎉'.repeat(90) }, { ip: '10.0.0.2' })).status, 201, '180 emoji = 180 characters');
  assert.equal((await post({ message: 'zzzzzzzzzzzzzzzz' }, { ip: '10.0.0.12' })).status, 400, 'long run of one character');
  assert.equal((await post({ name: 'n'.repeat(31) }, { ip: '10.0.0.3' })).status, 400);
  assert.equal((await post({ name: '' }, { ip: '10.0.0.4' })).status, 400);
  assert.equal((await post({ message: 'Kijk op www.spam.be' }, { ip: '10.0.0.5' })).status, 400);
  assert.equal((await post({ message: 'Ga naar http://x.y' }, { ip: '10.0.0.6' })).status, 400);
  assert.equal((await post({ message: 'koop-nu.com' }, { ip: '10.0.0.7' })).status, 400);
  assert.equal((await post({ message: 'Dit bevat een VerbodenWoord' }, { ip: '10.0.0.8' })).status, 400);
  assert.equal((await post({ message: 'Uniek bericht' }, { ip: '10.0.0.9' })).status, 201);
  assert.equal((await post({ message: 'uniek BERICHT' }, { ip: '10.0.0.10' })).status, 409);
  assert.equal((await post({ message: 'Van elders' }, { ip: '10.0.0.11', headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal(cleanText('a​b\u0007c', 10, 'x'), 'a b c');
});

test('rate limits per visitor', async () => {
  assert.equal((await post({ message: 'een' })).status, 201);
  assert.equal((await post({ message: 'twee' })).status, 429, 'cool-down of 2 minutes');
  for (const m of ['twee', 'drie', 'vier', 'vijf']) {
    clock += 3 * 60_000;
    assert.equal((await post({ message: m })).status, 201);
  }
  clock += 3 * 60_000;
  assert.equal((await post({ message: 'zes' })).status, 429, 'max 5 per day');
  assert.equal((await post({ message: 'zes' }, { ip: '198.51.100.20' })).status, 201, 'another visitor can still post');
});

test('moderation: DELETE /api/clouds/:id behind Access', async () => {
  const r = await post({ message: 'Weg ermee' });
  const id = r.body.cloud.id;
  const refused = await call(`/api/clouds/${id}`, { method: 'DELETE', headers: { 'x-forwarded-for': '1.2.3.4' } });
  assert.ok([401, 503].includes(refused.status), `expected refusal, got ${refused.status}`);
  assert.equal((await call(`/api/clouds/${id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await call('/public-api/clouds')).body.clouds.length, 0);
});

test('large or chunked bodies are refused before they are buffered', async () => {
  // Chunked upload without Content-Length, ~5 MB.
  const chunk = new TextEncoder().encode('x'.repeat(64 * 1024));
  let sent = 0;
  const stream = new ReadableStream({
    pull(ctrl) {
      if (sent >= 80) return ctrl.close();
      sent++;
      ctrl.enqueue(chunk);
    },
  });
  const res = await fetch(base + '/public-api/clouds', { method: 'POST', headers: { 'content-type': 'application/json' }, body: stream, duplex: 'half' });
  assert.equal(res.status, 413);
  assert.ok(sent < 80, `stopped reading early (read ${sent} of 80 chunks)`);
  const big = await call('/public-api/clouds', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a', message: 'x'.repeat(5000) }) });
  assert.equal(big.status, 413);
});

test('an invalid Origin header is refused with 403, not a server error', async () => {
  const opts = { method: 'POST', headers: { 'content-type': 'application/json', origin: 'nonsense' }, body: '{}' };
  assert.equal((await call('/public-api/clouds', opts)).status, 403);
  assert.equal((await call('/api/settings', { ...opts, method: 'PUT' })).status, 403);
  assert.equal((await call('/api/settings', { ...opts, method: 'PUT', headers: { ...opts.headers, origin: 'https://evil.example' } })).status, 403);
});
