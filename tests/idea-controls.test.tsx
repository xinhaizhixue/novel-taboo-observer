// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import { IdeaRoom } from '../src/components/IdeaRoom';
import { TryIdea } from '../src/components/TryIdea';
import { Pins, QuoteEditor } from '../src/components/IdeaNotes';
import { IdeaOnReturn, homeIdea, setHomeIdea, visibleIdea } from '../src/components/IdeaOnReturn';
import { IdeaPreview } from '../src/components/IdeaPreview';
import { PreviousPoint } from '../src/components/PointToReply';
import { places, previousReply } from '../src/components/KeepWords';
import { parseOutline, IdeaEntry } from '../src/components/study/IdeaEntry';
import { StartBook } from '../src/components/Welcome';
import type { IdeaState, IdeasApi } from '../src/shared/ideas';
import { currentWritingIntent, defaultScene } from '../src/shared/ideas';
import { openQuestion, pendingKey, storeQuestion } from '../src/lib/idea-draft';
import { parseBriefs, type StudyApi } from '../src/shared/writing-study';

let node:HTMLDivElement,root:Root;
beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  node=document.createElement('div');node.id='root';document.body.append(node);
  root=createRoot(node);
});
afterEach(async()=>{
  await act(async()=>root.unmount());node.remove();localStorage.clear();vi.unstubAllGlobals();
});
const click=async(label:string)=>{
  const el=Array.from(document.querySelectorAll('button')).find(x=>x.textContent?.trim()===label);
  expect(el,label).toBeDefined();
  expect(el?.disabled,label).toBe(false);
  await act(async()=>el!.click());
};
function put(selector:string,value:string){
  const text=document.querySelector(selector) as HTMLTextAreaElement;
  return act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(text,value);
    text.dispatchEvent(new Event('input',{bubbles:true}));
  });
}
const room='textarea[aria-label="这次我想聊"]';
const value=()=>(document.querySelector(room) as HTMLTextAreaElement).value;
const empty=():IdeaState=>({turns:[],pins:[],revision:''});
it('逐轮查看、暂停和恢复同句。原话检索及相邻回应也遵循选择，调整原句要重新选',async()=>{
  const quote='搁在这里';
  const book:IdeaState={...empty(),turns:['甲','乙','丙'].map((id,i)=>({
    id,at:'',author:i ? '要不要'+quote : '咱们走吧',angle:'talk',hidden:i===2,
    answer:{reply:quote+'再回来',clues:[{kind:'gap',text:quote+'就好'}]},
  })),pins:[{id:'x',turn:'甲',source:'reply',quote,reason:'',kind:'love',person:'',scope:'book',paused:false}]};
  const submit=vi.fn(async()=>true), locate=vi.fn(), mark=vi.fn();
  const render=()=>act(async()=>root.render(<Pins {...{book,submit,locate,mark}}/>));
  await render();
  expect(node.textContent).toContain('另有 1 轮');
  expect(node.textContent).toContain('我的话、搭档的回答、摘记');
  expect(node.querySelector('.idea-again input')).toBeNull();
  await click('看第 2 轮');
  expect(locate).toHaveBeenCalledWith('乙');
  await click('暂停');
  book.pins[0].paused=true;
  await render();
  expect(places(book,quote)).toHaveLength(3);
  await act(async()=>node.querySelector<HTMLInputElement>('.idea-again input')!.click());
  const pin={...book.pins[0],alsoPaused:['乙']};
  expect(submit).toHaveBeenLastCalledWith({type:'mark',pin});
  book.pins[0]=pin;
  await render();
  expect(places(book,quote)).toHaveLength(0);
  expect(JSON.stringify(places(book,'回来'))).not.toContain(quote);
  expect(places(book,'要不要再')).toEqual([]);
  expect(node.querySelector<HTMLInputElement>('.idea-again input')!.checked).toBe(true);
  await act(async()=>node.querySelector<HTMLInputElement>('.idea-again input')!.click());
  expect(submit).toHaveBeenLastCalledWith({type:'mark',pin:{...pin,alsoPaused:undefined}});
  await click('恢复');
  expect(submit).toHaveBeenLastCalledWith({type:'mark',pin:{...pin,paused:false,alsoPaused:undefined}});
  await act(async()=>root.render(<QuoteEditor turn={book.turns[0]} source={pin} submit={submit} close={vi.fn()} pending={false} problem=""/>));
  await put('.idea-quote textarea','这里');
  expect(document.body.textContent).toContain('其他轮跟着这条标记暂停的原话会恢复');
  await click('保存标记');
  expect(submit).toHaveBeenLastCalledWith({type:'mark',pin:{...pin,quote:'这里',alsoPaused:undefined}});
});
it('查一句原话不影响带给搭档的内容，材料改变后不能再命中旧句',async()=>{
  const old='☆'.repeat(379)+'𠀀兔子。[1]\r\n\n她在等。\n\n他说。[1]。'+'𠀀'.repeat(420);
  const open=(text:string)=>act(async()=>root.render(<IdeaPreview title="核对" text={text}/>));
  await open(old);
  const field=node.querySelector('input')!;
  const search=(value:string)=>act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,value);
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  const preview=()=>node.querySelector('p')!;
  expect(preview().textContent).toBe(old);
  for (const chunk of preview().querySelectorAll('span')) {
    expect(chunk.textContent).not.toMatch(/[\ud800-\udbff]$/);
  }
  await search('[1]');
  expect(node.querySelector('mark')!.textContent).toBe('[1]');
  expect(node.textContent).toContain('第 1 / 2 处');
  await click('往前找');
  expect(node.textContent).toContain('第 2 / 2 处');
  await click('往后找');
  expect(node.textContent).toContain('第 1 / 2 处');
  expect(preview().textContent).toBe(old);
  await open('只剩我说过的话');
  expect(preview().textContent).toBe('只剩我说过的话');
  expect(node.textContent).toContain('下方没有这句原话');
  expect(node.querySelector('mark')).toBeNull();
});
it('材料查找只查当前要发的字句，提示和被停用的讨论都不命中',async()=>{
  const {props,api}=fixture();
  vi.mocked(api.read).mockResolvedValue({...empty(),turns:[{id:'x',at:'x',angle:'talk',hidden:true,
    author:'不带的话',answer:{reply:'已停用',clues:[]}}]});
  await act(async()=>root.render(<IdeaRoom {...props}/>));
  await click('准备动笔');
  const field=document.querySelector('.idea-preview input') as HTMLInputElement;
  for (const word of ['只用本次','不带的话','已停用']) {
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,word);
      field.dispatchEvent(new Event('input',{bubbles:true}));
    });
    expect(field.closest('details')!.textContent).toContain('下方没有这句原话');
    expect(field.closest('details')!.querySelector('mark')).toBeNull();
  }
  expect(api.change).not.toHaveBeenCalled();
  expect(props.onPrepare).not.toHaveBeenCalled();
});
function fixture(){
  let book=empty();
  const api:IdeasApi={
    read:vi.fn(async()=>book),
    stop:vi.fn(),
    change:vi.fn(async(_scope,rev,a)=>{
      expect(rev).toBe(book.revision);
      if(a.type==='ask')book={...book,turns:[...book.turns,{id:'t'+book.turns.length,at:'x',author:a.author,angle:a.angle,answer:{reply:'还可以再想想。',clues:[]}}],revision:'new'};
      else if(a.type==='mark')book={...book,pins:[{...a.pin,id:'p1'}],revision:'later'};
      return book;
    }),
  };
  return {api,props:{api,scope:{study:'x'},name:'测试',model:'model',effort:'high' as const,onPrepare:vi.fn(async()=>true),onClose:vi.fn()}};
}
const homeScope={projectRoot:'/local/a',projectId:'a',workId:'one',localCopyId:'this'};
it('摘信里的话可以把章目留到写作页再挑，取消或只带理由先撤下章目',async()=>{
  const {api,props}=fixture();
  const quote='我也想听她说这句话。',path='manuscript/第十一章.md',hash='a'.repeat(64);
  const book:IdeaState={...empty(),turns:[{id:'a',at:'',author:'只读这一章',angle:'learn',
    receipt:{id:'reader',state:'completed',startedAt:'x',promptVersion:'reader-letter-1'},
    pages:[{path,hash,characters:308}],answer:{reply:'这一句不要。'+quote,clues:[]}}],pins:[
      {id:'p',turn:'a',kind:'love',source:'reply',quote,reason:'等了好久。',scope:'book',paused:false,person:''},
    ]};
  vi.mocked(api.read).mockResolvedValue(book);
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  expect(document.body.textContent).not.toContain('摘到准备动笔');
  await click('准备动笔');
  await click('这次自己挑');
  await put('textarea[aria-label="这次的写作要求"]','接下去。');
  const source=()=>document.querySelector<HTMLInputElement>('[aria-label="第1条标记在写作页列出章目"]');
  const why=()=>document.querySelector<HTMLInputElement>('[aria-label="第1条标记只带喜欢的理由"]')!;
  const mark=()=>document.querySelector<HTMLInputElement>('.idea-handpick details label input')!;
  expect(source()?.checked).toBe(false);
  const before=document.querySelector('.idea-preview')?.textContent;
  await act(async()=>source()!.click());
  expect(source()?.checked).toBe(true);
  expect(document.querySelector('.idea-preview')?.textContent).toBe(before);
  await act(async()=>why().click());
  expect(source()).toBeNull();
  await act(async()=>why().click());
  expect(source()?.checked).toBe(false);
  await act(async()=>source()!.click());
  await act(async()=>mark().click());
  expect(source()).toBeNull();
  await act(async()=>mark().click());
  expect(source()?.checked).toBe(false);
  await act(async()=>source()!.click());
  await click('带到写作页');
  expect(props.onPrepare).toHaveBeenCalledWith('接下去。',expect.objectContaining({
    text:expect.stringContaining(quote),oneTime:[],
  }),'chosen',[{round:1,pages:[{path,hash}]}]);
  expect(before).not.toContain('这一句不要');
  expect(api.change).not.toHaveBeenCalled();
});
it('只捎喜欢的理由，选原轮也能看清要发的字。排除会一起撤下，重选保留本次的选择',async()=>{
  const {api,props}=fixture();
  const quote='换她站在门外按铃。',reason='等她也来求我一次。';
  const book:IdeaState={...empty(),turns:[{id:'a',at:'',author:'你呢？',angle:'talk',
    answer:{reply:'我想让她回去。'+quote,clues:[]}}],pins:[
      {id:'p',turn:'a',kind:'love',source:'reply',quote,reason,scope:'book',paused:false,person:''},
      {id:'k',turn:'a',kind:'keep',source:'author',quote:'你呢？',reason,scope:'book',paused:false,person:''},
    ]};
  vi.mocked(api.read).mockResolvedValue(book);
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await click('准备动笔');
  await click('这次自己挑');
  await put('textarea[aria-label="这次的写作要求"]','替我写个开头。');
  const preview=()=>document.querySelector('.idea-preview')?.textContent;
  const toggle=(s:string)=>act(async()=>document.querySelector<HTMLInputElement>(s)!.click());
  const why='[aria-label="第1条标记只带喜欢的理由"]';
  const mark='.idea-handpick details label input';
  expect(preview()).toContain(quote);
  expect(document.querySelectorAll('.idea-reason-only')).toHaveLength(1);
  await toggle(why);
  await toggle('[aria-label="带上第1轮原话"]');
  expect(preview()).not.toContain(quote);
  expect(preview()).toContain('只带理由　'+reason);
  await toggle(mark);
  expect(preview()).not.toContain('只带理由');
  expect(document.querySelector(why)).toBeNull();
  await toggle(mark);
  expect(preview()).not.toContain(quote);
  await toggle(why);
  expect(preview()).toContain(quote);
  await toggle(why);
  await click('带到写作页');
  expect(props.onPrepare).toHaveBeenCalledWith('替我写个开头。',expect.objectContaining({
    text:expect.stringMatching(/只带理由　等她也来求我一次。[\s\S]*我想让她回去。〔未带这句〕/),oneTime:[],
  }),'chosen');
  expect(api.change).not.toHaveBeenCalled();
  expect(book.pins[0].quote).toBe(quote);
});
it('在原回答里划一段或粘贴原话，能改回全答。错误或空节选不会送出，取消勾选后重选从整轮开始',async()=>{
  const {api,props}=fixture();
  const text='第一个想法。\n留在这里。\n以后的事。';
  vi.mocked(api.read).mockResolvedValue({...empty(),turns:[{id:'a',at:'',author:'接下来呢？',angle:'talk',
    answer:{reply:text,clues:[]}}]});
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await click('准备动笔');
  await click('这次自己挑');
  await put('textarea[aria-label="这次的写作要求"]','再走一段吧。');
  const toggle=()=>act(async()=>document.querySelector<HTMLInputElement>('[aria-label="带上第1轮原话"]')!.click());
  const selector='textarea[aria-label="第1轮回答节选"]';
  await toggle();
  await click('只摘一段回答');
  expect(document.body.textContent).not.toContain('带到写作页');
  await put(selector,'换句话说');
  expect(document.body.textContent).not.toContain('带到写作页');
  await click('只看选中的对话');
  expect(document.querySelector<HTMLTextAreaElement>(selector)!.value).toBe('换句话说');
  await click('继续挑选');
  await put(selector,'留在这里。');
  expect(document.querySelector('.idea-preview')!.textContent).not.toContain('以后的事');
  await toggle();
  await toggle();
  expect(document.querySelector(selector)).toBeNull();
  expect(document.querySelector('.idea-preview')!.textContent).toContain('以后的事');
  await click('只摘一段回答');
  await click('改带完整回答');
  const reply=document.querySelector('.idea-exchange details div:last-of-type')!.firstChild!;
  const range=document.createRange();
  range.setStart(reply,text.indexOf('留在'));range.setEnd(reply,text.indexOf('。\n以')+1);
  window.getSelection()!.removeAllRanges();window.getSelection()!.addRange(range);
  await click('只摘一段回答');
  expect(document.querySelector<HTMLTextAreaElement>(selector)!.value).toBe('留在这里。');
  await click('带到写作页');
  expect(props.onPrepare).toHaveBeenCalledWith('再走一段吧。',expect.objectContaining({
    text:expect.stringMatching(/接下来呢？\n搭档回答节选（其余略）　留在这里。$/),
  }),'chosen');
  expect(api.change).not.toHaveBeenCalled();
});
it('回来时明确换到新空章，选中的对话和本轮要求都还在，换位置不发任务也不消耗标记',async()=>{
  const {api,props}=fixture();
  const from='manuscript/第一章.md', next='manuscript/第二章.md';
  const book:IdeaState={...empty(),turns:[{id:'a',at:'',author:'下一步怎么办？',angle:'talk',
    answer:{reply:'明天去赶集。',clues:[]}}]};
  vi.mocked(api.read).mockResolvedValue(book);
  const move=vi.fn();
  const show=(location:import('../src/lib/writing-resume').DiscussionLocation)=>act(async()=>{
    root.render(<IdeaRoom {...props} scope={homeScope} location={location} onRetarget={move} onOwn={vi.fn()}/>);
  });
  await show({kind:'moved',from,next});
  await click('准备动笔');
  await click('这次自己挑');
  await act(async()=>document.querySelector<HTMLInputElement>('[aria-label="带上第1轮原话"]')!.click());
  const input='textarea[aria-label="这次的写作要求"]';
  await put(input,'我想去赶集。');
  expect(document.body.textContent).toContain('讨论从「第一章」开始');
  expect(document.body.textContent).not.toContain('我先自己写');
  expect(document.body.textContent).not.toContain('带到写作页');
  await click('改在「第二章」准备');
  expect(move).toHaveBeenCalledWith(next);
  expect(props.onPrepare).not.toHaveBeenCalled();
  expect(api.change).not.toHaveBeenCalled();
  await show({kind:'ready',chapter:next});
  expect(document.body.textContent).toContain('将带到「第二章」');
  expect((document.querySelector(input) as HTMLTextAreaElement).value).toBe('我想去赶集。');
  await click('带到写作页');
  expect(props.onPrepare).toHaveBeenCalledWith('我想去赶集。',expect.objectContaining({
    text:expect.stringContaining('明天去赶集。'),
  }),'chosen');
});

