import { storyAt, storyOrder } from './story-range.js';
import { usableFact } from './story.js';
import { searchableProse } from './manuscript.js';
import { earlierTrail, type Trail } from './prior-trail.js';
import { earlierPhrases } from './prior-phrases.js';
import type { Passage, ProjectFile, ProjectState, StoryFact } from './types.js';

export interface PriorFilter {
  alias?: string;
  near?: string;
  earliest?: boolean;
}
export interface PriorRequest extends PriorFilter {
  path: string;
  term: string;
  resumeAfter?: string;
  trail?: Trail;
  phrases?: true;
}
export interface Mention {
  path: string;
  hash: string;
  start: number;
  end: number;
  quote: string;
  before: string;
  after: string;
}
export interface EarlierText {
  hits: Mention[];
  more: boolean;
  skipped: number;
  /** The cursor and chapter limit always refer to the primary hits. */
  others?: { path: string; hits: Mention[]; more: boolean }[];
}

export function selectedTerm(quote: string) {
  const input = quote.trim();
  if (!input || input.length > 40 || /[\r\n\0]/u.test(input)) return '';
  const result = input.replace(/^[“‘「『《【]|[”’」』》】]$/gu, '').trim();
  return /[\p{L}\p{N}]/u.test(result) ? result : '';
}

function filterTerm(word?: string) {
  if (word === undefined) return '';
  const result = typeof word === 'string' && selectedTerm(word);
  if (!result) throw new Error('请用不超过四十字的人名、地名或短语缩小范围。');
  return result;
}

export function mentionsBefore(
  text: string,
  path: string,
  hash: string,
  term: string,
  until: number,
  limit: number,
  filter: PriorFilter = {}
) {
  const result: Mention[] = [];
  if (!term || term.includes('\0') || !Number.isSafeInteger(until) || until <= 0 || until > text.length) return result;
  const { earliest } = filter;
  const near = filterTerm(filter.near);
  // Only use the visible prefix. In particular a name in the next sentence
  // after the selection must never make an earlier match qualify.
  const prose = searchableProse(text.slice(0, until));
  const snippet = (s: string) => s.replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/gu, '').replace(/[\0\r\n]+/gu, ' ');
  const words = new Set([term, filterTerm(filter.alias)].filter(Boolean));
  const candidates: Mention[] = [];
  for (const word of words) {
    let cursor = earliest ? 0 : until;
    let found = 0;
    while (found < limit && (earliest || cursor >= word.length)) {
      const start = earliest ? prose.indexOf(word, cursor) : prose.lastIndexOf(word, cursor - word.length);
      if (start < 0) break;
      const end = start + word.length;
      const left = prose.slice(Math.max(0, start - 64), start);
      const right = prose.slice(end, end + 64);
      if (near && !left.includes(near) && !right.includes(near)) {
        cursor = earliest ? start + 1 : end - 1;
        continue;
      }
      candidates.push({ path, hash, start, end, quote: word, before: snippet(left), after: snippet(right) });
      found++;
      cursor = earliest ? end : start;
    }
  }
  candidates.sort((a,b) => (earliest ? a.start-b.start : b.end-a.end) || b.quote.length-a.quote.length);
  for (const hit of candidates) {
    if (result.length >= limit) break;
    if (!result.some(r=>hit.start<r.end && r.start<hit.end)) result.push(hit);
  }
  return result;
}

/** Direction affects the order within the earlier chapters only. */
export async function precedingText(
  input: PriorRequest,
  files: ProjectFile[],
  read: (file: ProjectFile) => Promise<{ content: string; hash: string } | undefined>
): Promise<EarlierText> {
  const term = selectedTerm(input.term);
  const { positions, chapters } = storyOrder(files);
  const at = positions.get(input.path);
  if (at === undefined || (!term && !input.phrases)) throw new Error('请在当前作品的正文中选中一个人名、物件或短语。');
  if (input.phrases !== undefined) {
    if (input.phrases !== true || [input.trail, input.resumeAfter, input.alias, input.near, input.earliest].some(x => x !== undefined))
      throw new Error('请单独查找选段中的说法。');
    return earlierPhrases(input.term, chapters.slice(0, at), read);
  }
  const alias = filterTerm(input.alias);
  filterTerm(input.near);
  if (input.trail !== undefined) {
    const quote = input.trail?.from?.quote;
    if (input.resumeAfter !== undefined || !quote || (quote !== term && quote !== alias))
      throw new Error('请从本次查找的引句开始。');
    return earlierTrail(input.trail, chapters, positions, at, read);
  }
  const step = input.earliest === true ? 1 : -1;
  const prior = input.resumeAfter === undefined ? (step === 1 ? -1 : at) : positions.get(input.resumeAfter);
  if (prior === undefined || (input.resumeAfter !== undefined && prior >= at))
    throw new Error('前文章节已变动，请重新查找。');
  const hits: Mention[] = [];
  const others: NonNullable<EarlierText['others']> = [];
  const perChapter = 6;
  let skipped = 0;
  const result = (more: boolean) => ({ hits, more, skipped, ...(others.length && { others }) });
  for (let i = prior + step; i >= 0 && i < at; i += step) {
    const file = chapters[i];
    const source = file.unreadable ? undefined : await read(file);
    if (!source) {
      skipped++;
      continue;
    }
    const found = mentionsBefore(source.content, file.path, source.hash, term, source.content.length, perChapter + 1, input);
    if (!found.length) continue;
    hits.push(found[0]);
    if (found.length > 1) {
      others.push({ path: file.path, hits: found.slice(1, perChapter), more: found.length > perChapter });
    }
    if (hits.length === 10) return result(i + step >= 0 && i + step < at);
  }
  return result(false);
}

export function priorSource(row: StoryFact['evidence'][number]): Mention | undefined {
  const { filePath: path, hash, start, end, quote } = row;
  if (
    !hash ||
    !quote ||
    start === undefined ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    end === undefined ||
    !Number.isSafeInteger(end) ||
    end !== start + quote.length
  )
    return;
  return { path, hash, start, end, quote, before: '', after: '' };
}

export function priorRecords(project: Pick<ProjectState, 'facts' | 'files'>, passage: Passage, term: string) {
  const { positions } = storyOrder(project.files);
  const at = positions.get(passage.filePath);
  const versions = new Map(project.files.map((file) => [file.path, file.hash]));
  if (at === undefined || !term) return [];
  const result: Array<{ fact: StoryFact; order: number; source: StoryFact['evidence'][number] }> = [];
  const cutoff = { ...passage, end: passage.start };
  for (const record of project.facts) {
    const fact = storyAt(record, positions, passage.filePath, cutoff);
    if (
      !usableFact(fact) ||
      !fact.evidence.length ||
      ![fact.subject, fact.statement].some((value) => value.includes(term))
    )
      continue;
    let latest = -1;
    let source: StoryFact['evidence'][number] | undefined;
    for (const row of fact.evidence) {
      const pos = positions.get(row.filePath);
      if (
        pos === undefined ||
        pos > at ||
        !row.hash ||
        versions.get(row.filePath) !== row.hash ||
        (pos === at && (passage.hash !== row.hash || !priorSource(row) || row.end! > passage.start))
      ) {
        source = undefined;
        break;
      }
      if (pos > latest || (pos === latest && (row.end ?? 0) > (source?.end ?? 0))) {
        source = row;
        latest = pos;
      }
    }
    if (source) result.push({ fact, source, order: latest });
  }
  return result.sort((a, b) => b.order - a.order || (b.source.end ?? 0) - (a.source.end ?? 0)).slice(0, 5);
}
