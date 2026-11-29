// Helpers voor het nettovermogen: welke delen (parts) er zijn en hoe ze heten.
// Geen DOM, zodat de servertests dit bestand rechtstreeks kunnen importeren.
// Schema: zie FINANCE.md (networth[].parts en het optionele accounts[]).

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Part-sleutels die geen rekening zijn (bv. `gekoppeld`: het verzamelde saldo van de
// gekoppelde bankrekeningen). Ze worden wel getekend, maar zijn niet kiesbaar in het formulier.
export const NOT_ACCOUNTS = new Set(['gekoppeld']);

// Kleuren per deel, in volgorde (CSS-variabelen uit style.css); daarna herhalen ze.
export const PART_COLORS = ['var(--s-spending)', 'var(--s-3)', 'var(--s-4)', 'var(--s-5)', 'var(--s-6)', 'var(--s-7)', 'var(--s-8)'];

/** Geldige accounts[]-items, op id (eerste wint). */
export function accountMap(accounts) {
  const map = new Map();
  if (!Array.isArray(accounts)) return map;
  for (const a of accounts) {
    if (isObj(a) && typeof a.id === 'string' && a.id && !map.has(a.id)) map.set(a.id, a);
  }
  return map;
}

/** Label voor een part-sleutel: accounts[].name, anders de sleutel zelf. */
export function partLabel(key, accounts) {
  const a = (accounts instanceof Map ? accounts : accountMap(accounts)).get(key);
  const name = a && typeof a.name === 'string' ? a.name.trim() : '';
  return name || String(key);
}

/** Extra uitleg (type · instelling) uit accounts[], of ''. */
export function partDetail(key, accounts) {
  const a = (accounts instanceof Map ? accounts : accountMap(accounts)).get(key);
  if (!a) return '';
  return [a.type, a.institution].filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()).join(' · ');
}

/**
 * Alle part-sleutels met minstens één getal in networth[].parts, ongeacht naam of aantal.
 * Volgorde: eerst zoals in accounts[], daarna in de volgorde waarin ze in de data opduiken.
 * Geeft [{ key, label, detail, color }].
 */
export function networthParts(networth, accounts) {
  const map = accountMap(accounts);
  const seen = new Set();
  for (const p of Array.isArray(networth) ? networth : []) {
    if (!isObj(p) || !isObj(p.parts)) continue;
    for (const [k, v] of Object.entries(p.parts)) {
      if (v !== null && v !== '' && Number.isFinite(Number(v))) seen.add(k);
    }
  }
  const order = [...[...map.keys()].filter((k) => seen.has(k)), ...[...seen].filter((k) => !map.has(k))];
  return order.map((key, i) => ({ key, label: partLabel(key, map), detail: partDetail(key, map), color: PART_COLORS[i % PART_COLORS.length] }));
}

/**
 * Rekeningen voor het invoerformulier (manuele rekeningen). Geeft [{ id, label, detail }].
 *  - accounts[] aanwezig: alleen items met source "manual". Heeft geen enkel item een
 *    `source`, dan tellen alle items (oudere export).
 *  - geen accounts[]: de unie van de sleutels in networth[].parts.
 * Sleutels uit NOT_ACCOUNTS (zoals `gekoppeld`) zijn nooit kiesbaar.
 */
export function manualAccounts(data) {
  const map = accountMap(data?.accounts);
  if (map.size) {
    const all = [...map.values()];
    const withSource = all.some((a) => 'source' in a);
    return all
      .filter((a) => (withSource ? a.source === 'manual' : true) && !NOT_ACCOUNTS.has(a.id))
      .map((a) => ({ id: a.id, label: partLabel(a.id, map), detail: partDetail(a.id, map) }));
  }
  const keys = new Set();
  for (const p of Array.isArray(data?.networth) ? data.networth : []) {
    if (isObj(p) && isObj(p.parts)) Object.keys(p.parts).forEach((k) => keys.add(k));
  }
  return [...keys].filter((k) => !NOT_ACCOUNTS.has(k)).map((id) => ({ id, label: partLabel(id, map), detail: '' }));
}
