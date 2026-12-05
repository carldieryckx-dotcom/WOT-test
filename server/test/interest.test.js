// /interest (DGB-20): POST /api/interest and GET /api/interest/submissions.
// Only made-up test data (voorbeeld.be), never real submissions.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startServer } from './helpers.js';
import { validateInterest, csvCell, toCsv, createRateLimiter, isBot, MAX_INTEREST_BYTES } from '../src/interest.js';
import { DOMAINS } from '../../interest/options.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DOMAIN = 'team.cloudflareaccess.com';
const AUD = 'aud-tag-123';

const valid = (extra = {}) => ({
  domains: [{ id: 'crm-automation', topics: ['hubspot', 'brevo'] }, { id: 'ai-automatisatie', topics: [] }],
  blockers: ['systemen-processen'],
  ambition: 'beide',
  budget: 'onbekend',
  timing: 'h2-2027',
  name: 'Test Persoon',
  company: 'Testbedrijf',
  email: 'test@voorbeeld.be',
  role: 'Marketingmanager',
  message: 'Testbericht',
  consent: true,
  website: '',
  ...extra,
});
const bad = (body, re) => assert.throws(() => validateInterest(body), re);

// ---------- validation ----------

test('validation: a complete submission is cleaned up', () => {
  const out = validateInterest(valid({ email: ' Test@Voorbeeld.BE ', name: '  Test Persoon ' }));
  assert.equal(out.email, 'test@voorbeeld.be');
  assert.equal(out.name, 'Test Persoon');
  assert.deepEqual(out.domains[0], { id: 'crm-automation', topics: ['hubspot', 'brevo'] });
  assert.equal('website' in out, false, 'honeypot wordt niet bewaard');
});

test('validation: minimal submission (only required fields)', () => {
  const out = validateInterest({ domains: ['mensen-groei'], ambition: 'groeien', name: 'A', company: 'B', email: 'a@b.be', consent: true });
  assert.deepEqual(out.domains, [{ id: 'mensen-groei', topics: [] }]);
  assert.deepEqual(out.blockers, []);
  assert.equal(out.budget, null);
  assert.equal(out.timing, null);
  assert.equal(out.role, null);
  assert.equal(out.message, null);
});

test('validation: required fields, allowed values and lengths', () => {
  bad(null, /JSON-object/);
  bad([], /JSON-object/);
  bad(valid({ domains: [] }), /minstens één/);
  bad(valid({ domains: 'crm-automation' }), /minstens één/);
  bad(valid({ domains: ['bestaat-niet'] }), /interessegebied/);
  bad(valid({ domains: ['crm-automation', 'crm-automation'] }), /dubbel/);
  bad(valid({ domains: [{ id: 'crm-automation', topics: ['merkstrategie'] }] }), /subthema/i);
  bad(valid({ domains: [{ id: 'crm-automation', extra: 1 }] }), /interessegebied/);
  bad(valid({ blockers: ['iets-anders'] }), /groeivraag/);
  bad(valid({ blockers: 'systemen-processen' }), /groeivraag/);
  bad(valid({ ambition: undefined }), /Ambitie is verplicht/);
  bad(valid({ ambition: 'alles' }), /ambitie/);
  bad(valid({ budget: '1 miljoen' }), /budget/);
  bad(valid({ timing: 'Q3' }), /timing/);
  bad(valid({ name: '   ' }), /Naam is verplicht/);
  bad(valid({ company: undefined }), /Bedrijf is verplicht/);
  bad(valid({ email: '' }), /E-mail is verplicht/);
  for (const email of ['geen-mail', 'a@b', 'a b@c.be', 'a@b.c', '<a@b.be>', 'a@@b.be']) bad(valid({ email }), /geldig e-mailadres/);
  bad(valid({ name: 'x'.repeat(101) }), /te lang/);
  bad(valid({ company: 'x'.repeat(151) }), /te lang/);
  bad(valid({ role: 'x'.repeat(101) }), /te lang/);
  bad(valid({ message: 'x'.repeat(1001) }), /max 1000/);
  assert.equal(validateInterest(valid({ message: 'x'.repeat(1000) })).message.length, 1000);
  bad(valid({ name: 'a\nb' }), /ongeldige tekens/);
  bad(valid({ name: 'a\u0000b' }), /ongeldige tekens/);
  bad(valid({ name: 42 }), /tekst/);
  bad(valid({ consent: false }), /Toestemming/);
  bad(valid({ consent: 'true' }), /Toestemming/);
  bad(valid({ admin: true }), /Onbekend veld/);
});