it('原讨论位置变动或另有原文选区时，不误导作者新建，也不擅自换章',async()=>{
  const {props}=fixture();
  const from='manuscript/第一章.md',next='manuscript/第二章.md';
  for(const place of [{from},{from,next}]){
    await act(async()=>root.render(<IdeaRoom key={place.next??'none'} {...props} scope={homeScope}
      location={{kind:'moved',...place}} onOwn={vi.fn()}/>));
    await click('准备动笔');
    expect(document.body.textContent).toContain('写作位置已变');
    expect(document.body.textContent).not.toMatch(/我先自己写|改在「第二章」准备|带到写作页/);
  }
  expect(props.onPrepare).not.toHaveBeenCalled();
});
it('从作者一句感想回到那一幕，不额外发问。只暂停交出去的单次引用，离开后不记这回的临时选择',async()=>{
  const {api,props}=fixture();
  const book:IdeaState={...empty(),turns:['我也不知道写什么了','这个我特别喜欢！'].map((author,i)=>({
    id:'t'+i,author,at:'',angle:'talk',answer:{reply:i?'另一段没挑。':'有人悄悄坐了下来。',clues:[]},
  })),pins:['有人','悄悄'].map((quote,i)=>({id:'p'+i,turn:'t0',quote,source:'reply',
    reason:'心思'+i,kind:'love',scope:'once',person:'',paused:false}))};
  vi.mocked(api.read).mockResolvedValue(book);
  vi.mocked(api.change).mockResolvedValue(book);
  const attrs={...props,scope:homeScope,onPlan:vi.fn()};
  await act(async()=>root.render(<IdeaRoom {...attrs}/>));
  await click('准备动笔');
  await click('这次自己挑');
  expect(node.textContent).not.toContain('带去推演全书方向');
  const scope=document.querySelector('.idea-handpick')!;
  await act(async()=>scope.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  const search=scope.querySelector<HTMLInputElement>('input[type=search]')!;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'特别喜欢');
    search.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await act(async()=>scope.querySelector<HTMLInputElement>('[aria-label="带上第1轮原话"]')!.click());
  const text=document.querySelector('.idea-preview p')!.textContent!;
  expect(text).toContain('紧接着我说　这个我特别喜欢！');
  expect(text).toContain('心思1');
  expect(text).not.toMatch(/心思0|有人|另一段没挑/);
  expect(api.change).not.toHaveBeenCalled();
  await click('带到写作页');
  expect(props.onPrepare).toHaveBeenCalledWith(defaultScene,expect.objectContaining({text,oneTime:['p1']}),'chosen');
  expect(api.change).toHaveBeenCalledWith(homeScope,book.revision,{type:'used',ids:['p1']});
  await act(async()=>root.render(<IdeaRoom key="next" {...attrs}/>));
  await click('准备动笔');
  expect(document.querySelector('.idea-handpick')).toBeNull();
});
it('只给当次指定的轮次留一张选读清单，不在要求或标记里塞入章名、版本和邻轮材料',async()=>{
  const {api,props}=fixture();
  const book:IdeaState={...empty(),turns:['甲','乙','丙'].map((id,i)=>({
    id,author:'要是'+id+'呢',at:'',angle:'talk',answer:{reply:'先给我讲个故事。',clues:[]},
    pages:[{path:'manuscript/'+id+'.md',hash:String(i).repeat(64),characters:21}],
  }))};
  vi.mocked(api.read).mockResolvedValue(book);
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await click('准备动笔');
  await click('这次自己挑');
  await act(async()=>document.querySelector<HTMLInputElement>('[aria-label="带上第2轮原话"]')!.click());
  const text=document.querySelector('.idea-preview p')!.textContent!;
  expect(text).toContain('紧接着我说　要是丙呢');
  expect(text).not.toMatch(/manuscript|111111/);
  await click('带到写作页');
  expect(props.onPrepare).toHaveBeenCalledWith(defaultScene,expect.objectContaining({text}),'chosen',
    [{round:2,pages:[{path:'manuscript/乙.md',hash:'1'.repeat(64)}]}]);
  expect(api.change).not.toHaveBeenCalled();
});
it('原实验的讨论入口不接受临时挑选',async()=>{
  const {props}=fixture();
  await act(async()=>root.render(<IdeaRoom {...props}/>));
  await put(room,'想写一点。');
  await click('发给搭档');
  await click('准备动笔');
  expect(document.body.textContent).not.toContain('这次自己挑');
});
it.each(['reply','check'] as const)('收起讨论不停止，底栏只报这一轮的结果，再展开也不重复发送 %s',async state=>{
  const {api,props}=fixture();
  const mark=vi.fn();
  const turn={id:'now',author:'风停了吗？',angle:'talk' as const,at:'now'};
  const old={...turn,id:'old',answer:{reply:'上一回。',clues:[]}};
  vi.mocked(api.read).mockResolvedValue({...empty(),working:'now',turns:[old,turn]});
  const attrs={...props,scope:homeScope,onPark:mark};
  const parked={id:'now',state:'waiting' as const};
  vi.useFakeTimers();
  try{
    await act(async()=>root.render(<IdeaRoom {...attrs}/>));
    await click('先回工作台');
    expect(mark).toHaveBeenCalledWith(parked);
    await act(async()=>root.render(<IdeaRoom {...attrs} parked={parked}/>));
    expect(document.querySelector(room)).toBeNull();
    vi.mocked(api.read).mockResolvedValue({...empty(),revision:'done',turns:[old,{...turn,...(
      state==='reply'?{answer:{reply:'帆落了。',clues:[]}}:{problem:'这一轮中断'})}]});
    await act(async()=>vi.advanceTimersByTimeAsync(1500).then(()=>{}));
    expect(mark).toHaveBeenCalledTimes(2);
    expect(mark).toHaveBeenLastCalledWith({id:'now',state});
    await act(async()=>root.render(<IdeaRoom {...attrs}/>));
    expect(document.body.textContent).toContain(state==='reply'?'帆落了。':'这一轮中断');
    expect(api.change).not.toHaveBeenCalled();
    expect(api.stop).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  }finally{vi.useRealTimers();}
});
it('独立试写没有工作台底栏，不提供收起',async()=>{
  const {api,props}=fixture();
  vi.mocked(api.read).mockResolvedValue({...empty(),working:'now'});
  await act(async()=>root.render(<IdeaRoom {...props} onPark={vi.fn()}/>));
  expect(document.body.textContent).toContain('停止讨论');
  expect(document.body.textContent).not.toContain('先回工作台');
});
it('看见上次的疑问就能推演，先核对材料，不动作者正在打的字',async()=>{
  const {api,props}=fixture();
  const text='把扇子拿走以后，他做什么？';
  const t={id:'last',at:'now',author:'问一句',angle:'talk' as const,
    answer:{reply:'天热了。',clues:[{kind:'gap' as const,text}]}};
  vi.mocked(api.read).mockResolvedValue({...empty(),turns:[t]});
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await put(room,'这句话还没有写完');
  await click('再想一步');
  expect(document.body.textContent).toContain(text);
  expect(api.change).not.toHaveBeenCalled();
  await click('请搭档推演一次');
  expect(api.change).toHaveBeenCalledWith(homeScope,'',{type:'probe',turn:'last',model:'model',effort:'high'});
  expect(value()).toBe('这句话还没有写完');
});
it('最新有走法却没有提出疑问时，不需要作者先知道哪里想错了',async()=>{
  const {api,props}=fixture();
  const text='把花送到影剧院。';
  vi.mocked(api.read).mockResolvedValue({...empty(),turns:[{id:'last',at:'now',author:'不懂啊',angle:'middle',
    answer:{reply:'明天有一场戏。',clues:[{kind:'path',text}]}}]});
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await put(room,'还有半句话');
  expect(document.body.textContent).not.toContain('搭档还有个疑问');
  await click('这条路走得通吗');
  expect(document.body.textContent).toContain(text);
  expect(api.change).not.toHaveBeenCalled();
  await click('请搭档推演一次');
  expect(api.change).toHaveBeenCalledWith(homeScope,'',{type:'probe',basis:'path',turn:'last',model:'model',effort:'high'});
  expect(value()).toBe('还有半句话');
});
it('另选与上一轮一样的正文试走，不能带当前输入，书里有未保存的章节先不发',async()=>{
  const {api,props}=fixture();
  const path='manuscript/桥头.md',hash='b'.repeat(64);
  const shelf={chapters:[path],read:vi.fn()};
  vi.mocked(api.read).mockResolvedValue({...empty(),turns:[{id:'last',at:'now',author:'后来呢',angle:'talk',
    pages:[{path,hash,characters:84}],answer:{reply:'也许有用。',clues:[{kind:'path',text:'坐早班车。'}]}}]});
  const render=(unsaved?:string)=>act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{...shelf,unsaved}}/>));
  await render(path);
  await put(room,'我还没想好');
  await click('这条路走得通吗');
  const label='对照上轮 1 章推演';
  const button=()=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent?.trim()===label);
  expect(button()?.disabled).toBe(true);
  expect(document.querySelector('.idea-doubt')?.textContent).toContain('桥头');
  await render();
  expect(api.change).not.toHaveBeenCalled();
  await click(label);
  expect(api.change).toHaveBeenCalledWith(homeScope,'',{type:'probe',basis:'path',turn:'last',model:'model',effort:'high',reread:true});
  expect(value()).toBe('我还没想好');
});
function spokenExample(){
  const {api,props}=fixture();
  const path='manuscript/第一章.md',hash='a'.repeat(64);
  const quote='你来啦。',example='你还知道来。',content='小李在擦桌子。\n'+quote+'\n他没抬头。';
  const shelf={chapters:[path],read:vi.fn(async()=>({path,hash,content}))};
  const pair={path,hash,quote,example};
  const onReread=vi.fn(async()=>{});
  vi.mocked(api.read).mockResolvedValue({...empty(),turns:[{
    id:'a',at:'x',author:'可以试试吗？',angle:'learn',pages:[{path,hash,characters:content.length}],
    receipt:{id:'r',state:'completed',model:'m',startedAt:'x',reasoningEffort:'high',promptVersion:'story-practice-1'},
    answer:{reply:'原话 · 第一章\n'+quote+'\n\n试笔 · 未改原稿\n'+example+'\n\n这一句有点怨。',practice:pair,clues:[]}
  }]});
  const render=(unsaved?:string)=>act(async()=>root.render(
    <IdeaRoom {...props} scope={homeScope} shelf={{...shelf,unsaved}} onReread={onReread}/>
  ));
  return {api,props,pair,content,shelf,render,onReread};
}
it('试笔放回原章，点开只读，切换两次前后文不变。明确点选才准备通读，不发送问题',async()=>{
  const {api,props,pair,content,shelf,render,onReread}=spokenExample();
  await render();
  expect(shelf.read).not.toHaveBeenCalled();
  await click('把试笔放回原章读');
  const page=()=>document.querySelector('.practice-page')!;
  expect(page().textContent).toBe(content);
  expect(page().querySelector('mark')!.textContent).toBe(pair.quote);
  expect(document.body.textContent).not.toContain('带这处去准备整章通读');
  await click('换成试笔读');
  expect(page().textContent).toBe(content.replace(pair.quote,pair.example));
  await click('读原句');
  expect(page().textContent).toBe(content);
  expect(onReread).not.toHaveBeenCalled();
  await click('换成试笔读');
  await click('带这处去准备整章通读');
  expect(onReread).toHaveBeenCalledWith({...pair,characters:content.length});
  expect(api.change).not.toHaveBeenCalled();
  expect(props.onPrepare).not.toHaveBeenCalled();
  expect(shelf.read).toHaveBeenCalledOnce();
});
it('在原章读试笔时可另带得失，不冒充作者的要求，停用后不能带走旧讨论',async()=>{
  const {api,render,pair,content,onReread}=spokenExample();
  await render();
  await click('把试笔放回原章读');
  await click('换成试笔读');
  const pick=document.querySelector<HTMLInputElement>('input[aria-label="也带上这段得失"]')!;
  expect(pick.checked).toBe(false);
  await act(async()=>pick.click());
  await click('带这处去准备整章通读');
  expect(onReread).toHaveBeenCalledWith({...pair,characters:content.length,tradeoff:'这一句有点怨。'});
  vi.mocked(api.read).mockResolvedValue({...empty(),revision:'paused'});
  await click('带这处去准备整章通读');
  expect(document.body.textContent).toContain('讨论已变动');
  expect(onReread).toHaveBeenCalledTimes(1);
  expect(api.change).not.toHaveBeenCalled();
});
it('试笔原章尚未保存或另有新版，仍可读讨论，不能套用或带去写作',async()=>{
  const {shelf,render,pair,content,onReread}=spokenExample();
  await render(pair.path);
  await click('把试笔放回原章读');
  expect(document.body.textContent).toContain('未保存的改动');
  expect(shelf.read).not.toHaveBeenCalled();
  await click('回到讨论');
  shelf.read.mockResolvedValueOnce({path:pair.path,hash:'b'.repeat(64),content});
  await render();
  await click('把试笔放回原章读');
  expect(document.body.textContent).toContain('原章已变动');
  expect(document.body.textContent).not.toContain('换成试笔读');
  expect(onReread).not.toHaveBeenCalled();
});
it('从编辑器来聊写法，先看到原句，不把章尾、开书意图或未选的内容夹进问题',async()=>{
  const {props,api}=fixture();
  const quote='“再说一遍。”',tail='电话那头忽然没了声音。';
  const open=(practice?:string|null)=>act(async()=>root.render(
    <IdeaRoom {...props} scope={homeScope} practice={practice} passage={tail} seed="上次的全书想法"/>
  ));
  await open(quote);
  expect(document.querySelector('.practice-quote')?.textContent).toBe(quote);
  expect(value()).toBe('');
  expect(localStorage.getItem(pendingKey(homeScope))).toBeNull();
  expect(document.body.textContent).not.toContain('附上章尾');
  await open(null);
  expect(document.body.textContent).toContain('重新选择');
  expect(document.body.textContent).not.toContain(quote);
  await open(quote);
  await put(room,'他还记得这句话吗？');
  expect(localStorage.getItem(pendingKey(homeScope))).not.toContain(quote);
  await click('放进问题，聊聊写法');
  const author='他还记得这句话吗？\n\n我想聊的原文\n'+quote;
  expect(value()).toBe(author);
  expect(api.change).not.toHaveBeenCalled();
  expect(openQuestion(localStorage.getItem(pendingKey(homeScope))!,undefined,'')).toMatchObject({input:author,angle:'learn'});
  await click('发给搭档');
  expect(api.change).toHaveBeenCalledTimes(1);
  expect(api.change).toHaveBeenCalledWith(homeScope,'',{type:'ask',angle:'learn',author,model:'model',effort:'high'});
  expect(value()).toBe('');
  expect(localStorage.getItem(pendingKey(homeScope))).toBeNull();
});
it('只想先看选段，不会改写上次暂存的问题，太长也不擅自截掉作者的话',async()=>{
  const {props,api}=fixture(),saved='问'.repeat(5998);
  localStorage.setItem(pendingKey(homeScope),saved);
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} practice="门关了。"/>));
  expect(document.body.textContent).toContain('放不下了');
  expect(value()).toBe(saved);
  await click('不带这段');
  expect(document.body.textContent).not.toContain('门关了。');
  expect(localStorage.getItem(pendingKey(homeScope))).toBe(saved);
  expect(api.change).not.toHaveBeenCalled();
});
it('普通入口准确说明会附上章尾，点击后只进问题，不发给搭档',async()=>{
  const {props,api}=fixture();
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} passage="结尾。"/>));
  expect(value()).toBe('');
  await click('附上章尾 · 最多 2800 字符');
  expect(value()).toBe('我想聊的原文\n结尾。');
  expect(api.change).not.toHaveBeenCalled();
});
function lineReading() {
  const path='manuscript/第一章.md',hash='2'.repeat(64);
  const content='先走。<!--批注-->明天他又来。多说半句。';
  const shelf={chapters:[path],read:vi.fn(async()=>({path,hash,content}))};
  const excerpts=['先走。','又来。'].map(quote=>({path,hash,start:content.indexOf(quote),end:content.indexOf(quote)+quote.length}));
  return {shelf,excerpts,path,content};
}
it('同一组对读可先看、切页、提问、回看。不同讨论的草稿和正文都不自动附上',async()=>{
  const {props,api}=fixture();
  const {shelf,excerpts,path,content}=lineReading();
  const author='他当时真走了吗？';
  const message='明晚能成吗？';
  const question='textarea[aria-label="读到这里的问题"]';
  localStorage.setItem(pendingKey(homeScope),message);
  vi.mocked(api.change).mockResolvedValue({...empty(),turns:[{id:'1',at:'x',author,excerpts,angle:'talk',
    answer:{reply:'只是约好。',clues:[]}}]});
  await act(async()=>root.render(<IdeaRoom {...props} shelf={shelf} excerpts={excerpts} scope={homeScope}/>));
  expect(shelf.read).toHaveBeenCalledOnce();
  expect([...document.querySelectorAll('.idea-excerpts mark')].map(m=>m.textContent)).toEqual(['先走。','又来。']);
  expect(document.querySelector('.idea-excerpts section:last-of-type')!.textContent).toContain('明天他又来。');
  expect(document.querySelector('.idea-excerpts section:last-of-type')!.textContent).not.toMatch(/多说半句|批注|先走。/);
  await put(question,author);
  await click('讨论');
  expect(value()).toBe(message);
  await click('原句对读');
  expect(document.querySelector<HTMLTextAreaElement>(question)!.value).toBe(author);
  expect(api.change).not.toHaveBeenCalled();
  await click('只问这几处');
  expect(api.change).toHaveBeenCalledWith(homeScope,'',{type:'crossread',author,model:'model',effort:'high',excerpts});
  expect(value()).toBe(message);
  expect(localStorage.getItem(pendingKey(homeScope))).toBe(message);
  expect(document.body.textContent).toContain('只是约好。');
  await click('准备动笔');
  expect(document.querySelector('.idea-preview')!.textContent).not.toMatch(/只是约好|他当时真走/);
  await click('讨论');
  shelf.read.mockResolvedValueOnce({path,hash:'3'.repeat(64),content});
  await click('再看这几段');
  expect(document.body.textContent).toContain('已变化');
  expect(document.querySelector('.idea-excerpts mark')).toBeNull();
  expect(document.querySelector(question)).toBeNull();
  expect(api.change).toHaveBeenCalledOnce();
});
it('试写集、非本部或未保存的选段没有原句入口，核对只在本部进行',async()=>{
  const {props,api}=fixture();
  const {shelf,excerpts,path}=lineReading();
  await act(async()=>root.render(<IdeaRoom {...props} shelf={shelf} excerpts={excerpts}/>));
  expect(document.body.textContent).not.toContain('原句对读');
  for(const unavailable of [{...shelf,unsaved:path},{...shelf,chapters:[]}]){
    await act(async()=>root.render(<IdeaRoom key="own" {...props} scope={homeScope} shelf={unavailable} excerpts={excerpts}/>));
    expect(document.body.textContent).toContain('尚未保存或已移走');
    expect(document.body.textContent).not.toContain('只问这几处');
  }
  expect(shelf.read).not.toHaveBeenCalled();
  expect(api.change).not.toHaveBeenCalled();
});
it('眼前一句和它紧挨的前文在同一段中标出，中间的换行只显示一次',async()=>{
  const {props,api}=fixture();
  const path='manuscript/第二章.md',hash='1'.repeat(64);
  const content='他收起伞。\r\n\r\n两手空空。\n“我先走。”话没说完。';
  const shelf={chapters:[path],read:async()=>({path,hash,content})};
  const excerpts=['收起','我先走。'].map(quote=>({path,hash,start:content.indexOf(quote),end:content.indexOf(quote)+quote.length}));
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={shelf} excerpts={excerpts}/>));
  const sections=document.querySelectorAll('.idea-excerpts section');
  expect(sections).toHaveLength(1);
  expect(sections[0].textContent).toContain('共选 2 处');
  expect(sections[0].querySelector('p')!.textContent).toBe(content.slice(0,excerpts[1].end));
  expect([...sections[0].querySelectorAll('mark')].map(m=>m.textContent)).toEqual(['收起','我先走。']);
  expect(api.change).not.toHaveBeenCalled();
});
function remembered():IdeaState {
  return {
    revision:'rev1',
    turns:Array.from({length:8},(_,i)=>({id:'t'+i,at:'2026-01-01',angle:'talk',author:'讨论'+i,answer:{reply:'可选的原话'+i,clues:[]}})),
    pins:[{id:'abc',source:'reply',turn:'t1',quote:'可选的原话1',reason:'还记得这件小事',kind:'love',scope:'book',person:'',paused:false}],
  };
}
it('自选一条留在首页，只保存指针，能回到较早一轮或直接去对照正文',async()=>{
  const {api,props}=fixture();
  vi.mocked(api.read).mockResolvedValue(remembered());
  const open=vi.fn();
  const shelf={chapters:['manuscript/01.md'],read:vi.fn()};
  const home=<IdeaOnReturn scope={homeScope} api={api} open={open} hasChapters/>;
  await act(async()=>root.render(home));
  expect(api.read).not.toHaveBeenCalled();
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await click('标记和线索');
  await click('留在写作首页');
  expect(homeIdea(homeScope)).toBe('abc');
  expect(JSON.stringify(localStorage)).not.toMatch(/原话|小事/);
  await act(async()=>root.render(home));
  expect(node.textContent).toContain('还记得这件小事');
  expect(node.textContent).toContain('喜欢，未定');
  await click('回到当时的讨论');
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} revisit={open.mock.calls[0][0]}/>));
  expect(document.querySelector('[data-turn="t1"]')?.textContent).toContain('讨论1');
  expect(value()).toBe('');
  await act(async()=>root.render(home));
  await click('对照正文');
  const revisit=open.mock.calls[1][0];
  await act(async()=>root.render(<IdeaRoom {...props} shelf={shelf} scope={homeScope} revisit={revisit}/>));
  expect(document.querySelector('.beside-note')?.textContent).toContain('可选的原话1');
  expect(shelf.read).not.toHaveBeenCalled();
  vi.mocked(api.read).mockResolvedValue({...remembered(),revision:'newer'});
  await act(async()=>root.render(<IdeaRoom {...props} key="changed" shelf={shelf} scope={homeScope} revisit={revisit}/>));
  expect(document.querySelector('.beside-note')).toBeNull();
  expect(document.body.textContent).toContain('讨论已变化');
  await act(async()=>root.render(home));
  await click('从首页取下');
  expect(homeIdea(homeScope)).toBe('');
  expect(node.textContent).toBe('');
  expect(api.change).not.toHaveBeenCalled();
  expect(props.onPrepare).not.toHaveBeenCalled();
});
it('首页标记尊重暂停与停用，副本、各部与试写集隔离，切书后迟到的数据不重新出现',async()=>{
  const {api}=fixture();
  const book=remembered();
  expect(setHomeIdea({study:'x'},'abc')).toBe(false);
  expect(setHomeIdea(homeScope,'abc')).toBe(true);
  for(const key of Object.keys(homeScope)) expect(homeIdea({...homeScope,[key]:'other'})).toBe('');
  let finish!:(book:IdeaState)=>void;
  vi.mocked(api.read).mockReturnValueOnce(new Promise(r=>{finish=r;}));
  const open=async(workId:string)=>act(async()=>root.render(<IdeaOnReturn scope={{...homeScope,workId}} api={api} open={vi.fn()} hasChapters/>));
  await open('one');
  await open('two');
  await act(async()=>finish(book));
  expect(node.textContent).toBe('');
  book.pins[0].paused=true;
  expect(visibleIdea(book,'abc')).toBeUndefined();
  book.pins[0].paused=false;
  book.pins[0].quote='换掉的句子';
  expect(visibleIdea(book,'abc')).toBeUndefined();
  book.pins[0].quote='可选的原话1';
  book.turns[1].hidden=true;
  vi.mocked(api.read).mockResolvedValue(book);
  await open('one');
  expect(node.textContent).not.toMatch(/可选的|小事/);
  expect(node.textContent).toContain('已停用');
  await click('从首页取下');
  expect(homeIdea(homeScope)).toBe('');
});
it('讨论摘记漏掉喜欢的原话时，查到和确定留下是两次操作，换书不沿用选法',async()=>{
  const {props,api}=fixture();
  const scope={projectRoot:'/local/root',projectId:'active',workId:'work-1',localCopyId:'this'};
  const open=async(workId:string,key:string)=>{
    await act(async()=>root.render(<IdeaRoom {...props} key={key} scope={{...scope,workId}}/>));
    await click('准备动笔');
  };
  const preview=()=>document.querySelector('.idea-write details p')!.textContent;
  await act(async()=>root.render(<IdeaRoom {...props} scope={scope}/>));
  await put(room,'先聊第一句');
  await click('发给搭档');
  await click('准备动笔');
  await click('带上我的话和搭档摘记');
  await open('work-1','reopen');
  expect(preview()).toContain('先聊第一句');
  expect(preview()).not.toContain('还可以');
  expect(document.body.textContent).toContain('有 1 轮搭档没留摘记');
  const field=document.querySelector('.idea-preview input')!;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'还可以');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await click('回本书讨论找原话');
  expect(document.querySelector('.idea-recall')?.textContent).toContain('还可以再想想。');
  await click('挑一句留下');
  expect(api.change).toHaveBeenCalledTimes(1);
  expect(preview()).not.toContain('还可以');
  await put('.idea-quote textarea','还可以再');
  await click('保存标记');
  expect(preview()).toContain('喜欢，未定');
  expect(preview()).toContain('还可以再');
  expect(preview()).not.toContain('还可以再想想');
  expect(document.querySelector('.idea-recall')).toBeNull();
  await click('只带我的标记');
  await open('work-1','again');
  expect(preview()).not.toContain('先聊第一句');
  const text=preview();
  await click('带到写作页');
  expect(props.onPrepare).toHaveBeenCalledWith(defaultScene,expect.objectContaining({text}),'chosen');
  await open('work-2','other');
  expect(preview()).toContain('还可以再想想。');
});

