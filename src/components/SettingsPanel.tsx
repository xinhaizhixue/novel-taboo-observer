import { useEffect, useState } from 'react';
import { Select } from './Select';
import { AgentModelSettings, Connections } from './AgentModelSettings';
import { DEFAULT_SETTINGS } from '../shared/constants';
import { errorMessage } from '../lib/format';
import type { ProjectState, Settings, GitPolicy, AgentAdapterInfo } from '../shared/types';

type Appearance=Settings['appearance'];
interface Props {
  initialSection?: SettingsSection;
  project:ProjectState; settings:Settings; onChange(patch:Partial<Settings>):Promise<void>;
  onGitPolicy(policy:GitPolicy):Promise<void>; agents:AgentAdapterInfo[];
  onProjectHub():void; onDetect():Promise<AgentAdapterInfo[]>;
}
const tabs=['正文排版','保存与版本','写作与审阅','模型与连接','高级'] as const;
export type SettingsSection=typeof tabs[number];

function Choice<T extends string>({title,value,choices,change,note}:{title:string;value:T;choices:Record<T,string>;change(next:T):void;note?:string}){
  return <div className="preference"><div><b>{title}</b>{note&&<p>{note}</p>}</div>
    <Select value={value} aria-label={title} onChange={e=>change(e.target.value as T)}>
      {Object.entries(choices).map(([key,label])=><option value={key} key={key}>{String(label)}</option>)}
    </Select></div>;
}

function Switch({title,value,note,change}:{title:string;value:boolean;note:string;change(next:boolean):void}){
  return <label className="preference"><div><b>{title}</b><p>{note}</p></div>
    <input aria-label={title} type="checkbox" checked={value} onChange={e=>change(e.target.checked)}/></label>;
}

function Amount({title,value,unit,min,max,step=1,change}:{title:string;value:number;unit:string;min:number;max:number;step?:number;change(next:number):void}){
  const [draft,setDraft]=useState(String(value));
  useEffect(()=>setDraft(String(value)),[value]);
  const commit=()=>{
    const entered=Number(draft);
    const clamped=Number.isFinite(entered)&&draft.trim()?Math.max(min,Math.min(max,Math.round(entered/step)*step)):value;
    const next=Number(clamped.toFixed(2));
    setDraft(String(next));
    if(next!==value)change(next);
  };
  return <label className="preference"><b>{title}</b><span><input type="number" aria-label={title} value={draft} min={min} max={max} step={step}
    onChange={e=>setDraft(e.target.value)} onBlur={commit} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing)e.currentTarget.blur();}}/>{unit}</span></label>;
}

