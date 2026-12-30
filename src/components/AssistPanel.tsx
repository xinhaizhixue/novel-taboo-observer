import { earlierFiles, wholeChapters } from '../shared/history-grant';
import { hasDraftedChapter } from '../shared/manuscript';
import { sourceProblemText } from '../shared/file-selection';
import { useFileSelection } from '../lib/use-file-selection';
import { useFileNames } from '../lib/file-names';
import { writerReferences } from '../lib/context-pack';
import { explainedChoices, memoryShortfall } from '../shared/author-decisions';
import { ChapterReadScope } from './ChapterReadScope';
import { Disclosure } from './Disclosure';
import {
  readsManuscript,
  isReadingDepth,
  readingDepthFor,
  type ReadingDepth,
  readingAdvice,
  sameReadingRef,
  wholeReadingRequest,
} from '../shared/reading-ref';
import { linkedExclusions } from '../shared/linked-materials';
import { PassageScope } from './PassageScope';
import { storyOrder } from '../shared/story-range';
import { intentChoice, threadLimit, wantsComparison } from '../shared/intent-choice';
import { requestsAdviceOnly, asksForThisChapter } from '../lib/intent-safety';
import { currentWritingIntent } from '../shared/ideas';
import { primaryShortcut } from '../lib/shortcuts';
import { RunCard, historyIndex, type RunCardOptions } from './RunCard';
import { UnsentDrawer } from './UnsentDrawer';
import type { PendingText, UnsentText } from '../lib/unsent-text';
import { checkKeptLines, lineLimit, linesFromSelection, sameLine, sameLines } from '../shared/kept-lines';
import { viewScope } from '../shared/work-scope';
import {
  defaultDeliveryCheck,
  recentReadingTime,
  reviewCost,
  previewSettingsChanged,
} from '../shared/review-policy';
import { priorFullDeliveries, shouldReadPreceding } from '../shared/review-plan';
import { deliveryReferences } from '../shared/review-selection';
import { revisionCriteria } from '../lib/readability-task';
import { checkAuthorRevision } from '../shared/author-revision';
import { ModelRequest } from '../lib/model-request';
import { ChapterPicker, ChapterScopeButton } from './ChapterPicker';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArrowUpRight, LoaderCircle, RefreshCw, Square } from 'lucide-react';
import { Select } from './Select';
import { sortAgentTasksForDisplay } from '../lib/agent-progress';
import { errorMessage, sha256 } from '../lib/format';
import { ASSISTANTS, defaultRole, WRITING_ACTIONS } from '../shared/creative-actions';
import type {
  AgentAdapterInfo,
  AgentRole,
  AgentTaskRecord,
  ContextPack,
  ContextRequest,
  DeliveryCheck,
  Settings,
  WritingMode,
  Passage,
} from '../shared/types';
import { referencePreferences, retryPreferences, type AssistantPreset } from '../lib/agent-followup';

interface Props extends RunCardOptions {
  unsent?: UnsentText;
  agents: AgentAdapterInfo[];
  settings: Settings;
  contextPack: ContextPack | null;
  changedSource?: string;
  preset: AssistantPreset | null;
  onContext(pack: ContextPack | null): void;
  preparingMaterials?: boolean;
  onSending?(packId?: string): void;
  onSent?(packId: string): void;
  onShowContext(): void;
  onReloadAgents(): Promise<AgentAdapterInfo[]>;
  onSave(): Promise<boolean>;
  onSubmission(): void;
  onCompareHistory?(): void;
  onOpenThreads?(through: string): void;
  onKeepLine?(): Promise<Passage | undefined>;
}

function samePaths(a: string[] = [], b: string[] = []) {
  return a.length === b.length && a.every((path, i) => path === b[i]);
}

const openingIdea = '这个人平日怎么过活，今天又惦记着什么？同一件事，偏他把哪一处看得格外仔细，哪一处又没往心里去？叙述的详略和口气也可以带着这点偏心。';

