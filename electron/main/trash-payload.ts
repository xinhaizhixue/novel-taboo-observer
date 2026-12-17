import { claimFile, unavailableLink } from './claim-file.js';
import {
  constants,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  rmdir,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import { manuscriptCharacters } from '../../src/shared/manuscript.js';
import { hashText } from './utils.js';
import { checkNestedDirectory } from './text-tree.js';

export interface PayloadScope {
  originalPath: string;
  directory: boolean;
  files?: readonly string[];
}
const mismatch = '预览或移入回收站后内容发生变化。请检查文件，原件已保留。';
async function absent(target: string) {
  try {
    await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw new Error('原位置已有新内容，未覆盖任何文件。');
}

/** The digest names the exact bytes, including undecodable legacy files, not
 * their lossy UTF-8 rendering. Folder names are relative to the moved object. */
export async function inspectPayload(root: string, scope: PayloadScope) {
  const expected = scope.files && new Set(scope.files);
  const entries: string[][] = [];
  const files: string[] = [];
  const dirs: string[] = [];
  let characters = 0,
    unreadable = 0;
  async function visit(relative: string) {
    const location = path.join(root, relative);
    const info = await lstat(location, { bigint: true });
    if (info.isSymbolicLink()) throw new Error('回收范围含有符号链接，请先检查 ' + relative);
    if (!relative && info.isDirectory() !== scope.directory) throw new Error(mismatch);
    if (info.isDirectory()) {
      await checkNestedDirectory(location);
      dirs.push(relative);
      entries.push([relative, 'directory']);
      const children = (await readdir(location)).sort();
      for (const name of children) await visit(relative ? relative + '/' + name : name);
      return;
    }
    const original = relative ? scope.originalPath + '/' + relative : scope.originalPath;
    const system = path.basename(original) === '.DS_Store';
    if (
      !info.isFile() ||
      (!system && !(expected ? expected.delete(original) : /\.(?:md|markdown|txt)$/iu.test(original)))
    )
      throw new Error('目录中有未纳入预览的文件，请先另存或移出 ' + original);
    const handle = await open(location, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat({ bigint: true });
      if (opened.ino !== info.ino || opened.dev !== info.dev || !opened.isFile()) throw new Error(mismatch);
      const bytes = await handle.readFile();
      const after = await handle.stat({ bigint: true });
      if (opened.mtimeNs !== after.mtimeNs || opened.size !== after.size) throw new Error(mismatch);
      files.push(relative);
      if (!system) {
        entries.push([relative, hashText(bytes)]);
        const text = bytes.toString('utf8');
        if (bytes.includes(0) || !Buffer.from(text).equals(bytes)) ++unreadable;
        else characters += manuscriptCharacters(text);
      }
    } finally {
      await handle.close();
    }
  }
  await visit('');
  if (expected?.size) throw new Error(mismatch);
  return { files, dirs, characters, unreadable, digest: hashText(JSON.stringify(entries)) };
}

async function verify(location: string, scope: PayloadScope, digest: string) {
  const inventory = await inspectPayload(location, scope);
  if (inventory.digest !== digest) throw new Error(mismatch);
  return inventory;
}

async function syncCopy(source: string, target: string) {
  await copyFile(source, target, constants.COPYFILE_EXCL);
  const handle = await open(target, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// Only copy an enumerated set to a private staging directory. A failed copy
// never appears under the final name. Re-read both trees before retiring the
// source, so files arriving after the preview cannot be recursively deleted.
export async function copyAcrossVolumes(source: string, target: string, scope: PayloadScope, digest: string) {
  const inventory = await verify(source, scope, digest);
  await absent(target);
  const staging = await mkdtemp(path.join(path.dirname(target), '.xuzhou-copy-'));
  const payload = path.join(staging, 'payload');
  try {
    for (const dir of inventory.dirs) await mkdir(path.join(payload, dir));
    for (const file of inventory.files) await syncCopy(path.join(source, file), path.join(payload, file));
    await verify(payload, scope, digest);
    await verify(source, scope, digest);
    await absent(target);
    if (scope.directory) await rename(payload, target);
    else await claimFile(payload, target);
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
  // After publishing a complete copy, never use recursive deletion at the
  // original public path. A new file left by another editor must survive.
  const retired = await mkdtemp(path.join(path.dirname(source), '.xuzhou-moved-'));
  const old = path.join(retired, 'payload');
  try {
    await rename(source, old);
    try {
      await verify(old, scope, digest);
      await verify(target, scope, digest);
    } catch (error) {
      await absent(source);
      await rename(old, source);
      throw error;
    }
    await rm(old, { recursive: true, force: true });
  } finally {
    await rmdir(retired).catch(() => undefined);
  }
}

export async function movePayload(source: string, target: string, scope: PayloadScope, digest: string) {
  await mkdir(path.dirname(target), { recursive: true });
  await absent(target);
  await verify(source, scope, digest);
  try {
    if (scope.directory) await rename(source, target);
    else await link(source, target);
  } catch (error) {
    if (scope.directory ? (error as NodeJS.ErrnoException).code !== 'EXDEV' : !unavailableLink(error))
      throw error;
    return copyAcrossVolumes(source, target, scope, digest);
  }
  if (scope.directory) {
    try {
      await verify(target, scope, digest);
    } catch (error) {
      await absent(source);
      await rename(target, source);
      throw error;
    }
  } else {
    try {
      await verify(target, scope, digest);
      const [from, to] = await Promise.all([lstat(source, { bigint: true }), lstat(target, { bigint: true })]);
      if (from.dev !== to.dev || from.ino !== to.ino) throw new Error(mismatch);
      await unlink(source);
    } catch (error) {
      // If another editor replaced the source, retain the old inode too.
      const [from, to] = await Promise.all([
        lstat(source, { bigint: true }).catch(() => null),
        lstat(target, { bigint: true }).catch(() => null),
      ]);
      if (from && to && from.dev === to.dev && from.ino === to.ino) await unlink(target).catch(() => undefined);
      throw error;
    }
  }
}
