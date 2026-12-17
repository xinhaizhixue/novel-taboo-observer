import { finished } from 'node:stream/promises';
import { createPackage, uncacheAll } from '@electron/asar';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { it, afterEach, expect } from 'vitest';
import { auditPackage } from '../scripts/verify-package.mjs';
const roots: string[] = [];
afterEach(async () => {
  uncacheAll();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(extra: Record<string, string> = {}) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-pkg-'));
  roots.push(base);
  const root = path.join(base, 'project'),
    stage = path.join(base, 'stage'),
    archive = path.join(base, 'app.asar');
  const main = 'dist-electron/electron/main/index.js';
  const files = {
    'package.json': JSON.stringify({ dependencies: {}, main }),
    [main]: "import './helper.js';import {app} from 'electron';import 'node:path';",
    'dist-electron/electron/main/helper.js': 'export const helper=1;',
    'dist-electron/electron/preload/index.cjs': "require('electron');",
    'dist/index.html': '<main/>',
    'dist/river.svg': '',
    'dist/icon.svg': '',
    'dist/assets/test.js': '',
    'assets/icon.png': '',
    ...extra,
  };
  const put = async (dir: string, file: string, text: string) => {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), text);
  };
  for (const [key, text] of Object.entries(files))
    await Promise.all([put(root, key, text), put(stage, key, text)]);
  for (const file of ['electron/main/index.ts', 'electron/main/helper.ts', 'electron/preload/index.cts'])
    await put(root, file, '');
  await finished(await createPackage(stage, archive));
  return { root, archive };
}
it('归档里的运行入口、预加载、界面资源与本次构建一致', async () => {
  const { root, archive } = await fixture();
  expect(auditPackage(archive, root).bytes).toBeGreaterThan(0);
  await writeFile(path.join(root, 'dist/assets/test.js'), 'stale');
  expect(() => auditPackage(archive, root)).toThrow('本次构建不一致');
});
it.each([
  ['workspaces/test.md', 'fixture', '非运行时内容'],
  ['dist/assets/test.js.map', '{}', '非运行时内容'],
  ['dist-electron/electron/preload/index.js', 'stale', '已删除'],
  ['dist-electron/electron/main/index.js', "import './missing.js'", '缺少文件'],
  ['dist-electron/electron/main/index.js', "import 'undeclared'", '未声明'],
])('拦截误带文件与缺失依赖 %s %s', async (key, value, reason) => {
  const { root, archive } = await fixture({ [key]: value });
  expect(() => auditPackage(archive, root)).toThrow(reason);
});
