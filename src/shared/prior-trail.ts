import { searchableProse } from './manuscript.js';
import type { Mention, EarlierText } from './prior-text.js';
import type { Passage, ProjectFile } from './types.js';

type Anchor = Pick<Mention, 'path' | 'hash' | 'start' | 'end' | 'quote'>;
export type Cue = { kind: 'change' | 'calendar' | 'time' | 'promise' } | { kind: 'word'; word: string };
export interface Trail {
  from: Anchor;
  after?: Anchor;
  ends?: true;
  cue: Cue;
}

export function anchor({ path, hash, start, end, quote }: Mention): Anchor {
  return { path, hash, start, end, quote };
}

// A recollection, a question or an intention can all use the same words as
// an actual change of scene. These are clues for a reader, never story facts.
const change = /天(?:色|边)?(?:已经|早已|还没|快要|刚刚|才刚|才|刚|又|已|快|将)?(?:麻麻|蒙蒙|朦朦|微微|微|大|放)?亮|次日|翌日|隔天|次晨|一[夜宿]|天黑|入夜|破晓|清晨|黎明|第[一二三四五六七八九十百\d]{1,5}[天日夜](?:一早)?|[一两二三四五六七八九十半几数多\d]{1,5}(?:个)?(?:天|年|日|月|星期|礼拜|时辰|小时|夜)(?:以|过|之)?后/gu;
// Bare seat, route and ticket numbers can all end in 号. Keep these for
// literal search. A date is a clue, not a claim about the story's calendar.
// In short weekday forms 周 can also be a surname, a duration or part of 四周.
// Avoid common numbered names and frequencies. The literal search stays available.
const weekPrefix = /(?:(?:上上|下下|[这本上下每])个?)?/u;
const weekday = /(?:(?:星期|礼拜)[一二三四五六日天]|(?<![小老姓几数一两二三四五六七八九十\d０-９])周(?:[一二三四五六](?![郎娘])|[日天末]))(?![次遍])/u;
const month = /(?:[0-9０-９〇零一二三四五六七八九]{4}年)?(?:[0-9０-９一二三四五六七八九十]{1,2}|[正冬腊本上下])月/u;
const numberedDay = /[0-9０-９一二三四五六七八九十廿卅]{1,3}[日号]/u;
const traditionalDay = /(?:初[一二三四五六七八九十]|(?:[二三]?十|廿)[一二三四五六七八九]?|卅)(?![一二三四五六七八九十百千万亿月])[日号]?/u;
const calendar = new RegExp(
  weekPrefix.source + weekday.source + '|' + month.source + '(?:' + numberedDay.source + '|' + traditionalDay.source + ')',
  'gu'
);
const relative = /[今昨明][天晚夜早儿日](?:一早)?|后天|前天|一早|[一两二三四五六七八九十半几数多\d]{1,5}(?:个)?(?:天|年|日|月|星期|礼拜|时辰|小时|夜)(?:以|之)?前/u;
const time = new RegExp([calendar, change, relative].map(re => re.source).join('|'), 'gu');
const promise = /说好[了的]?|说定|约好|答应|许下|发誓|保证|承诺|许诺|一言为定|说话算[话数]|不算数|算了吧|反悔|后悔|改口|变卦|改主意|失约|食言|作废|作罢|再也不|用不着了|不必了|不用了|如约|守约|兑现|履约|办到了|做到了|还清|了结|一笔勾销/gu;
const limit = 18;
const stale = '引句或章节已变动，请回到前文重新查找。';

export function cueWord(value: unknown) {
  if (typeof value !== 'string') return '';
  const word = value.trim();
  return word.length <= 40 && !/[\0\r\n]/u.test(word) && /[\p{L}\p{N}]/u.test(word) ? word : '';
}

function pattern(cue: Cue) {
  if (cue?.kind === 'change') return change;
  if (cue?.kind === 'calendar') return calendar;
  if (cue?.kind === 'time') return time;
  if (cue?.kind === 'promise') return promise;
  if (cue?.kind === 'word' && cueWord(cue.word)) {
    return new RegExp(cue.word.trim().replace(/[.*+?^{}$()|[\]\\]/gu, '\\$&'), 'gu');
  }
  throw new Error('请填入想找的词句，最多四十字。');
}

