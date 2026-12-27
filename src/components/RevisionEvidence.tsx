import type { AgentTaskRecord } from '../shared/types';

type Excerpts = Pick<NonNullable<AgentTaskRecord['revisionVerdict']>, 'leftQuote' | 'rightQuote' | 'reason'>;

export function revisionQuotes(vote: Excerpts, contender: 'left' | 'right') {
  return contender === 'left'
    ? { originalQuote: vote.rightQuote, candidateQuote: vote.leftQuote }
    : { originalQuote: vote.leftQuote, candidateQuote: vote.rightQuote };
}

export function RevisionEvidence({
  vote, contender, concern,
}: {
  vote: Excerpts;
  contender: 'left' | 'right';
  concern: string;
}) {
  const trialLeft = contender === 'left';
  const { originalQuote, candidateQuote } = revisionQuotes(vote, contender);
  return (
    <>
      <blockquote>
        原稿（{trialLeft ? '右稿 R' : '左稿 L'}）　{originalQuote}
      </blockquote>
      <blockquote>
        试改（{trialLeft ? '左稿 L' : '右稿 R'}）　{candidateQuote}
      </blockquote>
      <p>L 和 R 后的数字是本次比较的段号。</p>
      <p>{vote.reason}</p>
      {concern && <p><strong>尚需核对</strong> · {concern}</p>}
    </>
  );
}
