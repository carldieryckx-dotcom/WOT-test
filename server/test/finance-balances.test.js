// Manual balances: POST /api/finance/balances, the merge in GET /api/finance and the
// networth helpers of the page. Only fictitious data (fixtures/finance-sample.json, VERZONNEN TESTDATA).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, TOKEN } from './helpers.js';
import { mergeManualBalances, validateBalances, manualAccountIds } from '../src/finance.js';
import { networthParts, manualAccounts, partLabel } from '../../finance/networth.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/finance-sample.json', import.meta.url));
const DOMAIN = 'team.cloudflareaccess.com';
const AUD = 'aud-tag-123';
const OLD = '2000-01-01T00:00:00Z'; // file older than any SQLite row
const FUTURE = '2999-01-01T00:00:00Z'; // file newer than any SQLite row
let srv, keys, realFetch, dir, file, logs, realError, fixture;

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
async function jwt(payload) {
  const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
  const body = b64(payload);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${Buffer.from(sig).toString('base64url')}`;
}
const claims = (extra = {}) => ({ iss: `https://${DOMAIN}`, aud: [AUD], email: 'jij@voorbeeld.be', exp: Math.floor(Date.now() / 1000) + 600, ...extra });
const viaCaddy = { 'x-forwarded-for': '203.0.113.9' };
const login = async () => ({ ...viaCaddy, 'cf-access-jwt-assertion': await jwt(claims()) });

before(async () => {
  keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'k1' };
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) =>
    String(url) === `https://${DOMAIN}/cdn-cgi/access/certs` ? new Response(JSON.stringify({ keys: [jwk] })) : realFetch(url, opts);
  fixture = JSON.parse(await readFile(FIXTURE, 'utf8'));
  dir = await mkdtemp(path.join(tmpdir(), 'finance-bal-test-'));
  file = path.join(dir, 'site-finance.json');
  srv = await startServer({ DEV_BYPASS_AUTH: '', ACCESS_TEAM_DOMAIN: DOMAIN, ACCESS_AUD: AUD, FINANCE_FILE: file });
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
beforeEach(async () => {
  srv.store.db.exec('DELETE FROM manual_balances');
  await writeFile(file, JSON.stringify(fixture));
});

const setUpdated = (updated) => writeFile(file, JSON.stringify({ ...fixture, updated }));
async function post(body, headers) {
  const res = await fetch(`${srv.base}/api/finance/balances`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(headers ?? (await login())) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
async function getFinance() {
  const res = await fetch(`${srv.base}/api/finance`, { headers: await login() });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
const month = (data, m) => data.networth.find((p) => p.month === m);
const restOutsideParts = (p) => Math.round((p.total - Object.values(p.parts).reduce((s, v) => s + v, 0)) * 100) / 100;

/* ---------------- POST: auth, headers, validation, upsert ---------------- */

test('POST: 401 without login, 403 with the DRX token (also from localhost)', async () => {
  assert.equal((await post({ account_id: 'bolero', date: '2026-11-15', amount: 1 }, viaCaddy)).status, 401);
  const drx = await post({ account_id: 'bolero', date: '2026-11-15', amount: 1 }, { authorization: `Bearer ${TOKEN}` });
  assert.equal(drx.status, 403);
  assert.equal(srv.store.listBalances().length, 0);
});

test('POST: upsert on (account_id, date) with private headers', async () => {
  const first = await post({ account_id: 'bolero', date: '2026-11-15', amount: 4321.5 });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'private, no-store');
  assert.equal(first.headers.get('x-robots-tag'), 'noindex');
  const saved = JSON.parse(first.text).saved;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].account_id, 'bolero');
  assert.match(saved[0].updated_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.doesNotMatch(first.text, /4321/, 'amount is not echoed');

  assert.equal((await post({ account_id: 'bolero', date: '2026-11-15', amount: 5000 })).status, 200);
  const rows = srv.store.listBalances();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, 5000);
  assert.ok(rows[0].updated_at >= saved[0].updated_at);

  // An array is accepted too.
  const arr = await post([{ account_id: 'bolero', date: '2026-10-31', amount: 4900 }, { account_id: 'aandelen', date: '2026-10-31', amount: 1250 }]);
  assert.equal(arr.status, 200);
  assert.equal(srv.store.listBalances().length, 3);
});

test('POST: 400 for missing or invalid fields, without echoing or logging amounts', async () => {
  logs.length = 0;
  const bad = [
    {},
    { date: '2026-11-15', amount: 98765.43 },
    { account_id: '  ', date: '2026-11-15', amount: 98765.43 },
    { account_id: 'onbekend', date: '2026-11-15', amount: 98765.43 },
    { account_id: 'gekoppeld', date: '2026-11-15', amount: 98765.43 },
    { account_id: 'testbank-zicht', date: '2026-11-15', amount: 98765.43 },
    { account_id: 'bolero', amount: 98765.43 },
    { account_id: 'bolero', date: '2026-02-30', amount: 98765.43 },
    { account_id: 'bolero', date: '15/11/2026', amount: 98765.43 },
    { account_id: 'bolero', date: '2026-11-15' },
    { account_id: 'bolero', date: '2026-11-15', amount: '98765.43' },
    { account_id: 'bolero', date: '2026-11-15', amount: null },
    [],
    [{ account_id: 'bolero', date: '2026-11-15', amount: 1 }, { account_id: 'bolero', date: 'x', amount: 98765.43 }],
  ];
  for (const body of bad) {
    const r = await post(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.headers.get('cache-control'), 'private, no-store');
    assert.doesNotMatch(r.text, /98765/);
  }
  const notJson = await post('{"account_id":"bolero","amount":98765.43');
  assert.equal(notJson.status, 400);
  assert.equal(srv.store.listBalances().length, 0, 'nothing stored, also not from a half-valid array');
  assert.doesNotMatch(logs.join('\n'), /98765|Testbank|Testbroker/);
});

test('POST: only accounts[] with source "manual"; gekoppeld and bank ids give 400 naming only the field', async () => {
  logs.length = 0;
  for (const id of ['belfius-spaar', 'aandelen', 'bolero']) {
    assert.equal((await post({ account_id: id, date: '2026-11-15', amount: 3000 })).status, 200, id);
  }
  for (const id of ['gekoppeld', 'testbank-zicht', 'testbank-krediet']) {
    const r = await post({ account_id: id, date: '2026-11-15', amount: 98765.43 });
    assert.equal(r.status, 400, id);
    assert.match(r.text, /account_id/);
    assert.doesNotMatch(r.text, /98765|gekoppeld|testbank/);
  }
  assert.deepEqual(srv.store.listBalances().map((b) => b.account_id).sort(), ['aandelen', 'belfius-spaar', 'bolero']);
  assert.doesNotMatch(logs.join('\n'), /98765/);
});

test('POST: without manual accounts[] (missing list or no source) every id gives 400', async () => {
  const { accounts, ...noAccounts } = fixture;
  await writeFile(file, JSON.stringify(noAccounts));
  for (const id of ['bolero', 'gekoppeld']) assert.equal((await post({ account_id: id, date: '2026-11-15', amount: 1 })).status, 400, id);
  const noSource = accounts.map(({ source, ...a }) => a);
  await writeFile(file, JSON.stringify({ ...fixture, accounts: noSource }));
  assert.equal((await post({ account_id: 'bolero', date: '2026-11-15', amount: 1 })).status, 400);
  assert.equal(srv.store.listBalances().length, 0);
});

test('POST: missing file gives 404 and stores nothing', async () => {
  await rm(file);
  assert.equal((await post({ account_id: 'bolero', date: '2026-11-15', amount: 1 })).status, 404);
  assert.equal(srv.store.listBalances().length, 0);
});

/* ---------------- GET: merge ---------------- */

test('GET without SQLite rows: file unchanged, byte for byte', async () => {
  const text = await readFile(file, 'utf8');
  const r = await getFinance();
  assert.equal(r.status, 200);
  assert.equal(r.text, text);
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
});

test('GET: newer SQLite value replaces a part; total keeps the rest outside parts', async () => {
  await setUpdated(OLD);
  const before = month(fixture, '2026-11');
  assert.equal((await post({ account_id: 'belfius-spaar', date: '2026-11-20', amount: 9999.99 })).status, 200);
  const r = await getFinance();
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex');
  const data = JSON.parse(r.text);
  const nov = month(data, '2026-11');
  assert.equal(nov.parts['belfius-spaar'], 9999.99);
  assert.equal(nov.parts.aandelen, before.parts.aandelen);
  assert.equal(nov.total, Math.round((before.total - before.parts['belfius-spaar'] + 9999.99) * 100) / 100);
  assert.equal(restOutsideParts(nov), restOutsideParts(before));
  // Other months and the rest of the file are untouched; accounts[] passes through.
  assert.deepEqual(month(data, '2026-10'), month(fixture, '2026-10'));
  assert.deepEqual(data.accounts, fixture.accounts);
  assert.deepEqual(data.months, fixture.months);
  // The file on disk is not changed.
  assert.equal(JSON.parse(await readFile(file, 'utf8')).networth[5].parts['belfius-spaar'], before.parts['belfius-spaar']);
});

test('GET: older SQLite value does not beat a newer file', async () => {
  assert.equal((await post({ account_id: 'belfius-spaar', date: '2026-11-20', amount: 1 })).status, 200);
  await setUpdated(FUTURE);
  const nov = month(JSON.parse((await getFinance()).text), '2026-11');
  assert.deepEqual(nov, month(fixture, '2026-11'));
});

test('GET: a new key is added to parts (also when the file is newer: no value to beat)', async () => {
  // November in the file without a `bolero` part (its value is then in the rest outside parts).
  const networth = fixture.networth.map((p) => {
    if (p.month !== '2026-11') return p;
    const { bolero, ...parts } = p.parts;
    return { ...p, parts };
  });
  await writeFile(file, JSON.stringify({ ...fixture, updated: FUTURE, networth }));
  assert.equal((await post({ account_id: 'bolero', date: '2026-11-03', amount: 2500 })).status, 200);
  const before = month({ networth }, '2026-11');
  const nov = month(JSON.parse((await getFinance()).text), '2026-11');
  assert.equal(nov.parts.bolero, 2500);
  assert.equal(nov.total, Math.round((before.total + 2500) * 100) / 100);
  assert.equal(restOutsideParts(nov), restOutsideParts(before));
});

test('GET: a month without a networth item carries gekoppeld and the other parts forward, estimated: true', async () => {
  await setUpdated(OLD);
  assert.equal((await post([{ account_id: 'bolero', date: '2026-12-02', amount: 2600 }, { account_id: 'aandelen', date: '2026-12-02', amount: 1400 }])).status, 200);
  const data = JSON.parse((await getFinance()).text);
  const nov = month(fixture, '2026-11');
  const dec = data.networth.at(-1);
  assert.deepEqual(dec, {
    month: '2026-12',
    total: Math.round((nov.total - nov.parts.aandelen - nov.parts.bolero + 1400 + 2600) * 100) / 100,
    estimated: true,
    parts: { 'belfius-spaar': nov.parts['belfius-spaar'], aandelen: 1400, bolero: 2600, gekoppeld: nov.parts.gekoppeld },
  });
  assert.equal(restOutsideParts(dec), restOutsideParts(nov), 'parts still add up to total');
  assert.deepEqual(data.networth.map((p) => p.month), [...fixture.networth.map((p) => p.month), '2026-12']);
  assert.deepEqual(month(data, '2026-11'), nov, 'the previous month itself is untouched');
});

test('GET: within a month the latest date counts', async () => {
  await setUpdated(OLD);
  await post({ account_id: 'bolero', date: '2026-11-25', amount: 300 });
  await post({ account_id: 'bolero', date: '2026-11-05', amount: 100 }); // written later, but earlier date
  assert.equal(month(JSON.parse((await getFinance()).text), '2026-11').parts.bolero, 300);
});

/* ---------------- Pure helpers ---------------- */

test('mergeManualBalances: rule set without the server', () => {
  const data = { updated: '2026-11-21T05:30:00Z', networth: [{ month: '2026-11', total: 1000, estimated: false, parts: { a: 100, b: 200 } }] };
  const rows = [
    { account_id: 'a', date: '2026-11-30', amount: 150, updated_at: '2026-11-22T00:00:00.000Z' }, // newer → wins
    { account_id: 'b', date: '2026-11-30', amount: 999, updated_at: '2026-11-20T00:00:00.000Z' }, // older → loses
  ];
  const out = mergeManualBalances(data, rows);
  assert.deepEqual(out.networth[0], { month: '2026-11', total: 1050, estimated: false, parts: { a: 150, b: 200 } });
  assert.equal(data.networth[0].parts.a, 100, 'input not mutated');
  assert.equal(mergeManualBalances(data, []), data);
  // No `updated` in the file: the SQLite row counts as newer.
  assert.equal(mergeManualBalances({ networth: data.networth }, [rows[1]]).networth[0].parts.b, 999);
  // No networth[] at all: nothing to carry forward, starts from 0.
  assert.deepEqual(mergeManualBalances({ months: [] }, rows).networth.map((p) => [p.total, p.estimated]), [[1149, true]]);
  // Two new months in a row: January carries December's merged values forward.
  const chain = mergeManualBalances(data, [
    { account_id: 'a', date: '2027-01-05', amount: 10, updated_at: '2026-11-22T00:00:00.000Z' },
    { account_id: 'b', date: '2026-12-05', amount: 20, updated_at: '2026-11-22T00:00:00.000Z' },
  ]);
  assert.deepEqual(chain.networth.map((p) => [p.month, p.total, p.estimated, p.parts]), [
    ['2026-11', 1000, false, { a: 100, b: 200 }],
    ['2026-12', 820, true, { a: 100, b: 20 }],
    ['2027-01', 730, true, { a: 10, b: 20 }],
  ]);
});

test('validateBalances / manualAccountIds: only source "manual"', () => {
  const known = manualAccountIds(fixture);
  assert.deepEqual([...known].sort(), ['aandelen', 'belfius-spaar', 'bolero']);
  for (const id of ['gekoppeld', 'testbank-zicht', 'testbank-krediet']) {
    assert.equal(known.has(id), false, id);
    assert.throws(() => validateBalances({ account_id: id, date: '2026-11-15', amount: 1 }, known), /account_id/);
  }
  assert.deepEqual(validateBalances({ account_id: ' bolero ', date: '2026-11-15', amount: 12.345 }, known), [{ account_id: 'bolero', date: '2026-11-15', amount: 12.35 }]);
  assert.throws(() => validateBalances({ account_id: 'bolero', date: '2026-11-15', amount: Infinity }, known), /amount/);
  assert.equal(manualAccountIds(null).size, 0);
  assert.equal(manualAccountIds({ networth: fixture.networth }).size, 0, 'parts keys are never accepted');
  assert.equal(manualAccountIds({ accounts: [{ id: 'x' }, { id: 'y', source: 'bank' }, { id: '', source: 'manual' }] }).size, 0);
});

test('networth helpers: arbitrary part keys, labels from accounts[]', () => {
  const nw = [
    { month: '2026-10', total: 10, parts: { 'Rekening X': 1, zz_9: 2 } },
    { month: '2026-11', total: 10, parts: { zz_9: 3, nieuw: 4, leeg: null } },
  ];
  const accounts = [{ id: 'nieuw', name: 'Nieuwe rekening', type: 'spaar', institution: 'Testbank Z' }, { id: 'zonder-data', name: 'Niets' }, null, { name: 'geen id' }];
  const parts = networthParts(nw, accounts);
  assert.deepEqual(parts.map((p) => p.key), ['nieuw', 'Rekening X', 'zz_9']);
  assert.deepEqual(parts.map((p) => p.label), ['Nieuwe rekening', 'Rekening X', 'zz_9']);
  assert.equal(parts[0].detail, 'spaar · Testbank Z');
  assert.equal(new Set(parts.map((p) => p.color)).size, 3);
  // Without accounts[]: the key is the label (old keys keep their readable label).
  assert.deepEqual(networthParts(nw).map((p) => p.label), ['Rekening X', 'zz_9', 'nieuw']);
  assert.equal(partLabel('spaar'), 'Spaarrekening');
  // Missing parts or networth: nothing breaks.
  assert.deepEqual(networthParts([{ month: '2026-11', total: 1 }], undefined), []);
  assert.deepEqual(networthParts(undefined, undefined), []);
  assert.equal(partLabel('gekoppeld'), 'Gekoppelde rekeningen');
  assert.equal(partLabel('gekoppeld', fixture.accounts), 'Gekoppelde rekeningen');
});

test('manualAccounts: only accounts[] with source "manual", never bank ids or gekoppeld', () => {
  assert.deepEqual(manualAccounts(fixture), [
    { id: 'belfius-spaar', label: 'Spaarrekening', detail: 'spaarrekening · Testbank A' },
    { id: 'aandelen', label: 'Aandelen', detail: 'beleggingen · Testbank A' },
    { id: 'bolero', label: 'Beleggingsrekening', detail: 'beleggingen · Testbroker B' },
  ]);
  const ids = manualAccounts(fixture).map((a) => a.id);
  for (const id of ['gekoppeld', 'testbank-zicht', 'testbank-krediet']) assert.equal(ids.includes(id), false, id);
  // No accounts[], or none with source "manual": empty list (the page hides the card).
  assert.deepEqual(manualAccounts({ networth: fixture.networth }), []);
  assert.deepEqual(manualAccounts({ accounts: fixture.accounts.filter((a) => a.source === 'bank'), networth: fixture.networth }), []);
  assert.deepEqual(manualAccounts({ accounts: fixture.accounts.map(({ source, ...a }) => a) }), []);
  assert.deepEqual(manualAccounts({}), []);
  assert.deepEqual(manualAccounts(undefined), []);
});
