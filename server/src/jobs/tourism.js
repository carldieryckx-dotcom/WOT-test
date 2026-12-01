// Detection of tourism in a vacancy (JOBS.md, issues #29, #31 and #33), NL/FR/EN.
//
// The flag (`toerisme: true`) is set for one of four reasons (`toerisme_reden`), in this order:
//   ervaring   – a concrete experience or background requirement in tourism, hotel or hospitality
//                ("ervaring in de toeristische sector", "achtergrond in toerisme", "hotelervaring",
//                "expérience dans le tourisme", "experience in the hospitality industry"), in the text or
//                stated in the title itself ("Receptionist met ervaring in hotel").
//   diploma    – a diploma or studies in tourism, also when Toerisme stands in a list of accepted fields
//                ("Professionele bachelor: Toerisme en recreatie", "Bachelor of Master diploma (…, Toerisme, …)").
//   affiniteit – affinity with tourism or the tourist sector ("affiniteit met toerisme").
//   hotel      – a hotel job: "hotel" in the title (also "Hotelreceptionist") or in the employer name, or
//                the text speaks of "ons hotel" / "wij zijn een hotel".
//
// Common rules:
//   1. Known false positives are removed first (travel expenses, verplaatsingsvergoeding, "hôtel de ville",
//      street names like "Hotelstraat", a hotel stay paid by the employer or during training, …).
//   2. Sector terms are narrow: toerisme/toeristisch, tourism(e)/touristique/tourist, hospitality,
//      hotel/hotelsector/hôtellerie. Travel/reis/reizen/transport/cruise, reisbureau, reisagent,
//      reisorganisator, groepsreizen, recreatie and horeca are never a trigger on their own.
//   3. The term must belong to the cue (experience, diploma or affinity word) in the same sentence.
//      For experience, a diploma/affinity word between cue and term takes the term away (it is then
//      checked as diploma or affinity instead). A sentence that says it is not needed does not count.
//
// The result holds a short snippet (max. SNIPPET_MAX characters) as explanation; the full text is
// never returned or stored.

export const SNIPPET_MAX = 160;
const MAX_GAP = 90; // max. characters between the cue and the sector term

