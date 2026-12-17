import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { movePayload, inspectPayload } from '../electron/main/trash-payload';
import { hashText, atomicWrite } from '../electron/main/utils';
import { moveDocument } from '../electron/main/relocation';
import type { ProjectManifest } from '../src/shared/types';

const links = vi.hoisted(() => ({ fail: 'ENOTSUP', rival: false, after: false }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return {
    ...fs,
    link: async (_: string, target: string) => {
      if (links.rival) await fs.writeFile(target, '占用');
      throw Object.assign(new Error(links.fail), { code: links.fail });
    },
    copyFile: async (...args: Parameters<typeof fs.copyFile>) => {
      await fs.copyFile(...args);
      if (links.after && String(args[1]).endsWith('新.md')) await fs.writeFile(args[1], '另稿');
    },
  };
});
let root: string;
const from = 'manuscript/旧.md',
  to = 'manuscript/新.md';
const manifest = { kind: 'novel' } as ProjectManifest;
const body = '测试样本𠮷。\r\n';
beforeEach(async () => {
  links.fail = 'ENOTSUP';
  links.rival = false;
  links.after = false;
  root = await mkdtemp(path.join(tmpdir(), 'ship-media-'));
  await mkdir(path.join(root, 'manuscript'));
  await writeFile(path.join(root, from), body);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
it('不支持硬链接的卷仍可新建文件，发生同名竞争时绝不替换', async () => {
  const target = path.join(root, to);
  await atomicWrite(target, body, { exclusive: true });
  expect(await readFile(target, 'utf8')).toBe(body);
  await rm(target);
  links.rival = true;
  await expect(atomicWrite(target, body, { exclusive: true })).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await readFile(target, 'utf8')).toBe('占用');
});
it.each(['ENOTSUP', 'EOPNOTSUPP', 'EPERM'])('卷无法建立硬链接 %s，移入与恢复均重新校验', async (code) => {
  links.fail = code;
  const source = path.join(root, from),
    target = path.join(root, to);
  const scope = { directory: false, originalPath: from };
  const { digest } = await inspectPayload(source, scope);
  await movePayload(source, target, scope, digest);
  expect(await readFile(target, 'utf8')).toEqual(body);
  await movePayload(target, source, scope, digest);
  expect(await readdir(path.dirname(target))).toEqual(['旧.md']);
  expect(await readFile(source, 'utf8')).toEqual(body);
});
it('改名遇到不支持硬链接的卷，日志失败保留原件，重试可以成功', async () => {
  await expect(
    moveDocument(root, manifest, from, to, hashText(body), async () => {
      throw new Error('回执失败');
    })
  ).rejects.toThrow('回执失败');
  expect(await readdir(path.join(root, 'manuscript'))).toEqual(['旧.md']);
  expect(await readFile(path.join(root, from), 'utf8')).toBe(body);
  await moveDocument(root, manifest, from, to, hashText(body), async () => {});
  expect(await readdir(path.join(root, 'manuscript'))).toEqual(['新.md']);
  expect(await readFile(path.join(root, to), 'utf8')).toBe(body);
});
it('复制后出现外部改稿，来源和新稿都保留，移动不记成功', async () => {
  links.after = true;
  const done = vi.fn(async () => {});
  await expect(moveDocument(root, manifest, from, to, hashText(body), done)).rejects.toThrow();
  expect(await readFile(path.join(root, from), 'utf8')).toBe(body);
  expect(await readFile(path.join(root, to), 'utf8')).toBe('另稿');
  expect(done).not.toHaveBeenCalled();
});
it('未知硬盘错误不会改为尝试改写目标', async () => {
  links.fail = 'EIO';
  await expect(atomicWrite(path.join(root, to), body, { exclusive: true })).rejects.toMatchObject({
    code: 'EIO',
  });
  expect(await readdir(path.join(root, 'manuscript'))).toEqual(['旧.md']);
});
