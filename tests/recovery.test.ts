import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/constants.js';
import { RecoveryStore } from '../electron/main/recovery.js';
import { fileInfo } from '../electron/main/utils.js';
import { hasNewerRecovery, recoveryLabel } from '../src/lib/recovery.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

async function fixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'editor-snapshot-'));
  roots.push(dir);
  const store = new RecoveryStore(dir, async () => DEFAULT_SETTINGS);
  const filePath = path.join(dir, 'chapter.md');
  await writeFile(filePath, '交稿前的原文');
  const file = { ...await fileInfo(filePath), modifiedAt: new Date(0).toISOString() };
  return { store, file, filePath };
}

describe('仓库外恢复快照', () => {
  it('相同内容去重，恢复时不改写正式文件', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-recovery-'));
    roots.push(root);
    const store = new RecoveryStore(root, async () => DEFAULT_SETTINGS);
    await store.create('repo-1', 'manuscript/第一章.md', '未保存正文', 'periodic');
    await store.create('repo-1', 'manuscript/第一章.md', '未保存正文', 'periodic');
    const entries = await store.list('repo-1');
    expect(entries).toHaveLength(1);
    expect((await store.restore('repo-1', entries[0].id)).content).toBe('未保存正文');
  });

  it.each(['periodic-dirty-buffer', 'window-blur', 'session-end', 'save-failed'])(
    '较新的 %s 未保存内容仍提示并可取回',
    async (reason) => {
      const { filePath, file, store } = await fixture();
      const draft = '编辑器里尚未保存的补写。';
      await store.create('repo-1', 'chapter.md', draft, reason, reason === 'session-end');
      const entries = await store.list('repo-1', 'chapter.md');
      expect(hasNewerRecovery(file, entries)).toBe(true);
      expect((await store.restore('repo-1', entries[0].id)).content).toBe(draft);
      expect(await readFile(filePath, 'utf8')).toBe(file.content);
    }
  );
});

it('只做预览的安全备份不会变成崩溃提示', () => {
  expect(
    hasNewerRecovery({ hash: 'b', modifiedAt: '2020-01-01' }, [
      {
        id: '1',
        path: 'a',
        size: 20,
        reason: 'before-history-restore',
        createdAt: '2020-02-01',
        contentHash: 'a',
      },
    ])
  ).toBe(false);
});

it('其他作品的损坏索引、普通文件不会阻断当前备份，也不会被清理覆盖', async () => {
  const { store } = await fixture();
  const root = roots[roots.length - 1];
  await store.create('first', 'chapter.md', '原文', 'window-blur');
  const damaged = path.join(root, 'recovery', 'first', 'index.json');
  await writeFile(damaged, '[');
  await writeFile(path.join(root, 'recovery', '.DS_Store'), 'file');
  await store.create('second', 'chapter.md', '新文', 'session-end', true);
  const [entry] = await store.list('second');
  expect((await store.restore('second', entry.id)).content).toBe('新文');
  expect(await readFile(damaged, 'utf8')).toBe('[');
});
it('备份内容去重前确认已有压缩文件仍可恢复', async () => {
  const { store } = await fixture();
  await store.create('example', 'a.md', '内容', 'window-blur');
  const [entry] = await store.list('example');
  const blob = path.join(roots.at(-1)!, 'recovery', 'example', 'blobs', entry.contentHash + '.gz');
  await writeFile(blob, 'bad');
  await store.create('example', 'a.md', '内容', 'before-history-restore');
  expect((await store.restore('example', entry.id)).content).toBe('内容');
});

it('另一章结束后也保留每章最后一份退出稿，即使随后生成助手基线、总预算很小', async () => {
  const { store } = await fixture();
  const cramped = new RecoveryStore(Reflect.get(store, 'base'), async () => ({
    ...DEFAULT_SETTINGS,
    recovery: { ...DEFAULT_SETTINGS.recovery, perRepositoryBytes: 3, globalBytes: 4 },
  }));
  for (const name of ['a.md', 'b.md']) {
    await cramped.create('s', name, '旧退出稿', 'session-end', true);
    await cramped.create('s', name, '退出稿' + name, 'session-end', true);
    await cramped.create('s', name, '助手基线' + name, 'before-writer');
  }
  for (const name of ['a.md', 'b.md']) {
    const entries = await cramped.list('s', name);
    expect(entries.map((item) => item.reason).sort()).toEqual(['before-writer', 'session-end']);
    const content = await cramped.restore('s', entries.find((item) => item.reason === 'session-end')!.id);
    expect(content.content).toBe('退出稿' + name);
  }
});

