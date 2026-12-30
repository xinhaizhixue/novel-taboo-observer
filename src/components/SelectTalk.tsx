import { useRef, useState } from 'react';
import { canSendReason, marks, ranges, type IdeaBook } from '../shared/ideas';
import { startChoice, talkChoices, type TalkChoice } from '../shared/selected-talk';
import { ReadableWords } from './IdeaPreview';

function change(ids:string[],id:string) {
  return ids.includes(id) ? ids.filter(x=>x!==id) : [...ids,id];
}

function Answer({row,checked,quote,set}:{
  row:{index:number;question:string;reply:string;source:boolean};
  checked:boolean;quote?:string;set(value?:string):void;
}) {
  const reply = useRef<HTMLDivElement>(null);
  const name = '第'+row.index+'轮';
  function pick() {
    const s = window.getSelection();
    set(s && !s.isCollapsed && reply.current?.contains(s.anchorNode) && reply.current.contains(s.focusNode)
      ? s.toString().trim() : '');
  }
  return <>
    <details>
      <summary>{row.reply.slice(0,52)}{row.reply.length>52?'…':''}</summary>
      {row.source && <small>当时另看过材料，这次不会随对话附上。</small>}
      <div><ReadableWords text={row.question}/></div>
      <div ref={reply}><ReadableWords text={row.reply}/></div>
    </details>
    {checked && <div className="idea-response-choice">
      {quote===undefined ? <>
        <button type="button" aria-label={name+' 只摘一段回答'} onMouseDown={e=>e.preventDefault()} onClick={pick}>只摘一段回答</button>
        <small>可以先展开回答，划出想带的一段。</small>
      </> : <>
        <small>只带这段回答，可以粘贴连续的原话。你的话和标记仍按上面的选择带上。</small>
        <textarea aria-label={name+'回答节选'} rows={3} value={quote} onChange={e=>set(e.target.value)}/>
        <button type="button" aria-label={name+' 改带完整回答'} onClick={()=>set()}>改带完整回答</button>
      </>}
    </div>}
  </>;
}

