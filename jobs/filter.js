// Filter- en sorteerlogica voor /jobs (JOBS.md). Puur, zonder DOM: ook getest in server/test.

export const CATEGORY_LABELS = {
  administratie: 'Administratie',
  sales: 'Sales',
  'horeca-franchise': 'Horeca-franchise',
};
export const MAX_KM = 20;
export const SORTS = ['nieuw', 'afstand', 'titel'];

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Alleen geldige jobs (object met titel en http(s)-URL); de rest wordt genegeerd. */
export function cleanJobs(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((j) => j && typeof j === 'object' && j.title && /^https?:\/\//i.test(String(j.url || '')));
}

export const DEFAULT_FILTERS = Object.freeze({ cat: '', town: '', km: MAX_KM, regional: true, toerisme: false, q: '', contract: '', source: '', sort: 'nieuw' });

/** Filters uit een hash/querystring ("#cat=sales&km=10"), met standaardwaarden en grenzen. */
export function parseFilters(str) {
  const p = new URLSearchParams(String(str || '').replace(/^[#?]/, ''));
  const f = { ...DEFAULT_FILTERS };
  if (p.has('cat') && (p.get('cat') === '' || CATEGORY_LABELS[p.get('cat')])) f.cat = p.get('cat');
  if (p.has('town')) f.town = p.get('town');
  if (p.has('km')) {
    const km = Number(p.get('km'));
    if (Number.isFinite(km)) f.km = Math.min(MAX_KM, Math.max(0, km));
  }
  if (p.has('regional')) f.regional = p.get('regional') !== '0';
  if (p.has('toerisme')) f.toerisme = p.get('toerisme') === '1';
  if (p.has('q')) f.q = p.get('q');
  if (p.has('contract')) f.contract = p.get('contract');
  if (p.has('source')) f.source = p.get('source');
  if (SORTS.includes(p.get('sort'))) f.sort = p.get('sort');
  return f;
}

/** Hash voor de filters; standaardwaarden blijven weg. */
export function filtersToHash(f) {
  const p = new URLSearchParams();
  for (const [k, def] of Object.entries(DEFAULT_FILTERS)) {
    const v = f[k];
    if (v === undefined || v === def) continue;
    p.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  }
  const s = p.toString();
  return s ? `#${s}` : '';
}

/**
 * Past de filters toe.
 * - cat: exacte categorie; town: exacte gemeente (location)
 * - km: maximale afstand; jobs zonder afstand (regionaal) alleen als `regional` aan staat
 * - toerisme: alleen jobs met `toerisme: true` (gevraagde ervaring in toerisme)
 * - q: zoekt in titel en bedrijf (accentongevoelig); contract en source: exact
 */
export function filterJobs(jobs, f = DEFAULT_FILTERS) {
  const q = norm(f.q);
  const km = Number.isFinite(Number(f.km)) ? Number(f.km) : MAX_KM;
  return jobs.filter((j) => {
    if (f.cat && j.category !== f.cat) return false;
    if (f.town && j.location !== f.town) return false;
    if (isNum(j.distance_km)) {
      if (j.distance_km > km) return false;
    } else if (!f.regional) return false;
    if (f.toerisme && j.toerisme !== true) return false;
    if (f.contract && (j.contract_type || '') !== f.contract) return false;
    if (f.source && j.source !== f.source) return false;
    if (q && !norm(`${j.title} ${j.company}`).includes(q)) return false;
    return true;
  });
}

const time = (j) => {
  const t = Date.parse(j.date_posted);
  return Number.isNaN(t) ? -Infinity : t;
};

/** Sorteert een kopie: nieuwste eerst (standaard; zonder datum achteraan), afstand (regionaal achteraan), of titel. */
export function sortJobs(jobs, sort = DEFAULT_FILTERS.sort) {
  const byTitle = (a, b) => String(a.title).localeCompare(String(b.title), 'nl');
  const dist = (j) => (isNum(j.distance_km) ? j.distance_km : Infinity);
  const list = jobs.slice();
  if (sort === 'afstand') return list.sort((a, b) => dist(a) - dist(b) || time(b) - time(a) || byTitle(a, b));
  if (sort === 'titel') return list.sort(byTitle);
  return list.sort((a, b) => time(b) - time(a) || dist(a) - dist(b) || byTitle(a, b));
}

/** Gemeenten met aantal en afstand, gesorteerd op afstand en dan naam (regionaal achteraan). */
export function townOptions(jobs) {
  const m = new Map();
  for (const j of jobs) {
    const name = String(j.location || '').trim();
    if (!name) continue;
    const cur = m.get(name) || { name, count: 0, distance_km: isNum(j.distance_km) ? j.distance_km : null };
    cur.count++;
    m.set(name, cur);
  }
  return [...m.values()].sort((a, b) =>
    (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity) || a.name.localeCompare(b.name, 'nl'));
}

/** Unieke, niet-lege waarden van een veld, alfabetisch. */
export function distinct(jobs, key) {
  return [...new Set(jobs.map((j) => j[key]).filter((v) => typeof v === 'string' && v))].sort((a, b) => a.localeCompare(b, 'nl'));
}

/** Aantal per categorie. */
export function countByCategory(jobs) {
  const out = Object.fromEntries(Object.keys(CATEGORY_LABELS).map((c) => [c, 0]));
  for (const j of jobs) if (j.category in out) out[j.category]++;
  return out;
}

/** Aantal jobs met gevraagde ervaring in toerisme. */
export function countTourism(jobs) {
  return jobs.filter((j) => j.toerisme === true).length;
}
