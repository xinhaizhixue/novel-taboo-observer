import { contextualMemory } from './story-awareness.js';
import { datedResolution, hasTurns, validSequence } from './story-turns.js';
import { visibleQuote } from './manuscript.js';
import { compareNaturalPath } from './natural-sort.js';
import type { ProjectState, StoryFact, ReadingSource } from './types.js';

export const STORY_GROUPS = {
  character: '人物',
  relationship: '关系',
  emotion: '情绪与余波',
  'style-sample': '声音与文风',
  knowledge: '知情范围',
  foreshadowing: '伏笔',
  timeline: '时间线',
  'world-rule': '世界规则',
  promise: '承诺与目标',
  decision: '创作决定',
} satisfies Record<StoryFact['category'], string>;
export const FACT_STATUS = {
  'author-confirmed': '作者确认',
  'text-explicit': '有原文依据',
  unverified: '存疑',
  'agent-inferred': '推断',
  'ai-suggested': '候选',
  conflict: '待核实',
  deprecated: '已停用',
} satisfies Record<StoryFact['status'], string>;
export const THREADS = { open: '待回收', resolved: '已兑现', dropped: '不再跟进' };

export interface StoryCandidate {
  id: string;
  path: string;
  quote: string;
  observation: string;
  hash?: string;
  current: boolean;
  ignored: boolean;
  subject?: string;
  category?: StoryFact['category'];
  when?: string;
  sources?: ReadingSource[];
}

export function noteSources(note: StoryCandidate) {
  return note.sources ?? [{ filePath: note.path, quote: note.quote, hash: note.hash }];
}

function noteKey(run: ProjectState['agentTasks'][number], index: number) {
  return run.id + (run.role === 'canon-keeper' ? '/reading/' : '/') + index;
}

export function runNoteIds(record: ProjectState['agentTasks'][number] | undefined) {
  if (record?.role === 'writer') return new Set(record.notes?.map((_, i) => noteKey(record, i)));
  if (record?.role === 'canon-keeper') return new Set(record.findings?.map((_, i) => noteKey(record, i)));
  return new Set<string>();
}

export function storyNotes(
  state: Pick<ProjectState, 'files' | 'facts' | 'agentTasks' | 'ignoredNotes' | 'removedFacts'>
): StoryCandidate[] {
  const byPath = new Map(
    state.files.filter((file) => file.category === 'manuscript').map((file) => [file.path, file.hash])
  );
  const recorded = new Set(state.facts.map((item) => item.sourceNote));
  for (const item of state.removedFacts ?? []) recorded.add(item.sourceNote);
  const ignored = new Set(state.ignoredNotes);
  const rows: StoryCandidate[] = [];
  for (const run of state.agentTasks
    .filter(
      (run) =>
        run.state === 'completed' &&
        ((run.role === 'writer' && run.notes?.length) || (run.role === 'canon-keeper' && run.findings?.length))
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))) {
    if (run.role === 'writer')
      run.notes?.forEach((note, index) => {
        const id = noteKey(run, index);
        if (recorded.has(id) || run.removedFiles?.includes(note.path) || !byPath.has(note.path)) return;
        const hash = run.deliveryHashes?.[note.path];
        rows.push({
          ...note,
          id,
          hash,
          current: !!hash && hash === byPath.get(note.path),
          ignored: ignored.has(id),
        });
      });
    if (run.role === 'canon-keeper')
      run.findings?.forEach((item, index) => {
        const id = noteKey(run, index);
        if (
          item.basis !== 'explicit' ||
          !Object.hasOwn(STORY_GROUPS, item.category) ||
          !item.sources.length ||
          item.sources.some((row) => run.removedFiles?.includes(row.filePath)) ||
          recorded.has(id)
        )
          return;
        const { filePath: path, quote, hash } = item.sources[0];
        if (!byPath.has(path)) return;
        const current = item.sources.every(
          (source) => !!source.hash && byPath.get(source.filePath) === source.hash
        );
        rows.push({
          id,
          path,
          quote,
          hash,
          current,
          ignored: ignored.has(id),
          observation: item.observation,
          subject: item.subject,
          category: item.category as StoryFact['category'],
          when: item.when,
          sources: item.sources,
        });
      });
  }
  return rows;
}

/** Save a digest of the source text on the line(s) containing the quotation.
 * A paragraph moved as a unit can be re-anchored. Its framing may no longer
 * hold when only the quoted words survive a rewrite. */
export function evidenceParagraph(text: string, start: number, length: number) {
  const left = start ? text.lastIndexOf('\n', start - 1) + 1 : 0;
  const right = text.indexOf('\n', start + length);
  return text
    .slice(left, right < 0 ? undefined : right)
    .replace(/\r\n?/g, '\n')
    .trim();
}

