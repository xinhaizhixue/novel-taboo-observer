import { discussionWindow } from './discussion-window.js';
import type { DirectionExcerpt } from './direction-notes.js';
import type { AgentTaskRecord, ViewScope } from './types.js';
import type { IdeaReference } from './idea-pages.js';
import type { LineRef } from './idea-lines.js';

export const angles = {
  talk: '一起想想',
  people: '从人物想',
  middle: '试试中段',
  doubt: '找找破绽',
  sample: '给我看几种写法',
  learn: '我来写，你帮我看',
};
export const threads = {
  spark: '最初的兴味',
  path: '可能的走法',
  person: '谁还另有所图',
  gap: '还没想通',
  scene: '眼前与往后',
  limit: '你提过的分寸',
};
export const marks = {
  keep: '已定',
  love: '喜欢，未定',
  avoid: '这条不走',
  later: '留个可能',
  unsure: '还没想通',
};
export const ranges = {
  book: '这本书',
  person: '这个人物',
  once: '这一次写作',
  taste: '长期偏好，仅本书使用',
};
export type IdeaScope = ViewScope | { study: string };
export type IdeaAngle = keyof typeof angles;
// A free reply is stored as an ordinary conversation with its own receipt.
// Older installations can still open the same book and read its raw words.
export const approaches = {...angles, free:'放开想'};
export type Approach = keyof typeof approaches;
export const freeTalkVersion = 'story-free-talk-1';
export const freePagesVersion = 'story-free-pages-1';
export const freeAuthorVersion = 'story-free-author-1';
export const fromAuthorVersion = 'story-from-author-1';
export const freeReplyVersion = 'story-free-reply-1';
export const fromReplyVersion = 'story-from-reply-1';
export type PriorReply = { revision:string; reply:string };
export type ReplyPoint = { revision:string; turn:string; start:number; end:number };
export type SentPoint = Omit<ReplyPoint,'revision'> & {round:number};
export const pointLimit = 800;
export const pointVersion = 'story-point-1';
export const freePointVersion = 'story-free-point-1';
export type FreshDiscussion = true | 'author' | PriorReply;
export function isFreeTalk(t: IdeaTurn) {
  const version=t.receipt?.promptVersion;
  return version===freeTalkVersion || version===freePagesVersion || version===freeAuthorVersion || version===freeReplyVersion || version===freePointVersion;
}
export type Trace = { kind: keyof typeof threads; text: string };
export interface IdeaReply {
  reply: string;
  clues: Trace[];
  /** An exercise grounded in exactly one selected page. No authority to edit it. */
  practice?: IdeaReference & { quote: string; example: string };
}
export interface IdeaTurn {
  id: string;
  aside?: { pinId: string; turnId: string; hash: string };
  direction?: Omit<DirectionExcerpt,'text'> & { title:string; hash:string };
  pages?: Array<IdeaReference & { characters: number }>;
  excerpts?: LineRef[];
  at: string;
  author: string;
  angle: IdeaAngle;
  answer?: IdeaReply;
  hidden?: boolean;
  problem?: string;
  receipt?: Pick<AgentTaskRecord, 'id' | 'state' | 'model' | 'reasoningEffort' | 'startedAt' | 'endedAt' |
    'promptVersion' | 'inputHash' | 'calls' | 'usage' | 'promptCharacters'> & { recalledRound?:number; point?:SentPoint };
}
export interface Bookmark {
  id: string;
  turn: string;
  source: 'author' | 'reply' | 'clue';
  quote: string;
  reason: string;
  kind: keyof typeof marks;
  scope: keyof typeof ranges;
  person: string;
  paused: boolean;
  /** Deliberately selected existing turns only. No rule for future remarks. */
  alsoPaused?: string[];
}
export interface IdeaBook {
  revision: string;
  turns: IdeaTurn[];
  pins: Bookmark[];
}
export type IdeaMode = 'traces' | 'map' | 'chosen';
export const ways = { traces: '带上讨论原话', map: '带上我的话和搭档摘记', chosen: '只带我的标记' };
export interface IdeaState extends IdeaBook {
  working?: string;
}
export type IdeaAction =
  | { type: 'probe'; turn: string; basis?: 'path'; reread?: true; model: string; effort: 'medium' | 'high' }
  | { type: 'listen'; page: IdeaReference; rest?: IdeaReference[]; model: string; effort: 'medium' | 'high' }
  | { type: 'crossread'; excerpts: LineRef[]; author: string; model: string; effort: 'medium' | 'high' }
  | { type: 'ask'; author: string; angle: Approach; model: string; effort: 'medium' | 'high'; pages?: IdeaReference[]; direction?:DirectionExcerpt; tryPin?: string; fromPages?:FreshDiscussion; point?:ReplyPoint }
  | { type: 'mark'; pin: Bookmark }
  | { type: 'remove'; id: string }
  | { type: 'mute'; turn: string; hidden: boolean }
  | { type: 'used'; ids: string[] };
