import { useEffect, useLayoutEffect, useState, useRef } from 'react';
import { ArrowRight, MessageCircle, SendHorizonal } from 'lucide-react';
import { Modal } from './Modal';
import { IdeaPages, type DiscussionShelf } from './IdeaPages';
import { ReadLines } from './ReadLines';
import { locationOf, type LineRef } from '../shared/idea-lines';
import { discussionRoom, resolvePages, type IdeaPage } from '../shared/idea-pages';
import { chapterLabel } from '../shared/work-scope';
import type { DiscussionLocation } from '../lib/writing-resume';
import { pendingKey, openQuestion, storeQuestion, type QuestionDraft } from '../lib/idea-draft';
import type { DirectionExcerpt } from '../shared/direction-notes';
import { Choose, Pins, QuoteEditor, Talk } from './IdeaNotes';
import { TryIdea } from './TryIdea';
import { ReadBesideIdea } from './ReadBesideIdea';
import { PracticeInChapter } from './PracticeInChapter';
import { practiceInBook, practiceTradeoff, type PracticePair } from '../shared/try-in-chapter';
import { IdeaPreview, ReadableWords } from './IdeaPreview';
import { showPoint } from './PointToReply';
import { SelectTalk } from './SelectTalk';
import { excerptChoice, pickedReadings, selectedTalk, startChoice, type TalkChoice, type TalkReading } from '../shared/selected-talk';
import { homeIdea, setHomeIdea, visibleIdea, type RevisitIdea } from './IdeaOnReturn';
import { CarryDiscussion, KeepWords, rememberMode } from './KeepWords';
import { errorMessage } from '../lib/format';
import {
  approaches, ways, ideaPacket, discussionMaterial, defaultScene, planningRequest, isLetter, isPractice, latestDoubt, type Bookmark, type IdeaAction, type Approach, type IdeaMode,
  repliesBefore, type IdeaPacket, type IdeaScope, type IdeaState, type IdeasApi,
} from '../shared/ideas';
import './idea-room.css';

export interface Outline {
  id: string;
  lines: string[];
  instructions: string;
}

export type ParkedTalk = { id:string; state:'waiting'|'reply'|'check' };
type Props = {
  parked?: ParkedTalk;
  onPark?(turn: ParkedTalk): void;
  scope: IdeaScope;
  api: IdeasApi;
  name: string;
  seed?: string;
  revisit?: RevisitIdea;
  direction?: DirectionExcerpt;
  model: string;
  effort: 'high' | 'medium';
  outline?: Outline;
  /** End of the open chapter. Neither it nor a selected line is attached automatically. */
  passage?: string;
  practice?: string | null;
  excerpts?: LineRef[];
  shelf?: DiscussionShelf;
  onClose(): void;
  onOwn?(): void;
  location?: DiscussionLocation;
  onRetarget?(chapter:string): void;
  onPlan?(text:string): Promise<boolean>;
  onPrepare(intent:string, packet:IdeaPacket, mode:IdeaMode, readings?:TalkReading[]): Promise<boolean>;
  onReread?(pair: PracticePair): Promise<void>;
};

function savedText(key: string) {
  try { return localStorage.getItem(key) ?? ''; } catch { return ''; }
}
function preview(book: IdeaState, mode: IdeaMode, intent: string, choice?:TalkChoice) {
  try { return { packet: choice ? selectedTalk(book,choice) : ideaPacket(book,mode,true,undefined,intent) }; }
  catch(error) { return { error: errorMessage(error) }; }
}
type Page = 'talk' | 'notes' | 'write' | 'excerpts';
const tabs = { talk:'讨论', notes:'标记和线索', write:'准备动笔' };
const tryMiddle='开头这件事过去以后，谁还会去做什么？试给我看中间最值得写的一场。要是写不长，也直说。';

