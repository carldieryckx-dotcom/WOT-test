// Sky message board ("prikbord in de lucht") for the public Marketingland page.
//
//   GET    /public-api/clouds             active messages (younger than 24 h)
//   GET    /public-api/clouds/challenge   signed one-time token + proof-of-work difficulty
//   POST   /public-api/clouds             { name, message, token, counter, website }
//   DELETE /api/clouds/:id                moderation, behind Cloudflare Access (registered in app.js)
//
// These routes are public on purpose: they live outside /api, so neither Cloudflare Access
// nor the /api middleware applies. Bot protection without a captcha, in layers:
//   1. a signed, single-use token from /challenge (HMAC, expires after 30 min);
//   2. a small proof of work: sha256(token + ":" + counter) needs DIFFICULTY leading zero bits
//      (~65 000 hashes, well under a second in a browser, expensive at bot scale);
//   3. a minimum fill-in time (token must be at least 3 s old);
//   4. a hidden honeypot field ("website") that people never fill in;
//   5. rate limits: per visitor (hashed IP) one message per 2 min and 5 per day,
//      and for the whole site 60 per hour and at most 150 messages in the sky;
//   6. content rules: name ≤ 30, message ≤ 180 characters, no links, no duplicates,
//      optional blocklist (CLOUD_BLOCKLIST, comma-separated words).
// Messages and the hashed IPs are deleted 24 h after posting. Raw IPs are never stored.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { bodyLimit } from 'hono/body-limit';

export const CLOUD_TTL_MS = 24 * 3600_000;
export const MAX_NAME = 30;
export const MAX_MESSAGE = 180;
export const DIFFICULTY = 16;
const MIN_FILL_MS = 3000;
const TOKEN_TTL_MS = 30 * 60_000;
const COOLDOWN_MS = 2 * 60_000;
const PER_VISITOR_PER_DAY = 5;
const GLOBAL_PER_HOUR = 60;
const MAX_ACTIVE = 150;
const MAX_BODY = 4096;

export class CloudError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * True when a write comes from another site. A missing Origin (or "null") counts as same-site;
 * an Origin that is not a valid URL counts as cross-site instead of throwing.
 */
