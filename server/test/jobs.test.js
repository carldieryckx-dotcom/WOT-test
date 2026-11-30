// GET /api/jobs – only with a valid Cloudflare Access login, file re-read on every request.
// Uses test/fixtures/jobs-sample.json (TESTDATA).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, TOKEN } from './helpers.js';
import { validateJob } from '../src/jobs/feed.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/jobs-sample.json', import.meta.url));
const DOMAIN = 'team.cloudflareaccess.com';
const AUD = 'aud-tag-123';
let srv, keys, realFetch, dir, file, logs, realError;

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
async function jwt(payload, key = keys.privateKey) {
  const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
  const body = b64(payload);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${Buffer.from(sig).toString('base64url')}`;
}
const claims = (extra = {}) => ({ iss: `https://${DOMAIN}`, aud: [AUD], email: 'jij@voorbeeld.be', exp: Math.floor(Date.now() / 1000) + 600, ...extra });

before(async () => {
  const gen = () => crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  keys = await gen();
  keys.other = await gen();
  const jwk = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'k1' };
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) =>
    String(url) === `https://${DOMAIN}/cdn-cgi/access/certs` ? new Response(JSON.stringify({ keys: [jwk] })) : realFetch(url, opts);
  dir = await mkdtemp(path.join(tmpdir(), 'jobs-test-'));
  file = path.join(dir, 'jobs.json');
  await writeFile(file, await readFile(FIXTURE));
  srv = await startServer({ DEV_BYPASS_AUTH: '', ACCESS_TEAM_DOMAIN: DOMAIN, ACCESS_AUD: AUD, JOBS_FILE: file });
  realError = console.error;
  logs = [];
  console.error = (...a) => logs.push(a.map(String).join(' '));
});
after(async () => {
  console.error = realError;
  await srv.close();
  globalThis.fetch = realFetch;
  await rm(dir, { recursive: true, force: true });
});

const viaCaddy = { 'x-forwarded-for': '203.0.113.9' };
async function get(headers = {}) {
  const res = await fetch(`${srv.base}/api/jobs`, { headers: { ...viaCaddy, ...headers } });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
const login = async (extra) => ({ 'cf-access-jwt-assertion': await jwt(claims(extra)) });

test('fixture is small, marked as test data and matches the schema', async () => {
  const data = JSON.parse(await readFile(FIXTURE, 'utf8'));
  assert.equal(data._fixture, 'TESTDATA');
  assert.ok(data.jobs.length <= 20, 'alleen een kleine fixture in de repo');
  for (const j of data.jobs) assert.deepEqual(validateJob(j), [], j.id);
  assert.equal(data.counts.total, data.jobs.length);
  for (const c of data.categories) assert.equal(data.counts[c], data.jobs.filter((j) => j.category === c).length, c);
});

test('refused without (valid) login', async () => {
  const none = await get();
  assert.equal(none.status, 401);
  assert.doesNotMatch(none.text, /TESTDATA|Bright Plus/);
  assert.equal(none.headers.get('x-robots-tag'), 'noindex');
  assert.equal((await get(await login({ email: 'iemand@anders.be' }))).status, 403);
  assert.equal((await get(await login({ exp: 1 }))).status, 401);
  assert.equal((await get({ 'cf-access-jwt-assertion': await jwt(claims(), keys.other.privateKey) })).status, 401);
});

test('DRX bearer token is not accepted, not even from localhost', async () => {
  const res = await fetch(`${srv.base}/api/jobs`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(res.status, 403);
  assert.doesNotMatch(await res.text(), /TESTDATA/);
});

test('with login: file byte for byte and private headers', async () => {
  const r = await get(await login());
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /application\/json/);
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex');
  assert.equal(r.text, await readFile(FIXTURE, 'utf8'));
});

test('file is re-read on every request (no cache)', async () => {
  const h = await login();
  const data = JSON.parse(await readFile(FIXTURE, 'utf8'));
  data.jobs = data.jobs.slice(0, 1);
  await writeFile(file, JSON.stringify(data));
  const r = await get(h);
  assert.equal(JSON.parse(r.text).jobs.length, 1);
  await writeFile(file, await readFile(FIXTURE));
  assert.equal(JSON.parse((await get(h)).text).jobs.length, 8);
});

test('missing, invalid and unreadable file', async () => {
  const h = await login();
  await rm(file);
  let r = await get(h);
  assert.equal(r.status, 404);
  assert.equal(r.headers.get('cache-control'), 'private, no-store');

  await writeFile(file, '{"jobs": [ geheim');
  r = await get(h);
  assert.equal(r.status, 502);
  assert.doesNotMatch(r.text, /geheim/);
  assert.ok(logs.every((l) => !l.includes('geheim')), 'inhoud komt nooit in het log');

  await writeFile(file, '{"geen": "jobs"}');
  assert.equal((await get(h)).status, 502);

  if (process.getuid?.() !== 0) {
    await writeFile(file, await readFile(FIXTURE));
    await chmod(file, 0o000);
    r = await get(h);
    assert.equal(r.status, 500);
    await chmod(file, 0o600);
  }
  await writeFile(file, await readFile(FIXTURE));
  assert.equal((await get(h)).status, 200);
});
