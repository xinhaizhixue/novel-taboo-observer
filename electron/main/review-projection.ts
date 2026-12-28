import { projectComments } from '../../src/shared/recheck.js';
import { visibleQuote } from '../../src/shared/manuscript.js';
import type { ObserverComment } from '../../src/shared/types.js';
import { reusableReading, sameReadingScope } from '../../src/shared/reused-reading.js';
import { currentChoices } from './reading-choice.js';
import { resolutionGaps } from './cold-resolutions.js';
import { readingGap, recheckMatches } from '../../src/shared/review-proof.js';
import { factBasis, matchesGoal } from './fact-basis.js';
import { DIRECTIONS_MATERIAL, STORY_FACTS_MATERIAL } from '../../src/shared/review-state.js';
import type { AgentTaskRecord, ReviewReport, StoryFact, Goal } from '../../src/shared/types.js';
import { primarySources } from '../../src/shared/review-state.js';
import { coldReadingGaps, reviewIsStale } from './literary-review.js';
import { matchesSavedReading } from './reading-recovery.js';

/** Event rows are immutable. Re-check only on a fresh observation, and only
 * after matching all source hashes and chapter order. Never cache a decision
 * about the author's text or the task's terminal state. */
const verified = new WeakMap<ReviewReport, string | null>();
function checkQuotedText(report: ReviewReport, texts: ReadonlyMap<string, string>) {
  if (verified.has(report)) return verified.get(report);
  let reason = readingGap(report, texts);
  if (!reason) {
    const evidence = primarySources(report).map((row) => ({
      id: report.id,
      editorVersion: 0,
      createdAt: report.createdAt,
      ...row,
      content: texts.get(row.filePath) ?? '',
    }));
    reason = coldReadingGaps(report.coldReading!, evidence, report.windowing ?? 'fixed')[0];
  }
  if (!reason) {
    reason = resolutionGaps(
      report.coldReading,
      report.coldResolutions ?? [],
      new Map(report.sources.map((row) => [row.filePath, texts.get(row.filePath) ?? ''])),
      report.commentSources,
      report.commentIds.length > 0,
      report.rechecks
    )[0];
  }
  verified.set(report, reason ?? null);
  return reason;
}

export interface ReviewContext {
  comments?: ReadonlyMap<string, import('../../src/shared/types.js').ObserverComment>;
  reports?: ReadonlyMap<string, ReviewReport>;
  guidanceHash?: string;
  guidanceFor?(paths: string[]): string | undefined;
  facts?: Map<string, StoryFact>;
  goals?: Map<string, Goal>;
  tasks: Map<string, AgentTaskRecord>;
  hashes: Record<string, string>;
  positions: Map<string, number>;
  texts: ReadonlyMap<string, string>;
}

// Some v4 runs predate checkedWriterId. The report still identifies the
// writer, and both completed calls plus the exact delivered text are durable.
// Never infer a writer by proximity or accept a contradictory explicit link.
function matchesWriter(report: ReviewReport, reader: AgentTaskRecord, tasks: Map<string, AgentTaskRecord>) {
  const id = report.sourceWriterTaskId;
  if (!id) return !reader.checkedWriterId;
  if (reader.checkedWriterId && reader.checkedWriterId !== id) return false;
  const writer = tasks.get(id);
  if (writer?.role !== 'writer' || writer.state !== 'completed' || writer.workId !== reader.workId)
    return false;
  const explicit = reader.checkedWriterId === id;
  if (!explicit && (!reader.calls || reader.calls.length < 2)) return false;
  const sources = primarySources(report);
  const expected = sources.filter((row) => writer.changedFiles.includes(row.filePath));
  const required = new Set(report.alignmentPaths ?? [report.primaryFile]);
  // A new, explicitly linked recheck may cover an author's subsequent edits.
  // For legacy records without a backlink only the actual delivery is provable.
  return (
    required.size > 0 &&
    required.size === expected.length &&
    expected.every(
      (row) =>
        required.has(row.filePath) &&
        reader.scope?.includes(row.filePath) &&
        (explicit || row.hash === writer.deliveryHashes?.[row.filePath])
    )
  );
}

