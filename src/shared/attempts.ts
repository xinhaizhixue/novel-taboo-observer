import type { AgentTaskRecord, CreativeTask, ProjectFile } from './types.js';

export type EditorialAdvice = 'kept' | 'needs-input';
export function adviceLabel(state: AgentTaskRecord['state']) {
  if (state === 'kept') return '建议保留原文';
  if (state === 'needs-input') return '等你补充要求';
}

export function closeUnchanged(task: CreativeTask) {
  return {
    id: task.id,
    status: 'cancelled' as const,
    expectedUpdatedAt: task.updatedAt,
    cancellationReason: '作者结束了本次委托，助手未改稿。原意见仍保留各自的取舍。',
  };
}

export function revisedPlan(task?: CreativeTask) {
  return !!task?.latestRunId && task.revisedAfterRunId === task.latestRunId;
}

export function validateTaskVersion(task: CreativeTask | undefined, version: string | undefined) {
  if (task && (version !== undefined || revisedPlan(task)) && version !== task.updatedAt)
    throw new Error('任务要求已变化，请从任务页重新准备。');
}

// Starting over in an empty chapter (e.g. switching to split delivery)
// creates a separate task. Only suppress a duplicate retry suggestion after
// the author accepted the other task, including any linked revisions.
function continuationKey(r: AgentTaskRecord) {
  const path = r.writePaths?.length === 1 && r.writePaths[0];
  if (!path || !r.startHashes?.[path] || r.role !== 'writer' || r.mode !== 'continue' ||
      r.writerFormat !== 'append' || !r.objective.trim() || r.retiredScope || r.removedFiles?.length ||
      r.passage || r.commentIds?.length || r.parentRunId || r.allowNetwork || !r.workId) return;
  return JSON.stringify([r.workId, path, r.startHashes[path], r.objective, r.adapterId, r.model, r.reasoningEffort,
    r.readPaths ?? [], r.completionCriteria, r.authorNotes ?? [], r.materialChoices ?? [],
    r.contextSources ?? [], r.omittedFactIds ?? []]);
}

function acceptedRestarts(tasks: CreativeTask[], runs: Map<string, AgentTaskRecord>, files: ProjectFile[]) {
  const result = new Map<string, number>();
  const live = new Map(files.filter(f => f.category === 'manuscript' && f.bodyCharacters && !f.unreadable)
    .map(f => [f.path, f.hash]));
  for (const task of tasks) {
    if (task.status !== 'completed' || !task.authorAcceptedAt || !task.latestRunId || revisedPlan(task)) continue;
    let row = runs.get(task.latestRunId);
    const path = row?.changedFiles.length === 1 && row.changedFiles[0];
    const version = path && live.get(path);
    if (!path || !version || version !== task.authorAcceptedHashes?.[path]) continue;
    const seen = new Set<string>();
    while (row && !seen.has(row.id) && row.creativeTaskId === task.id && row.state === 'completed' &&
      row.role === 'writer' && row.changedFiles.length === 1 && row.changedFiles[0] === path &&
      row.deliveryHashes?.[path] && !row.removedFiles?.length && !row.retiredScope) {
      seen.add(row.id);
      const key = continuationKey(row);
      if (key && Number.isFinite(Date.parse(row.startedAt)))
        result.set(key, Math.max(result.get(key) ?? 0, Date.parse(row.startedAt)));
      if (!row.parentRunId) break;
      const parent: AgentTaskRecord | undefined = runs.get(row.parentRunId);
      if (parent?.workId !== row.workId || !row.startHashes[path] ||
          parent?.deliveryHashes?.[path] !== row.startHashes[path]) break;
      row = parent;
    }
  }
  return result;
}

/** A timestamp is only a fallback for tasks recorded before latestRunId existed. */
export function attemptIndex(records: AgentTaskRecord[], tasks: CreativeTask[], files?: ProjectFile[]) {
  const runs = new Map<string, AgentTaskRecord>();
  const byTask = new Map<string, AgentTaskRecord>();
  const linked = new Map(tasks.map((row) => [row.id, row]));
  const parents = new Set<string>();
  for (const row of records) {
    runs.set(row.id, row);
    if (row.parentRunId) parents.add(row.parentRunId);
    if (!row.creativeTaskId) continue;
    const previous = byTask.get(row.creativeTaskId);
    if (!previous || previous.startedAt <= row.startedAt) byTask.set(row.creativeTaskId, row);
  }
  const restarts = files && acceptedRestarts(tasks, runs, files);
  function coveredByAcceptedDraft(row: AgentTaskRecord) {
    if (!restarts?.size || !row.creativeTaskId || !row.endedAt || row.changedFiles.length ||
        row.openingSaved || row.deliveryHashes || !['failed', 'interrupted'].includes(row.state)) return false;
    const task = linked.get(row.creativeTaskId);
    if (task?.status !== 'blocked' || task.latestRunId !== row.id || revisedPlan(task)) return false;
    const key = continuationKey(row);
    return !!key && (restarts.get(key) ?? 0) > Date.parse(row.endedAt);
  }
  function current(row: AgentTaskRecord) {
    if (coveredByAcceptedDraft(row)) return false;
    if (!row.creativeTaskId) return !parents.has(row.id);
    const task = linked.get(row.creativeTaskId);
    if (task?.latestRunId) return task.latestRunId === row.id && !revisedPlan(task);
    return byTask.get(row.creativeTaskId)?.id === row.id && !parents.has(row.id);
  }
  return { runs, tasks: linked, byTask, current, coveredByAcceptedDraft };
}
