// Detection of requested tourism experience (server/src/jobs/tourism.js, issues #29 and #31).
// Only synthetic example sentences and short excerpts (issue #31): no full vacancy texts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SNIPPET_MAX, applyTourism, detectTourism, plainText, vdabDetailText } from '../src/jobs/tourism.js';
import { brandToJob, franchiseToJob } from '../src/jobs/sources.js';
import { validateJob } from '../src/jobs/feed.js';

const AT = '2026-11-30T13:25:54+01:00';
const flag = (text, title = 'Administratief medewerker') => detectTourism(title, text).toerisme;

test('positive: concrete experience or background in tourism, hotel or hospitality (NL/FR/EN)', () => {
  const yes = [
    'Je hebt ervaring in het toerisme.',
    'Profiel: minstens 2 jaar ervaring in de toeristische sector.',
    'Je hebt ervaring in de toerismesector.',
    'Je hebt een achtergrond in toerisme.',
    'ervaring binnen de eventsector of toerisme is een pluspunt', // live run #30
    'Je hebt ervaring in een gelijkaardige functie binnen onthaal, receptie of hospitality', // live run #30
    'Ervaring in een hotel is vereist.',
    'Bij voorkeur ervaring in de hotelsector of hospitality.',
    'Je werkte al in een hotel en hebt ervaring met onthaal.',
    'Hotelervaring is een plus.',
    'Ervaring met onthaal toerisme of in een bezoekerscentrum.',
    'Vous avez une expérience dans le tourisme.',
    'Une expérience en hôtellerie est un atout.',
    'Experience in the tourism industry is required.',
    'Experience in the hospitality industry is a plus.',
    'You have a background in tourism or hospitality.',
    'Tourism experience preferred.',
    'Previous experience at a tourist office or visitor centre is a plus.',
    '<ul><li>Ervaring in <b>toerisme</b></li></ul>',
  ];
  for (const t of yes) assert.equal(flag(t), true, t);
});

test('negative (issue #31, live run #30): travel, diploma, affinity, hotel stay, company facilities', () => {
  const no = [
    'Ability to travel as required, up to 50% or more at given times',
    'travel as required, up to 50% or more at given times',
    'Je volgt een onboarding van 1 week in Roeselare (van maandag tot maandag, met hotel op kosten van het bedrijf)',
    'Mogelijkheid tot sport en ontspanning op het bedrijf (fitness, recreatie, maaltijden op de firma)',
    'Professionele bachelor: Toerisme en recreatie',
    'Professionele bachelor: Toerisme, recreatie en sport',
    'Je bent in het bezit van Bachelor of Master diploma (Communicatie, Economie, Toerisme, Transport, Taal of Voeding) of bent gelijkwaardig door ervaring',
    'Je hebt een commerciële achtergrond of affiniteit met toerisme',
    // synthetic
    'Je hebt een diploma Toerisme.',
    'Je hebt ervaring en een diploma in toerisme.',
    'Je hebt affiniteit met toerisme.',
    'Tijdens de opleiding verblijf je in een hotel. Ervaring met Excel is vereist.',
    'Experience in the travel industry is required.', // travel is not a sector
    'Ervaring in een reisbureau of bij een touroperator is een troef.', // reis* is never a trigger on its own
    'Je hebt een achtergrond als reisagent.',
    'Ervaring met groepsreizen en transport is een plus.',
    'Experience with cruise bookings and group travel.',
    'Kennis van de recreatiesector is een pluspunt.',
    'Je hebt ervaring en je bent geboeid door toerisme.',
  ];
  for (const t of no) assert.equal(flag(t), false, t);
});

test('title alone does not flag; a title that states the requirement does', () => {
  const titles = [
    'Group Travel Planner / reisorganisator groepsreizen / Commerciële binnendienst',
    'administratief bediende voor groepsreizen/reisagent',
    'Hotel receptionist(e) daguren',
    'Hotelreceptionist / Balieverantwoordelijke | Intersoc Hotel Zinal',
    'Reisadviseur', 'Medewerker toerisme', 'Receptionist hotel', 'Travel consultant',
  ];
  for (const title of titles) assert.deepEqual(detectTourism(title, ''), { toerisme: false, toerisme_snippet: null }, title);
  const r = detectTourism('Receptionist met ervaring in hotel', '');
  assert.equal(r.toerisme, true);
  assert.equal(r.toerisme_snippet, 'Titel: Receptionist met ervaring in hotel');
});