export function isCrossSite(origin, requestUrl) {
  if (!origin || origin === 'null') return false;
  try {
    return new URL(origin).host !== new URL(requestUrl).host;
  } catch {
    return true;
  }
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (s) => createHash('sha256').update(s).digest();

/** Number of leading zero bits of a buffer. */
export function leadingZeroBits(buf) {
  let bits = 0;
  for (const byte of buf) {
    if (byte === 0) { bits += 8; continue; }
    return bits + Math.clz32(byte) - 24;
  }
  return bits;
}

const LINK = /(https?:\/\/|www\.|\b[\p{L}\p{N}-]+\.(com|net|org|io|be|nl|eu|de|fr|uk|ru|cn|xyz|info|biz|top|app|shop|online|site|link|ly|co|me|tv|gg|to|cc)\b)/iu;

export function cleanText(value, max, what) {
  if (typeof value !== 'string') throw new CloudError(`${what} is required`);
  const text = value
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ') // control/format characters (incl. zero-width) out
    .replace(/\s+/gu, ' ')
    .trim();
  const length = [...text].length;
  if (!length) throw new CloudError(`${what} is required`);
  if (length > max) throw new CloudError(`${what} can be at most ${max} characters`);
  if (LINK.test(text)) throw new CloudError('Links are not allowed');
  if (/(.)\1{11,}/u.test(text)) throw new CloudError(`${what} looks like spam`);
  return text;
}

function clientIp(c) {
  const cf = c.req.header('cf-connecting-ip');
  if (cf) return cf.trim();
  const xff = c.req.header('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return c.env?.incoming?.socket?.remoteAddress || 'unknown';
}

export function registerClouds(app, { store, env = process.env, now = () => Date.now() }) {
  // Signing secret: CLOUD_SECRET from the environment, otherwise a random one kept in SQLite.
  let secret = env.CLOUD_SECRET;
  if (!secret || secret.length < 32) {
    secret = store.getJson('cloud_secret');
    if (!secret) {
      secret = randomBytes(32).toString('hex');
      store.putJson('cloud_secret', secret);
    }
  }
  const hmac = (s) => createHmac('sha256', secret).update(s).digest();
  const blocklist = String(env.CLOUD_BLOCKLIST || '')
    .split(',')
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);

  const sign = (payload) => `${payload}.${b64url(hmac(payload))}`;
  function checkToken(token, t) {
    if (typeof token !== 'string' || token.length > 200) throw new CloudError('Invalid token, please try again');
    const parts = token.split('.');
    if (parts.length !== 4) throw new CloudError('Invalid token, please try again');
    const [nonce, issued, diff, sig] = parts;
    const expected = b64url(hmac(`${nonce}.${issued}.${diff}`));
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new CloudError('Invalid token, please try again');
    const issuedAt = Number(issued);
    if (t - issuedAt > TOKEN_TTL_MS) throw new CloudError('This form expired, please try again');
    if (t - issuedAt < MIN_FILL_MS) throw new CloudError('That was very fast. Please wait a moment and send again', 429);
    return { nonce, issuedAt, difficulty: Number(diff) };
  }

  const publicHeaders = (c) => {
    c.header('cache-control', 'no-store');
    c.header('x-content-type-options', 'nosniff');
    c.header('x-robots-tag', 'noindex');
  };
  const list = (t) => store.listClouds(t - CLOUD_TTL_MS).map((r) => ({ id: r.id, name: r.name, message: r.message, createdAt: r.createdAt }));

  app.use('/public-api/*', async (c, next) => {
    publicHeaders(c);
    // Same-site writes only.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      if (isCrossSite(c.req.header('origin'), c.req.url)) {
        return c.json({ error: 'Cross-site request refused' }, 403);
      }
      const len = Number(c.req.header('content-length') || 0);
      if (len > MAX_BODY) return c.json({ error: 'Request too large' }, 413);
    }
    store.purgeClouds(now() - CLOUD_TTL_MS);
    await next();
  });

  app.get('/public-api/clouds', (c) => {
    const t = now();
    return c.json({ clouds: list(t), ttlMs: CLOUD_TTL_MS, serverNow: t, maxName: MAX_NAME, maxMessage: MAX_MESSAGE });
  });

  app.get('/public-api/clouds/challenge', (c) => {
    const t = now();
    const difficulty = Number(env.CLOUD_DIFFICULTY) || DIFFICULTY;
    const token = sign(`${randomBytes(12).toString('hex')}.${t}.${difficulty}`);
    return c.json({ token, difficulty, minWaitMs: MIN_FILL_MS });
  });

  // bodyLimit also stops chunked uploads without Content-Length before they are buffered.
  const limit = bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: 'Request too large' }, 413) });
  app.post('/public-api/clouds', limit, async (c) => {
    const t = now();
    const raw = await c.req.text();
    if (raw.length > MAX_BODY) return c.json({ error: 'Request too large' }, 413);
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new CloudError('Invalid request');
    }
    if (!body || typeof body !== 'object') throw new CloudError('Invalid request');

    // Honeypot: pretend it worked, store nothing.
    if (typeof body.website === 'string' && body.website.trim()) {
      return c.json({ cloud: { id: 0, name: 'ok', message: 'ok', createdAt: t } }, 201);
    }

    const { nonce, difficulty } = checkToken(body.token, t);
    const counter = String(body.counter ?? '');
    if (!/^\d{1,12}$/.test(counter)) throw new CloudError('Missing proof of work, please try again');
    if (leadingZeroBits(sha256(`${body.token}:${counter}`)) < difficulty) throw new CloudError('Proof of work failed, please try again');
    if (!store.useCloudNonce(nonce, t + TOKEN_TTL_MS, t)) throw new CloudError('This form was already used, please try again', 409);

    const name = cleanText(body.name, MAX_NAME, 'Name');
    const message = cleanText(body.message, MAX_MESSAGE, 'Message');
    const lower = `${name} ${message}`.toLowerCase();
    if (blocklist.some((w) => lower.includes(w))) throw new CloudError('This message is not allowed');

    const visitor = hmac(`ip:${clientIp(c)}`).toString('hex').slice(0, 32);
    const mine = store.cloudsByVisitor(visitor, t - CLOUD_TTL_MS);
    if (mine.some((r) => t - r.createdAt < COOLDOWN_MS)) throw new CloudError('You just posted a message. Try again in a few minutes', 429);
    if (mine.length >= PER_VISITOR_PER_DAY) throw new CloudError('You have reached the limit of 5 messages per day', 429);
    if (store.countCloudsSince(t - 3600_000) >= GLOBAL_PER_HOUR) throw new CloudError('The sky is busy right now. Try again later', 429);
    if (store.countCloudsSince(t - CLOUD_TTL_MS) >= MAX_ACTIVE) throw new CloudError('The sky is full right now. Try again later', 429);
    if (store.cloudTextExists(message, t - CLOUD_TTL_MS)) throw new CloudError('That message is already in the sky', 409);

    const cloud = store.addCloud({ name, message, visitor, createdAt: t });
    return c.json({ cloud }, 201);
  });
}
