import { copyAcrossVolumes, inspectPayload, movePayload } from '../electron/main/trash-payload';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';

const copies = vi.hoisted(() => ({ onFile: undefined as undefined | ((file: string) => Promise<void>) }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    copyFile: async (...args: Parameters<typeof fs.copyFile>) => {
      await fs.copyFile(...args);
      await copies.onFile?.(String(args[1]));
    },
  };
});
const roots: string[] = [];
afterEach(async () => {
  copies.onFile = undefined;
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function volume() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-bin-cross-'));
  roots.push(root);
  const source = path.join(root, '卷一'),
    target = path.join(root, '回收');
  await mkdir(path.join(source, '补录'), { recursive: true });
  await writeFile(path.join(source, '一.md'), '甲');
  await writeFile(path.join(source, '补录', '二.md'), Buffer.from([0xff, 0xfe, 0x02, 0x03]));
  const scope = {
    directory: true,
    originalPath: 'manuscript/卷一',
    files: ['manuscript/卷一/一.md', 'manuscript/卷一/补录/二.md'],
  };
  const { digest } = await inspectPayload(source, scope);
  return { root, source, target, scope, digest };
}
it('异盘搬运的复制分支逐文件校验，嵌套卷和非 UTF-8 字节往返不变', async () => {
  const { root, source, target, scope, digest } = await volume();
  await copyAcrossVolumes(source, target, scope, digest);
  expect(await readdir(root)).toEqual(['回收']);
  expect((await inspectPayload(target, scope)).digest).toBe(digest);
  await copyAcrossVolumes(target, source, scope, digest);
  expect(await readdir(root)).toEqual(['卷一']);
  expect(await readFile(path.join(source, '补录/二.md'))).toEqual(Buffer.from([0xff, 0xfe, 0x02, 0x03]));
});
it.each(['拷贝损坏', '期间新增', '移动前改稿', '目标先出现'])(
  '复制时%s，不删除原稿和后来出现的内容',
  async (failure) => {
    const { root, source, target, scope, digest } = await volume();
    copies.onFile = async (file) => {
      copies.onFile = undefined;
      if (failure === '拷贝损坏') await writeFile(file, '不完整副本');
      if (failure === '期间新增') await writeFile(path.join(source, '三.md'), '新稿');
      if (failure === '移动前改稿') await writeFile(path.join(source, '一.md'), '刚刚改过');
      if (failure === '目标先出现') await writeFile(target, '另一个版本');
    };
    await expect(copyAcrossVolumes(source, target, scope, digest)).rejects.toThrow();
    expect(await readFile(path.join(source, '一.md'), 'utf8')).toBe(
      failure === '移动前改稿' ? '刚刚改过' : '甲'
    );
    if (failure === '期间新增') expect(await readFile(path.join(source, '三.md'), 'utf8')).toBe('新稿');
    if (failure === '目标先出现') expect(await readFile(target, 'utf8')).toBe('另一个版本');
    else expect(await readdir(root)).toEqual(['卷一']);
  }
);
it('单文件异盘复制往返，遇到同名副本不覆盖', async () => {
  const { source: root, target } = await volume(),
    source = path.join(root, '一.md');
  const scope = { directory: false, originalPath: 'manuscript/一.md' };
  const { digest } = await inspectPayload(source, scope);
  await copyAcrossVolumes(source, target, scope, digest);
  await writeFile(source, '新版');
  await expect(movePayload(target, source, scope, digest)).rejects.toThrow('已有新内容');
  expect(await readFile(target, 'utf8')).toBe('甲');
  expect(await readFile(source, 'utf8')).toBe('新版');
});
