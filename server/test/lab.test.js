import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLabHandler, loadConfig, RATE_LIMIT } from '../src/lab/app.js';
import { createStore, sanitize, MAX_CHARS } from '../src/lab/store.js';

// Dummy secret, only for tests.
const SECRET = 'test-lab-secret-0123456789abcdef0123456789';
let dir, srv, base, logs;

async function startLab(opts = {}) {
  const server = http.createServer(createLabHandler({ secret: SECRET, store: createStore(dir), log: (l) => logs.push(l), ...opts }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lab-test-'));
  logs = [];
  ({ server: srv, base } = await startLab());
});
after(async () => {
  await new Promise((r) => srv.close(r));
  await fs.rm(dir, { recursive: true, force: true });
});

const post = (p, body, headers = {}) =>
  fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
let nextId = 1;
async function rpc(method, params) {
  const res = await post(`/mcp/${SECRET}`, { jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex');
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  return res.json();
}
const callTool = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
const page = async () => {
  const res = await fetch(base + '/lab');
  return { res, html: await res.text() };
};

test('initialize negotiates the protocol version and announces tools', async () => {
  const known = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(known.jsonrpc, '2.0');
  assert.equal(known.result.protocolVersion, '2025-06-18');
  assert.deepEqual(known.result.capabilities.tools, { listChanged: false });
  assert.equal(known.result.serverInfo.name, 'carldrx-lab');
  const unknown = await rpc('initialize', { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(unknown.result.protocolVersion, '2025-11-25');
});

test('notifications get 202 without body; ping and unknown methods', async () => {
  const res = await post(`/mcp/${SECRET}`, { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(res.status, 202);
  assert.equal(await res.text(), '');
  assert.deepEqual((await rpc('ping')).result, {});
  assert.equal((await rpc('nope/nothing')).error.code, -32601);
  const bad = await post(`/mcp/${SECRET}`, '{not json');
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, -32700);
});

test('tools/list describes set_text and get_text with JSON Schema', async () => {
  const { tools } = (await rpc('tools/list')).result;
  assert.deepEqual(tools.map((t) => t.name).sort(), ['get_text', 'set_text']);
  for (const t of tools) {
    assert.ok(t.description.length > 20);
    assert.equal(t.inputSchema.type, 'object');
  }
  assert.deepEqual(tools.find((t) => t.name === 'set_text').inputSchema.required, ['text']);
});

test('empty state: /lab gives 200 with noindex, no-store and CSP', async () => {
  const { res, html } = await page();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive, nosnippet');
  assert.match(res.headers.get('content-security-policy'), /^default-src 'none'; style-src 'unsafe-inline'/);
  assert.match(html, /<meta name="robots" content="noindex,nofollow">/);
  assert.doesNotMatch(html, /<script|https?:\/\//);
  assert.match((await callTool('get_text', {})).content[0].text, /empty/);
});

test('set_text stores text, get_text returns it, /lab shows it', async () => {
  const r = await callTool('set_text', { text: '  Hallo\r\nwereld\u0007\t!  ' });
  assert.equal(r.isError, undefined);
  assert.match(r.content[0].text, /14 characters/);
  assert.match(r.content[0].text, /https:\/\/carldrx\.io\/lab/);
  assert.equal((await callTool('get_text', {})).content[0].text, 'Hallo\nwereld\t!');
  assert.equal(await fs.readFile(path.join(dir, 'text.txt'), 'utf8'), 'Hallo\nwereld\t!');
  assert.match((await page()).html, /<main>Hallo\nwereld\t!<\/main>/);
  assert.deepEqual((await fs.readdir(dir)).filter((f) => f.endsWith('.tmp')), []);
});

test('HTML and <script> come back escaped on /lab', async () => {
  await callTool('set_text', { text: `<script>alert("x")</script> & <b onclick='y'>vet</b>` });
  const { html } = await page();
  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &lt;b onclick=&#39;y&#39;&gt;vet&lt;/b&gt;'));
  assert.doesNotMatch(html, /<script|<b /);
});

test('too long text is refused and nothing is written', async () => {
  await callTool('set_text', { text: 'blijft staan' });
  const r = await callTool('set_text', { text: '😀'.repeat(MAX_CHARS + 1) });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /too long/);
  assert.equal((await callTool('get_text', {})).content[0].text, 'blijft staan');
  // exactly the maximum (counted in Unicode characters, not bytes) is fine
  assert.equal((await callTool('set_text', { text: '😀'.repeat(MAX_CHARS) })).isError, undefined);
});

test('bad arguments and unknown tools', async () => {
  assert.equal((await callTool('set_text', { text: 42 })).isError, true);
  assert.equal((await callTool('set_text', {})).isError, true);
  assert.equal((await rpc('tools/call', { name: 'rm_rf', arguments: {} })).error.code, -32602);
});

test('empty string clears the page', async () => {
  const r = await callTool('set_text', { text: '' });
  assert.match(r.content[0].text, /cleared/);
  const { res, html } = await page();
  assert.equal(res.status, 200);
  assert.match(html, /class="empty"/);
});

test('wrong, missing or partial secret gives an empty-ish 404 that leaks nothing', async () => {
  const init = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  const paths = ['/mcp', '/mcp/', `/mcp/${SECRET.slice(0, -1)}`, `/mcp/${SECRET}x`, `/mcp/x/${SECRET}`, `/mcp/${'a'.repeat(40)}`];
  const bodies = new Set();
  for (const p of paths) {
    const res = await post(p, init);
    assert.equal(res.status, 404, p);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    bodies.add(await res.text());
  }
  // also for GET / DELETE with a wrong secret
  assert.equal((await fetch(`${base}/mcp/wrong`, { method: 'GET' })).status, 404);
  assert.equal((await fetch(`${base}/mcp/wrong`, { method: 'DELETE' })).status, 404);
  // same body as a random unknown page, so the route is indistinguishable
  bodies.add(await (await fetch(`${base}/whatever`)).text());
  assert.equal(bodies.size, 1);
  const [body] = bodies;
  assert.doesNotMatch(body, /set_text|jsonrpc|secret|mcp/i);
});

test('non-POST with the right secret gives 405; non-JSON gives 415', async () => {
  for (const method of ['GET', 'DELETE', 'PUT']) {
    const res = await fetch(`${base}/mcp/${SECRET}`, { method });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('allow'), 'POST');
    assert.equal(await res.text(), '');
  }
  const res = await post(`/mcp/${SECRET}`, 'text=hi', { 'content-type': 'text/plain' });
  assert.equal(res.status, 415);
});

test('Bearer header on /mcp works, wrong bearer gives 404', async () => {
  const ok = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: `Bearer ${SECRET}` });
  assert.equal(ok.status, 200);
  const bad = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: 'Bearer nope' });
  assert.equal(bad.status, 404);
});

test('body limit', async () => {
  const res = await post(`/mcp/${SECRET}`, { jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(20_000) } });
  assert.equal(res.status, 413);
});

