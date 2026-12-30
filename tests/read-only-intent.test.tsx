// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expect, it, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import { AssistPanel } from '../src/components/AssistPanel';
import { ContextPanel } from '../src/components/ContextPanel';
import type { ContextPack } from '../src/shared/types';
import { UnsentText } from '../src/lib/unsent-text';
import { requestsAdviceOnly } from '../src/lib/intent-safety';
import { writingRequest } from '../src/shared/ideas';

const task = '只读这一章，看看车站开场的动作是否清楚。';
it.each([
  task,
  '请只看当前章节，能理解她吗？',
  '只读这一章的结尾能理解她吗？',
  '这次请不要改动正文。',
  '先别改稿，只提建议',
  '请只给我建议，不要动原文。',
  '帮我看下结尾。不要改正文。',
  '只读，不要写入',
  '仅分析这段话，别动原文。',
  '只看不改',
  '只读第一章。',
  '请先只读稿件，指出问题。',
])('识别明确的只读要求 %s', (text) => expect(requestsAdviceOnly(text)).toBe(true));
it.each([
  '她只读了第一章。',
  '“别动原文”，他说。',
  '请不要改变角色口音。',
  '不要改动正文中那句对白，改结尾。',
  '不要改角色，扩写动作。',
  '别改我的标点。',
  '只读前文，帮我续写这一章。',
  '只读第一章，然后写第二章。',
  '只看选段的节奏，润色。',
  '不要改动已有正文，往后写。',
  '只改一句。',
  '角色自称“只看不改”。',
  '只读文件被删除后他怎么办？',
  '只读这一章，然后继续写。',
  '只看本章内容，润色对白。',
  '只读第一章，接着写。',
  '不改剧情，把这段改成对白。',
  '',
])('不拦截创作、资料范围或引语 %s', (text) => expect(requestsAdviceOnly(text)).toBe(false));

