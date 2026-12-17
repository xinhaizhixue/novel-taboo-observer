// @vitest-environment jsdom
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useDraftReview } from '../src/lib/use-draft-review';
import { documentScope, DocumentSession, type BufferState } from '../src/lib/document-session';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import type { AgentAdapterInfo, ProjectState, WorkbenchApi } from '../src/shared/types';

vi.mock('../src/lib/format', async (original) => ({
  ...(await original<typeof import('../src/lib/format')>()),
  sha256: async (text: string) => text + '-hash',
}));
let root: Root;
let el: HTMLDivElement;
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
});
afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup(inline: 'local' | 'model' = 'model') {
  const scope = { projectRoot: 'book', projectId: 'p', workId: 'first', localCopyId: 'copy' };
  const first = 'manuscript/一.md';
  const agents = [{ id: 'codex', available: true }] as AgentAdapterInfo[];
  const settings = {
    ...DEFAULT_SETTINGS,
    observer: { ...DEFAULT_SETTINGS.observer, inline, idleMs: 300, minimumIntervalMs: 0, changedCharacters: 4 },
  };
  const data = (path: string, content = '测试标题') => ({
    path,
    content,
    hash: content + '-hash',
    modifiedAt: '',
    size: 1,
  });
  const api = {
    readFile: vi.fn(async (file: string) => data(file)),
    writeFile: vi.fn(async ({ path, content }) => data(path, content)),
    updateBufferState: vi.fn(async () => {}),
    createRecovery: vi.fn(async () => {}),
    observerSession: vi.fn(async () => ({ active: true, budget: 6, count: 0 })),
    createContextPack: vi.fn(async () => ({ id: 'pack' })),
    cancelAgent: vi.fn(async () => {}),
    runObserver: vi.fn(async () => ({ id: 'test-run', role: 'observer', state: 'running', scope: [first] })),
  };
  const project = {
    root: 'book',
    localCopyId: 'copy',
    manifest: { projectId: 'p', activeWorkId: 'first' },
    agentTasks: [],
    comments: [],
  } as unknown as ProjectState;
  let publish: (value: BufferState | null) => void;
  const documents = new DocumentSession(api as never, (b) => publish(b), vi.fn());
  const notice = vi.fn(),
    showComments = vi.fn();
  const options = {
    api: api as unknown as WorkbenchApi,
    agents,
    documents,
    settings,
    project,
    bookKey: 'k1',
    editorRef: { current: null },
    writerOwnsCurrentBuffer: false,
    refresh: vi.fn(async () => {}),
    setNotice: notice,
    showComments,
  };
  let session: ReturnType<typeof useDraftReview>;
  function Harness() {
    const [buffer, update] = useState<BufferState | null>(null);
    publish = update;
    session = useDraftReview({ ...options, buffer });
    return <div>{session.observerRunning ? '检查中' : '可编辑'}</div>;
  }
  await act(async () => root.render(<Harness />));
  await act(async () => {
    await documents.open(scope, first, true);
  });
  await act(async () => session.toggleObserver());
  return { api, scope, options, first, review: () => session!, documents, notice, showComments };
}
const tick = async () => act(async () => vi.advanceTimersByTimeAsync(500));
it('本机提醒不调用模型，替换原稿或切到同路径副本后不能保留旧提示', async () => {
  const { api, review, scope, first, documents } = await setup('local');
  await act(async () => review().updateContent('【待补】'));
  await tick();
  expect(review().localHints).toHaveLength(1);
  await act(async () => {
    await documents.save();
    await documents.open({ ...scope, localCopyId: 'second' }, first, true);
  });
  expect(review().localHints).toEqual([]);
  await tick();
  expect(api.runObserver).not.toHaveBeenCalled();
});
it('只在作者实际输入且达到阈值后发起，换章与整稿替换不会消耗模型次数', async () => {
  const { api, review, scope, documents } = await setup();
  await act(async () => review().updateContent('新输入'.repeat(30)));
  await act(async () => {
    await documents.open(scope, 'manuscript/二.md', true);
  });
  await tick();
  await act(async () => documents.replace('整稿替换'.repeat(30)));
  await tick();
  expect(api.runObserver).not.toHaveBeenCalled();
  await act(async () => review().updateContent('整稿替换'.repeat(30) + '继续输入五个字'));
  await act(async () => {
    await documents.save();
  });
  await tick();
  expect(api.runObserver).toHaveBeenCalledOnce();
  expect(api.runObserver).toHaveBeenCalledWith(
    expect.objectContaining({
      ...scope,
      mode: 'automatic',
      snapshot: expect.objectContaining({ filePath: 'manuscript/二.md' }),
    })
  );
  expect(api.createContextPack).not.toHaveBeenCalled();
});
it('手动精读准备时同稿自动保存回执到达，仍检查一份正确的快照。先返回的终态不会变回运行中', async () => {
  const { api, review, documents, scope, first } = await setup();
  await act(async () => review().updateContent('当前文本'));
  api.runObserver.mockImplementationOnce(async () => {
    review().reviewEvent('test-run', 'completed');
    return { id: 'test-run', role: 'observer', state: 'running', scope: [first] };
  });
  await act(async () => {
    const save = documents.save('automatic');
    await review().analyze('manual');
    await save;
  });
  expect(api.createContextPack).not.toHaveBeenCalled();
  expect(api.runObserver).toHaveBeenCalledWith(
    expect.objectContaining({
      ...scope,
      mode: 'manual',
      snapshot: expect.objectContaining({ filePath: first, content: '当前文本' }),
    })
  );
  expect(review().observerRunning).toBe(false);
});
it('准备时切卷或收到同路径另一编辑器实例的文字，即便字面值相同也不能提交', async () => {
  const { api, review, documents, scope, first, notice } = await setup();
  vi.spyOn(documents, 'save').mockImplementationOnce(async () => {
    await documents.open({ ...scope, workId: 'two' }, first, true);
    return true;
  });
  await act(async () => review().analyze());
  expect(api.runObserver).not.toHaveBeenCalled();
  expect(review().observerRunning).toBe(false);
  expect(notice).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('更新') }));
});

