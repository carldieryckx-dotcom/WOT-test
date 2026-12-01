// Detection of requested experience or background in tourism (JOBS.md, issue #29).
//
// Heuristic, NL/FR/EN, on title + full vacancy text:
//   1. Remove known false positives first (travel expenses, verplaatsingsvergoeding, "hôtel de ville",
//      street names like "Hotelstraat", "incoming calls", …).
//   2. Title: a tourism term in the title counts (the job itself is in the sector).
//   3. Text: a tourism term only counts when an experience/background cue ("ervaring", "achtergrond",
//      "experience", "expérience", "diploma", "affiniteit", …) stands in the same sentence and close
//      by (±CUE_WINDOW characters), and the sentence does not say that no experience is needed.
//      A company that merely *is* a travel agency ("Wij zijn een reisbureau") does not count.
//   4. "Horeca" alone never counts; "hotel", "recreatie" and "travel" are weak terms that only count
//      next to a cue (or in the title for "hotel").
//
// The result holds a short snippet (max. SNIPPET_MAX characters) as explanation; the full text is
// never returned or stored.

export const SNIPPET_MAX = 160;
const CUE_WINDOW = 120;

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

// Strong terms: the sector itself. Matched on folded text (lower case, no accents).
const STRONG = [
  'toeris(me|tisch\\w*|tiek)', 'touris(m|me|tique\\w*|tic)', 'tourist(ic)? (office|information|board)',
  'toerismekanto\\w*', 'toeristische dienst', 'onthaal toerisme', 'toeristisch onthaal',
  'reisbureau\\w*', 'reisagent\\w*', 'reisorganisat\\w*', 'reisadviseu\\w*', 'reisconsulent\\w*', 'reisbranche', 'reissector',
  'reisleid\\w*', 'reisbegeleid\\w*',
  'tour ?operat\\w*', 'touroperat\\w*', 'tour ?guide', 'gids toerisme',
  'agen(ce|t)s? de voyages?', 'voyagiste', 'office de tourisme', 'hotellerie', 'hotelschool', 'hotelmanagement',
  'hospitality', 'travel (agen\\w*|industry|sector|trade|retail|consultant|designer|advis\\w*|specialist|company|companies|management|branche)',
  'incoming[- ](agen\\w*|kanto\\w*|tour\\w*|travel|operat\\w*|reiz\\w*|toeris\\w*)',
  'visitor (centre|center|office|information)', 'bezoekerscentr\\w*', 'vakantieparken?', 'vakantiecentr\\w*',
  'recreatie- en toeris\\w*', 'toerisme en recreatie', 'tourisme et loisirs',
].join('|');
// Weak terms: only with an experience cue nearby (or "hotel" in the title).
const WEAK = ['hotels?', 'recreatie(sector|ve sector|f)?', 'recreatieve', 'travel', 'loisirs'].join('|');

const STRONG_RE = new RegExp(`\\b(${STRONG})\\b`, 'g');
const WEAK_RE = new RegExp(`\\b(${WEAK})\\b`, 'g');
const TITLE_RE = new RegExp(`\\b(${STRONG}|hotels?)\\b`);

// Experience / background / requirement cues (folded).
const CUE_RE = new RegExp(`\\b(${[
  'ervaring\\w*', 'ervaren', 'werkervaring', 'achtergrond', 'affiniteit', 'voeling', 'kennis van', 'sectorkennis',
  'gewerkt', 'diploma\\w*', 'bachelor\\w*', 'master\\w*', 'graduaat', 'opleiding', 'studies?', 'vereist\\w*', 'gewenst\\w*',
  'bij voorkeur', 'troef', 'pluspunt', 'een plus', 'is een pre',
  'experience\\w*', 'experienced', 'background', 'knowledge of', 'track record', 'familiar with', 'degree',
  'worked in', 'required', 'preferred', 'is a plus', 'is an asset',
  'experiences?', 'experimente\\w*', 'connaissance\\w*', 'formation', 'diplome\\w*', 'souhaite\\w*',
  'requis\\w*', 'un atout', 'un plus', 'issu\\w* du secteur', 'du secteur',
].join('|')})\\b`);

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
  'hotel de ville', 'hotels? (en|and|et) (verblijf|accommodation|logement)', 'hotelovernachting\\w*', "nuits? d'hotel",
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

/** First tourism hit with an experience cue in `text`, or null. */
function textHit(original) {
  const folded = blank(fold(original));
  const hits = [];
  for (const re of [STRONG_RE, WEAK_RE]) {
    re.lastIndex = 0;
    for (const m of folded.matchAll(re)) hits.push({ index: m.index, end: m.index + m[0].length });
  }
  hits.sort((x, y) => x.index - y.index);
  for (const h of hits) {
    const [s, e] = sentenceAround(folded, h.index);
    const sentence = folded.slice(s, e);
    if (NEGATION_RE.test(sentence)) continue;
    const ws = Math.max(s, h.index - CUE_WINDOW);
    const we = Math.min(e, h.end + CUE_WINDOW);
    if (!CUE_RE.test(folded.slice(ws, we))) continue;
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
  const ft = blank(fold(t));
  if (TITLE_RE.test(ft)) {
    return { toerisme: true, toerisme_snippet: `Titel: ${t}`.slice(0, SNIPPET_MAX) };
  }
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
