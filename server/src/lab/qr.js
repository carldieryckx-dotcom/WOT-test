// QR code as inline SVG, rendered server-side with the vendored MIT encoder (./qrcode.mjs).
// No network, no CDN, no data: URL: the SVG goes straight into the page, so the CSP needs no img-src.
// Black modules on a white square with the standard 4-module quiet zone (scans best that way).

import { qrcode } from './qrcode.mjs';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

/** Module matrix (array of rows of booleans) for an ASCII string, error correction level M. */
export function qrMatrix(text, level = 'M') {
  if (!/^[\x20-\x7e]+$/.test(text)) throw new Error('qrMatrix: only printable ASCII');
  const qr = qrcode(0, level); // 0 = smallest version that fits
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const rows = [];
  for (let r = 0; r < n; r++) {
    const row = [];
    for (let c = 0; c < n; c++) row.push(qr.isDark(r, c));
    rows.push(row);
  }
  return rows;
}

/**
 * @param {string} text   what the QR encodes (the controller URL)
 * @param {{label?: string, margin?: number}} [opts]  label = accessible name
 */
export function qrSvg(text, { label = 'QR-code', margin = 4 } = {}) {
  const m = qrMatrix(text);
  const n = m.length;
  const size = n + margin * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!m[r][c]) { c++; continue; }
      let run = 1;
      while (c + run < n && m[r][c + run]) run++;
      d += `M${c + margin} ${r + margin}h${run}v1h-${run}z`;
      c += run;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="${esc(label)}" data-qr="${esc(text)}">`
    + `<rect width="${size}" height="${size}" fill="#fff"/><path fill="#000" d="${d}"/></svg>`;
}
