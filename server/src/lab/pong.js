// Server-rendered Pong pages. No external requests, no libraries (the QR is inline SVG from ./qr.js).
//
// /pong (laptop): black field on a canvas, player paddle left, CPU right, score above, and a small
// QR code (plus the controller URL as plain text and a calm waiting line) in the corner. Every GET makes
// a new room. The game loop runs here in the browser (core in ./pong-game.js, inlined); the input is
// `event: start` and `event: tilt` on GET /pong/events?room=<id>.
// Waiting: score, field and paddles visible, no ball, no serve, CPU still, tilt ignored, the line
// "Scan de QR en druk op Start op je iPhone." under the QR. `event: start` begins play (first serve).
// Controller gone (no tilt for PONG_IDLE_MS, or the stream errors): back to waiting, score kept; the
// next Start replays the interrupted point. Tilt only sets the paddle's target; the core eases towards it.
// prefers-reduced-motion: the field and score are drawn once, no game loop; the QR stays usable.
//
// /pong/ctrl?room=<id> (iPhone): black, a Start button (DeviceOrientationEvent.requestPermission
// on iOS); a granted Start POSTs {"room","start":true} and only on 204 starts sending tilt. Then a small
// dot on a vertical line follows the tilt and lights up while it sends.
// Axis: beta (forward/backward tilt in portrait), relative to how the phone was held at Start
// (tap the screen to re-centre). Low-pass 0.8/0.2 from requestAnimationFrame, POST steadily every
// PONG_SEND_MS (~30/s), changed or not (that doubles as keepalive). Paused for more than a second (screen
// locked, app in the background) or no successful POST for PONG_IDLE_MS: stop sending, show Start again.
// Unknown room: a short calm message (and a 404). Refused, no sensor or reduced motion: no POST, one
// short line of text.
// Both pages use the /lab headers (CSP with a per-response nonce, connect-src 'self', noindex, no-store).

import { escapeHtml } from './page.js';
import { PONG_SOURCE } from './pong-game.js';

/** Degrees of beta (relative to the start position) that move the paddle from the middle to the edge. */
export const PONG_TILT_RANGE = 25;
/** No tilt for this long: the laptop goes back to waiting (the controller stops too without a 204). */
export const PONG_IDLE_MS = 1500;
/** The controller POSTs its tilt this often (~30/s). */
export const PONG_SEND_MS = 33;
/** Waiting line next to the QR on the laptop. */
export const PONG_WAIT_TEXT = 'Scan de QR en druk op Start op je iPhone.';

const HEAD = (title) => `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#000000">
<title>${title}</title>`;