export function SettingsPanel({initialSection='正文排版',project,settings,onChange,onGitPolicy,agents,onProjectHub,onDetect}:Props){
  const [section,setSection]=useState<SettingsSection>(initialSection);
  const [error,setError]=useState('');
  const {appearance:look,autosave,observer,review,navigator,recovery}=settings;
  const save=(patch:Partial<Settings>)=>{setError('');void onChange(patch).catch(e=>setError(errorMessage(e)));};
  const style=(patch:Partial<Appearance>)=>save({appearance:{...look,...patch}});
  const observe=(patch:Partial<Settings['observer']>)=>save({observer:{...observer,...patch}});
  const frequency=(mode:Settings['observer']['mode'])=>{
    const values=mode==='low'?[45,350,180]:mode==='high'?[10,80,45]:[20,150,90];
    observe({mode,idleMs:values[0]*1000,changedCharacters:values[1],minimumIntervalMs:values[2]*1000});
  };
  return <div className="preferences page"><header><h2>设置</h2></header>
    <nav aria-label="设置分类">{tabs.map(name=><button key={name} aria-current={section===name?'page':undefined} onClick={()=>setSection(name)}>{name}</button>)}</nav>
    {error&&<div className="form-error" role="alert">{error}</div>}
    {section==='正文排版'&&<section aria-label="正文排版">
      <div className="text-sample">雨停了。檐角还在往下滴水，隔很久才有一声。<br/>她转过去，把门口那双鞋摆正。</div>
      <Choice title="正文字体" value={look.font} choices={{serif:'宋体',system:'系统黑体',kai:'楷体'}} change={font=>style({font})}/>
      <Choice title="稿纸" value={look.theme} choices={{paper:'暖白',white:'纯白',night:'夜读'}} change={theme=>style({theme})}/>
      <Amount title="字号" value={look.size} min={14} max={32} unit="像素" change={size=>style({size})}/>
      <Amount title="行距" value={look.leading} step={0.05} min={1.4} max={2.8} unit="倍" change={leading=>style({leading})}/>
      <Amount title="正文最大宽度" value={look.width} min={440} max={1080} step={20} unit="像素" change={width=>style({width})}/>
      <button onClick={()=>style(DEFAULT_SETTINGS.appearance)}>恢复默认排版</button>
    </section>}
    {section==='保存与版本'&&<section aria-label="保存与版本">
      <h3>这部作品</h3><p className="file-location">{project.root}</p>
      <button onClick={onProjectHub}>查看作品和回收站</button>
      <Choice title="创建版本" note="每次都由你核对文件并确认。日常保存只写入本机文件。" value={project.manifest.gitPolicy??'author-checkpoints'}
        choices={{'author-checkpoints':'可手动创建版本','local-only':'仅保存文件'}} change={policy=>void onGitPolicy(policy).catch(e=>setError(errorMessage(e)))}/>
      <h3>所有作品</h3>
      <Switch title="自动保存" value={autosave.enabled} note="停笔一段时间后自动保存。" change={enabled=>save({autosave:{...autosave,enabled}})}/>
      {autosave.enabled&&<Amount title="停笔后等待" value={autosave.delayMs/1000} min={1} max={120} unit="秒" change={seconds=>save({autosave:{...autosave,delayMs:seconds*1000}})}/>}
      <Switch title="切换时保存" value={autosave.saveOnBlur} note="切换章节、窗口或应用时保存。" change={saveOnBlur=>save({autosave:{...autosave,saveOnBlur}})}/>
      <p>每 {recovery.intervalMs/1000} 秒为有改动的稿件保留本地恢复点。普通恢复点最多保留 {recovery.retentionDays} 天，单部作品最多 {Math.round(recovery.perRepositoryBytes/1048576)} MB。可从编辑器上方的历史按钮找回。</p>
    </section>}
    {section==='写作与审阅'&&<section aria-label="写作与审阅">
      <h3>创作时的帮助</h3>
      <Choice title="给建议的方式" value={navigator.guidance} choices={{teaching:'多解释做法',companion:'一起推敲',free:'只答所问'}} change={guidance=>save({navigator:{...navigator,guidance}})}/>
      <Choice title="推演范围" value={navigator.planning} choices={{outline:'全书大纲',rolling:'近期剧情',exploratory:'边写边探索',managed:'给出完整方案'}} change={planning=>save({navigator:{...navigator,planning}})}/>
      <h3>审阅</h3>
      <Switch title="交稿后自动检查" value={review.afterWriter} note="续写、整章重写和按意见修订默认精读。每次写作可单独调整，关闭随写提醒仍会按本次选择检查。" change={afterWriter=>save({review:{...review,afterWriter}})}/>
      {review.afterWriter&&<>
        <Choice title="改一段或调整文句后" note="适用于选段和单章润色、扩写、压缩、对白调整。片段检查不计为整章审阅。" value={review.smallEdits}
          choices={{changes:'局部检查 · 1 次',full:'整章精读 · 2 次',manual:'由我自己读'}} change={smallEdits=>save({review:{...review,smallEdits}})}/>
        <Switch title="定期连读前章" value={review.autoSequence} note="按本书交给自动精读的不同章节累计。同章改多遍只计一章，关闭后仍可在审改页手动连读。" change={autoSequence=>save({review:{...review,autoSequence}})}/>
        {review.autoSequence&&<>
        <Amount title="每累计几章连读" value={review.sequenceEvery} min={1} max={50} unit="章" change={sequenceEvery=>save({review:{...review,sequenceEvery}})}/>
        <Amount title="每组连读上限" value={review.window} min={2} max={5} unit="章" change={window=>save({review:{...review,window}})}/>
        </>}
      </>}
      <Choice title="停笔时检查" note="默认仅在本机提醒。片段检查最多调用一次模型，整章精读会分别进行独立阅读和资料复核。" value={observer.mode==='manual'?'manual':observer.inline}
        choices={{local:'本机提醒',model:'模型检查改动片段',manual:'仅手动'}} change={inline=>observe(inline==='manual'?{mode:'manual'}:{inline,mode:observer.mode==='manual'?'standard':observer.mode})}/>
      {observer.inline==='model'&&observer.mode!=='manual'&&<Choice title="随写审阅频率" note="只在你开启本次会话的随写审阅后生效。" value={observer.mode} choices={{low:'少打扰',standard:'标准',high:'频繁'}} change={value=>frequency(value)}/>}
      {observer.inline==='model'&&observer.mode!=='manual'&&<details><summary>随写审阅的触发条件</summary>
        <Amount title="停笔等待" value={observer.idleMs/1000} min={5} max={300} unit="秒" change={seconds=>observe({idleMs:seconds*1000})}/>
        <Amount title="变动字数" value={observer.changedCharacters} min={20} max={2000} unit="字" change={changedCharacters=>observe({changedCharacters})}/>
        <Amount title="两次提醒的最小间隔" value={observer.minimumIntervalMs/1000} min={10} max={900} unit="秒" change={seconds=>observe({minimumIntervalMs:seconds*1000})}/>
        <Amount title="下次会话自动检查上限" value={observer.sessionSoftBudget} min={1} max={500} unit="次" change={sessionSoftBudget=>observe({sessionSoftBudget})}/>
      </details>}
    </section>}
    {section==='模型与连接'&&<>
      <Connections agents={agents} onDetect={onDetect}/>
      <section role="group" aria-label="审阅连接">
        <Choice title="审阅使用" note="任务开始前会检查连接，失败时保留原稿。" value={observer.adapter} choices={{codex:'Codex',claude:'Claude Code',traex:'TraeX'}} change={adapter=>observe({adapter})}/>
      </section>
      <AgentModelSettings settings={settings} agents={agents} onChange={onChange}/>
    </>}
    {section==='高级'&&<section aria-label="高级">
      <Switch title="显示通用写作对照" value={settings.evaluation.enabled} note="在写作方式中提供对照选项。只发本章与作者指令，沿用相同的模型和保存规则，用于比较实际写作收益。" change={enabled=>save({evaluation:{enabled}})}/>
    </section>}
  </div>;
}
