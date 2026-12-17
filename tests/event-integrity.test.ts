import { afterEach, beforeEach, expect, it } from 'vitest';
import { appendFile, link, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { EventStore, eventBatch } from '../electron/main/events.js';

let root: string;
let store: EventStore;
let file: string;
const session = 'author-work';
const position = (filePath: string) => ({ type: 'project.position', payload: { filePath } });
const append = (target: EventStore, chapter = '新位置') =>
  target.append('project.position', { filePath: chapter + '.md' });
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-event-'));
  store = new EventStore(root, session);
  const start = await append(store, '开篇');
  file = path.join(root, '.novel', 'events', start.createdAt.slice(0, 7), 'session-' + session + '.jsonl');
});
afterEach(() => rm(root, { recursive: true, force: true }));

it('工作记录有另一份硬链接时允许查看历史，追加不能改变另一份文件', async () => {
  const original = await readFile(file);
  const other = path.join(root, '副本');
  await link(file, other);
  expect(await store.view()).toHaveLength(1);
  await expect(append(store)).rejects.toThrow(/链接|共用/);
  expect(await readFile(other)).toEqual(original);
  expect(await readFile(file)).toEqual(original);
});
it('等待确认目录时工作记录已被移走，不能写到旧处或把不存在的操作回复为成功', async () => {
  const original = await readFile(file);
  let checks = 0;
  const old = path.join(root, '留存');
  const moving = new EventStore(root, session, undefined, async () => {
    if (++checks === 2) {
      await rename(file, old);
      await writeFile(file, original);
    }
  });
  await expect(append(moving)).rejects.toThrow(/变|移/);
  expect(await readFile(old)).toEqual(original);
  expect(await readFile(file)).toEqual(original);
  expect((await append(store)).type).toBe('project.position');
});
it('记录中的非法字节即使替换后仍是有效 JSON 也要单行隔离，真实替代符不应被误判', async () => {
  const corrupt = eventBatch(session, undefined, [position('旧稿占位')]);
  const [left, right] = corrupt.lines[0].split('占位');
  await appendFile(file, Buffer.concat([Buffer.from(left), Buffer.from([0xff]), Buffer.from(right + '\n')]));
  const after = await append(store, '保留真实字符�');
  const records = await store.view();
  expect(records.map((e) => e.id)).not.toContain(corrupt.rows[0].id);
  expect(records.at(-1)?.id).toBe(after.id);
  expect(records).toHaveLength(2);
  expect(store.diagnostics.join('')).toMatch(/:2 .*编码|:2 .*UTF-8/);
  expect(store.diagnostics.join('')).not.toContain('旧稿');
  expect((await readFile(file)).includes(0xff)).toBe(true);
});
it('一组操作里损坏的编码不会被当作修订依据，后续完整组照常读取并增量追加', async () => {
  const broken = eventBatch(session, undefined, [
    position('第一处.md'),
    position('第二处断字.md'),
    position('第三处.md'),
  ]);
  const [left, right] = broken.lines.join('\n').split('断字');
  await appendFile(
    file,
    Buffer.concat([Buffer.from(left), Buffer.from([0xf0, 0x9f]), Buffer.from(right + '\n')])
  );
  const valid = await store.appendBatch([position('第一章.md'), position('第二章.md')]);
  expect(await store.view()).toHaveLength(3);
  expect((await store.view()).slice(1)).toEqual(valid);
  const stats = store.stats;
  await append(store);
  expect(await store.view()).toHaveLength(4);
  expect(store.stats.parsedLines - stats.parsedLines).toBe(1);
  expect(store.stats.eventReads).toBe(stats.eventReads);
});