test('validation: every option id in options.js is accepted', () => {
  for (const d of DOMAINS) {
    const out = validateInterest(valid({ domains: [{ id: d.id, topics: d.topics.map(([id]) => id) }] }));
    assert.equal(out.domains[0].topics.length, d.topics.length);
  }
});

// ---------- honeypot, rate limit, CSV (units) ----------

test('honeypot: only a filled-in field counts', () => {
  assert.equal(isBot(valid()), false);
  assert.equal(isBot(valid({ website: '   ' })), false);
  assert.equal(isBot(valid({ website: 'https://spam.example' })), true);
  assert.equal(isBot(null), false);
});

test('rate limiter: 5 per user per 10 minutes, 100 globally per hour', () => {
  let t = 0;
  const rl = createRateLimiter({ now: () => t });
  for (let i = 0; i < 5; i++) {
    assert.equal(rl.allowed('a'), true);
    rl.hit('a');
  }
  assert.equal(rl.allowed('a'), false);
  assert.equal(rl.allowed('b'), true, 'andere gebruiker heeft eigen teller');
  t += 10 * 60_000 + 1;
  assert.equal(rl.allowed('a'), true, 'venster schuift door');

  let g = 0;
  const global = createRateLimiter({ now: () => g });
  for (let i = 0; i < 100; i++) {
    const key = `u${i % 25}`;
    assert.equal(global.allowed(key), true);
    global.hit(key);
  }
  assert.equal(global.allowed('nieuw'), false);
  g += 60 * 60_000 + 1;
  assert.equal(global.allowed('nieuw'), true);
});

