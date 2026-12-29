import { searchableProse } from './manuscript.js';
import { pageCount, type IdeaReference } from './idea-pages.js';
import { storyOrder } from './story-range.js';
import { validRelativeFile } from './work-scope.js';
import type { EarlierText, Mention } from './prior-text.js';
import type { Passage, ProjectFile } from './types.js';

export const phraseLimit = 180;
const windowSize = 104;

export function searchableBody(text: string) {
  // Keep UTF-16 offsets, including CRLF and the parts concealed by a comment.
  return searchableProse(text)
    .replace(/^[\t \u3000]*#{1,6}(?:[\t \u3000]+[^\r\n]*)?[\t \u3000]*\r?$/gm, line => '\0'.repeat(line.length))
    .replace(/^[\uFEFF\s]*第[〇零一二三四五六七八九十百千万两\d]+[卷部章回节话](?:[ \t\u3000:：·-]+[^\r\n]*)?(?=\r?\n|$)/u,
      line => '\0'.repeat(line.length));
}

// A selection can start inside a comment. Never forward the buffer or notes.
export function phraseSelection(text: string, { start, end, quote }: Passage) {
  if (quote.length > phraseLimit || !Number.isSafeInteger(start) || start < 0 ||
      start + quote.length !== end || text.slice(start, end) !== quote) return '';
  const visible = searchableBody(text).slice(start, end).replace(/\0/g, ' ').trim();
  return /[\p{L}\p{N}]{2}/u.test(visible) ? visible : '';
}

type Pair = { word: string; count: number; weight: number };
type Page = { path: string; hash: string; text: string };
type Point = { at: number; pair: Pair };

function pairsIn(selection: string) {
  const pairs = new Map<string, Pair>();
  for (const run of selection.matchAll(/[\p{L}\p{N}]{2,}/gu)) {
    const letters = Array.from(run[0]);
    for (let i = 1; i < letters.length; i++) {
      const word = letters[i - 1] + letters[i];
      pairs.set(word, { word, count: 0, weight: 0 });
    }
  }
  return pairs;
}

// Only literal adjacent characters. Each different pair votes once per
// window, so a repeated speaker's name cannot drown out a less common phrase.
function bestWindow(page: Page, pairs: Map<string, Pair>, selection: string) {
  const { text } = page;
  const active = new Map<Pair, number>();
  const queue: Point[] = [];
  let first = 0, score = 0, best = 0, winner: Point[] = [];
  for (let at = 0, next = 0; at < text.length; at = next) {
    next = at + (text.codePointAt(at)! > 0xffff ? 2 : 1);
    const end = next + (text.codePointAt(next)! > 0xffff ? 2 : 1);
    const pair = pairs.get(text.slice(at, end));
    if (!pair) continue;
    while (first < queue.length && at - queue[first].at > windowSize) {
      const old = queue[first++];
      if (active.get(old.pair) === old.at) {
        active.delete(old.pair);
        score -= old.pair.weight;
      }
    }
    if (first > windowSize) {
      queue.splice(0, first);
      first = 0;
    }
    if (!active.has(pair)) score += pair.weight;
    active.set(pair, at);
    queue.push({ at, pair });
    if (score > best) {
      best = score;
      winner = queue.slice(first);
    }
  }
  if (!winner.length) return;
  // Anchor the excerpt on the strongest exact span inside the winning window.
  let start = 0, quote = '', strength = 0;
  for (let i = winner.length - 1; i >= 0; i--) {
    const point = winner[i];
    let end = point.at + point.pair.word.length;
    let weight = point.pair.weight;
    for (let j = i + 1; j < winner.length; j++) {
      const next = winner[j];
      const to = next.at + next.pair.word.length;
      if (next.at >= end || to - point.at > 20 || !selection.includes(text.slice(point.at, to))) break;
      end = to;
      weight += next.pair.weight;
    }
    if (weight > strength) {
      strength = weight;
      start = point.at;
      quote = text.slice(start, end);
    }
  }
  return { hit: passageAt(page, start, quote), weight: best + strength };
}

function passageAt({ text, path, hash }: Page, start: number, quote: string, radius = 112): Mention {
  const end = start + quote.length;
  const excerpt = (s: string) => s.replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/gu, '').replace(/\0+/g, ' … ');
  return {
    path, hash, start, end, quote,
    before: excerpt(text.slice(Math.max(0, start - radius), start)),
    after: excerpt(text.slice(end, end + radius))
  };
}

type ReadPage = (file: ProjectFile) => Promise<{ content: string; hash: string } | undefined>;
type DiscussionHit = Mention & { occurrences?: number };
export const mentionPageSize = 12;

function* positions(text:string, quote:string) {
  if (!quote || quote.includes('\0')) return;
  for (let i=text.indexOf(quote); i>=0; i=text.indexOf(quote,i+1)) yield i;
}

function counted(hit:Mention, text:string):DiscussionHit {
  let occurrences=0;
  for (const _ of positions(text,hit.quote)) occurrences++;
  return occurrences>1 ? {...hit,occurrences} : hit;
}

/** Only the page being inspected is read again. Never match across a hidden note. */
export function nearbyMentions(file:IdeaReference & {content:string}, hit:DiscussionHit, offset:number) {
  if (file.path!==hit.path || file.hash!==hit.hash || !Number.isSafeInteger(offset) || offset<0)
    throw Error('章节已变化，请重新找章。');
  const page={path:file.path,hash:file.hash,text:searchableBody(file.content)};
  const items:Mention[]=[];
  let count=0;
  for(const start of positions(page.text,hit.quote)){
    if(count++ < offset) continue;
    items.push(passageAt(page,start,hit.quote,38));
    if(items.length===mentionPageSize) break;
  }
  return items;
}

