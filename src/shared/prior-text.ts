import { storyAt, storyOrder } from './story-range.js';
import { usableFact } from './story.js';
import type { Passage, ProjectFile, ProjectState, StoryFact } from './types.js';

export interface PriorRequest {
  path: string;
  term: string;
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
}

export function selectedTerm(quote: string) {
  const input = quote.trim();
  if (!input || input.length > 40 || /[\r\n\0]/u.test(input)) return '';
  const result = input.replace(/^[“‘「『《【]|[”’」』》】]$/gu, '').trim();
  return /[\p{L}\p{N}]/u.test(result) ? result : '';
}

export function mentionsBefore(
  text: string,
  path: string,
  hash: string,
  term: string,
  until: number,
  limit: number
) {
  const result: Mention[] = [];
  if (!term || until <= 0 || until > text.length) return result;
  let cursor = until;
  while (cursor >= term.length && result.length < limit) {
    const start = text.lastIndexOf(term, cursor - term.length);
    if (start < 0) break;
    const end = start + term.length;
    const before = text
      .slice(Math.max(0, start - 64), start)
      .replace(/^[\udc00-\udfff]/u, '')
      .replace(/[\r\n]+/gu, ' ');
    const after = text
      .slice(end, Math.min(until, end + 64))
      .replace(/[\ud800-\udbff]$/u, '')
      .replace(/[\r\n]+/gu, ' ');
    result.push({ path, hash, start, end, quote: text.slice(start, end), before, after });
    cursor = start;
  }
  return result;
}

/** Read from the most recent earlier chapter towards the beginning.
 * Never open a later chapter, even to build a snippet. */
export async function precedingText(
  input: PriorRequest,
  files: ProjectFile[],
  read: (file: ProjectFile) => Promise<{ content: string; hash: string } | undefined>
): Promise<EarlierText> {
  const term = selectedTerm(input.term);
  const { positions, chapters } = storyOrder(files);
  const at = positions.get(input.path);
  if (at === undefined || !term) throw new Error('请在当前作品的正文中选中一个人名、物件或短语。');
  const hits: Mention[] = [];
  let skipped = 0;
  for (let i = at - 1; i >= 0; i--) {
    const file = chapters[i];
    const source = file.unreadable ? undefined : await read(file);
    if (!source) {
      skipped++;
      continue;
    }
    hits.push(...mentionsBefore(source.content, file.path, source.hash, term, source.content.length, 1));
    if (hits.length === 10) return { hits, more: i > 0, skipped };
  }
  return { hits, more: false, skipped };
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