const path = 'manuscript/第一章.md';
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const submit = () => host.querySelector<HTMLButtonElement>('.run-agent')!;
const field = () => host.querySelector<HTMLTextAreaElement>('[aria-label="这次的创作意图"]')!;
const button = (text: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function prepare(extra = {}) {
  const unsent = new UnsentText();
  const project = {
    root: 'qa',
    manifest: { projectId: 'p', activeWorkId: 'a', works: [{ id: 'a', title: '纸船' }] },
    agentTasks: [],
    tasks: [],
    comments: [],
    reviews: [],
    proposals: [],
    files: [{ path, category: 'manuscript', hash: 'original', bodyCharacters: 4 }],
  };
  const api = {
    runAgent: vi.fn(async () => ({ id: 'test' })),
    createContextPack: vi.fn(async (input) => ({ ...input, id: 'current', characters: 17, items: [] })),
  };
  vi.stubGlobal('workbench', api);
  const props = {
    unsent,
    project,
    agents: [{ id: 'codex', name: '助手', available: true }],
    settings: DEFAULT_SETTINGS,
    buffer: { path, content: '测试原句', savedContent: '测试原句', state: 'saved', version: 1 },
    contextPack: null,
    events: [],
    preset: null,
    onRefresh: vi.fn(),
    onSave: vi.fn(async () => true),
    onContext: vi.fn(),
    onShowContext: vi.fn(),
    ...extra,
  };
  async function render(changes = {}) {
    await act(async () => root.render(createElement(AssistPanel, { ...props, ...changes } as never)));
  }
  await render();
  await type(task);
  return { props, api, render, unsent };
}
it('改一章时可按目录补选前两章和下一章，保留原参考，撤掉后文不改变写入范围', async () => {
  const { props, api, render } = await prepare();
  const paths = Array.from({ length: 42 }, (_, i) => 'manuscript/第' + (i + 1) + '章.md');
  const [extra] = paths;
  const [earlier, before, current, next] = paths.slice(33);
  const project = { ...props.project, files: paths.map((file) => ({
    path: file, category: 'manuscript', hash: 's', bodyCharacters: 51,
  })).reverse() };
  const buffer = { ...props.buffer, path: current };
  const preset = { role: 'writer', nonce: 305, mode: 'compress', writePaths: [current], readPaths: [extra] };
  await render({ project, buffer, preset });
  await type('请剪短这一章。');
  await act(async () => button('只读参考')!.click());
  const cluster = () => host.querySelector('[aria-label="改稿时对照前后章"]')!;
  const boxes = () => [...cluster().querySelectorAll<HTMLInputElement>('input')];
  expect(boxes().map((b) => b.parentElement!.title)).toEqual([earlier, before, next]);
  expect(boxes().every((b) => !b.checked)).toBe(true);
  await act(async () => boxes()[0].click());
  await act(async () => button('补选上面 2 章')!.click());
  expect(boxes().every((b) => b.checked)).toBe(true);
  expect(host.querySelectorAll('.reference-picker label[title="' + next + '"]')).toHaveLength(1);
  expect(api.createContextPack).not.toHaveBeenCalled();
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenLastCalledWith(expect.objectContaining({
    readPaths: [extra, earlier, before, next], writePaths: [current],
  }));
  const preview = props.onContext.mock.lastCall![0];
  const items = [extra, before, next, paths[8]].map((source, i) => ({
    kind: 'manuscript', id: 'ref' + i, source, included: true,
  }));
  await render({ project, buffer, preset, contextPack: { ...preview, items } });
  expect(host.textContent).toContain('指定参考已选 3 / 4 章 · 自动选入 1 章');
  await act(async () => boxes()[2].click());
  expect(host.textContent).not.toContain('指定参考已选');
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenLastCalledWith(expect.objectContaining({
    readPaths: [extra, earlier, before], writePaths: [current],
  }));
  expect(api.runAgent).not.toHaveBeenCalled();
});
it('只给写手的前章默认不再送审，勾选后标出对照版本，换版本清空勾选', async () => {
  const { props, api, render } = await prepare();
  const ref = 'manuscript/卷一/第一章.md';
  const middle = 'manuscript/卷一/第二章.md';
  const main = 'manuscript/卷一/第三章.md';
  const book = (version: string) => ({
    ...props.project,
    files: [main, middle, ref].map(row => ({ path: row, hash: row === ref ? version : 'same',
      category: 'manuscript', bodyCharacters: 5 })),
  });
  const buffer = {...props.buffer, path: main};
  const preset = {role:'writer', nonce:5, mode:'continue', writePaths:[main], readPaths:[ref], checkAfter:'full'};
  await render({project: book('原稿'), buffer, preset});
  await type('接着写她走出站台。');
  const option = () => host.querySelector<HTMLInputElement>('.review-choice input[type=checkbox]')!;
  expect(option()?.checked).toBe(false);
  await act(async () => option().click());
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(expect.objectContaining({
    readPaths: [ref], writePaths: [main], intent: expect.objectContaining({ checkAfter:'full', reviewReferenceHash:'原稿' }),
  }));
  await render({project: book('另一稿'), buffer, preset});
  expect(option()?.checked).toBe(false);
  await render({project: book('原稿'), buffer, preset});
  expect(option()?.checked).toBe(false);
  await render({project: book('原稿'), buffer, preset:{...preset,nonce:6,readPaths:[middle]}});
  expect(option()).toBeNull();
  expect(api.runAgent).not.toHaveBeenCalled();
});
it('写手指定多份前文后可以独立挑一章给第二遍，默认空，换稿后不沿用旧授权', async () => {
  const {props,api,render}=await prepare();
  const paths=['一','二','三','四'].map(n=>'manuscript/第'+n+'章.md');
  const [first,second,neighbor,main]=paths;
  const project={...props.project,files:paths.map(path=>({path,hash:'相同文字',category:'manuscript',bodyCharacters:8}))};
  const buffer={...props.buffer,path:main};
  const preset={role:'writer',nonce:5,mode:'continue',writePaths:[main],readPaths:[first,second,neighbor],checkAfter:'full'};
  const pick=()=>host.querySelector<HTMLButtonElement>('button[aria-label="第二遍另对照一章"]')!;
  await render({project,buffer,preset});
  await type('接着写。');
  expect(pick()?.textContent).toContain('不另选');
  await act(async()=>pick().click());
  expect(document.querySelector('[role=listbox]')?.textContent).not.toContain('第三章');
  const option=Array.from(document.querySelectorAll<HTMLElement>('[role=option]')).find(el=>el.textContent?.includes('第二章'));
  await act(async()=>option!.click());
  expect(pick().textContent).toContain('第二章');
  await act(async()=>button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(expect.objectContaining({
    readPaths:preset.readPaths,writePaths:[main],intent:expect.objectContaining({
      checkAfter:'full',reviewReferencePath:second,reviewReferenceHash:'相同文字',
    }),
  }));
  await render({project:{...project,files:project.files.map(f=>f.path===second?{...f,hash:'新稿'}:f)},buffer,preset});
  expect(pick().textContent).toContain('不另选');
  await render({project,buffer,preset});
  expect(pick().textContent).toContain('不另选');
  expect(api.runAgent).not.toHaveBeenCalled();
});
it('只调整写手的其他参考章时保留已选的对照章，撤掉再选不恢复，单章和多章都只带授权那版', async () => {
  const {props,api,render}=await prepare();
  const paths=['一','二','三','四'].map(n=>'manuscript/第'+n+'章.md');
  const [first,second,,main]=paths;
  const project={...props.project,files:paths.map(path=>({path,hash:'同文',category:'manuscript',bodyCharacters:8}))};
  const buffer={...props.buffer,path:main};
  const preset={role:'writer',nonce:7,mode:'continue',writePaths:[main],checkAfter:'full'};
  const pick=()=>host.querySelector<HTMLButtonElement>('button[aria-label="第二遍另对照一章"]');
  const only=()=>host.querySelector<HTMLInputElement>('.review-choice input[type=checkbox]')!;
  const toggle=async(file:string)=>act(async()=>host.querySelector<HTMLInputElement>(
    '.reference-picker label[title="'+file+'"] input')!.click());
  await render({project,buffer,preset});
  await type('接着写。');
  await act(async()=>button('指定参考章节')!.click());
  await toggle(second);
  expect(only().checked).toBe(false);
  await act(async()=>only().click());
  await toggle(first);
  expect(pick()?.textContent).toContain('第二章');
  await act(async()=>button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenLastCalledWith(expect.objectContaining({
    readPaths:expect.arrayContaining([first,second]),
    intent:expect.objectContaining({reviewReferencePath:second,reviewReferenceHash:'同文'}),
  }));
  await toggle(first);
  expect(only().checked).toBe(true);
  await act(async()=>button('本轮材料')!.click());
  const request=api.createContextPack.mock.calls.at(-1)?.[0];
  expect(request.readPaths).toEqual([second]);
  expect(request.intent.reviewReferenceHash).toBe('同文');
  expect(request.intent.reviewReferencePath).toBeUndefined();
  await toggle(first);
  await toggle(second);
  expect(only().checked).toBe(false);
  await toggle(second);
  expect(pick()?.textContent).toContain('不另选');
  expect(api.runAgent).not.toHaveBeenCalled();
});
it.each(['更换送读模型','换掉同名同文的文件','另起一轮'])('第二遍对照遇到%s，撤回授权，切回原设置也不重选', async (change) => {
  const {props,api,render}=await prepare();
  const paths=['一','二','三'].map(n=>'manuscript/第'+n+'章.md');
  const [ref,,main]=paths;
  const project={...props.project,files:paths.map(path=>({path,hash:'同文',category:'manuscript',bodyCharacters:8}))};
  const buffer={...props.buffer,path:main};
  const preset={role:'writer',nonce:8,mode:'continue',writePaths:[main],readPaths:[ref],checkAfter:'full'};
  const original={project,buffer,preset};
  const only=()=>host.querySelector<HTMLInputElement>('.review-choice input[type=checkbox]');
  await render(original);
  await act(async()=>only()!.click());
  expect(only()?.checked).toBe(true);
  const settings={...props.settings,agents:{...props.settings.agents,codexReviewModel:'another-model'}};
  const update=change==='更换送读模型'?{settings}:change==='另起一轮'?{preset:{...preset,nonce:9}}:
    {project:{...project,chapterKeys:{[ref]:'other-file'}}};
  await render({...original,...update});
  expect(only()?.checked).toBeFalsy();
  await render(original);
  expect(only()?.checked).toBe(false);
  expect(api.runAgent).not.toHaveBeenCalled();
});
it('通读只改当前整章。有稿必比较，单独取用当前版本的写作要求，停用过的讨论不重发', async () => {
  const { props, api, render } = await prepare();
  const select = () => host.querySelector<HTMLButtonElement>('button[aria-label="写作方式"]')!;
  const saved = { ...props.buffer, diskHash: 'original' };
  const last = { id:'r', workId:'a', role:'writer', mode:'continue', scope:[path], changedFiles:[path], startedAt:'2026-05-03',
    state:'completed', deliveryHashes:{[path]:'original'}, objective:writingRequest('写她第一天出门。','已停旧话') };
  const project = { ...props.project, agentTasks:[last] };
  await render({ buffer:saved, project });
  await type('');
  await act(async () => select().click());
  await act(async () => button('通读改一版')!.click());
  expect(select().textContent).toContain('通读改一版');
  expect(host.textContent).toContain('有试改时另用 1 次比较');
  expect(host.textContent).toContain('只改本章');
  expect(field().value).toBe('');
  await act(async () => button('看写这版时的要求')!.click());
  expect(host.textContent).not.toContain('已停旧话');
  expect(field().value).toBe('');
  await act(async () => button('用作这次的要求')!.click());
  expect(field().value).toBe('写她第一天出门。');
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenLastCalledWith(expect.objectContaining({
    task:'写她第一天出门。', mode:'reread', writePaths:[path],
  }));
  await act(async () => submit().click());
  expect(api.runAgent).toHaveBeenCalledWith(expect.objectContaining({
    mode:'reread', compareRevision:true, writePaths:[path], objective:'写她第一天出门。',
  }));
  expect(select().textContent).toContain('接着写');
  await type('');
  await act(async () => select().click());
  await act(async () => button('通读改一版')!.click());
  expect(button('看写这版时的要求')).toBeDefined();
  for (const buffer of [{...saved,diskHash:'other'},{...saved,state:'dirty'}]) {
    await render({ buffer,project });
    expect(button('看写这版时的要求')).toBeUndefined();
  }
  await render({buffer:saved,project:{...project,agentTasks:[{...last, workId:'b'}]}});
  expect(button('看写这版时的要求')).toBeUndefined();
  await render({buffer:{...saved, content:'# 第一章\n'},project});
  expect(submit().disabled).toBe(true);
});
it('空白开篇可以把人物眼光的问法添到意图，预览、收起和换章均不代作者写入', async () => {
  const blank = { path, content: '# 第一章\n', savedContent: '# 第一章\n', state: 'saved', version: 2 };
  const { props, api, render } = await prepare({ buffer: blank });
  const hint = () => button('从人物的眼光起笔');
  expect(hint()).toBeUndefined(); // current request only asks for a reading
  const old = writingRequest('从第一趟车写起。', '作者说　她不一定要回家。');
  await type(old);
  expect(field().value).toBe(old);
  await act(async () => hint()!.click());
  expect(host.textContent).toContain('今天又惦记着什么');
  expect(field().value).toBe(old);
  await act(async () => button('添到这次的创作意图')!.click());
  const added = field().value;
  expect(added.startsWith(old + '\n')).toBe(true);
  expect(added).toContain('详略和口气');
  expect(field()).toBe(document.activeElement);
  expect(button('添到这次的创作意图')).toBeUndefined();
  expect(submit().disabled).toBe(false);
  expect(api.runAgent).not.toHaveBeenCalled();
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenLastCalledWith(expect.objectContaining({ task: added }));
  await type(old);
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenLastCalledWith(expect.objectContaining({ task: old }));
  await render({ buffer: { ...blank, content: '# 第一章\n她回来了。', version: 3 } });
  expect(hint()).toBeUndefined();
  await render({ project: { ...props.project, files: [...props.project.files,
    {path: 'manuscript/00.md', category:'manuscript', hash:'prior', bodyCharacters:3}] } });
  expect(hint()).toBeUndefined();
});
it('旧讨论中的只读和示范不会代替当次要求，交接后补上的只看本章仍收窄范围', async()=>{
  const {api}=await prepare();
  const t=writingRequest('继续写。','作者说　试一下。只提建议。试两种开头。\n搭档说　可以。');
  await type(t);
  expect(submit().disabled).toBe(false);
  expect(field().value).toBe(t);
  await type(t+'\n请只看当前章节，先别动正文。');
  expect(submit().disabled).toBe(true);
  await act(async()=>button('改为只读诊断')!.click());
  await act(async()=>button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(expect.objectContaining({role:'editor',onlyChapter:true,writePaths:[],readPaths:[]}));
  expect(api.runAgent).not.toHaveBeenCalled();
});
it('只读要求下按钮与快捷键都不会启动写入，切只读保留原问题。核对材料后才可显式分析', async () => {
  const { props, api, render, unsent } = await prepare();
  expect(submit().disabled).toBe(true);
  await act(async () => {
    submit().click();
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, metaKey: true }));
  });
  expect(props.onSave).not.toHaveBeenCalled();
  expect(api.createContextPack).not.toHaveBeenCalled();
  await act(async () => button('改为只读诊断')!.click());
  expect(field().value).toBe(task);
  expect(unsent.snapshot()).toEqual([expect.objectContaining({ path, text: task, role: 'editor' })]);
  expect(host.textContent).toContain('只提供建议');
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(submit().disabled).toBe(true);
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(
    expect.objectContaining({
      filePath: path,
      role: 'editor',
      onlyChapter: true,
      writePaths: [],
      readPaths: [],
      task,
    })
  );
  expect(props.onContext).toHaveBeenCalledWith(expect.objectContaining({ role: 'editor', previewed: true }));
  await render({ contextPack: props.onContext.mock.lastCall![0] });
  expect(submit().disabled).toBe(false);
  await act(async () => submit().click());
  expect(api.runAgent).toHaveBeenCalledTimes(1);
  expect(api.runAgent).toHaveBeenCalledWith(
    expect.objectContaining({
      role: 'editor',
      onlyChapter: true,
      objective: task,
      scope: [path],
      writePaths: [],
      readPaths: [],
      mode: undefined,
    })
  );
  expect(unsent.snapshot()).toHaveLength(0);
});
it('确有写作需要可以明确放行，不自动发送。编辑意图或目标版本一变即取消', async () => {
  const { props, api, render } = await prepare();
  await act(async () => button('仍允许改稿')!.click());
  expect(submit().disabled).toBe(false);
  expect(api.runAgent).not.toHaveBeenCalled();
  await type(task + '只给建议。');
  expect(submit().disabled).toBe(true);
  await type(task);
  expect(submit().disabled).toBe(true);
  await act(async () => button('仍允许改稿')!.click());
  await render({ buffer: { ...props.buffer, version: 2 } });
  expect(submit().disabled).toBe(true);
  await type('接着写。');
  expect(submit().disabled).toBe(false);
});
it('原来只授权选段时，不能一键变成全章分析', async () => {
  const { api } = await prepare({
    preset: {
      nonce: 3,
      role: 'writer',
      mode: 'polish',
      objective: '',
      passage: { filePath: path, start: 0, end: 2, hash: 'x', quote: '测试' },
    },
  });
  expect(submit().disabled).toBe(true);
  expect(button('改为只读诊断')).toBeFalsy();
  expect(host.textContent).toContain('问选段');
  expect(api.runAgent).not.toHaveBeenCalled();
});

it('指定另一章或撤掉参考时没有扩大材料的捷径。其他章的版本改变后重新提醒', async () => {
  const other = 'manuscript/第二章.md';
  const files = [path, other].map((path) => ({ path, hash: 'old', category: 'manuscript', bodyCharacters: 4 }));
  const { props, render } = await prepare({
    preset: { nonce: 6, role: 'writer', writePaths: [other], objective: '' },
  });
  await render({ project: { ...props.project, files } });
  expect(submit().disabled).toBe(true);
  expect(button('改为只读诊断')).toBeFalsy();
  await act(async () => button('仍允许改稿')!.click());
  expect(submit().disabled).toBe(false);
  await render({ project: { ...props.project, files: [files[0], { ...files[1], hash: 'updated' }] } });
  expect(submit().disabled).toBe(true);
});

it('读者可选只读本章，预览后切回全书选材不能再发未变的那份预览', async () => {
  const { props, render, api } = await prepare({ preset: { nonce: 7, role: 'editor', objective: '' } });
  const only = () => host.querySelector<HTMLInputElement>('input[aria-label="只读本章原文"]')!;
  expect(only()?.checked).toBe(true);
  await act(async () => button('本轮材料')!.click());
  const note = { kind: 'author-note', id: 'local', manual: true, included: true, content: '注意停顿' };
  await render({ contextPack: { ...props.onContext.mock.lastCall![0], items: [note] } });
  expect(submit().disabled).toBe(false);
  await act(async () => only().click());
  expect(only().checked).toBe(false);
  expect(submit().disabled).toBe(true);
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack.mock.lastCall?.[0].onlyChapter).not.toBe(true);
  expect(api.createContextPack.mock.lastCall?.[0].preferences?.items).toContainEqual(note);
  expect(api.runAgent).not.toHaveBeenCalled();
});