it('预览里已经提到同一个物件，也能找回没有附上的原话。旁边的反对意见不自动写进标记',async()=>{
  const {api,props}=fixture();
  const book=remembered();
  book.turns[0].answer={reply:'他回到西街。把旧围巾系在门环上。',clues:[{kind:'scene',text:'西街的旧围巾'}]};
  book.turns[1].author='旧围巾我不要，留那声叹气。';
  book.turns[2].answer!.reply='后来也有一条旧围巾。';
  book.pins=[];
  vi.mocked(api.read).mockResolvedValue(book);
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await click('准备动笔');
  await click('带上我的话和搭档摘记');
  const field=document.querySelector('.idea-preview input')!;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'旧围巾');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  expect(document.querySelector('.idea-preview mark')!.textContent).toBe('旧围巾');
  const preview=()=>document.querySelector('.idea-write details p')!.textContent;
  expect(preview()).not.toContain('门环');
  await click('回本书讨论找原话');
  const found=document.querySelector('.idea-recall')!;
  expect(found.textContent).toContain('第 1 轮 · 搭档的回答');
  expect(found.textContent).toContain('下方没有带全');
  expect(found.textContent).toContain('系在门环上');
  expect(found.querySelector('.idea-response')!.textContent).toBe(book.turns[1].author);
  await click('挑一句留下');
  expect(document.querySelector<HTMLTextAreaElement>('.idea-quote textarea')?.value).toBe(book.turns[0].answer.reply);
  expect(document.querySelector('.idea-quote')?.textContent).toContain('留个可能');
  expect(preview()).not.toContain('门环');
  await click('取消');
  await click('带上讨论原话');
  expect(document.querySelector('.idea-recall')).toBeNull();
  expect(preview()).toContain('系在门环上');
  await click('回本书讨论找原话');
  // Full dialogue replaces the summary. The uncarried summary is now first.
  expect(document.querySelector('.idea-recall')?.textContent).toContain('搭档摘记');
  await click('换一段 · 1 / 4');
  expect(document.querySelector('.idea-recall')?.textContent).toContain('已带上这整段');
  expect(api.change).not.toHaveBeenCalled();
  expect(props.onPrepare).not.toHaveBeenCalled();
});

it('同一答复里隔得很远的两处都能找。后来的反应若已停用、隐藏或属于另一种试读，不连在一起',()=>{
  const book=remembered();
  const first='窗子关上了。',last='窗子碎了。';
  book.turns[0].answer!.reply=first+'雪'.repeat(360)+last;
  book.turns[1].author='窗子这一处，想再读一回。';
  const reply=()=>places(book,'窗子',last).filter(x=>x.source==='reply');
  expect(reply()).toHaveLength(2);
  expect(reply().map(x=>x.reaction)).toEqual([book.turns[1].author,book.turns[1].author]);
  book.pins=[{...book.pins[0],turn:book.turns[1].id,quote:'窗子',source:'author',paused:true}];
  expect(reply().some(x=>x.reaction)).toBe(false);
  book.pins=[];
  book.turns[1].hidden=true;
  expect(reply().some(x=>x.reaction)).toBe(false);
  book.turns[1].hidden=false;
  book.turns[1].aside={pinId:'p',turnId:'t0',hash:'z'};
  expect(reply().some(x=>x.reaction)).toBe(false);
  delete book.turns[1].aside;
  book.turns[0].receipt={promptVersion:'reader-letter-1'} as never;
  expect(reply().some(x=>x.reaction)).toBe(false);
});

it('从原话找回时排除隐藏轮、停用原句和跨过停用处拼接的词，保留真正的出处',()=>{
  const live={id:'a',at:'x',angle:'talk' as const,author:'旧话',answer:{
    reply:'旧话没有了后半段',clues:[{kind:'scene' as const,text:'换个办法'}],
  }};
  const b:IdeaState={revision:'x',turns:[live,{...live,id:'b',hidden:true},{...live,id:'c',answer:undefined}],
    pins:[{id:'p',turn:'a',source:'reply',quote:'没有了',reason:'',scope:'once',kind:'love',paused:true,person:''}]};
  expect(places(b,'没有了')).toEqual([]);
  expect(places(b,'话后')).toEqual([]);
  expect(places(b,'旧话').map(x=>x.source)).toEqual(['reply','author']);
  expect(places(b,'后半段')[0].left).toBe('');
  expect(places(b,'办法')[0]).toMatchObject({turn:'a',source:'clue',left:'换个'});
});

it('只记得自己怎么回的，可对照上轮搭档的原话，再挑选其中一句。回看不改变要发的材料',async()=>{
  const {api,props}=fixture();
  const book=remembered();
  book.turns[0].answer!.reply='开头的一句。'+'河'.repeat(450)+'\n她把凳子留在路边。\n她走了。';
  book.turns[1].author='这个我想了半天。';
  book.pins=[];
  vi.mocked(api.read).mockResolvedValue(book);
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await click('准备动笔');
  await click('带上我的话和搭档摘记');
  const preview=()=>document.querySelector('.idea-preview > p')!.textContent;
  const before=preview();
  expect(before).not.toContain('凳子');
  const field=document.querySelector('.idea-preview input')!;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'想了半天');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await click('回本书讨论找原话');
  const node=document.querySelector('.idea-recall details')!;
  expect(node.querySelector('summary')!.textContent).toContain('第 1 轮');
  await act(async()=>node.querySelector('summary')!.click());
  const lines=node.querySelector('.idea-earlier')!;
  expect(lines.textContent).toBe(book.turns[0].answer!.reply);
  const target=Array.from(lines.querySelectorAll('span')).find(s=>s.textContent!.includes('凳子'))!;
  const range=document.createRange();
  range.selectNodeContents(target);
  const selection=window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  await click('从上轮回答挑一句');
  selection.removeAllRanges();
  expect(preview()).toBe(before);
  expect(api.change).not.toHaveBeenCalled();
  expect(document.querySelector<HTMLTextAreaElement>('.idea-quote textarea')!.value).toBe('她把凳子留在路边。');
  expect(document.querySelector('.idea-quote')!.textContent).toContain('留个可能');
  await click('保存标记');
  expect(api.change).toHaveBeenCalledWith(homeScope,'rev1',expect.objectContaining({
    type:'mark',pin:expect.objectContaining({source:'reply',turn:'t0',quote:'她把凳子留在路边。',kind:'later'}),
  }));
  expect(props.onPrepare).not.toHaveBeenCalled();
});

it('回看时不能跨过一处停用的原话选字，也不自动改选整段',async()=>{
  const {api,props}=fixture(), book=remembered();
  book.turns[1].answer!.reply='开门。可选的原话1关门。';
  book.pins[0].paused=true;
  vi.mocked(api.read).mockResolvedValue(book);
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await click('准备动笔');
  const field=document.querySelector('.idea-preview input')!;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'讨论2');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await click('回本书讨论找原话');
  const details=document.querySelector('.idea-recall details')!;
  await act(async()=>details.querySelector('summary')!.click());
  const [a,b]=Array.from(details.querySelectorAll('.idea-earlier'));
  expect(details.textContent).not.toContain('可选的原话1');
  const range=document.createRange();
  range.setStart(a,0);range.setEnd(b,1);
  const selection=window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  await click('从上轮回答挑一句');
  selection.removeAllRanges();
  expect(details.textContent).toContain('请在同一段里选一句');
  expect(document.querySelector('.idea-quote')).toBeNull();
  expect(api.change).not.toHaveBeenCalled();
});

