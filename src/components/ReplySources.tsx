import { useLayoutEffect, useRef, useState } from 'react';
import { checkReplyQuotes, replyQuotes, type ReplyCheck } from '../shared/reply-quotes';
import { chapterLabel } from '../shared/work-scope';
import { phraseLimit } from '../shared/prior-phrases';
import type { IdeaTurn } from '../shared/ideas';
import type { DiscussionShelf } from './IdeaPages';
import { errorMessage } from '../lib/format';

type Pages = NonNullable<IdeaTurn['pages']>;
export function ReplySources({reply, pages, shelf, wait, choose}:{
  reply:string; pages:Pages; shelf:DiscussionShelf; wait(busy:boolean):void;
  choose?(refs:Pages):void;
}) {
  const [result, show] = useState<ReplyCheck>();
  const [problem, warn] = useState('');
  const [loading, setLoading] = useState(false);
  const current = useRef<DiscussionShelf | undefined>(shelf);
  useLayoutEffect(()=>{
    current.current=shelf;
    return ()=>{current.current=undefined;};
  },[shelf]);
  const quotes=replyQuotes(reply);
  if (!quotes.length) return null;
  function available(s: DiscussionShelf | undefined, path:string) {
    return !!s && s.chapters.includes(path) && s.unsaved!==path;
  }
  async function check() {
    if (loading) return;
    wait(true);
    setLoading(true);
    warn('');
    show(undefined);
    try {
      const found=await checkReplyQuotes(quotes,pages,async path=>{
        const s=current.current;
        if (!s || !available(s,path)) throw Error();
        const file=await s.read(path);
        if (!available(current.current,path)) throw Error();
        return file;
      });
      show(found);
    } catch (e) {
      warn(errorMessage(e));
    } finally {
      setLoading(false);
      wait(false);
    }
  }
  const matched=result?.matches.filter(q=>q.hits.length);
  const missing=result?.matches.filter(q=>!q.hits.length);
  const checked=pages.length-(result?.skipped.length ?? 0);
  const stale=matched?.some(q=>q.hits.some(h=>!available(shelf,h.path) ||
    (shelf.version && shelf.version(h.path)!==h.hash)));
  return <div className="reply-sources">
    <button type="button" className="idea-subtle" disabled={loading} aria-expanded={!!result}
      onClick={()=>result ? show(undefined) : void check()}>
      {loading?'正在对照选读稿…':result?'收起原句':'核对引号里的话'}
    </button>
    {problem && <small role="alert">{problem}</small>}
    {result && <section aria-label="回答和当时的选读稿">
      <small>当时选读 {pages.length} 章，本机核对了 {checked} 章。只查引号里至少有四个字或数字、总长不超过 {phraseLimit} 字符的单行原话。每句话在每章只列首处。谁说的、话指什么，还得看前后文。</small>
      {!!result.skipped.length && <p>未核对 · {result.skipped.map(x=>chapterLabel(x.path)+'（'+x.issue+'）').join('、')}</p>}
      {stale ? <p role="alert">选读稿有变化，请重新核对。</p> :
        matched?.map(({quote,hits})=><div key={quote}>{hits.map(h=><div key={h.path}>
          <div className="idea-row">
            <small>{chapterLabel(h.path)} · 与选读同版 · {h.hash.slice(0,12)}</small>
            {choose && <button type="button" onClick={()=>choose(pages.filter(p=>p.path===h.path))}>
              选这章追问
            </button>}
          </div>
          <blockquote>{h.before}<mark>{quote}</mark>{h.after}</blockquote>
        </div>)}</div>)}
      {!stale && checked>0 && !!missing?.length && <details>
        <summary>没在已核对的稿里找到 · {missing.length} 句</summary>
        <small>可能是新想的、转述或标点有差异。</small>
        {missing.map(m=><p key={m.quote}>“{m.quote}”</p>)}
      </details>}
      <button type="button" className="text-action" onClick={()=>void check()}>重新核对引句</button>
    </section>}
  </div>;
}
