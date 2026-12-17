/** Isolated rendering of test components. No preload, app process, user projects or input simulation. */
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtemp, copyFile, writeFile, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import ts from 'typescript';
import { scenes, sizes, signal } from '../tests/layout/scenes.js';

const root = resolve(import.meta.dirname, '..');
const base = await mkdtemp(join(tmpdir(), 'xuzhou-layout-'));
const temp = join(base, 'runtime');
const outDir = join(temp, 'web');
const screenshots = process.argv.includes('--screenshots');
const night = process.argv.includes('--night');
const available = night
  ? scenes.filter((scene) => !['welcome', 'new-book', 'import', 'legacy-import', 'selection-light'].includes(scene))
  : scenes;
const limit = process.argv.find((arg) => arg.startsWith('--scenes='))?.slice('--scenes='.length);
const selected = limit === undefined ? available : available.filter((name) => limit.split(',').includes(name));
try {
  if (!selected.length || (limit !== undefined && limit.split(',').length !== selected.length))
    throw new Error('场景重复、未定义或不适用于所选主题。');
  if (limit !== undefined) console.log('仅核查所选场景', selected.join(', '));
  await mkdir(temp);
  await build({
    root,
    base: './',
    logLevel: 'error',
    build: { outDir, emptyOutDir: true, rollupOptions: { input: join(root, 'tests/layout/page.html') } },
  });
  await copyFile(join(root, 'public/icon.svg'), join(outDir, 'tests/layout/icon.svg'));
  const source = await readFile(join(root, 'scripts/layout-window.ts'), 'utf8');
  const runtime = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  await writeFile(join(temp, 'index.cjs'), runtime.outputText);
  await writeFile(
    join(temp, 'package.json'),
    JSON.stringify({ name: 'xuzhou-layout-only', main: 'index.cjs' })
  );
  await writeFile(
    join(temp, 'samples.json'),
    JSON.stringify({ scenes: selected, sizes, signal, screenshots, night })
  );
  const executable = createRequire(import.meta.url)('electron') as string;
  const result = spawnSync(executable, [temp, '--user-data-dir=' + join(temp, 'profile')], {
    cwd: temp,
    stdio: 'inherit',
    timeout: 180000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  console.log('布局检查结果', base);
} finally {
  await rm(temp, { force: true, recursive: true });
}
