import { choices, type ReadingChoice } from './reading-votes.js';
import {
  lenses,
  pairOf,
  sharedConversation,
  pairings,
  sampleLabels,
  type Pairing,
  type SampleText,
  type Answer,
} from './study-reading.js';
import { readingNotes } from './study-memory.js';
import { manuscriptBody } from './manuscript.js';
import type { StudyItem, StudyNotebook } from './writing-study.js';

export interface Paper {
  text: string;
  prior?: string;
  label: string;
  version: string;
}
export interface Spread {
  id: string;
  title: string;
  intent: string;
  notes: string;
  papers: [Paper, Paper];
}
export interface ReadingBook {
  id: string;
  title: string;
  spreads: Spread[];
  expected: number;
  ordered?: boolean;
}
export interface Mark {
  side: 'left' | 'right';
  start: number;
  end: number;
  quote: string;
}
export interface Preference {
  choice: ReadingChoice;
  reason: string;
  marks: Mark[];
  seen: boolean;
  dimensions: Partial<Answer['dimensions']>;
}
export interface FirstVote extends Preference {
  saved: string;
  leftVersion: string;
  rightVersion: string;
}
export interface ReaderSession {
  version: 1;
  book: string;
  reader: string;
  source: 'author' | 'reader' | 'test';
  order: Array<{ id: string; swap: boolean }>;
  votes: Record<string, FirstVote>;
  revealed?: string;
}
function priorText(book: StudyNotebook, sample: SampleText, clean: boolean) {
  return (
    sample.attempt?.priorChapters
      ?.map((pin) => {
        const row = book.items.find((r) => r.brief.number === pin.number);
        const attempt = row?.attempts.find(
          (t) =>
            t.id === pin.attempt &&
            t.method === pin.method &&
            t.finalHash === pin.hash &&
            t.state === 'completed'
        );
        const page = attempt?.steps.find((x) => x.hash === pin.hash && x.text);
        if (!page) throw Error('这篇的连载前文不完整。');
        return clean ? manuscriptBody(page.text!) : page.text;
      })
      .join('\n\n') ?? ''
  );
}

export function makeSpread(book: StudyNotebook, item: StudyItem, key: Pairing): Spread | undefined {
  const pair = pairOf(item, key);
  if (!pair) return;
  const { brief } = item;
  const dialogue = sharedConversation(item, key);
  const earlier = pair.map((s) => dialogue && !s.attempt
    ? book.items.slice(0, item.conversation!.ordinal - 1).map(r => manuscriptBody(r.conversation!.turn.text)).join('\n\n')
    : priorText(book, s, !!dialogue));
  const common = earlier[0] === earlier[1];
  const notes = [
    dialogue ?? brief.references,
    brief.preference,
    ...readingNotes(brief.memories, brief.history),
    ...brief.history,
    common && earlier[0],
    brief.manuscript && '原稿\n' + brief.manuscript,
    brief.selection && '只改选段\n' + brief.selection,
  ]
    .filter(Boolean)
    .join('\n\n');
  function page(i: 0 | 1): Paper {
    return {
      text: pair![i].text,
      label: sampleLabels[pairings[key][i]],
      version: pair![i].hash,
      prior: common ? undefined : earlier[i],
    };
  }
  return {
    id: [item.hash, ...pair.map((x) => x.hash)].join('.'),
    title: brief.title,
    intent: brief.intent,
    notes,
    papers: [page(0), page(1)],
  };
}
export function makeBook(notebook: StudyNotebook, key: Pairing): ReadingBook {
  const source = notebook.items.filter(
    (row) => !row.brief.series || row.brief.series.chapter > row.brief.series.common
  );
  return {
    id: notebook.id + '-' + key,
    title: '双稿盲读',
    expected: source.length,
    ordered: !!source[0]?.brief.series,
    spreads: source.flatMap((item) => makeSpread(notebook, item, key) ?? []),
  };
}

