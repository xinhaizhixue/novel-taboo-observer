import { decisionQuote } from '../../../src/shared/comment-decisions.js';
import type { AuthorProfile, ProjectState, StyleProposal } from '../../../src/shared/types.js';
import { recentAuthorFeedback } from '../../../src/shared/comments.js';
import { hashText } from '../utils.js';
import type { ContextPack } from '../../../src/shared/types.js';

import {
  feedbackExample,
  selectedRuleSources,
  type MemorySource,
} from '../../../src/shared/author-decisions.js';
export { selectedRuleSources, type MemorySource };

export function includedFeedback(pack?: ContextPack): MemorySource[] {
  return (pack?.items ?? []).flatMap((item) => {
    if (item.kind !== 'author-feedback' || !item.included) return [];
    const entries = JSON.parse(item.content).recentAuthorFeedback;
    return Array.isArray(entries) ? entries : [];
  });
}

// Keep long-lived comment + decision identities on the desktop. The schema,
// prompt and result validator share one numbering over this exact selection.
export function feedbackKeys(pack?: ContextPack) {
  return includedFeedback(pack).map(feedbackExample);
}

export function feedbackForPrompt(pack?: ContextPack) {
  return feedbackKeys(pack).map((entry) => entry.text);
}

export function selectedRuleEvidence(ids: string[], rows: MemorySource[]) {
  return selectedRuleSources(ids, rows).map(
    ({ anchor, latestAuthorFeedback: source }) =>
      anchor.filePath + ' · ' + anchor.quote.slice(0, 180) + ' · ' + source.body.slice(0, 300)
  );
}

export function suggestionKey(text: string, chapterKey?: string) {
  const content = text.trim().normalize('NFC');
  return 'suggestion-' + hashText(chapterKey ? JSON.stringify([chapterKey, content]) : content);
}

function proposalEvidence(proposal: StyleProposal, latest: Map<string, MemorySource>) {
  const rows = proposal.feedback.flatMap((ref) => {
    const source = latest.get(ref.commentId);
    return source?.latestAuthorFeedback.id === ref.messageId ? [source] : [];
  });
  const sources = selectedRuleSources(
    rows.map((source) => source.id),
    rows
  );
  const files = new Set(sources.map((row) => row.anchor.filePath));
  const chapter = files.size === 1 ? sources[0].anchor.filePath : undefined;
  return {
    chapter,
    evidence: selectedRuleEvidence(
      sources.map((source) => source.id),
      sources
    ),
  };
}

/** A run has no profile write access. Resolve its cited author decisions
 * against the currently open work, so undo or removal also withdraws a
 * proposal that no longer has two supporting statements. */
export function profileWithProposals(profile: AuthorProfile, state: ProjectState): AuthorProfile {
  const runs = state.agentTasks.filter(
    (run) =>
      run.role === 'memory-curator' &&
      run.state === 'completed' &&
      run.endedAt &&
      run.workId === state.manifest.activeWorkId &&
      run.styleProposals?.length
  );
  if (!runs.length) return profile;
  const consulted = new Set(
    runs.flatMap((run) => run.styleProposals!.flatMap((item) => item.feedback.map((ref) => ref.commentId)))
  );
  const comments = state.comments.filter(
    (row) =>
      consulted.has(row.id) &&
      ['accepted', 'intentional', 'rejected', 'resolved', 'partial'].includes(row.status)
  );
  const latest = new Map(
    recentAuthorFeedback(comments, comments.length).map(
      ({ comment, latestAuthorFeedback }) =>
        [
          comment.id,
          {
            id: comment.id,
            anchor: { filePath: comment.anchor.filePath, quote: decisionQuote(comment, latestAuthorFeedback) },
            latestAuthorFeedback,
          },
        ] as const
    )
  );
  const hidden = new Set([
    ...(profile.dismissedSuggestions ?? []),
    ...profile.rules.map((row) => suggestionKey(row.text, row.chapterKey)),
  ]);
  const rules = profile.rules.slice();
  for (const run of runs.sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))) {
    for (const proposal of run.styleProposals!) {
      const { chapter, evidence } = proposalEvidence(proposal, latest);
      const chapterKey = chapter ? state.chapterKeys?.[chapter] ?? chapter : undefined;
      const id = suggestionKey(proposal.text, chapterKey);
      if (hidden.has(id) || hidden.has(suggestionKey(proposal.text))) continue;
      if (evidence.length < 2) continue;
      rules.push({
        id,
        proposedBy: run.id,
        ...(chapterKey ? { chapterKey } : {}),
        category: proposal.category,
        text: proposal.text,
        status: 'candidate',
        evidence,
        createdAt: run.endedAt!,
        updatedAt: run.endedAt!,
      });
      hidden.add(id);
    }
  }
  return { ...profile, rules };
}
