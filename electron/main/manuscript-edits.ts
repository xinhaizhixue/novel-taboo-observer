import { batchLimit } from '../../src/shared/literal-find.js';
import { chapterLabel, editableFile } from '../../src/shared/work-scope.js';
import {
  excerptPositions,
  replaceProse,
  replacementIssue,
  prosePositions,
  type ReplaceRule,
  type ReplaceRange,
  type ReplacementPreview,
  type ReplacementDecision,
  type ReplacementResult,
  type ReplacementReceipt,
} from '../../src/shared/manuscript-replace.js';
import type { AuthorReplacement, ProjectService } from './project.js';
import type { RecoveryStore, ReplacementScope } from './recovery.js';
import { scopedJournal } from './relocation.js';
import { UnreadableText } from './text-index.js';
import { RetainedChanges } from './write-outcome.js';
import { hashText, now, uid } from './utils.js';

type History = NonNullable<Awaited<ReturnType<RecoveryStore['lastReplacement']>>>;
interface Target {
  path: string;
  chapterKey: string;
  hash: string;
  revision: string;
  positions: number[];
}
interface Plan {
  id: string;
  here: () => void;
  rule: ReplaceRule;
  targets: Target[];
}

function fileChanged(path: string) {
  return new Error(
    '《' + chapterLabel(path) + '》已改、移走或重建。没有覆盖新稿，请重新预览或到版本里核对备份。'
  );
}
function receipt(log: History, manifest: ProjectService['activeManifest']): ReplacementReceipt {
  if (
    !log.rule ||
    replacementIssue(log.rule) ||
    log.files.some(
      ({ path, marker }) =>
        !editableFile(manifest, path) ||
        !path.startsWith('manuscript/') ||
        !Array.isArray(marker.positions) ||
        !marker.positions.length
    )
  )
    throw new Error('上次替换的记录不完整，请到版本里逐章核对。');
  const count = log.files.reduce((sum, item) => sum + item.marker.positions.length, 0);
  if (count > batchLimit) throw new Error('上次替换的数量异常，请到版本里核对。');
  return {
    find: log.rule.find,
    replacement: log.rule.replacement,
    id: log.id,
    createdAt: log.createdAt,
    paths: log.files.map((file) => file.path),
    count,
    unavailable: log.files.some((file) => !file.marker.revision)
      ? '上次替换未能确认全部写入。原稿已备份，请到「版本」逐章核对。'
      : undefined,
  };
}

