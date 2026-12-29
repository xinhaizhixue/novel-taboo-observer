import { useNavigationNames } from '../lib/file-names';
import { Disclosure } from './Disclosure';
import { Delivery, ReportView, statuses, type ReviewCardOptions } from './ReviewCards';
import { ArchivedOpinions } from './ArchivedOpinions';
import { ReportPager } from './ReportPager';
import {
  includesChapter,
  matchesReport,
  pageOpinions,
  reportWindow,
  reviewRecords,
  type ReadingFilter,
} from '../lib/report-window';
import { InterruptedChanges } from './InterruptedChanges';
import { chapterReferences, comparisonPath } from '../shared/review-selection';
import { viewScope } from '../shared/work-scope';
import type { PanelReading } from '../lib/panel-reading';
import { recheckReceipt, type RecheckRequest } from '../lib/recheck-receipt';
import { comparisonQuestions, pinRecheck } from '../shared/recheck';
import type { ObserverComment, RecheckPin } from '../shared/types';
import { ModelRequest } from '../lib/model-request';
import { PassageReading } from './PassageReadings';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { LoaderCircle, Square } from 'lucide-react';
import { Select } from './Select';
import { commentNeedsAction } from '../shared/comments';
import { FeedbackDesk } from './CommentsPanel';
import { restoreEvidenceFocus, type ReviewBookmark, type ReviewVisit } from '../lib/evidence-navigation';
import { DIRECTIONS_MATERIAL, readingCoverage, previousReadings, primarySources, revisedBasis } from '../shared/review-state';
import { batchControl, reviewResume } from '../lib/review-resume';
import { ReviewBatchControls } from './ReviewBatchControls';
import { ReadingProgress } from './RunningTime';
import { deliveryIndex, deliveryState } from '../shared/delivery-state';
import {
  fitWindow,
  excludedChapters,
  planReview,
  reviewGroup,
  reviewLength,
  REVIEW_BUDGET,
  volumeOf,
} from '../shared/review-plan';
import { errorMessage } from '../lib/format';
import type { AuthorRevision } from '../lib/readability-task';
import { AuthorRevisionDialog, type ReturnReading } from './AuthorRevisionDialog';
import type { AgentAdapterInfo, AgentTaskRecord, ReviewReport, ReviewScope, Settings } from '../shared/types';

