// HTML-stukjes voor /jobs (JOBS.md). Puur, zonder DOM: ook getest in server/test.
// Alle tekst uit de data gaat via esc() de DOM in.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Badge voor gevraagde ervaring in toerisme; leeg als de vlag niet (exact) true is. */
export function tourismBadge(j) {
  if (j?.toerisme !== true) return '';
  const why = typeof j.toerisme_snippet === 'string' && j.toerisme_snippet ? j.toerisme_snippet : '';
  return `<span class="tag toerisme" title="${esc(why ? `Waarom: ${why}` : 'Ervaring in toerisme gevraagd')}">Toerisme</span>`;
}

/** Korte uitleg onder de job (de gevonden zinsnede); leeg zonder vlag of snippet. */
export function tourismWhy(j) {
  if (j?.toerisme !== true || typeof j.toerisme_snippet !== 'string' || !j.toerisme_snippet) return '';
  return `<div class="job-why"><span class="muted">Toerisme:</span> ${esc(j.toerisme_snippet)}</div>`;
}