function launchScope(report: ReviewReport, tasks: ReviewContext['tasks']) {
  if (report.taskId || report.sources.length || report.status !== 'failed' || !report.sourceWriterTaskId)
    return report;
  const writer = tasks.get(report.sourceWriterTaskId);
  if (writer?.role !== 'writer' || writer.state !== 'completed') return report;
  const paths = report.requestedPaths ?? [report.primaryFile];
  const versions = Object.fromEntries(
    paths.flatMap((path) => {
      const hash = writer.deliveryHashes?.[path];
      return hash ? [[path, hash]] : [];
    })
  );
  return {
    ...report,
    requestedHashes: report.requestedHashes ?? (Object.keys(versions).length ? versions : undefined),
    attemptedCheck:
      report.attemptedCheck ?? (writer.reviewAfter?.check === 'changes' ? ('changes' as const) : undefined),
  };
}

function completedPasses(report: ReviewReport, task: AgentTaskRecord, context: ReviewContext) {
  const id = report.reusedReadingId;
  if (!id && !task.reusedReadingId)
    return !task.calls || (task.calls.length >= 2 && task.calls.every((call) => !!call.endedAt));
  if (
    !id ||
    task.reusedReadingId !== id ||
    report.id === id ||
    task.calls?.length !== 1 ||
    !task.calls[0].endedAt ||
    !task.calls[0].startedAt ||
    !task.calls[0].promptCharacters ||
    task.calls[0].phase !== '依据复核'
  )
    return false;
  const origin = context.reports?.get(id);
  return (
    !!origin &&
    origin.id === id &&
    origin.taskId !== task.id &&
    matchesSavedReading(origin, context.tasks.get(origin.taskId)) &&
    reusableReading(origin, context.tasks.get(origin.taskId), task.workId) &&
    sameReadingScope(origin, report) &&
    JSON.stringify(report.coldReading) === JSON.stringify(origin.coldReading)
  );
}

function incompleteTask(report: ReviewReport, context: ReviewContext) {
  const { tasks } = context;
  const task = tasks.get(report.taskId);
  return !task || task.role !== 'observer' || task.state !== 'completed' || !task.endedAt
    ? '找不到已完成的审阅任务，请重新检查。'
    : !matchesWriter(report, task, tasks) ||
      (task.snapshotHash &&
        !report.sources.some(
          (row) => row.filePath === report.primaryFile && row.hash === task.snapshotHash && !row.referenceOnly
        ))
    ? '任务所核对的交付或正文与这份报告不符。'
    : !completedPasses(report, task, context)
    ? '独立阅读与资料核对没有全部结束。'
    : undefined;
}

export function projectReview(report: ReviewReport, context: ReviewContext): ReviewReport {
  const { tasks, hashes, positions, texts } = context;
  report = launchScope(report, tasks);
  const task = tasks.get(report.taskId);
  const stale = reviewIsStale(report, hashes, positions);
  const result = { ...report, stale };
  delete result.changedMaterials;
  delete result.reuseBlocked;
  if (task?.coldReadAfterTimeout && !matchesSavedReading(report, task)) result.reuseBlocked = true;
  if (task?.materialSummary && ['clear', 'findings', 'incomplete'].includes(report.status)) {
    const changed = new Set<string>();
    for (const item of task.materialSummary) {
      if (!item.hash) continue;
      if (item.source === '.novel/manifest.json') {
        const hash = context.guidanceFor
          ? context.guidanceFor(primarySources(report).map((row) => row.filePath))
          : context.guidanceHash;
        if (hash !== item.hash) changed.add(item.source);
      } else if (
        /^(?:canon|planning|decisions|research)\//.test(item.source) &&
        hashes[item.source] !== item.hash
      )
        changed.add(item.source);
    }
    if (
      task.factBasis?.some((pin) => {
        const fact = context.facts?.get(pin.id);
        return !fact || factBasis(fact, positions, report.primaryFile) !== pin.hash;
      })
    )
      changed.add(STORY_FACTS_MATERIAL);
    if (task.goalBasis?.length) {
      const chapters = primarySources(report).map((row) => row.filePath);
      if (
        task.goalBasis.some((pin) => {
          const goal = context.goals?.get(pin.id);
          return !goal || !matchesGoal(pin, goal, chapters);
        })
      )
        changed.add(DIRECTIONS_MATERIAL);
    }
    if (changed.size) result.changedMaterials = [...changed];
  }
  if (report.status === 'running' && task && ['failed', 'cancelled', 'interrupted'].includes(task.state)) {
    result.status = task.state === 'cancelled' ? 'cancelled' : 'failed';
    result.summary = task.error || '上次审阅中断，请重新检查。';
  }
  if (stale || !['clear', 'findings', 'incomplete'].includes(report.status)) return result;
  const taskProblem = incompleteTask(report, context);
  const choiceProblem = !currentChoices(report, context.comments)
    ? '本次复核引用的作者取舍无法确认或已改变，请按现稿重新核对。'
    : undefined;
  const gap = taskProblem || choiceProblem || (report.status !== 'incomplete' ? checkQuotedText(report, texts) : undefined);
  if (gap) {
    result.status = 'incomplete';
    result.gaps = [...new Set([...report.gaps, gap])];
  }
  // A partial report may still have valid individual rechecks, but never
  // apply them based on the status word alone or a stale/out-of-range anchor.
  if (report.rechecks?.length)
    result.rechecks = report.rechecks.map((check) => {
      if (check.result === 'unknown') return check;
      const matches = recheckMatches(report, check, texts);
      if (!taskProblem && !choiceProblem && matches) return check;
      result.status = 'incomplete';
      const reason = matches
        ? '旧意见的原句可以定位，但本次核对尚不完整。' + (taskProblem || choiceProblem || '')
        : '旧意见的复查依据无法在当前正文中唯一定位。';
      result.gaps = [...new Set([...result.gaps, reason])];
      return { ...check, anchor: undefined, result: 'unknown', reason };
    });
  if (result.status === 'incomplete' && (taskProblem || choiceProblem || report.status !== 'incomplete'))
    result.reuseBlocked = true;
  return result;
}

