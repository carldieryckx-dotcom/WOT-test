// Indie Group interest test page (carldrx.io/interest, DGB-20). See INTEREST.md.
//
//   POST /api/interest              one submission (JSON, max 16 KB)
//   GET  /api/interest/submissions  all submissions, newest first; ?format=csv for a download
//
// Both routes sit under /api/*, so the Cloudflare Access check, no-store and noindex from
// app.js apply. Privacy: never log a submission or any field of it (also not in errors).
// No IP address or user agent is stored.

import { bodyLimit } from 'hono/body-limit';
import { InputError } from './validate.js';
import { DOMAINS, BLOCKERS, AMBITIONS, BUDGETS, TIMINGS, LIMITS } from '../../interest/options.js';

export const MAX_INTEREST_BYTES = 16 * 1024;
export const USER_LIMIT = { max: 5, windowMs: 10 * 60_000 };
export const GLOBAL_LIMIT = { max: 100, windowMs: 60 * 60_000 };

const ids = (list) => new Set(list.map(([id]) => id));
const DOMAIN_TOPICS = new Map(DOMAINS.map((d) => [d.id, ids(d.topics)]));
const BLOCKER_IDS = ids(BLOCKERS);
const AMBITION_IDS = ids(AMBITIONS);
const BUDGET_IDS = ids(BUDGETS);
const TIMING_IDS = ids(TIMINGS);
const FIELDS = new Set(['domains', 'blockers', 'ambition', 'budget', 'timing', 'name', 'company', 'email', 'role', 'message', 'consent', 'website']);
// Pragmatic e-mail check: one @, no spaces or angle brackets, a dot in the domain.
const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/;
// Control characters (except tab, newline and carriage return in the free text).
const CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
export const HONEYPOT = 'website';

const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);

function text(body, key, label, { required = false, multiline = false } = {}) {
  const v = body[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw new InputError(`${label} is verplicht`);
    return null;
  }
  if (typeof v !== 'string') throw new InputError(`${label} moet tekst zijn`);
  const s = multiline ? v.replace(/\r\n?/g, '\n').trim() : v.trim();
  if (!s) {
    if (required) throw new InputError(`${label} is verplicht`);
    return null;
  }
  if (s.length > LIMITS[key]) throw new InputError(`${label} is te lang (max ${LIMITS[key]} tekens)`);
  if (CTRL_RE.test(s) || (!multiline && /[\r\n\t]/.test(s))) throw new InputError(`${label} bevat ongeldige tekens`);
  return s;
}

function choice(body, key, label, allowed, required = false) {
  const v = body[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw new InputError(`${label} is verplicht`);
    return null;
  }
  if (typeof v !== 'string' || !allowed.has(v)) throw new InputError(`Ongeldige waarde voor ${label.toLowerCase()}`);
  return v;
}

/** True when the hidden honeypot field is filled in (bots). */
export function isBot(body) {
  const v = plain(body) ? body[HONEYPOT] : undefined;
  return v !== undefined && v !== null && String(v).trim() !== '';
}

/**
 * Validates one submission. Returns the clean record (without the honeypot) or throws InputError.
 * domains: [{ id, topics: [topicId…] }] (at least 1) · blockers: [id…] · ambition (required)
 * budget, timing, role, message (optional) · name, company, email (required) · consent === true
 */
export function validateInterest(body) {
  if (!plain(body)) throw new InputError('Verwacht een JSON-object');
  for (const k of Object.keys(body)) if (!FIELDS.has(k)) throw new InputError('Onbekend veld in het formulier');

  if (!Array.isArray(body.domains) || body.domains.length === 0) throw new InputError('Kies minstens één interessegebied');
  if (body.domains.length > DOMAIN_TOPICS.size) throw new InputError('Te veel interessegebieden');
  const seen = new Set();
  const domains = body.domains.map((d) => {
    const id = typeof d === 'string' ? d : plain(d) ? d.id : undefined;
    if (typeof id !== 'string' || !DOMAIN_TOPICS.has(id)) throw new InputError('Ongeldig interessegebied');
    if (seen.has(id)) throw new InputError('Interessegebied dubbel gekozen');
    seen.add(id);
    if (plain(d) && Object.keys(d).some((k) => k !== 'id' && k !== 'topics')) throw new InputError('Ongeldig interessegebied');
    const raw = plain(d) && d.topics !== undefined ? d.topics : [];
    const allowed = DOMAIN_TOPICS.get(id);
    if (!Array.isArray(raw) || raw.length > allowed.size) throw new InputError('Ongeldige subthema’s');
    const topics = [];
    for (const t of raw) {
      if (typeof t !== 'string' || !allowed.has(t)) throw new InputError('Ongeldig subthema');
      if (!topics.includes(t)) topics.push(t);
    }
    return { id, topics };
  });

  const rawBlockers = body.blockers ?? [];
  if (!Array.isArray(rawBlockers) || rawBlockers.length > BLOCKER_IDS.size) throw new InputError('Ongeldige groeivraag');
  const blockers = [];
  for (const b of rawBlockers) {
    if (typeof b !== 'string' || !BLOCKER_IDS.has(b)) throw new InputError('Ongeldige groeivraag');
    if (!blockers.includes(b)) blockers.push(b);
  }

  const ambition = choice(body, 'ambition', 'Ambitie', AMBITION_IDS, true);
  const budget = choice(body, 'budget', 'Budget', BUDGET_IDS);
  const timing = choice(body, 'timing', 'Timing', TIMING_IDS);
  const name = text(body, 'name', 'Naam', { required: true });
  const company = text(body, 'company', 'Bedrijf', { required: true });
  const email = text(body, 'email', 'E-mail', { required: true });
  if (!EMAIL_RE.test(email)) throw new InputError('Vul een geldig e-mailadres in');
  const role = text(body, 'role', 'Functie');
  const message = text(body, 'message', 'Wat wil je bereiken?', { multiline: true });
  if (body.consent !== true) throw new InputError('Toestemming is verplicht');

  return { domains, blockers, ambition, budget, timing, name, company, email: email.toLowerCase(), role, message, consent: true };
}

