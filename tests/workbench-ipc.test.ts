import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkbenchApi } from '../src/shared/types';
import { viewScope } from '../src/shared/work-scope';

const bridge = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  apis: new Map<string, unknown>(),
  invoke: vi.fn(),
  send: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
}));
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  contextBridge: { exposeInMainWorld: (name: string, value: unknown) => bridge.apis.set(name, value) },
  ipcRenderer: bridge,
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => unknown) => bridge.handlers.set(name, handler),
  },
  clipboard: {},
  shell: {},
  dialog: {},
}));
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as electron from 'electron';
import { bookActions, WorkbenchController } from '../electron/main/controller';
import { registerIdeaChannels } from '../electron/main/idea-channels';
import { IdeaStore } from '../electron/main/ideas';
import type { IdeasApi } from '../src/shared/ideas';
import { createBrowserWorkbench } from '../src/browser-workbench';

// Electron loads the preload as CommonJS. Vitest's normal ESM loader
// does not compile .cts. Use the real source without relying on a prior build.
const compiled = ts.transpileModule(
  readFileSync(new URL('../electron/preload/index.cts', import.meta.url), 'utf8'),
  {
    fileName: 'index.cts',
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }
);
runInNewContext(compiled.outputText, {
  exports: {},
  process: { platform: process.platform, argv: [] },
  require(name: string) {
    if (name !== 'electron') throw new Error(name);
    return electron;
  },
});
let directory: string;
let controller: WorkbenchController;
const api = bridge.apis.get('workbench') as WorkbenchApi;
const ideas = bridge.apis.get('ideas') as IdeasApi;
const sender = { mainFrame:{}, getURL:()=>'file:///test/index.html' };
const event = { sender, senderFrame:sender.mainFrame };
const appWindow = { webContents:sender, isEnabled:()=>true } as unknown as electron.BrowserWindow;
let desk: IdeaStore;
beforeEach(async () => {
  bridge.handlers.clear();
  bridge.invoke.mockReset();
  directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-contract-'));
  controller = new WorkbenchController(path.join(directory, 'profile'));
  controller.register();
  desk = new IdeaStore(path.join(directory, 'profile'), {
    id:'codex', run:()=>{ throw Error('不应启动模型'); },
    info:async()=>{ throw Error('不应访问适配器'); },
  });
  registerIdeaChannels(desk, controller.project, ()=>appWindow, false, true);
});
afterEach(async () => {
  await controller.prepareToClose();
  await rm(directory, { recursive: true, force: true });
});

it('桌面预加载只暴露声明的界面动作，每一个都有注册接收端，演示桥保持一致', () => {
  expect([...bridge.apis.keys()].sort()).toEqual(['ideas', 'workbench']);
  expect(Object.keys(ideas).sort()).toEqual(['change','read','stop']);
  const names = Object.keys(api).sort();
  expect(Object.keys(createBrowserWorkbench()).sort()).toEqual(names);
  const methods = names
    .filter((key) => key !== 'platform' && !key.startsWith('on'))
    .map((key) => 'workbench:' + key);
  expect([...bridge.handlers.keys()].sort()).toEqual([...methods, 'ideas:read', 'ideas:change', 'ideas:stop'].sort());
});

it('讨论只接受当前窗口与副本，三个接口逐项对应，拒绝普通版试写编号和跨部原稿', async()=>{
  const state=await controller.project.create({ root:path.join(directory,'test'), kind:'series', title:'测试' });
  const scope=viewScope(state);
  const handler=bridge.handlers.get('ideas:read')!;
  await expect(handler({},scope)).rejects.toThrow('窗口');
  await expect(handler({...event,senderFrame:{}},scope)).rejects.toThrow('窗口');
  await expect(handler(event,scope,{})).rejects.toThrow('重新打开');
  bridge.invoke.mockImplementation((channel,...args)=>bridge.handlers.get(channel)!(event,...structuredClone(args)));
  const book=await ideas.read(scope);
  expect(bridge.invoke).toHaveBeenLastCalledWith('ideas:read',scope);
  expect(book.turns).toEqual([]);
  await expect(ideas.read({...scope,localCopyId:'other'})).rejects.toThrow('切换');
  await expect(ideas.read({study:'trial'})).rejects.toThrow('编号');
  const pathFromOtherWork='manuscript/work-2/第一章.md';
  const ask={type:'ask' as const,model:'local',effort:'high' as const,angle:'talk' as const,author:'看这里',
    pages:[{path:pathFromOtherWork,hash:'1'.repeat(64)}]};
  await expect(ideas.change(scope,book.revision,ask)).rejects.toThrow('当前作品');
  expect(bridge.invoke).toHaveBeenLastCalledWith('ideas:change',scope,book.revision,ask);
  const other={...ask,pages:undefined,direction:{proposalId:'old',routeId:'a',text:'这不是当前部的走法'}};
  await expect(ideas.change(scope,book.revision,other)).rejects.toThrow('走法已经变化');
  await expect(ideas.stop(scope,'stale')).rejects.toThrow('没有');
  expect(bridge.invoke).toHaveBeenLastCalledWith('ideas:stop',scope,'stale');
  expect((await ideas.read(scope)).turns).toEqual([]);
  registerIdeaChannels(desk,controller.project,()=>appWindow,true,true);
  const read=vi.spyOn(controller.project,'readFile');
  await expect(ideas.change({study:'trial'},'',ask)).rejects.toThrow('当前作品');
  await expect(ideas.change({study:'trial'},'',other)).rejects.toThrow('走法已经变化');
  expect(read).not.toHaveBeenCalled();
});

