// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import { IdeaRoom } from '../src/components/IdeaRoom';
import { parseOutline, IdeaEntry } from '../src/components/study/IdeaEntry';
import { StartBook } from '../src/components/Welcome';
import type { IdeaState, IdeasApi } from '../src/shared/ideas';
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