it('在单章要求后继续打字不会自动扩大到邻章，清空后重新提出单章要求也覆盖之前的取消', async () => {
  const { api } = await prepare({ preset: { nonce: 8, role: 'editor', objective: '' } });
  const only = () => host.querySelector<HTMLInputElement>('input[aria-label="只读本章原文"]')!;
  expect(only().checked).toBe(true);
  await type('只读这一章的结尾能理解她吗');
  expect(only().checked).toBe(true);
  await act(async () => only().click());
  await type('只读这一章的结尾能理解她吗？');
  expect(only().checked).toBe(false);
  await type('');
  await type('请只看当前章节，能理解她吗？');
  expect(only().checked).toBe(true);
  expect(api.runAgent).not.toHaveBeenCalled();
});

function priorChapterReading() {
  return {
    id: 'previous',
    role: 'editor',
    state: 'completed',
    scope: [path],
    writePaths: [],
    onlyChapter: true,
    primaryFile: path,
    createdAt: '1',
    startedAt: '1',
    objective: '上次的问题',
    finalMessage: '上次读到的停顿',
    materialSummary: [{ source: path, hash: 'original' }],
    changedFiles: [],
    completionCriteria: [],
    startHashes: {},
  };
}
it('单章追问明示上轮摘要，可以去掉而仍然只问本章，范围不可扩大', async () => {
  const old = priorChapterReading();
  const { props, render, api } = await prepare({
    preset: {
      nonce: 10,
      role: 'editor',
      objective: '',
      parentRunId: old.id,
      onlyChapter: true,
      chapterReplyId: old.id,
      readingDepth: 'low',
    },
  });
  await render({ project: { ...props.project, agentTasks: [old] } });
  expect(host.querySelector<HTMLInputElement>('input[aria-label="只读本章原文"]')!.disabled).toBe(true);
  const toggle = button('查看上轮摘要');
  expect(toggle?.getAttribute('aria-expanded')).toBe('false');
  await act(async () => toggle!.click());
  expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  expect(host.textContent).toContain(old.objective);
  expect(host.textContent).toContain(old.finalMessage);
  const include = host.querySelector<HTMLInputElement>('input[aria-label="带上轮问题和答复摘要"]')!;
  expect(include.checked).toBe(true);
  await type('');
  expect(submit().disabled).toBe(true);
  await type(task);
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack.mock.lastCall![0].intent.chapterReplyId).toBe(old.id);
  await render({
    project: { ...props.project, agentTasks: [old] },
    buffer: { ...props.buffer, diskHash: 'new' },
  });
  expect(submit().disabled).toBe(true);
  expect(host.textContent).toContain('本章已改');
  await act(async () => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, metaKey: true }));
  });
  expect(api.runAgent).not.toHaveBeenCalled();
  await act(async () => include.click());
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack.mock.lastCall![0].intent.chapterReplyId).toBeUndefined();
  expect(api.createContextPack.mock.lastCall![0].onlyChapter).toBe(true);
  expect(field().value).toBe(task);
  expect(api.runAgent).not.toHaveBeenCalled();
});

