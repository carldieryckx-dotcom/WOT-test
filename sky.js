// Sky message board: visitors write a short message that a small plane tows on a banner
// around Marketingland for 24 hours.
// Server side: server/src/clouds.js (public route /public-api/clouds, bot-protected without a captcha).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const API = '/public-api/clouds';
const FADE_MS = 4 * 3600_000; // fade out during the last 4 hours

// Flight path: one circle above the islands, high above the tallest building, letter, sign and pin
// (everything on the island stays below y = 40). The decorative clouds in main.js sit outside it.
const CENTER = new THREE.Vector3(-5, 0, -5);
const RADIUS = 85;
const LAYERS = [50, 63, 76]; // flight levels; 13 apart, a banner is 7 high
const PER_LAYER = 10; // slots per flight level, evenly spaced around the circle
const SLOTS = LAYERS.length * PER_LAYER;
const PERIOD_S = 300; // one lap in 5 minutes
const OMEGA = (Math.PI * 2) / PERIOD_S;
// How many fly at once: the newest FIXED always fly, the rest take turns per page.
const MAX_FLYING = 24;
const FIXED = 8;
const PAGE = MAX_FLYING - FIXED;
const PAGE_MS = 2 * 60_000;
const BUILDS_PER_SYNC = 4; // spread texture work over several frames
const FADE_IN_MS = 1500;
const LEAVE_MS = 1500;

// Banner: a strip of a cylinder around the same centre, so it follows the curve of the path.
const TEX_W = 1536, TEX_H = 288;
const BANNER_H = 7;
const BANNER_L = (BANNER_H * TEX_W) / TEX_H; // ~37 world units
const BANNER_ARC = BANNER_L / RADIUS;
const ROPE_ARC = 7 / RADIUS; // rope between the plane and the front of the banner
const SLOT_ARC = (Math.PI * 2) / PER_LAYER; // > plane + rope + banner, so they never touch
const COLORS = ['#e0503c', '#2f86c0', '#1f8a4c', '#d9772b', '#8a4fc0', '#c0392b', '#127f8c', '#b8860b'];

const zeroBits = (bytes) => {
  let bits = 0;
  for (const b of bytes) {
    if (b === 0) { bits += 8; continue; }
    return bits + Math.clz32(b) - 24;
  }
  return bits;
};

/** Proof of work: find a counter so that sha256(token:counter) has `difficulty` leading zero bits. */
export async function solveChallenge(token, difficulty) {
  if (!crypto?.subtle) throw new Error('Your browser cannot send messages here (no secure connection).');
  const enc = new TextEncoder();
  for (let base = 0; base < 50_000_000; base += 512) {
    const batch = [];
    for (let i = 0; i < 512; i++) batch.push(crypto.subtle.digest('SHA-256', enc.encode(`${token}:${base + i}`)));
    const res = await Promise.all(batch);
    for (let i = 0; i < res.length; i++) if (zeroBits(new Uint8Array(res[i])) >= difficulty) return String(base + i);
  }
  throw new Error('Could not prepare the message, please try again.');
}

function wrap(ctx, text, maxWidth) {
  const words = text.split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width <= maxWidth) { line = test; continue; }
    if (line) lines.push(line);
    // very long word: hard-break it
    let rest = w;
    while (ctx.measureText(rest).width > maxWidth) {
      let n = rest.length;
      while (n > 1 && ctx.measureText(rest.slice(0, n)).width > maxWidth) n--;
      lines.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines;
}

