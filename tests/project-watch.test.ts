import { mkdir, mkdtemp, rm, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FSWatcher } from 'chokidar';
import { WATCHED_PROJECT_ROOTS, watchProjectFiles } from '../electron/main/watch.js';
import { atomicWrite } from '../electron/main/utils.js';

const roots: string[] = [];
const watchers: FSWatcher[] = [];
afterEach(async () => {
  await Promise.all(watchers.splice(0).map((watcher) => watcher.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function waitUntil(check: () => boolean, timeout = 10_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('等待项目文件监听事件超时');
}

describe('作品仓库外部文件监听', () => {
  it('在 Chokidar v4 中监听真实目录，而不是已移除支持的 glob 模式', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-watch-'));
    roots.push(root);
    await Promise.all(
      WATCHED_PROJECT_ROOTS.map((folder) => mkdir(path.join(root, folder), { recursive: true }))
    );
    const volume = path.join(root, 'manuscript', '第一卷');
    await mkdir(volume, { recursive: true });
    const chapter = path.join(volume, '第001章.md');
    await atomicWrite(chapter, '# 第一章\n\n监听前基线。\n');
    const fileChanges: Array<{ path: string; content: string }> = [];
    let projectChanges = 0;
    const watcher = await watchProjectFiles(root, {
      onFile: (change) => fileChanges.push({ path: change.path, content: change.content }),
      onProject: () => {
        projectChanges += 1;
      },
    });
    watchers.push(watcher);

    await atomicWrite(chapter, '# 第一章\n\n第一次外部写入。\n');
    await waitUntil(() =>
      fileChanges.some(
        (change) => change.path === 'manuscript/第一卷/第001章.md' && change.content.includes('第一次外部写入')
      )
    );

    await atomicWrite(chapter, '# 第一章\n\nAgent 第二次写入。\n');
    await waitUntil(() => fileChanges.some((change) => change.content.includes('Agent 第二次写入')));

    await atomicWrite(path.join(volume, '第002章.md'), '# 第二章\n\n新增章节。\n');
    await waitUntil(() =>
      fileChanges.some(
        (change) => change.path === 'manuscript/第一卷/第002章.md' && change.content.includes('新增章节')
      )
    );

    const beforeEvents = projectChanges;
    await atomicWrite(
      path.join(root, '.novel', 'events', '2026-08', 'session.jsonl'),
      '{"type":"task.upsert"}\n'
    );
    await waitUntil(() => projectChanges > beforeEvents);
    expect(fileChanges.some((change) => change.path === 'manuscript/第一卷/第001章.md')).toBe(true);
  }, 30_000);
});

it('监听按当前部检查，可见部更换后另一部不会把内容送给编辑器', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-watch-'));
  roots.push(root);
  await Promise.all(WATCHED_PROJECT_ROOTS.map((folder) => mkdir(path.join(root, folder), { recursive: true })));
  const file = 'manuscript/甲.md';
  const seen: string[] = [];
  let pass = false,
    count = 0;
  const watcher = await watchProjectFiles(root, {
    canRead: () => pass,
    onFile: (change) => seen.push(change.content),
    onProject: () => {
      count++;
    },
  });
  watchers.push(watcher);
  await atomicWrite(path.join(root, file), '另一部');
  await waitUntil(() => count > 0);
  expect(seen).toEqual([]);
  pass = true;
  await atomicWrite(path.join(root, file), '当前内容');
  await waitUntil(() => seen.includes('当前内容'));
  expect([...new Set(seen)]).toEqual(['当前内容']);
}, 25_000);

it('编辑器原子替换文件后迟到的删除通知会核对磁盘，真正删除才报告缺失', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-replaced-'));
  roots.push(root);
  await Promise.all(WATCHED_PROJECT_ROOTS.map((folder) => mkdir(path.join(root, folder), { recursive: true })));
  const file = 'manuscript/甲.md';
  await atomicWrite(path.join(root, file), '新版本');
  const seen: string[] = [];
  const watcher = await watchProjectFiles(root, {
    onFile: (change) => seen.push(change.hash === 'missing' ? 'missing' : change.content),
    onProject: () => {},
  });
  watchers.push(watcher);
  watcher.emit('unlink', file);
  await waitUntil(() => seen.length > 0);
  expect(seen).toEqual(['新版本']);
  await unlink(path.join(root, file));
  await waitUntil(() => seen.includes('missing'));
  expect(seen.at(-1)).toBe('missing');
}, 25_000);

it('目录核对尚未结束又来新版本，旧的投递不会抢在新内容之后覆盖界面', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-overlap-'));
  roots.push(root);
  await Promise.all(WATCHED_PROJECT_ROOTS.map((folder) => mkdir(path.join(root, folder), { recursive: true })));
  const file = 'manuscript/乙.md';
  await atomicWrite(path.join(root, file), '当前稿');
  const seen: number[] = [];
  let entered = 0,
    finished = 0;
  let unblock!: () => void;
  const gate = new Promise<void>((r) => (unblock = r));
  const watcher = await watchProjectFiles(root, {
    onFile: async (_, isCurrent) => {
      const index = ++entered;
      if (index === 1) await gate;
      if (isCurrent()) seen.push(index);
      finished++;
    },
    onProject: () => {},
  });
  watchers.push(watcher);
  watcher.emit('change', file);
  await waitUntil(() => entered === 1);
  watcher.emit('change', file);
  await waitUntil(() => finished === 1);
  unblock();
  await waitUntil(() => finished === 2);
  expect(seen).toEqual([2]);
}, 30_000);

it('启动期间原子新增文件的通知完全丢失时只提醒刷新目录，不投递另一部的正文', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-watch-gap-'));
  roots.push(root);
  await Promise.all(WATCHED_PROJECT_ROOTS.map((folder) => mkdir(path.join(root, folder), { recursive: true })));
  let refresh = 0;
  const seen: string[] = [];
  const watcher = await watchProjectFiles(root, {
    canRead: () => false,
    onFile: (row) => seen.push(row.content),
    onProject: () => refresh++,
  });
  watchers.push(watcher);
  for (const event of ['add', 'change', 'unlink'] as const) watcher.removeAllListeners(event);
  await atomicWrite(path.join(root, 'manuscript', '甲.md'), '测试标识');
  await waitUntil(() => refresh > 0, 4000);
  expect(seen).toHaveLength(0);
}, 8000);
it('关闭已更换的项目后，即便检测到目录变化也不再发出旧项目的通知', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-watch-closed-'));
  roots.push(root);
  await Promise.all(WATCHED_PROJECT_ROOTS.map((folder) => mkdir(path.join(root, folder), { recursive: true })));
  const seen: string[] = [];
  const watcher = await watchProjectFiles(root, {
    onFile: (row) => seen.push(row.content),
    onProject: () => seen.push('refresh'),
  });
  await watcher.close();
  await atomicWrite(path.join(root, 'manuscript', '甲.md'), '测试标识');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(seen).toHaveLength(0);
});
