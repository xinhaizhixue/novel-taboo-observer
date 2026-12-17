import path from 'node:path';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { StoredInput, UnsentRecord, ViewScope, WorkbenchApi } from '../../src/shared/types.js';
import { ASSISTANTS, WRITING_ACTIONS } from '../../src/shared/creative-actions.js';
import { isReadingDepth, readsManuscript } from '../../src/shared/reading-ref.js';
import { editableText } from '../../src/shared/text-position.js';
import { validRelativeFile } from '../../src/shared/work-scope.js';
import { atomicWrite, hashText, SerialQueue } from './utils.js';

const invalid = () => new Error('未发送文字的本机副本不可用，原文件已保留。');
function namespace(scope: ViewScope) {
  if (!scope.localCopyId || !scope.projectId) throw new Error('请先确认作品和本地副本。');
  return hashText(JSON.stringify([scope.projectId, scope.localCopyId, scope.workId]));
}
function cleanRows(rows: StoredInput[]) {
  if (!Array.isArray(rows) || rows.length > 24) throw invalid();
  return rows.map((item): StoredInput => {
    if (
      !item ||
      !editableText(item.text) ||
      !item.text.trim() ||
      !['intent', 'note'].includes(item.kind) ||
      typeof item.role !== 'string' ||
      !Object.hasOwn(ASSISTANTS, item.role) ||
      (item.mode !== undefined && (typeof item.mode !== 'string' || !Object.hasOwn(WRITING_ACTIONS, item.mode)))
    )
      throw invalid();
    if (item.text.length > 200000) throw new Error('单份未发送文字超过 20 万字符，未截断或覆盖。请先另存。');
    const { target, role, kind, mode, text } = item;
    if (
      target !== undefined &&
      (typeof target !== 'string' ||
        target.length > 4096 ||
        (!(/^(manuscript|planning|canon|decisions|research)\//.test(target) && validRelativeFile(target)) &&
          !/^replacement:[0-9a-f]{64}$/.test(target)))
    )
      throw invalid();
    // Never serialize a task, passage, context item, lookup option or permission.
    const { singleChapterDepth } = item;
    if (singleChapterDepth !== undefined) {
      if (!isReadingDepth(singleChapterDepth) || !target || !readsManuscript(role) || kind !== 'intent')
        throw invalid();
      return { target, role, mode, kind, text, singleChapterDepth };
    }
    return { target, role, mode, kind, text };
  });
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
/** Opt-in, device-local per work. An empty record means the author enabled retention.
 * A missing record means no permission to write on ordinary keystrokes. */
export class UnsentArchive {
  private readonly directory: string;
  private readonly queue = new SerialQueue();
  constructor(appData: string) {
    this.directory = path.join(appData, 'unsent');
  }
  private async checkFolder(create = false) {
    if (create) await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(this.directory)).isDirectory()) throw invalid();
  }
  private file(key: string) {
    return path.join(this.directory, key + '.json');
  }
  private async read(key: string): Promise<UnsentRecord> {
    try {
      await this.checkFolder();
      const file = this.file(key);
      const info = await lstat(file);
      if (!info.isFile() || info.nlink !== 1 || info.size > 32000000) throw invalid();
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const actual = await handle.stat();
        if (
          !actual.isFile() ||
          actual.ino !== info.ino ||
          actual.dev !== info.dev ||
          actual.nlink !== 1 ||
          actual.size > 32000000
        )
          throw invalid();
        const value = JSON.parse(await handle.readFile('utf8'));
        const { revision, rows, checksum } = value;
        if (
          value.version !== 1 ||
          !revision ||
          typeof revision !== 'string' ||
          checksum !== hashText(JSON.stringify([key, revision, rows]))
        )
          throw invalid();
        return { revision, rows: cleanRows(rows) };
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (missing(error)) return { revision: null, rows: [] };
      throw invalid();
    }
  }
  open(scope: ViewScope) {
    return this.queue.run(() => this.read(namespace(scope)));
  }
  save(scope: ViewScope, input: Parameters<WorkbenchApi['saveUnsent']>[0]) {
    return this.queue.run(async () => {
      const key = namespace(scope);
      const check = async () => {
        if ((await this.read(key)).revision !== input.revision)
          throw new Error('本机暂存已变化，请重新打开作品。');
      };
      await check();
      const file = this.file(key);
      if (input.rows === null) {
        if (input.revision) await unlink(file);
        return null;
      }
      const rows = cleanRows(input.rows);
      const revision = randomUUID();
      const checksum = hashText(JSON.stringify([key, revision, rows]));
      await this.checkFolder(true);
      await atomicWrite(file, JSON.stringify({ version: 1, revision, rows, checksum }), {
        exclusive: !input.revision,
        beforePublish: check,
      });
      return revision;
    });
  }
}