export interface IdeasApi {
  read(scope: IdeaScope): Promise<IdeaState>;
  change(scope: IdeaScope, revision: string, input: IdeaAction): Promise<IdeaState>;
  stop(scope: IdeaScope, turn: string): Promise<void>;
}

export const letterVersion = 'reader-letter-1';
export const seriesLetterVersion = 'series-letter-1';
export const practiceVersion = 'story-practice-1';
export const probeVersion = 'story-probe-1';
export const pathCheckVersion = 'story-path-check-1';
export const probePagesVersion = 'story-probe-pages-1';
export const pathCheckPagesVersion = 'story-path-check-pages-1';
export const pathCheckRequest = '不替我预定结果，让故事里的人试试这条路。';
export const probeRequest = '刚才这处疑问，顺着人物自己的打算再想一步。';
export function isPathCheck(t: IdeaTurn) {
  const version = t.receipt?.promptVersion;
  return version === pathCheckVersion || version === pathCheckPagesVersion;
}
export function isProbe(t: IdeaTurn) {
  const version = t.receipt?.promptVersion;
  return isPathCheck(t) || version === probeVersion || version === probePagesVersion;
}
export function isSeriesLetter(t: IdeaTurn) {
  return t.receipt?.promptVersion === seriesLetterVersion;
}
export function isLetter(t: IdeaTurn) {
  return t.receipt?.promptVersion === letterVersion || isSeriesLetter(t);
}

// The old 'learn' angle was also used for reader letters. Only a new,
// explicitly labelled exercise has the separate hand-off described below.
export function isPractice(t: IdeaTurn) {
  return t.receipt?.promptVersion === practiceVersion;
}

export function pinsForWriting(t: IdeaTurn) {
  return isLetter(t) || isPractice(t) || isProbe(t) || separateReading(t);
}

/** Do not dig up gaps from an older proposal, or put a paused quote back
 * into an exchange by attaching it as part of a longer question. */
export function latestDoubt(book: IdeaBook) {
  const t = book.turns.at(-1);
  if (!t?.answer || t.hidden || t.problem || pinsForWriting(t)) return;
  const visible = visibleParts(book,t.id,false);
  const clue = t.answer.clues.find(c => c.kind === 'gap' && visible(c.text).length === 1);
  if (clue) return { turn: t.id, text: clue.text, basis: undefined };
  // A paused question must not silently change into an invitation to
  // examine a different clue. Only offer a path if there was no question.
  if (t.answer.clues.some(c => c.kind === 'gap')) return;
  const path = t.answer.clues.find(c => c.kind === 'path' && visible(c.text).length === 1);
  if (path) return { turn: t.id, text: path.text, basis: 'path' as const };
}

export function separateReading(t: IdeaTurn) {
  return !!(t.aside || t.excerpts || t.receipt?.promptVersion?.startsWith('story-excerpts-'));
}

/** Attribution is tied to an exact excerpt in an immutable turn, never to a
 * model's interpretation of an earlier decision. */
