import { Disclosure } from './Disclosure';
import { duration } from '../lib/format';
import type { AgentTaskRecord } from '../shared/types';
import { completeUsage, intervals, metering } from '../shared/task-usage';
import { ASSISTANTS, WRITING_ACTIONS } from '../shared/creative-actions';

function name(row: AgentTaskRecord) {
  if (row.role === 'observer') return row.calls?.length === 2 ? '两遍审阅' : row.calls?.[0]?.phase ?? '审阅';
  return row.role === 'writer' ? WRITING_ACTIONS[row.mode ?? 'continue']?.label : ASSISTANTS[row.role]?.name;
}

export function TaskUsage({
  attempts,
  onInspect,
}: {
  attempts: AgentTaskRecord[];
  onInspect: (row: AgentTaskRecord) => void;
}) {
  const finished = attempts.filter((row) => row.state !== 'queued' && row.state !== 'running');
  if (!finished.length) return null;
  const time = intervals(finished);
  const total = metering(finished);
  const mixed = finished.some((row) => !completeUsage(row));
  const truncated = attempts.length !== finished.length;
  return (
    <Disclosure
      className="task-usage"
      label={
        <>
          {truncated ? '已结束部分' : '本项用量'}
          {total.calls != null ? ' · ' + total.calls + ' 次请求' : ''}
          {time?.inCalls != null ? ' · 等待 ' + duration(time.inCalls) : ''}
        </>
      }
    >
      <p>
        共 {finished.length} 轮{total.failed ? '，含 ' + total.failed + ' 轮停止或未交付' : ''}
        。只计算归属本任务的请求与关联审阅。
        {time?.inCalls != null
          ? '等待按请求起止计算，同时进行的时间只算一次。'
          : '现有记录不足以核算完整等待时间。'}
      </p>
      <p>
        {!mixed && total.input != null && total.output != null ? (
          <>
            输入 {total.input.toLocaleString()}，其中缓存 {total.cached?.toLocaleString() ?? '未知'}，输出{' '}
            {total.output.toLocaleString()} 个词元。
          </>
        ) : (
          '部分用量未回传，无法计算总数。'
        )}
        实际收费以模型服务为准。
      </p>
      <ul>
        {[...finished]
          .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
          .map((row) => {
            const receipt = completeUsage(row);
            const timing = intervals([row]);
            return (
              <li key={row.id}>
                <button className="text-action" onClick={() => onInspect(row)}>
                  {name(row)}
                  {row.state === 'cancelled' ? ' · 已停止' : row.state !== 'completed' ? ' · 未交付' : ''}
                  {timing?.inCalls != null ? ' · ' + duration(timing.inCalls) : ''}
                </button>
                <small>
                  {row.model || row.adapterId} ·{' '}
                  {receipt
                    ? '输入 ' +
                      receipt.inputTokens.toLocaleString() +
                      ' / 输出 ' +
                      receipt.outputTokens.toLocaleString()
                    : '用量不全'}
                </small>
              </li>
            );
          })}
      </ul>
    </Disclosure>
  );
}
