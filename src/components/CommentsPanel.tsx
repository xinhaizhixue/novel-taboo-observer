import { useFileNames } from '../lib/file-names';
import { readingPaths } from '../shared/review-state';
import { ReviewBatchControls } from './ReviewBatchControls';
import { ReadingProgress } from './RunningTime';
import { LocalReminders } from './LocalReminders';
import {
  afterOwnDecision,
  choiceVersion,
  commentFilters,
  deskStart,
  groupOf,
  inFilter,
  matchesFeedback,
  type DeskPosition,
  type FeedbackPosition,
  type Filter,
} from '../lib/feedback-navigation';
import type { ReviewBrowser } from '../lib/report-window';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CircleAlert,
  Eye,
  History,
  LoaderCircle,
  MessageSquareText,
  Play,
  Square,
} from 'lucide-react';
import { commentStatusLabel, partitionObserverComments } from '../shared/comments';
import { errorMessage } from '../lib/format';
import { Disclosure } from './Disclosure';
import { Reference } from './ReviewEvidence';
import {
  commentReferences,
  restoreEvidenceFocus,
  revealContainers,
  type EvidenceTarget,
  type TraceEvidence,
  type QuoteComparison,
  type ReviewVisit,
} from '../lib/evidence-navigation';
import type { ProofHint } from '../shared/proofreading';
import type {
  AgentTaskRecord,
  AgentAdapterInfo,
  ObserverComment,
  ReviewReport,
  WorkbenchApi,
} from '../shared/types';
import { authorDecision, decisionQuote, revisionReason } from '../shared/comment-decisions';
import { MAX_RECHECKS } from '../shared/recheck';
import { Select } from './Select';
import { Modal } from './Modal';

type Feedback = Parameters<WorkbenchApi['commentFeedback']>[0]['action'];
export interface CommentActions {
  explaining?: string;
  explanationFailure?: { id: string; error: string };
  onCancelExplanation?(): Promise<void>;
  onSelect(comment: ObserverComment, origin?: ReviewVisit, manual?: true): void;
  onRecheck?(comments: ObserverComment[]): Promise<void>;
  recheckTime?: string;
  onFeedback(comment: ObserverComment, action: Feedback, reason?: string): Promise<ObserverComment | void>;
  onRevise(comments: ObserverComment[]): Promise<void>;
}
interface Props extends CommentActions {
  comments: ObserverComment[];
  running: boolean;
  emptyReading?: string;
  target?: { id: string; nonce: number; comparison?: QuoteComparison };
  resume?: FeedbackPosition;
  onVisit?(row: ObserverComment, place: FeedbackPosition): void;
  references?: ReturnType<typeof commentReferences>;
  onReference?(target: EvidenceTarget, place: FeedbackPosition): void;
  compact?: boolean;
  historyOnly?: boolean;
  reportHashes?: ReadonlyMap<string, string | undefined>;
  acrossReports?: boolean;
  requests?: Map<string, AgentTaskRecord[]>;
}

function Discussion({ comment, history }: { comment: ObserverComment; history?: boolean }) {
  const entries = comment.messages.filter(
    (message, index) => !(index === 0 && message.source === 'observer' && message.body === comment.summary)
  );
  const visible = history ? entries.slice(0, -1) : entries;
  if (!visible.length) return null;
  const decision = authorDecision(comment);
  return (
    <Disclosure className="comment-thread" keepMounted label={'讨论与取舍 · ' + visible.length}>
      {visible.map((message, index) => {
        const quote =
          message.decisionQuote ?? (message === decision ? decisionQuote(comment, message) : undefined);
        return (
          <div key={message.id || index}>
            {quote && quote !== comment.anchor.quote && <blockquote>当时的原句 · {quote}</blockquote>}
            <p>
              <b>{message.source === 'author' ? '我' : message.source === 'system' ? '工作台' : '审阅'}</b>
              {message.body}
            </p>
          </div>
        );
      })}
    </Disclosure>
  );
}

