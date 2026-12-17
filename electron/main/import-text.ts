import { readFile } from 'node:fs/promises';
import type { LegacyEncoding } from '../../src/shared/types.js';
import { hashText } from './utils.js';

interface Reading {
  encoding?: LegacyEncoding;
  content: string;
}

// A valid decoding is not proof of the author's intended language. Only
// use legacy readings for import previews and explicit copy operations.
// In-place editing, versions, recovery and Git remain byte-exact UTF-8.
function readings(bytes: Buffer): Reading[] {
  const pair = bytes.subarray(0, 2).toString('hex');
  const wide = pair === 'fffe' ? 'utf-16le' : pair === 'feff' ? 'utf-16be' : undefined;
  if (!wide) {
    if (bytes.includes(0)) return [];
    const utf = bytes.toString('utf8');
    if (Buffer.from(utf, 'utf8').equals(bytes)) return [{ content: utf }];
  }
  const choices: LegacyEncoding[] = wide ? [wide] : ['gb18030', 'big5'];
  const results: Reading[] = [];
  for (const encoding of choices) {
    try {
      const content = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
      if (/[\u0000-\u0008\u000b\u000e-\u001f\ufffd]/u.test(content)) continue;
      if (!wide && !/\p{Script=Han}/u.test(content)) continue;
      if (results.some((item) => item.content === content)) continue;
      results.push({ encoding, content });
    } catch {
      /* A decoder can reject even a short incomplete character. */
    }
  }
  // Prefer a displayable preview when the alternative contains private-use glyphs.
  // This is only a tiebreaker. Keep both interpretations for the author's decision.
  if (results.length === 2 && /\p{Co}/u.test(results[0].content) && !/\p{Co}/u.test(results[1].content))
    results.reverse();
  return results;
}

export async function importSource(target: string, expected?: string) {
  const bytes = await readFile(target);
  const hash = hashText(bytes);
  if (expected && expected !== hash) throw new Error('原稿在预览后发生变化，请重新选择。');
  const options = readings(bytes);
  if (!options.length) throw new Error('文字无法完整读取。请保留原件，另存为 UTF-8 再试。');
  return { hash, options };
}

export function importSample(content: string) {
  // Start close to the first non-ASCII word, otherwise an English
  // copyright header could make two conflicting readings look identical.
  const found = content.search(/\p{Script=Han}/u);
  const start = Math.max(0, found - 18);
  const sample = content
    .slice(start, start + 110)
    .trim()
    .replace(/\s+/gu, ' ');
  return (
    (start ? '…' : '') + sample.replace(/[\ud800-\udbff]$/u, '') + (content.length > start + 110 ? '…' : '')
  );
}
