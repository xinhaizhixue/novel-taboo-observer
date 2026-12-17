import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { GitService } from '../electron/main/git.js';
import { exec } from '../electron/main/utils.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function fixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-version-'));
  dirs.push(dir);
  const git = new GitService(dir);
  const run = async (...args: string[]) => (await exec('git', args, dir)).stdout.trim();
  const set = (file: string, value: string) => writeFile(path.join(dir, file), value);
  await git.ensureRepository();
  await run('config', 'user.name', 'Fixture');
  await run('config', 'user.email', 'demo@example.invalid');
  await set('a.md', 'draft');
  await set('b.md', 'staged');
  await run('add', '--', 'b.md');
  return { dir, git, set, run };
}

it('文件仍是新文件但内容不同，拒绝过期预览且不改变暂存区', async () => {
  const { git, set, run } = await fixture();
  const preview = await git.versions('a.md');
  await set('a.md', 'other');
  await expect(git.commit('test', ['a.md'], true, { 'a.md': preview.token! })).rejects.toThrow('重新预览');
  expect(await run('diff', '--cached', '--name-only')).toBe('b.md');
  await expect(run('rev-parse', 'HEAD')).rejects.toThrow();
});

it('预览后基线变化，或提交没有预览过的路径，均拒绝', async () => {
  const { git, run } = await fixture();
  const preview = await git.versions('a.md');
  await run('commit', '-m', 'other');
  await expect(git.commit('test', ['a.md'], true, { 'a.md': preview.token! })).rejects.toThrow('重新预览');
  await expect(git.commit('test', ['a.md'], true, {})).rejects.toThrow('重新预览');
  expect(await run('log', '-1', '--format=%s')).toBe('other');
});

it('特殊字符按文件名精确匹配，新增和删除均保留无关暂存内容', async () => {
  const { dir, git, set, run } = await fixture();
  const name = '第[1]章.md';
  await set(name, '选中');
  await set('第1章.md', '不选');
  const commit = async (name: string) =>
    git.commit('test', [name], true, { [name]: (await git.versions(name)).token! });
  await commit(name);
  expect(await run('show', 'HEAD:' + name)).toBe('选中');
  expect(await run('diff', '--cached', '--name-only')).toBe('b.md');
  await expect(run('show', 'HEAD:第1章.md')).rejects.toThrow();
  await rm(path.join(dir, name));
  await commit(name);
  expect(await run('ls-tree', '--name-only', 'HEAD')).toBe('');
  expect(await run('diff', '--cached', '--name-only')).toBe('b.md');
}, 20000);

it('同一路径另有已暂存版本时保留它，不替换为工作区内容', async () => {
  const { git, set, run } = await fixture();
  await set('b.md', 'other');
  const preview = await git.versions('b.md');
  await expect(git.commit('test', ['b.md'], true, { 'b.md': preview.token! })).rejects.toThrow('暂存');
  expect(await run('show', ':b.md')).toBe('staged');
});

it('旧版本不是 UTF-8 时不能把解码替代符当成原稿接受', async () => {
  const { dir, git, set, run } = await fixture();
  await writeFile(path.join(dir, 'a.md'), Buffer.from([0x80, 0xa8, 0xbd]));
  await run('add', '--', 'a.md');
  await run('commit', '-m', 'legacy');
  await set('a.md', '换过的版本');
  const before = await git.versions('a.md');
  expect(before.binary).toBe(true);
  expect(before.oldContent).toBe('');
  await expect(git.commit('test', ['a.md'], true, { 'a.md': before.token! })).rejects.toThrow('UTF-8');
  expect(await run('log', '-1', '--format=%s')).toBe('legacy');
});

it('超过默认命令缓冲区的历史仍可以读取和精确比较', async () => {
  const { git, set, run } = await fixture();
  const text = '甲'.repeat(7_000_000) + '\r\n末句';
  await set('a.md', text);
  await run('add', '--', 'a.md');
  await run('commit', '-m', 'long');
  await set('a.md', text + '。');
  let snapshot;
  // Keep any truncated raw data out of CI output on failure.
  try {
    snapshot = await git.versions('a.md');
  } catch {
    throw Error('无法完整读取旧稿');
  }
  expect(snapshot.oldContent.length).toBe(text.length);
  expect(snapshot.oldContent.endsWith('\r\n末句')).toBe(true);
  expect(snapshot.newContent.endsWith('\r\n末句。')).toBe(true);
}, 20000);

it('原暂存区被占用时不会再创建一个缺少暂存同步的版本', async () => {
  const { dir, git, set, run } = await fixture();
  await set('.git/index.lock', '已有操作');
  const before = await git.versions('a.md');
  await expect(git.commit('test', ['a.md'], true, { 'a.md': before.token! })).rejects.toThrow('占用');
  await expect(run('rev-parse', 'HEAD')).rejects.toThrow();
  expect(await run('show', ':b.md')).toBe('staged');
  const { readFile } = await import('node:fs/promises');
  expect(await readFile(path.join(dir, '.git', 'index.lock'), 'utf8')).toBe('已有操作');
});
