import { compareNaturalPath } from './natural-sort.js';
import type { Passage, ProjectFile, StoryFact } from './types.js';
import { openThread, usableFact } from './story.js';
import { datedResolution, hasTurns, moment, TURN_NAMES } from './story-turns.js';

export function storyOrder(files: ProjectFile[]) {
  const chapters = files
    .filter((file) => file.category === 'manuscript')
    .sort((a, b) => compareNaturalPath(a.path, b.path));
  const positions = new Map(chapters.map((file, index) => [file.path, index]));
  return { chapters, positions };
}

type Source = Pick<StoryFact['evidence'][number], 'filePath' | 'start' | 'end' | 'sourceRemoved'>;

// A record citing two chapters cannot be known from just the earlier one.
// Narrative order is a reading aid. It says nothing about who was present.
export function placement(
  sources: Source[],
  positions: Map<string, number>,
  target?: string,
  passage?: Passage
): 'unplaced' | 'later' | 'through' {
  const cutoff = target ? positions.get(target) : undefined;
  let missing = !sources.length || cutoff === undefined;
  for (const entry of sources) {
    if (entry.sourceRemoved) {
      missing = true;
      continue;
    }
    const chapter = positions.get(entry.filePath);
    if (chapter === undefined) missing = true;
    else if (cutoff !== undefined && chapter > cutoff) return 'later';
    if (passage && passage.filePath === entry.filePath) {
      if (entry.start === undefined) missing = true;
      else if (entry.start >= passage.end || (entry.end ?? 0) > passage.end) return 'later';
    }
  }
  return missing ? 'unplaced' : 'through';
}

// Only an explicitly linked payoff can be detached. Ordinary multi-source
// records still need every citation to be in scope.
export function setupOnly(fact: StoryFact): StoryFact {
  const evidence = fact.evidence.filter((row) => row.purpose !== 'payoff');
  return evidence.length === fact.evidence.length ? fact : { ...fact, thread: 'open', evidence };
}

export function storyAt(
  fact: StoryFact,
  positions: Map<string, number>,
  target?: string,
  passage?: Passage
): StoryFact {
  if (!target || fact.needsCheck) return fact;
  if (hasTurns(fact)) {
    const at = fact.evidence.findIndex(e => e.turn && placement([e], positions, target, passage) === 'later');
    if (at < 0) return fact;
    const { change: _change, ...earlier } = fact;
    return {
      ...earlier, ...moment(fact.evidence[at].turn!.before),
      evidence: fact.evidence.slice(0, at),
    };
  }
  if (fact.thread !== 'resolved') return fact;
  const payoff = fact.evidence.find((row) => row.purpose === 'payoff');
  if (!payoff || placement([payoff], positions, target, passage) !== 'later') return fact;
  const { change: _change, ...earlier } = setupOnly(fact);
  return earlier;
}

// When the budget only allows two citations, keep both ends of a promise.
export function readingEvidence(fact: StoryFact) {
  if (hasTurns(fact)) {
    // Old interpretations can contain private notes. Keep only the source quotes.
    const rows = fact.evidence;
    return [rows[0], rows[rows.length - 1]].map(({ turn: _turn, ...source }) => source);
  }
  if (fact.evidence.length <= 2) return fact.evidence;
  const last = fact.evidence.find((row) => row.purpose === 'payoff');
  return last ? [fact.evidence[0], last] : fact.evidence.slice(0, 2);
}

export function canDevelop(fact: StoryFact, passage: Passage, positions: Map<string, number>) {
  const target = positions.get(passage.filePath);
  return target !== undefined && usableFact(fact) && fact.evidence.length > 0 &&
    fact.evidence.every(row => {
      const index = positions.get(row.filePath);
      return !!row.hash && !row.sourceRemoved && index !== undefined &&
        (index < target || (index === target && row.end !== undefined && row.end <= passage.start));
    });
}

export function canLinkPayoff(fact: StoryFact, passage: Passage, positions: Map<string, number>) {
  const target = positions.get(passage.filePath);
  return (
    target !== undefined &&
    openThread(fact) &&
    !fact.evidence.some((row) => row.purpose === 'payoff') &&
    fact.evidence.every((row) => {
      const index = positions.get(row.filePath);
      if (index === undefined) return false;
      if (index !== target) return index < target;
      return row.end !== undefined && row.end <= passage.start;
    })
  );
}

export function factScope(fact: StoryFact, positions: Map<string, number>, target?: string, passage?: Passage) {
  const timing = placement(fact.evidence, positions, target, passage);
  if (timing === 'later') return '后文参考，不能当作当前人物已知事实';
  if (timing === 'unplaced') return '无法确定原文时点，不能据此判断此时人物知情';
  if (fact.thread === 'resolved' && !datedResolution(fact))
    return '已兑现是全书标记，未指定兑现原句，不能判断此时是否已兑现';
  const last = fact.evidence.at(-1)?.turn;
  if (last) return '前后有变化，最末一处为“' + TURN_NAMES[last.kind] + '”。请按当前记录，别把最初的情形沿用至今。';
  return undefined;
}

export function firstAppearance(fact: StoryFact, positions: Map<string, number>) {
  let order = Number.MAX_SAFE_INTEGER,
    start = Number.MAX_SAFE_INTEGER,
    filePath: string | undefined;
  if (!fact.needsCheck)
    for (const source of fact.evidence) {
      const index = positions.get(source.filePath);
      const offset = source.start ?? Number.MAX_SAFE_INTEGER;
      if (index !== undefined && (index < order || (index === order && offset < start))) {
        order = index;
        start = offset;
        filePath = source.filePath;
      }
    }
  return { filePath, order, start };
}

export function prepareFactCheck(item: StoryFact, primary: string, files: ProjectFile[]) {
  const { positions } = storyOrder(files);
  const references = item.evidence.filter(
    (entry) => !entry.sourceRemoved && positions.has(entry.filePath) && entry.filePath !== primary
  );
  const readPaths = Array.from(new Set(references.map((entry) => entry.filePath)));
  const objective = [
    '核对「' + item.subject + '」' + (item.when ? '（' + item.when + '）' : '') + '在本章的连续性。',
    (usableFact(item) ? '待对照的记录' : '尚未核实的说法，不能作为事实') + '「' + item.statement + '」。',
    '分别核对事件发生、读者看到和各人物得知的时点。分清亲见、转述与猜测。按原文举证，刻意隐瞒和倒叙不直接判错，证据不足请明说。',
  ].join('\n');
  return { readPaths, objective };
}
