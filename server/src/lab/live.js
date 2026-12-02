// Live updates for /lab: a small Server-Sent Events hub (GET /lab/events).
//
// Stream format (documented in LAB.md):
//   retry: 3000                      once, at connect (browser reconnect delay)
//   event: text
//   data: {"text":"..."}             JSON on one line; "" means the page is empty
//                                    ("<", ">" and "&" are written as <, >, &)
//   event: tilt
//   data: {"gamma":12.3}             iPhone remote (POST /lab/tilt), clamped to [-90, 90]; not replayed on connect
//   : ping                           SSE comment every ~25 s, keeps Cloudflare (100 s idle) and Caddy open
//
// The first event after every (re)connect is the current text, after that one event per successful set_text.

export const SSE_MAX_CLIENTS = 50;
export const SSE_HEARTBEAT_MS = 25_000;
/** A client that cannot keep up (more than this many bytes queued) is dropped, so memory stays bounded. */
const MAX_QUEUED_BYTES = 64 * 1024;

export const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
  'X-Content-Type-Options': 'nosniff',
};

/** JSON that never contains raw <, > or &, so it is inert even if something renders it as HTML. */
export const safeJson = (obj) =>
  JSON.stringify(obj).replace(/[<>&\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

export const textEvent = (text) => `event: text\ndata: ${safeJson({ text })}\n\n`;
export const tiltEvent = (gamma) => `event: tilt\ndata: ${safeJson({ gamma })}\n\n`;

/**
 * @param {{read: () => Promise<string>, maxClients?: number, heartbeatMs?: number}} opts
 */
export function createLiveHub({ read, maxClients = SSE_MAX_CLIENTS, heartbeatMs = SSE_HEARTBEAT_MS }) {
  const clients = new Set();
  let version = 0; // bumped on every broadcast
  let latest = ''; // text of the latest broadcast
  let timer = null;

  function drop(res) {
    clients.delete(res);
    if (clients.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function write(res, chunk) {
    if (res.destroyed || res.writableEnded) return drop(res);
    if (res.writableLength > MAX_QUEUED_BYTES) {
      drop(res);
      res.destroy();
      return;
    }
    res.write(chunk);
  }

  function ensureHeartbeat() {
    if (timer) return;
    timer = setInterval(() => {
      for (const res of clients) write(res, ': ping\n\n');
    }, heartbeatMs);
    timer.unref?.();
  }

  /** Handles GET /lab/events. Returns after the stream is set up (the response stays open). */
  async function connect(req, res) {
    if (clients.size >= maxClients) {
      res.writeHead(503, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
        'Retry-After': '30',
      });
      res.end('Too many live connections, try again later');
      return;
    }
    // Reserve the slot before the async read, so parallel connects cannot exceed the cap.
    clients.add(res);
    let closed = false;
    res.on('close', () => {
      closed = true;
      drop(res);
    });
    res.on('error', () => drop(res));

    const before = version;
    let text = '';
    try {
      text = await read();
    } catch {
      text = ''; // unreadable file: same calm empty state as the page
    }
    if (closed) return;
    // A set_text that finished while we were reading wins over what we read.
    if (version !== before) text = latest;

    res.writeHead(200, SSE_HEADERS);
    res.flushHeaders?.();
    res.write(`retry: 3000\n${textEvent(text)}`);
    ensureHeartbeat();
  }

  /** Sends the new text to every connected client. */
  function broadcast(text) {
    version += 1;
    latest = text;
    const chunk = textEvent(text);
    for (const res of clients) if (res.headersSent) write(res, chunk);
  }

  /** Sends a tilt (gamma in degrees) to every connected client. Does not touch the text. */
  function broadcastTilt(gamma) {
    const chunk = tiltEvent(gamma);
    for (const res of clients) if (res.headersSent) write(res, chunk);
  }

  /** Ends every open stream (used on shutdown). */
  function closeAll() {
    for (const res of clients) res.end();
    clients.clear();
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { connect, broadcast, broadcastTilt, closeAll, get size() { return clients.size; } };
}
