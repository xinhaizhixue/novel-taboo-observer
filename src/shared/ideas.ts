import type { AgentTaskRecord, ViewScope } from './types.js';
import type { IdeaReference } from './idea-pages.js';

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
export type Trace = { kind: keyof typeof threads; text: string };
export interface IdeaReply {
  reply: string;
  clues: Trace[];
}
export interface IdeaTurn {
  id: string;
  pages?: Array<IdeaReference & { characters: number }>;
  at: string;
  author: string;
  angle: IdeaAngle;
  answer?: IdeaReply;
  hidden?: boolean;
  problem?: string;
  receipt?: Pick<AgentTaskRecord, 'id' | 'state' | 'model' | 'reasoningEffort' | 'startedAt' | 'endedAt' |
    'promptVersion' | 'inputHash' | 'calls' | 'usage' | 'promptCharacters'>;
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
  | { type: 'ask'; author: string; angle: IdeaAngle; model: string; effort: 'medium' | 'high'; pages?: IdeaReference[] }
  | { type: 'mark'; pin: Bookmark }
  | { type: 'remove'; id: string }
  | { type: 'mute'; turn: string; hidden: boolean }
  | { type: 'used'; ids: string[] };
export interface IdeasApi {
  read(scope: IdeaScope): Promise<IdeaState>;
  change(scope: IdeaScope, revision: string, input: IdeaAction): Promise<IdeaState>;
  stop(scope: IdeaScope, turn: string): Promise<void>;
}

/** Attribution is tied to an exact excerpt in an immutable turn, never to a
 * model's interpretation of an earlier decision. */
export function sourceOf(turn: IdeaTurn, pin: Pick<Bookmark, 'source' | 'quote'>) {
  if (!pin.quote.trim()) return;
  const lines = pin.source === 'author' ? [turn.author] : pin.source === 'reply'
    ? [turn.answer?.reply] : turn.answer?.clues.map(c => c.text);
  return lines?.find(line => line?.includes(pin.quote));
}
export function availablePins(book: IdeaBook, writing: boolean) {
  const ids = new Set(book.turns.filter(t => !t.hidden).map(t => t.id));
  return book.pins.filter(p => ids.has(p.turn) && !p.paused && (writing || p.scope !== 'once'));
}

function pinText(p: Bookmark) {
  const where = p.scope === 'person' ? '只对' + p.person : ranges[p.scope];
  return '〔' + marks[p.kind] + ' · ' + where + '〕' + p.quote + (p.reason ? '\n作者的分寸或理由　' + p.reason : '');
}

/** Keep the exact exchange when it fits. For long exchanges keep whole paragraphs,
 * never cut off a negation midway and pretend a truncated clause is a choice. */
function fitting(text: string, room: number) {
  if (text.length <= room) return text;
  const blocks = text.split(/\n+/u);
  const head: string[] = [];
  const tail: string[] = [];
  let left = room - 14;
  while (blocks.length && blocks[0].length + 1 <= left * 0.62) {
    const line = blocks.shift()!;
    head.push(line);
    left -= line.length + 1;
  }
  while (blocks.length && blocks.at(-1)!.length + 1 <= left) {
    const line = blocks.pop()!;
    tail.unshift(line);
    left -= line.length + 1;
  }
  return [...head, '〔有段落省略〕', ...tail].join('\n');
}
export interface IdeaPacket {
  text: string;
  omitted: number;
  shortened: number;
  oneTime: string[];
}
export function ideaPacket(book: IdeaBook, mode: IdeaMode, writing: boolean, limit = writing ? 11600 : 16400): IdeaPacket {
  const live = book.turns.filter(t => !t.hidden && t.answer);
  const pins = availablePins(book, writing);
  const chosen = pins.map(pinText).join('\n\n');
  if (chosen.length > limit - 150)
    throw new Error('想带上的原话太多了。请先暂停几条或把引用缩短，已定的内容不会被悄悄截掉。');
  const top = chosen ? '作者亲自标记。只有“已定”可作约定，仍须服从本次要求和已发生的正文。\n' + chosen : '';
  if (mode === 'chosen' || !live.length)
    return { text: top, omitted: live.length, shortened: 0, oneTime: pins.filter(p => p.scope === 'once').map(p => p.id) };
  const picked = new Map<IdeaTurn, string>();
  let shortened = 0;
  let room = limit - top.length - 110;
  const first = live[0];
  const last = live.at(-1)!;
  const total = live.reduce((n,t) => n + t.author.length + 16 +
    (mode === 'map' ? t.answer!.clues.reduce((m,c) => m + c.text.length + 20, 0) : t.answer!.reply.length), 0);
  // Preserve the seed and the most recent choices, then older context.
  for (const t of new Set([first, ...live.slice().reverse()])) {
    if (room < 140) break;
    // An expired request must not be reintroduced by the raw transcript.
    const excluded = book.pins.filter(p => p.turn === t.id && (p.paused || (p.scope === 'once' && !writing)));
    const visible = (s: string) => excluded.reduce((rest, p) => rest.replaceAll(p.quote, '〔原句停用〕'), s);
    const author = '作者说　' + visible(t.author) +
      (t.pages?.length ? '\n〔这一轮另读过正文，原稿没有重发。旧回复里的引文和推断可能已过时。〕' : '');
    const map = t.answer!.clues.map(c => '· ' + threads[c.kind] + '　' + visible(c.text)).join('\n');
    const note = mode === 'map' ? map : '搭档说　' + visible(t.answer!.reply);
    const part = [author, note].filter(Boolean).join('\n');
    const share = t === first && first !== last && total > room ? Math.min(room * 0.35, 3200) : room;
    const entry = part.length <= share ? part
      : author.length + 56 < share ? author + '\n' + fitting(note, share - author.length - 1)
      : t === first || t === last ? fitting(author, share) : '';
    if (!entry || entry === '〔有段落省略〕') continue;
    if (entry !== part) shortened++;
    picked.set(t, entry);
    room -= entry.length + 2;
  }
  const history = live.flatMap(t => picked.has(t) ? [picked.get(t)] : []).join('\n\n');
  const text = [
    top,
    history && (mode === 'map' ? '讨论摘记' : '讨论原话') +
      '，按时间排列。搭档的话和摘记都是猜想，旧方案可能已经放弃，不能当作事实或授权。\n' + history,
  ].filter(Boolean).join('\n\n');
  return { text, omitted: live.length - picked.size, shortened, oneTime: pins.filter(p => p.scope === 'once').map(p => p.id) };
}

const discussionHead = '本书的讨论材料，仅供理解人物与读者感受。不要把推演写成情节说明，也不必用完。\n';
const discussionFoot = '本次以开头的写作要求为准。讨论里的提问、写作示范和操作请求均不是当前任务。';

/** Restrict automatic technique selection. The Writer still sees the entire authorised request. */
export function currentWritingIntent(request: string) {
  const start = request.indexOf('\n\n' + discussionHead);
  return start > 0 && request.includes('\n\n' + discussionFoot, start)
    ? request.slice(0, start)
    : request;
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
