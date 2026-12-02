// Minimal MCP server (JSON-RPC 2.0) for the Streamable HTTP transport, without SDK.
// Stateless: no sessions, no SSE stream, every POST gets one application/json answer.

import { MAX_CHARS, TextError, countChars } from './store.js';

export const PAGE_URL = 'https://carldrx.io/lab';
/** Newest first. A client asking for one of these gets it back; otherwise we answer with the newest. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'carldrx-lab', title: 'carldrx.io lab', version: '1.0.0' };

export const TOOLS = [
  {
    name: 'set_text',
    title: 'Set lab page text',
    description:
      `Replaces the single text shown on the public page ${PAGE_URL}. The page shows exactly this one text, centred, ` +
      `as plain text: HTML and Markdown are NOT rendered and appear literally; line breaks are kept. ` +
      `Maximum ${MAX_CHARS} characters. An empty string clears the page. The previous text is overwritten and cannot be restored.`,
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: MAX_CHARS, description: `Plain text to show on the page (max ${MAX_CHARS} characters, empty string clears it).` },
      },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'get_text',
    title: 'Get lab page text',
    description: `Returns the text currently shown on ${PAGE_URL} (an empty result means the page is empty).`,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const textResult = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

async function callTool(store, params) {
  const name = params?.name;
  const args = params?.arguments ?? {};
  if (!isObject(args)) return textResult('Arguments must be an object.', true);
  if (name === 'get_text') {
    const text = await store.read();
    return text ? textResult(text) : textResult('(The page is empty.)');
  }
  if (name === 'set_text') {
    if (typeof args.text !== 'string') return textResult('Missing argument "text" (string).', true);
    try {
      const text = await store.write(args.text);
      return text
        ? textResult(`Saved ${countChars(text)} characters. Live at ${PAGE_URL}`)
        : textResult(`Page cleared. ${PAGE_URL} is now empty.`);
    } catch (err) {
      if (err instanceof TextError) return textResult(err.message, true);
      return textResult('Could not save the text (server error). Nothing was changed.', true);
    }
  }
  return null; // unknown tool -> protocol error
}

/**
 * Handles one JSON-RPC message. Returns the response object, or null for
 * notifications and client responses (those get no answer).
 */
export async function handleMessage(store, msg) {
  if (!isObject(msg) || msg.jsonrpc !== '2.0') return rpcError(msg?.id, -32600, 'Invalid Request');
  const hasId = 'id' in msg && (typeof msg.id === 'string' || typeof msg.id === 'number');
  if (typeof msg.method !== 'string') {
    // A response from the client (result/error) needs no answer.
    if (hasId && ('result' in msg || 'error' in msg)) return null;
    return rpcError(msg.id, -32600, 'Invalid Request');
  }
  if (!hasId) {
    if ('id' in msg) return rpcError(null, -32600, 'Invalid Request');
    return null; // notification, e.g. notifications/initialized
  }
  const { id, method, params } = msg;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });

  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      return ok({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: `Use set_text to put one short plain text on ${PAGE_URL}, and get_text to read it back.`,
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS });
    case 'tools/call': {
      const result = await callTool(store, params);
      return result ? ok(result) : rpcError(id, -32602, 'Unknown tool');
    }
    default:
      return rpcError(id, -32601, 'Method not found');
  }
}
