import { execFile } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import { lstat, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { exec, exists } from './utils.js';

// A workbench launched from a repository must never inherit its Git targets.
export function versionEnvironment(index?: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of [
    'GIT_INDEX_FILE',
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_PREFIX',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_NAMESPACE',
    'GIT_QUARANTINE_PATH',
    'GIT_LITERAL_PATHSPECS',
    'GIT_GLOB_PATHSPECS',
    'GIT_NOGLOB_PATHSPECS',
    'GIT_ICASE_PATHSPECS',
  ])
    delete env[key];
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  if (index) {
    env.GIT_INDEX_FILE = index;
    env.GIT_LITERAL_PATHSPECS = '1';
  }
  return env;
}
export const previewLimit = 128 * 1024 * 1024;
export const previewSizeError = () =>
  new Error('这份文件超过 128 MB，暂时无法对照。请在外部核对原稿，未改动文件。');

export function readGitBlob(root: string, object: string, env = versionEnvironment()) {
  return new Promise<Buffer>((resolve, reject) => {
    execFile(
      'git',
      ['cat-file', 'blob', object],
      { cwd: root, encoding: 'buffer', env, timeout: 30000, maxBuffer: previewLimit },
      (err, stdout) => {
        if (!err) return resolve(stdout);
        // Never put the raw blob, a partial string, or the commit message into an error.
        reject(
          err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
            ? previewSizeError()
            : new Error('旧稿没有读完，无法核对这份改动。请重新预览。')
        );
      }
    );
  });
}
export function unreadableVersion(data?: Buffer) {
  return !!data && (data.includes(0) || !isUtf8(data));
}

const occupied = () => new Error('暂存区正被其他操作占用。请等它结束后重新预览，未创建版本。');
const noIndex = (error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error;
  return undefined;
};

/** Prepare the reconciled user index BEFORE moving HEAD. Respect Git's standard
 * index.lock, preserving unrelated staged bytes and never removing someone else's lock. */
export async function publishCheckpoint(
  root: string,
  temp: string,
  selected: string[],
  tree: string,
  commit: () => Promise<string>
) {
  const env = versionEnvironment();
  const dir = (await exec('git', ['rev-parse', '--absolute-git-dir'], root, 30000, env)).stdout.trimEnd();
  const name = path.join(dir, 'index');
  const lock = name + '.lock';
  const pending = path.join(temp, 'reconciled');
  const source = await lstat(name).catch(noIndex);
  if (source && !source.isFile()) throw new Error('当前暂存区的位置异常，未改动任何文件。');
  const holder = await open(lock, 'wx', source ? source.mode & 0o777 : 0o600).catch((error) => {
    if (error.code === 'EEXIST') throw occupied();
    throw error;
  });
  let published = false;
  try {
    const identity = await holder.stat();
    const owned = async () => {
      const current = await lstat(lock).catch(noIndex);
      return current?.ino === identity.ino && current.dev === identity.dev;
    };
    try {
      if (
        await Promise.all(
          ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'].map(
            (item) => exists(path.join(dir, item))
          )
        ).then((rows) => rows.some(Boolean))
      )
        throw new Error('版本库还有未处理完的合并或历史调整，请先在原工具中操作完毕。');
      const initial = await readFile(name).catch(noIndex);
      if (initial) {
        const dest = await open(pending, 'wx', 0o600);
        try {
          await dest.writeFile(initial);
        } finally {
          await dest.close();
        }
      }
      const tempEnv = versionEnvironment(pending);
      await exec('git', ['reset', '-q', tree, '--', ...selected], root, 30000, tempEnv);
      await holder.writeFile(await readFile(pending));
      await holder.sync();
      const intact = async () => {
        const current = await readFile(name).catch(noIndex);
        return (initial ? !!current && initial.equals(current) : !current) && (await owned());
      };
      if (!(await intact())) throw occupied();
      const hash = await commit();
      try {
        if (!(await intact())) throw occupied();
        await rename(lock, name);
        published = true;
        return { hash, warning: '' };
      } catch {
        return { hash, warning: '已在本机创建版本，但暂存区有其他变动。请在版本工具中核对，勿重复提交。' };
      }
    } finally {
      if (!published && (await owned())) await rm(lock, { force: true });
    }
  } finally {
    await holder.close();
  }
}
