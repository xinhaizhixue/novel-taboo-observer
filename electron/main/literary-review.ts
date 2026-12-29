import { activeStyleText, styleFile } from './agents/style-context.js';
import { editableFile } from '../../src/shared/work-scope.js';
import { verifyRechecks } from '../../src/shared/recheck.js';
import { canCompareChapter } from '../../src/shared/review-selection.js';
import { hasDraftedChapter, visibleQuote } from '../../src/shared/manuscript.js';
import { bindReadingChoices, type ReadingChoices } from './reading-choice.js';
import { coldDecisions, resolutionGaps } from './cold-resolutions.js';
import { dialogueGaps } from './review-dialogue.js';
import { previousReading } from '../../src/shared/dialogue.js';
export { writerReviewOutcome } from '../../src/shared/review-state.js';
import { continuousGroup, fitWindow, REVIEW_BUDGET } from '../../src/shared/review-plan.js';
import type {
  ContextItem,
  AnalysisSnapshot,
  ColdReading,
  ReviewEvidence,
  ObserverRunRequest,
  ReviewAssessment,
  ReviewBundle,
  ReviewDimension,
  ReviewReport,
} from '../../src/shared/types.js';
import { REVIEW_DIMENSIONS } from '../../src/shared/constants.js';
import { compareNaturalPath } from '../../src/shared/natural-sort.js';
import type { ProjectService } from './project.js';
import { hashText, now, uid } from './utils.js';

import { readingText, readingWindows, type Windowing } from './reading-windows.js';
export { readingWindows } from './reading-windows.js';

export function coldReadingGaps(
  reading: ColdReading,
  sources: AnalysisSnapshot[],
  mode: Windowing = 'prose-v1'
) {
  const gaps: string[] = [];
  for (const source of sources) {
    if (source.referenceOnly) continue;
    if (!hasDraftedChapter(source.content)) gaps.push(source.filePath + '没有可读正文。');
    const visible = readingText(source.content);
    const matches = reading.readings?.filter((row) => row.filePath === source.filePath) ?? [];
    const row = matches[0];
    if (matches.length !== 1) {
      gaps.push(matches.length
        ? `${source.filePath}有 ${matches.length} 份初读记录，无法确定用哪一份。`
        : `${source.filePath}没有初读记录。`);
      continue;
    }
    if (!row?.quote?.trim() || !visible.includes(row.quote)) {
      gaps.push(row?.quote?.trim()
        ? `${source.filePath}的初读记录所引的句子与本次正文不符。`
        : `${source.filePath}的初读记录没有附上引句。`);
      continue;
    }
    const previous = previousReading(sources, source.filePath);
    gaps.push(...dialogueGaps(row, visible, previous && readingText(previous.content)));
    const minRetell = Math.min(80, Math.max(8, Math.floor(visible.trim().length / 4)));
    if ((row.understanding?.trim().length ?? 0) < minRetell)
      gaps.push(`${source.filePath}只复述了局部，未重述整章行动。`);
    if (
      !Array.isArray(row.frictions) ||
      row.frictions.some(
        (item) =>
          !item.quote?.trim() ||
          !visible.includes(item.quote) ||
          !item.difficulty?.trim() ||
          !item.suggestion?.trim()
      )
    )
      gaps.push(`${source.filePath}的初读疑点缺少有效引文或说明。`);
    const windows = readingWindows(source.content, mode);
    const traces = row.sceneTrace ?? [];
    if (traces.length !== windows.length)
      gaps.push(`${source.filePath}没有覆盖全部${windows.length}个阅读段。`);
    for (const window of windows) {
      const entries = traces.filter((item) => item.windowIndex === window.index);
      const trace = entries[0];
      const fields = trace && [trace.placeAndPeople, trace.immediateGoal, trace.actionAndResult, trace.bridge];
      if (
        entries.length !== 1 ||
        !trace?.quote?.trim() ||
        !window.content.includes(trace.quote) ||
        (trace.readerInference !== undefined && typeof trace.readerInference !== 'string') ||
        !fields?.every((value) => typeof value === 'string' && value.trim()) ||
        !['clear', 'unclear'].includes(trace.clarity)
      ) {
        gaps.push(`${source.filePath}第${window.index}段缺少可核对的场景位置与因果追踪。`);
      } else if (
        trace.clarity === 'unclear' &&
        (typeof trace.readerQuestion !== 'string' ||
          !trace.readerQuestion.trim() ||
          !(row.frictions || []).some((item) => item.quote === trace.quote))
      ) {
        gaps.push(`${source.filePath}第${window.index}段读不清，却没有对应的初读疑点。`);
      }
    }
  }
  return gaps;
}

