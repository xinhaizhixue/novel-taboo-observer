import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { GitFileStatus, GitFileVersions, GitStatus } from '../../src/shared/types.js';
import { checkedPath, exec, exists, hashText, safeRelative } from './utils.js';

import { fileCategory } from './text-index.js';
import {
  previewLimit,
  previewSizeError,
  publishCheckpoint,
  readGitBlob,
  unreadableVersion,
  versionEnvironment,
} from './git-checkpoint.js';

export class GitService {
  constructor(private readonly root: string) {}

  private run(args: string[], env = versionEnvironment()) {
    return exec('git', ['-c', 'core.fsmonitor=false', ...args], this.root, 30_000, env);
  }

  async ensureRepository() {
    if (!(await exists(path.join(this.root, '.git')))) await this.run(['init']);
    await this.requireRepository();
  }

  private async requireRepository() {
    if (!(await exists(path.join(this.root, '.git'))))
      throw new Error('作品的本地版本目录不存在，请确认位置后重新打开。');
    const top = (await this.run(['rev-parse', '--show-toplevel'])).stdout.trim();
    if ((await realpath(top)) !== (await realpath(this.root)))
      throw new Error('请选择 Git 仓库根目录，而不是其子目录');
  }

  async hasHistory() {
    await this.requireRepository();
    try {
      await this.run(['rev-parse', '--verify', '--quiet', 'HEAD']);
      return true;
    } catch (error) {
      if ((error as { code?: number }).code === 1) return false;
      throw error;
    }
  }

