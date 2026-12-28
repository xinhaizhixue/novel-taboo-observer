import { useState } from 'react';
import { marks, ranges, type IdeaBook } from '../shared/ideas';
import { startChoice, talkChoices, type TalkChoice } from '../shared/selected-talk';
import { ReadableWords } from './IdeaPreview';

function change(ids:string[],id:string) {
  return ids.includes(id) ? ids.filter(x=>x!==id) : [...ids,id];
}

export function SelectTalk({book,choice,set}:{
  book:IdeaBook;choice:TalkChoice;set(value:TalkChoice):void;
}) {
  const [term,find] = useState('');
  const [limit,more] = useState(5);
  const data = talkChoices(book,choice);
  if (!data) return <div className="idea-row">
    <button type="button" onClick={()=>set(startChoice(book))}>按现在的讨论重新挑</button>
  </div>;
  const { active, exchanges } = data;
  const matches = exchanges.filter(x=>[x.question,x.reply,x.next?.question].some(s=>s?.includes(term.trim()))).reverse();
  const excluded = active.filter(p=>!choice.pins.includes(p.id));
  return <div className="idea-handpick" role="group" aria-label="这次让写手读的原话">
    <small>只影响这一次写作。选一轮会带当时双方的原话和你紧接着说的话。后来改过主意，可以再选后来那轮。</small>
    {!!active.length && <details>
      <summary>这回带的标记 · {active.length - excluded.length} / {active.length}</summary>
      {active.map(p=><label key={p.id}>
        <input type="checkbox" checked={choice.pins.includes(p.id)}
          onChange={()=>set({...choice,pins:change(choice.pins,p.id)})}/>
        <span><small>{marks[p.kind]} · {p.scope==='person'?p.person:ranges[p.scope]}</small>
          <ReadableWords text={p.quote}/>{p.reason && <small>{p.reason}</small>}</span>
      </label>)}
      <small>没勾的这次不带，也不核销。会从原来那一轮隐去标记的原句，其他地方提过的内容请看预览。</small>
    </details>}
    {excluded.some(p=>p.kind==='keep'||p.kind==='avoid') &&
      <small role="status">这回有“已定”或“这条不走”的标记没带，请再看一眼。</small>}
    {!!exchanges.length && <>
      <input type="search" aria-label="回想当时怎么说的" placeholder="搜当时的话，比如「这里我特别喜欢」"
        value={term} onChange={e=>{find(e.target.value);more(5);}}/>
      <small role="status">{term.trim() ? '找到 '+matches.length+' 轮 · ' : ''}
        {choice.exchanges.length ? '选了第 '+exchanges.filter(r=>choice.exchanges.includes(r.id)).map(r=>r.index).join('、')+' 轮' : '还没选对话'}</small>
      {matches.slice(0,limit).map(r=><div className="idea-exchange" key={r.id}>
        <label>
          <input type="checkbox" aria-label={'带上第'+r.index+'轮原话'} checked={choice.exchanges.includes(r.id)}
            onChange={()=>set({...choice,exchanges:change(choice.exchanges,r.id)})}/>
          <span>第{r.index}轮　{r.question.slice(0,62)}{r.question.length>62?'…':''}</span>
        </label>
        <details><summary>{r.reply.slice(0,52)}{r.reply.length>52?'…':''}</summary>
          {r.source && <small>当时另看过材料，这次不会随对话附上。</small>}
          <div><ReadableWords text={r.question}/></div>
          <div><ReadableWords text={r.reply}/></div>
        </details>
        {r.next && <div className="idea-response">紧接着我说　<ReadableWords text={r.next.question}/></div>}
      </div>)}
      {matches.length>limit && <div className="idea-row">
        <button type="button" onClick={()=>more(limit+10)}>再往前看十轮</button>
      </div>}
    </>}
  </div>;
}
