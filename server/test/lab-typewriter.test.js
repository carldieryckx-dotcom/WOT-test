import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTypewriter, TYPEWRITER_SOURCE } from '../src/lab/typewriter.js';
import { renderPage } from '../src/lab/page.js';

// Fake clock: timers run only when the test advances time.
function clock() {
  let now = 0, id = 0;
  const timers = new Map();
  return {
    schedule: (fn, ms) => { timers.set(++id, { fn, at: now + ms }); return id; },
    cancel: (h) => timers.delete(h),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
    pending: () => timers.size,
    now: () => now,
  };
}

function setup({ reduced: startReduced = false, ...opts } = {}) {
  const c = clock();
  const frames = [];
  let reduced = startReduced;
  const tw = createTypewriter({
    render: (v) => frames.push(v),
    schedule: c.schedule,
    cancel: c.cancel,
    reduced: () => reduced,
    ...opts,
  });
  return { tw, c, frames, texts: () => frames.map((f) => (f.empty ? '—' : f.text)), setReduced: (r) => { reduced = r; } };
}

test('first load types the text in, character by character, nothing erased', () => {
  const { tw, c, texts, frames } = setup();
  tw.set('Hoi');
  c.advance(10_000);
  assert.deepEqual(texts(), ['', 'H', 'Ho', 'Hoi']);
  assert.equal(frames.at(-1).busy, false);
  assert.ok(frames.slice(0, -1).every((f) => f.busy));
});

test('a new text erases the old one first (backspace), then types the new one', () => {
  const { tw, c, texts, frames } = setup();
  tw.set('ab');
  c.advance(10_000);
  frames.length = 0;
  tw.set('xyz');
  c.advance(10_000);
  assert.deepEqual(texts(), ['ab', 'a', '', 'x', 'xy', 'xyz']);
  assert.equal(tw.shown(), 'xyz');
});

test('speed: ~50 ms per typed character, erasing twice as fast', () => {
  const { tw, c } = setup();
  tw.set('abcd');
  c.advance(199);
  assert.equal(tw.shown(), 'abc');
  c.advance(1);
  assert.equal(tw.shown(), 'abcd');
  tw.set('');
  c.advance(75);
  assert.equal(tw.shown(), 'a');
  c.advance(25);
  assert.equal(tw.shown(), '');
});

test('long text: typing and erasing each take at most ~3 s (within one 16 ms tick)', () => {
  const { tw, c } = setup();
  const long = 'x'.repeat(2000);
  tw.set(long);
  c.advance(2900);
  assert.notEqual(tw.shown(), long); // still proportionally paced, not instant
  c.advance(116);
  assert.equal(tw.shown(), long);
  assert.equal(tw.busy(), false);
  tw.set('');
  c.advance(3016);
  assert.equal(tw.shown(), '');
  assert.equal(tw.busy(), false);
});

test('code points, not UTF-16 units: an emoji is one keystroke', () => {
  const { tw, c, texts } = setup();
  tw.set('a😀b');
  c.advance(10_000);
  assert.deepEqual(texts(), ['', 'a', 'a😀', 'a😀b']);
});

test('a newer text breaks off the animation: erase from where it was, then type only the newest', () => {
  const { tw, c, texts, frames } = setup();
  tw.set('abcd');
  c.advance(100); // 'ab' typed
  assert.equal(tw.shown(), 'ab');
  frames.length = 0;
  tw.set('X');
  c.advance(1);
  tw.set('YZ'); // while still erasing: no queue, X is never typed
  c.advance(10_000);
  assert.deepEqual(texts(), ['ab', 'ab', 'a', '', 'Y', 'YZ']);
  assert.ok(!texts().includes('X'));
  assert.equal(c.pending(), 0);
});

test('the same text again does nothing', () => {
  const { tw, c, frames } = setup();
  tw.set('hoi');
  c.advance(10_000);
  const n = frames.length;
  tw.set('hoi');
  assert.equal(frames.length, n);
  assert.equal(c.pending(), 0);
});

test('reduced motion: instant switch, no timers', () => {
  const { tw, c, frames, setReduced } = setup({ reduced: true });
  tw.set('Hallo');
  assert.deepEqual(frames, [{ text: 'Hallo', empty: false, busy: false }]);
  tw.set('');
  assert.deepEqual(frames.at(-1), { text: '', empty: true, busy: false });
  assert.equal(c.pending(), 0);
  // switching to reduced motion mid-animation jumps straight to the newest text
  setReduced(false);
  tw.set('abc');
  c.advance(60);
  setReduced(true);
  tw.set('nieuw');
  assert.deepEqual(frames.at(-1), { text: 'nieuw', empty: false, busy: false });
  assert.equal(c.pending(), 0);
});

test('empty state: the dash is the end state, never typed', () => {
  const { tw, c, texts, frames } = setup();
  tw.set('');
  assert.deepEqual(frames, [{ text: '', empty: true, busy: false }]);
  tw.set('ab');
  c.advance(10_000);
  tw.set('');
  c.advance(10_000);
  // dash -> (dash gone) typing -> erasing -> dash
  assert.deepEqual(texts(), ['—', '', 'a', 'ab', 'ab', 'a', '—']);
  assert.ok(frames.every((f) => !f.empty || f.text === ''));
});