it('重开只读本章的追问仍按单章较快处理，不暗中加上旧摘要或前章', async () => {
  const { render, props, api, unsent } = await prepare({
    preset: {
      nonce: 11,
      role: 'editor',
      onlyChapter: true,
      parentRunId: 'before',
      chapterReplyId: 'before',
      readingDepth: 'low',
    },
  });
  await type('为什么没有告诉他？');
  const saved = unsent.savedRows();
  expect(saved).toMatchObject([{ text: '为什么没有告诉他？', singleChapterDepth: 'low' }]);
  const restarted = new UnsentText();
  restarted.retain(props.project.files as never);
  restarted.recover(saved);
  await render({
    unsent: restarted,
    preset: { nonce: 12, role: 'editor', objective: '', recoverToken: restarted.snapshot()[0].token },
  });
  expect(button('填入创作意图')).toBeTruthy();
  expect(host.textContent).toContain('只读本章');
  await act(async () => button('填入创作意图')!.click());
  expect(field().value).toBe('为什么没有告诉他？');
  const only = host.querySelector<HTMLInputElement>('input[aria-label="只读本章原文"]')!;
  expect(only.checked).toBe(true);
  expect(only.disabled).toBe(false);
  const depth = host.querySelector<HTMLButtonElement>('button[aria-label="本次阅读深度"]')!;
  expect(depth.textContent).toContain('较快');
  expect(host.textContent).toContain('继续问本章');
  await act(async () => button('本轮材料')!.click());
  const preview = api.createContextPack.mock.lastCall![0];
  expect(preview).toMatchObject({ onlyChapter: true, readPaths: [], writePaths: [] });
  expect(preview.intent.chapterReplyId).toBeUndefined();
  expect(preview.intent.parentRunId).toBeUndefined();
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(restarted.savedRows()).toEqual(saved);
  await act(async () => only.click());
  expect(restarted.savedRows()[0].singleChapterDepth).toBeUndefined();
  await act(async () => only.click());
  await act(async () => depth.click());
  await act(async () => button('适中 ·')!.click());
  expect(restarted.savedRows()).toMatchObject([{ singleChapterDepth: 'medium' }]);
});

