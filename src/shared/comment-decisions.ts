import type { CommentMessage, ObserverComment } from './types.js';

// A later handoff invalidates an earlier recheck. It is not a literary
// preference, and must not overwrite the author's actual decision.
export function commentVersion(row: ObserverComment) {
  for (let i = row.messages.length - 1; i >= 0; i--) {
    const m = row.messages[i];
    if (m.source === 'author') return m.id || row.createdAt;
  }
  return row.createdAt;
}

export function authorDecision(row: ObserverComment) {
  for (let i = row.messages.length - 1; i >= 0; i--) {
    const m = row.messages[i];
    if (
      m.source !== 'author' ||
      m.intent === 'workflow' ||
      /^(?:已交给助手修订|请求解释|请求复查)(?:：|$)/u.test(m.body)
    )
      continue;
    if (/^已撤回选择(?:：|$)/u.test(m.body)) return;
    return m;
  }
}

export function decisionQuote(row: ObserverComment, message: CommentMessage | undefined = authorDecision(row)) {
  return message?.decisionQuote || row.originalQuote || row.anchor.quote;
}

export function revisionReason(row: ObserverComment) {
  const message = authorDecision(row);
  if (
    !message ||
    message.hasReason === false ||
    /^(?:接受建议|拒绝建议|暂缓处理|作者有意保留)$/u.test(message.body.trim())
  )
    return;
  return message.body.trim();
}