/** Banner cloth: name in a coloured block, message next to it, shrunk until it fits. */
function bannerTexture(name, message, color, renderer) {
  const W = TEX_W, H = TEX_H, pad = 30, edge = 14;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fffaf0';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, W, edge);
  ctx.fillRect(0, H - edge, W, edge);
  ctx.textBaseline = 'middle';
  // name block
  const nameMax = 420;
  let ns = 96;
  ctx.font = `${ns}px Bangers, Impact, sans-serif`;
  while (ns > 40 && ctx.measureText(name).width > nameMax) { ns -= 4; ctx.font = `${ns}px Bangers, Impact, sans-serif`; }
  const blockW = Math.min(nameMax, ctx.measureText(name).width) + pad * 2;
  ctx.fillRect(0, 0, blockW, H);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(name, pad, H / 2 + 4, nameMax);
  // message, largest font size that fits
  const x0 = blockW + pad;
  const maxW = W - x0 - pad;
  const maxH = H - edge * 2 - 24;
  let size = 112, lines = [];
  for (;;) {
    ctx.font = `600 ${size}px Inter, system-ui, sans-serif`;
    lines = wrap(ctx, message, maxW);
    if (lines.length * size * 1.15 <= maxH || size <= 28) break;
    size -= 4;
  }
  const lh = size * 1.15;
  const maxLines = Math.max(1, Math.floor(maxH / lh));
  if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] += '…'; }
  ctx.fillStyle = '#1f2a44';
  const top = H / 2 - (lines.length * lh) / 2 + lh / 2;
  lines.forEach((l, i) => ctx.fillText(l, x0, top + i * lh, maxW));
  const front = new THREE.CanvasTexture(c);
  front.colorSpace = THREE.SRGBColorSpace;
  front.anisotropy = renderer.capabilities.getMaxAnisotropy();
  // Seen from the other side the cloth is mirrored: flip u (stays within 0..1, so the
  // image is uploaded only once and shared with the front).
  const back = front.clone();
  back.repeat.x = -1;
  back.offset.x = 1;
  back.needsUpdate = true;
  return { front, back };
}

/** Shared geometry for every plane, banner and rope (only materials are per message, for fading). */
function sharedGeometry() {
  const parts = (list) => mergeGeometries(list.map((g) => g.toNonIndexed()));
  // plane model with its nose along +x and wings along z (pointing to and away from the centre)
  const fuselage = new THREE.CylinderGeometry(0.62, 0.3, 5.2, 12).rotateZ(-Math.PI / 2);
  const cowl = new THREE.CylinderGeometry(0.5, 0.64, 0.6, 12).rotateZ(-Math.PI / 2).translate(2.85, 0, 0);
  const fin = new THREE.BoxGeometry(1.1, 1.3, 0.12).translate(-2.25, 0.8, 0);
  const tailplane = new THREE.BoxGeometry(0.9, 0.1, 2.8).translate(-2.3, 0.15, 0);
  const body = parts([fuselage, cowl, fin, tailplane]);
  const wing = parts([
    new THREE.BoxGeometry(1.5, 0.16, 8).translate(0.6, 0.35, 0),
    new THREE.SphereGeometry(0.5, 10, 6).scale(1.4, 0.8, 0.9).translate(1, 0.6, 0), // cockpit
  ]);
  const prop = parts([
    new THREE.BoxGeometry(0.1, 2.4, 0.25),
    new THREE.SphereGeometry(0.22, 8, 6).scale(1.6, 1, 1),
  ]);
  // banner: theta grows in the direction of flight, uv.x grows with theta (reads left to right from outside)
  const banner = new THREE.CylinderGeometry(RADIUS, RADIUS, BANNER_H, 20, 1, true, -(ROPE_ARC + BANNER_ARC), BANNER_ARC);
  const front = new THREE.Vector3(Math.sin(-ROPE_ARC) * RADIUS, 0, Math.cos(-ROPE_ARC) * RADIUS);
  const rope = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-2.7, 0, RADIUS), front.clone().setY(BANNER_H / 2),
    new THREE.Vector3(-2.7, 0, RADIUS), front.clone().setY(-BANNER_H / 2),
    front.clone().setY(BANNER_H / 2), front.clone().setY(-BANNER_H / 2), // the pole at the front of the cloth
  ]);
  return { body, wing, prop, banner, rope };
}

/** Order in which free slots are filled: each next slot as far as possible from the ones before. */
function spreadOrder() {
  // slot s: layer s % LAYERS, position around the circle s/SLOTS (layers interleave by a third of a slot)
  const order = [0];
  const dist = (a, b) => { const d = Math.abs(a - b) % SLOTS; return Math.min(d, SLOTS - d); };
  while (order.length < SLOTS) {
    let best = -1, bestD = -1;
    for (let s = 0; s < SLOTS; s++) {
      if (order.includes(s)) continue;
      const d = Math.min(...order.map((o) => dist(o, s)));
      if (d > bestD) { bestD = d; best = s; }
    }
    order.push(best);
  }
  return order;
}
const SLOT_ORDER = spreadOrder();
const slotPhase = (s) => (s / SLOTS) * Math.PI * 2;
const slotAlt = (s) => LAYERS[s % LAYERS.length];

const smooth = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };

