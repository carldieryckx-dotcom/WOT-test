// Source adapters for the /jobs scraper (JOBS.md). Pure mapping functions here, the
// network loop lives in scripts/scrape-jobs.js. No logins, no secrets.

import { classifyTitle, isHorecaFranchise, normalize } from './classify.js';
import { brusselsIso, slugify, ORIGIN } from './feed.js';
import { lookupPlace, placesInText } from './places.js';
import { applyTourism } from './tourism.js';

/* ---------------- VDAB ---------------- */

export const VDAB = {
  base: 'https://www.vdab.be',
  searchPath: '/rest/vindeenjob/v4/vacatureLight/zoek',
  detailPath: (id) => `/rest/vindeenjob/v4/vacatures/${encodeURIComponent(id)}`,
  // Angular shell that loads main-*.js; the public header constant lives in that bundle.
  shellPath: '/vindeenjob/vacatures',
  pageSize: 100,
};

// Search terms per category. VDAB's full-text search is broad; the title classifier decides.
export const VDAB_KEYWORDS = {
  administratie: [
    'administratief', 'administratie', 'administratief bediende', 'secretariaat', 'receptie', 'onthaal',
    'office manager', 'boekhouding', 'management assistant', 'dossierbeheerder', 'backoffice', 'klantendienst',
    'facturatie', 'payroll', 'order desk',
  ],
  sales: [
    'sales', 'account manager', 'accountmanager', 'key account', 'vertegenwoordiger', 'commercieel',
    'business developer', 'verkoper binnendienst', 'verkoper buitendienst', 'technisch commercieel', 'inside sales',
    'verkoopadviseur',
  ],
  'horeca-franchise': ['franchise', 'franchisenemer', 'uitbater horeca', 'zaakvoerder horeca'],
};

/** Request body for the public VDAB search (same shape as the vindeenjob frontend). */
export function vdabSearchBody(trefwoord, pagina, pageSize = VDAB.pageSize) {
  return {
    criteria: {
      trefwoord,
      locatieCriteria: {
        geoLocatie: { latitude: ORIGIN.lat, longitude: ORIGIN.lon },
        straalInKilometer: ORIGIN.radius_km,
      },
    },
    pagina,
    paginaGrootte: pageSize,
    zoekmodus: 'C2',
  };
}