export function CommentList({
  comments,
  running,
  emptyReading,
  explaining,
  explanationFailure,
  onCancelExplanation,
  resume,
  target = resume ? { id: resume.id, nonce: 0 } : undefined,
  onVisit,
  references,
  onReference,
  compact,
  historyOnly,
  reportHashes,
  acrossReports,
  requests,
  onSelect,
  onFeedback,
  onRevise,
  onRecheck,
  recheckTime,
}: Props) {
  const { chapterLabel } = useFileNames();
  const {
    actionable,
    history: past,
    awaitingReview,
  } = useMemo(() => partitionObserverComments(comments), [comments]);
  const isDeferred = (row: ObserverComment) =>
    row.status === 'deferred' && (!row.version || row.version === 'current');
  const deferred = past.filter(isDeferred);
  const history = past.filter((row) => !isDeferred(row));
  const [chosen, setChosen] = useState<ReadonlyMap<string, string>>(() => resume?.choices ?? new Map());
  const [limits, setLimits] = useState<Record<string, number>>(() => resume?.limits ?? {});
  // The sidebar may mount for the old chapter before its recovery-history
  // lookup resolves. Apply each return bookmark once, even if it arrives
  // after mount. Reopening the sidebar must not undo a later manual choice.
  const restored = useRef(resume);
  useLayoutEffect(() => {
    if (!resume || restored.current === resume) return;
    restored.current = resume;
    setChosen(resume.choices);
    setLimits(resume.limits);
  }, [resume]);
  const visit = (row: ObserverComment, control: FeedbackPosition['control']) => {
    if (onVisit) onVisit(row, { id: row.id, control, limits, choices: chosen });
    else if (control === 'locate' && row.status === 'accepted') onSelect(row, undefined, true);
    else onSelect(row);
  };
  const corroboration = (row: ObserverComment) => {
    const entry = references?.get(row.id);
    if (!entry) return null;
    const { source, report } = entry;
    const trace: TraceEvidence | undefined = onReference
      ? (target) =>
          onReference(target, { id: row.id, control: 'title', point: target.point, limits, choices: chosen })
      : undefined;
    return (
      <Disclosure
        keepMounted
        className="comment-sources"
        label={
          <>
            {report.stale ? '审阅时的原文' : '对照原文'} · {source.evidence.length} 处
          </>
        }
      >
        {source.evidence.map((item, i) => {
          const point = 'support-' + report.id + '-' + row.id + '-' + i;
          return <Reference key={point} {...{ report, point, item }} onTrace={trace} />;
        })}
      </Disclosure>
    );
  };
  const page = 20;
  // A link from a report must still reach an old comment beyond the initial page.
  const visible = (key: string, rows: ObserverComment[]) => {
    const first = rows.slice(0, limits[key] ?? page);
    if (target && !first.some((row) => row.id === target.id)) {
      const linked = rows.find((row) => row.id === target.id);
      if (linked) first.unshift(linked);
    }
    return first;
  };
  const more = (key: string, rows: ObserverComment[]) => {
    const remaining = rows.length - visible(key, rows).length;
    return (
      remaining > 0 && (
        <button
          className="comment-more"
          onClick={() => setLimits((prev) => ({ ...prev, [key]: (prev[key] ?? page) + page }))}
        >
          再看 {Math.min(remaining, page)} 条 · 还有 {remaining} 条
        </button>
      )
    );
  };
  const showing = visible('open', actionable);
  // Never include unseen pages or combine different chapters. The grouping
  // stays next to its exact list, including when the author filters the desk.
  const byChapter = new Map<string, ObserverComment[]>();
  for (const row of visible('awaiting', awaitingReview)) {
    const path = row.anchor.filePath;
    const group = byChapter.get(path);
    if (group) group.push(row);
    else byChapter.set(path, [row]);
  }
  const groups: ObserverComment[][] = [];
  for (const rows of byChapter.values()) {
    for (let i = 0; i < rows.length; i += MAX_RECHECKS) groups.push(rows.slice(i, i + MAX_RECHECKS));
  }
  const marked = showing.filter((row) => chosen.get(row.id) === choiceVersion(row));
  const selectedIds = new Set(marked.map((row) => row.id));
  const selectedAll = marked.length === showing.length;
  const selectionChanged = marked.length !== chosen.size;
  // An accepted opinion may be for the author's own revision. The only
  // batch that can be prepared is the one visibly checked on this page.
  const accepted = showing.filter((row) => row.status === 'accepted');
  const pick = (rows: ObserverComment[]) => setChosen(new Map(rows.map((row) => [row.id, choiceVersion(row)])));
  const chapterCount = new Set(marked.map((row) => row.anchor.filePath)).size;
  const canBatch = marked.length > 0 && !selectionChanged;
  const batchLabel = '一起改 ' + marked.length + ' 处';
  const batchScope = chapterCount > 1 ? chapterCount + ' 章共 ' + marked.length + ' 处' : marked.length + ' 处';
  const sameAsAccepted = marked.length === accepted.length && accepted.every((row) => selectedIds.has(row.id));
  const toggle = (row: ObserverComment, checked: boolean) => {
    const next = new Map(marked.map((item) => [item.id, choiceVersion(item)]));
    if (checked) next.set(row.id, choiceVersion(row));
    else next.delete(row.id);
    setChosen(next);
  };
  type Decision = 'accept' | 'reject' | 'defer' | 'intentional';
  const labels: Record<Decision, string> = {
    accept: '采纳理由',
    reject: '不采纳',
    defer: '稍后处理',
    intentional: '有意保留',
  };
  const [decision, setDecision] = useState<{ comment: ObserverComment; action: Decision } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!target || !root.current) return;
    const item = Array.from(root.current.querySelectorAll<HTMLElement>('[data-comment]')).find(
      (item) => item.dataset.comment === target.id
    );
    if (!item) return;
    revealContainers(item, root.current);
    if (
      resume?.point &&
      Array.from(item.querySelectorAll<HTMLElement>('[data-evidence]')).some(
        (el) => el.dataset.evidence === resume.point
      )
    ) {
      restoreEvidenceFocus(item, resume.point);
      return;
    }
    if (resume) {
      const button =
        (resume.control === 'locate' && item.querySelector<HTMLButtonElement>('[data-locate]')) ||
        item.querySelector<HTMLButtonElement>('.comment-locate,.history-title');
      button?.focus({ preventScroll: true });
    }
    const frame = requestAnimationFrame(() => item.scrollIntoView?.({ block: 'center' }));
    return () => cancelAnimationFrame(frame);
  }, [target?.nonce, target?.id, resume]);

  // A disabled button loses focus in Chromium. Keep the author's place only
  // if nothing else took focus while waiting for the acknowledgement.
  const previousDecision = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (busy) return;
    const button = previousDecision.current;
    previousDecision.current = null;
    if (button?.isConnected && document.activeElement === document.body) button.focus({ preventScroll: true });
  }, [busy]);
  const run = async (action: () => Promise<void>, success = '') => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      await action();
      setDecision(null);
      setMessage(success);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const feedback = (comment: ObserverComment, action: Feedback, reason?: string) =>
    run(
      async () => {
        const receipt = await onFeedback(comment, action, reason);
        if (receipt && action !== 'review' && action !== 'explain')
          setChosen((current) => afterOwnDecision(current, comment, receipt));
      },
      action === 'accept'
        ? reason
          ? '采纳理由已保存。选中这条改稿时会带上你的要求。'
          : '已采纳，待修改。可以自行改稿或交给助手。'
        : action === 'undo'
        ? '已撤回选择。'
        : action === 'defer'
        ? acrossReports
          ? '已暂缓。可在「稍后处理」中继续。'
          : '已暂缓。可在下方继续处理。'
        : ['reject', 'intentional'].includes(action)
        ? acrossReports
          ? '已记录。可在「历史取舍」中撤回。'
          : '已记录。可在下方历史撤回。'
        : ''
    );
  const revisionHistory = (id: string) =>
    requests?.get(id)?.map((run) => (
      <Disclosure
        className="revision-request"
        key={run.id}
        keepMounted
        label={
          (run.revisionNote ? '作者补充要求' : '修订要求与原意见') +
          ' · ' +
          (run.state === 'completed' ? '已交付' : '曾发起')
        }
      >
        <p tabIndex={0}>{run.revisionNote || run.objective}</p>
      </Disclosure>
    ));
  const comparison = (comment: ObserverComment) => {
    const current = target?.id === comment.id ? target.comparison : undefined;
    if (!current) return;
    return (
      <div className="comment-current">
        <strong>{current.message}</strong>
        {current.text !== undefined && <blockquote>{current.text || '两侧文字之间已无内容'}</blockquote>}
      </div>
    );
  };
  const historyCard = (comment: ObserverComment) => (
    <article
      key={comment.id}
      data-comment={comment.id}
      className={'archived-comment' + (target?.id === comment.id ? ' highlighted' : '')}
    >
      {compact && <small>{chapterLabel(comment.anchor.filePath)}</small>}
      <button className="history-title" onClick={() => visit(comment, 'title')}>
        {comment.summary}
      </button>
      <small>
        {comment.version === 'needs-review'
          ? comment.otherChapterChanged
            ? '旧意见待核实 · 本章没改，联读的其他章节有改动'
            : '旧意见待核实'
          : comment.pastRecheck
          ? comment.pastRecheck.result === 'resolved' ? '旧稿已解决' : '旧稿已不适用'
          : comment.version === 'historical' &&
            ['open', 'accepted', 'partial', 'unresolved'].includes(comment.status)
          ? comment.anchor.snapshotHash && reportHashes?.get(comment.anchor.filePath) === comment.anchor.snapshotHash
            ? '同稿早期意见'
            : reportHashes?.get(comment.anchor.filePath) && comment.anchor.snapshotHash ? '来自旧稿' : '早期意见'
          : commentStatusLabel(comment.status)}
      </small>
      {comment.originalQuote && comment.originalQuote !== comment.anchor.quote && (
        <>
          <small>提出时</small>
          <blockquote>{comment.originalQuote}</blockquote>
          <small>复查时</small>
        </>
      )}
      <blockquote>{comment.anchor.quote}</blockquote>
      {comparison(comment)}
      {revisionHistory(comment.id)}
      <p>{comment.messages.at(-1)?.body || comment.evidence}</p>
      {comment.pastRecheck && (
        <Disclosure label="上次复查依据 · 本版未复查这条" className="past-proof">
          <blockquote>{comment.pastRecheck.quote}</blockquote>
          <p>{comment.pastRecheck.reason}</p>
        </Disclosure>
      )}
      {corroboration(comment)}
      <Discussion comment={comment} history />
      {!historyOnly && (
        <div className="comment-actions">
          {comment.version === 'needs-review' && (
            <button disabled={running || busy} onClick={() => feedback(comment, 'review')}>
              复查这条
            </button>
          )}
          {['rejected', 'intentional', 'deferred'].includes(comment.status) && (
            <>
              {isDeferred(comment) && (
                <button disabled={busy} onClick={() => feedback(comment, 'accept')}>
                  现在采纳
                </button>
              )}
              <button disabled={busy} onClick={() => feedback(comment, 'undo')}>
                撤回决定
              </button>
              <button
                onClick={() =>
                  setDecision({
                    comment,
                    action:
                      comment.status === 'rejected'
                        ? 'reject'
                        : comment.status === 'deferred'
                        ? 'defer'
                        : 'intentional',
                  })
                }
              >
                补充理由
              </button>
            </>
          )}
        </div>
      )}
    </article>
  );
  if (historyOnly)
    return (
      <div ref={root} className="history-only">
        {visible('report', comments).map(historyCard)}
        {more('report', comments)}
      </div>
    );
  return (
    <div ref={root} className={'comment-list' + (compact ? ' compact' : '')}>
      {selectionChanged && (
        <div className="feedback-receipt" role="status">
          已选意见或原文有变化，请重新核对勾选。
          <button onClick={() => pick(marked)}>{marked.length ? '只保留仍适用的勾选' : '清除失效勾选'}</button>
        </div>
      )}
      {actionable.length > 0 && (
        <div className="comment-batch" data-marked={!!marked.length && !selectionChanged}>
          <span role="status">
            {!marked.length
              ? actionable.length + ' 条待处理'
              : '已选 ' + marked.length + ' 处' + (chapterCount > 1 ? ' · ' + chapterCount + ' 章' : '')}
          </span>
          {accepted.length > 0 && accepted.length < showing.length && !sameAsAccepted && (
            <button disabled={busy} onClick={() => pick(accepted)}>
              只选已采纳 {accepted.length} 条
            </button>
          )}
          {actionable.length > 1 && (
            <button disabled={busy} onClick={() => pick(selectedAll ? [] : showing)}>
              {selectedAll
                ? '取消全选'
                : showing.length === actionable.length
                ? '全选'
                : '选中显示的 ' + showing.length + ' 条'}
            </button>
          )}
          {canBatch && (
            <button className="primary" aria-label={batchLabel}
              disabled={busy} onClick={() => void run(() => onRevise(marked))}>
              {batchLabel}
            </button>
          )}
        </div>
      )}
      {error && !decision && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="feedback-receipt" role="status">
          {message}
        </p>
      )}
      {showing.map((comment) => (
        <article
          key={comment.id}
          data-comment={comment.id}
          className={
            'comment-card severity-' + comment.severity + (target?.id === comment.id ? ' highlighted' : '')
          }
        >
          <div className="comment-meta">
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={selectedIds.has(comment.id)}
                onChange={(e) => toggle(comment, e.target.checked)}
                aria-label={'合并修订 ' + comment.summary}
              />
              {compact && chapterLabel(comment.anchor.filePath) + ' · '}
              {comment.issueType}
            </label>
            <b>
              {comment.status === 'open'
                ? { suggestion: '建议', warning: '注意', blocking: '优先处理' }[comment.severity]
                : commentStatusLabel(comment.status)}
            </b>
          </div>
          <button className="comment-locate" onClick={() => visit(comment, 'title')}>
            <strong>{comment.summary}</strong>
            <blockquote>{comment.anchor.quote}</blockquote>
          </button>
          {comparison(comment)}
          <p>{comment.evidence}</p>
          {corroboration(comment)}
          {revisionHistory(comment.id)}
          <p className="suggested-action">{comment.suggestedAction}</p>
          {explanationFailure?.id === comment.id && !comment.explanation && (
            <p role="alert" className="form-error">
              未能解释这条意见。{explanationFailure.error} 核对后可以再点“请解释”。
            </p>
          )}
          {comment.explanation && (
            <Disclosure
              key={comment.explanation.id}
              className="comment-thread explanation"
              defaultOpen
              label="这条意见的解释"
            >
              {!!comment.explanation.evidenceCount && (
                <small>已参考 {comment.explanation.evidenceCount} 处原文旁证</small>
              )}
              {comment.explanation.quote !== comment.anchor.quote && (
                <blockquote>{comment.explanation.quote}</blockquote>
              )}
              <p>{comment.explanation.body}</p>
            </Disclosure>
          )}
          <Discussion comment={comment} />
          <div className="comment-actions">
            <button
              className={comment.status === 'accepted' ? undefined : 'adopt'}
              disabled={busy}
              onClick={(event) => {
                previousDecision.current = event.currentTarget;
                void feedback(comment, comment.status === 'accepted' ? 'undo' : 'accept');
              }}
            >
              {comment.status === 'accepted' ? (
                '撤回采纳'
              ) : (
                <>
                  <Check size={13} />
                  采纳
                </>
              )}
            </button>
            <button
              className={comment.status === 'accepted' ? 'adopt' : undefined}
              data-locate
              onClick={() => visit(comment, 'locate')}
            >
              {comment.status === 'accepted' ? '我来改' : '定位原句'}
            </button>
            <button disabled={busy} onClick={() => void run(() => onRevise([comment]))}>
              {chosen.size && (chosen.size > 1 || !selectedIds.has(comment.id)) ? '只改这一条' : '交给助手改'}
            </button>
            {canBatch && marked.length > 1 && selectedIds.has(comment.id) && (
              <button className="adopt" disabled={busy} onClick={() => void run(() => onRevise(marked))}>
                {'交给助手改勾选的 ' + batchScope}
              </button>
            )}
            <button
              title="重新精读本章，逐项核对。新精读调用两次。"
              disabled={busy || running}
              onClick={() => feedback(comment, 'review')}
            >
              改后复查
            </button>
            {explaining === comment.id ? (
              <>
                <span role="status">正在解释这条意见…</span>
                {compact && onCancelExplanation && (
                  <button onClick={() => void onCancelExplanation()}>停止解释</button>
                )}
              </>
            ) : (
              !comment.explanation && (
                <button
                  title="只解释这条意见，会核对当前有效的原文旁证。调用一次，不改稿。"
                  disabled={busy || running}
                  onClick={() => feedback(comment, 'explain')}
                >
                  请解释
                </button>
              )
            )}
            <div className="decision-alternatives" role="group" aria-label="其他处理方式">
              {(Object.keys(labels) as Decision[])
                .filter((action) => action !== 'accept' || comment.status === 'accepted')
                .map((action) => (
                  <button
                    key={action}
                    disabled={busy}
                    onClick={() => {
                      setError('');
                      setDecision({ comment, action });
                    }}
                  >
                    {labels[action]}
                  </button>
                ))}
            </div>
          </div>
        </article>
      ))}
      {more('open', actionable)}
      {!!awaitingReview.length && (
        <Disclosure className="past-feedback" defaultOpen keepMounted label={'旧意见待核实 · ' + awaitingReview.length}>
          <p>尚无这些意见在当前稿的明确结论。每章先读正文再核对资料，新精读调用两次。{recheckTime}</p>
          {groups.map((rows) => (
            <section
              className="recheck-group"
              key={rows[0].id}
              aria-label={chapterLabel(rows[0].anchor.filePath) + '待核实意见'}
            >
              {onRecheck && rows.length > 1 && (
                <header>
                  <span>{chapterLabel(rows[0].anchor.filePath)}</span>
                  <button disabled={running || busy} onClick={() => void run(() => onRecheck(rows))}>
                    一起复查这 {rows.length} 条
                  </button>
                </header>
              )}
              {rows.map(historyCard)}
            </section>
          ))}
          {more('awaiting', awaitingReview)}
        </Disclosure>
      )}
      {!!deferred.length && (
        <section className="deferred-comments">
          <h4>稍后处理 · {deferred.length}</h4>
          {visible('deferred', deferred).map(historyCard)}
          {more('deferred', deferred)}
        </section>
      )}
      {!!history.length && (
        <Disclosure
          className="past-feedback"
          defaultOpen={acrossReports && !actionable.length}
          keepMounted
          label={<><History size={14} /> 处理记录与旧稿 · {history.length}</>}
        >
          {visible('past', history).map(historyCard)}
          {more('past', history)}
        </Disclosure>
      )}
      {!compact && !running && !actionable.length && !deferred.length && !awaitingReview.length && (
        <div className="panel-empty">
          <MessageSquareText size={23} />
          <b>当前章节没有待处理意见</b>
          <span>{emptyReading ?? '审改页可查看审阅进度、检查依据和资料缺口。'}</span>
        </div>
      )}
      {decision && (
        <Modal title={labels[decision.action]} locked={busy} onClose={() => setDecision(null)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const reason = String(new FormData(event.currentTarget).get('reason') || '').trim();
              if (decision.action === 'accept' && !reason) {
                setError('请写下采纳理由，或取消以保持原样。');
                return;
              }
              void feedback(decision.comment, decision.action, reason);
            }}
          >
            <p className="modal-lead">{decision.comment.summary}</p>
            <label>
              {decision.action === 'accept'
                ? '为什么采纳，改到什么程度？（仅用于这部作品）'
                : '理由（选填，仅用于这部作品）'}
              <textarea
                name="reason"
                autoFocus
                disabled={busy}
                required={decision.action === 'accept'}
                defaultValue={
                  decision.action === 'accept'
                    ? revisionReason(decision.comment)?.replace(/^接受建议[：:]\s*/u, '')
                    : undefined
                }
                placeholder={
                  decision.action === 'accept'
                    ? '例如，换了说话人容易读岔。点明一次就好。'
                    : '这次想保留什么，为什么？'
                }
              />
            </label>
            {error && <p className="form-error">{error}</p>}
            <div className="modal-actions">
              <button type="button" disabled={busy} onClick={() => setDecision(null)}>
                取消
              </button>
              <button className="primary" disabled={busy} type="submit">
                {decision.action === 'accept' ? '保存理由' : labels[decision.action]}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

/** The unit of a revision is an author's selection, which may span several independent readings. */
export function FeedbackDesk(
  props: Props & {
    runs?: AgentTaskRecord[];
    browser?: ReviewBrowser;
    back?: DeskPosition;
    reports?: ReviewReport[];
    onTrace?: TraceEvidence;
    earlierOpinions?: boolean;
  }
) {
  const references = useMemo(() => commentReferences(props.reports ?? []), [props.reports]);
  const requests = useMemo(() => {
    const index = new Map<string, AgentTaskRecord[]>();
    for (const run of props.runs ?? []) {
      if (run.role !== 'writer' || !run.commentIds?.length) continue;
      for (const id of run.commentIds) {
        const entries = index.get(id) ?? [];
        entries.push(run);
        index.set(id, entries);
      }
    }
    return index;
  }, [props.runs]);
  const [back, setBack] = useState(props.back);
  const [start] = useState(() => deskStart(props.comments, requests, back));
  const [filter, setFilter] = useState<Filter>(start.filter);
  const [query, setQuery] = useState(start.query);
  const { counts, rows } = useMemo(() => {
    const counts: Record<Filter, number> = { all: 0, current: 0, later: 0, accepted: 0, verify: 0, past: 0 };
    const key = query.trim().toLowerCase();
    const rows = props.comments.filter((row) => {
      if (!matchesFeedback(row, key, requests.get(row.id))) return false;
      counts.all++;
      const group = groupOf(row);
      counts[group]++;
      if (group === 'accepted') counts.current++;
      return inFilter(filter, group);
    });
    return { counts, rows };
  }, [filter, query, props.comments, requests]);
  const nextFilter = counts.current
    ? 'current'
    : counts.verify
    ? 'verify'
    : counts.later
    ? 'later'
    : counts.past
    ? 'past'
    : undefined;
  return (
    <div className="feedback-desk" role="region" aria-label="跨报告处理意见">
      <div className="feedback-tools">
        <Select
          aria-label="筛选意见"
          value={filter}
          onChange={(event) => {
            setBack(undefined);
            setFilter(event.target.value as Filter);
          }}
        >
          {(Object.keys(commentFilters) as Filter[]).map((key) => (
            <option key={key} value={key}>
              {commentFilters[key]} · {counts[key]}
            </option>
          ))}
        </Select>
        <input
          type="search"
          aria-label="搜索意见"
          placeholder="搜章节、原文、意见或取舍理由"
          value={query}
          onChange={(event) => {
            setBack(undefined);
            setQuery(event.target.value);
          }}
        />
      </div>
      {props.earlierOpinions && rows.length > 0 && (
        <p className="feedback-receipt" role="status">
          本轮还在读。这里列出的是此前的意见。
        </p>
      )}
      {!rows.length && (
        <div className="review-empty" role="status">
          {query && !counts.all
            ? '没有找到相关意见。'
            : props.earlierOpinions && !counts.all
            ? '本轮还在读，结束后会显示结果。'
            : '这个筛选下没有意见。'}
          {nextFilter && (
            <button
              className="text-action"
              onClick={() => {
                setBack(undefined);
                setFilter(nextFilter);
              }}
            >
              {'查看 ' +
                counts[nextFilter] +
                ' 条' +
                (nextFilter === 'verify' ? '待核实' : commentFilters[nextFilter])}
            </button>
          )}
        </div>
      )}
      {/* Keep the decision receipt mounted if the last match just left this filter. */}
      <CommentList
        key={JSON.stringify([filter, query])}
        {...props}
        onVisit={
          props.browser
            ? (row, place) => props.onSelect(row, { desk: { ...place, filter, query }, browser: props.browser })
            : undefined
        }
        references={references}
        onReference={
          props.onTrace
            ? (target, place) =>
                props.onTrace?.({ ...target, desk: { ...place, filter, query }, browser: props.browser })
            : undefined
        }
        resume={back}
        requests={requests}
        acrossReports
        compact
        comments={rows}
      />
    </div>
  );
}

export function CommentsPanel(
  props: Props & {
    hints?: ProofHint[];
    onLocate?(hint: ProofHint): void;
    spot?: AgentTaskRecord;
    onAskSelection?(id:string):void;
    inline?: 'local' | 'model' | 'manual';
    hasChapter?: boolean;
    readingTask?: AgentTaskRecord;
    readingReport?: ReviewReport;
    activeBatch?: import('../shared/types').BatchProgress;
    canCancel: boolean;
    canAnalyze: boolean;
    error: string | null;
    active: boolean;
    count: number;
    budget: number;
    agents: AgentAdapterInfo[];
    adapter: AgentAdapterInfo['id'];
    onAdapter(value: AgentAdapterInfo['id']): void;
    onToggle(): void;
    onConnection?(): void;
    onAnalyze(): void;
    onTryReading?(lens:'reader'|'editor'):void;
    onCancel(): void;
    onBoundary?(): void;
    onReview(): void;
  }
) {
  const reading =
    props.readingReport?.status === 'running' ? new Set(readingPaths(props.readingReport)) : undefined;
  const available = props.agents.some((agent) => agent.id === props.adapter && agent.available);
  return (
    <div className="panel-content comments-panel">
      <div className="observer-control">
        <div>
          <span className={'pulse ' + (props.active ? 'on' : '')} />
          <div>
            <b>随写检查{props.active ? '已开启' : '已关闭'}</b>
            <small>
              {props.inline === 'manual'
                ? '当前设置仅手动'
                : props.inline === 'local'
                ? '本机检查重复文字、引号和草稿标记'
                : props.active
                ? '本次会话 ' + props.count + '/' + props.budget + ' 次'
                : '开启后会发送改动片段'}
            </small>
          </div>
        </div>
        <button disabled={props.inline === 'manual' && !props.active} onClick={props.onToggle}>
          {props.active ? (
            <>
              <Square size={14} />
              关闭
            </>
          ) : (
            <>
              <Play size={14} />
              开启
            </>
          )}
        </button>
      </div>
      <LocalReminders hints={props.hints ?? []} locate={props.onLocate} />
      <div className="reading-response" role="region" aria-label="最近的试读或局部检查">
      {props.spot && !props.running && (
        <section className="inline-notes">
          <b role="status">{props.error && '上次完成 · '}{props.spot.objective} · {props.spot.readingLens?'只读本章，未核对前文':props.spot.selectedOnly?'仅选段，未附前后文':'仅针对局部'}</b>
          {props.spot.readingQuestion&&<p className="inquiry-text">你问　{props.spot.readingQuestion}</p>}
          {props.spot.coverage?.partial && <p>只抽查了部分改动。需要全章判断时请精读。</p>}
          {props.spot.checkedExcerpts?.length ? (
            props.spot.checkedExcerpts.map((row) => (
              <button key={row.start} onClick={() => props.onLocate?.({ ...row, reason: row.summary })}>
                <q>{row.quote}</q>
                {row.summary}
              </button>
            ))
          ) : (
            <>
              {props.spot.readingExcerpt && <blockquote>{props.spot.readingExcerpt.quote}</blockquote>}
              <p>{props.spot.finalMessage}</p>
              {(props.spot.readingExcerpt || props.spot.readingRange) && <div className="spot-actions">
                {props.spot.readingExcerpt && props.onLocate && <button className="text-action" onClick={()=>{const row=props.spot?.readingExcerpt;if(row)props.onLocate?.({...row,reason:props.spot?.finalMessage??''});}}>定位这句</button>}
                {props.spot.readingRange && !props.spot.readingLens && !props.spot.checkedWriterId && props.onAskSelection && <button className="text-action" disabled={props.running} onClick={()=>props.onAskSelection?.(props.spot!.id)}>就原选段再问</button>}
              </div>}
            </>
          )}
        </section>
      )}
      </div>
      <Select
        aria-label="审阅助手"
        className="observer-adapter"
        value={props.adapter}
        onChange={(e) => props.onAdapter(e.target.value as AgentAdapterInfo['id'])}
      >
        {props.agents.map((agent) => (
          <option key={agent.id} value={agent.id} disabled={!agent.available}>
            {agent.name}
            {agent.available ? '' : '（不可用）'}
          </option>
        ))}
      </Select>
      {props.error && !props.comments.some((row) => row.id === props.explanationFailure?.id) && (
        <div className="observer-run-error">
          <CircleAlert size={14} />
          <span>
            <b>检查未完成</b>
            {props.error}
          </span>
        </div>
      )}
      {props.running && (
        <ReadingProgress
          record={props.readingTask}
          report={props.readingReport}
          batch={props.activeBatch}
          explaining={props.explaining}
        />
      )}
      {props.onTryReading && !props.running && props.canAnalyze && available && (
        <div className="quick-reading" role="group" aria-label="试读本章">
          <button type="button" onClick={()=>props.onTryReading?.('reader')}>读者试读</button>
          <button type="button" onClick={()=>props.onTryReading?.('editor')}>编辑试读</button>
          <small>只读本章 · 各一次请求 · 上限 6,000 字符</small>
        </div>
      )}
      {props.running && props.activeBatch ? (
        <ReviewBatchControls
          progress={props.activeBatch}
          sidebar
          disabled={!props.canCancel}
          onStop={props.onCancel}
          onBoundary={props.onBoundary}
        />
      ) : (
        <button
          className={'manual-check ' + (props.running ? 'is-cancel' : '')}
          disabled={props.running ? !props.canCancel : !props.canAnalyze || !available}
          onClick={props.running ? props.onCancel : props.onAnalyze}
        >
          {props.running ? (
            props.canCancel ? (
              <>
                <Square size={15} />
                {props.explaining ? '停止解释' : '停止本次检查'}
              </>
            ) : (
              <>
                <LoaderCircle className="spin" size={15} />
                准备中
              </>
            )
          ) : (
            <>
              <Eye size={15} />
              {props.canAnalyze
                ? available
                  ? '精读当前章节'
                  : '连接助手后可精读'
                : props.hasChapter
                ? '写下正文后可精读'
                : '打开正文章节后可精读'}
            </>
          )}
        </button>
      )}
      {!props.running && props.onConnection && (!available || props.error) && (
        <button className="review-link" onClick={props.onConnection}>
          检查连接
        </button>
      )}
      <button className="review-link" onClick={props.onReview}>
        查看审阅与修订记录
      </button>
      {reading &&
        props.comments.some((row) => row.version !== 'historical' && reading.has(row.anchor.filePath)) && (
          <p role="status" className="feedback-receipt">
            本轮还在读。下方是此前的意见。
          </p>
        )}
      {props.hasChapter || props.comments.length ? (
        <CommentList {...props} />
      ) : (
        <div className="panel-empty">
          <b>还没有选中章节</b>
          <span>从目录打开一章，或去审改页选择范围。</span>
        </div>
      )}
    </div>
  );
}
