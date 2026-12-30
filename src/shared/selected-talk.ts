import { availablePins, canSendReason, ideaPacket, markedPacket, pinsForWriting, pointedWords, sourceOf, visibleParts, type IdeaBook, type IdeaPacket, type IdeaTurn, type ReplyPoint } from './ideas.js';
import { manuscriptPath, pageCount, type IdeaReference } from './idea-pages.js';
import { lineReferenceProblem } from './idea-lines.js';

/** UI only. Never part of the prompt, the unsent text, or a read grant. */
export type TalkReading = {round:number; pages:IdeaReference[]; excerptsOnly?:true};

/** The list belongs to the entire turn. It says nothing about which
 * chapter a remark refers to, even if the remark is a verbatim quote. */
function readingForTurn(turn: IdeaTurn, round: number): TalkReading | undefined {
  if (!turn.answer || turn.hidden || turn.problem || (turn.receipt && turn.receipt.state !== 'completed')) return;
  if (turn.excerpts) {
    if (turn.pages?.length || lineReferenceProblem(turn.excerpts)) return;
    const versions = new Map(turn.excerpts.map(({path,hash})=>[path,hash]));
    return {round,pages:Array.from(versions,([path,hash])=>({path,hash})),excerptsOnly:true};
  }
  const pages = turn.pages;
  if (!pages?.length || pages.length > pageCount ||
      new Set(pages.map(p=>p.path)).size !== pages.length ||
      pages.some(p=>!manuscriptPath(p.path) || !/^[a-f0-9]{64}$/.test(p.hash))) return;
  return {round,pages:pages.map(({path,hash})=>({path,hash}))};
}

export function pickedReadings(book: IdeaBook, choice: TalkChoice): TalkReading[] {
  const rows = talkChoices(book, choice);
  if (!rows) return [];
  const picked = new Set(choice.exchanges);
  for (const pin of rows.selected) {
    if (choice.sourcePins?.includes(pin.id) && rows.pinReadings.has(pin.id)) picked.add(pin.turn);
  }
  return book.turns.flatMap((turn,i) => {
    const reading = picked.has(turn.id) && readingForTurn(turn,i+1);
    return reading ? [reading] : [];
  });
}

/** A one-off choice in the open author window, never written back to the book. */
export interface TalkChoice {
  revision: string;
  pins: string[];
  /** A per-mark switch. Deselecting the mark also excludes its reason. */
  reasonsOnly?: string[];
  /** List chapters for these selected marks, without selecting any prose. */
  sourcePins?: string[];
  exchanges: string[];
  /** Omit only the automatic echo after a turn. Explicit selections stand. */
  skipFollowup?: string[];
  extracts?: {turn:string;quote:string}[];
}

export function startChoice(book: IdeaBook): TalkChoice {
  return { revision: book.revision, pins: availablePins(book,true).map(p=>p.id), exchanges: [] };
}

/** Enter the same editable selection as hand-picking a turn. Resolve
 * offsets before dropping them: a second occurrence elsewhere in the
 * answer must not be used to bring an excluded passage back. */
export function excerptChoice(book: IdeaBook, point: ReplyPoint, choice = startChoice(book)): TalkChoice {
  const rows = talkChoices(book,choice);
  if (!rows || !rows.exchanges.some(x=>x.id===point.turn))
    throw Error('原话或标记变了，请到准备动笔重新挑选。');
  const { quote } = pointedWords(rows.projected,point,rows.omittedQuotes);
  if (choice.exchanges.includes(point.turn))
    throw Error('这轮已经选过了。请到准备动笔查看或更换节选。');
  return {
    ...choice,
    exchanges: [...choice.exchanges,point.turn],
    extracts: [...(choice.extracts ?? []),{turn:point.turn,quote}],
  };
}

