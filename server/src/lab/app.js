// HTTP layer of the lab service: GET /lab (page), GET /lab/beweeg (tilt page for iPhone),
// GET /lab/events (live updates, SSE), GET /lab/text (JSON, polling fallback),
// POST /lab/tilt (iPhone remote: gamma from /lab/beweeg, pushed to /lab as event: tilt),
// Pong (GET /pong, GET /pong/ctrl, POST /pong/input, GET /pong/events; rooms in memory,
// see pong-rooms.js) and POST /mcp/<secret> (MCP, Streamable HTTP).
// Plain node:http, no framework, so it stays fully separate from the marathon API.
//
// Security rules (see LAB.md):
// - the secret is compared in constant time and never logged; the request URL/path is never logged;
// - every wrong or missing secret under /mcp gives the same 404 as an unknown page;
// - rate limit per client IP and a body limit on the MCP route.

import crypto from 'node:crypto';
import { renderPage, PAGE_HEADERS, pageHeaders } from './page.js';
import { renderBeweegPage } from './beweeg.js';
import { handleMessage } from './mcp.js';
import { createLiveHub, safeJson, SSE_MAX_CLIENTS, SSE_HEARTBEAT_MS } from './live.js';
import { createPongRooms, ROOM_TTL_MS, ROOM_MAX_CLIENTS, ROOM_HEARTBEAT_MS, MAX_ROOMS, isRoomId } from './pong-rooms.js';
import { renderPongPage, renderPongChoice, renderPongCtrlPage, renderPongMessage } from './pong.js';
import { qrSvg } from './qr.js';

export const MIN_SECRET_LENGTH = 32;
export const BODY_LIMIT = 16 * 1024;
export const RATE_LIMIT = 60; // requests per window per IP on /mcp
export const RATE_WINDOW_MS = 60_000;
export const TILT_BODY_LIMIT = 256;
export const TILT_RATE_LIMIT = 40; // requests per second per IP on /lab/tilt (the remote sends ~20/s)
export const TILT_RATE_WINDOW_MS = 1000;
/** Same rounded gamma as the previous broadcast is skipped, unless this long ago (liveness tick for /lab). */
export const TILT_REPEAT_MS = 250;
export const PONG_BODY_LIMIT = 256;
export const PONG_RATE_LIMIT = 80; // requests per second per IP on /pong/input (each controller sends ~30/s; two phones on one wifi share an IP)
export const PONG_RATE_WINDOW_MS = 1000;
export const DEFAULT_PUBLIC_ORIGIN = 'https://carldrx.io';

/** Validates the configuration; throws (without echoing the secret) when it is unusable. */
export function loadConfig(env = process.env) {
  const secret = env.LAB_MCP_SECRET ?? '';
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`LAB_MCP_SECRET ontbreekt of is korter dan ${MIN_SECRET_LENGTH} tekens; de lab-service start niet.`);
  }
  if (!/^[A-Za-z0-9._~-]+$/.test(secret)) {
    throw new Error('LAB_MCP_SECRET mag alleen URL-veilige tekens bevatten (A-Z a-z 0-9 . _ ~ -), bv. openssl rand -hex 32.');
  }
  return {
    secret,
    dataDir: env.LAB_DATA_DIR || '/var/lib/lab',
    port: Number(env.LAB_PORT || 8789),
    host: env.LAB_HOST || '127.0.0.1',
    publicOrigin: publicOrigin(env.LAB_PUBLIC_ORIGIN),
  };
}

/** Origin for the controller URL in the Pong QR code (default https://carldrx.io). */
export function publicOrigin(value) {
  const v = (value || DEFAULT_PUBLIC_ORIGIN).replace(/\/+$/, '');
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(v)) throw new Error('LAB_PUBLIC_ORIGIN moet een origin zijn, bv. https://carldrx.io');
  return v;
}

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();
/** Constant-time comparison: hash both sides so the buffers always have equal length. */
const secretMatches = (expectedHash, given) => given != null && crypto.timingSafeEqual(expectedHash, sha256(given));

const MCP_HEADERS = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' };
const LAB_ROUTES = new Map([
  ['/lab', 'lab'],
  ['/lab/', 'lab'],
  ['/lab/beweeg', 'beweeg'],
  ['/lab/beweeg/', 'beweeg'],
  ['/lab/events', 'events'],
  ['/lab/text', 'text'],
  ['/lab/tilt', 'tilt'],
  ['/pong', 'pong'],
  ['/pong/', 'pong'],
  ['/pong/ctrl', 'pong-ctrl'],
  ['/pong/ctrl/', 'pong-ctrl'],
  ['/pong/input', 'pong-input'],
  ['/pong/events', 'pong-events'],
]);
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function send(res, status, headers = {}, body = '') {
  res.writeHead(status, { ...MCP_HEADERS, ...headers });
  res.end(body);
}
const sendJson = (res, status, obj) => send(res, status, { 'Content-Type': 'application/json' }, JSON.stringify(obj));
const notFound = (res) => send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');

