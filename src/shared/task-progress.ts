import { adviceLabel, revisedPlan } from './attempts.js';
import { mergedDirection, plannedBeats } from './direction-notes.js';
import { deliveryIndex, deliveryState } from './delivery-state.js';
import type { CreativeTask, ProjectState } from './types.js';

const priorities = { critical: 0, high: 1, normal: 2, low: 3 };

/** An explicit "now" outranks a queued priority. Compare only active tasks.
 * Closed work remains a timeline even if it used to be urgent. */
export function taskOrder(a: CreativeTask, b: CreativeTask) {
  return (
    Number(Boolean(a.starter)) - Number(Boolean(b.starter)) ||
    Number(b.status === 'now') - Number(a.status === 'now') ||
    (priorities[a.priority] ?? priorities.normal) - (priorities[b.priority] ?? priorities.normal) ||
    (b.updatedAt || '').localeCompare(a.updatedAt || '')
  );
}

/** Only the named last attempt can define the current task. Prior failures stay in history. */
export function taskProgress(project: ProjectState, task: CreativeTask, index = deliveryIndex(project)) {
  const candidate = task.latestRunId ? index.runs.get(task.latestRunId) : index.byTask.get(task.id);
  const run = candidate?.creativeTaskId === task.id && !revisedPlan(task) ? candidate : undefined;
  const proposal = run && index.routes.get(run.id);
  const delivery =
    run?.role === 'writer' && run.state === 'completed' ? deliveryState(project, run, index) : undefined;
  if (run?.removedFiles?.length && !run.changedFiles.length)
    return { run, label: '原稿已移入回收站', group: 'closed', action: 'history' } as const;
  if (run?.state === 'awaiting-author' && run.inspectedAt)
    return { run, label: '已核对并结束', group: 'closed', action: 'history' } as const;
  if (run?.state === 'awaiting-author')
    return { run, label: '待核对改动', group: 'decision', action: 'review' } as const;
  if (task.status === 'cancelled') return { run, label: '已取消', group: 'closed', action: 'history' } as const;
  if (run?.state === 'running' || run?.state === 'queued')
    return {
      run,
      label: run.state === 'running' ? '进行中' : '正在准备',
      group: 'doing',
      action: 'inspect',
    } as const;
  if (task.removedLinks?.length && task.status !== 'completed')
    return { run, label: '原稿已移走', group: 'decision', action: 'relink' } as const;
  if (proposal) return { run, label: '待选方向', group: 'decision', action: 'route' } as const;
  if (delivery) {
    const closed = delivery.accepted || delivery.closed;
    return { run, label: delivery.label, group: closed ? 'closed' : 'decision', action: 'review' } as const;
  }
  if (task.status === 'completed') return { run, label: '已完成', group: 'closed', action: 'history' } as const;
  if (run && index.coveredByAcceptedDraft(run))
    return { run, label: '当时未交稿 · 同一委托已有验收稿', group: 'closed', action: 'history' } as const;
  const advice = run && adviceLabel(run.state);
  if (advice) return { run, label: advice, group: 'decision', action: 'retry' } as const;
  if (run && ['failed', 'interrupted', 'cancelled'].includes(run.state))
    return {
      run,
      label: run.state === 'interrupted' ? '上次中断' : run.state === 'cancelled' ? '已停止' : '未完成',
      group: 'decision',
      action: 'retry',
    } as const;
  if (run?.state === 'completed')
    return { run, label: '已有结果', group: 'decision', action: 'inspect' } as const;
  const group = task.status === 'now' ? 'doing' : task.status === 'blocked' ? 'decision' : 'next';
  return {
    run,
    label: task.status === 'now' ? '当前' : task.status === 'blocked' ? '待决定' : '稍后',
    group,
    action: 'prepare',
  } as const;
}

export function taskDetails(task: Pick<CreativeTask, 'title' | 'description'>) {
  const text = task.description?.trim() || '';
  const [first, ...rest] = text.split(/\r?\n/);
  return first.trim() === task.title.trim() ? rest.join('\n').trim() : text;
}

export function authorInstruction(task: CreativeTask, book?: Pick<ProjectState, 'proposals'>) {
  const plan = book?.proposals.find((entry) => entry.status === 'confirmed' && entry.resultTaskId === task.id);
  const combined = mergedDirection(plan);
  // Earlier books may have recorded the first route's opening as the
  // combined task title. Keep the author's own title if they edited it.
  const first = plan?.routes.find((route) => route.id === plan.selectedRouteIds?.[0]);
  const title = combined && task.title === first?.firstChapterGoal ? '按组合取舍写下一场' : task.title;
  const pieces = [
    title,
    taskDetails(task),
    task.authorDecision,
    ...(plan ? ['这是准备写的方向。人物经历和所知以实际正文为准。', ...plannedBeats(plan)] : []),
  ]
    .map((line) => line?.trim())
    .filter(Boolean);
  return [...new Set(pieces)].join('\n');
}
