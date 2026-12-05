// SQLite storage (built-in node:sqlite, no native modules to compile).
//
// File: $DATA_DIR/data.sqlite (production: /var/lib/marathon/data.sqlite)
//   kv    – small key/value store; currently only the key `settings`
//   runs  – one row per run; UNIQUE(date, km_x100) skips duplicates on date + distance
//   manual_balances – manual account balances for /finance (FINANCE.md); one row per
//                     (account_id, date), POST /api/finance/balances upserts
//   clouds – public sky messages (server/src/clouds.js); rows older than 24 h are purged
//   cloud_nonces – used challenge tokens (single use), purged when expired
//   interest_submissions – answers from the Indie Group test page /interest (INTEREST.md,
//                     server/src/interest.js). Contains personal data (name, company, e-mail):
//                     lives only in this file on the server, never in git or the webroot.
//                     No IP address and no user agent are stored.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS runs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT    NOT NULL,             -- YYYY-MM-DD (local date of the run)
  km_x100    INTEGER NOT NULL,             -- distance in hundredths of a km (10 m)
  duration_s INTEGER NOT NULL,             -- duration in seconds
  avg_hr     INTEGER,                      -- average heart rate (optional)
  name       TEXT,
  notes      TEXT,
  source     TEXT    NOT NULL,             -- manual | bulk | gpx | drx
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (date, km_x100)
);
CREATE INDEX IF NOT EXISTS runs_date ON runs (date);
CREATE TABLE IF NOT EXISTS manual_balances (
  account_id TEXT NOT NULL,                -- accounts[].id or a networth[].parts key
  date       TEXT NOT NULL,                -- YYYY-MM-DD
  amount     REAL NOT NULL,                -- euro
  updated_at TEXT NOT NULL,                -- ISO timestamp (UTC) of the last write
  PRIMARY KEY (account_id, date)
);
CREATE TABLE IF NOT EXISTS clouds (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  message    TEXT    NOT NULL,
  visitor    TEXT    NOT NULL,             -- HMAC of the IP address, never the IP itself
  created_at INTEGER NOT NULL              -- epoch ms
);
CREATE INDEX IF NOT EXISTS clouds_created ON clouds (created_at);
CREATE TABLE IF NOT EXISTS cloud_nonces (
  nonce      TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL              -- epoch ms
);
CREATE TABLE IF NOT EXISTS interest_submissions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT    NOT NULL,             -- ISO timestamp (UTC)
  domains    TEXT    NOT NULL,             -- JSON: [{ id, topics: [..] }]
  blockers   TEXT    NOT NULL,             -- JSON: [id, ..]
  ambition   TEXT    NOT NULL,             -- groeien | investeren | beide
  budget     TEXT,
  timing     TEXT,
  name       TEXT    NOT NULL,
  company    TEXT    NOT NULL,
  email      TEXT    NOT NULL,
  role       TEXT,
  message    TEXT,
  consent    INTEGER NOT NULL              -- 1 = may be contacted
);
`;

export function openDb(dataDir) {
  let file = ':memory:';
  if (dataDir !== ':memory:') {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    file = path.join(dataDir, 'data.sqlite');
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return createStore(db);
}

const toRun = (row) =>
  row && {
    id: Number(row.id),
    date: row.date,
    km: Number(row.km_x100) / 100,
    movingTime: Number(row.duration_s),
    avgHr: row.avg_hr == null ? null : Number(row.avg_hr),
    name: row.name || null,
    notes: row.notes || null,
    source: row.source,
    createdAt: row.created_at,
  };

function createStore(db) {
  const q = {
    kvGet: db.prepare('SELECT value, expires_at FROM kv WHERE key = ?'),
    kvPut: db.prepare('INSERT INTO kv (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at'),
    kvDel: db.prepare('DELETE FROM kv WHERE key = ?'),
    insert: db.prepare(
      'INSERT INTO runs (date, km_x100, duration_s, avg_hr, name, notes, source) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (date, km_x100) DO NOTHING RETURNING *',
    ),
    byKey: db.prepare('SELECT * FROM runs WHERE date = ? AND km_x100 = ?'),
    list: db.prepare('SELECT * FROM runs WHERE date >= ? ORDER BY date DESC, id DESC'),
    del: db.prepare('DELETE FROM runs WHERE id = ?'),
    balPut: db.prepare(
      'INSERT INTO manual_balances (account_id, date, amount, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (account_id, date) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at',
    ),
    balList: db.prepare('SELECT account_id, date, amount, updated_at FROM manual_balances ORDER BY date, account_id'),
    cloudAdd: db.prepare('INSERT INTO clouds (name, message, visitor, created_at) VALUES (?, ?, ?, ?) RETURNING id, name, message, created_at'),
    cloudList: db.prepare('SELECT id, name, message, created_at FROM clouds WHERE created_at >= ? ORDER BY created_at DESC LIMIT 200'),
    cloudPurge: db.prepare('DELETE FROM clouds WHERE created_at < ?'),
    cloudDel: db.prepare('DELETE FROM clouds WHERE id = ?'),
    cloudByVisitor: db.prepare('SELECT created_at FROM clouds WHERE visitor = ? AND created_at >= ?'),
    cloudCount: db.prepare('SELECT COUNT(*) AS n FROM clouds WHERE created_at >= ?'),
    cloudText: db.prepare('SELECT 1 FROM clouds WHERE lower(message) = lower(?) AND created_at >= ? LIMIT 1'),
    nonceUse: db.prepare('INSERT INTO cloud_nonces (nonce, expires_at) VALUES (?, ?) ON CONFLICT (nonce) DO NOTHING'),
    noncePurge: db.prepare('DELETE FROM cloud_nonces WHERE expires_at < ?'),
    interestAdd: db.prepare(
      'INSERT INTO interest_submissions (created_at, domains, blockers, ambition, budget, timing, name, company, email, role, message, consent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
    ),
    interestList: db.prepare('SELECT * FROM interest_submissions ORDER BY id DESC'),
  };
  const toInterest = (r) => ({
    id: Number(r.id),
    createdAt: r.created_at,
    domains: JSON.parse(r.domains),
    blockers: JSON.parse(r.blockers),
    ambition: r.ambition,
    budget: r.budget ?? null,
    timing: r.timing ?? null,
    name: r.name,
    company: r.company,
    email: r.email,
    role: r.role ?? null,
    message: r.message ?? null,
    consent: Boolean(r.consent),
  });
  const toCloud = (r) => ({ id: Number(r.id), name: r.name, message: r.message, createdAt: Number(r.created_at) });

  /** Inserts one validated run. Returns { run, created }. A duplicate (date + distance) is skipped. */
  function addRun(r) {
    const kmX100 = Math.round(r.km * 100);
    const row = q.insert.get(r.date, kmX100, r.durationS, r.avgHr ?? null, r.name ?? null, r.notes ?? null, r.source);
    if (row) return { run: toRun(row), created: true };
    return { run: toRun(q.byKey.get(r.date, kmX100)), created: false };
  }

  return {
    db,
    getJson(key) {
      const row = q.kvGet.get(key);
      if (!row) return null;
      if (row.expires_at != null && Number(row.expires_at) < Date.now()) {
        q.kvDel.run(key);
        return null;
      }
      return JSON.parse(row.value);
    },
    putJson(key, value, ttlSeconds) {
      q.kvPut.run(key, JSON.stringify(value), ttlSeconds ? Date.now() + ttlSeconds * 1000 : null);
    },
    addRun,
    /** Inserts many runs in one transaction. Returns [{ run, created }] in the same order. */
    addRuns(list) {
      db.exec('BEGIN');
      try {
        const out = list.map(addRun);
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    /** Upserts validated balances in one transaction; updated_at = now (ISO, UTC). */
    putBalances(list, now = new Date()) {
      const at = now.toISOString();
      db.exec('BEGIN');
      try {
        for (const b of list) q.balPut.run(b.account_id, b.date, b.amount, at);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return list.map((b) => ({ account_id: b.account_id, date: b.date, updated_at: at }));
    },
    listBalances() {
      return q.balList.all().map((r) => ({ account_id: r.account_id, date: r.date, amount: Number(r.amount), updated_at: r.updated_at }));
    },
    listRuns(after = '0000-00-00') {
      return q.list.all(after).map(toRun);
    },
    deleteRun(id) {
      return Number(q.del.run(id).changes) > 0;
    },
    addCloud({ name, message, visitor, createdAt }) {
      return toCloud(q.cloudAdd.get(name, message, visitor, createdAt));
    },
    listClouds(since) {
      return q.cloudList.all(since).map(toCloud);
    },
    purgeClouds(before) {
      q.cloudPurge.run(before);
    },
    deleteCloud(id) {
      return Number(q.cloudDel.run(id).changes) > 0;
    },
    cloudsByVisitor(visitor, since) {
      return q.cloudByVisitor.all(visitor, since).map((r) => ({ createdAt: Number(r.created_at) }));
    },
    countCloudsSince(since) {
      return Number(q.cloudCount.get(since).n);
    },
    cloudTextExists(message, since) {
      return Boolean(q.cloudText.get(message, since));
    },
    /** Marks a challenge nonce as used. False when it was used before. */
    useCloudNonce(nonce, expiresAt, now) {
      q.noncePurge.run(now);
      return Number(q.nonceUse.run(nonce, expiresAt).changes) > 0;
    },
    /** Stores one validated interest submission (see interest.js). Returns its id. */
    addInterest(s) {
      const row = q.interestAdd.get(
        s.createdAt, JSON.stringify(s.domains), JSON.stringify(s.blockers), s.ambition, s.budget ?? null, s.timing ?? null,
        s.name, s.company, s.email, s.role ?? null, s.message ?? null, s.consent ? 1 : 0,
      );
      return Number(row.id);
    },
    /** All interest submissions, newest first. */
    listInterest() {
      return q.interestList.all().map(toInterest);
    },
    close() {
      db.close();
    },
  };
}