export function createSky({ scene, camera, renderer, flyTo }) {
  const group = new THREE.Group();
  group.position.copy(CENTER);
  scene.add(group);
  const geo = sharedGeometry();
  const bannerGeo = geo.banner;
  const items = new Map(); // id -> { data, slot, root, inner, plane, prop, front, back, mats, born, leaving, opacity }
  let list = []; // last list from the server, newest first
  let clockOffset = 0; // server time - local time
  let ttl = 24 * 3600_000;
  let available = null; // null = unknown, true/false after the first load
  let lastT = 0;
  let lastSync = -Infinity;
  let followed = null;

  const angleOf = (item, t) => OMEGA * t + slotPhase(item.slot);

  function build(data, slot) {
    const color = COLORS[data.id % COLORS.length];
    const mat = (m) => Object.assign(m, { transparent: true, opacity: 0 });
    const bodyMat = mat(new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.1 }));
    const wingMat = mat(new THREE.MeshStandardMaterial({ color: '#f4f4f0', roughness: 0.6 }));
    const propMat = mat(new THREE.MeshStandardMaterial({ color: '#2d2f45', roughness: 0.7 }));
    const ropeMat = mat(new THREE.LineBasicMaterial({ color: '#5a5a66' }));
    const { front: frontTex, back: backTex } = bannerTexture(data.name, data.message, color, renderer);
    const clothMat = (map, side) => mat(new THREE.MeshBasicMaterial({ map, side, toneMapped: false }));
    const frontMat = clothMat(frontTex, THREE.FrontSide);
    const backMat = clothMat(backTex, THREE.BackSide);

    const root = new THREE.Group(); // turns around the centre of the circle
    const inner = new THREE.Group(); // flight level
    root.add(inner);
    const plane = new THREE.Group();
    plane.add(new THREE.Mesh(geo.body, bodyMat), new THREE.Mesh(geo.wing, wingMat));
    const prop = new THREE.Mesh(geo.prop, propMat);
    prop.position.x = 3.2;
    plane.add(prop);
    plane.position.z = RADIUS;
    plane.rotation.x = -0.16; // bank into the turn
    const front = new THREE.Mesh(bannerGeo, frontMat);
    const back = new THREE.Mesh(bannerGeo, backMat);
    front.userData.cloudId = back.userData.cloudId = data.id;
    inner.add(plane, front, back, new THREE.LineSegments(geo.rope, ropeMat));
    inner.position.y = slotAlt(slot);
    root.rotation.y = angleOf({ slot }, lastT);
    root.visible = false;
    group.add(root);
    return {
      data, slot, root, inner, plane, prop, front, back,
      mats: [bodyMat, wingMat, propMat, ropeMat, frontMat, backMat],
      born: performance.now(), leaving: null, opacity: 0,
    };
  }

  function dispose(item) {
    group.remove(item.root);
    item.mats.forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
    if (followed === item) followed = null;
  }

  /** Which messages fly now: all of them, or the newest FIXED plus a page of the others that changes every PAGE_MS. */
  function wanted(now) {
    const alive = list.filter((c) => now - c.createdAt < ttl);
    if (alive.length <= MAX_FLYING) return alive;
    const rest = alive.slice(FIXED);
    const pages = Math.ceil(rest.length / PAGE);
    const p = Math.floor(now / PAGE_MS) % pages;
    return alive.slice(0, FIXED).concat(rest.slice(p * PAGE, p * PAGE + PAGE));
  }

  function sync() {
    const now = Date.now() + clockOffset;
    const want = wanted(now);
    const wantIds = new Set(want.map((c) => c.id));
    for (const item of items.values()) {
      if (!wantIds.has(item.data.id)) { if (item.leaving === null) item.leaving = performance.now(); }
      else item.leaving = null; // came back before it was gone
    }
    const used = new Set([...items.values()].map((i) => i.slot));
    let builds = 0;
    for (const c of want) {
      if (items.has(c.id)) continue;
      if (builds >= BUILDS_PER_SYNC) break;
      const slot = SLOT_ORDER.find((s) => !used.has(s));
      if (slot === undefined) break; // wait until a leaving plane has faded out
      used.add(slot);
      items.set(c.id, build(c, slot));
      builds++;
    }
  }

  async function load() {
    try {
      const res = await fetch(API, { headers: { accept: 'application/json' } });
      if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) throw new Error(String(res.status));
      const body = await res.json();
      available = true;
      clockOffset = body.serverNow - Date.now();
      ttl = body.ttlMs || ttl;
      list = body.clouds; // newest first
      sync();
    } catch {
      available = false;
    }
    return available;
  }

  const camLocal = new THREE.Vector3();
  const pLocal = new THREE.Vector3();
  function update(t, dt = 1 / 60) {
    lastT = t;
    const pnow = performance.now();
    if (pnow - lastSync > 500) { lastSync = pnow; sync(); }
    const now = Date.now() + clockOffset;
    camLocal.copy(camera.position).sub(CENTER);
    for (const [id, item] of items) {
      const age = now - item.data.createdAt;
      const leave = item.leaving === null ? 1 : 1 - (pnow - item.leaving) / LEAVE_MS;
      if (age > ttl || leave <= 0) { dispose(item); items.delete(id); continue; }
      const a = angleOf(item, t);
      item.root.rotation.y = a;
      item.inner.position.y = slotAlt(item.slot) + Math.sin(t * 0.5 + id) * 0.5;
      item.prop.rotation.x += dt * 35;
      const fadeIn = Math.min(1, (pnow - item.born) / FADE_IN_MS);
      const fadeOut = Math.min(1, Math.max(0, (ttl - age) / FADE_MS));
      // planes right in front of the camera fade so they never block the view
      let near = 1;
      if (item !== followed) {
        const y = item.inner.position.y;
        const dPlane = camLocal.distanceTo(pLocal.set(Math.sin(a) * RADIUS, y, Math.cos(a) * RADIUS));
        const b = a - ROPE_ARC - BANNER_ARC / 2;
        const dBanner = camLocal.distanceTo(pLocal.set(Math.sin(b) * RADIUS, y, Math.cos(b) * RADIUS));
        near = smooth(14, 26, Math.min(dPlane, dBanner + 6));
      }
      const o = fadeIn * fadeOut * Math.max(0, leave) * near;
      item.opacity = o;
      item.root.visible = o > 0.01;
      if (item.root.visible) item.mats.forEach((m) => { m.opacity = o; });
    }
  }

  function pick(raycaster) {
    const meshes = [];
    for (const i of items.values()) if (i.opacity > 0.3 && i.leaving === null) meshes.push(i.front, i.back);
    const hit = raycaster.intersectObjects(meshes, false)[0];
    return hit ? items.get(hit.object.userData.cloudId) : null;
  }

  /** Fly next to the banner (inside the circle) and keep flying along with it, see followAngle(). */
  function focus(item, dur = 1.6) {
    const b = angleOf(item, lastT + dur) - (ROPE_ARC + BANNER_ARC) / 2; // middle of plane + banner
    const y = slotAlt(item.slot);
    const at = (r, dy) => new THREE.Vector3(Math.sin(b) * r, y + dy, Math.cos(b) * r).add(CENTER);
    // slightly above the banner: OrbitControls does not allow looking up (maxPolarAngle in main.js)
    flyTo(at(RADIUS - 44, 11), at(RADIUS, 0));
    followed = item;
  }

  /** Angle the camera should turn around `center` this frame to stay next to the followed banner (null: nothing to follow). */
  function followAngle(dt) {
    if (!followed || !items.has(followed.data.id) || followed.leaving !== null) { followed = null; return null; }
    return OMEGA * dt;
  }

  /** View from inside the circle towards the northern half, where most banners can be read at once. */
  function overview() {
    followed = null;
    flyTo(new THREE.Vector3(CENTER.x, 88, CENTER.z + 30), new THREE.Vector3(CENTER.x, 60, CENTER.z - RADIUS));
  }

  async function post({ name, message, website }, challenge) {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, message, website, token: challenge.token, counter: challenge.counter }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body.error || `Error ${res.status}`), { status: res.status });
    const c = body.cloud;
    if (!c || !c.id) return null;
    await load(); // the newest message always flies
    // its plane may wait for a slot until a leaving plane has faded out
    for (let i = 0; i < 20 && !items.has(c.id); i++) { await new Promise((r) => setTimeout(r, 200)); sync(); }
    return items.get(c.id) || null;
  }

  async function challenge() {
    const res = await fetch(`${API}/challenge`);
    if (!res.ok) throw new Error('The sky is not available right now.');
    const ch = await res.json();
    ch.readyAt = performance.now() + (ch.minWaitMs || 3000) + 200;
    ch.counter = await solveChallenge(ch.token, ch.difficulty);
    return ch;
  }

  return {
    load, update, pick, focus, followAngle, overview, post, challenge, center: CENTER,
    stopFollow() { followed = null; },
    get available() { return available; }, get count() { return items.size; },
  };
}
