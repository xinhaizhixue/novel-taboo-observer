import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

type Collection = 'layout' | 'import' | 'loose' | 'index';
const materials = new Set(['canon', 'planning', 'research', 'decisions']);
const marker = (value: string) => value === '.git' || value === '.novel';
async function exists(target: string) {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Explicit paths, publications, and history must enforce the same boundary
 * as tree discovery. A Git worktree can have a .git file, not a directory. */
export async function checkNestedDirectory(dir: string) {
  const flags = await Promise.all(['.git', '.novel'].map((item) => exists(path.join(dir, item))));
  if (flags.some(Boolean)) throw new Error('这里是另一部作品或独立版本库，请直接选择它的目录。');
}

/** Do not create a new book inside a different book (including via an
 * aliased ancestor). Ordinary Git parents may contain separate book repos. */
export async function checkBookDestination(location: string) {
  if (
    path
      .resolve(location)
      .split(path.sep)
      .some((part) => marker(part.toLowerCase()))
  )
    throw new Error('请把作品放在版本记录和系统目录之外。');
  let dir = path.dirname(location);
  while (!(await exists(dir))) {
    const next = path.dirname(dir);
    if (next === dir) throw new Error('找不到作品的上级目录。');
    dir = next;
  }
  dir = await realpath(dir);
  if (dir.split(path.sep).some((part) => marker(part.toLowerCase())))
    throw new Error('请把作品放在版本记录和系统目录之外。');
  for (;;) {
    if (await exists(path.join(dir, '.novel')))
      throw new Error('新作品不能放在已有作品里面，请改选并列的目录。');
    const next = path.dirname(dir);
    if (next === dir) return;
    dir = next;
  }
}

/** Enumerate names before reading any text. A sibling project is a boundary
 * even if it contains a directory called manuscript and plain text files. */
export async function scanTextTree(root: string, purpose: Collection) {
  const files: string[] = [];
  const skipped: string[] = [];
  const queue = [''];
  const index = purpose === 'index';
  for (let offset = 0; offset < queue.length; ) {
    const dirs = queue.slice(offset, offset + 16);
    // New levels appended during a batch start at the previous queue end.
    await Promise.all(
      dirs.map(async (relative) => {
        const folder = path.join(root, relative);
        let entries;
        try {
          const info = await lstat(folder);
          if (!info.isDirectory() || info.isSymbolicLink()) return;
          entries = await readdir(folder, { withFileTypes: true });
        } catch (error) {
          if (relative && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
          throw error;
        }
        if (relative && entries.some((entry) => marker(entry.name.toLowerCase()))) {
          skipped.push(relative);
          return;
        }
        for (const entry of entries) {
          const lower = entry.name.toLowerCase();
          if (
            lower === 'node_modules' ||
            entry.isSymbolicLink() ||
            (lower.startsWith('.') && !(index && !relative && lower === '.novel'))
          )
            continue;
          if (!relative && purpose === 'loose' && materials.has(lower)) continue;
          const name = relative ? relative + '/' + entry.name : entry.name;
          if (entry.isDirectory()) queue.push(name);
          else if (
            entry.isFile() &&
            /\.(?:txt|md|markdown)$/iu.test(lower) &&
            (index || !/^(?:agents|claude|readme)\.md$/iu.test(lower))
          )
            files.push(name);
        }
      })
    );
    offset += dirs.length;
  }
  return { files, skipped: skipped.sort() };
}