it('输入法选字期间不送模型，确认后按照最终文字和停顿只检查一次', async () => {
  const { documents, review, api } = await setup();
  const origin = documents.current!;
  await act(async () => documents.composition(origin, true));
  await act(async () => review().updateContent('组字中'.repeat(20) + 'chuan'));
  await tick();
  await act(async () => review().analyze('manual'));
  expect(api.runObserver).not.toHaveBeenCalled();
  await act(async () => review().updateContent('落字后'.repeat(20) + '船'));
  await act(async () => documents.composition(origin, false));
  await tick();
  expect(api.runObserver).toHaveBeenCalledOnce();
  expect(api.runObserver).toHaveBeenCalledWith(
    expect.objectContaining({ snapshot: expect.objectContaining({ content: '落字后'.repeat(20) + '船' }) })
  );
});

it('作者合并复查时先保存同一份稿，界面只传原意见和版本，不重复取材', async () => {
  const { review, api } = await setup();
  const pins = [
    { id: 'old-a', version: 'decision', hash: 'old', updatedAt: '2' },
    { id: 'old-b', version: 'kept', hash: 'old', updatedAt: '2' },
  ];
  await act(async () => review().updateContent('手改后的文本'));
  await act(async () => review().analyze('review', pins));
  expect(api.runObserver).toHaveBeenCalledOnce();
  expect(api.createContextPack).not.toHaveBeenCalled();
  expect(api.writeFile.mock.invocationCallOrder[0]).toBeLessThan(api.runObserver.mock.invocationCallOrder[0]);
  expect(api.runObserver).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: 'review',
      recheckPins: pins,
      snapshot: expect.objectContaining({ content: '手改后的文本' }),
    })
  );
});
it('精读前保存失败，保留手改内容，不提交旧版本，不消耗模型调用', async () => {
  const { review, api, documents, notice } = await setup();
  await act(async () => review().updateContent('不应丢弃的手改'));
  api.writeFile.mockRejectedValueOnce(new Error('只读盘'));
  await act(async () => review().analyze('manual'));
  expect(api.runObserver).not.toHaveBeenCalled();
  expect(documents.current?.content).toBe('不应丢弃的手改');
  expect(notice).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'error', text: expect.stringContaining('未保存') })
  );
});

const opinion = (filePath: string) =>
  ({
    id: 'which-comment',
    createdAt: '1',
    updatedAt: '2',
    version: 'current',
    messages: [],
    anchor: { filePath, snapshotHash: '测试标题-hash', quote: '测试' },
  } as unknown as import('../src/shared/types').ObserverComment);
