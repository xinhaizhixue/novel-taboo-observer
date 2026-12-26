import { Fragment, useEffect, useRef, useState } from 'react';
import { readLines, readingBlocks, type LineRef, type ReadingBlock } from '../shared/idea-lines';
import { chapterLabel } from '../shared/work-scope';
import { errorMessage } from '../lib/format';
import type { DiscussionShelf } from './IdeaPages';
import { ReadableWords } from './IdeaPreview';

type Props = {
  refs: LineRef[];
  shelf: DiscussionShelf;
  busy: boolean;
  question?: string;
  type(text:string): void;
  ask(question: string): void;
};

const starter = '我读到这儿有点拿不准。前面的事到这里变过吗？';

function MarkedPage({ block }: { block: ReadingBlock }) {
  const { text, start, selections } = block;
  return <p>
    {selections.map((point,i)=><Fragment key={point.start}>
      <ReadableWords text={text.slice(i ? selections[i-1].end-start : 0, point.start-start)}/>
      <mark>{text.slice(point.start-start,point.end-start)}</mark>
    </Fragment>)}
    <ReadableWords text={text.slice(selections.at(-1)!.end-start)}/>
  </p>;
}

// Keep both ordinary discussion drafts and marked answers out of this question.
// The host re-reads the same offsets and versions when the author sends it.
export function ReadLines({ refs, shelf, busy, question=starter, type, ask }: Props) {
  const [page, show] = useState<{refs:LineRef[]; lines:ReadingBlock[]}>();
  const [error, fail] = useState('');
  const stale = refs.some(r=>!shelf.chapters.includes(r.path) || shelf.unsaved===r.path);
  const saved = useRef(shelf);
  const lines = page?.refs===refs && !stale ? page.lines : undefined;
  useEffect(()=>{ saved.current=shelf; });
  useEffect(()=>{
    let live=true;
    fail('');
    show(undefined);
    if (!stale) void readLines(refs, path=>{
      if (!live || !saved.current.chapters.includes(path) || saved.current.unsaved===path)
        throw Error('选读的正文已变化。');
      return saved.current.read(path);
    }).then(readingBlocks).then(lines=>{
      if (live) show({refs,lines});
    },error=>{if(live)fail(errorMessage(error));});
    return ()=>{live=false;};
  },[refs,stale]);
  return <div className="idea-log idea-excerpts">
    <h3>从那时候读到这里</h3>
    <p>按书中次序排列。前后各带至多 110 个字符，遇到批注或章题就停。相连的片段放在一起，最后读到你选中的末字。</p>
    {stale || error ? <p role="alert">{stale?'有一处尚未保存或已移走，请重新查前文。':error}</p> :
      !lines ? <p role="status">正核对几处原文…</p> : <>
        {lines.map((line,i)=><section key={line.path+'-'+line.start}>
          <small>节选 {i+1} · {chapterLabel(line.path)}{line.selections.length>1?' · 共选 '+line.selections.length+' 处':''}{i===lines.length-1?' · 读到这里':''}　版本 {line.hash.slice(0,12)}</small>
          <MarkedPage block={line}/>
        </section>)}
        <fieldset disabled={busy}>
          <label>还想让搭档一起看看吗？
            <textarea value={question} maxLength={600} rows={3}
              aria-label="读到这里的问题" onChange={e=>type(e.target.value)}/>
          </label>
          <div className="idea-row">
            <button className="primary" disabled={!question.trim()} onClick={()=>ask(question.trim())}>
              只问这几处
            </button>
            <small>核对原文不发请求，提问用一次。</small>
          </div>
          <small>只给这几段和你的问题。回答留在本书讨论里，标记后才带走。不会改稿，也不算整章审阅。</small>
        </fieldset>
      </>}
  </div>;
}
