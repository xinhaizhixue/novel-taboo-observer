import { compareNaturalPath } from './natural-sort.js';
import { awareness } from './story-awareness.js';
import type { StoryFact, StoryMoment, StoryTurn } from './types.js';

export const TURN_NAMES = {
  changed: '情况有变',
  reversed: '反悔',
  fulfilled: '兑现',
  expired: '失效',
  reframed: '有了另一层意思',
  renewed: '重新约定',
} satisfies Record<StoryTurn, string>;

export function moment(fact: StoryMoment): StoryMoment {
  // Spell out absent fields as well. Rewinding must clear a newly informed character.
  return {
    statement: fact.statement,
    when: fact.when,
    knownBy: fact.knownBy,
    unknownTo: fact.unknownTo,
    thread: fact.thread,
  };
}

export function nextThread(previous: StoryFact['thread'], kind: StoryTurn): StoryFact['thread'] {
  if (!previous) return;
  if (kind === 'fulfilled') return 'resolved';
  if (kind === 'expired' || kind === 'reversed') return 'dropped';
  if (kind === 'renewed') return 'open';
  return previous;
}

type Source = StoryFact['evidence'][number];
export function hasTurns(fact: StoryFact) {
  return !!fact.evidence?.some(e => e?.turn !== undefined);
}

function precedes(a: Source, b: Source) {
  return a.filePath === b.filePath ? a.end !== undefined && b.start !== undefined && a.end <= b.start
    : compareNaturalPath(a.filePath, b.filePath) < 0;
}

// The initial fact can have several simultaneous sources. After that, each
// change must come strictly after all previous sources in manuscript order.
export function validSequence(fact: StoryFact) {
  let first = -1;
  for (const [i, entry] of fact.evidence.entries()) {
    if (!entry || entry.purpose || !entry.hash || entry.unversioned) return false;
    if (first < 0 && entry.turn === undefined) continue;
    if (!i || !entry.turn || !Object.hasOwn(TURN_NAMES, entry.turn.kind)) return false;
    if (first < 0) {
      first = i;
      if (fact.evidence.slice(0, first).some(e => !precedes(e, entry))) return false;
    } else if (!precedes(fact.evidence[i - 1], entry)) return false;
    const old = entry.turn.before;
    if (!old || typeof old.statement !== 'string' || !old.statement.trim() ||
        old.statement.length > 3000 || (old.when !== undefined && (typeof old.when !== 'string' || old.when.length > 200)))
      return false;
    try { awareness(old); } catch { return false; }
    const tracking = fact.category === 'promise' || fact.category === 'foreshadowing';
    if (tracking ? !['open', 'resolved', 'dropped'].includes(old.thread ?? '') : old.thread !== undefined) return false;
    const next = i + 1 < fact.evidence.length ? fact.evidence[i + 1]?.turn?.before : fact;
    if (!next || nextThread(old.thread, entry.turn.kind) !== next.thread) return false;
  }
  return first > 0;
}

export function datedResolution(fact: StoryFact) {
  if (fact.thread !== 'resolved') return false;
  return fact.evidence.some(row => row.purpose === 'payoff' || row.turn?.kind === 'fulfilled');
}
