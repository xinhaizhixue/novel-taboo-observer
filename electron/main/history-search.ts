import { readingText } from '../../src/shared/manuscript.js';
import { quotedTerms } from './material-match.js';

export interface HistoryPage {
  source: string;
  hash: string;
  order: number;
  content: string;
}
export interface PassageHit extends HistoryPage {
  span: { start: number; end: number; at: number; term: string };
}
interface Term {
  text: string;
  importance: number;
  fromScene: boolean;
  pinned: boolean;
  frequency: number;
}
interface Mention {
  term: Term;
  at: number;
  last: number;
}
export interface HistoryQuery {
  task: string;
  scene?: string;
  /** When starting a chapter, its lead-in is already supplied separately. */
  leadSource?: string;
  terms?: string[];
  order?: 'first' | 'last' | 'both';
  characters?: number;
  limit?: number;
}

// A page is already authorised by the caller. There are no paths to open,
// embeddings to persist, or model-written summaries to treat as evidence.
const lower = (s: string) => s.replace(/[A-Z]+/g, (t) => t.toLowerCase());
const prefix = (s: string, index: number) => s.charCodeAt(index) * 65536 + s.charCodeAt(index + 1);
function vocabulary({ task, scene = '', terms = [] }: HistoryQuery) {
  const words = new Map<string, Term>();
  const add = (s: string, importance: number, pinned = false, fromScene = false) => {
    const text = lower(s.trim());
    if (text.length < 2 || text.length > 48 || !/[\p{L}\p{N}]/u.test(text) || /[\r\n\0]/u.test(text)) return;
    const prior = words.get(text);
    if (prior && prior.importance >= importance) return;
    words.set(text, { text, importance, pinned, fromScene, frequency: 0 });
  };
  for (const exact of [...terms.slice(0, 8), ...quotedTerms(task)]) add(exact, 16, true);
  const scan = (value: string, weight: number, cap: number, fromScene = false) => {
    for (const [chunk] of value.matchAll(/[\p{Script=Han}]{2,}|[A-Za-z][A-Za-z0-9_-]{2,}/gu)) {
      if (words.size >= cap) break;
      if (/^[a-z]/i.test(chunk)) {
        add(chunk, weight * 2, false, fromScene);
        continue;
      }
      const chars = Array.from(chunk);
      for (let i = 0; i + 1 < chars.length && words.size < cap; i++) {
        for (const n of [3, 2])
          if (i + n <= chars.length) add(chars.slice(i, i + n).join(''), weight * (n - 1), false, fromScene);
      }
    }
  };
  scan(task.slice(0, 2000), 3, 260);
  scan(readingText(scene).slice(-180), 1, 460, true);
  const buckets = new Map<number, Term[]>();
  for (const term of words.values()) {
    const key = prefix(term.text, 0);
    const group = buckets.get(key);
    if (group) group.push(term);
    else buckets.set(key, [term]);
  }
  return buckets;
}

function occurrences(text: string, buckets: Map<number, Term[]>) {
  const found = new Map<Term, Mention>();
  for (let i = 0; i + 1 < text.length; i++) {
    const group = buckets.get(prefix(text, i));
    if (!group) continue;
    for (const term of group) {
      if (!text.startsWith(term.text, i)) continue;
      const old = found.get(term);
      if (old) old.last = i;
      else {
        term.frequency++;
        found.set(term, { term, at: i, last: i });
      }
    }
  }
  return Array.from(found.values());
}

