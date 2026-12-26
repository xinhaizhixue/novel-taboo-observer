import { useState } from 'react';
import { Modal } from '../Modal';
import { IdeaRoom, type Outline } from '../IdeaRoom';
import { Inbox } from './StudyPages';
import { seriesFromIdeas, type IdeasApi } from '../../shared/ideas';
import { parseBriefs, type StudyApi, type StudyStatus } from '../../shared/writing-study';
import { Select } from '../Select';

export function parseOutline(text:string):Outline {
  const [header,...parts] = text.replace(/\r\n?/g,'\n').trim().split('\n');
  const id=header.match(/^【讨论】([A-Za-z0-9_-]{1,28})$/)?.[1];
  const [lines,instructions,...extra]=parts.join('\n').split(/^【动笔】[ \t]*\n/m);
  const asks=lines.split(/^---[ \t]*$/m).map(x=>x.trim());
  if(!id || extra.length || !instructions?.trim() || asks.length>50 || asks.some(x=>!x || x.length>6000))
    throw Error('请核对讨论编号、逐轮输入及动笔要求。');
  parseBriefs(seriesFromIdeas(id,instructions,{text:'',oneTime:[],shortened:0,omitted:0}));
  return { id, lines:asks, instructions:instructions.trim() };
}

export function IdeaEntry({ api, ideas, onDone, close, defaultModel, defaultEffort }: {
  api:StudyApi; ideas:IdeasApi; onDone(s:StudyStatus,model:string,effort:'medium'|'high'):void; close():void;
  defaultModel:string; defaultEffort:'medium'|'high';
}) {
  const [code,change]=useState('');
  const [model,setModel]=useState(defaultModel);
  const [effort,setEffort]=useState(defaultEffort);
  const [open,go]=useState(false);
  const [outline,choose]=useState<Outline>();
  const [error,fail]=useState('');
  const valid=/^[A-Za-z0-9_-]{1,28}$/.test(code);
  if(open) return <IdeaRoom key={code} scope={{study:code}} name={code} api={ideas} outline={outline}
    model={model.trim()} effort={effort} onClose={close}
    onPrepare={async(intent,packet,way)=>{
      const raw=seriesFromIdeas(code,intent,packet);
      parseBriefs(raw);
      const label={traces:'讨论原话',map:'讨论摘记',chosen:'作者标记'}[way];
      const next=await api.register(code+' · '+label,raw);
      onDone(next,model.trim(),effort);
      return true;
    }}
  />;
  return <Modal title="独立讨论" onClose={close}>
    <p>输入本机讨论编号就能接着聊。每轮均须确认发送，封存试写时可以核对谈话内容。</p>
    <label>讨论编号<input maxLength={28} value={code} placeholder="字母、数字、横线或下划线"
      onChange={e=>{choose(undefined);change(e.target.value);}}/></label>
    <div className="idea-row">
      <label>Codex CLI<input aria-label="讨论模型" value={model} onChange={e=>setModel(e.target.value)}/></label>
      <Select aria-label="讨论推理力度" value={effort} onChange={e=>setEffort(e.target.value==='high'?'high':'medium')}>
        <option value="medium">适中</option><option value="high">深入</option>
      </Select>
    </div>
    <p>也可选入预先写好的提纲。第一行用【讨论】加编号，各轮间用单独一行 --- 分隔，另起一行写【动笔】再写各章要求。</p>
    <Inbox kind="brief" disabled={false} inbox={api.inbox} onSelect={raw=>{
      try {const plan=parseOutline(raw);choose(plan);change(plan.id);fail('');}
      catch(e){choose(undefined);change('');fail((e as Error).message);}
    }}/>
    {error && <p role="alert">{error}</p>}
    {outline && <div><p>已选 {outline.id} · {outline.lines.length} 轮。首句　{outline.lines[0]}</p>
      <details><summary>其余输入及动笔要求</summary>
        {outline.lines.slice(1).map((s,i)=><p key={i}>{s}</p>)}<p>{outline.instructions}</p>
      </details>
    </div>}
    <div className="modal-actions"><button disabled={!valid || !model.trim()} className="primary" onClick={()=>go(true)}>打开讨论</button></div>
  </Modal>;
}
