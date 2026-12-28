import { visibleQuote } from './manuscript.js';
import { REVIEW_DIMENSIONS } from './constants.js';
import type { ReviewReport, ReviewEvidence, ReviewDimension, RecheckResult } from './types.js';

const dimensions = Object.keys(REVIEW_DIMENSIONS) as ReviewDimension[];
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

// An incomplete report may still carry a verified individual answer. Use
// the same test before resolving a comment and before accepting the report.
export function recheckMatches(report: ReviewReport, row: RecheckResult, texts?: ReadonlyMap<string, string>) {
  if (
    !nonempty(row.commentId) ||
    !nonempty(row.version) ||
    !nonempty(row.reason) ||
    !nonempty(row.quote) ||
    !['resolved', 'partial', 'unresolved', 'obsolete'].includes(row.result)
  )
    return false;
  const targets = report.recheckTargets?.filter((item) => item.commentId === row.commentId);
  if (
    targets?.length !== 1 ||
    targets[0].version !== row.version ||
    targets[0].filePath !== row.filePath ||
    report.rechecks?.filter((item) => item.commentId === row.commentId).length !== 1
  )
    return false;
  const sources = report.sources.filter((item) => item.filePath === row.filePath);
  const { anchor } = row;
  if (
    sources.length !== 1 ||
    sources[0].referenceOnly ||
    !anchor ||
    anchor.filePath !== row.filePath ||
    !nonempty(sources[0].hash) ||
    anchor.snapshotHash !== sources[0].hash ||
    anchor.quote !== row.quote ||
    !Number.isSafeInteger(anchor.start) ||
    anchor.start < 0 ||
    anchor.end !== anchor.start + row.quote.length
  )
    return false;
  if (!texts) return true;
  const content = texts.get(row.filePath);
  return (
    !!content &&
    visibleQuote(content, row.quote, anchor.start) &&
    content.indexOf(row.quote) === anchor.start &&
    content.lastIndexOf(row.quote) === anchor.start
  );
}

/** Proof of the steps performed, never a judgement about the prose. The main
 * process also checks quotations against the exact versions on disk. */