  async status(): Promise<GitStatus> {
    await this.requireRepository();
    const { stdout } = await this.run([
      '--no-optional-locks',
      'status',
      '--porcelain=v1',
      '-b',
      '-z',
      '--no-renames',
      '--untracked-files=all',
    ]);
    const parts = stdout.split('\0').filter(Boolean);
    const header = parts.shift() ?? '## HEAD';
    const descriptor = header.replace(/^##\s*/, '');
    const branch =
      descriptor.match(/^(?:No commits yet on |Initial commit on )(.+)$/)?.[1] ??
      descriptor.split('...')[0].split(' ')[0] ??
      'HEAD';
    const ahead = Number(descriptor.match(/ahead (\d+)/)?.[1] ?? 0);
    const behind = Number(descriptor.match(/behind (\d+)/)?.[1] ?? 0);
    const files: GitFileStatus[] = [];
    for (let index = 0; index < parts.length; index += 1) {
      const record = parts[index];
      const code = record.slice(0, 2);
      const file = record.slice(3);
      files.push({
        path: file,
        index: code[0],
        workingTree: code[1],
        category: fileCategory(file),
        origin: 'unknown',
      });
    }
    return { branch, ahead, behind, files, clean: files.length === 0 };
  }

  async info() {
    const status = await this.status();
    const remote =
      (
        await this.run(['remote', 'get-url', 'origin']).catch(() => ({ stdout: '', stderr: '' }))
      ).stdout.trim() || undefined;
    const head =
      (
        await this.run(['rev-parse', '--short', 'HEAD']).catch(() => ({ stdout: '', stderr: '' }))
      ).stdout.trim() || undefined;
    return {
      root: this.root,
      branch: status.branch,
      remote: remote?.replace(/(https?:\/\/)[^/@\s]+@/gi, '$1').split(/[?#]/)[0],
      head,
      clean: status.clean,
      changedFiles: status.files.length,
    };
  }

  private async head() {
    const ref = (await this.run(['symbolic-ref', '-q', 'HEAD']).catch(() => ({ stdout: '' }))).stdout.trim();
    const hash = (
      await this.run(['rev-parse', '--verify', '-q', 'HEAD']).catch(() => ({ stdout: '' }))
    ).stdout.trim();
    return { hash, ref };
  }

  async versions(requestedPath: string): Promise<GitFileVersions> {
    const relative = safeRelative(this.root, requestedPath);
    if (!relative || relative !== requestedPath) throw new Error('请选择作品中的单个文件。');
    const target = await checkedPath(this.root, relative);
    const { hash, ref } = await this.head();
    const index = (await this.run(['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', relative])).stdout;
    const info = await stat(target).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (info && !info.isFile()) throw new Error('不能将目录作为一份文件提交。');
    if (info && info.size > previewLimit) throw previewSizeError();
    const currentBuffer = info ? await readFile(target) : undefined;
    const tree = hash
      ? (await this.run(['--literal-pathspecs', 'ls-tree', '-z', hash, '--', relative])).stdout
      : '';
    const oldExists = !!tree;
    const blob = tree.match(/^\d+ blob ([a-f\d]+)\t/);
    if (oldExists && !blob) throw new Error('此项不是普通稿件，请在版本工具中核对。');
    const oldBuffer = blob ? await readGitBlob(this.root, blob[1]) : undefined;
    const binary = unreadableVersion(currentBuffer) || unreadableVersion(oldBuffer);
    const newContent = binary ? '' : currentBuffer?.toString('utf8') ?? '';
    const oldContent = binary ? '' : oldBuffer?.toString('utf8') ?? '';
    const token = hashText(
      JSON.stringify([
        this.root,
        ref,
        hash,
        relative,
        index,
        info?.mode,
        currentBuffer ? hashText(currentBuffer) : 'missing',
      ])
    );
    return { path: relative, oldContent, newContent, oldExists, newExists: !!info, binary, token };
  }

  private committing = false;

  async commit(
    message: string,
    paths: string[],
    explicitAuthorization: true,
    previews?: Record<string, string>
  ) {
    if (explicitAuthorization !== true) throw new Error('Git 提交需要作者明确授权');
    if (!message.trim()) throw new Error('请为这个版本写一句说明。');
    const selected = [...new Set(paths.filter(Boolean))];
    if (!selected.length) throw new Error('请明确选择本次提交包含的文件');
    if (this.committing) throw new Error('正在保存上一个版本，请稍后再试。');
    this.committing = true;
    try {
      return await this.commitSelected(message.trim(), selected, previews);
    } finally {
      this.committing = false;
    }
  }

  private async commitSelected(message: string, selected: string[], previews?: Record<string, string>) {
    const stale = new Error('文件内容、暂存区或版本基线已变化，请重新预览并确认。');
    const before = await this.head();
    const status = await this.status();
    const files = new Map(status.files.map((file) => [file.path, file]));
    const readIndex = async () =>
      (await this.run(['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...selected])).stdout;
    const initialIndex = await readIndex();
    const snapshots: GitFileVersions[] = [];
    for (const name of selected) {
      const file = files.get(name);
      if (!file || !name || !safeRelative(this.root, name) || name !== safeRelative(this.root, name))
        throw stale;
      if (![' ', '?'].includes(file.index) && file.workingTree !== ' ')
        throw new Error('“' + name + '”另有暂存版本，请先处理已暂存的修改。');
      const version = await this.versions(name);
      if (previews && (!Object.hasOwn(previews, name) || version.token !== previews[name])) throw stale;
      if (version.binary) throw new Error('“' + name + '”无法预览，未提交二进制或非 UTF-8 文件。');
      snapshots.push(version);
    }
    // Build a dedicated index from the previewed HEAD. A later edit to the
    // working tree must not be picked up by "commit -- <paths>".
    const temp = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-checkpoint-'));
    const env = versionEnvironment(path.join(temp, 'index'));
    const stage = (args: string[]) => this.run(args, env);
    try {
      await stage(['read-tree', before.hash || '--empty']);
      await stage(['add', '-A', '--', ...selected]);
      const staged = (await stage(['diff', '--cached', '--no-renames', '--name-only', '-z'])).stdout
        .split('\0')
        .filter(Boolean);
      if (staged.length !== selected.length || staged.some((name) => !selected.includes(name))) throw stale;
      for (const version of snapshots) {
        if (
          version.newExists &&
          !(await readGitBlob(this.root, ':' + version.path, env)).equals(Buffer.from(version.newContent))
        )
          throw stale;
        if ((await this.versions(version.path)).token !== version.token) throw stale;
      }
      const tree = (await stage(['write-tree'])).stdout.trim();
      const { hash, warning } = await publishCheckpoint(this.root, temp, selected, tree, async () => {
        if (
          (await readIndex()) !== initialIndex ||
          JSON.stringify(await this.head()) !== JSON.stringify(before)
        )
          throw stale;
        await stage(['commit', '-m', message]);
        return (await this.run(['rev-parse', 'HEAD'])).stdout.trim();
      });
      return { hash, summary: hash.slice(0, 8) + ' ' + message, warning };
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
}
