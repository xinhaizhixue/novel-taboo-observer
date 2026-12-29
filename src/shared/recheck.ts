import { visibleQuote } from './manuscript.js';
import { authorDecision, commentVersion, decisionQuote, revisionReason } from './comment-decisions.js';
import type {
  AgentTaskRecord,
  AnalysisSnapshot,
  ObserverComment,
  RecheckPin,
  ObserverRunRequest,
  ProjectState,
  RecheckResult,
  RecheckTarget,
  ReviewReport,
} from './types.js';
import { latestReadingByChapter, isFullReading, primarySources, revisedBasis } from './review-state.js';
import { commentNeedsAction } from './comments.js';

const finalStates = new Set(['rejected', 'intentional', 'obsolete', 'resolved']);
const labels = {
  resolved: '已解决',
  partial: '部分解决',
  unresolved: '仍存在',
  obsolete: '已不适用',
  unknown: '证据不足',
};
export const recheckLabels = labels;

export function recheckLabel(report: ReviewReport, row: RecheckResult) {
  if (row.result === 'resolved' &&
      report.recheckTargets?.some((item) => item.commentId === row.commentId && item.sameDraft))
    return '同稿复核已排除';
  return labels[row.result];
}

export const MAX_RECHECKS = 12;
export function pinRecheck(comment: ObserverComment): RecheckPin {
  return {
    id: comment.id,
    hash: comment.anchor.snapshotHash,
    version: commentVersion(comment),
    updatedAt: comment.updatedAt,
  };
}

// The independent first pass never sees these. Only questions that the
// author can still act on in the latest report belong in a second pass.
export function comparisonQuestions(
  report: ReviewReport | undefined,
  file: string,
  hash: string | undefined,
  comments: ObserverComment[],
): ObserverRunRequest['comparisonQuestions'] {
  if (!report || !hash || !isFullReading(report) || report.orderChanged || report.sourceRemoved ||
      revisedBasis(report) || !primarySources(report).some(s => s.filePath === file && s.hash === hash)) return;
  const ids = new Set(report.commentIds);
  for (const row of report.rechecks ?? []) {
    if (row.result === 'partial' || row.result === 'unresolved') ids.add(row.commentId);
  }
  const pins = comments.filter(note =>
    ids.has(note.id) && note.taskId === report.taskId && note.anchor.filePath === file &&
    note.anchor.snapshotHash === hash && note.status !== 'stale' && commentNeedsAction(note)
  ).map(pinRecheck).sort((a,b) => a.id.localeCompare(b.id));
  if (pins.length) return { reportId: report.id, pins };
}

export function checkedComparisonQuestions(
  input: ObserverRunRequest, state: Pick<ProjectState, 'reviews' | 'comments'>,
) {
  const choice = input.comparisonQuestions;
  if (choice === undefined) return [];
  const { filePath, hash } = input.snapshot;
  const latest = latestReadingByChapter(state.reviews ?? []).get(filePath);
  const actual = comparisonQuestions(latest, filePath, hash, state.comments);
  if (!input.earlierReference || input.mode !== 'manual' || input.reviewScope !== 'chapter' ||
      input.reuseReadingId || input.batchId || input.commentId || input.recheckPins ||
      !actual || !choice || !Array.isArray(choice.pins) || choice.reportId !== actual.reportId ||
      choice.pins.length !== actual.pins.length || actual.pins.length > MAX_RECHECKS ||
      actual.pins.some(({ id, hash, updatedAt, version }, i) => {
        const seen = choice.pins[i];
        return seen?.id !== id || seen.hash !== hash || seen.updatedAt !== updatedAt || seen.version !== version;
      }))
    throw new Error('本稿待处理的意见已有变化或不适合一并核对，请重新选择对照章。');
  return actual.pins.map(pin => pin.id);
}

/** A single author action covers one chapter. Never drop an out-of-date
 * member, substitute another decision, or add opinions outside the selection. */