it('从回应回看只认相邻的普通讨论。掩掉停用的片段，不能连读，也不能跳过失败或另读的那一轮',()=>{
  const book=remembered();
  const reply=()=>previousReply(book,{turn:'t2',source:'author'});
  book.turns[1].answer!.reply='前一句。可选的原话1后一句。';
  book.pins[0].paused=true;
  expect(reply()).toEqual({turn:'t1',round:2,parts:['前一句。','后一句。'],masked:true});
  book.pins[0].turn='t3';
  book.pins[0].alsoPaused=['t1'];
  expect(reply()?.parts).toEqual(['前一句。','后一句。']);
  book.turns[1].answer!.reply='可选的原话1';
  expect(reply()).toBeUndefined();
  book.pins=[];
  expect(reply()).toBeDefined();
  expect(previousReply(book,{turn:'t2',source:'reply'})).toBeUndefined();
  expect(previousReply(book,{turn:'t0',source:'author'})).toBeUndefined();
  for (const index of [1,2]) {
    const saved=book.turns[index];
    for (const special of [{hidden:true},{answer:undefined},{receipt:{promptVersion:'reader-letter-1'}},
      {receipt:{promptVersion:'story-practice-1'}},{excerpts:[]},{aside:{pinId:'p',turnId:'t0',hash:'x'}}]){
      book.turns[index]={...saved,...special} as typeof saved;
      expect(reply()).toBeUndefined();
    }
    book.turns[index]=saved;
  }
});

it('单独试一条标记，预览先于发送，不夹带或清空常规输入',async()=>{
  const {props,api}=fixture();
  const scope={projectRoot:'/local/root',projectId:'active',workId:'work-1'};
  await act(async()=>root.render(<IdeaRoom {...props} scope={scope}/>));
  await put(room,'先聊第一句');
  await click('发给搭档');
  await click('标记搭档原话');
  await click('保存标记');
  await put(room,'我还没想好说什么');
  await click('标记和线索');
  await click('单独试试');
  expect(document.querySelector('.idea-material')?.textContent).toContain('还可以再想想。');
  expect(api.change).toHaveBeenCalledTimes(2);
  await click('我说不清哪里别扭，帮我开个头');
  expect(document.querySelector<HTMLTextAreaElement>('.idea-quote textarea')?.value).toContain('你会相信吗');
  expect(document.activeElement).toBe(document.querySelector('.idea-quote textarea'));
  expect(api.change).toHaveBeenCalledTimes(2);
  await put('.idea-quote textarea','她有别的办法吗？');
  expect(document.body.textContent).not.toContain('帮我开个头');
  await click('只试这条');
  expect(api.change).toHaveBeenLastCalledWith(scope,'later',{
    type:'ask',tryPin:'p1',author:'她有别的办法吗？',angle:'doubt',model:'model',effort:'high',
  });
  expect(value()).toBe('我还没想好说什么');
});

it('单独试试临时选读，不挪用外面的选读，折起后仍看得到这轮要带几章',async()=>{
  const {props,api}=fixture();
  const chapters=[1,2].map(n=>'manuscript/第'+n+'章.md');
  const read=vi.fn(async(path:string)=>({path,hash:String(chapters.indexOf(path)).repeat(64),
    content:'# 标题\n\n原来这本书还有下卷。<!--旁注-->'}));
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters,read}}/>));
  await put(room,'先聊第一句');
  await click('发给搭档');
  await click('标记搭档原话');
  await click('保存标记');
  await put(room,'另一个问题');
  await chooseForQuestion('给搭档读本部正文','第2章');
  await click('标记和线索');
  await click('单独试试');
  await put('.idea-quote textarea','他会去吗？');
  await click('选几章正文对照着想');
  expect(read).toHaveBeenCalledTimes(1);
  await click('连选几章');
  await click('选入 2 章');
  expect(document.body.textContent).not.toContain('旁注');
  await act(async()=>document.querySelector<HTMLButtonElement>('.idea-quote [aria-label="移除选读 第2章"]')!.click());
  await click('对照正文 · 已选 1 章');
  expect(api.change).toHaveBeenCalledTimes(2);
  await click('对照 1 章试这条');
  expect(api.change).toHaveBeenLastCalledWith(homeScope,'later',{
    type:'ask',tryPin:'p1',author:'他会去吗？',angle:'doubt',model:'model',effort:'high',
    pages:[{path:chapters[0],hash:'0'.repeat(64)}],
  });
  expect(value()).toBe('另一个问题');
  expect(document.querySelector('[aria-label="移除选读 第2章"]')).not.toBeNull();
});

it('单独试试能从我说过的话补前情，先看后选，仍能改回去',async()=>{
  const book=remembered(), send=vi.fn();
  book.turns[0].author='只有开着灯才能进站。我还没想好收尾。';
  await act(async()=>root.render(<TryIdea book={book} pin="abc" cancel={vi.fn()} send={send}/>));
  const question=()=>document.querySelector<HTMLTextAreaElement>('.idea-quote textarea')!;
  await click('我说不清哪里别扭，帮我开个头');
  const first=question().value;
  await click('从我说过的话里补前情');
  expect(question().value).toBe(first);
  expect(document.querySelector('.idea-material')?.textContent).not.toContain('开着灯');
  await click('添到问题里');
  expect(question().value).toContain('只有开着灯才能进站。');
  expect(question().value).toContain(first);
  expect(document.activeElement).toBe(question());
  expect(send).not.toHaveBeenCalled();
  await put('.idea-quote textarea',first);
  await click('只试这条');
  expect(send).toHaveBeenCalledWith(first,'doubt');
});

it('补前情不露出停用、单次和单独提问，不能越过省略处拼句或截断输入',async()=>{
  const book=remembered();
  book.turns[0].author='前段。不想带。后段。';
  book.turns[1].hidden=true;
  book.turns[2].author='本章用完';
  book.turns[3].excerpts=[];
  book.turns[4].aside={turnId:'t0',pinId:'x',hash:'x'};
  book.turns[5].answer=undefined;
  book.pins.push({...book.pins[0],id:'x',turn:'t0',quote:'不想带。',source:'author',paused:true},
    {...book.pins[0],id:'y',turn:'t2',quote:'本章用完',source:'author',scope:'once'},
    {...book.pins[0],id:'z',turn:'t7',quote:'可选的原话7'});
  await act(async()=>root.render(<TryIdea book={book} pin="z" cancel={vi.fn()} send={vi.fn()}/>));
  await click('从我说过的话里补前情');
  await act(async()=>document.querySelector<HTMLButtonElement>('button[aria-label="我说过的前情"]')!.click());
  const options=Array.from(document.querySelectorAll('[role="option"]'),x=>x.textContent);
  expect(options).toHaveLength(4);
  expect(options.join('')).not.toMatch(/不想带|前段。后段|本章用完|讨论[1-5]|可选的原话/);
  await click('第 1 轮 · 后段。');
  await click('添到问题里');
  expect(document.querySelector<HTMLTextAreaElement>('.idea-quote textarea')!.value).toBe('后段。');
  await put('.idea-quote textarea','字'.repeat(6000));
  expect(document.body.textContent).toContain('放不下');
  expect(Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='添到问题里')?.disabled).toBe(true);
});

it('连选先看到范围，默认到正在看的章，按章序放入，去掉一章不改变其余版本',async()=>{
  const {api,props}=fixture();
  const chapters=[1,2,3,4,5,10].map(n=>'manuscript/第'+n+'章.md');
  const read=vi.fn(async(path:string)=>({path,hash:String(chapters.indexOf(path)).repeat(64),
    content:'# 标题\n\n故事从这里起。<!--旁注-->。'}));
  const shelf={chapters:[chapters[5],...chapters.slice(0,5)],current:chapters[4],read};
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={shelf}/>));
  await click('连选几章');
  expect(read).not.toHaveBeenCalled();
  await click('选入 5 章');
  expect(read.mock.calls.map(x=>x[0])).toEqual(chapters.slice(0,5));
  expect(document.body.textContent).not.toContain('旁注');
  expect(api.change).not.toHaveBeenCalled();
  await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="移除选读 第2章"]')!.click());
  expect(document.body.textContent).toContain('非连续选读');
  const refs=chapters.slice(0,5).filter(p=>p!==chapters[1])
    .map(path=>({path,hash:String(chapters.indexOf(path)).repeat(64)}));
  const pending=storeQuestion({input:'后来呢',angle:'talk',pages:refs.map(p=>({...p,text:'稿件'})),resume:[],checkRoute:false});
  expect(pending).not.toContain('稿件');
  expect(openQuestion(pending,undefined,'').resume).toEqual(refs);
  await put(room,'后来呢');
  await click('发给搭档');
  expect(api.change).toHaveBeenCalledWith(homeScope,'',expect.objectContaining({pages:refs}));
  expect(document.body.textContent).not.toContain('仅这轮选读');
});
it('先读近稿再选旧章，按目录顺序只挪动已选版本，能撤回，不替作者发送',async()=>{
  const {api,props}=fixture();
  const chapters=[1,2,3,10].map(n=>'manuscript/第'+n+'章.md');
  const refs=chapters.map((path,i)=>({path,hash:String(i).repeat(64)}));
  const read=vi.fn(async(path:string)=>({...refs[chapters.indexOf(path)],content:'窗外下了雨。'}));
  const shelf={chapters:[chapters[3],...chapters.slice(0,3)],read};
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={shelf}/>));
  await chooseForQuestion('给搭档读本部正文','第10章');
  await chooseForQuestion('给搭档读本部正文','第2章');
  const order=()=>Array.from(document.querySelectorAll('[aria-label^="移除选读 "]'),b=>b.getAttribute('aria-label'));
  expect(order()).toEqual(['移除选读 第10章','移除选读 第2章']);
  await click('按目录顺序排');
  expect(order()).toEqual(['移除选读 第2章','移除选读 第10章']);
  await click('撤销排序');
  expect(order()).toEqual(['移除选读 第10章','移除选读 第2章']);
  await click('按目录顺序排');
  expect(read).toHaveBeenCalledTimes(2);
  expect(api.change).not.toHaveBeenCalled();
  await put(room,'这两回躲雨，听得出来差了几岁吗？');
  await click('发给搭档');
  expect(api.change).toHaveBeenCalledWith(homeScope,'',expect.objectContaining({pages:[refs[1],refs[3]]}));
});
it('给原有选读续加一段，只读新增章节，范围中已选的留在原位，后续调整不恢复撤掉的稿',async()=>{
  const {api,props}=fixture();
  const chapters=[1,2,3,4,10].map(n=>'manuscript/第'+n+'章.md');
  const read=vi.fn(async(path:string)=>({path,hash:'a'.repeat(64),content:'问她在哪儿。'}));
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters,read}}/>));
  await chooseForQuestion('给搭档读本部正文','第3章');
  await click('再连选几章');
  await chooseForQuestion('读到哪章','第4章');
  expect(document.body.textContent).toContain('已选的 1 章留在原位');
  await click('加上 3 章');
  expect(read.mock.calls.map(x=>x[0])).toEqual([chapters[2],chapters[0],chapters[1],chapters[3]]);
  await click('按目录顺序排');
  expect(document.body.textContent).toContain('第1章 至 第4章');
  await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="移除选读 第2章"]')!.click());
  expect(document.body.textContent).not.toContain('撤销排序');
  expect(api.change).not.toHaveBeenCalled();
  await click('只读这 3 章，听听感受');
  const [page,...rest]=[0,2,3].map(i=>({path:chapters[i],hash:'a'.repeat(64)}));
  expect(api.change).toHaveBeenCalledWith(homeScope,'',expect.objectContaining({type:'listen',page,rest}));
});
it('续加范围先用现有选读算总章数，超限不读，范围和原选重合只计一次',async()=>{
  const {api,props}=fixture();
  const chapters=Array.from({length:61},(_,i)=>'manuscript/第'+(i+1)+'章.md');
  const read=vi.fn(async(path:string)=>({path,hash:'b'.repeat(64),content:'快到了。'}));
  const shelf={chapters,current:chapters[60],read};
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={shelf}/>));
  await chooseForQuestion('给搭档读本部正文','第1章');
  await click('再连选几章');
  expect(document.body.textContent).toContain('加上 60 章');
  expect(document.body.textContent).toContain('最多选 60 章');
  await chooseForQuestion('从哪章开始','第2章');
  expect(document.body.textContent).toContain('最多选 60 章');
  await chooseForQuestion('从哪章开始','第3章');
  expect(document.body.textContent).toContain('加上 59 章');
  expect(document.body.textContent).not.toContain('最多选 60 章');
  expect(read).toHaveBeenCalledTimes(1);
  expect(api.change).not.toHaveBeenCalled();
});
it('补选中段读到空章时整段不加入，留下原选择和问题',async()=>{
  const {props,api}=fixture();
  const chapters=[1,2,3].map(n=>'manuscript/第'+n+'章.md');
  const read=vi.fn(async(path:string)=>({path,hash:'a'.repeat(64),content:path===chapters[1]?'# 章题':'谁说的。'}));
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters,read}}/>));
  await put(room,'她说完了吗？');
  await chooseForQuestion('给搭档读本部正文','第3章');
  await click('再连选几章');
  await click('加上 2 章');
  expect(document.body.textContent).toContain('第2章还没有正文');
  expect(document.querySelector('[aria-label="移除选读 第1章"]')).toBeNull();
  expect(document.querySelector('[aria-label="移除选读 第3章"]')).not.toBeNull();
  expect(value()).toBe('她说完了吗？');
  expect(api.change).not.toHaveBeenCalled();
});
it('连选超过容量，在读入前就能调整为尽量多带末尾或开头，不替作者去选',async()=>{
  const {api,props}=fixture();
  const chapters=Array.from({length:16},(_,i)=>'manuscript/第'+(i+1)+'章.md');
  const lengths=new Map(chapters.map((p,i)=>[p,i===15?12000:10600]));
  const read=vi.fn(async(path:string)=>({path,hash:'a'.repeat(64),content:'题'.repeat(lengths.get(path)!)}));
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters,read,lengths}}/>));
  await put(room,'最后他说什么了？');
  await click('连选几章');
  expect(document.body.textContent).toContain('超过本轮 16 万字符');
  await click('改到第15章为止');
  expect(document.body.textContent).toContain('选入 15 章');
  await chooseForQuestion('读到哪章','第16章');
  await click('改从第3章开始');
  expect(document.body.textContent).toContain('选入 14 章');
  expect(read).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain('仅这轮选读');
  await click('选入 14 章');
  expect(read.mock.calls.map(c=>c[0])).toEqual(chapters.slice(2));
  expect(document.body.textContent).toContain('第3章 至 第16章');
  expect(value()).toBe('最后他说什么了？');
  expect(api.change).not.toHaveBeenCalled();
});

it('长稿来信先在本机选好再发，放回时仍不发讨论，缩短后仍有原问题',async()=>{
  const {api,props}=fixture();
  const chapters=Array.from({length:16},(_,i)=>'manuscript/第'+(i+1)+'章.md');
  const lengths=new Map(chapters.map(p=>[p,10500]));
  const read=vi.fn(async(path:string)=>({path,hash:'b'.repeat(64),content:'呀'.repeat(10500)}));
  const writer=()=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent?.trim()==='发给搭档')!;
  const render=()=>act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters,read,lengths}}/>));
  await render();
  await put(room,'我还没决定。');
  await click('连选几章');
  expect(read).not.toHaveBeenCalled();
  await click('选入 16 章，只听感受');
  expect(read).toHaveBeenCalledTimes(16);
  expect(document.body.textContent).toContain('超过 16 万字符');
  expect(writer().disabled).toBe(true);
  expect(value()).toBe('我还没决定。');
  expect(api.change).not.toHaveBeenCalled();
  await act(async()=>root.render(null));
  await render();
  await click('核对版本并放回选读');
  expect(writer().disabled).toBe(true);
  await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="移除选读 第1章"]')!.click());
  expect(writer().disabled).toBe(false);
  await click('再连选几章');
  await click('加上 1 章，只听感受');
  await click('按目录顺序排');
  expect(writer().disabled).toBe(true);
  expect(api.change).not.toHaveBeenCalled();
  vi.mocked(api.change).mockResolvedValueOnce({...empty(),turns:[{id:'a',angle:'learn',author:'只读选中的正文',at:'x',
    answer:{reply:'记得。',clues:[]}}]});
  await click('只读这 16 章，听听感受');
  const [page,...rest]=chapters.map(path=>({path,hash:'b'.repeat(64)}));
  expect(api.change).toHaveBeenCalledWith(homeScope,'',{type:'listen',page,rest,model:'model',effort:'high'});
  expect(value()).toBe('我还没决定。');
  expect(document.body.textContent).not.toContain('核对选中的');
  expect(writer().disabled).toBe(false);
});

