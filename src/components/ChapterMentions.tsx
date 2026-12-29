import { useState } from 'react';
import { pageCount, type IdeaFileReader, type IdeaReference } from '../shared/idea-pages';
import { mentionPageSize, nearbyMentions, type DiscussionMatches } from '../shared/prior-phrases';
import { chapterLabel } from '../shared/work-scope';
import { errorMessage } from '../lib/format';

type Hit=DiscussionMatches['hits'][number];
export function ChapterMentions({hit,read,onMark}:{
  hit:Hit; read:IdeaFileReader; onMark(p:HTMLElement):void;
}) {
  const [shown,show]=useState<{rows:Hit[];start:number}>();
  const [error,warn]=useState('');
  const [busy,load]=useState(false);
  const total=hit.occurrences!;
  async function inspect(start:number) {
    if(busy) return;
    load(true);
    warn('');
    try {
      show({start,rows:nearbyMentions(await read(hit.path),hit,start)});
    } catch(e) { show(undefined); warn(errorMessage(e)); }
    finally { load(false); }
  }
  return <>
    <button type="button" disabled={busy} aria-expanded={!!shown}
      aria-label={chapterLabel(hit.path)+(shown?' 收起章内原话':' 章内 '+total+' 处')}
      onClick={()=>shown ? show(undefined) : void inspect(0)}>{shown?'收起章内原话':'章内 '+total+' 处'}</button>
    {error && <small role="alert">{error}</small>}
    {shown && <div className="idea-mentions">
      <small>本章逐字匹配 · 第 {shown.start+1}–{shown.start+shown.rows.length} 处，共 {total} 处</small>
      {shown.rows.map(row=><p key={row.start} onMouseUp={e=>onMark(e.currentTarget)} onKeyUp={e=>onMark(e.currentTarget)}>
        {row.before}<mark>{row.quote}</mark>{row.after}
      </p>)}
      {total>mentionPageSize && <div className="idea-row">
        <button type="button" disabled={busy||!shown.start} onClick={()=>void inspect(shown.start-mentionPageSize)}>本章上一组</button>
        <button type="button" disabled={busy||shown.start+mentionPageSize>=total}
          onClick={()=>void inspect(shown.start+mentionPageSize)}>本章下一组</button>
      </div>}
    </div>}
  </>;
}

export function MatchedChapters({refs,pages,chapters,omit,attach}:{
  refs:IdeaReference[]; pages:IdeaReference[]; chapters:string[]; omit?:string; attach(next:IdeaReference[]):void;
}) {
  const [open,setOpen]=useState(false);
  const chosen=new Map(pages.map(p=>[p.path,p.hash]));
  const fresh=refs.filter(r=>!chosen.has(r.path));
  const stale=refs.some(r=>r.path===omit || !chapters.includes(r.path) ||
    (chosen.has(r.path)&&chosen.get(r.path)!==r.hash));
  const issue=stale ? '章节已变化，请核对已选版本并重新找章。'
    : !fresh.length ? '这些章节都已选入。'
    : pages.length+fresh.length>pageCount ? '超过本轮选读上限，请逐章选读。' : '';
  return <div className="idea-row">
    <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>
      {open?'收起章目':'核对命中的 '+refs.length+' 章'}
    </button>
    {open && <>
      <small className="idea-find-phrase">{refs.map(r=>chapterLabel(r.path)+(chosen.has(r.path)?'（已选）':'')).join('、')}</small>
      <small>{issue || '按章序把未选的整章加在末尾。点“发给搭档”才发送。'}</small>
      {!issue && <button type="button" onClick={()=>attach(fresh)}>
        {pages.length?'再选读':'一起选读'} {fresh.length} 章</button>}
    </>}
  </div>;
}