export function readingGap(report: ReviewReport, texts?: ReadonlyMap<string, string>): string | undefined {
  if (report.protocolVersion !== 4) return '早期报告缺少当前所需的逐章证据。';
  if (!nonempty(report.completedAt) || !nonempty(report.taskId)) return '没有完整的审阅结束记录。';
  if (report.sourceRemoved || report.orderChanged || report.omittedPaths?.length || report.gaps?.length || report.unanchored?.length)
    return '有未完成的检查或未定位的意见。';
  const primary = report.sources.filter((row) => !row.referenceOnly);
  const names = new Set(primary.map((row) => row.filePath));
  const sources = new Map(report.sources.map((row) => [row.filePath, row.hash]));
  if (
    !names.has(report.primaryFile) ||
    sources.size !== report.sources.length ||
    report.sources.some((row) => !nonempty(row.filePath) || !nonempty(row.hash)) ||
    !(report.scope === 'chapter' ? primary.length === 1 : report.scope === 'sequence' && primary.length >= 2)
  )
    return '主读章节或版本记录不完整。';
  if (
    report.scope === 'sequence' &&
    report.requestedPaths &&
    (report.requestedPaths.length !== primary.length ||
      primary.some((row, i) => row.filePath !== report.requestedPaths![i]))
  )
    return '实际连读的章节与所选范围不一致。';
  const located = ({ filePath, quote }: ReviewEvidence) =>
    sources.has(filePath) && nonempty(quote) && (!texts || visibleQuote(texts.get(filePath), quote));
  // Older records did not save secondary quotations. Do not infer their
  // contents from later revisions of the same comment.
  if (report.commentSources) {
    const ids = new Set(report.commentIds);
    if (
      report.commentSources.length !== ids.size ||
      report.commentSources.some(
        (row) =>
          !ids.delete(row.commentId) ||
          !names.has(row.filePath) ||
          !nonempty(row.quote) ||
          !Number.isSafeInteger(row.start) ||
          row.start < 0 ||
          row.end !== row.start + row.quote.length ||
          (texts && !visibleQuote(texts.get(row.filePath), row.quote, row.start)) ||
          !Array.isArray(row.evidence) ||
          !row.evidence.every(located)
      )
    )
      return '这次意见的原句或旁证与审阅稿不一致。';
  }
  const cold = report.coldReading?.readings;
  const chapters = report.chapterReadings;
  if (!cold || cold.length !== primary.length || !chapters || chapters.length !== primary.length)
    return '缺少独立初读或逐章核对记录。';
  for (const name of names) {
    const first = cold.find((row) => row.filePath === name);
    const read = chapters.find((row) => row.filePath === name);
    if (
      !first ||
      !located(first) ||
      !nonempty(first.understanding) ||
      !first.sceneTrace?.length ||
      first.sceneTrace.some(
        (item) =>
          !located({ filePath: name, quote: item.quote }) ||
          (item.readerInference !== undefined && typeof item.readerInference !== 'string') ||
          ![item.placeAndPeople, item.immediateGoal, item.actionAndResult, item.bridge].every(nonempty) ||
          !['clear', 'unclear'].includes(item.clarity) ||
          (item.clarity === 'unclear' && !nonempty(item.readerQuestion))
      ) ||
      !read ||
      !nonempty(read.change) ||
      !read.evidence?.length ||
      read.evidence.some((item) => item.filePath !== name || !located(item))
    )
      return name + ' 缺少可核对的初读、因果或逐章引文。';
    if (
      !Array.isArray(first.frictions) ||
      first.frictions.some((item) => !located({ filePath: name, quote: item.quote }))
    )
      return name + ' 的初读疑点缺少原文依据。';
  }
  if (report.assessments?.length !== dimensions.length) return '阅读维度记录不全。';
  if (report.earlierReference !== undefined && (
    report.scope !== 'chapter' ||
    !report.sources.some((source) => source.filePath === report.earlierReference && source.referenceOnly) ||
    !report.assessments.some((row) => row.dimension === 'world' &&
      row.evidence?.some((quote) => quote.filePath === report.earlierReference))
  )) return '未核实所选对照章与本章的原文依据。';
  for (const dimension of dimensions) {
    const row = report.assessments.find((item) => item.dimension === dimension);
    const count = report.scope === 'sequence' && ['agency', 'pacing', 'dialogue'].includes(dimension) ? 2 : 1;
    if (
      !row ||
      !['clear', 'issues'].includes(row.status) ||
      !nonempty(row.finding) ||
      !row.evidence?.length ||
      !row.evidence.every(located) ||
      new Set(row.evidence.filter((item) => names.has(item.filePath)).map((item) => item.filePath)).size < count
    )
      return REVIEW_DIMENSIONS[dimension] + '缺少对应的正文证据。';
  }
  const match = report.taskAlignment;
  if (report.sourceWriterTaskId) {
    const required = report.alignmentPaths ?? [report.primaryFile];
    if (
      !match ||
      !['met', 'unmet'].includes(match.status) ||
      !nonempty(match.finding) ||
      !match.evidence?.length ||
      !match.evidence.every(located) ||
      !required.length ||
      !required.every((path) => names.has(path) && match.evidence.some((row) => row.filePath === path))
    )
      return '本次写作要求没有按交付章节核对。';
  }
  const checks = report.rechecks ?? [];
  const targets = report.recheckTargets ?? [];
  if (checks.length !== targets.length || checks.some((row) => !recheckMatches(report, row, texts)))
    return '旧意见没有逐条定位到这版正文。';
  const issues = report.assessments.some((row) => row.status === 'issues');
  const left = checks.some((row) => row.result === 'partial' || row.result === 'unresolved');
  const findings = !!report.commentIds?.length || left || match?.status === 'unmet';
  if ((issues && !report.commentIds?.length && !left) || findings !== (report.status === 'findings'))
    return '审阅结论和可处理的意见不一致。';
}
