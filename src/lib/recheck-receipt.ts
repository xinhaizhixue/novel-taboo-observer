import type { AgentTaskRecord, RecheckPin, ReviewReport } from '../shared/types';
import { recheckLabels } from '../shared/recheck';

export type RecheckRequest = {
  path: string;
  pins: RecheckPin[];
  taskId?: string;
  stopped?: boolean;
  failure?: string;
};

/** A refreshed chapter may have other, newer reports. Never report their
 * findings as the result of this request, or count omitted checks as fixed. */
export function recheckReceipt(
  request: RecheckRequest,
  reports: readonly ReviewReport[],
  runs: readonly AgentTaskRecord[],
  latest: ReviewReport | undefined,
  coverage: (item: ReviewReport) => string
): { text: string; report?: ReviewReport; warn?: true } {
  const { pins, taskId, path } = request;
  if (request.failure) return { text: request.failure, warn: true };
  if (request.stopped) return { text: '已停止准备，原意见仍保留。' };
  if (!taskId) return { text: '准备复查 ' + pins.length + ' 条意见' };
  const report = reports.find((row) => row.taskId === taskId && row.primaryFile === path);
  const run = runs.find((row) => row.id === taskId);
  if (run?.state === 'failed' || report?.status === 'failed')
    return { text: '复查未完成，原意见仍保留。', warn: true, report };
  if (run?.state === 'cancelled' || report?.status === 'cancelled')
    return { text: '复查已停止，未得出结论。', warn: true, report };
  if (run?.state === 'running' || run?.state === 'queued' || report?.status === 'running')
    return { text: '正在复查 ' + pins.length + ' 条意见' };
  if (!report || !run) return { text: '尚未取得本轮复查结果。', warn: true };
  if (report.stale || latest?.id !== report.id) return { text: '这轮复查已不是当前记录。', report, warn: true };
  if (run.state !== 'completed' || coverage(report) !== 'current')
    return { text: '本轮复查依据不完整或有变化，请查看报告。', report, warn: true };
  const groups = new Map<string, number>();
  for (const pin of pins) {
    const rows =
      report.rechecks?.filter(
        (row) => row.commentId === pin.id && row.version === pin.version && row.filePath === path
      ) ?? [];
    const label = rows.length === 1 ? recheckLabels[rows[0].result] : '未核实';
    groups.set(label, (groups.get(label) ?? 0) + 1);
  }
  const labels = Array.from(groups, ([label, n]) => n + ' 条' + label);
  return {
    text: '本轮复查 · ' + labels.join('，'),
    report,
    warn: groups.get('已解决') === pins.length ? undefined : true,
  };
}