export function IdeaRoom(props: Props) {
  const { api, scope, onClose, model, effort, outline } = props;
  const study = 'study' in scope;
  const key = pendingKey(scope);
  const [lines, setLines] = useState(()=>!study && props.shelf ? props.excerpts : undefined);
  const [lineDrafts, typeLine] = useState<Record<string,string>>({});
  const reading = JSON.stringify(lines?.map(locationOf));
  const [page, view] = useState<Page>(lines ? 'excerpts' : 'talk');
  const [book,set] = useState<IdeaState>();
  const [home,leave] = useState(()=>homeIdea(scope));
  const [question,setQuestion] = useState(()=>openQuestion(savedText(key), study ? undefined : props.direction, tryMiddle));
  const {input, angle, direction, pages, resume, checkRoute, broken, fromPages} = question;
  const composer = useRef<HTMLTextAreaElement>(null);
  const canStartFresh = !study && !!props.shelf && !!pages.length && !direction && angle!=='learn';
  const [putAside, dismissPractice] = useState(false);
  const fromEditor = !study && props.practice !== undefined;
  const practiceInput = fromEditor && props.practice
    ? (input ? input + '\n\n' : '') + '我想聊的原文\n' + props.practice : '';
  const [intent,write] = useState(()=>savedText(key+'.write') || outline?.instructions || defaultScene);
  const [mode,selectMode] = useState<IdeaMode>(()=> study ? 'traces' : rememberMode(savedText(key+'.mode')));
  const [picked,pick] = useState<TalkChoice>();
  const [fromReply,showExcerpt] = useState<string>();
  const choice = study ? undefined : picked;
  const [problem,fail] = useState('');
  const [warning,warn] = useState('');
  const [pin,mark] = useState<Bookmark>();
  const [beside,compare] = useState<Bookmark>();
  const [practice, previewPractice] = useState<{ pair: PracticePair; tradeoff?: string; revision: string }>();
  const [probing, previewDoubt] = useState<string>();
  const [branch, tryPin] = useState('');
  const [unsentTry, recoverTry] = useState('');
  const [busy,lock] = useState(false);
  const [loading, load] = useState(false);
  const currentShelf = useRef<Props['shelf']>(props.shelf);
  const visibleQuestion = useRef<QuestionDraft | undefined>(undefined);
  useLayoutEffect(()=>{
    currentShelf.current=props.shelf;
    visibleQuestion.current=question;
    return ()=>{currentShelf.current=undefined;visibleQuestion.current=undefined;};
  });
  const stale = pages.some(p=>p.path===props.shelf?.unsaved || !props.shelf?.chapters.includes(p.path));
  const letterOnly = pages.reduce((n,p)=>n+p.text.length,0)>discussionRoom;
  const [pending,wait] = useState(false);
  const [stopping,stop] = useState(false);
  const [filter,search] = useState('');
  const [show,showMore] = useState(5);
  const [anchor,locate] = useState('');
  const latest = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const stable = useRef({api,scope});
  const operation = useRef(false);
  const active = busy || loading || !!book?.working;
  const asking = pending || !!book?.working;
  const save = (name:string, value:string) => {
    try {
      if (value) localStorage.setItem(name,value); else localStorage.removeItem(name);
      warn('');
    } catch { warn('本机暂时无法保存未发送的输入，请先留存。'); }
  };
  function edit(change: Partial<QuestionDraft>) {
    if(visibleQuestion.current!==question)return;
    const next = {...question, ...change};
    setQuestion(next);
    save(key,study && next.angle!=='free' ? next.input : storeQuestion(next));
  }
  const draft = (input:string)=>edit({input});
  const selectPages = (pages:IdeaPage[])=>edit({pages, resume:[]});
  async function recoverPages(refs = resume) {
    if (active || !refs.length || pages.length || !props.shelf || study || operation.current) return;
    if (resume.length && refs!==resume) return;
    operation.current=true;load(true);fail('');
    const available = () => refs.every(({path}) => currentShelf.current?.chapters.includes(path)
      && currentShelf.current.unsaved !== path);
    try {
      if (!available()) throw Error('上次选读的章节已移走或尚未保存，请先核对。');
      const checked = await resolvePages(refs, path=>{
        if (!currentShelf.current || !available() || visibleQuestion.current!==question)
          throw Error('讨论或作品已切换，请重新核对。');
        return currentShelf.current.read(path);
      },'listen');
      if (!available() || visibleQuestion.current!==question) throw Error('选读已变化，请重新核对。');
      selectPages(checked);
    } catch(e) {
      fail(errorMessage(e));
    } finally {
      operation.current=false;load(false);
    }
  }
  function instruction(value:string) {
    write(value);
    save(key+'.write',value);
  }
  const [reload,retry] = useState(0);
  useEffect(()=>{
    let dead=false;
    const {api,scope}=stable.current;
    void api.read(scope).then(b=>{
      if(dead)return;
      set(b);
      fail('');
      if (!study && props.revisit) {
        const {id,revision,beside} = props.revisit;
        const spot = visibleIdea(b,id);
        if (b.revision !== revision || homeIdea(scope) !== id || !spot) {
          fail('这条标记或讨论已变化，请重新核对。');
        } else {
          showMore(b.turns.length);
          locate(spot.turn.id);
          if (beside && props.shelf?.chapters.length) compare(spot.pin);
        }
      }
      const seed=props.seed;
      if(!fromEditor && !b.turns.length && seed && !props.direction && !savedText(key))
        setQuestion(q=>({...q,input:seed}));
    }).catch(e=>{if(!dead)fail(errorMessage(e));});
    return ()=>{dead=true;};
  },[reload]);
  useEffect(()=>{
    if (!asking) return;
    let dead=false, reading=false;
    const {api,scope}=stable.current;
    const timer=window.setInterval(()=>{
      if(reading)return;
      reading=true;
      void api.read(scope).then(b=>{
        if (!dead && (b.working || !pending))
          set(old=>old?.revision===b.revision && old.working===b.working ? old : b);
      }).catch(e=>{if(!dead)fail(errorMessage(e));}).finally(()=>{reading=false;});
    },1400);
    return ()=>{dead=true;window.clearInterval(timer);};
  },[asking,pending]);
  useEffect(()=>{
    const panel = log.current;
    if(page!=='talk' || !book || !panel) return;
    const target = anchor
      ? Array.from(panel.querySelectorAll<HTMLElement>('[data-turn]')).find(t => t.dataset.turn === anchor)
      : latest.current;
    // Scrolling the entire dialog hides the tabs and search on small screens.
    if (target) panel.scrollTop += target.getBoundingClientRect().top - panel.getBoundingClientRect().top;
  },[page,anchor,book?.turns.length,book?.working,!!props.parked]);
  useEffect(()=>{
    const turn=props.parked;
    if(turn?.state!=='waiting' || asking || !book)return;
    // Only this saved turn can light up the reply. An older answer is not proof.
    const reply=book.turns.find(t=>t.id===turn.id)?.answer;
    props.onPark?.({...turn,state:reply?'reply':'check'});
  },[asking,book,props.parked,props.onPark]);
  async function submit(action:IdeaAction) {
    if(!book||operation.current||book.working)return false;
    operation.current=true;lock(true);fail('');
    const ask=action.type==='ask'||action.type==='listen'||action.type==='crossread'||action.type==='probe';
    if(ask){wait(true);stop(false);locate('');search('');}
    try {
      const next=await api.change(scope,book.revision,action);
      set(next);
      if(action.type==='probe'){
        previewDoubt(undefined);
      } else if(action.type==='crossread'){
        view('talk');
      } else if(action.type==='listen'){
        if(next.turns.at(-1)?.answer)selectPages([]);
      } else if(action.type==='ask' && !action.tryPin && next.turns.at(-1)?.answer){
        edit({input:'', pages:[], resume:[], fromPages:undefined, direction:undefined, point:undefined, checkRoute:false, angle:direction ? 'talk' : angle});
      }
      return true;
    } catch(e){
      fail(errorMessage(e));
      try { set(await api.read(scope)); } catch { /* Preserve the visible draft and error. */ }
      return false;
    } finally {
      operation.current=false;lock(false);wait(false);stop(false);
    }
  }
  async function cancel() {
    if(!book?.working)return;
    stop(true);
    try{ await api.stop(scope,book.working); }
    catch(e){fail(errorMessage(e));stop(false);}
  }
  async function prepare(packet:IdeaPacket, plan=false) {
    if(!book || operation.current || active)return;
    operation.current=true;lock(true);fail('');
    let transferred=false;
    try {
      const current=await api.read(scope);
      if(current.working || current.revision!==book.revision)throw Error('讨论已变动。请先重新打开，核对要带的内容。');
      const readings=choice && !study ? pickedReadings(current,choice) : [];
      const ok=plan ? await props.onPlan?.(planningRequest(intent,packet.text)) :
        readings.length ? await props.onPrepare(intent.trim(),packet,'chosen',readings) :
        await props.onPrepare(intent.trim(), packet, choice ? 'chosen' : mode);
      if(!ok){fail('准备没有完成，内容仍在这里。请检查当前章节和未保存的修改。');return;}
      transferred=true;
      if(!plan) save(key+'.write','');
      if(packet.oneTime.length && !plan) set(await api.change(scope,book.revision,{type:'used',ids:packet.oneTime}));
      onClose();
    }catch(e){
      fail((transferred ? '已经交到写作页，单次标记未能暂停，请在标记页核对。' : '')+errorMessage(e));
    }finally{operation.current=false;lock(false);}
  }
  if(props.parked)return null;
  const {packet,error} = book && page==='write' ? preview(book,mode,intent.trim(),choice) : {packet:undefined,error:''};
  const entries=book?.turns.filter(t=>!filter.trim()||[t.author,t.answer?.reply,...(t.answer?.clues||[]).map(c=>c.text)].some(s=>s?.includes(filter.trim())))??[];
  const doubt = book && !study && !filter.trim() && page === 'talk' ? latestDoubt(book) : undefined;
  const priorPages = doubt && props.shelf ? book?.turns.at(-1)?.pages : undefined;
  const priorUnavailable = priorPages?.some(p=>p.path===props.shelf?.unsaved || !props.shelf?.chapters.includes(p.path));
  const nextLine = outline && book && outline.lines[book.turns.filter(t=>t.answer).length];
  const matches = !outline || !book || book.turns.filter(t=>t.answer).every((t,i)=>t.author===outline.lines[i]);
  const labels = study ? '封存到试写集' : '带到写作页';
  const place = study ? undefined : props.location;
  const moved = place?.kind==='moved' ? place : undefined;
  const next = moved?.next;
  const priorReply = typeof fromPages==='object';
  const listening = fromPages==='author' || priorReply;
  const outgoing = book && page==='talk' ? previewDiscussion(book,input.trim(),fromPages) : undefined;
  const pointing = book && page==='talk' && question.point ? showPoint(book,question.point) : undefined;
  const canPoint = !study && !direction && !fromPages && angle!=='learn' && !broken;
  const pointProblem = pointing && (pointing.error || (!canPoint && '想就这句聊，请先回到普通讨论，不带走法或练笔。'));
  return <Modal title={'聊个想法 · '+props.name} locked={active || !!pin || !!branch || !!beside || !!practice} onClose={onClose}>
    <section className="idea-room">
      <nav className="idea-row" aria-label="这本书的讨论">
        {Object.entries(tabs).map(([id,text])=>
          <button key={id} disabled={active} aria-pressed={id===page} onClick={()=>{view(id as Page);fail('');}}>{text}</button>)}
        {lines && <button disabled={active} aria-pressed={page==='excerpts'}
          onClick={()=>{view('excerpts');fail('');}}>原句对读</button>}
        <small>仅本机 · {book?.turns.length??0} 轮</small>
      </nav>
      {problem && <div role="alert">{problem} {!book && <button onClick={()=>retry(x=>x+1)}>重新读取</button>}</div>}
      {unsentTry && <div className="idea-page">
        <details><summary>单独推演未能确认 · 刚才的问题</summary><p>{unsentTry}</p></details>
        <button onClick={()=>recoverTry('')}>关闭提示</button>
      </div>}
      {warning && <p role="alert">{warning}</p>}
      {!book && !problem && <p>正在找上次聊到的地方…</p>}
      {book && lines && props.shelf && !study && page==='excerpts' && <>
        <ReadLines refs={lines} shelf={props.shelf} busy={active}
          question={lineDrafts[reading]} type={text=>typeLine(drafts=>({...drafts,[reading]:text}))}
          ask={author=>void submit({type:'crossread',author,excerpts:lines,model,effort})}/>
        {asking && <div className="idea-row" role="status">正在对照原句…
          <button disabled={!book.working||stopping} onClick={()=>void cancel()}>{stopping?'正在停下':'停止讨论'}</button>
        </div>}
      </>}
      {book && page==='talk' && <>
        {book.turns.length>2 && <div className="idea-row">
          <input type="search" aria-label="找以前说过的话" value={filter} placeholder="找以前说过的话" onChange={e=>{search(e.target.value);locate('');}}/>
          {!!filter && <small>找到 {entries.length} 轮</small>}
        </div>}
        <div className="idea-log" ref={log} tabIndex={0} aria-label="讨论记录">
          <fieldset disabled={active}>
            {!book.turns.length && <div className="idea-empty"><MessageCircle size={23}/><h3>从你最想看到的那一刻说起</h3>
              <p>只想到了结局，或是有个人怎么也想不明白，都可以聊。说不清时，也可以让我先试两种写法。</p></div>}
            {entries.length>show && <button onClick={()=>showMore(n=>n+10)}>往前看 · 还有 {entries.length-show} 轮</button>}
            {entries.slice(-show).map(t=><div key={t.id} data-turn={t.id} ref={t===entries.at(-1)?latest:undefined}>
              <Talk turn={t} submit={submit} mark={mark} restore={input?undefined:draft}
                logBook={book}
                pointer={canPoint && !pointing ? {book,pick:point=>{
                  edit({point});
                  composer.current?.focus();
                },excerpt:point=>{
                  pick(excerptChoice(book,point,choice));
                  showExcerpt(point.turn);
                  view('write');fail('');
                }} : undefined}
                revisitPages={!study && props.shelf && !resume.length && !pages.length ? recoverPages : undefined}
                lookup={!study && props.shelf ? {shelf:props.shelf, wait:load} : undefined}
                revisitLines={!study && props.shelf ? refs=>{
                  if (t.problem) {
                    const which = JSON.stringify(refs.map(locationOf));
                    typeLine(drafts=>({[which]:t.author,...drafts}));
                  }
                  setLines(refs);view('excerpts');fail('');
                } : undefined}/>
              {!study && props.shelf && practiceInBook(book, t) &&
                <button onClick={() => {
                  const pair = practiceInBook(book, t);
                  if (pair) previewPractice({ pair, tradeoff: practiceTradeoff(book,t), revision: book.revision });
                }}>把试笔放回原章读</button>}
              {doubt?.turn === t.id && <div className="idea-doubt">
                {!doubt.basis && <><small>搭档还有个疑问</small><p>{doubt.text}</p></>}
                {probing === book.revision ? <>
                  {doubt.basis && <><small>先让故事里的人照自己的打算试试</small><p>{doubt.text}</p></>}
                  <small>用一次 Codex 请求。带上{doubt.basis ? '这条设想' : '这个疑问'}和下方的讨论与标记，不发输入框、这次选读的正文或另外选的走法。推演可以接着聊，只有标记的句子才随写作带走。</small>
                  <IdeaPreview title="看看这回带的讨论和标记" {...previewDiscussion(book,doubt.text)}/>
                  {!!priorPages?.length && <>
                    <details>
                      <summary>选择对照时另附上轮原稿 · {priorPages.length} 章 · {priorPages.reduce((n,p)=>n+p.characters,0)} 字符</summary>
                      {priorPages.map(p=><div key={p.path}><small>{chapterLabel(p.path)} · {p.characters} 字符 · {p.hash.slice(0,12)}</small></div>)}
                    </details>
                    {priorUnavailable && <small role="status">上轮读过的章节已移走或有未保存的修改，暂时不能对照。</small>}
                  </>}
                  <div className="idea-row">
                    <button className="primary" onClick={()=>void submit({type:'probe',turn:t.id,model,effort,
                      ...(doubt.basis ? {basis:doubt.basis} : {})})}>{priorPages?.length?'只按讨论推演':'请搭档推演一次'}</button>
                    {!!priorPages?.length && <button disabled={priorUnavailable} onClick={()=>void submit({
                      type:'probe',turn:t.id,model,effort,reread:true,...(doubt.basis ? {basis:doubt.basis} : {}),
                    })}>对照上轮 {priorPages.length} 章推演</button>}
                    <button onClick={()=>previewDoubt(undefined)}>先放放</button>
                  </div>
                </> : <button onClick={()=>previewDoubt(book.revision)}>{doubt.basis ? '这条路走得通吗' : '再想一步'}</button>}
              </div>}
            </div>)}
          </fieldset>
        </div>
        {asking && <div className="idea-row" role="status">
          正在想这一回的事，原话会保留。
          {!study && !branch && !pin && !beside && !practice && !stopping && book.working && props.onPark &&
            <><button onClick={()=>props.onPark?.({id:book.working!,state:'waiting'})}>先回工作台</button>
              <small>讨论会继续，回复到达后从底栏查看。</small></>}
          <button disabled={!book.working||stopping} onClick={()=>void cancel()}>{stopping?'正在停下':'停止讨论'}</button>
        </div>}
        <fieldset className="idea-compose" disabled={active}>
          {nextLine && <button onClick={()=>draft(nextLine)} disabled={!!input}>填入提纲第 {book.turns.filter(t=>t.answer).length+1} 句</button>}
          {!matches && <p role="alert">实际讨论与选入的提纲有差异，请先核对。</p>}
          {direction && <div className="idea-page">
            <details><summary>{direction.text.split('\n')[0]} · 仅本轮，不改变选择</summary><p>{direction.text}</p></details>
            <button onClick={()=>{
              edit({direction:undefined,checkRoute:false,input:input===tryMiddle?'':input,angle:angle==='middle'?'talk':angle});
            }}>移除这条走法</button>
          </div>}
          {checkRoute && <div className="idea-row">
            {direction ? '有上次没发的问题。要和眼前这条走法一起聊吗？' : '上次的问题另带了一条走法。这次没有附上。'}
            <button onClick={()=>edit({checkRoute:false})}>{direction?'一起聊':'这次不带走法'}</button>
          </div>}
          {broken && <div role="alert">
            上次的暂存不完整，请核对输入和选读的正文。
            <button onClick={()=>edit({broken:false})}>已核对</button>
          </div>}
          {!!resume.length && <div className="idea-return">
            <p>上次选过{resume.map(p=>'《'+chapterLabel(p.path)+'》').join('、')}。这次还没带上。</p>
            <div className="idea-row">
              {props.shelf && !study && <button onClick={()=>void recoverPages()}>核对版本并放回选读</button>}
              <button onClick={()=>{selectPages([]);fail('');}}>放下上次的选读</button>
              <small>只在本机核对，不会发送。</small>
            </div>
          </div>}
          {!study && !resume.length && props.shelf && (!!props.shelf.chapters.length || !!pages.length) &&
            <IdeaPages shelf={props.shelf} pages={pages} select={selectPages} wait={load} question={input}/>}
          {stale && <div role="alert">选中的章节未保存或已移走。请先移除它。</div>}
          {letterOnly && <div role="status">超过 16 万字符，只能听读者感受。想带着问题聊，请先移除一些章节。</div>}
          {!study && props.shelf && pages.length>0 && !stale && <div className="idea-row">
            <button onClick={()=>{
              const [page,...rest]=pages.map(({path,hash})=>({path,hash}));
              void submit({type:'listen',page,...(rest.length ? {rest} : {}),model,effort});
            }}>只读{pages.length===1 ? '这一章' : '这 '+pages.length+' 章'}，听听感受</button>
            <small>用一次 Codex 请求。{pages.length>1 && '按当前预览顺序连读。'}只给正文，不发讨论、标记或输入框里的话。来信可以接着聊，标记后才交给写作。</small>
          </div>}
          {fromEditor && !putAside && <div className="idea-return">
            {practiceInput ? <>
              <p>刚才圈的原文还没放进问题</p>
              <blockquote className="practice-quote">{props.practice}</blockquote>
              <div className="idea-row">
                <button disabled={practiceInput.length>6000} onClick={()=>{
                  edit({input:practiceInput,angle:'learn'});
                  dismissPractice(true);
                }}>放进问题，聊聊写法</button>
                <button onClick={()=>dismissPractice(true)}>不带这段</button>
              </div>
              <small>{practiceInput.length>6000 ? '放不下了，请先缩短问题。' :
                '原文会接在问题后，和问题一起暂存在本机。可以改好再发，原稿不动。'}</small>
            </> : <p role="alert">选段所在的稿件有变化，请回到正文重新选择。</p>}
          </div>}
          {angle==='learn' && <small>贴几句自己写的，或选读正文。搭档可以拿一处试笔说说得失，不动原稿。{!study && props.shelf && '选读正文后，原句能定位时还可以把试笔放回原章读。'}这轮问答可以接着聊，通常只带你标记的字句去写作和推演。</small>}
          {pointing && <div className="idea-point" role="group" aria-label="这次指的原话">
            <div className="idea-row">
              <strong>{pointing.position ? '指给搭档看 · 第'+pointing.position.round+'轮' : '上回选的原话'}</strong>
              <button type="button" onClick={()=>edit({point:undefined})}>不带这句</button>
            </div>
            {pointing.quote && <blockquote><ReadableWords text={pointing.quote}/></blockquote>}
            {pointProblem ? <small role="alert">{pointProblem}</small> :
              <small>只在这次提问里指明，不会替你标记。问答仍会留在讨论里。</small>}
          </div>}
          <textarea ref={composer} aria-label="这次我想聊" maxLength={6000} rows={3} placeholder={angle==='learn' ? '我写到这儿总想快点跳过去，这一段要多留一会儿吗？' : '我有个想法，还不知道能不能写成长篇……'}
            value={input} onChange={e=>draft(e.target.value)}/>
          <div className="idea-row">
            <Choose<Approach> title="这次怎么聊" options={approaches} value={angle} set={angle=>edit({angle})}/>
            {!fromEditor && props.passage && <button disabled={input.length+props.passage.length+12>6000}
              onClick={()=>draft((input?input+'\n\n':'')+'我想聊的原文\n'+props.passage)}>附上章尾 · 最多 2800 字符</button>}
            <button className="primary" disabled={letterOnly || !!resume.length || checkRoute || broken || stale || !!pointProblem || (fromPages && !canStartFresh) || !!outgoing?.problem || !input.trim() || input.length>6000} onClick={()=>void submit({
              type:'ask',author:input,angle,model,effort,
              ...(question.point && {point:question.point}),
              ...(fromPages && {fromPages}),
              ...(direction ? {direction} : {}),
              ...(pages.length ? {pages:pages.map(({path,hash})=>({path,hash}))} : {}),
            })}>
              <SendHorizonal size={16}/> 发给搭档
            </button>
          </div>
          {angle==='free' && <small>不要求搭档做摘记或按步骤推演。准备动笔时，可以把这轮原话带给写手。</small>}
          {(fromPages || (canStartFresh && book.turns.length>0)) && <div className="idea-row">
            <button type="button" aria-pressed={!!fromPages}
              onClick={()=>edit({fromPages:fromPages?undefined:true})}>{fromPages?'恢复旧讨论':'从正文重新想'}</button>
            {fromPages && <label><input type="checkbox" aria-label="也听听我说过的话" checked={listening}
              onChange={e=>edit({fromPages:e.target.checked?'author':true})}/>也听听我说过的话</label>}
            {priorReply && <button type="button" onClick={()=>edit({fromPages:'author'})}>不带这份回答</button>}
            <small>{priorReply
              ? outgoing?.recalledRound && '这回听你说过的话，另带第'+outgoing.recalledRound+'轮搭档的回答。其他旧答和摘记不另附。'
              : fromPages==='author'
              ? '只加上你在普通讨论里的发言，保留可用的“已定”和“这条不走”标记。下方搜一句你的话，可以补上前一轮搭档的回答。'
              : fromPages?'本轮不带旧讨论，只带你的问题、选读正文和可用的“已定”“这条不走”标记。下次正常接着聊。':'想听一个没看过旧设想的回答？'}</small>
            {fromPages && !canStartFresh && <small role="status">请先选好正文，不带其他走法或试笔。也可以恢复旧讨论。</small>}
          </div>}
          {letterOnly ? <small>来信不带下面的讨论或标记。发出正文后，输入框里的问题仍会保留。</small> :
            <small>一次发送用一次 Codex 请求。可在下方核对随问题带上的讨论和标记。{direction ? '另附这条走法。' : ''}{pages.length ? '另附这次选读的正文。' : ''}不会自行查书或修改正文。</small>}
          {outgoing?.problem && <small role="alert">{outgoing.problem}</small>}
          <IdeaPreview title="核对这次带的讨论和标记"
            hint={'Codex CLI · '+(model || '默认模型')+' · '+(effort==='high'?'深入':'适中')+'。本轮输入、另选的走法和正文请在各自位置核对。'}
            text={outgoing?.text || ''} empty={outgoing?.problem || '这次没有附上旧讨论或标记。'}
            omitted={outgoing?.omitted} shortened={outgoing?.shortened}
            recall={fromPages!=='author' || outgoing?.problem ? undefined : term=>
              <EarlierReply key={term} book={book} term={term} question={input.trim()}
                pick={reply=>edit({fromPages:{revision:book.revision,reply}})}/>}/>
        </fieldset>
      </>}
      {book && page==='notes' && <div className="idea-log"><fieldset disabled={active}>
        <Pins book={book} mark={mark} submit={submit} explore={study ? undefined : tryPin}
          home={study ? undefined : { id:home, choose:id=>{
            if(!setHomeIdea(scope,id)){fail('无法更新首页标记，请检查本机存储。');return;}
            leave(id);
            fail('');
          }}}
          compare={!study && props.shelf?.chapters.length ? compare : undefined}
          locate={id=>{showMore(book.turns.length);search('');locate(id);view('talk');}}/>
      </fieldset></div>}
      {book && page==='write' && <>
        <div className="idea-log idea-write" role="region" aria-label="写作要求和材料" tabIndex={0}>
          <fieldset disabled={active}>
            <h3>想写到哪里？</h3>
            {place?.kind==='ready' && <small>将带到「{chapterLabel(place.chapter)}」</small>}
            {book.turns.some(isLetter) && <small>读者来信只带上你标记过的文字。</small>}
            {book.turns.some(isPractice) && <small>讨论写法的问答和试笔只带上你标记过的文字。</small>}
            {book.turns.some(t=>t.aside) && <small>单独推演只带上你标记过的文字。</small>}
            {book.turns.some(t=>t.excerpts) && <small>原句对读只带上你标记过的文字。</small>}
            <label>这次的要求
              <textarea aria-label="这次的写作要求" value={intent} rows={4} onChange={e=>instruction(e.target.value)}/>
            </label>
            {study && <small>多章请用单独一行 --- 分隔，先封存，之后再选择写法和审阅。</small>}
            <div className="idea-row">
              {study ? <Choose<IdeaMode> title="带上哪些讨论" value={mode} set={selectMode} options={ways}/>
                : <CarryDiscussion book={book} mode={mode} choosing={!!choice}
                    pick={book.turns.length ? ()=>pick(choice ?? startChoice(book)) : undefined}
                    set={v=>{pick(undefined);showExcerpt(undefined);selectMode(v);save(key+'.mode',v);}}/>}
              {choice && <SelectTalk book={book} choice={choice} fromReply={fromReply}
                set={v=>{pick(v);showExcerpt(undefined);}}/>}
              {packet && <small>带上 {packet.text.length} 字{!choice && <> · 省略 {packet.omitted} 轮 · 只带你的话 {packet.shortened} 轮</>}</small>}
              {packet && !choice && (packet.shortened > 0 || (mode!=='chosen' && packet.omitted>0)) &&
                <small>长谈优先保留你的原话和这次提到的内容。请核对“就这么写”之类的回应还指不指得清，重要的话可以先标记。</small>}
            </div>
            {error && <p role="alert">{error}</p>}
            {packet && <>
              <IdeaPreview title="预览会送出的材料" text={packet.text} empty="只用本次的写作要求。"
                recall={study || choice ? undefined : term=><KeepWords key={JSON.stringify([term,book.revision,mode])} term={term}
                  outgoing={packet.text} book={book} mark={mark}/>}
                hint="这里只列出将随要求一起带过去的讨论和标记。"/>
              {!!packet.oneTime.length && <p>交给写作页后将暂停 {packet.oneTime.length} 条单次标记。可随时恢复。</p>}
              {props.onPlan && !choice && packet.text && <small>{packet.oneTime.length ?
                '单次标记只用于写作。想先推演全书，请先暂停这类标记。' :
                '推演全书也会带上你填的要求和这里的材料。到下一页核对后再发送。'}</small>}
              <p>{study?'每条要求会单独保留。':'要求和选中的讨论会放到本章的“未发送的文字”。打开本机暂存后可跨重启找回。发送前请核对范围，随任务保存的要求可能进入作品记录。'}</p>
            </>}
          </fieldset>
        </div>
        {packet && (
          <fieldset disabled={active} className="idea-actions">
            <div className="idea-row">
              {moved ? <>
                <small role="status">讨论从「{chapterLabel(moved.from)}」开始。写作位置已变。
                  {next && props.onRetarget ? '可以换到新空章，保留上面挑好的材料。' : '请回到写作页核对章节后再准备。'}</small>
                {next && props.onRetarget && <button className="primary" onClick={()=>{
                  fail('');props.onRetarget?.(next);
                }}>改在「{chapterLabel(next)}」准备</button>}
              </> : <>
                <button disabled={!intent.trim()} className="primary" onClick={()=>void prepare(packet)}>{labels}<ArrowRight size={15}/></button>
                {props.onOwn && <button onClick={()=>{onClose();props.onOwn?.();}}>我先自己写</button>}
              </>}
              {props.onPlan && !choice && <button disabled={!packet.text || !!packet.oneTime.length} onClick={()=>void prepare(packet,true)}>带去推演全书方向</button>}
              <small>现在只准备材料，不调用助手。</small>
            </div>
          </fieldset>
        )}
      </>}
    </section>
    {book && practice && !study && props.shelf &&
      <PracticeInChapter pair={practice.pair} tradeoff={practice.tradeoff} shelf={props.shelf} close={() => previewPractice(undefined)}
        prepare={props.onReread && (async pair => {
          const current = await api.read(scope);
          if (current.working || current.revision !== practice.revision)
            throw Error('讨论已变动，请回去核对试笔和标记后再准备。');
          await props.onReread!(pair);
        })}/>}
    {book && beside && !study && props.shelf &&
      <ReadBesideIdea pin={beside} book={book} shelf={props.shelf} close={()=>compare(undefined)}
        prepare={pages.length || resume.length || active ? undefined : chapter=>{
          selectPages([chapter]);
          compare(undefined);
          view('talk');
        }}/>}
    {book && pin && <QuoteEditor turn={book.turns.find(t=>t.id===pin.turn)!} source={pin} problem={problem} pending={busy}
      submit={submit} close={()=>{mark(undefined);fail('');}}/>}
    {book && branch && <TryIdea book={book} pin={branch} shelf={props.shelf} cancel={()=>tryPin('')}
      send={(author,angle,selected)=>{
        tryPin('');view('talk');
        void submit({type:'ask',author,angle,model,effort,tryPin:branch,...(selected && {pages:selected})})
          .then(ok=>{if(!ok)recoverTry(author);});
      }}/>}
  </Modal>;
}

