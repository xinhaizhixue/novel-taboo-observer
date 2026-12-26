import { z } from 'zod';
import type { StudyNotebook } from '../../../src/shared/writing-study.js';
import { requireEditableText } from '../../../src/shared/text-position.js';
import { hashText } from '../utils.js';
import { proseOnly } from './manuscript.js';

const id = z.string().uuid();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const nativeTurn = z
  .object({
    id,
    model: z.string().regex(/^[\w.][\w.-]{0,79}$/),
    effort: z.enum(['medium', 'high']),
    text: z.string().min(1).max(60000),
    hash: digest,
  })
  .strict();
export const nativeSchema = z
  .object({
    number: z.string().min(1).max(32),
    thread: id,
    briefHash: digest,
    lookup: z.object({ turn: nativeTurn, history: z.array(digest).min(1) }).strict().optional(),
    turns: z.tuple([nativeTurn, nativeTurn]),
  })
  .strict();

/** Consistency checks only. This is local evidence, not an attestation by a model provider. */
export function checkSources(book: StudyNotebook) {
  const known = new Set<string>();
  for (const { brief, hash, native } of book.items) {
    if (!native) continue;
    const [a, b] = native.turns;
    const lookup = native.lookup;
    if (
      brief.series || book.items.some(item => item.conversation) ||
      brief.mode !== 'continue' ||
      native.briefHash !== hash ||
      native.number !== brief.number ||
      a.model !== b.model ||
      a.effort !== b.effort
    )
      throw Error('原生答复与本组材料、题号或运行条件不符。');
    if (lookup) {
      const { history, turn } = lookup;
      requireEditableText(turn.text);
      if (!turn.text.trim() || turn.hash !== hashText(turn.text) ||
          turn.model !== a.model || turn.effort !== a.effort ||
          history.length !== brief.history.length ||
          history.some((h, n) => h !== hashText(brief.history[n])))
        throw Error('前文次序、查阅记录或模型条件与本轮不一致。');
    }
    for (const key of [native.thread, a.id, b.id, ...(lookup ? [lookup.turn.id] : [])]) {
      if (known.has(key)) throw Error('对话或交稿轮次重复。');
      known.add(key);
    }
    for (const t of native.turns) {
      requireEditableText(t.text);
      if (hashText(t.text) !== t.hash || !proseOnly(t.text)) throw Error('对话答复与原始记录不一致。');
    }
  }
}
export function attachSources(book: StudyNotebook, records: string) {
  let batch;
  try {
    if (typeof records !== 'string' || Buffer.byteLength(records) > 4 * 1024 * 1024) throw Error();
    batch = z.array(nativeSchema).min(1).max(24).parse(JSON.parse(records));
  } catch {
    throw Error('请选入包含两轮答复、版本和题意摘要的本机对话记录。');
  }
  const items = book.items.map((row) => ({ ...row }));
  for (const native of batch) {
    const row = items.find((x) => x.brief.number === native.number);
    if (!row || row.native) throw Error('本组没有对应题号，或此题已经选入。不能替换已有记录。');
    row.native = native;
  }
  checkSources({ ...book, items });
  book.items = items;
}
