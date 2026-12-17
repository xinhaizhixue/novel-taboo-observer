import { decisionQuote } from './comment-decisions.js';
import { recentAuthorFeedback } from './comments.js';
import type { AgentTaskRecord, ContextPack, ObserverComment } from './types.js';

/** Only observations explicitly explained by the author can support a suggestion.
 * Keep this selection shared by the preview, the counter and the suggestion validator. */
export interface MemorySource {
  id: string;
  status?: ObserverComment['status'];
  anchor: { filePath: string; quote: string };
  latestAuthorFeedback: { id: string; source: string; body: string; hasReason?: boolean };
}

// Number only the chosen examples. Budget, transmitted text and lookup keys
// all derive from this projection, never from the locally stored identifiers.
export function feedbackExample(source: MemorySource, index: number) {
  const evidenceId = 'F' + (index + 1);
  return {
    source,
    evidenceId,
    text: JSON.stringify({
      evidenceId,
      chapter: source.anchor.filePath,
      quote: source.anchor.quote,
      decision: source.latestAuthorFeedback.body,
    }),
  };
}

export function selectedRuleSources(ids: string[], rows: MemorySource[], limit = Infinity) {
  const seenQuotes = new Set<string>();
  const seenEvents = new Set<string>();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const result: MemorySource[] = [];
  for (const id of ids) {
    if (result.length >= limit) break;
    const found = byId.get(id);
    if (!found) continue;
    const { anchor, latestAuthorFeedback: source } = found;
    const text = anchor.quote.normalize('NFC').replace(/\s/g, '');
    if (
      !source?.id ||
      source.source !== 'author' ||
      !source.body.trim() ||
      !text ||
      source.hasReason === false ||
      /^(?:接受建议|拒绝建议|暂缓处理|作者有意保留|已撤回选择|请求解释|请求复查)$|^已交给助手修订/u.test(
        source.body.trim()
      ) ||
      seenEvents.has(source.id) ||
      seenQuotes.has(text)
    )
      continue;
    seenQuotes.add(text);
    seenEvents.add(source.id);
    result.push(found);
  }
  return result;
}

export function explainedChoices(comments: ObserverComment[], limit = 20) {
  const eligible = comments.filter((row) =>
    ['accepted', 'intentional', 'rejected', 'resolved', 'partial'].includes(row.status)
  );
  const rows = recentAuthorFeedback(eligible, eligible.length).map(
    ({ comment, latestAuthorFeedback: entry }) => ({
      id: comment.id,
      status: comment.status,
      anchor: { filePath: comment.anchor.filePath, quote: decisionQuote(comment, entry) },
      latestAuthorFeedback: {
        id: entry.id,
        source: entry.source,
        body: entry.body,
        hasReason: entry.hasReason,
      },
    })
  );
  return selectedRuleSources(
    rows.map((row) => row.id),
    rows,
    limit
  );
}

/** One author-feedback item per independent decision. Author notes never increase
 * this count. The sender separately revalidates the original sources. */
export function memoryShortfall(items: ContextPack['items']) {
  const count = items.filter((item) => item.included && item.kind === 'author-feedback').length;
  return count < 2
    ? (count === 0 ? '本轮还没选取舍。' : '本轮只选了 1 处取舍。') +
        '请选中至少两处不同原句上的取舍理由。也可以直接去本书风格记录偏好。'
    : '';
}

export function savedAdvice(record: Pick<AgentTaskRecord, 'role' | 'finalMessage' | 'styleProposals'>) {
  // Older readers could append the same fallback to both invalid references
  // and a genuinely empty result. Only the absence of saved rules is known.
  if (
    record.role === 'memory-curator' &&
    !record.styleProposals?.length &&
    record.finalMessage?.endsWith('没有足够独立的反馈支持新规则，本轮没有录入。')
  )
    return '这次没有保存偏好候选。旧记录无法区分是助手未提出建议，还是引用未通过核对。原有取舍不变。';
  return record.finalMessage;
}