// Prefer whole neighbouring paragraphs or sentences. If a sentence exceeds
// the window, keep the matched text intact and preserve UTF-16 boundaries.
export function surrounding(page: HistoryPage, at: number, length: number, max: number): PassageHit {
  const text = readingText(page.content);
  if (
    !Number.isSafeInteger(at) ||
    at < 0 ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    at + length > text.length ||
    !Number.isSafeInteger(max) ||
    max < length ||
    !text.slice(at, at + length).trim()
  )
    throw Error('找不到有效的前文位置。');
  let start = Math.max(0, Math.min(at - Math.floor((max - length) * 0.52), text.length - max));
  let end = Math.min(text.length, start + max);
  if (start > 0) {
    const left = text.slice(start, Math.min(start + 140, at));
    const boundary = left.indexOf('\n');
    const offset = boundary < 0 ? left.search(/[。！？](?![”’])/u) : boundary;
    if (offset >= 0) start += offset + 1;
    if (/[\uDC00-\uDFFF]/u.test(text[start])) start++;
  }
  if (end < text.length) {
    const from = Math.max(at + length, end - 140);
    const right = text.slice(from, end);
    const boundary = right.lastIndexOf('\n');
    const last =
      boundary < 0 ? Math.max(...['。', '！', '？', '”'].map((t) => right.lastIndexOf(t))) : boundary;
    if (last >= 0) end = from + last + 1;
    if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
  }
  return {
    ...page,
    content: text.slice(start, end),
    span: { start, end, at, term: text.slice(at, at + length) },
  };
}

// A literal lookup has different constraints from the automatic chapter list.
// Give distinct, infrequent clues a turn before taking both ends of a name.
// The same chapter can contribute two distant passages, never the same text twice.
function requestedPassages(
  rows: { page: HistoryPage; mentions: Mention[] }[],
  order: HistoryQuery['order'],
  room: number,
  limit: number
) {
  type Position = { page: HistoryPage; at: number; length: number };
  const byTerm = new Map<Term, { first: Position; last: Position }>();
  for (const { page, mentions } of rows) {
    for (const { term, at, last } of mentions) {
      const length = term.text.length;
      const edge = byTerm.get(term);
      if (!edge) byTerm.set(term, { first: { page, at, length }, last: { page, at: last, length } });
      else {
        if (page.order < edge.first.page.order) edge.first = { page, at, length };
        if (page.order > edge.last.page.order) edge.last = { page, at: last, length };
      }
    }
  }
  const edges = [...byTerm].sort(([a], [b]) => a.frequency - b.frequency).map(([, edge]) => edge);
  const wanted = edges.map((edge) => (order === 'first' || order === 'both' ? edge.first : edge.last));
  if (order === 'both') wanted.push(...edges.map((edge) => edge.last));
  const selected: PassageHit[] = [];
  const size = Math.min(1200, Math.floor(room / Math.min(limit, wanted.length || 1)));
  if (size < 100) return [];
  for (const { page, at, length } of wanted) {
    if (selected.length >= limit) break;
    const inside = selected.some(
      (hit) => hit.source === page.source && hit.span.start <= at && at + length <= hit.span.end
    );
    if (inside) continue;
    selected.push(surrounding(page, at, length, size));
  }
  const passages: PassageHit[] = [];
  for (const hit of selected.sort((a, b) => a.order - b.order || a.span.start - b.span.start)) {
    const prior = passages.at(-1);
    if (prior?.source === hit.source && hit.span.start <= prior.span.end) {
      if (hit.span.end > prior.span.end) {
        prior.content += hit.content.slice(prior.span.end - hit.span.start);
        prior.span.end = hit.span.end;
      }
    } else passages.push(hit);
  }
  return passages;
}

/** Co-occurrence in a scene matters more than scattering the same words
 * through a chapter. Frequency is calculated within this request's scope. */
