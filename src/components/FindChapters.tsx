import { useRef, useState } from 'react';
import { errorMessage } from '../lib/format';
import { pageCount, type IdeaPage } from '../shared/idea-pages';
import { discussionPageSize, phraseLimit, type DiscussionMatches, type DiscussionQuery } from '../shared/prior-phrases';
import { chapterLabel } from '../shared/work-scope';

interface Props {
  question: string;
  omit?: string;
  chapters: string[];
  pages: IdeaPage[];
  find(query: DiscussionQuery): Promise<DiscussionMatches>;
  wait(value: boolean): void;
  attach(path: string, hash: string): void;
}

type Order = DiscussionQuery['order'];
const orders: [Order, string][] = [['closest','按相似程度'],['oldest','先看早章'],['latest','先看近章']];

export function FindChapters({ question, find, chapters, pages, omit, wait, attach }: Props) {
  const [term, setTerm] = useState<string>();
  const [error, warn] = useState('');
  const [result, show] = useState<(DiscussionMatches & { order: Order; offset: number })>();
  const [busy, load] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  async function search(raw: string, order: Order = 'closest', offset = 0) {
    const text = raw.trim();
    warn('');
    setTerm(text.length <= phraseLimit ? text : '');
    if (text.length > phraseLimit || !/[\p{L}\p{N}]{2}/u.test(text)) {
      warn('写个名字、物件或一句话就行，最多 ' + phraseLimit + ' 个字符。');
      return;
    }
    load(true);
    wait(true);
    try {
      const found = await find({ text, order, offset, omit });
      show({ ...found, order, offset });
      if (list.current) list.current.scrollTop = 0;
    } catch (e) {
      show(undefined);
      warn(errorMessage(e));
    } finally {
      load(false);
      wait(false);
    }
  }
  if (term === undefined) return <div className="idea-row">
    <button onClick={()=>void search(question)}>按问题找章</button>
    <small>只在本机找原文，选中后才随问题发送。</small>
  </div>;
  return <section aria-label="按问题找章" className="idea-find">
    <div className="idea-row">
      <input aria-label="找章用的线索" value={term} placeholder="人名、物件或一句话" maxLength={phraseLimit}
        onChange={e=>{setTerm(e.target.value);show(undefined);warn('');}}
        onKeyDown={e=>{
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            void search(term);
          }
        }}/>
      <button onClick={()=>void search(term)}>{busy?'正在查找…':'重新找章'}</button>
      <button onClick={()=>{setTerm(undefined);show(undefined);warn('');}}>收起查找</button>
    </div>
    <small>只看本部保存稿，按相邻的字找，每章列一处。换线索不改下面的问题。选读会带上整章。</small>
    {error && <div role="alert">{error}</div>}
    {result && <>
      <div className="idea-row">
        {result.total>1 && orders.map(([key,title])=><button key={key} aria-pressed={result.order===key}
          onClick={()=>void search(term,key)}>{title}</button>)}
        <small role="status">{result.hits.length ? '第 '+(result.offset+1)+'–'+(result.offset+result.hits.length)+' 项，共 '+result.total+' 章'
          : '没找到相近的说法，试试当时的称呼。'}{result.skipped>0 && ' · '+result.skipped+' 章未保存或未能读取'}</small>
      </div>
      <div ref={list} className="idea-find-list">
        {result.hits.map(hit=>{
          const picked = pages.some(p=>p.path===hit.path);
          const available = chapters.includes(hit.path) && hit.path !== omit;
          return <article key={hit.path}>
            <div className="idea-row">
              <button onClick={()=>attach(hit.path,hit.hash)} disabled={picked || !available || pages.length>=pageCount}>
                {picked?'已选':available?'选读':'请重新查找'}{chapterLabel(hit.path)}
              </button>
              <small>保存版 {hit.hash.slice(0,12)}</small>
            </div>
            <p>{hit.before}<mark>{hit.quote}</mark>{hit.after}</p>
          </article>;
        })}
      </div>
      {result.total>discussionPageSize && <div className="idea-row">
        <button disabled={!result.offset} onClick={()=>void search(term,result.order,result.offset-discussionPageSize)}>上一组</button>
        <button disabled={result.offset+discussionPageSize>=result.total}
          onClick={()=>void search(term,result.order,result.offset+discussionPageSize)}>下一组</button>
      </div>}
    </>}
  </section>;
}