test('CSV: formula injection is neutralised and cells are quoted', () => {
  for (const s of ['=SUM(A1)', '+31', '-2+3', '@cmd', '\tx', '\rx']) assert.ok(csvCell(s).replace(/^"/, '').startsWith("'"), s);
  assert.equal(csvCell('gewoon'), 'gewoon');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('zei "hoi"'), '"zei ""hoi"""');
  assert.equal(csvCell('regel1\nregel2'), '"regel1\nregel2"');
  assert.equal(csvCell(null), '');
  const csv = toCsv([{ id: 1, createdAt: '2026-12-05T10:00:00.000Z', ...validateInterest(valid({ name: '=HYPERLINK("x")' })) }]);
  assert.ok(csv.startsWith('﻿id,datum,'));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(csv.includes('CRM & marketing automation (HubSpot (Gold Partner), Brevo)'));
});

// ---------- API (dev bypass, direct loopback) ----------

let srv, logs, realError, realLog;
before(async () => {
  srv = await startServer();
  realError = console.error;
  realLog = console.log;
  logs = [];
  console.error = (...a) => logs.push(a.map(String).join(' '));
  console.log = (...a) => logs.push(a.map(String).join(' '));
});
after(async () => {
  console.error = realError;
  console.log = realLog;
  await srv.close();
});
beforeEach(() => {
  srv.store.db.exec('DELETE FROM interest_submissions');
});

const post = (body, headers = {}) =>
  fetch(`${srv.base}/api/interest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

test('API: stores a submission and lists it newest first, without IP or user agent', async () => {
  const one = await post(valid({ name: 'Eerste' }), { 'user-agent': 'TestAgent/1.0' });
  assert.equal(one.status, 201);
  assert.equal(one.headers.get('cache-control'), 'no-store');
  assert.equal(one.headers.get('x-robots-tag'), 'noindex');
  assert.equal((await post(valid({ name: 'Tweede' }))).status, 201);

  const res = await fetch(`${srv.base}/api/interest/submissions`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  const data = await res.json();
  assert.equal(data.count, 2);
  assert.deepEqual(data.submissions.map((s) => s.name), ['Tweede', 'Eerste']);
  assert.deepEqual(data.submissions[0].domains[0], { id: 'crm-automation', topics: ['hubspot', 'brevo'] });
  assert.equal(data.submissions[0].consent, true);

  const cols = srv.store.db.prepare('PRAGMA table_info(interest_submissions)').all().map((c) => c.name);
  assert.deepEqual(cols, ['id', 'created_at', 'domains', 'blockers', 'ambition', 'budget', 'timing', 'name', 'company', 'email', 'role', 'message', 'consent']);
  const raw = JSON.stringify(srv.store.db.prepare('SELECT * FROM interest_submissions').all());
  assert.ok(!raw.includes('TestAgent') && !raw.includes('127.0.0.1'));
});

test('API: invalid input is a 400 with a Dutch message and nothing is stored', async () => {
  const res = await post(valid({ email: 'fout' }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /e-mailadres/);
  assert.equal((await post('{niet json')).status, 400);
  assert.equal(srv.store.listInterest().length, 0);
});

test('API: honeypot filled in -> silent 200, nothing stored', async () => {
  const res = await post(valid({ website: 'http://spam.example' }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(srv.store.listInterest().length, 0);
});

test('API: body larger than 16 KB is refused with 413', async () => {
  const res = await post(valid({ message: 'x'.repeat(MAX_INTEREST_BYTES) }));
  assert.equal(res.status, 413);
  assert.equal(srv.store.listInterest().length, 0);
});

test('API: CSV download', async () => {
  await post(valid({ company: '=cmd|calc' }));
  const res = await fetch(`${srv.base}/api/interest/submissions?format=csv`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/csv/);
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="interest-inzendingen-\d{4}-\d{2}-\d{2}\.csv"$/);
  const text = await res.text();
  assert.ok(text.includes(",'=cmd|calc,"));
  assert.equal(text.trim().split('\r\n').length, 2);
});

test('API: cross-site POST is refused', async () => {
  const res = await post(valid(), { origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  assert.equal(srv.store.listInterest().length, 0);
});

test('API: no personal data in the logs', () => {
  const all = logs.join('\n');
  for (const s of ['test@voorbeeld.be', 'Testbedrijf', 'Eerste', 'Tweede', 'cmd|calc']) assert.ok(!all.includes(s), s);
});

test('API: rate limit -> 429 after 5 submissions', async () => {
  // Separate server: a fresh limiter in memory.
  const s = await startServer();
  try {
    const send = () => fetch(`${s.base}/api/interest`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(valid()) });
    for (let i = 0; i < 5; i++) assert.equal((await send()).status, 201);
    const res = await send();
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '600');
    assert.equal(s.store.listInterest().length, 5);
  } finally {
    await s.close();
  }
});

// ---------- Access login required ----------

test('auth: without a valid Access login both routes are closed', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'k1' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) =>
    String(url) === `https://${DOMAIN}/cdn-cgi/access/certs` ? new Response(JSON.stringify({ keys: [jwk] })) : realFetch(url, opts);
  const s = await startServer({ DEV_BYPASS_AUTH: '', ACCESS_TEAM_DOMAIN: DOMAIN, ACCESS_AUD: AUD });
  try {
    const viaCaddy = { 'x-forwarded-for': '203.0.113.9' };
    const p = await fetch(`${s.base}/api/interest`, { method: 'POST', headers: { ...viaCaddy, 'content-type': 'application/json' }, body: JSON.stringify(valid()) });
    assert.equal(p.status, 401);
    assert.equal((await fetch(`${s.base}/api/interest/submissions`, { headers: viaCaddy })).status, 401);
    assert.equal((await fetch(`${s.base}/api/interest/submissions?format=csv`, { headers: viaCaddy })).status, 401);
    // Dev bypass does not work through Caddy either.
    const s2 = await startServer({ ACCESS_TEAM_DOMAIN: DOMAIN, ACCESS_AUD: AUD });
    try {
      assert.equal((await fetch(`${s2.base}/api/interest/submissions`, { headers: viaCaddy })).status, 401);
    } finally {
      await s2.close();
    }
    // With a valid token: 200.
    const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
    const body = b64({ iss: `https://${DOMAIN}`, aud: [AUD], email: 'jij@voorbeeld.be', exp: Math.floor(Date.now() / 1000) + 600 });
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(`${head}.${body}`));
    const token = `${head}.${body}.${Buffer.from(sig).toString('base64url')}`;
    assert.equal((await fetch(`${s.base}/api/interest/submissions`, { headers: { ...viaCaddy, 'cf-access-jwt-assertion': token } })).status, 200);
    assert.equal(s.store.listInterest().length, 0);
  } finally {
    await s.close();
    globalThis.fetch = realFetch;
  }
});