it('旧讨论返回前已换书，拒绝在新窗口显示前一本的回答', async()=>{
  const state=await controller.project.create({root:path.join(directory,'test'),kind:'series',title:'第一部'});
  const prior=desk.read.bind(desk);
  vi.spyOn(desk,'read').mockImplementationOnce(async owner=>{
    const result=await prior(owner);
    await controller.project.addWork('下一部');
    return result;
  });
  await expect(bridge.handlers.get('ideas:read')!(event,viewScope(state))).rejects.toThrow('切换');
});

it('所有作品动作从预加载转发到正确通道，作用范围保留在最后一个参数。缺参数和旧副本一律拒绝', async () => {
  const state = await controller.project.create({
    root: path.join(directory, 'test'),
    kind: 'novel',
    title: '测试工作台',
  });
  const current = viewScope(state);
  const stale = { ...current, localCopyId: 'not-this-copy' };
  const calls = api as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const [method, arity] of Object.entries(bookActions)) {
    const args = [...Array.from({ length: arity - 1 }, (_, i) => 'argument-' + i), stale];
    const channel = 'workbench:' + method;
    await calls[method](...args);
    expect(bridge.invoke, method).toHaveBeenLastCalledWith(channel, ...args);
    const handle = bridge.handlers.get(channel)!;
    await expect(handle({}, ...args), method).rejects.toThrow('旧窗口');
    await expect(handle({}, ...args.slice(0, -1)), method).rejects.toThrow('旧窗口');
  }
});

it('切换分部期间到达的读取结果不再返回旧窗口，重新打开的界面能读取新分部', async () => {
  const initial = await controller.project.create({
    root: path.join(directory, 'test'),
    kind: 'series',
    title: '测试作品',
  });
  bridge.invoke.mockImplementation((channel, ...args) =>
    bridge.handlers.get(channel)!({}, ...structuredClone(args))
  );
  const first = viewScope(initial);
  const original = initial.files.find((file) => file.category === 'manuscript')!.path;
  const before = await api.readFile(original, first);
  const reached = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  vi.spyOn(controller.project, 'readFile').mockImplementationOnce(async () => {
    reached.resolve();
    await release.promise;
    return before;
  });
  const pending = api.readFile(original, first);
  await reached.promise;
  const next = await api.addWork('下一部', first);
  release.resolve();
  await expect(pending).rejects.toThrow('作品已切换');
  const second = viewScope(next);
  await expect(api.searchProject('测试', first)).rejects.toThrow('旧窗口');
  await expect(api.listTrash(first)).rejects.toThrow('旧窗口');
  await expect(api.getAuthorProfile(first)).rejects.toThrow('旧窗口');
  const file = next.files.find((file) => file.category === 'manuscript')!;
  expect(file.path).not.toBe(original);
  expect((await api.readFile(file.path, second)).path).toBe(file.path);
  expect((await api.refreshProject(second)).manifest.activeWorkId).toBe(second.workId);
  const snapshot = await api.syncProject(undefined, second);
  expect(snapshot.version).toBeTruthy();
  expect(await api.listRecovery(file.path, second)).toEqual([]);
});

it('事件订阅不会把底层事件对象传给渲染器，退订使用原监听器', () => {
  for (const key of ['onAgentEvent', 'onProjectChange', 'onExternalFileChange'] as const) {
    const cb = vi.fn();
    const remove = api[key](cb);
    const [name, handler] = bridge.on.mock.calls.at(-1)!;
    handler({ secret: 'native-event' }, { payload: true });
    expect(cb.mock.calls).toEqual([key === 'onProjectChange' ? [] : [{ payload: true }]]);
    remove();
    expect(bridge.off).toHaveBeenLastCalledWith(name, handler);
  }
});

