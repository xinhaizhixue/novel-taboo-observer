import { trashSummary } from '../../src/shared/trash-summary.js';
import { referenceIndex, taskReferences, runReferences } from './trash-references.js';
import { belongsToWork } from '../../src/shared/work-scope.js';
import { inspectPayload, movePayload, type PayloadScope } from './trash-payload.js';
import { EventChanges } from './events.js';
import path from 'node:path';
import type {
  ManagedContentCategory,
  ProjectFile,
  ProjectState,
  TrashEntry,
  TrashSummary,
  TrashImpact,
  TrashKind,
} from '../../src/shared/types.js';
import { ProjectService } from './project.js';
import {
  assertStorageId,
  checkedPath,
  SerialQueue,
  hashText,
  exists,
  now,
  readJson,
  safeRelative,
  uid,
  writeJson,
} from './utils.js';

const MANAGED_CATEGORIES = new Set<ManagedContentCategory>([
  'manuscript',
  'canon',
  'planning',
  'research',
  'decision',
]);
const ROOT_BY_CATEGORY: Record<Exclude<ManagedContentCategory, 'manuscript'>, string> = {
  canon: 'canon',
  planning: 'planning',
  research: 'research',
  decision: 'decisions',
};
const FOUNDATIONAL_FILES = new Set([
  'planning/滚动规划.md',
  'canon/故事正典.md',
  'canon/作品风格.md',
  'research/README.md',
  'decisions/README.md',
]);

type ResolvedTarget = {
  relative: string;
  files: ProjectFile[];
  category: ManagedContentCategory;
  title: string;
  workId?: string;
};

function managedCategory(file: ProjectFile): file is ProjectFile & { category: ManagedContentCategory } {
  return MANAGED_CATEGORIES.has(file.category as ManagedContentCategory);
}

function categoryFromPath(relative: string): ManagedContentCategory | undefined {
  if (relative === 'manuscript' || relative.startsWith('manuscript/')) return 'manuscript';
  if (relative === 'canon' || relative.startsWith('canon/')) return 'canon';
  if (relative === 'planning' || relative.startsWith('planning/')) return 'planning';
  if (relative === 'research' || relative.startsWith('research/')) return 'research';
  if (relative === 'decisions' || relative.startsWith('decisions/')) return 'decision';
  return undefined;
}

function isSingleFile(kind: TrashKind) {
  return kind === 'file' || kind === 'chapter';
}
function isDirectory(kind: TrashKind) {
  return kind === 'directory' || kind === 'volume';
}

function resolveTarget(state: ProjectState, kind: TrashKind, requested: string): ResolvedTarget {
  const relative = safeRelative(state.root, requested);
  if (!relative) throw new Error('不能把整个仓库作为普通内容移入工作台回收站');

  if (kind === 'work') {
    if (state.manifest.kind !== 'series') throw new Error('只有系列仓库可以单独移除其中一部作品');
    if (state.manifest.works.length <= 1)
      throw new Error('系列仓库至少保留一部作品；如需全部删除，请从作品中心处理整个仓库');
    const work = state.manifest.works.find((item) => item.manuscriptRoot.replace(/\/$/, '') === relative);
    if (!work) throw new Error('目标不是当前系列中的完整作品');
    const files = state.files.filter(
      (file) =>
        file.category === 'manuscript' && (file.path === relative || file.path.startsWith(`${relative}/`))
    );
    if (!files.length) throw new Error('系列作品正文目录为空或不存在');
    return { relative, files, category: 'manuscript', title: work.title, workId: work.id };
  }

  if (!belongsToWork(state.manifest, relative)) throw new Error('请先切换到文件所属作品。');
  if (isSingleFile(kind)) {
    const file = state.files.find((item) => item.path === relative);
    if (!file || !managedCategory(file))
      throw new Error('只能删除工作台管理的正文、大纲、研究、人物与世界或决定文件');
    return {
      relative,
      files: [file],
      category: file.category,
      title: path.basename(relative, path.extname(relative)),
    };
  }

  if (!isDirectory(kind)) throw new Error('不支持的回收站对象类型');
  const files = state.files.filter((file) => managedCategory(file) && file.path.startsWith(`${relative}/`));
  if (!files.length) throw new Error('目录不存在，或其中没有工作台支持的 Markdown/TXT 内容');
  const categories = [...new Set(files.map((file) => file.category as ManagedContentCategory))];
  if (categories.length !== 1) throw new Error('目录跨越多个内容区域，不能作为一个普通目录删除');
  const category = categories[0];
  const protectedRoots = new Set(
    category === 'manuscript'
      ? state.manifest.works.map((work) => work.manuscriptRoot.replace(/\/$/, ''))
      : [ROOT_BY_CATEGORY[category as Exclude<ManagedContentCategory, 'manuscript'>]]
  );
  if (
    protectedRoots.has(relative) ||
    [...protectedRoots].some((directory) => directory.startsWith(relative + '/'))
  )
    throw new Error(
      category === 'manuscript'
        ? '作品正文根目录不能作为普通目录删除；系列作品请使用“删除整部作品”，全部内容请从作品中心处理仓库'
        : '内容区域根目录不能删除；可以删除其中的文件或子目录'
    );
  return { relative, files, category, title: path.basename(relative) };
}