export function sourceOf(turn: IdeaTurn, pin: Pick<Bookmark, 'source' | 'quote'>) {
  if (!pin.quote.trim()) return;
  const lines = pin.source === 'author' ? [turn.author] : pin.source === 'reply'
    ? [turn.answer?.reply] : turn.answer?.clues.map(c => c.text);
  return lines?.find(line => line?.includes(pin.quote));
}

// Reactions can repeat a sentence verbatim. Keep their own provenance so
// the author can withhold those words without losing the rest of the turn.
export function otherQuotes(book: IdeaBook, pin: Bookmark) {
  return book.turns.flatMap((t,index)=>{
    if (!t.answer || t.id===pin.turn || !pin.quote) return [];
    const labels = [
      !isLetter(t) && t.author.includes(pin.quote) && '我的话',
      t.answer.reply.includes(pin.quote) && '搭档的回答',
      t.answer.clues.some(c=>c.text.includes(pin.quote)) && '摘记',
    ].filter(Boolean).join('、');
    return labels ? [{turn:t.id,round:index+1,labels,hidden:t.hidden}] : [];
  });
}
function withheld(book: IdeaBook, turn: string, writing: boolean, extra?: ReadonlySet<string>) {
  const excluded = new Set(book.pins.filter(p=>p.quote && (
    (p.turn===turn && (p.paused || (p.scope==='once' && !writing))) ||
    (p.paused && p.alsoPaused?.includes(turn))
  )).map(p=>p.quote));
  extra?.forEach(quote=>{ if (quote) excluded.add(quote); });
  // Find matches in the original. Removing a shorter match first could
  // otherwise leave the remainder of an overlapping passage in the packet.
  return (text: string) => {
    const spans: Array<[number,number]> = [];
    for (const quote of excluded)
      for (let i=text.indexOf(quote); i>=0; i=text.indexOf(quote,i+1))
        spans.push([i,i+quote.length]);
    return spans;
  };
}

export function visibleParts(book: IdeaBook, turn: string, writing: boolean, extra?: ReadonlySet<string>) {
  const blocked = withheld(book,turn,writing,extra);
  return (text:string) => {
    const spans = blocked(text);
    const parts: string[] = [];
    let cursor = 0;
    for (const [start,end] of spans.sort((a,b)=>a[0]-b[0])) {
      if (start>=cursor) parts.push(text.slice(cursor,start));
      cursor = Math.max(cursor,end);
    }
    parts.push(text.slice(cursor));
    return parts;
  };
}

/** Resolve only against the unchanged reply. Never turn a position in
 * one answer into a quote from another, even if the words are identical. */
export function pointedWords(book: IdeaBook, which: ReplyPoint | SentPoint, omit?: ReadonlySet<string>) {
  const {turn,start,end} = which;
  const round = book.turns.findIndex(t=>t.id===turn)+1;
  const t = book.turns[round-1];
  if (!t?.answer || t.hidden || t.problem || pinsForWriting(t) ||
      ('revision' in which ? which.revision!==book.revision : which.round!==round))
    throw Error('这句所在的讨论有变化或不能带出，请重新选择。');
  const raw = t.answer.reply;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end<=start ||
      end>raw.length || end-start>pointLimit)
    throw Error('请从回答里选一小段原话，最多 '+pointLimit+' 字符。');
  const quote = raw.slice(start,end);
  if (!quote.trim() || /[\ud800-\udfff]/u.test(quote) ||
      withheld(book,turn,false,omit)(raw).some(([a,b])=>a<end && b>start))
    throw Error(omit ? '请避开暂停、单次标记或这回略去的原话，重新选一段。' : '请避开暂停或只给写手的原话，重新选一段。');
  return { quote, position:{turn,start,end,round} };
}

export function availablePins(book: IdeaBook, writing: boolean) {
  const ids = new Set(book.turns.filter(t => !t.hidden).map(t => t.id));
  return book.pins.filter(p => ids.has(p.turn) && !p.paused && (writing || p.scope !== 'once'));
}

