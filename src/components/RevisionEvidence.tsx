import type { AgentTaskRecord } from '../shared/types';

type Excerpts = Pick<NonNullable<AgentTaskRecord['revisionVerdict']>, 'leftQuote' | 'rightQuote' | 'reason'>;

export function RevisionEvidence({
  vote, contender, concern,
}: {
  vote: Excerpts;
  contender: 'left' | 'right';
  concern: string;
}) {
  const trialLeft = contender === 'left';
  return (
    <>
      <blockquote>
        原稿（{trialLeft ? '右稿 R' : '左稿 L'}）　{trialLeft ? vote.rightQuote : vote.leftQuote}
      </blockquote>
      <blockquote>
        试改（{trialLeft ? '左稿 L' : '右稿 R'}）　{trialLeft ? vote.leftQuote : vote.rightQuote}
      </blockquote>
      <p>L 和 R 后的数字是本次比较的段号。</p>
      <p>{vote.reason}</p>
      {concern && <p><strong>尚需核对</strong> · {concern}</p>}
    </>
  );
}