it('长稿来信不越过未保存稿，不凭短的旧索引偷偷舍弃超限章节',async()=>{
  const {api,props}=fixture();
  const chapters=Array.from({length:17},(_,i)=>'manuscript/第'+(i+1)+'章.md');
  const lengths=new Map(chapters.map(p=>[p,11000]));
  const read=vi.fn(async(path:string)=>({path,hash:'b'.repeat(64),content:'云'.repeat(12000)}));
  const render=(unsaved?:string)=>act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters,read,lengths,unsaved}}/>));
  await render(chapters[3]);
  await click('连选几章');
  expect(document.body.textContent).not.toContain('只听感受');
  await render();
  await click('选入 17 章，只听感受');
  expect(document.body.textContent).toContain('20 万');
  expect(document.body.textContent).not.toContain('仅这轮选读');
  expect(api.change).not.toHaveBeenCalled();
  for(const path of chapters)lengths.set(path,12000);
  await render();
  expect(document.body.textContent).not.toContain('只听感受');
});

it('估算只改范围，已选不重算，不能越过过长的一章或在读取出错后加上半份',async()=>{
  const {api,props}=fixture();
  const chapters=[1,2,3,4,5,6].map(i=>'manuscript/第'+i+'章.md');
  const lengths=new Map(chapters.map((p,i)=>[p,i===2||i===4 ? 12001 : 60]));
  const read=vi.fn(async(path:string)=>({path,hash:'b'.repeat(64),content:path===chapters[5]?'文'.repeat(12001):'旧稿。'}));
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters,read,lengths}}/>));
  await chooseForQuestion('给搭档读本部正文','第5章');
  await click('再连选几章');
  expect(document.body.textContent).toContain('第3章超过单章');
  expect(document.body.textContent).toContain('改到第2章为止');
  await click('改从第4章开始');
  expect(read).toHaveBeenCalledTimes(1);
  await click('加上 2 章');
  expect(read.mock.calls.map(c=>c[0])).toEqual([chapters[4],chapters[3],chapters[5]]);
  expect(document.body.textContent).toContain('这一章太长');
  expect(document.querySelectorAll('[aria-label^="移除选读 "]')).toHaveLength(1);
  expect(document.querySelector('[aria-label="移除选读 第5章"]')).not.toBeNull();
  expect(api.change).not.toHaveBeenCalled();
});

it('在空章连选不默认加进后文，也不留下读取失败前的半份预览',async()=>{
  const {api,props}=fixture();
  const chapters=[1,2,4].map(n=>'manuscript/第'+n+'章.md');
  const read=vi.fn(async(path:string)=>({path,hash:'a'.repeat(64),content:path===chapters[1]?'# 空章':'回来。'}));
  const shelf={chapters,read,current:'manuscript/第3章.md'};
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={shelf}/>));
  await click('连选几章');
  await click('选入 2 章');
  expect(read.mock.calls.map(x=>x[0])).toEqual(chapters.slice(0,2));
  expect(document.body.textContent).toContain('还没有正文');
  expect(document.body.textContent).not.toContain('仅这轮选读');
  expect(api.change).not.toHaveBeenCalled();
});
it('连选不越过未保存章，改选起止或放下全部只影响本地预览',async()=>{
  const {api,props}=fixture();
  const chapters=[1,2,3,4].map(n=>'manuscript/第'+n+'章.md');
  const read=vi.fn(async(path:string)=>({path,hash:'a'.repeat(64),content:'到家了。'}));
  const shelf={chapters,unsaved:chapters[1],read};
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={shelf}/>));
  await click('连选几章');
  expect(document.body.textContent).toContain('第2章还没保存');
  expect(read).not.toHaveBeenCalled();
  await chooseForQuestion('从哪章开始','第3章');
  await click('选入 2 章');
  expect(read.mock.calls.map(x=>x[0])).toEqual(chapters.slice(2));
  await click('全部移除');
  expect(document.body.textContent).not.toContain('仅这轮选读');
  expect(api.change).not.toHaveBeenCalled();
});
it('讨论可只为这次选已保存的正文，预览及移除不发请求，换轮不再默认携带',async()=>{
  const {props,api}=fixture();
  const path='manuscript/第二章.md',hash='2'.repeat(64);
  const shelf={chapters:['manuscript/第一章.md',path],unsaved:'manuscript/第一章.md',
    read:vi.fn(async (p:string)=>({path:p,hash,content:'# 暂题\n\n往回走。<!--不发送-->'}))};
  const scope={projectRoot:'/local/root',projectId:'active',workId:'work-1'};
  await act(async()=>root.render(<IdeaRoom {...props} scope={scope} shelf={shelf}/>));
  expect(shelf.read).not.toHaveBeenCalled();
  const choose=async()=>{
    await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="给搭档读本部正文"]')!.click());
    const options=[...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options.find(b=>b.textContent?.includes('第一章'))?.disabled).toBe(true);
    await act(async()=>options.find(b=>b.textContent?.includes('第二章'))!.click());
  };
  await choose();
  expect(document.body.textContent).toContain('往回走。');
  expect(document.body.textContent).not.toContain('不发送');
  await click('移除');
  expect(document.body.textContent).not.toContain('往回走。');
  await choose();
  await put(room,'他为什么要回头？');
  expect(api.change).not.toHaveBeenCalled();
  await click('发给搭档');
  expect(api.change).toHaveBeenCalledWith(scope,'',expect.objectContaining({pages:[{path,hash}],author:'他为什么要回头？'}));
  expect(document.body.textContent).not.toContain('往回走。');
  await put(room,'换一种呢？');
  await click('发给搭档');
  expect(vi.mocked(api.change).mock.calls[1][2]).not.toHaveProperty('pages');
});
it('单章来信与讨论分开发送，保留输入框里的话，不暗带讨论或原稿副本',async()=>{
  const {props,api}=fixture();
  const path='manuscript/问路.md',hash='2'.repeat(64);
  const shelf={chapters:[path],read:vi.fn(async()=>({path,hash,content:'# 章名\n\n往回走。'}))};
  const scope={projectRoot:'/local/root',projectId:'active',workId:'work-1'};
  await act(async()=>root.render(<IdeaRoom {...props} scope={scope} shelf={shelf}/>));
  expect(document.body.textContent).not.toContain('只读这一章');
  await put(room,'他为什么要回头？');
  await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="给搭档读本部正文"]')!.click());
  await act(async()=>[...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(b=>b.textContent?.includes('问路'))!.click());
  vi.mocked(api.change).mockResolvedValueOnce({...empty(),turns:[{id:'a',angle:'learn',author:'只读这一章',at:'x',
    receipt:{id:'a',state:'completed',startedAt:'x',promptVersion:'reader-letter-1'},answer:{reply:'那句话是对谁说的呢？',clues:[]}}]});
  await click('只读这一章，听听感受');
  expect(api.change).toHaveBeenCalledWith(scope,'',{type:'listen',page:{path,hash},model:'model',effort:'high'});
  expect(value()).toBe('他为什么要回头？');
  expect(document.body.textContent).toContain('读者来信');
  expect(document.body.textContent).not.toContain('往回走。');
  expect(document.body.textContent).not.toContain('标记我原话');
});
it('选好两章仍能只听感受，不夹带提问。连读与单章来信区分',async()=>{
  const {props,api}=fixture();
  const scope={projectRoot:'/local/root',projectId:'active',workId:'work-1'};
  const chapters=['前夜','明早'].map(x=>'manuscript/'+x+'.md'),hash='3'.repeat(64);
  const shelf={chapters,read:vi.fn(async(path:string)=>({path,hash,content:'天亮了。'}))};
  await act(async()=>root.render(<IdeaRoom {...props} scope={scope} shelf={shelf}/>));
  await put(room,'我最喜欢谁？');
  for(const name of ['明早','前夜']){
    await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="给搭档读本部正文"]')!.click());
    await act(async()=>[...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(b=>b.textContent?.includes(name))!.click());
  }
  const [page,other]=chapters.slice().reverse().map(path=>({path,hash}));
  vi.mocked(api.change).mockResolvedValueOnce({...empty(),turns:[{id:'a',angle:'learn',author:'只读选中的正文',at:'x',
    pages:[page,other].map(p=>({...p,characters:4})),
    receipt:{id:'a',state:'completed',startedAt:'x',promptVersion:'series-letter-1'},answer:{reply:'想看他怎么办。',clues:[]}}]});
  await click('只读这 2 章，听听感受');
  expect(api.change).toHaveBeenCalledWith(scope,'',{type:'listen',page,rest:[other],model:'model',effort:'high'});
  expect(value()).toBe('我最喜欢谁？');
  expect(document.body.textContent).toContain('连读来信');
  expect(document.body.textContent).not.toMatch(/单章试读|只读选中的正文|标记我原话/);
});
async function beside() {
  const {props,api}=fixture();
  const path='manuscript/渡口.md',other='manuscript/返程.md',hash='2'.repeat(64),body='她没有回头。';
  const scope={projectRoot:'/local/root',projectId:'active',workId:'work-1'};
  const shelf={chapters:[path,other,'manuscript/起身.md'],unsaved:'manuscript/起身.md',
    read:vi.fn(async(p:string)=>({path:p,hash,content:'# 暂题\n\n'+body+'<!--删掉的批注-->'}))};
  const book:IdeaState={revision:'q',pins:[{id:'p',turn:'t',quote:'她听见了',reason:'别替她回答',
    source:'reply',scope:'once',paused:true,person:'',kind:'love'}],turns:[
      {id:'t',at:'x',author:'听得见吗',angle:'talk',answer:{reply:'她听见了。',clues:[]}},
  ]};
  for (const label of ['读到手一顿','旧版本','另一个文件','已停用','失败的来信','讨论回复','长度不符']) {
    book.turns.push({id:label,angle:'learn',author:'只读',at:'x',hidden:label==='已停用',
      pages:[{path:label==='另一个文件'?other:path,hash:label==='旧版本'?'4'.repeat(64):hash,
        characters:body.length+Number(label==='长度不符')}],
      receipt:{id:label,state:label==='失败的来信'?'failed':'completed',startedAt:'x',
        promptVersion:label==='讨论回复'?'story-talk-pages-2':'reader-letter-1'},answer:{reply:label,clues:[]}});
  }
  vi.mocked(api.read).mockResolvedValue(book);
  const choose=async(label:string,which:string)=>{
    await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="'+label+'"]')!.click());
    const options=[...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options.find(b=>b.textContent?.includes('起身'))?.disabled).toBe(true);
    await act(async()=>options.find(b=>b.textContent?.includes(which))!.click());
  };
  await act(async()=>root.render(<IdeaRoom {...props} scope={scope} shelf={shelf}/>));
  await put(room,'下次想聊的事');
  return {api,shelf,scope,choose,path,hash};
}
it('在本机把喜欢的原话和同章同版来信放在一起，换稿后先核对，不把提示附给单章读者',async()=>{
  const {api,shelf,scope,choose,path}=await beside();
  await click('标记和线索');
  await click('对照正文');
  expect(shelf.read).not.toHaveBeenCalled();
  await choose('选一章对照原话','渡口');
  const view=()=>document.querySelector('.beside-idea')?.textContent;
  expect(view()).toContain('她听见了');
  expect(view()).toContain('别替她回答');
  expect(view()).toContain('她没有回头。');
  expect(view()).toContain('读到手一顿');
  expect(view()).toContain('另有 2 封');
  expect(view()).not.toMatch(/删掉的批注|暂题|旧版本|另一个文件|已停用|失败的来信|讨论回复|长度不符/);
  const hash='5'.repeat(64);
  shelf.read.mockResolvedValue({path,hash,content:'她回头了。'});
  await click('去讨论页准备单章试读');
  expect(view()).toContain('正文已变化');
  expect(view()).toContain('她回头了。');
  expect(view()).not.toContain('读到手一顿');
  expect(view()).toContain('另有 3 封');
  await click('去讨论页准备单章试读');
  expect(view()).toBeUndefined();
  expect(value()).toBe('下次想聊的事');
  expect(api.change).not.toHaveBeenCalled();
  vi.mocked(api.change).mockResolvedValue(empty());
  await click('只读这一章，听听感受');
  expect(api.change).toHaveBeenCalledWith(scope,'q',{type:'listen',page:{path,hash},model:'model',effort:'high'});
});
it('对照不挤掉已有选读，读错文件也不会留下上一次的稿和来信',async()=>{
  const {api,shelf,choose,path,hash}=await beside();
  await choose('给搭档读本部正文','返程');
  await click('标记和线索');
  await click('对照正文');
  await choose('选一章对照原话','渡口');
  const view=()=>document.querySelector('.beside-idea')?.textContent;
  expect(view()).not.toContain('去讨论页准备单章试读');
  expect(view()).toContain('讨论页已有选读');
  shelf.read.mockResolvedValue({path,hash,content:'读错文件'});
  await choose('选一章对照原话','返程');
  expect(view()).toContain('章节已变化');
  expect(view()).not.toMatch(/她没有回头|读错文件|读到手一顿/);
  await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  await click('讨论');
  expect(document.body.textContent).toContain('返程');
  expect(value()).toBe('下次想聊的事');
  expect(api.change).not.toHaveBeenCalled();
});
it('复读中退回标记，迟到的保存稿不能替作者切页选正文',async()=>{
  const {api,shelf,path,hash,choose}=await beside();
  await click('标记和线索');
  await click('对照正文');
  await choose('选一章对照原话','渡口');
  let finish!:()=>void;
  shelf.read.mockImplementationOnce(()=>new Promise(resolve=>{
    finish=()=>resolve({path,hash,content:'她没有回头。'});
  }));
  await click('去讨论页准备单章试读');
  await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  await act(async()=>finish());
  expect(document.querySelector('.beside-idea')).toBeNull();
  expect(document.body.textContent).toContain('对照正文');
  await click('讨论');
  expect(document.body.textContent).not.toContain('只读这一章');
  expect(value()).toBe('下次想聊的事');
  expect(api.change).not.toHaveBeenCalled();
});
it('准备动笔改要求时，旧提议跟着重选，实际带走与最后一次预览一致',async()=>{
  const {props,api}=fixture();
  const book:IdeaState={revision:'a',pins:[],turns:Array.from({length:28},(_,i)=>({
    id:String(i),author:'第'+i+'条想法',angle:'talk',at:String(i),
    answer:{reply:(i===3?'那把伞':i===8?'桥边店':'旧建议')+'详情。'.repeat(300),clues:[]},
  }))};
  vi.mocked(api.read).mockResolvedValue(book);
  await act(async()=>root.render(<IdeaRoom {...props}/>));
  await click('准备动笔');
  const preview=()=>document.querySelector('.idea-write details p')!.textContent;
  const selector='textarea[aria-label="这次的写作要求"]';
  await put(selector,'从那把伞说起。');
  expect(preview()).toContain('那把伞');
  expect(preview()).not.toContain('桥边店');
  await put(selector,'说说桥边店。');
  expect(preview()).not.toContain('那把伞');
  expect(preview()).toContain('桥边店');
  expect(document.body.textContent).toContain('长谈优先保留');
  expect(api.change).not.toHaveBeenCalled();
  const text=preview();
  await click('封存到试写集');
  expect(props.onPrepare).toHaveBeenCalledWith('说说桥边店。',expect.objectContaining({text}),'traces');
});
it.each([defaultScene,'留着这个结局。中间她为什么不走？'])('全书推演保留填写的要求和旧讨论，去掉默认写一场的指令 %s',async intent=>{
  const {props,api}=fixture();
  const onPlan=vi.fn(async (_text:string)=>true);
  await act(async()=>root.render(<IdeaRoom {...props} scope={{projectRoot:'/base',projectId:'x',workId:'m'}} onPlan={onPlan}/>));
  await put(room,'有个画面。');
  await click('发给搭档');
  await click('准备动笔');
  await put('textarea[aria-label="这次的写作要求"]',intent);
  await click('带去推演全书方向');
  const task=onPlan.mock.calls[0][0];
  expect(task).toContain('有个画面。');
  expect(task).toContain('还可以再想想。');
  expect(currentWritingIntent(task)).toBe(intent===defaultScene?'':intent);
  expect(task).not.toContain(defaultScene);
  expect(props.onPrepare).not.toHaveBeenCalled();
  expect(api.change).toHaveBeenCalledTimes(1);
});
it('选一条走法可先读、再改问法，只发一次，后续不替作者携带或采用',async()=>{
  const {props,api}=fixture();
  const direction={proposalId:'p',routeId:'a',text:'还没选的走法 · 甲\n下一场甲'};
  const scope={projectRoot:'/base',projectId:'x',workId:'m'};
  await act(async()=>root.render(<IdeaRoom {...props} scope={scope} seed="原始灵感" direction={direction}/>));
  expect(value()).toContain('中间');
  expect(document.body.textContent).toContain('下一场甲');
  expect(api.change).not.toHaveBeenCalled();
  await put(room,'这件事过后呢？');
  await click('发给搭档');
  expect(api.change).toHaveBeenCalledWith(scope,'',expect.objectContaining({author:'这件事过后呢？',direction,angle:'middle'}));
  expect(document.body.textContent).not.toContain('下一场甲');
  await put(room,'还有呢？');
  await click('发给搭档');
  expect(vi.mocked(api.change).mock.calls[1][2]).not.toHaveProperty('direction');
});
it('新书无名也可先聊，建书只预填，不发送',async()=>{
  const {api}=fixture();
  vi.stubGlobal('ideas',api);
  vi.stubGlobal('workbench',{suggestLocation:vi.fn(async()=>'/folder')});
  const create=vi.fn(async()=>{});
  await act(async()=>root.render(<StartBook mode="create" onClose={vi.fn()} onCreate={create}/>));
  await put('textarea[name=idea]','只想到一个结局。');
  await click('先聊这个想法');
  expect(create).toHaveBeenCalledWith(expect.objectContaining({idea:'只想到一个结局。',title:expect.stringMatching(/^未定名 /)}),true);
  expect(api.change).not.toHaveBeenCalled();
});
it('预填、讨论、主动选句和交到写作页各自需要作者操作',async()=>{
  const {api,props}=fixture();
  await act(async()=>root.render(<IdeaRoom {...props} seed="先聊"/>));
  expect(value()).toBe('先聊');expect(api.change).not.toHaveBeenCalled();
  await click('发给搭档');
  expect(value()).toBe('');expect(document.body.textContent).toContain('还可以再想想。');
  await click('标记搭档原话');
  expect(api.change).toHaveBeenCalledTimes(1);
  await click('保存标记');
  expect(api.change).toHaveBeenCalledTimes(2);
  await click('准备动笔');
  expect(props.onPrepare).not.toHaveBeenCalled();
  await put('textarea[aria-label="这次的写作要求"]','试第一章');
  await click('封存到试写集');
  expect(props.onPrepare).toHaveBeenCalledWith('试第一章',expect.objectContaining({text:expect.stringContaining('喜欢，未定')}),'traces');
  expect(props.onClose).toHaveBeenCalledTimes(1);
});
it('关闭讨论后恢复未发送的字，项目之间不会借用',async()=>{
  const {props}=fixture();
  const open=(id:string)=>act(async()=>root.render(<IdeaRoom key={id} {...props} scope={{study:id}}/>));
  await open('x');await put(room,'只在这里');
  await open('y');expect(value()).toBe('');
  await open('x');expect(value()).toBe('只在这里');
});