/** A past decision and coverage of the present manuscript have different
 * lifetimes. Only the most recent explicit answer to this author decision
 * can keep it in history. Never use stale offsets on a newer draft. */
export function projectReviewDesk(notes: ObserverComment[], records: ReviewReport[], context: ReviewContext) {
  const reviews = records.map((report) => projectReview(report, context));
  const confirmed = new Map<ReviewReport, boolean>();
  const comments = projectComments(notes, reviews, context.hashes, (report, check, note) => {
    const { filePath, quote, anchor } = check;
    const text = context.texts.get(filePath);
    const current = context.hashes[filePath];
    if (
      !current ||
      !text ||
      !note.anchor.snapshotHash ||
      current === note.anchor.snapshotHash ||
      !anchor?.snapshotId ||
      anchor.prefix?.length !== Math.min(48, anchor.start) ||
      !['clear', 'findings'].includes(report.status) ||
      !recheckMatches(report, check)
    )
      return false;
    if (!confirmed.has(report)) confirmed.set(report, !incompleteTask(report, context) && !readingGap(report));
    if (!confirmed.get(report)) return false;
    const start = text.indexOf(quote);
    if (start < 0 || text.lastIndexOf(quote) !== start || !visibleQuote(text, quote, start)) return false;
    // A re-introduced original wording is worth another look. A line
    // intentionally retained next to a fix may have existed in both drafts.
    const original = note.anchor.quote;
    const before = anchor.prefix + quote + anchor.suffix;
    if (visibleQuote(text, original) && !before.includes(original)) {
      // The author can leave the line alone and fix its meaning much later
      // in the chapter. A change to a neighbour cannot have put that line
      // back in the exact manuscript the reader already checked.
      if (current !== anchor.snapshotHash || report.scope !== 'chapter' ||
          !recheckMatches(report, check, context.texts) ||
          !report.sources.every(s => context.hashes[s.filePath])) return false;
      const origin = records.find(row => row.taskId === note.taskId);
      const pins = origin?.commentSources?.filter(row => row.commentId === note.id);
      if (!origin || origin.status !== 'findings' || !origin.commentIds.includes(note.id) ||
          !primarySources(origin).some(s => s.filePath === filePath && s.hash === note.anchor.snapshotHash) ||
          pins?.length !== 1 || pins[0].filePath !== filePath || pins[0].quote !== original ||
          !pins[0].evidence?.length || !pins[0].evidence.every(e => e.filePath === filePath)) return false;
    }
    return true;
  });
  return { reviews, comments };
}