// Re-anchor only an unambiguous quotation. The original proof stays in the journal.
export function factWithCurrentEvidence(
  fact: StoryFact,
  texts: Map<string, string>,
  hashes: Record<string, string>,
  digest?: (text: string) => string
): StoryFact {
  let evidence = fact.evidence ?? [];
  const changing = hasTurns(fact);
  const strict = contextualMemory(fact) || changing;
  let unsure = (strict || fact.status === 'text-explicit') && !evidence.length;
  let malformed = false;
  let paid = -1;
  for (let i = 0; i < evidence.length; i++) {
    const entry = evidence[i];
    if (!entry || typeof entry.quote !== 'string' || typeof entry.filePath !== 'string') {
      malformed = true;
      unsure = true;
      continue;
    }
    if (entry.purpose === 'payoff') {
      if (paid !== -1 || fact.thread !== 'resolved') unsure = true;
      paid = i;
    }
    const { filePath, quote } = entry;
    const text = texts.get(filePath);
    const current = Object.hasOwn(hashes, filePath) ? hashes[filePath] : undefined;
    if (entry.sourceRemoved || !current || !text || !quote.trim()) {
      unsure = true;
      continue;
    }
    // A surviving phrase cannot establish the same emotional cause or audience
    // after surrounding prose changed. Preserve its original version for review.
    if (strict && entry.hash !== current) {
      unsure = true;
      continue;
    }
    let start = entry.start;
    if (entry.hash === current && start !== undefined) {
      if (!Number.isSafeInteger(start) || start < 0 || !visibleQuote(text, quote, start)) {
        unsure = true;
        continue;
      }
      if (entry.end === start + quote.length) continue;
    } else {
      start = text.indexOf(quote);
      if (start < 0 || start !== text.lastIndexOf(quote) || !visibleQuote(text, quote, start)) {
        unsure = true;
        continue;
      }
    }
    if (
      entry.hash &&
      entry.hash !== current &&
      (!entry.paragraphHash ||
        !digest ||
        entry.paragraphHash !== digest(evidenceParagraph(text, start, quote.length)))
    ) {
      unsure = true;
      continue;
    }
    if (evidence === fact.evidence) evidence = evidence.slice();
    // Legacy notes without an original version may still be located. The current
    // position cannot confer the authority of a verified historical source.
    evidence[i] = {
      ...entry,
      ...(!entry.hash ? { unversioned: true as const } : {}),
      hash: current,
      start,
      end: start + quote.length,
    };
  }
  if (!unsure && changing && !validSequence({ ...fact, evidence })) unsure = true;
  if (!unsure && paid >= 0) {
    const at = evidence[paid];
    unsure =
      at.start === undefined ||
      evidence.some(
        (row) =>
          row !== at &&
          (row.filePath === at.filePath
            ? row.end === undefined || row.end > at.start!
            : compareNaturalPath(row.filePath, at.filePath) >= 0)
      );
  }
  if (malformed)
    evidence = evidence.filter(
      (entry) => entry && typeof entry.quote === 'string' && typeof entry.filePath === 'string'
    );
  // Preserve the immutable journal record when all anchors still match.
  // Each pass checks both the version and the actual substring.
  if (evidence === fact.evidence && !!fact.needsCheck === unsure) return fact;
  return { ...fact, evidence, needsCheck: unsure || undefined };
}

export function usableFact(item: StoryFact) {
  return (
    !item.needsCheck &&
    !item.evidence.some((source) => source.unversioned) &&
    (item.status === 'author-confirmed' || (item.status === 'text-explicit' && !!item.evidence.length))
  );
}

/** Renewing sources cannot promote a conjecture or reactivate a retired note. */
export function canReaffirm(item: StoryFact) {
  return item.needsCheck === true && ['author-confirmed', 'text-explicit'].includes(item.status) &&
    item.evidence.length > 0 && item.evidence.every(s => !!s.hash && !s.unversioned && !s.sourceRemoved) &&
    (hasTurns(item) || contextualMemory(item));
}

export function threadLabel(fact: StoryFact) {
  if (!fact.thread) return '';
  if (fact.needsCheck) return '跟进待核对';
  if (fact.thread === 'resolved' && !datedResolution(fact))
    return '全书已兑现 · 未标时点';
  return THREADS[fact.thread];
}

export function openThread(fact: StoryFact) {
  return (
    (fact.category === 'foreshadowing' || fact.category === 'promise') &&
    usableFact(fact) &&
    (!fact.thread || fact.thread === 'open')
  );
}
