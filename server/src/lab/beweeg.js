// Server-rendered /lab/beweeg page: the iPhone is a remote control for /lab. The /lab text is shown
// here big, white on black and static; tilting the phone moves the text on /lab (the laptop), live.
// No external requests, no libraries.
// - text: rendered server-side, then fetched from GET /lab/text on load and every 30 s (textContent only);
// - Start button: asks DeviceOrientationEvent.requestPermission() (iOS, needs a tap) and then follows gamma;
// - remote: the low-pass filtered gamma (0.8/0.2) is POSTed to /lab/tilt from requestAnimationFrame,
//   at most every 50 ms (~20/s) when it changed by more than 0.2 deg, and at least every 250 ms as a
//   keepalive (well within the 1 s after which /lab eases back to the centre);
// - indicator: a small white dot on a thin level line moves left/right with the filtered gamma;
// - refused, no sensor or prefers-reduced-motion: no POST, no dot, text stays, no error.
// This page reuses the /lab headers (CSP with a per-response nonce, connect-src 'self').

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
letter-spacing:-.01em;text-align:center;white-space:pre-wrap;overflow-wrap:anywhere}
#t.empty{opacity:.3;font-weight:300}
#lvl{position:absolute;left:50%;bottom:calc(env(safe-area-inset-bottom) + 2.6rem);width:60vw;height:1px;margin-left:-30vw;
background:rgba(255,255,255,.18)}
#lvl[hidden]{display:none}
#dot{position:absolute;left:50%;top:50%;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;background:#fff;will-change:transform}
#start{position:absolute;left:50%;bottom:calc(env(safe-area-inset-bottom) + 2rem);transform:translateX(-50%);
padding:.45rem 1.1rem;border:1px solid rgba(255,255,255,.35);border-radius:999px;background:transparent;color:rgba(255,255,255,.75);
font:inherit;font-size:.85rem;letter-spacing:.04em;cursor:pointer}
#start:active{background:rgba(255,255,255,.12)}
#start[hidden]{display:none}
`.trim();

// Low-pass weights, send interval/threshold/keepalive and the dot range are spelled out in the
// script itself so they are easy to find and to test.
const SCRIPT = `
(function(){
var t=document.getElementById('t'),b=document.getElementById('start'),lvl=document.getElementById('lvl'),dot=document.getElementById('dot');if(!t)return;
var mq=window.matchMedia?window.matchMedia('(prefers-reduced-motion: reduce)'):null;
function reduced(){return !!(mq&&mq.matches)}
var cur=t.classList.contains('empty')?'':t.textContent;
function show(s){if(typeof s!=='string'||s===cur)return;cur=s;
if(s){t.textContent=s;t.classList.remove('empty');t.removeAttribute('aria-label');}
else{t.textContent='\\u2014';t.classList.add('empty');t.setAttribute('aria-label','Geen tekst');}}
function load(){try{fetch('/lab/text',{cache:'no-store',credentials:'omit'}).then(function(r){return r.ok?r.json():null})
.then(function(d){if(d)show(d.text)}).catch(function(){});}catch(_){}}
load();setInterval(load,30000);
var raw=0,filtered=0,have=false,on=false,sentAt=-1e9,sentVal=null,inflight=0;
function onTilt(e){var g=e&&e.gamma;if(typeof g!=='number'||!isFinite(g))return;raw=Math.max(-90,Math.min(90,g));have=true;}
function send(v){if(inflight>=2)return false;inflight++;
try{fetch('/lab/tilt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({gamma:v}),
cache:'no-store',credentials:'omit'}).then(function(){inflight--},function(){inflight--});}catch(_){inflight--;return false}
return true;}
function frame(ts){requestAnimationFrame(frame);if(!have)return;
if(reduced()){if(lvl)lvl.hidden=true;return;}
filtered=0.8*filtered+0.2*raw;
if(dot){var w=(lvl&&lvl.offsetWidth)||0;var x=Math.max(-w/2,Math.min(w/2,filtered/90*w/2));dot.style.transform='translate3d('+x.toFixed(1)+'px,0,0)';}
var v=Math.round(filtered*10)/10||0;var dt=ts-sentAt;
if(dt>=50&&(sentVal===null||Math.abs(v-sentVal)>0.2||dt>=250)){if(send(v)){sentAt=ts;sentVal=v;}}}
function begin(){if(on)return;on=true;if(lvl)lvl.hidden=false;window.addEventListener('deviceorientation',onTilt);requestAnimationFrame(frame);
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
<div id="lvl" hidden aria-hidden="true"><div id="dot"></div></div>
<button id="start" type="button" hidden>Start</button>
<script nonce="${escapeHtml(nonce)}">${SCRIPT}</script>
</body>
</html>
`;
}