it('已预览的章节改变会阻止旧材料直接发送，直到重新核对', async () => {
  const { props, api, render } = await prepare({ preset: { nonce: 3, role: 'editor', objective: '' } });
  await act(async () => button('本轮材料')!.click());
  const pack = props.onContext.mock.lastCall![0];
  await render({ contextPack: pack, changedSource: path });
  expect(submit().disabled).toBe(true);
  expect(host.textContent).toContain('已变，先核对当前稿');
  expect(host.textContent).not.toContain('将按预览发送');
  await act(async () =>
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, metaKey: true }))
  );
  expect(api.runAgent).not.toHaveBeenCalled();
});

function chapterPack(id: string, hasReply = true): ContextPack {
  const old = priorChapterReading();
  return {
    id,
    projectId: 'p',
    workId: 'a',
    filePath: path,
    role: 'editor',
    onlyChapter: true,
    task,
    writePaths: [],
    readPaths: [],
    characters: 4,
    createdAt: '1',
    budget: 28000,
    items: [
      {
        id: 'n',
        kind: 'author-note',
        included: true,
        manual: true,
        title: '作者补充',
        reason: '作者补充',
        content: '不要剧透',
        source: 'author://task-context',
        characters: 4,
      },
    ],
    gaps: [],
    previewed: true,
    plan: {
      intent: {
        parentRunId: old.id,
        chapterReplyId: hasReply ? old.id : undefined,
        adapterId: 'codex',
        reasoningEffort: 'low',
        completionCriteria: [],
      },
      methods: [],
      version: 'v',
      signature: 'before',
      criteria: [],
      effort: 'low',
      previous: hasReply ? { objective: old.objective, summary: old.finalMessage } : undefined,
    },
  };
}
it('保留手写补充，材料重建成功后不显示上次的错误。迟来的失败只对应原预览', async () => {
  let reject!: (error: Error) => void;
  const onBuild = vi.fn(
    () =>
      new Promise<void>((_ok, r) => {
        reject = r;
      })
  );
  const show = async (id: string) =>
    act(async () => root.render(<ContextPanel pack={chapterPack(id, false)} onBuild={onBuild} />));
  const note = () => host.querySelector<HTMLTextAreaElement>('[aria-label="本轮补充"]')!;
  await show('old');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note(), '我还在写');
    note().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('重新准备')!.click());
  await act(async () => reject(new Error('发生在旧版')));
  expect(host.textContent).toContain('发生在旧版');
  await show('next');
  expect(host.textContent).not.toContain('发生在旧版');
  expect(note().value).toBe('我还在写');
  await act(async () => button('重新准备')!.click());
  await show('newest');
  await act(async () => reject(new Error('旧版迟到的错误')));
  expect(host.textContent).not.toContain('旧版迟到的错误');
  expect(note().value).toBe('我还在写');
});
it('单章追问的稿件已改时，在材料页可明确移除旧答复，不自动提交，保留手写补充和问题', async () => {
  const onBuild = vi.fn(async (_pack: ContextPack) => {});
  const pack = chapterPack('old');
  await act(async () => root.render(<ContextPanel pack={pack} changedSource={path} onBuild={onBuild} />));
  expect(host.textContent).toContain('原预览');
  expect(button('移除摘要并刷新')).toBeDefined();
  expect(onBuild).not.toHaveBeenCalled();
  await act(async () => button('移除摘要并刷新')!.click());
  const next = onBuild.mock.calls[0][0];
  expect(next).toMatchObject({
    id: pack.id,
    previewed: false,
    onlyChapter: true,
    task,
    items: pack.items,
    readPaths: [],
    writePaths: [],
  });
  expect(next.plan?.intent.chapterReplyId).toBeUndefined();
  expect(next.plan?.intent.parentRunId).toBe('previous');
  expect(next.plan?.previous).toBeUndefined();
  expect(pack.plan?.previous?.summary).toBe('上次读到的停顿');
});
it('材料页成功去掉上轮摘要时，助手同步取消勾选，不在别的任务或无关预览上替作者选', async () => {
  const old = priorChapterReading();
  const { props, render, api } = await prepare({
    preset: {
      nonce: 10,
      role: 'editor',
      objective: '',
      parentRunId: old.id,
      onlyChapter: true,
      chapterReplyId: old.id,
      readingDepth: 'low',
    },
  });
  const include = () => host.querySelector<HTMLInputElement>('input[aria-label="带上轮问题和答复摘要"]')!;
  const data = {
    project: { ...props.project, agentTasks: [old] },
    buffer: { ...props.buffer, diskHash: 'new' },
  };
  const pack = chapterPack('old');
  await render({ ...data, contextPack: pack, changedSource: path });
  expect(include().checked).toBe(true);
  expect(submit().disabled).toBe(true);
  await render({ ...data, contextPack: { ...chapterPack('other', false), filePath: 'manuscript/另一章.md' } });
  expect(include().checked).toBe(true);
  await render({ ...data, contextPack: chapterPack('updated', false) });
  expect(include().checked).toBe(false);
  expect(field().value).toBe(task);
  expect(submit().disabled).toBe(false);
  expect(api.runAgent).not.toHaveBeenCalled();
  await act(async () => include().click());
  expect(include().checked).toBe(true);
  expect(submit().disabled).toBe(true);
  expect(host.textContent).not.toContain('会按当前任务重新选材');
});

