import type {
  AgentAdapterInfo,
  AgentTaskRecord,
  DeliveryCheck,
  DeliveryReview,
  ContextPack,
  Settings,
  WritingMode,
} from './types.js';

type DeliveryInput = {
  mode?: WritingMode;
  passage?: unknown;
  commentIds?: string[];
  readingRef?: AgentTaskRecord['readingRef'];
};
export function defaultDeliveryCheck(
  review: Settings['review'],
  input: DeliveryInput,
  files: number
): DeliveryCheck {
  if (input.mode === 'baseline' || !review.afterWriter) return 'manual';
  if (files !== 1 || input.commentIds?.length) return 'full';
  if (input.mode === 'revise' && !(input.passage && input.readingRef?.range === 'selection')) return 'full';
  if (input.passage || ['polish', 'compress', 'expand', 'dialogue'].includes(input.mode ?? ''))
    return review.smallEdits ?? 'changes';
  return 'full';
}

export function deliveryReview(settings: Settings, check: DeliveryCheck): DeliveryReview {
  const adapter = settings.observer.adapter;
  return {
    check,
    adapter,
    model: adapter === 'codex' ? settings.agents.codexReviewModel || undefined : undefined,
    effort: check === 'changes' || check === 'reader' ? 'medium' : settings.agents.reviewReasoning,
    interval: settings.review.autoSequence === false ? 0 : settings.review.sequenceEvery,
    window: settings.review.window,
  };
}

// The main process checks the entire invocation signature once more at launch.
// Signal a configuration change while the author still has a chance to review it.
export function previewSettingsChanged(pack: ContextPack | null, settings: Settings) {
  const plan = pack?.plan;
  if (!plan?.version) return false;
  if (
    plan.intent.adapterId === 'codex' &&
    (plan.model !== (settings.agents.codexWriterModel || undefined) ||
      (pack?.role === 'writer' && plan.effort !== settings.agents.writerReasoning))
  )
    return true;
  const old = plan.after;
  if (!old || old.check === 'manual') return false;
  const now = deliveryReview(settings, old.check);
  return (
    old.adapter !== now.adapter ||
    old.model !== now.model ||
    old.effort !== now.effort ||
    old.interval !== now.interval ||
    old.window !== now.window
  );
}

export function reviewCost(check: DeliveryCheck, count: number, twoPart = false) {
  const writing = twoPart ? '写作 2 次' : '写作 1 次';
  if (check === 'manual') return twoPart ? writing+'，不自动送审' : '只调用写作助手，不自动送审';
  if (check === 'changes') return writing+'，局部检查 1 次';
  if (check === 'reader') return writing+'，读者试读本章 1 次';
  return count > 1 ? writing+'，精读每组 2 次，最多 ' + count + ' 组' : writing+'，整章精读 2 次';
}

/** Actual completed calls only. An estimate of past latency, never a quote
 * or an inferred bill. Avoid basing it on a single outlier. */
export function recentReadingTime(
  tasks: AgentTaskRecord[],
  adapter: AgentAdapterInfo['id'],
  check: DeliveryCheck,
  model?: string
) {
  if (check === 'manual') return '';
  const times = tasks
    .filter(
      (task) =>
        task.role === 'observer' &&
        task.adapterId === adapter &&
        task.state === 'completed' &&
        (!model || task.model === model) &&
        (check === 'reader'
          ? task.observation === 'selection' && task.readingLens === 'reader'
          : check === 'changes'
          ? task.observation === 'selection' && !task.readingLens && !task.readingQuestion
          : task.observation === 'manual' || task.observation === 'review') &&
        task.calls?.length === (check === 'full' ? 2 : 1)
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, 5)
    .map((task) =>
      task.calls!.reduce((sum, call) => sum + Date.parse(call.endedAt ?? '') - Date.parse(call.startedAt), 0)
    )
    .filter((time) => Number.isFinite(time) && time >= 1000)
    .sort((a, b) => a - b);
  if (times.length < 2) return '';
  const median = (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2;
  const duration =
    median < 90000 ? Math.round(median / 1000) + ' 秒' : Math.round(median / 6000) / 10 + ' 分钟';
  return (
    '本书最近 ' + times.length + ' 次' + (check === 'changes' ? '局部检查' : check === 'reader' ? '读者试读' : '精读') + '中位用时 ' + duration
  );
}
