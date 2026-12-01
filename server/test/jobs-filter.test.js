// Filters on /jobs (jobs/filter.js), with the TESTDATA fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_FILTERS, cleanJobs, countByCategory, countTourism, distinct, filterJobs, filtersToHash, parseFilters, sortJobs, townOptions,
} from '../../jobs/filter.js';
import { esc, tourismBadge, tourismReason, tourismWhy } from '../../jobs/render.js';

const data = JSON.parse(readFileSync(new URL('./fixtures/jobs-sample.json', import.meta.url), 'utf8'));
const jobs = cleanJobs(data.jobs);
const ids = (list) => list.map((j) => j.id);
const f = (o) => ({ ...DEFAULT_FILTERS, ...o });

test('cleanJobs drops items without title or http(s) URL', () => {
  assert.equal(jobs.length, 8);
  assert.deepEqual(cleanJobs([{ title: 'x', url: 'javascript:alert(1)' }, null, { url: 'https://a' }, { title: 'ok', url: 'https://a' }]).length, 1);
  assert.deepEqual(cleanJobs(undefined), []);
});

test('filter on category, town, distance and regional', () => {
  assert.equal(filterJobs(jobs, f({ cat: 'sales' })).length, 3);
  assert.deepEqual(ids(filterJobs(jobs, f({ town: 'Waregem' }))), ['brand-pulpe-www-franchise-be']);
  // 5 km: alleen Kortrijk (0 km) + de regionale franchise
  assert.deepEqual(ids(filterJobs(jobs, f({ km: 5 }))).sort(), ['test-franchise-regionaal', 'vdab-75041825', 'vdab-75094280', 'vdab-75127757', 'vdab-75148986']);
  assert.equal(filterJobs(jobs, f({ km: 5, regional: false })).length, 4);
  assert.equal(filterJobs(jobs, f({ km: 0, regional: false })).length, 4); // 0.0 km telt mee
  assert.equal(filterJobs(jobs, f({ cat: 'horeca-franchise', regional: false })).length, 1);
});

test('search, contract and source', () => {
  assert.equal(filterJobs(jobs, f({ q: 'ACCOUNTMANAGER' })).length, 2);
  assert.equal(filterJobs(jobs, f({ q: 'bright' })).length, 1);
  assert.equal(filterJobs(jobs, f({ contract: 'Interim' })).length, 1);
  assert.equal(filterJobs(jobs, f({ source: 'Franchise.be' })).length, 1);
});

test('default sort: newest first, jobs without date last (issue #31)', () => {
  assert.equal(DEFAULT_FILTERS.sort, 'nieuw');
  const dates = sortJobs(jobs).map((j) => j.date_posted);
  assert.deepEqual(sortJobs(jobs).map((j) => j.id), sortJobs(jobs, 'nieuw').map((j) => j.id));
  assert.equal(sortJobs(jobs)[0].id, 'test-sales-menen'); // 29/11, de nieuwste
  const dated = dates.filter(Boolean);
  assert.deepEqual(dated, dated.slice().sort().reverse()); // aflopend
  assert.deepEqual(dates.slice(dated.length), dates.filter((d) => d === null)); // zonder datum achteraan
  const mini = [
    { id: 'geen', title: 'A', date_posted: null },
    { id: 'oud', title: 'B', date_posted: '2026-11-01T09:00:00+01:00' },
    { id: 'nieuw', title: 'C', date_posted: '2026-11-30T09:00:00+01:00' },
  ];
  assert.deepEqual(sortJobs(mini).map((j) => j.id), ['nieuw', 'oud', 'geen']);
  assert.deepEqual(sortJobs(mini, DEFAULT_FILTERS.sort).map((j) => j.id), ['nieuw', 'oud', 'geen']);
});

test('sorting', () => {
  const byDist = sortJobs(jobs, 'afstand');
  assert.equal(byDist.at(-1).id, 'test-franchise-regionaal'); // zonder afstand achteraan
  assert.equal(byDist[0].distance_km, 0);
  assert.equal(sortJobs(jobs, 'nieuw')[0].id, 'test-sales-menen');
  assert.equal(sortJobs(jobs, 'titel')[0].title, 'Administratief Bediende');
});

test('town options, distinct values and counts', () => {
  const towns = townOptions(jobs);
  assert.deepEqual(towns.map((t) => t.name), ['Kortrijk', 'Menen', 'Izegem', 'Waregem', 'West-Vlaanderen']);
  assert.equal(towns[0].count, 4);
  assert.equal(towns.at(-1).distance_km, null);
  assert.deepEqual(distinct(jobs, 'source'), ['Franchise.be', 'Testbron', 'VDAB']);
  assert.deepEqual(countByCategory(jobs), { administratie: 3, sales: 3, 'horeca-franchise': 2 });
});

