// Detection of requested experience or background in tourism (JOBS.md, issues #29 and #31).
//
// Only a *concrete* experience or background requirement in the tourism sector counts, NL/FR/EN:
//   1. Remove known false positives first (travel expenses, verplaatsingsvergoeding, "hôtel de ville",
//      street names like "Hotelstraat", a hotel stay paid by the employer, "incoming calls", …).
//   2. Sector terms are narrow: toerisme/toeristisch, tourism(e)/touristique/tourist, hospitality,
//      hotel/hotelsector/hôtellerie. Travel/reis/reizen/transport/cruise, reisbureau, reisagent,
//      reisorganisator, groepsreizen, recreatie and horeca are never a trigger on their own.
//   3. The term must belong to an experience/background cue in the same sentence:
//        - cue first, then a preposition and the term ("ervaring in de toeristische sector",
//          "achtergrond in toerisme", "expérience dans le tourisme", "experience in hospitality",
//          "ervaring binnen onthaal, receptie of hospitality"), or
//        - the term right before the cue ("hotelervaring", "tourism experience", "toeristische ervaring").
//      Diploma, bachelor, opleiding, affiniteit, interesse, kennis van … are not experience: when such a
//      word stands between the cue and the term, the term belongs to that word and does not count.
//      A sentence that says no experience is needed does not count.
//   4. The title is scanned the same way: a title only counts when it states the requirement itself
//      ("Receptionist met ervaring in hotel"), not when it merely names the job ("Hotel receptionist").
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
  'geen (voorafgaande |specifieke |relevante )?(ervaring|achtergrond|diploma)',
  'ervaring( \\S+){0,6} (is )?(niet|geen) (vereist|nodig|noodzakelijk|verplicht|vereiste|must)',
  'no (prior |previous |specific )?(experience|background)', 'experience (is )?not (required|needed|necessary)',
  "(pas|aucune) d'?(experience|diplome)", 'sans experience', "experience (n'est )?pas (requise|necessaire|exigee)",
].join('|'));

// Known false positives, blanked out (same length) before matching.
const FALSE_POSITIVES = new RegExp([
  'travel (expenses?|costs?|allowance|reimbursement|time|budget|card|insurance|policy|and accommodation)',
  '(willing(ness)? to|able to|ready to|need to|have to|must|will|you) travel', 'travel(ling)? (abroad|frequently|regularly|occasionally|within|across|to)',
  'travel (\\d+|up to)', 'business travel', 'commuting|woon-werkverkeer',
  'reiskost\\w*', 'reisvergoeding\\w*', 'verplaatsingsvergoeding\\w*', 'frais de (deplacement|voyage)',
  'hotel de ville', 'hotel op kosten\\w*', 'hotel (paid|covered|betaald|vergoed)\\w*',
  '(verblijf|verblijft|overnachting\\w*|overnacht\\w*|logement|logeert|accommodation|stay\\w*|nuitee?s?) (in|à|a|at) (een |un |a |the |l\'|het )?hotels?',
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

/** First concrete tourism experience requirement in `original`, or null. */
function textHit(original) {
  const folded = blank(fold(original));
  const hits = [];
  TERM_RE.lastIndex = 0;
  CUE_RE.lastIndex = 0;
  COMPOUND_RE.lastIndex = 0;
  const cues = [...folded.matchAll(CUE_RE)].map((m) => ({ index: m.index, end: m.index + m[0].length }));
  for (const m of folded.matchAll(TERM_RE)) {
    const t = { index: m.index, end: m.index + m[0].length };
    // Nearest cue before the term, in the same sentence and within MAX_GAP characters.
    const c = cues.filter((x) => x.end <= t.index && t.index - x.end <= MAX_GAP).at(-1);
    if (!c) continue;
    const [s] = sentenceAround(folded, t.index);
    if (c.index < s) continue;
    const between = folded.slice(c.end, t.index);
    if (!LINK_RE.test(`${between} `) || BLOCK_RE.test(between)) continue;
    hits.push({ index: c.index, end: t.end });
  }
  for (const m of folded.matchAll(COMPOUND_RE)) hits.push({ index: m.index, end: m.index + m[0].length });
  hits.sort((x, y) => x.index - y.index);
  for (const h of hits) {
    const [s, e] = sentenceAround(folded, h.index);
    if (NEGATION_RE.test(folded.slice(s, e))) continue;
    return snippetFrom(original, s, e, h.index, h.end);
  }
  return null;
}

/**
 * Tourism flag for a vacancy.
 * @param {string} title job title
 * @param {string} [text] full vacancy text (HTML allowed); never stored
 * @returns {{ toerisme: boolean, toerisme_snippet: string|null }}
 */
export function detectTourism(title, text = '') {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (textHit(t)) return { toerisme: true, toerisme_snippet: `Titel: ${t}`.slice(0, SNIPPET_MAX) };
  const snippet = textHit(plainText(text));
  return snippet ? { toerisme: true, toerisme_snippet: snippet } : { toerisme: false, toerisme_snippet: null };
}

/** Sets `toerisme` and `toerisme_snippet` on a job (mutates and returns it). */
export function applyTourism(job, text = '') {
  Object.assign(job, detectTourism(job.title, text));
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