test('non-strings are ignored', () => {
  const { tw, frames } = setup();
  tw.set(undefined);
  tw.set({ text: 'x' });
  assert.equal(frames.length, 0);
});

// ---- the inlined page script, run against a tiny fake DOM ----

function runPage(text, { reduced = false } = {}) {
  const html = renderPage(text, 'bm9uY2U=');
  const src = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1];
  const initial = /<main([^>]*)>([\s\S]*?)<\/main>/.exec(html);
  const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const c = clock();
  const classes = new Set(/class="empty"/.test(initial[1]) ? ['empty'] : []);
  const attrs = new Map();
  const writes = [];
  let content = unescape(initial[2]);
  const main = {
    get textContent() { return content; },
    set textContent(v) { content = String(v); writes.push(content); },
    set innerHTML(_) { throw new Error('innerHTML must not be used'); },
    classList: {
      add: (k) => classes.add(k),
      remove: (k) => classes.delete(k),
      contains: (k) => classes.has(k),
      toggle: (k, on) => (on ? classes.add(k) : classes.delete(k)),
    },
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
  };
  const listeners = {};
  let es;
  class FakeEventSource {
    constructor(url) { this.url = url; this.readyState = 1; es = this; }
    addEventListener(type, fn) { listeners[type] = fn; }
    close() {}
  }
  const window = {
    EventSource: FakeEventSource,
    matchMedia: (q) => ({ matches: reduced && /prefers-reduced-motion: reduce/.test(q) }),
  };
  const document = { querySelector: (s) => (s === 'main' ? main : null) };
  new Function('window', 'document', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'fetch', 'EventSource', src)(
    window, document, c.schedule, c.cancel, () => 0, () => {}, () => Promise.reject(new Error('no')), FakeEventSource,
  );
  return {
    c, classes, attrs, writes, es,
    text: () => content,
    push: (t) => listeners.text({ data: JSON.stringify({ text: t }) }),
  };
}

test('page script: types the server text in on load, without first showing it in full', () => {
  const p = runPage('Hoi');
  assert.equal(p.text(), ''); // cleared in the same tick the script runs
  assert.ok(p.classes.has('tw') && p.classes.has('busy'));
  assert.equal(p.attrs.get('aria-busy'), 'true');
  p.c.advance(10_000);
  assert.deepEqual(p.writes, ['', 'H', 'Ho', 'Hoi']);
  assert.ok(!p.classes.has('busy'));
  assert.equal(p.attrs.has('aria-busy'), false);
  assert.equal(p.es.url, '/lab/events');
});

test('page script: SSE update erases then types; <script> stays plain text via textContent', () => {
  const p = runPage('ab');
  p.c.advance(10_000);
  p.writes.length = 0;
  const evil = '<b>x</b>';
  p.push(evil);
  p.c.advance(10_000);
  assert.equal(p.text(), evil);
  assert.deepEqual(p.writes.slice(0, 3), ['ab', 'a', '']);
  assert.equal(p.writes.at(-1), evil);
  p.push('<script>alert(1)</script>');
  p.c.advance(10_000);
  assert.equal(p.text(), '<script>alert(1)</script>'); // set as text, the fake main throws on innerHTML
});

test('page script: empty state shows the dash, and clearing ends on the dash', () => {
  const e = runPage('');
  assert.equal(e.text(), '—');
  assert.ok(e.classes.has('empty'));
  assert.equal(e.attrs.get('aria-label'), 'Geen tekst');
  e.push('ja');
  assert.equal(e.text(), '');
  assert.ok(!e.classes.has('empty'));
  e.c.advance(10_000);
  e.push('');
  e.c.advance(10_000);
  assert.equal(e.text(), '—');
  assert.ok(e.classes.has('empty'));
});

test('page script: reduced motion switches instantly', () => {
  const p = runPage('Hoi', { reduced: true });
  assert.equal(p.text(), 'Hoi');
  assert.ok(!p.classes.has('busy'));
  p.push('Nieuw');
  assert.equal(p.text(), 'Nieuw');
  assert.equal(p.c.pending(), 0);
});

test('page CSS: caret is a ::after, blinks only when idle, hidden for reduced motion; old fade is gone', () => {
  const html = renderPage('x', 'bm9uY2U=');
  assert.match(html, /main\.tw::after\{content:''/);
  assert.match(html, /main\.tw\.busy::after\{animation:none\}/);
  assert.match(html, /@media \(prefers-reduced-motion:reduce\)\{main\.tw::after\{content:none\}\}/);
  assert.doesNotMatch(html, /\.fade|transition:opacity/);
  assert.ok(html.includes(TYPEWRITER_SOURCE));
  assert.doesNotMatch(TYPEWRITER_SOURCE, /innerHTML|document|window|<\/script/i);
});