interface LocalTrashEntry extends TrashEntry {
  localCopyId?: string;
  digest?: string;
}

function scopeFor(entry: TrashEntry): PayloadScope {
  return { originalPath: entry.originalPath, directory: !isSingleFile(entry.kind), files: entry.filePaths };
}

function portable(entry: LocalTrashEntry) {
  const { trashPath, localCopyId, digest, ...contents } = entry;
  return contents;
}

export class ProjectTrashStore {
  private readonly operations = new SerialQueue();
  constructor(private readonly appData: string, private readonly project: ProjectService) {}

  private directory() {
    return path.join(this.appData, 'project-trash', this.project.activeManifest.projectId);
  }
  private indexPath() {
    return path.join(this.directory(), 'index.json');
  }
  private async entries() {
    const entries = await readJson<LocalTrashEntry[]>(await checkedPath(this.appData, this.indexPath()), []);
    if (!Array.isArray(entries)) throw new Error('回收站索引格式错误，未移动文件。');
    const ids = new Set<string>();
    for (const entry of entries) {
      assertStorageId(entry?.id);
      if (ids.has(entry.id)) throw new Error('回收站出现重复编号，请先备份并检查本机回收记录。');
      ids.add(entry.id);
      const relative = safeRelative(this.project.activeRoot, entry.originalPath);
      if (
        !relative ||
        !categoryFromPath(relative) ||
        relative !== entry.originalPath ||
        entry.trashPath !== path.join(this.directory(), entry.id, 'payload', relative)
      )
        throw new Error('回收记录的位置不符，已停止操作。');
    }
    return entries;
  }

  async analyze(kind: TrashKind, requested: string): Promise<TrashImpact> {
    const { impact } = await this.preview(await this.project.state(true), kind, requested);
    return impact;
  }

