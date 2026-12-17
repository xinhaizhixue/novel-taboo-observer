import { chapterVolume, goalScope } from '../../src/shared/creative-goals.js';
import type { Goal, MaterialBasis, StoryFact } from '../../src/shared/types.js';
import { factScope, readingEvidence } from '../../src/shared/story-range.js';
import { usableFact } from '../../src/shared/story.js';
import { hashText } from './utils.js';

// Pin what the reader relied on. Relocating an unchanged quote in the same
// chapter or changing only the record date doesn't alter the story.
export function factBasis(fact: StoryFact, positions: Map<string, number>, target?: string) {
  if (!usableFact(fact)) return '';
  return hashText(
    JSON.stringify([
      fact.status,
      fact.category,
      fact.subject,
      fact.statement,
      fact.when,
      fact.thread,
      ...(fact.knownBy || fact.unknownTo ? [fact.knownBy, fact.unknownTo] : []),
      factScope(fact, positions, target),
      readingEvidence(fact).map((item) => [item.filePath, item.quote]),
    ])
  );
}

// A goal describes intent, not canon. Record only its digest, and evaluate
// the relocated destination separately so a pure rename is harmless.
export function goalBasis(goal: Goal): MaterialBasis {
  const { id, title, description, authority, level, status, target } = goal;
  return { id, hash: hashText(JSON.stringify([level, title, description, target, status, authority])) };
}
export function matchesGoal(pin: MaterialBasis, goal: Goal, chapters: readonly string[]) {
  const scope = goalScope(goal);
  return (
    scope &&
    goal.id === pin.id &&
    goalBasis(goal).hash === pin.hash &&
    (scope === 'work' ||
      chapters.some((file) => (scope === 'volume' ? chapterVolume(file) : file) === goal.filePath))
  );
}
