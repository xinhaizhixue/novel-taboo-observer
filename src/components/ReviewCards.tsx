import { useFileNames } from '../lib/file-names';
import { Disclosure } from './Disclosure';
import { previewEnds } from '../shared/prose-break';
import { reusableReading, sameDraftQuestions } from '../shared/reused-reading';
import { reportCanBeReturned } from '../shared/author-revision';
import { viewScope } from '../shared/work-scope';
import { useEffect, useState } from 'react';
import { BookOpen, Check, ChevronRight } from 'lucide-react';
import { CommentList, type CommentActions } from './CommentsPanel';
import { ReviewEvidence, Reference } from './ReviewEvidence';
import { matchedQuote, type ReviewBrowser } from '../lib/report-window';
import { revisionReadings } from '../lib/revision-readings';
import { commentReferences, type ReviewBookmark, type TraceEvidence } from '../lib/evidence-navigation';
import { DIRECTIONS_MATERIAL, STORY_FACTS_MATERIAL, readingPaths, revisedBasis } from '../shared/review-state';
import { recheckLabel } from '../shared/recheck';
import { deliveryState, type DeliveryIndex } from '../shared/delivery-state';
import { errorMessage, relativeTime } from '../lib/format';
import { type ReturnReading } from './AuthorRevisionDialog';
import type { AgentTaskRecord, ProjectState, ReviewReport } from '../shared/types';

export interface ReviewCardOptions {
  project: ProjectState;
  actions: CommentActions;
  onTrace?: TraceEvidence;
  browser?: ReviewBrowser;
  back?: ReviewBookmark;
  onOpen(file: string): void;
  onCompare(run: AgentTaskRecord): void;
  onRefresh(): Promise<void>;
}
export const statuses = {
  running: '审阅中',
  findings: '有意见',
  clear: '未发现实质问题',
  incomplete: '有检查缺口',
  failed: '未完成',
  cancelled: '已停止',
};

