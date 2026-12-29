import { useRef, useState } from 'react';
import { pinsForWriting } from '../shared/ideas';
import { localSelection, PointToReply, PreviousPoint, type AnswerPointer } from './PointToReply';
import { chapterLabel } from '../shared/work-scope';
import { BookmarkPlus, Pencil, Pause, Play, Trash2 } from 'lucide-react';
import { isLetter, isSeriesLetter, isPractice, isProbe, isFreeTalk, isPathCheck, fromPagesVersion, freePagesVersion, freeAuthorVersion, freeReplyVersion, fromReplyVersion,
  fromAuthorVersion, marks, otherQuotes, ranges, threads, sourceOf, type Bookmark, type IdeaAction, type IdeaState, type IdeaTurn } from '../shared/ideas';
import { Select } from './Select';
import { Modal } from './Modal';
import { ReadableWords } from './IdeaPreview';
import type { LineRef } from '../shared/idea-lines';
import type { DiscussionShelf } from './IdeaPages';
import { ReplySources } from './ReplySources';

export type Dispatch = (action: IdeaAction) => Promise<boolean>;

export function Choose<T extends string>({ title, options, value, set }: {
  title: string; options: Record<T,string>; value: T; set(v:T): void;
}) {
  return <Select aria-label={title} value={value} onChange={ev => set(ev.target.value as T)}>
    {Object.entries<string>(options).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
  </Select>;
}

export function QuoteEditor({ source, turn, submit, close, problem, pending }: {
  source: Bookmark; turn: IdeaTurn; submit: Dispatch; close(): void; problem: string; pending: boolean;
}) {
  const [pin, set] = useState(source);
  const changing = !!source.alsoPaused?.length && pin.quote.trim()!==source.quote;
  const valid = !!sourceOf(turn, pin) && pin.quote.length <= 2000 && (pin.scope !== 'person' || !!pin.person.trim());
  return <Modal title={pin.id ? '调整这条标记' : '记住我在意的地方'} onClose={close} locked={pending}>
    <fieldset disabled={pending} className="idea-quote">
      <label>原话 · 可以只留连续的一小段
        <textarea rows={5} value={pin.quote} onChange={e=>set({...pin,quote:e.target.value})}/>
      </label>
      <div className="idea-row">
        <Choose title="我怎么看" options={marks} value={pin.kind} set={kind=>set({...pin,kind})}/>
        <Choose title="适用范围" options={ranges} value={pin.scope} set={scope=>set({...pin,scope})}/>
      </div>
      {pin.scope === 'person' && <label>只对谁有效<input maxLength={80} value={pin.person} onChange={e=>set({...pin,person:e.target.value})}/></label>}
      <label>为什么喜欢，或者要改哪一点（选填）
        <textarea rows={3} maxLength={800} placeholder="喜欢他们都没把话挑明，事情的起因还可以换。"
          value={pin.reason} onChange={e=>set({...pin,reason:e.target.value})}/>
      </label>
      <small>只有你亲自选的“已定”才作为约定。单次标记只交给下一次写作准备，送到写作页后会暂停。</small>
      {changing && <p role="alert">换了原句，其他轮跟着这条标记暂停的原话会恢复。保存后可重新挑选。</p>}
      {!valid && <p role="alert">请保留两千字内的连续原句。若只对某个人有效，请写上人名。</p>}
      {problem && <p role="alert">{problem}</p>}
      <div className="idea-row">
        <button onClick={close}>取消</button>
        <button className="primary" disabled={!valid} onClick={async()=>{if(await submit({type:'mark',pin:changing?{...pin,alsoPaused:undefined}:pin})) close();}}>
          保存标记
        </button>
      </div>
    </fieldset>
  </Modal>;
}

function Passage({ turn, source, text, mark, label, pointer }: {
  turn: IdeaTurn; source: Bookmark['source']; text: string; mark(v:Bookmark):void; label: string;
  pointer?:AnswerPointer;
}) {
  const node=useRef<HTMLDivElement>(null);
  function quote() {
    const slice = localSelection(node.current,text)?.quote;
    mark({
      id: '', turn: turn.id, source, quote: slice && text.includes(slice) ? slice : text,
      reason: '', person: '', scope: 'book', kind: 'love', paused: false,
    });
  }
  return <div className={'idea-line ' + source}>
    <span className="idea-who">{label}</span>
    <div ref={node}><ReadableWords text={text}/></div>
    {pointer && turn.answer && !turn.hidden && !turn.problem && !pinsForWriting(turn) &&
      <PointToReply turn={turn.id} text={text} node={node} pointer={pointer}/>}
    {!!turn.answer && !turn.hidden && <button className="idea-subtle" onMouseDown={e=>e.preventDefault()} onClick={quote}>
      <BookmarkPlus size={14}/> 标记{label}原话
    </button>}
  </div>;
}

export function Talk({ turn, mark, submit, restore, revisitLines, revisitPages, lookup, logBook, pointer }: {
  logBook?: IdeaState; pointer?:AnswerPointer;
  turn: IdeaTurn; mark(v:Bookmark):void; submit: Dispatch; restore?(v:string):void;
  lookup?:{shelf:DiscussionShelf; wait(busy:boolean):void};
  revisitLines?(refs:LineRef[]):void;
  revisitPages?(refs:NonNullable<IdeaTurn['pages']>):void;
}) {
  const r = turn.receipt;
  const letter = isLetter(turn);
  return <article className={turn.hidden?'idea-muted':''}>
    {logBook && !turn.hidden && r?.point && <PreviousPoint book={logBook} point={r.point}/>}
    {isFreeTalk(turn) && <small>放开想 · 只留原话，没有搭档摘记</small>}
    {(r?.promptVersion===fromPagesVersion || r?.promptVersion===freePagesVersion) && <small>从正文重新想 · 这轮没带旧讨论，只沿用可用的“已定”和“这条不走”标记</small>}
    {(r?.promptVersion===fromAuthorVersion || r?.promptVersion===freeAuthorVersion) &&
      <small>从正文重新想 · 选了“也听听我说过的话”，搭档的旧答和摘记没另附</small>}
    {(r?.promptVersion===fromReplyVersion || r?.promptVersion===freeReplyVersion) &&
      <small>从正文重新想 · 听了你说过的话，另带第{r.recalledRound}轮搭档的回答</small>}
    {isProbe(turn) && <small>再想一步 · {isPathCheck(turn)
      ? '试走上轮搭档的设想' : '推演上轮搭档的疑问'}，准备动笔只带标记的字句</small>}
    {isPractice(turn) && <small>讨论写法 · 这轮可以接着聊，准备动笔只带标记的字句{turn.answer?.practice && '。想整章试读时可另选这处试笔'}</small>}
    {turn.aside && <small>单独推演 · 之后只带标记的字句 · 当时的标记和边界 {turn.aside.hash.slice(0,12)}</small>}
    {turn.excerpts && <div className="idea-row">
      <small>原句对读 · 只读了选中的 {turn.excerpts.length} 处，之后只带标记的字句</small>
      {revisitLines && !turn.hidden && <button onClick={()=>revisitLines(turn.excerpts!)}>再看这几段</button>}
    </div>}
    {letter ? <small>{isSeriesLetter(turn) ? '连读来信 · AI 只读了下方选读列表中的正文，顺序与列表一致' :
      '单章试读 · AI 只读了当时的这章正文'}，未看讨论，不代表审改结果</small> :
      <Passage turn={turn} source="author" label="我" text={turn.author} mark={mark}/>}
    {turn.direction && <small>当时另看过 {turn.direction.title} · 本轮以后不重发</small>}
    {!!turn.pages?.length && <details>
      <summary>本轮选读 {turn.pages.length} 章 · 下次不重发</summary>
      {revisitPages && !turn.hidden && <div className="idea-row">
        <button type="button" onClick={()=>revisitPages(turn.pages!)}>核对版本，再选这 {turn.pages.length} 章</button>
        <small>共 {turn.pages.reduce((n,p)=>n+p.characters,0)} 字符。只在本机放进本次选读，发问前还可以移除。</small>
      </div>}
      {turn.pages.map(p=><div key={p.path}><small>{chapterLabel(p.path)} · {p.characters} 字符 · 当时的版本 {p.hash.slice(0,12)}</small></div>)}
    </details>}
    {turn.answer && <>
      <Passage turn={turn} source="reply" label={letter?'读者来信':'搭档'} text={turn.answer.reply} mark={mark} pointer={pointer}/>
      {lookup && turn.pages?.length && !turn.hidden && !turn.problem ?
        <ReplySources {...lookup} pages={turn.pages} reply={turn.answer.reply} choose={revisitPages}/> : null}
      {!!turn.answer.clues.length && <details>
        <summary>这次留下的 {turn.answer.clues.length} 条线索 · 都是备选</summary>
        {turn.answer.clues.map((t,i)=><Passage key={i} turn={turn} label={threads[t.kind]} source="clue" text={t.text} mark={mark}/>)}
      </details>}
      <button className="idea-subtle" onClick={()=>void submit({type:'mute',turn:turn.id,hidden:!turn.hidden})}>
        {turn.hidden?'重新带上这轮':'这轮和它的标记先不带'}
      </button>
    </>}
    {turn.problem && <div role="alert">{turn.problem} {restore && !letter && !turn.aside && !turn.excerpts && <button onClick={()=>restore(turn.author)}>放回输入框</button>}</div>}
    {r && <details>
      <summary>这轮用了 {r.calls?.length ?? 0} 次请求{turn.hidden ? ' · 已停用' : ''}</summary>
      <small>{r.model || '默认模型'} · {r.reasoningEffort==='high'?'深入':'适中'} · {r.promptVersion} · {r.startedAt}
        {r.endedAt && ' · ' + Math.round((Date.parse(r.endedAt)-Date.parse(r.startedAt))/1000)+' 秒'}
        {r.usage ? ' · 输入 '+r.usage.inputTokens+'（其中缓存 '+r.usage.cachedTokens+'）输出 '+r.usage.outputTokens : ' · 尚无完整用量'}
      </small>
    </details>}
  </article>;
}

function QuotedAgain({book,pin,submit,locate}:{
  book:IdeaState;pin:Bookmark;submit:Dispatch;locate(id:string):void;
}) {
  const selected = pin.alsoPaused ?? [];
  const rows = otherQuotes(book,pin).filter(r=>!r.hidden || selected.includes(r.turn));
  if (!rows.length) return null;
  return <details className="idea-again">
    <summary>另有 {rows.length} 轮说过同样的话{selected.length ? ' · 一并暂停 '+selected.length+' 轮中的同句' : ''}</summary>
    <small>{pin.paused?'可逐轮略去这里引用的原句。恢复或删除标记时一起恢复。':'暂停标记后，还可以挑出其他轮里的同一句，先不带给搭档和写手。'}
      只认原字。其他标记、转述、以后新说的话和已经交到写作页的材料不变。</small>
    {rows.map(r=><div className="idea-row" key={r.turn}>
      <button type="button" onClick={()=>locate(r.turn)}>看第 {r.round} 轮</button>
      <small>{r.labels}{r.hidden && ' · 整轮已停用'}</small>
      {pin.paused && <label><input type="checkbox" checked={selected.includes(r.turn)}
        onChange={e=>{
          const next = e.target.checked ? [...selected,r.turn] : selected.filter(t=>t!==r.turn);
          void submit({type:'mark',pin:{...pin,alsoPaused:next.length?next:undefined}});
        }}/>也略去第 {r.round} 轮的同句</label>}
    </div>)}
  </details>;
}

export function Pins({ book, mark, submit, locate, explore, compare, home }: {
  book: IdeaState; mark(p:Bookmark):void; submit: Dispatch; locate(id:string):void; explore?(id:string):void;
  compare?(pin:Bookmark):void;
  home?: { id:string; choose(id:string):void };
}) {
  const [removing, set] = useState('');
  return <>
    <p>可以在讨论里选中原话，加上自己的理由。暂停会略去这条标记和该轮逐字相同的引用。若也不想带上相关谈话，请停用整轮。</p>
    {book.pins.map(p => {
      const t = book.turns.find(t=>t.id===p.turn)!;
      return <article key={p.id}>
        <small>{p.paused?'暂停 · ':''}{t.hidden?'原讨论已停用 · ':''}{marks[p.kind]}　{p.scope==='person'?p.person:ranges[p.scope]}</small>
        <p>{p.quote}</p>
        {p.reason && <p>我的理由　{p.reason}</p>}
        <QuotedAgain book={book} pin={p} submit={submit} locate={locate}/>
        <div className="idea-row">
          <button onClick={()=>locate(p.turn)}>看出处</button>
          {home && (home.id===p.id
            ? <button onClick={()=>home.choose('')}>从首页取下</button>
            : !t.hidden && !p.paused && <button title="仅在本机提醒我，不改变写作要求" onClick={()=>home.choose(p.id)}>
                {home.id ? '换这条留在首页' : '留在写作首页'}
              </button>)}
          {compare && <button onClick={()=>compare(p)}>对照正文</button>}
          {explore && !t.hidden && !p.paused && p.kind !== 'avoid' && p.scope !== 'once' &&
            <button onClick={()=>explore(p.id)}>单独试试</button>}
          <button onClick={()=>mark(p)}><Pencil size={14}/> 调整</button>
          <button onClick={()=>void submit({type:'mark',pin:{...p,paused:!p.paused,alsoPaused:undefined}})}>
            {p.paused?<><Play size={14}/> 恢复</>:<><Pause size={14}/> 暂停</>}
          </button>
          {removing===p.id?<><button onClick={()=>set('')}>取消</button>
            <button onClick={async()=>{if(await submit({type:'remove',id:p.id}))set('');}}>仅删除标记，保留讨论</button></>
            :<button aria-label="删除标记" onClick={()=>set(p.id)}><Trash2 size={14}/></button>}
        </div>
      </article>;
    })}
    <h4>最近的备选想法</h4>
    {book.turns.filter(t=>!t.hidden && t.answer?.clues.length).slice(-10).reverse().map(t=><div key={t.id}>
      {t.aside && <small>单独推演留下的备选，标记后才带上。</small>}
      {t.excerpts && <small>来自原句对读，标记后才带上。</small>}
      {t.answer!.clues.map((c,i)=><Passage key={i} turn={t} label={threads[c.kind]} source="clue" text={c.text} mark={mark}/>)}
      <button className="idea-subtle" onClick={()=>locate(t.id)}>回到这次讨论</button>
    </div>)}
  </>;
}