  private async preview(state: ProjectState, kind: TrashKind, requested: string) {
    const target = resolveTarget(state, kind, requested);
    const paths = new Set(target.files.map((file) => file.path));
    const scope: PayloadScope = {
      originalPath: target.relative,
      directory: !isSingleFile(kind),
      files: [...paths],
    };
    const { characters, unreadable, digest } = await inspectPayload(
      await checkedPath(state.root, target.relative),
      scope
    );
    const overlap = referenceIndex(paths).overlaps(target.relative);
    const related = [
      state.facts.filter((row) => row.evidence.some((item) => !item.sourceRemoved && paths.has(item.filePath))),
      state.tasks.filter((row) => taskReferences(row).some(overlap)),
      state.comments.filter((row) => paths.has(row.anchor.filePath)),
      state.agentTasks.filter((row) => runReferences(row).some(overlap)),
    ];
    const [linkedFacts, linkedTasks, linkedComments, linkedAgents] = related.map((group) => group.length);
    const warnings: string[] = [];
    if (unreadable) warnings.push('有 ' + unreadable + ' 个文件无法按中文文本计数，将原样保留。');
    if (state.continueCard.lastFile && paths.has(state.continueCard.lastFile))
      warnings.push('当前停笔处也在其中。移走后会回到剩余的正文或写作首页。');
    if (state.git.files.some((item) => paths.has(item.path) && item.index === '?'))
      warnings.push('其中有新文件还没保留版本。需要找回时，请从作品库的回收站恢复。');
    if (linkedFacts || linkedTasks || linkedComments || linkedAgents)
      warnings.push('旧意见和助手记录会保留。恢复前，相关资料与任务需要重新核对，同名新章不会沿用旧授权。');
    if (target.files.some((file) => FOUNDATIONAL_FILES.has(file.path)))
      warnings.push('范围内包含工作台初始化的基础文件；删除后相应引导或上下文可能为空，但仍可从回收站恢复。');
    if (kind === 'work')
      warnings.push('只移走这部作品的正文并从系列清单解除关联；系列共享的正典、大纲、研究和决定不会自动删除。');
    const token = hashText(
      JSON.stringify([
        state.root,
        state.manifest.activeWorkId,
        target.relative,
        kind,
        digest,
        related.map((group) => group.map((item) => item.id).sort()),
      ])
    );
    const impact: TrashImpact = {
      token,
      kind,
      category: target.category,
      path: target.relative,
      title: target.title,
      files: [...paths],
      characters,
      linkedFacts,
      linkedTasks,
      linkedComments,
      linkedAgents,
      warnings,
    };
    return { impact, target, digest, scope };
  }

  trash(kind: TrashKind, requested: string, confirmation: string, token?: string) {
    return this.operations.run(() => this.executeTrash(kind, requested, confirmation, token));
  }