// Lower case and without accents, keeping the exact length so indices map back to the original text.
function fold(s) {
  let out = '';
  for (const ch of s) {
    const f = ch.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    out += f.length === ch.length ? f : ch;
  }
  return out;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** Plain text from (possibly HTML) input: tags become line breaks, entities decoded, whitespace collapsed. */
export function plainText(s) {
  return String(s ?? '')
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/?(p|br|li|ul|ol|div|h[1-6]|tr|td|section)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#39|amp|lt|gt|quot|apos|nbsp);/g, (_, e) => ENTITIES[e])
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

// Sector terms (folded: lower case, no accents). Deliberately narrow, see the header.
const TERM = [
  'toeris(me\\w*|tisch\\w*|tiek)', 'touris(m|me|tique\\w*|tic|t)s?', 'hospitality',
  'hotel(s|sector|wezen|lerie|ier\\w*|business|industry|branche)?',
].join('|');
const TERM_RE = new RegExp(`\\b(${TERM})\\b`, 'g');

// Experience / background cues (folded). No diploma, affinity or generic "required" words.
const CUE = [
  'ervaring\\w*', 'werkervaring', 'ervaren', 'achtergrond', 'gewerkt', 'werkte', 'opgedaan',
  'experience[sd]?', 'background', 'worked', 'working',
  'experimente\\w*', 'issue?s? du secteur',
].join('|');
const CUE_RE = new RegExp(`\\b(${CUE})\\b`, 'g');
// Cue first: a few words at most, then a preposition that ties the cue to the term.
const LINK_RE = /^\s*(\S+\s+){0,3}?(in|binnen|bij|met|als|uit|op|dans|en|au|aux|chez|within|at|from|with|for)\s/;
// Term first: "hotelervaring", "tourism experience", "toeristische ervaring", "expérience hôtelière".
const COMPOUND_RE = new RegExp(`\\b(${TERM})[- ]?([a-z]+ )?(ervaring|experience|achtergrond|background)\\b|\\b(experience|ervaring) (hoteliere|touristique)\\b`, 'g');
// Words that take the term away from the experience cue ("achtergrond of affiniteit met toerisme",
// "gelijkwaardig door ervaring" after a list of studies, "ervaring en een diploma toerisme").
const BLOCK_RE = /\b(affiniteit|affinity|affinite|interesse|interest|interet|passie|passion|voeling|kennis|knowledge|connaissance\w*|diploma\w*|diplome\w*|degree|bachelor\w*|master\w*|graduaat|opleiding\w*|studie\w*|study|studies|formation|geboeid|fascinat\w*|liefde|love)\b/;

// "No experience required" and the like: the sentence does not ask for experience.
const NEGATION_RE = new RegExp([
  'geen (voorafgaande |specifieke |relevante )?(ervaring|achtergrond)',
  'ervaring( \\S+){0,6} (is )?(niet|geen) (vereist|nodig|noodzakelijk|verplicht|vereiste|must)',
  'no (prior |previous |specific )?(experience|background)', 'experience (is )?not (required|needed|necessary)',
  "(pas|aucune) d'?experience", 'sans experience', "experience (n'est )?pas (requise|necessaire|exigee)",
].join('|'));
// "Geen diploma vereist" and the like: the sentence does not ask for a diploma.
const NEGATION_DIPLOMA_RE = new RegExp([
  'geen (specifiek |bepaald )?(diploma|opleiding)', 'diploma( \\S+){0,4} (is )?(niet|geen) (vereist|nodig|noodzakelijk|verplicht)',
  'no (\\w+ )?(degree|diploma) (is )?(required|needed)', '(pas|aucun) (de )?diplome', 'sans diplome',
].join('|'));

// Known false positives, blanked out (same length) before matching.
const FALSE_POSITIVES = new RegExp([
  'travel (expenses?|costs?|allowance|reimbursement|time|budget|card|insurance|policy|and accommodation)',
  '(willing(ness)? to|able to|ready to|need to|have to|must|will|you) travel', 'travel(ling)? (abroad|frequently|regularly|occasionally|within|across|to)',
  'travel (\\d+|up to)', 'business travel', 'commuting|woon-werkverkeer',
  'reiskost\\w*', 'reisvergoeding\\w*', 'verplaatsingsvergoeding\\w*', 'frais de (deplacement|voyage)',
  'hotel de ville', 'hotel op kosten\\w*', 'hotel (paid|covered|betaald|vergoed)\\w*',
  '(verblijf|verblijft|overnachting\\w*|overnacht\\w*|logement|logeert|logeer|accommodation|stay\\w*|nuitee?s?)( je| jij| u| you)? (in|à|a|at) (een |un |a |the |l\'|het )?hotels?',
  'hotels? (en|and|et) (verblijf|accommodation|logement)', 'hotelovernachting\\w*', "nuits? d'hotel",
  'hotel\\w*(straat|laan|plein|dreef|weg)', "(rue|avenue|place|chaussee) de l'hotel",
  'incoming (calls?|goods|mail|post|orders?|shipments?|oproepen|gesprekken|goederen|facturen|invoices?|stock|leads?)',
].join('|'), 'g');

const blank = (s) => s.replace(FALSE_POSITIVES, (m) => ' '.repeat(m.length));

// Sentence boundaries: line breaks, sentence punctuation followed by a space, bullets, semicolons.
const BOUNDARY = /\n|[.!?;](?=\s|$)|[•·▪●◦]| [-–*] /g;
function sentenceAround(text, index) {
  let start = 0;
  let end = text.length;
  for (const m of text.matchAll(BOUNDARY)) {
    if (m.index < index) start = m.index + m[0].length;
    else { end = m.index; break; }
  }
  return [start, end];
}

function snippetFrom(original, start, end, hitStart, hitEnd) {
  let a = start;
  let b = end;
  if (b - a > SNIPPET_MAX) {
    const mid = Math.floor((hitStart + hitEnd) / 2);
    a = Math.max(start, mid - Math.floor(SNIPPET_MAX / 2));
    b = Math.min(end, a + SNIPPET_MAX);
    a = Math.max(start, b - SNIPPET_MAX);
  }
  let s = original.slice(a, b).replace(/\s+/g, ' ').trim();
  if (a > start) s = `…${s}`;
  if (b < end) s = `${s}…`;
  return s.slice(0, SNIPPET_MAX + 2);
}

/**
 * First hit in `original` for one kind of reason, or null.
 *   cueRe: words that introduce the requirement (experience, diploma, affinity)
 *   termRe: sector terms; linkRe: what may stand between cue and term; blockRe: words that take the term away
 *   compoundRe: term + cue in one go ("hotelervaring", "toerismediploma")
 */
function findHit(original, { cueRe, termRe, linkRe, blockRe, compoundRe, negRe, maxGap }) {
  const folded = blank(fold(original));
  const hits = [];
  const cues = [...folded.matchAll(cueRe)].map((m) => ({ index: m.index, end: m.index + m[0].length }));
  for (const m of folded.matchAll(termRe)) {
    const t = { index: m.index, end: m.index + m[0].length };
    // Nearest cue before the term, in the same sentence and within maxGap characters.
    const c = cues.filter((x) => x.end <= t.index && t.index - x.end <= maxGap).at(-1);
    if (!c) continue;
    const [s] = sentenceAround(folded, t.index);
    if (c.index < s) continue;
    const between = folded.slice(c.end, t.index);
    if ((linkRe && !linkRe.test(`${between} `)) || (blockRe && blockRe.test(between))) continue;
    hits.push({ index: c.index, end: t.end });
  }
  if (compoundRe) for (const m of folded.matchAll(compoundRe)) hits.push({ index: m.index, end: m.index + m[0].length });
  hits.sort((x, y) => x.index - y.index);
  for (const h of hits) {
    const [s, e] = sentenceAround(folded, h.index);
    if (negRe && negRe.test(folded.slice(s, e))) continue;
    return snippetFrom(original, s, e, h.index, h.end);
  }
  return null;
}

// 1. Experience / background (issue #31): unchanged since #32.
const EXPERIENCE = { cueRe: CUE_RE, termRe: TERM_RE, linkRe: LINK_RE, blockRe: BLOCK_RE, compoundRe: COMPOUND_RE, negRe: NEGATION_RE, maxGap: MAX_GAP };

// 2. Diploma or studies in tourism (issue #33), also when Toerisme stands in a list of accepted fields
//    ("Bachelor of Master diploma (Communicatie, Economie, Toerisme, …)"). Only tourism, hospitality and
//    hotel studies count, not a hotel stay ("tijdens de opleiding verblijf je in een hotel").
const STUDY_TERM = 'toeris\\w*|touris\\w*|hospitality|hotel(school|management|beheer|lerie|vak\\w*|opleiding\\w*)';
const DIPLOMA = {
  cueRe: /\b(diploma\w*|diplome\w*|gediplomeerd\w*|afgestudeerd\w*|degree|bachelor\w*|master\w*|graduaat|opleiding\w*|studie\w*|study|studies|studierichting\w*|formation)\b/g,
  termRe: new RegExp(`\\b(${STUDY_TERM})\\b`, 'g'),
  compoundRe: /\b(toeris\w*|touris\w*)[- ]?(diploma|opleiding|studies?|richting|bachelor|graduaat)\b/g,
  negRe: NEGATION_DIPLOMA_RE,
  maxGap: 120,
};

// 3. Affinity with tourism or the tourist sector (issue #33). Not "interesse in reizen": travel/reizen is
//    never a sector term, and interest/passion words are not an affinity cue.
const AFFINITY = {
  cueRe: /\b(affiniteit|affinity|affinite|voeling)\b/g,
  termRe: TERM_RE,
  linkRe: /^\s*(\S+\s+){0,3}?(met|voor|in|binnen|aan|tot|with|for|towards?|avec|pour)\s/,
  maxGap: 60,
};

// 4. Hotel job (issue #33): "hotel" in the title (also compounds such as "Hotelreceptionist") or in the
//    employer name, or the vacancy text speaks of "our hotel". A hotel stay, "hôtel de ville" and street
//    names are blanked first (FALSE_POSITIVES).
const HOTEL_WORD_RE = /[a-z]*hotel[a-z]*/;
const HOTEL_TEXT_RE = /\b(ons|onze|our|notre|nos) ([a-z0-9-]+ )?[a-z0-9-]*hotels?\b|\b(wij zijn|we zijn|we are|nous sommes) (een|an?|un) ([a-z0-9-]+ ){0,2}[a-z0-9-]*hotel\b/g;

const hotelIn = (s) => HOTEL_WORD_RE.test(blank(fold(s)));
const titleSnippet = (t) => `Titel: ${t}`.slice(0, SNIPPET_MAX);
const hit = (reden, snippet) => ({ toerisme: true, toerisme_snippet: snippet, toerisme_reden: reden });

/** Reasons for the flag, in order of priority (also the values of `toerisme_reden`). */
export const REASONS = ['ervaring', 'diploma', 'affiniteit', 'hotel'];

/**
 * Tourism flag for a vacancy.
 * @param {string} title job title
 * @param {string} [text] full vacancy text (HTML allowed); never stored
 * @param {string} [company] employer name (a hotel counts as a hotel job)
 * @returns {{ toerisme: boolean, toerisme_snippet: string|null, toerisme_reden: string|null }}
 */
export function detectTourism(title, text = '', company = '') {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim();
  const body = plainText(text);
  if (findHit(t, EXPERIENCE)) return hit('ervaring', titleSnippet(t));
  for (const [reden, rule] of [['ervaring', EXPERIENCE], ['diploma', DIPLOMA], ['affiniteit', AFFINITY]]) {
    const snippet = findHit(body, rule);
    if (snippet) return hit(reden, snippet);
  }
  if (hotelIn(t)) return hit('hotel', titleSnippet(t));
  const c = String(company ?? '').replace(/\s+/g, ' ').trim();
  if (c && hotelIn(c)) return hit('hotel', `Werkgever: ${c}`.slice(0, SNIPPET_MAX));
  const snippet = findHit(body, { cueRe: /(?!)/g, termRe: /(?!)/g, compoundRe: HOTEL_TEXT_RE, maxGap: 0 });
  if (snippet) return hit('hotel', snippet);
  return { toerisme: false, toerisme_snippet: null, toerisme_reden: null };
}

/** Sets `toerisme`, `toerisme_snippet` and `toerisme_reden` on a job (mutates and returns it). */
export function applyTourism(job, text = '') {
  Object.assign(job, detectTourism(job.title, text, job.company));
  return job;
}

// Keys in a VDAB detail response that never hold vacancy text.
const SKIP_KEY = /^(id|ids|uuid|key|status|type)$|_id$|ur[il]s?$|link|href|logo|image|afbeelding|foto|e-?mail|telefoon|phone|gsm|fax|datum|date|code$/i;
const SKIP_KEY_CAMEL = /[a-z]Ids?$/; // camelCase ids ("vacatureId"), not Dutch words ending in "-heid"
const MAX_TEXT = 40000;

/**
 * Vacancy text from a VDAB detail response (GET /rest/vindeenjob/v4/vacatures/{id}): all string
 * values except ids, urls, dates, codes and contact details, one per line. Generic on purpose so a
 * field rename at VDAB does not silently disable detection. Capped at MAX_TEXT characters.
 */
export function vdabDetailText(detail) {
  const parts = [];
  let size = 0;
  const walk = (v, key, depth) => {
    if (size >= MAX_TEXT || depth > 8 || v === null || v === undefined) return;
    if (typeof v === 'string') {
      if (key && (SKIP_KEY.test(key) || SKIP_KEY_CAMEL.test(key))) return;
      const s = v.trim();
      if (s.length < 3 || /^https?:\/\//i.test(s) || /^[A-Z0-9_]+$/.test(s) || /^\d{4}-\d\d-\d\d/.test(s)) return;
      parts.push(s);
      size += s.length;
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x, key, depth + 1);
    } else if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(x, k, depth + 1);
    }
  };
  walk(detail, '', 0);
  return parts.join('\n').slice(0, MAX_TEXT);
}