test('filters survive a round trip through the URL hash', () => {
  const want = f({ cat: 'sales', town: 'Sint-Eloois-Vijve', km: 7, regional: false, q: 'a&b', sort: 'titel' });
  assert.deepEqual(parseFilters(filtersToHash(want)), want);
  assert.equal(filtersToHash(DEFAULT_FILTERS), '');
  assert.deepEqual(parseFilters('#cat=retail&km=99&sort=x'), DEFAULT_FILTERS); // ongeldig -> standaard, km begrensd
  assert.equal(parseFilters('#km=-3').km, 0);
  // sorteren: zonder sort= is nieuwste eerst de standaard, #sort=afstand blijft werken
  assert.equal(parseFilters('').sort, 'nieuw');
  assert.equal(parseFilters('#cat=sales').sort, 'nieuw');
  assert.equal(parseFilters('#sort=afstand').sort, 'afstand');
  assert.equal(filtersToHash(f({ sort: 'afstand' })), '#sort=afstand');
  assert.equal(filtersToHash(f({ sort: 'nieuw' })), '');
  for (const sort of ['nieuw', 'afstand', 'titel']) assert.equal(parseFilters(filtersToHash(f({ sort }))).sort, sort);
});

test('tourism toggle: default off = all jobs, on = only toerisme: true, via #toerisme=1', () => {
  assert.equal(DEFAULT_FILTERS.toerisme, false);
  assert.equal(filterJobs(jobs, f({})).length, 8);
  assert.deepEqual(ids(filterJobs(jobs, f({ toerisme: true }))), ['test-onthaal-izegem']);
  assert.equal(countTourism(jobs), 1);
  assert.equal(filterJobs(jobs, f({ toerisme: true, cat: 'sales' })).length, 0);
  // missing field (old feed) or non-boolean "true" never counts
  assert.equal(filterJobs([{ title: 'a', url: 'https://a' }, { title: 'b', url: 'https://b', toerisme: 'true' }], f({ toerisme: true })).length, 0);

  assert.equal(filtersToHash(f({ toerisme: true })), '#toerisme=1');
  assert.equal(parseFilters('#toerisme=1').toerisme, true);
  assert.equal(parseFilters('#toerisme=0').toerisme, false);
  assert.equal(parseFilters('#toerisme=ja').toerisme, false);
  const want = f({ toerisme: true, cat: 'administratie', km: 12 });
  assert.deepEqual(parseFilters(filtersToHash(want)), want);
});

test('tourism badge and snippet render escaped', () => {
  assert.equal(tourismBadge({ toerisme: false, toerisme_snippet: null }), '');
  assert.equal(tourismBadge({ toerisme: 'true' }), '');
  assert.equal(tourismWhy({ toerisme: true, toerisme_snippet: null }), '');
  const evil = { toerisme: true, toerisme_snippet: '<img src=x onerror=alert(1)> "hotel" & \'reis\'' };
  const badge = tourismBadge(evil);
  assert.match(badge, /class="tag toerisme"/);
  assert.match(badge, />Toerisme</);
  assert.doesNotMatch(badge, /<img|"hotel"/);
  assert.match(badge, /&lt;img src=x onerror=alert\(1\)&gt; &quot;hotel&quot; &amp; &#39;reis&#39;/);
  const why = tourismWhy(evil);
  assert.doesNotMatch(why, /<img/);
  assert.match(why, /&lt;img/);
  assert.equal(esc('<a href="x">'), '&lt;a href=&quot;x&quot;&gt;');
});

test('tourism reason (issue #33) on badge and snippet; missing or unknown reason (older feed) is tolerated', () => {
  for (const r of ['ervaring', 'diploma', 'affiniteit', 'hotel']) {
    const j = { toerisme: true, toerisme_snippet: 'Titel: Hotel receptionist', toerisme_reden: r };
    assert.equal(tourismReason(j), r);
    assert.match(tourismBadge(j), new RegExp(`>Toerisme · ${r}<`));
    assert.match(tourismWhy(j), new RegExp(`Toerisme \\(${r}\\):`));
  }
  const old = { toerisme: true, toerisme_snippet: 'Ervaring in het toerisme' };
  assert.equal(tourismReason(old), '');
  assert.match(tourismBadge(old), />Toerisme</);
  assert.match(tourismWhy(old), />Toerisme:</);
  const evil = { toerisme: true, toerisme_snippet: 'x', toerisme_reden: '<img src=x>' };
  assert.equal(tourismReason(evil), '');
  assert.doesNotMatch(tourismBadge(evil) + tourismWhy(evil), /<img/);
  assert.equal(tourismReason({ toerisme: true, toerisme_reden: 'toString' }), '');
  assert.equal(tourismBadge({ toerisme: false, toerisme_reden: 'hotel' }), '');
});
