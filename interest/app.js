// Formulier "Jouw 2027" op /interest (DGB-20). Vanilla JS, geen externe requests
// behalve POST /api/interest (zelfde origin). Geen HTML-strings: alles via textContent.
import { DOMAINS, BLOCKERS, AMBITIONS, BUDGETS, TIMINGS, LIMITS } from './options.js';

const $ = (id) => document.getElementById(id);
const form = $('interest-form');
const submit = $('submit');
const formError = $('form-error');

function el(tag, attrs = {}, text) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === true) n.setAttribute(k, '');
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  if (text != null) n.textContent = text;
  return n;
}

/** <label class="..."><input type=…><span>text</span></label> */
function option(cls, type, name, value, text, extra = {}) {
  const label = el('label', { class: cls });
  const input = el('input', { type, name, value, ...extra });
  label.append(input, el('span', {}, text));
  return label;
}

// Interessegebieden: kaart per domein, subthema's als chips zodra het domein gekozen is.
for (const d of DOMAINS) {
  const wrap = el('div', { class: 'pick' });
  const head = el('label', { class: 'pick-head' });
  const box = el('input', { type: 'checkbox', name: 'domain', value: d.id, 'aria-controls': `topics-${d.id}` });
  head.append(box, el('span', { class: 'pick-title' }, d.title));
  const topics = el('fieldset', { class: 'topics', id: `topics-${d.id}`, hidden: true });
  topics.append(el('legend', { class: 'topics-legend' }, `Subthema’s ${d.title} (optioneel)`));
  const chips = el('div', { class: 'chips' });
  for (const [id, text] of d.topics) chips.append(option('chip', 'checkbox', `topic-${d.id}`, id, text));
  topics.append(chips);
  box.addEventListener('change', () => {
    topics.hidden = !box.checked;
    wrap.classList.toggle('is-on', box.checked);
    if (box.checked) clearError('domains-error', $('domains-group'));
  });
  wrap.append(head, topics);
  $('domains').append(wrap);
}
for (const [id, text] of BLOCKERS) $('blockers').append(option('check', 'checkbox', 'blocker', id, text));
for (const [id, text] of AMBITIONS) $('ambition').append(option('pill', 'radio', 'ambition', id, text, { required: true }));
for (const [id, text] of BUDGETS) $('budget').append(option('pill', 'radio', 'budget', id, text));
for (const [id, text] of TIMINGS) $('timing').append(option('pill', 'radio', 'timing', id, text));
form.hidden = false;

// Tekenteller voor het vrije veld.
const message = $('f-message');
const counter = $('f-message-count');
message.addEventListener('input', () => {
  counter.textContent = `${message.value.length} / ${LIMITS.message} tekens`;
});

function showError(id, text, target) {
  const p = $(id);
  p.textContent = text;
  p.hidden = false;
  if (target) target.setAttribute('aria-invalid', 'true');
}
function clearError(id, target) {
  const p = $(id);
  p.textContent = '';
  p.hidden = true;
  if (target) target.removeAttribute('aria-invalid');
}

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/;

/** Client-side check (de server controleert alles opnieuw). Geeft het eerste foute element terug. */
function check() {
  let first = null;
  const fail = (id, text, target, focus = target) => {
    showError(id, text, target);
    first ??= focus;
  };
  const chosen = form.querySelectorAll('input[name="domain"]:checked');
  if (!chosen.length) fail('domains-error', 'Kies minstens één interessegebied.', $('domains-group'), form.querySelector('input[name="domain"]'));
  else clearError('domains-error', $('domains-group'));

  if (!form.querySelector('input[name="ambition"]:checked')) fail('ambition-error', 'Kies je ambitie.', $('ambition-group'), form.querySelector('input[name="ambition"]'));
  else clearError('ambition-error', $('ambition-group'));

  for (const [key, label] of [['name', 'je naam'], ['company', 'je bedrijf']]) {
    const input = $(`f-${key}`);
    if (!input.value.trim()) fail(`f-${key}-error`, `Vul ${label} in.`, input);
    else clearError(`f-${key}-error`, input);
  }
  const email = $('f-email');
  if (!email.value.trim()) fail('f-email-error', 'Vul je e-mailadres in.', email);
  else if (!EMAIL_RE.test(email.value.trim())) fail('f-email-error', 'Vul een geldig e-mailadres in.', email);
  else clearError('f-email-error', email);

  const consent = $('f-consent');
  if (!consent.checked) fail('f-consent-error', 'Geef toestemming om je te contacteren.', consent);
  else clearError('f-consent-error', consent);
  return first;
}

function payload() {
  const values = (name) => [...form.querySelectorAll(`input[name="${name}"]:checked`)].map((i) => i.value);
  const radio = (name) => form.querySelector(`input[name="${name}"]:checked`)?.value ?? null;
  const val = (id) => $(id).value.trim();
  return {
    domains: values('domain').map((id) => ({ id, topics: values(`topic-${id}`) })),
    blockers: values('blocker'),
    ambition: radio('ambition'),
    budget: radio('budget'),
    timing: radio('timing'),
    name: val('f-name'),
    company: val('f-company'),
    email: val('f-email'),
    role: val('f-role') || null,
    message: val('f-message') || null,
    consent: $('f-consent').checked,
    website: $('f-website').value,
  };
}

function setBusy(busy) {
  submit.disabled = busy;
  submit.setAttribute('aria-busy', String(busy));
  submit.textContent = busy ? 'Bezig met versturen…' : 'Verstuur mijn prioriteiten';
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  formError.hidden = true;
  const bad = check();
  if (bad) {
    bad.focus();
    return;
  }
  setBusy(true);
  try {
    const res = await fetch('/api/interest', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload()),
    });
    if (res.ok) {
      form.hidden = true;
      const thanks = $('thanks');
      thanks.hidden = false;
      thanks.focus();
      return;
    }
    let msg = '';
    try {
      msg = (await res.json())?.error || '';
    } catch {
      /* geen JSON */
    }
    if (res.status === 401 || res.status === 403) msg = 'Je sessie is verlopen. Herlaad de pagina en probeer opnieuw.';
    else if (res.status === 429) msg = 'Te veel inzendingen na elkaar. Probeer het over een tiental minuten opnieuw.';
    else if (res.status >= 500 || !msg) msg = 'Er ging iets mis bij het versturen. Probeer het later opnieuw.';
    throw new Error(msg);
  } catch (err) {
    formError.textContent = err instanceof TypeError ? 'Geen verbinding. Controleer je internet en probeer opnieuw.' : err.message;
    formError.hidden = false;
    formError.focus();
  } finally {
    setBusy(false);
  }
});
