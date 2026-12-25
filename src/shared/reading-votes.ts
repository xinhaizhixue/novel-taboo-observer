/** Decisions are relative to the page, never to a method or source label. */
export const choices = ['left', 'right', 'tie', 'mixed', 'neither'] as const;
export type ReadingChoice = typeof choices[number];
export type Outcome = 'win' | 'loss' | 'tie' | 'mixed' | 'neither' | 'failed' | 'missing';

/** Preference and permission to adopt are different, even on the same comparison. */
export function revisionReading(
  choice: ReadingChoice,
  contender: 'left' | 'right',
  adopt: boolean,
  risk: string
) {
  const preference = {
    win: '偏向试改', loss: '偏向原稿', tie: '两稿相当', mixed: '各有所长', neither: '两稿均不可接受',
  }[outcome(choice, contender)];
  const concern = risk || (!adopt && choice === contender ? '两处依据未说明实际差别。' : '');
  return { preference, concern, decision: adopt ? '采用试改' : '保留原稿' };
}

export function outcome(choice: ReadingChoice, contender: 'left' | 'right'): Exclude<Outcome, 'failed' | 'missing'> {
  if (choice === 'left' || choice === 'right') return choice === contender ? 'win' : 'loss';
  return choice;
}

export interface ReadingVote {
  reader: string;
  source: 'author' | 'reader' | 'model';
  contender: 'left' | 'right';
  choice: ReadingChoice;
  unblinded?: boolean;
  previouslyRead?: boolean;
}

/** Input in recording order. Paired judges are designated before reading. */
export function verdict(votes: readonly ReadingVote[], source: ReadingVote['source'], reverseCheck = false): Outcome {
  const seen = new Set<string>();
  const first = votes.filter(v => {
    if (v.source !== source || !v.reader.trim() || seen.has(v.reader)) return false;
    seen.add(v.reader);
    return !v.unblinded && !v.previouslyRead;
  });
  if (!first.length || (reverseCheck && (first.length !== 2 || first[0].contender === first[1].contender))) return 'missing';
  const decisions = first.map(v => outcome(v.choice, v.contender));
  for (const d of new Set(decisions)) if (decisions.filter(item => item === d).length > decisions.length / 2) return d;
  return 'mixed';
}

/** The roster, fixed before generating, supplies the denominator even if no vote was returned. */
export function summarizeReadings(roster: readonly string[], results: ReadonlyMap<string, Outcome>) {
  const n = roster.length;
  const ids = new Set(roster);
  if (n === 0 || ids.size !== n || roster.some(id => !id.trim()) || [...results.keys()].some(id => !ids.has(id))) {
    throw new Error('核对预先登记的题号和结果归属');
  }
  const counts: Record<Outcome, number> = { win: 0, loss: 0, tie: 0, mixed: 0, neither: 0, failed: 0, missing: 0 };
  for (const id of ids) counts[results.get(id) ?? 'missing']++;
  const p = counts.win / n;
  const z = 1.959963984540054;
  const center = (p + z * z / (2 * n)) / (1 + z * z / n);
  const radius = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n);
  return {
    total: n, counts,
    confirmedFraction: p,
    wilson95: counts.missing ? null : [Math.max(0, center - radius), Math.min(1, center + radius)] as const,
  };
}
