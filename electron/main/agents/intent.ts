import { sameReadingRef } from '../../../src/shared/reading-ref.js';
import { checkAuthorRevision } from '../../../src/shared/author-revision.js';
import { sameLine } from '../../../src/shared/kept-lines.js';
import type {
  AgentRunRequest,
  AgentTaskRecord,
  CreativeTask,
  ProjectState,
} from '../../../src/shared/types.js';
import { revisedPlan, validateTaskVersion } from '../../../src/shared/attempts.js';
import { commentVersion } from '../../../src/shared/comment-decisions.js';
import type { EventChanges } from '../events.js';
import { recordFeedback, recordTask } from '../decisions.js';

function taskKind({ role, mode }: AgentRunRequest): CreativeTask['kind'] {
  switch (role) {
    case 'writer':
      return !mode || mode === 'continue' || mode === 'baseline' ? 'writing' : 'revision';
    case 'architect':
    case 'navigator':
      return 'planning';
    case 'editor':
      return 'review';
    case 'researcher':
      return 'research';
    case 'canon-keeper':
      return 'canon';
    case 'release-assistant':
      return 'release';
    default:
      return 'revision';
  }
}

/** Run the same checks when preparing the prompt and again in the author
 * decision queue, after adapter discovery. A preview is not a durable grant. */
export function checkIntent(state: ProjectState, input: AgentRunRequest, writePaths: string[]) {
  const task = state.tasks.find((item) => item.id === input.creativeTaskId);
  if (task?.removedLinks?.length) throw new Error('原稿已移走，请先恢复原稿或重新关联任务。');
  validateTaskVersion(task, input.taskVersion);
  if (input.creativeTaskId && (!task || task.status === 'cancelled' || task.authorAcceptedAt))
    throw new Error('原任务已结束或不属于当前作品，请新建任务。');

  const parent = input.parentRunId ? state.agentTasks.find((row) => row.id === input.parentRunId) : undefined;
  if (input.parentRunId) {
    if (
      !parent ||
      parent.workId !== state.manifest.activeWorkId ||
      parent.role !== input.role ||
      ['running', 'queued'].includes(parent.state)
    )
      throw new Error('原任务的角色或所属作品不匹配，请从当前作品重新选择。');
    if (!!parent.allowNetwork !== !!input.allowNetwork) throw new Error('公开问题和书稿任务须分开发起。');
    if (parent.state === 'awaiting-author')
      throw new Error('上轮改动未能确认交付。请先核对当前稿，再开始新任务。');
    if (parent.retiredScope) throw new Error('文件已移动，请重新选择材料和本次修改范围。');
    const linked = state.tasks.find((item) => item.id === parent.creativeTaskId);
    if (linked?.removedLinks?.length) throw new Error('原稿已移走，请先恢复原稿或重新关联任务。');
    if (revisedPlan(linked)) throw new Error('原任务要求已变化，请重新准备。');
    if (linked?.latestRunId && linked.latestRunId !== parent.id)
      throw new Error('已有更新的尝试，请从最新一轮继续。');
    if (task && ((task.latestRunId && task.latestRunId !== parent.id) || (linked && linked.id !== task.id)))
      throw new Error('当前任务与原任务不匹配。');
    if (
      writePaths.some((file) => !parent.writePaths?.includes(file)) ||
      (parent.writePaths?.length && !writePaths.length)
    )
      throw new Error('继续本轮不能扩大或更换原任务的修改范围，请重新选择目标。');
  }

  const prior =
    parent ??
    (task?.latestRunId && !revisedPlan(task)
      ? state.agentTasks.find((item) => item.id === task.latestRunId)
      : undefined);
  // Reopening a failed task from the task list must not broaden the passage
  // to a chapter. An explicit new task may ask for a different grant.
  if (prior?.role === 'writer' && !prior.retiredScope && prior.state !== 'completed') {
    if (!sameReadingRef(prior.readingRef, input.readingRef))
      throw new Error('重试不能更换原来的读稿建议，请回到对应任务或另起一项任务。');
    if (prior.passage && (!input.passage || !sameLine(prior.passage, input.passage)))
      throw new Error('原任务限于选段，请重新选段或另起一项任务。');
    if (prior.keepPassages?.some((line) => !input.keepPassages?.some((selected) => sameLine(line, selected))))
      throw new Error('重试不能丢掉原任务指定的保留原句。请按原范围重试，或另起一项任务。');
  }
  if (prior?.authorReviewId && prior.state !== 'completed' && prior.authorReviewId !== input.authorReviewId)
    throw new Error('本轮由作者从审阅报告退回，请回到原报告重试或另起一项任务。');
  checkAuthorRevision(state, input, writePaths);
  const ids = input.commentIds ?? [];
  const selected = ids.length ? state.comments.filter((comment) => ids.includes(comment.id)) : [];
  if (
    ids.length &&
    (input.role !== 'writer' ||
      input.mode !== 'revise' ||
      selected.length !== ids.length ||
      selected.some(
        (comment) =>
          !writePaths.includes(comment.anchor.filePath) ||
          comment.version !== 'current' ||
          !['open', 'accepted', 'partial', 'unresolved', 'review-requested'].includes(comment.status) ||
          (input.commentVersions?.[comment.id] !== undefined &&
            input.commentVersions[comment.id] !== commentVersion(comment))
      ))
  )
    throw new Error('选中的意见已变化、已被处理或不属于当前修改范围，请重新选择。');
  return { task, parent, selected };
}

export function pinIntent(input: AgentRunRequest, checked: ReturnType<typeof checkIntent>): AgentRunRequest {
  return {
    ...input,
    taskVersion: checked.task?.updatedAt,
    commentVersions: checked.selected.length
      ? Object.fromEntries(checked.selected.map((row) => [row.id, commentVersion(row)]))
      : undefined,
  };
}

/** Only an explicit author action can create a new task or forward feedback.
 * Internal follow-ups can advance their own linked attempt, retaining the plan. */
export function stageIntent(
  changes: EventChanges,
  state: ProjectState,
  record: AgentTaskRecord,
  input: AgentRunRequest
) {
  const { role, objective, writePaths = [], readPaths = [] } = record;
  const { task: existing, selected } = checkIntent(state, input, writePaths);
  if (!input.trackIntent) {
    if (existing) recordTask(changes, state, { id: existing.id, status: 'now', writePaths, readPaths }, record);
    return;
  }
  const primary = input.contextPack?.filePath;
  const task = recordTask(
    changes,
    state,
    {
      id: existing?.id,
      title: objective.split('\n')[0].slice(0, 88),
      description: objective,
      kind: taskKind(input),
      status: 'now',
      assignee: role,
      source: 'author',
      writePaths,
      readPaths,
      links: [...new Set([...writePaths, ...readPaths, ...(primary ? [primary] : [])])],
      whyNow: existing?.whyNow || '作者发起',
      completionCriteria: input.completionCriteria,
    },
    record
  );
  record.creativeTaskId = task.id;
  for (const comment of selected)
    recordFeedback(
      changes,
      {
        commentId: comment.id,
        action: 'forward',
        reason: '本轮合并修订',
        expectedHash: comment.anchor.snapshotHash,
        expectedVersion: input.commentVersions?.[comment.id],
      },
      comment
    );
}
