import { readingEvidence } from '../../src/shared/story-range.js';
import { materialMatcher, quotedTerms } from './material-match.js';
import path from 'node:path';
import { chineseNumber } from '../../src/shared/natural-sort.js';
import { readingText } from '../../src/shared/manuscript.js';
import type { ContextItem, ContextRequest, StoryFact } from '../../src/shared/types.js';
import { hashText } from './utils.js';

export function chapterNumber(filePath?: string) {
  const match = filePath
    ?.normalize('NFKC')
    .match(/(?:^|\/)第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[章回]/u);
  return match && match[1] ? chineseNumber(match[1]) : undefined;
}

// A grouped reference is a search hint for earlier text only. In particular,
// do not extend taskReferencesFile/asksToReadAhead with this shorthand.
export function listedChapters(text: string) {
  const result = new Set<number>();
  const plain = readingText(text).normalize('NFKC').replace(/[“「『"][^“「『”」』"]*[”」』"]/gu, ' ');
  for (const clause of plain.split(/[，,。；;！!？?\r\n]/u)) {
    if (/不[要必用应能准许再想需看读查可]|(?<!分|特)别|避免|禁止|无须|无需|勿|跳过|排除|忽略|取消/u.test(clause)) continue;
    const list = /(?:对照|参照|参考|查阅|翻阅|核对|回看|回顾|查|读|翻|看)\s*第\s*([0-9零〇一二两三四五六七八九十百千万]+(?:\s*[、和及]\s*第?\s*[0-9零〇一二两三四五六七八九十百千万]+){1,2})\s*[章回]/u.exec(clause);
    if (!list) continue;
    for (const token of list[1].split(/[、和及]/u)) {
      const n = chineseNumber(token.replace(/[第\s]/gu, ''));
      if (n && Number.isSafeInteger(n)) result.add(n);
      if (result.size === 3) return result;
    }
  }
  return result;
}

export function taskReferencesFile(task: string, filePath: string) {
  const normalized = task.toLowerCase().replaceAll('\\', '/').normalize('NFKC');
  const source = filePath.toLowerCase().normalize('NFKC');
  if (normalized.includes(source) || normalized.includes(path.posix.basename(source))) return true;
  const chapter = chapterNumber(filePath);
  if (chapter === undefined) return false;
  for (const match of normalized.matchAll(
    /第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*(?:[章回]?\s*[—–\-~～至到]\s*第?\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*)?[章回]/gu
  )) {
    const first = chineseNumber(match[1]);
    const last = chineseNumber(match[2] ?? match[1]);
    if (
      first !== undefined &&
      last !== undefined &&
      chapter >= Math.min(first, last) &&
      chapter <= Math.max(first, last)
    )
      return true;
  }
  return false;
}

// Only distinguish explicit requests to consult a later chapter from an incidental chapter number.
// This is a material suggestion within the current work. It never grants write access.
export function asksToReadAhead(task: string, filePath: string) {
  const author = task.normalize('NFKC').replace(/[“「『"][^”」』"\n]*[”」』"]/gu, ' ');
  let requested = false;
  for (const clause of author.split(/[，,。；;！!？?\r\n]/u)) {
    if (!taskReferencesFile(clause, filePath)) continue;
    if (
      /不要|不必|不用|不应|不能|不准|不许|不再|不想|不需|不看|不读|不参考|不对照|别|避免|禁止|无须|无需|勿|跳过|排除|忽略|不带入|不纳入/u.test(
        clause
      )
    )
      return false;
    const request =
      /(?:对照|参照|参考|查阅|翻阅|阅读|看过|看看|先看|请看|先读|请读|连读|读完|读一遍|核对|比对|依据|根据|结合|^\s*[读看])(.+)/u.exec(
        clause
      );
    if (request && taskReferencesFile(request[1], filePath)) requested = true;
  }
  return requested;
}

export function meaningfulDocument(content: string) {
  return content.split(/\r?\n/u).some((line) => {
    const value = line.trim();
    return (
      value &&
      !/^(?:#{1,6}\s|>\s*(?:可以边写边补|AI 推断与建议)|(?:待定|待填写|待探索)(?:[：:]|$)|<!--)/u.test(value)
    );
  });
}

// Content limits and editor offsets use UTF-16. Never send half of an
// uncommon Chinese character or emoji at an excerpt boundary.
export function windowText(text: string, start: number, end?: number) {
  return text.slice(start, end).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/gu, '');
}

// Restrict the input to the model, while keeping the full document digest as the publication guard.
export function taskText(input: ContextRequest, budget: number) {
  const content = input.content ?? '';
  const selection = input.passage;
  if (selection) {
    const { filePath, start, end, quote, hash } = selection;
    if (
      filePath !== input.filePath ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end > content.length ||
      start >= end ||
      !quote.trim() ||
      windowText(content, start, end) !== quote ||
      hashText(content) !== hash ||
      content.slice(start, end) !== quote
    )
      throw new Error('选段与当前稿不一致，请重新选择。');
    return windowText(content, Math.max(0, start - 750), end + 750);
  }
  if (
    input.role === 'writer' &&
    (input.mode === 'continue' || input.mode === 'baseline') &&
    content.length > budget * 0.65
  ) {
    return windowText(content, -Math.floor(budget * 0.65));
  }
  return content;
}

function terms(value: string, limit: number) {
  const words = new Set<string>();
  for (const [token] of value.toLowerCase().matchAll(/[\p{Script=Han}]{2,}|[a-z\d_-]{2,}/gu)) {
    if (token.length <= 8) words.add(token);
    if (words.size >= limit) break;
    if (/^\p{Script=Han}/u.test(token)) {
      let last = '';
      for (const letter of token) {
        if (last) words.add(last + letter);
        if (words.size >= limit) return words;
        last = letter;
      }
    }
  }
  return words;
}

export function materialSignals(input: ContextRequest, notes: ContextItem[], buffer: string, goal?: string) {
  const author = notes
    .filter((note) => note.included)
    .reverse()
    .map((note) => note.content)
    .join('\n');
  const direction = [author, input.task].join('\n').toLowerCase();
  const scene = (input.passage?.quote ?? buffer.slice(-1300)).toLowerCase();
  // Reserve part of the term budget for each source. A single uninterrupted
  // Chinese paragraph can otherwise consume the entire retrieval budget.
  const primary = terms(input.task, 160);
  const supplements = terms(author, 160);
  const queryTerms = new Set([...primary, ...supplements]);
  if (input.passage) {
    for (const word of terms(scene, 260)) queryTerms.add(word);
  }
  const rest = [buffer.slice(-1300), input.passage ? '' : goal].join('\n');
  for (const word of terms(rest, 800 - queryTerms.size)) queryTerms.add(word);
  const names = quotedTerms(direction);
  const match = materialMatcher(queryTerms, direction, names);
  function factRank(fact: StoryFact) {
    const subject = (fact.subject ?? '').trim().toLowerCase();
    const people = [subject, fact.knownBy, fact.unknownTo]
      .flatMap((s) => s?.toLowerCase().split('、') ?? [])
      .filter(Boolean);
    const named = people.some((s) => direction.includes(s))
      ? 2
      : people.some((s) => scene.includes(s))
        ? 1
        : 0;
    const description = [subject, fact.statement, fact.when, fact.knownBy, fact.unknownTo]
      .filter(Boolean)
      .join('\n');
    const { score, mentions } = match(description);
    // Exact quoted terms survive the mention cap. Only inspect citations
    // when a requested phrase is still absent from the description.
    const phrases = names.filter(
      (name) =>
        mentions.some((term) => term.quoted && term.text === name) ||
        readingEvidence(fact).some((source) => source.quote.toLowerCase().includes(name))
    );
    return { fact, named, score, phrases };
  }
  return { match, factRank, firstOccurrence: /初次|第一次|首次|最初|最早|初见/u.test(direction) };
}

export function excerpt(
  content: string,
  match: ReturnType<typeof materialMatcher>,
  limit: number,
  focus?: string
) {
  if (content.length <= limit) return content;
  const lower = content.toLowerCase();
  if (focus && lower.length === content.length) {
    const center = lower.indexOf(focus);
    if (center >= 0 && limit >= focus.length) {
      const start = Math.max(
        0,
        Math.min(center - Math.floor((limit - focus.length) / 2), content.length - limit)
      );
      return windowText(content, start, start + limit);
    }
  }
  let best = 0;
  let center = 0;
  if (limit <= 0) return '';
  const stride = Math.max(1, Math.floor(limit / 3));
  for (let i = 0; i < lower.length; i += stride) {
    const score = match(lower.slice(i, i + stride + Math.min(12, stride))).score;
    if (score > best) {
      best = score;
      center = i;
    }
  }
  const start = Math.max(0, Math.min(center - stride, content.length - limit));
  return windowText(content, start, start + limit);
}
