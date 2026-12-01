// Vacatures rond Kortrijk. Pure JS, geen externe requests behalve GET /api/jobs.
// Schema: zie JOBS.md. Alle tekst uit de data gaat via esc() de DOM in.

import {
  CATEGORY_LABELS, DEFAULT_FILTERS, MAX_KM,
  cleanJobs, countByCategory, countTourism, distinct, filterJobs, filtersToHash, parseFilters, sortJobs, townOptions,
} from './filter.js?v=3';
import { esc, tourismBadge, tourismWhy } from './render.js?v=3';

const $ = (id) => document.getElementById(id);
const TZ = 'Europe/Brussels';
const PAGE = 50;
const km = new Intl.NumberFormat('nl-BE', { maximumFractionDigits: 1 });

const state = { jobs: [], filters: { ...DEFAULT_FILTERS }, shown: PAGE };

/* ---------------- Laden ---------------- */
function showError(text) {
  const b = $('banner');
  b.textContent = text;
  b.hidden = false;
  $('updated').textContent = 'Geen gegevens';
}

async function fetchData() {
  let res;
  try {
    res = await fetch('/api/jobs', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
  } catch {
    return { error: 'Geen verbinding met de server. Controleer je internetverbinding en herlaad de pagina.' };
  }
  if (res.status === 401 || res.status === 403) {
    return { error: 'Je bent niet (meer) aangemeld of hebt geen toegang. Herlaad de pagina om opnieuw in te loggen.' };
  }
  if (res.status === 404) return { error: 'Er zijn nog geen vacatures beschikbaar.' };
  if (!res.ok) return { error: `De vacatures konden niet geladen worden (fout ${res.status}). Probeer het later opnieuw.` };
  let data;
  try {
    data = await res.json();
  } catch {
    // Bv. een loginpagina van Cloudflare Access na een verlopen sessie.
    return { error: 'Onverwacht antwoord van de server. Je sessie is mogelijk verlopen: herlaad de pagina.' };
  }
  if (!data || !Array.isArray(data.jobs)) return { error: 'De gegevens hebben een onverwacht formaat.' };
  return { data };
}

const fmtDateTime = (s) => {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString('nl-BE', { timeZone: TZ, dateStyle: 'long', timeStyle: 'short' });
};
const fmtDate = (s) => {
  const d = new Date(s);
  return s && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('nl-BE', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' }) : null;
};
const fmtKm = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${km.format(v)} km` : 'regionaal');

function init(data) {
  state.jobs = cleanJobs(data.jobs);
  const when = fmtDateTime(data.scraped_at);
  $('updated').textContent = when ? `Laatst gescrapet: ${when}` : 'Laatst gescrapet: onbekend';
  const o = data.origin || {};
  if (Number.isFinite(Number(o.radius_km))) $('radius').textContent = `Privé · binnen ${km.format(Number(o.radius_km))} km van ${o.city || 'Kortrijk'}`;
  if (o.distance_method) $('method').textContent = `Afstand: ${o.distance_method}.`;
  renderSources(data.sources);

  setupFilters();
  $('content').hidden = false;
  if (!state.jobs.length) showError('Het vacaturebestand bevat nog geen vacatures.');
  render();
}

/* ---------------- Filters ---------------- */
const form = () => $('filters');
const options = (list, all) => [`<option value="">${esc(all)}</option>`, ...list].join('');

function fillSelects() {
  const f = form();
  f.cat.innerHTML = options(Object.entries(CATEGORY_LABELS).map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`), 'Alle categorieën');
  f.town.innerHTML = options(townOptions(state.jobs).map((t) =>
    `<option value="${esc(t.name)}">${esc(t.name)} (${t.distance_km === null ? 'regionaal' : esc(fmtKm(t.distance_km))}, ${t.count})</option>`), 'Alle gemeenten');
  f.contract.innerHTML = options(distinct(state.jobs, 'contract_type').map((c) => `<option value="${esc(c)}">${esc(c)}</option>`), 'Alle contracten');
  f.source.innerHTML = options(distinct(state.jobs, 'source').map((s) => `<option value="${esc(s)}">${esc(s)}</option>`), 'Alle bronnen');
}

function writeForm() {
  const f = form();
  const s = state.filters;
  const set = (el, v) => {
    el.value = v;
    if (el.value !== v) el.value = ''; // onbekende waarde (bv. oude link)
  };
  set(f.cat, s.cat);
  set(f.town, s.town);
  set(f.contract, s.contract);
  set(f.source, s.source);
  f.sort.value = s.sort;
  f.km.value = String(s.km);
  f.q.value = s.q;
  f.regional.checked = s.regional;
  f.toerisme.checked = s.toerisme;
  $('km-label').textContent = `${km.format(s.km)} km`;
}

function readForm() {
  const f = form();
  return {
    cat: f.cat.value, town: f.town.value, km: Number(f.km.value), regional: f.regional.checked, toerisme: f.toerisme.checked,
    q: f.q.value, contract: f.contract.value, source: f.source.value, sort: f.sort.value,
  };
}

