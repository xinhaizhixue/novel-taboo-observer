import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Keep newlines and selections exact. Some native text readers expose just
 * the start of a long static text node, even if the screen shows the end. */
export function ReadableWords({ text }: { text: string }) {
  if (text.length <= 400) return <>{text}</>;
  return <>{text.match(/[^\n]{1,240}\n?|\n/gu)?.map((line,i)=><span key={i}>{line}</span>)}</>;
}

export function IdeaPreview({ text, empty, title, hint, omitted, shortened, missing }: {
  text: string;
  missing?(term: string): ReactNode;
  empty?: string;
  title: string;
  hint?: string;
  omitted?: number;
  shortened?: number;
}) {
  return <details className="idea-preview">
    <summary>{title}</summary>
    {hint && <small>{hint}</small>}
    {omitted !== undefined && <small>旧讨论省略 {omitted} 轮，只带你的话 {shortened} 轮。</small>}
    <FindWords text={text} empty={empty} missing={missing}/>
  </details>;
}

export function FindWords({ text, empty, manuscript = false, missing }: {
  text: string;
  missing?(term: string): ReactNode;
  empty?: string;
  manuscript?: boolean;
}) {
  const [query, change] = useState('');
  const [index, go] = useState(0);
  const place = useRef<HTMLElement>(null);
  const term = query.trim();
  // Literal search of exactly the outgoing words. A search here cannot
  // retrieve a hidden turn, change the prompt, or create a new preference.
  const positions: number[] = [];
  if (term) for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + term.length))
    positions.push(i);
  const count = positions.length;
  const current = count ? index % count : 0;
  const start = positions[current];
  useEffect(() => {
    if (start !== undefined) place.current?.scrollIntoView?.({ block: 'nearest' });
  }, [start, term, text]);
  const next = (step: number) => go((current + count + step) % count);
  return <>
    <div className="idea-row">
      <input type="search" aria-label={manuscript ? '在这一章里找' : '在这次材料里找'} value={query} maxLength={160}
        placeholder={manuscript ? '找人名、动作，或你记得的几个字' : '找一句话，看看这次带了没有'}
        onChange={e => {change(e.target.value);go(0);}}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.key !== 'Enter') return;
          e.preventDefault();e.stopPropagation();
          if (count) next(e.shiftKey ? -1 : 1);
        }}/>
      <small role="status">{!term ? '只查下方文字' : count ?
        '第 ' + (current + 1) + ' / ' + count + ' 处' : '下方没有这句原话'}</small>
      {count > 1 && <>
        <button type="button" onClick={()=>next(-1)}>往前找</button>
        <button type="button" onClick={()=>next(1)}>往后找</button>
      </>}
    </div>
    {term && !count && missing?.(term)}
    <p tabIndex={0} aria-label={manuscript ? '选来对照的保存稿' : '带上的讨论和标记'}>{start === undefined
      ? <ReadableWords text={text || empty || ''}/>
      : <><ReadableWords text={text.slice(0,start)}/><mark ref={place}>{term}</mark><ReadableWords text={text.slice(start+term.length)}/></>}</p>
  </>;
}
