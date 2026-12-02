// Server-rendered /lab page: one centred block of plain text, no external requests.
// A small inline script (CSP nonce per response) keeps the text live via GET /lab/events (SSE),
// with a quiet polling fallback on GET /lab/text. Text is only ever set via textContent.
// Changes appear with a typewriter effect (core in ./typewriter.js, inlined below); with
// prefers-reduced-motion the text switches instantly.
// Remote: `event: tilt` on the same stream (iPhone on /lab/beweeg) shifts <main> sideways with
// translate3d (gamma * 5 px, low-pass, clamped on screen, rAF); after ~1 s without tilt it eases back
// to the centre. Only the transform is touched, never the text. Reduced motion: no shift.

import { TYPEWRITER_SOURCE } from './typewriter.js';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

const CSP_TAIL = "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Headers without a script source (error responses such as 405). */
export const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
  'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; ${CSP_TAIL}`,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

/** Headers for the page itself: only the inline script carrying this nonce may run, and it may only talk to this origin. */
export const pageHeaders = (nonce) => ({
  ...PAGE_HEADERS,
  'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; ${CSP_TAIL}`,
});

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
main.tw::after{content:'';display:inline-block;width:.07em;height:1.05em;margin-left:.06em;vertical-align:-.17em;
background:currentColor;opacity:.5;animation:caret 1.1s steps(1) infinite}
main.tw.busy::after{animation:none}
main.tw.empty::after{content:none}
@keyframes caret{50%{opacity:0}}
@media (prefers-reduced-motion:reduce){main.tw::after{content:none}}
`.trim();

// Live updates. SSE first; if it closes for good or keeps failing, poll /lab/text every 8 s
// and try SSE again after 30 s. Every (re)connect starts with the current text.
// The typewriter erases the visible text and types the newest one; a newer text breaks off a
// running animation. The caret is a CSS ::after on <main>, so the text node stays plain text.
// On load the server-rendered text is cleared in the same tick and typed in (no flash).
const SCRIPT = `
(function(){
var m=document.querySelector('main');if(!m)return;
${TYPEWRITER_SOURCE}
var es=null,poll=null,retry=null,fails=0;
var mq=window.matchMedia?window.matchMedia('(prefers-reduced-motion: reduce)'):null;
var tw=createTypewriter({
render:function(v){m.textContent=v.empty?'\u2014':v.text;m.classList.toggle('empty',v.empty);m.classList.toggle('busy',v.busy);
if(v.empty)m.setAttribute('aria-label','Geen tekst');else m.removeAttribute('aria-label');
if(v.busy)m.setAttribute('aria-busy','true');else m.removeAttribute('aria-busy');},
schedule:function(f,ms){return setTimeout(f,ms)},cancel:function(h){clearTimeout(h)},
reduced:function(){return !!(mq&&mq.matches)}});
m.classList.add('tw');
tw.set(m.classList.contains('empty')?'':m.textContent);
function show(t){tw.set(t);}
function fetchText(){fetch('/lab/text',{cache:'no-store',credentials:'omit'}).then(function(r){return r.ok?r.json():null})
.then(function(d){if(d)show(d.text)}).catch(function(){});}
function startPoll(){if(!poll){poll=setInterval(fetchText,8000);fetchText();}}
function stopPoll(){if(poll){clearInterval(poll);poll=null;}}
var goal=0,tx=0,last=-1e9,fresh=false,ticking=false;
function reduced(){return !!(mq&&mq.matches)}
function limit(x){var vw=document.documentElement.clientWidth||window.innerWidth||0;var mx=Math.max(0,(vw-m.offsetWidth)/2);
return Math.max(-mx,Math.min(mx,x));}
function onTilt(e){if(reduced())return;var g;try{g=JSON.parse(e.data).gamma}catch(_){return}
if(typeof g!=='number'||!isFinite(g))return;goal=Math.max(-90,Math.min(90,g))*5;fresh=true;tick();}
function tick(){if(!ticking&&window.requestAnimationFrame){ticking=true;window.requestAnimationFrame(frame);}}
function frame(ts){ticking=false;if(fresh){fresh=false;last=ts;}
var idle=reduced()||ts-last>1000;
if(idle)tx=0.92*tx;else tx=0.8*tx+0.2*limit(goal);
tx=limit(tx);
if(idle&&Math.abs(tx)<0.05){tx=0;m.style.transform='';return;}
m.style.transform='translate3d('+tx.toFixed(2)+'px,0,0)';tick();}
function connect(){retry=null;if(!window.EventSource){startPoll();return;}
es=new EventSource('/lab/events');
es.onopen=function(){fails=0;stopPoll();};
es.addEventListener('text',function(e){try{show(JSON.parse(e.data).text)}catch(_){}});
es.addEventListener('tilt',onTilt);
es.onerror=function(){fails++;if(es.readyState===2||fails>=3){es.close();startPoll();if(!retry)retry=setTimeout(connect,30000);}};}
connect();
})();
`.trim();

/** @param {string} text  @param {string} nonce  base64 nonce, must match the CSP of this response */
export function renderPage(text, nonce) {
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
<body>${body}
<script nonce="${escapeHtml(nonce)}">${SCRIPT}</script>
</body>
</html>
`;
}