async function chooseForQuestion(label:string, text:string) {
  await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="'+label+'"]')!.click());
  const option=[...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(b=>b.textContent?.includes(text));
  expect(option?.disabled,text).toBe(false);
  await act(async()=>option!.click());
}
const blockedAsk=()=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent?.trim()==='发给搭档')?.disabled;
const draftChapters=['manuscript/旧址.md','manuscript/新家.md'];
function earlierPages() {
  const {api,props}=fixture();
  const pages=draftChapters.map((path,i)=>({path,characters:4,hash:String(i+1).repeat(64)})).reverse();
  const earlier:IdeaState['turns'][number]={id:'a',at:'',author:'他要去哪儿？',angle:'people',
    pages,answer:{reply:'新家。',clues:[]}};
  const read=vi.fn(async(path:string)=>({path,hash:pages.find(p=>p.path===path)!.hash,content:'旧书原文'}));
  function render({hidden=false,study=false,unsaved='',chapters=draftChapters}={}) {
    vi.mocked(api.read).mockResolvedValue({...empty(),turns:[{...earlier,hidden},
      {id:'b',at:'',author:'再说说。',angle:'talk',answer:{reply:'再想想。',clues:[]}}]});
    return act(async()=>root.render(<IdeaRoom {...props} scope={study?props.scope:homeScope} shelf={{chapters,read,unsaved}}/>));
  }
  return {render,api,read,pages};
}
const reread='核对版本，再选这 2 章';
it('再选旧讨论的正文保留手选顺序，含三十余章。发问前可收起讨论，重开须再核对',async()=>{
  const {api,props}=fixture();
  const chapters=Array.from({length:31},(_,i)=>'manuscript/稿件'+(i+1)+'.md');
  const pages=chapters.map((path,i)=>({path,characters:2,hash:i.toString(16).padStart(64,'0')})).reverse();
  const refs=pages.map(({path,hash})=>({path,hash}));
  const read=vi.fn(async(path:string)=>({path,hash:pages.find(p=>p.path===path)!.hash,content:'短篇'}));
  vi.mocked(api.read).mockResolvedValue({...empty(),turns:[{id:'a',at:'',author:'往哪儿去',angle:'talk',
    pages,answer:{reply:'走到码头。',clues:[]}}]});
  const render=()=>act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters,read}}/>));
  await render();
  await click('核对版本，再选这 31 章');
  expect(read.mock.calls.map(x=>x[0])).toEqual([...chapters].reverse());
  expect(document.body.textContent).toContain('仅这轮选读 · 31 章 · 共 62 字符');
  await act(async()=>root.render(null));
  await render();
  expect(read).toHaveBeenCalledTimes(31);
  expect(api.change).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain('核对版本，再选这 31 章');
  await click('核对版本并放回选读');
  await put(room,'要是没去呢？');
  await click('发给搭档');
  expect(vi.mocked(api.change).mock.calls[0][2]).toMatchObject({type:'ask',author:'要是没去呢？',pages:refs});
  expect(document.body.textContent).not.toContain('仅这轮选读 · 31 章');
  expect(read).toHaveBeenCalledTimes(62);
});
it('再选旧讨论的正文只在本地逐份核对，保留这次的问话和当时的阅读顺序，可逐章取消',async()=>{
  const {api,render,read,pages}=earlierPages();
  await render();
  await put(room,'那时候他知道吗？');
  expect(read).not.toHaveBeenCalled();
  await click(reread);
  expect(read.mock.calls.map(x=>x[0])).toEqual(pages.map(p=>p.path));
  expect(value()).toBe('那时候他知道吗？');
  expect(api.change).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain(reread);
  expect(document.body.textContent).toContain('仅这轮选读 · 2 章');
  const saved=localStorage.getItem(pendingKey(homeScope))!;
  expect(saved).not.toContain('旧书原文');
  expect(openQuestion(saved,undefined,'').resume).toEqual(pages.map(({path,hash})=>({path,hash})));
  await click('移除');
  await click('发给搭档');
  const action=vi.mocked(api.change).mock.calls[0][2];
  expect(action).toMatchObject({type:'ask',angle:'talk',author:'那时候他知道吗？',pages:[{path:pages[1].path,hash:pages[1].hash}]});
  expect(action).not.toHaveProperty('fromPages');
});
it('再选旧讨论的正文若第二章已换稿则全部留空，可以单独改选新稿',async()=>{
  const {api,render,read,pages}=earlierPages();
  await render();
  read.mockResolvedValueOnce({...pages[0],content:'旧书原文'})
    .mockResolvedValueOnce({...pages[1],hash:'f'.repeat(64),content:'重写一章'});
  await put(room,'再读一遍好吗？');
  await click(reread);
  expect(document.body.textContent).toContain('旧址已变化');
  expect(document.body.textContent).not.toContain('仅这轮选读');
  expect(value()).toBe('再读一遍好吗？');
  expect(api.change).not.toHaveBeenCalled();
  await chooseForQuestion('给搭档读本部正文','新家');
  expect(document.body.textContent).toContain('仅这轮选读 · 1 章');
});
it('再选旧讨论的正文不能碰未存稿，核对途中有修改也不收进来',async()=>{
  const {render,read,pages}=earlierPages();
  await render({unsaved:pages[1].path});
  await click(reread);
  expect(read).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('尚未保存');
  await render();
  let finish!:()=>void;
  read.mockImplementationOnce(async()=>{await new Promise<void>(resolve=>{finish=resolve;});return {...pages[0],content:'旧书原文'};});
  await click(reread);
  await render({unsaved:pages[1].path});
  await act(async()=>finish());
  expect(read).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toContain('仅这轮选读');
  expect(document.body.textContent).toContain('请重新核对');
});
it('再选旧讨论的正文不碰已停用的讨论、试写集和等待恢复的选章',async()=>{
  const {render,read,pages}=earlierPages();
  for (const argument of [{hidden:true},{study:true},{}]) {
    if(!('hidden' in argument || 'study' in argument))
      localStorage.setItem(pendingKey(homeScope),storeQuestion({...openQuestion('刚才呢？',undefined,''),resume:[pages[1]]}));
    await render(argument);
    expect(document.body.textContent).not.toContain(reread);
    await act(async()=>root.render(null));
  }
  expect(read).not.toHaveBeenCalled();
});
it('放开想不改变默认聊法，跨窗口保留待发选择，可切回一起想想',async()=>{
  const {api,props}=fixture();
  const render=()=>act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await render();
  expect(document.body.textContent).not.toContain('不要求搭档做摘记');
  await chooseForQuestion('这次怎么聊','放开想');
  await put(room,'聊点新鲜的');
  await act(async()=>root.render(null));await render();
  expect(value()).toBe('聊点新鲜的');
  expect(document.body.textContent).toContain('不要求搭档做摘记');
  await click('发给搭档');
  expect(api.change).toHaveBeenLastCalledWith(homeScope,'',expect.objectContaining({angle:'free'}));
  await chooseForQuestion('这次怎么聊','一起想想');
  await put(room,'能接着说吗');await click('发给搭档');
  expect(api.change).toHaveBeenLastCalledWith(homeScope,'new',expect.objectContaining({angle:'talk'}));
});
it('搭档未能回答时，保留问题、正文版本以及不附旧讨论的选择，等作者主动重试',async()=>{
  const {api,props}=fixture();
  const path=draftChapters[0],hash='4'.repeat(64);
  const shelf={chapters:[path],read:async()=>({path,hash,content:'走出去。'})};
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={shelf}/>));
  await put(room,'前几天说的事。');await click('发给搭档');
  await chooseForQuestion('给搭档读本部正文','旧址');
  await put(room,'接着呢？');await click('从正文重新想');
  const current=await api.read(homeScope);
  vi.mocked(api.change).mockResolvedValueOnce({...current,turns:[...current.turns,
    {id:'x',angle:'talk',author:'接着呢？',at:'x',problem:'已停止。'}]});
  await click('发给搭档');
  expect(value()).toBe('接着呢？');
  expect(api.change).toHaveBeenCalledTimes(2);
  expect(blockedAsk()).toBe(false);
  await click('发给搭档');
  const sent=vi.mocked(api.change).mock.calls;
  expect(sent[2][2]).toEqual(sent[1][2]);
  expect(sent[2][2]).toMatchObject({pages:[{path,hash}],fromPages:true});
  expect(value()).toBe('');
});
it('从正文重新想只管选中那一轮，关窗未发的问题不会悄悄改回去',async()=>{
  const {api,props}=fixture();
  const pages=draftChapters.map(path=>({path,hash:'5'.repeat(64),content:'有人收拾店面。'}));
  const shelf={chapters:draftChapters,read:async(path:string)=>pages.find(x=>x.path===path)!};
  const render=()=>act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={shelf}/>));
  await render();
  await put(room,'我想让她去上学');await click('发给搭档');
  await chooseForQuestion('给搭档读本部正文','旧址');
  await put(room,'那接下来呢？');
  await click('从正文重新想');
  const preview=()=>document.querySelector('.idea-compose .idea-preview')!.textContent;
  expect(preview()).not.toContain('让她去上学');
  expect(document.body.textContent).toContain('不带旧讨论');
  await click('移除');
  expect(blockedAsk()).toBe(true);
  expect(document.body.textContent).toContain('请先选好正文');
  await click('恢复旧讨论');
  expect(blockedAsk()).toBe(false);
  expect(preview()).toContain('让她去上学');
  await chooseForQuestion('给搭档读本部正文','旧址');
  await click('从正文重新想');
  await act(async()=>root.render(null));await render();
  expect(blockedAsk()).toBe(true);
  await click('核对版本并放回选读');
  expect(preview()).not.toContain('让她去上学');
  await click('发给搭档');
  expect(api.change).toHaveBeenLastCalledWith(homeScope,'new',expect.objectContaining({
    author:'那接下来呢？',fromPages:true,pages:[{path:draftChapters[0],hash:'5'.repeat(64)}],
  }));
  expect(preview()).toContain('让她去上学');
  await put(room,'往下呢？');await click('发给搭档');
  expect(vi.mocked(api.change).mock.calls[2][2]).not.toHaveProperty('fromPages');
});
it('从正文重新想时才可选择听自己说过的话，关窗保留这一轮的选择，发完即恢复',async()=>{
  const {api,props}=fixture();
  const path=draftChapters[0],hash='6'.repeat(64);
  const shelf={chapters:[path],read:async()=>({path,hash,content:'她在收拾店面。'})};
  const render=()=>act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={shelf}/>));
  await render();
  await put(room,'我想看她出门');await click('发给搭档');
  await chooseForQuestion('给搭档读本部正文','旧址');
  await put(room,'接下来呢？');
  const option=()=>document.querySelector<HTMLInputElement>('.idea-compose input[aria-label="也听听我说过的话"]');
  const preview=()=>document.querySelector('.idea-compose .idea-preview')!.textContent;
  expect(option()).toBeNull();
  await click('从正文重新想');
  expect(option()?.checked).toBe(false);
  await act(async()=>option()!.click());
  expect(preview()).toContain('我想看她出门');
  expect(preview()).toContain('只带你的话 1 轮');
  expect(preview()).not.toContain('还可以再想想');
  await act(async()=>root.render(null));await render();
  expect(blockedAsk()).toBe(true);
  await click('核对版本并放回选读');
  expect(option()?.checked).toBe(true);
  await click('发给搭档');
  expect(api.change).toHaveBeenLastCalledWith(homeScope,'new',expect.objectContaining({
    author:'接下来呢？',fromPages:'author',pages:[{path,hash}],
  }));
  expect(option()).toBeNull();
  expect(preview()).toContain('还可以再想想');
});
it('补答未发只记讨论版本与轮次，关窗后原话有变就先移除，损坏的选择不回退成普通讨论',async()=>{
  const {props,api}=fixture();
  const path=draftChapters[0],hash='a'.repeat(64),revision='b'.repeat(64);
  const fromPages={revision,reply:'talk-'+ 'f'.repeat(36)};
  const shelf={chapters:[path],read:async()=>({path,hash,content:'湖边。'})};
  const pending=storeQuestion({...openQuestion('这几天呢？',undefined,''),fromPages,resume:[{path,hash}]});
  expect(openQuestion(pending,undefined,'')).toMatchObject({fromPages,resume:[{path,hash}]});
  expect(openQuestion(pending.replace(revision,'残缺'),undefined,'').broken).toBe(true);
  localStorage.setItem(pendingKey(homeScope),pending);
  vi.mocked(api.read).mockResolvedValue({...empty(),revision:'c'.repeat(64),turns:[
    {id:fromPages.reply,at:'x',author:'想出去。',angle:'talk',answer:{reply:'当时还在家里。',clues:[]}},
    {id:'b',at:'x',author:'算啦。',angle:'talk',answer:{reply:'好。',clues:[]}},
  ]});
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={shelf}/>));
  await click('核对版本并放回选读');
  expect(value()).toBe('这几天呢？');
  expect(blockedAsk()).toBe(true);
  expect(document.querySelector('.idea-compose')?.textContent).toContain('原话或可用范围已变化');
  await click('不带这份回答');
  expect(blockedAsk()).toBe(false);
  expect(document.querySelector('.idea-compose')?.textContent).not.toContain('当时还在家里');
  expect(api.change).not.toHaveBeenCalled();
});
it('查作者的话可补当时的一份原答，查找本身不改变材料，改主意能去掉',async()=>{
  const {api,props}=fixture();
  const path=draftChapters[0],hash='d'.repeat(64);
  const shelf={chapters:[path],read:async()=>({path,hash,content:'她回来了。'})};
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={shelf}/>));
  for(const text of ['我还没想好','我很喜欢这句。','后来不用了。']){
    await put(room,text);await click('发给搭档');
  }
  await chooseForQuestion('给搭档读本部正文','旧址');
  await put(room,'接着呢？');
  await click('从正文重新想');
  await act(async()=>document.querySelector<HTMLInputElement>('.idea-compose input[aria-label="也听听我说过的话"]')!.click());
  const words=()=>document.querySelector('.idea-compose .idea-preview p')!.textContent;
  const field=document.querySelector('.idea-compose .idea-preview input')!;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'很喜欢');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  expect(words()).not.toContain('还可以再想想');
  await click('带上第1轮的回答');
  expect(words()?.split('还可以再想想')).toHaveLength(2);
  expect(words()).toContain('后来不用了');
  await click('不带这份回答');
  expect(words()).not.toContain('还可以再想想');
  await click('带上第1轮的回答');
  expect(api.change).toHaveBeenCalledTimes(3);
  await click('发给搭档');
  expect(api.change).toHaveBeenLastCalledWith(homeScope,'new',expect.objectContaining({
    fromPages:{revision:'new',reply:'t0'},author:'接着呢？',pages:[{path,hash}],
  }));
  expect(document.body.textContent).not.toContain('不带这份回答');
});
it('按问题找章只在本机预览，不能替作者选中、提交或沿用已变化的稿件',async()=>{
  const {props,api}=fixture();
  const path=draftChapters[0],hash='a'.repeat(64);
  const read=vi.fn(async()=>({path,hash,content:'# 一\n来回走了几趟。'}));
  const find=vi.fn(async()=>({hits:[{path,hash,start:0,end:2,quote:'来回',before:'那天',after:'走了几趟。'}],skipped:0,total:1}));
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters:draftChapters,read,find}}/>));
  await put(room,'他为什么要来回走？');
  await click('按问题找章');
  expect(find).toHaveBeenCalledWith(expect.objectContaining({text:value(),order:'closest'}));
  expect(document.body.textContent).toContain('那天来回走了几趟。');
  expect(read).not.toHaveBeenCalled();
  expect(api.change).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain('仅这轮选读');
  read.mockResolvedValueOnce({path,hash:'b'.repeat(64),content:'改过的'});
  await click('选读旧址');
  expect(document.body.textContent).toContain('已变化');
  expect(document.body.textContent).not.toContain('仅这轮选读');
  await click('重新找章');
  await click('选读旧址');
  expect(document.body.textContent).toContain('仅这轮选读');
  expect(value()).toBe('他为什么要来回走？');
  expect(api.change).not.toHaveBeenCalled();
  await click('发给搭档');
  expect(api.change).toHaveBeenCalledWith(homeScope,expect.any(String),expect.objectContaining({pages:[{path,hash}]}));
});
it('找章可在本机逐处看，同名各章一并选读必须再核对每一版，失败不留半份',async()=>{
  const {props,api}=fixture();
  const [a,b]=draftChapters;
  const literalPages=draftChapters.map((path,i)=>({path,hash:'ab'[i].repeat(64)}));
  const content='小满起床。'+'早'.repeat(145)+'小满还没还给我。'+'晚'.repeat(145)+'小满下班。';
  const read=vi.fn(async(path:string)=>({...literalPages[path===a?0:1],content}));
  const find=vi.fn(async({exact}:{exact?:true})=>({
    hits:literalPages.map(ref=>({...ref,start:0,end:2,quote:'小满',before:'',after:'起床。',occurrences:3})),
    total:2,skipped:0,...(exact&&{literalPages})
  }));
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters:draftChapters,read,find}}/>));
  await put(room,'小满');
  await click('按问题找章');
  expect(document.body.textContent).not.toContain('还没还给我');
  expect(document.body.textContent).not.toContain('一起选读');
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValueOnce({path:a,hash:'changed',content:'新稿不用展示'});
  await click('章内 3 处');
  expect(document.body.textContent).toContain('已变化');
  expect(document.body.textContent).not.toContain('新稿不用展示');
  await click('章内 3 处');
  expect(document.body.textContent).toContain('小满还没还给我');
  expect(document.body.textContent).not.toContain('仅这轮选读');
  await click('逐字找章');
  expect(document.body.textContent).not.toContain('还没还给我');
  await click('核对命中的 2 章');
  read.mockResolvedValueOnce({...literalPages[0],content}).mockResolvedValueOnce({path:b,hash:'changed',content});
  await click('一起选读 2 章');
  expect(document.body.textContent).toContain('已变化');
  expect(document.body.textContent).not.toContain('仅这轮选读');
  await click('选读新家');
  await click('再选读 1 章');
  expect(api.change).not.toHaveBeenCalled();
  await click('发给搭档');
  expect(api.change).toHaveBeenCalledWith(homeScope,expect.any(String),expect.objectContaining({pages:[literalPages[1],literalPages[0]]}));
});
it('章内跳到下一页要重看版本，换词和返回都不会展示旧稿或往问题里贴原句',async()=>{
  const {props,api}=fixture();
  const path=draftChapters[0], hash='a'.repeat(64);
  const content='小满到。'.repeat(12)+'他'.repeat(120)+'小满从那头过河来。';
  const read=vi.fn(async()=>({path,hash,content}));
  const find=vi.fn(async()=>({
    hits:[{path,hash,quote:'小满',start:0,end:2,before:'',after:'到。',occurrences:13}],
    total:1,skipped:0
  }));
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters:draftChapters,read,find}}/>));
  await put(room,'小满来过几回？');
  await click('按问题找章');
  await click('章内 13 处');
  expect(document.body.textContent).not.toContain('过河来');
  await click('本章下一组');
  expect(document.body.textContent).toContain('过河来');
  read.mockResolvedValueOnce({path,hash:'v2',content:'没送过的船'});
  await click('本章上一组');
  expect(document.body.textContent).toContain('已变化');
  expect(document.body.textContent).not.toMatch(/过河来|没送过的船/);
  await click('收起查找');
  expect(value()).toBe('小满来过几回？');
  expect(api.change).not.toHaveBeenCalled();
});
it('圈住找章预览中的原话往下查，再回原问题的那一页，不会移动或追加选读',async()=>{
  const {props,api}=fixture();
  const [a,b]=draftChapters;
  const hit=(path:string,quote:string)=>({path,hash:'a'.repeat(64),quote,start:2,end:2+quote.length,before:'看见',after:'裁缝进来了。'});
  const read=vi.fn(async(path:string)=>({path,hash:'a'.repeat(64),content:'# 一\n\n看见老师傅进来了。'}));
  const find=vi.fn()
    .mockResolvedValueOnce({hits:[hit(a,'师傅')],total:9,skipped:0})
    .mockResolvedValueOnce({hits:[hit(b,'老')],total:9,skipped:0})
    .mockResolvedValueOnce({hits:[hit(a,'老裁缝')],total:1,skipped:1})
    .mockResolvedValueOnce({hits:[hit(b,'新写法')],total:9,skipped:0});
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters:draftChapters,read,find}}/>));
  await put(room,'这位师傅是谁？');
  await click('按问题找章');
  await click('下一组');
  const p=document.querySelector('.idea-find article p')!;
  const range=document.createRange();
  // 可跨行内的高亮，不能跨到别章或命中位置之外的界面文字。
  range.setStart(p.querySelector('mark')!.firstChild!,0);
  range.setEnd(p.lastChild!,2);
  await act(async()=>{
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    p.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  });
  expect(find).toHaveBeenCalledTimes(2);
  await click('用所选原话再找');
  expect(find).toHaveBeenLastCalledWith(expect.objectContaining({text:'老裁缝',exact:true,order:'oldest',offset:0}));
  expect(read).not.toHaveBeenCalled();
  await click('选读旧址');
  await click('返回上次查找');
  expect(find).toHaveBeenLastCalledWith(expect.objectContaining({text:'这位师傅是谁？',order:'closest',offset:6}));
  expect(document.querySelector('.idea-find mark')?.textContent).toBe('新写法');
  expect(document.body.textContent).toContain('仅这轮选读');
  expect(value()).toBe('这位师傅是谁？');
  expect(read).toHaveBeenCalledTimes(1);
  expect(api.change).not.toHaveBeenCalled();
  await click('发给搭档');
  expect(api.change).toHaveBeenLastCalledWith(homeScope,expect.any(String),expect.objectContaining({pages:[{path:a,hash:'a'.repeat(64)}]}));
});

