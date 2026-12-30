import { z } from 'zod';
import {
  angles, approaches, freeTalkVersion, freePagesVersion, fromPagesVersion, freeAuthorVersion, fromAuthorVersion,
  freeReplyVersion, fromReplyVersion,
  pointLimit, pointVersion, freePointVersion, pointedWords,
  letterVersion, seriesLetterVersion, practiceVersion, latestDoubt, probeRequest, probeVersion, pathCheckRequest, pathCheckVersion,
  probePagesVersion, pathCheckPagesVersion,
  marks, ranges, otherQuotes, sourceOf, tryOneIdea, type Bookmark, type IdeaBook, type IdeaState, type IdeaTurn,
} from '../../src/shared/ideas.js';
import type { AgentTaskRecord } from '../../src/shared/types.js';
import { manuscriptPath, pageCount, pageRoom, resolvePages, type IdeaFileReader } from '../../src/shared/idea-pages.js';
import { earlierLimit, readLines } from '../../src/shared/idea-lines.js';
import { directionExcerpt, directionRoom } from '../../src/shared/direction-notes.js';
import type { NavigationProposal } from '../../src/shared/types.js';
import { answerFormat, crossReadPrompt, freeAnswer, ideaPrompt, ideaSchema, ideaVersion, probePrompt, readIdeaAnswer, writingPractice } from './agents/idea-partner.js';
import { independentTurn } from './agents/isolated-turn.js';
import { displayLetter, readerLetter, seriesLetter } from './agents/reader-letter.js';
import type { AgentAdapter } from './agents/adapter.js';
import { CodexAdapter } from './agents/codex.js';
import { readLimitedText } from './limited-text.js';
import { atomicWrite, checkedPath, hashText, now, uid } from './utils.js';

function keys<T extends string>(values: Record<T, unknown>) {
  return Object.keys(values) as [T, ...T[]];
}
const key = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().regex(/^(?:talk|pin)-[a-f0-9-]{36}$/);
const markId = z.string().regex(/^pin-[a-f0-9-]{36}$/);
const turnId = z.string().regex(/^talk-[a-f0-9-]{36}$/);
const point = z.object({turn:turnId,start:z.number().int().nonnegative().safe(),end:z.number().int().positive().safe()}).strict();
const author = z.string().trim().min(1).max(6000);
const page = z.object({ path: z.string().refine(manuscriptPath), hash: key }).strict();
const excerpts = z.array(page.extend({
  start: z.number().int().nonnegative().safe(), end: z.number().int().positive().safe(),
})).min(2).max(earlierLimit+1);
const routeIds = { proposalId:z.string().min(1).max(128), routeId:z.string().min(1).max(128) };
const direction = z.object({...routeIds, text:z.string().min(1).max(directionRoom)}).strict();
const pin = z.object({
  id: z.union([markId, z.literal('')]), turn: turnId,
  source: z.enum(['author','reply','clue']), quote: z.string().trim().min(1).max(2000),
  kind: z.enum(keys(marks)), scope: z.enum(keys(ranges)),
  person: z.string().trim().max(80), reason: z.string().trim().max(800), paused: z.boolean(),
  alsoPaused: z.array(turnId).min(1).optional(),
}).strict().refine(p => p.scope !== 'person' || !!p.person);
const assistant = {
  model: z.string().trim().max(200).regex(/^(?:[\w][\w.:/+-]*)?$/), effort: z.enum(['medium','high']),
};
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('probe'), turn: turnId, basis: z.literal('path').optional(), reread: z.literal(true).optional(), ...assistant }).strict(),
  z.object({ type: z.literal('crossread'), excerpts, author, ...assistant }).strict(),
  z.object({ type: z.literal('listen'), page, rest: z.array(page).min(1).max(pageCount-1).optional(), ...assistant }).strict(),
  z.object({
    type: z.literal('ask'), author, angle: z.enum(keys(approaches)),
    tryPin: markId.optional(),
    point: point.extend({revision:key}).refine(p=>p.end>p.start && p.end-p.start<=pointLimit).optional(),
    fromPages: z.union([z.literal(true),z.literal('author'),z.object({revision:key,reply:turnId}).strict()]).optional(),
    pages: z.array(page).min(1).max(pageCount).optional(),
    direction:direction.optional(),
    ...assistant,
  }).strict(),
  z.object({ type: z.literal('mark'), pin }).strict(),
  z.object({ type: z.literal('remove'), id }).strict(),
  z.object({ type: z.literal('mute'), turn: id, hidden: z.boolean() }).strict(),
  z.object({ type: z.literal('used'), ids: z.array(id).max(500) }).strict(),
]);
const turn = z.object({
  id: turnId, at: z.string(), author, angle: z.enum(keys(angles)),
  answer: answerFormat.extend({ practice: page.extend({
    quote: z.string().min(1).max(180), example: z.string().min(1).max(600),
  }).optional() }).optional(),
  aside: z.object({pinId: markId, turnId, hash:key}).strict().optional(),
  excerpts: excerpts.optional(),
  pages: z.array(page.extend({ characters: z.number().int().positive().max(pageRoom) })).min(1).max(pageCount).optional(),
  direction:z.object({...routeIds, title:z.string().max(160), hash:key}).strict().optional(),
  hidden: z.boolean().optional(), problem: z.string().optional(),
  receipt: z.object({
    recalledRound: z.number().int().positive().safe().optional(),
    point: point.extend({round:z.number().int().positive().safe()}).optional(),
    id: z.string(), state: z.enum(['running', 'failed', 'completed', 'interrupted', 'cancelled']),
    startedAt: z.string(), inputHash: key,
  }).passthrough().optional(),
}).strict();
const stored = z.object({
  owner: key, version: z.literal(1), turns: z.array(turn), pins: z.array(pin),
}).strict();
const limit = 24 * 1024 * 1024;
const tooLarge = '讨论记录过大，完整记录仍在本机，请先留存。';
const changed = '这段讨论已经变化，请重新打开再操作。';
const invalid = '本机讨论已损坏或不属于这本书，未覆盖原件。';
function verify(book: IdeaBook, mark: Bookmark) {
  const t = book.turns.find(t => t.id === mark.turn);
  if (!t || !t.answer || !sourceOf(t, mark)) throw Error('找不到原话，请从这次讨论重新选取。');
  if (mark.alsoPaused) {
    const matching = new Set(otherQuotes(book,mark).map(r=>r.turn));
    if (!mark.id || !mark.paused || !mark.alsoPaused.every(id=>matching.delete(id)))
      throw Error('原话或暂停范围有变化，请重新查看相同的原话。');
  }
}
function receiptOf(t: AgentTaskRecord): IdeaTurn['receipt'] {
  const { id, state, model, reasoningEffort, startedAt, endedAt, promptVersion, inputHash, calls, usage, promptCharacters } = t;
  return structuredClone({ id, state, model, reasoningEffort, startedAt, endedAt, promptVersion, inputHash, calls, usage, promptCharacters });
}

