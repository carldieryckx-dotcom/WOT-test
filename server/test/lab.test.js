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
import { textEvent } from '../src/lab/live.js';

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
  // the only script is the inline live-update script; no external URLs or sources
  assert.equal(html.match(/<script/g).length, 1);
  assert.doesNotMatch(html, /https?:\/\/|<script[^>]*\bsrc=/);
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
  const main = /<main>([\s\S]*?)<\/main>/.exec(html)[1];
  assert.doesNotMatch(main, /<script|<b /);
  assert.equal(html.match(/<script/g).length, 1); // only our own nonce script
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

// ---- Live updates: GET /lab/events (SSE), GET /lab/text, page script and CSP ----

/** Starts a separate lab instance with its own data dir, so the live tests do not disturb the shared one. */
async function startLiveLab(opts = {}) {
  const liveDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lab-live-'));
  const lab = await startLab({ store: createStore(liveDir), ...opts });
  const handler = lab.server.listeners('request')[0];
  const setText = async (text) => {
    const res = await fetch(`${lab.base}/mcp/${SECRET}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_text', arguments: { text } } }),
    });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };
  const stop = async () => {
    handler.closeStreams();
    lab.server.closeAllConnections();
    await new Promise((r) => lab.server.close(r));
    await fs.rm(liveDir, { recursive: true, force: true });
  };
  return { ...lab, handler, setText, stop };
}

/** Opens /lab/events and gives helpers to wait for stream content (no real timeouts besides a safety net). */
async function openStream(base) {
  const ac = new AbortController();
  const res = await fetch(`${base}/lab/events`, { signal: ac.signal });
  let buf = '';
  const reader = res.body?.getReader();
  const decoder = new TextDecoder();
  async function until(pred, label) {
    const deadline = Date.now() + 5000;
    while (!pred(buf)) {
      if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}; got: ${JSON.stringify(buf)}`);
      const { value, done } = await reader.read();
      if (done) throw new Error(`stream ended waiting for ${label}`);
      buf += decoder.decode(value, { stream: true });
    }
    return buf;
  }
  const events = () =>
    buf
      .split('\n\n')
      .filter((b) => b.includes('event: text'))
      .map((b) => JSON.parse(/^data: (.*)$/m.exec(b)[1]).text);
  const close = () => ac.abort();
  return { res, until, events, close, get raw() { return buf; } };
}