function EarlierReply({book,term,question,pick}:{book:IdeaState;term:string;question:string;pick(id:string):void}) {
  const [limit,more]=useState(3);
  const found=repliesBefore(book,question,term).reverse();
  if (!found.length) return null;
  return <div className="idea-recall">
    <small>你说这句话以前，搭档刚答了什么？两轮可能说的是不同事。这里只在本机看。</small>
    {found.slice(0,limit).map(row=><details key={row.id}>
      <summary>第{row.round}轮　{row.reply.slice(0,46)}{row.reply.length>46?'…':''}</summary>
      <div tabIndex={0} className="idea-earlier"><ReadableWords text={row.reply}/></div>
      <div className="idea-response"><ReadableWords text={row.reaction}/></div>
      <button type="button" onClick={()=>pick(row.id)}>带上第{row.round}轮的回答</button>
    </details>)}
    {found.length>limit && <button type="button" onClick={()=>more(limit+6)}>再往前看</button>}
  </div>;
}

function previewDiscussion(book: IdeaState, question: string, fromPages?: QuestionDraft['fromPages']) {
  try {
    const {text,omitted,shortened,recalledRound}=discussionMaterial(book,question,fromPages);
    return {text,omitted,shortened,recalledRound,empty:'这次没有附上旧讨论或标记。',problem:''};
  } catch(e) {
    const problem=errorMessage(e);
    return {text:'',empty:problem,problem,omitted:undefined,shortened:undefined,recalledRound:undefined};
  }
}