function random() {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 0x100000000;
}
export function newReader(
  book: ReadingBook,
  reader: string,
  source: ReaderSession['source'],
  roll = random
): ReaderSession {
  if (
    !book.spreads.length ||
    !reader.trim() ||
    reader.trim().length > 40 ||
    new Set(book.spreads.map((s) => s.id)).size !== book.spreads.length
  )
    throw Error('请检查读者代号和待阅读稿件。');
  // Randomise a serial once per reader. Changing sides between chapters
  // would silently splice two different story histories together.
  const side = book.ordered ? roll() < 0.5 : undefined;
  const order = book.spreads.map((s) => ({ id: s.id, swap: side ?? roll() < 0.5 }));
  if (!book.ordered)
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(roll() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
  return { version: 1, book: book.id, source, reader: reader.trim(), order, votes: {} };
}
/** An unfinished reading can grow as later pairs arrive. Never redraw a side,
 * discard an earlier vote or reopen a session whose sources have been shown. */
export function continueReading(book: ReadingBook, session: ReaderSession) {
  if (session.revealed || session.order.length === book.spreads.length) return session;
  const known = new Set(session.order.map((o) => o.id));
  const spreads = book.spreads.filter((s) => !known.has(s.id));
  const side = book.ordered ? session.order.at(-1)?.swap : undefined;
  const extra =
    side === undefined
      ? newReader({ ...book, spreads }, session.reader, session.source).order
      : spreads.map(({ id }) => ({ id, swap: side }));
  return { ...session, order: [...session.order, ...extra] };
}

export function facing(spread: Spread, swap: boolean): [Paper, Paper] {
  return swap ? [spread.papers[1], spread.papers[0]] : spread.papers;
}
export function submitVote(session: ReaderSession, spread: Spread, choice: Preference): ReaderSession {
  if (session.revealed || Object.hasOwn(session.votes, spread.id))
    throw Error('这次阅读已经记录，首次判断不能覆盖。');
  const order = session.order.find((x) => x.id === spread.id);
  if (!order || !choices.includes(choice.choice)) throw Error('请先选择一项阅读感受。');
  if (
    typeof choice.seen !== 'boolean' ||
    typeof choice.reason !== 'string' ||
    typeof choice.dimensions !== 'object' ||
    !choice.dimensions ||
    Array.isArray(choice.dimensions) ||
    Object.entries(choice.dimensions).some(
      ([key, value]) => !Object.hasOwn(lenses, key) || !['left', 'right', 'tie', 'unknown'].includes(value)
    ) ||
    !Array.isArray(choice.marks)
  )
    throw Error('这份判断缺少阅读状态，或分项记录无效。');
  const [left, right] = facing(spread, order.swap);
  if (
    choice.marks.some(
      (m) =>
        !['left', 'right'].includes(m.side) ||
        !m.quote.trim() ||
        !Number.isSafeInteger(m.start) ||
        !Number.isSafeInteger(m.end) ||
        m.start < 0 ||
        m.end - m.start !== m.quote.length ||
        (m.side === 'left' ? left : right).text.slice(m.start, m.end) !== m.quote
    )
  )
    throw Error('标记与本次阅读的原文不符，请重新选句。');
  return {
    ...session,
    votes: {
      ...session.votes,
      [spread.id]: {
        ...choice,
        leftVersion: left.version,
        rightVersion: right.version,
        saved: new Date().toISOString(),
      },
    },
  };
}
export function reveal(session: ReaderSession) {
  if (!session.order.length || session.order.some((row) => !session.votes[row.id]))
    throw Error('先把本轮选择全部保存，才能揭晓来源。');
  return { ...session, revealed: session.revealed ?? new Date().toISOString() };
}

// Local files may be opened in a restricted browser or multiple tabs. A failed
// write must never enable reveal, nor overwrite another tab's first judgment.
export function readerStore(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  book: ReadingBook,
  reader: string
) {
  const key = 'xuzhou.blind.v1.' + JSON.stringify([book.id, reader.trim()]);
  const failure = '本机记录已变化或保存失败。请用原来的浏览器重新打开。';
  const loaded = storage.getItem(key);
  let previous = loaded;
  const session: ReaderSession | undefined = loaded ? JSON.parse(loaded) : undefined;
  if (session) {
    const pages = new Map(book.spreads.map((s) => [s.id, s]));
    if (
      session.version !== 1 ||
      session.book !== book.id ||
      session.reader !== reader.trim() ||
      !['reader', 'author', 'test'].includes(session.source) ||
      !Array.isArray(session.order) ||
      !session.order.length ||
      new Set(session.order.map((x) => x.id)).size !== session.order.length ||
      !session.votes ||
      typeof session.votes !== 'object' ||
      Array.isArray(session.votes) ||
      Object.keys(session.votes).some((k) => !session.order.some((s) => s.id === k)) ||
      (session.revealed !== undefined &&
        (typeof session.revealed !== 'string' || !Number.isFinite(Date.parse(session.revealed))))
    )
      throw Error(failure);
    for (const row of session.order) {
      const spread = pages.get(row.id);
      if (!spread || typeof row.swap !== 'boolean') throw Error(failure);
      const vote = session.votes[row.id];
      const [left, right] = facing(spread, row.swap);
      if (Object.hasOwn(session.votes, row.id)) {
        if (
          !vote ||
          vote.leftVersion !== left.version ||
          vote.rightVersion !== right.version ||
          typeof vote.saved !== 'string' ||
          !Number.isFinite(Date.parse(vote.saved)) ||
          (session.revealed && Date.parse(session.revealed) < Date.parse(vote.saved))
        )
          throw Error(failure);
        submitVote({ ...session, revealed: undefined, votes: {} }, spread, vote);
      } else if (session.revealed) throw Error(failure);
    }
  }
  return {
    session,
    save(next: ReaderSession) {
      if (storage.getItem(key) !== previous) throw Error(failure);
      const bytes = JSON.stringify(next);
      storage.setItem(key, bytes);
      if (storage.getItem(key) !== bytes) throw Error(failure);
      previous = bytes;
    },
  };
}