export function checkedRechecks(input: ObserverRunRequest, state: Pick<ProjectState, 'comments'>) {
  const pins = input.recheckPins;
  if (pins === undefined) return;
  if (
    input.mode !== 'review' ||
    input.commentId ||
    input.sourceWriterTaskId ||
    input.reviewScope === 'sequence' ||
    !Array.isArray(pins) ||
    !pins.length ||
    pins.length > MAX_RECHECKS
  )
    throw new Error('请从同一章选择要复查的意见，每轮最多 ' + MAX_RECHECKS + ' 条。');
  const notes = new Map(state.comments.map((row) => [row.id, row]));
  const chosen = new Set<string>();
  return pins.map((pin) => {
    const note = notes.get(pin?.id);
    if (
      !note ||
      note.anchor.filePath !== input.snapshot.filePath ||
      chosen.has(pin.id) ||
      note.version === 'historical' ||
      note.status === 'deferred' ||
      finalStates.has(note.status) ||
      (pins.length > 1 && note.version !== 'needs-review') ||
      pin.version !== commentVersion(note) ||
      pin.hash !== note.anchor.snapshotHash ||
      pin.updatedAt !== note.updatedAt
    )
      throw new Error('选择的意见已有变化或不属于这一章，请重新检查。本次没有发起复查。');
    chosen.add(pin.id);
    return note;
  });
}

