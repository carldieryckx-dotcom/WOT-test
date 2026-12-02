// Storage for the /lab text: one plain-text file outside the repo and the webroot.
// Writes are atomic (temporary file + rename), so /lab never shows a half-written text.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

/** Maximum length in Unicode code points (not bytes, not UTF-16 units). */
export const MAX_CHARS = 2000;

export class TextError extends Error {}

/**
 * Normalises input to plain text: CRLF/CR become LF, every control character
 * except \n and \t is removed (C0, DEL and C1), and both ends are trimmed.
 */
export function sanitize(input) {
  if (typeof input !== 'string') throw new TextError('"text" must be a string.');
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
    .trim();
}

export const countChars = (text) => [...text].length;

export function createStore(dataDir) {
  const file = path.join(dataDir, 'text.txt');

  async function read() {
    try {
      return await fs.readFile(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return '';
      throw err;
    }
  }

  /** Validates, then atomically replaces the text. Returns the stored text. */
  async function write(input) {
    const text = sanitize(input);
    const n = countChars(text);
    if (n > MAX_CHARS) throw new TextError(`Text is too long: ${n} characters, the maximum is ${MAX_CHARS}. Nothing was changed.`);
    await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dataDir, `.text.txt.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      await fs.writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, file);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
    return text;
  }

  return { read, write, file };
}
