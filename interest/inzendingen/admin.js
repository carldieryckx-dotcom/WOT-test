// Beheerpagina /interest/inzendingen: toont GET /api/interest/submissions als tabel.
// Inzendingen zijn gebruikersinvoer: uitsluitend textContent, nooit HTML-strings.
import { DOMAINS, BLOCKERS, AMBITIONS, BUDGETS, TIMINGS } from '../options.js';

const $ = (id) => document.getElementById(id);
const domainLabel = new Map(DOMAINS.map((d) => [d.id, d.title]));
const topicLabel = new Map(DOMAINS.flatMap((d) => d.topics));
const blockerLabel = new Map(BLOCKERS);
const ambitionLabel = new Map(AMBITIONS);
const budgetLabel = new Map(BUDGETS);
const timingLabel = new Map(TIMINGS);

const fmt = new Intl.DateTimeFormat('nl-BE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Brussels' });
const date = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : fmt.format(d);
};

function cell(text, cls) {
  const td = document.createElement('td');
  if (cls) td.className = cls;
  td.textContent = text ?? '';
  return td;
}
function listCell(items) {
  const td = document.createElement('td');
  if (!items.length) return td;
  const ul = document.createElement('ul');
  ul.style.margin = '0';
  ul.style.paddingLeft = '1rem';
  for (const text of items) {
    const li = document.createElement('li');
    li.textContent = text;
    ul.append(li);
  }
  td.append(ul);
  return td;
}

function render(list) {
  const rows = $('rows');
  rows.replaceChildren();
  for (const s of list) {
    const tr = document.createElement('tr');
    const domains = (s.domains || []).map((d) => {
      const topics = (d.topics || []).map((t) => topicLabel.get(t) || t);
      return (domainLabel.get(d.id) || d.id) + (topics.length ? ` – ${topics.join(', ')}` : '');
    });
    tr.append(
      cell(date(s.createdAt)),
      cell(s.name),
      cell(s.company),
      cell(s.email),
      cell(s.role),
      cell(ambitionLabel.get(s.ambition) || s.ambition),
      listCell(domains),
      listCell((s.blockers || []).map((b) => blockerLabel.get(b) || b)),
      cell(s.budget ? budgetLabel.get(s.budget) || s.budget : ''),
      cell(s.timing ? timingLabel.get(s.timing) || s.timing : ''),
      cell(s.message, 'msg'),
      cell(s.consent ? 'ja' : 'nee'),
    );
    rows.append(tr);
  }
}

async function load() {
  try {
    const res = await fetch('/api/interest/submissions', { credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (res.status === 401 || res.status === 403) throw new Error('Niet aangemeld. Herlaad de pagina om opnieuw in te loggen.');
    if (!res.ok) throw new Error('De inzendingen konden niet geladen worden.');
    const data = await res.json();
    const list = Array.isArray(data.submissions) ? data.submissions : [];
    render(list);
    $('status').textContent = list.length === 1 ? '1 inzending' : `${list.length} inzendingen`;
    $('table-wrap').hidden = list.length === 0;
  } catch (err) {
    $('status').textContent = '';
    $('error').textContent = err instanceof TypeError ? 'Geen verbinding met de server.' : err.message;
    $('error').hidden = false;
  }
}

load();
