import { readsManuscript, isReadingDepth, type ReadingDepth } from '../shared/reading-ref';
import { checkAuthorRevision } from '../shared/author-revision';
import { revisedPlan } from '../shared/attempts';
import { revisionPlan } from '../shared/recheck';
import type { TalkReading } from '../shared/selected-talk';
import type {
  AgentRole,
  AgentTaskRecord,
  ContextPack,
  ContextRequest,
  DeliveryCheck,
  MaterialChoice,
  Passage,
  ProjectState,
  WritingMode,
} from '../shared/types';

export interface AssistantPreset {
  /** File identity was lost. Require a fresh preview, without inheriting any grants. */
  reselectScope?: boolean;
  onlyChapter?: boolean;
  chapterReplyId?: string;
  readingRef?: AgentTaskRecord['readingRef'];
  taskVersion?: string;
  role: AgentRole;
  objective: string;
  nonce: number;
  navigationScope?: 'work';
  revisionBasis?: string;
  mode?: WritingMode;
  passage?: Passage;
  keepPassages?: Passage[];
  writePaths?: string[];
  readPaths?: string[];
  talkReadings?: TalkReading[];
  authorReviewId?: string;
  pendingTextToken?: number;
  /** Scroll to an unsent entry only. Never use it to prefill a task. */
  recoverToken?: number;
  commentIds?: string[];
  creativeTaskId?: string;
  parentRunId?: string;
  commentVersions?: Record<string, string>;
  publicLookup?: { id?: string; question: string };
  checkAfter?: DeliveryCheck;
  readingDepth?: ReadingDepth;
  originalAdapter?: AgentTaskRecord['adapterId'];
  retrySelection?: {
    fromReading?: boolean;
    omittedFactIds?: string[];
    notes: string[];
    choices: MaterialChoice[];
    changed: boolean;
  };
  withoutPrimary?: boolean;
}

type Followup = { target?: string; preset: Omit<AssistantPreset, 'nonce'>; notice?: string };

/** A retry keeps a failed attempt's *intent*. Resolve every editable range
 * and decision in this copy again; never replay a model session or its text. */
export function followupPlan(project: ProjectState, record: AgentTaskRecord, retry: boolean): Followup {
  if (record.workId && record.workId !== project.manifest.activeWorkId)
    throw new Error('请在原作品中打开这项任务。');
  const task = project.tasks.find((row) => row.id === record.creativeTaskId);
  if (revisedPlan(task)) throw new Error('创作要求已调整，请从任务页重新准备。');
  if (task?.latestRunId && task.latestRunId !== record.id)
    throw new Error('这项任务已有更新的尝试，请从最新一轮继续。');
  if (
    record.state === 'awaiting-author' ||
    record.inspectedAt ||
    task?.status === 'cancelled' ||
    task?.authorAcceptedAt
  )
    throw new Error('请在审改区核对任务，或另起一项创作。');
  const { role } = record;
  if (record.allowNetwork) {
    if (role !== 'researcher') throw new Error('公开问题只能单独发起。');
    return {
      preset: {
        role,
        objective: '',
        publicLookup: { question: retry ? record.objective : '', id: retry ? record.id : undefined },
        originalAdapter: record.adapterId,
      },
    };
  }
  if (record.retiredScope)
    return {
      preset: {
        role,
        objective: record.objective,
        mode: record.mode,
        reselectScope: true,
        writePaths: [],
        readPaths: [],
        onlyChapter: readsManuscript(role) && record.onlyChapter ? true : undefined,
        readingDepth:
          readsManuscript(role) && isReadingDepth(record.reasoningEffort) ? record.reasoningEffort : undefined,
        checkAfter: role === 'writer' ? record.reviewAfter?.check : undefined,
        originalAdapter: record.adapterId,
      },
      notice: '原文件已移动。请核对新范围后再发送。',
    };
  if (record.passage && !retry) throw new Error('请从当前稿件中重新选段。');
  const files = new Map(project.files.map((file) => [file.path, file]));
  const targets = record.writePaths ?? [],
    references = record.readPaths ?? [];
  const primary = targets[0] ?? record.primaryFile ?? record.scope.find((name) => files.has(name));
  if (
    [...(primary ? [primary] : []), ...targets, ...references].some(
      (name) => !files.has(name) || files.get(name)?.unreadable
    )
  )
    throw new Error('原目标或参考资料已移动或不可读，请重新选择章节和材料。');
  if (record.passage && record.passage.hash !== files.get(record.passage.filePath)?.hash)
    throw new Error('选段所在的稿件有变化，请重新选段。');
  if (retry && record.keepPassages?.some((line) => line.hash !== files.get(line.filePath)?.hash))
    throw new Error('需要保留的原句所在章节有变化。请从当前稿重新选择原句，另起一项任务。');
  if (retry) checkAuthorRevision(project, record, targets);
  const preset: Followup['preset'] = {
    authorReviewId: retry ? record.authorReviewId : undefined,
    role,
    objective: retry ? record.objective : '',
    parentRunId: record.id,
    creativeTaskId: retry ? record.creativeTaskId : undefined,
    taskVersion: retry ? task?.updatedAt : undefined,
    mode: retry ? record.mode : role === 'writer' ? 'revise' : undefined,
    writePaths: targets,
    readPaths: references,
    onlyChapter: readsManuscript(role) ? record.onlyChapter : undefined,
    chapterReplyId:
      readsManuscript(role) && record.onlyChapter
        ? retry
          ? record.chapterReplyId
          : record.finalMessage?.trim()
          ? record.id
          : undefined
        : undefined,
    readingRef: retry ? record.readingRef : undefined,
    passage: retry ? record.passage : undefined,
    keepPassages: retry ? record.keepPassages : undefined,
    withoutPrimary: !primary,
    readingDepth:
      (retry || record.onlyChapter) && readsManuscript(role) && isReadingDepth(record.reasoningEffort)
        ? record.reasoningEffort
        : undefined,
    checkAfter: retry ? record.reviewAfter?.check : undefined,
    navigationScope: record.navigationScope,
    originalAdapter: record.adapterId,
  };
  if (retry && record.commentIds?.length) {
    const byId = new Map(project.comments.map((note) => [note.id, note]));
    const chosen = record.commentIds.map((id) => byId.get(id));
    if (
      chosen.some(
        (note) =>
          !note ||
          note.version !== 'current' ||
          !targets.includes(note.anchor.filePath) ||
          !['open', 'accepted', 'partial', 'unresolved', 'review-requested'].includes(note.status)
      )
    )
      throw new Error('原意见已变化，请在审改区重新选择要修改的原句。');
    const plan = revisionPlan(
      chosen.filter((note) => !!note),
      project.reviews ?? [],
      project.agentTasks
    );
    if (plan.writePaths.length !== targets.length) throw new Error('修订范围有变化，请重新选择。');
    preset.commentIds = plan.commentIds;
    preset.commentVersions = plan.commentVersions;
    preset.revisionBasis = plan.objective;
    preset.objective = record.revisionNote ?? '';
  }
  if (retry) {
    const choices = record.materialChoices ?? [],
      notes = record.authorNotes ?? [];
    const changed =
      targets.some((file) => record.startHashes[file] && record.startHashes[file] !== files.get(file)?.hash) ||
      record.materialSummary?.some(
        (row) => row.hash && files.has(row.source) && files.get(row.source)?.hash !== row.hash
      ) === true;
    const omittedFactIds = record.omittedFactIds;
    if (choices.length || notes.length || changed || omittedFactIds?.length)
      preset.retrySelection = { notes, choices, changed, omittedFactIds };
  }
  return { target: primary, preset };
}

