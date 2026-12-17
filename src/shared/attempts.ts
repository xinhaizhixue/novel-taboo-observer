import type { AgentTaskRecord, CreativeTask } from './types.js';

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

/** A timestamp is only a fallback for tasks recorded before latestRunId existed. */
export function attemptIndex(records: AgentTaskRecord[], tasks: CreativeTask[]) {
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
  function current(row: AgentTaskRecord) {
    if (!row.creativeTaskId) return !parents.has(row.id);
    const task = linked.get(row.creativeTaskId);
    if (task?.latestRunId) return task.latestRunId === row.id && !revisedPlan(task);
    return byTask.get(row.creativeTaskId)?.id === row.id && !parents.has(row.id);
  }
  return { runs, tasks: linked, byTask, current };
}