it('查原话可手输，翻页和改次序保留逐字要求。跨两条结果拖选不生成新搜索',async()=>{
  const {props,api}=fixture();
  const read=vi.fn(),find=vi.fn(async()=>({hits:draftChapters.slice(0,2).map(path=>({
    path,hash:'a'.repeat(64),quote:'唱片',start:0,end:2,before:'找人',after:'店。'
  })),total:8,skipped:0}));
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters:draftChapters,read,find}}/>));
  await put(room,'唱片');
  await click('按问题找章');
  const [one,two]=document.querySelectorAll('.idea-find article p');
  const range=document.createRange();
  range.setStart(one.firstChild!,0);
  range.setEnd(two.lastChild!,1);
  await act(async()=>{
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    two.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  });
  expect(document.body.textContent).not.toContain('用所选原话再找');
  await click('逐字找章');
  await click('先看近章');
  await click('下一组');
  expect(find).toHaveBeenLastCalledWith(expect.objectContaining({text:'唱片',exact:true,order:'latest',offset:6}));
  await click('重新找章');
  expect(find).toHaveBeenLastCalledWith(expect.objectContaining({text:'唱片',order:'closest',offset:0}));
  await click('收起查找');
  expect(document.body.textContent).not.toContain('返回上次查找');
  expect(read).not.toHaveBeenCalled();
  expect(api.change).not.toHaveBeenCalled();
});
function preparedQuestion(){
  const {props,api}=fixture();
  const read=vi.fn(async(path:string)=>({path,hash:(path===draftChapters[0]?'a':'b').repeat(64),
    content:'# 题\n\n上次的正文 '+path+'<!--没给人看的话-->'}));
  const open=(id:string,scope=homeScope,unsaved?:string)=>act(async()=>root.render(
    <IdeaRoom key={id} {...props} scope={scope} shelf={{chapters:draftChapters,read,unsaved}}/>));
  const prepare=async()=>{
    await open('1');
    await chooseForQuestion('这次怎么聊','我来写');
    expect(document.body.textContent).toContain('试笔说说得失，不动原稿');
    await put(room,'两回差在哪儿？');
    await chooseForQuestion('给搭档读本部正文','新家');
    await chooseForQuestion('给搭档读本部正文','旧址');
    read.mockClear();
  };
  return {api,read,open,prepare};
}
it('重开没发出的问题，要先亲自放回同一版选读，原来选的聊法仍然在',async()=>{
  const {api,read,open,prepare}=preparedQuestion();
  await prepare();
  expect(JSON.stringify(localStorage)).not.toMatch(/上次的正文|没给人看/);
  await open('other',{...homeScope,localCopyId:'copy'});
  expect(value()).toBe('');
  expect(document.body.textContent).not.toContain('上次选过');
  await open('other-book',{...homeScope,workId:'other'});
  expect(value()).toBe('');
  await open('2');
  expect(blockedAsk()).toBe(true);
  expect(read).not.toHaveBeenCalled();
  expect(value()).toBe('两回差在哪儿？');
  expect(document.body.textContent).toContain('《新家》、《旧址》');
  await put(room,'两次各有哪里好？');
  await click('核对版本并放回选读');
  expect(read.mock.calls.map(([key])=>key)).toEqual([...draftChapters].reverse());
  expect(document.body.textContent).toContain('上次的正文');
  expect(document.body.textContent).not.toContain('没给人看');
  expect(api.change).not.toHaveBeenCalled();
  await click('发给搭档');
  expect(api.change).toHaveBeenCalledWith(homeScope,'',expect.objectContaining({
    angle:'learn',author:'两次各有哪里好？',pages:[
      {path:draftChapters[1],hash:'b'.repeat(64)},{path:draftChapters[0],hash:'a'.repeat(64)}],
  }));
  await open('3');
  expect(value()).toBe('');
  expect(document.body.textContent).not.toContain('上次选过');
});
it('两章里有一章已改，不偷偷留下另一章，也不替作者换成新稿',async()=>{
  const {api,read,open,prepare}=preparedQuestion();
  await prepare();
  await open('2',homeScope,draftChapters[1]);
  await click('核对版本并放回选读');
  expect(read).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('尚未保存');
  await open('3');
  const get=read.getMockImplementation()!;
  read.mockImplementation(async(path)=>path===draftChapters[0]?{path,hash:'c'.repeat(64),content:'不再一样。'}:get(path));
  await click('核对版本并放回选读');
  expect(document.body.textContent).toContain('旧址已变化');
  expect(document.body.textContent).not.toMatch(/上次的正文|不再一样/);
  expect(blockedAsk()).toBe(true);
  await click('放下上次的选读');
  await click('发给搭档');
  expect(vi.mocked(api.change).mock.calls[0][2]).not.toHaveProperty('pages');
});
it('核对旧版本时切书，迟到的读取不能改写新问题',async()=>{
  const {api,read,open,prepare}=preparedQuestion();
  await prepare();
  await open('2');
  let done!:()=>void;
  const get=read.getMockImplementation()!;
  read.mockImplementationOnce(path=>new Promise(resolve=>{done=()=>resolve(get(path));}));
  await click('核对版本并放回选读');
  await open('3',{...homeScope,workId:'next'});
  await put(room,'先放在这里。');
  await act(async()=>done());
  expect(read).toHaveBeenCalledTimes(1);
  expect(value()).toBe('先放在这里。');
  expect(document.body.textContent).not.toContain('上次的正文');
  expect(api.change).not.toHaveBeenCalled();
});
it('别的走法和旧问题相遇，先确认。重开时不存走法原文，不默认再带',async()=>{
  const {props,api}=fixture();
  const direction={proposalId:'a',routeId:'b',text:'未选路线原文'};
  const open=(i:string,withPlan=false)=>act(async()=>root.render(<IdeaRoom {...props} key={i}
    scope={homeScope} direction={withPlan?direction:undefined}/>));
  await open('a');
  await put(room,'这人会去吗？');
  await open('b',true);
  expect(blockedAsk()).toBe(true);
  await click('一起聊');
  expect(blockedAsk()).toBe(false);
  expect(JSON.stringify(localStorage)).not.toContain(direction.text);
  await open('c');
  expect(blockedAsk()).toBe(true);
  await click('这次不带走法');
  expect(api.change).not.toHaveBeenCalled();
  await click('发给搭档');
  expect(vi.mocked(api.change).mock.calls[0][2]).not.toHaveProperty('direction');
});
it('旧输入可读，缺少副本号的不同位置分开。暂存破损不能把记录当作问题传出',()=>{
  expect(pendingKey({...homeScope,localCopyId:undefined})).not.toBe(pendingKey({...homeScope,localCopyId:undefined,projectRoot:'/elsewhere'}));
  expect(openQuestion('普通问题',undefined,'').input).toBe('普通问题');
  const raw=storeQuestion({...openQuestion('普通问题',undefined,''),angle:'people'});
  expect(openQuestion(raw.slice(0,-1),undefined,'')).toMatchObject({broken:true,input:'',resume:[]});
});
it('确认前不发提纲的后续轮次，手动逐轮选择，不把提纲暴露给当下的搭档',async()=>{
  const {api}=fixture();
  const raw='【讨论】q1\n起点\n---\n尚未知晓的要求\n【动笔】\n开篇\n---\n次章';
  expect(parseOutline(raw).lines).toEqual(['起点','尚未知晓的要求']);
  expect(()=>parseOutline('【讨论】q1\n正文')).toThrow();
  const desk:StudyApi={
    inbox:vi.fn(async(kind,name)=>name?{text:raw}:{names:['one.txt'],folder:'local'}),
    state:vi.fn(),start:vi.fn(),combine:vi.fn(),attach:vi.fn(),judge:vi.fn(),stop:vi.fn(),
    register:vi.fn(async()=>({books:[],available:[]})),
  };
  await act(async()=>root.render(<IdeaEntry api={desk} ideas={api} defaultEffort="high" defaultModel="m" close={vi.fn()} onDone={vi.fn()}/>));
  await click('查看本机待选材料');await click('预览 one.txt');await click('打开讨论');
  await click('填入提纲第 1 句');
  expect(value()).toBe('起点');expect(api.change).not.toHaveBeenCalled();
  await click('发给搭档');
  expect(JSON.stringify(vi.mocked(api.change).mock.calls)).not.toContain('尚未知晓');
  await click('填入提纲第 2 句');
  expect(value()).toBe('尚未知晓的要求');
  await click('发给搭档');
  await click('准备动笔');await click('封存到试写集');
  const items=parseBriefs(vi.mocked(desk.register).mock.calls[0][1]);
  expect(items.map(i=>i.intent)).toEqual(['开篇','次章']);
  expect(items[1].references).toContain('尚未知晓的要求');
  expect(desk.start).not.toHaveBeenCalled();
});

