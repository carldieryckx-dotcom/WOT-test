// Manual balances for /finance (FINANCE.md): validation and the in-memory merge
// of the SQLite rows over the export file. Never log amounts or file contents.

import { isDate, InputError } from './validate.js';

export const MAX_BALANCES = 100;
const MAX_ID = 100;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_AMOUNT = 1e12;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => v !== null && v !== '' && Number.isFinite(Number(v));

/**
 * Account ids that accept a manual balance: only accounts[].id with source === "manual".
 * Bank accounts (source "bank"), the part key `gekoppeld` and any other parts key are refused.
 */
export function manualAccountIds(data) {
  const ids = new Set();
  if (!isObj(data) || !Array.isArray(data.accounts)) return ids;
  for (const a of data.accounts) {
    if (isObj(a) && a.source === 'manual' && typeof a.id === 'string' && a.id) ids.add(a.id);
  }
  return ids;
}

/**
 * Validates one balance { account_id, date, amount }. The error messages name the
 * field only, never the submitted value.
 */
export function validateBalance(b, known) {
  if (!isObj(b)) throw new InputError('Verwacht een object { account_id, date, amount }');
  const id = typeof b.account_id === 'string' ? b.account_id.trim() : '';
  if (!id) throw new InputError('account_id ontbreekt');
  if (id.length > MAX_ID || CONTROL.test(id)) throw new InputError('account_id is ongeldig');
  if (known && !known.has(id)) throw new InputError('account_id is geen manuele rekening');
  if (!isDate(b.date)) throw new InputError('date moet JJJJ-MM-DD zijn');
  if (typeof b.amount !== 'number' || !Number.isFinite(b.amount) || Math.abs(b.amount) > MAX_AMOUNT) {
    throw new InputError('amount moet een getal zijn (euro)');
  }
  return { account_id: id, date: b.date, amount: Math.round(b.amount * 100) / 100 };
}

/** Body: one balance or an array of balances (max MAX_BALANCES). */
export function validateBalances(body, known) {
  const list = Array.isArray(body) ? body : [body];
  if (!list.length) throw new InputError('Geen saldi ontvangen');
  if (list.length > MAX_BALANCES) throw new InputError(`Maximaal ${MAX_BALANCES} saldi per verzoek`);
  return list.map((b) => validateBalance(b, known));
}

/**
 * Merges manual balances over the parsed export (in memory, returns a new object).
 *
 * Rules (FINANCE.md, "Merge"):
 *  - Per account per month (date cut to YYYY-MM) only the row with the latest `date`
 *    counts (same date: latest `updated_at`).
 *  - That row replaces parts[account_id] of that month when the file has no value for it,
 *    or when its `updated_at` is later than the file's `updated` (missing/invalid
 *    `updated` counts as older).
 *  - total' = total - old part + new part, so the rest outside `parts` stays.
 *  - A month without a networth[] item gets a new item with estimated: true. Its parts and total
 *    are copied from the latest earlier month (so `gekoppeld` and the rest outside parts stay and
 *    the chart shows no false drop); the manual balances then replace their parts as above.
 *    Without an earlier month it starts from { total: 0, parts: {} }.
 */
export function mergeManualBalances(data, rows) {
  if (!isObj(data) || !Array.isArray(rows) || !rows.length) return data;
  const fileTime = Date.parse(data.updated);

  const latest = new Map();
  for (const r of rows) {
    const month = String(r.date).slice(0, 7);
    const key = `${month}\u0000${r.account_id}`;
    const cur = latest.get(key);
    if (!cur || r.date > cur.date || (r.date === cur.date && r.updated_at > cur.updated_at)) latest.set(key, { ...r, month });
  }

  const networth = Array.isArray(data.networth)
    ? data.networth.map((p) => (isObj(p) ? { ...p, ...(isObj(p.parts) ? { parts: { ...p.parts } } : {}) } : p))
    : [];
  const byMonth = new Map();
  networth.forEach((p) => { if (isObj(p) && typeof p.month === 'string' && !byMonth.has(p.month)) byMonth.set(p.month, p); });

  // Latest month before `month` (export or already created), for carrying values forward.
  const previous = (month) => {
    let best;
    for (const [m, p] of byMonth) if (m < month && (!best || m > best.month)) best = p;
    return best;
  };

  const created = new Set();
  // In month order, so a created month copies an earlier month after its own merge.
  const ordered = [...latest.values()].sort((a, b) => a.month.localeCompare(b.month));
  for (const r of ordered) {
    let item = byMonth.get(r.month);
    if (!item) {
      const prev = previous(r.month);
      item = {
        month: r.month,
        total: prev && finite(prev.total) ? Number(prev.total) : 0,
        estimated: true,
        parts: prev && isObj(prev.parts) ? { ...prev.parts } : {},
      };
      byMonth.set(r.month, item);
      networth.push(item);
      created.add(item);
    }
    if (!isObj(item.parts)) item.parts = {};
    const old = item.parts[r.account_id];
    const fileHas = finite(old);
    // A carried-forward value is an estimate: the manual balance always replaces it.
    const newer = created.has(item) || Number.isNaN(fileTime) || Date.parse(r.updated_at) > fileTime;
    if (fileHas && !newer) continue;
    if (finite(item.total)) {
      item.total = Math.round((Number(item.total) - (fileHas ? Number(old) : 0) + r.amount) * 100) / 100;
    }
    item.parts[r.account_id] = r.amount;
  }
  if (created.size) networth.sort((a, b) => String(a?.month ?? '').localeCompare(String(b?.month ?? '')));
  return { ...data, networth };
}