// ---------- repo hygiene ----------

test('repo: no submissions or databases in git, data is ignored', () => {
  let files;
  try {
    files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
  } catch {
    files = null; // no git available (e.g. a tarball): fall back to the working tree
  }
  const list = files ?? readdirSync(path.join(ROOT, 'interest'), { recursive: true }).map((f) => `interest/${f}`);
  for (const f of list) {
    assert.ok(!/\.sqlite(-wal|-shm)?$/.test(f), `database in git: ${f}`);
    assert.ok(!/interest-(inzendingen|submissions).*\.(csv|json)$/.test(f), `inzendingen in git: ${f}`);
  }
  const interestFiles = list.filter((f) => f.startsWith('interest/'));
  assert.ok(interestFiles.every((f) => /\.(html|css|js|svg|woff2|txt)$/.test(f)), 'alleen statische bestanden in interest/');
  const ignore = readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  for (const p of ['*.sqlite', 'server/data/', 'interest-inzendingen*.csv']) assert.ok(ignore.includes(p), p);
});

test('pages: noindex, test label, no external requests, no innerHTML, not linked from home', () => {
  const page = readFileSync(path.join(ROOT, 'interest/index.html'), 'utf8');
  const admin = readFileSync(path.join(ROOT, 'interest/inzendingen/index.html'), 'utf8');
  for (const html of [page, admin]) {
    assert.match(html, /<meta name="robots" content="noindex, nofollow, noarchive"/);
    assert.ok(!/(src|href)="(https?:)?\/\//.test(html), 'geen externe bronnen');
  }
  assert.ok(page.includes('TESTVERSIE – niet openbaar'));
  assert.ok(page.includes('Waar wil jij in 2027 groeien?'));
  for (const d of DOMAINS) assert.ok(page.includes(`id="domein-${d.id}"`), d.id);
  for (const f of ['interest/app.js', 'interest/inzendingen/admin.js', 'interest/options.js', 'interest/style.css']) {
    const src = readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(src), `${f}: geen HTML-injectie`);
    assert.ok(!/https?:\/\//.test(src), `${f}: geen externe URL's`);
  }
  assert.match(readFileSync(path.join(ROOT, 'interest/app.js'), 'utf8'), /fetch\('\/api\/interest', \{\s*method: 'POST',\s*credentials: 'same-origin'/);
  assert.ok(!readFileSync(path.join(ROOT, 'index.html'), 'utf8').includes('/interest'), 'homepage linkt niet naar /interest');
  const caddy = readFileSync(path.join(ROOT, 'server/deploy/Caddyfile.example'), 'utf8');
  assert.match(caddy, /handle \/interest\* \{\s*forward_auth 127\.0\.0\.1:8788 \{\s*uri \/api\/auth-check\s*\}\s*header Cache-Control "private, no-store"\s*header X-Robots-Tag "noindex"/);
});