it('同一段文字先作助手基线、后来保存失败，必须提供新的提醒，重复的编辑稿不额外占用', async () => {
  const { store, file } = await fixture();
  await store.create('repo-1', 'chapter.md', '丢失的那句', 'before-writer');
  await store.create('repo-1', 'chapter.md', '丢失的那句', 'save-failed');
  await store.create('repo-1', 'chapter.md', '丢失的那句', 'periodic-dirty-buffer');
  const list = await store.list('repo-1', 'chapter.md');
  expect(hasNewerRecovery(file, list)).toBe(true);
  expect(list.map((it) => it.reason).sort()).toEqual(['before-writer', 'save-failed']);
});
it('旧版本未知的原因只显示为本地备份，残缺的输入不能损坏历史', async () => {
  const { store } = await fixture();
  for (const reason of ['constructor', '__proto__', '没有见过的标签'])
    expect(recoveryLabel({ reason })).toBe('本地备份');
  await store.create('repo-1', 'chapter.md', '重要的句子', 'session-end', true);
  const list = await store.list('repo-1');
  await expect(store.create('repo-1', 'chapter.md', '另一段', 'x', false, 'unknown')).rejects.toThrow();
  expect(await store.list('repo-1')).toEqual(list);
});

it('小额空间下单独保护手改和编辑稿。两个版本交替定时备份不重复占用，也不让同章其他本机副本顶掉', async () => {
  const { store } = await fixture();
  const cramped = new RecoveryStore(Reflect.get(store, 'base'), async () => ({
    ...DEFAULT_SETTINGS,
    recovery: { ...DEFAULT_SETTINGS.recovery, perRepositoryBytes: 4, globalBytes: 5 },
  }));
  const copy = 'a'.repeat(64);
  for (let i = 0; i < 3; i++) {
    await cramped.create('book', 'a.md', '我的编辑', 'periodic-dirty-buffer', false, copy);
    await cramped.create('book', 'a.md', '我的手改', 'merge-interrupted', false, copy);
  }
  await cramped.create('book', 'a.md', '新副本', 'session-end', true, 'b'.repeat(64));
  await cramped.create('other', 'b.md', '另一份', 'session-end', true);
  const entries = await cramped.list('book', 'a.md', copy);
  expect(entries).toHaveLength(2);
  expect(
    (await Promise.all(entries.map((row) => cramped.restore('book', row.id, copy)))).map((row) => row.content)
  ).toEqual(['我的手改', '我的编辑']);
});

it('解决冲突时，前后两份基线与中途手改不能互相挤掉，下一次操作不清空刚承诺的备份', async () => {
  const { store } = await fixture();
  const cramped = new RecoveryStore(Reflect.get(store, 'base'), async () => ({
    ...DEFAULT_SETTINGS,
    recovery: { ...DEFAULT_SETTINGS.recovery, perRepositoryBytes: 1, globalBytes: 2 },
  }));
  for (const reason of [
    'periodic-dirty-buffer',
    'before-conflict-resolution',
    'merge-interrupted',
    'before-conflict-external',
    'before-writer',
  ]) {
    await cramped.create(
      's',
      'a.md',
      reason === 'periodic-dirty-buffer' ? 'before-conflict-resolution' : reason,
      reason
    );
  }
  const list = await cramped.list('s', 'a.md');
  expect(list).toHaveLength(4);
  for (const reason of [
    'before-conflict-resolution',
    'merge-interrupted',
    'before-conflict-external',
    'before-writer',
  ]) {
    const copy = list.find((row) => row.reason === reason);
    expect(copy, reason).toBeDefined();
    expect((await cramped.restore('s', copy!.id)).content).toBe(reason);
  }
});