/** Extracts the public `vej-key-monitor` constant from the VDAB frontend bundle text. */
export function extractVdabKey(bundle) {
  const m = /vej-key-monitor[`'"]\s*,\s*[`'"]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[`'"]/i.exec(String(bundle || ''));
  return m ? m[1] : null;
}

/** URLs of main-*.js bundles in the VDAB shell HTML. */
export function vdabBundleUrls(html, base = VDAB.base) {
  const urls = new Set();
  for (const m of String(html || '').matchAll(/src="([^"]*\/main-[A-Za-z0-9_-]+\.js)"/g)) urls.add(new URL(m[1], base).href);
  return [...urls];
}

/**
 * Maps one VDAB search result to a job, or returns { skip: reason }.
 * The location filter of VDAB is not trusted: the town must be in our list and ≤ 20 km.
 */
export function vdabToJob(r, scrapedAt) {
  const id = r?.id?.id;
  const title = String(r?.vacaturefunctie?.naam || '').trim();
  if (!id || !title) return { skip: 'onvolledig' };
  if (r.gesloten) return { skip: 'gesloten' };
  const category = classifyTitle(title);
  if (!category) return { skip: 'categorie' };
  const place = lookupPlace(r.tewerkstellingsLocatieRegioOfAdres);
  if (!place) return { skip: 'locatie' };
  if (place.distance_km > ORIGIN.radius_km) return { skip: 'afstand' };
  // Title only here; scrape-jobs.js refines it with the detail text it already fetches for the existence check.
  return {
    job: applyTourism({
      id: `vdab-${id}`,
      title,
      company: String(r.vacatureBedrijfsnaam || '').trim() || 'Onbekend',
      location: place.name,
      distance_km: place.distance_km,
      category,
      contract_type: r.vacaturefunctie?.arbeidscircuitLijn || null,
      source: 'VDAB',
      url: `${VDAB.base}/vindeenjob/vacatures/${id}/${slugify(title) || 'vacature'}`,
      date_posted: brusselsIso(r.eerstePublicatieDatum),
      scraped_at: scrapedAt,
    }),
  };
}

/** True when a VDAB detail response says the vacancy is still open. */
export function vdabDetailActive(detail) {
  if (!detail || typeof detail !== 'object') return false;
  if (detail.gesloten === true) return false;
  return detail.status === undefined || detail.status === 'ACTIEF';
}

/* ---------------- Franchise.be ---------------- */

export const FRANCHISE_BE = {
  base: 'https://www.franchise.be',
  searchPath: '/api/search/ontags',
  take: 500,
};

/** Canonical https://www.franchise.be URL for an item. */
export function franchiseUrl(u) {
  try {
    const url = new URL(u, FRANCHISE_BE.base);
    return `${FRANCHISE_BE.base}${url.pathname.toLowerCase().replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** Location for a regional opportunity: nearest town named in the text within the radius, else the region. */
export function regionalPlace(text, region = 'West-Vlaanderen') {
  const hit = placesInText(text).filter((p) => p.distance_km <= ORIGIN.radius_km).sort((a, b) => a.distance_km - b.distance_km)[0];
  return hit ? { location: hit.name, distance_km: hit.distance_km } : { location: region, distance_km: null };
}

/** Maps one Franchise.be search item to a job, or returns { skip: reason }. */
export function franchiseToJob(item, scrapedAt) {
  if (!item || item.DocType !== 'franchiseDetail') return { skip: 'geen formule' };
  if (String(item.Published).toLowerCase() === 'false') return { skip: 'niet gepubliceerd' };
  if (!isHorecaFranchise(item)) return { skip: 'sector of regio' };
  const name = String(item.Name || item.NodeName || '').trim();
  const url = franchiseUrl(item.Url);
  if (!name || !url) return { skip: 'onvolledig' };
  const takeOver = String(item.IsTakeOver).toLowerCase() === 'true';
  const { location, distance_km } = regionalPlace(item.Description);
  const where = location === 'West-Vlaanderen' ? '' : ` (o.a. ${location})`;
  return {
    job: applyTourism({
      id: `franchisebe-${slugify(name)}`,
      title: `${takeOver ? 'Overname horecazaak' : 'Franchisenemer-uitbater'} — ${name}${where}`,
      company: name,
      location,
      distance_km,
      category: 'horeca-franchise',
      contract_type: takeOver ? 'Overname (franchise)' : 'Zelfstandige activiteit (franchise)',
      source: 'Franchise.be',
      url,
      date_posted: null,
      scraped_at: scrapedAt,
    }, item.Description),
  };
}

/* ---------------- Merkpagina's ---------------- */

// Public brand pages that recruit franchisees. Only kept when reachable (HTTP 200) and allowed by robots.txt.
export const BRAND_PAGES = [
  { company: 'Barouche', url: 'https://barouche.be/franchise' },
  { company: 'Kingribs', url: 'https://www.kingribs.be/franchise' },
];

export function brandToJob(brand, scrapedAt, text = '') {
  const { location, distance_km } = regionalPlace(text);
  return applyTourism({
    id: `brand-${slugify(brand.company)}`,
    title: `Franchisenemer-uitbater — ${brand.company}`,
    company: brand.company,
    location,
    distance_km,
    category: 'horeca-franchise',
    contract_type: 'Zelfstandige activiteit (franchise)',
    source: 'Merkpagina',
    url: brand.url,
    date_posted: null,
    scraped_at: scrapedAt,
  }, text);
}

/* ---------------- Niet gescrapet ---------------- */

// Sources that failed or are forbidden; never forced (no logins, robots.txt respected).
export const SKIPPED_SOURCES = [
  { name: 'Jobat', url: 'https://www.jobat.be', status: 'skipped', note: 'Cloudflare 403 in de eerste run; niet forceren' },
  { name: 'Indeed', url: 'https://be.indeed.com', status: 'skipped', note: 'Security Check 403; niet forceren' },
  { name: 'StepStone', url: 'https://www.stepstone.be', status: 'skipped', note: 'HTTP/2-fout en timeout in de eerste run' },
  { name: 'Jobs.be', url: 'https://www.jobs.be', status: 'skipped', note: 'TLS-fout in de eerste run' },
  { name: 'Talent.com', url: 'https://be.talent.com', status: 'skipped', note: 'robots.txt verbiedt /search-jobs/ en /api/' },
  { name: 'LinkedIn', url: 'https://www.linkedin.com', status: 'skipped', note: 'robots.txt verbiedt o.a. /jobs-guest/; geen login, niet crawlen' },
];

export { normalize };
