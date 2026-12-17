import chokidar, { type FSWatcher } from 'chokidar';
import path from 'node:path';
import { lstat } from 'node:fs/promises';
import { checkedPath, fileInfo } from './utils.js';

export const WATCHED_PROJECT_ROOTS = [
  'manuscript',
  'planning',
  'canon',
  'research',
  'decisions',
  '.novel/events',
];
const TEXT_EXTENSION = /\.(?:md|markdown|txt)$/i;

// Subscribing and scanning are not one atomic OS operation. Check the directory
// stamps once after setup. This never opens text, includes no other work's bytes,
// and does not create a periodic full-tree scan.
async function rootStamps(root: string) {
  return Promise.all(
    WATCHED_PROJECT_ROOTS.map(async (relative) => {
      const info = await lstat(path.join(root, relative), { bigint: true }).catch(() => undefined);
      return info?.isDirectory() ? [info.dev, info.ino, info.mtimeNs, info.ctimeNs].join(':') : '';
    })
  );
}

export async function watchProjectFiles(
  root: string,
  handlers: {
    canRead?(file: string): boolean;
    onFile(change: { path: string; hash: string; content: string }, isCurrent: () => boolean): void;
    onProject(): void;
  }
) {
  const stamps = await rootStamps(root);
  const watcher = chokidar.watch(WATCHED_PROJECT_ROOTS, {
    cwd: root,
    ignoreInitial: true,
    followSymlinks: false,
    ignored: (candidate) => {
      const relative = path.isAbsolute(candidate) ? path.relative(root, candidate) : candidate;
      return relative
        .split(path.sep)
        .some(
          (part, index) => part === '.git' || part === 'node_modules' || (part === '.novel' && index !== 0)
        );
    },
    awaitWriteFinish: { stabilityThreshold: 250, pollInterval: 50 },
  });
  const reading = new Map<string, symbol>();
  const allowed = (file: string) => handlers.canRead?.(file) ?? true;
  const changed = async (relativeInput: string) => {
    const relative = relativeInput.split(path.sep).join('/');
    if (relative.startsWith('.novel/events/') && relative.endsWith('.jsonl')) {
      handlers.onProject();
      return;
    }
    if (!TEXT_EXTENSION.test(relative)) return;
    if (!allowed(relative)) {
      reading.delete(relative);
      handlers.onProject();
      return;
    }
    const ticket = Symbol();
    reading.set(relative, ticket);
    const current = () => !watcher.closed && reading.get(relative) === ticket && allowed(relative);
    try {
      const file = await checkedPath(root, relative);
      if (!current()) return;
      // Native watchers can deliver a late unlink for a name that has already
      // been replaced. Read the current occupant for every kind of notification.
      const info = await fileInfo(file).catch((error) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { hash: 'missing', content: '' };
        throw error;
      });
      if (current()) await handlers.onFile({ path: relative, hash: info.hash, content: info.content }, current);
    } catch {
      if (current()) handlers.onProject();
    } finally {
      if (reading.get(relative) === ticket) reading.delete(relative);
    }
  };
  watcher
    .on('add', changed)
    .on('change', changed)
    .on('unlink', changed)
    .on('addDir', (relativeInput) => {
      const relative = relativeInput.split(path.sep).join('/');
      if (relative.startsWith('.novel/events/')) handlers.onProject();
    });
  try {
    await new Promise<void>((resolve, reject) => {
      const failed = (error: unknown) => reject(error);
      watcher.once('error', failed).once('ready', () => {
        watcher.off('error', failed);
        watcher.on('error', () => handlers.onProject());
        resolve();
      });
    });
  } catch (error) {
    await watcher.close().catch(() => {});
    throw error;
  }
  const reconcile = setTimeout(() => {
    if (watcher.closed) return;
    void rootStamps(root).then((now) => {
      if (!watcher.closed && now.some((stamp, index) => stamp !== stamps[index])) handlers.onProject();
    });
  }, 850);
  reconcile.unref();
  return watcher as FSWatcher;
}