  private async executeTrash(kind: TrashKind, requested: string, confirmation: string, token?: string) {
    const entries = await this.entries();
    const before = await this.project.state(true);
    const { target, impact, digest, scope } = await this.preview(before, kind, requested);
    if (token && token !== impact.token) throw new Error('预览后作品内容发生变化，请重新检查移除范围。');
    if (confirmation.trim() !== impact.title) throw new Error(`请输入“${impact.title}”确认移入回收站`);
    const id = uid('trash');
    const source = await checkedPath(this.project.activeRoot, impact.path);
    const trashPath = await checkedPath(this.appData, path.join(this.directory(), id, 'payload', impact.path));
    const workIndex = before.manifest.works.findIndex((item) => item.id === target.workId);
    const work =
      workIndex < 0
        ? undefined
        : {
            item: before.manifest.works[workIndex],
            index: workIndex,
            wasActive: before.manifest.activeWorkId === target.workId,
          };
    const affectedPaths = new Set(impact.files);
    const overlap = referenceIndex(affectedPaths).overlaps(impact.path);
    const remainingPaths = referenceIndex(
      before.files.filter((file) => !affectedPaths.has(file.path)).map((file) => file.path)
    );
    const factsToReview = work
      ? []
      : before.facts.filter(
          (fact) =>
            fact.status !== 'deprecated' &&
            fact.evidence.some((item) => !item.sourceRemoved && affectedPaths.has(item.filePath)) &&
            !fact.evidence.some((item) => !item.sourceRemoved && remainingPaths.exists(item.filePath))
        );
    const tasksToReview = work
      ? []
      : before.tasks.filter((task) => {
          if (!['now', 'next'].includes(task.status)) return false;
          const refs = taskReferences(task);
          return refs.some(overlap) && !refs.some(remainingPaths.exists);
        });
    const commentsToReview = work
      ? []
      : before.comments.filter(
          (comment) => comment.status !== 'stale' && affectedPaths.has(comment.anchor.filePath)
        );
    const references: NonNullable<TrashEntry['references']> = {
      facts: factsToReview.map((fact) => ({ id: fact.id, status: fact.status })),
      tasks: tasksToReview.map((task) => ({
        id: task.id,
        status: task.status,
        whyNow: task.whyNow,
        cancellationReason: task.cancellationReason,
      })),
      comments: commentsToReview.map((comment) => ({ id: comment.id, status: comment.status })),
    };

    const entry: LocalTrashEntry = {
      id,
      localCopyId: this.project.localCopyId,
      digest,
      kind,
      workId: before.manifest.activeWorkId,
      category: impact.category,
      originalPath: impact.path,
      trashPath,
      title: impact.title,
      files: impact.files.length,
      characters: impact.characters,
      createdAt: now(),
      filePaths: impact.files,
      work,
      references,
    };
    const changes = new EventChanges();
    changes.add(
      'file.trashed',
      {
        ...portable(entry),
        linkedFacts: impact.linkedFacts,
        linkedTasks: impact.linkedTasks,
        linkedComments: impact.linkedComments,
        linkedAgents: impact.linkedAgents,
      },
      'author'
    );
    const reviewTime = entry.createdAt;
    for (const fact of factsToReview)
      changes.add('fact.upsert', { ...fact, status: 'conflict', updatedAt: reviewTime }, 'system');
    for (const task of tasksToReview)
      changes.add(
        'task.upsert',
        {
          ...task,
          status: 'blocked',
          whyNow: `关联内容“${impact.path}”已移入工作台回收站，恢复或重新关联后再继续。`,
          cancellationReason: '关联内容位于工作台回收站',
          updatedAt: reviewTime,
        },
        'system'
      );
    for (const comment of commentsToReview)
      changes.add(
        'comment.updated',
        {
          ...comment,
          status: 'stale',
          updatedAt: reviewTime,
          messages: [
            ...comment.messages,
            {
              id: uid('msg'),
              source: 'system',
              body: `原稿已移入回收站，意见暂时保留在历史中。`,
              createdAt: reviewTime,
            },
          ],
        },
        'system'
      );
    if (!work && before.continueCard.lastFile && impact.files.includes(before.continueCard.lastFile)) {
      const fallback =
        before.files
          .filter(
            (file) =>
              file.category === 'manuscript' &&
              remainingPaths.exists(file.path) &&
              belongsToWork(before.manifest, file.path)
          )
          .at(-1)?.path || '';
      changes.add(
        'project.position',
        {
          filePath: fallback,
          focus: fallback ? '继续现有正文或重新安排下一任务' : '新建正文或从回收站恢复内容',
        },
        'system'
      );
    }
    // Keep the recovery location before any source is removed. Roll back
    // the disk change if the metadata cannot be committed.
    await writeJson(this.indexPath(), [...entries, entry]);
    const commit = () => changes.commit(this.project.eventStore);
    try {
      await this.project.verifyDirectory(true);
      await movePayload(source, trashPath, scope, digest);
      if (work) await this.project.removeWorkForTrash(work.item.id, commit);
      else await commit();
    } catch (error) {
      if (!(await exists(source)) && (await exists(trashPath)))
        await movePayload(trashPath, source, scope, digest);
      if (!(await exists(trashPath))) await writeJson(this.indexPath(), entries).catch(() => undefined);
      throw error;
    }
    return { state: await this.project.state(), entry };
  }

  async list() {
    const entries = await this.entries();
    const copy = this.project.localCopyId;
    const root = await checkedPath(this.appData, this.directory());
    const available: TrashSummary[] = [];
    const candidates = entries.filter((entry) => !entry.localCopyId || entry.localCopyId === copy);
    // Limit outstanding file checks and avoid walking the entire application
    // support path for every archived chapter. Restore verifies it again.
    for (let start = 0; start < candidates.length; start += 12) {
      await Promise.all(
        candidates.slice(start, start + 12).map(async (entry) => {
          if (!(await exists(await checkedPath(root, entry.trashPath)))) return;
          available.push(
            trashSummary({
              ...entry,
              legacy: !entry.localCopyId || undefined,
              category: entry.category ?? categoryFromPath(entry.originalPath),
            })
          );
        })
      );
    }
    return available.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  }

