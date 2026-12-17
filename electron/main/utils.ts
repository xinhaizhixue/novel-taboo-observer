import { claimFile } from './claim-file.js';
import {checkNestedDirectory} from './text-tree.js';
import { createHash, randomUUID } from 'node:crypto';
import { access, lstat, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const now = () => new Date().toISOString();
export const uid = (prefix: string) => `${prefix}-${randomUUID()}`;
export const hashText = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const exists = async (target: string) => access(target).then(() => true, () => false);

export async function ensureDir(target: string) {
  await mkdir(target, { recursive: true });
  return target;
}

/** Keep a read/modify/write transaction together, including async I/O. Rejection never poisons later work. */
export class SerialQueue {
  private tail = Promise.resolve();
  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.then(() => {}, () => {});
    return result;
  }
}

export async function atomicWrite(target: string, content: string | Buffer, options: {
  exclusive?: boolean;
  beforePublish?: (temporary:string) => Promise<void>;
} = {}) {
  await ensureDir(path.dirname(target));
  const temporary = path.join(path.dirname(target), `.${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally { await handle.close(); }
    await options.beforePublish?.(temporary);
    if (options.exclusive) await claimFile(temporary, target);
    else await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export function assertStorageId(value: string) {
  if (typeof value !== 'string' || !value.trim() || /[/\\:\0]/.test(value) || /^\.{1,2}$/.test(value)) throw new Error('作品清单中的编号无效，请检查项目或分部编号。');
}

export async function checkedPath(root: string, requested: string) {
  const relative = safeRelative(root, requested);
  if (!relative || relative.split('/').some((part) => part.toLowerCase() === '.git')) throw new Error('此位置不是可访问的作品文件。');
  let segment = root;
  for (const part of relative.split('/')) {
    segment = path.join(segment, part);
    try {
      const info = await lstat(segment);
      if (info.isSymbolicLink()) throw new Error(`路径“${relative}”包含符号链接，请先把文件复制到作品内。`);
      if (info.isDirectory())await checkNestedDirectory(segment);
      if (!info.isDirectory() && !info.isFile()) throw new Error('只能访问普通作品文件。');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }
  return path.join(root, relative);
}

export async function readJson<T>(target: string, fallback?: T): Promise<T> {
  try {
    return JSON.parse(await readFile(target, 'utf8')) as T;
  } catch (error) {
    if (fallback !== undefined && (error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw error;
  }
}

export async function writeJson(target: string, value: unknown) {
  await atomicWrite(target, `${JSON.stringify(value, null, 2)}\n`);
}

export function safeRelative(root: string, requested: string) {
  const resolved = path.resolve(root, requested);
  const relative = path.relative(root, resolved);
  if (!relative || relative === '.') return '';
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('路径超出当前作品仓库');
  return relative.split(path.sep).join('/');
}

export async function fileInfo(target: string) {
  const info = await stat(target);
  const buffer = await readFile(target);
  if (!Buffer.from(buffer.toString('utf8')).equals(buffer) || buffer.includes(0)) throw new Error('文件不是可编辑的 UTF-8 文本，请先转换编码并保留原文件。');
  const content = buffer.toString('utf8');
  return { content, hash: hashText(buffer), modifiedAt: info.mtime.toISOString(), size: info.size };
}

export function exec(command: string, args: string[], cwd?: string, timeout = 30_000, env?: NodeJS.ProcessEnv) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    execFile(command, args, { cwd, timeout, env, maxBuffer: 20 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const wrapped = new Error(String(stderr || stdout || error.message).trim());
        Object.assign(wrapped, { cause: error, code: (error as NodeJS.ErrnoException).code, stdout: String(stdout), stderr: String(stderr) });
        reject(wrapped);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

export function mergeDeep<T extends Record<string, unknown>>(base: T, patch: Partial<T>): T {
  const result = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && result[key] && typeof result[key] === 'object') {
      result[key] = mergeDeep(result[key] as Record<string, unknown>, value as Record<string, unknown>);
    } else if (value !== undefined) result[key] = value;
  }
  return result as T;
}
