// Pure parts of the /jobs scraper (JOBS.md): classification, places, distance, robots.txt,
// mapping of source items, dedupe and CSV. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTitle, isHorecaFranchise } from '../src/jobs/classify.js';
import { allPlaces, lookupPlace, placesInText } from '../src/jobs/places.js';
import { ORIGIN, brusselsIso, buildFeed, dedupe, haversineKm, toCsv, validateJob } from '../src/jobs/feed.js';
import { isAllowed, parseRobots } from '../src/jobs/robots.js';
import {
  extractVdabKey, franchiseToJob, franchiseUrl, vdabBundleUrls, vdabDetailActive, vdabSearchBody, vdabToJob,
} from '../src/jobs/sources.js';

const AT = '2026-11-30T13:25:54+01:00';

test('haversine from Kortrijk: Waregem 13.4 km, Kortrijk 0', () => {
  assert.equal(lookupPlace('WAREGEM').distance_km, 13.4);
  assert.equal(lookupPlace('Kortrijk').distance_km, 0);
  // Kortrijk – Brussel is about 80 km
  const bxl = haversineKm(ORIGIN.lat, ORIGIN.lon, 50.8467, 4.3525);
  assert.ok(bxl > 75 && bxl < 80, String(bxl));
});

test('places: all within 20 km, the towns named in the issue are in', () => {
  for (const p of allPlaces()) assert.ok(p.distance_km <= 20, `${p.name} ${p.distance_km}`);
  for (const n of ['Waregem', 'Menen', 'Izegem', 'Roeselare', 'Tielt', 'Moeskroen']) assert.ok(lookupPlace(n), n);
  assert.equal(lookupPlace('MOUSCRON').name, 'Moeskroen');
  assert.equal(lookupPlace('8500 KORTRIJK').name, 'Kortrijk');
  assert.equal(lookupPlace('Sint-Eloois-Vijve').name, 'Sint-Eloois-Vijve');
  assert.equal(lookupPlace('Regio Kortrijk').name, 'Regio Kortrijk');
  assert.equal(lookupPlace('Regio Kortrijk').distance_km, 0);
  for (const n of ['GENT', 'Ieper', 'Oudenaarde', 'Kruisem', '', null]) assert.equal(lookupPlace(n), null, String(n));
});

test('places in free text', () => {
  assert.deepEqual(placesInText('Eerste doelregio o.a. Waregem.').map((p) => p.name), ['Waregem']);
  assert.deepEqual(placesInText('Wij zoeken een marketeer'), []); // geen "Marke" in "marketeer"
});

test('classification on title', () => {
  const cases = {
    'Allround administratief medewerker': 'administratief',
    'Administratief Bediende': 'administratie',
    'Onthaalmedewerker': 'administratie',
    'Boekhoudkundig medewerker': 'administratie',
    'Commercieel administratief bediende': 'administratie',
    'Onthaalouder': null,
    'Laborant receptie - Dag': null,
    'Boekhouder': null,
    'Accountant': null,
    'Technisch accountmanager | bedrijfswagen': 'sales',
    'Internal Accountmanager': 'sales',
    'Vertegenwoordiger bouwmaterialen': 'sales',
    'Commercieel medewerker binnendienst': 'sales',
    'Commercieel bediende': 'sales',
    'Sales Engineer Cooling': 'sales',
    'Monteur buitendienst industriële installaties': null,
    'Installateur met commerciële twist': null,
    'Winkelverkoper': null,
    'Verkoopmedewerker winkel': null,
    'Kassamedewerker': null,
    'Slager-verkoper': null,
    'Magazijnmedewerker': null,
    'Franchisenemer restaurant': 'horeca-franchise',
    'Uitbater frituur (franchise)': 'horeca-franchise',
    'Lasser': null,
  };
  for (const [title, want] of Object.entries(cases)) {
    const got = classifyTitle(title);
    assert.equal(got, want === 'administratief' ? 'administratie' : want, title);
  }
  // Franchise without horeca is not horeca-franchise.
  assert.notEqual(classifyTitle('Franchisenemer kapsalon'), 'horeca-franchise');
});

test('Franchise.be filter: HoReCa/Food in West-Vlaanderen or all of Belgium', () => {
  assert.equal(isHorecaFranchise({ SectorTags: 'HoReCa, Restaurant & Take Away', Region: 'Oost-Vlaanderen, West-Vlaanderen' }), true);
  assert.equal(isHorecaFranchise({ SectorTags: 'Food', Region: 'Heel België' }), true);
  assert.equal(isHorecaFranchise({ SectorTags: 'HoReCa', Region: 'Antwerpen, Limburg' }), false);
  assert.equal(isHorecaFranchise({ SectorTags: 'Retail', Region: 'West-Vlaanderen' }), false);
});

