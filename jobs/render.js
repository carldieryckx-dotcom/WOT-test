// HTML-stukjes voor /jobs (JOBS.md). Puur, zonder DOM: ook getest in server/test.
// Alle tekst uit de data gaat via esc() de DOM in.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Waarom de toerisme-vlag aan staat (`toerisme_reden`, issue #33). Onbekend of ontbrekend (oude feed) = ''. */
export const TOURISM_REASON_LABELS = Object.freeze({ ervaring: 'ervaring', diploma: 'diploma', affiniteit: 'affiniteit', hotel: 'hotel' });
export function tourismReason(j) {
  return Object.hasOwn(TOURISM_REASON_LABELS, j?.toerisme_reden) ? TOURISM_REASON_LABELS[j.toerisme_reden] : '';
}

/** Badge voor toerisme (ervaring, diploma, affiniteit of hoteljob); leeg als de vlag niet (exact) true is. */
export function tourismBadge(j) {
  if (j?.toerisme !== true) return '';
  const why = typeof j.toerisme_snippet === 'string' && j.toerisme_snippet ? j.toerisme_snippet : '';
  const reason = tourismReason(j);
  const label = reason ? `Toerisme · ${reason}` : 'Toerisme';
  return `<span class="tag toerisme" title="${esc(why ? `Waarom: ${why}` : 'Toerisme gevraagd')}">${esc(label)}</span>`;
}

/** Korte uitleg onder de job (reden + gevonden zinsnede); leeg zonder vlag of snippet. */
export function tourismWhy(j) {
  if (j?.toerisme !== true || typeof j.toerisme_snippet !== 'string' || !j.toerisme_snippet) return '';
  const reason = tourismReason(j);
  return `<div class="job-why"><span class="muted">Toerisme${reason ? ` (${esc(reason)})` : ''}:</span> ${esc(j.toerisme_snippet)}</div>`;
}