/** Read whole scenes in human chapter order, never relevance-ranked fragments. */
export async function buildReviewBundle(
  project: ProjectService,
  input: ObserverRunRequest,
  budget = REVIEW_BUDGET
): Promise<ReviewBundle> {
  const scope = input.reviewScope ?? 'chapter';
  const primary = input.snapshot;
  if (hashText(primary.content) !== primary.hash) throw new Error('正文快照哈希不匹配，请重新发起审阅。');
  if (!hasDraftedChapter(primary.content)) throw new Error('只有章题或灵感，写下正文后再审阅。');
  const work = project.activeManifest.works
    .filter((item) => primary.filePath.startsWith(`${item.manuscriptRoot.replace(/\/$/, '')}/`))
    .sort((a, b) => b.manuscriptRoot.length - a.manuscriptRoot.length)[0];
  const all = (await project.files())
    .filter(
      (file) =>
        file.category === 'manuscript' &&
        (!work || file.path.startsWith(`${work.manuscriptRoot.replace(/\/$/, '')}/`))
    )
    .map((file) => file.path);
  if (!work || !all.includes(primary.filePath)) throw new Error('正文已移走，请重新选择章节。');
  all.sort(compareNaturalPath);
  const index = all.indexOf(primary.filePath);
  const extra = input.earlierReference;
  if (extra !== undefined && (
    !canCompareChapter(input) || typeof extra !== 'string' || !input.referenceHashes || !input.expectedHashes ||
    !Object.hasOwn(input.referenceHashes, extra) || !editableFile(project.activeManifest, extra) ||
    all.indexOf(extra) < 0 || all.indexOf(extra) >= index - 1
  )) throw new Error('对照章必须是本部更早的已保存正文，请重新选择。');
  const window = fitWindow(input.reviewWindow ?? 5);
  if (
    input.reviewPaths &&
    (input.reviewPaths.at(-1) !== primary.filePath ||
      input.reviewPaths.length > window ||
      new Set(input.reviewPaths).size !== input.reviewPaths.length ||
      input.reviewPaths.some((file) => !all.includes(file)) ||
      input.reviewPaths.some((file, i, paths) => i && all.indexOf(file) < all.indexOf(paths[i - 1])))
  )
    throw new Error('章节范围已变动，请重新选择。');
  const requestedPaths =
    scope === 'sequence'
      ? input.reviewPaths ?? all.slice(Math.max(0, index - window + 1), index + 1)
      : all.slice(Math.max(0, index - 1), index + 2);
  // Always admit the normal neighbours first. An extra read must fit in
  // full and cannot silently displace an existing reference.
  if (extra) requestedPaths.push(extra);
  const sources: AnalysisSnapshot[] = [];
  const omittedPaths: string[] = [];
  const gaps: string[] = [];
  let characters = primary.content.length;
  sources.push(primary);
  if (characters > budget)
    throw new Error('当前章节超过本次精读上限。请先分章或在正文选择片段检查，本次没有调用模型。');
  for (const filePath of requestedPaths.filter((file) => file !== primary.filePath)) {
    try {
      const file = await project.readFile(filePath);
      if (!hasDraftedChapter(file.content) || characters + file.content.length > budget) {
        if (scope === 'sequence') omittedPaths.push(filePath);
        continue;
      }
      sources.push({
        id: uid('review-source'),
        referenceOnly: scope !== 'sequence',
        filePath,
        content: file.content,
        hash: file.hash,
        editorVersion: 0,
        createdAt: now(),
      });
      characters += file.content.length;
    } catch {
      if (scope === 'sequence') omittedPaths.push(filePath);
    }
  }
  sources.sort((a, b) => compareNaturalPath(a.filePath, b.filePath));
  if (extra) {
    if (!sources.some((row) => row.referenceOnly && row.filePath === extra && row.hash === input.referenceHashes![extra]))
      throw new Error('对照章有变化、没有正文或已超出本次精读上限。请重新选择。');
    requestedPaths.sort(compareNaturalPath);
  }
  if (omittedPaths.length) gaps.push('有整章未能纳入，相关维度只能标为资料不足，不能宣布整体没有问题。');
  if (scope === 'sequence' && sources.length < 2)
    gaps.push('不足两章，无法完成跨章比较；请使用本章精读，或在有相邻正文后再联合审读。');
  return { scope, sources, requestedPaths, omittedPaths, characters, budget, gaps };
}