const BASE_CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:#000;color:#fff}
body{font-family:system-ui,-apple-system,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased}
`.trim();

const FIELD_CSS = `${BASE_CSS}
body{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;min-height:100dvh;gap:1.2rem;padding:1.5rem;overflow:hidden}
#s{display:flex;gap:4rem;font-size:clamp(1.6rem,3.5vw,2.6rem);font-weight:200;letter-spacing:.08em;font-variant-numeric:tabular-nums}
#f{display:block;width:min(92vw,calc((100dvh - 9rem) * 1.6));aspect-ratio:8/5;border:1px solid rgba(255,255,255,.35)}
#q{position:fixed;right:1rem;bottom:1rem;width:132px;text-align:center;transition:opacity .6s}
#q.live{opacity:.35}
#q svg{display:block;width:132px;height:132px}
#w{margin:.5rem 0 0;font-size:11px;line-height:1.35;color:rgba(255,255,255,.75)}
#w[hidden]{display:none}
#u{margin:.45rem 0 0;font-size:10px;line-height:1.3;color:rgba(255,255,255,.55);text-transform:lowercase;overflow-wrap:anywhere;-webkit-user-select:all;user-select:all}
#n{position:fixed;left:0;right:0;bottom:1rem;margin:0;text-align:center;font-size:.8rem;color:rgba(255,255,255,.6)}
#n:empty{display:none}
@media (prefers-reduced-motion:reduce){#q{transition:none}}
`.trim();

const FIELD_SCRIPT = `
(function(){
var b=document.body,cv=document.getElementById('f'),sp=document.getElementById('sp'),sc=document.getElementById('sc'),
q=document.getElementById('q'),w=document.getElementById('w'),n=document.getElementById('n');if(!cv||!cv.getContext)return;
var room=b.getAttribute('data-room')||'';
${PONG_SOURCE}
var g=createPong({}),ctx=cv.getContext('2d');
var mq=window.matchMedia?window.matchMedia('(prefers-reduced-motion: reduce)'):null;
function reduced(){return !!(mq&&mq.matches)}
var RANGE=${PONG_TILT_RANGE},IDLE=${PONG_IDLE_MS};
var lastIn=-1e9,lastTs=null,running=false,shownP=-1,shownC=-1,shownW=null;
function now(){return (window.performance&&performance.now)?performance.now():Date.now();}
function size(){var r=window.devicePixelRatio||1,w=cv.clientWidth||800,h=cv.clientHeight||500;
var W=Math.round(w*r),H=Math.round(h*r);if(cv.width!==W||cv.height!==H){cv.width=W;cv.height=H;}}
function ui(st){var waiting=!st.playing||reduced();if(waiting!==shownW){shownW=waiting;if(w)w.hidden=!waiting;
if(q){if(waiting)q.classList.remove('live');else q.classList.add('live');}}}
function draw(){size();var st=g.state(),k=cv.width/st.w;ctx.setTransform(k,0,0,cv.height/st.h,0,0);
ctx.fillStyle='#000';ctx.fillRect(0,0,st.w,st.h);ctx.fillStyle='rgba(255,255,255,.28)';
for(var y=6;y<st.h;y+=24)ctx.fillRect(st.w/2-1,y,2,12);
ctx.fillStyle='#fff';ctx.fillRect(st.lx,st.py-st.ph/2,st.pw,st.ph);ctx.fillRect(st.rx,st.cy-st.ph/2,st.pw,st.ph);
if(st.playing&&!st.serving&&!reduced())ctx.fillRect(st.bx-st.r,st.by-st.r,st.r*2,st.r*2);
if(st.player!==shownP){shownP=st.player;sp.textContent=String(st.player);}
if(st.cpu!==shownC){shownC=st.cpu;sc.textContent=String(st.cpu);}ui(st);}
function frame(ts){if(reduced()){running=false;lastTs=null;draw();return;}
if(lastTs!==null)g.step(ts-lastTs);lastTs=ts;if(now()-lastIn>IDLE)g.pause();draw();window.requestAnimationFrame(frame);}
function run(){if(running||reduced()||!window.requestAnimationFrame)return;running=true;lastTs=null;window.requestAnimationFrame(frame);}
if(mq&&mq.addEventListener)mq.addEventListener('change',function(){if(reduced())draw();else run();});
window.addEventListener('resize',function(){if(!running)draw();});
function onStart(){if(reduced())return;lastIn=now();g.start();if(!running)draw();}
function onTilt(e){if(!g.state().playing)return;var v;try{v=JSON.parse(e.data).beta}catch(_){return}
if(typeof v!=='number'||!isFinite(v))return;v=Math.max(-90,Math.min(90,v));
var h=g.H/2;g.setTarget(h+Math.max(-1,Math.min(1,v/RANGE))*h);lastIn=now();}
function connect(){if(!window.EventSource||!room)return;
var es=new EventSource('/pong/events?room='+encodeURIComponent(room));
es.addEventListener('start',onStart);es.addEventListener('tilt',onTilt);
es.onerror=function(){g.pause();if(!running)draw();
if(es.readyState===2){es.close();if(n)n.textContent='Kamer verlopen. Herlaad de pagina voor een nieuwe code.';}};}
draw();run();connect();
})();
`.trim();

/**
 * Laptop page.
 * @param {{room: string, ctrlUrl: string, qr: string, nonce: string}} p  qr = inline SVG from qrSvg()
 */
export function renderPongPage({ room, ctrlUrl, qr, nonce }) {
  return `<!doctype html>
<html lang="nl">
<head>
${HEAD('pong')}
<style>${FIELD_CSS}</style>
</head>
<body data-room="${escapeHtml(room)}">
<div id="s" aria-label="Score"><span id="sp">0</span><span id="sc">0</span></div>
<canvas id="f" width="800" height="500" aria-label="Speelveld"></canvas>
<aside id="q">${qr}<p id="w">${escapeHtml(PONG_WAIT_TEXT)}</p><p id="u">${escapeHtml(ctrlUrl)}</p></aside>
<p id="n" role="status"></p>
<script nonce="${escapeHtml(nonce)}">${FIELD_SCRIPT}</script>
</body>
</html>
`;
}

/** Calm page without script (no room could be made, or an unknown room on the controller). */
export function renderPongMessage(message) {
  return `<!doctype html>
<html lang="nl">
<head>
${HEAD('pong')}
<style>${BASE_CSS}
body{display:flex;align-items:center;justify-content:center;min-height:100vh;min-height:100dvh;padding:2rem}
p{margin:0;max-width:22rem;text-align:center;font-size:1rem;line-height:1.5;color:rgba(255,255,255,.7)}</style>
</head>
<body><p>${escapeHtml(message)}</p></body>
</html>
`;
}

const CTRL_CSS = `${BASE_CSS}
html,body{overflow:hidden;overscroll-behavior:none}
body{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2rem;
padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;touch-action:none}
#lvl{position:relative;width:1px;height:42vh;background:rgba(255,255,255,.18)}
#lvl[hidden]{display:none}
#dot{position:absolute;left:50%;top:50%;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;background:#fff;opacity:.35;will-change:transform}
#dot.tx{opacity:1}
#start{padding:.5rem 1.3rem;border:1px solid rgba(255,255,255,.35);border-radius:999px;background:transparent;color:rgba(255,255,255,.8);
font:inherit;font-size:.9rem;letter-spacing:.04em;cursor:pointer}
#start:active{background:rgba(255,255,255,.12)}
#start[hidden]{display:none}
#m{margin:0;min-height:1.2em;font-size:.8rem;color:rgba(255,255,255,.55);text-align:center}
`.trim();

const CTRL_SCRIPT = `
(function(){
var b=document.getElementById('start'),lvl=document.getElementById('lvl'),dot=document.getElementById('dot'),m=document.getElementById('m');
var room=document.body.getAttribute('data-room')||'';if(!b||!room)return;
var mq=window.matchMedia?window.matchMedia('(prefers-reduced-motion: reduce)'):null;
function reduced(){return !!(mq&&mq.matches)}
function say(s){if(m)m.textContent=s;}
var SEND=${PONG_SEND_MS},IDLE=${PONG_IDLE_MS};
var raw=0,zero=null,filtered=0,have=false,on=false,live=false,starting=false,gone=false,sentAt=-1e9,inflight=0,okAt=-1e9,lastTs=null;
function now(){return (window.performance&&performance.now)?performance.now():Date.now();}
function onTilt(e){var v=e&&e.beta;if(typeof v!=='number'||!isFinite(v))return;if(zero===null)zero=v;
var d=v-zero;while(d>180)d-=360;while(d<-180)d+=360;raw=Math.max(-90,Math.min(90,d));have=true;}
function lost(){gone=true;live=false;if(lvl)lvl.hidden=true;b.hidden=true;say('Kamer verlopen. Scan de QR opnieuw.');}
function post(body,done){inflight++;
try{fetch('/pong/input',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
cache:'no-store',credentials:'omit'}).then(function(r){inflight--;var st=r&&r.status;if(st===404)lost();else done(st===204);},
function(){inflight--;done(false);});}
catch(_){inflight--;done(false);}}
function stop(msg){live=false;starting=false;if(gone)return;b.hidden=false;say(msg);}
function play(){if(starting||gone)return;starting=true;b.hidden=true;say('');zero=null;filtered=0;
post({room:room,start:true},function(ok){starting=false;if(gone)return;
if(ok){live=true;okAt=now();sentAt=-1e9;}else stop('Lukt niet. Druk opnieuw op Start.');});}
function send(v){if(inflight>=2||gone)return;post({room:room,beta:v},function(ok){if(ok)okAt=now();});}
function frame(ts){if(gone)return;requestAnimationFrame(frame);
var gap=lastTs===null?0:ts-lastTs;lastTs=ts;
if(reduced()){live=false;if(lvl)lvl.hidden=true;b.hidden=true;say('Kantelen staat uit.');return;}
if(live&&gap>1000){stop('Gepauzeerd. Druk op Start om verder te spelen.');return;}
if(live&&now()-okAt>IDLE){stop('Verbinding weg. Druk op Start om verder te spelen.');return;}
if(!have)return;
filtered=0.8*filtered+0.2*raw;
if(dot){var h=(lvl&&lvl.offsetHeight)||0;var y=Math.max(-h/2,Math.min(h/2,filtered/${PONG_TILT_RANGE}*h/2));
dot.style.transform='translate3d(0,'+y.toFixed(1)+'px,0)';dot.classList.toggle('tx',live&&now()-okAt<600);}
if(live&&ts-sentAt>=SEND){send(Math.round(filtered*10)/10||0);sentAt=ts;}}
function begin(){if(on)return play();on=true;if(lvl)lvl.hidden=false;window.addEventListener('deviceorientation',onTilt);requestAnimationFrame(frame);
document.body.addEventListener('click',function(e){if(e.target!==b)zero=null;});
try{var o=window.screen&&window.screen.orientation;if(o&&o.lock){var p=o.lock('portrait');if(p&&p.catch)p.catch(function(){});}}catch(_){}
play();}
function off(){say('Kantelen staat uit.');}
if(reduced()){off();return;}
b.hidden=false;
b.addEventListener('click',function(){b.hidden=true;b.blur&&b.blur();
if(on)return begin();
var D=window.DeviceOrientationEvent;
if(D&&typeof D.requestPermission==='function'){
try{D.requestPermission().then(function(s){if(s==='granted')begin();else off();}).catch(off);}catch(_){off();}
}else if(D||('ondeviceorientation' in window)){begin();}else off();
});
})();
`.trim();

/** iPhone controller for an existing room. */
export function renderPongCtrlPage({ room, nonce }) {
  return `<!doctype html>
<html lang="nl">
<head>
${HEAD('pong')}
<style>${CTRL_CSS}</style>
</head>
<body data-room="${escapeHtml(room)}">
<div id="lvl" hidden aria-hidden="true"><div id="dot"></div></div>
<button id="start" type="button" hidden>Start</button>
<p id="m" role="status"></p>
<script nonce="${escapeHtml(nonce)}">${CTRL_SCRIPT}</script>
</body>
</html>
`;
}
