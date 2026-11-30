// Sky message board: visitors write a short message that floats in a cloud for 24 hours.
// Server side: server/src/clouds.js (public route /public-api/clouds, bot-protected without a captcha).
import * as THREE from 'three';

const API = '/public-api/clouds';
const FADE_MS = 4 * 3600_000; // fade out during the last 4 hours
const MAX_SHOWN = 60;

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

function cardTexture(name, message, renderer) {
  const W = 900, pad = 46;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  ctx.font = '500 46px Inter, system-ui, sans-serif';
  const lines = wrap(ctx, message, W - pad * 2);
  const H = pad * 2 + 78 + lines.length * 60;
  c.width = W; c.height = H;
  // soft white card so the text stays readable on any background
  ctx.fillStyle = 'rgba(255,255,255,0.93)';
  const r = 60;
  ctx.beginPath();
  ctx.moveTo(r, 0); ctx.arcTo(W, 0, W, H, r); ctx.arcTo(W, H, 0, H, r); ctx.arcTo(0, H, 0, 0, r); ctx.arcTo(0, 0, W, 0, r);
  ctx.closePath();
  ctx.fill();
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#2f86c0';
  ctx.font = '64px Bangers, Impact, sans-serif';
  ctx.fillText(name, pad, pad - 4, W - pad * 2);
  ctx.fillStyle = '#1f2a44';
  ctx.font = '500 46px Inter, system-ui, sans-serif';
  lines.forEach((l, i) => ctx.fillText(l, pad, pad + 78 + i * 60));
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return { tex, aspect: W / H };
}

export function createSky({ scene, camera, renderer, flyTo }) {
  const group = new THREE.Group();
  scene.add(group);
  const puffGeo = new THREE.IcosahedronGeometry(1, 1);
  const items = new Map(); // id -> { data, root, card, puffs, mat, slot }
  let clockOffset = 0; // server time - local time
  let ttl = 24 * 3600_000;
  let available = null; // null = unknown, true/false after the first load

  // A wall of clouds in the northern sky, just behind the Diagnosis island: newest in the front row.
  // From the default view the front rows show along the top of the screen; "Write in the sky"
  // flies to a spot from where the whole wall can be read.
  const COLS = 4;
  function slotFor(index) {
    const row = Math.floor(index / COLS);
    const col = index % COLS;
    // every other row shifted by half a card so cards do not hide each other
    return { x: 14 + col * 26 + (row % 2 ? 13 : 0), y: 12 + row * 10, z: -84 - row * 9 };
  }
  const slotPos = (slot) => new THREE.Vector3(slot.x, slot.y, slot.z);

  function build(data, slot) {
    const root = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.35, roughness: 1, flatShading: true, transparent: true, opacity: 0 });
    const puffs = [];
    const seed = data.id * 9301;
    for (let k = 0; k < 6; k++) {
      const m = new THREE.Mesh(puffGeo, mat);
      const s = 2.2 + ((seed + k * 37) % 9) / 8;
      m.scale.setScalar(s);
      // puffs sit below and behind the card (the wall is read from the south), never over the text
      m.position.set((k - 2.5) * 3.1, -1.6 + ((seed >> k) % 3) * 0.4, -3 - ((seed + k) % 3) * 0.5);
      root.add(m);
      puffs.push(m);
    }
    const { tex, aspect } = cardTexture(data.name, data.message, renderer);
    const card = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0, depthWrite: false }));
    card.renderOrder = 3;
    const w = 20;
    card.scale.set(w, w / aspect, 1);
    card.position.y = 1.2 + w / aspect / 2;
    card.userData.cloudId = data.id;
    root.add(card);
    root.position.copy(slotPos(slot));
    group.add(root);
    return { data, root, card, puffs, mat, slot, born: performance.now() };
  }

  function dispose(item) {
    group.remove(item.root);
    item.mat.dispose();
    item.card.material.map.dispose();
    item.card.material.dispose();
  }

  async function load() {
    try {
      const res = await fetch(API, { headers: { accept: 'application/json' } });
      if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) throw new Error(String(res.status));
      const body = await res.json();
      available = true;
      clockOffset = body.serverNow - Date.now();
      ttl = body.ttlMs || ttl;
      const list = body.clouds.slice(0, MAX_SHOWN); // newest first
      const keep = new Set(list.map((c) => c.id));
      for (const [id, item] of items) if (!keep.has(id)) { dispose(item); items.delete(id); }
      list.forEach((c, i) => {
        if (!items.has(c.id)) items.set(c.id, build(c, slotFor(i)));
        else items.get(c.id).slot = slotFor(i);
      });
    } catch {
      available = false;
    }
    return available;
  }

  function update(t, dt = 1 / 60) {
    const now = Date.now() + clockOffset;
    for (const [id, item] of items) {
      const age = now - item.data.createdAt;
      if (age > ttl) { dispose(item); items.delete(id); continue; }
      const fadeIn = Math.min(1, (performance.now() - item.born) / 1500);
      const fadeOut = Math.min(1, Math.max(0, (ttl - age) / FADE_MS));
      const o = fadeIn * fadeOut;
      item.mat.opacity = o * 0.95;
      item.card.material.opacity = o;
      item.root.visible = o > 0.01;
      // glide towards the slot (slots shift when messages come and go), with a gentle sway
      const target = slotPos(item.slot).add(new THREE.Vector3(Math.sin(t * 0.15 + id) * 0.6, Math.sin(t * 0.3 + id) * 0.4, 0));
      item.root.position.lerp(target, 1 - Math.exp(-dt * 2.5));
    }
  }

  function pick(raycaster) {
    const cards = [...items.values()].filter((i) => i.root.visible).map((i) => i.card);
    const hit = raycaster.intersectObjects(cards, false)[0];
    return hit ? items.get(hit.object.userData.cloudId) : null;
  }

  function focus(item) {
    const p = slotPos(item.slot).add(new THREE.Vector3(0, 4, 0));
    flyTo(p.clone().add(new THREE.Vector3(0, 4, 38)), p);
  }

  /** View of the whole wall of clouds, from above the Diagnosis island. */
  function overview() {
    flyTo(new THREE.Vector3(54, 28, -20), new THREE.Vector3(54, 20, -95));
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
    await load(); // re-slot everything with the new message in front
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

  return { load, update, pick, focus, overview, post, challenge, get available() { return available; }, get count() { return items.size; } };
}
