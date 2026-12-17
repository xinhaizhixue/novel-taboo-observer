import { useFileNames } from '../lib/file-names';
import { useState, useEffect } from 'react';
import { editingTask } from '../shared/creative-actions';
import type { AgentTaskRecord, ReviewReport, BatchProgress } from '../shared/types';
import { readingProgress } from '../lib/agent-progress';
import { previewEnds } from '../shared/prose-break';

// Keep the ticking part independent of the editor and out of the live region.
export function RunningTime({ record, path }: { record: AgentTaskRecord; path?: string }) {
  const { startedAt } = record;
  const [time, tick] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((time - Date.parse(startedAt)) / 1000));
  if (!Number.isFinite(seconds)) return null;
  return (
    <small aria-live="off">
      用时 {seconds >= 60 ? Math.floor(seconds / 60) + ' 分 ' : ''}
      {seconds % 60} 秒 ·{' '}
      {path && editingTask([record], path)
        ? '当前稿暂停编辑，可以写其他章节'
        : record.state === 'queued'
        ? '等待开始'
        : '可以继续写作'}
    </small>
  );
}

export function ReadingProgress({
  record,
  report,
  batch,
  explaining,
  adapter,
}: {
  adapter?: string;
  record?: AgentTaskRecord;
  report?: ReviewReport;
  batch?: BatchProgress;
  explaining?: string;
}) {
  const { chapterLabel } = useFileNames();
  const question = record?.readingQuestion && previewEnds(record.readingQuestion);
  const pending = batch?.current?.map(chapterLabel).join('、');
  return (
    <div className="reading-progress">
      <div role="status">
        {batch && (
          <div>
            已读 {batch.done}/{batch.total} 组{batch.gaps ? ' · ' + batch.gaps + ' 组有缺口' : ''}
            {batch.pauseAtBoundary && ' · 本组读完后暂停'}
          </div>
        )}
        {adapter && <strong>{adapter} · </strong>}
        {record
          ? readingProgress(record, report)
          : explaining
          ? '正在准备解释'
          : '正在准备审阅' + (pending ? ' · ' + pending : '')}
      </div>
      {question && (
        <p className="inquiry-text">
          你问　{question.first}
          {question.last && '…' + question.last}
        </p>
      )}
      {record && <RunningTime key={record.id} record={record} />}
    </div>
  );
}
