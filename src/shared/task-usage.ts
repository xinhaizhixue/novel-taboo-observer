import type { AgentTaskRecord, ModelCall, ModelUsage, ProjectState } from './types.js';

const at = (stamp: string) => new Date(stamp).getTime();
type Interval = { startedAt: string; endedAt?: string };
function spans(records: Interval[]) {
  const sorted = records.map((run) => [at(run.startedAt), at(run.endedAt ?? '')]).sort(([a], [b]) => a - b);
  if (!sorted.length || sorted.some(([a, b]) => !Number.isFinite(b - a) || b < a)) return;
  let start = sorted[0][0],
    end = sorted[0][1],
    busy = end - start;
  for (const [from, to] of sorted.slice(1)) {
    busy += Math.max(0, to - Math.max(end, from));
    end = Math.max(to, end);
  }
  return { start, end, busy };
}

/** Wall-clock gaps include breaks, tooling and reading. No keystroke telemetry
 * is collected, and no estimate of human labor is inferred from these gaps. */
export function intervals(runs: AgentTaskRecord[], acceptedAt?: string) {
  const task = spans(runs);
  if (!task) return null;
  const acceptance = acceptedAt ? at(acceptedAt) : undefined;
  if (acceptance !== undefined && (!Number.isFinite(acceptance) || acceptance < task.end)) return null;
  const calls = runs.every((run) => run.calls?.length) ? spans(runs.flatMap((run) => run.calls!)) : undefined;
  const total = (acceptance ?? task.end) - task.start;
  return {
    wall: total / 1000,
    busy: task.busy / 1000,
    outside: (total - task.busy) / 1000,
    untilDecision: acceptance === undefined ? null : (acceptance - task.end) / 1000,
    inCalls: calls && calls.start >= task.start && calls.end <= task.end ? calls.busy / 1000 : null,
  };
}

export function metering(runs: AgentTaskRecord[]) {
  const sum = (select: (run: AgentTaskRecord) => number | undefined) => {
    const values = runs.map(select);
    return values.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
      ? (values as number[]).reduce((a, b) => a + b, 0)
      : null;
  };
  return {
    seconds: sum((r) => (at(r.endedAt!) - at(r.startedAt)) / 1000),
    calls: sum((r) => r.calls?.length),
    input: sum((r) => completeUsage(r)?.inputTokens),
    output: sum((r) => completeUsage(r)?.outputTokens),
    cached: sum((r) => completeUsage(r)?.cachedTokens),
    attempts: runs.length,
    failed: runs.filter((r) => r.state !== 'completed').length,
  };
}

const counters = ['inputTokens', 'outputTokens', 'cachedTokens'] as const;
export function reportedUsage(value: unknown): value is ModelUsage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const usage = value as Partial<ModelUsage>;
  return counters.every(key => Number.isSafeInteger(usage[key]) && Number(usage[key]) >= 0);
}

/** Show the provider's actual breakdown only. In particular a small first
 * prompt doesn't entitle us to attribute most of the total to the second. */
export function stepUsage(call: ModelCall) {
  if (!call.endedAt) return '';
  if (call.metered === false) return ' · 这一步未回传用量';
  const u = call.usage;
  if (!call.metered || !reportedUsage(u)) return '';
  return ' · 输入 ' + u.inputTokens.toLocaleString() + '，其中缓存 ' + u.cachedTokens.toLocaleString() +
    '，输出 ' + u.outputTokens.toLocaleString() + ' 个词元';
}

/** Older jobs only have a total. On newer jobs one missing provider receipt
 * makes that total incomplete, even if the first step returned usage. */
export function completeUsage({ calls, usage }: Pick<AgentTaskRecord,'calls'|'usage'>) {
  if (!reportedUsage(usage) || calls?.some(call => call.metered === false)) return;
  if (calls?.some(call => call.usage != null)) {
    if (calls.some(c => !c.metered || !c.endedAt || !reportedUsage(c.usage))) return;
    if (counters.some(key => calls.reduce((sum,c) => sum+c.usage![key],0) !== usage[key])) return;
  }
  return usage;
}

export function taskAttempts(project: Pick<ProjectState, 'agentTasks' | 'reviews'>) {
  const runs = new Map(project.agentTasks.map((row) => [row.id, row]));
  const reviewed = new Map(
    project.reviews
      ?.filter((row) => row.taskId && row.sourceWriterTaskId)
      .map((row) => [row.taskId, row.sourceWriterTaskId])
  );
  const groups = new Map<string, AgentTaskRecord[]>();
  for (const run of runs.values()) {
    let owner = run.creativeTaskId;
    if (!owner && run.role === 'observer') {
      const id = run.checkedWriterId ?? reviewed.get(run.id);
      const source = id ? runs.get(id) : undefined;
      if (source?.role === 'writer' && (!run.workId || !source.workId || source.workId === run.workId))
        owner = source.creativeTaskId;
    }
    if (!owner) continue;
    const group = groups.get(owner);
    if (group) group.push(run);
    else groups.set(owner, [run]);
  }
  return groups;
}