type Scope = ReviewScope | 'volume' | 'book';
interface Props extends ReviewCardOptions {
  onReadPassage(run: AgentTaskRecord): void;
  resumeEvidence?: ReviewVisit;
  onResumed?(): void;
  focusRun?: string;
  onSubmission(): void;
  onNewChapter?(): void;
  currentFile?: string;
  settings: Settings;
  agents: AgentAdapterInfo[];
  adapter: AgentAdapterInfo['id'];
  onAdapter(value: AgentAdapterInfo['id']): void;
  onRun: PanelReading;
  onCancel(id: string): Promise<void>;
  onConnection?(): void;
  onSettings(patch: Partial<Settings>): Promise<void>;
  onRewrite(task: AuthorRevision, writer?: AgentTaskRecord): Promise<void>;
}
export function ReviewPanel(options: Props) {
  const { chapterLabel, fileTitle } = useNavigationNames();
  const { project, currentFile, agents, settings, adapter, onAdapter, onSettings, onRefresh, onRun, onCancel } =
    options;
  const files = project.files.filter((file) => file.category === 'manuscript');
  const initial =
    files.find((file) => file.path === currentFile) ||
    files.find((file) => file.path === project.continueCard.lastFile) ||
    files.at(-1);
  const resultsId = useId();
  const [file, setFile] = useState(initial?.path || '');
  const [scope, setScope] = useState<Scope>('chapter');
  const [reference, setReference] = useState<{
    chapter: string; path: string; hash?: string;
    questions?: ReturnType<typeof comparisonQuestions>;
    independent?: boolean;
  }>();
  const extra = scope === 'chapter' && reference?.chapter === file ? reference : undefined;
  const [includeChanged, includeUpdates] = useState(false);
  const [includeIncomplete, rereadIncomplete] = useState(false);
  const resetExtras = () => {
    setReference(undefined);
    includeUpdates(false);
    rereadIncomplete(false);
  };
  const [size, setSize] = useState(fitWindow(settings.review.window));
  const [starting, setStarting] = useState(false);
  const [preparing, setPreparing] = useState<ModelRequest | null>(null);
  const [error, setError] = useState('');
  const [returning, setReturning] = useState<ReturnReading>();
  const [recheck, setRecheck] = useState<RecheckRequest>();
  const recheckBar = useRef<HTMLDivElement>(null);
  const [reportQuery, setReportQuery] = useState('');
  const [kind, setKind] = useState<ReadingFilter>('all');
  const [reportAnchor, anchorReport] = useState<string>();
  const [back, setBack] = useState<ReviewVisit>();
  const clearPage = () => {
    anchorReport(undefined);
    setBack(undefined);
  };
  const [deliveryLimit, showDeliveries] = useState(11);
  const index = useMemo(() => deliveryIndex(project), [project]);
  const [history, setHistory] = useState(false);
  const [desk, showDesk] = useState(false);
  const [limitToChapter, setChapterOnly] = useState(!!options.focusRun);
  const chapterOnly = !!file && limitToChapter;
  useEffect(() => {
    if (!files.some((f) => f.path === file)) setFile(initial?.path || '');
  }, [file, initial?.path, project.files]);
  const deskRows = useMemo(
    () => (chapterOnly ? project.comments.filter((row) => row.anchor.filePath === file) : project.comments),
    [project.comments, chapterOnly, file]
  );
  const pendingCount = deskRows.filter(commentNeedsAction).length;
  const verifyCount = deskRows.filter((row) => row.version === 'needs-review').length;
  const reports = useMemo(
    () => [...(project.reviews ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [project.reviews]
  );
  const running = project.agentTasks.filter(
    (task) => task.role === 'observer' && ['queued', 'running'].includes(task.state)
  );
  const batch = scope === 'book' || scope === 'volume';
  const volume = scope === 'volume' ? volumeOf(file) : undefined;
  useEffect(() => {
    resetExtras();
  }, [volume, project.root, project.localCopyId, project.manifest.activeWorkId]);
  const plan = useMemo(
    () => planReview(project.files, reports, size, volume, includeChanged, includeIncomplete),
    [project.files, reports, size, volume, includeChanged, includeIncomplete]
  );
  const evidence = useMemo(() => readingCoverage(project.files), [project.files]);
  const previous = useMemo(
    () => previousReadings(reports, index.readings, evidence),
    [reports, index.readings, evidence]
  );
  const earlier = files.filter((f) => f.bodyCharacters && previous.has(f.path));

  const affected = files.filter((f) => f.bodyCharacters && evidence(index.readings.get(f.path)) === 'changed');
  const readingCount = files.filter(
    (f) => f.bodyCharacters && !f.unreadable && index.readings.get(f.path)?.status === 'running'
  ).length;
  const unavailableChapters = files.filter((f) => f.unreadable).length;
  const coverage = files.filter(
    (f) => f.bodyCharacters && evidence(index.readings.get(f.path)) === 'current'
  ).length;
  const receipt =
    recheck && recheckReceipt(recheck, reports, project.agentTasks, index.readings.get(recheck.path), evidence);
  useEffect(() => {
    if (recheck && !recheck.taskId && !recheck.stopped && !recheck.failure) {
      recheckBar.current?.focus({ preventScroll: true });
      recheckBar.current?.scrollIntoView?.({ block: 'center' });
    }
  }, [recheck]);
  const selected = files.find((f) => f.path === file);
  const hasManuscript = project.manuscriptStats.draftedChapterCount > 0;
  const latest = index.readings.get(file);
  const jump = useRef<ReviewBookmark | undefined>(undefined);
  const [jumpNumber, requestJump] = useState(0);
  useEffect(() => {
    if (!jump.current) return;
    const target = document.getElementById('report-' + jump.current.reportId);
    if (target && !jump.current.feedback) restoreEvidenceFocus(target, jump.current.point);
    jump.current = undefined;
  }, [jumpNumber]);
  const group = reviewGroup(files, file, scope === 'chapter' ? 1 : size);
  const tooLarge = selected && !selected.unreadable && reviewLength(selected) > REVIEW_BUDGET;
  const refs = chapterReferences(files, file);
  const progress = project.reviewProgress;
  const activeBatch = progress?.status === 'running';
  const resume = reviewResume(project.files, reports, progress);
  const details = useRef<HTMLButtonElement>(null);
  const [preview, requestPreview] = useState(0);
  useEffect(() => {
    if (!preview || !details.current) return;
    details.current.focus();
  }, [preview]);
  const viewRemaining = () => {
    if (!resume) return;
    setError('');
    resetExtras();
    clearPage();
    if (resume.volume && volumeOf(file) !== resume.volume) setFile(resume.first);
    setScope(resume.volume ? 'volume' : 'book');
    setSize(resume.window);
    requestPreview((value) => value + 1);
  };
  const reused =
    plan.groups.length -
    plan.remaining.length -
    (includeChanged ? 0 : plan.changed.length) -
    (includeIncomplete ? 0 : plan.incomplete.length);
  const busy = starting || activeBatch || running.length > 0 || !!options.actions.explaining;
  const liveReading = activeBatch || running.length > 0 || !!preparing;
  const liveAdapter = agents.find((item) => item.id === (progress?.adapter ?? running[0]?.adapterId));
  const unavailable = !agents.find((item) => item.id === adapter)?.available;
  const start = async (action: () => Promise<unknown>) => {
    if (starting) return;
    setStarting(true);
    setError('');
    try {
      await action();
      await onRefresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  };
  const valid = batch
    ? plan.remaining.length > 0
    : !tooLarge && !!selected?.bodyCharacters && (scope === 'chapter' || group.length >= 2);
  const startReading = (
    file: string,
    scope: ReviewScope,
    size: number,
    writer?: string,
    paths?: string[],
    force?: boolean,
    reuseReadingId?: string,
    checks?: RecheckPin[],
    earlierReference?: string,
    questions?: ReturnType<typeof comparisonQuestions>
  ) =>
    start(async () => {
      const request = new ModelRequest(window.workbench);
      setPreparing(request);
      setRecheck(checks ? { pins: checks, path: file } : undefined);
      try {
        if (checks) {
          const task = await onRun(file, scope, size, writer, paths, force, request, reuseReadingId, checks);
          if (!task) throw new Error('未取得复查结果，请先查看本轮进度。');
          setRecheck({ pins: checks, path: file, taskId: task.id });
        } else if (earlierReference) {
          if (questions) {
            await onRun(file, scope, size, writer, paths, force, request, reuseReadingId, undefined, earlierReference, questions);
          } else {
            await onRun(file, scope, size, writer, paths, force, request, reuseReadingId, undefined, earlierReference);
          }
          setReference(undefined);
        } else await onRun(file, scope, size, writer, paths, force, request, reuseReadingId);
      } catch (error) {
        if (checks)
          setRecheck({
            pins: checks,
            path: file,
            stopped: request.cancelled,
            failure: request.cancelled ? undefined : errorMessage(error),
          });
        else if (!request.cancelled) throw error;
      } finally {
        setPreparing(null);
      }
    });
  const verifySelected = async (rows: ObserverComment[]) => {
    const path = rows[0]?.anchor.filePath;
    if (!path || rows.some((row) => row.anchor.filePath !== path)) throw new Error('请选择同一章的意见。');
    if (busy) throw new Error('上一次审阅还未结束。');
    await startReading(path, 'chapter', 1, undefined, undefined, undefined, undefined, rows.map(pinRecheck));
  };
  const actions: ReviewCardOptions['actions'] = {
    ...options.actions,
    onRecheck: verifySelected,
    onFeedback: (row, action, reason) =>
      action === 'review' ? verifySelected([row]) : options.actions.onFeedback(row, action, reason),
  };
  const controlBatch = (boundary: boolean) => {
    if (!activeBatch) return;
    void start(() =>
      window.workbench.reviewBatch({ ...viewScope(project), ...batchControl(progress, boundary) })
    );
  };
  const submit = () =>
    scope === 'chapter' || scope === 'sequence'
      ? startReading(file, scope, group.length, scope === 'chapter' ? linkedWriter : undefined, group,
          undefined, undefined, undefined, extra?.path, extra?.independent ? undefined : extra?.questions)
      : start(() =>
          window.workbench.reviewBatch({
            ...viewScope(project),
            adapter,
            volume,
            includeChanged,
            includeIncomplete,
            window: size,
            groups: plan.remaining,
            hashes: Object.fromEntries(
              plan.remaining.flat().map((name) => [name, index.files.get(name)?.hash ?? ''])
            ),
          })
        );
  const retry = (report: ReviewReport, reuse = false) => {
    if (report.sourceRemoved) {
      setError('原稿已移走。请从作品库恢复原稿，或另选章节开始审阅。');
      return;
    }
    const paths =
      report.scope === 'sequence'
        ? report.requestedPaths ?? primarySources(report).map((item) => item.filePath)
        : [report.primaryFile];
    return startReading(
      report.primaryFile,
      report.scope,
      report.reviewWindow || paths.length,
      report.stale ? undefined : report.sourceWriterTaskId,
      paths,
      true,
      reuse ? report.id : undefined,
      undefined,
      report.earlierReference
    );
  };
  const latestIds = useMemo(() => new Set(Array.from(index.readings.values(), (item) => item.id)), [index]);
  const chapterFilter = chapterOnly ? file : undefined;
  const records = useMemo(
    () =>
      reviewRecords(
        reports,
        chapterFilter ? new Set(latest ? [latest.id] : []) : latestIds,
        history,
        chapterFilter,
        project
      ),
    [
      reports,
      latestIds,
      latest,
      history,
      chapterFilter,
      project.files,
      project.agentTasks,
      project.manifest.activeWorkId,
    ]
  );
  const page = useMemo(
    () => reportWindow(records, reportQuery, kind, reportAnchor),
    [records, reportQuery, kind, reportAnchor]
  );
  const opinions = useMemo(
    () => pageOpinions(page.rows, project.comments, history),
    [page.rows, project.comments, history]
  );
  const jumpTo = (id: string, point = '', feedback?: ReviewBookmark['feedback']) => {
    anchorReport(id);
    jump.current = { reportId: id, point, feedback };
    requestJump((count) => count + 1);
  };
  const restoreBrowser = (browser?: ReviewVisit['browser']) => {
    if (!browser || !files.some((row) => row.path === browser.file)) return;
    setFile(browser.file);
    setScope(browser.scope);
    setSize(fitWindow(browser.size));
    resetExtras();
    return browser;
  };
  const locateReport = (
    id: string,
    point = '',
    browser?: ReviewBookmark['browser'],
    feedback?: ReviewBookmark['feedback']
  ) => {
    const target = reports.find((row) => row.id === id);
    if (!target || target.status === 'running') {
      setError('没有找到原来的审阅报告。');
      return;
    }
    const restored = restoreBrowser(browser);
    const query = restored?.query ?? reportQuery;
    setKind((restored?.kind ?? kind) === 'report' ? 'report' : 'all');
    setReportQuery(matchesReport(target, query) ? query : '');
    const selectedFile = restored?.file ?? file;
    const filter = (restored?.chapterOnly ?? chapterOnly) && includesChapter(target, selectedFile);
    setChapterOnly(filter);
    setHistory(!!target.stale || (filter ? index.readings.get(selectedFile)?.id !== id : !latestIds.has(id)));
    showDesk(false);
    jumpTo(id, point, feedback);
  };
  const showReports = (old: boolean, opinions = false) => {
    if (history !== old || desk !== opinions) {
      clearPage();
      setReportQuery('');
      setKind('all');
    }
    setHistory(old);
    showDesk(opinions);
  };
  const browser = { file, chapterOnly, scope, size, query: reportQuery, ...(kind === 'all' ? {} : { kind }) };
  const reportOptions: ReviewCardOptions = {
    ...options,
    actions,
    browser,
    back: back && 'reportId' in back ? back : undefined,
    onTrace: options.onTrace ? (target) => options.onTrace?.({ ...target, browser }) : undefined,
  };
  useEffect(() => {
    const mark = options.resumeEvidence;
    if (!mark) return;
    if ('desk' in mark) {
      const target = project.comments.find((row) => row.id === mark.desk.id);
      const restored = restoreBrowser(mark.browser);
      // The home shortcut has no prior report view. Align the review selector
      // with its opinion while keeping the author's editor in the original file.
      if (!mark.browser && target && files.some((row) => row.path === target.anchor.filePath))
        setFile(target.anchor.filePath);
      setChapterOnly(!!restored?.chapterOnly && target?.anchor.filePath === restored.file);
      if (!target) setError('没有找到刚才的意见，已返回意见列表。');
      showReports(false, true);
    } else {
      locateReport(mark.reportId, mark.point, mark.browser, mark.feedback);
    }
    setBack(mark);
    options.onResumed?.();
  }, [options.resumeEvidence]);
  const runs = project.agentTasks
    .filter((run) => {
      const task = run.creativeTaskId && index.tasks.get(run.creativeTaskId);
      return (
        run.role === 'writer' &&
        run.state === 'completed' &&
        !!run.changedFiles.length &&
        (!chapterOnly || run.changedFiles.includes(file)) &&
        task &&
        task.latestRunId === run.id &&
        task.status !== 'cancelled'
      );
    })
    .sort(
      (a, b) =>
        Number(b.id === options.focusRun) - Number(a.id === options.focusRun) ||
        Number(b.changedFiles.includes(file)) - Number(a.changedFiles.includes(file)) ||
        b.startedAt.localeCompare(a.startedAt)
    );
  const renderDelivery = (run: (typeof runs)[number]) => (
    <Delivery
      showSource={locateReport}
      index={index}
      key={run.id}
      options={options}
      run={run}
      busy={busy}
      comparison={extra && {
        chapter: file, path: extra.path, invalid: invalidReference || excludedChapters(run).has(extra.path),
      }}
      restoreComparison={writerComparison(run)}
      review={(path) => {
        const paired = path === file ? extra : undefined;
        if (paired && (invalidReference || excludedChapters(run).has(paired.path))) return;
        void startReading(path, 'chapter', 1, run.id, [path], undefined, undefined, undefined,
          paired?.path, paired?.independent ? undefined : paired?.questions);
      }}
    />
  );
  const candidate = index.latest.get(file);
  const linkedWriter =
    candidate?.deliveryHashes?.[file] &&
    candidate.deliveryHashes[file] === selected?.hash &&
    runs.some((row) => row.id === candidate.id) &&
    deliveryState(project, candidate, index).canDecide
      ? candidate.id
      : undefined;
  const excluded = linkedWriter && candidate ? excludedChapters(candidate) : new Set<string>();
  const visibleRefs = refs.filter((row) => !excluded.has(row.path));
  const left = REVIEW_BUDGET - (selected ? reviewLength(selected) : 0) -
    refs.reduce((count, row) => count + reviewLength(row), 0);
  const optionsBefore = scope === 'chapter' && selected
    ? files.slice(0, Math.max(0, files.indexOf(selected) - 1))
        .filter((row) => row.bodyCharacters && row.hash && !row.unreadable && !excluded.has(row.path))
    : [];
  const pinned = optionsBefore.find((f) => f.path === extra?.path && f.hash === extra?.hash);
  const invalidReference = !!extra && (!pinned || reviewLength(pinned) > left);
  const chooseReference = (path: string) => {
    const row = optionsBefore.find((item) => item.path === path);
    setReference(row ? {
      chapter: file, path: row.path, hash: row.hash,
      questions: comparisonQuestions(latest, file, selected?.hash, project.comments),
    } : undefined);
    setError('');
  };
  function writerComparison(run: AgentTaskRecord) {
    const after = run.reviewAfter;
    if (extra || !valid || scope !== 'chapter' || run.changedFiles.length !== 1 ||
        run.changedFiles[0] !== file || after?.check !== 'full' || !after.referenceHash) return;
    const path = comparisonPath(run.readPaths, after.referencePath);
    const row = optionsBefore.find(item => item.path === path && item.hash === after.referenceHash);
    if (!path || !row || reviewLength(row) > left || excludedChapters(run).has(path)) return;
    return { path, select: () => chooseReference(path) };
  }
  return (
    <div className="page literary-review-page">
      <header>
        <button className="submission-open" onClick={options.onSubmission}>
          复盘与导出正文
        </button>
        <span className="eyebrow">审改</span>
        <h2>读稿与修订</h2>
        <p>
          {hasManuscript ? (
            <>
              {coverage} / {project.manuscriptStats.draftedChapterCount} 章的最近一次精读已完成，符合当前正文与设定。
              {readingCount > 0 ? readingCount + ' 章正在精读，暂不计入已读。' : '最终取舍由你决定。'}
            </>
          ) : (
            '写几段后可以直接在正文里选段提问。保存好一章，再来这里精读。'
          )}
        </p>
        {!!earlier.length && (
          <Disclosure className="review-updates" label={'另有 ' + earlier.length + ' 章可回看同版精读'}>
            <p>这些章节最近一次精读没有完整结论。这里可回看符合当前正文与设定的先前报告，仍保留本次进度或缺口。</p>
            <div>
              {earlier.map((f) => (
                <button key={f.path} onClick={() => locateReport(previous.get(f.path)!.id)}>
                  {chapterLabel(f.path)}
                </button>
              ))}
            </div>
          </Disclosure>
        )}
        {!!affected.length && (
          <Disclosure
            className="review-updates"
            keepMounted
            label={'有 ' + affected.length + ' 章在审阅后更新了设定或作者约定'}
          >
            <p>正文记录仍保留。点章名查看具体变化，不会自动重新审阅。</p>
            <div>
              {affected.map((f) => (
                <button key={f.path} onClick={() => locateReport(index.readings.get(f.path)!.id)}>
                  {chapterLabel(f.path)}
                </button>
              ))}
            </div>
          </Disclosure>
        )}
        {!!unavailableChapters && (
          <p className="form-error">
            另有 {unavailableChapters} 章文件不可读，未纳入字数和覆盖统计。保留原件，转换为 UTF-8 后重新检查。
          </p>
        )}
      </header>
      {liveReading && (
        <section className="review-compose current-reading" aria-label="正在审阅">
          {activeBatch && (
            <>
              <div className="reading-scope">
                <strong>
                  {progress.volume ? '分卷审阅 · ' + (progress.volume.split('/').at(-1) ?? '') : '全书分组'}
                </strong>
                {progress.window && <span>每次最多 {progress.window} 章</span>}
                {liveAdapter && <span>{liveAdapter.name}</span>}
              </div>
              <div className="review-active-task">
                <ReadingProgress
                  record={running[0]}
                  report={running[0] ? reports.find((row) => row.taskId === running[0].id) : undefined}
                  batch={progress}
                />
                <ReviewBatchControls
                  progress={progress}
                  disabled={starting}
                  onBoundary={() => controlBatch(true)}
                  onStop={() => controlBatch(false)}
                />
              </div>
            </>
          )}
          {preparing && (
            <div className="review-active-task">
              <span role="status">正在准备稿件和审阅材料</span>
              <button onClick={() => void preparing.cancel().catch((e) => setError(errorMessage(e)))}>
                <Square size={13} />
                停止准备
              </button>
            </div>
          )}
          {!preparing &&
            !activeBatch &&
            running.map((task) => (
              <div key={task.id} className="review-active-task">
                <ReadingProgress
                  record={task}
                  report={reports.find((row) => row.taskId === task.id)}
                  adapter={agents.find((item) => item.id === task.adapterId)?.name}
                />
                <button disabled={starting} onClick={() => void start(() => onCancel(task.id))}>
                  {task.observation === 'explain' ? '停止解释' : '停止审阅'}
                </button>
              </div>
            ))}
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
        </section>
      )}
      {!history && <InterruptedChanges {...options} />}
      {!liveReading && files.length === 0 && options.onNewChapter && (
        <button className="text-action" onClick={options.onNewChapter}>
          新建正文章节
        </button>
      )}
      {!liveReading && files.length > 0 && (
        <section className="review-compose">
          {scope !== 'book' && (
            <label>
              {scope === 'volume' ? '所在卷的章节' : scope === 'sequence' ? '读到哪一章' : '选章'}
              <Select
                aria-label="选章"
                value={file}
                onChange={(e) => {
                  resetExtras();
                  clearPage();
                  setFile(e.target.value);
                }}
                entries={files.map((f) => ({
                  value: f.path,
                  label:
                    chapterLabel(f.path) + (f.unreadable ? ' · 不可读' : f.bodyCharacters ? '' : ' · 仅章题'),
                }))}
              />
            </label>
          )}
          <label>
            范围
            <Select
              aria-label="审阅范围"
              value={scope}
              onChange={(e) => {
                resetExtras();
                setScope(e.target.value as Scope);
              }}
            >
              <option value="chapter">本章精读</option>
              <option value="sequence">连续多章</option>
              <option value="volume">当前卷</option>
              <option value="book">全书分组</option>
            </Select>
          </label>
          {scope !== 'chapter' && (
            <label>
              每次读
              <Select
                aria-label="审阅章数"
                value={size}
                onChange={(e) => {
                  resetExtras();
                  setSize(Number(e.target.value));
                }}
              >
                {[2, 3, 4, 5].map((count) => (
                  <option key={count} value={count}>
                    {count} 章
                  </option>
                ))}
              </Select>
            </label>
          )}
          <label>
            审阅助手
            <Select
              aria-label="审阅助手"
              value={adapter}
              onChange={(e) => onAdapter(e.target.value as AgentAdapterInfo['id'])}
            >
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id} disabled={!agent.available}>
                  {agent.name}
                  {agent.available ? '' : '（不可用）'}
                </option>
              ))}
            </Select>
          </label>
          {(optionsBefore.length > 0 || extra) && (
            <label>
              另对照一章
              <Select
                aria-label="另对照一章"
                value={extra?.path ?? ''}
                onChange={(event) => chooseReference(event.target.value)}
                entries={[
                  { value: '', label: '不添加' },
                  ...optionsBefore.map((row) => ({
                    value: row.path,
                    label: chapterLabel(row.path) + (reviewLength(row) > left ? ' · 超出上限' : ''),
                    disabled: reviewLength(row) > left,
                  })),
                ]}
              />
            </label>
          )}
          {invalidReference && <button onClick={() => setReference(undefined)}>清除对照章</button>}
          {extra?.questions && !invalidReference && (
            <label className="review-auto">
              <input
                type="checkbox"
                disabled={busy}
                checked={!extra.independent}
                onChange={event => setReference({ ...extra, independent: !event.target.checked })}
              />
              第二遍一并核对这版的 {extra.questions.pins.length} 条待处理意见
            </label>
          )}
          <button className="primary" disabled={busy || unavailable || !valid || invalidReference} onClick={submit}>
            {starting ? (
              <LoaderCircle size={15} className="spin" />
            ) : batch ? (
              plan.remaining.length ? (
                (plan.remaining.length === plan.groups.length ? '开始' : '继续') +
                '检查 ' +
                plan.remaining.length +
                ' 组'
              ) : plan.changed.length || plan.incomplete.length ? (
                '可选择复查组'
              ) : (
                '没有待查组'
              )
            ) : (
              '开始精读'
            )}
          </button>
          {batch && plan.incomplete.length > 0 && (
            <label className="review-auto review-incomplete">
              <input
                type="checkbox"
                checked={includeIncomplete}
                disabled={busy}
                onChange={(event) => rereadIncomplete(event.currentTarget.checked)}
              />
              另有 {plan.incomplete.length} 组已读但有缺口，未计入完整审阅。勾选后重读，最多增加{' '}
              {plan.incomplete.length * 2} 次模型调用
            </label>
          )}
          {batch && plan.changed.length > 0 && (
            <label className="review-auto review-changed">
              <input
                type="checkbox"
                checked={includeChanged}
                disabled={busy}
                onChange={(event) => includeUpdates(event.currentTarget.checked)}
              />
              同时复查依据有更新的 {plan.changed.length} 组，最多增加 {plan.changed.length * 2} 次模型调用
            </label>
          )}
          {batch && !!plan.unreadable.length && (
            <p className="form-error">
              本次只检查可读章节，以下位置会中断连读 · {plan.unreadable.map(fileTitle).join('、')}
            </p>
          )}
          {batch && plan.tooLarge.length > 0 && (
            <p className="form-error">
              {plan.tooLarge.length} 章超过 48,000 字符，未纳入本次精读。请在正文选择片段或先分章。
            </p>
          )}
          {batch ? (
            <Disclosure
              className="review-plan"
              key={preview}
              defaultOpen={preview > 0}
              triggerRef={details}
              label={
                <>
                  {scope === 'volume' ? volumeOf(file).split('/').at(-1) : '全书'} · {plan.chapters} 章，待查{' '}
                  {plan.remaining.length} 组，预计最多 {plan.remaining.length * 2} 次模型调用
                </>
              }
            >
              {reused > 0 && <p>沿用 {reused} 组现稿的完整审阅记录。已有意见仍可处理。</p>}
              <p>每组先独立盲读，再核对资料。相邻组重读交界章。立即停止后，没读完的一组需要重新读。</p>
              <p>新意见和资料缺口保留供逐组核对。跨全书的线索可在故事资料中追踪。</p>
              {!includeIncomplete &&
                plan.incomplete.map((group) => (
                  <p key={JSON.stringify(group)}>
                    有缺口，未纳入 · {group.map(scope === 'volume' ? fileTitle : chapterLabel).join('、')}
                  </p>
                ))}
              {!includeChanged &&
                plan.changed.map((group) => (
                  <p key={group.join('|')}>
                    设定或约定更新，未纳入 ·{' '}
                    {group.map(scope === 'volume' ? fileTitle : chapterLabel).join('、')}
                  </p>
                ))}
              {plan.remaining.map((group, i) => (
                <p key={JSON.stringify(group)}>
                  本次第 {i + 1} 组 · {group.map(scope === 'volume' ? fileTitle : chapterLabel).join('、')}
                </p>
              ))}
              {plan.empty.length > 0 && <p>空章未纳入 · {plan.empty.map(fileTitle).join('、')}</p>}
              {plan.tooLarge.length > 0 && <p>超长未读 · {plan.tooLarge.map(fileTitle).join('、')}</p>}
              {plan.overBudget.length > 0 && (
                <p>特长章节之间不能完整对照 · {plan.overBudget.map(fileTitle).join('、')}</p>
              )}
            </Disclosure>
          ) : (
            <p className="review-hint">
              {invalidReference
                ? '所选对照章有变化或超出本次上限，请重新选择。'
                : !valid
                ? tooLarge
                  ? '本章超过 48,000 字符。请在正文选择片段或先分章。'
                  : selected?.unreadable
                  ? '此章暂不可读。'
                  : !selected?.bodyCharacters
                  ? '这章还没有已保存的正文。'
                  : '可连读的正文不足两章，或两章合计超过 48,000 字符。可选择本章精读或其他章节。'
                : '精读 ' +
                  group.map(fileTitle).join('、') +
                  (scope === 'chapter' && selected?.bodyCharacters
                    ? ' · ' + selected.bodyCharacters.toLocaleString() + ' 字'
                    : '') +
                  (scope === 'chapter' && visibleRefs.length
                    ? '。只读参考 ' + visibleRefs.map((f) => fileTitle(f.path)).join('、')
                    : '') +
                  (extra ? '。仅本次在第二遍另对照' + fileTitle(extra.path) + '，不审改对照章' : '') +
                  (extra?.questions && extra.independent ? '。不带上次的意见，重读完成后原意见移到历史' : '') +
                  (scope === 'chapter' &&
                  (latest?.status === 'running' ? latest.sourceWriterTaskId : linkedWriter)
                    ? '。先独立阅读，再核对资料和本轮写作要求。'
                    : '。先独立阅读，再核对资料。')}
            </p>
          )}
          {selected && !selected.unreadable && !selected.bodyCharacters && !batch && (
            <button className="text-action" onClick={() => options.onOpen(file)}>
              去写{fileTitle(file)}
            </button>
          )}
          {tooLarge && !batch && <button onClick={() => options.onOpen(file)}>打开正文选段检查</button>}
          <label className="review-auto">
            <input
              type="checkbox"
              checked={settings.review.afterWriter}
              onChange={(e) =>
                void onSettings({ review: { ...settings.review, afterWriter: e.target.checked } }).catch(
                  (error) => setError(errorMessage(error))
                )
              }
            />
            默认在交稿后精读，可在写作时单独调整
          </label>
          {(progress || resume) && (
            <div className="review-active-task">
              <span role="status">
                {progress ? (
                  <>
                    {progress.status === 'paused'
                      ? progress.afterGroup
                        ? '已读完本组并暂停'
                        : '已暂停'
                      : '已读完所选组'}{' '}
                    · {progress.done}/{progress.total} 组
                    {progress.gaps > 0 ? '，其中 ' + progress.gaps + ' 组有缺口' : ''}
                    {progress.current && ' · ' + progress.current.map(fileTitle).join('、')}
                    {progress.error && ' · ' + progress.error}
                  </>
                ) : (
                  '上次分组审阅'
                )}
                {resume && (
                  <>
                    {' '}
                    · {resume.volume?.split('/').at(-1) ?? '全书'}，每次最多 {resume.window} 章
                  </>
                )}
              </span>
              {resume && (
                <button disabled={busy} onClick={viewRemaining}>
                  查看剩余组
                </button>
              )}
            </div>
          )}
          {(error || unavailable) && (
            <p role="alert" className="form-error">
              {error || '当前审阅助手不可用。'}
              {options.onConnection && (
                <button type="button" className="text-action" onClick={options.onConnection}>
                  检查连接
                </button>
              )}
            </p>
          )}
        </section>
      )}
      {receipt && recheck ? (
        <div
          className="reading-result recheck-result"
          ref={recheckBar}
          tabIndex={-1}
          data-tone={receipt.warn ? 'warning' : undefined}
        >
          <span role="status">
            {chapterLabel(recheck.path)} · {receipt.text}
          </span>
          {receipt.report && receipt.report.status !== 'running' && (
            <button onClick={() => locateReport(receipt.report!.id)}>查看本轮依据</button>
          )}
          {!liveReading && !starting && <button onClick={() => setRecheck(undefined)}>收起</button>}
        </div>
      ) : (
        <div
          className="reading-result"
          data-tone={
            latest &&
            (latest.status !== 'clear' ||
              evidence(latest) !== 'current' ||
              latest.taskAlignment?.status === 'unmet' ||
              latest.taskAlignment?.status === 'insufficient')
              ? 'warning'
              : undefined
          }
          aria-live="polite"
          aria-atomic="true"
        >
          {latest && latest.status !== 'running' && (
            <>
              <span>
                {chapterLabel(file)} · {statuses[latest.status]}
                {revisedBasis(latest)
                  ? ' · 设定或约定已更新'
                  : latest?.changedMaterials?.includes(DIRECTIONS_MATERIAL)
                  ? ' · 目标已调整'
                  : ''}
              </span>
              <button onClick={() => locateReport(latest.id)}>
                {latest.commentIds.length
                  ? '查看 ' + latest.commentIds.length + ' 条意见'
                  : latest.rechecks?.length
                  ? '查看复查依据'
                  : '查看这份报告'}
              </button>
            </>
          )}
        </div>
      )}
      <div className="review-switch" role="group" aria-label="切换审改记录">
        {!chapterOnly && files.length > 1 && <span className="review-range">全书记录</span>}
        <button aria-controls={resultsId} aria-pressed={!history && !desk} onClick={() => showReports(false)}>
          当前稿
        </button>
        <button aria-controls={resultsId} aria-pressed={desk} onClick={() => showReports(false, true)}>
          意见 · {pendingCount || !verifyCount ? pendingCount + ' 待处理' : ''}
          {verifyCount > 0 && (pendingCount ? ' · ' : '') + verifyCount + ' 待核实'}
        </button>
        <button aria-controls={resultsId} aria-pressed={history} onClick={() => showReports(true)}>
          历史报告
        </button>
        {file && (
          <label>
            <input
              type="checkbox"
              checked={chapterOnly}
              onChange={(e) => {
                clearPage();
                setChapterOnly(e.target.checked);
              }}
            />
            仅 {chapterLabel(file)}
          </label>
        )}
      </div>
      <div
        id={resultsId}
        role="region"
        tabIndex={-1}
        className="review-records"
        aria-label={desk ? '审稿意见' : history ? '以前的审阅' : '当前审阅报告'}
      >
        {!history && !desk && runs.length > 0 && (
          <section className="delivery-list" aria-label="写作交付">
            {renderDelivery(runs[0])}
            {runs.length > 1 && (
              <Disclosure
                key={file}
                className="older-deliveries"
                label={'其他交付 · ' + (runs.length - 1) + ' 项'}
              >
                {runs.slice(1, deliveryLimit).map(renderDelivery)}
                {runs.length > deliveryLimit && (
                  <button className="text-action" onClick={() => showDeliveries((value) => value + 10)}>
                    查看更早交付 · 还有 {runs.length - deliveryLimit} 项
                  </button>
                )}
              </Disclosure>
            )}
          </section>
        )}
        {desk ? (
          <FeedbackDesk
            key={chapterOnly ? file : 'all'}
            {...actions}
            browser={browser}
            back={back && 'desk' in back ? back.desk : undefined}
            reports={reports}
            onTrace={options.onTrace}
            comments={deskRows}
            earlierOpinions={readingCount > 0 && (!chapterOnly || latest?.status === 'running')}
            runs={project.agentTasks}
            running={busy}
          />
        ) : (
          <div className="reading-records">
            {history && !chapterOnly && !!project.archivedComments?.length && (
              <ArchivedOpinions rows={project.archivedComments} query={reportQuery} />
            )}
            {!(history && !chapterOnly && project.archivedComments?.length) &&
              !page.searchable &&
              !page.count &&
              !busy &&
              (history || hasManuscript) && (
                <p className="review-empty">
                  {chapterFilter && chapterLabel(chapterFilter) + ' · '}
                  {history ? '这里还没有往期审阅记录。' : '还没有当前稿的整章精读记录。'}
                </p>
              )}
            <ReportPager
              page={page}
              query={reportQuery}
              onKind={(value) => {
                clearPage();
                setKind(value);
              }}
              onQuery={(value) => {
                clearPage();
                setReportQuery(value);
              }}
              onPage={(id) => {
                setBack(undefined);
                jumpTo(id);
              }}
            />
            {page.rows.map((entry) =>
              entry.kind === 'passage' ? (
                <PassageReading
                  key={entry.id}
                  run={entry.run}
                  comments={opinions.get(entry.run.id)}
                  history={history}
                  actions={actions}
                  busy={busy}
                  onRead={options.onReadPassage}
                />
              ) : (
                <ReportView
                  key={entry.id}
                  options={reportOptions}
                  readings={index.readings}
                  onReturn={setReturning}
                  report={entry.report}
                  old={history}
                  run={() => void retry(entry.report)}
                  onRecheck={() => void retry(entry.report, true)}
                  busy={busy}
                />
              )
            )}
          </div>
        )}
      </div>
      {returning && (
        <AuthorRevisionDialog
          project={project}
          reading={returning}
          prepare={options.onRewrite}
          close={() => setReturning(undefined)}
        />
      )}
    </div>
  );
}
