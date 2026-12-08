// Homepage (/) and Marketingland (/marketingland/): static files, checked without a browser.
// The push physics lives inline in index.html between "physics:start" and "physics:end";
// the test cuts that block out and runs it, so / stays one self-contained file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const home = readFileSync(join(repo, 'index.html'), 'utf8');

function physics() {
  const m = home.match(/\/\/ physics:start[^\n]*\n([\s\S]*?)\/\/ physics:end/);
  assert.ok(m, 'physics block found in index.html');
  return new Function(`${m[1]}\nreturn { stepLetter, PHYS };`)();
}
const { stepLetter, PHYS } = physics();
const fresh = () => ({ x: 0, y: 0, vx: 0, vy: 0, lastPush: -1e9, rest: true });
function run(s, seconds, pointer, start) {
  let now = start;
  for (let i = 0; i < Math.round(seconds * 60); i++) {
    now += 1 / 60;
    s = stepLetter(s, 1 / 60, pointer, now);
  }
  return { s, now };
}

test('homepage: static hello world with links, no live features', () => {
  assert.match(home, /hello world/);
  assert.match(home, /<html lang="nl">/);
  assert.match(home, /<title>carldrx<\/title>/);
  assert.match(home, /<meta name="robots" content="noindex,nofollow"/);
  assert.match(home, /prefers-reduced-motion/);
  assert.match(home, /steps\(1\)/);
  assert.doesNotMatch(home, /EventSource/);
  assert.doesNotMatch(home, /fetch\(/);
  assert.doesNotMatch(home, /<script[^>]+src=/i, 'no external scripts');
  assert.doesNotMatch(home, /<link[^>]+href="https?:/i, 'no external stylesheets or fonts');
  assert.match(home, /<a href="\/marketingland\/">marketing land<\/a>/);
  assert.match(home, /<a href="https:\/\/www\.linkedin\.com\/in\/carldieryckx" target="_blank" rel="noopener noreferrer">linkedin<\/a>/);
  // The only absolute URL on the page is the LinkedIn link.
  const urls = home.match(/https?:\/\/[^\s"')]+/g) ?? [];
  assert.deepEqual([...new Set(urls)], ['https://www.linkedin.com/in/carldieryckx']);
});

test('homepage: footer links to /pong between marketing land and linkedin', () => {
  const footer = home.match(/<footer>([\s\S]*?)<\/footer>/);
  assert.ok(footer, 'footer found');
  assert.match(footer[1], /<a href="\/pong">pong<\/a>/);
  const sep = '<span class="sep" aria-hidden="true">·</span>';
  assert.ok(
    footer[1].includes('<a href="/marketingland/">marketing land</a>' + sep + '<a href="/pong">pong</a>' + sep + '<a href="https://www.linkedin.com/in/carldieryckx"'),
    'pong sits between marketing land and linkedin with the same separator',
  );
});

test('homepage: hello world typography matches /lab (small, minimal)', () => {
  const css = home.match(/<style>([\s\S]*?)<\/style>/)[1];
  const rule = (sel) => {
    const m = css.match(new RegExp('(?:^|\\n)\\s*' + sel.replace(/[.#]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
    assert.ok(m, `rule ${sel} found`);
    return m[1].replace(/\s+/g, ' ');
  };
  const hello = rule('#hello');
  assert.match(hello, /font-size: clamp\(1\.25rem, ?1rem \+ 1\.2vw, ?1\.75rem\)/);
  assert.match(hello, /line-height: 1\.6/);
  assert.match(hello, /letter-spacing: -0?\.005em/);
  assert.match(hello, /font-weight: 400/, 'h1 not bold');
  const body = rule('body');
  assert.match(body, /font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif/);
  assert.match(body, /-webkit-font-smoothing: antialiased/);
  assert.match(body, /text-rendering: optimizeLegibility/);
  const caret = rule('#hello .caret');
  assert.match(caret, /width: 0?\.07em/);
  assert.match(caret, /height: 1\.05em/);
  assert.match(caret, /margin-left: 0?\.06em/);
  assert.match(caret, /vertical-align: -0?\.17em/);
  assert.match(caret, /animation: caret 1\.1s steps\(1\) infinite/);
  assert.match(css, /@keyframes caret \{ 50% \{ opacity: 0; \} \}/);
  // Reduced motion: caret hidden, like /lab.
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*#hello \.caret \{ display: none; \}/);
});

test('marketingland lives in /marketingland/ with relative paths', () => {
  const dir = join(repo, 'marketingland');
  const page = readFileSync(join(dir, 'index.html'), 'utf8');
  assert.match(page, /href="style\.css\?v=\d+"/);
  assert.match(page, /src="main\.js\?v=\d+"/);
  for (const f of ['main.js', 'sky.js', 'style.css', 'fonts/Bangers-Regular.ttf', 'fonts/OFL.txt']) {
    assert.ok(existsSync(join(dir, f)), `marketingland/${f} exists`);
  }
  const main = readFileSync(join(dir, 'main.js'), 'utf8');
  assert.match(main, /loadAsync\('fonts\/Bangers-Regular\.ttf\?v=\d+'\)/);
  assert.match(main, /from '\.\/sky\.js\?v=\d+'/);
  assert.match(readFileSync(join(dir, 'sky.js'), 'utf8'), /const API = '\/public-api\/clouds'/);
  // /jobs and /finance load /fonts/Bangers-Regular.ttf; that copy stays in the root.
  assert.ok(existsSync(join(repo, 'fonts', 'Bangers-Regular.ttf')));
  for (const f of ['main.js', 'sky.js', 'style.css']) assert.ok(!existsSync(join(repo, f)), `${f} no longer in root`);
});

test('physics: pointer inside the radius pushes the letter away', () => {
  const s = stepLetter(fresh(), 1 / 60, { x: 30, y: 0 }, 10);
  assert.ok(s.vx < 0, 'pushed to the left, away from the pointer');
  assert.equal(s.lastPush, 10);
  assert.equal(s.rest, false);
  // Closer pushes harder.
  const near = stepLetter(fresh(), 1 / 60, { x: 10, y: 0 }, 10);
  assert.ok(Math.abs(near.vx) > Math.abs(s.vx));
});

test('physics: pointer outside the radius does nothing', () => {
  const s = stepLetter(fresh(), 1 / 60, { x: PHYS.radius + 5, y: 0 }, 10);
  assert.deepEqual(s, { ...fresh(), rest: true });
});

test('physics: letter waits, then floats back slowly without overshoot', () => {
  let { s, now } = run(fresh(), 0.3, { x: 20, y: 10 }, 0);
  const pushedAt = s.lastPush;
  ({ s, now } = run(s, 0.5, null, now));
  assert.ok(Math.hypot(s.x, s.y) > 20, 'pushed away');
  // Still away just before the hold ends.
  ({ s, now } = run(s, PHYS.hold - (now - pushedAt) - 0.05, null, now));
  const away = Math.hypot(s.x, s.y);
  assert.ok(away > 20);
  // 0.5 s into the return it has moved, but is not home yet (slow, no snap).
  ({ s, now } = run(s, 0.55, null, now));
  const mid = Math.hypot(s.x, s.y);
  assert.ok(mid < away && mid > 2, `halfway: ${mid}`);
  // Never crosses past home (x keeps its sign), and rests within ~3 s.
  const sign = Math.sign(s.x);
  for (let i = 0; i < 180 && !s.rest; i++) {
    now += 1 / 60;
    s = stepLetter(s, 1 / 60, null, now);
    assert.ok(Math.sign(s.x) === sign || s.x === 0);
  }
  assert.equal(s.rest, true);
  assert.equal(s.x, 0);
  assert.equal(s.y, 0);
});

test('physics: pushing again while returning restarts the wait from the current spot', () => {
  let { s, now } = run(fresh(), 0.3, { x: 20, y: 0 }, 0);
  ({ s, now } = run(s, PHYS.hold + 0.5, null, now)); // now floating back
  const before = s.x;
  assert.ok(before < 0 && !s.rest);
  // Pointer right next to the letter's current position (to its right): push again.
  const next = stepLetter(s, 1 / 60, { x: s.x + 15, y: 0 }, now + 1 / 60);
  assert.equal(next.lastPush, now + 1 / 60);
  assert.ok(next.vx < s.vx, 'pushed further left');
  assert.ok(Math.abs(next.x - before) < 5, 'continues smoothly from where it was');
  // Keep the pointer there briefly (it follows the letter), then let go.
  ({ s, now } = { s: next, now: now + 1 / 60 });
  for (let i = 0; i < 6; i++) { now += 1 / 60; s = stepLetter(s, 1 / 60, { x: s.x + 15, y: 0 }, now); }
  assert.ok(s.x < before, 'pushed further away');
  // The wait restarts: a second later it has not started floating home.
  const far = s.x;
  ({ s, now } = run(s, 1, null, now));
  assert.ok(now - s.lastPush < PHYS.hold);
  assert.ok(s.x <= far, 'no spring back during the wait');
  // And after the new wait it does come home.
  ({ s, now } = run(s, PHYS.hold + 3, null, now));
  assert.equal(s.rest, true);
});

test('physics: large frame gaps are clamped', () => {
  const s = stepLetter(fresh(), 5, { x: 10, y: 0 }, 1);
  assert.ok(Math.abs(s.x) < 20);
});
