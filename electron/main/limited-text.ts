import { constants, type BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

interface TextRead {
  limit: number;
  invalid: string;
  tooLarge: string;
  optional?: boolean;
  singleLink?: boolean;
}
function revision(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

/** Read at most the observed size plus one byte. The chosen file, the open
 * handle and the final directory entry must all refer to the same revision. */
export async function readLimitedText(
  file: string,
  { limit, invalid, tooLarge, optional, singleLink }: TextRead
) {
  const before = await lstat(file, { bigint: true }).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!before) {
    if (optional) return '';
    throw new Error(invalid);
  }
  if (!before.isFile() || (singleLink && before.nlink !== 1n)) throw new Error(invalid);
  if (before.size > limit) throw new Error(tooLarge);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || revision(stat) !== revision(before)) throw new Error(invalid);
    const bytes = Buffer.alloc(Number(stat.size) + 1);
    let used = 0;
    while (used < bytes.length) {
      const part = await handle.read(bytes, used, bytes.length - used, used);
      if (!part.bytesRead) break;
      used += part.bytesRead;
    }
    const final = await lstat(file, { bigint: true });
    if (used !== Number(stat.size) || revision(final) !== revision(stat)) throw new Error(invalid);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used));
    } catch {
      throw new Error(invalid);
    }
  } finally {
    await handle.close();
  }
}
