#!/usr/bin/env node
// Rebuilds the /jobs feed (JOBS.md). Stateless: no login, no session, no secrets, no cache.
//
//   node scripts/scrape-jobs.js [--out FILE] [--csv FILE|--no-csv] [--no-verify]
//                               [--max-pages N] [--delay MS] [--dry-run]
//
//   --out        JSON output (default: $JOBS_FILE or /var/lib/jobs/jobs.json)
//   --csv        CSV output (default: same folder as --out, jobs.csv)
//   --no-verify  skip the existence check per vacancy (VDAB detail API, HTTP 200 for the rest);
//                VDAB jobs are then only scanned for tourism experience on their title
//   --max-pages  max. result pages per VDAB search term (default 20, 100 results per page)
//   --delay      pause before every request in ms (default 500)
//   --dry-run    print counts and the sources report, write nothing
//
// Optional env: VDAB_KEY_MONITOR overrides the public frontend header constant; without it the
// value is read from the live VDAB bundle on every run.
//
// robots.txt is checked for every host and path, also for every redirect hop; forbidden or unreachable sources are skipped
// and listed in `sources` of the output, never forced.

import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildFeed, brusselsIso, dedupe, toCsv, validateJob } from '../src/jobs/feed.js';
import { isAllowed, parseRobots } from '../src/jobs/robots.js';
import { applyTourism, vdabDetailText } from '../src/jobs/tourism.js';
import {
  BRAND_PAGES, FRANCHISE_BE, SKIPPED_SOURCES, VDAB, VDAB_KEYWORDS,
  brandToJob, extractVdabKey, franchiseToJob, vdabBundleUrls, vdabDetailActive, vdabSearchBody, vdabToJob,
} from '../src/jobs/sources.js';

const DEFAULT_OUT = '/var/lib/jobs/jobs.json';
const USER_AGENT = 'Mozilla/5.0 (compatible; jobs-overzicht/1.0; private, non-commercial)';
const ROBOTS_AGENT = 'jobs-overzicht';
const STALE_PAGES = 2;
const CONCURRENCY = 2; // max. parallel requests per source (existence checks)
const FORBIDDEN_DIRS = new Set(['build', 'dist', 'out', '.cache']);

