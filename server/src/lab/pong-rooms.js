// Pong rooms: in memory only (nothing on disk). One room = one laptop tab on /pong plus the
// iPhone controller on /pong/ctrl?room=<id>. The server only relays the controller's tilt to the
// room's own SSE stream (GET /pong/events?room=<id>); the game itself runs in the laptop's browser.
// Completely separate from the /lab text channel (live.js): nothing here touches /lab/events.
//
// Stream format (documented in LAB.md):
//   retry: 3000                      once, at connect
//   event: tilt
//   data: {"beta":-12.3}             controller tilt relative to its start position, clamped to [-90, 90]
//   event: start
//   data: {}                         the controller pressed Start (after permission): play / resume
//   : ping                           SSE comment every ~25 s
//
// Tilt is relayed as soon as it arrives (no batching). The same rounded value as the previous event
// is skipped unless INPUT_REPEAT_MS ago, which stays well below the laptop's idle timeout (PONG_IDLE_MS).
// A laptop stream that (re)connects while the controller is live (Start pressed and input within
// LIVE_MS) gets `event: start` right away, so a short SSE hiccup does not leave the game paused.
//
// A room expires after ROOM_TTL_MS without an open stream and without input. When MAX_ROOMS is reached,
// the oldest room without an open stream is evicted (so opening /pong many times cannot lock out a
// laptop that is actually playing); only when every room has a stream, creating a room fails.

import crypto from 'node:crypto';
import { SSE_HEADERS, safeJson } from './live.js';

export const ROOM_TTL_MS = 20 * 60_000;
export const MAX_ROOMS = 100;
export const ROOM_MAX_CLIENTS = 4;
export const ROOM_HEARTBEAT_MS = 25_000;
/** Same rounded value as the previous event of this room is skipped, unless this long ago (liveness tick). */
export const INPUT_REPEAT_MS = 250;
/** Controller counts as live this long after its last input (for a start on stream reconnect). */
export const LIVE_MS = 1000;
const MAX_QUEUED_BYTES = 64 * 1024;

/** 16 URL-safe characters (96 random bits). */
export const ROOM_ID = /^[A-Za-z0-9_-]{16}$/;
export const isRoomId = (s) => typeof s === 'string' && ROOM_ID.test(s);
export const newRoomId = () => crypto.randomBytes(12).toString('base64url');

export const pongTiltEvent = (beta) => `event: tilt\ndata: ${safeJson({ beta })}\n\n`;
export const PONG_START_EVENT = 'event: start\ndata: {}\n\n';

/**
 * @param {{now?: () => number, ttlMs?: number, maxRooms?: number, maxClients?: number, heartbeatMs?: number}} [opts]
 */
export function createPongRooms({
  now = () => Date.now(),
  ttlMs = ROOM_TTL_MS,
  maxRooms = MAX_ROOMS,
  maxClients = ROOM_MAX_CLIENTS,
  heartbeatMs = ROOM_HEARTBEAT_MS,
} = {}) {
  /** @type {Map<string, {id: string, clients: Set<any>, active: number, last: {beta: number, at: number} | null, started: boolean, inputAt: number}>} */
  const rooms = new Map();
  let timer = null;
  let streams = 0;

  const expired = (room, t) => room.clients.size === 0 && t - room.active >= ttlMs;

  function sweep() {
    const t = now();
    for (const [id, room] of rooms) if (expired(room, t)) rooms.delete(id);
  }

  /** Live room or null (an expired room is removed on the spot). */
  function get(id) {
    if (!isRoomId(id)) return null;
    const room = rooms.get(id);
    if (!room) return null;
    if (expired(room, now())) {
      rooms.delete(id);
      return null;
    }
    return room;
  }

  /** New room id, or null when every slot has a laptop connected. */
  function create() {
    sweep();
    if (rooms.size >= maxRooms) {
      let oldest = null;
      for (const room of rooms.values()) if (room.clients.size === 0 && (!oldest || room.active < oldest.active)) oldest = room;
      if (!oldest) return null;
      rooms.delete(oldest.id);
    }
    let id;
    do id = newRoomId(); while (rooms.has(id));
    rooms.set(id, { id, clients: new Set(), active: now(), last: null, started: false, inputAt: -Infinity });
    return id;
  }

  function stopHeartbeatIfIdle() {
    if (streams === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function drop(room, res) {
    if (!room.clients.delete(res)) return;
    streams -= 1;
    room.active = now();
    stopHeartbeatIfIdle();
  }

  function write(room, res, chunk) {
    if (res.destroyed || res.writableEnded) return drop(room, res);
    if (res.writableLength > MAX_QUEUED_BYTES) {
      drop(room, res);
      res.destroy();
      return;
    }
    res.write(chunk);
  }

  function ensureHeartbeat() {
    if (timer) return;
    timer = setInterval(() => {
      for (const room of rooms.values()) for (const res of room.clients) write(room, res, ': ping\n\n');
      sweep();
    }, heartbeatMs);
    timer.unref?.();
  }

  /**
   * GET /pong/events?room=<id>. Returns 'ok', 'unknown' (caller sends 404) or 'full' (caller sends 503).
   * On 'ok' the response stays open.
   */
  function connect(id, req, res) {
    const room = get(id);
    if (!room) return 'unknown';
    if (room.clients.size >= maxClients) return 'full';
    room.clients.add(res);
    streams += 1;
    room.active = now();
    res.on('close', () => drop(room, res));
    res.on('error', () => drop(room, res));
    res.writeHead(200, SSE_HEADERS);
    res.flushHeaders?.();
    res.write('retry: 3000\n\n');
    if (room.started && room.active - room.inputAt < LIVE_MS) res.write(PONG_START_EVENT);
    ensureHeartbeat();
    return 'ok';
  }

  /** Relays one (already clamped and rounded) tilt value. Returns false for an unknown or expired room. */
  function input(id, beta) {
    const room = get(id);
    if (!room) return false;
    const t = now();
    room.active = t;
    room.inputAt = t;
    if (!room.last || room.last.beta !== beta || t - room.last.at >= INPUT_REPEAT_MS) {
      room.last = { beta, at: t };
      const chunk = pongTiltEvent(beta);
      for (const res of room.clients) if (res.headersSent) write(room, res, chunk);
    }
    return true;
  }

  /** Relays Start from the controller. Returns false for an unknown or expired room. */
  function start(id) {
    const room = get(id);
    if (!room) return false;
    const t = now();
    room.active = t;
    room.inputAt = t;
    room.started = true;
    for (const res of room.clients) if (res.headersSent) write(room, res, PONG_START_EVENT);
    return true;
  }

  function closeAll() {
    for (const room of rooms.values()) {
      for (const res of room.clients) res.end();
      room.clients.clear();
    }
    streams = 0;
    if (timer) clearInterval(timer);
    timer = null;
  }

  return {
    create,
    has: (id) => get(id) !== null,
    connect,
    input,
    start,
    closeAll,
    get size() { return rooms.size; },
    get streams() { return streams; },
  };
}