/** Disk keys come from the active work. Optional chapters are read by the host
 * at the approved revision. Only the references remain in this local record. */
export class IdeaStore {
  private active?: { owner: string; turn?: string; controller: AbortController };
  constructor(private base: string, private adapter: AgentAdapter = new CodexAdapter()) {}
  get busy() { return !!this.active; }

  private async raw(owner: string) {
    const file = await checkedPath(this.base, 'discussions/' + key.parse(owner) + '.json');
    const text = await readLimitedText(file, { limit, invalid, tooLarge, singleLink: true, optional: true });
    return { file, text };
  }
  async read(owner: string): Promise<IdeaState> {
    const { text } = await this.raw(owner);
    const working = this.active?.owner === owner ? this.active.turn : undefined;
    if (!text) return { revision: '', turns: [], pins: [], working };
    let data;
    try { data = stored.parse(JSON.parse(text)); } catch { throw Error(invalid); }
    if (data.owner !== owner) throw Error(invalid);
    const book: IdeaState = {
      revision: hashText(text), turns: data.turns, pins: data.pins, working,
    };
    if (new Set([...book.turns,...book.pins].map(row => row.id)).size !== book.turns.length + book.pins.length) throw Error(invalid);
    for (const p of book.pins) {
      if (!p.id) throw Error(invalid);
      verify(book, p);
    }
    for (const t of book.turns) {
      if (t.answer && t.receipt?.state !== 'completed') throw Error(invalid);
      if (!t.answer && !t.problem && t.id !== working) {
        t.problem = '上次讨论未完成，保留原话，没有自动重试。';
        if (t.receipt?.state === 'running') t.receipt.state = 'interrupted';
      }
    }
    return book;
  }
  private async save(owner: string, book: IdeaBook) {
    const text = JSON.stringify({ owner, version: 1, turns: book.turns, pins: book.pins }) + '\n';
    if (Buffer.byteLength(text) > limit) throw Error(tooLarge);
    const latest = async () => {
      const data = await this.raw(owner);
      if (book.revision !== (data.text ? hashText(data.text) : '')) throw Error(changed);
      return data.file;
    };
    await atomicWrite(await latest(), text, { exclusive: !book.revision, beforePublish: async () => { await latest(); } });
    book.revision = hashText(text);
  }
  stop(owner: string, turnId: string) {
    if (!turnId || this.active?.owner !== owner || this.active.turn !== turnId) throw Error('没有这轮正在进行的讨论。');
    this.active.controller.abort();
  }
  async change(owner: string, revision: string, input: unknown, read?: IdeaFileReader,
    plans?:()=>Promise<NavigationProposal[]>): Promise<IdeaState> {
    if (this.active) throw Error('还有一轮讨论没有结束。');
    const parsed = action.safeParse(input);
    if (!parsed.success) throw Error('请检查文字长度、引用和标记的适用范围。');
    const a = parsed.data;
    const controller = new AbortController();
    this.active = { owner, controller };
    try {
      const book = await this.read(owner);
      if (book.revision !== revision) throw Error(changed);
      switch (a.type) {
        case 'mark': {
          const p = a.pin;
          verify(book, p);
          const idx = book.pins.findIndex(x => x.id === p.id);
          if (p.id && idx < 0) throw Error(changed);
          if (idx < 0) book.pins.push({ ...p, id: uid('pin') });
          else book.pins[idx] = p;
          break;
        }
        case 'remove':
          if (!book.pins.some(p => p.id === a.id)) throw Error(changed);
          book.pins = book.pins.filter(p => p.id !== a.id);
          break;
        case 'mute': {
          const t = book.turns.find(t => t.id === a.turn);
          if (!t) throw Error(changed);
          t.hidden = a.hidden;
          break;
        }
        case 'used':
          if (!a.ids.every(id => book.pins.some(p => p.id === id && p.scope === 'once' && !p.paused))) throw Error(changed);
          for (const p of book.pins) if (p.scope === 'once' && a.ids.includes(p.id)) p.paused = true;
          break;
        case 'probe':
        case 'crossread':
        case 'listen':
        case 'ask': {
          const doubt = a.type === 'probe' ? latestDoubt(book) : undefined;
          if (a.type === 'probe' && (doubt?.turn !== a.turn || doubt.basis !== a.basis))
            throw Error('这条疑问或走法已经改变或停用，请回到讨论核对。');
          const fresh = a.type==='ask' && a.fromPages;
          const free = a.type==='ask' && a.angle==='free';
          const recalled = typeof fresh==='object' ? fresh : undefined;
          if (a.type==='ask' && a.point && (fresh || a.tryPin || a.angle==='learn' || a.direction))
            throw Error('这句只随普通讨论发出，请先取消单独推演、另选的走法、练笔或从正文重新想。');
          const pointed = a.type==='ask' && a.point ? pointedWords(book,a.point) : undefined;
          if (a.type==='ask' && free && a.tryPin)
            throw Error('单独推演标记时，请选用这条推演的聊法。');
          if (a.type==='ask' && fresh && (!a.pages?.length || a.tryPin || a.direction || a.angle==='learn'))
            throw Error('请选好正文，不带其他走法或试笔，才能从正文重新想。');
          const aside = a.type === 'ask' && a.tryPin ? tryOneIdea(book, a.tryPin) : undefined;
          if (aside && a.type === 'ask' && (a.direction || (a.pages && a.angle==='learn')))
            throw Error('单独推演时不能带其他走法。想对照正文练笔，请回到讨论。');
          // A follow-up may reuse only the exact set the latest turn read.
          // Neither new chapter paths nor replacement text come from the renderer.
          const reread = a.type === 'probe' && a.reread;
          const refs = a.type === 'listen' ? [a.page, ...(a.rest ?? [])] : a.type === 'ask' ? a.pages :
            reread ? book.turns.at(-1)?.pages : undefined;
          if (reread && !refs?.length) throw Error('上轮没有选读正文，请回到讨论选好章节。');
          const pages = await resolvePages(refs ?? [], read, a.type==='listen' ? 'listen' : 'talk');
          const lines = a.type === 'crossread' ? await readLines(a.excerpts,read) : undefined;
          const route = a.type === 'ask' ? a.direction : undefined;
          if (route) {
            const {proposalId,routeId,text}=route;
            const proposal=(await plans?.())?.find(p=>p.id===proposalId);
            if (!proposal || directionExcerpt(proposal,routeId)?.text!==text)
              throw Error('这条走法已经变化，请回到故事方向核对后再聊。');
          }
          const series = a.type === 'listen' && pages.length > 1;
          const letter = series ? seriesLetter(pages.map(p => p.text)) :
            a.type === 'listen' ? readerLetter(pages[0].text) : undefined;
          const practice = a.type === 'ask' && a.angle === 'learn' && !aside
            ? writingPractice(book, a.author, pages, route?.text) : undefined;
          const t: IdeaTurn = {
            id: uid('talk'), at: now(),
            author: series ? '只读选中的正文' : a.type === 'listen' ? '只读这一章' :
              a.type === 'probe' ? (doubt?.basis === 'path' ? pathCheckRequest : probeRequest) : a.author,
            angle: a.type === 'ask' ? (a.angle==='free' ? 'talk' : a.angle) : a.type === 'listen' ? 'learn' : 'doubt',
            ...(a.type === 'crossread' && {excerpts:a.excerpts}),
          };
          const prompt = doubt ? probePrompt(book, doubt.text, doubt.basis, pages) : lines ? crossReadPrompt(lines,t.author) :
            letter?.prompt ?? practice?.prompt ?? ideaPrompt(book, t.author, t.angle, {
              pages, direction:route?.text, aside:aside?.text, fromPages:fresh, free,
              pointed,
            });
          if (aside) t.aside = {pinId:aside.source.id, turnId:aside.source.turn, hash:hashText(aside.text)};
          if (route) {
            const {proposalId,routeId,text}=route;
            t.direction={proposalId,routeId,title:text.split('\n')[0].slice(0,160),hash:hashText(text)};
          }
          if (pages.length) t.pages = pages.map(({path,hash,text}) => ({path,hash,characters:text.length}));
          this.active.turn = t.id;
          book.turns.push(t);
          await this.save(owner, book);
          try {
            await independentTurn(
              {
                adapter: this.adapter, base: this.base, projectId: 'talk-' + owner,
                signal: controller.signal, role: letter || lines ? 'editor' : 'architect', model: a.model, effort: a.effort,
                stage: doubt ? '再想一步' : lines ? '原句对读' : series ? '连读来信' : letter ? '单章试读' : free ? approaches.free : angles[t.angle],
                version: pointed ? (free ? freePointVersion : pointVersion) :
                  recalled ? (free ? freeReplyVersion : fromReplyVersion) :
                  fresh==='author' ? (free ? freeAuthorVersion : fromAuthorVersion) :
                  free ? (fresh ? freePagesVersion : freeTalkVersion) :
                  doubt?.basis === 'path' ? (reread ? pathCheckPagesVersion : pathCheckVersion) :
                  doubt ? (reread ? probePagesVersion : probeVersion) :
                  lines ? 'story-excerpts-2' : series ? seriesLetterVersion : letter ? letterVersion : practice ? practiceVersion :
                  fresh ? fromPagesVersion : aside ? (pages.length ? 'story-alternative-pages-1' : 'story-alternative-2') :
                  route ? 'story-route-2' : pages.length ? 'story-talk-pages-4' : ideaVersion,
                schema: free ? undefined : letter?.schema ?? practice?.schema ?? ideaSchema, prompt,
              },
              raw => {
                t.answer = free ? freeAnswer(raw) : letter ? { reply: displayLetter(letter.parse(raw),series ? pages : undefined), clues: [] } :
                  practice ? practice.parse(raw) : readIdeaAnswer(raw);
              },
              async r => {
                t.receipt = receiptOf(r);
                if (pointed && t.receipt) t.receipt.point=pointed.position;
                if (recalled && t.receipt) t.receipt.recalledRound=book.turns.findIndex(turn=>turn.id===recalled.reply)+1;
                if (r.state === 'running') await this.save(owner, book);
              }
            );
          } catch (e) {
            if (t.receipt?.state !== 'completed') delete t.answer;
            t.problem = controller.signal.aborted ? '已停止，原话已保留。' : String((e as Error).message).slice(0, 450);
          }
        }
      }
      await this.save(owner, book);
      return book;
    } finally {
      this.active = undefined;
    }
  }
}