// A preview belongs to this open work, not to a filename or a portable
// event. Only offsets and versions are retained, never a copy of the book.
export class ManuscriptEdits {
  private plan?: Plan;
  private generation = 0;
  constructor(
    private project: ProjectService,
    private recovery: RecoveryStore,
    private checkIdle: () => void
  ) {}
  clear() {
    this.generation++;
    this.plan = undefined;
  }
  private scope(): ReplacementScope {
    const { projectId: repositoryId, activeWorkId: workId } = this.project.activeManifest;
    return { repositoryId, workId, localCopyId: this.project.localCopyId };
  }
  private session() {
    const project = this.project,
      eventStore = project.eventStore,
      root = project.activeRoot;
    const { workId, localCopyId, repositoryId } = this.scope();
    return () => {
      if (
        !project.isActive ||
        project.eventStore !== eventStore ||
        project.activeRoot !== root ||
        project.localCopyId !== localCopyId ||
        project.activeManifest.projectId !== repositoryId ||
        project.activeManifest.activeWorkId !== workId
      )
        throw new Error('作品或分部已切换。请重新预览。');
    };
  }
  async preview(input: ReplaceRange): Promise<ReplacementPreview> {
    this.clear();
    const problem = replacementIssue(input);
    if (problem) throw new Error(problem);
    this.checkIdle();
    const { find, replacement, from, to } = input,
      rule = { find, replacement };
    const here = this.session(),
      current = this.generation;
    const project = this.project,
      manifest = project.activeManifest;
    const [files, events] = await Promise.all([project.files(), project.eventStore.view()]);
    here();
    const all = files.filter((f) => f.category === 'manuscript' && editableFile(manifest, f.path));
    const first = from === undefined ? 0 : all.findIndex((f) => f.path === from);
    const last = to === undefined ? all.length - 1 : all.findIndex((f) => f.path === to);
    if (!all.length) throw new Error('本部还没有正文章节。');
    if (first < 0 || first > last) throw new Error('请重新选择起止章节。');
    const keys = scopedJournal(events, manifest).chapterKeys;
    const targets: Target[] = [];
    const result: ReplacementPreview = { ...rule, id: uid('preview'), scanned: 0, skipped: [], chapters: [] };
    let remaining = batchLimit;
    for (const file of all.slice(first, last + 1)) {
      here();
      if (current !== this.generation) throw new Error('已有新预览，请核对最新结果。');
      try {
        const { content, hash, revision } = await project.indexedText(file);
        const positions = prosePositions(content, find, remaining);
        result.scanned++;
        if (!positions.length) continue;
        remaining -= positions.length;
        const path = file.path;
        targets.push({ path, chapterKey: keys[path] ?? path, hash, revision, positions });
        result.chapters.push({ path, hits: excerptPositions(content, find, positions) });
      } catch (error) {
        if (!(error instanceof UnreadableText)) throw error;
        result.skipped.push(file.path);
      }
    }
    here();
    this.checkIdle();
    if (current !== this.generation) throw new Error('预览已过期。');
    this.plan = { id: result.id, here, rule, targets };
    return result;
  }
  async last(): Promise<ReplacementReceipt | null> {
    const here = this.session();
    const entry = await this.recovery.lastReplacement(this.scope());
    here();
    if (!entry) return null;
    const previous = receipt(entry, this.project.activeManifest);
    if (!previous.unavailable) {
      const keys = scopedJournal(await this.project.eventStore.view(), this.project.activeManifest).chapterKeys;
      for (const { path, marker } of entry.files) {
        here();
        if (
          (keys[path] ?? path) !== marker.chapterKey ||
          (await this.project.manuscriptRevision(path).catch(() => null)) !== marker.revision
        ) {
          previous.unavailable = fileChanged(path).message;
          break;
        }
      }
    }
    here();
    return previous;
  }
  private select(id: string, chosen: number[]) {
    const plan = this.plan;
    if (!plan || plan.id !== id) throw new Error('预览已过期，请按当前稿重新查找。');
    plan.here();
    let cursor = 0;
    const rows: Target[] = [];
    if (!Array.isArray(chosen) || chosen.length === 0 || chosen.length > batchLimit)
      throw new Error('请选择预览里的文字。');
    const pick = new Set(chosen);
    for (const target of plan.targets) {
      const positions = target.positions.filter(() => pick.delete(cursor++));
      if (positions.length) rows.push({ ...target, positions });
    }
    if (pick.size || rows.reduce((sum, row) => sum + row.positions.length, 0) !== chosen.length)
      throw new Error('勾选的文字不在本轮预览中或有重复。');
    return { rule: plan.rule, rows };
  }
  async execute(input: ReplacementDecision): Promise<ReplacementResult> {
    this.checkIdle();
    if (!input || typeof input.id !== 'string' || (input.action !== 'apply' && input.action !== 'undo'))
      throw new Error('请先预览本次操作。');
    const project = this.project,
      scope = this.scope(),
      here = this.session();
    const check = () => {
      here();
      this.checkIdle();
    };
    const undo = input.action === 'undo';
    let rows: (Target & { read?: () => Promise<string> })[], rule: ReplaceRule;
    if (input.action === 'undo') {
      const log = await this.recovery.lastReplacement(scope);
      check();
      if (!log || input.id !== log.id) throw new Error('上次替换已撤销或有新记录，请重新查看。');
      const info = receipt(log, project.activeManifest);
      if (info.unavailable) throw new Error(info.unavailable);
      rule = { find: info.find, replacement: info.replacement };
      rows = log.files.map(({ path, marker, read }) => ({
        path,
        chapterKey: marker.chapterKey,
        revision: marker.revision!,
        hash: marker.afterHash,
        positions: marker.positions,
        read,
      }));
    } else ({ rule, rows } = this.select(input.id, input.chosen));
    this.clear();
    const edits: AuthorReplacement[] = [];
    let bytes = 0,
      count = 0;
    for (const { path, hash, revision, chapterKey, positions, read } of rows) {
      check();
      if ((await project.manuscriptRevision(path).catch(() => null)) !== revision) throw fileChanged(path);
      const current = await project.readFile(path);
      if (current.hash !== hash) throw fileChanged(path);
      const before = current.content;
      const after = read ? await read() : replaceProse(before, rule, positions);
      if (read && replaceProse(after, rule, positions) !== before)
        throw new Error('备份与当时的替换不一致。没有改动原稿。');
      bytes += Buffer.byteLength(before) + Buffer.byteLength(after);
      if (bytes > 128 * 1024 * 1024) throw new Error('本次涉及的原稿和新稿共超过 128 MB。请缩小章节范围。');
      count += positions.length;
      edits.push({ path, hash, revision, chapterKey, before, after });
    }
    const paths = edits.map((item) => item.path);
    const id = undo ? input.id : uid('replacement');
    let revisions: Map<string, string>,
      staged = false;
    try {
      check();
      revisions = await project.publishReplacements(edits, check, async () => {
        await this.recovery.protectReplacement(
          scope,
          edits,
          undo ? undefined : { id, rule, positions: rows.map((row) => row.positions) }
        );
        staged = true;
      });
    } catch (error) {
      if (staged && !undo && !(error instanceof RetainedChanges))
        await this.recovery.markReplacement(scope, id, 'cancelled').catch(() => {});
      throw error;
    }
    // The disk changes are now verified. An index or journal failure must
    // never be presented as a failed save the user should submit again.
    const warnings: string[] = [];
    let next: ReplacementReceipt | undefined;
    try {
      await this.recovery.markReplacement(scope, id, undo ? 'undone' : revisions);
      if (!undo) next = { ...rule, createdAt: now(), id, count, paths };
    } catch {
      warnings.push('正文已保存。未能更新整批撤销记录，请在「版本」逐章查看替换前的备份。');
    }
    try {
      await project.eventStore.appendBatch(
        edits.map((edit) => ({
          type: 'file.changed',
          source: 'author',
          payload: {
            origin: 'author',
            reason: undo ? 'manuscript-undo' : 'manuscript-replace',
            path: edit.path,
            hash: hashText(edit.after),
            previousHash: edit.hash,
          },
        }))
      );
    } catch {
      warnings.push('正文已保存，但修改记录未能写入。请检查作品目录和可用空间。');
    }
    return { paths, count, undo: next, warning: warnings.join(' ') || undefined };
  }
}
