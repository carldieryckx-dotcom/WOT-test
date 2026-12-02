// Entry point of the lab service (systemd: lab-mcp.service), listens on 127.0.0.1:8789 behind Caddy.
// Completely separate from the marathon API (src/index.js on 8788).
//
// Environment (EnvironmentFile=/etc/lab-mcp.env):
//   LAB_MCP_SECRET   required, min. 32 URL-safe characters (openssl rand -hex 32); never log it
//   LAB_DATA_DIR     default /var/lib/lab   (text.txt lives here)
//   LAB_PORT=8789  LAB_HOST=127.0.0.1
//   LAB_PUBLIC_ORIGIN  default https://carldrx.io (controller URL in the Pong QR code)

import http from 'node:http';
import { loadConfig, createLabHandler } from './app.js';
import { createStore } from './store.js';

let config;
try {
  config = loadConfig(process.env);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const store = createStore(config.dataDir);
const handler = createLabHandler({ secret: config.secret, store, publicOrigin: config.publicOrigin });
const server = http.createServer(handler);
server.requestTimeout = 15_000;
server.headersTimeout = 10_000;
server.listen(config.port, config.host, () => {
  const { address, port } = server.address();
  console.log(`lab-mcp luistert op http://${address}:${port} (data: ${config.dataDir})`);
});

const stop = () => {
  server.close(() => process.exit(0));
  handler.closeStreams(); // open /lab/events streams would otherwise keep the server alive
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