export function reviewTargets(
  comments: ObserverComment[],
  sources: AnalysisSnapshot[],
  ids: string[] = []
): RecheckTarget[] {
  const chosen = new Set(ids);
  const main = new Map(sources.filter((item) => !item.referenceOnly).map((item) => [item.filePath, item.hash]));
  return comments
    .filter((comment) => {
      if (
        !main.has(comment.anchor.filePath) ||
        finalStates.has(comment.status) ||
        comment.version === 'historical'
      )
        return false;
      if (ids.length) return chosen.has(comment.id);
      return (
        ['accepted', 'review-requested', 'partial', 'unresolved'].includes(
          comment.originalStatus || comment.status
        ) && comment.anchor.snapshotHash !== main.get(comment.anchor.filePath)
      );
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, ids.length || MAX_RECHECKS)
    .map((comment) => {
      const author = authorDecision(comment);
      const then = author && decisionQuote(comment, author);
      return {
        decisionQuote: then !== comment.anchor.quote ? then : undefined,
        commentId: comment.id,
        filePath: comment.anchor.filePath,
        quote: comment.anchor.quote,
        summary: comment.summary,
        suggestion: comment.suggestedAction,
        lastDecision: author?.body,
        version: commentVersion(comment),
      };
    });
}

export function verifyRechecks(
  targets: RecheckTarget[],
  rows: unknown,
  sources: AnalysisSnapshot[]
): RecheckResult[] {
  return targets.map((target) => {
    const { commentId, filePath, version } = target;
    const missing = (reason: string): RecheckResult => ({
      commentId,
      filePath,
      version,
      result: 'unknown',
      reason,
      quote: '',
    });
    const answers = Array.isArray(rows) ? rows.filter((row) => row?.commentId === commentId) : [];
    const row = answers[0];
    if (answers.length !== 1)
      return missing(answers.length ? '多次回答同一意见，无法确认。' : '本次没有逐条回答。');
    const reason = typeof row.reason === 'string' ? row.reason.trim() : '';
    if (!reason || !Object.hasOwn(labels, row.result) || row.filePath !== filePath)
      return missing('结论、理由或对应章节不明确。');
    if (row.result === 'unknown') return missing(reason);
    const source = sources.find((item) => !item.referenceOnly && item.filePath === filePath);
    const quote = typeof row.quote === 'string' ? row.quote : '';
    const start = source && quote.trim() ? source.content.indexOf(quote) : -1;
    if (!source || !visibleQuote(source.content, quote, start) || source.content.lastIndexOf(quote) !== start)
      return missing('无法在当前正文唯一定位复查证据。');
    const end = start + quote.length;
    return {
      commentId,
      filePath,
      version,
      reason,
      quote,
      result: row.result,
      anchor: {
        filePath,
        start,
        end,
        quote,
        snapshotId: source.id,
        snapshotHash: source.hash,
        prefix: source.content.slice(Math.max(0, start - 48), start),
        suffix: source.content.slice(end, end + 48),
      },
    };
  });
}

/** Derive current decisions from immutable report + author events, without rewriting the original anchor. */
export function projectComments(
  comments: ObserverComment[],
  reports: ReviewReport[],
  hashes: Record<string, string>,
  keepInHistory?: (report: ReviewReport, check: RecheckResult, note: ObserverComment) => boolean
) {
  const byTask = new Map(reports.map((report) => [report.taskId, report]));
  const checks = new Map<string, { report: ReviewReport; check: RecheckResult }[]>();
  // A later failed attempt must not resurrect an older open question. Keep
  // this history separate from current coverage, which excludes stale reports.
  const lastJudgment = new Map<string, ReviewReport>();
  for (const report of reports) {
    if (report.completedAt && (report.status === 'clear' || report.status === 'findings')) {
      for (const { filePath, hash } of primarySources(report)) {
        if (hash === hashes[filePath] && (lastJudgment.get(filePath)?.createdAt ?? '') < report.createdAt)
          lastJudgment.set(filePath, report);
      }
    }
    if (
      (report.stale && !keepInHistory) ||
      !report.completedAt ||
      !['clear', 'findings', 'incomplete'].includes(report.status)
    )
      continue;
    for (const check of report.rechecks ?? []) {
      if (
        !report.sources.some(
          (source) =>
            !source.referenceOnly &&
            source.filePath === check.filePath &&
            (report.stale || hashes[check.filePath] === source.hash)
        )
      )
        continue;
      const previous = checks.get(check.commentId) ?? [];
      previous.push({ report, check });
      checks.set(check.commentId, previous);
    }
  }
  const latestByPath = latestReadingByChapter(reports);
  return comments.map((comment): ObserverComment => {
    if (finalStates.has(comment.status)) return { ...comment, version: 'historical' };
    const author = authorDecision(comment);
    const version = commentVersion(comment);
    const matches = (checks.get(comment.id) ?? [])
      .filter(({ check }) => check.version === version && check.filePath === comment.anchor.filePath)
      .sort((a, b) => b.report.createdAt.localeCompare(a.report.createdAt));
    const current = matches.filter(({ report }) => !report.stale);
    const entry = current[0];
    if (entry) {
      const { check, report } = entry;
      if (check.result === 'unknown' || !check.anchor || check.anchor.snapshotHash !== hashes[check.filePath]) {
        return { ...comment, version: 'needs-review', recheckReportId: report.id };
      }
      return {
        ...comment,
        status: check.result,
        version: finalStates.has(check.result) ? 'historical' : 'current',
        recheckReportId: report.id,
        reviewCount: comment.reviewCount + current.length,
        originalQuote: comment.originalQuote ?? comment.anchor.quote,
        anchor: check.anchor,
        taskId: report.taskId,
        updatedAt: report.completedAt!,
        messages: [
          ...comment.messages,
          {
            id: report.id + '-' + comment.id,
            source: 'observer',
            createdAt: report.completedAt!,
            body: recheckLabel(report, check) + ' · ' + check.reason,
          },
        ],
      };
    }
    const original = comment.taskId ? byTask.get(comment.taskId) : undefined;
    const latest = latestByPath.get(comment.anchor.filePath);
    const superseded =
      latest &&
      isFullReading(latest) &&
      latest.createdAt > (original?.createdAt ?? comment.createdAt) &&
      !latest.commentIds.includes(comment.id);
    const outdated = Boolean(
      original?.stale ||
        !comment.anchor.snapshotHash ||
        comment.anchor.snapshotHash !== hashes[comment.anchor.filePath] ||
        superseded
    );
    if (!outdated) return { ...comment, version: 'current' };
    // A previously closed opinion may stay in history. Do not project the
    // old assessment, quote, offsets or action status onto a fresh draft.
    // A later inconclusive/negative answer takes precedence over a closure.
    const last = matches[0];
    if (
      last?.report.stale &&
      (last.check.result === 'resolved' || last.check.result === 'obsolete') &&
      keepInHistory?.(last.report, last.check, comment)
    ) {
      const { quote, reason } = last.check;
      return {
        ...comment,
        version: 'historical',
        pastRecheck: { reportId: last.report.id, result: last.check.result, quote, reason },
      };
    }
    // A sibling edit invalidates the joint verdict, not the author's chance
    // to ask about a still-open question on this exact page. Never allow an
    // edit from this historical anchor or silently include it in a new read.
    const path = comment.anchor.filePath;
    if (!last && comment.status === 'open' && original?.stale && original.scope === 'sequence' &&
        original.status === 'findings' && !original.orderChanged && !original.sourceRemoved &&
        original.commentIds.includes(comment.id) && lastJudgment.get(path) === original &&
        hashes[path] && hashes[path] === comment.anchor.snapshotHash &&
        original.sources.every(s => hashes[s.filePath]) &&
        primarySources(original).some(s => s.filePath !== path && s.hash !== hashes[s.filePath])) {
      return { ...comment, version: 'needs-review', otherChapterChanged: true };
    }
    return {
      ...comment,
      version:
        (author || ['accepted', 'partial', 'unresolved', 'review-requested'].includes(comment.status)) &&
        !['deferred', 'intentional', 'rejected'].includes(comment.status)
          ? 'needs-review'
          : 'historical',
    };
  });
}

export function revisionPlan(
  comments: ObserverComment[],
  reports: ReviewReport[],
  writers: readonly Pick<AgentTaskRecord, 'id' | 'role' | 'writePaths'>[]
) {
  const unique = [...new Map(comments.map((comment) => [comment.id, comment])).values()];
  if (
    !unique.length ||
    unique.some(
      (comment) =>
        (comment.version && comment.version !== 'current') ||
        finalStates.has(comment.status) ||
        comment.status === 'stale'
    )
  )
    throw new Error('请仅选择当前稿中仍需修改的意见。');
  const parents = new Set(
    unique.map(
      (comment) =>
        reports.find(
          (report) =>
            report.taskId === comment.taskId &&
            !report.stale &&
            (report.commentIds.includes(comment.id) ||
              report.rechecks?.some((check) => check.commentId === comment.id))
        )?.sourceWriterTaskId
    )
  );
  // A scheduled reading can include chapters outside its writer's grant.
  // Keep the selected opinions (including their material exclusions), but
  // only continue a single source run that covered the entire edit.
  const writePaths = [...new Set(unique.map((comment) => comment.anchor.filePath))];
  const origin = parents.size === 1 ? [...parents][0] : undefined;
  const source = origin && writers.find(run => run.id === origin && run.role === 'writer');
  const parentRunId = source && writePaths.every(path => source.writePaths?.includes(path))
    ? source.id : undefined;
  const reasonFor = (comment: ObserverComment) => {
    const text = revisionReason(comment);
    if (!text) return [];
    const quote = decisionQuote(comment);
    return [(quote === comment.anchor.quote ? '作者取舍' : '作者当时针对「' + quote + '」的取舍') + ' ' + text];
  };
  const objective = [
    '修订选中的 ' + unique.length + ' 处意见。保留其他段落、人物声音和有意留白，冲突时以作者要求为准。',
    ...unique.map((comment, i) =>
      [
        String(i + 1) +
          '. ' +
          comment.anchor.filePath
            .replace(/^manuscript\/(?:work-\d+\/)?/, '')
            .replace(/\.(md|markdown|txt)$/i, '') +
          ' 「' +
          comment.anchor.quote +
          '」',
        comment.summary,
        '依据 ' + comment.evidence,
        '可选改法 ' + comment.suggestedAction,
        ...reasonFor(comment),
      ].join('\n')
    ),
  ].join('\n\n');
  return {
    objective,
    writePaths,
    commentVersions: Object.fromEntries(unique.map((comment) => [comment.id, commentVersion(comment)])),
    commentIds: unique.map((comment) => comment.id),
    parentRunId,
  };
}
