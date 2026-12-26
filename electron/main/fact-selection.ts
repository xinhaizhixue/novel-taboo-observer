import type { ContextPack, ContextRequest, Passage, StoryFact } from '../../src/shared/types.js';
import { factScope, readingEvidence, storyAt, placement } from '../../src/shared/story-range.js';
import { factBasis } from './fact-basis.js';
import type { catalogMaterials } from './material-catalogue.js';
import { openThread, usableFact } from '../../src/shared/story.js';

interface Match {
  fact: StoryFact;
  named: number;
  score: number;
  phrases: string[];
}

const limit = 8;
/** All permissions, versions, work boundaries and author exclusions have
 * already been applied. Choose evidence by textual position, never insertion
 * date. No ranking decision promotes an inference to an accepted fact. */
function selectFacts(
  candidates: Match[],
  positions: Map<string, number>,
  target?: string,
  passage?: Passage,
  first = false
) {
  const relevant = candidates.filter((row) => row.named || row.score > 0 || row.phrases.length);
  const ranked = relevant.map((row) => {
    const { fact } = row;
    const timing = placement(fact.evidence, positions, target, passage);
    let chapter = -1,
      offset = -1;
    for (const ref of fact.evidence) {
      const index = positions.get(ref.filePath);
      if (index === undefined || index < chapter) continue;
      const start = ref.start ?? -1;
      offset = index > chapter ? start : Math.max(offset, start);
      chapter = index;
    }
    return { ...row, subject: fact.subject.trim().toLowerCase(), later: timing === 'later', chapter, offset };
  });
  type Ranked = (typeof ranked)[number];
  const byPosition = (a: Ranked, b: Ranked) =>
    Number(b.chapter >= 0) - Number(a.chapter >= 0) ||
    (first ? 1 : -1) * (a.chapter - b.chapter || a.offset - b.offset);
  const priority = (a: Ranked, b: Ranked) =>
    Number(a.later) - Number(b.later) ||
    b.named - a.named ||
    b.score - a.score ||
    byPosition(a, b) ||
    Number(b.fact.status === 'author-confirmed') - Number(a.fact.status === 'author-confirmed');
  ranked.sort(priority);
  const selected = new Set<Ranked>();
  const add = (row: Ranked) => {
    if (selected.size < limit) selected.add(row);
  };
  const takeEach = (rows: Ranked[], key: (row: Ranked) => string[]) => {
    const seen = new Set<string>();
    for (const row of rows) {
      if (selected.size === limit) break;
      const names = key(row);
      if (names.some((term) => !seen.has(term))) add(row);
      for (const name of names) seen.add(name);
    }
  };
  const subjects = (row: Ranked) => [row.subject];
  // Give each explicitly requested clue and person a place before filling
  // with additional details. A later citation cannot displace all earlier ones.
  for (const later of [false, true]) {
    if (selected.size === limit) break;
    const pool = ranked.filter((row) => row.later === later);
    const named = pool.filter((row) => row.named === 2);
    const located = named.filter((row) => row.chapter >= 0).sort(byPosition);
    takeEach(first ? [...pool].sort(byPosition) : pool, (row) => row.phrases);
    takeEach(first ? located : named, subjects);
    takeEach(first ? named : located, subjects);
    takeEach(
      named.filter((row) => openThread(row.fact)),
      subjects
    );
    // A character's recent action must not bury every example of how they
    // speak or what they know, even when all records use the same subject.
    takeEach(
      named.filter(
        ({ fact }) => fact.knownBy || fact.unknownTo || ['emotion', 'style-sample'].includes(fact.category)
      ),
      ({ fact }) => [fact.knownBy || fact.unknownTo ? 'perspective' : fact.category]
    );
    takeEach(
      pool.filter((row) => row.named === 1),
      subjects
    );
    for (const row of pool) {
      if (selected.size === limit) break;
      add(row);
    }
  }
  return { rankedFacts: Array.from(selected), matches: ranked.length };
}

interface SelectionInput {
  facts: StoryFact[];
  input: ContextRequest;
  catalog: Pick<
    Awaited<ReturnType<typeof catalogMaterials>>,
    'manuscriptOrder' | 'future' | 'futureReferences' | 'excluded'
  >;
  factRank: (fact: StoryFact) => Match;
  firstOccurrence: boolean;
  reusable?: ContextPack;
  authorExclusions?: string[];
}

/** Resolve against this book before ranking. After allocation, only records
 * that actually fit can become evidence for an Observer report. */