test('logs never contain the secret or the path', () => {
  assert.ok(logs.length > 10);
  assert.ok(logs.some((l) => /POST mcp 200 tools\/call/.test(l)));
  for (const l of logs) {
    assert.ok(!l.includes(SECRET.slice(0, 12)), l);
    assert.ok(!l.includes('/mcp'), l);
  }
});

test('rate limit per client IP (X-Forwarded-For trusted from loopback)', async () => {
  const lab = await startLab();
  try {
    const hit = (ip) => fetch(`${lab.base}/mcp/wrong`, { method: 'POST', headers: { 'x-forwarded-for': ip } });
    for (let i = 0; i < RATE_LIMIT; i++) assert.equal((await hit('203.0.113.5')).status, 404);
    const limited = await hit('203.0.113.5');
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('cache-control'), 'no-store');
    assert.equal((await hit('203.0.113.6')).status, 404);
  } finally {
    await new Promise((r) => lab.server.close(r));
  }
});

test('sanitize strips control characters except \\n and \\t, and trims', () => {
  assert.equal(sanitize('\u0000 a\u001b[31m\u0085b\u007f\n\tc \n'), 'a[31mb\n\tc');
});

test('config refuses a missing, short or non-URL-safe secret', () => {
  assert.throws(() => loadConfig({}), /LAB_MCP_SECRET/);
  assert.throws(() => loadConfig({ LAB_MCP_SECRET: 'a'.repeat(31) }), /32/);
  assert.throws(() => loadConfig({ LAB_MCP_SECRET: 'a/'.repeat(20) }), /URL-veilige/);
  const cfg = loadConfig({ LAB_MCP_SECRET: SECRET, LAB_DATA_DIR: dir });
  assert.equal(cfg.port, 8789);
  assert.equal(cfg.host, '127.0.0.1');
  assert.equal(cfg.dataDir, dir);
  assert.equal(loadConfig({ LAB_MCP_SECRET: SECRET }).dataDir, '/var/lib/lab');
});

test('the service does not start without or with a too short secret', () => {
  const entry = fileURLToPath(new URL('../src/lab/index.js', import.meta.url));
  for (const secret of [undefined, 'kort-geheim']) {
    const env = { PATH: process.env.PATH, LAB_DATA_DIR: dir, LAB_PORT: '0' };
    if (secret) env.LAB_MCP_SECRET = secret;
    const r = spawnSync(process.execPath, [entry], { env, encoding: 'utf8', timeout: 10_000 });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /LAB_MCP_SECRET/);
    if (secret) assert.ok(!r.stderr.includes(secret));
  }
});
