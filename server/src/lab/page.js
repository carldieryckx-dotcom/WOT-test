// Server-rendered /lab page: one centred block of plain text, no scripts, no external requests.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

export const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const CSS = `
:root{color-scheme:light dark;--bg:#f6f5f1;--fg:#1c1c1a;--muted:#b9b6ad}
@media (prefers-color-scheme:dark){:root{--bg:#121212;--fg:#e9e6df;--muted:#4a4844}}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{display:flex;align-items:center;justify-content:center;min-height:100vh;min-height:100dvh;padding:3rem 1.5rem;
background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
main{max-width:36rem;width:100%;font-size:clamp(1.25rem,1rem + 1.2vw,1.75rem);line-height:1.6;letter-spacing:-.005em;
text-align:center;white-space:pre-wrap;overflow-wrap:anywhere;hyphens:auto}
main.empty{color:var(--muted)}
`.trim();

export function renderPage(text) {
  const body = text
    ? `<main>${escapeHtml(text)}</main>`
    : '<main class="empty" aria-label="Geen tekst">—</main>';
  return `<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<title>lab</title>
<style>${CSS}</style>
</head>
<body>${body}</body>
</html>
`;
}