/** Sliding-window rate limiter in memory: per key and global. */
export function createRateLimiter({ user = USER_LIMIT, global = GLOBAL_LIMIT, now = () => Date.now() } = {}) {
  const perKey = new Map();
  let all = [];
  const prune = (list, windowMs, t) => list.filter((x) => x > t - windowMs);
  return {
    /** True when one more submission for `key` is allowed now. */
    allowed(key) {
      const t = now();
      all = prune(all, global.windowMs, t);
      const mine = prune(perKey.get(key) || [], user.windowMs, t);
      if (mine.length) perKey.set(key, mine);
      else perKey.delete(key);
      return all.length < global.max && mine.length < user.max;
    },
    hit(key) {
      const t = now();
      all.push(t);
      perKey.set(key, [...(perKey.get(key) || []), t]);
    },
  };
}

/** One CSV cell: neutralises formula injection (= + - @ tab CR at the start) and quotes. */
export function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n;]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

const label = (list) => new Map(list);
const L = {
  domain: new Map(DOMAINS.map((d) => [d.id, d.title])),
  topic: new Map(DOMAINS.flatMap((d) => d.topics)),
  blocker: label(BLOCKERS),
  ambition: label(AMBITIONS),
  budget: label(BUDGETS),
  timing: label(TIMINGS),
};

export const CSV_HEADER = ['id', 'datum', 'interessegebieden', 'groeivragen', 'ambitie', 'budget', 'timing', 'naam', 'bedrijf', 'e-mail', 'functie', 'wat wil je bereiken', 'toestemming'];

export function toCsv(rows) {
  const lines = [CSV_HEADER.map(csvCell).join(',')];
  for (const r of rows) {
    const domains = r.domains
      .map((d) => {
        const t = d.topics.map((x) => L.topic.get(x) || x);
        return (L.domain.get(d.id) || d.id) + (t.length ? ` (${t.join(', ')})` : '');
      })
      .join(' | ');
    const cells = [
      r.id,
      r.createdAt,
      domains,
      r.blockers.map((b) => L.blocker.get(b) || b).join(' | '),
      L.ambition.get(r.ambition) || r.ambition,
      r.budget ? L.budget.get(r.budget) || r.budget : '',
      r.timing ? L.timing.get(r.timing) || r.timing : '',
      r.name,
      r.company,
      r.email,
      r.role,
      r.message,
      r.consent ? 'ja' : 'nee',
    ];
    lines.push(cells.map(csvCell).join(','));
  }
  // BOM so Excel opens the UTF-8 file correctly.
  return '﻿' + lines.join('\r\n') + '\r\n';
}

export function registerInterest(app, { store, now = () => Date.now(), limiter = createRateLimiter({ now }) }) {
  const limit = bodyLimit({
    maxSize: MAX_INTEREST_BYTES,
    onError: (c) => c.json({ error: 'Verzoek te groot (max 16 KB)' }, 413),
  });

  app.post('/api/interest', limit, async (c) => {
    const key = String(c.get('user')?.email || 'onbekend');
    if (!limiter.allowed(key)) {
      c.header('retry-after', '600');
      return c.json({ error: 'Te veel inzendingen. Probeer het later opnieuw.' }, 429);
    }
    let body;
    try {
      body = await c.req.json();
    } catch {
      throw new InputError('Ongeldige JSON');
    }
    // Honeypot filled in: answer like a success, store nothing.
    if (isBot(body)) {
      limiter.hit(key);
      return c.json({ ok: true });
    }
    const clean = validateInterest(body);
    try {
      store.addInterest({ ...clean, createdAt: new Date(now()).toISOString() });
    } catch {
      // Deliberately without the error object: it could quote submitted values.
      console.error('interest: inzending kon niet opgeslagen worden');
      return c.json({ error: 'Serverfout, probeer het later opnieuw' }, 500);
    }
    limiter.hit(key);
    return c.json({ ok: true }, 201);
  });

  app.get('/api/interest/submissions', (c) => {
    c.header('cache-control', 'private, no-store');
    const rows = store.listInterest();
    if (c.req.query('format') === 'csv') {
      const day = new Date(now()).toISOString().slice(0, 10);
      return c.body(toCsv(rows), 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="interest-inzendingen-${day}.csv"`,
      });
    }
    return c.json({ count: rows.length, submissions: rows });
  });
}
