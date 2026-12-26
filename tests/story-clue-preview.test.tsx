// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StoryPanel } from '../src/components/StoryPanel';
import { SelectionNote, StoryForm } from '../src/components/StoryForm';
import type { ProjectState, WorkbenchApi } from '../src/shared/types';

let root: Root, host: HTMLDivElement, original: WorkbenchApi;
const file = 'manuscript/第一章.md',
  quote = '编号甲。',
  content = '前文。' + quote + '后文。';
const readFile = vi.fn(),
  decideStory = vi.fn();
const refresh = vi.fn(),
  locate = vi.fn();
const project = (hash = 'latest') =>
  ({
    root: 'root',
    manifest: { projectId: 'test', activeWorkId: 'one', works: [{ id: 'one' }] },
    files: [{ path: file, category: 'manuscript', hash, bodyCharacters: 20 }],
    facts: [],
    ignoredNotes: [],
    agentTasks: [
      {
        id: 'task',
        role: 'writer',
        state: 'completed',
        startedAt: 'test',
        deliveryHashes: { [file]: 'initial' },
        notes: [{ path: file, quote, observation: '初稿提出的判断' }],
      },
    ],
  } as unknown as ProjectState);
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  original = window.workbench;
  window.workbench = { readFile, decideStory } as unknown as WorkbenchApi;
  readFile.mockResolvedValue({ path: file, hash: 'latest', content });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.workbench = original;
  vi.resetAllMocks();
});

it('正文出处、同名处和已经失效的引文分别查看，缩小待办需作者明选，重新分析后回到全选', async () => {
  const state=project();
  const item={id:'f1',subject:'小店',statement:'不卖早点',category:'world-rule' as const,
    evidence:[],updatedAt:'rev1',status:'author-confirmed' as const};
  state.facts=[item];
  const inspect=vi.fn().mockResolvedValue({
    impactKey:'current',warnings:[],affectedPlans:[],affectedChapters:[
      {filePath:file,basis:'direct',excerpt:quote,matches:[],cites:[
        {subject:item.subject,label:'出处',related:false,line:5,quote},
        {subject:item.subject,label:'情况有变',related:false}
      ]},
      {filePath:'manuscript/第二章.md',basis:'person',matches:['小店'],excerpt:'我在小店吃饭。'}
    ]
  });
  window.workbench.analyzeCanonImpact=inspect;
  await act(async()=>root.render(<StoryForm project={state} pending={false} error=""
    onDecide={decideStory} change={{action:'deprecate',item}} close={vi.fn()}/>));
  const button=async(label:string)=>act(async()=>{
    Array.from(document.querySelectorAll('button')).find(b=>b.textContent?.trim()===label)!.click();
  });
  const report=()=>document.querySelector('.impact-report')!;
  const box=()=>report().querySelectorAll<HTMLInputElement>('input')[1];
  await button('检查影响');
  expect(report().textContent).toContain('第 5 行');
  expect(report().textContent).toContain('原句位置或版本待核对');
  expect(report().textContent).toContain('只找到人名');
  expect(report().querySelectorAll('details')[0].open).toBe(true);
  expect(report().querySelectorAll('details')[1].open).toBe(false);
  expect(box().checked).toBe(false);
  await act(async()=>box().click());
  expect(report().textContent).toContain('核对原文（1 份）');
  await button('重新检查');await button('检查影响');
  expect(box().checked).toBe(false);
  expect(decideStory).not.toHaveBeenCalled();
  await act(async()=>box().click());
  await button('确认停用');
  expect(decideStory).toHaveBeenCalledWith(expect.objectContaining({id:item.id,sourceTaskOnly:true,impactKey:'current'}));
});
it('删除只对已停用项开放，回收站不泄露后文章节，找回使用这次删除的编号', async () => {
  const state=project();
  const item={id:'f1',subject:'角色甲',statement:'已确认的事',category:'character' as const,
    evidence:[],updatedAt:'rev1',status:'deprecated' as const};
  state.facts=[item];
  const render=async (upto?:string)=>act(async()=>root.render(
    <StoryPanel key={upto||'whole'} project={state} threadsThrough={upto} onRefresh={refresh} onLocate={locate}/>
  ));
  const press=async (name:string)=>act(async()=>{
    const button=Array.from(host.querySelectorAll('button')).find(b=>b.textContent?.trim().startsWith(name));
    expect(button).toBeTruthy();
    button!.click();
  });
  await render();
  await press('已停用');
  await press('移入记录回收站');
  expect(decideStory).toHaveBeenCalledWith(expect.objectContaining({action:'remove',id:'f1',updatedAt:'rev1',workId:'one'}));
  state.facts=[];
  state.removedFacts=[{id:'f1',subject:'角色甲',category:'character',deletion:'removed1',at:new Date(0).toISOString()}];
  await render(file);
  expect(host.textContent).not.toContain('角色甲');
  await render();
  expect(host.textContent).toContain('记录回收站');
  expect(host.textContent).not.toContain(item.statement);
  await press('找回');
  expect(decideStory).toHaveBeenLastCalledWith(expect.objectContaining({action:'recover',id:'f1',deletion:'removed1',workId:'one'}));
  expect(host.textContent).toContain('仍然停用');
});