export function Delivery({
  run,
  options,
  review,
  comparison,
  restoreComparison,
  busy,
  index,
  showSource,
}: {
  showSource: (id: string) => void;
  index: DeliveryIndex;
  run: AgentTaskRecord;
  options: ReviewCardOptions;
  review: (path: string) => void;
  comparison?: { chapter: string; path: string; invalid: boolean };
  restoreComparison?: { path: string; select: () => void };
  busy: boolean;
}) {
  const { chapterLabel } = useFileNames();
  const { project, onCompare, onRefresh, onOpen } = options;
  const state = deliveryState(project, run, index);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { pending } = state;
  // A quick recheck after editing may have covered the brief without the
  // earlier chapter. A deliberate second selection must keep the brief too.
  const edited = state.changed && run.changedFiles.length === 1 ? run.changedFiles[0] : undefined;
  const previous = edited && index.readings.get(edited)?.earlierReference;
  const reviewPath = pending[0] ?? (
    edited && comparison?.chapter === edited && comparison.path !== previous ? edited : undefined
  );
  const paired = comparison && comparison.chapter === reviewPath ? comparison : undefined;
  const preview = run.objective.length > 100 && !confirm ? previewEnds(run.objective) : undefined;
  const signature = JSON.stringify([
    state.hashes,
    state.reportIds,
    state.basisChanged,
    state.open.map((item) => [item.id, item.updatedAt]),
    state.deferred.map((item) => item.id),
  ]);
  useEffect(() => {
    setConfirm(false);
  }, [signature]);
  const accept = async () => {
    if (!state.canDecide || saving) return;
    if ((!state.complete || state.objections) && !confirm) {
      setConfirm(true);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await window.workbench.acceptDelivery({
        ...viewScope(project),
        runId: run.id,
        hashes: state.hashes,
        reportIds: state.reportIds,
        authorOnly: !state.complete,
      });
      await onRefresh();
      setConfirm(false);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="delivery-item" data-stage={state.accepted ? 'accepted' : state.closed ? 'past' : 'decide'}>
      <div>
        <b>{run.changedFiles.map(chapterLabel).join('、')}</b>
        <span>{state.label}</span>
      </div>
      {state.closed && <small>仅供对照。当前稿的审阅与意见请看下方记录。</small>}
      {!state.closed && state.changed && !state.accepted && (
        <small>正文在交付后有改动，以下操作以现在保存的内容为准。</small>
      )}
      {state.spotError && <p className="form-error">{state.spotError}</p>}
      {preview ? (
        <Disclosure
          className="delivery-brief"
          label={
            <>
              <span>完整要求</span>　{preview.first}…{preview.last}
            </>
          }
        >
          <p className="brief-original">{run.objective}</p>
        </Disclosure>
      ) : (
        <p className="brief-original">{run.objective}</p>
      )}
      <div className="delivery-actions">
        <button onClick={() => onOpen(run.changedFiles[0])}>
          <BookOpen size={14} />
          顺读正文
        </button>
        {run.authorReviewId && (
          <button onClick={() => showSource(run.authorReviewId!)}>查看退改前的报告</button>
        )}
        {run.deliveryHashes && <button onClick={() => onCompare(run)}>比较本轮改动</button>}
        {state.canDecide && edited && restoreComparison && (!state.complete || !previous) && (
          <button disabled={busy} onClick={restoreComparison.select}>
            再选交稿时的对照章 · {chapterLabel(restoreComparison.path)}
          </button>
        )}
        {state.canDecide && reviewPath && (
          <button disabled={busy || paired?.invalid} onClick={() => review(reviewPath)}>
            {state.basisChanged ? '按新资料核对' : state.read ? '核对本轮要求' : '复查'}{' '}
            {chapterLabel(reviewPath)}
            {paired?.invalid ? ' · 请更换或清除对照章' :
              (paired ? ' · 另对照' + chapterLabel(paired.path) : '') + ' · 最多调用 2 次'}
          </button>
        )}
        {state.canDecide && !confirm && (
          <button
            className={state.complete && !state.objections ? 'primary' : ''}
            disabled={busy || saving}
            onClick={accept}
          >
            <Check size={14} />
            {state.complete ? '我已读完，确认这版' : '由我自行审稿'}
          </button>
        )}
        {state.accepted && (
          <button onClick={() => onOpen(run.changedFiles.at(-1)!)}>
            继续写作
            <ChevronRight size={13} />
          </button>
        )}
      </div>
      {confirm && state.canDecide && (
        <div className="review-confirm">
          <p>
            {state.complete
              ? state.deferred.length
                ? '还有暂缓意见，确认后仍保留记录。'
                : '审阅中还有意见，确认会保留这些记录。'
              : state.basisChanged
              ? '上次精读依据的设定或作者约定已更新。将记录为作者自行审稿。'
              : state.read
              ? '尚未核对本轮要求。将记录为作者自行审稿。'
              : '尚未完整复查。将单独记录为作者自行审稿。'}
            {!state.complete && '本次不调用助手。'}请确认已顺读以上 {run.changedFiles.length} 章的当前版本。
          </p>
          <button onClick={() => setConfirm(false)}>再看看</button>
          <button className="primary" disabled={saving || busy} onClick={accept}>
            确认当前版本
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </div>
  );
}

export function ReportView({
  options,
  report,
  old,
  run,
  onRecheck,
  busy,
  onReturn,
  readings,
}: {
  options: ReviewCardOptions;
  report: ReviewReport;
  old: boolean;
  run: () => void;
  onRecheck?: () => void;
  busy: boolean;
  onReturn: (target: ReturnReading) => void;
  readings: DeliveryIndex['readings'];
}) {
  const { chapterLabel, fileTitle } = useFileNames();
  const { project, actions, onOpen } = options;
  const writer = project.agentTasks.find(
    (item) => item.id === report.sourceWriterTaskId && item.role === 'writer'
  );
  const comments = project.comments.filter(
    (c) =>
      report.commentIds.includes(c.id) ||
      report.rechecks?.some(
        (row) =>
          row.commentId === c.id &&
          c.recheckReportId === report.id &&
          ['partial', 'unresolved', 'unknown'].includes(row.result)
      )
  );
  const historyOnly = old || Boolean(report.stale || report.sourceRemoved);
  const hashes = historyOnly && comments.length
    ? new Map(project.files.filter((f) => !f.unreadable).map((f) => [f.path, f.hash]))
    : undefined;
  const quote = matchedQuote(report, options.browser?.query);
  const paths = readingPaths(report);
  const updated = historyOnly ? [] : paths.filter((path) => readings.get(path)?.id !== report.id);
  const reactions = !historyOnly && !updated.length && revisionReadings(project,report,writer);
  const allowSecond =
    onRecheck &&
    !historyOnly &&
    !updated.length &&
    reusableReading(
      report,
      project.agentTasks.find((row) => row.id === report.taskId),
      project.manifest.activeWorkId
    );
  const carry = allowSecond ? sameDraftQuestions(report, comments) : [];
  const choices = ['clear', 'findings'].includes(report.status)
    ? report.coldResolutions?.filter((row) => row.decision === 'author-choice' && row.choice) ?? []
    : [];
  const names = paths.map(fileTitle);
  const scopeTitle =
    paths.length < 2
      ? fileTitle(report.primaryFile)
      : (new Set(names).size === names.length ? names : paths.map(chapterLabel)).join('、');
  return (
    <section
      id={'report-' + report.id}
      tabIndex={-1}
      aria-label={'审阅结果 ' + scopeTitle}
      className={'review-report review-' + report.status + (historyOnly ? ' review-archive' : '')}
    >
      <div className="review-report-heading">
        <h3>
          {report.attemptedCheck === 'reader'
            ? '读者试读'
            : report.attemptedCheck === 'changes'
            ? '改动片段'
            : report.scope === 'sequence'
            ? '联合审读'
            : '本章精读'}{' '}
          · {scopeTitle}
        </h3>
        <strong>
          {report.sourceRemoved ? '原稿已移走 · ' : report.stale ? '旧稿 · ' : old ? '早期记录 · ' : ''}
          {choices.length && report.status === 'clear' ? '未发现新的实质问题' : statuses[report.status]}
        </strong>
      </div>
      <small>
        {relativeTime(report.completedAt || report.createdAt)} ·{' '}
        {writer
          ? '已关联本轮写作'
          : report.batchId
          ? '分组审阅'
          : report.reusedReadingId
          ? '资料复核'
          : '独立审阅'}
        {report.batchId &&
          report.batchPlan &&
          Number.isSafeInteger(report.batchPlan.ordinal) &&
          Number.isSafeInteger(report.batchPlan.total) &&
          ' · 本轮第 ' + report.batchPlan.ordinal + '/' + report.batchPlan.total + ' 组'}
        {report.reusedReadingId && ' · 沿用同稿首读，本轮仅复核资料'}
        {report.earlierReference && ' · 另选对照章 ' + fileTitle(report.earlierReference)}
        {choices.length > 0 && ' · 尊重作者取舍 ' + choices.length + ' 处'}
        {report.protocolVersion !== 4 ? ' · 旧版记录' : ''}
      </small>
      {!!updated.length && (
        <p className="review-superseded">
          {updated.map(chapterLabel).join('、')}已有后续审阅。以下为当时的联合判断。
        </p>
      )}
      {!!report.changedMaterials?.length && (
        <Disclosure
          className="review-updates"
          keepMounted
          label={'审阅时引用的' + report.changedMaterials.length + '份资料已更新'}
        >
          <p>
            以下判断依据当时的资料。
            {revisedBasis(report)
              ? '设定或作者约定有变化，若影响本章，可按新资料复查。'
              : report.changedMaterials.includes(DIRECTIONS_MATERIAL)
              ? '写作目标已调整。原来的阅读记录仍在，请按现在的方向判断建议是否合适。'
              : '计划或研究笔记有变化，可自行判断是否影响这段。'}
          </p>
          <ul>
            {report.changedMaterials.map((source) => (
              <li key={source}>
                {source === '.novel/manifest.json'
                  ? '作者已确认的偏好'
                  : source === DIRECTIONS_MATERIAL
                  ? '本次引用的创作目标'
                  : source === STORY_FACTS_MATERIAL
                  ? '本次引用的故事记录或原句'
                  : fileTitle(source)}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      <p className="review-summary">{report.summary}</p>
      {quote && (
        <blockquote className="matched-quote">
          <small>
            {chapterLabel(quote.filePath)} · {historyOnly ? '当时的引句' : '相关引句'}
          </small>
          {quote.quote}
        </blockquote>
      )}
      {!!report.rechecks?.length && (
        <div className="review-rechecks">
          <h4>{report.recheckTargets?.some((item) => item.sameDraft) ? '逐条复核的意见' : '上次的修改意见'}</h4>
          {report.rechecks.map((row) => (
            <article key={row.commentId}>
              <strong>{recheckLabel(report, row)}</strong>{' '}
              {report.recheckTargets?.find((item) => item.commentId === row.commentId)?.summary}
              <p>{row.reason}</p>
              {row.quote && (
                <Reference
                  report={report}
                  item={row}
                  start={row.anchor?.start}
                  point={'recheck-' + row.commentId}
                  onTrace={options.onTrace}
                />
              )}
            </article>
          ))}
        </div>
      )}
      {!!comments.length && (
        <CommentList
          {...actions}
          key={options.back?.reportId === report.id ? 'resume' : 'browse'}
          comments={comments}
          references={commentReferences([report])}
          onReference={
            options.onTrace
              ? (target, feedback) => options.onTrace?.({ ...target, feedback, browser: options.browser })
              : undefined
          }
          running={busy}
          historyOnly={historyOnly}
          reportHashes={hashes}
          compact
          resume={options.back?.reportId === report.id ? options.back.feedback : undefined}
          onVisit={(row, feedback) =>
            actions.onSelect(row, {
              reportId: report.id,
              point: '',
              feedback,
              browser: options.browser,
            })
          }
        />
      )}
      {reactions && (
        <Disclosure className="revision-readings" label="改前改后，读者惦记什么">
          <small>两次精读各自的第一遍，摘自 AI 读完{chapterLabel(report.primaryFile)}时的记录。未向它们展示另一稿，也没有让它们投票。</small>
          {[reactions.original,reactions.current].map((item,i)=>(
            <div key={item.report}>
              <b>{i ? '改后' : '改前'}</b>
              <small> · {item.paths.length===1 ? '单章' : '连读'} {item.paths.map(p=>chapterLabel(p)).join('、')} · {item.hash.slice(0,10)}</small>
              <p>{item.response}</p>
            </div>
          ))}
        </Disclosure>
      )}
      <ReviewEvidence report={report} onOpen={onOpen} onTrace={options.onTrace} comments={project.comments} />
      {report.sourceRemoved && (
        <p className="review-hint">这次审阅用过的原稿已移走，仅供回看。找回原稿后再核对。</p>
      )}
      {allowSecond && (
        <p className="review-hint">
          {report.status === 'failed' ? '第二遍未收到回复，审阅还没有完成。第一遍已完整保留。' : '本稿已完成第一遍独立阅读。'}
          可保留这次读感，用当前材料再核对一次。正文变化时会停止。
          {carry.length > 0 && <>本稿还有 {carry.length} 条待处理意见，会一并逐条核对。</>}
        </p>
      )}
      <div className="delivery-actions">
        {allowSecond && (
          <button disabled={busy} onClick={onRecheck}>
            沿用首读，只复核 · 1 次
          </button>
        )}
        {!report.sourceRemoved && report.status !== 'running' && (
          <button disabled={busy} onClick={run}>
            {report.attemptedCheck === 'changes' || report.attemptedCheck === 'reader'
              ? '改用整章精读 · 2 次'
              : historyOnly
              ? '用当前稿再读'
              : revisedBasis(report)
              ? '按新资料复查 · 2 次'
              : allowSecond
              ? '按原范围重新精读 · 2 次'
              : '按原范围重新精读'}
          </button>
        )}
        {!historyOnly && reportCanBeReturned(report) && (
          <button
            onClick={() =>
              onReturn({
                report,
                writer,
                chapter: options.browser?.chapterOnly ? options.browser.file : undefined,
              })
            }
          >
            读起来不对，退回改稿
          </button>
        )}
      </div>
    </section>
  );
}