export function storyMaterials({
  facts,
  input,
  catalog,
  factRank,
  firstOccurrence,
  reusable,
  authorExclusions,
}: SelectionInput) {
  const { manuscriptOrder, future, excluded, futureReferences } = catalog;
  const eligibleFacts = facts
    .map((fact) => {
      // Keep an earlier promise in scope when the author is still writing
      // towards it. Explicitly requested later material remains labelled.
      if (input.role !== 'writer') return fact;
      if (fact.evidence.some(source => source.turn))
        return storyAt(fact, manuscriptOrder, input.filePath, input.passage);
      if (fact.thread !== 'resolved') return fact;
      const paid = fact.evidence.find((item) => item.purpose === 'payoff');
      if (!paid || futureReferences.has(paid.filePath)) return fact;
      return storyAt(fact, manuscriptOrder, input.filePath, input.passage);
    })
    .filter((fact) =>
      fact.evidence.every(
        (item) => !excluded(item.filePath) && (!future(item.filePath) || futureReferences.has(item.filePath))
      )
    )
    .filter(
      (fact) =>
        usableFact(fact) ||
        (input.role === 'writer' &&
          !fact.needsCheck &&
          fact.status === 'text-explicit' &&
          fact.evidence.some((source) => source.unversioned) &&
          fact.evidence.every((source) => input.readPaths?.includes(source.filePath)))
    )
    .map(factRank);
  const { rankedFacts: recommended, matches } = selectFacts(
    eligibleFacts,
    manuscriptOrder,
    input.filePath,
    input.passage,
    firstOccurrence
  );
  // An author may withhold a record for one intent. Never take prose or
  // authority from a renderer-provided label. Rebuild all content here.
  const excludedIds = new Set([
    ...(authorExclusions ?? []),
    ...(Array.isArray(reusable?.omittedFactIds) ? reusable.omittedFactIds : []),
  ]);
  const omitted = new Set(
    excludedIds.size ? facts.filter((fact) => excludedIds.has(fact.id)).map((fact) => fact.id) : []
  );
  const previous =
    omitted.size && reusable?.previewed && reusable.storyChoices?.length
      ? new Set(reusable.storyChoices.map((row) => row.id))
      : undefined;
  const choices = previous ? recommended.filter(({ fact }) => previous.has(fact.id)) : recommended;
  const rankedFacts = choices.filter(({ fact }) => !omitted.has(fact.id));
  const relevantFacts = rankedFacts.map(({ fact }) => ({
    category: fact.category,
    when: fact.when,
    thread: usableFact(fact) ? fact.thread : undefined,
    subject: fact.subject,
    statement: fact.statement,
    knownBy: fact.knownBy,
    unknownTo: fact.unknownTo,
    status: usableFact(fact) ? fact.status : ('unverified' as const),
    scope:
      (usableFact(fact) ? '' : '旧记录缺原始版本，仅供核对，不能当作事实。') +
      (factScope(fact, manuscriptOrder, input.filePath, input.passage) ?? ''),
    evidence: readingEvidence(fact),
  }));
  const reason =
    matches > rankedFacts.length
      ? '匹配 ' +
        matches +
        ' 条记录，优先选 ' +
        rankedFacts.length +
        ' 条。兼顾点名的人物、原文位置和待回收的承诺。'
      : '按作品与本次正文筛选，区分确定的事和推测';
  function metadata(offeredFacts: typeof relevantFacts, usedState: boolean) {
    const presented = new Set(
      rankedFacts.filter((_, index) => offeredFacts.includes(relevantFacts[index])).map(({ fact }) => fact.id)
    );
    const storyChoices = choices
      .filter(({ fact }) => omitted.has(fact.id) || presented.has(fact.id))
      .map(({ fact }) => ({ id: fact.id, subject: fact.subject, statement: fact.statement }));
    const pins =
      input.role === 'observer' && usedState
        ? rankedFacts.flatMap(({ fact }, index) =>
            offeredFacts.includes(relevantFacts[index])
              ? [{ id: fact.id, hash: factBasis(fact, manuscriptOrder, input.filePath) }]
              : []
          )
        : [];
    return {
      storyChoices: storyChoices.length ? storyChoices : undefined,
      omittedFactIds: omitted.size ? Array.from(omitted) : undefined,
      factBasis: pins.length ? pins : undefined,
    };
  }
  return { relevantFacts, reason, hasChoices: !!choices.length, metadata };
}
