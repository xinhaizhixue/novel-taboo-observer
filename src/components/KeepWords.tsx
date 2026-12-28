import { useMemo, useRef, useState } from 'react';
import { visibleParts, isLetter, isSeriesLetter, isPractice, pinsForWriting, type Bookmark, type IdeaBook, type IdeaMode, ways } from '../shared/ideas';
import { ReadableWords } from './IdeaPreview';

export function rememberMode(value: string): IdeaMode {
  return value === 'chosen' || value === 'map' ? value : 'traces';
}

export function CarryDiscussion({ book, mode, set, choosing, pick }: {
  book: IdeaBook; mode: IdeaMode; set(mode: IdeaMode): void; choosing?: boolean; pick?():void;
}) {
  const missing = book.turns.filter(t => !t.hidden && !pinsForWriting(t) && t.answer && !t.answer.clues.length).length;
  const guide = {
    traces: '想保留当时的口气、动作和对白，先看看原话。想换个写法，可以试试摘记。',
    map: '给写手留些想象的余地。摘记可能漏掉一幕好戏，可以在预览里找回来。' +
      (missing ? '有 ' + missing + ' 轮搭档没留摘记。' : ''),
    chosen: '省去来回商量的经过，只用你标记过、仍在启用的几句话。',
  };
  return <div className="idea-carry" role="group" aria-label="带上哪些讨论">
    <div className="idea-row">
      {(Object.keys(ways) as IdeaMode[]).map(id=>
        <button type="button" key={id} aria-pressed={!choosing && mode===id} onClick={()=>set(id)}>{ways[id]}</button>)}
      {pick && <button type="button" aria-pressed={!!choosing} onClick={pick}>这次自己挑</button>}
    </div>
    {!choosing && <small>{guide[mode]} 本机记住这本书的选法。</small>}
  </div>;
}

type Place = {
  turn: string; who: string; source: Bookmark['source']; left: string; right: string;
  included: boolean; reaction?: string;
};

function excerpts(text: string, term: string) {
  const results: { left: string; right: string }[] = [];
  for (let at = text.indexOf(term); at >= 0;) {
    const before = text.slice(Math.max(0, at - 244), at);
    const after = text.slice(at + term.length, at + term.length + 244);
    let left = Array.from(before).slice(-120).join('');
    let right = Array.from(after).slice(0, 120).join('');
    if (at > left.length) left = left.replace(/^[^\n。！？]{0,58}[\n。！？][”」』]?/u,'')
      .replace(/^\*{1,2}(?=\r?\n)/u,'');
    if (at + term.length + right.length < text.length)
      right = right.replace(/([\n。！？][”」』]?)[^\n。！？]{1,58}$/u,'$1');
    results.push({ left:left.trimStart(), right:right.trimEnd() });
    at = text.indexOf(term, at + term.length + right.length);
  }
  return results;
}

// The local search is only run on demand. Never offer an excerpt across
// a paused passage or combine fragments that weren't adjacent in the source.
export function places(book: IdeaBook, term: string, outgoing = '') {
  const result: Place[] = [];
  if (!term.trim()) return result;
  for (const [i, t] of book.turns.entries()) {
    if (t.hidden || !t.answer) continue;
    // Show the author's next response alongside, never in the saved quote.
    // Don't bridge over a missing, hidden or separately commissioned turn.
    const next = book.turns[i+1];
    const response = !pinsForWriting(t) && next?.answer && !next.hidden && !pinsForWriting(next)
      ? visibleParts(book,next.id,true)(next.author).find(s=>s.includes(term)) : undefined;
    const around = response && excerpts(response,term)[0];
    const reaction = around ? around.left + term + around.right : undefined;
    const parts = visibleParts(book,t.id,true);
    const take = (source: Place['source'], label: string, text: string) => {
      for (const part of parts(text)) {
        for (const {left,right} of excerpts(part,term)) {
          result.push({ turn:t.id, who:'第 ' + (i+1) + ' 轮 · ' + label, source, left, right,
            included:outgoing.includes((left + term + right).trim()),
            reaction:source==='reply' ? reaction : undefined });
        }
      }
    };
    if (!isLetter(t)) take('author', '我的话', t.author);
    take('reply', isSeriesLetter(t) ? '连读来信' : isLetter(t) ? '单章来信' : isPractice(t) ? '讨论写法' :
      t.aside ? '单独推演' : t.excerpts ? '原句对读' : '搭档的回答', t.answer.reply);
    for (const c of t.answer.clues) take('clue', '搭档摘记', c.text);
  }
  // A name may already be in the packet while the scene it refers to isn't.
  const priority = (p: Place) => (p.included ? 0 : 2) + (p.reaction ? 1 : 0);
  return result.reverse().sort((a,b) => priority(b) - priority(a));
}