export function recallHistory(pages: readonly HistoryPage[], query: HistoryQuery): PassageHit[] {
  const limit = Math.min(6, Math.max(0, Math.floor(query.limit ?? 3)));
  const room = Math.min(6000, Math.max(0, Math.floor(query.characters ?? 2700)));
  if (!pages.length || !limit || room < 180) return [];
  const buckets = vocabulary(query);
  if (!buckets.size) return [];
  const rows = pages.map((page) => ({
    page,
    mentions: occurrences(lower(readingText(page.content)), buckets),
  }));
  if (query.terms?.length && !query.task && !query.scene)
    return requestedPassages(rows, query.order, room, limit);
  const maxFrequency = Math.max(2, Math.ceil(Math.sqrt(pages.length)));
  const lead = query.leadSource ? lower(readingText(query.scene ?? '').slice(-180)) : '';
  // A single phrase can yield several overlapping bigrams and trigrams.
  // Require two distinct clues for a jump from the previous chapter.
  function distinct(page: HistoryPage, a: Term, i: number, b: Mention) {
    const x = lead.indexOf(a.text);
    const y = lead.indexOf(b.term.text);
    if (x < 0 || y < 0 || !(x + a.text.length < y || y + b.term.text.length < x)) return false;
    return [b.at, b.last].some((j) => {
      if (Math.abs(i - j) >= 230 || !(i + a.text.length < j || j + b.term.text.length < i)) return false;
      // Finding two pieces of the very same run is still just one match.
      const run = page.content.slice(Math.min(i, j), Math.max(i + a.text.length, j + b.term.text.length));
      return !lead.includes(lower(run));
    });
  }
  const weight = (t: Term) => t.importance * (t.pinned ? 8 : 1 / Math.sqrt(t.frequency));
  const ranked = rows.flatMap(({ page, mentions }) => {
    const rare = mentions
      .filter(({ term }) => term.pinned || term.frequency <= maxFrequency)
      .sort((a, b) => weight(b.term) - weight(a.term))
      .slice(0, 18);
    return rare
      .map(({ term, at, last }) => {
        const position = query.order === 'first' ? at : last;
        const indirect = !!lead && term.fromScene;
        const nearby = rare.filter(
          (o) =>
            o.term !== term &&
            !term.text.includes(o.term.text) &&
            !o.term.text.includes(term.text) &&
            (indirect
              ? distinct(page, term, position, o)
              : Math.min(Math.abs(o.at - position), Math.abs(o.last - position)) < 230)
        );
        const score =
          weight(term) +
          Math.min(
            6,
            nearby.reduce((s, o) => s + weight(o.term) * 0.35, 0)
          );
        return {
          page,
          term,
          at,
          last,
          score,
          indirect,
          eligible: !term.fromScene || (nearby.length > 0 && page.source !== query.leadSource),
        };
      })
      .filter((row) => row.eligible);
  });
  ranked.sort(
    (a, b) =>
      Number(a.indirect) - Number(b.indirect) ||
      b.score - a.score ||
      (query.order === 'first' ? 1 : -1) * (a.page.order - b.page.order)
  );
  const selected: PassageHit[] = [];
  const seen = new Set<string>();
  const sources = new Set<string>();
  const size = Math.min(
    1200,
    Math.floor(room / Math.min(limit, new Set(ranked.map((r) => r.page.source)).size || 1))
  );
  if (size < 100) return [];
  let usedLead = false;
  const add = (row: (typeof ranked)[number], first: boolean) => {
    if (selected.length >= limit || sources.has(row.page.source) || (row.indirect && usedLead)) return;
    if (row.indirect) usedLead = true;
    selected.push(surrounding(row.page, first ? row.at : row.last, row.term.text.length, size));
    sources.add(row.page.source);
    seen.add(row.term.text);
  };
  for (const row of ranked) {
    if (selected.length >= limit) break;
    if (
      sources.has(row.page.source) ||
      Array.from(seen).some((t) => t.includes(row.term.text) || row.term.text.includes(t))
    )
      continue;
    const ordered = ranked.filter((r) => r.term === row.term).sort((a, b) => a.page.order - b.page.order);
    if (query.order === 'both') add(ordered[0], true);
    if (query.order === 'first') add(ordered[0], true);
    else add(query.order ? ordered[ordered.length - 1] : row, false);
  }
  return selected.sort((a, b) => a.order - b.order);
}