test('robots.txt: VDAB /rest/ allowed, /api/vindeenjob/ not; longest match and wildcards', () => {
  const rules = parseRobots(`# VDAB\nUser-agent: *\nDisallow: /api/vindeenjob/\nDisallow: /zoeken/\nDisallow: /index$\n\nUser-agent: other\nDisallow: /`);
  assert.equal(isAllowed(rules, '/rest/vindeenjob/v4/vacatureLight/zoek'), true);
  assert.equal(isAllowed(rules, '/api/vindeenjob/v4/x'), false);
  assert.equal(isAllowed(rules, '/index'), false);
  assert.equal(isAllowed(rules, '/index.html'), true);
  const talent = parseRobots('User-agent: *\nDisallow: /search-jobs/\nDisallow: /api/\nAllow: /api/public$');
  assert.equal(isAllowed(talent, '/search-jobs/?k=sales'), false);
  assert.equal(isAllowed(talent, '/api/public'), true);
  const abs = parseRobots('User-agent: *\nDisallow: https://www.franchise.be/umbraco/');
  assert.equal(isAllowed(abs, '/umbraco/x'), false);
  assert.equal(isAllowed(abs, '/api/search/ontags'), true);
  assert.equal(isAllowed(parseRobots('User-agent: *\nDisallow: /'), '/franchise'), false);
  assert.equal(isAllowed(parseRobots('User-agent: *\nDisallow:'), '/x'), true);
  assert.equal(isAllowed(parseRobots('User-agent: *\nDisallow: /*.pdf$'), '/a/b.pdf'), false);
});

test('VDAB: key from bundle, search body, mapping and detail check', () => {
  const bundle = 'x.headers.set(`vej-key-monitor`,`0000aaaa-1111-4222-8333-444455556666`),url:m';
  assert.equal(extractVdabKey(bundle), '0000aaaa-1111-4222-8333-444455556666');
  assert.equal(extractVdabKey('niets'), null);
  assert.deepEqual(vdabBundleUrls('<script src="https://www.vdab.be/webapps/vindeenjob/main-CRDYD4A3.js"></script>'),
    ['https://www.vdab.be/webapps/vindeenjob/main-CRDYD4A3.js']);
  const body = vdabSearchBody('sales', 2);
  assert.equal(body.criteria.locatieCriteria.straalInKilometer, 20);
  assert.equal(body.pagina, 2);

  const r = {
    id: { id: 75127757 }, gesloten: false, eerstePublicatieDatum: '2026-11-26T00:43:34Z',
    tewerkstellingsLocatieRegioOfAdres: 'KORTRIJK', vacatureBedrijfsnaam: 'Bright Plus',
    vacaturefunctie: { arbeidscircuitLijn: 'Vaste job', naam: 'Allround administratief medewerker' },
  };
  const { job } = vdabToJob(r, AT);
  assert.deepEqual(job, {
    id: 'vdab-75127757',
    title: 'Allround administratief medewerker',
    company: 'Bright Plus',
    location: 'Kortrijk',
    distance_km: 0,
    category: 'administratie',
    contract_type: 'Vaste job',
    source: 'VDAB',
    url: 'https://www.vdab.be/vindeenjob/vacatures/75127757/allround-administratief-medewerker',
    date_posted: '2026-11-26T01:43:34+01:00',
    scraped_at: AT,
    toerisme: false,
    toerisme_snippet: null,
    toerisme_reden: null,
  });
  assert.deepEqual(validateJob(job), []);
  assert.equal(vdabToJob({ ...r, tewerkstellingsLocatieRegioOfAdres: 'GENT' }, AT).skip, 'locatie');
  assert.equal(vdabToJob({ ...r, gesloten: true }, AT).skip, 'gesloten');
  assert.equal(vdabToJob({ ...r, vacaturefunctie: { naam: 'Winkelverkoper' } }, AT).skip, 'categorie');
  assert.equal(vdabToJob({ ...r, vacaturefunctie: { naam: 'Sales manager' } }, AT).job.contract_type, null);

  assert.equal(vdabDetailActive({ status: 'ACTIEF' }), true);
  assert.equal(vdabDetailActive({ status: 'AFGESLOTEN' }), false);
  assert.equal(vdabDetailActive(null), false);
});

test('Franchise.be mapping', () => {
  const item = {
    DocType: 'franchiseDetail', Published: 'True', Name: 'PULPE.', Url: 'https://franchise.be/pulpe', IsTakeOver: 'False',
    Region: 'Oost-Vlaanderen, West-Vlaanderen', SectorTags: 'HoReCa, Restaurant & Take Away',
    Description: 'Gezonde bowls; eerste doelregio o.a. Waregem.',
  };
  const { job } = franchiseToJob(item, AT);
  assert.equal(job.url, 'https://www.franchise.be/pulpe');
  assert.equal(job.location, 'Waregem');
  assert.equal(job.distance_km, 13.4);
  assert.equal(job.category, 'horeca-franchise');
  assert.equal(job.date_posted, null);
  assert.deepEqual(validateJob(job), []);

  const regional = franchiseToJob({ ...item, Description: 'Belgisch concept' }, AT).job;
  assert.equal(regional.location, 'West-Vlaanderen');
  assert.equal(regional.distance_km, null);
  assert.deepEqual(validateJob(regional), []);
  assert.equal(franchiseToJob({ ...item, IsTakeOver: 'True' }, AT).job.contract_type, 'Overname (franchise)');
  assert.equal(franchiseToJob({ ...item, DocType: 'newsPage' }, AT).skip, 'geen formule');
  assert.equal(franchiseToJob({ ...item, Region: 'Limburg' }, AT).skip, 'sector of regio');
  assert.equal(franchiseUrl('https://franchise.be/Kingribs'), 'https://www.franchise.be/kingribs');
});