export function AssistPanel(props: Props) {
  const { chapterLabel, fileTitle, navigation } = useFileNames();
  const { project, agents, buffer, contextPack, onContext, onShowContext, onRefresh, onReloadAgents } = props;
  const [detached, detach] = useState<number>();
  const preset = detached === props.preset?.nonce ? null : props.preset;
  const [role, setRole] = useState<AgentRole>(preset?.role || defaultRole(buffer?.path));
  const [mode, setMode] = useState<WritingMode>(preset?.mode || 'continue');
  const [confirmWrite, setConfirmWrite] = useState(false);
  const [switchedToAdvice, setSwitchedToAdvice] = useState(false);
  const [objective, setObjective] = useState(preset?.objective || '');
  const requestText = currentWritingIntent(objective);
  const typed = useRef<PendingText | undefined>(undefined);
  const intentEditor = useRef<HTMLTextAreaElement>(null);
  const [recoveredQuestion, setRecoveredQuestion] = useState(false);
  const typeIntent = (text: string, source?: PendingText) => {
    // Never widen a restricted question when its plaintext no longer names
    // the chapter (follow-up, IME input or a restored local draft).
    const recovered = canReadOne && source?.singleChapterDepth;
    const resumeDepth = recovered && !objective.trim() && !chapterFollowup ? recovered : undefined;
    let restricted = bare;
    if (readsManuscript(role)) {
      if (!text.trim() && bare === false) restricted = undefined;
      else if (recovered || (asksForThisChapter(currentWritingIntent(text)) && !asksForThisChapter(requestText))) restricted = true;
      else if (bare === undefined && asksForThisChapter(requestText) && text.trim()) restricted = true;
      setBare(restricted);
      if (resumeDepth) setDepth(resumeDepth);
    }
    if (source || !text.trim()) setRecoveredQuestion(!!recovered && !chapterFollowup);
    typed.current = props.unsent?.edit(typed.current, {
      text,
      path: buffer?.path,
      kind: 'intent',
      role,
      mode: role === 'writer' ? mode : undefined,
      singleChapterDepth:
        canReadOne && (chapterFollowup || reselectOne || (restricted ?? asksForThisChapter(currentWritingIntent(text))))
          ? resumeDepth || readingDepth
          : undefined,
    });
    setObjective(text);
    setStarted('');
  };
  function rememberLimit(only: boolean, level?: ReadingDepth) {
    const row = typed.current;
    if (!row || !props.unsent?.snapshot().includes(row) || row.role !== role || row.kind !== 'intent') return;
    typed.current = props.unsent.edit(row, { ...row, singleChapterDepth: only ? level : undefined });
  }
  const [adapter, setAdapter] = useState<AgentAdapterInfo['id']>(
    preset?.originalAdapter ?? agents.find((a) => a.available)?.id ?? 'codex'
  );
  const [allowNetwork, setAllowNetwork] = useState(false);
  const [publicQuestion, setPublicQuestion] = useState('');
  const publicLookup = role === 'researcher' ? preset?.publicLookup : undefined;
  const external = role === 'researcher' && (allowNetwork || !!publicLookup);
  const [depth, setDepth] = useState<ReadingDepth | undefined>(preset?.readingDepth);
  const [omitReply, setOmitReply] = useState(false);
  const [bare, setBare] = useState<boolean | undefined>(preset?.onlyChapter);
  const [check, setCheck] = useState<DeliveryCheck>();
  const [kept, setKept] = useState<Passage[]>(preset?.keepPassages ?? []);
  const [selection, setSelection] = useState<string[]>();
  const [references, setReferences] = useState<string[]>();
  const [editedReferences, setEditedReferences] = useState<string[]>([]);
  const [showReferences, showReads] = useState(false);
  const [writeResearch, setWriteResearch] = useState(false);
  const [showScope, setShowScope] = useState(false);
  const [extraReading, setExtraReading] = useState('');
  const [pairedReading, setPairedReading] = useState('');
  const [splitScope, setSplitScope] = useState('');
  const [trackReading, track] = useState('');
  const [repeatScope, setRepeatScope] = useState('');
  const [compareScope, setCompareScope] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState<ModelRequest | null>(null);
  const [stopped, setStopped] = useState(false);
  const [limit, setLimit] = useState(10);
  const taskId = preset?.creativeTaskId;
  const panel = useRef<HTMLDivElement>(null);
  const writer = role === 'writer';
  const chapter = buffer?.path.startsWith('manuscript/') ? buffer.path : undefined;
  const reference = buffer?.path.startsWith('research/') ? buffer.path : undefined;
  const passage = writer ? preset?.passage : undefined;
  const readingRef = writer ? preset?.readingRef : undefined;
  const finding = readingRef
    ? project.agentTasks.find((row) => row.id === readingRef.runId)?.findings?.[readingRef.index]
    : undefined;

  const writes = writer
    ? selection ?? preset?.writePaths ?? (chapter ? [chapter] : [])
    : role === 'researcher' && reference && writeResearch && !external
    ? [reference]
    : [];
  const authorReviewId = writer ? preset?.authorReviewId : undefined;
  const authorBlock = useMemo(() => {
    if (!authorReviewId) return '';
    if (!objective.trim()) return '请填写你想改的地方。';
    if (buffer && writes.includes(buffer.path) && (buffer.state !== 'saved' || buffer.composing))
      return '这份稿件仍在编辑。请先保存，回审改区核对当前版本。';
    try {
      checkAuthorRevision(project, { role: 'writer', mode, authorReviewId }, writes);
      return '';
    } catch (cause) {
      return errorMessage(cause);
    }
  }, [authorReviewId, mode, project, writes, buffer, !!objective.trim()]);
  const canKeep = writer && mode !== 'continue' && mode !== 'baseline';
  const keepPassages = canKeep && kept.length ? kept : undefined;
  const defaultCheck = defaultDeliveryCheck(
    props.settings.review,
    { mode, passage, readingRef, commentIds: preset?.commentIds },
    writes.length
  );
  const checkAfter: DeliveryCheck =
    mode === 'baseline'
      ? 'manual'
      : (check === 'changes' || check === 'reader') && writes.length !== 1
      ? 'manual'
      : check ?? defaultCheck;
  const { autoSequence, sequenceEvery, window: reviewWindow } = props.settings.review;
  const priorChapters = useMemo(
    () =>
      writer && autoSequence && checkAfter === 'full'
        ? priorFullDeliveries(project.files, project.agentTasks, project.manifest.activeWorkId)
        : null,
    [writer, autoSequence, checkAfter, project.files, project.agentTasks, project.manifest.activeWorkId]
  );
  const readPreceding = priorChapters && shouldReadPreceding(priorChapters, writes, sequenceEvery);
  const reviewName =
    agents.find((agent) => agent.id === props.settings.observer.adapter)?.name ||
    props.settings.observer.adapter;
  const reviewAdapter = props.settings.observer.adapter;
  const reviewModel = reviewAdapter === 'codex' ? props.settings.agents.codexReviewModel : undefined;
  const recent = useMemo(
    () => (writer ? recentReadingTime(project.agentTasks, reviewAdapter, checkAfter, reviewModel) : ''),
    [project.agentTasks, writer, reviewAdapter, checkAfter, reviewModel]
  );
  const revision = writer && mode === 'revise' ? preset?.revisionBasis : undefined;
  const goal = external
    ? publicQuestion.trim()
    : revision
    ? [revision, objective.trim() ? '作者补充要求\n' + objective.trim() : ''].filter(Boolean).join('\n\n')
    : objective.trim() || (writer ? WRITING_ACTIONS[mode].hint : ASSISTANTS[role].hint);
  const [started, setStarted] = useState('');
  const index = useMemo(
    () => historyIndex(project),
    [project.agentTasks, project.tasks, project.reviews, project.files]
  );
  const submitted = index.runs.get(started);
  const linked = taskId ? index.tasks.get(taskId) : undefined;
  const changedTask =
    !!taskId &&
    (!linked ||
      linked.status === 'cancelled' ||
      !!linked.removedLinks?.length ||
      !!linked.authorAcceptedAt ||
      (preset?.taskVersion !== undefined && preset.taskVersion !== linked.updatedAt));
  const reading = readsManuscript(role);
  const readingDepth = reading ? depth ?? readingDepthFor(role) : undefined;
  const memory = role === 'memory-curator';
  const primary =
    external || memory ? undefined : writes[0] ?? (preset?.withoutPrimary ? undefined : buffer?.path);
  const inherited = preset?.role === role ? preset?.readPaths : undefined;
  const canReadOne = reading && !!chapter && primary === chapter;
  const reselectScope = !!preset?.reselectScope && preset.role === role && !external;
  const reselectOne = reselectScope && reading && !!preset?.onlyChapter;
  const noReadTarget = reselectOne && !canReadOne;
  const chapterFollowup = canReadOne && !!preset?.parentRunId && !!preset.onlyChapter;
  const onlyChapter =
    (canReadOne && (chapterFollowup || reselectOne || (bare ?? asksForThisChapter(requestText)))) || undefined;
  const chapterReply =
    chapterFollowup && preset?.chapterReplyId ? index.runs.get(preset.chapterReplyId) : undefined;
  const chapterReplyId = chapterFollowup && !omitReply ? preset?.chapterReplyId : undefined;
  const replyHash = chapterReply?.materialSummary?.find((item) => item.source === primary)?.hash;
  const chapterReplyError = !chapterReplyId
    ? ''
    : !replyHash || !chapterReply?.finalMessage?.trim()
    ? '上轮摘要已失效。取消勾选后可以单独问本章。'
    : buffer?.state === 'saved' && buffer.diskHash && buffer.diskHash !== replyHash
    ? '本章已改。取消勾选后可以按新稿提问。'
    : '';
  const missingQuestion = (chapterFollowup || reselectOne) && !objective.trim();
  const heldReads = references ?? inherited ?? linked?.readPaths ?? [];
  const reads =
    memory || external || onlyChapter || noReadTarget || (writer && mode === 'baseline')
      ? []
      : heldReads.filter((name) => name !== primary && !writes.includes(name));
  const { sourceKeys, problems } = useFileSelection(
    project,
    JSON.stringify([viewScope(project), buffer?.path, preset?.nonce, role]),
    primary,
    writes,
    reads,
    heldReads
  );
  const staleFiles = problems.size > 0;
  const fixedSource = !!(
    passage ||
    readingRef ||
    authorReviewId ||
    preset?.parentRunId ||
    preset?.commentIds?.length ||
    changedTask
  );
  const dropUnavailable = () => {
    const keep = (path: string) => !problems.has(path);
    if (writer && writes.some((path) => !keep(path))) {
      setSelection(writes.filter(keep));
      setShowScope(true);
    }
    setReferences(heldReads.filter(keep));
    setEditedReferences((current) => [...new Set([...current, ...problems.keys()])]);
    setKept((current) => current.filter((row) => keep(row.filePath)));
    setError('');
    setConfirmWrite(false);
  };
  const canAddReferences =
    !noReadTarget &&
    !onlyChapter &&
    !memory &&
    !external &&
    !(writer && mode === 'baseline') &&
    project.files.some(
      (f) =>
        f.category === 'manuscript' &&
        !!f.bodyCharacters &&
        f.path !== (writes[0] ?? buffer?.path) &&
        !writes.includes(f.path)
    );
  const detachScope = () => {
    setRecoveredQuestion(false);
    setOmitReply(false);
    setBare(undefined);
    setDepth(undefined);
    typed.current = undefined;
    setKept([]);
    setPublicQuestion('');
    setReferences(undefined);
    setEditedReferences([]);
    showReads(false);
    setWriteResearch(false);
    setShowScope(false);
  };
  const resetGrant = () => {
    setExtraReading('');
    setPairedReading('');
    setSplitScope('');
    setCompareScope('');
    setSwitchedToAdvice(false);
    setConfirmWrite(false);
    if (preset) detach(preset.nonce);
    detachScope();
    setAllowNetwork(false);
    setSelection(undefined);
    setCheck(undefined);
    setObjective('');
    setMode('continue');
    setError('');
  };
  const selected = agents.find((a) => a.id === adapter);
  const records = useMemo(() => sortAgentTasksForDisplay(project.agentTasks), [project.agentTasks]);
  const { history, pinned, running } = useMemo(() => {
    const history: AgentTaskRecord[] = [],
      pinned: AgentTaskRecord[] = [],
      running: AgentTaskRecord[] = [];
    for (const run of records) {
      const active = run.state === 'running' || run.state === 'queued';
      if (active) running.push(run);
      if (run.id === props.inspect?.id) pinned.unshift(run);
      else (active || run.id === started ? pinned : history).push(run);
    }
    return { history, pinned, running };
  }, [records, started, props.inspect?.id]);
  const readingBatch = project.reviewProgress?.status === 'running';
  const overlaps = running.some((row) => row.writePaths?.some((file) => writes.includes(file)));
  const sameTarget =
    contextPack &&
    contextPack.projectId === project.manifest.projectId &&
    contextPack.workId === project.manifest.activeWorkId &&
    contextPack.role === role &&
    contextPack.mode === (writer ? mode : undefined) &&
    contextPack.plan?.intent.creativeTaskId === (external ? undefined : taskId) &&
    contextPack.plan?.intent.authorReviewId === authorReviewId &&
    sameReadingRef(contextPack.plan?.intent.readingRef, readingRef) &&
    contextPack.plan?.intent.parentRunId ===
      (!external && preset?.role === role ? preset.parentRunId : undefined) &&
    samePaths(contextPack.plan?.intent.commentIds, writer ? preset?.commentIds : undefined) &&
    contextPack.filePath === primary &&
    samePaths(contextPack.writePaths, writes) &&
    contextPack.passage?.start === passage?.start &&
    contextPack.passage?.end === passage?.end &&
    contextPack.passage?.hash === passage?.hash;
  // The author can drop a stale reply directly from the materials tab.
  // Only narrow a matching follow-up after its new preview succeeded.
  useLayoutEffect(() => {
    if (
      chapterFollowup &&
      sameTarget &&
      contextPack?.previewed &&
      contextPack.onlyChapter &&
      contextPack.plan &&
      !contextPack.plan.intent.chapterReplyId
    ) {
      setOmitReply(true);
    }
  }, [chapterFollowup, sameTarget, contextPack?.id]);
  // A new reference list invalidates the preview, not the author's exclusions.
  const sameScope =
    sameTarget &&
    !!contextPack.onlyChapter === !!onlyChapter &&
    contextPack.plan?.intent.chapterReplyId === chapterReplyId &&
    !editedReferences.length &&
    samePaths(contextPack.readPaths, reads);
  const compareKey = canKeep && writes.length===1 && writes[0]?.startsWith('manuscript/')
    ? JSON.stringify([viewScope(project), preset?.nonce, mode, writes[0], passage?.start, passage?.end, passage?.hash])
    : '';
  const reread = writer && mode === 'reread';
  const rereadTarget = writer && !fixedSource && !taskId && !preset?.chapterReplyId &&
    !!chapter && writes.length === 1 && writes[0] === chapter;
  const canReread = useMemo(() => rereadTarget && hasDraftedChapter(buffer?.content ?? ''),
    [rereadTarget, buffer?.content]);
  const originalIntent = useMemo(() => {
    if (!reread || !canReread || !chapter || !buffer?.diskHash || buffer.state !== 'saved' ||
        buffer.content !== buffer.savedContent) return '';
    const origin = records.find(row => row.workId === project.manifest.activeWorkId && row.role === 'writer' &&
      row.state === 'completed' && row.mode === 'continue' && row.deliveryHashes?.[chapter] === buffer.diskHash);
    return origin ? currentWritingIntent(origin.objective, true).trim() : '';
  }, [reread, canReread, chapter, records, project.manifest.activeWorkId, buffer]);
  const compareRevision = !!compareKey && (reread || compareScope === compareKey);
  const savedBase = canReread && buffer?.state === 'saved' && !buffer.conflict &&
    buffer.content === buffer.savedContent ? buffer.diskHash : undefined;
  const splitKey = rereadTarget && buffer && mode==='continue' && (!canReread || savedBase) &&
    !passage && !onlyChapter && !preset?.parentRunId && adapter==='codex'
    ? JSON.stringify([viewScope(project), chapter, preset?.nonce, buffer.version, savedBase]) : '';
  const twoPart = !!splitKey && splitScope===splitKey;
  useEffect(()=>{
    if (splitScope && splitScope!==splitKey) setSplitScope('');
  }, [splitScope, splitKey]);
  useEffect(() => {
    if (compareScope && compareScope !== compareKey) setCompareScope('');
  }, [compareScope, compareKey]);
  const historyOptions = useMemo(
    () => writer && mode === 'continue' && !fixedSource && !taskId && writes.length === 1
      ? earlierFiles(project.files, primary, sameTarget ? contextPack : undefined)
      : [],
    [writer, mode, fixedSource, taskId, writes.length, primary, project.files, sameTarget, contextPack]
  );
  const historyKey = historyOptions.length
    ? JSON.stringify([viewScope(project), primary, preset?.nonce, historyOptions])
    : '';
  const historyEnabled = !!historyKey && extraReading === historyKey;
  // A chapter the writer can see is not automatically a reading grant.
  // Offer it only when the second pass would otherwise miss this chapter.
  const readKey = JSON.stringify(reads);
  const comparisons = useMemo(() => {
    if (!writer || checkAfter !== 'full' || readPreceding || staleFiles ||
        writes.length !== 1 || !primary || !reads.length) return [];
    return deliveryReferences(project.files, primary, reads);
  }, [writer, checkAfter, readPreceding, staleFiles, writes.length, primary, readKey, project.files]);
  // The single review grant belongs to these two files, not to every
  // chapter the writer may read. Resolve eligibility again on each edit.
  const pairId = (row: (typeof comparisons)[number]) => JSON.stringify([
    viewScope(project), preset?.nonce, mode, reviewAdapter, reviewModel,
    primary, primary && sourceKeys[primary], row.path, sourceKeys[row.path], row.hash,
  ]);
  const selectedComparison = pairedReading ? comparisons.find(row => pairId(row) === pairedReading) : undefined;
  const reviewReferenceHash = selectedComparison?.hash;
  const reviewReferencePath = reads.length > 1 ? selectedComparison?.path : undefined;
  useEffect(() => {
    if (pairedReading && !selectedComparison) setPairedReading('');
  }, [pairedReading, selectedComparison]);
  const followChanges = historyEnabled && trackReading === historyKey;
  useEffect(() => {
    if (extraReading && extraReading !== historyKey) setExtraReading('');
    if (trackReading && (!historyEnabled || trackReading !== historyKey)) track('');
  }, [extraReading, historyKey, historyEnabled, trackReading]);
  const hasRemoval = editedReferences.some(
    (path) => !reads.includes(path) && path !== primary && !writes.includes(path)
  );
  const omittedAdvice =
    readingRef &&
    sameTarget &&
    contextPack?.items.some((row) => row.kind === 'reading-advice' && !row.included);
  const missingInstruction =
    omittedAdvice &&
    (!objective.trim() || objective.trim() === wholeReadingRequest) &&
    !contextPack?.items.some((row) => row.kind === 'author-note' && row.included && row.content.trim());
  const changedDepth = sameTarget && reading && !!contextPack?.plan && contextPack.plan.effort !== readingDepth;
  const changedSettings = previewSettingsChanged(contextPack, props.settings);
  const changedSource = sameTarget && props.changedSource;
  const previewMatches =
    !changedSource &&
    sameScope &&
    !changedSettings &&
    !changedDepth &&
    contextPack?.task === goal &&
    (!contextPack.plan ||
      (sameLines(contextPack.plan.intent.keepPassages, keepPassages) &&
        contextPack.plan.intent.adapterId === adapter &&
        contextPack.plan.intent.reviewReferenceHash === reviewReferenceHash &&
        contextPack.plan.intent.reviewReferencePath === reviewReferencePath &&
        contextPack.plan.intent.checkAfter === (writer ? checkAfter : undefined)));
  const readyPreview = previewMatches && contextPack?.previewed ? contextPack : undefined;
  const referenceSummary = useMemo(() => writerReferences(readyPreview)?.summary, [readyPreview]);
  const completePaths = useMemo(() =>
    readyPreview ? [...wholeChapters(historyOptions, readyPreview).keys()].sort() : [],
    [readyPreview, historyOptions]);
  const completeChapters = completePaths.length;
  // Explicitly rebuilding a preview can allocate a new id. Bind this choice
  // to the actual materials and the chapters still present in full.
  const repeatKey = historyEnabled && completeChapters && contextPack
    ? JSON.stringify([historyKey, contextPack.inputHash || contextPack.id, completePaths])
    : '';
  const briefRepeats = !!repeatKey && repeatScope === repeatKey;
  useEffect(() => {
    if (repeatScope && !briefRepeats) setRepeatScope('');
  }, [repeatScope, briefRepeats]);
  const [discardedRetry, setDiscardedRetry] = useState<number>();
  const linkedSelection = useMemo(
    () => (preset && preset.role === role && !external ? linkedExclusions(project, preset) : undefined),
    [preset, role, external, project.agentTasks, project.tasks, project.reviews, project.manifest]
  );
  const discarded = !!preset && preset.nonce === discardedRetry;
  const inheritedSelection = discarded ? undefined : preset?.retrySelection ?? linkedSelection;
  const needsReview = !!(linkedSelection || inheritedSelection) && !external;
  const restoring = needsReview && !contextPack?.previewed && !started;
  const outdated = contextPack?.previewed && !previewMatches && !external;
  const customized = useMemo(
    () =>
      !!contextPack?.omittedFactIds?.length ||
      contextPack?.items.some((row) => row.manual || row.kind === 'author-note'),
    [contextPack]
  );
  const mustRefresh =
    (outdated && (changedSource || needsReview || customized || (sameTarget && !sameScope))) ||
    (hasRemoval && !external);
  const inspectAdvice = switchedToAdvice && role !== 'writer' && !(previewMatches && contextPack?.previewed);
  const changedChapterScope =
    !!contextPack?.previewed &&
    reading &&
    (!!contextPack.onlyChapter !== !!onlyChapter || contextPack.plan?.intent.chapterReplyId !== chapterReplyId);
  const recheckSelection = reselectScope && !(previewMatches && contextPack?.previewed);
  const needsPreview = !!(restoring || mustRefresh || inspectAdvice || changedChapterScope || recheckSelection);
  const inferred = writer && mode !== 'baseline' ? intentChoice(requestText) : undefined;
  const suggestion = inferred?.role === 'writer' && mode !== 'continue' ? undefined : inferred;
  const explicitRead = requestsAdviceOnly(requestText);
  const chapterOnlyAdvice = asksForThisChapter(requestText);
  // "Don't edit" is compatible with a read-only planning or canon request.
  // Planning cannot honour a chapter-only grant, so offer a scoped reader instead.
  const adviceRole =
    suggestion && suggestion.role !== 'writer' && (!chapterOnlyAdvice || readsManuscript(suggestion.role))
      ? suggestion.role
      : 'editor';
  const wantsAdvice = writes.length > 0 && (explicitRead || (!!suggestion && suggestion.role !== 'writer'));
  const conflict = wantsAdvice && !confirmWrite;
  const openingTarget = writer && mode === 'continue' && !fixedSource && !passage && !taskId &&
    !!chapter && writes.length === 1 && writes[0] === chapter;
  const firstChapter = useMemo(() =>
    openingTarget && storyOrder(project.files).chapters[0]?.path === chapter,
    [openingTarget, chapter, project.files]);
  const blankOpening = useMemo(() => firstChapter && !hasDraftedChapter(buffer?.content ?? ''),
    [firstChapter, buffer?.content]);
  const requestedThreads =
    !chapterOnlyAdvice && (adviceRole === 'canon-keeper' || role === 'canon-keeper')
      ? threadLimit(requestText)
      : undefined;
  const threadTarget = useMemo(() => {
    if (!requestedThreads) return;
    const { chapters } = storyOrder(project.files);
    const count = Math.min(requestedThreads, chapters.length);
    return count ? { through: chapters[count - 1].path, count } : undefined;
  }, [project.files, requestedThreads]);
  // Most drafts target the visible editor, already fenced by editorId and
  // version. Include the catalogue versions for a separate target, too.
  const otherTargets = wantsAdvice ? writes.filter((path) => path !== buffer?.path) : [];
  const otherVersions = otherTargets.length
    ? project.files
        .filter((row) => otherTargets.includes(row.path))
        .map((row) => [row.path, row.hash, row.unreadable])
    : undefined;
  const offerAdvice =
    writer &&
    chapter &&
    writes.length === 1 &&
    writes[0] === chapter &&
    !passage &&
    !authorReviewId &&
    !readingRef &&
    !taskId &&
    !revision &&
    !preset?.parentRunId &&
    !preset?.commentIds?.length &&
    !keepPassages &&
    !needsReview &&
    !customized &&
    !hasRemoval &&
    !reads.length;
  const changeWritingMode = (next: WritingMode) => {
    setMode(next);
    setCheck(undefined);
    if (typed.current?.role === 'writer' && typed.current.kind === 'intent' && typed.current.text === objective && props.unsent?.snapshot().includes(typed.current))
      typed.current = props.unsent?.edit(typed.current, { ...typed.current, mode: next });
  };
  const switchToAdvice = () => {
    if (!offerAdvice || busy || props.preparingMaterials) return;
    const previous = typed.current;
    resetGrant();
    setStarted('');
    setRole(adviceRole);
    setObjective(objective);
    typed.current = props.unsent?.edit(previous, {
      text: objective,
      path: chapter,
      kind: 'intent',
      role: adviceRole,
      singleChapterDepth: chapterOnlyAdvice && readsManuscript(adviceRole) ? readingDepthFor(adviceRole) : undefined,
    });
    onContext(null);
    setSwitchedToAdvice(true);
    if (adviceRole === 'canon-keeper') showReads(true);
  };
  const memoryGap = useMemo(() => {
    if (!memory) return '';
    if (sameTarget && contextPack?.previewed) return memoryShortfall(contextPack.items);
    return explainedChoices(project.comments, 2).length < 2
      ? '请先在审改里说明两处不同原句的取舍理由，或直接在本书风格里记一条。'
      : '';
  }, [memory, sameTarget, contextPack, project.comments]);
  const multipleRunning = running.length > 1;
  const active = running.find((record) => record.role === role);

  useEffect(() => {
    setSwitchedToAdvice(false);
    setRole(preset?.role || defaultRole(buffer?.path));
    setMode(preset?.mode || 'continue');
    setCheck(preset?.checkAfter);
    if (preset?.originalAdapter) setAdapter(preset.originalAdapter);
    setObjective(preset?.objective || '');
    detachScope();
    setBare(preset?.onlyChapter);
    setDepth(preset?.readingDepth);
    if (preset?.pendingTextToken)
      typed.current = props.unsent?.snapshot().find((row) => row.token === preset.pendingTextToken);
    setKept(preset?.keepPassages ?? []);
    setPublicQuestion(preset?.publicLookup?.question ?? '');
    setSelection(preset?.writePaths);
    setShowScope(preset?.role === 'writer' && preset?.writePaths?.length === 0);
    setAllowNetwork(false);
    setError('');
    setStarted('');
    setStopped(false);
    if (panel.current && !props.inspect) {
      panel.current.scrollTop = 0;
      // Typing immediately after choosing a passage must edit the request,
      // never replace the highlighted sentence in the manuscript.
      if (preset?.role === 'writer' && (preset.passage || preset.readingRef))
        intentEditor.current?.focus({ preventScroll: true });
    }
  }, [props.preset?.nonce, buffer?.path]);

  const identity = JSON.stringify([
    viewScope(project),
    props.preset?.nonce,
    changedTask,
    authorReviewId,
    authorBlock,
    buffer?.path,
    buffer?.editorId,
    buffer?.version,
    goal,
    otherVersions,
    sourceKeys,
    staleFiles,
    onlyChapter,
    chapterReplyId,
    role,
    mode,
    readingDepth,
    adapter,
    writes,
    reads,
    editedReferences,
    historyEnabled ? historyKey : '',
    twoPart,
    followChanges,
    briefRepeats ? repeatKey : '',
    compareRevision,
    allowNetwork,
    passage?.hash,
    keepPassages,
    checkAfter,
    reviewReferenceHash,
    reviewReferencePath,
    props.settings.agents,
    props.settings.observer.adapter,
    props.settings.review,
    props.settings.navigator,
  ]);
  const currentRequest = useRef(identity);
  useLayoutEffect(() => {
    currentRequest.current = identity;
    setConfirmWrite(false);
    return () => {
      currentRequest.current = '';
    };
  }, [identity]);
  useLayoutEffect(() => {
    if (switchedToAdvice) intentEditor.current?.focus({ preventScroll: true });
  }, [switchedToAdvice]);
  const criteria =
    authorReviewId && (mode === 'revise' || mode === 'rewrite')
      ? revisionCriteria(mode)
      : linked?.completionCriteria?.length
      ? linked.completionCriteria
      : writer
      ? ['保留作者明确指定的情节、语气和留白', '只修改本次授权的文字']
      : [];
  const intent = {
    creativeTaskId: external ? undefined : taskId,
    adapterId: adapter,
    reasoningEffort: readingDepth,
    authorReviewId,
    readingRef,
    keepPassages,
    checkAfter: writer ? checkAfter : undefined,
    reviewReferenceHash,
    reviewReferencePath,
    revisionNote: revision ? objective.trim() || undefined : undefined,
    chapterReplyId,
    parentRunId: !external && preset?.role === role ? preset.parentRunId : undefined,
    commentIds: writer ? preset?.commentIds : undefined,
    navigationScope: role === 'architect' ? preset?.navigationScope : undefined,
    completionCriteria: criteria,
  };
  const capturing = useRef(false);
  const keepLine = async () => {
    if (!canKeep || !buffer || busy || capturing.current || !props.onKeepLine) return;
    capturing.current = true;
    setBusy(true);
    const before = identity;
    try {
      const row = await props.onKeepLine();
      if (!row || before !== currentRequest.current) return;
      const next = linesFromSelection(row, kept);
      await validateLines(next);
      if (before !== currentRequest.current) return;
      setKept(next);
      setError('');
    } catch (cause) {
      if (before === currentRequest.current) setError(errorMessage(cause));
    } finally {
      capturing.current = false;
      setBusy(false);
    }
  };
  const validateLines = async (lines = keepPassages) => {
    if (!lines) return;
    const scope = { role, mode, passage, keepPassages: lines };
    checkKeptLines(scope, writes);
    const sources = new Map<string, { content: string; hash: string }>();
    for (const path of new Set(lines.map((item) => item.filePath))) {
      const draft =
        buffer?.path === path
          ? { hash: await sha256(buffer.content), content: buffer.content }
          : await window.workbench.readFile(path, viewScope(project));
      sources.set(path, draft);
    }
    checkKeptLines(scope, writes, (path) => sources.get(path));
    if (identity !== currentRequest.current) throw new Error('稿件或要求有变化，请重新核对保留的原句。');
  };
  const assemble = async (inspect = false) => {
    if (inspect && keepPassages) await validateLines();
    const file =
      external || memory || !primary
        ? null
        : buffer?.path !== primary
        ? await window.workbench.readFile(primary, viewScope(project))
        : buffer;
    const request: ContextRequest & ReturnType<typeof viewScope> = {
      ...viewScope(project),
      task: goal,
      sourceKeys,
      onlyChapter,
      role,
      passage,
      mode: writer ? mode : undefined,
      filePath: primary,
      content: file?.content,
      writePaths: writes,
      readPaths: reads,
      budget: Math.min(80_000, Math.max(28_000, (writes.length + reads.length) * 8000)),
    };
    if (inspect || readingRef || reviewReferenceHash) request.intent = intent;
    if (inspect) {
      const prior =
        sameTarget && contextPack
          ? contextPack
          : retryPreferences(
              request,
              contextPack ? (discarded ? undefined : linkedSelection) : inheritedSelection
            );
      if (prior && sameScope) request.preferences = { ...prior, task: goal, previewed: false };
      else if (sameTarget || editedReferences.length)
        request.preferences = referencePreferences(request, prior, editedReferences);
      else request.preferences = prior;
    }
    const pack = await window.workbench.createContextPack(request);
    if (
      identity !== currentRequest.current ||
      pack.projectId !== project.manifest.projectId ||
      pack.workId !== project.manifest.activeWorkId
    )
      throw new Error('任务或稿件已变化，请按当前内容重新准备。');
    if (inspect) {
      setEditedReferences([]);
      onContext({ ...pack, previewed: true });
    }
    return pack;
  };

  // Buttons and the keyboard route must agree. In particular, an empty
  // permission list is not an invitation to use the file behind this form.
  const noTarget = writer && !writes.length;
  const previewBlock =
    (busy && '正在准备本轮任务') ||
    (staleFiles && '请先核对失效选择') ||
    (changedTask && '请从任务页重新准备') ||
    authorBlock ||
    chapterReplyError ||
    (noReadTarget && '请先打开要读的章节') ||
    (missingQuestion && '请先写下问题') ||
    (props.preparingMaterials && '正在更新材料') ||
    (noTarget && '请先选择要改的章节') ||
    (reread && !canReread && '请在已有正文的当前章节使用通读改一版') ||
    '';
  const sendBlock =
    previewBlock ||
    (conflict && '请先核对是否允许改稿') ||
    (needsPreview && '请先核对本轮材料') ||
    (readingBatch && '请先暂停分组审阅') ||
    (missingInstruction && '请说明你想怎么改') ||
    memoryGap ||
    (overlaps && '已有任务在改这份稿件') ||
    (active && '这位助手正在处理另一项任务') ||
    (!selected?.available && '请检查写作助手的连接') ||
    (external && !allowNetwork && '请单独确认本轮是否联网') ||
    (external && !publicQuestion.trim() && '请单独填写可以公开检索的问题') ||
    undefined;
  const run = async () => {
    if (role === 'release-assistant') {
      props.onSubmission();
      return;
    }
    if (capturing.current || sendBlock) {
      if (noTarget && !busy) setShowScope(true);
      return;
    }
    const request = new ModelRequest(window.workbench);
    if (contextPack) props.onSending?.(contextPack.id);
    setBusy(true);
    setPreparing(request);
    setStopped(false);
    setError('');
    setStarted('');
    try {
      if (keepPassages) await validateLines();
      if (
        passage &&
        (!buffer || passage.filePath !== buffer.path || passage.hash !== (await sha256(buffer.content)))
      )
        throw new Error('正文已变动，请重新选择要修改的段落。');
      request.check();
      if ((writes.length || (reading && buffer?.content !== buffer?.savedContent)) && !(await props.onSave()))
        throw new Error('没有保存成功，请检查当前稿件。');
      request.check();
      const pack = external ? undefined : readyPreview ?? await assemble();
      if (identity !== currentRequest.current) throw new Error('任务或材料已改变，请重新发起。');
      const acknowledge = external
        ? undefined
        : props.unsent?.onSubmission(buffer?.path, role, typed.current, pack);
      const record = await request.run((requestId) =>
        window.workbench.runAgent({
          requestId,
          ...viewScope(project),
          ...intent,
          role,
          mode: writer ? mode : undefined,
          objective: goal,
          onlyChapter,
          trackIntent: true,
          taskVersion: external ? undefined : preset?.taskVersion,
          scope: memory ? [] : writer || role === 'researcher' ? writes : primary ? [primary] : ['planning'],
          writePaths: writes,
          readPaths: reads,
          passage,
          contextPack: pack,
          compareRevision: compareRevision || undefined,
          twoPart: twoPart || undefined,
          twoPartFromHash: twoPart ? savedBase : undefined,
          historyGrant: historyEnabled ? historyOptions.map(({filePath,hash})=>({filePath,hash})) : undefined,
          followChanges: followChanges || undefined,
          briefRepeats: briefRepeats || undefined,
          commentVersions: writer ? preset?.commentVersions : undefined,
          publicRetryId: external ? publicLookup?.id : undefined,
          allowNetwork: role === 'researcher' && allowNetwork,
        })
      );
      acknowledge?.();
      setPreparing(null);
      if (contextPack) props.onSent?.(contextPack.id);
      // The recorded attempt owns these choices now. A later submission must
      // never inherit a public-search grant, an old passage or a file selection.
      if (identity === currentRequest.current) {
        resetGrant();
        if (panel.current) panel.current.scrollTop = 0;
        setStarted(record.id);
      }
      await onRefresh();
    } catch (cause) {
      if (request.cancelled) setStopped(true);
      else setError(errorMessage(cause));
      await onRefresh();
    } finally {
      if (contextPack) props.onSending?.();
      setPreparing(null);
      setBusy(false);
    }
  };

  return (
    <div className="panel-content agents-panel" ref={panel}>
      {pinned.length > 0 && (
        <section aria-label="本轮进度" className="agent-pinned">
          {pinned.map((run) => (
            <RunCard key={run.id} record={run} options={props} index={index} recent />
          ))}
        </section>
      )}
      <div className="agent-compose">
        {pinned.length > 0 && <h3>下一次委托</h3>}
        <div inert={busy}>
          <div className="compose-row">
            <Select
              aria-label="想做什么"
              value={role}
              onChange={(event) => {
                if (event.target.value === 'release-assistant') {
                  props.onSubmission();
                  return;
                }
                detach(props.preset?.nonce);
                detachScope();
                setCheck(undefined);
                setMode('continue');
                setSwitchedToAdvice(false);
                setRole(event.target.value as AgentRole);
                setObjective('');
                setError('');
                setStarted('');
                setSelection(undefined);
                setAllowNetwork(false);
              }}
            >
              {Object.entries(ASSISTANTS)
                .filter(([id]) => id !== 'observer')
                .map(([id, option]) => (
                  <option key={id} value={id}>
                    {id === 'release-assistant' ? '复盘与交稿 · 本机检查' : option.name}
                  </option>
                ))}
            </Select>
            {reading && (
              <Select
                aria-label="本次阅读深度"
                value={readingDepth}
                onChange={({ target }) => {
                  if (isReadingDepth(target.value)) {
                    setDepth(target.value);
                    rememberLimit(!!onlyChapter, target.value);
                  }
                }}
              >
                <option value="low">较快 · 聚焦所问</option>
                <option value="medium">适中 · 兼看前后文</option>
                <option value="high">深入 · 多方核对</option>
              </Select>
            )}
            {writer && (
              <Select
                aria-label="写作方式"
                disabled={!!readingRef}
                value={mode}
                onChange={(event) => {
                  if (preset?.commentIds?.length && event.target.value !== 'revise') {
                    setError('这次已带入意见。如需换一种写法，请先另起一次写作。');
                    return;
                  }
                  if (kept.length && ['continue', 'baseline'].includes(event.target.value)) {
                    setError('这次修改已指定保留原句。请先移除，或另起一项任务。');
                    return;
                  }
                  changeWritingMode(event.target.value as WritingMode);
                }}
              >
                {Object.entries(WRITING_ACTIONS)
                  .filter(
                    ([id]) =>
                      (!authorReviewId || id === 'revise' || id === 'rewrite') &&
                      (id !== 'reread' || canReread || reread) &&
                      (id !== 'baseline' || props.settings.evaluation.enabled) &&
                      (!passage || !['continue', 'baseline'].includes(id))
                  )
                  .map(([id, action]) => (
                    <option key={id} value={id}>
                      {action.label}
                    </option>
                  ))}
              </Select>
            )}
          </div>
          {kept.length ||
          reselectScope ||
          authorReviewId ||
          preset?.commentIds?.length ||
          preset?.passage ||
          readingRef ||
          preset?.parentRunId ||
          preset?.creativeTaskId ||
          publicLookup ? (
            <div className="linked-request">
              {chapterFollowup && <span>本章追问</span>}
              {revision && !taskId && !preset?.parentRunId && <span>发送后另建改稿任务</span>}
              <button
                className="text-action"
                onClick={() => {
                  onContext?.(null);
                  resetGrant();
                  setStarted('');
                }}
              >
                {revision && !taskId && !preset?.parentRunId ? '不带意见另写' : '另起一项任务'}
              </button>
            </div>
          ) : null}
          {reselectScope && (
            <p className="material-notice" role="status">
              {reselectOne ? '只带回问题，未附旧答复。' : '原授权已结束，未带入原来的材料选择。'}
              {noReadTarget
                ? '请先打开要读的章节，再从记录里重新选择。'
                : reselectOne
                ? '现在只读「' + navigation.chapterLabel(chapter!) + '」。'
                : ''}
              {!noReadTarget && recheckSelection && '请点“本轮材料”核对范围。'}
            </p>
          )}
          {staleFiles && !changedTask && (
            <div className="material-notice" role="alert">
              {Array.from(problems, ([name, problem]) => sourceProblemText(chapterLabel(name), problem)).join(
                ''
              )}
              {fixedSource || problems.has(buffer?.path ?? '') ? (
                <p>请从目录打开原稿，或恢复后再继续。</p>
              ) : (
                <button type="button" className="text-action" onClick={dropUnavailable}>
                  移除失效选择
                </button>
              )}
            </div>
          )}
          {authorBlock && (
            <p role="alert" className="form-error">
              {authorBlock}
            </p>
          )}
          {changedTask && (
            <p className="form-error" role="alert">
              这项任务已变化，请从任务页重新准备，或另起一项任务。
            </p>
          )}
          {readingRef && finding && (
            <Disclosure
              className="chosen-issues"
              keepMounted
              label={
                <>
                  {finding.category === 'voice' ? '文风' : '结构诊断'}建议 ·{' '}
                  {omittedAdvice ? '本轮已排除' : '仅供参考，可在材料里排除'}
                </>
              }
            >
              <p tabIndex={0}>{readingAdvice(finding, readingRef.range)}</p>
            </Disclosure>
          )}
          {missingInstruction && (
            <p role="alert" className="form-error">
              已排除建议，请在下面说明你想怎么改。
            </p>
          )}
          {revision && (
            <Disclosure
              className="chosen-issues"
              label={'已带入 ' + preset?.commentIds?.length + ' 处意见和原句'}
            >
              <p tabIndex={0}>{revision}</p>
            </Disclosure>
          )}
          {memory && (
            <p className="public-question">
              只带入本书最近最多 20
              处写过理由的取舍及本轮说明。在“本轮材料”可逐条排除。整理结果须经你采用才生效。
            </p>
          )}
          {external ? (
            <>
              <p className="public-question">
                只发送下方的公开问题。不会附带正文、资料、历史任务或偏好。请去掉书名、情节和私人信息。
              </p>
              <textarea
                value={publicQuestion}
                autoFocus
                aria-label="可公开检索的问题"
                placeholder="只写公开资料问题，例如，清代驿站如何换马？"
                maxLength={1500}
                onChange={(event) => setPublicQuestion(event.target.value)}
              />
            </>
          ) : (
            <textarea
              key={preset?.nonce ?? role + '-' + (writer ? mode : '')}
              ref={intentEditor}
              value={objective}
              aria-label="这次的创作意图"
              placeholder={
                chapterFollowup
                  ? '想再问什么？'
                  : revision
                  ? '补充要求（选填），比如想保留哪些细节、哪句不要动。'
                  : writer
                  ? WRITING_ACTIONS[mode].hint
                  : ASSISTANTS[role].hint
              }
              onChange={(event) => typeIntent(event.target.value)}
              onKeyDown={(event) => {
                if (
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229 &&
                  !event.repeat &&
                  !event.defaultPrevented &&
                  primaryShortcut(event) &&
                  event.key === 'Enter'
                ) {
                  event.preventDefault();
                  void run();
                }
              }}
            />
          )}
          {originalIntent && !objective.trim() && (
            <Disclosure label="看写这版时的要求">
              <p className="material-notice">{originalIntent}</p>
              <button type="button" className="text-action" disabled={busy || props.preparingMaterials}
                onClick={() => {
                  typeIntent(originalIntent);
                  intentEditor.current?.focus();
                }}>
                用作这次的要求，仍可修改
              </button>
            </Disclosure>
          )}
          {blankOpening && !wantsAdvice && !requestText.includes(openingIdea) && (
              <Disclosure label="试试从人物的眼光起笔">
                <p className="material-notice">{openingIdea}</p>
                <button type="button" className="text-action" disabled={busy || props.preparingMaterials}
                  onClick={() => {
                    typeIntent(objective + (objective ? '\n' : '') + openingIdea);
                    intentEditor.current?.focus();
                  }}>
                  添到这次的创作意图，仍可修改
                </button>
              </Disclosure>
            )}
          {!conflict && offerAdvice && suggestion?.role === 'writer' && (
            <p className="material-notice">
              当前会在末尾接写。
              <button type="button" className="text-action" disabled={props.preparingMaterials}
                onClick={() => changeWritingMode(suggestion.mode)}>
                换成{WRITING_ACTIONS[suggestion.mode].label}
              </button>
            </p>
          )}
          {threadTarget && props.onOpenThreads && ((conflict && offerAdvice) || role === 'canon-keeper') && (
            <p className="material-notice">
              只看本部已有记录，不向模型发送正文。
              {threadTarget.count !== requestedThreads && '目录只有 ' + threadTarget.count + ' 篇。'}
              <button type="button" className="text-action" disabled={busy || props.preparingMaterials}
                onClick={() => props.onOpenThreads?.(threadTarget.through)}>
                按目录看前 {threadTarget.count} 篇待回收线索 · 到{chapterLabel(threadTarget.through)}
              </button>
            </p>
          )}
          {conflict && (
            <div className="intent-warning" role="group" aria-label="核对改稿范围">
              <p role="status">
                {explicitRead ? '你提到了只读或不改稿。' : '这项要求可以先只读处理。'}{writer ? '“' + WRITING_ACTIONS[mode].label + '”' : '这项操作'}会改动
                {passage ? '选段' : writes.map(fileTitle).join('、')}。
                {passage ? '只想提问时，请在原文选“问选段”。' : ''}
              </p>
              {offerAdvice && props.onCompareHistory && wantsComparison(requestText) && (
                <>
                  <p>单读现稿无法判断改得好不好。可以从本地历史挑一版，隐藏来源自己读两稿。</p>
                  <button type="button" disabled={buffer?.state !== 'saved' || !!buffer.conflict}
                    onClick={props.onCompareHistory}>
                    {buffer?.state === 'saved' && !buffer.conflict ? '选一版匿名比较' : '先保存现稿再比较'}
                  </button>
                </>
              )}
              {offerAdvice && (
                <button
                  className="primary"
                  type="button"
                  disabled={props.preparingMaterials}
                  onClick={switchToAdvice}
                >
                  {adviceRole === 'editor' ? '改为只读诊断' : '只读 · ' + ASSISTANTS[adviceRole].name}
                </button>
              )}
              <button type="button" className="text-action" onClick={() => setConfirmWrite(true)}>
                仍允许改稿
              </button>
            </div>
          )}
          {inspectAdvice && (
            <p className="material-notice" role="status">
              {role === 'canon-keeper' ? '先选要核对的前文，在“本轮材料”查看实际覆盖的章节。' :
              '已保留问题。先打开“本轮材料”核对阅读范围，再开始分析。'}
            </p>
          )}
          {!external && props.unsent && (
            <UnsentDrawer
              store={props.unsent}
              recoverToken={preset?.recoverToken}
              canReadOne={canReadOne}
              role={role}
              path={buffer?.path}
              pack={contextPack}
              objective={objective}
              onRecover={(text, source) => {
                typeIntent(text, source);
                intentEditor.current?.focus();
              }}
            />
          )}
          {passage && <PassageScope passage={passage} />}
          {writer && !passage ? (
            <div className="writer-chapter-scope">
              {readingRef || reread ? (
                <div className="scope-note">只改本章 · {writes.map(navigation.chapterLabel).join('、')}</div>
              ) : authorReviewId ? (
                <div className="scope-note">
                  按你的读稿意见 · 只改 {writes.map(navigation.chapterLabel).join('、')}
                </div>
              ) : (
                <>
                  <ChapterScopeButton
                    selected={writes}
                    open={showScope}
                    onToggle={() => setShowScope(!showScope)}
                    unavailable={problems}
                  />
                  {showScope && (
                    <ChapterPicker
                      chapters={project.files}
                      selected={writes}
                      onChoose={setSelection}
                      blocked={[...problems.keys()]}
                    />
                  )}
                </>
              )}
            </div>
          ) : (
            !passage && (
              <div className="scope-note">
                {writes.length ? '只改资料 · ' + writes.map(fileTitle).join('、') : '只提供建议，不改动文件'}
              </div>
            )
          )}
          {canKeep && ((chapter && writes.includes(chapter) && props.onKeepLine) || kept.length > 0) && (
            <div className="keep-lines">
              {chapter && writes.includes(chapter) && props.onKeepLine && (
                <button
                  type="button"
                  disabled={kept.length >= lineLimit}
                  title="在正文选中不能改的文字，再点这里。跨行时逐行保留，最多 8 处。"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void keepLine()}
                >
                  保留选中原句{kept.length ? ' · ' + kept.length : ''}
                </button>
              )}
              {kept.map((line, i) => {
                const inherited = preset?.keepPassages?.some((row) => sameLine(row, line));
                return (
                  <div key={line.filePath + line.start}>
                    <q>{line.quote}</q>
                    {inherited ? (
                      <small>沿用上次要求</small>
                    ) : (
                      <button
                        type="button"
                        aria-label={'移除保留的第 ' + (i + 1) + ' 句'}
                        onClick={() => {
                          setKept(kept.filter((item) => item !== line));
                          setError('');
                        }}
                      >
                        移除
                      </button>
                    )}
                  </div>
                );
              })}
              {!!kept.length && <small>仅限这次改稿。原句变动、重复或次序对调时，整轮不写入。</small>}
            </div>
          )}
          {canReadOne && recoveredQuestion && !chapterFollowup && (
            <p role="status" className="material-notice">
              已找回问题，未附上次答复。需要它时，请从原任务点“继续问本章”。
            </p>
          )}
          {canReadOne && (
            <ChapterReadScope
              only={!!onlyChapter}
              locked={chapterFollowup || reselectOne}
              onChange={(checked) => {
                rememberLimit(checked, readingDepth);
                setBare(checked);
                showReads(false);
                setError('');
              }}
              reply={chapterReply}
              include={!!chapterReplyId}
              problem={chapterReplyError}
              onInclude={(checked) => {
                setOmitReply(!checked);
                setError('');
              }}
            />
          )}
          {(canAddReferences || reads.length > 0) && (
            <div className="writer-chapter-scope reference-picker">
              <ChapterScopeButton
                selected={reads}
                reference
                open={showReferences}
                onToggle={() => showReads(!showReferences)}
                unavailable={problems}
              />
              {!showReferences && writer && (!!preset?.talkReadings?.length || !!compareKey) && (
                <small>
                  {compareKey ? '展开可对照前后章。' : ''}
                  {!!preset?.talkReadings?.length && '可选讨论时读过的章节。'}
                  自动选入的正文见“本轮材料”。
                </small>
              )}
              {showReferences && (
                <ChapterPicker
                  chapters={project.files}
                  selected={reads}
                  together={writer ? preset?.talkReadings : undefined}
                  revising={compareKey ? writes[0] : undefined}
                  onChoose={(next) => {
                    const oldSet = new Set(reads),
                      nextSet = new Set(next);
                    const changed = [
                      ...reads.filter((p) => !nextSet.has(p)),
                      ...next.filter((p) => !oldSet.has(p)),
                    ];
                    setEditedReferences((current) => [...new Set([...current, ...changed])]);
                    setReferences(next);
                  }}
                  reference
                  blocked={[...problems.keys(), ...writes, ...(primary ? [primary] : [])]}
                />
              )}
            </div>
          )}
          {reread && (
            <p className="material-notice">写手可以保留原稿。有试改就先匿名比较两稿，确定更好且没有待核实的问题才替换。试稿可在本地历史查看。</p>
          )}
          {!!compareKey && !reread && (
            <label className="check-line">
              <input type="checkbox" checked={compareRevision} disabled={busy}
                onChange={e=>setCompareScope(e.target.checked ? compareKey : '')} />
              本次先匿名比较两稿。试改明确更好才替换，没采用的稿可到本地历史查看。
            </label>
          )}
          {splitKey && (
            <label className="check-line">
              <input type="checkbox" checked={twoPart} disabled={busy}
                onChange={e=>setSplitScope(e.target.checked ? splitKey : '')} />
              {savedBase
                ? '本次分两次接完本章。保留原稿，第一次新增连同原稿另存本地历史，接完才写入。请说清字数是只算新增还是含原稿。'
                : '本次分两次交一份初稿。长章常中断时可试。前段留在本地历史，整章写完才填入正文。'}
            </label>
          )}
          {historyOptions.length > 0 && (
            <label className="check-line">
              <input type="checkbox" checked={historyEnabled} disabled={busy}
                onChange={e=>setExtraReading(e.target.checked ? historyKey : '')} />
              本次允许在本部前 {historyOptions.length} 篇可用原稿里按需补读，另用一次请求，最多补充六千字符。手动排除的章节不参与。
            </label>
          )}
          {completeChapters > 0 && <p className="muted">
            {completeChapters === historyOptions.length
              ? '本轮已带齐这 ' + completeChapters + ' 篇全文。不补读也会送给写手。'
              : '本轮已带上其中 ' + completeChapters + ' 篇全文。'}
          </p>}
          {historyEnabled && completeChapters > 0 && (
            <label className="check-line">
              <input type="checkbox" checked={briefRepeats} disabled={busy}
                onChange={e=>setRepeatScope(e.target.checked ? repeatKey : '')} />
              已带全文的地方只用短句提示位置，其他地方仍补读原段。
            </label>
          )}
          {historyEnabled && (
            <label className="check-line">
              <input type="checkbox" checked={followChanges} disabled={busy}
                onChange={e=>track(e.target.checked ? historyKey : '')} />
              也查后来发生的变化。先从以上范围多看最多一千五百字符的线索，再选原文。仍只用一次补读。
            </label>
          )}
          {writer && !conflict && mode !== 'baseline' && (
            <div className="review-choice">
              <div>
                <b>交稿后</b>
                <Select
                  aria-label="本次交稿后"
                  value={checkAfter}
                  onChange={(e) => setCheck(e.target.value as DeliveryCheck)}
                >
                  <option value="manual">只写作，我自己读</option>
                  {writes.length === 1 && <option value="changes">只看改动片段 · 1 次</option>}
                  {writes.length === 1 && <option value="reader">读者试读本章 · 1 次</option>}
                  <option value="full">整章精读 · 每组 2 遍</option>
                </Select>
              </div>
              {!!comparisons.length && (reads.length === 1 ? (
                <label className="network-task-toggle">
                  <input type="checkbox" checked={!!reviewReferenceHash}
                    onChange={e => setPairedReading(e.target.checked ? pairId(comparisons[0]) : '')} />
                  第二遍也对照{chapterLabel(comparisons[0].path)}（只读）
                </label>
              ) : (
                <div>
                  <b>第二遍另看前文</b>
                  <Select aria-label="第二遍另对照一章" value={selectedComparison?.path ?? ''}
                    onChange={e => {
                      const row = comparisons.find(file => file.path === e.target.value);
                      setPairedReading(row ? pairId(row) : '');
                    }}>
                    <option value="">不另选</option>
                    {comparisons.map(row => <option key={row.path} value={row.path}>{chapterLabel(row.path)}</option>)}
                  </Select>
                </div>
              ))}
              <small>
                {compareRevision && checkAfter==='manual' ? '写作 1 次，不另行审阅' : reviewCost(checkAfter, writes.length,twoPart)}
                {compareRevision && ' · 有试改时另用 1 次比较'}
                {historyEnabled && ' · 另用 1 次补读'}
                {checkAfter !== 'manual' && (
                  <>
                    {' '}
                    · {reviewName}
                    <br />
                    {checkAfter === 'reader'
                      ? '只读本章，不核对设定与旧意见。超过 6,000 字符不送读'
                      : checkAfter === 'changes'
                      ? '最多查 3 处、5,600 个字符，整章待审'
                      : readPreceding
                      ? '可能连读前章，每组最多 ' + reviewWindow + ' 章，再核对资料'
                      : writes.length === 1 && reads.length
                      ? '先读本章，第二遍可参考相邻章。以审阅报告列出的章节为准'
                      : '独立读改动章，再核对资料'}
                    {recent && (
                      <>
                        <br />
                        {recent}
                      </>
                    )}
                  </>
                )}
              </small>
            </div>
          )}
          {role === 'researcher' && reference && !external && (
            <label className="network-task-toggle">
              <input
                type="checkbox"
                checked={writeResearch}
                onChange={(e) => setWriteResearch(e.target.checked)}
              />
              允许补充当前资料 · {fileTitle(reference)}
            </label>
          )}
          {role === 'researcher' && (
            <label className="network-task-toggle">
              <input
                type="checkbox"
                checked={allowNetwork}
                onChange={(e) => {
                  setAllowNetwork(e.target.checked);
                  setWriteResearch(false);
                }}
              />
              允许本轮联网查资料
            </label>
          )}
          <div className="assistant-connection">
            <Select
              aria-label="使用的写作助手"
              value={adapter}
              onChange={(e) => setAdapter(e.target.value as AgentAdapterInfo['id'])}
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id} disabled={!a.available}>
                  {a.name}
                </option>
              ))}
            </Select>
            <small>{selected?.available ? (selected.authenticated ? '已登录' : '已检测到') : '待连接'}</small>
            <button
              aria-label="重新检测"
              disabled={busy}
              onClick={() => {
                setError('');
                void onReloadAgents().catch((cause) => setError(errorMessage(cause)));
              }}
            >
              <RefreshCw size={14} />
            </button>
            <button onClick={props.onSettings}>模型设置</button>
          </div>
          {!selected?.available && <p className="form-error">{selected?.reason || '正在检查写作助手…'}</p>}
        </div>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {restoring && (
          <p className="material-notice" role="status">
            {discarded
              ? '已放弃上一轮的选择。先打开“本轮材料”查看重新准备的内容。'
              : !preset?.retrySelection && linkedSelection
              ? '沿用相关任务的排除项，先打开“本轮材料”核对。'
              : preset?.retrySelection?.fromReading
              ? '沿用分析时的排除项，先打开“本轮材料”核对再发起。'
              : (preset?.retrySelection?.changed
                  ? '上次使用的稿件或资料已变化。'
                  : '上次有手动选择或本轮补充。') + '先打开“本轮材料”核对，再重试。'}
          </p>
        )}
        {preset?.originalAdapter && !selected?.available && (
          <p className="material-notice">原来的助手当前不可用，可以另选一个。</p>
        )}
        {hasRemoval && !outdated && !external && (
          <p className="material-notice" role="status">
            已取消的参考章节不会自动加入。先打开“本轮材料”核对。
          </p>
        )}
        {outdated && (
          <p className="material-notice">
            {changedSource
              ? '「' + chapterLabel(changedSource) + '」已变，先核对当前稿。'
              : changedSettings
              ? '模型或审阅设置已变。'
              : changedDepth
              ? '阅读深度已变。'
              : '意图或范围已变。'}
            {mustRefresh ? (
              <>
                {sameTarget ? '点“本轮材料”沿用勾选、排除和补充。' : '点“本轮材料”按新范围选择。'}
                <button
                  className="text-action"
                  disabled={busy || props.preparingMaterials}
                  onClick={() => {
                    setDiscardedRetry(preset?.nonce);
                    setEditedReferences([]);
                    onContext(null);
                    setError('');
                  }}
                >
                  放弃上次选择
                </button>
              </>
            ) : needsPreview ? (
              '请点“本轮材料”核对后再发送。'
            ) : (
              '会按当前任务重新选材。'
            )}
          </p>
        )}
        {memoryGap && !props.preparingMaterials && (
          <p className="material-notice" role="status">
            {memoryGap}
          </p>
        )}
        {!memoryGap && readyPreview && (
          <p className="material-notice" role="status">
            {props.preparingMaterials
              ? '正在更新选择…'
              : '将按预览发送 · ' + readyPreview.characters.toLocaleString() + ' 字符'}
            {!props.preparingMaterials && referenceSummary && <><br />{referenceSummary}</>}
          </p>
        )}
        <div className="agent-run-actions">
          {preparing ? (
            <button
              className="prepare-context"
              onClick={() => void preparing.cancel().catch((error) => setError(errorMessage(error)))}
            >
              <Square size={13} />
              停止准备
            </button>
          ) : (
            !external && (
              <button
                className={needsPreview ? 'primary prepare-context' : 'prepare-context'}
                disabled={!!previewBlock}
                title={previewBlock || undefined}
                onClick={async () => {
                  if (capturing.current) return;
                  setBusy(true);
                  setError('');
                  try {
                    // Rebuilding fills the space freed by the author's removals.
                    // Show exactly what Send would use. The materials tab has
                    // a separate action to request fresh recommendations.
                    if (writer && readyPreview && !needsPreview) {
                      if (keepPassages) await validateLines();
                    } else {
                      await assemble(true);
                    }
                    onShowContext();
                  } catch (e) {
                    setError(errorMessage(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Archive size={14} />
                本轮材料
              </button>
            )
          )}
          <button
            className={needsPreview ? 'run-agent' : 'primary run-agent'}
            title={sendBlock}
            disabled={!!sendBlock}
            onClick={() => void run()}
          >
            {busy ? <LoaderCircle className="spin" size={15} /> : <ArrowUpRight size={15} />}
            {busy
              ? '准备中'
              : active || overlaps
              ? '正在进行'
              : external
              ? '只检索这条问题'
              : writer
              ? WRITING_ACTIONS[mode].label
              : '开始分析'}
          </button>
        </div>
        {readingBatch && (
          <small className="assist-receipt">
            暂停分组审阅后可发送，不影响你编辑要求。
            <button onClick={props.onReview}>去审改</button>
          </small>
        )}
        {stopped && (
          <small className="assist-receipt" role="status">
            已停止本轮准备。可以修改要求后重新发起。
          </small>
        )}
        {started && !submitted && (
          <small className="assist-receipt" role="status">
            正在接收任务进度…
          </small>
        )}
      </div>
      {(history.length > 0 || multipleRunning || !records.length) && (
        <div className="agent-history">
          <div className="agent-history-title">
            <h3>最近任务</h3>
            {multipleRunning && (
              <button
                onClick={async () => {
                  await window.workbench.stopAllAgents(viewScope(project));
                  await onRefresh();
                }}
              >
                <Square size={12} />
                停止全部
              </button>
            )}
          </div>
          {history.slice(0, limit).map((record, i) => (
            <RunCard
              key={record.id}
              record={record}
              options={props}
              index={index}
              recent={!i && !pinned.length}
            />
          ))}
          {history.length > limit && (
            <button className="text-action" onClick={() => setLimit(limit + 20)}>
              更早的任务
            </button>
          )}
          {!records.length && <p className="assistant-empty">从一个小问题开始，或选中一句正文试试润色。</p>}
        </div>
      )}
    </div>
  );
}
