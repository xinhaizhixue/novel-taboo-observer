import type { AgentTaskRecord, ProjectState, ReviewReport } from '../../../src/shared/types.js';
import type { EventStore } from '../events.js';
import { RetainedChanges } from '../write-outcome.js';
import { now } from '../utils.js';

const unfinished = (run: AgentTaskRecord) => run.state === 'running' || run.state === 'queued';

export function interruptedAttempt(run: AgentTaskRecord, files: Map<string, string>): AgentTaskRecord {
  // A crashed process cannot prove who changed the text. Only compare paths
  // in this work which were explicitly covered when the attempt started.
  const targets = run.writePaths ?? run.scope;
  const changed = targets.filter(
    (file) => !!run.startHashes[file] && (files.get(file) ?? 'missing') !== run.startHashes[file]
  );
  if (changed.length && (run.role === 'writer' || run.role === 'researcher')) {
    return {
      ...run,
      state: 'awaiting-author',
      endedAt: now(),
      changedFiles: changed,
      error: '上次任务中断，目标稿件与开始时不同。无法确认改动来自谁，请先核对正文和历史版本。不会自动重跑。',
    };
  }
  return {
    ...run,
    state: 'interrupted',
    endedAt: now(),
    error: '上次任务中断，工作台不会自动重跑。请先查看当前稿件和历史版本。',
  };
}

export function failAttempt(record: AgentTaskRecord, cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (cause instanceof RetainedChanges) {
    record.state = 'awaiting-author';
    record.changedFiles = [...cause.paths];
    record.error = message;
  } else if (record.deliveryHashes && Object.keys(record.deliveryHashes).length) {
    record.state = 'awaiting-author';
    record.changedFiles = [...new Set([...record.changedFiles, ...Object.keys(record.deliveryHashes)])];
    record.error = '本轮已写入文件，但收尾时出错。请先比较两稿，避免重复写入。' + message;
  } else if (record.changedFiles.length) {
    record.state = 'awaiting-author';
    record.error = '本次任务结束时发现文件变化，请先核对当前稿。' + message;
  } else if (record.state !== 'cancelled') {
    record.state = 'failed';
    record.error = message;
  }
  record.endedAt = now();
}

export function stoppedReport(report: ReviewReport, run: AgentTaskRecord): ReviewReport {
  return {
    ...report,
    status: run.state === 'cancelled' ? 'cancelled' : 'failed',
    completedAt: run.endedAt ?? now(),
    summary: run.error || '审阅未完成。',
  };
}

// If the journal also rejects the failure record, never show a dead process
// as still working. Keep only the terminal status, not a prompt or manuscript.
// Replay just this status when storage returns; never replay a model or edit.
export class UnrecordedAttempts {
  private readonly stores = new WeakMap<EventStore, Map<string, AgentTaskRecord>>();
  remember(store: EventStore, run: AgentTaskRecord) {
    const current = this.stores.get(store) ?? new Map<string, AgentTaskRecord>();
    current.set(run.id, { ...run });
    this.stores.set(store, current);
  }
  has(store: EventStore) {
    return !!this.stores.get(store)?.size;
  }
  async reconcile(
    store: EventStore,
    state: ProjectState,
    save: (run: AgentTaskRecord, report?: ReviewReport) => Promise<void>
  ) {
    const pending = this.stores.get(store);
    if (!pending?.size) return state;
    const failed = new Map<string, AgentTaskRecord>();
    const visible = new Map<string, AgentTaskRecord>();
    for (const row of state.agentTasks) {
      const run = pending.get(row.id);
      if (!run || run.workId !== state.manifest.activeWorkId) continue;
      if (!unfinished(row)) {
        pending.delete(row.id);
        continue;
      }
      visible.set(row.id, run);
      const review = state.reviews?.find((report) => report.status === 'running' && report.taskId === run.id);
      try {
        await save(run, review && stoppedReport(review, run));
        pending.delete(row.id);
      } catch {
        failed.set(row.id, run);
      }
    }
    if (!visible.size) return state;
    return {
      ...state,
      dataWarnings: failed.size
        ? [
            ...state.dataWarnings,
            failed.size + ' 项任务已经停止，但结束记录尚未写入。请检查作品目录的可用空间和写入权限，再刷新。',
          ]
        : state.dataWarnings,
      agentTasks: state.agentTasks.map((run) => visible.get(run.id) ?? run),
      reviews: state.reviews?.map((report) => {
        const run = visible.get(report.taskId);
        return run && report.status === 'running' ? stoppedReport(report, run) : report;
      }),
    };
  }
}
