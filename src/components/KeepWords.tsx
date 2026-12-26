import { useState } from 'react';
import { isLetter, type Bookmark, type IdeaBook, type IdeaMode, ways } from '../shared/ideas';

export function rememberMode(value: string): IdeaMode {
  return value === 'chosen' || value === 'map' ? value : 'traces';
}

export function CarryDiscussion({ book, mode, set }: {
  book: IdeaBook; mode: IdeaMode; set(mode: IdeaMode): void;
}) {
  const missing = book.turns.filter(t => !t.hidden && !t.aside && !isLetter(t) && t.answer && !t.answer.clues.length).length;
  const guide = {
    traces: '想保留当时的口气、动作和对白，先看看原话。想换个写法，可以试试摘记。',
    map: '给写手留些想象的余地。摘记可能漏掉一幕好戏，可以在预览里找回来。' +
      (missing ? '有 ' + missing + ' 轮搭档没留摘记。' : ''),
    chosen: '省去来回商量的经过，只用你标记过、仍在启用的几句话。',
  };
  return <div className="idea-carry" role="group" aria-label="带上哪些讨论">
    <div className="idea-row">
      {(Object.keys(ways) as IdeaMode[]).map(id=>
        <button type="button" key={id} aria-pressed={mode===id} onClick={()=>set(id)}>{ways[id]}</button>)}
    </div>
    <small>{guide[mode]} 本机记住这本书的选法。</small>
  </div>;
}

type Place = { turn: string; who: string; source: Bookmark['source']; left: string; right: string };

// The local search is only run on demand. Never offer an excerpt across
// a paused passage or combine fragments that weren't adjacent in the source.
export function places(book: IdeaBook, term: string) {
  const result: Place[] = [];
  if (!term.trim()) return result;
  for (const [i, t] of book.turns.entries()) {
    if (t.hidden || !t.answer) continue;
    const paused = book.pins.filter(p=>p.turn===t.id && p.paused && p.quote);
    const take = (source: Place['source'], label: string, text: string) => {
      const parts = paused.reduce((parts,p)=>parts.flatMap(s=>s.split(p.quote)), [text]);
      for (const part of parts) {
        const at = part.indexOf(term);
        if (at < 0) continue;
        const left = Array.from(part.slice(0,at)).slice(-65).join('');
        const right = Array.from(part.slice(at+term.length)).slice(0,85).join('');
        result.push({turn:t.id, who:'第 ' + (i+1) + ' 轮 · ' + label, source, left, right});
        return;
      }
    };
    if (!isLetter(t)) take('author', '我的话', t.author);
    take('reply', isLetter(t) ? '单章来信' : t.aside ? '单独推演' : '搭档的回答', t.answer.reply);
    for (const c of t.answer.clues) take('clue', '搭档摘记', c.text);
  }
  return result.reverse();
}

export function KeepWords({ book, term, mark }: {
  book: IdeaBook; term: string; mark(pin: Bookmark): void;
}) {
  const [at, go] = useState(-1);
  if (at < 0) return <button type="button" onClick={()=>go(0)}>回本书讨论找原话</button>;
  const list = places(book,term);
  const hit = list[at] ?? list[0];
  if (!hit) return <small role="status">启用的讨论里也没找到，可以少输几个字再试。</small>;
  const excerpt = hit.left + term + hit.right;
  return <section aria-label="从旧讨论找回的原话" className="idea-recall">
    <small>{hit.who} · 本机查到，尚未带上</small>
    <div>{hit.left}<strong>{term}</strong>{hit.right}</div>
    <div className="idea-row">
      <button type="button" onClick={()=>mark({
        id:'', turn:hit.turn, source:hit.source, quote:excerpt, kind:'love',
        scope:'book', paused:false, person:'', reason:'',
      })}>挑一句留下</button>
      {list.length>1 && <button type="button" onClick={()=>go((at+1)%list.length)}>换一段 · {at+1} / {list.length}</button>}
      <button type="button" onClick={()=>go(-1)}>收起原话</button>
    </div>
  </section>;
}
