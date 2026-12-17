/** Open clean renderer processes against the local product build, optionally
 * interleaved with another local build. No installed profile, manuscript,
 * workbench IPC, user actions or real adapter can participate. */
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEFAULT_SETTINGS } from '../src/shared/constants.js';

const root = resolve(import.meta.dirname, '..');
const runs = Number(process.argv[2] ?? 7);
if (!Number.isInteger(runs) || runs < 1 || runs > 40) throw new Error('测量次数须在 1 到 40 之间');
const dirs = [join(root, 'dist')];
if (process.argv[3]) dirs.push(resolve(process.argv[3]));
const builds = await Promise.all(
  dirs.map(async (dir, i) => {
    const page = join(dir, 'index.html');
    const html = await readFile(page, 'utf8');
    const scripts = [...html.matchAll(/(?:src|href)="\.\/(assets\/[\w.-]+\.js)"/g)].map((match) => match[1]);
    if (!scripts.some((s) => s.startsWith('assets/index-'))) throw new Error('请先构建本地界面');
    const sizes = await Promise.all(scripts.map(async (s) => (await stat(join(dir, s))).size));
    return { name: i ? 'before' : 'current', page, entryBytes: sizes.reduce((a, b) => a + b, 0) };
  })
);
const dir = await mkdtemp(join(tmpdir(), 'xuzhou-startup-'));
try {
  await mkdir(join(dir, 'profile'));
  await copyFile(join(root, 'tests/startup/index.mjs'), join(dir, 'index.mjs'));
  const script = await readFile(join(root, 'tests/startup/watch.cjs'), 'utf8');
  await writeFile(
    join(dir, 'watch.cjs'),
    'const settings=' + JSON.stringify(DEFAULT_SETTINGS) + ';\n' + script
  );
  await writeFile(join(dir, 'samples.json'), JSON.stringify({ builds, runs }));
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'xuzhou-startup-check', main: 'index.mjs', type: 'module' })
  );
  const executable = createRequire(import.meta.url)('electron') as string;
  const result = spawnSync(executable, [dir, '--user-data-dir=' + join(dir, 'profile')], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000 + runs * builds.length * 5_000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  });
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.error) throw result.error;
  if (result.status !== 0 || !result.stdout.includes('STARTUP_SAMPLE_OK')) throw new Error('未核实欢迎页加载');
} finally {
  await rm(dir, { recursive: true, force: true });
}
