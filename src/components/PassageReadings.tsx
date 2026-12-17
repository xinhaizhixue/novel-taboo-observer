import { useFileNames } from '../lib/file-names';
import { relativeTime } from '../lib/format';
import { CommentList, type CommentActions } from './CommentsPanel';
import { Disclosure } from './Disclosure';
import { commentNeedsAction } from '../shared/comments';
import type { AgentTaskRecord, ObserverComment } from '../shared/types';

export function PassageReading({
  run,
  comments,
  history,
  onRead,
  actions,
  busy = false,
}: {
  run: AgentTaskRecord;
  comments?: ObserverComment[];
  actions?: CommentActions;
  busy?: boolean;
  history: boolean;
  onRead(run: AgentTaskRecord): void;
}) {
  const { chapterLabel } = useFileNames();
  const pending = comments?.filter(commentNeedsAction).length ?? 0;
  return (
    <article
      id={'report-passage-' + run.id}
      tabIndex={-1}
      aria-label={chapterLabel(run.scope[0]) + ' · 局部检查'}
      className="passage-reading"
      data-history={history || undefined}
      data-pending={pending > 0 || undefined}
    >
      <header>
        <strong>
          {chapterLabel(run.scope[0])} ·{' '}
          {run.checkedWriterId
            ? '改动附近'
            : run.readingQuestion
            ? '选段提问'
            : run.observation === 'selection'
            ? '选段检查'
            : '随写提醒'}
        </strong>
        <small>
          {relativeTime(run.endedAt || run.startedAt)} ·{' '}
          {run.removedFiles?.includes(run.scope[0])
            ? '原稿已移走，仅供回看'
            : history
            ? '旧稿，仅供回顾'
            : '只读了局部'}
          {run.selectedOnly && ' · 未附前后文'}
        </small>
      </header>
      {run.readingQuestion && <p className="inquiry-text">你问　{run.readingQuestion}</p>}
      {run.coverage?.partial && (
        <p className="warning">抽查了 {run.coverage.ranges.length} 处，另有改动未读。需要全章判断时请精读。</p>
      )}
      {run.checkedExcerpts?.length ? (
        run.checkedExcerpts.map((row, i) => (
          <div className="checked-fragment" key={row.start}>
            <blockquote>{row.quote}</blockquote>
            <p>{row.summary}</p>
            {!history && (
              <button className="text-action" onClick={() => onRead({ ...run, readingExcerpt: row })}>
                定位第 {i + 1} 处
              </button>
            )}
          </div>
        ))
      ) : (
        <>
          {run.readingExcerpt && <blockquote>{run.readingExcerpt.quote}</blockquote>}
          <p>{run.finalMessage}</p>
          {!history && (
            <button className="text-action" onClick={() => onRead(run)}>
              {run.readingExcerpt ? '定位这句' : '回到本章'}
            </button>
          )}
        </>
      )}
      {!history && actions && comments?.length ? (
        <Disclosure
          className="spot-decisions"
          label={pending ? '处理 ' + pending + ' 条意见' : '回看这次的取舍'}
        >
          <CommentList {...actions} comments={comments} compact running={busy} />
        </Disclosure>
      ) : null}
    </article>
  );
}