export function pendingReview(input: ObserverRunRequest, taskId: string): ReviewReport {
  const bundle = input.bundle!;
  return {
    protocolVersion: 4,
    windowing: 'prose-v1',
    batchId: input.batchId,
    reusedReadingId: input.reuseReadingId,
    earlierReference: input.earlierReference,
    batchPlan: input.batchId ? input.batchPlan : undefined,
    requestedPaths: bundle.requestedPaths,
    recheckTargets: input.recheckTargets,
    alignmentPaths: input.alignmentPaths,
    reviewWindow: input.reviewWindow,
    coldReading: input.coldReading,
    quoteNormalizations: input.quoteNormalizations,
    chapterReadings: [],
    id: input.reportId!,
    taskId,
    scope: bundle.scope,
    status: 'running',
    primaryFile: input.snapshot.filePath,
    createdAt: input.snapshot.createdAt,
    summary: '正在逐项审阅；尚无结论。',
    sources: bundle.sources.map(({ filePath, hash, referenceOnly }) => ({ filePath, hash, referenceOnly })),
    omittedPaths: bundle.omittedPaths,
    gaps: [...bundle.gaps],
    assessments: [],
    commentIds: [],
    unanchored: [],
    sourceWriterTaskId: input.sourceWriterTaskId,
    writingRequirements: input.writingRequirements,
  };
}

