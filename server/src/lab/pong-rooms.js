// Pong rooms: in memory only (nothing on disk). One room = one laptop tab on /pong?spelers=1|2 plus
// one controller (1 player: side left) or two (2 players: side left and right) on
// /pong/ctrl?room=<id>&side=left|right. The server only relays each controller's input, tagged with
// its side, to the room's own SSE stream (GET /pong/events?room=<id>); the game runs in the laptop's
// browser. A 1-player room only accepts side left.
// Completely separate from the /lab text channel (live.js): nothing here touches /lab/events.
//
// Stream format (documented in LAB.md):
//   retry: 3000                      once, at connect
//   event: join
//   data: {"side":"left"}            that controller's page is open (sent about every second until Start)
//   event: tilt
//   data: {"side":"left","beta":-12.3}  that controller's tilt relative to its start position, [-90, 90]
//   event: start
//   data: {"side":"left"}            that controller pressed Start (after permission): ready / resume
//   : ping                           SSE comment every ~25 s
//
// Tilt is relayed as soon as it arrives (no batching). The same rounded value as the previous event of
// that side is skipped unless INPUT_REPEAT_MS ago, well below the laptop's idle timeout (PONG_IDLE_MS).
// A laptop stream that (re)connects gets `event: start` right away for every side that is live (Start
// pressed and input within LIVE_MS), so a short SSE hiccup does not leave the game paused.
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

export const SIDES = ['left', 'right'];
export const pongTiltEvent = (side, beta) => `event: tilt\ndata: ${safeJson({ side, beta })}\n\n`;
export const pongStartEvent = (side) => `event: start\ndata: ${safeJson({ side })}\n\n`;
export const pongJoinEvent = (side) => `event: join\ndata: ${safeJson({ side })}\n\n`;
const newSide = () => ({ last: null, started: false, inputAt: -Infinity });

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
  /** @type {Map<string, {id: string, players: 1 | 2, clients: Set<any>, active: number, sides: Record<string, {last: {beta: number, at: number} | null, started: boolean, inputAt: number}>}>} */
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

  /** New room id (players 1 or 2), or null when every slot has a laptop connected. */
  function create(players = 1) {
    sweep();
    if (rooms.size >= maxRooms) {
      let oldest = null;
      for (const room of rooms.values()) if (room.clients.size === 0 && (!oldest || room.active < oldest.active)) oldest = room;
      if (!oldest) return null;
      rooms.delete(oldest.id);
    }
    let id;
    do id = newRoomId(); while (rooms.has(id));
    const sides = players === 2 ? { left: newSide(), right: newSide() } : { left: newSide() };
    rooms.set(id, { id, players: players === 2 ? 2 : 1, clients: new Set(), active: now(), sides });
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
    for (const [side, st] of Object.entries(room.sides)) if (st.started && room.active - st.inputAt < LIVE_MS) res.write(pongStartEvent(side));
    ensureHeartbeat();
    return 'ok';
  }

  function broadcast(room, chunk) {
    for (const res of room.clients) if (res.headersSent) write(room, res, chunk);
  }

  /** Room and side state for input, or null (unknown or expired room, or a side this room does not have). */
  function touch(id, side) {
    const room = get(id);
    const st = room && Object.hasOwn(room.sides, side) ? room.sides[side] : null;
    if (!st) return null;
    const t = now();
    room.active = t;
    st.inputAt = t;
    return { room, st, t };
  }

  /** Relays one (already clamped and rounded) tilt value of one side. False: unknown room or side. */
  function input(id, side, beta) {
    const hit = touch(id, side);
    if (!hit) return false;
    const { room, st, t } = hit;
    if (!st.last || st.last.beta !== beta || t - st.last.at >= INPUT_REPEAT_MS) {
      st.last = { beta, at: t };
      broadcast(room, pongTiltEvent(side, beta));
    }
    return true;
  }

  /** Relays Start of one side. False: unknown room or side. */
  function start(id, side) {
    const hit = touch(id, side);
    if (!hit) return false;
    hit.st.started = true;
    broadcast(hit.room, pongStartEvent(side));
    return true;
  }

  /** Relays "controller page open" of one side (does not count as live for a reconnect). False: unknown room or side. */
  function join(id, side) {
    const room = get(id);
    if (!room || !Object.hasOwn(room.sides, side)) return false;
    room.active = now();
    broadcast(room, pongJoinEvent(side));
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
    /** 1 or 2 for a live room, 0 otherwise. */
    players: (id) => get(id)?.players ?? 0,
    connect,
    input,
    start,
    join,
    closeAll,
    get size() { return rooms.size; },
    get streams() { return streams; },
  };
}
