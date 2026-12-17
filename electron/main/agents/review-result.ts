import { bindExplanation } from './explanation.js';
import type {
  AgentTaskRecord,
  CommentSource,
  ObserverComment,
  ObserverRunRequest,
  ReviewReport,
} from '../../../src/shared/types.js';
import type { EventChanges } from '../events.js';
import type { ProjectService } from '../project.js';
import { now, uid } from '../utils.js';
import { makeAnchor } from '../observer.js';
import { normalizeReviewQuotes } from '../review-quotes.js';
import { addReviewReferences, finishReview, pendingReview, validateReviewQuotes } from '../literary-review.js';
import { checkedSpotResult, isSpotCheck } from './spot-check.js';

/** Collect feedback and the final report only. The caller commits these in the same
 * journal group as the run receipt. A bad result cannot create orphaned opinions. */
export async function reviewResult(
  project: ProjectService,
  input: ObserverRunRequest,
  parsed: Record<string, unknown>,
  taskId: string,
  baselineHashes: Record<string, string>,
  changes: EventChanges
): Promise<{
  summary: string;
  excerpt?: AgentTaskRecord['readingExcerpt'];
  checkedExcerpts?: AgentTaskRecord['checkedExcerpts'];
  report?: ReviewReport;
}> {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('审阅内容无效。');
  if (isSpotCheck(input)) {
    const result = checkedSpotResult(input, parsed, taskId);
    const state = await project.state();
    if (input.mode === 'explain') {
      const original = state.comments.find((item) => item.id === input.commentId);
      bindExplanation(input, original, state.reviews);
      if (!result.excerpt || result.issues.length)
        throw new Error('本次解释缺少准确的原句，或附带了额外意见。未改动原有意见。');
    } else {
      const existing = [...state.comments];
      for (const issue of result.issues) {
        if (
          existing.some(
            (row) =>
              row.anchor.filePath === issue.anchor.filePath &&
              row.anchor.snapshotHash === issue.anchor.snapshotHash &&
              row.anchor.start === issue.anchor.start &&
              (row.summary === issue.summary || ['intentional', 'rejected'].includes(row.status))
          )
        )
          continue;
        changes.add('comment.created', issue, 'observer');
        existing.push(issue);
      }
    }
    return { summary: result.summary, excerpt: result.excerpt, checkedExcerpts: result.checkedExcerpts };
  }
  if (
    !Array.isArray(parsed.comments) ||
    !parsed.comments.every((item) => item && typeof item === 'object') ||
    typeof parsed.summary !== 'string' ||
    !parsed.summary.trim()
  )
    throw new Error('本次审阅没有提供完整的结论和意见，请重新检查。');
  await addReviewReferences(project, input.bundle!, parsed, baselineHashes, input.contextPack?.items);
  const normalizedQuotes = normalizeReviewQuotes(parsed, input.bundle!.sources, 'context');
  parsed = normalizedQuotes.value;
  input.quoteNormalizations = [...(input.quoteNormalizations ?? []), ...normalizedQuotes.normalizations];
  const proposed = Array.isArray(parsed.comments) ? (parsed.comments as Array<Record<string, unknown>>) : [];
  const timestamp = now();
  const commentIds: string[] = [];
  const sources = new Map<string, CommentSource>();
  const remember = (id: string, anchor: ObserverComment['anchor'], raw: unknown) => {
    const { filePath, quote, start, end } = anchor;
    const row: CommentSource = sources.get(id) ?? { commentId: id, filePath, quote, start, end, evidence: [] };
    if (!sources.has(id)) {
      commentIds.push(id);
      sources.set(id, row);
    }
    // validateReviewQuotes verified every cited passage against this bundle.
    for (const item of Array.isArray(raw) ? raw : []) {
      if (item.filePath === filePath && item.quote === quote) continue;
      if (!row.evidence.some((other) => other.filePath === item.filePath && other.quote === item.quote))
        row.evidence.push({ filePath: item.filePath, quote: item.quote });
    }
  };
  const unanchored: ReviewReport['unanchored'] = [];
  if (proposed.length > 200) throw new Error('审阅一次列出的意见过多，请按章节重新检查。');
  const existingComments = [...(await project.state()).comments];
  const reusableStatuses = new Set<ObserverComment['status']>([
    'open',
    'accepted',
    'deferred',
    'review-requested',
    'partial',
    'unresolved',
  ]);
  for (const item of proposed) {
    const normalized = { ...item, filePath: item.filePath || input.snapshot.filePath };
    const checked = validateReviewQuotes(input.bundle!, normalized);
    const source = checked.source;
    const anchor =
      !checked.reason && source
        ? makeAnchor(source.filePath, source.content, source.id, source.hash, {
            quote: String(item.quote ?? ''),
            start: Number(item.start ?? 0),
            end: Number(item.end ?? 0),
          })
        : null;
    if (!anchor) {
      unanchored.push({
        filePath: source?.filePath ?? '',
        quote: String(item.quote ?? ''),
        summary: String(item.summary ?? ''),
        reason: checked.reason || '无法定位正文。',
      });
      continue;
    }
    const summary = String(item.summary ?? '');
    const issueType = String(item.issueType ?? '写作建议');
    if (!summary.trim() || !String(item.evidence ?? '').trim() || !String(item.suggestedAction ?? '').trim()) {
      unanchored.push({
        filePath: anchor.filePath,
        quote: anchor.quote,
        summary,
        reason: '缺少阅读影响或可执行的修改建议。',
      });
      continue;
    }
    const matches = (comment: ObserverComment) =>
      comment.anchor.filePath === anchor.filePath &&
      comment.anchor.snapshotHash === anchor.snapshotHash &&
      comment.anchor.start === anchor.start &&
      comment.anchor.quote === anchor.quote &&
      (comment.summary === summary ||
        (comment.issueType === issueType && comment.suggestedAction === item.suggestedAction));
    // Preserve an explicit decision on this exact point. Still count it as a finding in the report.
    const prior = existingComments.find(
      (row) => ['intentional', 'rejected'].includes(row.status) && matches(row)
    );
    if (prior) {
      remember(prior.id, anchor, item.evidenceQuotes);
      continue;
    }
    const existing = existingComments.find(
      (comment) => reusableStatuses.has(comment.status) && matches(comment)
    );
    if (existing && sources.has(existing.id)) {
      remember(existing.id, anchor, item.evidenceQuotes);
      continue;
    }
    if (existing) {
      const repeated = '再次检查仍发现同一问题。';
      const updated: ObserverComment = {
        ...existing,
        taskId,
        issueType,
        severity: ['suggestion', 'warning', 'blocking'].includes(String(item.severity))
          ? (item.severity as ObserverComment['severity'])
          : existing.severity,
        evidence: String(item.evidence ?? existing.evidence),
        suggestedAction: String(item.suggestedAction ?? existing.suggestedAction),
        anchor,
        updatedAt: timestamp,
        messages:
          existing.messages.at(-1)?.body === repeated
            ? existing.messages
            : [
                ...existing.messages,
                { id: uid('msg'), source: 'observer', body: repeated, createdAt: timestamp },
              ],
      };
      changes.add('comment.updated', updated, 'observer');
      remember(updated.id, anchor, item.evidenceQuotes);
      const index = existingComments.findIndex((comment) => comment.id === existing.id);
      if (index >= 0) existingComments[index] = updated;
      continue;
    }
    const comment: ObserverComment = {
      id: uid('OBS'),
      taskId,
      issueType,
      severity: ['suggestion', 'warning', 'blocking'].includes(String(item.severity))
        ? (item.severity as ObserverComment['severity'])
        : 'suggestion',
      summary,
      evidence: String(item.evidence ?? ''),
      suggestedAction: String(item.suggestedAction ?? ''),
      anchor,
      status: 'open',
      reviewCount: 0,
      messages: [{ id: uid('msg'), source: 'observer', body: summary, createdAt: timestamp }],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    remember(comment.id, anchor, item.evidenceQuotes);
    existingComments.push(comment);
    changes.add('comment.created', comment, 'observer');
  }
  const report = input.reportId
    ? finishReview(
        { ...pendingReview(input, taskId), commentSources: [...sources.values()] },
        input.bundle!,
        parsed,
        commentIds,
        unanchored,
        {comments:existingComments,materials:input.contextPack?.items ?? []}
      )
    : undefined;

  if (!report) throw new Error('缺少审阅记录，请重新发起。');
  changes.add('review.report', report, 'observer');
  return { summary: report.summary, report };
}
