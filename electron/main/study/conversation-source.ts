import { dirname } from 'node:path';
import { z } from 'zod';
import { ideaPacket, pinsForWriting, seriesFromIdeas } from '../../../src/shared/ideas.js';
import { parseBriefs, type ConversationSource, type StudyNotebook } from '../../../src/shared/writing-study.js';
import { requireEditableText } from '../../../src/shared/text-position.js';
import { IdeaStore } from '../ideas.js';
import { hashText } from '../utils.js';
import { briefDigest } from './copies.js';
import { proseOnly } from './manuscript.js';
import { nativeTurn } from './native-source.js';

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const code = z.string().regex(/^[a-zA-Z0-9_-]{1,28}$/);
const thread = z.string().uuid();
const requests = z.array(z.string().min(1).max(6000)).min(1).max(50);
const spec = z.object({
  code, thread, requests,
  chapters: z.array(z.object({ author: z.string().min(1).max(4000), turn: nativeTurn }).strict()).min(1).max(64),
}).strict();
const record = z.object({
  code, thread, requests, ordinal: z.number().int().min(1).max(64), discussionHash: sha,
  briefHash: sha, map: z.string().max(20_000), turn: nativeTurn, digest: sha,
}).strict();
const issue = '共创对话与本组原始讨论、交稿、模型或题意不一致。';
function checksum(data: Omit<ConversationSource, 'digest'>) {
  const { code, thread, requests, ordinal, discussionHash, briefHash, map, turn } = data;
  return hashText(JSON.stringify([code, thread, requests, ordinal, discussionHash, briefHash, map,
    turn.id, turn.model, turn.effort, turn.hash]));
}

export function checkConversation(book: StudyNotebook) {
  if (!book.items.some(row => row.conversation)) return;
  const first = book.items[0].conversation;
  if (!first?.map || book.frozen) throw Error(issue);
  const used = new Set([first.thread]);
  for (const [i,row] of book.items.entries()) {
    const parsed = record.safeParse(row.conversation);
    if (!parsed.success) throw Error(issue);
    const data = parsed.data;
    const { turn } = data;
    const source = row.attempts.find(a => a.state === 'completed' && a.method === 'E');
    if (!source || row.native || source.briefHash !== row.hash ||
        source.model !== turn.model || source.effort !== turn.effort ||
        !source.finalHash || !source.steps.some(s => s.reviewedHash === source.finalHash && s.task.state === 'completed') ||
        turn.model !== first.turn.model || turn.effort !== first.turn.effort || data.ordinal !== i + 1 ||
        data.thread !== first.thread || data.code !== first.code || row.brief.title !== data.code ||
        data.discussionHash !== first.discussionHash || JSON.stringify(data.requests) !== JSON.stringify(first.requests) ||
        data.briefHash !== row.hash || checksum(data) !== data.digest || (i > 0 && data.map) ||
        used.has(turn.id) || hashText(turn.text) !== turn.hash || !proseOnly(turn.text)) throw Error(issue);
    requireEditableText(turn.text);
    used.add(turn.id);
  }
}

/** Reconstruct both handovers from the actual local conversation, never from a
 * supplied summary. Importing a receipt cannot run either a writer or a reader. */
export async function attachConversation(base: string, book: StudyNotebook, bytes: string) {
  if (book.items.some(row => row.conversation || row.native || row.judgments?.length) || book.frozen)
    throw Error('已有对话或对读，不能更换材料。');
  let data;
  try {
    if (Buffer.byteLength(bytes) > 4 * 1024 * 1024) throw Error();
    data = spec.parse(JSON.parse(bytes));
  } catch { throw Error('请选入逐轮作者输入与各章原生回执。'); }
  const { code, thread, requests, chapters } = data;
  if (book.items.length !== chapters.length || book.items[0].brief.title !== code) throw Error(issue);
  const local = await new IdeaStore(dirname(base)).read(hashText(JSON.stringify(['study',code])));
  const { model, effort } = chapters[0].turn;
  if (local.working || !local.revision || local.pins.length || local.turns.length !== requests.length ||
      local.turns.some((t, i) => t.hidden || pinsForWriting(t) || !t.answer || t.author !== requests[i] ||
        t.receipt?.state !== 'completed' || t.receipt.model !== model || t.receipt.reasoningEffort !== effort))
    throw Error(issue);
  const raw = ideaPacket(local,'traces',true);
  const notes = ideaPacket(local,'map',true);
  if (raw.omitted || raw.shortened || notes.omitted || notes.shortened)
    throw Error('讨论有省略，不能当作完整原话与摘记的对照。');
  const tasks = chapters.map(c => c.author).join('\n---\n');
  const briefs = parseBriefs(seriesFromIdeas(code, tasks, raw));
  const annotated = parseBriefs(seriesFromIdeas(code, tasks, notes));
  if (briefs.length !== chapters.length || annotated.length !== chapters.length) throw Error(issue);
  const items = book.items.map((row, i) => {
    if (briefDigest(briefs[i]) !== row.hash) throw Error(issue);
    const entry = {
      code, thread, requests, ordinal: i + 1, discussionHash: local.revision, briefHash: row.hash,
      map: i ? '' : annotated[0].references, turn: chapters[i].turn,
    };
    return { ...row, conversation: { ...entry, digest: checksum(entry) } };
  });
  checkConversation({ ...book, items });
  book.items = items;
}