it('手选第二章作参考，换成同名同文的文件不能继续发送。保留意图，能明确移除旧引用再选', async () => {
  const other = 'manuscript/第二章.md';
  const { props, api, render } = await prepare();
  const book = {
    ...props.project,
    files: [...props.project.files, { path: other, hash: 'same', category: 'manuscript', bodyCharacters: 4 }],
  };
  await render({ project: book });
  const words = '保留现在的判断，改一句称谓。';
  await type(words);
  await act(async () => button('指定参考章节')!.click());
  const reference = () => host.querySelector<HTMLInputElement>('.reference-picker input[type=checkbox]')!;
  await act(async () => reference().click());
  expect(reference().checked).toBe(true);
  const updated = { ...book, chapterKeys: { [other]: 'new-file' } };
  await render({ project: updated });
  expect(host.querySelector('.reference-picker input:checked')).toBeNull();
  expect(button('只读参考 · 第二章')?.textContent).toContain('失效');
  expect(field().value).toEqual(words);
  expect(submit().disabled).toBe(true);
  await act(async () =>
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, metaKey: true }))
  );
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(api.createContextPack).not.toHaveBeenCalled();
  await act(async () => button('移除失效选择')!.click());
  expect(field().value).toBe(words);
  expect(reference().checked).toBe(false);
  await act(async () => reference().click());
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(
    expect.objectContaining({
      readPaths: [other],
      sourceKeys: expect.objectContaining({ [other]: 'new-file' }),
    })
  );
  expect(api.runAgent).not.toHaveBeenCalled();
});

it('明确选择两章可改，移走其中一章不自动缩成单章。作者移除失效选择后只准备留下的章', async () => {
  const other = 'manuscript/另一本章题.md';
  const { props, render, api } = await prepare();
  const book = {
    ...props.project,
    files: [...props.project.files, { path: other, hash: 'base', category: 'manuscript', bodyCharacters: 4 }],
  };
  await render({ project: book });
  await type('把两处的称呼统一。');
  await act(async () => button('只改 ·')!.click());
  const selectChapter = () => [
    ...host.querySelectorAll<HTMLInputElement>('.chapter-picker input[type=checkbox]'),
  ];
  await act(async () => selectChapter()[1].click());
  expect(selectChapter().filter((row) => row.checked)).toHaveLength(2);
  await render({ project: { ...book, chapterKeys: { [other]: 'other-copy' } } });
  expect(submit().disabled).toBe(true);
  expect(button('本轮材料')!.disabled).toBe(true);
  await act(async () => button('移除失效选择')!.click());
  expect(selectChapter().filter((row) => row.checked)).toHaveLength(1);
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(
    expect.objectContaining({ writePaths: [path], readPaths: [] })
  );
  expect(api.runAgent).not.toHaveBeenCalled();
});
it('临时只问本章时暂停参考，返回原范围不能错带同名新稿', async () => {
  const other = 'manuscript/第二章.md';
  const { props, render } = await prepare({
    preset: { nonce: 8, role: 'editor', objective: '', readPaths: [other] },
  });
  const book = {
    ...props.project,
    files: [...props.project.files, { path: other, hash: 'same', category: 'manuscript', bodyCharacters: 4 }],
  };
  await render({ project: book });
  await type('比较人物的口气。');
  const only = () => host.querySelector<HTMLInputElement>('input[aria-label="只读本章原文"]')!;
  if (only().checked) await act(async () => only().click());
  expect(button('只读参考 ·')).toBeTruthy();
  await act(async () => only().click());
  await render({ project: { ...book, chapterKeys: { [other]: 'replacement' } } });
  expect(button('移除失效选择')).toBeUndefined();
  await act(async () => only().click());
  expect(button('移除失效选择')).toBeTruthy();
  expect(submit().disabled).toBe(true);
});

it.each(['空章', '消失', '不可读'] as const)(
  '勾选后参考稿变为%s，预览和快捷键同时拦住，明确移除时保留另一章与问题',
  async (change) => {
    const chapter = (n: number) => ({
      path: 'manuscript/第' + n + '章.md',
      hash: 'h' + n,
      category: 'manuscript',
      bodyCharacters: 6,
    });
    const one = chapter(2),
      two = chapter(3);
    const { props, api, render } = await prepare();
    const book = { ...props.project, files: [...props.project.files, one, two] };
    await render({ project: book });
    const words = '保留手上的动作，看看两个人话里的意思。';
    await type(words);
    await act(async () => button('指定参考章节')!.click());
    const select = (file: string) =>
      host.querySelector<HTMLInputElement>('.reference-picker label[title="' + file + '"] input')!;
    await act(async () => select(one.path).click());
    await act(async () => select(two.path).click());
    const updated = { ...one, ...(change === '空章' ? { bodyCharacters: 0 } : { unreadable: 'file' }) };
    await render({
      project: { ...book, files: [...props.project.files, ...(change === '消失' ? [] : [updated]), two] },
    });
    expect(submit().disabled).toBe(true);
    expect(button('本轮材料')!.disabled).toBe(true);
    expect(host.textContent).toContain(
      change === '空章' ? '没有正文' : change === '消失' ? '找不到' : '不可读'
    );
    await act(async () =>
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, metaKey: true }))
    );
    expect(api.runAgent).not.toHaveBeenCalled();
    expect(api.createContextPack).not.toHaveBeenCalled();
    await act(async () => button('移除失效选择')!.click());
    expect(field().value).toEqual(words);
    expect(select(two.path).checked).toBe(true);
    await act(async () => button('本轮材料')!.click());
    expect(api.createContextPack).toHaveBeenCalledWith(
      expect.objectContaining({ readPaths: [two.path], writePaths: [path] })
    );
  }
);