export function SelectTalk({book,choice,set,fromReply}:{
  book:IdeaBook;choice:TalkChoice;set(value:TalkChoice):void;fromReply?:string;
}) {
  const [term,find] = useState('');
  const [limit,more] = useState(5);
  const [picked,onlyPicked] = useState(!!fromReply);
  const data = talkChoices(book,choice);
  if (!data) return <div className="idea-row">
    <button type="button" onClick={()=>set(startChoice(book))}>按现在的讨论重新挑</button>
  </div>;
  const { active, exchanges, reasonsOnly, omittedQuotes, pinReadings } = data;
  const sourcePins = choice.sourcePins ?? [];
  const skipFollowup = choice.skipFollowup ?? [];
  const selected = exchanges.filter(r=>choice.exchanges.includes(r.id));
  const extracts = choice.extracts ?? [];
  const matches = picked ? [...selected].reverse()
    : exchanges.filter(x=>[x.question,x.reply,x.next?.question].some(s=>s?.includes(term.trim()))).reverse();
  const excluded = active.filter(p=>!choice.pins.includes(p.id));
  return <div className="idea-handpick" role="group" aria-label="这次让写手读的原话">
    {fromReply && <small role="status">已摘第{book.turns.findIndex(t=>t.id===fromReply)+1}轮回答。请核对这次的选择，还没有交到写作页。</small>}
    <small>只影响这一次写作。选一轮会带当时双方的原话，默认也附上你紧接着说的话。后来改过主意，可以再选后来那轮。</small>
    {!!active.length && <details>
      <summary>这回带的标记 · {active.length - excluded.length} / {active.length}
        {omittedQuotes.size > 0 && ' · 有标记只带理由'}</summary>
      {active.map((p,i)=>{
        const reading = pinReadings.get(p.id);
        const resetSource = () => sourcePins.filter(id=>id!==p.id);
        return <div key={p.id}>
          <label>
            <input type="checkbox" checked={choice.pins.includes(p.id)}
              onChange={()=>set({...choice,pins:change(choice.pins,p.id),sourcePins:resetSource()})}/>
            <span><small>{marks[p.kind]} · {p.scope==='person'?p.person:ranges[p.scope]}</small>
              <ReadableWords text={p.quote}/>{p.reason && <small>{p.reason}</small>}</span>
          </label>
          {choice.pins.includes(p.id) && canSendReason(p) && <label className="idea-reason-only">
            <input type="checkbox" aria-label={'第'+(i+1)+'条标记只带喜欢的理由'} checked={reasonsOnly.has(p.id)}
              onChange={()=>set({...choice,reasonsOnly:change(choice.reasonsOnly??[],p.id),sourcePins:resetSource()})}/>
            <span>只带喜欢的理由，略去原话</span>
          </label>}
          {reading && (choice.exchanges.includes(p.turn)
            ? <small>已选第{reading.round}轮对话，写作页会列出当时读过的章节。</small>
            : <label className="idea-reason-only">
              <input type="checkbox" aria-label={'第'+(i+1)+'条标记在写作页列出章目'} checked={sourcePins.includes(p.id)}
                onChange={()=>set({...choice,sourcePins:change(sourcePins,p.id)})}/>
              <span>在写作页列出第{reading.round}轮{reading.excerptsOnly?'选段所在':'读过'}的 {reading.pages.length} 章
                <small>只列章目，要参考哪些章到写作页再勾。</small></span>
            </label>)}
        </div>;
      })}
      {omittedQuotes.size > 0 && <small role="status">选中的讨论里逐字相同的原句也会略去。理由里的细节和相似说法还在，请看下方预览。另选的正文和这次写作要求不变。</small>}
      <small>没勾的这次不带，也不核销。会从原来那一轮隐去标记的原句，其他地方提过的内容请看预览。</small>
    </details>}
    {excluded.some(p=>p.kind==='keep'||p.kind==='avoid') &&
      <small role="status">这回有“已定”或“这条不走”的标记没带，请再看一眼。</small>}
    {!!exchanges.length && <>
      {!picked && <input type="search" aria-label="回想当时怎么说的" placeholder="搜当时的话，比如「这里我特别喜欢」"
        value={term} onChange={e=>{find(e.target.value);more(5);}}/>}
      <small role="status">{!picked && term.trim() ? '找到 '+matches.length+' 轮 · ' : ''}
        {selected.length ? '选了第 '+selected.map(r=>r.index+(extracts.some(x=>x.turn===r.id)?'（节选）':'')).join('、')+' 轮' : '还没选对话'}</small>
      {(picked || !!selected.length) && <button type="button" onClick={()=>onlyPicked(!picked)}>{picked?'继续挑选':'只看选中的对话'}</button>}
      {(picked ? matches : matches.slice(0,limit)).map(r=><div className="idea-exchange" key={r.id}>
        <label>
          <input type="checkbox" aria-label={'带上第'+r.index+'轮原话'} checked={choice.exchanges.includes(r.id)}
            onChange={()=>set({...choice,exchanges:change(choice.exchanges,r.id),extracts:extracts.filter(x=>x.turn!==r.id),
              skipFollowup:skipFollowup.filter(id=>id!==r.id)})}/>
          <span>第{r.index}轮　{r.question.slice(0,62)}{r.question.length>62?'…':''}</span>
        </label>
        <Answer row={r} checked={choice.exchanges.includes(r.id)} quote={extracts.find(x=>x.turn===r.id)?.quote}
          set={quote=>set({...choice,extracts:[...extracts.filter(x=>x.turn!==r.id),...(quote===undefined?[]:[{turn:r.id,quote}])]})}/>
        {r.next && <>
          {choice.exchanges.includes(r.id) && (choice.exchanges.includes(r.next.id)
            ? <small>已另外选了第{r.next.index}轮，这句话随那一轮带上。</small>
            : <label className="idea-reason-only">
              <input type="checkbox" aria-label={'随第'+r.index+'轮附上第'+r.next.index+'轮我说的话'}
                checked={!skipFollowup.includes(r.id)}
                onChange={()=>set({...choice,skipFollowup:change(skipFollowup,r.id)})}/>
              <span>附上我紧接着说的话</span>
            </label>)}
          <div className="idea-response">紧接着我说　<ReadableWords text={r.next.question}/></div>
        </>}
      </div>)}
      {!picked && matches.length>limit && <div className="idea-row">
        <button type="button" onClick={()=>more(limit+10)}>再往前看十轮</button>
      </div>}
    </>}
  </div>;
}
