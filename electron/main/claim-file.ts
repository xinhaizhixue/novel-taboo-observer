import { constants, copyFile, link, lstat, open } from 'node:fs/promises';

/** A name conflict or I/O error is final. Some removable volumes do not
 * support hard links, even when ordinary file creation is permitted. */
export function unavailableLink(reason: unknown) {
  return ['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EXDEV'].includes(
    (reason as NodeJS.ErrnoException)?.code ?? ''
  );
}

const changed = () => new Error('复制期间文件有变化，请先核对保留的文件。');

async function bytes(name: string, sync = false) {
  const current = await lstat(name, { bigint: true });
  if (!current.isFile()) throw changed();
  const handle = await open(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== current.dev || opened.ino !== current.ino) throw changed();
    if (sync) await handle.sync();
    const value = await handle.readFile();
    const end = await handle.stat({ bigint: true });
    if (end.size !== opened.size || end.mtimeNs !== opened.mtimeNs) throw changed();
    return value;
  } finally {
    await handle.close();
  }
}

/** A link is published atomically. On copy-only media the destination name
 * can appear earlier. Never overwrite, and never retire the source on failure. */
export async function claimFile(source: string, target: string) {
  try {
    await link(source, target);
    return 'linked' as const;
  } catch (error) {
    if (!unavailableLink(error)) throw error;
  }
  const original = await bytes(source);
  await copyFile(source, target, constants.COPYFILE_EXCL);
  if (!original.equals(await bytes(target, true)) || !original.equals(await bytes(source))) throw changed();
  return 'copied' as const;
}