/** Only preferences cross attempts. All excerpts, active rules, facts, files
 * and feedback are selected afresh by the main process before preview. */
export function retryPreferences(
  request: ContextRequest,
  selection: AssistantPreset['retrySelection']
): ContextPack | undefined {
  if (!selection) return;
  const { task, role, mode, filePath, passage, readPaths, writePaths, projectId, workId, budget } = request;
  const base = { title: '', reason: '', manual: true };
  return {
    id: 'retry',
    omittedFactIds: selection.omittedFactIds,
    task,
    role,
    mode,
    filePath,
    passage,
    readPaths,
    onlyChapter: request.onlyChapter,
    writePaths,
    projectId,
    workId,
    budget: budget ?? 28000,
    createdAt: '',
    characters: 0,
    gaps: [],
    items: [
      ...selection.choices.map(({ kind, source, included, hash }, i) => ({
        ...base,
        id: 'choice-' + i,
        kind,
        source,
        included,
        hash,
        characters: 0,
        content: '',
      })),
      ...selection.notes.map((content, i) => ({
        ...base,
        id: 'retry-note-' + i,
        kind: 'author-note',
        source: 'author://task-context',
        included: true,
        content,
        characters: content.length,
      })),
    ],
  };
}

/** Rebuild the same task after editing its read-only chapter list. The new
 * list never grants writes. Only choices and the author's own notes survive,
 * not the old plan, retrieved passages, advice, or evidence hashes. */
export function referencePreferences(
  request: ContextRequest,
  previous: ContextPack | undefined,
  edited: string[]
) {
  const next = new Set(request.readPaths);
  const before = new Set(previous?.readPaths);
  const changed = new Set(edited);
  // A chapter-only preview suspends the list. It is not an instruction to
  // forget the author's exclusions or permanently uncheck the other chapters.
  if (!!previous?.onlyChapter === !!request.onlyChapter) {
    for (const path of before) if (!next.has(path)) changed.add(path);
    for (const path of next) if (!before.has(path)) changed.add(path);
  }
  const held = previous?.onlyChapter ? previous.heldExclusions : undefined;
  const choices: MaterialChoice[] = (held?.sources ?? [])
    .filter((item) => item.kind !== 'manuscript' || !changed.has(item.source))
    .map(({ kind, source }) => ({ kind, source, included: false }));
  const notes: ContextPack['items'] = [];
  for (const item of previous?.items ?? []) {
    if (item.kind === 'author-note') notes.push(item);
    else if (item.manual && !(item.kind === 'manuscript' && changed.has(item.source)))
      choices.push({ kind: item.kind, source: item.source, included: item.included });
  }
  // Unticking a chapter must not quietly bring it back via auto-retrieval.
  for (const source of changed)
    if (!next.has(source) && source !== request.filePath && !request.writePaths?.includes(source))
      choices.push({ kind: 'manuscript', source, included: false });
  const result = retryPreferences(request, {
    choices,
    notes: [],
    changed: false,
    omittedFactIds: previous?.omittedFactIds ?? held?.factIds,
  })!;
  result.items.push(...notes);
  return result;
}