function pinLabel(p: Bookmark) {
  const where = p.scope === 'person' ? '只对' + p.person : ranges[p.scope];
  return '〔' + marks[p.kind] + ' · ' + where + '〕';
}

function pinText(p: Bookmark) {
  return pinLabel(p) + p.quote + (p.reason ? '\n作者的分寸或理由　' + p.reason : '');
}

/** A single, deliberate what-if. Keep other proposals out in both directions. */
export function tryOneIdea(book: IdeaBook, id: string) {
  const pins = availablePins(book, false);
  const source = pins.find(p => p.id === id);
  if (!source || source.kind === 'avoid') throw Error('这条标记已删除、停用或不适合单独推演，请重新选择。');
  const limits = pins.filter(p => p.id !== id && (p.kind === 'keep' || p.kind === 'avoid'));
  const text = [
    '这次想试的原话\n' + pinText(source),
    limits.length ? '作者已定和明确不走的路\n' + limits.map(pinText).join('\n\n') : '',
  ].filter(Boolean).join('\n\n');
  if (text.length > 16400) throw Error('已定与排除的原话太多，请先核对标记。');
  return { source, text };
}

export interface IdeaPacket {
  text: string;
  omitted: number;
  shortened: number;
  oneTime: string[];
  recalledRound?:number;
}
export const fromPagesVersion = 'story-from-pages-1';

function discussionBoundaries(book:IdeaBook) {
  const pins=book.pins.filter(p=>p.kind==='keep'||p.kind==='avoid');
  return ideaPacket({...book,pins},'chosen',false);
}

const authorLead='以前讨论中作者说的话，按先后摘录。没附搭档的回复。有的话可能是在接一句没带来的话，别猜指谁。旧问题和一时的喜欢都不代表已经定下。';
function authorRemarks(book:IdeaBook, question:string, boundaries:IdeaPacket) {
  // Only ordinary exchanges have an author's side here. A reader, probe or
  // exercise can speak in the first person too. Mask from the original book,
  // including the marks deliberately omitted from the above boundaries.
  const rows = book.turns.flatMap((turn,i)=>{
    if (!turn.answer || turn.hidden || turn.problem || turn.direction || pinsForWriting(turn)) return [];
    const pieces=visibleParts(book,turn.id,false)(turn.author);
    if (!pieces.some(part=>part.trim())) return [];
    return [{turn,round:i+1,pieces,author:'第'+(i+1)+'轮　'+pieces.join('〔原句停用〕'),note:''}];
  });
  const room=Math.max(0,16400 - boundaries.text.length - authorLead.length - 3);
  const window=discussionWindow(rows,room,question);
  return {...window,rows};
}

// Work only with physically adjacent turns in the already selected author window.
// Searching and sending use the same masked original, never cached reply text.
function replies(book:IdeaBook, remarks:ReturnType<typeof authorRemarks>, match:(pieces:string[],id:string)=>boolean) {
  const {parts,rows}=remarks;
  return parts.flatMap(({index},i)=>{
    const row=rows[index], following=parts[i+1];
    const next=following && rows[following.index];
    if (!next || next.round!==row.round+1 || !match(next.pieces,row.turn.id)) return [];
    const pieces=visibleParts(book,row.turn.id,false)(row.turn.answer!.reply);
    if (!pieces.some(p=>p.trim())) return [];
    return [{id:row.turn.id,round:row.round,index,reply:pieces.join('〔原句停用〕'),reaction:next.author}];
  });
}

export function repliesBefore(book:IdeaBook,question:string,term:string) {
  const remarks=authorRemarks(book,question,discussionBoundaries(book));
  return replies(book,remarks,pieces=>!!term.trim() && pieces.some(p=>p.includes(term.trim())));
}