/** Client IP; proxy headers are only trusted when the connection comes from Caddy on loopback. */
function clientIp(req) {
  const addr = req.socket.remoteAddress || 'unknown';
  if (!LOOPBACK.has(addr)) return addr;
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf.trim()) return cf.trim();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return addr;
}

function createRateLimiter(limit, windowMs, now) {
  const hits = new Map();
  return (key) => {
    const t = now();
    let entry = hits.get(key);
    if (!entry || t - entry.start >= windowMs) {
      if (hits.size > 10_000) for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
      entry = { start: t, count: 0 };
      hits.set(key, entry);
    }
    entry.count += 1;
    return entry.count <= limit;
  };
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (declared > limit) return reject(Object.assign(new Error('too large'), { status: 413 }));
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * Builds the request handler.
 * @param {{secret: string, store: ReturnType<import('./store.js').createStore>, log?: (line: string) => void, now?: () => number,
 *   maxSseClients?: number, heartbeatMs?: number, publicOrigin?: string,
 *   pong?: {ttlMs?: number, maxRooms?: number, maxClients?: number, heartbeatMs?: number}}} opts
 */
export function createLabHandler({
  secret,
  store: baseStore,
  log = (line) => console.log(line),
  now = () => Date.now(),
  maxSseClients = SSE_MAX_CLIENTS,
  heartbeatMs = SSE_HEARTBEAT_MS,
  publicOrigin: origin = DEFAULT_PUBLIC_ORIGIN,
  pong: pongOpts = {},
}) {
  const secretHash = sha256(secret);
  const allow = createRateLimiter(RATE_LIMIT, RATE_WINDOW_MS, now);
  const allowTilt = createRateLimiter(TILT_RATE_LIMIT, TILT_RATE_WINDOW_MS, now);
  let lastTilt = null; // { gamma, at } of the previous tilt broadcast
  const allowPong = createRateLimiter(PONG_RATE_LIMIT, PONG_RATE_WINDOW_MS, now);
  const rooms = createPongRooms({
    now,
    ttlMs: pongOpts.ttlMs ?? ROOM_TTL_MS,
    maxRooms: pongOpts.maxRooms ?? MAX_ROOMS,
    maxClients: pongOpts.maxClients ?? ROOM_MAX_CLIENTS,
    heartbeatMs: pongOpts.heartbeatMs ?? ROOM_HEARTBEAT_MS,
  });
  const live = createLiveHub({ read: () => baseStore.read(), maxClients: maxSseClients, heartbeatMs });
  // Every successful write (set_text) is pushed to the open /lab tabs.
  const store = {
    ...baseStore,
    async write(input) {
      const text = await baseStore.write(input);
      live.broadcast(text);
      return text;
    },
  };

  async function handleMcp(req, res) {
    if (!allow(clientIp(req))) return send(res, 429, { 'Retry-After': '60', 'Content-Type': 'text/plain; charset=utf-8' }, 'Too many requests');

    const [pathname] = (req.url || '').split('?');
    const rest = pathname === '/mcp' ? null : pathname.slice('/mcp/'.length).replace(/\/$/, '');
    let authorized = false;
    if (rest === null) {
      const auth = req.headers.authorization;
      const m = typeof auth === 'string' ? /^Bearer\s+(\S+)\s*$/i.exec(auth) : null;
      authorized = secretMatches(secretHash, m ? m[1] : null);
    } else {
      authorized = !rest.includes('/') && secretMatches(secretHash, rest);
    }
    if (!authorized) return notFound(res);

    if (req.method !== 'POST') return send(res, 405, { Allow: 'POST' });
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return sendJson(res, 415, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Content-Type must be application/json' } });

    let raw;
    try {
      raw = await readBody(req, BODY_LIMIT);
    } catch (err) {
      return sendJson(res, err.status || 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request body too large' } });
    }
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }

    const batch = Array.isArray(payload);
    const messages = batch ? payload : [payload];
    if (messages.length === 0 || messages.length > 20) {
      return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
    }
    res.rpcMethods = messages.map((m) => (typeof m?.method === 'string' ? m.method.slice(0, 64) : '-')).join(',');
    const responses = [];
    for (const msg of messages) {
      const answer = await handleMessage(store, msg);
      if (answer) responses.push(answer);
    }
    if (responses.length === 0) return send(res, 202); // only notifications/responses
    return sendJson(res, 200, batch ? responses : responses[0]);
  }

  async function handlePage(req, res, render = renderPage) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ...PAGE_HEADERS, Allow: 'GET, HEAD' });
    let text = '';
    try {
      text = await store.read();
    } catch {
      text = ''; // unreadable file: show the calm empty state, not an error
    }
    const nonce = crypto.randomBytes(16).toString('base64');
    const html = render(text, nonce);
    res.writeHead(200, { ...pageHeaders(nonce), 'Content-Length': Buffer.byteLength(html) });
    res.end(req.method === 'HEAD' ? undefined : html);
  }

  async function handleEvents(req, res) {
    if (req.method !== 'GET') return send(res, 405, { Allow: 'GET' });
    return live.connect(req, res);
  }

  // Public on purpose (experiment, see LAB.md): no secret, but clamped, rate limited, tiny body and
  // only application/json (a cross-site form or text/plain POST cannot reach it without a CORS preflight,
  // and there are no CORS headers). It can only move the text on /lab, never change it.
  async function handleTilt(req, res) {
    const plain = { 'Content-Type': 'text/plain; charset=utf-8' };
    if (req.method !== 'POST') return send(res, 405, { ...plain, Allow: 'POST' }, 'Method not allowed');
    if (!allowTilt(clientIp(req))) return send(res, 429, { ...plain, 'Retry-After': '1' }, 'Too many requests');
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return send(res, 415, plain, 'Content-Type must be application/json');
    let raw;
    try {
      raw = await readBody(req, TILT_BODY_LIMIT);
    } catch (err) {
      return send(res, err.status || 400, { ...plain, Connection: 'close' }, 'Request body too large');
    }
    let gamma;
    try {
      gamma = JSON.parse(raw)?.gamma;
    } catch {
      gamma = undefined;
    }
    if (typeof gamma !== 'number' || !Number.isFinite(gamma)) return send(res, 400, plain, 'Bad request');
    gamma = Math.round(Math.max(-90, Math.min(90, gamma)) * 10) / 10 || 0; // clamp, 1 decimal, no -0
    const t = now();
    if (!lastTilt || lastTilt.gamma !== gamma || t - lastTilt.at >= TILT_REPEAT_MS) {
      lastTilt = { gamma, at: t };
      live.broadcastTilt(gamma);
    }
    return send(res, 204);
  }

  function sendHtml(req, res, status, html, nonce) {
    res.writeHead(status, { ...(nonce ? pageHeaders(nonce) : PAGE_HEADERS), 'Content-Length': Buffer.byteLength(html) });
    res.end(req.method === 'HEAD' ? undefined : html);
  }
  const query = (req) => new URLSearchParams((req.url || '').split('?')[1] || '');
  const roomParam = (req) => query(req).get('room');

  // GET /pong: the choice (1 or 2 players), no room yet. GET /pong?spelers=1|2 makes a new room in that
  // mode and shows one QR code (1 player) or two (2 players, left and right). HEAD never makes a room.
  async function handlePong(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ...PAGE_HEADERS, Allow: 'GET, HEAD' });
    const players = { 1: 1, 2: 2 }[query(req).get('spelers')];
    if (!players) return sendHtml(req, res, 200, renderPongChoice());
    if (req.method === 'HEAD') {
      res.writeHead(200, PAGE_HEADERS);
      return res.end();
    }
    const room = rooms.create(players);
    if (!room) return sendHtml(req, res, 503, renderPongMessage('Even te druk. Probeer het zo meteen opnieuw.'));
    const sides = players === 2 ? ['left', 'right'] : ['left'];
    const qrs = sides.map((side) => {
      const url = players === 2 ? `${origin}/pong/ctrl?room=${room}&side=${side}` : `${origin}/pong/ctrl?room=${room}`;
      const label = players === 2 ? `QR-code naar de controller ${side === 'left' ? 'links' : 'rechts'}` : 'QR-code naar de controller';
      return { side, url, svg: qrSvg(url, { label }) };
    });
    const nonce = crypto.randomBytes(16).toString('base64');
    return sendHtml(req, res, 200, renderPongPage({ room, players, qrs, nonce }), nonce);
  }

  // GET /pong/ctrl?room=<id>[&side=left|right]: the iPhone controller for one side (default left; a
  // 2-player room needs the side). Unknown or expired room, or a side the room does not have: calm 404.
  async function handlePongCtrl(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ...PAGE_HEADERS, Allow: 'GET, HEAD' });
    const q = query(req);
    const room = q.get('room');
    const players = rooms.players(room);
    const side = q.get('side') ?? (players === 1 ? 'left' : null);
    const ok = side === 'left' ? players > 0 : side === 'right' && players === 2;
    if (!ok) return sendHtml(req, res, 404, renderPongMessage('Deze kamer bestaat niet (meer). Scan de QR-code opnieuw.'));
    const nonce = crypto.randomBytes(16).toString('base64');
    return sendHtml(req, res, 200, renderPongCtrlPage({ room, side, label: players === 2, nonce }), nonce);
  }

  // GET /pong/events?room=<id>: the room's own SSE stream (never /lab/events).
  async function handlePongEvents(req, res) {
    if (req.method !== 'GET') return send(res, 405, { Allow: 'GET' });
    const result = rooms.connect(roomParam(req), req, res);
    if (result === 'unknown') return notFound(res);
    if (result === 'full') return send(res, 503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '30' }, 'Too many live connections');
  }

  // POST /pong/input {"room":"<id>","side":"left|right","beta":n}, {..,"start":true} or {..,"join":true}
  // (side optional, default left): same trade-off as /lab/tilt (public, no secret, clamped, rate limited,
  // tiny body, only application/json, no CORS). It can only move a paddle in, or start, that one room.
  async function handlePongInput(req, res) {
    const plain = { 'Content-Type': 'text/plain; charset=utf-8' };
    if (req.method !== 'POST') return send(res, 405, { ...plain, Allow: 'POST' }, 'Method not allowed');
    if (!allowPong(clientIp(req))) return send(res, 429, { ...plain, 'Retry-After': '1' }, 'Too many requests');
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return send(res, 415, plain, 'Content-Type must be application/json');
    let raw;
    try {
      raw = await readBody(req, PONG_BODY_LIMIT);
    } catch (err) {
      return send(res, err.status || 400, { ...plain, Connection: 'close' }, 'Request body too large');
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    const room = body?.room;
    const side = body?.side ?? 'left';
    if (!isRoomId(room) || (side !== 'left' && side !== 'right')) return send(res, 400, plain, 'Bad request');
    const kinds = ['beta', 'start', 'join'].filter((k) => body[k] !== undefined);
    if (kinds.length !== 1) return send(res, 400, plain, 'Bad request');
    let ok;
    if (kinds[0] === 'start' || kinds[0] === 'join') {
      if (body[kinds[0]] !== true) return send(res, 400, plain, 'Bad request');
      ok = kinds[0] === 'start' ? rooms.start(room, side) : rooms.join(room, side);
    } else {
      let beta = body.beta;
      if (typeof beta !== 'number' || !Number.isFinite(beta)) return send(res, 400, plain, 'Bad request');
      beta = Math.round(Math.max(-90, Math.min(90, beta)) * 10) / 10 || 0; // clamp, 1 decimal, no -0
      ok = rooms.input(room, side, beta);
    }
    if (!ok) return send(res, 404, plain, 'Not found');
    return send(res, 204);
  }

  async function handleText(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { Allow: 'GET, HEAD' });
    let text = '';
    try {
      text = await baseStore.read();
    } catch {
      text = '';
    }
    const body = safeJson({ text });
    res.writeHead(200, { ...MCP_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function handler(req, res) {
    const [pathname] = (req.url || '').split('?');
    const isMcp = pathname === '/mcp' || pathname.startsWith('/mcp/');
    const route = isMcp ? 'mcp' : LAB_ROUTES.get(pathname) || 'other';
    // Never log the URL or path (it contains the secret); only method, route, status and JSON-RPC method.
    // One line per request: on 'finish', or on 'close' for a stream the client closed (SSE).
    let logged = false;
    const logLine = () => {
      if (logged) return;
      logged = true;
      log(`lab-mcp ${req.method} ${route} ${res.statusCode}${res.rpcMethods ? ` ${res.rpcMethods}` : ''}`);
    };
    res.on('finish', logLine);
    res.on('close', logLine);
    try {
      if (route === 'mcp') return await handleMcp(req, res);
      if (route === 'lab') return await handlePage(req, res);
      if (route === 'beweeg') return await handlePage(req, res, renderBeweegPage);
      if (route === 'events') return await handleEvents(req, res);
      if (route === 'text') return await handleText(req, res);
      if (route === 'tilt') return await handleTilt(req, res);
      if (route === 'pong') return await handlePong(req, res);
      if (route === 'pong-ctrl') return await handlePongCtrl(req, res);
      if (route === 'pong-events') return await handlePongEvents(req, res);
      if (route === 'pong-input') return await handlePongInput(req, res);
      return notFound(res);
    } catch {
      if (!res.headersSent) send(res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Internal error');
      else res.destroy();
    }
  }
  /** Ends the open SSE streams, so a shutdown does not wait for them. */
  handler.closeStreams = () => {
    live.closeAll();
    rooms.closeAll();
  };
  /** Number of open SSE streams (for tests and diagnostics). */
  Object.defineProperty(handler, 'liveClients', { get: () => live.size });
  /** Pong rooms (for tests and diagnostics). */
  Object.defineProperty(handler, 'pongRooms', { get: () => rooms });
  return handler;
}