it('退出交接只传递本次窗口的回应编号和结果，不传稿件、系统事件或错误原文', async () => {
  const callback = bridge.on.mock.calls.find(([name]) => name === 'workbench:prepare-close')?.[1];
  expect(typeof callback).toBe('function');
  const control = Promise.withResolvers<'ready'>();
  const reply = vi.fn(() => control.promise);
  const unbind = api.onPrepareClose(reply);
  const native = { private: 'system' };
  const response = callback(native, 'request');
  await Promise.resolve();
  expect(reply).toHaveBeenCalledWith();
  expect(bridge.send).not.toHaveBeenCalled();
  control.resolve('ready');
  await response;
  expect(bridge.send).toHaveBeenLastCalledWith('workbench:close-result', 'request', 'ready');
  const current = api.onPrepareClose(async () => {
    throw new Error('书名和路径不该外传');
  });
  unbind();
  await callback(native, 'request2');
  expect(bridge.send).toHaveBeenLastCalledWith('workbench:close-result', 'request2', 'failed');
  current();
  await callback(native, 'request3');
  expect(bridge.send).toHaveBeenLastCalledWith('workbench:close-result', 'request3', 'ready');
  expect(bridge.send).toHaveBeenCalledTimes(3);
});

it('批量替换与写作、换书和普通保存互斥，准备期间仍接收作者新稿，并终止批处理', async () => {
  const state = await controller.project.create({
    root: path.join(directory, 'test'),
    kind: 'novel',
    title: '稿件',
  });
  bridge.invoke.mockImplementation((channel, ...args) =>
    bridge.handlers.get(channel)!({}, ...structuredClone(args))
  );
  const scope = viewScope(state);
  const file = state.files.find((row) => row.category === 'manuscript')!.path;
  const prior = await api.readFile(file, scope);
  const preview = await api.previewReplacement({ find: '第一章', replacement: '上卷' }, scope);
  const entered = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>();
  const save = controller.recovery.protectReplacement.bind(controller.recovery);
  vi.spyOn(controller.recovery, 'protectReplacement').mockImplementationOnce(async (...args) => {
    entered.resolve();
    await resume.promise;
    return save(...args);
  });
  const action = { action: 'apply', id: preview.id, chosen: [0] } as const;
  const apply = () => api.applyReplacement({ ...action, chosen: [0] }, scope);
  const pending = apply();
  await entered.promise;
  try {
    await expect(apply()).rejects.toThrow(/跨章保存/);
    await expect(
      api.writeFile({ ...scope, path: file, content: '新版', expectedHash: prior.hash })
    ).rejects.toThrow(/跨章保存/);
    await expect(api.runAgent({ ...scope } as never)).rejects.toThrow(/跨章保存/);
    await expect(api.activateWork('work-1', scope)).rejects.toThrow(/跨章保存/);
    await api.updateBufferState({
      ...scope,
      path: file,
      dirty: true,
      content: '在替换期间打字',
      hash: prior.hash,
    });
  } finally {
    resume.resolve();
  }
  await expect(pending).rejects.toThrow(/未保存/);
  expect((await api.readFile(file, scope)).content).toBe(prior.content);
  await expect(api.previewReplacement({ find: '第一章', replacement: '上卷' }, scope)).rejects.toThrow(
    /未保存/
  );
  await api.updateBufferState({ ...scope, path: file, dirty: false, hash: prior.hash });
  const fresh = await api.previewReplacement({ find: '第一章', replacement: '上卷' }, scope);
  const busy = vi.spyOn(controller.hub, 'hasActiveTasks', 'get').mockReturnValue(true);
  await expect(api.applyReplacement({ action: 'apply', id: fresh.id, chosen: [0] }, scope)).rejects.toThrow(
    /写作和审阅/
  );
  busy.mockRestore();
  const result = await api.applyReplacement({ action: 'apply', id: fresh.id, chosen: [0] }, scope);
  expect(result.count).toBe(1);
  expect((await api.lastReplacement(scope))?.id).toBe(result.undo!.id);
  expect((await api.readFile(file, scope)).content).toBe(prior.content.replace('第一章', '上卷'));
  await api.applyReplacement({ action: 'undo', id: result.undo!.id }, scope);
  expect((await api.readFile(file, scope)).content).toBe(prior.content);
});