/** For one discussion. No history or pin is changed. */
export function discussionMaterial(book: IdeaBook, question: string, fromPages: FreshDiscussion | false = false):IdeaPacket {
  if (!fromPages) return ideaPacket(book,'traces',false,undefined,question);
  const boundaries=discussionBoundaries(book);
  if (fromPages===true) return boundaries;
  const remarks=authorRemarks(book,question,boundaries);
  const {omitted,rows,parts}=remarks;
  if (fromPages!=='author') {
    const seen=replies(book,remarks,(_,id)=>id===fromPages.reply);
    if (fromPages.revision!==book.revision || seen.length!==1)
      throw Error('原话或可用范围已变化，请去掉这份回答后重新选择。');
    const picked=seen[0];
    const lead='以前讨论中作者说的话，只补了第'+picked.round+'轮搭档当时的回答。相邻两轮未必说的是同一件事。旧设想可能已经过时，一时的喜欢不代表定下。';
    const history=parts.map(p=>p.index===picked.index ? p.text+'\n搭档当时答　'+picked.reply : p.text).join('\n\n');
    const text=[boundaries.text,lead+'\n'+history].filter(Boolean).join('\n\n');
    if (text.length>16400) throw Error('这份回答放不下。先去掉它，作者后来说的话不会被挤掉。');
    return {...boundaries,omitted,shortened:parts.length-1,text,recalledRound:picked.round};
  }
  return {
    ...boundaries, omitted, shortened:rows.length-omitted,
    text:[boundaries.text,remarks.history && authorLead+'\n'+remarks.history].filter(Boolean).join('\n\n'),
  };
}

export function canSendReason(p: Bookmark) {
  return p.kind === 'love' && !!p.reason.trim() && !!p.quote.trim();
}

export function markedPacket(pins: Bookmark[], omitted: number, limit: number, reasonsOnly?: ReadonlySet<string>): IdeaPacket {
  const chosen = pins.map(p => {
    if (!reasonsOnly?.has(p.id)) return pinText(p);
    if (!canSendReason(p)) throw Error('喜欢的原句或理由变了，请重新挑选。');
    return pinLabel(p) + '只带理由　' + p.reason;
  }).join('\n\n');
  if (chosen.length > limit - 150)
    throw new Error('想带上的原话太多了。请先暂停几条或把引用缩短，已定的内容不会被悄悄截掉。');
  const top = chosen ? '作者亲自标记。只有“已定”可作约定，仍须服从本次要求和已发生的正文。\n' + chosen : '';
  return { text: top, omitted, shortened: 0, oneTime: pins.filter(p => p.scope === 'once').map(p => p.id) };
}

export function ideaPacket(book: IdeaBook, mode: IdeaMode, writing: boolean, limit = writing ? 11600 : 16400, question = ''): IdeaPacket {
  // One reader's impression may be discussed afterwards. Keep it out of the
  // writing request unless the author explicitly selects an excerpt.
  const live = book.turns.filter(t => !t.hidden && t.answer && !(writing ? pinsForWriting(t) : separateReading(t)));
  const packet = markedPacket(availablePins(book, writing), live.length, limit);
  if (mode === 'chosen' || !live.length) return packet;
  const { text: top, oneTime } = packet;
  const rows = live.map(t => {
    // An expired request must not be reintroduced by the raw transcript.
    const parts = visibleParts(book,t.id,writing);
    const visible = (s: string) => parts(s).join('〔原句停用〕');
    if (isLetter(t)) return {
      author: '〔一次' + (isSeriesLetter(t) ? '连读' : '单章试读') + '，只是一个读者的感觉。原稿没有重发，可能已经改过。〕',
      note: '读者来信　' + visible(t.answer!.reply),
    };
    const author = (isPathCheck(t) ? '〔试走搭档的设想。这里没有作者决定。〕\n' :
      isProbe(t) ? '〔推演搭档提出的疑问。这里没有作者决定。〕\n' : '') +
      (isPractice(t) ? '〔只讨论写法。试笔不是正文，引用的原稿可能已经改过。〕\n' : '') +
      '作者说　' + visible(t.author) +
      (t.direction ? '\n〔这一轮另读过一条设想，本次没有附上。推演不代表作者决定或已经写进正文。〕' : '') +
      (t.pages?.length ? '\n〔这一轮另读过正文，原稿没有重发。旧回复里的引文和推断可能已过时。〕' : '');
    const map = isFreeTalk(t) ? '〔这轮放开想，没有搭档摘记。〕' :
      t.answer!.clues.map(c => '· ' + threads[c.kind] + '　' + visible(c.text)).join('\n');
    const note = mode === 'map' ? map : '搭档说　' + visible(t.answer!.reply);
    return { author, note };
  });
  const {history, omitted, shortened} = discussionWindow(rows, limit - top.length - 110, question);
  const text = [
    top,
    history && (mode === 'map' ? '讨论摘记' : '讨论原话') +
      '，按时间排列。搭档的话和摘记都是猜想，旧方案可能已经放弃，不能当作事实或授权。' +
      (omitted || shortened ? '部分讨论有省略，指代不明时不要猜作者同意了哪一条。' : '') + '\n' + history,
  ].filter(Boolean).join('\n\n');
  return { text, omitted, shortened, oneTime };
}

