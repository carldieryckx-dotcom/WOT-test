// Server-rendered /lab/beweeg page: the /lab text, big and white on black, and it moves left/right
// with the tilt of the phone (iPhone Safari). No external requests, no libraries.
// - text: rendered server-side, then fetched from GET /lab/text on load and every 30 s (textContent only);
// - Start button: asks DeviceOrientationEvent.requestPermission() (iOS, needs a tap) and then follows gamma;
// - movement: translateX = gamma * 5 px, low-pass 0.8/0.2, clamped so the text stays on screen,
//   rendered in requestAnimationFrame (the event handler only updates the target);
// - prefers-reduced-motion: no Start button, no movement, text static.
// /lab itself (page.js) is untouched; this page reuses its headers (CSP with a per-response nonce).

import { escapeHtml } from './page.js';

const CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;background:#000;color:#fff;overscroll-behavior:none}
body{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;height:100vh;height:100svh;height:100dvh;
padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
font-family:system-ui,-apple-system,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased;
-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;touch-action:none}
#t{display:inline-block;max-width:90vw;margin:0;font-size:clamp(2rem,10vw,5rem);font-weight:600;line-height:1.15;
letter-spacing:-.01em;text-align:center;white-space:pre-wrap;overflow-wrap:anywhere;will-change:transform}
#t.empty{opacity:.3;font-weight:300}
#start{position:absolute;left:50%;bottom:calc(env(safe-area-inset-bottom) + 2rem);transform:translateX(-50%);
padding:.45rem 1.1rem;border:1px solid rgba(255,255,255,.35);border-radius:999px;background:transparent;color:rgba(255,255,255,.75);
font:inherit;font-size:.85rem;letter-spacing:.04em;cursor:pointer}
#start:active{background:rgba(255,255,255,.12)}
#start[hidden]{display:none}
`.trim();

// Tilt factor (px per degree of gamma), low-pass weights and refresh interval are spelled out in
// the script itself so they are easy to find and to test.
const SCRIPT = `
(function(){
var t=document.getElementById('t'),b=document.getElementById('start');if(!t)return;
var mq=window.matchMedia?window.matchMedia('(prefers-reduced-motion: reduce)'):null;
function reduced(){return !!(mq&&mq.matches)}
var cur=t.classList.contains('empty')?'':t.textContent;
function show(s){if(typeof s!=='string'||s===cur)return;cur=s;
if(s){t.textContent=s;t.classList.remove('empty');t.removeAttribute('aria-label');}
else{t.textContent='\\u2014';t.classList.add('empty');t.setAttribute('aria-label','Geen tekst');}}
function load(){try{fetch('/lab/text',{cache:'no-store',credentials:'omit'}).then(function(r){return r.ok?r.json():null})
.then(function(d){if(d)show(d.text)}).catch(function(){});}catch(_){}}
load();setInterval(load,30000);
var target=0,filtered=0,raf=0,on=false;
function limit(x){var vw=document.documentElement.clientWidth||window.innerWidth||0;var m=Math.max(0,(vw-t.offsetWidth)/2);
return Math.max(-m,Math.min(m,x));}
function onTilt(e){var g=e&&e.gamma;if(typeof g!=='number'||!isFinite(g))return;target=g*5;}
function frame(){raf=requestAnimationFrame(frame);var goal=reduced()?0:limit(target);
filtered=limit(0.8*filtered+0.2*goal);if(Math.abs(filtered)<0.01)filtered=0;
t.style.transform='translate3d('+filtered.toFixed(2)+'px,0,0)';}
function begin(){if(on)return;on=true;window.addEventListener('deviceorientation',onTilt);raf=requestAnimationFrame(frame);
try{var o=window.screen&&window.screen.orientation;if(o&&o.lock){var p=o.lock('portrait');if(p&&p.catch)p.catch(function(){});}}catch(_){}}
if(!b)return;
if(reduced())return;
b.hidden=false;
b.addEventListener('click',function(){b.hidden=true;b.blur&&b.blur();
var D=window.DeviceOrientationEvent;
if(D&&typeof D.requestPermission==='function'){
try{D.requestPermission().then(function(s){if(s==='granted')begin();}).catch(function(){});}catch(_){}
}else if(D||('ondeviceorientation' in window)){begin();}
});
})();
`.trim();

/** @param {string} text  @param {string} nonce  base64 nonce, must match the CSP of this response */
export function renderBeweegPage(text, nonce) {
  const body = text
    ? `<p id="t">${escapeHtml(text)}</p>`
    : '<p id="t" class="empty" aria-label="Geen tekst">—</p>';
  return `<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#000000">
<title>lab</title>
<style>${CSS}</style>
</head>
<body>${body}
<button id="start" type="button" hidden>Start</button>
<script nonce="${escapeHtml(nonce)}">${SCRIPT}</script>
</body>
</html>
`;
}