it('清空允许修改范围后不再按编辑器当前稿准备或发送，重新勾选后生效', async () => {
  const { api } = await prepare();
  await type('开头再多写几句。');
  await act(async () => button('只改 ·')!.click());
  await act(async () => button('清空允许修改')!.click());
  expect(button('本轮材料')!.disabled).toBe(true);
  expect(submit().disabled).toBe(true);
  expect(submit().title).toContain('选择要改的章节');
  await act(async () =>
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, metaKey: true }))
  );
  expect(api.createContextPack).not.toHaveBeenCalled();
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(field().value).toBe('开头再多写几句。');
  await act(async () => host.querySelector<HTMLInputElement>('.chapter-picker input[type=checkbox]')!.click());
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(expect.objectContaining({ writePaths: [path] }));
});
it('多章修改和只读处明确显示总数，展开核对与发送沿用选择顺序', async () => {
  const more = Array.from({ length: 10 }, (_, i) => ({
    path: 'manuscript/第' + (i + 2) + '章.md',
    bodyCharacters: 4,
    hash: 'a',
    category: 'manuscript',
  }));
  const targets = [path, more[2].path, more[0].path, more[1].path];
  const reads = [more[9].path, more[3].path, more[7].path];
  const { props, render, api } = await prepare();
  await render({
    project: { ...props.project, files: [...props.project.files, ...more] },
    preset: {
      nonce: 1,
      role: 'writer',
      objective: '不改叙述视角，检查三处重复。',
      writePaths: targets,
      readPaths: reads,
    },
  });
  expect(button('只改 · 已选 4 章')).toBeTruthy();
  const handle = button('只读参考 · 已选 3 章')!;
  expect(handle.title).toContain('第11章');
  await act(async () => handle.click());
  await act(async () => button('查看已选')!.click());
  expect([...host.querySelectorAll('.reference-picker label')].map((row) => row.getAttribute('title'))).toEqual(
    reads
  );
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(
    expect.objectContaining({ writePaths: targets, readPaths: reads })
  );
});

it('原稿移动后再问，必须重新核对当前一章，不能带回摘要、默认前章、提升阅读深度或直接发送', async () => {
  const preset = {
    nonce: 123,
    role: 'editor',
    objective: '旧问题',
    readingDepth: 'low',
    onlyChapter: true,
    reselectScope: true,
    writePaths: [],
    readPaths: [],
  };
  const { api, props, render } = await prepare({ preset });
  expect(host.textContent).toContain('未附旧答复');
  expect(host.textContent).toContain('第一章');
  expect(host.textContent).toContain('较快');
  const limit = host.querySelector<HTMLInputElement>('input[aria-label="只读本章原文"]')!;
  expect(limit.checked).toBe(true);
  expect(limit.disabled).toBe(true);
  expect(button('指定参考章节')).toBeUndefined();
  expect(button('查看上轮摘要')).toBeUndefined();
  expect(submit().disabled).toBe(true);
  await act(async () =>
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, metaKey: true }))
  );
  expect(api.createContextPack).not.toHaveBeenCalled();
  expect(api.runAgent).not.toHaveBeenCalled();
  await act(async () => button('本轮材料')!.click());
  const input = api.createContextPack.mock.calls[0][0];
  expect(input).toMatchObject({
    role: 'editor',
    onlyChapter: true,
    filePath: path,
    readPaths: [],
    writePaths: [],
    intent: { reasoningEffort: 'low' },
  });
  expect(input.intent.parentRunId).toBeUndefined();
  expect(input.intent.chapterReplyId).toBeUndefined();
  const latest = props.onContext.mock.calls.at(-1)![0];
  await render({ contextPack: latest });
  expect(submit().disabled).toBe(false);
  await type('换了一个问题。');
  expect(submit().disabled).toBe(true);
  expect(api.runAgent).not.toHaveBeenCalled();
});
it.each([undefined, 'planning/计划.md'])(
  '重选时没有当前正文 (%s) 就不允许悄悄按全书重新回答',
  async (active) => {
    const preset = {
      nonce: 67,
      role: 'editor',
      objective: '旧问题',
      readingDepth: 'low',
      onlyChapter: true,
      reselectScope: true,
      writePaths: [],
      readPaths: [],
    };
    const { api } = await prepare({
      preset,
      buffer: active ? { path: active, content: '不应使用的计划', state: 'saved' } : null,
    });
    expect(submit().disabled).toBe(true);
    expect(button('本轮材料')!.disabled).toBe(true);
    expect(host.textContent).toContain('先打开要读的章节');
    expect(button('另起一项任务')).toBeTruthy();
    await act(async () =>
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, metaKey: true }))
    );
    expect(api.createContextPack).not.toHaveBeenCalled();
    expect(api.runAgent).not.toHaveBeenCalled();
  }
);

it('写作旧委托移动后，先明确选章，再核对材料，仍按原来的手动审阅方式', async () => {
  const preset = {
    nonce: 567,
    role: 'writer',
    mode: 'revise',
    objective: '开头再多写几句。',
    reselectScope: true,
    writePaths: [],
    readPaths: [],
    checkAfter: 'manual',
  };
  const { api, props, render } = await prepare({ preset });
  await type(preset.objective);
  expect(submit().disabled).toBe(true);
  expect(button('本轮材料')!.disabled).toBe(true);
  const choice = host.querySelector<HTMLInputElement>('.chapter-picker input[type=checkbox]')!;
  expect(choice.checked).toBe(false);
  await act(async () => choice.click());
  expect(submit().title).toContain('核对本轮材料');
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack.mock.calls[0][0]).toMatchObject({
    filePath: path,
    role: 'writer',
    mode: 'revise',
    readPaths: [],
    writePaths: [path],
    intent: { checkAfter: 'manual' },
  });
  const latest = props.onContext.mock.calls.at(-1)![0];
  await render({ contextPack: latest });
  expect(submit().disabled).toBe(false);
  await render({ contextPack: latest, changedSource: path });
  expect(submit().disabled).toBe(true);
  expect(api.runAgent).not.toHaveBeenCalled();
});