it('从回答里的引号对旧章，先看原句，再单独选一章，原问题不动，绝不直接发问',async()=>{
  const {api,props}=fixture();
  const pages=draftChapters.map((path,i)=>({path,characters:5,hash:String(i+1).repeat(64)}));
  const line='哪天再来一趟？';
  const read=vi.fn(async(path:string)=>path===pages[0].path
    ? {...pages[0],content:'小声问：“'+line+'”\n姑娘摇一摇头。'}
    : {...pages[1],content:'再想想。',hash:'a'.repeat(64)});
  const turn={id:'past',at:'',author:'谁说的？',angle:'talk' as const,pages,
    answer:{reply:'他说“'+line+'”后来呢？试一句“太晚不来了。”',clues:[]}};
  vi.mocked(api.read).mockResolvedValue({...empty(),turns:[turn]});
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope} shelf={{chapters:draftChapters,read}}/>));
  await put(room,'不是另一个人问的吗？');
  expect(read).not.toHaveBeenCalled();
  await click('核对引号里的话');
  expect(read.mock.calls.map(c=>c[0])).toEqual(draftChapters);
  expect(document.body.textContent).toContain('姑娘摇一摇头');
  expect(document.body.textContent).toContain('版本不符');
  expect(document.body.textContent).toContain('没在已核对的稿里找到');
  expect(document.querySelector('.reply-sources mark')?.textContent).toBe(line);
  expect(document.body.textContent).not.toContain('仅这轮选读');
  await click('选这章追问');
  expect(read).toHaveBeenCalledTimes(3);
  expect(value()).toBe('不是另一个人问的吗？');
  expect(api.change).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('仅这轮选读 · 1 章');
  expect(document.body.textContent).not.toContain('选这章追问');
  await click('发给搭档');
  expect(vi.mocked(api.change).mock.calls[0][2]).toMatchObject({
    type:'ask',author:'不是另一个人问的吗？',pages:[{path:pages[0].path,hash:pages[0].hash}]
  });
});

it('引句不越过未存稿，全部缺席不说没找到。原稿不符也不能沿用，停用后不再核对',async()=>{
  const {api,props}=fixture();
  const path=draftChapters[0],hash='e'.repeat(64),line='借我一把尺。';
  const old={path,hash,content:line};
  const read=vi.fn(async()=>old);
  const turn={id:'last',at:'',author:'谁说的？',angle:'talk' as const,pages:[{path,hash,characters:6}],
    answer:{reply:'他说“'+line+'”',clues:[]}};
  const render=async(unsaved='',latest=hash,hidden=false,study=false)=>{
    vi.mocked(api.read).mockResolvedValue({...empty(),turns:[{...turn,hidden}]});
    await act(async()=>root.render(<IdeaRoom {...props} scope={study?props.scope:homeScope}
      shelf={{chapters:draftChapters,read,unsaved,version:()=>latest}}/>));
  };
  await render(path);
  await click('核对引号里的话');
  expect(read).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('本机核对了 0 章');
  expect(document.body.textContent).not.toContain('没在已核对的稿里找到');
  await render();
  await click('重新核对引句');
  expect(document.querySelector('.reply-sources mark')?.textContent).toBe(line);
  read.mockResolvedValueOnce({...old,hash:'c'.repeat(64)});
  await click('选这章追问');
  expect(document.body.textContent).toContain('已变化，请移除再选');
  expect(document.body.textContent).not.toContain('仅这轮选读');
  await render('','c'.repeat(64));
  expect(document.querySelector('.reply-sources mark')).toBeNull();
  expect(document.body.textContent).toContain('选读稿有变化');
  for (const mode of ['hidden','study']){
    await act(async()=>root.render(null));
    await render('',hash,mode==='hidden',mode==='study');
    expect(document.body.textContent).not.toContain('核对引号里的话');
  }
  expect(api.change).not.toHaveBeenCalled();
});

const pointingTurn={id:'talk-'+'b'.repeat(36),author:'我在犹豫。',at:'x',angle:'talk' as const,
  answer:{reply:'那扇门。有人在等。没人叫他。',clues:[]}};
it('回听讨论时按需读出选句，折起移除正文，停用后不能借旧位置看原话',async()=>{
  const point={turn:pointingTurn.id,start:4,end:8,round:1};
  const render=(hidden=false)=>act(async()=>root.render(<PreviousPoint
    book={{...empty(),turns:[{...pointingTurn,hidden}]}} point={point}/>));
  const label='当时指的是第1轮回答里的一段话';
  const expanded=()=>node.querySelector('button')?.getAttribute('aria-expanded');
  await render();
  expect(node.textContent).not.toContain('有人在等');
  expect(expanded()).toBe('false');
  await click(label);
  expect(expanded()).toBe('true');
  expect(node.querySelector('blockquote')?.textContent).toBe('有人在等');
  await click(label);
  expect(node.textContent).not.toContain('有人在等');
  await click(label);
  await render(true);
  expect(node.textContent).toContain('现在不能查看这段引用');
  expect(node.textContent).not.toContain('有人在等');
});
function pointingRoom(){
  const {props}=fixture();
  const book:IdeaState={...empty(),turns:[pointingTurn],revision:'a'.repeat(64)};
  const api={read:vi.fn(async()=>book),change:vi.fn(async()=>({...book,turns:[pointingTurn,{...pointingTurn,id:'t2'}]})),stop:vi.fn()};
  const open=()=>act(async()=>root.render(<IdeaRoom {...props} api={api} scope={homeScope}/>));
  return {book,api,open};
}
function highlightReply(where:Element,start:number,end:number){
  const text=where.querySelector('div')!.firstChild!;
  const selection=window.getSelection()!;
  const range=document.createRange();
  range.setStart(text,start);range.setEnd(text,end);
  selection.removeAllRanges();selection.addRange(range);
}
it('在原回答上直接摘去动笔，先复核节选、标记、后一句和可选章目，不发问，不改草稿',async()=>{
  const {api,props}=fixture();
  const path='manuscript/第二章.md',hash='a'.repeat(64);
  const book:IdeaState={...empty(),turns:[{...pointingTurn,pages:[{path,hash,characters:88}]},
    ...Array.from({length:7},(_,i)=>({...pointingTurn,id:'t'+i,author:'要是他不肯呢？',answer:{reply:'没选的第'+i+'轮',clues:[]}}))]};
  vi.mocked(api.read).mockResolvedValue(book);
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await put(room,'我还没想好');
  await click('准备动笔');
  await put('textarea[aria-label="这次的写作要求"]','就再写到明天吧。');
  await click('讨论');
  const search=document.querySelector<HTMLInputElement>('input[aria-label="找以前说过的话"]')!;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'有人在等');
    search.dispatchEvent(new Event('input',{bubbles:true}));
  });
  highlightReply(document.querySelector('.idea-line.reply')!,4,8);
  await click('摘到准备动笔');
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="第1轮回答节选"]')?.value).toBe('有人在等');
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="这次的写作要求"]')?.value).toBe('就再写到明天吧。');
  expect(document.body.textContent).toContain('紧接着我说　要是他不肯呢？');
  expect(props.onPrepare).not.toHaveBeenCalled();
  expect(api.change).not.toHaveBeenCalled();
  await click('讨论');
  expect(value()).toBe('我还没想好');
  await click('准备动笔');
  await click('带到写作页');
  expect(props.onPrepare).toHaveBeenCalledWith('就再写到明天吧。',expect.objectContaining({
    text:expect.stringMatching(/我在犹豫。\n搭档回答节选（其余略）　有人在等\n紧接着我说　要是他不肯呢？$/),
  }),'chosen',[{round:1,pages:[{path,hash}]}]);
});
it('默认附上紧接着的发言，允许这一次取消。另选后一轮、移除再选前一轮都能说清',async()=>{
  const {api,props}=fixture();
  const book:IdeaState={...empty(),turns:[pointingTurn,{...pointingTurn,id:'next',author:'我已经知道那天的事了。'}]};
  vi.mocked(api.read).mockResolvedValue(book);
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await click('准备动笔');await click('这次自己挑');
  const follow=()=>document.querySelector<HTMLInputElement>('[aria-label="随第1轮附上第2轮我说的话"]');
  const flip=(i:number)=>act(async()=>document.querySelector<HTMLInputElement>('[aria-label="带上第'+i+'轮原话"]')!.click());
  expect(follow()).toBeNull();
  await flip(1);expect(follow()?.checked).toBe(true);
  await act(async()=>follow()!.click());
  await flip(2);expect(follow()).toBeNull();
  expect(document.body.textContent).toContain('已另外选了第2轮');
  await flip(2);expect(follow()?.checked).toBe(false);
  await flip(1);await flip(1);expect(follow()?.checked).toBe(true);
  await act(async()=>follow()!.click());
  await click('带到写作页');
  expect(props.onPrepare).toHaveBeenCalledWith(defaultScene,expect.objectContaining({
    text:expect.not.stringContaining('我已经知道那天的事了。'),
  }),'chosen');
});
it('未划选时可填写，非原话不能从这儿带走，不能覆盖刚才的手选',async()=>{
  const {open,api}=pointingRoom();
  await open();window.getSelection()?.removeAllRanges();
  await click('摘到准备动笔');
  const input='textarea[aria-label="填入这份回答里的原话"]';
  await put(input,'我没说过');
  expect(document.body.textContent).toContain('请按这份回答里的原话填写');
  await put(input,'有人在等');
  await click('摘取这段');
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="第1轮回答节选"]')?.value).toBe('有人在等');
  expect(api.change).not.toHaveBeenCalled();
  await click('讨论');
  highlightReply(document.querySelector('.idea-line.reply')!,0,3);
  await click('摘到准备动笔');
  expect(document.body.textContent).toContain('已经选过');
  await click('准备动笔');
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="第1轮回答节选"]')?.value).toBe('有人在等');
});
it('从两次回答接着摘，只选的理由不会变成原话',async()=>{
  const {api,props}=fixture();
  const book:IdeaState={...empty(),turns:[pointingTurn,{...pointingTurn,id:'next',author:'又来了吗？',
    answer:{reply:'有人在等。那天很冷。',clues:[]}}],
    pins:[{id:'p',turn:pointingTurn.id,kind:'love',source:'reply',quote:'有人在等',reason:'我想看那点犹豫。',scope:'book',paused:false,person:''}]};
  vi.mocked(api.read).mockResolvedValue(book);
  await act(async()=>root.render(<IdeaRoom {...props} scope={homeScope}/>));
  await click('准备动笔');await click('这次自己挑');
  await act(async()=>document.querySelector<HTMLInputElement>('[aria-label="第1条标记只带喜欢的理由"]')!.click());
  const clip=async(index:number,start:number,end:number)=>{
    const line=document.querySelectorAll('.idea-line.reply')[index];
    highlightReply(line,start,end);
    await act(async()=>Array.from(line.querySelectorAll('button')).find(el=>el.textContent==='摘到准备动笔')!.click());
  };
  await click('讨论');
  await clip(1,0,4);
  expect(document.body.textContent).toContain('请避开');
  await clip(1,5,9);
  expect(document.body.textContent).toContain('已摘第2轮回答');
  await click('讨论');await clip(0,0,3);
  expect(document.body.textContent).toContain('已摘第1轮回答');
  expect(document.querySelectorAll('.idea-exchange textarea')).toHaveLength(2);
  expect(document.querySelector<HTMLInputElement>('[aria-label="第1条标记只带喜欢的理由"]')?.checked).toBe(true);
  await click('带到写作页');
  for (const phrase of ['那扇门','那天很冷','我想看那点犹豫。'])
    expect(props.onPrepare).toHaveBeenCalledWith(defaultScene,expect.objectContaining({text:expect.stringContaining(phrase)}),'chosen');
  expect(props.onPrepare).toHaveBeenCalledWith(defaultScene,expect.objectContaining({text:expect.not.stringContaining('有人在等')}),'chosen');
  expect(api.change).not.toHaveBeenCalled();
});
it('用手指明一行，先看那句，提问仍是原来的。我不点发送就不问，暂存只留位置',async()=>{
  const {api,book,open}=pointingRoom();
  await open();
  await put(room,'这个好。');
  highlightReply(document.querySelector('.idea-line.reply')!,4,8);
  await click('就这句聊');
  expect(document.querySelector('[aria-label="这次指的原话"]')?.textContent).toContain('有人在等');
  expect(value()).toBe('这个好。');
  expect(document.activeElement).toBe(document.querySelector(room));
  const saved=localStorage.getItem(pendingKey(homeScope))!;
  expect(saved).not.toContain('有人');
  expect(saved).toContain(pointingTurn.id);
  expect(api.change).not.toHaveBeenCalled();
  await act(async()=>root.render(null));await open();
  expect(document.querySelector('[aria-label="这次指的原话"]')?.textContent).toContain('有人在等');
  await click('发给搭档');
  expect(api.change).toHaveBeenCalledWith(homeScope,book.revision,expect.objectContaining({
    author:'这个好。',point:{revision:book.revision,turn:pointingTurn.id,start:4,end:8}
  }));
  expect(document.querySelector('[aria-label="这次指的原话"]')).toBeNull();
  expect(value()).toBe('');
});
it('从另一处选了相同字句，不能替我标在这一轮里。键盘仍可以自己填，选错可以拿掉',async()=>{
  const {open,api}=pointingRoom();
  await open();
  await put(room,'我说的这段呢？');
  const other=document.createElement('div');
  other.innerHTML='<div>有人在等</div>';
  node.append(other);
  highlightReply(other,0,4);
  await click('标记搭档原话');
  expect(document.querySelector<HTMLTextAreaElement>('.idea-quote textarea')!.value).toBe(pointingTurn.answer.reply);
  await click('取消');
  highlightReply(other,0,4);
  await click('就这句聊');
  expect(document.querySelector('[aria-label="这次指的原话"]')).toBeNull();
  await put('textarea[aria-label="填入这份回答里的原话"]','在等。');
  await click('带上这句');
  expect(document.querySelector('[aria-label="这次指的原话"]')?.textContent).toContain('在等。');
  await click('不带这句');
  expect(value()).toBe('我说的这段呢？');
  expect(api.change).not.toHaveBeenCalled();
});

it('旧草稿指了另一版。给出原问题，停在发送之前，移除后由作者另发',async()=>{
  const {book,open,api}=pointingRoom();
  const key=pendingKey(homeScope);
  localStorage.setItem(key,storeQuestion({...openQuestion('问的就是这个。',undefined,''),
    point:{revision:'c'.repeat(64),turn:book.turns[0].id,start:4,end:8}}));
  await open();
  expect(value()).toBe('问的就是这个。');
  const warning=document.querySelector('[aria-label="这次指的原话"]');
  expect(warning?.textContent).toContain('有变化');
  expect(warning?.textContent).not.toContain('有人在等');
  expect(document.querySelector<HTMLButtonElement>('.idea-compose button.primary')?.disabled).toBe(true);
  await click('不带这句');
  await click('发给搭档');
  expect(api.change).toHaveBeenCalledTimes(1);
  expect(api.change.mock.calls[0]).not.toContainEqual(expect.objectContaining({point:expect.anything()}));
});
it('选在旧回答后半段，能跨过为朗读切开的两段。试写、停用的谈话和另起的试笔都不提供入口',async()=>{
  const {api,book,open}=pointingRoom();
  book.turns=[{...pointingTurn,answer:{reply:'鱼'.repeat(237)+'一二三四五六七八'+'风'.repeat(185),clues:[]}}];
  await open();
  const parts=document.querySelectorAll('.idea-line.reply > div > span');
  const selection=window.getSelection()!,range=document.createRange();
  range.setStart(parts[0].firstChild!,237);
  range.setEnd(parts[1].firstChild!,4);
  selection.removeAllRanges();selection.addRange(range);
  await click('就这句聊');
  expect(document.querySelector('[aria-label="这次指的原话"] blockquote')?.textContent).toBe('一二三四五六七');
  await click('不带这句');
  await act(async()=>root.render(null));
  book.turns=[{...pointingTurn,hidden:true},{...pointingTurn,id:'skip',aside:{pinId:'id',turnId:'t',hash:'h'}}];
  await open();
  expect(document.body.textContent).not.toContain('就这句聊');
  await act(async()=>root.render(null));
  book.turns=[pointingTurn];
  await act(async()=>root.render(<IdeaRoom {...fixture().props} api={api}/>));
  expect(document.body.textContent).not.toContain('就这句聊');
});
