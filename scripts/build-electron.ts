import { spawnSync } from 'node:child_process';
import { lstat, readFile, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const output = 'dist-electron';

async function inventory(root: string) {
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error('构建输出目录内有链接，请移开后再构建。');
      if (entry.isDirectory()) await walk(path.join(dir, entry.name));
      if (entry.isFile() && /\.c?js$/u.test(entry.name)) files.push(path.join(dir, entry.name));
    }
  };
  const dir = path.join(root, output);
  const info = await lstat(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (info) {
    if (!info.isDirectory()) throw new Error('构建输出不是普通目录。');
    await walk(dir);
  }
  return files;
}

/** A former tsc output is only removable with a matching source map and JS footer.
 * Ignore anything else in the output folder. Never follow symlinks or recursively remove the directory. */
export async function pruneCompiled(root: string, emitted: Set<string>) {
  const dir = path.join(root, output);
  for (const entry of ['electron/main/index.js', 'electron/preload/index.cjs']) {
    if (!emitted.has(path.join(dir, entry))) throw new Error('本次编译没有生成完整的桌面入口，保留先前输出。');
  }
  const stale: string[] = [];
  for (const file of await inventory(root)) {
    if (emitted.has(file) || emitted.has(file + '.map')) continue;
    const rel = path.relative(dir, file);
    if (!/^(?:src|electron)[\\/]/u.test(rel)) continue;
    const original = path.join(root, rel.replace(/\.cjs$/, '.cts').replace(/\.js$/, '.ts'));
    const map = await readFile(file + '.map', 'utf8')
      .then((text) => JSON.parse(text))
      .catch(() => null);
    if (
      map?.version !== 3 ||
      map.file !== path.basename(file) ||
      map.sourceRoot ||
      map.sources?.length !== 1 ||
      typeof map.sources[0] !== 'string' ||
      path.resolve(path.dirname(file), map.sources[0]) !== original
    )
      continue;
    const js = await readFile(file, 'utf8');
    if (!js.trimEnd().endsWith('//# sourceMappingURL=' + map.file + '.map')) continue;
    await unlink(file);
    await unlink(file + '.map');
    stale.push(rel);
  }
  return stale;
}

async function build() {
  const root = path.resolve(import.meta.dirname, '..');
  await inventory(root);
  const result = spawnSync(
    process.execPath,
    [
      path.join(root, 'node_modules/typescript/bin/tsc'),
      '-p',
      'electron/tsconfig.json',
      '--noEmitOnError',
      '--listEmittedFiles',
      '--pretty',
      'false',
    ],
    { cwd: root, encoding: 'utf8' }
  );
  if (result.error) throw result.error;
  const emitted = new Set<string>();
  for (const line of result.stdout.split(/\r?\n/u)) {
    if (line.startsWith('TSFILE: ')) emitted.add(path.resolve(root, line.slice(8)));
    else if (line) console.log(line);
  }
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return;
  }
  const removed = await pruneCompiled(root, emitted);
  if (removed.length) console.info('已清理过期的桌面编译产物', removed.length);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await build();