test('dedupe on URL and on (title, company, location)', () => {
  const base = { title: 'Sales', company: 'A', location: 'Kortrijk', url: 'https://www.x.be/1' };
  const out = dedupe([
    base,
    { ...base, title: 'Iets anders', url: 'https://x.be/1/' }, // same URL (www, trailing slash)
    { ...base, url: 'https://x.be/2', title: 'SALES ', company: 'a' }, // same triple
    { ...base, url: 'https://x.be/3', title: 'Sales', location: 'Menen' },
  ]);
  assert.deepEqual(out.map((j) => j.url), ['https://www.x.be/1', 'https://x.be/3']);
});

test('feed counts, validation and CSV escaping', () => {
  const mk = (o) => ({ id: 'x', title: 'T', company: 'C', location: 'Kortrijk', distance_km: 1, category: 'sales', contract_type: null, source: 'S', url: 'https://x.be', date_posted: null, scraped_at: AT, toerisme: false, toerisme_snippet: null, toerisme_reden: null, ...o });
  const feed = buildFeed([mk({ id: 'a' }), mk({ id: 'b', category: 'administratie', distance_km: null })], { scrapedAt: AT });
  assert.deepEqual(feed.counts, { total: 2, administratie: 1, sales: 1, 'horeca-franchise': 0 });
  assert.equal(feed.origin.radius_km, 20);
  assert.equal(feed.jobs[0].category, 'administratie');

  assert.ok(validateJob(mk({ distance_km: 25 })).length);
  assert.ok(validateJob(mk({ category: 'retail' })).length);
  assert.ok(validateJob(mk({ url: 'javascript:alert(1)' })).length);
  assert.ok(validateJob(mk({ date_posted: 'gisteren' })).length);
  // toerisme: verplicht boolean; snippet null of korte tekst, en alleen bij toerisme
  assert.deepEqual(validateJob(mk({ toerisme: true, toerisme_snippet: 'Ervaring in het toerisme' })), []);
  assert.deepEqual(validateJob(mk({ toerisme: true, toerisme_snippet: null })), []);
  assert.ok(validateJob(mk({ toerisme: undefined })).length);
  assert.ok(validateJob(mk({ toerisme: 'ja' })).length);
  assert.ok(validateJob(mk({ toerisme_snippet: 'x' })).length);
  assert.ok(validateJob(mk({ toerisme: true, toerisme_snippet: 'x'.repeat(500) })).length);
  // toerisme_reden (issue #33): one of the reasons, null without toerisme, may be missing in an older feed
  for (const r of ['ervaring', 'diploma', 'affiniteit', 'hotel']) assert.deepEqual(validateJob(mk({ toerisme: true, toerisme_snippet: 'x', toerisme_reden: r })), [], r);
  assert.deepEqual(validateJob(mk({ toerisme_reden: undefined })), []);
  assert.ok(validateJob(mk({ toerisme: true, toerisme_snippet: 'x', toerisme_reden: 'reizen' })).length);
  assert.ok(validateJob(mk({ toerisme_reden: 'hotel' })).length);

  const csv = toCsv([mk({ title: 'Sales, "senior"', company: '=HYPERLINK("x")' })]);
  const [head, row] = csv.trim().split('\n');
  assert.equal(head, 'id,title,company,location,distance_km,category,contract_type,source,url,date_posted,scraped_at,toerisme,toerisme_snippet,toerisme_reden');
  assert.match(row, /"Sales, ""senior"""/);
  assert.match(row, /,false,,$/);
  const trow = toCsv([mk({ toerisme: true, toerisme_snippet: 'Ervaring in hotel, "reisbureau"', toerisme_reden: 'ervaring' })]).trim().split('\n')[1];
  assert.match(trow, /,true,"Ervaring in hotel, ""reisbureau""",ervaring$/);
  assert.match(row, /"'=HYPERLINK\(""x""\)"/);
});

test('Brussels ISO dates with DST offset', () => {
  assert.equal(brusselsIso('2026-11-26T00:43:34Z'), '2026-11-26T01:43:34+01:00');
  assert.equal(brusselsIso('2026-07-01T10:00:00Z'), '2026-07-01T12:00:00+02:00');
  assert.equal(brusselsIso(null), null);
  assert.equal(brusselsIso('geen datum'), null);
});