  restore(id: string) {
    return this.operations.run(() => this.executeRestore(id));
  }
  private async executeRestore(id: string) {
    const entries = await this.entries();
    const entry = entries.find(
      (item) => item.id === id && (!item.localCopyId || item.localCopyId === this.project.localCopyId)
    );
    if (!entry || !(await exists(entry.trashPath))) throw new Error('回收站条目不存在或已经恢复');
    if (!entry.work && !belongsToWork(this.project.activeManifest, entry.originalPath))
      throw new Error('请先切换到原文件所属的作品后恢复。');
    await checkedPath(this.appData, entry.trashPath);
    await this.project.verifyDirectory(true);
    const target = await checkedPath(this.project.activeRoot, entry.originalPath);
    if (await exists(target)) throw new Error(`原位置“${entry.originalPath}”已有新内容，未覆盖任何文件`);
    const scope = scopeFor(entry);
    const digest = entry.digest ?? (await inspectPayload(entry.trashPath, scope)).digest;
    const changes = new EventChanges();
    changes.add('file.restored', { ...portable(entry), restoredAt: now() }, 'author');
    const commit = () => changes.commit(this.project.eventStore);
    await movePayload(entry.trashPath, target, scope, digest);
    try {
      await this.restoreLinks(entry, changes);
      if (entry.work) await this.project.restoreWorkFromTrash(entry.work, commit);
      else await commit();
    } catch (error) {
      if (!(await exists(entry.trashPath)) && (await exists(target)))
        await movePayload(target, entry.trashPath, scope, digest);
      throw error;
    }
    const state = await this.project.state();
    try {
      await writeJson(
        this.indexPath(),
        entries.filter((item) => item.id !== id)
      );
    } catch {
      return {
        ...state,
        dataWarnings: [...state.dataWarnings, '已恢复原文件。回收站索引暂未清理，缺少内容的条目会跳过。'],
      };
    }
    return state;
  }

  private async restoreLinks(entry: LocalTrashEntry, changes: EventChanges) {
    // Restore only the flags set by this operation. Decisions made in the
    // interim have their own timestamp and must never be overwritten.
    const untouched = (value: { updatedAt?: string }) => !entry.digest || value.updatedAt === entry.createdAt;
    if (
      entry.references &&
      !entry.work &&
      (!entry.workId || entry.workId === this.project.activeManifest.activeWorkId)
    ) {
      const restoredState = await this.project.recordsForRestore(changes);
      const restoredPaths = referenceIndex((await this.project.files()).map((file) => file.path));
      const facts = new Map(restoredState.facts.map((row) => [row.id, row]));
      const tasks = new Map(restoredState.tasks.map((row) => [row.id, row]));
      const comments = new Map(restoredState.comments.map((row) => [row.id, row]));
      const restoredAt = now();
      for (const previous of entry.references.facts) {
        const current = facts.get(previous.id);
        if (
          current?.status === 'conflict' &&
          untouched(current) &&
          current.evidence.some((item) => restoredPaths.exists(item.filePath))
        )
          changes.add('fact.upsert', { ...current, status: previous.status, updatedAt: restoredAt }, 'system');
      }
      for (const previous of entry.references.tasks) {
        const current = tasks.get(previous.id);
        if (
          current?.status === 'blocked' &&
          untouched(current) &&
          current.cancellationReason === '关联内容位于工作台回收站' &&
          taskReferences(current).some(restoredPaths.exists)
        )
          changes.add(
            'task.upsert',
            {
              ...current,
              status: previous.status,
              whyNow: previous.whyNow,
              cancellationReason: previous.cancellationReason,
              updatedAt: restoredAt,
            },
            'system'
          );
      }
      for (const previous of entry.references.comments) {
        const current = comments.get(previous.id);
        if (current?.status === 'stale' && untouched(current) && restoredPaths.exists(current.anchor.filePath))
          changes.add(
            'comment.updated',
            {
              ...current,
              status: previous.status,
              updatedAt: restoredAt,
              messages: [
                ...current.messages,
                {
                  id: uid('msg'),
                  source: 'system',
                  body: `原稿已从回收站恢复。`,
                  createdAt: restoredAt,
                },
              ],
            },
            'system'
          );
      }
    }
    if (entry.work?.wasActive) {
      const first = entry.filePaths?.find((file) => file.startsWith(entry.originalPath + '/')) ?? '';
      changes.add('project.position', { filePath: first, focus: `继续《${entry.work.item.title}》` }, 'system');
    }
  }
}