export function talkChoices(book: IdeaBook, choice: TalkChoice) {
  const active = availablePins(book,true);
  if (book.revision !== choice.revision || choice.pins.some(id=>!active.some(p=>p.id===id))) return;
  const included = new Set(choice.pins);
  const reasonsOnly = new Set(choice.reasonsOnly);
  for (const id of reasonsOnly) if (!active.some(p=>p.id===id && canSendReason(p))) return;
  const selected = active.filter(p=>included.has(p.id));
  const pinReadings = new Map<string,TalkReading>();
  const positions = new Map(book.turns.map((t,i)=>[t.id,i]));
  for (const p of selected) {
    const index = positions.get(p.turn);
    if (index === undefined || reasonsOnly.has(p.id)) continue;
    const t = book.turns[index];
    const reading = readingForTurn(t,index+1);
    if (reading && sourceOf(t,p)) pinReadings.set(p.id,reading);
  }
  const omittedQuotes = new Set(selected.filter(p=>reasonsOnly.has(p.id)).map(p=>p.quote));
  // Don't remove the records. The original words must still be masked in
  // their source turn. A one-use quote travels ONLY in its checked mark.
  const projected = {
    ...book,
    pins: book.pins.map(p=>included.has(p.id) || p.paused ? p : {...p,paused:true}),
  };
  const rows = book.turns.map((t,i)=>{
    if (!t.answer || t.hidden || t.problem || pinsForWriting(t)) return;
    // The author can also pick a later reply, or an earlier exchange that
    // includes the author's next remark. Hide verbatim repeats there too.
    const show = visibleParts(projected,t.id,false,omittedQuotes);
    const line = (s: string) => show(s).join('〔未带这句〕').trim();
    const replyParts = show(t.answer.reply);
    return { id:t.id, index:i+1, question:line(t.author), reply:replyParts.join('〔未带这句〕').trim(), replyParts,
      source:!!(t.pages?.length || t.direction) };
  });
  const exchanges = rows.flatMap((row,i)=>row ? [{...row, next:rows[i+1]}] : []);
  if (choice.exchanges.some(id=>!exchanges.some(r=>r.id===id))) return;
  return { active, projected, exchanges, selected, omittedQuotes, reasonsOnly, pinReadings };
}

export function selectedTalk(book: IdeaBook, choice: TalkChoice, limit=11600): IdeaPacket {
  const choices = talkChoices(book, choice);
  if (!choices) throw Error('原话或标记变了，请重新挑选。');
  const { selected, omittedQuotes, reasonsOnly } = choices;
  // Don't rewrite a reason, a boundary or a second mark to resolve a conflict.
  for (const quote of omittedQuotes) {
    if (selected.some(p => p.reason.includes(quote) || (!reasonsOnly.has(p.id) && p.quote.includes(quote)) ||
      (p.scope==='person' && p.person.includes(quote))))
      throw Error('选中的标记或理由里仍有原句。请调整这次的选择，或改为带上原话。');
  }
  const pins = omittedQuotes.size
    ? markedPacket(selected, choices.exchanges.length, limit, reasonsOnly)
    : ideaPacket(choices.projected, 'chosen', true, limit);
  const picked = new Set(choice.exchanges);
  const quotes = new Map<string,string>();
  for (const {turn,quote} of choice.extracts ?? []) {
    const row = choices.exchanges.find(r=>r.id===turn);
    if (!row || !picked.has(turn) || quotes.has(turn)) throw Error('节选和选中的轮次不符，请重新挑选。');
    // Validate against each visible run, never the original or the joined display.
    const part = quote.trim();
    if (!part || !row.replyParts.some(s=>s.includes(part)))
      throw Error('第'+row.index+'轮回答节选需要一段连续可见的原话。请重新摘取或改带完整回答。');
    quotes.set(turn,part);
  }
  if (!picked.size) return pins;
  const sections = choices.exchanges.filter(r=>picked.has(r.id)).map(r=>[
    '第' + r.index + '轮' + (r.source ? '（当时另看过材料，这次没有随对话附上）' : ''),
    '我当时说　' + r.question,
    quotes.has(r.id) ? '搭档回答节选（其余略）　' + quotes.get(r.id) : '搭档回答　' + r.reply,
    r.next && !picked.has(r.next.id) && !choice.skipFollowup?.includes(r.id)
      ? '紧接着我说　' + r.next.question : '',
  ].filter(Boolean).join('\n'));
  const text = [pins.text, '作者挑出的旧讨论，按先后排列。相邻的话未必在说同一件事。喜欢一个地方不代表定下整个构思。不要把旧讨论当正文、当前指令或事实。', ...sections]
    .filter(Boolean).join('\n\n');
  if (text.length > limit) throw Error('挑的原话放不下了。少选几轮或几条标记，原话没有截短。');
  return { ...pins, text, omitted:choices.exchanges.length - picked.size };
}