async function waitFor(pred, label) {
  const deadline = Date.now() + 5000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

test('GET /lab/events: headers, first event is the current text, set_text is pushed live', async () => {
  const lab = await startLiveLab();
  try {
    const empty = await openStream(lab.base);
    assert.equal(empty.res.status, 200);
    assert.equal(empty.res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    assert.equal(empty.res.headers.get('cache-control'), 'no-store');
    assert.equal(empty.res.headers.get('x-robots-tag'), 'noindex');
    assert.equal(empty.res.headers.get('connection'), 'keep-alive');
    assert.equal(empty.res.headers.get('x-accel-buffering'), 'no');
    assert.equal(empty.res.headers.get('access-control-allow-origin'), null);
    await empty.until((b) => b.includes('event: text'), 'first event');
    assert.match(empty.raw, /^retry: 3000\nevent: text\ndata: \{"text":""\}\n\n/);
    assert.deepEqual(empty.events(), ['']);

    await lab.setText('Goedemorgen\nwereld');
    await empty.until((b) => empty.events().length === 2, 'pushed event');
    assert.deepEqual(empty.events(), ['', 'Goedemorgen\nwereld']);

    // a late client gets the current state right away
    const late = await openStream(lab.base);
    await late.until(() => late.events().length === 1, 'late first event');
    assert.deepEqual(late.events(), ['Goedemorgen\nwereld']);

    // clearing is pushed as "" to every client; a failed (too long) set_text pushes nothing
    assert.equal((await lab.setText('x'.repeat(MAX_CHARS + 1))).isError, true);
    await lab.setText('');
    await empty.until(() => empty.events().length === 3, 'clear event');
    await late.until(() => late.events().length === 2, 'clear event (late)');
    assert.deepEqual(empty.events(), ['', 'Goedemorgen\nwereld', '']);
    assert.deepEqual(late.events(), ['Goedemorgen\nwereld', '']);
    empty.close();
    late.close();
  } finally {
    await lab.stop();
  }
});

test('GET /lab/events sends a heartbeat comment (short interval injected)', async () => {
  const lab = await startLiveLab({ heartbeatMs: 20 });
  try {
    const s = await openStream(lab.base);
    await s.until((b) => b.includes(': ping\n\n'), 'heartbeat');
    s.close();
  } finally {
    await lab.stop();
  }
});

test('GET /lab/events: cap on clients gives 503, a closed client frees its slot', async () => {
  const lab = await startLiveLab({ maxSseClients: 2 });
  try {
    const a = await openStream(lab.base);
    const b = await openStream(lab.base);
    await a.until(() => a.events().length === 1, 'a');
    await b.until(() => b.events().length === 1, 'b');
    assert.equal(lab.handler.liveClients, 2);

    const full = await fetch(`${lab.base}/lab/events`);
    assert.equal(full.status, 503);
    assert.ok(Number(full.headers.get('retry-after')) > 0);
    assert.equal(full.headers.get('cache-control'), 'no-store');
    assert.match(await full.text(), /Too many/);

    a.close();
    await waitFor(() => lab.handler.liveClients === 1, 'slot freed');
    const c = await openStream(lab.base);
    assert.equal(c.res.status, 200);
    await c.until(() => c.events().length === 1, 'c');

    // a dead client is no longer written to; broadcasting still reaches the others
    await lab.setText('na het sluiten');
    await c.until(() => c.events().length === 2, 'c pushed');
    await b.until(() => b.events().length === 2, 'b pushed');
    b.close();
    c.close();
    await waitFor(() => lab.handler.liveClients === 0, 'all slots freed');
  } finally {
    await lab.stop();
  }
});

test('GET /lab/events: only GET; HEAD and POST give 405 and use no slot', async () => {
  const lab = await startLiveLab();
  try {
    for (const method of ['HEAD', 'POST', 'DELETE']) {
      const res = await fetch(`${lab.base}/lab/events`, { method });
      assert.equal(res.status, 405, method);
      assert.equal(res.headers.get('allow'), 'GET');
    }
    assert.equal(lab.handler.liveClients, 0);
  } finally {
    await lab.stop();
  }
});

test('<script> in the text stays inert in events, /lab/text and on the page', async () => {
  const lab = await startLiveLab();
  try {
    const s = await openStream(lab.base);
    await s.until(() => s.events().length === 1, 'first');
    const evil = `<script>alert("x")</script> & </main><img src=x onerror=alert(1)>`;
    await lab.setText(evil);
    await s.until(() => s.events().length === 2, 'evil event');
    // the event carries the exact text, but without any raw < > &
    assert.equal(s.events()[1], evil);
    const dataLines = s.raw.split('\n').filter((l) => l.startsWith('data: '));
    for (const l of dataLines) assert.doesNotMatch(l, /[<>&]/);
    assert.equal(textEvent('a\nb').split('\n').filter((l) => l.startsWith('data: ')).length, 1);

    const t = await fetch(`${lab.base}/lab/text`);
    assert.equal(t.status, 200);
    assert.match(t.headers.get('content-type'), /^application\/json/);
    assert.equal(t.headers.get('cache-control'), 'no-store');
    assert.equal(t.headers.get('x-robots-tag'), 'noindex');
    const raw = await t.text();
    assert.doesNotMatch(raw, /[<>&]/);
    assert.deepEqual(JSON.parse(raw), { text: evil });

    // first HTML render is escaped, and the live script only ever uses textContent
    const html = await (await fetch(`${lab.base}/lab`)).text();
    const main = /<main>([\s\S]*?)<\/main>/.exec(html)[1];
    assert.doesNotMatch(main, /[<>]/);
    const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1];
    assert.match(script, /textContent=/);
    assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
    s.close();
  } finally {
    await lab.stop();
  }
});

test('/lab: live script with a fresh nonce, CSP with connect-src self, still noindex/no-store', async () => {
  const lab = await startLiveLab();
  try {
    const nonces = new Set();
    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${lab.base}/lab`);
      const html = await res.text();
      const csp = res.headers.get('content-security-policy');
      assert.match(csp, /^default-src 'none'; style-src 'unsafe-inline'; /);
      assert.match(csp, /(^|; )connect-src 'self'(;|$)/);
      assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
      assert.match(csp, /frame-ancestors 'none'/);
      const nonce = /script-src 'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)[1];
      assert.ok(html.includes(`<script nonce="${nonce}">`));
      assert.match(html, /new EventSource\('\/lab\/events'\)/);
      assert.match(html, /'\/lab\/text'/);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive, nosnippet');
      nonces.add(nonce);
    }
    assert.equal(nonces.size, 2);
    // /lab/text: only GET/HEAD
    assert.equal((await fetch(`${lab.base}/lab/text`, { method: 'POST' })).status, 405);
  } finally {
    await lab.stop();
  }
});

test('logs for the live routes: method, route and status only', async () => {
  const before = logs.length;
  const lab = await startLiveLab();
  try {
    const s = await openStream(lab.base);
    await s.until(() => s.events().length === 1, 'first');
    s.close();
    await waitFor(() => logs.slice(before).some((l) => l === 'lab-mcp GET events 200'), 'events log line');
    await fetch(`${lab.base}/lab/text`);
    assert.ok(logs.slice(before).includes('lab-mcp GET text 200'));
    for (const l of logs.slice(before)) assert.ok(!l.includes('/mcp') && !l.includes(SECRET.slice(0, 12)), l);
  } finally {
    await lab.stop();
  }
});