// An author can remember their own reaction without remembering a single
// word of the proposal. Adjacency doesn't establish agreement or causality.
export function previousReply(book: IdeaBook, hit: Pick<Place, 'turn' | 'source'>) {
  if (hit.source !== 'author') return;
  const round = book.turns.findIndex(t => t.id === hit.turn);
  if (round < 1) return;
  const current = book.turns[round], prev = book.turns[round-1];
  if (!prev.answer || prev.hidden || pinsForWriting(prev) ||
      !current.answer || current.hidden || pinsForWriting(current)) return;
  const visible = visibleParts(book,prev.id,true)(prev.answer.reply);
  const parts = visible.map(s=>s.trim()).filter(Boolean);
  if (parts.length) return { turn:prev.id, round, parts, masked:visible.length > 1 };
}

function EarlierWords({ turn, text, mark }: {
  turn:string; text:string; mark(pin: Bookmark):void;
}) {
  const passage = useRef<HTMLDivElement>(null);
  const [problem, warn] = useState('');
  function choose() {
    const selection = window.getSelection();
    const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined;
    let quote = text;
    if (passage.current && range?.intersectsNode(passage.current)) {
      quote = range.toString().trim();
      if (!passage.current.contains(range.commonAncestorContainer) || !quote || !text.includes(quote)) {
        warn('请在同一段里选一句。');
        return;
      }
    }
    warn('');
    mark({id:'', turn, source:'reply', quote, kind:'later', scope:'book', reason:'', person:'', paused:false});
  }
  return <>
    <div tabIndex={0} ref={passage} className="idea-earlier"><ReadableWords text={text}/></div>
    <button type="button" onMouseDown={e=>e.preventDefault()} onClick={choose}>从上轮回答挑一句</button>
    {problem && <small role="alert">{problem}</small>}
  </>;
}

export function KeepWords({ book, term, outgoing, mark }: {
  book: IdeaBook; term: string; outgoing: string; mark(pin: Bookmark): void;
}) {
  const [at, go] = useState(-1);
  const open = at >= 0;
  const list = useMemo(() => open ? places(book,term,outgoing) : [], [book,term,outgoing,open]);
  if (at < 0) return <button type="button" onClick={()=>go(0)}>回本书讨论找原话</button>;
  const hit = list[at] ?? list[0];
  if (!hit) return <small role="status">启用的讨论里也没找到，可以少输几个字再试。</small>;
  const excerpt = hit.left + term + hit.right;
  const previous = previousReply(book,hit);
  return <section aria-label="从旧讨论找回的原话" className="idea-recall">
    <small role="status">{hit.who} · {hit.included ? '下方已带上这整段原话' : '下方没有带全这段原话'}</small>
    <div>{hit.left}<strong>{term}</strong>{hit.right}</div>
    {hit.reaction && <>
      <small>下一轮我也提到过 · 只供对照</small>
      <div className="idea-response">{hit.reaction}</div>
    </>}
    {previous && <details key={at}>
      <summary>看我这句话之前的回答 · 第 {previous.round} 轮</summary>
      <small>只供回看。可先选中原句，再决定留不留。{previous.masked && '已跳过停用的原话。'}</small>
      {previous.parts.map((text,i)=><EarlierWords key={i} turn={previous.turn} text={text} mark={mark}/>)}
    </details>}
    <div className="idea-row">
      <button type="button" onClick={()=>mark({
        id:'', turn:hit.turn, source:hit.source, quote:excerpt, kind:hit.reaction ? 'later' : 'love',
        scope:'book', paused:false, person:'', reason:'',
      })}>挑一句留下</button>
      {list.length>1 && <button type="button" onClick={()=>go((at+1)%list.length)}>换一段 · {at+1} / {list.length}</button>}
      <button type="button" onClick={()=>go(-1)}>收起原话</button>
    </div>
  </section>;
}
