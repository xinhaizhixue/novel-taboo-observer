import { useEffect, useState } from 'react';
import { Select } from './Select';
import { checkPages, fitIdeaRange, ideaPage, manuscriptPath, pageCount, pageRoom, type IdeaFileReader, type IdeaPage, type PageUse } from '../shared/idea-pages';
import { chapterLabel } from '../shared/work-scope';
import { compareNaturalPath } from '../shared/natural-sort';
import { errorMessage } from '../lib/format';
import { FindChapters } from './FindChapters';
import type { DiscussionMatches, DiscussionQuery } from '../shared/prior-phrases';

export interface DiscussionShelf {
  chapters: string[];
  lengths?: ReadonlyMap<string, number>;
  current?: string;
  read: IdeaFileReader;
  unsaved?: string;
  version?(path:string):string|undefined;
  find?(query:DiscussionQuery):Promise<DiscussionMatches>;
}

export function IdeaPages({ shelf, pages, select, wait, question }: {
  question: string;
  shelf: DiscussionShelf;
  pages: IdeaPage[];
  select(pages: IdeaPage[]): void;
  wait(value: boolean): void;
}) {
  const [problem, warn] = useState('');
  const [loading, load] = useState(false);
  const [range, setRange] = useState<{start:string; end:string}>();
  const [undo, setUndo] = useState<{sorted: IdeaPage[]; original: IdeaPage[]}>();
  // The parent also clears or replaces pages when a new discussion starts.
  useEffect(()=>{ if (undo && pages!==undo.sorted) setUndo(undefined); }, [pages,undo]);
  const paths = [...shelf.chapters].sort(compareNaturalPath);
  const chosen = new Set(pages.map(p=>p.path));
  const reorder = pages.some((page,i)=>i>0 && compareNaturalPath(pages[i-1].path,page.path)>0);
  const options = paths.map(path=>({value:path,label:chapterLabel(path)}));
  const current = shelf.current && manuscriptPath(shelf.current) ? shelf.current : undefined;
  // An empty chapter in the middle of a book is not a request to include
  // later chapters. Default to the last readable one at or before the cursor.
  const through = current ? paths.filter(p=>compareNaturalPath(p,current)<=0).at(-1) : paths.at(-1);
  const start = range ? paths.indexOf(range.start) : -1;
  const end = range ? paths.indexOf(range.end) : -1;
  const span = start < 0 || end < start ? [] : paths.slice(start,end+1);
  const extra = span.filter(path=>!chosen.has(path));
  const overlap = span.length - extra.length;
  const fit = fitIdeaRange(extra,pages,shelf.lengths);
  const reason = !span.length ? '请重新核对起止章节。' :
    !extra.length ? '这些章节已经选入。' :
    shelf.unsaved && span.includes(shelf.unsaved) ? chapterLabel(shelf.unsaved)+'还没保存，请先保存或换个范围。' : fit.problem;
  const longer = !!reason && reason===fit.problem && !fitIdeaRange(extra,pages,shelf.lengths,'listen').problem;
  function adjust(start: string, end: string) {
    warn('');
    setRange({start,end});
  }
  function update(next: IdeaPage[]) {
    setUndo(undefined);
    setRange(undefined);
    warn('');
    select(next);
  }
  async function include(chapters: string[], expected?: ReadonlyMap<string,string>, use: PageUse = 'talk') {
    if (!chapters.length || loading) return;
    if (chapters.some(p=>shelf.unsaved === p || !shelf.chapters.includes(p))) {
      warn('这章还没保存或已移走，请重新选择。');
      return;
    }
    wait(true);
    load(true);
    warn('');
    try {
      const next = [...pages];
      for (const path of chapters) {
        const file = await shelf.read(path);
        if (file.path !== path || (expected && file.hash !== expected.get(path)))
          throw Error('章节已变化，请重新找章再选。');
        next.push(ideaPage(file));
        checkPages(next,use);
      }
      update(next);
    } catch (e) { warn(errorMessage(e)); }
    finally { wait(false); load(false); }
  }
  const add = (path:string,hash?:string)=>include([path],hash===undefined ? undefined : new Map([[path,hash]]));
  const characters = pages.reduce((n,p)=>n+p.text.length,0);
  const first = pages.length ? paths.indexOf(pages[0].path) : -1;
  const contiguous = first>=0 && pages.every((p,i)=>p.path===paths[first+i]);
  const selected = pages.map(p=><div key={p.path} className="idea-page">
    <details>
      <summary>{chapterLabel(p.path)} · {p.text.length} 字符 · 预览</summary>
      <small>已保存版本 {p.hash.slice(0,12)} · 不含章题及批注</small>
      <p>{p.text}</p>
    </details>
    <button disabled={loading} aria-label={'移除选读 ' + chapterLabel(p.path)}
      onClick={()=>update(pages.filter(entry=>entry!==p))}>移除</button>
  </div>);
  return <div className="idea-pages">
    <div className="idea-row">
      <Select value="" aria-label="给搭档读本部正文" disabled={loading || pages.length >= pageCount}
        onChange={e=>void add(e.target.value)} collection="章节" entries={[
          { value:'', label:loading ? '正在读取正文…' : '选正文给搭档读…', disabled:true },
          ...paths.map(path=>({
            value:path, label:chapterLabel(path)+(path === shelf.unsaved ? ' · 请先保存' : ''),
            disabled:path === shelf.unsaved || chosen.has(path),
          })),
        ]}/>
      {paths.length>1 && (range || pages.length<Math.min(paths.length,pageCount)) &&
        <button type="button" disabled={loading} aria-expanded={!!range} onClick={()=>{
        warn('');
        setRange(range ? undefined : {start:paths[0],end:through ?? ''});
      }}>{range?'取消连选':pages.length?'再连选几章':'连选几章'}</button>}
      {!!pages.length && <small>仅这轮选读 · {pages.length} 章 · 共 {characters} 字符</small>}
      {reorder && <button type="button" disabled={loading} onClick={()=>{
        const sorted=[...pages].sort((a,b)=>compareNaturalPath(a.path,b.path));
        setUndo({sorted,original:pages});
        select(sorted);
      }}>按目录顺序排</button>}
      {undo && pages===undo.sorted && <button type="button" disabled={loading}
        onClick={()=>{select(undo.original);setUndo(undefined);}}>撤销排序</button>}
      {pages.length>1 && <button type="button" disabled={loading} onClick={()=>update([])}>全部移除</button>}
    </div>
    {range && <div className="idea-return">
      <div className="idea-row">
        <Select aria-label="从哪章开始" disabled={loading} collection="章节" entries={options} value={range.start}
          onChange={e=>adjust(e.target.value,range.end)}/>
        到
        <Select aria-label="读到哪章" disabled={loading} collection="章节" entries={end<0 ? [{value:'',label:'请选择末章',disabled:true},...options] : options} value={end<0?'':range.end}
          onChange={e=>adjust(range.start,e.target.value)}/>
        <button type="button" disabled={!!reason || loading} onClick={()=>void include(extra)}>
          {pages.length?'加上':'选入'} {extra.length} 章</button>
      </div>
      {!!overlap && <small>已选的 {overlap} 章留在原位，只在末尾加上新选的章节。</small>}
      <small>只选目录中可读的已保存正文，空章跳过。先在本机预览，发送时才交给搭档。讨论限 16 万字符，每章最多 1.2 万。</small>
      {reason && <div role="status">{longer ? '超过本轮 16 万字符。缩短范围后可以带着问题聊，也可以只听读者感受。' : reason}</div>}
      {longer && <div className="idea-row">
        <button type="button" disabled={loading} onClick={()=>void include(extra,undefined,'listen')}>
          {pages.length?'加上':'选入'} {extra.length} 章，只听感受</button>
        <small>只请读者来信，能选到 20 万字符。选好还要核对再发。用量和等待时间可能增加。</small>
      </div>}
      {reason===fit.problem && (fit.first || fit.last) && <div className="idea-row">
        <small>按已保存的正文估算。只调整起止，已选章节不动。</small>
        {fit.last && <button type="button" disabled={loading} onClick={()=>adjust(range.start,fit.last!)}>
          改到{chapterLabel(fit.last)}为止</button>}
        {fit.first && <button type="button" disabled={loading} onClick={()=>adjust(fit.first!,range.end)}>
          改从{chapterLabel(fit.first)}开始</button>}
      </div>}
    </div>}
    {shelf.find && <FindChapters key={JSON.stringify([shelf.unsaved, !!question])}
      question={question} find={shelf.find} pages={pages} chapters={shelf.chapters} omit={shelf.unsaved}
      attach={add} read={shelf.read} attachSet={refs=>include(refs.map(x=>x.path),new Map(refs.map(x=>[x.path,x.hash])))}
      wait={value=>{if(value)warn('');wait(value);}}/>}
    {pages.length>3 ? <details>
      <summary>核对选中的 {pages.length} 章 · {contiguous ?
        chapterLabel(pages[0].path)+' 至 '+chapterLabel(pages[pages.length-1].path) : '非连续选读'}</summary>
      {selected}
    </details> : selected}
    {characters>pageRoom && <small>这些正文会全篇发送，可能需要更长时间。可以展开核对，逐章移除。</small>}
    {problem && <div role="alert">{problem}</div>}
    {pages.length>0 && <small>下次不重发原稿。回复和摘记可能引用正文，可在讨论记录中停用这一轮。</small>}
  </div>;
}