function setupFilters() {
  fillSelects();
  state.filters = parseFilters(location.hash);
  writeForm();
  const apply = () => {
    state.filters = readForm();
    state.shown = PAGE;
    $('km-label').textContent = `${km.format(state.filters.km)} km`;
    history.replaceState(null, '', filtersToHash(state.filters) || location.pathname);
    render();
  };
  form().addEventListener('input', apply);
  form().addEventListener('change', apply);
  form().addEventListener('submit', (e) => e.preventDefault());
  $('reset').addEventListener('click', () => {
    state.filters = { ...DEFAULT_FILTERS };
    writeForm();
    apply();
  });
  $('more').addEventListener('click', () => {
    state.shown += PAGE;
    renderList();
  });
  window.addEventListener('hashchange', () => {
    state.filters = parseFilters(location.hash);
    state.shown = PAGE;
    writeForm();
    render();
  });
}

/* ---------------- Weergave ---------------- */
function current() {
  return sortJobs(filterJobs(state.jobs, state.filters), state.filters.sort);
}

function render() {
  renderKpis();
  renderList();
}

function renderKpis() {
  // Telling binnen de huidige filters, behalve de categorie zelf: zo zie je wat elke keuze oplevert.
  const base = filterJobs(state.jobs, { ...state.filters, cat: '' });
  const counts = countByCategory(base);
  const tile = (cat, label, n) => {
    const active = state.filters.cat === cat;
    return `<button type="button" class="stat${active ? ' active' : ''}" data-cat="${esc(cat)}" aria-pressed="${active}">
      <span class="l">${esc(label)}</span><span class="v">${n.toLocaleString('nl-BE')}</span></button>`;
  };
  $('kpis').innerHTML = [
    tile('', 'Alle', base.length),
    ...Object.entries(CATEGORY_LABELS).map(([c, l]) => tile(c, l, counts[c])),
  ].join('');
  $('kpis').querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => {
    form().cat.value = b.dataset.cat;
    form().cat.dispatchEvent(new Event('change', { bubbles: true }));
  }));
}

function jobItem(j) {
  const posted = fmtDate(j.date_posted);
  const meta = [
    tourismBadge(j),
    `<span class="tag cat-${esc(j.category)}">${esc(CATEGORY_LABELS[j.category] || j.category)}</span>`,
    j.contract_type ? `<span>${esc(j.contract_type)}</span>` : '',
    `<span>${esc(j.source)}</span>`,
    posted ? `<span>Geplaatst ${esc(posted)}</span>` : '',
  ].filter(Boolean).join('<span class="dot" aria-hidden="true">·</span>');
  return `<li class="job">
    <div class="job-main">
      <a class="job-title" href="${esc(j.url)}" target="_blank" rel="noopener noreferrer">${esc(j.title)}</a>
      <div class="job-company">${esc(j.company)}</div>
      <div class="job-meta">${meta}</div>
      ${tourismWhy(j)}
    </div>
    <div class="job-where">
      <div class="job-town">${esc(j.location)}</div>
      <div class="job-km">${esc(fmtKm(j.distance_km))}</div>
    </div>
  </li>`;
}

function renderList() {
  const list = current();
  const shown = list.slice(0, state.shown);
  $('jobs').innerHTML = shown.map(jobItem).join('');
  $('empty').hidden = list.length > 0;
  // Aantal met toerisme binnen de andere filters, zodat je ziet wat de schakelaar oplevert.
  $('toerisme-count').textContent = `(${countTourism(filterJobs(state.jobs, { ...state.filters, toerisme: false })).toLocaleString('nl-BE')})`;
  $('more').hidden = list.length <= shown.length;
  $('more').textContent = `Meer tonen (${(list.length - shown.length).toLocaleString('nl-BE')} resterend)`;
  $('count').textContent = list.length === state.jobs.length
    ? `${list.length.toLocaleString('nl-BE')} vacatures`
    : `${list.length.toLocaleString('nl-BE')} van ${state.jobs.length.toLocaleString('nl-BE')} vacatures`;
}

function renderSources(sources) {
  if (!Array.isArray(sources) || !sources.length) return;
  const label = { ok: 'ok', skipped: 'overgeslagen', error: 'fout' };
  const rows = sources.filter((s) => s && typeof s === 'object').map((s) => `<tr>
    <td>${esc(s.name)}</td>
    <td><span class="tag${s.status === 'ok' ? '' : ' warn'}">${esc(label[s.status] || s.status)}</span></td>
    <td class="num">${typeof s.jobs === 'number' ? s.jobs.toLocaleString('nl-BE') : '–'}</td>
    <td>${esc(s.note || '')}</td>
  </tr>`).join('');
  $('sources').innerHTML = `<table class="tbl"><thead><tr><th>Bron</th><th>Status</th><th class="num">Jobs</th><th>Opmerking</th></tr></thead><tbody>${rows}</tbody></table>`;
  $('sources-box').hidden = false;
}

// Grenzen van de afstandsschuif volgen MAX_KM uit filter.js.
form().km.max = String(MAX_KM);

const { data, error } = await fetchData();
if (error) showError(error);
else init(data);
