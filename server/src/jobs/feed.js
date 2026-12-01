// Shared helpers for the /jobs feed (JOBS.md): distance, dates, dedupe, CSV.

import { CATEGORIES, normalize } from './classify.js';
import { REASONS as TOURISM_REASONS } from './tourism.js';

export const ORIGIN = Object.freeze({
  city: 'Kortrijk',
  lat: 50.8276429,
  lon: 3.2659884,
  radius_km: 20,
  distance_method: 'haversine (hemelsbreed vanaf stadscentrum Kortrijk)',
});

/** Great-circle distance in km (haversine, R = 6371.0088 km). */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Distance from the origin, rounded to 0.1 km. */
export function distanceFromOrigin(lat, lon) {
  return Math.round(haversineKm(ORIGIN.lat, ORIGIN.lon, lat, lon) * 10) / 10;
}

/**
 * ISO-8601 in Europe/Brussels with offset, e.g. "2026-11-26T01:43:34+01:00".
 * Returns null for missing or invalid input.
 */
export function brusselsIso(input) {
  if (input === null || input === undefined || input === '') return null;
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Brussels', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(d).map((p) => [p.type, p.value]),
  );
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offMin = Math.round((local - Math.floor(d.getTime() / 1000) * 1000) / 60000);
  const sign = offMin >= 0 ? '+' : '-';
  const abs = Math.abs(offMin);
  const off = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${off}`;
}

/** URL slug: lower case, accents removed, non-alphanumerics to "-". */
export function slugify(s) {
  return normalize(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

const urlKey = (u) => {
  try {
    const url = new URL(u);
    return `${url.hostname.replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return String(u || '').toLowerCase();
  }
};
const tripleKey = (j) => [j.title, j.company, j.location].map(normalize).join('\u0000');

/** Dedupe on URL (host without www, path, case-insensitive) and on (title, company, location). First wins. */
export function dedupe(jobs) {
  const urls = new Set();
  const triples = new Set();
  const out = [];
  for (const j of jobs) {
    const u = urlKey(j.url);
    const t = tripleKey(j);
    if (urls.has(u) || triples.has(t)) continue;
    urls.add(u);
    triples.add(t);
    out.push(j);
  }
  return out;
}

export const JOB_FIELDS = ['id', 'title', 'company', 'location', 'distance_km', 'category', 'contract_type', 'source', 'url', 'date_posted', 'scraped_at', 'toerisme', 'toerisme_snippet', 'toerisme_reden'];

/** Max. length of `toerisme_snippet` (a short explanation, never the full vacancy text). */
export const SNIPPET_LIMIT = 200;

/** Problems with one job against the schema (empty array = valid). */
export function validateJob(j) {
  const errs = [];
  if (!j || typeof j !== 'object') return ['geen object'];
  for (const k of ['id', 'title', 'company', 'location', 'source', 'url', 'scraped_at']) {
    if (typeof j[k] !== 'string' || !j[k]) errs.push(`${k} ontbreekt`);
  }
  if (!(j.distance_km === null || (typeof j.distance_km === 'number' && Number.isFinite(j.distance_km)))) errs.push('distance_km moet een getal of null zijn');
  if (typeof j.distance_km === 'number' && j.distance_km > ORIGIN.radius_km) errs.push('distance_km buiten de straal');
  if (!CATEGORIES.includes(j.category)) errs.push('category ongeldig');
  if (!(j.contract_type === null || typeof j.contract_type === 'string')) errs.push('contract_type moet tekst of null zijn');
  if (!(j.date_posted === null || (typeof j.date_posted === 'string' && !Number.isNaN(Date.parse(j.date_posted))))) errs.push('date_posted moet ISO-8601 of null zijn');
  if (typeof j.url === 'string' && !/^https:\/\//.test(j.url)) errs.push('url moet https zijn');
  if (typeof j.toerisme !== 'boolean') errs.push('toerisme moet true of false zijn');
  if (!(j.toerisme_snippet === null || (typeof j.toerisme_snippet === 'string' && j.toerisme_snippet.length <= SNIPPET_LIMIT))) errs.push('toerisme_snippet moet korte tekst of null zijn');
  if (j.toerisme === false && j.toerisme_snippet !== null) errs.push('toerisme_snippet hoort null te zijn zonder toerisme');
  // toerisme_reden (issue #33): optional for older feeds; when present one of TOURISM_REASONS, or null without toerisme.
  if (j.toerisme_reden !== undefined) {
    if (!(j.toerisme_reden === null || TOURISM_REASONS.includes(j.toerisme_reden))) errs.push('toerisme_reden ongeldig');
    if (j.toerisme === false && j.toerisme_reden !== null) errs.push('toerisme_reden hoort null te zijn zonder toerisme');
  }
  return errs;
}

/** Builds the feed object: jobs sorted by category, distance, newest first. */
export function buildFeed(jobs, { scrapedAt, sources = [] } = {}) {
  const sorted = jobs.slice().sort((a, b) =>
    CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category)
    || (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity)
    || String(b.date_posted ?? '').localeCompare(String(a.date_posted ?? ''))
    || a.title.localeCompare(b.title));
  const counts = { total: sorted.length };
  for (const c of CATEGORIES) counts[c] = sorted.filter((j) => j.category === c).length;
  return { scraped_at: scrapedAt, origin: { ...ORIGIN }, categories: [...CATEGORIES], counts, sources, jobs: sorted };
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formulas; quote when needed.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** CSV (comma-separated, header row, UTF-8) with the schema fields. */
export function toCsv(jobs) {
  const lines = [JOB_FIELDS.join(',')];
  for (const j of jobs) lines.push(JOB_FIELDS.map((k) => csvCell(j[k])).join(','));
  return `${lines.join('\n')}\n`;
}
