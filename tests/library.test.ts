import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile, readFile, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Library, localLocation } from '../electron/main/library.js';
import { ProjectService } from '../electron/main/project.js';
import { ImportService } from '../electron/main/import.js';
let root: string, index: string, library: Library;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'library-test-'));
  index = path.join(root, 'runtime.json');
  library = new Library(index);
});
afterEach(async () => rm(root, { recursive: true, force: true }));
it('旧的最近作品兼容，新列表只含路径和书名。移除记录不删除目录，不丢其他作品', async () => {
  const book = new ProjectService('test');
  const old = path.join(root, '旧稿');
  await book.create({ root: old, title: '旧稿', kind: 'novel', idea: '灵感不会进入最近列表' });
  await writeFile(index, JSON.stringify({ recentProject: old }));
  expect(await library.last()).toBe(old);
  expect((await library.list())[0].title).toBe('旧稿');
  const other = path.join(root, '甲');
  await Promise.all([
    library.remember(other, '甲'),
    library.remember(old, '旧稿'),
    library.remember(old, '改名'),
  ]);
  expect((await library.list()).map((row) => row.title)).toEqual(['改名', '甲']);
  expect(await readFile(index, 'utf8')).not.toContain('灵感不会');
  expect((await library.forget(other)).map((row) => row.title)).toEqual(['改名']);
  expect(await library.last()).toBe(old);
  await library.forget(old);
  expect(await library.last()).toBeNull();
  expect(JSON.parse(await readFile(path.join(old, '.novel', 'manifest.json'), 'utf8')).title).toBe('旧稿');
});
it('原目录移走后不在同名空位置重建，会话打开过程失败后仍可读写上一本', async () => {
  const service = new ProjectService('previous');
  const old = await service.create({ root: path.join(root, 'old'), title: '旧稿', kind: 'series' });
  const other = await new ProjectService('other').create({
    root: path.join(root, 'new'),
    title: '新稿',
    kind: 'novel',
  });
  const file = 'manuscript/work-1/第一章.md';
  const before = await service.readFile(file);
  const previousEvents = service.eventStore;
  await expect(
    service.switchRoot(async () => {
      await service.open(other.root);
      expect(service.activeRoot).toBe(other.root);
      throw new Error('模拟监听启动失败');
    })
  ).rejects.toThrow('监听');
  expect(service.activeRoot).toBe(old.root);
  expect(service.eventStore).toBe(previousEvents);
  await service.writeFile(file, 'A', before.hash);
  expect((await service.readFile(file)).content).toBe('A');
  await library.remember(other.root, '新稿');
  await rename(other.root, other.root + ' moved');
  await mkdir(other.root);
  expect(await library.last()).toBeNull();
});
it('完整本机位置、用户文稿目录和文件网址可预览，拒绝远程地址、根目录和原稿目录内输出', async () => {
  const dir = path.join(root, '稿件 甲');
  await mkdir(dir);
  const name = path.join(dir, '样本 甲.txt');
  await writeFile(name, '中文章节');
  expect(localLocation(pathToFileURL(name).toString())).toBe(name);
  expect(localLocation('~/Documents/书')).toBe(path.join(os.homedir(), 'Documents/书'));
  for (const invalid of [
    '',
    'relative',
    '/',
    '/a/..',
    os.homedir(),
    'https://invalid',
    'file://some-host/test',
    'file:///foo%00bar',
  ])
    expect(() => localLocation(invalid)).toThrow();
  const importer = new ImportService();
  const preview = await importer.inspect([localLocation(dir)]);
  expect(preview.files[0].characters).toBe(4);
  await expect(
    importer.prepare({
      root: path.join(dir, 'child'),
      title: '新作',
      kind: 'novel',
      import: { id: preview.id, split: false, names: ['样本 甲.txt'] },
    })
  ).rejects.toThrow('原目录');
});