it('解释原地等待，取消准备阶段不发送原稿，也不改变工作台当前文件', async () => {
  const { api, review, documents, first, showComments } = await setup();
  let resume!: () => void;
  const read = api.readFile.getMockImplementation()!;
  api.readFile.mockImplementationOnce(async (path) => {
    await new Promise<void>((resolve) => {
      resume = resolve;
    });
    return read(path);
  });
  let started!: Promise<void>;
  await act(async () => {
    started = review().explain(opinion('manuscript/二.md'));
  });
  expect(review().explaining).toBe('which-comment');
  await act(async () => {
    await review().cancelObserver();
    resume();
    await started;
  });
  expect(review().observerRunning).toBe(false);
  expect(api.runObserver).not.toHaveBeenCalled();
  expect(documents.current?.path).toBe(first);
  expect(showComments).not.toHaveBeenCalled();
});
it('对同章手改不偷用旧稿。解释失败能在对应意见重试，后续精读不再显示解释状态', async () => {
  const { api, review, first, documents } = await setup();
  await act(async () => {
    review().updateContent('单元测试手改内容');
  });
  await act(async () => {
    await expect(review().explain(opinion(first))).rejects.toThrow(/稿件有改动/);
  });
  expect(api.runObserver).not.toHaveBeenCalled();
  await act(async () => {
    review().updateContent('测试标题');
  });
  await act(async () => {
    await review().explain(opinion(first));
  });
  expect(documents.current?.path).toBe(first);
  expect(api.runObserver).toHaveBeenCalledWith(
    expect.objectContaining({
      explanationPin: { id: 'which-comment', hash: '测试标题-hash', version: '1', updatedAt: '2' },
    })
  );
  await act(async () => review().reviewEvent('test-run', 'failed', '解释没有返回引文'));
  expect(review().explaining).toBeUndefined();
  expect(review().explanationFailure).toEqual({ id: 'which-comment', error: '解释没有返回引文' });
  await act(async () => review().analyze('manual'));
  expect(review().explanationFailure).toBeUndefined();
  expect(review().explaining).toBeUndefined();
});

it('可就同版原选段追问，回答保留在当前稿且不把上一条短引文当提问范围',async()=>{
 const {review,api,options,first,showComments,documents}=await setup('local');
 const run={id:'old',role:'observer',observation:'selection',state:'completed',readingRange:{start:0,end:4},
   readingExcerpt:{quote:'测',start:0,end:1},scope:[first],snapshotHash:'测试标题-hash'} as const;
 options.project.agentTasks=[run] as unknown as ProjectState['agentTasks'];
 await act(async()=>review().askSelection('old'));
 expect(review().inquiry?.passage.quote).toBe('测试标题');
 expect(api.runObserver).not.toHaveBeenCalled();
 await act(async()=>review().sendInquiry('  这句话的语气像谁？ '));
 expect(api.runObserver).toHaveBeenCalledWith(expect.objectContaining({mode:'selection',question:'这句话的语气像谁？',
   snapshot:expect.objectContaining({filePath:first,hash:documents.current!.diskHash,selection:{start:0,end:4}})}));
 expect(showComments).toHaveBeenCalled();
 expect(review().inquiry).toBeUndefined();
});
it('同名重开或内容有变，不能把上次问题和边界带到新稿',async()=>{
 const {review,api,scope,first,documents,options}=await setup('local');
 const old={id:'old',role:'observer',observation:'selection',state:'completed',scope:[first],readingRange:{start:1,end:4},snapshotHash:'测试标题-hash'};
 options.project.agentTasks=[old] as unknown as ProjectState['agentTasks'];
 for(const patch of [{readingRange:undefined},{snapshotHash:'changed'},{retiredScope:{scope:[first]}},{scope:['manuscript/其他.md']},{readingRange:{start:2,end:6}}]){
    options.project.agentTasks=[{...old,...patch}] as unknown as ProjectState['agentTasks'];
    await act(async()=>review().askSelection('old'));
    expect(review().inquiry).toBeUndefined();
 }
 options.project.agentTasks=[old] as unknown as ProjectState['agentTasks'];
 await act(async()=>review().askSelection('old'));
 const send=review().sendInquiry;
 expect(review().inquiry?.passage.quote).toBe('试标题');
 await act(async()=>review().updateContent('测试标题改了'));
 await act(async()=>send('谁在说话？'));
 expect(api.runObserver).not.toHaveBeenCalled();
 await act(async()=>{await documents.save('automatic');await documents.open({...scope,localCopyId:'copy2'},first,true);});
 await act(async()=>send('谁在说话？'));
 expect(api.runObserver).not.toHaveBeenCalled();
 expect(review().inquiry).toBeUndefined();
});