function verify(point: Anchor, hash: string, visible: string) {
  if (!hash || point.hash !== hash || !cueWord(point.quote) ||
    !Number.isSafeInteger(point.start) || point.start < 0 || point.end !== point.start + point.quote.length ||
    visible.slice(point.start, point.end) !== point.quote) throw new Error(stale);
}

function snippet(text: string) {
  return text.replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/gu, '').replace(/[\0\r\n]+/gu, ' ');
}

function checkView({ ends, after }: Trail) {
  if (ends !== undefined && (ends !== true || after !== undefined)) throw new Error(stale);
}

const edge = 3;

// First/last is composable across chapters and the local unsaved prefix.
// Only a gap between hits sets "more" here. Unreadable chapters stay separate.
export function joinTrail(prior: EarlierText, local: EarlierText, ends?: true): EarlierText {
  if (!ends && prior.more) return prior;
  const hits = prior.hits.concat(local.hits);
  const clipped = hits.length > (ends ? 2 * edge : limit);
  return {
    hits: !clipped ? hits : ends ? hits.slice(0, edge).concat(hits.slice(-edge)) : hits.slice(0, limit),
    more: prior.more || local.more || clipped,
    skipped: prior.skipped + local.skipped
  };
}

// Keep raw editor offsets. Delay slicing snippets until we know which
// positions we need, even for a single character in a very long chapter.
function scan(re: RegExp, path: string, hash: string, visible: string, left: number, next: number, ends?: true, room = limit): EarlierText {
  const matches: RegExpMatchArray[] = [];
  let more = false;
  for (const match of visible.slice(next).matchAll(re)) {
    if (matches.length === (ends ? 2 * edge : room)) {
      more = true;
      if (!ends) break;
      matches.splice(edge, 1);
    }
    matches.push(match);
  }
  const hits = matches.map(match => {
    const start = next + match.index!, quote = match[0], end = start + quote.length;
    return {
      path, hash, start, end, quote,
      before: snippet(visible.slice(Math.max(left, start - 56), start)),
      after: snippet(visible.slice(end, end + 56))
    };
  });
  return { hits, more, skipped: 0 };
}

export function currentTrail(text: string, passage: Passage, trail: Trail): EarlierText {
  checkView(trail);
  const { filePath, start, hash, quote } = passage;
  if (!Number.isSafeInteger(start) || start < 0 || !quote ||
      text.slice(start, passage.end) !== quote || passage.end !== start + quote.length) throw new Error(stale);
  const visible = searchableProse(text.slice(0, start));
  const { from, after } = trail;
  let left = 0;
  if (from.path === filePath) {
    verify(from, hash, visible);
    left = from.end;
  }
  let next = left;
  if (after?.path === filePath) {
    verify(after, hash, visible);
    if (after.start < left) throw new Error(stale);
    next = after.end;
  }
  return scan(pattern(trail.cue), filePath, hash, visible, left, next, trail.ends);
}

export async function earlierTrail(
  trail: Trail,
  chapters: ProjectFile[],
  positions: Map<string, number>,
  at: number,
  read: (file: ProjectFile) => Promise<{ content: string; hash: string } | undefined>
): Promise<EarlierText> {
  checkView(trail);
  const { from, after, cue, ends } = trail;
  const first = positions.get(from?.path);
  const cursor = after === undefined ? first : positions.get(after?.path);
  if (first === undefined || cursor === undefined || first > cursor || cursor >= at) throw new Error(stale);
  const re = pattern(cue);
  let page: EarlierText = { hits: [], more: false, skipped: 0 };
  for (let i = first; i < at; i++) {
    // Recheck the origin on every page, even after leaving that chapter.
    if (i !== first && i < cursor) continue;
    const file = chapters[i];
    const source = file.unreadable ? undefined : await read(file);
    if (!source) {
      if (i === first || (after && i === cursor)) throw new Error(stale);
      page.skipped++;
      continue;
    }
    const visible = searchableProse(source.content);
    if (i === first) verify(from, source.hash, visible);
    if (i < cursor) continue;
    const left = i === first ? from.end : 0;
    let next = left;
    if (after && i === cursor) {
      verify(after, source.hash, visible);
      if (after.start < left) throw new Error(stale);
      next = after.end;
    }
    page = joinTrail(page, scan(re, file.path, source.hash, visible, left, next, ends, limit - page.hits.length), ends);
    if (page.more && !ends) break;
  }
  return page;
}