test('negative: no tourism, incidental mentions and known false positives', () => {
  const no = [
    '',
    'Je hebt ervaring met boekhouding en facturatie.',
    'Je hebt ervaring in de horeca.', // louter horeca
    'Ervaring in de horeca of retail is een plus.',
    'Wij betalen een verplaatsingsvergoeding en reiskosten.',
    'Travel expenses are reimbursed; experience with SAP is required.',
    'You are willing to travel abroad; 3 years of experience in sales.',
    'Experience with incoming calls and customer service is required.',
    'Kantoor gelegen in de Hotelstraat 12. Ervaring met Excel vereist.',
    "Bureau situé près de l'Hôtel de Ville. Expérience en comptabilité requise.",
    'Hotelovernachtingen worden terugbetaald. Ervaring met planning is gewenst.',
    'Je verwerkt incoming goods; ervaring in logistiek.',
  ];
  for (const t of no) assert.equal(flag(t), false, t);
});

test('doubtful: tourism mentioned, but no experience asked → not flagged', () => {
  const doubtful = [
    'Wij zijn een reisbureau in het centrum van Kortrijk.', // het bedrijf, niet het profiel
    'Wij zijn actief in het toerisme. Je hebt ervaring met verkoop.', // andere zin
    'Onze klanten zijn hotels en restaurants. Je hebt ervaring met verkoop.', // andere zin
    'Geen ervaring in toerisme? Geen probleem, wij leiden je op.',
    'Ervaring in het toerisme is niet vereist.',
    'No experience in tourism needed.',
    "Pas d'expérience requise dans le tourisme.",
    'Je reist graag en houdt van travel.', // geen cue
  ];
  for (const t of doubtful) assert.equal(flag(t), false, t);
});

test('snippet: short, from the matching sentence, original casing', () => {
  const text = `Over ons: wij zijn een groeiend bedrijf. ${'Lange inleiding zonder relevantie. '.repeat(10)}`
    + 'Je profiel: Ervaring in het Toerisme of bij een Reisbureau is een troef. Je spreekt Frans.';
  const r = detectTourism('Administratief medewerker', text);
  assert.equal(r.toerisme, true);
  assert.equal(r.toerisme_snippet, 'Je profiel: Ervaring in het Toerisme of bij een Reisbureau is een troef');
  const long = `Ervaring in het toerisme ${'en nog veel meer woorden '.repeat(30)}is een troef.`;
  const s = detectTourism('X', long).toerisme_snippet;
  assert.ok(s.length <= SNIPPET_MAX + 2, String(s.length));
  assert.match(s, /toerisme/);
  assert.deepEqual(detectTourism('X', 'niets'), { toerisme: false, toerisme_snippet: null });
});

test('plainText strips HTML, scripts and entities', () => {
  assert.equal(plainText('<p>Ervaring&nbsp;in <b>h&ocirc;tel</b></p><script>x</script>'), 'Ervaring in h&ocirc;tel');
  assert.equal(plainText('a&amp;b &#39;c&#39;'), "a&b 'c'");
});

test('VDAB detail text: all text fields, no ids, urls, dates or contact details', () => {
  const detail = {
    id: { id: 1 }, status: 'ACTIEF', vacatureId: 'abc-123',
    vacaturefunctie: { naam: 'Onthaalmedewerker', omschrijving: '<p>Je onthaalt bezoekers.</p>' },
    profiel: { vaardigheid: 'Ervaring in het toerisme is een troef.', talen: ['Nederlands', 'Frans'] },
    contact: { email: 'jobs@example.invalid', telefoon: '056 00 00 00' },
    logoUrl: 'https://example.invalid/logo.png', publicatieDatum: '2026-11-26T00:00:00Z', type: 'VAST',
  };
  const text = vdabDetailText(detail);
  assert.match(text, /Ervaring in het toerisme/);
  assert.match(text, /Je onthaalt bezoekers/);
  assert.doesNotMatch(text, /example\.invalid|abc-123|056 00|2026-11-26|ACTIEF|VAST/);
  assert.equal(vdabDetailText(null), '');
  assert.ok(vdabDetailText({ x: 'a'.repeat(100000) }).length <= 40000);

  const job = applyTourism({ title: 'Onthaalmedewerker' }, text);
  assert.equal(job.toerisme, true);
  assert.match(job.toerisme_snippet, /toerisme/);
});

test('Franchise.be and brand pages get the flag from the text they already have', () => {
  const item = {
    DocType: 'franchiseDetail', Published: 'True', Name: 'Testformule', Url: 'https://franchise.be/testformule', IsTakeOver: 'False',
    Region: 'West-Vlaanderen', SectorTags: 'HoReCa', Description: 'Ervaring in de hotellerie is een troef.',
  };
  const fr = franchiseToJob(item, AT).job;
  assert.equal(fr.toerisme, true);
  assert.deepEqual(validateJob(fr), []);
  const plain = franchiseToJob({ ...item, Description: 'Gezonde bowls.' }, AT).job;
  assert.deepEqual([plain.toerisme, plain.toerisme_snippet], [false, null]);

  const brand = brandToJob({ company: 'Testmerk', url: 'https://example.invalid/franchise' }, AT, 'Ervaring in horeca is een plus.');
  assert.equal(brand.toerisme, false);
  assert.deepEqual(validateJob(brand), []);
});