/** Treat the model's coverage claims as untrusted: validate every quoted source. */
export function finishReview(
  report: ReviewReport,
  bundle: ReviewBundle,
  parsed: Record<string, unknown>,
  commentIds: string[],
  unanchored: ReviewReport['unanchored'],
  choices?: ReadingChoices
): ReviewReport {
  const gaps = [...report.gaps];
  if (report.protocolVersion === 4 && !report.coldReading) gaps.push('缺少覆盖全章的独立正文阅读记录。');
  if (report.protocolVersion === 4 && report.coldReading)
    gaps.push(...coldReadingGaps(report.coldReading, bundle.sources, report.windowing ?? 'fixed'));
  const rechecks = verifyRechecks(report.recheckTargets ?? [], parsed.rechecks, bundle.sources);
  const resolutions = coldDecisions(parsed.coldResolutions);
  bindReadingChoices(resolutions, choices);
  const comments = Array.isArray(parsed.comments) ? (parsed.comments as Array<Record<string, unknown>>) : [];
  const notes =
    report.commentSources ??
    comments
      .filter((item) => !validateReviewQuotes(bundle, item).reason)
      .map((item) => ({
        filePath: String(item.filePath), quote: String(item.quote),
        evidence: Array.isArray(item.evidenceQuotes) ? (item.evidenceQuotes as ReviewEvidence[]) : [],
      }));
  gaps.push(
    ...resolutionGaps(
      report.coldReading,
      resolutions,
      new Map(bundle.sources.map((row) => [row.filePath, row.content])),
      notes,
      commentIds.length > 0,
      rechecks
    )
  );

  const readings = Array.isArray(parsed.chapterReadings)
    ? (parsed.chapterReadings as Array<Record<string, unknown>>)
    : [];
  const chapterReadings: NonNullable<ReviewReport['chapterReadings']> = [];
  for (const source of bundle.sources.filter((source) => !source.referenceOnly)) {
    const matches = readings.filter((row) => row.filePath === source.filePath);
    const row = matches[0];
    const quotes = Array.isArray(row?.evidence) ? (row.evidence as Array<Record<string, unknown>>) : [];
    const valid = quotes.filter(
      (quote) =>
        quote.filePath === source.filePath &&
        String(quote.quote ?? '').trim() &&
        visibleQuote(source.content, quote.quote)
    );
    if (
      matches.length !== 1 ||
      !String(row?.change ?? '').trim() ||
      !valid.length ||
      valid.length !== quotes.length
    ) {
      gaps.push(`${source.filePath}没有可验证的逐章阅读记录。`);
    } else
      chapterReadings.push({
        filePath: source.filePath,
        change: String(row.change),
        evidence: valid.map((quote) => ({ filePath: source.filePath, quote: String(quote.quote) })),
      });
  }
  const rows = Array.isArray(parsed.assessments) ? (parsed.assessments as Array<Record<string, unknown>>) : [];
  const assessments: ReviewAssessment[] = Object.keys(REVIEW_DIMENSIONS).map((dimension) => {
    const matches = rows.filter((row) => row.dimension === dimension);
    const row = matches[0];
    const proposed = Array.isArray(row?.evidence) ? (row.evidence as Array<Record<string, unknown>>) : [];
    const evidence = proposed
      .filter(
        (item) =>
          typeof item.quote === 'string' &&
          item.quote.trim() &&
          bundle.sources.some(
            (source) => source.filePath === item.filePath && visibleQuote(source.content, item.quote)
          )
      )
      .map((item) => ({ filePath: String(item.filePath), quote: String(item.quote) }));
    const needsComparison = bundle.scope === 'sequence' && ['agency', 'pacing', 'dialogue'].includes(dimension);
    const primaryEvidence = evidence.filter((item) =>
      bundle.sources.some((source) => !source.referenceOnly && source.filePath === item.filePath)
    );
    const valid =
      primaryEvidence.length > 0 &&
      (!needsComparison || new Set(primaryEvidence.map((item) => item.filePath)).size >= 2) &&
      matches.length === 1 &&
      evidence.length > 0 &&
      proposed.length === evidence.length &&
      ['issues', 'clear', 'insufficient'].includes(String(row?.status)) &&
      String(row?.finding ?? '').trim();
    if (!valid) gaps.push(`${REVIEW_DIMENSIONS[dimension as ReviewDimension]}缺少完整、可核对的检查结果。`);
    return {
      dimension: dimension as ReviewDimension,
      status: valid ? (row.status as ReviewAssessment['status']) : 'insufficient',
      finding: String(row?.finding ?? '本项没有完成检查。'),
      evidence,
    };
  });
  if (report.earlierReference && !assessments.some((row) => row.dimension === 'world' &&
      row.evidence.some((quote) => quote.filePath === report.earlierReference)))
    gaps.push('事实与世界连续性缺少所选对照章的原文依据。');
  if (unanchored.length) gaps.push(`${unanchored.length} 条意见未能可靠定位，已保留待核实。`);
  const alignment = parsed.taskAlignment as Record<string, unknown> | undefined;
  const alignmentEvidence = Array.isArray(alignment?.evidence)
    ? (alignment.evidence as Array<Record<string, unknown>>)
    : [];
  const validAlignmentEvidence = alignmentEvidence.filter(
    (item) =>
      String(item.quote ?? '').trim() &&
      bundle.sources.some(
        (source) => source.filePath === item.filePath && visibleQuote(source.content, item.quote)
      )
  );
  const requiredFiles = report.alignmentPaths ?? [report.primaryFile];
  const covered =
    requiredFiles.length > 0 &&
    requiredFiles.every(
      (file) =>
        validAlignmentEvidence.some((quote) => quote.filePath === file) &&
        bundle.sources.some((item) => !item.referenceOnly && item.filePath === file)
    );
  const comparisonGap = bundle.comparisonGaps?.join(' ');
  const alignmentValid =
    !report.sourceWriterTaskId ||
    (!comparisonGap &&
      covered &&
      ['met', 'unmet', 'insufficient'].includes(String(alignment?.status)) &&
      String(alignment?.finding ?? '').trim() &&
      validAlignmentEvidence.length > 0 &&
      validAlignmentEvidence.length === alignmentEvidence.length);
  const taskAlignment: NonNullable<ReviewReport['taskAlignment']> = {
    status: !report.sourceWriterTaskId
      ? 'not-applicable'
      : alignmentValid
      ? (alignment!.status as 'met' | 'unmet' | 'insufficient')
      : 'insufficient',
    finding: comparisonGap || String(alignment?.finding ?? '本次没有完成写作要求核对。'),
    evidence: validAlignmentEvidence.map((item) => ({
      filePath: String(item.filePath),
      quote: String(item.quote),
    })),
  };
  if (!alignmentValid || taskAlignment.status === 'insufficient') gaps.push('本次写作要求尚未完整核对。');
  for (const check of rechecks)
    if (check.result === 'unknown') gaps.push(check.filePath + ' 有旧意见待核实。' + check.reason);
  const remaining = rechecks.some((check) => ['partial', 'unresolved'].includes(check.result));
  const issues =
    remaining ||
    taskAlignment.status === 'unmet' ||
    commentIds.length > 0 ||
    assessments.some((row) => row.status === 'issues');
  if (assessments.some((row) => row.status === 'issues') && !commentIds.length && !remaining)
    gaps.push('报告指出问题但没有生成可处理的锚定意见。');
  return {
    ...report,
    rechecks,
    coldResolutions: resolutions,
    status:
      gaps.length || assessments.some((row) => row.status === 'insufficient')
        ? 'incomplete'
        : issues
        ? 'findings'
        : 'clear',
    completedAt: now(),
    summary: String(parsed.summary ?? '未提供整体判断。'),
    gaps: [...new Set(gaps)],
    chapterReadings,
    taskAlignment,
    assessments,
    commentIds,
    unanchored,
  };
}