async function display(hash = 'latest', dirty?: string) {
  await act(async () =>
    root.render(
      <StoryPanel project={project(hash)} unsavedChapter={dirty} onRefresh={refresh} onLocate={locate} />
    )
  );
}

it('只有主动对照才取各处原句，资料变动即阻止按新版本悄悄更新', async () => {
  const state = project();
  state.facts.push({
    id:'item', updatedAt:'before', status:'author-confirmed', category:'relationship',
    subject:'来往', statement:'放下戒心', knownBy:'乙', needsCheck:true,
    evidence:[{filePath:file,hash:'earlier',quote}, {filePath:file,hash:'earlier',quote:'后文。',
      turn:{kind:'changed',before:{statement:'仍不放心',knownBy:'甲'}}}],
  });
  const render = (value:ProjectState) => act(async () => {
    root.render(<StoryPanel project={value} onRefresh={refresh} onLocate={locate} />);
  });
  await render(state);
  expect(readFile).not.toHaveBeenCalled();
  const press = (label:string) => act(async () => {
    Array.from(document.querySelectorAll('button')).find(el=>el.textContent===label)!.click();
  });
  await press('对照各处原句');
  expect(readFile).toHaveBeenCalledTimes(1);
  expect([...document.querySelectorAll('mark')].map(el=>el.textContent)).toEqual([quote,'后文。']);
  expect(document.querySelector('.story-form')?.textContent).toContain('此时知情 · 甲');
  await render({...state,files:project('next').files});
  expect(document.querySelector('.story-form [role=alert]')?.textContent).toContain('已有变化');
  expect(document.querySelector<HTMLButtonElement>('.story-form .primary')!.disabled).toBe(true);
  expect(decideStory).not.toHaveBeenCalled();
  await press('取消');
  await render(state);
  await press('对照各处原句');
  await press('各处含义仍然成立，更新出处');
  expect(decideStory).toHaveBeenCalledWith(expect.objectContaining({
    action:'reaffirm',id:'item', updatedAt:'before',
    sources:[quote,'后文。'].map(q=>({ filePath:file, quote:q, hash:'latest', originalHash:'earlier' }))
  }));
  expect(refresh).toHaveBeenCalledOnce();
});
it('正文选中处可承接一条旧记录，确认时仅交本次变化和原句，不自动抄用知情人', async () => {
  const state = project();
  state.facts.push({
    id:'one', updatedAt:'before', status:'author-confirmed', category:'relationship',
    subject:'窗边', statement:'先前情况', knownBy:'甲',
    evidence:[{ filePath:file, quote:'前文。', start:0, end:3, hash:'latest' }],
  });
  const selected = { filePath:file, quote, start:3, end:3 + quote.length, hash:'latest' };
  const saved = vi.fn();
  await act(async()=>root.render(
    <SelectionNote passage={selected} project={state} close={()=>{}} onSaved={saved} />
  ));
  const click = (selector:string) => act(async()=>document.querySelector<HTMLButtonElement>(selector)!.click());
  await click('button[aria-label="记录方式"]');
  await click('.story-form [role="option"]:last-child');
  expect(document.body.textContent).toContain('先前情况');
  expect(document.body.textContent).toContain('这时知情');
  await click('button[aria-label="发生的变化"]');
  await click('.story-form [role="option"]:nth-child(2)');
  const area = document.querySelector<HTMLTextAreaElement>('.story-form textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(area,'新的情况');
    area.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await click('.story-form .primary');
  expect(decideStory).toHaveBeenCalledWith(expect.objectContaining({
    action:'develop',kind:'reversed',id:'one',updatedAt:'before',passage:selected,now:{statement:'新的情况'},
  }));
  expect(saved).toHaveBeenCalled();
});
async function open() {
  expect(readFile).not.toHaveBeenCalled();
  const press = async (label: string) =>
    act(async () =>
      Array.from(host.querySelectorAll('button'))
        .find((item) => item.textContent === label)!
        .click()
    );
  await press('1 条旧稿线索');
  expect(readFile).not.toHaveBeenCalled();
  await press('对照现稿');
  return document.querySelector<HTMLFormElement>('.story-form')!;
}
async function complete(form: HTMLFormElement) {
  await act(async () => {
    const input = form.querySelector<HTMLInputElement>('input[required]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '核对项');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return form.querySelector<HTMLButtonElement>('.primary')!;
}
it('仅主动核对时取一次现稿，显示原句周围语境，默认存疑，提交只带版本和引文', async () => {
  await display();
  const form = await open();
  expect(readFile).toHaveBeenCalledTimes(1);
  expect(readFile).toHaveBeenCalledWith(
    file,
    expect.objectContaining({ projectRoot: 'root', projectId: 'test', workId: 'one' })
  );
  expect(form.querySelector('mark')?.textContent).toBe(quote);
  expect(form.querySelector('blockquote p')?.textContent).toBe(content);
  expect(form.querySelector('textarea')?.value).toBe('初稿提出的判断');
  expect(form.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(true);
  const button = await complete(form);
  expect(button.textContent).toBe('存为待核对');
  expect(decideStory).not.toHaveBeenCalled();
  await act(async () => button.click());
  expect(decideStory).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'add',
      draft: expect.objectContaining({
        note: 'task/0',
        uncertain: true,
        subject: '核对项',
        sourceHash: 'latest',
        recheckedSources: [{ filePath: file, quote, originalHash: 'initial', hash: 'latest' }],
      }),
    })
  );
  expect(JSON.stringify(decideStory.mock.calls)).not.toContain('前文。');
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('已按现稿存为“需核对”');
});
it('看过后现稿再变，不能静默换成刚读到的新版本，表单仍保留作者输入', async () => {
  await display();
  const form = await open(),
    button = await complete(form);
  expect(button.disabled).toBe(false);
  await display('later');
  expect(form.textContent).toContain('原文又有变化');
  expect(button.disabled).toBe(true);
  expect(form.querySelector<HTMLInputElement>('input[required]')?.value).toBe('核对项');
  expect(readFile).toHaveBeenCalledTimes(1);
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(decideStory).not.toHaveBeenCalled();
});
it.each([
  [content + quote, '多处相同'],
  ['另一个编号', '找不到这句话'],
])('不明确的旧引文只提示重新选取 %s', async (value, feedback) => {
  readFile.mockResolvedValue({ path: file, hash: 'latest', content: value });
  await display();
  const form = await open();
  expect(form.textContent).toContain(feedback);
  expect((await complete(form)).disabled).toBe(true);
});
it('不拿磁盘稿代替未保存的修改', async () => {
  await display('latest', file);
  const form = await open();
  expect(form.textContent).toContain('请先保存');
  expect(readFile).not.toHaveBeenCalled();
  expect((await complete(form)).disabled).toBe(true);
});

it('多处依据来自同一章时只读一次，跨章缺证不开放提交。确认后的记录可按原轮次找回', async () => {
  const state = project();
  const a = { filePath: file, quote, hash: 'initial', start: 0, end: quote.length };
  const b = { ...a, quote: '后文。' };
  state.agentTasks = [
    {
      id: 'reading-a',
      role: 'canon-keeper',
      state: 'completed',
      startedAt: 'date',
      findings: [
        { subject: '编号', observation: '线索', basis: 'explicit', category: 'knowledge', sources: [a, b] },
      ],
    },
  ] as unknown as ProjectState['agentTasks'];
  const props = { project: state, initialRun: 'reading-a', onRefresh: refresh, onLocate: locate };
  await act(async () => root.render(<StoryPanel {...props} />));
  expect(host.textContent).toContain('只看这次设定核对');
  await act(async () =>
    Array.from(host.querySelectorAll('button'))
      .find((row) => row.textContent === '对照现稿')!
      .click()
  );
  expect(readFile).toHaveBeenCalledTimes(1);
  const form = document.querySelector<HTMLFormElement>('.story-form')!;
  expect(form.querySelectorAll('mark').length).toBe(2);
  await act(async () => form.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  expect(form.querySelector('.primary')?.textContent).toContain('确认记录');
  await act(async () => form.querySelector<HTMLButtonElement>('.primary')!.click());
  expect(decideStory.mock.calls[0][0].draft).toMatchObject({
    uncertain: false,
    note: 'reading-a/reading/0',
    recheckedSources: [
      { filePath: file, quote, hash: 'latest' },
      { filePath: file, quote: b.quote, hash: 'latest' },
    ],
  });
  const saved = {
    ...state,
    facts: [
      {
        id: 'f',
        category: 'knowledge',
        subject: '编号',
        statement: '作者保留了这条',
        sourceNote: 'reading-a/reading/0',
        status: 'author-confirmed',
        updatedAt: 'time',
        evidence: [],
      },
    ],
  } as ProjectState;
  await act(async () => root.render(<StoryPanel {...props} project={saved} />));
  expect(host.textContent).toContain('作者保留了这条');
  expect(host.querySelector('.story-suggestions')).toBeNull();
  const moved = project();
  moved.agentTasks = [
    {
      ...state.agentTasks[0],
      findings: [
        { ...state.agentTasks[0].findings![0], sources: [a, { ...b, filePath: 'manuscript/以后.md' }] },
      ],
    },
  ];
  await act(async () => root.render(<StoryPanel {...props} project={moved} />));
  await act(async () =>
    Array.from(host.querySelectorAll('button'))
      .find((row) => row.textContent === '对照现稿')!
      .click()
  );
  expect(document.querySelector('.story-form [role="alert"]')?.textContent).toContain('找不到原章节');
  expect(document.querySelector<HTMLButtonElement>('.story-form .primary')!.disabled).toBe(true);
  expect(readFile).not.toHaveBeenCalledWith('manuscript/以后.md', expect.anything());
});

it('从自然要求打开截至章的待回收清单，不能用后来的兑现消掉当时的线索', async () => {
  const state = project();
  const last = 'manuscript/第六章.md';
  const first = { filePath: file, quote, start: 0, end: quote.length };
  state.files.push({ ...state.files[0], path: last });
  state.facts = [
    {
      id: 'one', category: 'foreshadowing', subject: '前文承诺', statement: '需留意的事',
      status: 'text-explicit', thread: 'resolved',
      evidence: [first, { ...first, filePath: last, quote: '后面才兑现', purpose: 'payoff' }],
    },
    {
      id: 'two', category: 'promise', subject: '未经确认的推断', statement: '想当然',
      status: 'inferred', thread: 'open', evidence: [first],
    },
  ] as unknown as ProjectState['facts'];
  await act(async () => root.render(
    <StoryPanel project={state} threadsThrough={file} onRefresh={refresh} onLocate={locate} />
  ));
  expect(host.querySelector('.fact-filter [aria-pressed=true]')?.textContent).toContain('待回收');
  expect(host.textContent).toContain('前文承诺');
  expect(host.textContent).not.toMatch(/后面才兑现|未经确认的推断/);
  expect(readFile).not.toHaveBeenCalled();
  expect(decideStory).not.toHaveBeenCalled();
});