async function matchingWindows(
  selection: string,
  chapters: ProjectFile[],
  read: ReadPage,
  literal?: 'first' | 'last',
  count = false
) {
  const invalid = '请选一两句话，最多 ' + phraseLimit + ' 个字符。';
  if (typeof selection !== 'string' || selection.includes('\0') || selection.length > phraseLimit)
    throw new Error(invalid);
  const pairs = pairsIn(selection);
  if (literal ? !/[\p{L}\p{N}]/u.test(selection) : !pairs.size) throw new Error(invalid);
  const pages: Page[] = [];
  const matches: { hit: DiscussionHit; weight: number }[] = [];
  let skipped = 0;
  for (const file of chapters) {
    const source = file.unreadable ? undefined : await read(file);
    if (!source) { skipped++; continue; }
    const text = searchableBody(source.content);
    if (literal) {
      const start = literal === 'first' ? text.indexOf(selection) : text.lastIndexOf(selection);
      if (start >= 0) matches.push({
        hit: counted(passageAt({path:file.path, hash:source.hash, text},start,selection),text), weight: 1
      });
      continue;
    }
    let matched = false;
    for (const pair of pairs.values()) {
      if (!text.includes(pair.word)) continue;
      matched = true;
      pair.count++;
    }
    if (matched) pages.push({ path: file.path, hash: source.hash, text });
  }
  if (literal) return { windows: matches, skipped };
  for (const pair of pairs.values()) pair.weight = 1 / Math.max(1, pair.count);
  for (const page of pages) {
    const row=bestWindow(page,pairs,selection);
    if(row) matches.push(count ? {hit:counted(row.hit,page.text),weight:row.weight} : row);
  }
  return { windows: matches, skipped };
}

export async function earlierPhrases(selection: string, chapters: ProjectFile[], read: ReadPage): Promise<EarlierText> {
  const { windows, skipped } = await matchingWindows(selection, chapters, read);
  const ranked = windows.reverse();
  ranked.sort((a, b) => b.weight - a.weight);
  return { hits: ranked.slice(0, 6).map(row => row.hit), skipped, more: false };
}

export interface DiscussionQuery {
  text: string;
  order: 'closest' | 'oldest' | 'latest';
  exact?: true;
  offset?: number;
  omit?: string;
}
export type DiscussionMatches = { hits: DiscussionHit[]; skipped: number; total: number; literalPages?: IdeaReference[] };
export const discussionPageSize = 6;

// Only break ties. A repeated promise may be the evidence the author needs,
// so keep every chapter and leave chronological browsing untouched.
function varyTies(rows: {hit: Mention; weight: number}[]) {
  rows.sort((a,b) => b.weight - a.weight);
  const divider = /[，。！？；：、…“”「」『』,!?;:\r\n]/u;
  for (let start = 0; start < rows.length;) {
    let end = start + 1;
    while (end < rows.length && rows[end].weight === rows[start].weight) end++;
    const seen = new Map<string, number>();
    const repeated = [];
    const recurring = new Set<number>();
    for (let i=start; i<end; i++) {
      const {before,quote,after} = rows[i].hit;
      const left = before.slice(-24).split(divider).at(-1)!;
      const right = after.slice(0,24).split(divider)[0];
      const phrase = (left + quote + right).trim().replace(/\s+/gu,' ');
      const earlier = seen.get(phrase);
      if (earlier === undefined) seen.set(phrase, i);
      else {
        recurring.add(earlier);
        repeated.push(rows[i]);
      }
    }
    const distinct = [...seen.values()];
    if (distinct.length > discussionPageSize) distinct.splice(1, 0, distinct.pop()!);
    if (recurring.size) distinct.sort((a,b) => Number(recurring.has(a)) - Number(recurring.has(b)));
    const representatives = distinct.map(i => rows[i]);
    for (const row of representatives) rows[start++] = row;
    for (const row of repeated) rows[start++] = row;
  }
}

/** Find likely chapters locally. This is not an authorisation to attach any chapter. */
export async function discussionMatches(query: DiscussionQuery, files: ProjectFile[], read: ReadPage): Promise<DiscussionMatches> {
  const offset = query?.offset ?? 0;
  if (typeof query?.text !== 'string' || !['closest', 'oldest', 'latest'].includes(query.order) ||
      (query.exact !== undefined && (query.exact !== true || query.order === 'closest')) ||
      !Number.isSafeInteger(offset) || offset < 0 || (query.omit !== undefined && typeof query.omit !== 'string'))
    throw Error('请重新输入要找的线索。');
  const { chapters } = storyOrder(files.filter(f => f.bodyCharacters !== 0 &&
    f.path.startsWith('manuscript/') && validRelativeFile(f.path)));
  const { windows, skipped } = await matchingWindows(query.text, chapters,
    async file => query.omit === file.path ? undefined : read(file),
    query.exact ? (query.order === 'latest' ? 'last' : 'first') : undefined,true);
  // Always offer complete sets in story order, independently of the page or display order.
  const literalPages = query.exact && windows.length>1 && windows.length<=pageCount
    ? windows.map(({hit:{path,hash}})=>({path,hash})) : undefined;
  if (query.order === 'latest') windows.reverse();
  if (query.order === 'closest') varyTies(windows);
  return {
    hits: windows.slice(offset, offset + discussionPageSize).map(row => row.hit),
    total: windows.length, skipped, ...(literalPages && { literalPages }),
  };
}
