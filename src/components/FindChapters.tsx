import { useLayoutEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/format';
import { pageCount, type IdeaFileReader, type IdeaPage, type IdeaReference } from '../shared/idea-pages';
import { ChapterMentions, MatchedChapters } from './ChapterMentions';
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
  read: IdeaFileReader;
  attachSet(refs:IdeaReference[]):void;
}

type Order = DiscussionQuery['order'];
type Search = Pick<DiscussionQuery, 'order' | 'exact' | 'text'> & { offset: number };
type Place = { query: Search; top: number };
const orders: [Order, string][] = [['closest','按相似程度'],['oldest','先看早章'],['latest','先看近章']];

function selectedPhrase(p: HTMLElement) {
  const s = p.ownerDocument.getSelection();
  if (!s || s.isCollapsed || s.rangeCount !== 1 || !p.contains(s.anchorNode) || !p.contains(s.focusNode)) return '';
  const text = s.toString().trim();
  // The ellipsis between visible pieces may stand for a masked remark.
  return text.length <= phraseLimit && !/[\r\n]| … /u.test(text) &&
    /[\p{L}\p{N}]/u.test(text) && p.textContent?.includes(text) ? text : '';
}

export function FindChapters({ question, find, chapters, pages, omit, wait, attach, read, attachSet }: Props) {
  const [term, setTerm] = useState<string>();
  const [error, warn] = useState('');
  const [result, show] = useState<DiscussionMatches & Place>();
  const [selected, select] = useState<{path: string; phrase: string}>();
  const [previous, remember] = useState<Place>();
  const [busy, load] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if (result && list.current) list.current.scrollTop = result.top;
  }, [result]);
  async function search(raw: string, order: Order = 'closest', offset = 0, exact?: true, top = 0) {
    if (busy) return;
    const text = raw.trim();
    warn('');
    select(undefined);
    setTerm(text.length <= phraseLimit ? text : '');
    if (text.length > phraseLimit || !(exact ? /[\p{L}\p{N}]/u : /[\p{L}\p{N}]{2}/u).test(text)) {
      show(undefined);
      warn('写个名字、物件或一句话就行，最多 ' + phraseLimit + ' 个字符。');
      return;
    }
    load(true);
    wait(true);
    try {
      const query: Search = { text, order, offset, ...(exact && { exact }) };
      const found = await find({ ...query, omit });
      show({ ...found, query, top });
    } catch (e) {
      show(undefined);
      warn(errorMessage(e));
    } finally {
      load(false);
      wait(false);
    }
  }
  function markPlace() {
    if (result) remember({query:result.query, top:list.current?.scrollTop ?? 0});
  }
  function follow(phrase: string) {
    if (!result?.query.exact || result.query.text !== phrase) markPlace();
    void search(phrase, 'oldest', 0, true);
  }
  function back() {
    if (!previous) return;
    const {text, order, offset, exact} = previous.query;
    // Fetch the saved versions again. No copy of old hits can be attached.
    void search(text, order, offset, exact, previous.top);
    remember(undefined);
  }
  const q = result?.query;
  if (term === undefined) return <div className="idea-row">
    <button onClick={()=>void search(question)}>按问题找章</button>
    <small>只在本机找原文，选中后才随问题发送。</small>
  </div>;
  return <section aria-label="按问题找章" className="idea-find">
    <div className="idea-row">
      <input aria-label="找章用的线索" value={term} placeholder="人名、物件或一句话" maxLength={phraseLimit}
        onChange={e=>{markPlace();setTerm(e.target.value);show(undefined);select(undefined);warn('');}}
        onKeyDown={e=>{
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            void search(term);
          }
        }}/>
      <button onClick={()=>void search(term)}>{busy?'正在查找…':'重新找章'}</button>
      <button type="button" onClick={()=>follow(term)}>逐字找章</button>
      {previous && <button type="button" onClick={back} title={previous.query.text}>返回上次查找</button>}
      <button onClick={()=>{setTerm(undefined);show(undefined);remember(undefined);select(undefined);warn('');}}>收起查找</button>
    </div>
    <small>只查本部保存稿，每章先列一处。可在下文圈出别称再找。换线索不改问题，选读会带上整章。</small>
    {error && <div role="alert">{error}</div>}
    {result && q && <>
      <div className="idea-row">
        {(result.total>1 || (q.exact && result.total>0)) && orders.map(([key,title])=>
          q.exact && key==='closest' ? null : <button key={key} aria-pressed={q.order===key}
            onClick={()=>void search(term,key,0,q.exact)}>{title}</button>)}
        <small role="status">{q.exact ? '逐字匹配，每章'+(q.order==='latest'?'末次':'首次')+' · ' : '按相邻字查找 · '}
          {result.hits.length ? '第 '+(q.offset+1)+'–'+(q.offset+result.hits.length)+' 项，共 '+result.total+' 章'
            : q.offset ? '这组结果已变化，请从头查找。' : q.exact ? '没找到这句原话，试试缩短线索。' : '没找到相近的说法，试试当时的称呼。'}
          {result.skipped>0 && ' · '+result.skipped+' 章未保存或未能读取'}</small>
      </div>
      {q.exact && result.literalPages?.length===result.total && <MatchedChapters key={'matches-'+JSON.stringify(q)}
        refs={result.literalPages} pages={pages} chapters={chapters} omit={omit} attach={attachSet} />}
      <div ref={list} className="idea-find-list" key={'chapters-'+JSON.stringify(q)}>
        {result.hits.map(hit=>{
          const picked = pages.some(p=>p.path===hit.path);
          const available = chapters.includes(hit.path) && hit.path !== omit;
          return <article key={JSON.stringify([hit.path,hit.hash])}>
            <div className="idea-row">
              <button onClick={()=>attach(hit.path,hit.hash)} disabled={picked || !available || pages.length>=pageCount}>
                {picked?'已选':available?'选读':'请重新查找'}{chapterLabel(hit.path)}
              </button>
              <small>保存版 {hit.hash.slice(0,12)}</small>
              {available && hit.occurrences && hit.occurrences>1 &&
                <ChapterMentions hit={hit} read={read} onMark={p=>select({path:hit.path,phrase:selectedPhrase(p)})}/>}
            </div>
            <p onMouseUp={e=>select({path:hit.path,phrase:selectedPhrase(e.currentTarget)})}
              onKeyUp={e=>select({path:hit.path,phrase:selectedPhrase(e.currentTarget)})}>
              {hit.before}<mark>{hit.quote}</mark>{hit.after}
            </p>
            {selected?.path===hit.path && selected.phrase && <div className="idea-row">
              <button type="button" onClick={()=>follow(selected.phrase)}>用所选原话再找</button>
              <small className="idea-find-phrase">“{selected.phrase}”</small>
            </div>}
          </article>;
        })}
      </div>
      {result.total>discussionPageSize && <div className="idea-row">
        <button disabled={!q.offset} onClick={()=>void search(term,q.order,q.offset-discussionPageSize,q.exact)}>上一组</button>
        <button disabled={q.offset+discussionPageSize>=result.total}
          onClick={()=>void search(term,q.order,q.offset+discussionPageSize,q.exact)}>下一组</button>
      </div>}
    </>}
  </section>;
}