it.each([
  ['这一章我自己写，你帮我看看哪里有问题。','改为只读诊断','editor'],
  ['我卡住了，帮我推演几条不同的发展路线。','只读 · 卡文推演','architect'],
  ['我有一个想法，帮我把它发展成一个值得写的故事。','只读 · 卡文推演','architect'],
  ['帮我尝试几种不同的开篇。','只读 · 卡文推演','architect'],
  ['帮我检查前五十章有没有遗漏的伏笔。','只读 · 核对设定','canon-keeper'],
])('自然要求可带着原话切至只读，不能被默认的接写直接提交 %s',async(text,label,role)=>{
  const {api,unsent}=await prepare();
  await type(text);
  expect(submit().disabled).toBe(true);
  await act(async()=>button(label)!.click());
  expect(field().value).toBe(text);
  expect(unsent.snapshot()).toEqual([expect.objectContaining({text,role})]);
  expect(api.runAgent).not.toHaveBeenCalled();
  await act(async()=>button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(expect.objectContaining({task:text,role,writePaths:[]}));
});
it('对白意图只在作者选择后切换写法，保留原意和未发送状态',async()=>{
  const {api,unsent}=await prepare();
  const text='这段对白不够自然，帮我调整。';
  await type(text);
  expect(button('换成调整对白')).toBeTruthy();
  await act(async()=>button('换成调整对白')!.click());
  expect(field().value).toBe(text);
  expect(unsent.snapshot()).toEqual([expect.objectContaining({text,mode:'dialogue'})]);
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(button('换成调整对白')).toBeFalsy();
});
it('作者想知道这次修改有没有变好，先提供本地双稿而不擅自发出现稿', async()=>{
  const onCompareHistory=vi.fn();
  const {api}=await prepare({onCompareHistory});
  const text='帮我判断这次修改究竟有没有变好。';
  await type(text);
  expect(submit().disabled).toBe(true);
  await act(async()=>button('选一版匿名比较')!.click());
  expect(field().value).toBe(text);
  expect(onCompareHistory).toHaveBeenCalledOnce();
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(api.createContextPack).not.toHaveBeenCalled();
});
it('想让这一段情绪别那么平，不用默认接写另一段',async()=>{
  const {api,unsent}=await prepare();
  const text='这里情绪太平淡，但不要过度煽情。';
  await type(text);
  await act(async()=>button('换成按意见改稿')!.click());
  expect(field().value).toBe(text);
  expect(unsent.snapshot()).toEqual([expect.objectContaining({text,mode:'revise'})]);
  expect(api.runAgent).not.toHaveBeenCalled();
});
it('按目录前五十章核对伏笔也能直接查看本部已有记录，不触发文件读取或自动授权', async () => {
  const onOpenThreads = vi.fn();
  const { api, props, render } = await prepare({ onOpenThreads });
  const files = Array.from({ length: 51 }, (_, i) => ({
    path: i === 0 ? path : 'manuscript/第' + (i + 1) + '章.md',
    category: 'manuscript',
    hash: 'original',
    bodyCharacters: 4,
  })).reverse();
  await render({ project: { ...props.project, files } });
  await type('帮我检查前五十章有没有遗漏的伏笔。');
  await act(async () => button('按目录看前 50 篇待回收线索')!.click());
  expect(onOpenThreads).toHaveBeenCalledWith('manuscript/第50章.md');
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(api.createContextPack).not.toHaveBeenCalled();
  expect(props.onSave).not.toHaveBeenCalled();
  await type('帮我检查前一百章有没有遗漏的伏笔。');
  expect(host.textContent).toContain('目录只有 51 篇');
});

it.each([
  ['我卡住了，推演两条路的发展方向。不要改正文。', '只读 · 卡文推演', 'architect'],
  ['帮我尝试几个不同开篇，只给建议。', '只读 · 卡文推演', 'architect'],
  ['先别动稿，帮我检查前五十章有没有遗漏的伏笔。', '只读 · 核对设定', 'canon-keeper'],
])('提出不改稿的要求也保留原来的只读目的 %s', async (text, label, role) => {
  const { api, unsent } = await prepare();
  await type(text);
  expect(submit().disabled).toBe(true);
  expect(button(label)).toBeDefined();
  await act(async () => button(label)!.click());
  expect(field().value).toBe(text);
  expect(unsent.snapshot()).toEqual([expect.objectContaining({ text, role })]);
  expect(api.runAgent).not.toHaveBeenCalled();
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(
    expect.objectContaining({ task: text, role, writePaths: [] })
  );
});
it.each([
  '帮我推演几个方向，仅读本章。',
  '听起来像一个人在说话吗？请只看这一章原文。不要改。',
  '有一句“往下写”我拿不准。请只读本章。',
  '只读这一章的续写能听懂最后那句话吗？',
])('末尾才说明只读本章，同样不写也不把前文带给规划助手 %s', async (text) => {
  const { api } = await prepare();
  await type(text);
  expect(submit().disabled).toBe(true);
  expect(button('只读 · 卡文推演')).toBeUndefined();
  await act(async () => button('改为只读诊断')!.click());
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(
    expect.objectContaining({ task: text, role: 'editor', onlyChapter: true, readPaths: [], writePaths: [] })
  );
  expect(api.runAgent).not.toHaveBeenCalled();
});

it.each([
  '她念道：“请看这里，仅读本章，不要改正文。”',
  '我读完「不改，先别动稿。」这句，帮我继续写。',
  '她只看本章正文。',
  '续写这一章，仅读本章。',
])('引语或明确的写作请求不能自动改成读稿 %s', (text) => expect(requestsAdviceOnly(text)).toBe(false));

it('只核对本章的设定不切换成规划或跨章请求，恢复草稿也保留对应的阅读深度', async () => {
  const { api, unsent } = await prepare();
  const text = '帮我核对伏笔，仅读当前章原文，先别改稿。';
  await type(text);
  await act(async () => button('只读 · 核对设定')!.click());
  expect(unsent.snapshot()).toEqual([
    expect.objectContaining({ text, role: 'canon-keeper', singleChapterDepth: 'medium' }),
  ]);
  await act(async () => button('本轮材料')!.click());
  expect(api.createContextPack).toHaveBeenCalledWith(
    expect.objectContaining({
      task: text,
      role: 'canon-keeper',
      onlyChapter: true,
      writePaths: [],
      readPaths: [],
    })
  );
});
