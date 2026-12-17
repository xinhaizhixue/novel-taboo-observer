import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { UnsentArchive } from '../electron/main/unsent-archive';
import type { ViewScope } from '../src/shared/types';

const scope: ViewScope = { projectRoot: '/folder', projectId: 'test', localCopyId: 'copy-a', workId: 'first' };
const entry = {
  kind: 'intent',
  text: '  作者手写\n不要切掉换行。  ',
  role: 'writer',
  mode: 'continue',
  target: 'manuscript/章一.md',
} as const;
const roots: string[] = [];
async function local() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'xz-unsent-'));
  roots.push(root);
  const area = path.join(root, 'unsent');
  return { archive: new UnsentArchive(root), root, area };
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it('初始不落盘。开启后只留本部、本地副本的文字，关闭可彻底清除', async () => {
  const { archive, area, root } = await local();
  expect(await archive.open(scope)).toEqual({ revision: null, rows: [] });
  expect(await readdir(root)).toEqual([]);
  const typed = {
    ...entry,
    permissions: ['a'],
    writePaths: ['a'],
    readPaths: ['b'],
    noteId: 'private',
    token: 9,
    context: 'keep out',
  };
  const version = await archive.save(scope, { revision: null, rows: [typed] });
  expect(version).toBeTruthy();
  const p = path.join(area, (await readdir(area))[0]);
  expect((await stat(p)).mode & 0o777).toEqual(0o600);
  expect(await readFile(p, 'utf8')).not.toMatch(
    /private|keep out|\/folder|writePaths|readPaths|permissions|token/
  );
  const next = new UnsentArchive(root);
  expect(await next.open({ ...scope, projectRoot: '/renamed' })).toEqual({ revision: version, rows: [entry] });
  for (const patch of [
    { workId: 'second' },
    { workId: undefined },
    { projectId: 'other' },
    { localCopyId: 'other' },
  ]) {
    expect(await next.open({ ...scope, ...patch })).toEqual({ revision: null, rows: [] });
  }
  await expect(next.open({ ...scope, localCopyId: undefined })).rejects.toThrow();
  const empty = await next.save(scope, { revision: version, rows: [] });
  expect(await readFile(p, 'utf8')).not.toContain('作者手写');
  expect(await next.save(scope, { revision: empty, rows: null })).toBeNull();
  expect(await readdir(area)).toEqual([]);
});
it('拒绝过期同步、超出上限、无效任务或未知路径，完整保留最后一次有效文字', async () => {
  const { archive } = await local();
  const revision = await archive.save(scope, { revision: null, rows: [entry] });
  await expect(archive.save(scope, { revision: null, rows: null })).rejects.toThrow(/变/);
  for (const rows of [
    Array(25).fill(entry),
    [{ ...entry, target: '../x.md' }],
    [{ ...entry, text: '文'.repeat(200001) }],
    [{ ...entry, role: 'constructor' }],
    [{ ...entry, mode: '__proto__' }],
    [{ ...entry, kind: 'credential' }],
    [{ ...entry, text: ' \n' }],
  ]) {
    await expect(archive.save(scope, { revision, rows })).rejects.toThrow();
  }
  const race = await Promise.allSettled([
    archive.save(scope, { revision, rows: [entry] }),
    archive.save(scope, { revision, rows: [] }),
  ]);
  expect(race.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
  expect((await archive.open(scope)).rows).toEqual([entry]);
});
it('损坏、错放或被链接的本机副本不加载也不覆盖', async () => {
  const { root, archive, area } = await local();
  const revision = await archive.save(scope, { revision: null, rows: [entry] });
  const p = path.join(area, (await readdir(area))[0]);
  const data = await readFile(p, 'utf8');
  await archive.save({ ...scope, workId: 'two' }, { revision: null, rows: [] });
  const other = path.join(area, (await readdir(area)).find((x) => path.join(area, x) !== p)!);
  await writeFile(p, await readFile(other));
  await expect(archive.open(scope)).rejects.toThrow();
  await writeFile(p, '{');
  await expect(archive.save(scope, { revision, rows: [] })).rejects.toThrow();
  expect(await readFile(p, 'utf8')).toBe('{');
  await rm(p);
  const outside = path.join(root, 'outside.json');
  await writeFile(outside, data);
  await symlink(outside, p);
  await expect(archive.open(scope)).rejects.toThrow();
  await expect(archive.save(scope, { revision, rows: [] })).rejects.toThrow();
  expect(await readFile(outside, 'utf8')).toBe(data);
});

it('保留单章限制和阅读深度，绝不恢复外部上下文或追问链', async () => {
  const { archive } = await local();
  const item = {
    kind: 'intent',
    role: 'editor',
    text: '他为什么换座？',
    target: entry.target,
    singleChapterDepth: 'low',
  } as const;
  const request = {
    ...item,
    chapterReplyId: 'previous',
    parentRunId: 'previous',
    readPaths: ['other'],
    writePaths: ['other'],
  };
  const revision = await archive.save(scope, { revision: null, rows: [request] });
  expect((await archive.open(scope)).rows).toEqual([item]);
  for (const bad of [
    { singleChapterDepth: 'all' },
    { role: 'writer' },
    { kind: 'note' },
    { target: undefined },
  ]) {
    await expect(archive.save(scope, { revision, rows: [{ ...item, ...bad } as never] })).rejects.toThrow(
      /未发送/
    );
  }
  expect((await archive.open(scope)).rows).toEqual([item]);
});
