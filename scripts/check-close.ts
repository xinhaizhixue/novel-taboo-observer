/** Exercise the compiled preload and shutdown code in an isolated Electron
 * sandbox. No real workbench, controller, manuscript, UI input or agent. */
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dir = await mkdtemp(join(tmpdir(), 'xuzhou-close-ipc-'));
try {
  await mkdir(join(dir, 'profile'));
  for (const file of ['index.mjs', 'window.html', 'reply.js']) {
    await copyFile(join(root, 'tests/close', file), join(dir, file));
  }
  for (const file of ['main/shutdown.js', 'preload/index.cjs']) {
    await copyFile(join(root, 'dist-electron/electron', file), join(dir, file.split('/')[1]));
  }
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'xuzhou-close-check', main: 'index.mjs', type: 'module' })
  );
  const executable = createRequire(import.meta.url)('electron') as string;
  const child = spawnSync(executable, [dir, '--user-data-dir=' + join(dir, 'profile')], {
    cwd: dir,
    timeout: 30000,
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  });
  if (child.stderr) process.stderr.write(child.stderr);
  if (child.stdout) process.stdout.write(child.stdout);
  if (child.error) throw child.error;
  if (child.status !== 0 || !child.stdout.includes('CLOSE_IPC_OK')) throw new Error('桌面退出通信未核实');
} finally {
  await rm(dir, { recursive: true, force: true });
}
