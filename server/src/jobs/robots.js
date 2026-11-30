// Minimal robots.txt check for the /jobs scraper: groups for `User-agent: *`
// (or our own agent name), Allow/Disallow with `*` and `$`, longest match wins.

function toRegex(rule) {
  const anchored = rule.endsWith('$');
  const body = (anchored ? rule.slice(0, -1) : rule)
    .split('*')
    .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/** Parses robots.txt into a list of { allow, path, re } for the given agent. */
export function parseRobots(text, agent = '*') {
  const want = agent.toLowerCase();
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasAgent) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur || (key !== 'allow' && key !== 'disallow')) continue;
    let path = val;
    // Some sites write absolute URLs in Disallow (e.g. franchise.be).
    try {
      if (/^https?:\/\//i.test(path)) path = new URL(path).pathname;
    } catch { /* keep as is */ }
    if (!path) continue; // "Disallow:" (empty) allows everything
    cur.rules.push({ allow: key === 'allow', path, re: toRegex(path) });
  }
  const own = groups.filter((g) => g.agents.includes(want));
  const chosen = own.length ? own : groups.filter((g) => g.agents.includes('*'));
  return chosen.flatMap((g) => g.rules);
}

/** True when `pathWithQuery` may be fetched under these rules. */
export function isAllowed(rules, pathWithQuery) {
  let best = null;
  for (const r of rules) {
    if (!r.re.test(pathWithQuery)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return !best || best.allow;
}