export function reviewIsStale(
  report: ReviewReport,
  hashes: Record<string, string>,
  positions?: Map<string, number>
) {
  if (report.sourceRemoved) return true;
  if (!report.sources.length && report.requestedHashes) {
    if (Object.entries(report.requestedHashes).some(([file, hash]) => (hashes[file] ?? 'missing') !== hash))
      return true;
    const paths = report.requestedPaths ?? [];
    if (positions && report.scope === 'sequence' && paths.length > 1 && !continuousGroup(paths, positions))
      return true;
  }
  if (positions && report.scope === 'sequence') {
    const paths = report.sources.filter((s) => !s.referenceOnly).map((s) => s.filePath);
    if (paths.length > 1 && !continuousGroup(paths, positions)) return true;
  }
  return !!report.orderChanged || report.sources.some((source) => hashes[source.filePath] !== source.hash);
}

export function validateReviewQuotes(bundle: ReviewBundle, item: Record<string, unknown>) {
  const filePath = String(item.filePath ?? bundle.sources[0]?.filePath ?? '');
  const quote = item.quote;
  const source = bundle.sources.find((file) => file.filePath === filePath);
  if (!source || source.referenceOnly || !visibleQuote(source.content, quote))
    return { source, reason: '主引文不在已审正文中。' };
  if (
    source.content.indexOf(quote) !== source.content.lastIndexOf(quote) &&
    (!visibleQuote(source.content, quote, Number(item.start)) ||
      Number(item.end) !== Number(item.start) + quote.length)
  )
    return { source, reason: '引文重复且偏移无法区分位置。' };
  if (
    item.evidenceQuotes !== undefined &&
    (!Array.isArray(item.evidenceQuotes) ||
      item.evidenceQuotes.some(
        (row) =>
          !bundle.sources.some(
            (file) => file.filePath === row?.filePath && visibleQuote(file.content, row?.quote)
          )
      ))
  )
    return { source, reason: '辅助证据不在已审正文中。' };
  return { source, reason: '' };
}

/** Allow bounded historical corroboration only when it still matches the launch baseline. */
export async function addReviewReferences(
  project: ProjectService,
  bundle: ReviewBundle,
  parsed: Record<string, unknown>,
  startHashes: Record<string, string>,
  materials: ContextItem[] = []
) {
  const paths = new Set<string>();
  for (const row of [
    ...(Array.isArray(parsed.assessments) ? parsed.assessments : []),
    ...(Array.isArray(parsed.comments) ? parsed.comments : []),
    ...(Array.isArray(parsed.coldResolutions) ? parsed.coldResolutions : []),
    ...(parsed.taskAlignment && typeof parsed.taskAlignment === 'object' ? [parsed.taskAlignment] : []),
  ] as Array<Record<string, unknown>>) {
    if (!row || typeof row !== 'object') continue;
    if (typeof row.filePath === 'string') paths.add(row.filePath);
    for (const item of [
      ...(Array.isArray(row.evidence) ? row.evidence : []),
      ...(Array.isArray(row.evidenceQuotes) ? row.evidenceQuotes : []),
    ] as Array<Record<string, unknown>>)
      if (typeof item?.filePath === 'string') paths.add(item.filePath);
  }
  for (const filePath of [...paths].slice(0, 12)) {
    if (bundle.sources.some((source) => source.filePath === filePath)) continue;
    if (!editableFile(project.activeManifest, filePath) || !Object.hasOwn(startHashes, filePath)) {
      bundle.gaps.push('补充引文不在本次作品的可核对范围内。');
      continue;
    }
    const material = materials.find(
      (row) =>
        row.included &&
        row.source === filePath &&
        row.hash === startHashes[filePath] &&
        !row.previewOnly &&
        ['canon', 'planning', 'decision', 'research', 'manuscript'].includes(row.kind)
    );
    if (!material) {
      bundle.gaps.push('补充引文没有出现在本次提供的材料中。');
      continue;
    }
    try {
      const file = await project.readFile(filePath);
      if (file.hash !== startHashes[filePath]) {
        bundle.gaps.push(`${filePath}在审阅期间发生变化，补充引用无法核实。`);
        continue;
      }
      // Only the excerpt present in the transmitted prompt may corroborate a claim.
      const permitted = styleFile(filePath) ? activeStyleText(file.content) : file.content;
      if (!material.content || !permitted.includes(material.content)) {
        bundle.gaps.push('补充材料与原文件不符。');
        continue;
      }
      const content = material.content;
      bundle.sources.push({
        id: uid('review-reference'),
        filePath,
        content,
        hash: file.hash,
        editorVersion: 0,
        createdAt: now(),
        referenceOnly: true,
      });
    } catch {
      bundle.gaps.push(`${filePath}补充依据无法读取。`);
    }
  }
}