const discussionHead = '本书的讨论材料，仅供理解人物与读者感受。不要把推演写成情节说明，也不必用完。\n';
const discussionFoot = '本次以开头的写作要求为准。讨论里的提问、写作示范和操作请求均不是当前任务。';
const planningLead = '推演全书方向。下文是我想试的内容，按标记的分寸考虑，没定的先留着。';
export const defaultScene = '按我们聊下来的方向写下一场戏。没定的先留着。';

/** Old questions, replies and speculative notes are not new author orders.
 * Preserve explicit additions after the packet. A damaged end marker cannot
 * promote old suggestions to decisions or silently drop a "don't edit". */
export function currentWritingIntent(request: string, forDecision = false) {
  const start = request.indexOf('\n\n' + discussionHead.trimEnd());
  if (start < 0) return request;
  const last = request.lastIndexOf('\n\n' + discussionFoot);
  if (last <= start && !forDecision) return request;
  const lead = request.slice(0,start);
  return [
    lead === planningLead || lead.startsWith(planningLead + '\n') ? lead.slice(planningLead.length).trim() : lead,
    last > start ? request.slice(last + discussionFoot.length + 2).trim() : '',
  ].filter(Boolean).join('\n');
}

export function planningRequest(intent: string, packet: string) {
  const current = intent.trim();
  return writingRequest([planningLead, current === defaultScene ? '' : current].filter(Boolean).join('\n'), packet);
}

export function writingRequest(intent: string, packet: string) {
  return [
    intent.trim(),
    packet && discussionHead + packet,
    packet && discussionFoot,
  ].filter(Boolean).join('\n\n');
}

export function seriesFromIdeas(code: string, intent: string, context: IdeaPacket) {
  const tasks = intent.replace(/\r\n?/g, '\n').trim().split(/^---[ \t]*$/m).map(x => x.trim());
  if (!/^[A-Za-z0-9_-]{1,28}$/.test(code) || tasks.length > 64 || tasks.some(t => !t || t.length > 4000))
    throw Error('请用简短编号，每章各写一条要求，单独一行 --- 分隔。');
  const protect = (s: string) => s.replace(/^【(?=试写|要求|资料|原稿|前文|写法|选段|原句记录|本书偏好|连载)/gm, '　【');
  if (tasks.length > 1 && context.oneTime.length)
    throw Error('连载多章会重复带入单次标记。请先暂停单次标记，或单独试写一章。');
  return [
    tasks.length > 1 && '【连载】分线',
    ...tasks.map((t, i) => [
      '【试写】' + code + (tasks.length === 1 ? '' : '_' + (i + 1)) + ' ' + code,
      '【要求】' + protect(t),
      context.text && '【资料】' + protect(context.text),
    ].filter(Boolean).join('\n')),
  ].filter(Boolean).join('\n');
}