function parseArgs(argv) {
  const opts = { out: process.env.JOBS_FILE || DEFAULT_OUT, csv: undefined, verify: true, maxPages: 20, delay: 500, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} verwacht een waarde`);
      return v;
    };
    if (a === '--out') opts.out = next();
    else if (a === '--csv') opts.csv = next();
    else if (a === '--no-csv') opts.csv = null;
    else if (a === '--no-verify') opts.verify = false;
    else if (a === '--max-pages') opts.maxPages = Math.max(1, Number.parseInt(next(), 10) || 1);
    else if (a === '--delay') opts.delay = Math.max(0, Number.parseInt(next(), 10) || 0);
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else throw new Error(`Onbekende optie: ${a}`);
  }
  if (opts.csv === undefined) opts.csv = path.join(path.dirname(opts.out), 'jobs.csv');
  for (const file of [opts.out, opts.csv].filter(Boolean)) {
    const bad = path.resolve(file).split(path.sep).find((d) => FORBIDDEN_DIRS.has(d));
    if (bad) throw new Error(`Uitvoer niet in een map "${bad}" (${file})`);
  }
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.error('[jobs]', ...a);

/* ---------------- HTTP met robots.txt ---------------- */

const robotsCache = new Map();
const DENY_ALL = parseRobots('User-agent: *\nDisallow: /');
async function robotsFor(origin) {
  if (robotsCache.has(origin)) return robotsCache.get(origin);
  let entry = { rules: [] };
  try {
    const res = await fetch(`${origin}/robots.txt`, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(15000) });
    // 4xx: no robots.txt = everything allowed. 5xx/network: be careful and fetch nothing.
    if (res.ok) entry = { rules: parseRobots(await res.text(), ROBOTS_AGENT) };
    else if (res.status >= 500) entry = { rules: DENY_ALL, note: `robots.txt gaf HTTP ${res.status}` };
  } catch (e) {
    entry = { rules: DENY_ALL, note: `robots.txt niet bereikbaar (${e?.cause?.code || e?.name || 'fout'})` };
  }
  robotsCache.set(origin, entry);
  return entry;
}

class Blocked extends Error {}

const MAX_REDIRECTS = 5;

// Redirects are followed by hand so every hop (Location) is checked against robots.txt too.
async function http(url, { method = 'GET', headers = {}, body, delay = 0, retries = 2 } = {}) {
  let target = new URL(url);
  for (let hop = 0; ; hop++) {
    const robots = await robotsFor(target.origin);
    if (!isAllowed(robots.rules, target.pathname + target.search)) throw new Blocked(robots.note || `robots.txt verbiedt ${target.pathname}`);
    const res = await fetchOnce(target.href, { method, headers, body, delay, retries });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!location) return res;
    await res.body?.cancel();
    if (hop >= MAX_REDIRECTS) throw new Error(`Te veel redirects (${url})`);
    const next = new URL(location, target);
    if (next.protocol !== 'https:' && next.protocol !== 'http:') throw new Error(`Redirect naar ${next.protocol} geweigerd`);
    // 301/302/303 turn a POST into a GET without body (like browsers); 307/308 keep method and body.
    if (![307, 308].includes(res.status) && method !== 'GET' && method !== 'HEAD') {
      method = 'GET';
      body = undefined;
      headers = Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== 'content-type'));
    }
    // Never pass source-specific headers (e.g. vej-key-monitor) on to another host.
    if (next.origin !== target.origin) headers = {};
    target = next;
  }
}

async function fetchOnce(url, { method, headers, body, delay, retries }) {
  for (let attempt = 0; ; attempt++) {
    if (delay) await sleep(delay);
    try {
      const res = await fetch(url, {
        method,
        headers: { 'user-agent': USER_AGENT, accept: 'application/json, text/html;q=0.9, */*;q=0.5', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(30000),
      });
      if (res.status >= 500 && attempt < retries) {
        await res.body?.cancel();
        continue;
      }
      return res;
    } catch (e) {
      if (attempt >= retries) throw e;
    }
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  }));
  return out;
}

const errText = (e) => (e instanceof Blocked ? e.message : `${e?.name || 'Fout'}: ${e?.cause?.code || e?.message || e}`);

/* ---------------- VDAB ---------------- */

async function vdabKey(opts) {
  if (process.env.VDAB_KEY_MONITOR) return process.env.VDAB_KEY_MONITOR.trim();
  const shell = await http(`${VDAB.base}${VDAB.shellPath}`, { delay: opts.delay });
  if (!shell.ok) throw new Error(`VDAB-pagina gaf HTTP ${shell.status}`);
  for (const url of vdabBundleUrls(await shell.text())) {
    const res = await http(url, { delay: opts.delay });
    if (!res.ok) continue;
    const key = extractVdabKey(await res.text());
    if (key) return key;
  }
  throw new Error('vej-key-monitor niet gevonden in de VDAB-bundle (zet VDAB_KEY_MONITOR of pas extractVdabKey aan)');
}

async function scrapeVdab(opts, scrapedAt) {
  const report = { name: 'VDAB', url: `${VDAB.base}${VDAB.searchPath}`, status: 'ok', jobs: 0, requests: 0, skipped: {} };
  const jobs = new Map();
  let key;
  try {
    key = await vdabKey(opts);
  } catch (e) {
    return { jobs: [], report: { ...report, status: 'error', note: errText(e) } };
  }
  const headers = { 'vej-key-monitor': key, 'content-type': 'application/json' };
  const errors = [];
  for (const [cat, terms] of Object.entries(VDAB_KEYWORDS)) {
    for (const term of terms) {
      // Results are sorted by relevance: stop a term after STALE_PAGES pages without a new match.
      let stale = 0;
      for (let page = 0; page < opts.maxPages && stale < STALE_PAGES; page++) {
        let data;
        try {
          const res = await http(`${VDAB.base}${VDAB.searchPath}`, { method: 'POST', headers, body: vdabSearchBody(term, page), delay: opts.delay });
          report.requests++;
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          data = await res.json();
        } catch (e) {
          errors.push(`${cat}/${term} p${page}: ${errText(e)}`);
          if (e instanceof Blocked) return { jobs: [], report: { ...report, status: 'skipped', note: errText(e) } };
          break;
        }
        const list = Array.isArray(data?.resultaten) ? data.resultaten : [];
        const before = jobs.size;
        for (const r of list) {
          const { job, skip } = vdabToJob(r, scrapedAt);
          if (skip) report.skipped[skip] = (report.skipped[skip] || 0) + 1;
          else if (!jobs.has(job.id)) jobs.set(job.id, job);
        }
        stale = jobs.size > before ? 0 : stale + 1;
        if (list.length < VDAB.pageSize || (page + 1) * VDAB.pageSize >= (data?.totaalAantal ?? 0)) break;
      }
      log(`VDAB ${cat}/${term}: ${jobs.size} unieke kandidaten`);
    }
  }

  let list = [...jobs.values()];
  if (opts.verify) {
    let closed = 0;
    let unverified = 0;
    let tourism = 0;
    const keep = await mapLimit(list, CONCURRENCY, async (job) => {
      const id = job.id.replace(/^vdab-/, '');
      try {
        const res = await http(`${VDAB.base}${VDAB.detailPath(id)}`, { headers: { 'vej-key-monitor': key }, delay: opts.delay });
        report.requests++;
        if (res.status === 404 || res.status === 410) { closed++; return false; }
        if (!res.ok) { unverified++; return true; }
        const detail = await res.json();
        const active = vdabDetailActive(detail);
        if (!active) {
          closed++;
          return false;
        }
        // Same response, no extra request: scan the full vacancy text for tourism experience.
        // The text itself is never stored or logged, only the flag and a short snippet.
        applyTourism(job, vdabDetailText(detail));
        if (job.toerisme) tourism++;
        return true;
      } catch {
        unverified++;
        return true;
      }
    });
    list = list.filter((_, i) => keep[i]);
    report.verify = { method: 'GET /rest/vindeenjob/v4/vacatures/{id}', closed, unverified };
    report.toerisme = tourism;
  }
  if (errors.length) report.errors = errors.slice(0, 20);
  report.jobs = list.length;
  return { jobs: list, report };
}

/* ---------------- Franchise.be ---------------- */

async function urlOk(url, opts) {
  try {
    const res = await http(url, { delay: opts.delay });
    return res.ok;
  } catch {
    return false;
  }
}

async function scrapeFranchiseBe(opts, scrapedAt) {
  const report = { name: 'Franchise.be', url: `${FRANCHISE_BE.base}${FRANCHISE_BE.searchPath}`, status: 'ok', jobs: 0, requests: 0, skipped: {} };
  const found = [];
  try {
    for (let skip = 0, total = Infinity; skip < total; skip += FRANCHISE_BE.take) {
      const res = await http(`${FRANCHISE_BE.base}${FRANCHISE_BE.searchPath}?skip=${skip}&take=${FRANCHISE_BE.take}`, { delay: opts.delay });
      report.requests++;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const items = Array.isArray(data?.items) ? data.items : [];
      total = Number(data?.total) || 0;
      for (const item of items) {
        const { job, skip: why } = franchiseToJob(item, scrapedAt);
        if (why) report.skipped[why] = (report.skipped[why] || 0) + 1;
        else found.push(job);
      }
      // The API serves at most a window of 500 items (formulas come first, then news pages).
      if (!items.length) break;
    }
  } catch (e) {
    return { jobs: [], report: { ...report, status: e instanceof Blocked ? 'skipped' : 'error', note: errText(e) } };
  }
  let list = found;
  if (opts.verify) {
    const ok = await mapLimit(list, CONCURRENCY, (j) => urlOk(j.url, opts));
    report.verify = { method: 'HTTP 200', failed: ok.filter((x) => !x).length };
    list = list.filter((_, i) => ok[i]);
  }
  report.jobs = list.length;
  return { jobs: list, report };
}

/* ---------------- Merkpagina's ---------------- */

async function scrapeBrands(opts, scrapedAt) {
  const jobs = [];
  const reports = [];
  for (const brand of BRAND_PAGES) {
    const report = { name: `Merkpagina ${brand.company}`, url: brand.url, status: 'ok', jobs: 0 };
    try {
      const res = await http(brand.url, { delay: opts.delay });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
      jobs.push(brandToJob(brand, scrapedAt, text));
      report.jobs = 1;
    } catch (e) {
      report.status = e instanceof Blocked ? 'skipped' : 'error';
      report.note = errText(e);
    }
    reports.push(report);
  }
  return { jobs, reports };
}

/* ---------------- Uitvoer ---------------- */

async function writeAtomic(file, text) {
  await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, text, { mode: 0o640 });
  await rename(tmp, file);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Gebruik: node scripts/scrape-jobs.js [--out FILE] [--csv FILE|--no-csv] [--no-verify] [--max-pages N] [--delay MS] [--dry-run]');
    return;
  }
  const scrapedAt = brusselsIso(new Date());
  log(`start ${scrapedAt} → ${opts.dryRun ? '(dry-run)' : opts.out}`);

  const vdab = await scrapeVdab(opts, scrapedAt);
  const fr = await scrapeFranchiseBe(opts, scrapedAt);
  const brands = await scrapeBrands(opts, scrapedAt);

  // Order matters for dedupe: VDAB, then Franchise.be, then brand pages.
  const all = dedupe([...vdab.jobs, ...fr.jobs, ...brands.jobs]);
  const invalid = all.filter((j) => validateJob(j).length);
  const jobs = all.filter((j) => !validateJob(j).length);
  if (invalid.length) log(`${invalid.length} jobs weggelaten wegens schemafout`);

  const sources = [vdab.report, fr.report, ...brands.reports, ...SKIPPED_SOURCES];
  const feed = buildFeed(jobs, { scrapedAt, sources });
  log(`klaar: ${JSON.stringify(feed.counts)}`);
  for (const s of sources) log(`bron ${s.name}: ${s.status}${s.jobs !== undefined ? ` (${s.jobs})` : ''}${s.note ? ` – ${s.note}` : ''}`);

  if (!jobs.length) {
    // Never overwrite a good feed with an empty one (e.g. VDAB down or key rotated).
    log('geen enkele job gevonden: bestaand bestand blijft ongewijzigd');
    process.exitCode = 2;
    return;
  }
  if (opts.dryRun) {
    console.log(JSON.stringify({ counts: feed.counts, sources }, null, 2));
    return;
  }
  await writeAtomic(opts.out, `${JSON.stringify(feed, null, 2)}\n`);
  if (opts.csv) await writeAtomic(opts.csv, toCsv(feed.jobs));
  log(`geschreven: ${opts.out}${opts.csv ? ` en ${opts.csv}` : ''}`);
}

main().catch((e) => {
  log(`mislukt: ${e?.message || e}`);
  process.exitCode = 1;
});
