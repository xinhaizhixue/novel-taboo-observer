import { mkdtemp, writeFile, mkdir, readFile, symlink, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, it, expect } from 'vitest';
import { pruneCompiled } from '../scripts/build-electron.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function outputs() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-emit-'));
  roots.push(root);
  const dir = path.join(root, 'dist-electron');
  const emitted = new Set(
    ['electron/main/index.js', 'electron/preload/index.cjs'].map((file) => path.join(dir, file))
  );
  async function js(name: string, source = name.replace(/\.js$/, '.ts'), code?: string) {
    const file = path.join(dir, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, code ?? '//# sourceMappingURL=' + path.basename(file) + '.map');
    await writeFile(
      file + '.map',
      JSON.stringify({
        version: 3,
        file: path.basename(file),
        sources: [path.relative(path.dirname(file), path.join(root, source))],
      })
    );
    return file;
  }
  return { dir, root, emitted, js };
}
it('清理不再输出的模块，编译清单不完整或映射和文件内容不匹配时不删', async () => {
  const { root, emitted, js } = await outputs();
  const stale = await js('src/lib/prior.js');
  const current = await js('electron/main/index.js');
  const custom = await js('src/private.js', undefined, 'not generated');
  const unrelated = await js('electron/check.js', '../other.ts');
  await expect(pruneCompiled(root, new Set())).rejects.toThrow('先前输出');
  expect(await readFile(stale, 'utf8')).toContain('sourceMappingURL');
  expect(await pruneCompiled(root, emitted)).toEqual([path.join('src', 'lib', 'prior.js')]);
  for (const path of [stale, stale + '.map'])
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
  for (const path of [current, custom, unrelated]) expect(await readFile(path, 'utf8')).toBeTruthy();
  expect(await pruneCompiled(root, emitted)).toEqual([]);
});
it('链接目录在遍历之前拒绝，避免改动工作区以外的文件', async () => {
  const { root, dir, emitted, js } = await outputs();
  const foreign = await js('src/lib/generated.js');
  await symlink(
    path.dirname(foreign),
    path.join(dir, 'electron'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  await expect(pruneCompiled(root, emitted)).rejects.toThrow('链接');
  expect(await readFile(foreign, 'utf8')).toContain('sourceMappingURL');
});
