// @vitest-environment jsdom
import { readingFixture } from './reading-fixture';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CommentList } from '../src/components/CommentsPanel';
import { AssistPanel } from '../src/components/AssistPanel';
import { WritingHome } from '../src/components/WritingHome';
import { TasksPanel } from '../src/components/TasksPanel';
import { ProjectSearch } from '../src/components/ProjectSearch';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import type { ProjectState, WorkbenchApi } from '../src/shared/types';

let root: Root;
let host: HTMLDivElement;
const filePath = 'manuscript/一.md';
function project(): ProjectState {
  return {
    root: 'test',
    manifest: { projectId: 'a', activeWorkId: 'one', works: [{ id: 'one', title: '纸船' }] },
    files: [{ path: filePath, category: 'manuscript', hash: 'current', bodyCharacters: 122 }],
    manuscriptStats: { draftedChapterCount: 1, totalCharacters: 122, targetCharacters: 50000 },
    dataWarnings: [],
    facts: [],
    continueCard: { lastFile: filePath, next: [], blockers: [], importantComments: [] },
    reviews: [],
    comments: [],
    proposals: [],
    tasks: [
      {
        id: 'i',
        latestRunId: 'b',
        status: 'now',
        title: '等一个人',
        description: '等一个人',
        links: [filePath],
        updatedAt: '2026-12-09',
      },
    ],
    agentTasks: [
      {
        role: 'writer',
        id: 'a',
        creativeTaskId: 'i',
        state: 'failed',
        objective: '等一个人',
        changedFiles: [],
        error: '上一轮失败',
        startedAt: '2026-12-08',
      },
      {
        role: 'writer',
        id: 'b',
        parentRunId: 'a',
        creativeTaskId: 'i',
        state: 'completed',
        objective: '等一个人',
        changedFiles: [filePath],
        startedAt: '2026-12-09',
      },
    ],
  } as unknown as ProjectState;
}
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
it('助手可以带历史运行记录首次挂载，历史失败不能重试，任务页与首页显示同一轮的审阅状态', async () => {
  const props = {
    project: project(),
    settings: DEFAULT_SETTINGS,
    agents: [],
    buffer: null,
    preset: null,
    events: [],
    contextPack: null,
  };
  await act(async () => root.render(createElement(AssistPanel, props as never)));
  expect(host.textContent).toContain('历史尝试');
  expect(host.textContent).not.toContain('重试这项任务');
  for (const component of [WritingHome, TasksPanel]) {
    await act(async () => root.render(createElement(component as typeof WritingHome, props as never)));
    expect(host.textContent).toContain('待审阅');
    expect(host.textContent).not.toMatch(/上一轮失败|开书最小准备|试写开头/);
  }
});
it('搜索用方向键跳到第二个精确命中，输入法确认键不会跳章', async () => {
  vi.useFakeTimers();
  window.workbench = {
    searchProject: vi.fn(async () =>
      [2, 8].map((start) => ({
        path: filePath,
        line: 1,
        column: start + 1,
        start,
        end: start + 1,
        quote: '灯',
        excerpt: '灯灭了。',
      }))
    ),
  } as unknown as WorkbenchApi;
  const choose = vi.fn();
  await act(async () =>
    root.render(
      createElement(ProjectSearch, {
        view: { projectRoot: '/A', projectId: 'A', workId: 'one' },
        query: '灯',
        onChange: vi.fn(),
        onChoose: choose,
        focus: 1,
      })
    )
  );
  await act(async () => vi.advanceTimersByTimeAsync(200));
  const input = host.querySelector('input')!;
  const key = async (key: string, isComposing = false) =>
    act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, isComposing }));
    });
  await key('Enter', true);
  expect(choose).not.toHaveBeenCalled();
  await key('ArrowDown');
  await key('Enter');
  expect(choose).toHaveBeenCalledWith(expect.objectContaining({ start: 8 }));
});

import { ReviewPanel } from '../src/components/ReviewPanel';
import { StoryPanel } from '../src/components/StoryPanel';

it('审阅结束后不必离开页面，键盘可以直接跳到当前稿的报告', async () => {
  const state = project();
  state.files[0].size = 100;
  const mock = {
    id: 'r',
    taskId: 'o',
    scope: 'chapter',
    status: 'running',
    primaryFile: filePath,
    createdAt: '2026-12-14',
    commentIds: [],
    sources: [{ filePath, hash: 'current' }],
    omittedPaths: [],
    assessments: [],
    unanchored: [],
    gaps: [],
    summary: '尚未结论',
  };
  state.reviews = [mock as never];
  const props = { project: state, agents: [], settings: DEFAULT_SETTINGS, actions: {}, adapter: 'codex' };
  await act(async () => root.render(createElement(ReviewPanel, props as never)));
  expect(host.querySelector('.review-report')).toBeNull();
  const updated = {
    ...state,
    reviews: [
      {
        ...readingFixture([filePath]),
        id: 'r',
        taskId: 'o',
        summary: '首尾的动作对上了。',
        createdAt: '2026-12-14',
        completedAt: '2026-12-15',
      },
    ],
  };
  await act(async () => root.render(createElement(ReviewPanel, { ...props, project: updated } as never)));
  expect(host.textContent).toContain('首尾的动作对上了');
  const go = host.querySelector<HTMLButtonElement>('.reading-result button')!;
  await act(async () => go.click());
  expect(document.activeElement?.id).toBe('report-r');
  expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
});

it('独立改稿告诉作者将新建任务，仍能核对和放下意见',async()=>{
  const props={project:project(),settings:DEFAULT_SETTINGS,agents:[],buffer:{path:filePath},
    events:[],contextPack:null,preset:{nonce:1,role:'writer',mode:'revise',objective:'',
      revisionBasis:'此处只改伞的动作。',commentIds:['one'],writePaths:[filePath]}};
  const show=async(preset:object)=>act(async()=>root.render(createElement(AssistPanel,{...props,preset} as never)));
  await show(props.preset);
  expect(host.textContent).toContain('发送后另建改稿任务');
  expect(host.textContent).toContain('已带入 1 处意见和原句');
  const reset=Array.from(host.querySelectorAll('button')).find(el=>el.textContent==='不带意见另写')!;
  await act(async()=>reset.click());
  expect(host.textContent).not.toMatch(/另建改稿任务|已带入 1 处/);
  await show({...props.preset,nonce:2,parentRunId:'b',creativeTaskId:'i'});
  expect(host.textContent).toContain('已带入 1 处意见和原句');
  expect(host.textContent).not.toContain('另建改稿任务');
});

it('活动任务和单独停止在写作表单之前，片段模式明确区别于整章', async () => {
  const state = project();
  state.agentTasks[1].state = 'running';
  state.agentTasks[1].scope = [filePath];
  const props = {
    project: state,
    settings: DEFAULT_SETTINGS,
    agents: [],
    buffer: { path: filePath },
    events: [],
    contextPack: null,
    preset: { nonce: 1, role: 'writer', mode: 'polish', passage: { filePath, quote: '一段' } },
  };
  await act(async () => root.render(createElement(AssistPanel, props as never)));
  expect(host.querySelector('.agents-panel')?.firstElementChild?.textContent).toContain('停止任务');
  expect(host.textContent).not.toContain('停止全部');
  expect(host.querySelector('.review-choice')?.textContent).toContain('只看改动片段');
  expect(host.querySelector('.review-choice')?.textContent).toContain('整章待审');
});

it('故事资料只展示当前稿线索并能跳回原章', async () => {
  const state = project();
  state.facts = [];
  state.agentTasks[1].notes = [{ path: filePath, quote: '水很静。', observation: '渡船未归' }];
  state.agentTasks[1].deliveryHashes = { [filePath]: 'current' };
  const onLocate = vi.fn();
  await act(async () =>
    root.render(createElement(StoryPanel, { project: state, onRefresh: vi.fn(), onLocate }))
  );
  expect(host.textContent).toContain('渡船未归');
  await act(async () => host.querySelector<HTMLButtonElement>('.source-jump')!.click());
  expect(onLocate).toHaveBeenCalledWith(
    filePath,
    '水很静。',
    'current',
    undefined,
    expect.objectContaining({ source: 'current' })
  );
  const changed = { ...state, files: state.files.map((f) => ({ ...f, hash: 'new' })) };
  await act(async () =>
    root.render(createElement(StoryPanel, { project: changed, onRefresh: vi.fn(), onLocate }))
  );
  expect(host.textContent).not.toContain('渡船未归');
});

import { CommentList } from '../src/components/CommentsPanel';
import { RecoveryDialog } from '../src/components/RecoveryDialog';

it('当前暂缓意见直接可见，过期的暂缓留在历史记录中', async () => {
  const comment = {
    status: 'deferred',
    updatedAt: '2026',
    anchor: { filePath, quote: '灯' },
    messages: [{ body: '暂缓处理' }],
  };
  const comments = [
    { ...comment, id: 'a', version: 'current', summary: '仍要决定的意见' },
    { ...comment, id: 'b', version: 'historical', summary: '旧的意见' },
  ];
  await act(async () => root.render(createElement(CommentList, { comments, running: false } as never)));
  expect(host.querySelector('.deferred-comments')?.textContent).toContain('仍要决定的意见');
  expect(host.querySelector('.deferred-comments')?.textContent).not.toContain('旧的意见');
  expect(host.querySelector('.past-feedback > [hidden]')?.textContent).toContain('旧的意见');
  expect(host.textContent).not.toContain('当前章节没有待处理意见');
});
const modal = () => document.querySelector<HTMLElement>('[role=dialog]')!;
it('打开本地历史和比较不写入，备份及当前内容都可读，预览过期禁用恢复', async () => {
  const onRestore = vi.fn();
  const buffer = {
    projectRoot: 'root',
    path: filePath,
    content: '新稿',
    savedContent: '新稿',
    diskHash: 'new',
    version: 1,
    state: 'saved' as const,
  };
  const entry = {
    path: filePath,
    id: 'a',
    createdAt: '2026-12-15',
    reason: 'before-writer',
    size: 10,
    contentHash: 'old',
  };
  window.workbench = {
    listRecovery: async () => [entry],
    restoreRecovery: async () => ({ path: filePath, content: '旧稿', hash: 'new' }),
  } as unknown as WorkbenchApi;
  const props = { buffer, locked: false, onRestore, onClose: vi.fn() };
  await act(async () => root.render(createElement(RecoveryDialog, props)));
  const button = (text: string) =>
    [...modal().querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
  await act(async () => button('与当前稿比较').click());
  expect(modal().textContent).toContain('助手动笔前');
  expect(modal().textContent).toContain('新稿');
  expect(modal().textContent).toContain('旧稿');
  expect(button('备份当前稿并恢复').disabled).toBe(false);
  expect(onRestore).not.toHaveBeenCalled();
  await act(async () =>
    root.render(createElement(RecoveryDialog, { ...props, buffer: { ...buffer, version: 2 } }))
  );
  expect(button('备份当前稿并恢复').disabled).toBe(true);
});

async function compareCandidate(base: string, trial: string, options = {}) {
  const buffer = {projectRoot: 'root', path: filePath, content: base, savedContent: base,
    diskHash: 'new', version: 1, state: 'saved' as const};
  const entry = {path: filePath, id:'candidate', createdAt:'2026-12-15',
    reason:'revision-candidate', size:trial.length, contentHash:'old', ...options};
  window.workbench = {
    listRecovery: async () => [entry],
    restoreRecovery: async () => ({path:filePath, content:trial, hash:'new'}),
  } as unknown as WorkbenchApi;
  const props = {buffer, locked:false, onRestore:vi.fn(), onClose:vi.fn()};
  const button = (text: string) => [...modal().querySelectorAll('button')].find(b=>b.textContent?.includes(text))!;
  const click = async (text: string) => act(async()=>button(text).click());
  const select = async (at: number) => act(async()=>modal().querySelectorAll<HTMLInputElement>('input[type=checkbox]')[at].click());
  await act(async()=>root.render(createElement(RecoveryDialog, props)));
  await click('与当前稿比较');
  return {props,button,click,select};
}

function keptTrial(): ProjectState['agentTasks'][number] {
  return {
    ...project().agentTasks[1], state: 'kept', writePaths: [filePath], changedFiles: [],
    startHashes: { [filePath]: 'new' },
    revisionVerdict: {
      originalHash: 'new', candidateHash: 'old', requestHash: 'request', stored: true,
      choice: 'right', contender: 'right', adopt: false, leftQuote: '他把灯挪近了。', rightQuote: '他挪灯。',
      reason: '短一句好。', risk: '两稿都提到“蓝布”，请核对“挪近”时的位置。'
    }
  };
}

it('引文各在一处时跳到后页不代选，换位置不清空已有的选择', async () => {
  const copy = (side: boolean) => Array.from({length: 32}, (_, i) =>
    '过门' + i + '\n' + (side ? '旧' : '新') + i + '。\n').join('');
  const {props, click, select} = await compareCandidate(copy(true), copy(false));
  const record = keptTrial();
  Object.assign(record.revisionVerdict!, { contender: 'left', choice: 'left', leftQuote: '新30。', rightQuote: '旧1。' });
  const render = (locked = false) => act(async () => root.render(
    <RecoveryDialog {...props} records={[record]} locked={locked} />));
  await render();
  await click('把复核引文放回两稿');
  const cited = () => modal().querySelector('.trial-citations')!;
  expect(cited().textContent).toContain('原稿引文在第 2 处，试改引文在第 31 处');
  expect([...cited().querySelectorAll('mark')].map(m => m.textContent?.trim())).toEqual(['旧1。','新1。','旧30。','新30。']);
  await render(true);
  expect(cited().querySelector('button')).toBeNull();
  await render();
  await click('去选段核对第 31 处');
  expect(document.activeElement?.textContent).toContain('用试改的第 31 处');
  expect(modal().querySelectorAll('input:checked')).toHaveLength(0);
  await select(30);
  await click('把复核引文放回两稿');
  await click('去选段核对第 2 处');
  expect(document.activeElement?.textContent).toContain('用试改的第 2 处');
  expect(modal().querySelectorAll('input:checked')).toHaveLength(1);
  await click('预览合并');
  expect(cited().querySelector('button')).toBeNull();
  expect(modal().querySelector('textarea')?.value).toBe(copy(true).replace('旧30。', '新30。'));
  expect(props.onRestore).not.toHaveBeenCalled();
});

it('挑改时对照两稿里留下的疑问，随勾选核对第三份，批注不作命中', async () => {
  const same = '\n<!-- 蓝布是留给自己的批注 -->\n蓝布还摊着。\n';
  const {props,click,select}=await compareCandidate('他把灯挪近了。'+same+'他回来。','他挪灯。'+same+'他出门。');
  const records = [keptTrial()];
  await act(async () => root.render(<RecoveryDialog {...props} records={records} />));
  expect(modal().textContent).toContain('两稿都提到');
  await click('当时的选择');
  expect(modal().textContent).toContain('试改（右稿 R）　他挪灯。');
  expect(modal().textContent).toContain('短一句好。');
  await click('从试改里挑几处');
  await click('回两稿找这处疑问');
  const hits = () => modal().querySelector('.trial-hits')!;
  expect(hits().querySelectorAll('mark')).toHaveLength(3);
  expect(hits().textContent).not.toContain('自己的批注');
  await click('找“挪近”');
  expect(hits().textContent).toContain('原稿 · 1 处');
  expect(hits().textContent).toContain('试改 · 没找到');
  expect(hits().textContent).toContain('按当前勾选 · 1 处');
  await select(0);
  expect(hits().textContent).toContain('按当前勾选 · 没找到');
  await click('预览合并');
  expect(hits().textContent).toContain('按当前勾选 · 没找到');
  const input = modal().querySelector<HTMLInputElement>('.trial-lookup input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '回来');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(hits().textContent).toContain('按当前勾选 · 1 处');
  await act(async () => root.render(<RecoveryDialog {...props} records={records} buffer={{...props.buffer,version:2}} />));
  expect(modal().textContent).not.toContain('两稿都提到');
  expect(modal().textContent).toContain('原稿后来改动过');
  expect(modal().textContent).not.toContain('把复核引文放回两稿');
  expect(props.onRestore).not.toHaveBeenCalled();
});

it('不能把别的书、别章、另一轮或仅在批注里的判断当作本次比较', async () => {
  const {props}=await compareCandidate('他把灯挪近了。\n<!--夜色-->','他挪灯。');
  const run = keptTrial();
  for (const change of [
    { workId:'other' }, { writePaths: ['manuscript/二.md'] }, { retiredScope:{scope:[filePath]} }, { state:'interrupted' as const },
    { startHashes: { [filePath]:'earlier' } }, { removedFiles:[filePath] },
    { revisionVerdict:{...run.revisionVerdict!, leftQuote:'夜色'} },
    { revisionVerdict:{...run.revisionVerdict!, candidateHash:'unrelated'} },
  ]) {
    await act(async () => root.render(<RecoveryDialog {...props} records={[{...run,...change}]} />));
    expect(modal().textContent).not.toContain('两稿都提到');
  }
  const records = [run, {...run,id:'another'}];
  await act(async () => root.render(<RecoveryDialog {...props} records={records} />));
  expect(modal().textContent).not.toContain('两稿都提到');
  const preselect = {runId:run.id,path:filePath,originalHash:'new',candidateHash:'old'};
  await act(async () => root.render(<RecoveryDialog {...props} records={records} preselect={preselect} />));
  expect(modal().textContent).toContain('两稿都提到');
  await act(async () => root.render(<RecoveryDialog {...props} records={records} preselect={{...preselect,runId:'missing'}} />));
  expect(modal().textContent).not.toContain('两稿都提到');
  expect(props.onRestore).not.toHaveBeenCalled();
});

it('可以从另存试改中挑选，全文确认后只交付选中的文字，先后两次选择不串',async()=>{
  const {props,button,click,select}=await compareCandidate('# 题名\r\n甲\r\n\r\n乙\r\n\r\n丙\r\n','# 题名\r\n一\r\n\r\n乙\r\n\r\n三\r\n');
  await click('从试改里挑几处');
  expect(button('预览合并').disabled).toBe(true);
  expect(button('备份当前稿并恢复')).toBeUndefined();
  await select(0);
  await click('预览合并');
  const text=()=>modal().querySelector<HTMLTextAreaElement>('textarea')!.value;
  expect(text()).toBe('# 题名\n一\n\n乙\n\n丙\n');
  await click('返回选段');
  await select(0);
  await select(1);
  await click('预览合并');
  expect(text()).toBe('# 题名\n甲\n\n乙\n\n三\n');
  expect(props.onRestore).not.toHaveBeenCalled();
  await click('备份并保存选中的 1 处');
  expect(props.onRestore).toHaveBeenCalledExactlyOnceWith(props.buffer,'# 题名\r\n甲\r\n\r\n乙\r\n\r\n三\r\n');
  expect(props.onClose).toHaveBeenCalledOnce();
});

it('复看试改插入和删段，交稿中与过期时均不能保存已预览的片段',async()=>{
  const {props,button,click,select}=await compareCandidate('开头\n一段\n中段\n结尾','开头\n中段\n新段\n结尾');
  await click('从试改里挑几处');
  expect(modal().textContent).toContain('按试改删去第 1 处');
  await select(0);
  await click('预览合并');
  expect(modal().querySelector('textarea')!.value).toBe('开头\n中段\n结尾');
  await act(async()=>root.render(createElement(RecoveryDialog,{...props,locked:true})));
  expect(button('备份并保存').disabled).toBe(true);
  await act(async()=>root.render(createElement(RecoveryDialog,{...props,buffer:{...props.buffer,version:2}})));
  expect(button('备份并保存').disabled).toBe(true);
  await click('备份并保存');
  expect(props.onRestore).not.toHaveBeenCalled();
});

it.each([
  ['甲\n<!--保留-->\n中间\n乙','甲\n中间\n丙','批注'],
  ['# 旧\n不动\n原来','# 新\n不动\n后来','章题'],
  ['# 题\n甲\n\n','# 题\n\n丙','空章'],
])('片段拼接不删批注、换章题或留下空章 · %s',async(base,candidate,warning)=>{
  const {button,click,select}=await compareCandidate(base,candidate);
  await click('从试改里挑几处');
  await select(0);
  expect(button('预览合并').disabled).toBe(true);
  expect(modal().querySelector('[role=alert]')?.textContent).toContain(warning);
});

it.each([{legacy:true},{detached:true},{reason:'before-writer'}])('未绑定的副本和普通备份不作为本次试改 · %o', async(options)=>{
  const {button}=await compareCandidate('甲\n隔行\n乙','丙\n隔行\n丁',options);
  expect(button('从试改里挑几处')).toBeUndefined();
});

it.each([
  ['初稿。','初稿。\n\n再写了一段。','这份备份包含当前原稿和接写的文字'],
  ['初稿。\n\n再写了一段。','初稿。','恢复这份备份会删去后文'],
  ['初稿。\n  ','初稿。','恢复会替换当前稿'],
  ['初稿。','初稿。','和当前稿相同，无需恢复'],
  ['已手改。','初稿。\n\n再写了一段。','恢复会替换当前稿'],
])('分段备份按当前原稿判断恢复的影响，查看不写回 %s %s',async(current,backup,hint)=>{
  const {props}=await compareCandidate(current,backup,{reason:'writer-opening'});
  expect(modal().textContent).toContain(hint);
  expect(props.onRestore).not.toHaveBeenCalled();
});
it('查看空章的前段时交齐整稿，旧比较不再劝恢复，重新核对只读这一份备份', async()=>{
  const {props,button,click}=await compareCandidate('', '初稿。', {reason:'writer-opening'});
  expect(modal().textContent).toContain('想从这里接下去');
  await act(async()=>root.render(<RecoveryDialog {...props} locked />));
  await click('读备份全文');
  const content='初稿。\n\n接着写完。';
  const ready={...props.buffer,version:2,content,savedContent:content,diskHash:'arrived'};
  await act(async()=>root.render(<RecoveryDialog {...props} buffer={ready} />));
  expect(modal().textContent).not.toContain('想从这里接下去');
  expect(modal().textContent).not.toContain('当前稿 0 字');
  expect(modal().querySelector('[role=alert]')?.textContent).toContain('打开时的底稿');
  expect(button('备份当前稿并恢复').disabled).toBe(true);
  expect(modal().querySelector('textarea')?.value).toBe('初稿。');
  const reload=vi.fn().mockResolvedValueOnce({path:filePath,content:'初稿。',hash:'stale'})
    .mockResolvedValue({path:filePath,content:'初稿。',hash:'arrived'});
  window.workbench.restoreRecovery=reload;
  await click('与最新稿重新比较');
  expect(modal().textContent).toContain('文件刚刚有变动');
  expect(button('备份当前稿并恢复').disabled).toBe(true);
  await click('与最新稿重新比较');
  expect(reload).toHaveBeenLastCalledWith(expect.objectContaining({id:'candidate',path:filePath}),expect.anything());
  expect(modal().textContent).toContain('恢复这份备份会删去后文');
  expect(modal().textContent).toContain('接着写完。');
  expect(modal().querySelector('[role=alert]')).toBeNull();
  expect(props.onRestore).not.toHaveBeenCalled();
});
it.each([
  {locked:true},{state:'dirty'},{path:'manuscript/其他.md'},{localCopyId:'copy-2'},
  {projectRoot:'elsewhere'},{composing:true}
])('前段过期不可在其他作品、他章或写作途中重新比较 · %o',async(change)=>{
  const {props,button}=await compareCandidate('', '初稿。', {reason:'writer-opening'});
  const {locked=false,...rest}=change as Partial<typeof props.buffer>&{locked?:boolean};
  const current={...props.buffer,...rest,version:2};
  await act(async()=>root.render(<RecoveryDialog {...props} locked={locked} buffer={current} />));
  expect(button('与最新稿重新比较')).toBeUndefined();
  expect(button('备份当前稿并恢复').disabled).toBe(true);
  expect(modal().textContent).not.toContain('可以先恢复');
  expect(props.onRestore).not.toHaveBeenCalled();
});
it('接写卡片在等待及中断时显示前段并只打开本章对应的本地历史',async()=>{
  const book = project(), run = book.agentTasks[1];
  book.agentTasks=[run];
  run.state='running';run.changedFiles=[];run.writePaths=[filePath];
  run.promptVersion='writer/continue/opening-1/history';
  const onCompareTrial=vi.fn();
  const buffer={projectRoot:'test',path:filePath,version:1,content:'',savedContent:'',diskHash:'before',state:'saved' as const};
  const props={project:book,settings:DEFAULT_SETTINGS,agents:[],events:[],preset:null,onCompareTrial,contextPack:null};
  const render=async(path:string)=>act(async()=>root.render(createElement(AssistPanel,{...props,buffer:{...buffer,path}} as never)));
  const link=()=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent?.includes('查看另存的前段'));
  await render(filePath);
  expect(host.textContent).toContain('前段写完会先另存');
  expect(link()).toBeUndefined();
  run.openingSaved={hash:'opening',han:711,promptHash:'prompt'};
  await render(filePath);
  expect(host.textContent).toContain('前段 711 汉字已另存');
  expect(host.textContent).not.toContain('前段写完会先另存');
  expect(host.textContent).toContain('整章写完才填入正文');
  await act(async()=>link()!.click());
  expect(onCompareTrial).toHaveBeenCalledExactlyOnceWith({path:filePath,openingHash:'opening'});
  run.state='failed';delete run.deliveryHashes;
  book.agentTasks=[{...run}];
  await render(filePath);
  expect(host.textContent).toContain('重试会重新起笔');
  expect(link()).toBeTruthy();
  run.promptVersion='writer/continue/append-parts-1';
  book.agentTasks=[{...run}];
  await render(filePath);
  expect(host.textContent).toContain('原稿和新增的 711 汉字已另存');
  expect(host.textContent).not.toContain('重试会重新起笔');
  const onContinue=vi.fn();
  const show=async(savedContent:string)=>act(async()=>root.render(createElement(AssistPanel,{...props,
    onContinue,buffer:{...buffer,content:'已恢复',savedContent,diskHash:'opening'}} as never)));
  await show('本地另有手改');
  expect(host.textContent).not.toContain('当前保存稿和这份前段相同');
  await show('已恢复');
  expect(host.textContent).toContain('当前保存稿和这份前段相同');
  const check=[...host.querySelectorAll('button')].find(b=>b.textContent==='核对原要求，接着写');
  await act(async()=>check!.click());
  expect(onContinue).toHaveBeenCalledWith(expect.objectContaining({id:run.id}),true);
  await render('manuscript/二.md');
  expect(link()).toBeUndefined();
});

it.each(['cancelled','failed','interrupted'] as const)('首页停止后可以先查看原章前段，不重新起笔 · %s', async state => {
  const book = project(), run = book.agentTasks[1];
  run.state=state;
  run.changedFiles=[];
  run.writePaths=[filePath];
  run.openingSaved={hash:'opening',han:711,promptHash:'prompt'};
  const onViewOpening=vi.fn(),onContinue=vi.fn();
  const render=async()=>act(async()=>root.render(createElement(AssistPanel,{
    project:{...book,agentTasks:[{...run}]},settings:DEFAULT_SETTINGS,agents:[],events:[],
    preset:null,buffer:null,contextPack:null,onViewOpening,onContinue
  } as never)));
  const link=()=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent?.includes('查看另存的前段'));
  await render();
  expect(host.textContent).toContain('重试会重新起笔');
  expect(link()).toBeTruthy();
  await act(async()=>link()!.click());
  expect(onViewOpening).toHaveBeenCalledExactlyOnceWith({path:filePath,openingHash:'opening'});
  expect(onContinue).not.toHaveBeenCalled();
  run.writePaths=['manuscript/missing.md'];
  await render();
  expect(link()).toBeUndefined();
  run.writePaths=[filePath];
  run.deliveryHashes={[filePath]:'written'};
  await render();
  expect(link()).toBeUndefined();
});

it.each([true,false])('前段入口不匹配相同内容的试改、别章或过期备份，查看不会恢复 · %s',async(available)=>{
  const preselect={path:filePath,openingHash:'target'};
  const buffer={projectRoot:'root',path:filePath,version:1,content:'现在',savedContent:'现在',diskHash:'new',state:'saved' as const};
  const entry={path:filePath,id:'match',createdAt:'2026-12-15',reason:'writer-opening',size:12,contentHash:'target'};
  const list=[{...entry,id:'other',contentHash:'other'},{...entry,id:'moved',detached:true},
    {...entry,id:'legacy',legacy:true},{...entry,id:'revision',reason:'revision-candidate'},
    {...entry,id:'elsewhere',path:'manuscript/二.md'},...(available?[entry]:[])];
  const restoreRecovery=vi.fn(async()=>({path:filePath,hash:'new',content:'前段'})),onRestore=vi.fn();
  window.workbench={listRecovery:async()=>list,restoreRecovery} as unknown as WorkbenchApi;
  await act(async()=>root.render(<RecoveryDialog {...{buffer,preselect,onRestore}} locked onClose={vi.fn()}/>));
  if (available) {
    expect(restoreRecovery).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({id:'match'}),expect.anything());
    expect(modal().textContent).toContain('这份备份只有前段');
    expect(modal().textContent).toContain('查看不会打断写作');
    expect(modal().textContent).not.toContain('恢复会替换当前稿');
    expect(modal().textContent).toContain('交稿后再恢复');
    expect(Array.from(modal().querySelectorAll('button')).find(b=>b.textContent?.includes('备份当前稿并恢复'))?.disabled).toBe(true);
  } else {
    expect(restoreRecovery).not.toHaveBeenCalled();
    expect(modal().textContent).toContain('这份备份有变化或已清理');
  }
  expect(onRestore).not.toHaveBeenCalled();
});

it('保留原稿的写作卡片只对本章试改打开比较，不替作者恢复',async()=>{
  const book = project(), run = book.agentTasks[1];
  book.agentTasks=[run];
  run.state='kept';run.changedFiles=[];run.writePaths=[filePath];
  const ref={originalHash:'before',candidateHash:'candidate'};
  run.revisionVerdict={...ref,requestHash:'query',choice:'left',contender:'left',
    adopt:false,stored:true,reason:'试改更自然',risk:'仍有疑问',leftQuote:'新',rightQuote:'旧'};
  const onCompareTrial=vi.fn();
  const buffer={projectRoot:'test',path:filePath,version:1,content:'原文',savedContent:'原文',diskHash:'before',state:'saved' as const};
  const props={project:book,settings:DEFAULT_SETTINGS,agents:[],events:[],preset:null,onCompareTrial,contextPack:null};
  const render=async(path:string)=>act(async()=>root.render(createElement(AssistPanel,{...props,buffer:{...buffer,path}} as never)));
  await render(filePath);
  const trial=()=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent?.includes('对照另存的试改'));
  expect(trial()).toBeTruthy();
  await act(async()=>trial()!.click());
  expect(onCompareTrial).toHaveBeenCalledExactlyOnceWith({...ref,path:filePath,runId:run.id});
  await render('manuscript/二.md');
  expect(trial()).toBeUndefined();
  run.revisionVerdict.stored=false;
  await render(filePath);
  expect(trial()).toBeUndefined();
});

it.each([true,false])('选中对应记录的试改或提示已清理，不会用最近一份顶替 · %s',async(available)=>{
  const preselect={path:filePath,originalHash:'old',candidateHash:'target'};
  const buffer={projectRoot:'root',path:filePath,version:1,content:'现在',savedContent:'现在',diskHash:'new',state:'saved' as const};
  const entry={path:filePath,id:'matching',createdAt:'2026-12-15',reason:'revision-candidate',size:12,contentHash:'target'};
  const list=[{...entry,id:'other',contentHash:'other'},{...entry,id:'foreign',detached:true},
    {...entry,id:'discarded',legacy:true},{...entry,id:'unrelated',reason:'before-writer'},...(available?[entry]:[])];
  const restoreRecovery=vi.fn(async()=>({path:filePath,hash:'new',content:'试改'})),onRestore=vi.fn();
  window.workbench={listRecovery:async()=>list,restoreRecovery} as unknown as WorkbenchApi;
  await act(async()=>root.render(<RecoveryDialog {...{buffer,preselect,onRestore}} locked={false} onClose={vi.fn()}/>));
  expect(onRestore).not.toHaveBeenCalled();
  if (available) {
    expect(restoreRecovery).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({id:'matching'}),expect.anything());
    expect(modal().textContent).toContain('原稿后来改动过');
  } else {
    expect(restoreRecovery).not.toHaveBeenCalled();
    expect(modal().textContent).toContain('这份备份有变化或已清理');
  }
});

import { SubmissionDialog } from '../src/components/SubmissionDialog';
it('交稿预览只展示选中版本，正文更新后必须重新预览', async () => {
  const book = project();
  book.facts = [];
  book.manifest.works[0].manuscriptRoot = 'manuscript';
  const preview = {
    token: 'for-preview',
    chapters: [{ path: filePath, hash: 'current', title: '一', characters: 3, text: '灯亮了', warnings: [] }],
  };
  const send = vi.fn(async () => '已复制所选正文');
  window.workbench = {
    previewSubmission: async () => preview,
    exportSubmission: send,
  } as unknown as WorkbenchApi;
  const props = { project: book, onClose: vi.fn(), onOpen: vi.fn(), onReview: vi.fn(), onStory: vi.fn() };
  await act(async () => root.render(createElement(SubmissionDialog, props)));
  expect(modal().querySelector('textarea')?.value).toBe('灯亮了');
  const copy = () =>
    [...modal().querySelectorAll('button')].find((item) => item.textContent?.includes('复制正文'))!;
  await act(async () => copy().click());
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ token: 'for-preview', workId: 'one', target: 'copy' })
  );
  expect(modal().textContent).toContain('已复制所选正文');
  expect(modal().querySelector('.submission-receipt [role=status]')?.textContent).toContain('已复制所选正文');
  await act(async () =>
    root.render(
      createElement(SubmissionDialog, {
        ...props,
        project: { ...book, files: [{ ...book.files[0], hash: 'modified' }] },
      })
    )
  );
  expect(copy().disabled).toBe(true);
});

it('停笔便签不自动发送，计划弹窗隔离背景，关闭后焦点回到入口', async () => {
  host.id = 'root';
  const book = project();
  book.manifest.works[0].nextNote = '停下来听听脚步声';
  const onWriter = vi.fn();
  await act(async () => root.render(createElement(WritingHome, { project: book, onWriter } as never)));
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
  const opener = button('停笔便签');
  opener.focus();
  await act(async () => opener.click());
  expect(host.inert).toBe(true);
  expect(modal().querySelector('textarea')?.value).toBe(book.manifest.works[0].nextNote);
  await act(async () => {
    modal().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }));
  });
  expect(modal()).toBeTruthy();
  await act(async () => {
    modal().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(host.inert).toBe(false);
  expect(document.activeElement).toBe(opener);
  expect(onWriter).not.toHaveBeenCalled();
  await act(async () => button('带着便签续写').click());
  expect(onWriter).toHaveBeenCalledWith('停下来听听脚步声',filePath);
});

import { DirectionPanel } from '../src/components/DirectionPanel';
it('首页能回到待选开篇，方向页直接看取舍，详细风险按需打开，选后只展示采用的方向', async () => {
  const book = project();
  book.planningAudit = { items: [], attention: [] } as never;
  const route = {
    id: 'a',
    title: '登船',
    pitch: '他把船票让给别人。',
    tradeoffs: ['要多等一天。', '可能误事。'],
    firstChapterGoal: '决定是否等',
    effect: '承诺',
    risks: ['错过'],
    requiredSetup: [],
    causalChain: ['一', '二'],
  };
  const choice = {
    id: 'one',
    status: 'pending',
    highImpactQuestions: [],
    title: '站前的选择',
    diagnosis: '尚未决定',
    recommendedGoal: '让他多等一天',
    routes: [route, { ...route, id: 'b', title: '上岸' }],
  };
  book.proposals = [choice] as never;
  const onRoutes = vi.fn();
  await act(async () => root.render(createElement(WritingHome, { project: book, onRoutes } as never)));
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('比较 2 种走法'))!.click()
  );
  expect(onRoutes).toHaveBeenCalledOnce();
  const onTalk=vi.fn();
  await act(async () => root.render(createElement(DirectionPanel, { project: book, onTalk } as never)));
  expect(host.querySelectorAll('.directions>section')).toHaveLength(2);
  const explore=[...host.querySelectorAll('.directions button')].find(b=>b.textContent==='拿这条路试想中段') as HTMLButtonElement;
  await act(async()=>explore.click());
  expect(onTalk).toHaveBeenCalledWith({proposalId:'one',routeId:'a',text:expect.stringContaining('他把船票让给别人。')});
  expect(onTalk.mock.calls[0][0].text).not.toContain('上岸');
  expect(choice.status).toBe('pending');
  expect(host.textContent).toContain('要多等一天。可能误事。');
  expect(host.textContent).toContain('让他多等一天');
  expect(host.querySelector('.directions details:not([open])')?.textContent).toContain('错过');
  book.proposals = [{ ...choice, status: 'confirmed', selectedRouteId: 'b' }] as never;
  await act(async () => root.render(createElement(DirectionPanel, { project: book } as never)));
  expect(host.querySelectorAll('.directions>section')).toHaveLength(1);
  expect(host.querySelector('.adopted h4')?.textContent).toBe('上岸');
});

import { ManuscriptFindings } from '../src/components/ManuscriptFindings';
import { ChapterPicker } from '../src/components/ChapterPicker';
import { MoveDialog } from '../src/components/MoveDialog';
it('只读建议提供原句与试改入口，稿件一变立即退为历史', async () => {
  const state = project();
  const onRead = vi.fn();
  const source = { filePath, quote: '用于验证', hash: 'current', start: 10, end: 14 };
  const item = {
    subject: '尾音',
    preserve: '停顿',
    advice: '去掉复述',
    category: 'voice',
    basis: 'reading',
    observation: '解释抢先了',
    sources: [source],
  } as const;
  const run = { ...state.agentTasks[1], role: 'style-coach', findings: [item] };
  const render = () =>
    root.render(
      createElement(ManuscriptFindings, { project: state, buffer: null, record: run, onRead } as never)
    );
  await act(async () => render());
  expect(host.textContent).toContain('停顿');
  await act(async () => host.querySelector<HTMLButtonElement>('.source-jump')!.click());
  expect(onRead).toHaveBeenCalledWith(source);
  await act(async () => host.querySelector<HTMLButtonElement>('.text-action')!.click());
  expect(onRead).toHaveBeenCalledWith(source, item, run);
  state.files[0].hash = 'changed';
  await act(async () => render());
  expect(host.querySelector('.text-action')).toBeNull();
  expect(host.querySelector<HTMLButtonElement>('.source-jump')?.disabled).toBe(true);
});
it('千章列表只展开匹配的一页，显示已勾的章，排除写入目标', async () => {
  const files = Array.from({ length: 1000 }, (_, i) => ({
    ...project().files[0],
    path: 'manuscript/卷一/第' + (i + 1) + '章.md',
  }));
  const onChoose = vi.fn();
  await act(async () =>
    root.render(
      createElement(ChapterPicker, {
        chapters: files,
        reference: true,
        selected: [files.at(-1)!.path],
        blocked: [files[0].path],
        onChoose,
      })
    )
  );
  expect(host.querySelectorAll('input[type=checkbox]')).toHaveLength(33);
  expect(host.querySelector('label')?.title).toBe(files.at(-1)?.path);
  expect(host.querySelector('label[title="' + files[0].path + '"]')).toBeNull();
  const field = host.querySelector<HTMLInputElement>('input[type=search]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '第853章');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.querySelectorAll('input[type=checkbox]')).toHaveLength(1);
  await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  expect(onChoose).toHaveBeenCalledWith([files.at(-1)!.path, files[852].path]);
});
it('读过片段的章节逐一确认，说明这次参考整章，没有一键全选，也不勾到改稿对象',async()=>{
  const files=Array.from({length:2},(_,i)=>({...project().files[0],
    path:'manuscript/第'+(i+1)+'章.md',hash:String(i).repeat(64),bodyCharacters:21}));
  const together=[{round:9,excerptsOnly:true,pages:files.map(({path,hash})=>({path,hash}))}];
  const onChoose=vi.fn();
  await act(async()=>root.render(createElement(ChapterPicker,{
    chapters:files,reference:true,revising:files[1].path,selected:[],together,onChoose,
  })));
  const receipt=host.querySelector('details.talk-reading')!;
  expect(receipt.textContent).toContain('当时只读了选段');
  expect(receipt.textContent).toContain('整章');
  expect(receipt.querySelector('button')).toBeNull();
  expect(receipt.querySelectorAll('input')).toHaveLength(1);
  expect(onChoose).not.toHaveBeenCalled();
  await act(async()=>receipt.querySelector<HTMLInputElement>('input')!.click());
  expect(onChoose).toHaveBeenCalledWith([files[0].path]);
});
it('只读清单按轮核对旧稿。须主动补选，保留在先选择，不复用改稿、目标、缺章或空章',async()=>{
  const files=Array.from({length:8},(_,i)=>({...project().files[0],
    path:'manuscript/第'+(i+1)+'章.md',hash:String(i).repeat(64),bodyCharacters:i===5?0:21}));
  const together=[{round:3,pages:files.slice(0,7).map(({path,hash})=>({path,hash}))}];
  files[2].hash='d'.repeat(64);
  const onChoose=vi.fn(), chosen=[files[7].path,files[0].path];
  function render(reference:boolean,selected=chosen) {
    return act(async()=>root.render(createElement(ChapterPicker,{
      chapters:files.filter((_,i)=>i!==3),reference,selected,blocked:[files[4].path],together,onChoose,
    })));
  }
  await render(false);
  expect(host.textContent).not.toContain('第3轮');
  await render(true);
  const receipt=()=>host.querySelector('details')!;
  expect(receipt()?.textContent).toContain('第3轮');
  expect(receipt().textContent).toContain('已改');
  expect(receipt().textContent).toContain('找不到');
  expect(onChoose).not.toHaveBeenCalled();
  const add=()=>Array.from(receipt().querySelectorAll('button')).find(x=>x.textContent?.includes('补选'))!;
  expect(add().textContent).toContain('2 章');
  const one=()=>receipt().querySelector<HTMLInputElement>('input[aria-label="第3轮参考 第2章"]')!;
  await act(async()=>one().click());
  expect(onChoose).toHaveBeenCalledWith([...chosen,files[1].path]);
  await act(async()=>add().click());
  const after=[...chosen,files[1].path,files[6].path];
  expect(onChoose).toHaveBeenLastCalledWith(after);
  await render(true,after);
  expect(add()).toBeUndefined();
  await act(async()=>one().click());
  expect(onChoose).toHaveBeenLastCalledWith([...chosen,files[6].path]);
  await act(async()=>host.querySelector<HTMLInputElement>('label[title="'+files[6].path+'"] input')!.click());
  expect(onChoose).toHaveBeenLastCalledWith(after.slice(0,-1));
  files[1].hash='e'.repeat(64);
  await render(true);
  await act(async()=>add().click());
  expect(onChoose).toHaveBeenLastCalledWith([...chosen,files[6].path]);
});
it('改名只填名称和分卷，不需要仓库路径，保留后缀并阻止覆盖同名文件', async () => {
  const state = project();
  state.manifest.kind = 'novel';
  const file = { ...state.files[0], name: '一.md', extension: '.md' };
  state.files.push({ ...file, path: 'manuscript/二.md' });
  const onMove = vi.fn();
  await act(async () =>
    root.render(createElement(MoveDialog, { project: state, file, onClose: vi.fn(), onMove }))
  );
  const [name, volume] = Array.from(document.querySelectorAll<HTMLInputElement>('[role=dialog] input'));
  const enter = async (input: HTMLInputElement, text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  expect(name.value).toBe('一');
  await enter(name, '二');
  expect(document.querySelector<HTMLButtonElement>('[role=dialog] button[type=submit]')!.disabled).toBe(true);
  await enter(volume, '第一卷');
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[role=dialog] button[type=submit]')!.click()
  );
  expect(onMove).toHaveBeenCalledWith('manuscript/第一卷/二.md');
});
it('准备写作时选择停止，仍然保存作者修改，恢复输入且不发送材料', async () => {
  const runAgent = vi.fn(),
    createContextPack = vi.fn(),
    cancelAgent = vi.fn();
  window.workbench = { runAgent, createContextPack, cancelAgent } as unknown as WorkbenchApi;
  let release!: (saved: boolean) => void;
  const onSave = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        release = resolve;
      })
  );
  const props = {
    project: project(),
    settings: DEFAULT_SETTINGS,
    agents: [{ id: 'codex', available: true, name: '测试' }],
    buffer: { path: filePath, content: '作者刚输入的文字', savedContent: '上一版', version: 2 },
    preset: { nonce: 11, role: 'writer', objective: '继续当前章' },
    events: [],
    contextPack: null,
    onSave,
    onRefresh: vi.fn(),
    onContext: vi.fn(),
  };
  await act(async () => root.render(createElement(AssistPanel, props as never)));
  const submit = host.querySelector<HTMLButtonElement>('.run-agent')!;
  await act(async () => submit.click());
  expect(onSave).toHaveBeenCalledTimes(1);
  const stop = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('停止准备'))!;
  await act(async () => stop.click());
  await act(async () => release(true));
  expect(runAgent).not.toHaveBeenCalled();
  expect(createContextPack).not.toHaveBeenCalled();
  expect(cancelAgent).not.toHaveBeenCalled();
  expect(host.textContent).toContain('已停止本轮准备');
  expect(host.querySelector('textarea')?.value).toBe('继续当前章');
  expect(submit.disabled).toBe(false);
});

async function drawPassages(book:ProjectState,onRead:unknown,actions:unknown={},history=false) {
 const props={project:{...book},currentFile:filePath,agents:[],settings:DEFAULT_SETTINGS,actions,adapter:'codex',onReadPassage:onRead};
 await act(async()=>root.render(createElement(ReviewPanel,props as never)));
 if(history)await act(async()=>host.querySelectorAll<HTMLButtonElement>('.review-switch button')[2].click());
}

it('分散改动标明抽查，第二个定位只使用第二条原句，旧稿不可错跳', async () => {
  const book = project();
  const checkedExcerpts = [
    { start: 0, end: 2, quote: '来。', summary: '开场' },
    { start: 6100, end: 6102, quote: '走。', summary: '回扣' },
  ];
  book.agentTasks.push({
    id: 'partial',
    role: 'observer',
    scope: [filePath],
    state: 'completed',
    snapshotHash: 'current',
    observation: 'selection',
    finalMessage: '两处',
    coverage: { partial: true, ranges: checkedExcerpts },
    checkedExcerpts,
    startedAt: '2026-12-15',
  } as never);
  const onRead = vi.fn();
  await drawPassages(book,onRead);
  expect(host.textContent).toContain('另有改动未读');
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.passage-reading button')[1].click());
  expect(onRead).toHaveBeenCalledWith(expect.objectContaining({ readingExcerpt: checkedExcerpts[1] }));
  const changed = { ...book, files: book.files.map((row) => ({ ...row, hash: 'later' })) };
  await drawPassages(changed,onRead,{},true);
  expect(host.textContent).toContain('旧稿');
  expect(host.querySelector('.passage-reading button')).toBeNull();
});
it('单章润色显示准确的模型次数，切到整章重写后重新选择默认检查', async () => {
  const props = {
    project: project(),
    settings: DEFAULT_SETTINGS,
    agents: [],
    buffer: { path: filePath },
    events: [],
    contextPack: null,
    preset: { nonce: 1, role: 'writer', mode: 'polish' },
  };
  await act(async () => root.render(createElement(AssistPanel, props as never)));
  expect(host.querySelector('.review-choice')?.textContent).toContain('写作 1 次，局部检查 1 次');
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="写作方式"]')!.click());
  const option = [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((button) =>
    button.textContent?.includes('重写')
  )!;
  await act(async () => option.click());
  expect(host.querySelector('.review-choice')?.textContent).toContain('写作 1 次，整章精读 2 次');
});

it('从六项判断定位原句，再回来时展开两层折叠并聚焦刚才的引句。旧稿保留引文但不能跳到错误位置', async () => {
  const state = project();
  const report = readingFixture([filePath]);
  state.reviews = [report];
  const onTrace = vi.fn(),
    onResumed = vi.fn();
  const props = {
    project: state,
    agents: [],
    settings: DEFAULT_SETTINGS,
    actions: {},
    adapter: 'codex',
    onTrace,
    onResumed,
  };
  await act(async () => root.render(createElement(ReviewPanel, props as never)));
  const button = host.querySelector<HTMLButtonElement>('.review-assessments [data-evidence] button')!;
  expect(button.textContent).toContain('定位原句');
  await act(async () => button.click());
  const mark = onTrace.mock.calls[0][0];
  expect(mark).toMatchObject({
    reportId: report.id,
    point: 'assessment-continuity-0',
    filePath,
    quote: report.assessments[0].evidence[0].quote,
    hash: 'current',
  });
  await act(async () => root.render(null));
  await act(async () => root.render(createElement(ReviewPanel, { ...props, resumeEvidence: mark } as never)));
  const selected = host.querySelector('.review-assessments [data-evidence] button');
  expect(document.activeElement).toBe(selected);
  expect(host.querySelectorAll('.review-assessments [aria-expanded=true]')).toHaveLength(2);
  expect(selected?.closest('[hidden]')).toBeNull();
  expect(onResumed).toHaveBeenCalledTimes(1);
  await act(async () => root.render(null));
  const history = { ...state, reviews: [{ ...report, stale: true }] };
  await act(async () =>
    root.render(createElement(ReviewPanel, { ...props, project: history, resumeEvidence: mark } as never))
  );
  const old = host.querySelector('.review-assessments [data-evidence]')!;
  expect(old.querySelector('button')).toBeNull();
  expect(document.activeElement).toBe(old);
  expect(old.textContent).toContain(mark.quote);
});

import { SelectionNote } from '../src/components/StoryForm';
it('选段记线索预填原句和出处，可改述后先存疑，记录成功才返回', async () => {
  const decideStory = vi.fn(async () => {}),
    close = vi.fn(),
    onSaved = vi.fn();
  window.workbench = { decideStory } as unknown as WorkbenchApi;
  const passage = { filePath, quote: '水很静。', hash: 'current', start: 56, end: 60 };
  await act(async () =>
    root.render(createElement(SelectionNote, { project: project(), passage, close, onSaved }))
  );
  const form = document.querySelector('.story-form')!;
  expect(form.querySelector('blockquote')?.textContent).toContain('水很静。');
  expect(form.querySelector('textarea')?.value).toBe('水很静。');
  await act(async () => {
    const field = form.querySelector<HTMLInputElement>('input[required]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '渡口');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => form.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  expect(form.textContent).toContain('存为待核对');
  await act(async () => form.querySelector<HTMLButtonElement>('.primary')!.click());
  expect(decideStory).toHaveBeenCalledWith(
    expect.objectContaining({
      workId: 'one',
      action: 'add',
      draft: expect.objectContaining({
        subject: '渡口',
        statement: '水很静。',
        filePath,
        sourceStart: 56,
        sourceHash: 'current',
        uncertain: true,
      }),
    })
  );
  expect(close).toHaveBeenCalledOnce();
  expect(onSaved).toHaveBeenCalledOnce();
});
it('到当前章隐藏依赖后文和未标明出处的条目，来源核对带回这一章', async () => {
  const state = project();
  const late = 'manuscript/第二卷/第二章.md';
  state.files.push({ ...state.files[0], path: late });
  const base = {
    category: 'knowledge',
    statement: '划船',
    status: 'author-confirmed',
    updatedAt: 'a',
    subject: '船夫',
    evidence: [{ filePath, quote: '水', hash: 'current', start: 7 }],
  };
  state.facts = [
    { ...base, id: 'a' },
    {
      ...base,
      id: 'b',
      subject: '结尾才出现的人',
      evidence: [...base.evidence, { filePath: late, quote: '潮水' }],
    },
    { ...base, id: 'c', subject: '无出处线索', evidence: [] },
  ] as never;
  const onAnalyze = vi.fn(),
    onLocate = vi.fn();
  await act(async () =>
    root.render(
      createElement(StoryPanel, {
        project: state,
        onAnalyze,
        onLocate,
        currentChapter: filePath,
        onRefresh: vi.fn(),
      })
    )
  );
  const click = async (name: string) =>
    act(async () =>
      Array.from(host.querySelectorAll('button'))
        .find((el) => el.textContent === name)!
        .click()
    );
  expect(host.textContent).toContain('结尾才出现的人');
  await click('到当前章');
  expect(host.textContent).not.toMatch(/结尾才出现的人|无出处线索/);
  expect(host.textContent).toContain('船夫');
  expect(host.textContent).toContain('后文 1 条');
  expect(host.textContent).toContain('待重核 1 条');
  await click('核对这条线索');
  expect(onAnalyze).toHaveBeenCalledWith(state.facts[0], filePath);
  await act(async () => host.querySelector<HTMLButtonElement>('.source-jump')!.click());
  expect(onLocate).toHaveBeenCalledWith(
    filePath,
    '水',
    'current',
    7,
    expect.objectContaining({ through: filePath })
  );
  await click('看全书');
  expect(host.textContent).toContain('无出处线索');
});
it('核对线索的引用只进只读目录，切换任务不会沿用上次指定的参考', async () => {
  const state = project();
  const late = 'manuscript/第二卷/第二章.md';
  state.files.push({ ...state.files[0], path: late });
  const props = {
    project: state,
    settings: DEFAULT_SETTINGS,
    agents: [],
    buffer: { path: filePath },
    events: [],
    contextPack: null,
    preset: { nonce: 34, role: 'canon-keeper', readPaths: [late, filePath], objective: '看看这件事' },
  };
  await act(async () => root.render(createElement(AssistPanel, props as never)));
  expect(host.querySelector('.reference-picker')?.textContent).toContain('只读参考 · 第二卷 · 第二章');
  expect(host.querySelector('.scope-note')?.textContent).toContain('不改动文件');
  await act(async () =>
    root.render(
      createElement(AssistPanel, {
        ...props,
        preset: { nonce: 35, role: 'editor', objective: '读一遍' },
      } as never)
    )
  );
  expect(host.querySelector('.reference-picker')?.textContent).not.toContain('第二章');
});

import { InterruptedChanges } from '../src/components/InterruptedChanges';
it('中断时首页、审改、任务一致。核对期间稿件变化，确认按钮必须先停用', async () => {
  const state = project();
  const run = state.agentTasks[1];
  run.state = 'awaiting-author';
  run.changedFiles = [filePath];
  run.startHashes = { [filePath]: 'before' };
  run.deliveryHashes = { [filePath]: 'current' };
  run.error = '交付时中断';
  const acknowledgeChange = vi.fn(async () => {});
  window.workbench = { acknowledgeChange } as unknown as WorkbenchApi;
  const props = { project: state, onOpen: vi.fn(), onCompare: vi.fn(), onRefresh: vi.fn(), onReview: vi.fn() };
  for (const component of [WritingHome, TasksPanel]) {
    await act(async () => root.render(createElement(component as typeof WritingHome, props as never)));
    expect(host.textContent).toContain('核对改动');
    expect(host.textContent).not.toMatch(/检查后重试/);
  }
  await act(async () => root.render(createElement(InterruptedChanges, props)));
  const button = (name: string) =>
    Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(name))!;
  await act(async () => button('比较两稿').click());
  expect(props.onCompare).toHaveBeenCalledWith(run);
  const next = { ...state, files: state.files.map((row) => ({ ...row, hash: 'later' })) };
  await act(async () => root.render(createElement(InterruptedChanges, { ...props, project: next })));
  expect(button('保留现稿').disabled).toBe(true);
  await act(async () => button('按最新版本核对').click());
  await act(async () => button('保留现稿').click());
  expect(acknowledgeChange).toHaveBeenCalledWith(
    expect.objectContaining({ runId: run.id, hashes: { [filePath]: 'later' } })
  );
  expect(host.textContent).toContain('本轮已结束');
});

it('故事记录返回时保留筛选、范围、展开页数，焦点回到确切的第二处依据。失效时保留检索入口', async () => {
  const state = project();
  const base = {
    category: 'knowledge',
    statement: '船票',
    status: 'author-confirmed',
    updatedAt: 'a',
    subject: '船夫',
    evidence: [
      { filePath, quote: '水', hash: 'current', start: 7 },
      { filePath, quote: '静', hash: 'current', start: 22 },
    ],
  };
  state.facts = Array.from({ length: 36 }, (_, i) => ({ ...base, id: 'fact' + i })) as never;
  const mark = {
    section: 'knowledge' as const,
    source: 'current' as const,
    query: '船夫',
    limit: 64,
    noteLimit: 16,
    point: 'fact/fact35/1',
    through: filePath,
  };
  const onResumed = vi.fn();
  const props = { project: state, onRefresh: vi.fn(), onLocate: vi.fn(), resume: mark, onResumed };
  await act(async () => root.render(createElement(StoryPanel, props)));
  expect(onResumed).toHaveBeenCalledOnce();
  expect(host.querySelector<HTMLInputElement>('.story-search input')?.value).toBe('船夫');
  expect(host.querySelector('.fact-filter button[aria-pressed=true]')?.textContent).toContain('知情范围');
  expect(host.textContent).toContain('仅显示截至本章');
  expect(document.activeElement?.getAttribute('data-story-link')).toBe(mark.point);
  const changed = { ...state, facts: state.facts.slice(0, -1) };
  await act(async () => root.render(createElement(StoryPanel, { ...props, key: 'fresh', project: changed })));
  expect(host.textContent).toContain('原记录已变化');
  expect(document.activeElement).toBe(host.querySelector('.story-search input'));
});

it('已预览的本轮按原选择发起，成功后清掉对应预览。意图改变不能自动丢掉手工排除', async () => {
  const runAgent = vi.fn(async (_input: unknown) => ({ id: 'current' }));
  const createContextPack = vi.fn(),
    onSent = vi.fn();
  window.workbench = { runAgent, createContextPack } as unknown as WorkbenchApi;
  const pack = {
    id: 'm1',
    previewed: true,
    projectId: 'a',
    workId: 'one',
    filePath,
    task: '续写',
    role: 'writer',
    mode: 'continue',
    writePaths: [filePath],
    characters: 20,
    items: [{ kind: 'canon', included: false, manual: true }],
  };
  const props = {
    project: project(),
    settings: DEFAULT_SETTINGS,
    agents: [{ id: 'codex', available: true, name: '测试' }],
    buffer: { path: filePath, content: '样本', savedContent: '样本', version: 2 },
    events: [],
    contextPack: pack,
    preset: { nonce: 77, role: 'writer', objective: '续写' },
    onSave: vi.fn(async () => true),
    onRefresh: vi.fn(),
    onSent,
  };
  await act(async () => root.render(createElement(AssistPanel, props as never)));
  const submit = host.querySelector<HTMLButtonElement>('.run-agent')!;
  expect(host.textContent).toContain('按预览发送');
  await act(async () => submit.click());
  expect(createContextPack).not.toHaveBeenCalled();
  expect(runAgent.mock.calls[0][0]).toMatchObject({ contextPack: pack });
  expect(onSent).toHaveBeenCalledWith('m1');
  const next = { ...props, preset: { ...props.preset, nonce: 78, objective: '换个视角' } };
  await act(async () => root.render(createElement(AssistPanel, next as never)));
  await act(async () => submit.click());
  expect(runAgent).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('沿用勾选');
  expect(submit.disabled).toBe(true);
  expect(host.querySelector('.agent-run-actions .primary')).toBe(host.querySelector('.prepare-context'));
});

it('公开检索重试仅填入问题，每一轮都单独开启，发送后清除联网许可', async () => {
  const runAgent = vi.fn(async (_input: unknown) => ({ id: 'lookup' }));
  const createContextPack = vi.fn(),
    onSave = vi.fn();
  window.workbench = { runAgent, createContextPack } as unknown as WorkbenchApi;
  const props = {
    project: project(),
    settings: DEFAULT_SETTINGS,
    agents: [{ id: 'codex', available: true, name: '测试' }],
    buffer: { path: 'research/本地材料.md', content: '私人夹具', version: 1 },
    events: [],
    contextPack: null,
    preset: {
      nonce: 8,
      role: 'researcher',
      objective: '',
      publicLookup: { id: 'first', question: '公开问题内容' },
    },
    onSave,
    onRefresh: vi.fn(),
  };
  await act(async () => root.render(createElement(AssistPanel, props as never)));
  const toggle = () =>
    [...host.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('本轮联网'))!
      .querySelector('input')!;
  const submit = host.querySelector<HTMLButtonElement>('.run-agent')!;
  expect(host.querySelector('textarea')?.value).toBe('公开问题内容');
  expect(host.textContent).not.toContain('允许补充当前资料');
  expect(toggle().checked).toBe(false);
  expect(submit.disabled).toBe(true);
  await act(async () => toggle().click());
  expect(submit.disabled).toBe(false);
  await act(async () => submit.click());
  expect(runAgent.mock.calls[0][0]).toMatchObject({
    scope: [],
    writePaths: [],
    readPaths: [],
    allowNetwork: true,
    objective: '公开问题内容',
    publicRetryId: 'first',
  });
  expect(JSON.stringify(runAgent.mock.calls[0][0])).not.toMatch(/本地材料|私人夹具/);
  expect(createContextPack).not.toHaveBeenCalled();
  expect(onSave).not.toHaveBeenCalled();
  expect(toggle().checked).toBe(false);
  expect(host.querySelector('textarea')?.value).toBe('');
});
it('上轮勾选须经重试预览，提交后表单释放多章选择，下次只指向当前章', async () => {
  const runAgent = vi.fn(async (_input: unknown) => ({ id: 'retry' }));
  const next = 'manuscript/二.md';
  const pack = {
    id: 'checked',
    projectId: 'a',
    workId: 'one',
    filePath,
    task: '续写',
    role: 'writer',
    mode: 'continue',
    writePaths: [filePath, next],
    characters: 20,
    items: [],
  };
  // Like the desktop backend, return the exact task identity on a preview.
  const createContextPack = vi.fn(async (input: { intent?: unknown }) =>
      input.intent ? { ...pack, plan: {intent:input.intent} } : pack),
    onContext = vi.fn();
  window.workbench = { runAgent, createContextPack } as unknown as WorkbenchApi;
  const state = project();
  state.files.push({ ...state.files[0], path: next });
  const props = {
    project: state,
    settings: DEFAULT_SETTINGS,
    agents: [{ id: 'codex', available: true, name: '测试' }],
    buffer: { path: filePath, content: '样本', savedContent: '样本', version: 1 },
    events: [],
    contextPack: null,
    preset: {
      nonce: 9,
      role: 'writer',
      objective: '续写',
      writePaths: [filePath, next],
      parentRunId: 'b',
      checkAfter: 'manual',
      retrySelection: { choices: [], notes: ['一条补充'], changed: false },
    },
    onSave: vi.fn(async () => true),
    onContext,
    onShowContext: vi.fn(),
    onRefresh: vi.fn(),
  };
  await act(async () => root.render(createElement(AssistPanel, props as never)));
  const submit = host.querySelector<HTMLButtonElement>('.run-agent')!;
  await act(async () => submit.click());
  expect(runAgent).not.toHaveBeenCalled();
  expect(submit.disabled).toBe(true);
  expect(host.querySelector('.agent-run-actions .primary')).toBe(host.querySelector('.prepare-context'));
  await act(async () => host.querySelector<HTMLButtonElement>('.prepare-context')!.click());
  expect(createContextPack.mock.calls[0][0]).toMatchObject({
    intent: { parentRunId: 'b', checkAfter: 'manual' },
    preferences: { items: [{ kind: 'author-note', content: '一条补充', manual: true }] },
  });
  await act(async () =>
    root.render(createElement(AssistPanel, { ...props, contextPack: onContext.mock.calls[0][0] } as never))
  );
  await act(async () => submit.click());
  expect(createContextPack).toHaveBeenCalledTimes(1);
  expect(runAgent.mock.calls[0][0]).toMatchObject({
    parentRunId: 'b',
    checkAfter: 'manual',
    writePaths: [filePath, next],
    contextPack: { previewed: true },
  });
  expect(host.querySelector('.writer-chapter-scope')?.textContent).not.toContain('二');
  expect(host.querySelector('textarea')?.value).toBe('');
});

it('复查归档后仍能看到作者取舍及当时的原句，只有一条作者发言时也不裁掉', async () => {
  const comment = {
    id: 'a',
    version: 'historical',
    status: 'resolved',
    summary: '雨势变了',
    anchor: { filePath, quote: '雨停。' },
    messages: [
      { id: 'a1', source: 'author', body: '接受建议：保留听觉', decisionQuote: '雨声落在伞尖。' },
      { id: 'a2', source: 'author', intent: 'workflow', body: '已交给助手修订' },
      { id: 'a3', source: 'observer', body: '已解决 · 场景一致' },
    ],
  };
  await act(async () =>
    root.render(createElement(CommentList, { comments: [comment], historyOnly: true, running: false } as never))
  );
  expect(host.textContent).toContain('已解决 · 场景一致');
  expect(host.querySelector('.comment-thread')?.textContent).toContain('接受建议：保留听觉');
  expect(host.querySelector('.comment-thread')?.textContent).toContain('雨声落在伞尖。');
  const active = { ...comment, status: 'accepted', version: 'current', messages: comment.messages.slice(0, 1) };
  await act(async () =>
    root.render(createElement(CommentList, { comments: [active], running: false } as never))
  );
  expect(host.querySelector('.comment-thread')?.textContent).toContain('接受建议：保留听觉');
});

it('审改按章提示引用的设定与约定更新，查看时不发起重读，不把内部文件名给作者', async () => {
  const state = project();
  state.files[0].size = 100;
  state.reviews = [
    {
      ...readingFixture([filePath]),
      id: 'material',
      taskId: 'o',
      changedMaterials: ['.novel/manifest.json', 'canon/人物状态.md', 'planning/行程.md'],
    },
  ];
  const onRun = vi.fn();
  const props = {
    project: state,
    agents: [],
    settings: DEFAULT_SETTINGS,
    actions: {},
    adapter: 'codex',
    onRun,
  };
  await act(async () => root.render(createElement(ReviewPanel, props as never)));
  const updates = host.querySelector<HTMLButtonElement>('header .review-updates > button')!;
  expect(updates.getAttribute('aria-expanded')).toBe('false');
  await act(async () => updates.click());
  expect(updates.getAttribute('aria-expanded')).toBe('true');
  const select = host.querySelector<HTMLButtonElement>('header .review-updates > div button')!;
  expect(select.closest('[hidden]')).toBeNull();
  expect(select.textContent).toContain('一');
  await act(async () => select.click());
  const report = host.querySelector('#report-material')!;
  const details = report.querySelector<HTMLButtonElement>('.review-updates > button')!;
  await act(async () => details.click());
  expect(details.getAttribute('aria-expanded')).toBe('true');
  expect(report.textContent).toContain('人物状态');
  expect(report.textContent).toContain('作者已确认的偏好');
  expect(report.textContent).not.toContain('manifest');
  expect(report.textContent).toContain('按新资料复查');
  expect(onRun).not.toHaveBeenCalled();
});

it('调整当时的目标会提示作者自行判断，仍保留原来的阅读证据，不自动重读',async()=>{
 const state=project();state.files[0].size=100;
 state.reviews=[{...readingFixture([filePath]),id:'material-goal',taskId:'o',changedMaterials:['story://directions']}];
 const onRun=vi.fn();
 const props={project:state,agents:[],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',onRun};
 await act(async()=>root.render(createElement(ReviewPanel,props as never)));
 const report=host.querySelector('#report-material-goal')!;
 expect(report.textContent).toContain('本次引用的创作目标');
 expect(report.textContent).toContain('按现在的方向');
 expect(report.textContent).not.toContain('story://');
 expect(host.querySelector('.reading-result')?.textContent).toContain('目标已调整');
 expect(onRun).not.toHaveBeenCalled();
});

import { StyleRules } from '../src/components/StyleRules';
it('检索本书风格从全部依据筛选并展开精确例句，长清单只渲染可见项，采用始终对应原条目', async () => {
  const rules = Array.from({ length: 1000 }, (_, i) => ({
    id: 'r' + i,
    updatedAt: 'v' + i,
    createdAt: 't' + i,
    text: '规则' + i,
    status: i % 2 === 0 ? ('confirmed' as const) : ('candidate' as const),
    category: 'voice' as const,
    evidence: ['例子 ' + i],
  }));
  const props = { busy: false, onEdit: vi.fn(), onDelete: vi.fn(), onDecide: vi.fn() };
  await act(async () => root.render(createElement(StyleRules, { ...props, rules: rules.slice(0, 3) })));
  expect(host.querySelector('.rule-filter')).toBeNull();
  await act(async () => root.render(createElement(StyleRules, { ...props, rules })));
  expect(host.querySelectorAll('article')).toHaveLength(18);
  const field = host.querySelector<HTMLInputElement>('input[type=search]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '例子 ９９９');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.querySelectorAll('article')).toHaveLength(1);
  expect(host.querySelector('.style-rule .disclosure-trigger')?.getAttribute('aria-expanded')).toBe('true');
  expect(host.textContent).toContain('规则999');
  await act(async () => host.querySelector<HTMLButtonElement>('article footer button')!.click());
  expect(props.onDecide).toHaveBeenCalledWith(rules[999], 'confirmed');
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.rule-filter button')[2].click());
  expect(host.textContent).toContain('没有符合条件');
  await act(async () => host.querySelector<HTMLButtonElement>('.style-explainer button')!.click());
  expect(host.querySelectorAll('article')).toHaveLength(18);
});

it('解释就在相应意见下首次展开，反复开合不再次请求模型，复查仍是独立操作', async () => {
  const onFeedback = vi.fn();
  const comment = {
    id: 'q',
    status: 'open',
    version: 'current',
    anchor: { filePath, quote: '先留下这个。' },
    summary: '指代不清',
    explanation: { id: 'e', body: '另一种理解是手边的纸条。', quote: '这个' },
    messages: [],
  };
  await act(async () =>
    root.render(createElement(CommentList, { comments: [comment], running: false, onFeedback } as never))
  );
  const detail = host.querySelector<HTMLElement>('.explanation')!;
  const toggle = detail.querySelector<HTMLButtonElement>('.disclosure-trigger')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(detail.textContent).toContain('另一种理解');
  expect(host.textContent).not.toContain('请解释');
  expect(host.textContent).toContain('改后复查');
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(onFeedback).not.toHaveBeenCalled();
});

it('首页点击下一步能打开任务页，已改目标不会再出现上一轮重试', async () => {
  const book = project();
  book.agentTasks.length = 1;
  const task = {
    ...book.tasks[0],
    title: '核实故事时间',
    assignee: 'author' as const,
    kind: 'canon' as const,
    latestRunId: undefined,
  };
  book.tasks = [task];
  book.continueCard.next = [task];
  const onTasks = vi.fn(),
    onPrepare = vi.fn(),
    onRetry = vi.fn();
  const props = { project: book, onTasks, onPrepare, onRetry, settings: DEFAULT_SETTINGS };
  await act(async () => root.render(createElement(WritingHome, props as never)));
  const next = () =>
    Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('核实故事时间'))!;
  await act(async () => next().click());
  expect(onTasks).toHaveBeenCalledOnce();
  const edited = {
    ...task,
    kind: 'writing' as const,
    assignee: 'writer' as const,
    latestRunId: 'a',
    revisedAfterRunId: 'a',
  };
  const changed = { ...book, tasks: [edited], continueCard: { ...book.continueCard, next: [edited] } };
  for (const component of [WritingHome, TasksPanel]) {
    await act(async () =>
      root.render(createElement(component as typeof WritingHome, { ...props, project: changed } as never))
    );
    expect(host.textContent).not.toContain('检查后重试');
    expect(host.textContent).not.toContain('上次写作未完成');
    const button =
      component === WritingHome
        ? next()
        : Array.from(host.querySelectorAll('button')).find((row) => row.textContent?.includes('准备执行'))!;
    await act(async () => button.click());
    expect(onPrepare).toHaveBeenCalledWith(edited);
  }
  expect(onPrepare).toHaveBeenCalledTimes(2);
  expect(onRetry).not.toHaveBeenCalled();
});

it('助手发现旧表单与任务不一致时暂停组装与发起，可以另起一项', async () => {
  const state = project();
  const runAgent = vi.fn(),
    createContextPack = vi.fn(),
    onSave = vi.fn();
  window.workbench = { runAgent, createContextPack } as unknown as WorkbenchApi;
  const props = {
    project: state,
    settings: DEFAULT_SETTINGS,
    agents: [{ id: 'codex', available: true, name: '测试' }],
    buffer: { path: filePath, content: '样本', savedContent: '样本', version: 1 },
    events: [],
    contextPack: null,
    preset: {
      nonce: 19,
      role: 'writer',
      objective: '上次的要求',
      writePaths: [filePath],
      creativeTaskId: 'i',
      taskVersion: state.tasks[0].updatedAt,
    },
    onSave,
    onContext: vi.fn(),
  };
  await act(async () => root.render(createElement(AssistPanel, props as never)));
  const start = host.querySelector<HTMLButtonElement>('.run-agent')!;
  expect(start.disabled).toBe(false);
  const updated = { ...state, tasks: [{ ...state.tasks[0], updatedAt: '2026-12-10', title: '改换人物' }] };
  await act(async () => root.render(createElement(AssistPanel, { ...props, project: updated } as never)));
  expect(start.disabled).toBe(true);
  expect(host.textContent).toContain('这项任务已变化');
  expect(host.querySelector<HTMLButtonElement>('.prepare-context')?.disabled).toBe(true);
  await act(async () =>
    host
      .querySelector('textarea')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Enter', key: 'Enter', ctrlKey: true, bubbles: true })
      )
  );
  expect(runAgent).not.toHaveBeenCalled();
  expect(onSave).not.toHaveBeenCalled();
  expect(createContextPack).not.toHaveBeenCalled();
  await act(async () =>
    Array.from(host.querySelectorAll('button'))
      .find((row) => row.textContent === '另起一项任务')!
      .click()
  );
  expect(start.disabled).toBe(false);
  expect(host.querySelector('textarea')?.value).toBe('');
});

it.each([
  ['kept', '建议保留原文'],
  ['needs-input', '等你补充要求'],
] as const)('助手没有改稿时，首页、任务和助手都解释 %s，不冒充交付或模型故障', async (state, label) => {
  const book = project(),
    run = book.agentTasks[1];
  book.agentTasks = [run];
  run.state = state;
  run.changedFiles = [];
  run.finalMessage = '这句重复是为了表现犹疑吗？';
  const onRetry = vi.fn(),
    onContinue = vi.fn(),
    onRefresh = vi.fn(),
    updateTask = vi.fn(async () => ({}));
  window.workbench = { updateTask } as unknown as WorkbenchApi;
  const props = {
    project: book,
    onRetry,
    onContinue,
    onRefresh,
    settings: DEFAULT_SETTINGS,
    agents: [],
    buffer: null,
    events: [],
    contextPack: null,
    preset: null,
  };
  const button = (match: string) =>
    Array.from(host.querySelectorAll('button')).find((row) => row.textContent?.trim() === match)!;
  for (const component of [WritingHome, TasksPanel, AssistPanel]) {
    await act(async () => root.render(createElement(component as typeof WritingHome, props as never)));
    expect(host.textContent).toContain(label);
    expect(host.textContent).toContain(run.finalMessage);
    expect(host.textContent).not.toMatch(/检查模型设置|已交付|对比本轮|检查后重试/);
    await act(async () => button('补充要求').click());
    if (component !== WritingHome) {
      await act(async () => button('结束本次委托').click());
      expect(updateTask).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'cancelled', id: 'i', expectedUpdatedAt: book.tasks[0].updatedAt }),
        expect.objectContaining({ projectRoot: 'test', workId: 'one' })
      );
    }
  }
  expect(onRetry).toHaveBeenCalledTimes(2);
  expect(onContinue).toHaveBeenCalledWith(run, true);
  expect(updateTask).toHaveBeenCalledTimes(2);
});

it('复盘把本章读法、原句和作者确认的事分开，点原句在交稿预览中定位，便签可单独修改',async()=>{
  const book=project(),other='manuscript/二.md';
  book.manifest.works[0].manuscriptRoot='manuscript';
  book.manifest.works[0].nextNote='等他开门。';
  book.files.push({...book.files[0],path:other});
  book.reviews=[readingFixture([other])];
  const quote='她打开门，收了伞。';
  book.facts=[{id:'fact',category:'foreshadowing',statement:'伞柄刻了名字',subject:'雨伞',status:'author-confirmed',thread:'open',updatedAt:'1',evidence:[{filePath:other,quote,hash:'current'}]}];
  const preview={token:'recap',chapters:[filePath,other].map((name,i)=>({path:name,hash:'current',text:i?'天亮了。\n'+quote:'屋里很安静。',characters:4,title:'第'+i+'章',warnings:[]}))};
  const api={previewSubmission:async()=>preview,exportSubmission:vi.fn(),updateWritingPlan:vi.fn(async()=>book)};
  window.workbench=api as unknown as WorkbenchApi;
  const props={project:book,onOpen:vi.fn(),onClose:vi.fn(),onReview:vi.fn(),onStory:vi.fn(),refresh:vi.fn(async()=>{})};
  await act(async()=>root.render(createElement(SubmissionDialog,props)));
  const recap=modal().querySelector<HTMLDetailsElement>('.stage-recap')!;
  expect(recap).toBeTruthy();
  await act(async()=>{recap.open=true;recap.dispatchEvent(new Event('toggle'))});
  for (const text of ['初读','进门','开门收伞','从屋外到屋里','作者确认','雨伞','待回收','伞柄刻了名字','等他开门。'])expect(recap.textContent).toContain(text);
  const find=(word:string)=>[...recap.querySelectorAll('button')].find(row=>row.textContent?.includes(word))!;
  await act(async()=>find(quote).click());
  const area=modal().querySelector('textarea')!;
  expect(area.value.slice(area.selectionStart,area.selectionEnd)).toBe(quote);
  expect(document.activeElement).toBe(area);
  expect(props.onOpen).not.toHaveBeenCalled();
  await act(async()=>find('停笔便签').click());
  const note=document.querySelector<HTMLTextAreaElement>('.book-form textarea')!;
  expect(note.value).toBe('等他开门。');
  await act(async()=>note.closest('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(api.updateWritingPlan).toHaveBeenCalledWith(expect.objectContaining({workId:'one',nextNote:'等他开门。'}));
  expect(api.exportSubmission).not.toHaveBeenCalled();
  expect(props.refresh).toHaveBeenCalledOnce();
});

import {PriorText} from '../src/components/PriorText';
it('展开一章里别的引句，再对读时只带所选位置，不夹带默认引句',async()=>{
 const text='今天来取的信呢？',quote='信',start=text.indexOf(quote);
 const first={path:'manuscript/001.md',quote,start:2,end:3,hash:'saved',before:'等回',after:'等到天黑。'};
 const last={...first,start:621,end:622,before:'还有',after:'吗？'};
 const api={previousMentions:vi.fn().mockResolvedValue({hits:[last],more:false,skipped:0,
    others:[{path:first.path,hits:[first],more:false}]})};
 window.workbench=api as unknown as WorkbenchApi;
 const passage={filePath,start,end:start+1,hash:'draft',quote};
 const props={project:project(),text,passage,close:vi.fn(),onGo:vi.fn(),compare:vi.fn()};
 await act(async()=>root.render(createElement(PriorText,props)));
 const list=modal().querySelector<HTMLDetailsElement>('details.prior-others')!;
 expect(list.open).toBe(false);
 expect(list.querySelector('summary')!.textContent).toContain('同章还有 1 处');
 await act(async()=>list.querySelector('summary')!.click());
 expect(list.open).toBe(true);
 expect(list.textContent).toContain('等到天黑');
 await act(async()=>list.querySelector<HTMLButtonElement>('.prior-pick')!.click());
 expect(api.previousMentions).toHaveBeenCalledOnce();
 expect(props.compare).not.toHaveBeenCalled();
 await act(async()=>Array.from(modal().querySelectorAll('button')).find(b=>b.textContent==='和眼前这句对读')!.click());
 expect(props.compare).toHaveBeenCalledWith([
   {path:first.path,hash:first.hash,start:2,end:3},{path:filePath,hash:'draft',start,end:start+1}
 ]);
});
it('追查中途改口，再回去选最早的原话，按书里次序对读。交接位置和版本，不携带原文',async()=>{
 const text='把风铃收起来。风铃响了。',quote='风铃',start=text.lastIndexOf(quote);
 const origin={path:'manuscript/001.md',quote,start:8,end:10,hash:'then',before:'听见',after:'了。'};
 const midway={path:'manuscript/002.md',quote:'后来',start:2,end:4,hash:'later',before:'我',after:'回家。'};
 const api={previousMentions:vi.fn().mockResolvedValueOnce({hits:[origin],more:false,skipped:0})
  .mockResolvedValue({hits:[midway],more:false,skipped:0})};
 window.workbench=api as unknown as WorkbenchApi;
 const passage={filePath,start,end:start+quote.length,hash:'draft',quote};
 const props={project:project(),text,passage,close:vi.fn(),onGo:vi.fn(),compare:vi.fn()};
 await act(async()=>root.render(createElement(PriorText,props)));
 const click=async(label:string,index=0)=>act(async()=>Array.from(modal().querySelectorAll('button'))
   .filter(b=>b.textContent===label)[index]!.click());
 await click('从这里往后看',1);
 expect(modal().querySelector<HTMLInputElement>('[name=word]')!.value).toBe(quote);
 await click('找这个词');
 expect(api.previousMentions.mock.calls.at(-1)![0].trail.cue).toEqual({kind:'word',word:quote});
 await click('留作对读',1);
 await click('回到前文结果');
 expect(modal().textContent).toContain('已选 1 处前文');
 await click('留作对读',1);
 await click('留作对读');
 expect(modal().textContent).toContain('已选 3 处前文');
 expect(props.compare).not.toHaveBeenCalled();
 await click('和眼前这句对读');
 expect(props.close).toHaveBeenCalledOnce();
 expect(props.onGo).not.toHaveBeenCalled();
 expect(props.compare).toHaveBeenCalledWith([
  {path:origin.path,start:8,end:10,hash:'then'},{path:midway.path,start:2,end:4,hash:'later'},
  {path:filePath,start:1,end:3,hash:'draft'},{path:filePath,start,end:start+quote.length,hash:'draft'},
 ]);
});
it('圈选跨行原话才主动查找，回看变化只交出命中的短句。回到词查时不沿用圈选结果', async()=>{
 const book=project();
 const quote='私语-->她不说话。\r\n“还挂着那只风铃吗？”<!--旁';
 const text='雨里。<!--'+quote+'注-->没说完。';
 const start=text.indexOf(quote);
 const origin={path:'manuscript/序.md',quote:'风铃',start:8,end:10,hash:'then',before:'雨里响了。\n',after:'。'};
 const api={previousMentions:vi.fn().mockResolvedValueOnce({hits:[origin],more:false,skipped:1})
  .mockResolvedValue({hits:[],more:false,skipped:0})};
 window.workbench=api as unknown as WorkbenchApi;
 const props={project:book,text,passage:{filePath,start,end:start+quote.length,hash:'draft',quote},close:vi.fn(),onGo:vi.fn()};
 await act(async()=>root.render(createElement(PriorText,props)));
 const click=async(label:string)=>act(async()=>Array.from(modal().querySelectorAll('button')).find(b=>b.textContent===label)!.click());
 expect(api.previousMentions).not.toHaveBeenCalled();
 await click('用选段找相似说法');
 expect(api.previousMentions.mock.calls[0][0]).toEqual({path:filePath,term:'她不说话。\r\n“还挂着那只风铃吗？”',phrases:true});
 expect(modal().textContent).toContain('有 1 章无法读取');
 expect(modal().textContent).toContain('雨里响了');
 await click('从这里往后看');
 expect(api.previousMentions.mock.calls[1][0]).toMatchObject({path:filePath,term:'风铃',
  trail:{from:{path:origin.path,hash:origin.hash,start:8,end:10,quote:'风铃'}}});
 expect(modal().textContent).not.toContain('私语');
 await click('回到前文结果');
 modal().querySelector<HTMLInputElement>('[name=query]')!.value='年夜';
 await click('只查这个词');
 expect(api.previousMentions.mock.calls.at(-1)?.[0]).toEqual({term:'年夜',path:filePath});
 expect(modal().textContent).not.toContain('雨里响了');
 expect(JSON.stringify(api.previousMentions.mock.calls)).not.toMatch(/私语|没说完/);
});

it('前文章节异步返回时切换作品，旧入口失效', async()=>{
 const text='日落时分，老客说话了。',quote='老客说话了。';
 const start=text.indexOf(quote),book=project();
 let done!:(x:unknown)=>void;
 const api={previousMentions:vi.fn().mockResolvedValueOnce({hits:[],more:false,skipped:0}).mockReturnValueOnce(new Promise(resolve=>{done=resolve;}))};
 window.workbench=api as unknown as WorkbenchApi;
 const props={project:book,text,passage:{filePath,start,end:start+quote.length,hash:'draft',quote},close:vi.fn(),onGo:vi.fn()};
 await act(async()=>root.render(createElement(PriorText,props)));
 await act(async()=>Array.from(modal().querySelectorAll('button')).find(b=>b.textContent==='用选段找相似说法')!.click());
 await act(async()=>root.render(createElement(PriorText,{...props,project:{...book,root:book.root+'/else'}})));
 await act(async()=>done({hits:[{quote:'旧书内容',path:'old',hash:'v1'}],more:false,skipped:0}));
 expect(modal().textContent).toContain('回到稿件重新选中原句');
 expect(modal().textContent).not.toContain('旧书内容');
});

it('前文查询允许换词，起点仍用原选区，旧过滤条件和选段后的原文不进入新结果',async()=>{
 const book=project(),term='那年',text='风筝。天亮了。那年秋天。风筝后来丢了。',start=text.indexOf(term);
 const api={previousMentions:vi.fn().mockResolvedValue({hits:[],more:false,skipped:0})};
 window.workbench=api as unknown as WorkbenchApi;
 const props={project:book,text,passage:{filePath,start,end:start+2,hash:'draft',quote:term},close:vi.fn(),onGo:vi.fn()};
 await act(async()=>root.render(createElement(PriorText,props)));
 const input=(name:string)=>modal().querySelector<HTMLInputElement>('[name='+name+']')!;
 const click=async(label:string)=>act(async()=>Array.from(modal().querySelectorAll('button')).find(b=>b.textContent===label)!.click());
 expect(document.activeElement).toBe(input('query'));
 input('query').value='！！！';
 await click('只查这个词');
 expect(api.previousMentions).toHaveBeenCalledTimes(1);
 input('alias').value='旧年';
 await click('重新查前文');
 input('query').value='「风筝」';
 await click('只查这个词');
 expect(api.previousMentions).toHaveBeenLastCalledWith({path:filePath,term:'风筝'},expect.objectContaining({workId:'one'}));
 expect(input('alias').value).toBe('');
 expect(input('query').value).toBe('风筝');
 expect(modal().textContent).not.toContain('后来丢了');
 await click('从这里往后看');
 expect(modal().textContent).toContain('选中的「那年」之前');
 expect(modal().textContent).toContain('天亮');
 expect(props.onGo).not.toHaveBeenCalled();
 expect(api.previousMentions).toHaveBeenCalledTimes(3);
});
it('查两处之间先看天色与过夜，回到原条件再查。未存稿和锚点周围文字不发给主进程',async()=>{
 const book=project(),term='小方',text='天亮后说定。白纸。小方。秘密。',start=text.indexOf(term);
 const old={path:'manuscript/序.md',quote:'老方',start:2,end:4,hash:'old',before:'那日',after:'答应。'};
 const middle={path:'manuscript/上.md',quote:'入夜',start:0,end:2,hash:'then',before:'',after:'灯灭了。'};
 const api={previousMentions:vi.fn().mockResolvedValueOnce({hits:[],more:false,skipped:0})
  .mockResolvedValueOnce({hits:[old],more:false,skipped:0}).mockResolvedValue({hits:[middle],more:false,skipped:1}),
  writeFile:vi.fn(),runAgent:vi.fn()};
 window.workbench=api as unknown as WorkbenchApi;
 const onGo=vi.fn(),close=vi.fn();
 const props={project:book,text,passage:{filePath,start,end:start+2,hash:'draft',quote:term},close,onGo};
 await act(async()=>root.render(createElement(PriorText,props)));
 const input=(name:string)=>modal().querySelector<HTMLInputElement>('[name='+name+']')!;
 const click=async(label:string)=>act(async()=>Array.from(modal().querySelectorAll('button')).find(b=>b.textContent===label)!.click());
 input('alias').value='老方';input('near').value='那日';input('earliest').checked=true;
 await click('重新查前文');
 await click('从这里往后看');
 expect(modal().textContent).toContain('无法读取');
 expect(modal().textContent).not.toContain('秘密');
 expect([...modal().querySelectorAll('mark')].map(m=>m.textContent)).toEqual(['老方','入夜','天亮']);
 expect(api.previousMentions).toHaveBeenLastCalledWith({path:filePath,term,alias:old.quote,trail:{
   from:{path:old.path,hash:'old',quote:'老方',start:2,end:4},cue:{kind:'change'}
 }},expect.objectContaining({workId:'one'}));
 await click('回到前文结果');
 expect(input('alias').value).toBe('老方');expect(input('earliest').checked).toBe(true);
 expect(input('near').value).toBe('那日');
 await click('从这里往后看');
 await click('约定与改口');
 expect(modal().querySelector('button[aria-pressed=true]')!.textContent).toBe('约定与改口');
 expect(modal().querySelectorAll('mark')[2].textContent).toBe('说定');
 input('word').value='白纸';
 await click('找这个词');
 expect(modal().querySelectorAll('mark')[2].textContent).toBe('白纸');
 await act(async()=>modal().querySelectorAll<HTMLButtonElement>('.prior-hit')[1].click());
 expect(onGo).toHaveBeenCalledWith(middle);
 expect(close).toHaveBeenCalledOnce();
 expect(api.writeFile).not.toHaveBeenCalled();
 expect(api.runAgent).not.toHaveBeenCalled();
 expect(JSON.stringify(api.previousMentions.mock.calls)).not.toMatch(/秘密|那日老方|答应|天亮后/);
});

it('换序从头查已生效的条件，不提交未完成的输入或带上旧断点，保留对读',async()=>{
 const term='方海',text='方海。',first={path:'manuscript/序.md',quote:'小方',start:2,end:4,hash:'then',before:'阿兰',after:'。'};
 const last={...first,path:'manuscript/三.md',hash:'late'};
 const api={previousMentions:vi.fn().mockResolvedValue({hits:[last],more:true,skipped:0})};
 window.workbench=api as unknown as WorkbenchApi;
 const props={project:project(),text,passage:{filePath,start:0,end:2,hash:'draft',quote:term},close:vi.fn(),onGo:vi.fn(),compare:vi.fn()};
 await act(async()=>root.render(createElement(PriorText,props)));
 const input=(name:string)=>modal().querySelector<HTMLInputElement>('[name='+name+']')!;
 const click=async(label:string)=>act(async()=>Array.from(modal().querySelectorAll('button')).find(b=>b.textContent===label)!.click());
 input('alias').value='小方';input('near').value='阿兰';
 await click('重新查前文');
 await click('留作对读');
 await click('继续往前查');
 expect(api.previousMentions.mock.calls.at(-1)?.[0]?.resumeAfter).toBe(last.path);
 input('near').value='还没填完';
 api.previousMentions.mockResolvedValueOnce({hits:[first],more:false,skipped:0});
 await click('先看最早一处');
 const q={path:filePath,term,alias:'小方',near:'阿兰',earliest:true};
 expect(api.previousMentions.mock.calls.at(-1)?.[0]).toEqual(q);
 expect(input('near').value).toBe('还没填完');
 expect(input('earliest').checked).toBe(true);
 expect(modal().textContent).toContain('已选 1 处前文');
 await click('先看最近一处');
 expect(api.previousMentions.mock.calls.at(-1)?.[0]).toEqual({...q,earliest:false});
 expect(input('earliest').checked).toBe(false);
 expect(modal().textContent).toContain('从对读中移除');
});

it('跨章查看两头时焦点留在读到的位置，等待期间改去查词，结果回来也不抢回焦点',async()=>{
 const term='风铃',text='风铃。';
 const first={path:'manuscript/序.md',quote:term,start:2,end:4,hash:'old',before:'',after:'。'};
 const middle={hits:Array.from({length:7},(_,i)=>({...first,quote:'次晨',start:8+4*i,end:10+4*i})),more:false,skipped:0};
 let finish!:(v:typeof middle)=>void;
 const wait=new Promise<typeof middle>(resolve=>{finish=resolve;});
 const api={previousMentions:vi.fn().mockResolvedValueOnce({hits:[first],more:false,skipped:0})
    .mockResolvedValueOnce(middle).mockReturnValueOnce(wait).mockResolvedValue(middle)};
 window.workbench=api as unknown as WorkbenchApi;
 const props={project:project(),text,passage:{filePath,start:0,end:2,hash:'draft',quote:term},close:vi.fn(),onGo:vi.fn()};
 await act(async()=>root.render(createElement(PriorText,props)));
 const click=async(label:string)=>act(async()=>{
   const b=Array.from(modal().querySelectorAll('button')).find(b=>b.textContent===label)!;
   b.focus();b.click();
 });
 await click('从这里往后看');
 await click('先看两头');
 const status=modal().querySelector('[role=status]');
 expect(status?.textContent).toContain('正在读');
 expect(document.activeElement).toBe(status);
 const field=modal().querySelector<HTMLInputElement>('[name=word]')!;
 field.focus();
 await act(async()=>finish(middle));
 expect(status?.textContent).toContain('最早三处');
 expect(document.activeElement).toBe(field);
 await click('回到第 1 组');
 expect(document.activeElement).toBe(status);
 expect(status?.textContent).toContain('按原文顺序');
});
it('全在本章时独立翻页，不经后台也不丢同一章的相邻命中。当前稿替换时收起旧引句',async()=>{
 const term='纸船',text='纸船。'+'次晨'.repeat(37)+'。下周三。纸船。下周四。',start=text.lastIndexOf(term);
 const api={previousMentions:vi.fn().mockResolvedValue({hits:[],more:false,skipped:0})};
 window.workbench=api as unknown as WorkbenchApi;
 const props={project:project(),text,passage:{filePath,start,end:start+2,hash:'draft',quote:term},close:vi.fn(),onGo:vi.fn()};
 await act(async()=>root.render(createElement(PriorText,props)));
 const click=async(label:string)=>act(async()=>Array.from(modal().querySelectorAll('button')).find(b=>b.textContent===label)!.click());
 await click('从这里往后看');
 expect(modal().querySelectorAll('mark')).toHaveLength(19);
 await click('再往后看');await click('再往后看');
 expect(modal().querySelectorAll('mark')).toHaveLength(2);
 await click('上一组引句');
 expect(document.activeElement?.textContent).toContain('按原文顺序 · 第 2 组');
 expect(modal().querySelectorAll('mark')).toHaveLength(19);
 await click('先看两头');
 expect(modal().querySelectorAll('mark')).toHaveLength(7);
 expect(modal().textContent).toContain('中间还有原话');
 expect(modal().textContent).not.toMatch(/上一组引句|再往后看/);
 await click('回到第 2 组');
 expect(modal().querySelectorAll('mark')).toHaveLength(19);
 expect(modal().textContent).toContain('按原文顺序 · 第 2 组');
 await click('先看两头');
 await click('星期与日期');
 expect([...modal().querySelectorAll('mark')].map(m=>m.textContent)).toEqual(['纸船','下周三']);
 expect(modal().textContent).toContain('星期与日期 · 按原文顺序 · 第 1 组');
 expect(modal().textContent).not.toContain('下周四');
 await click('更多时间词');
 expect(modal().textContent).toContain('按原文顺序 · 第 1 组');
 expect(modal().textContent).not.toContain('中间还有原话');
 expect(api.previousMentions).toHaveBeenCalledOnce();
 await act(async()=>root.render(createElement(PriorText,{...props,text:text+'一'})));
 expect(modal().textContent).toContain('重新选中');
 expect(modal().textContent).not.toContain('次晨');
});

it('查前文不调模型或保存，当前编辑中的前文直接可读。失败能重试，原句保留版本和精确位置',async()=>{
 const book=project(),term='林计',text='林计在客厅。林计不该提前知道的后文。';
 book.facts=[];
 const start=text.lastIndexOf(term);
 const onGo=vi.fn(),close=vi.fn();
 const first={path:'manuscript/序.md',quote:term,start:12,end:14,hash:'then',before:'这是',after:'的决定。'};
 const api={previousMentions:vi.fn().mockRejectedValueOnce(new Error('稿件有变化')).mockResolvedValueOnce({hits:[first],more:false,skipped:0}),writeFile:vi.fn(),runAgent:vi.fn()};
 window.workbench=api as unknown as WorkbenchApi;
 await act(async()=>root.render(createElement(PriorText,{project:book,text,passage:{filePath,start,end:start+2,hash:'draft',quote:term},close,onGo})));
 expect(modal().textContent).toContain('稿件有变化');
 expect(modal().textContent).toContain('客厅');
 expect(modal().textContent).not.toContain('不该提前知道');
 await act(async()=>modal().querySelector<HTMLButtonElement>('[role=alert] button')!.click());
 expect(modal().querySelectorAll('.prior-hit')).toHaveLength(2);
 expect(api.previousMentions).toHaveBeenLastCalledWith({term,path:filePath},expect.objectContaining({workId:'one'}));
 await act(async()=>modal().querySelectorAll<HTMLButtonElement>('.prior-hit')[1].click());
 expect(close).toHaveBeenCalledOnce();
 expect(onGo).toHaveBeenCalledWith(first);
 expect(api.writeFile).not.toHaveBeenCalled();
 expect(api.runAgent).not.toHaveBeenCalled();
});

it('按别称和附近人物从最早处查，条件在查找时才启用，后续翻页不会带出光标后面的文字',async()=>{
 const term='小方',text='老方和阿兰说过。小方。阿兰没听到的下句。',start=text.indexOf(term);
 const first={path:'manuscript/序.md',quote:'老方',start:12,end:14,hash:'then',before:'阿兰和',after:'。'};
 const more={hits:[first],more:true,skipped:0};
 const api={previousMentions:vi.fn().mockResolvedValueOnce({hits:[],more:false,skipped:0})
    .mockResolvedValueOnce(more).mockResolvedValueOnce({hits:[],more:false,skipped:1}).mockResolvedValueOnce(more)};
 window.workbench=api as unknown as WorkbenchApi;
 await act(async()=>root.render(createElement(PriorText,{project:project(),text,passage:{filePath,start,end:start+2,hash:'draft',quote:term},close:vi.fn(),onGo:vi.fn()})));
 const input=(name:string)=>modal().querySelector<HTMLInputElement>('[name='+name+']')!;
 const click=async(label:string)=>act(async()=>Array.from(modal().querySelectorAll('button')).find(b=>b.textContent===label)!.click());
 input('alias').value='老方';input('near').value='阿兰';input('earliest').checked=true;
 expect(api.previousMentions).toHaveBeenCalledOnce();
 await click('重新查前文');
 const q={path:filePath,term,alias:'老方',near:'阿兰',earliest:true};
 expect(api.previousMentions.mock.calls.at(-1)?.[0]).toEqual(q);
 expect(modal().querySelectorAll('.prior-hit')).toHaveLength(1);
 expect(modal().textContent).not.toContain('说过');
 await click('继续往后查');
 expect(api.previousMentions.mock.calls.at(-1)?.[0]).toEqual({...q,resumeAfter:first.path});
 expect(modal().textContent).toContain('说过');
 expect(modal().textContent).toContain('无法读取');
 expect(modal().textContent).not.toContain('下句');
 await click('上一组');
 expect(api.previousMentions.mock.calls.at(-1)?.[0]).toEqual(q);
});

it('锁定原句期间不能抢跑。保留选择与提交一致，交付后不带到下一轮，重复或已变动提示作者',async()=>{
  const format=await import('../src/lib/format');
  const content='甲，乙。';
  const row={filePath,quote:'甲，',start:0,end:2,hash:'original'};
  const hasher=vi.spyOn(format,'sha256').mockResolvedValue('original');
  let finish!:(v:typeof row)=>void;
  const capture=vi.fn().mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve})).mockResolvedValue(row);
  const pack={id:'new',projectId:'a',workId:'one',role:'writer',mode:'polish',filePath,
    task:'顺一句',characters:4,items:[],writePaths:[filePath],plan:{intent:{adapterId:'codex',checkAfter:'manual',keepPassages:[row]}}};
  const run=vi.fn().mockResolvedValue({id:'ok'});
  const create=vi.fn().mockResolvedValue(pack);
  window.workbench={createContextPack:create,runAgent:run} as unknown as WorkbenchApi;
  const props={project:project(),settings:DEFAULT_SETTINGS,agents:[{id:'codex',name:'测试',available:true}],events:[],
    preset:{role:'writer',mode:'polish',nonce:1,objective:'顺一句',writePaths:[filePath],checkAfter:'manual'},
    buffer:{path:filePath,content,version:1,savedContent:content},contextPack:null,onKeepLine:capture,
    onContext:vi.fn(),onRefresh:vi.fn(),onShowContext:vi.fn(),onSave:vi.fn().mockResolvedValue(true)};
  await act(async()=>root.render(createElement(AssistPanel,props as never)));
  const protect=()=>host.querySelector<HTMLButtonElement>('.keep-lines button')!;
  const submit=()=>host.querySelector<HTMLButtonElement>('.run-agent')!;
  const inspect=()=>host.querySelector<HTMLButtonElement>('.prepare-context')!;
  await act(async()=>{protect().click();submit().click()});
  expect(run).not.toHaveBeenCalled();
  expect(submit().disabled).toBe(true);
  await act(async()=>finish(row));
  expect(host.querySelector('.keep-lines q')?.textContent).toBe(row.quote);
  await act(async()=>protect().click());
  expect(host.textContent).toContain('重叠');
  await act(async()=>inspect().click());
  expect(create.mock.calls[0][0]).toMatchObject({intent:{keepPassages:[row]}});
  await act(async()=>root.render(createElement(AssistPanel,{...props,contextPack:{...pack,previewed:true}} as never)));
  hasher.mockResolvedValueOnce('changed');
  await act(async()=>submit().click());
  expect(run).not.toHaveBeenCalled();
  expect(host.textContent).toContain('稿件版本有变化');
  await act(async()=>submit().click());
  expect(run.mock.calls[0][0]).toMatchObject({keepPassages:[row],contextPack:{previewed:true}});
  expect(host.querySelector('.keep-lines')).toBeNull();
  expect(create).toHaveBeenCalledOnce();
});

it('设定更新后的审改和交稿统计一致，分组复查由作者勾选，切换范围不转移选择',async()=>{
  const state=project();
  state.manifest.works[0].manuscriptRoot='manuscript';
  state.files[0].size=120;state.facts=[];
  state.reviews=[{...readingFixture([filePath]),changedMaterials:['story://facts']}];
  const reviewBatch=vi.fn().mockResolvedValue({});
  window.workbench={reviewBatch,previewSubmission:async()=>({token:'view',chapters:[
    {path:filePath,hash:'current',text:'样本',characters:2,title:'章',warnings:[]}
  ]})} as unknown as WorkbenchApi;
  const props={project:state,agents:[{id:'codex',available:true,name:'测试'}],settings:DEFAULT_SETTINGS,actions:{},
    adapter:'codex',onRun:vi.fn(),onRefresh:vi.fn()};
  await act(async()=>root.render(createElement(ReviewPanel,props as never)));
  expect(host.querySelector('header')?.textContent).toContain('0 / 1');
  const scope=async(label:string)=>{
    await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="审阅范围"]')!.click());
    const option=[...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(item=>item.textContent===label)!;
    await act(async()=>option.click());
  };
  const include=()=>host.querySelector<HTMLInputElement>('.review-changed input')!;
  const begin=()=>host.querySelector<HTMLButtonElement>('.review-compose button.primary')!;
  await scope('全书分组');
  expect(begin().disabled).toBe(true);
  expect(include().checked).toBe(false);
  expect(host.textContent).toContain('最多增加 2 次');
  await act(async()=>include().click());
  expect(begin().disabled).toBe(false);
  await scope('当前卷');
  expect(include().checked).toBe(false);
  expect(reviewBatch).not.toHaveBeenCalled();
  await act(async()=>include().click());
  await act(async()=>begin().click());
  expect(reviewBatch).toHaveBeenCalledWith(expect.objectContaining({includeChanged:true,groups:[[filePath]]}));
  const form={project:state,onClose:vi.fn(),onReview:vi.fn(),onStory:vi.fn(),onOpen:vi.fn()};
  await act(async()=>root.render(createElement(SubmissionDialog,form)));
  expect(modal().querySelector('.submission-summary')?.textContent).toContain('0/1');
  expect(modal().querySelector('.submission-summary')?.textContent).toContain('另有 1 章');
  await act(async()=>root.render(createElement(SubmissionDialog,{...form,project:{...state,
    files:[{...state.files[0],unreadable:true,hash:undefined}]}})));
  expect(modal().querySelector('.submission-summary')?.textContent).toContain('预览已过期');
});

import {LocalReminders} from '../src/components/LocalReminders';
import {proofHints} from '../src/shared/proofreading';
it('重复原句可以来回定位，保留只在本章同一处生效，交稿预览仍可查清准确位置',async()=>{
  const row='检查重复段落的样本，仅用于校对软件。';
  const text='章名\n\n'+row+'\n\n'+row;
  const hints=proofHints(text);
  const locate=vi.fn();
  const button=(label:string)=>[...document.querySelectorAll('button')].find(node=>node.textContent?.includes(label))!;
  const renderHints=async(list:typeof hints)=>act(async()=>root.render(<LocalReminders hints={list} locate={locate}/>));
  await renderHints(hints);
  await act(async()=>button('上一段完全相同').click());
  expect(locate.mock.calls[0][0].start).toBe(text.lastIndexOf(row));
  await act(async()=>button('看前一处').click());
  expect(locate.mock.calls[1][0].start).toBe(text.indexOf(row));
  await act(async()=>button('这处保留').click());
  await renderHints([]);
  await renderHints(hints);
  expect(host.textContent).toContain('收起的 1 处');
  await renderHints(proofHints(text.replaceAll('样本','测试')));
  expect(host.textContent).toContain('这处保留');
  const state=project();
  state.manifest.works[0].manuscriptRoot='manuscript'; state.facts=[];
  window.workbench={previewSubmission:async()=>({token:'p',chapters:[
    {path:filePath,hash:'current',title:'章名',text,characters:40,warnings:[hints[0].reason]}
  ]})} as unknown as WorkbenchApi;
  const form={project:state,onClose:vi.fn(),onReview:vi.fn(),onStory:vi.fn(),onOpen:vi.fn()};
  await act(async()=>root.render(<SubmissionDialog {...form}/>));
  const body=modal().querySelector('textarea')!;
  await act(async()=>button('上一段完全相同').click());
  expect(body.selectionStart).toBe(text.lastIndexOf(row));
  expect(body.value.slice(body.selectionStart,body.selectionEnd)).toBe(row);
  await act(async()=>modal().querySelector<HTMLButtonElement>('.local-reminders button')!.click());
  expect(body.selectionStart).toBe(text.lastIndexOf(row));
  await act(async()=>button('看前一处').click());
  expect(body.selectionStart).toBe(text.indexOf(row));
  expect(body.value.slice(body.selectionStart,body.selectionEnd)).toBe(row);
  expect(button('这处保留')).toBeUndefined();
});

it('接着写用最近实际写过的章，看一眼章尾不改变位置，回看旧章有独立入口',async()=>{
 const book=project();
 const latest='manuscript/第二卷/一.md';
 book.files.push({...book.files[0],path:latest,hash:'edited'});
 book.continueCard.lastWritten=latest;
 book.continueCard.lastViewed=filePath;
 const onOpen=vi.fn();
 const readFile=vi.fn(async()=>({path:latest,hash:'edited',content:'# 章题\n前一处。\n甲。\n乙。\n章尾。'}));
 window.workbench={readFile} as never;
 await act(async()=>root.render(createElement(WritingHome,{project:book,onOpen} as never)));
 expect(host.querySelector('h2')?.textContent).toBe('第二卷 · 一');
 expect(readFile).not.toHaveBeenCalled();
 const buttons=host.querySelectorAll<HTMLButtonElement>('.stopping-place button');
 await act(async()=>buttons[0].click());
 expect(readFile).toHaveBeenCalledWith(latest,expect.objectContaining({projectId:'a',workId:'one'}));
 expect(host.querySelector('.ending-preview p')?.textContent).toBe('甲。\n乙。\n章尾。');
 expect(onOpen).not.toHaveBeenCalled();
 await act(async()=>buttons[1].click());
 expect(onOpen).toHaveBeenCalledWith(filePath);
});


function linkedProject(){
 const state=project();
 const later='manuscript/第三章.md';
 state.files.push({...state.files[0],path:later});
 state.facts=[{id:'lantern',subject:'河灯',statement:'约好替她放一盏',status:'author-confirmed',thread:'open',
   category:'promise',updatedAt:'1',evidence:[{filePath,hash:'current',start:7,end:11,quote:'答应了。'}]}];
 const passage={filePath:later,quote:'灯顺水而下。',start:9,end:15,hash:'current'};
 return {state,passage};
}
it('记线索可选已有承诺，保留两处引文，后台版本变化时不能盲点旧决定',async()=>{
 const {state,passage}=linkedProject();
 const decideStory=vi.fn(async()=>{}), close=vi.fn(),onSaved=vi.fn();
 window.workbench={decideStory} as unknown as WorkbenchApi;
 const show=async(book:ProjectState)=>act(async()=>root.render(createElement(SelectionNote,{project:book,passage,close,onSaved})));
 await show(state);
 const select=async()=>{
  await act(async()=> document.querySelector<HTMLButtonElement>('button[aria-label="记录方式"]')!.click());
  await act(async()=> [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(node=>node.textContent?.includes('兑现 · 河灯'))!.click());
 };
 await select();
 const form=document.querySelector('.story-form')!;
 const confirm=form.querySelector<HTMLButtonElement>('.primary')!;
 expect(confirm.textContent).toBe('确认已兑现');
 expect([...form.querySelectorAll('blockquote p')].map(row=>row.textContent)).toEqual(['答应了。',passage.quote]);
 await show({...state,facts:[{...state.facts[0],updatedAt:'2'}]});
 expect(confirm.disabled).toBe(true);
 await act(async()=>confirm.click());
 expect(decideStory).not.toHaveBeenCalled();
 await select();
 await act(async()=>confirm.click());
 expect(decideStory).toHaveBeenCalledWith(expect.objectContaining({passage,action:'payoff',id:'lantern',updatedAt:'2'}));
 expect(onSaved).toHaveBeenCalledWith(true);
 expect(close).toHaveBeenCalledOnce();
});
it('按章追踪人物变化，回到早章不显示兑现内容，也不能把历史视图写回全书',async()=>{
 const {state,passage}=linkedProject(), initial=state.facts[0];
 state.facts=[{...initial,id:'second',category:'character',statement:'船到芦苇滩',updatedAt:'3',thread:undefined,evidence:[{...passage,quote:'芦苇'}]},
  {...initial,thread:'resolved',evidence:[...initial.evidence,{...passage,purpose:'payoff'}]}];
 const onAnalyze=vi.fn(),onLocate=vi.fn();
 await act(async()=>root.render(createElement(StoryPanel,{project:state,currentChapter:filePath,onAnalyze,onLocate,onRefresh:vi.fn()})));
 const click=async(label:string)=>act(async()=>[...host.querySelectorAll('button')].find(node=>node.textContent===label)!.click());
 const ledger=host.querySelector('.story-ledger')!;
 expect(ledger.firstElementChild?.textContent).toContain('芦苇');
 await act(async()=>host.querySelector<HTMLInputElement>('.story-range input[type=checkbox]')!.click());
 expect(ledger.firstElementChild?.textContent).toContain('约好');
 expect(ledger.querySelectorAll('.story-appearance')).toHaveLength(2);
 expect(ledger.textContent).toContain('兑现处');
 await click('到当前章');
 expect(ledger.textContent).toContain('待回收');
 expect(ledger.textContent).not.toMatch(/芦苇|已兑现|灯顺水|编辑|停用/);
 await click('核对这条线索');
 expect(onAnalyze).toHaveBeenCalledWith(initial,filePath);
 await act(async()=>ledger.querySelector<HTMLButtonElement>('.source-jump')!.click());
 expect(onLocate).toHaveBeenCalledWith(filePath,'答应了。','current',7,expect.objectContaining({through:filePath,chronological:true}));
 await click('看全书再调整');
 expect(ledger.textContent).toContain('已兑现');
});

it('交稿复盘按版本和实际所选位置核对同句，旧回执不能抢走后一次定位',async()=>{
 const state=project(), quote='水面亮了一下。';
 state.manifest.works[0].manuscriptRoot='manuscript';
 const raw='# 第一章\r\n\r\n'+quote+'\r\n'+quote;
 const text='第一章\n\n'+quote+'\n'+quote;
 state.facts=[raw.indexOf(quote),raw.lastIndexOf(quote)].map((start,i)=>({
   id:'f'+i,subject:'河灯',statement:'目击'+i,category:'knowledge',status:'author-confirmed',updatedAt:'1',
   evidence:[{filePath,quote,start,end:start+quote.length,hash:'current'}]
 }));
 const disk={path:filePath,content:raw,hash:'current'};
 let finish!:(value:typeof disk)=>void;
 const readFile=vi.fn().mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;})).mockResolvedValueOnce(disk).mockResolvedValueOnce({...disk,hash:'other'});
 window.workbench={readFile,previewSubmission:async()=>({token:'s',chapters:[{path:filePath,hash:'current',title:'第一章',text,characters:12,warnings:[]}]})} as unknown as WorkbenchApi;
 await act(async()=>root.render(<SubmissionDialog project={state} onClose={vi.fn()} onReview={vi.fn()} onStory={vi.fn()} onOpen={vi.fn()}/>));
 const recap=modal().querySelector<HTMLDetailsElement>('.stage-recap')!;
 await act(async()=>{recap.open=true;recap.dispatchEvent(new Event('toggle'));});
 const jump=async(i:number)=>act(async()=>recap.querySelectorAll<HTMLButtonElement>('.recap-quote')[i].click());
 expect(readFile).not.toHaveBeenCalled();
 await jump(0);await jump(1);
 const field=modal().querySelector('textarea[readonly]') as HTMLTextAreaElement;
 expect(field.selectionStart).toBe(text.lastIndexOf(quote));
 await act(async()=>finish(disk));
 expect(field.selectionStart).toBe(text.lastIndexOf(quote));
 await jump(0);
 expect(modal().textContent).toContain('正文已有变化');
 expect(field.selectionEnd).toBe(0);
});

it('从历史深处一条原句返回只挂载所在页，不应同时创建上百份报告',async()=>{
 const state=project();
 const history=Array.from({length:126},(_,i)=>({
  ...readingFixture([filePath]),id:'archived-'+i,taskId:'t'+i,createdAt:String(i+1000),
  summary:'历史读后意见 '+i,stale:true
 }));
 state.reviews=[readingFixture([filePath]),...history];
 const props={project:state,agents:[],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',resumeEvidence:{reportId:'archived-0',point:'assessment-continuity-0'}};
 await act(async()=>root.render(createElement(ReviewPanel,props as never)));
 const target=host.querySelector('#report-archived-0')!;
 expect(target).toBeTruthy();
 expect(target.contains(document.activeElement)).toBe(true);
 expect(host.querySelectorAll('.review-report').length).toBeLessThanOrEqual(5);
 expect(host.querySelector('#report-archived-125')).toBeNull();
});

it('报告按章名与摘要查找，跨章读到前文再返回，保留原来要审的章节和筛选条件',async()=>{
 const state=project();
 const second='manuscript/第二章.md';
 state.files.push({...state.files[0],path:second});
 const records=Array.from({length:14},(_,i)=>({...readingFixture([filePath,second]),id:'r-'+i,taskId:'r'+i,createdAt:'2026-02-'+String(i+1).padStart(2,'0'),summary:'两章接续 '+(i%2?'保留承诺':'对白')+' '+i}));
 state.reviews=records;
 const onTrace=vi.fn(),onRun=vi.fn();
 const props={project:state,currentFile:second,agents:[],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',onTrace,onRun};
 await act(async()=>root.render(createElement(ReviewPanel,props as never)));
 const button=(text:string)=>[...host.querySelectorAll<HTMLButtonElement>('.review-switch button,.report-pager button')].find(b=>b.textContent===text)!;
 await act(async()=>button('历史报告').click());
 const only=()=>host.querySelector<HTMLInputElement>('.review-switch input')!;
 await act(async()=>only().click());
 const filter=()=>host.querySelector<HTMLInputElement>('.report-pager input')!;
 const change=async(value:string)=>act(async()=>{
   const el=filter();
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,value);
   el.dispatchEvent(new Event('input',{bubbles:true}));
 });
 await change('无关的查找');
 expect(host.querySelectorAll('.review-report')).toHaveLength(0);
 expect(host.textContent).toContain('未找到报告');
 await change('第二章');
 expect(host.querySelectorAll('.review-report')).toHaveLength(5);
 expect(host.querySelector('.report-pager')?.textContent).toContain('13 份');
 await act(async()=>button('最早').click());
 expect(host.querySelector('#report-r-0')).toBeTruthy();
 await act(async()=>button('上一页').click());
 expect(host.querySelector('#report-r-7')).toBeTruthy();
 await act(async()=>button('下一页').click());
 expect(host.querySelector('#report-r-0')).toBeTruthy();
 await change('保留承诺');
 expect(host.querySelector('.report-pager')?.textContent).toContain('6 份');
 await act(async()=>button('下一页').click());
 expect(host.querySelectorAll('.review-report')).toHaveLength(1);
 const link=host.querySelector<HTMLButtonElement>('#report-r-1 .review-assessments [data-evidence] button')!;
 await act(async()=>link.click());
 const mark=onTrace.mock.calls[0][0];
 expect(mark.filePath).toBe(filePath);
 expect(mark.browser).toMatchObject({chapterOnly:true,file:second,query:'保留承诺'});
 await act(async()=>root.render(null));
 await act(async()=>root.render(createElement(ReviewPanel,{...props,currentFile:filePath,resumeEvidence:mark} as never)));
 expect(only().checked).toBe(true);
 expect(only().parentElement?.textContent).toContain('第二章');
 expect(filter().value).toBe('保留承诺');
 expect(host.querySelector('#report-r-1')!.contains(document.activeElement)).toBe(true);
 expect(host.querySelectorAll('.review-report')).toHaveLength(1);
 expect(onRun).not.toHaveBeenCalled();
 await act(async()=>button('清除查找').click());
 expect(host.querySelectorAll('.review-report')).toHaveLength(5);
});

it('作者从联合报告退回只改主章，选择其他章和重写须明确操作。打开失败保留意见',async()=>{
  const state=project(),second='manuscript/第二章.md';
  state.files.push({...state.files[0],path:second});
  const report=readingFixture([filePath,second]);
  report.sources.push({filePath:'manuscript/只读参考.md',referenceOnly:true,hash:'ref'});
  state.reviews=[report];
  const onRewrite=vi.fn().mockRejectedValueOnce(new Error('请先保存这一章')).mockResolvedValue(undefined);
  const props={project:state,currentFile:second,agents:[],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',onRewrite};
  await act(async()=>root.render(createElement(ReviewPanel,props as never)));
  await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent?.includes('退回改稿'))!.click());
  const form=()=>document.querySelector<HTMLFormElement>('form.author-revision')!;
  const text=form().querySelector('textarea')!;
  const boxes=[...form().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  const send=form().querySelector<HTMLButtonElement>('button[type=submit]')!;
  expect(boxes.map(el=>el.checked)).toEqual([false,true,false]);
  expect(form().textContent).not.toContain('只读参考');
  expect(send.disabled).toBe(true);
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(text,'只补动作，不补台词');
    text.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await act(async()=>boxes[1].click());
  expect(send.disabled).toBe(true);
  await act(async()=>boxes[1].click());
  await act(async()=>send.click());
  expect(onRewrite.mock.calls[0][0]).toMatchObject({writePaths:[second],mode:'revise',description:text.value,authorReviewId:report.id});
  expect(form().textContent).toContain('请先保存这一章');
  expect(text.value).toBe('只补动作，不补台词');
  await act(async()=>boxes[0].click());
  await act(async()=>boxes[2].click());
  await act(async()=>send.click());
  expect(onRewrite.mock.calls[1][0]).toMatchObject({writePaths:[filePath,second],mode:'rewrite'});
  expect(form()).toBeNull();
});
it('写作助手只发送选中的退改范围，输入为空和原报告失效时不发起模型请求',async()=>{
  const state=project(),report=readingFixture([filePath]);
  state.reviews=[report];
  const run=vi.fn().mockResolvedValue({id:'ok'}),create=vi.fn().mockResolvedValue({id:'a',projectId:'a',workId:'one',items:[]});
  window.workbench={createContextPack:create,runAgent:run} as unknown as WorkbenchApi;
  const props={project:state,settings:DEFAULT_SETTINGS,agents:[{id:'codex',name:'测试',available:true}],events:[],
    preset:{role:'writer',mode:'revise',nonce:5,objective:'只补动作',writePaths:[filePath],authorReviewId:report.id},
    buffer:{path:filePath,state:'saved',content:'test',version:1,savedContent:'test'},contextPack:null,
    onContext:vi.fn(),onRefresh:vi.fn(),onShowContext:vi.fn(),onSave:vi.fn().mockResolvedValue(true)};
  const draw=async(args:unknown)=>act(async()=>root.render(createElement(AssistPanel,args as never)));
  const submit=()=>host.querySelector<HTMLButtonElement>('.run-agent')!;
  await draw({...props,preset:{...props.preset,objective:'',nonce:4}});
  expect(submit().disabled).toBe(true);
  await draw({...props,project:{...state,reviews:[{...report,stale:true}]}});
  expect(submit().disabled).toBe(true);
  expect(host.textContent).toContain('审阅报告已变动');
  await draw({...props,buffer:{...props.buffer,state:'dirty'}});
  expect(submit().disabled).toBe(true);
  expect(create).not.toHaveBeenCalled();
  await draw(props);
  expect(host.querySelector('.writer-chapter-scope button')).toBeNull();
  expect(submit().disabled).toBe(false);
  await act(async()=>submit().click());
  expect(run).toHaveBeenCalledWith(expect.objectContaining({authorReviewId:report.id,mode:'revise',writePaths:[filePath],objective:'只补动作',completionCriteria:expect.arrayContaining([expect.stringContaining('只改作者指出')])}));
});

it('交付可以回顾退改前的报告，旧稿、执行失败和新交付不自动授权再次退改',async()=>{
 const state=project();
 const source={...readingFixture([filePath]),id:'original',stale:true};
 const failed={...source,id:'failed',stale:false,status:'failed' as const,createdAt:'4'};
 state.reviews=[source,failed];
 state.agentTasks[1]={...state.agentTasks[1],authorReviewId:source.id,deliveryHashes:{[filePath]:'current'}};
 const props={project:state,currentFile:filePath,agents:[],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex'};
 await act(async()=>root.render(createElement(ReviewPanel,props as never)));
 const find=(text:string)=>[...host.querySelectorAll('button')].find(b=>b.textContent===text);
 expect(find('读起来不对，退回改稿')).toBeUndefined();
 await act(async()=>find('查看退改前的报告')!.click());
 expect(document.activeElement?.id).toBe('report-original');
 expect(find('读起来不对，退回改稿')).toBeUndefined();
});

it('保留整段时接受行尾换行，可一次选两句。预览和写入约束必须指向原始行内文字',async()=>{
  const format=await import('../src/lib/format');
  const content='开头。\r\n　　示例𠮷。\n\n回应。\r\n结尾。';
  const row={filePath,quote:content.slice(4,content.indexOf('结尾')),start:4,end:content.indexOf('结尾'),hash:'original'};
  const hasher=vi.spyOn(format,'sha256').mockResolvedValue('original');
  const create=vi.fn().mockResolvedValue({id:'new',items:[]});
  window.workbench={createContextPack:create} as unknown as WorkbenchApi;
  const props={project:project(),settings:DEFAULT_SETTINGS,agents:[{id:'codex',name:'测试',available:true}],events:[],
    preset:{role:'writer',mode:'polish',nonce:1,objective:'顺一句',writePaths:[filePath],checkAfter:'manual'},
    buffer:{path:filePath,content,version:1,savedContent:content},contextPack:null,onKeepLine:async()=>row,
    onContext:vi.fn(),onRefresh:vi.fn(),onShowContext:vi.fn(),onSave:vi.fn().mockResolvedValue(true)};
  await act(async()=>root.render(createElement(AssistPanel,props as never)));
  await act(async()=>host.querySelector<HTMLButtonElement>('.keep-lines button')!.click());
  const quotes=['　　示例𠮷。','回应。'];
  expect([...host.querySelectorAll('.keep-lines q')].map(q=>q.textContent)).toEqual(quotes);
  await act(async()=>host.querySelector<HTMLButtonElement>('.prepare-context')!.click());
  expect(create.mock.calls[0][0].intent.keepPassages).toEqual(quotes.map(quote=>({
    filePath,quote,start:content.indexOf(quote),end:content.indexOf(quote)+quote.length,hash:'original'
  })));
  hasher.mockRestore();
});

it('新章分次默认关闭，按一次操作计费提示，发送后不沿用。已有正文不再按空章处理',async()=>{
  const runAgent=vi.fn().mockResolvedValue({id:'written',state:'running'});
  const createContextPack=vi.fn().mockResolvedValue({id:'fresh',projectId:'a',workId:'one',items:[]});
  window.workbench={runAgent,createContextPack} as unknown as WorkbenchApi;
  const props={project:project(),settings:DEFAULT_SETTINGS,agents:[{id:'codex',available:true,name:'测试'}],
    events:[],contextPack:null,preset:{nonce:77,role:'writer',objective:'续写',checkAfter:'full'},
    onSave:vi.fn(async()=>true),onRefresh:vi.fn(),onContext:vi.fn(),onShowContext:vi.fn()};
  const render=(content:string)=>act(async()=>root.render(createElement(AssistPanel,{...props,
    buffer:{path:filePath,content,savedContent:content,version:2}} as never)));
  const split=()=>[...host.querySelectorAll('label')].find(l=>l.textContent?.includes('分两次交一份初稿'))?.querySelector('input');
  await render('# 第一章\n');
  expect(split()?.checked).toBe(false);
  await act(async()=>split()!.click());
  expect(host.textContent).toContain('写作 2 次');
  await act(async()=>host.querySelector<HTMLButtonElement>('.run-agent')!.click());
  expect(runAgent).toHaveBeenCalledWith(expect.objectContaining({twoPart:true}));
  expect(split()?.checked).toBe(false);
  await render('# 第一章\n\n新内容。');
  expect(split()).toBeUndefined();
});
it('只在当前稿已保存时允许分段接写，换版清空，发出带上的版本，批次不继承',async()=>{
  const runAgent=vi.fn().mockResolvedValue({id:'written',state:'running'});
  const createContextPack=vi.fn().mockResolvedValue({id:'fresh',projectId:'a',workId:'one',items:[]});
  window.workbench={runAgent,createContextPack} as unknown as WorkbenchApi;
  const props={project:project(),settings:DEFAULT_SETTINGS,agents:[{id:'codex',available:true,name:'测试'}],
    events:[],contextPack:null,preset:{nonce:77,role:'writer',objective:'接着写完这一章',checkAfter:'full'},
    onSave:vi.fn(async()=>true),onRefresh:vi.fn(),onContext:vi.fn(),onShowContext:vi.fn()};
  const content='# 第一章\n\n这章已有的文字。';
  const render=(diskHash:string,state='saved',value=content)=>act(async()=>root.render(createElement(AssistPanel,{...props,
    buffer:{path:filePath,content:value,savedContent:content,state,diskHash,version:2}} as never)));
  const split=()=>[...host.querySelectorAll('label')].find(l=>l.textContent?.includes('分两次接完本章'))?.querySelector('input');
  const first='a'.repeat(64),next='b'.repeat(64);
  await render(first,'dirty');
  expect(split()).toBeUndefined();
  await render(first,'saved',content+'新添。');
  expect(split()).toBeUndefined();
  await render(first);
  expect(split()?.checked).toBe(false);
  await act(async()=>split()!.click());
  expect(host.textContent).toContain('写作 2 次');
  expect(host.textContent).toContain('含原稿');
  await render(next);
  expect(split()?.checked).toBe(false);
  await render(first);
  expect(split()?.checked).toBe(false);
  await act(async()=>split()!.click());
  await act(async()=>host.querySelector<HTMLButtonElement>('.run-agent')!.click());
  expect(runAgent).toHaveBeenCalledWith(expect.objectContaining({twoPart:true,twoPartFromHash:first,mode:'continue'}));
  expect(split()?.checked).toBe(false);
});

function trimmedWriterPreview() {
  const book=project();
  const path='manuscript/三.md', other='manuscript/二.md';
  book.files.push({...book.files[0],path:other,hash:'second'}, {...book.files[0],path,hash:'third'});
  const row={kind:'manuscript',source:filePath,hash:'current',manual:true,included:false,truncated:false,content:'我放下了这一段'};
  const plan={version:'1',effort:'medium',intent:{adapterId:'codex',checkAfter:'manual'}};
  const pack={id:'short',inputHash:'trimmed',previewed:true,projectId:'a',workId:'one',filePath:path,task:'续写',role:'writer',
    mode:'continue',writePaths:[path],characters:20,items:[row],plan};
  const runAgent=vi.fn().mockResolvedValue({id:'written',state:'running'});
  const createContextPack=vi.fn().mockResolvedValue({...pack,id:'long',characters:801});
  window.workbench={runAgent,createContextPack} as unknown as WorkbenchApi;
  const props={project:book,settings:DEFAULT_SETTINGS,agents:[{id:'codex',available:true,name:'测试'}],
    buffer:{path,content:'样本',savedContent:'样本',version:2},events:[],contextPack:pack,
    preset:{nonce:77,role:'writer',objective:'续写',checkAfter:'manual'},onSave:vi.fn(async()=>true),
    onRefresh:vi.fn(),onContext:vi.fn(),onShowContext:vi.fn(),onSending:vi.fn(),onSent:vi.fn()};
  const render=(options={})=>act(async()=>root.render(createElement(AssistPanel,{...props,...options} as never)));
  const inspect=()=>act(async()=>host.querySelector<HTMLButtonElement>('.prepare-context')!.click());
  return {render,inspect,props,pack,runAgent,createContextPack,other};
}
it('回看本轮材料不重排已经删减的写手预览，另选补读也不更换预览，交给写手的仍是这一份',async()=>{
  const {render,inspect,props,pack,runAgent,createContextPack,other}=trimmedWriterPreview();
  await render();
  expect(host.textContent).toContain('将按预览发送 · 20 字符');
  await inspect();
  const checkbox=[...host.querySelectorAll('label')].find(l=>l.textContent?.includes('按需补读'))!.querySelector('input')!;
  await act(async()=>checkbox.click());
  await inspect();
  expect(props.onShowContext).toHaveBeenCalledTimes(2);
  expect(createContextPack).not.toHaveBeenCalled();
  expect(props.onContext).not.toHaveBeenCalled();
  expect(runAgent).not.toHaveBeenCalled();
  await act(async()=>host.querySelector<HTMLButtonElement>('.run-agent')!.click());
  expect(runAgent).toHaveBeenCalledWith(expect.objectContaining({contextPack:pack,historyGrant:[{filePath:other,hash:'second'}]}));
  expect(createContextPack).not.toHaveBeenCalled();
});
it('回看本轮材料遇到已改稿、不同委托或尚未核对的写手选择时仍重新准备',async()=>{
  const {render,inspect,props,pack,createContextPack}=trimmedWriterPreview();
  for(const options of [{changedSource:filePath},{contextPack:{...pack,task:'上一件事'}},{contextPack:{...pack,previewed:false}}]){
    await render(options);
    expect(host.textContent).not.toContain('将按预览发送');
    await inspect();
  }
  expect(createContextPack).toHaveBeenCalledTimes(3);
  expect(props.onContext).toHaveBeenCalledTimes(3);
  expect(props.onShowContext).toHaveBeenCalledTimes(3);
});

it('按当次预览提示全量章节，短句提示另选，材料变更即撤销', async () => {
  const book=project();
  const path='manuscript/二.md';
  book.files.push({...book.files[0],path,hash:'second'});
  const row={kind:'manuscript',source:filePath,hash:'current',included:true,truncated:false,content:'上一回'};
  const plan={version:'1',effort:'medium',intent:{adapterId:'codex',checkAfter:'manual'}};
  const pack={id:'p',inputHash:'same-material',previewed:true,projectId:'a',workId:'one',filePath:path,task:'续写',role:'writer',
    mode:'continue',writePaths:[path],characters:20,items:[row],plan};
  const runAgent=vi.fn().mockResolvedValue({id:'written',state:'running'});
  window.workbench={runAgent} as unknown as WorkbenchApi;
  const props={project:book,settings:DEFAULT_SETTINGS,agents:[{id:'codex',available:true,name:'测试'}],
    buffer:{path,content:'样本',savedContent:'样本',version:2},events:[],
    preset:{nonce:77,role:'writer',objective:'续写',checkAfter:'manual'},onSave:vi.fn(async()=>true),
    onRefresh:vi.fn(),onContext:vi.fn(),onShowContext:vi.fn(),onSending:vi.fn(),onSent:vi.fn()};
  const render=async (contextPack: typeof pack)=>act(async()=>root.render(createElement(AssistPanel,{...props,contextPack} as never)));
  const checkbox=(term:string)=>[...host.querySelectorAll('label')].find(l=>l.textContent?.includes(term))?.querySelector('input')!;
  await render(pack);
  expect(host.textContent).toContain('已带齐这 1 篇');
  expect(checkbox('只用短句')).toBeFalsy();
  await act(async()=>checkbox('按需补读').click());
  expect(checkbox('只用短句').checked).toBe(false);
  await act(async()=>checkbox('只用短句').click());
  // Explicitly refreshing a preview can allocate a fresh UI id, even on
  // the same document with the same material and exact prior editions.
  await render({...pack,id:'reopened'});
  expect(checkbox('只用短句').checked).toBe(true);
  await render({...pack,id:'reopened',inputHash:'changed-material'});
  expect(checkbox('只用短句').checked).toBe(false);
  await render(pack);
  expect(checkbox('只用短句').checked).toBe(false);
  await act(async()=>checkbox('只用短句').click());
  await render({...pack,id:'q',items:[{...row,truncated:true}]});
  expect(checkbox('只用短句')).toBeFalsy();
  expect(host.textContent).not.toContain('已带齐');
  await render({...pack,id:'r'});
  expect(checkbox('只用短句').checked).toBe(false);
  await act(async()=>checkbox('只用短句').click());
  await act(async()=>host.querySelector<HTMLButtonElement>('.run-agent')!.click());
  expect(runAgent).toHaveBeenCalledWith(expect.objectContaining({briefRepeats:true,
    historyGrant:[{filePath,hash:'current'}]}));
});

it('改模型或更换要求不会让单独排除的故事记录重新参与下一次发送',async()=>{
 const runAgent=vi.fn(async()=>({id:'wrong'}));
 const plan={version:'1',effort:'medium',intent:{adapterId:'codex',checkAfter:'manual'}};
 const pack={id:'m1',previewed:true,projectId:'a',workId:'one',filePath,task:'续写',role:'writer',mode:'continue',
   writePaths:[filePath],characters:20,items:[{kind:'workbench-state',included:true}],omittedFactIds:['omitted'],plan};
 const createContextPack=vi.fn().mockResolvedValue(pack);
 window.workbench={runAgent,createContextPack} as unknown as WorkbenchApi;
 const props={project:project(),settings:DEFAULT_SETTINGS,agents:[{id:'codex',available:true,name:'测试'}],
   buffer:{path:filePath,content:'样本',savedContent:'样本',version:2},events:[],contextPack:pack,
   preset:{nonce:77,role:'writer',objective:'续写',checkAfter:'manual'},onSave:vi.fn(async()=>true),onRefresh:vi.fn(),onContext:vi.fn(),onShowContext:vi.fn()};
 await act(async()=>root.render(createElement(AssistPanel,props as never)));
 expect(host.textContent).toContain('按预览发送');
 const change={...props,settings:{...DEFAULT_SETTINGS,agents:{...DEFAULT_SETTINGS.agents,codexWriterModel:'another'}}};
 await act(async()=>root.render(createElement(AssistPanel,change as never)));
 expect(host.textContent).not.toContain('按预览发送');
 expect(host.textContent).toContain('模型');
 const submit=host.querySelector<HTMLButtonElement>('.run-agent')!;
 await act(async()=>submit.click());
 expect(runAgent).not.toHaveBeenCalled();
 await act(async()=>root.render(createElement(AssistPanel,{...props,preset:{...props.preset,nonce:78,objective:'另写一段'}} as never)));
 await act(async()=>submit.click());
 expect(runAgent).not.toHaveBeenCalled();
 await act(async()=>host.querySelector<HTMLButtonElement>('.prepare-context')!.click());
 expect(createContextPack).toHaveBeenCalledWith(expect.objectContaining({preferences:expect.objectContaining({omittedFactIds:['omitted']})}));
});

it.each(['editor','style-coach','canon-keeper','researcher','architect','navigator'] as const)(
 '为 %s 写了自己的意图后，不把输入框里的建议叠成验收条件', async role=>{
  const createContextPack=vi.fn(async()=>({projectId:'a',workId:'one'}));
  window.workbench={createContextPack} as unknown as WorkbenchApi;
  const props={project:project(),settings:DEFAULT_SETTINGS,agents:[{id:'codex',available:true,name:'测试'}],
    buffer:{path:filePath,content:'样本',savedContent:'样本',version:2},events:[],contextPack:null,
    preset:{nonce:11,role,objective:'我想比较两种可能。'},onContext:vi.fn(),onShowContext:vi.fn()};
  await act(async()=>root.render(createElement(AssistPanel,props as never)));
  await act(async()=>host.querySelector<HTMLButtonElement>('.prepare-context')!.click());
  expect(createContextPack).toHaveBeenCalledWith(expect.objectContaining({
    task:'我想比较两种可能。',role,intent:expect.objectContaining({completionCriteria:[]})
  }));
 });

it.each(['add', 'remove', 'toggle', 'retarget'] as const)(
  '换只读参考要保留作者排除，但换改稿目标不可沿用旧资料 · %s',
  async (change) => {
    const state = project(),
      ref = 'manuscript/旁证.md',
      other = 'manuscript/另章.md';
    state.files.push({ ...state.files[0], path: ref }, { ...state.files[0], path: other });
    const createContextPack = vi.fn(),
      runAgent = vi.fn();
    window.workbench = { runAgent, createContextPack } as unknown as WorkbenchApi;
    const readPaths = change === 'remove' ? [ref] : [];
    const readingRef = { runId: 'advice', index: 0, range: 'chapter' };
    const pack = {
      id: 'previous',
      previewed: true,
      projectId: 'a',
      workId: 'one',
      filePath,
      role: 'writer',
      mode: 'revise',
      task: '试一句',
      writePaths: [filePath],
      readPaths,
      characters: 20,
      omittedFactIds: ['undertone'],
      plan: { intent: { readingRef, adapterId: 'codex', checkAfter: 'manual' } },
      items: [
        { kind: 'reading-advice', source: 'review', included: false, manual: true, content: '诊断原话' },
        {
          kind: 'author-note',
          source: 'author://task-context',
          included: true,
          manual: true,
          content: '请保留口音',
        },
        { kind: 'planning', source: 'planning/a.md', included: false, manual: true, content: '未定计划' },
        { kind: 'manuscript', source: ref, included: true, content: '上次看过的原文' },
        { kind: 'current-buffer', source: filePath, included: true, content: '旧稿' },
      ],
    };
    createContextPack.mockImplementation(async (r) => ({ ...pack, task: r.task, readPaths: r.readPaths }));
    const props = {
      project: state,
      settings: DEFAULT_SETTINGS,
      agents: [{ id: 'codex', available: true, name: '测试' }],
      buffer: { path: filePath, content: '样本', savedContent: '样本', version: 2 },
      events: [],
      contextPack: pack,
      preset: {
        nonce: 77,
        role: 'writer',
        mode: 'revise',
        readingRef,
        objective: '试一句',
        checkAfter: 'manual',
        readPaths,
        writePaths: change === 'retarget' ? [filePath, other] : [filePath],
      },
      onSave: vi.fn(async () => true),
      onRefresh: vi.fn(),
      onContext: vi.fn(),
      onShowContext: vi.fn(),
    };
    await act(async () => root.render(createElement(AssistPanel, props as never)));
    if (change !== 'retarget') {
      await act(async () => host.querySelector<HTMLButtonElement>('.reference-picker button')!.click());
      const toggle = () =>
        host.querySelector<HTMLInputElement>('.reference-picker label[title="' + ref + '"] input')!.click();
      await act(async () => toggle());
      if (change === 'toggle') await act(async () => toggle());
    }
    expect(host.querySelector<HTMLButtonElement>('.run-agent')!.disabled).toBe(true);
    await act(async () => host.querySelector<HTMLButtonElement>('.prepare-context')!.click());
    expect(runAgent).not.toHaveBeenCalled();
    const request = createContextPack.mock.calls[0][0];
    if (change === 'retarget') {
      expect(request.preferences).toBeUndefined();
      return;
    }
    const next = change === 'add' ? [ref] : [];
    expect(request.readPaths).toEqual(next);
    expect(request.preferences).toMatchObject({ readPaths: next, omittedFactIds: ['undertone'] });
    expect(request.preferences.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'reading-advice', source: 'review', included: false, manual: true }),
        expect.objectContaining({ kind: 'author-note', content: '请保留口音', included: true }),
        expect.objectContaining({ kind: 'planning', included: false }),
      ])
    );
    expect(JSON.stringify(request.preferences)).not.toMatch(/旧稿|未定计划|诊断原话|上次看过的原文/);
    if (!next.length)
      expect(request.preferences.items).toContainEqual(
        expect.objectContaining({ kind: 'manuscript', source: ref, manual: true, included: false })
      );
  }
);

it('多条读稿可以分别展开，刷新后保持展开与焦点，换一次阅读才重置', async () => {
  const state = project(),
    onRead = vi.fn();
  const items = ['委婉的客套', '急着照顾'].map((subject, index) => ({
    subject,
    preserve: '应保留',
    observation: '隔句的观察' + index,
    advice: '试试看' + index,
    category: 'voice',
    basis: 'reading',
    sources: [{ filePath, quote: '引文' + index, hash: 'current', start: 10, end: 13 }],
  }));
  const render = (id: string) =>
    root.render(
      createElement(ManuscriptFindings, {
        project: state,
        buffer: null,
        record: { ...state.agentTasks[1], id, role: 'style-coach', findings: items },
        onRead,
      } as never)
    );
  await act(async () => render('first'));
  const triggers = () => [
    ...host.querySelectorAll<HTMLButtonElement>('.source-readings button[aria-expanded]'),
  ];
  const open = () => triggers().map((b) => b.getAttribute('aria-expanded'));
  expect(open()).toEqual(['true', 'false']);
  const second = triggers()[1];
  second.focus();
  await act(async () => second.click());
  expect(open()).toEqual(['true', 'true']);
  expect(document.getElementById(second.getAttribute('aria-controls')!)?.textContent).toContain('隔句的观察1');
  await act(async () => render('first'));
  expect(document.activeElement).toBe(second);
  expect(open()).toEqual(['true', 'true']);
  await act(async () => triggers()[0].click());
  expect(open()).toEqual(['false', 'true']);
  await act(async () => host.querySelector<HTMLButtonElement>('.source-jump')!.click());
  expect(onRead).toHaveBeenCalledWith(items[1].sources[0]);
  await act(async () => render('next'));
  expect(open()).toEqual(['true', 'false']);
});

it('同一任务重试完成，前次错误退回历史，点开能读原因，不能再重试', async () => {
  const next = project();
  const failed = {
    ...next,
    agentTasks: next.agentTasks.slice(0, 1),
    tasks: [{ ...next.tasks[0], latestRunId: 'a', status: 'blocked' }],
  };
  const render = (project: unknown) =>
    root.render(
      createElement(AssistPanel, {
        project,
        settings: DEFAULT_SETTINGS,
        agents: [],
        events: [],
        contextPack: null,
        buffer: null,
        preset: null,
      } as never)
    );
  await act(async () => render(failed));
  expect(host.querySelector('.agent-failed .form-error')?.textContent).toContain('上一轮失败');
  await act(async () => render(next));
  const attempted = Array.from(host.querySelectorAll<HTMLButtonElement>('.agent-record-head')).find((b) =>
    b.textContent?.includes('历史尝试')
  )!;
  expect(attempted.getAttribute('aria-expanded')).toBe('false');
  expect(attempted.querySelector('.failed')).toBeNull();
  expect(host.textContent).not.toContain('上一轮失败');
  await act(async () => attempted.click());
  expect(attempted.closest('.agent-record')!.textContent).toContain('上一轮失败');
  expect(attempted.closest('.agent-record')!.querySelector('.form-error')).toBeNull();
  expect(host.textContent).not.toContain('重试这项任务');
});

it('首页保留已写稿和独立的核对失败入口。同一任务重新检查或完成后不重复催办', async () => {
  const state = project();
  const check = {
    ...state.agentTasks[0],
    role: 'canon-keeper' as const,
    id: 'fact-error',
    creativeTaskId: 'check',
    objective: '谁听得见这句话？',
  };
  const task = {
    ...state.tasks[0],
    id: 'check',
    title: check.objective,
    status: 'blocked' as const,
    latestRunId: check.id,
  };
  const onRetry = vi.fn(),
    onTasks = vi.fn();
  const render = (tasks: unknown[], runs: unknown[]) =>
    root.render(
      createElement(WritingHome, {
        project: { ...state, tasks: [...state.tasks, ...tasks], agentTasks: [...state.agentTasks, ...runs] },
        onRetry,
        onTasks,
      } as never)
    );
  await act(async () => render([task], [check]));
  const row = () =>
    Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(check.objective));
  expect(host.textContent).toContain('待审阅');
  expect(row()?.textContent).toContain('核对设定');
  expect(row()?.textContent).toContain('未完成');
  await act(async () => row()!.click());
  expect(onRetry).toHaveBeenCalledWith(check);
  expect(onTasks).not.toHaveBeenCalled();
  const again = {
    ...check,
    id: 'second',
    state: 'running',
    parentRunId: check.id,
    error: undefined,
    startedAt: '2026-12-10',
  };
  await act(async () => render([{ ...task, latestRunId: again.id, status: 'now' }], [check, again]));
  expect(host.textContent).toContain('核对设定正在进行');
  // While a long task runs, even a covered window must not continuously
  // paint an animated status icon through the discussion dialog.
  expect(row()?.querySelector('.spin')).toBeNull();
  expect(row()?.querySelector('svg')).toBeTruthy();
  expect(host.textContent).not.toContain('未完成');
  await act(async () =>
    render([{ ...task, latestRunId: again.id, status: 'completed' }], [check, { ...again, state: 'completed' }])
  );
  expect(row()).toBeUndefined();
  expect(host.textContent).toContain('待审阅');
  await act(async () =>
    render(
      [task, { ...task, id: 'twice', latestRunId: 'extra' }],
      [check, { ...check, id: 'extra', creativeTaskId: 'twice' }]
    )
  );
  const combined = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('2 项任务'));
  expect(combined).toBeTruthy();
  await act(async () => combined!.click());
  expect(onTasks).toHaveBeenCalledTimes(1);
  expect(onRetry).toHaveBeenCalledTimes(1);
});

it('读稿重试能换深度，原勾选仍需复核，提交与预览一致，重新写作不继承', async () => {
  const createContextPack = vi.fn(async () => ({projectId:'a',workId:'one'})), runAgent = vi.fn(async()=>({id:'read'}));
  window.workbench = {createContextPack, runAgent} as unknown as WorkbenchApi;
  const props = {
    project: project(), settings: DEFAULT_SETTINGS, agents:[{id:'codex',available:true,name:'测试'}],
    buffer:{path:filePath,content:'样本',savedContent:'样本',version:2},events:[], onContext:vi.fn(), onShowContext:vi.fn(),
    preset:{nonce:51,role:'canon-keeper',objective:'核对谁知道身世',readingDepth:'high'},
    onRefresh:vi.fn(),onSent:vi.fn(),
  };
  const pack = {
    id:'old', projectId:'a',workId:'one',filePath,role:'canon-keeper',task:props.preset.objective,previewed:true,
    items:[{kind:'planning',manual:true,included:false}],characters:24,
    plan:{intent:{adapterId:'codex'},effort:'high'}
  };
  const depth = () => host.querySelector<HTMLButtonElement>('button[aria-label="本次阅读深度"]');
  const run = () => host.querySelector<HTMLButtonElement>('.run-agent')!;
  await act(async()=>root.render(createElement(AssistPanel,{...props,contextPack:pack} as never)));
  expect(depth()?.textContent).toContain('深入');
  expect(host.textContent).toContain('将按预览发送');
  await act(async()=>depth()!.click());
  await act(async()=>[...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(node=>node.textContent?.includes('较快'))!.click());
  expect(run().disabled).toBe(true);
  expect(host.textContent).toContain('阅读深度已变');
  await act(async()=>host.querySelector<HTMLButtonElement>('.prepare-context')!.click());
  expect(createContextPack).toHaveBeenCalledWith(expect.objectContaining({
    preferences:expect.objectContaining({items:pack.items}),intent:expect.objectContaining({reasoningEffort:'low'})
  }));
  const fresh = {...pack,id:'fresh',plan:{...pack.plan,effort:'low'}};
  await act(async()=>root.render(createElement(AssistPanel,{...props,contextPack:fresh} as never)));
  await act(async()=>run().click());
  expect(runAgent).toHaveBeenCalledWith(expect.objectContaining({role:'canon-keeper',reasoningEffort:'low',contextPack:fresh,writePaths:[]}));
  await act(async()=>root.render(createElement(AssistPanel,{...props,contextPack:null,preset:{nonce:52,role:'writer',objective:''}} as never)));
  expect(depth()).toBeNull();
  await act(async()=>root.render(createElement(AssistPanel,{...props,contextPack:null,preset:{nonce:53,role:'canon-keeper',objective:''}} as never)));
  expect(depth()?.textContent).toContain('适中');
});

it('从已完成的咨询接着讨论沿用排除，另起任务可独立选材',async()=>{
  const book=project();
  book.agentTasks.push({
    id:'answered',workId:'one',role:'editor',state:'completed',scope:[filePath],writePaths:[],readPaths:[],
    adapterId:'codex',objective:'先看结尾',startedAt:'2026-12-01',endedAt:'2026-12-01',changedFiles:[],
    materialChoices:[{kind:'planning',source:'planning/结局.md',included:false},{kind:'canon',source:'canon/衣着.md',included:true}],
    authorNotes:['上一轮才要注意的事'],omittedFactIds:['后续']
  } as never);
  const createContextPack=vi.fn(async (_request: Record<string,unknown>)=>({projectId:'a',workId:'one'}));
  window.workbench={createContextPack} as unknown as WorkbenchApi;
  const props={
    project:book,settings:DEFAULT_SETTINGS,agents:[{id:'codex',available:true,name:'测试'}],events:[],
    buffer:{path:filePath,content:'样本',savedContent:'样本',version:2},contextPack:null,
    preset:{nonce:78,role:'editor',parentRunId:'answered',objective:'开头呢？'},onContext:vi.fn(),onShowContext:vi.fn()
  };
  await act(async()=>root.render(createElement(AssistPanel,props as never)));
  expect(host.querySelector<HTMLButtonElement>('.run-agent')!.disabled).toBe(true);
  expect(host.textContent).toContain('沿用相关任务的排除项');
  await act(async()=>host.querySelector<HTMLButtonElement>('.prepare-context')!.click());
  const previous=createContextPack.mock.calls[0][0].preferences;
  expect(previous).toMatchObject({omittedFactIds:['后续'],items:[{source:'planning/结局.md',included:false,manual:true}]});
  expect(JSON.stringify(previous)).not.toMatch(/衣着|上一轮/);
  await act(async()=>[...host.querySelectorAll<HTMLButtonElement>('button')].find(node=>node.textContent==='另起一项任务')!.click());
  expect(host.querySelector<HTMLButtonElement>('.run-agent')!.disabled).toBe(false);
  await act(async()=>host.querySelector<HTMLButtonElement>('.prepare-context')!.click());
  expect(createContextPack.mock.calls[1][0].preferences).toBeUndefined();
});

it('只有历史任务时默认展开，可用普通按钮收起，搜索时直接显示结果',async()=>{
 const book=project();
 book.agentTasks=[];
 book.tasks=Array.from({length:9},(_,i)=>({...book.tasks[0],id:'done-'+i,status:'completed' as const,
  updatedAt:'2026-12-01',title:'记录第'+i+'幕',latestRunId:undefined}));
 await act(async()=>root.render(createElement(TasksPanel,{project:book} as never)));
 const trigger=()=>host.querySelector<HTMLButtonElement>('.task-section > button[aria-expanded]')!;
 expect(trigger()?.textContent).toContain('已结束');
 expect(trigger().getAttribute('aria-expanded')).toBe('true');
 expect(host.querySelectorAll('.task-section article')).toHaveLength(9);
 trigger().focus();
 await act(async()=>trigger().click());
 expect(document.activeElement).toBe(trigger());
 expect(host.querySelector('.task-section article')).toBeNull();
 await act(async()=>{
  const field=host.querySelector<HTMLInputElement>('.task-search')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'第6幕');
  field.dispatchEvent(new Event('input',{bubbles:true}));
 });
 expect(trigger().getAttribute('aria-expanded')).toBe('true');
 expect(host.querySelectorAll('.task-section article')).toHaveLength(1);
});

it('同一人物的同类线索未展开就能分辨时间。没有时间也能分开同章两处',async()=>{
 const state=project();
 const findings=['进门时','散席后','',''].map((when,i)=>({
   basis:'explicit',category:'knowledge',when,subject:'学徒',observation:'现场'+i,
   sources:[{filePath,quote:'原话'+i,hash:'current',start:i*3,end:i*3+3}]
 }));
 await act(async()=>root.render(createElement(ManuscriptFindings,{
  project:state,buffer:null,record:{...state.agentTasks[1],role:'canon-keeper',findings},onRead:vi.fn()
 } as never)));
 const summaries=[...host.querySelectorAll('.source-readings button[aria-expanded]')].map(el=>el.textContent);
 expect(summaries[0]).toContain('进门时');
 expect(summaries[1]).toContain('散席后');
 expect(new Set(summaries).size).toBe(4);
});

it('同一份稿重读中，交稿页说明仍在读的章数，不用上次完成记录代替',async()=>{
 const state=project();
 state.agentTasks=[];
 state.manifest.works[0].manuscriptRoot='manuscript';
 state.files[0].size=120;
 state.reviews=[readingFixture([filePath]),{...readingFixture([filePath]),createdAt:'9',id:'new',status:'running'}];
 window.workbench={previewSubmission:async()=>({token:'view',chapters:[
   {path:filePath,hash:'current',text:'样本',characters:2,title:'章',warnings:[]}
 ]})} as unknown as WorkbenchApi;
 const props={project:state,onClose:vi.fn(),onReview:vi.fn(),onStory:vi.fn(),onOpen:vi.fn()};
 await act(async()=>root.render(createElement(SubmissionDialog,props)));
 const summary=modal().querySelector('.submission-summary')!.textContent;
 expect(summary).toContain('0/1');
 expect(summary).toContain('1 章正在精读');
});

it('偏好预览只勾选一份，补充要求不能凑数。勾回第二份或切换任务后解除限制',async()=>{
 const state=project();
 state.agentTasks=[];
 const task='看看偏好';
 const props={project:state,settings:DEFAULT_SETTINGS,agents:[{id:'codex',name:'测试',available:true}],
   buffer:{path:filePath},events:[],preset:{nonce:2,role:'memory-curator',objective:task}};
 const render=async(count:number,role='memory-curator')=>{
   const contextPack={role:'memory-curator',projectId:'a',workId:'one',task,characters:126,budget:28000,readPaths:[],writePaths:[],previewed:true,
   items:['author-feedback','author-feedback','author-note'].map((kind,id)=>({id:String(id),kind,included:id<count||id===2,content:'要求',manual:true}))};
   await act(async()=>root.render(createElement(AssistPanel,{...props,preset:{...props.preset,role,nonce:role==='writer'?3:2},contextPack} as never)));
 };
 const submit=()=>host.querySelector<HTMLButtonElement>('button.run-agent')!;
 await render(1);
 expect(submit().disabled).toBe(true);
 expect(host.textContent).toContain('本轮只选了 1 处');
 await render(2);
 expect(submit().disabled).toBe(false);
 expect(host.textContent).not.toContain('本轮只选了');
 await render(1,'writer');
 expect(host.textContent).not.toContain('本轮只选了');
});

it('新章只有章题时先看之前有正文的最后一章，不抢焦点、不选后文、章尾读回过期则不展示',async()=>{
 const book=project();
 const here='manuscript/第三章.md';
 book.files.push(...['第二章','第三章','第四章'].map((part,i)=>({...book.files[0],path:'manuscript/'+part+'.md',hash:'h'+i,bodyCharacters:i===2?8:0})));
 book.continueCard.lastWritten=here;
 const onOpen=vi.fn(),onContinue=vi.fn();
 const readFile=vi.fn(async(path:string)=>({path,hash:'current',content:'前稿尾声。\n<!--不要外露的提示-->'}));
 window.workbench={readFile} as never;
 const show=async()=>act(async()=>root.render(createElement(WritingHome,{project:book,onOpen,onContinue} as never)));
 await show();
 expect(host.querySelector('h2')?.textContent).toBe('第三章');
 expect(host.querySelector('.home-stats')?.textContent).toContain('本章未动笔');
 expect(readFile).not.toHaveBeenCalled();
 const tail=()=>host.querySelector<HTMLButtonElement>('.stopping-place button')!;
 expect(tail().textContent).toBe('回看「一」结尾');
 await act(async()=>tail().click());
 expect(readFile).toHaveBeenCalledWith(filePath,expect.objectContaining({projectId:'a',workId:'one'}));
 expect(host.querySelector('.ending-preview p')?.textContent).toBe('前稿尾声。');
 expect(onOpen).not.toHaveBeenCalled();
 book.files[0].hash='new';
 await show();
 expect(host.querySelector('.ending-preview')).toBeNull();
 await act(async()=>tail().click());
 expect(host.querySelector('.ending-preview')?.textContent).toContain('稿件已变动');
 await act(async()=>[...host.querySelectorAll<HTMLButtonElement>('.home-actions button')].find(b=>b.textContent==='开始写本章')!.click());
 expect(onContinue).toHaveBeenCalledOnce();
});

it('局部检查原地查看、取舍和交给助手，只处理本次本章本版，退役、旧稿和其他任务禁用',async()=>{
 const book=project();
 const run={id:'spot-1',role:'observer',state:'completed',scope:[filePath],snapshotHash:'current',
   observation:'selection',startedAt:'2026',finalMessage:'这里有动作矛盾',readingExcerpt:{start:1,end:3,quote:'动词'}};
 const opinion={id:'c1',taskId:'spot-1',status:'open',version:'current',anchor:{filePath,quote:'另一个动作',snapshotHash:'current',start:5,end:10},severity:'suggestion',issueType:'选段检查',summary:'原句的动作',evidence:'缺少交接',suggestedAction:'先交接',messages:[],createdAt:'2026',updatedAt:'2026'};
 const wrong=(patch:object)=>({...opinion,summary:'不属于这里',...patch});
 book.agentTasks=[run] as never;
 book.comments=[opinion,wrong({id:'c2',taskId:'other'}),wrong({id:'c3',anchor:{...opinion.anchor,filePath:'manuscript/x.md'}}),wrong({id:'c4',anchor:{...opinion.anchor,snapshotHash:'older'}}),wrong({id:'c5',version:'historical'})] as never;
 const actions={onSelect:vi.fn(),onRevise:vi.fn(),onFeedback:vi.fn()};
 const draw=async(history=false)=>drawPassages(book,vi.fn(),actions,history);
 await draw();
 const button=(name:string)=>[...host.querySelectorAll<HTMLButtonElement>('button')].find(x=>x.textContent?.includes(name));
 expect(button('处理 1 条意见')).toBeTruthy();
 await act(async()=>button('处理 1 条意见')!.click());
 expect(host.textContent).toContain('原句的动作');
 expect(host.textContent).not.toContain('不属于这里');
 await act(async()=>button('交给助手改')!.click());
 expect(actions.onRevise).toHaveBeenCalledWith([opinion]);
 expect(actions.onFeedback).not.toHaveBeenCalled();
 book.agentTasks=[{...run,retiredScope:true}] as never;
 await draw();
 expect(host.querySelector('.passage-reading')).toBeNull();
 await draw(true);
 expect(host.textContent).toContain('旧稿');
 expect(host.querySelector('.passage-reading button')).toBeNull();
});

it.each([true,false])('暂停后只预览剩余范围，保留交界章，需重新确认才发起。进程内 %s',async(live)=>{
  const state=project();
  const chapters=['乙/1','乙/2','乙/3'].map(name=>'manuscript/'+name+'.md');
  state.files=['manuscript/甲/1.md',...chapters].map(path=>({...state.files[0],path,size:120}));
  state.agentTasks=[];
  state.tasks=[];
  state.reviews=[{...readingFixture(chapters.slice(0,2)),batchId:'prev',batchPlan:{volume:'manuscript/乙',window:2,ordinal:1,total:2}}];
  if(live)state.reviewProgress={id:'prev',status:'paused',volume:'manuscript/乙',window:2,done:1,total:2,gaps:0,afterGroup:true};
  const reviewBatch=vi.fn().mockResolvedValue({});
  window.workbench={reviewBatch} as unknown as WorkbenchApi;
  const props={project:state,currentFile:state.files[0].path,agents:[{id:'codex',available:true,name:'测试'}],
    settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',onRun:vi.fn(),onRefresh:vi.fn()};
  await act(async()=>root.render(createElement(ReviewPanel,props as never)));
  const resume=[...host.querySelectorAll<HTMLButtonElement>('.review-active-task button')].find(el=>el.textContent==='查看剩余组');
  expect(resume).toBeDefined();
  await act(async()=>resume!.click());
  const plan=host.querySelector('.review-plan');
  const toggle=plan!.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
  expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  expect(toggle?.textContent).toContain('乙 · 3 章，待查 1 组');
  expect(plan?.textContent).toContain('沿用 1 组');
  expect(document.activeElement).toBe(toggle);
  const body=document.getElementById(toggle.getAttribute('aria-controls')!)!;
  expect(body.hidden).toBe(false);
  expect(body.textContent).toContain('第 1 组 · 2、3');
  await act(async()=>toggle.click());
  expect(body.hidden).toBe(true);
  await act(async()=>toggle.click());
  expect(body.hidden).toBe(false);
  expect(reviewBatch).not.toHaveBeenCalled();
  const begin=host.querySelector<HTMLButtonElement>('.review-compose button.primary')!;
  expect(begin.textContent).toContain('继续检查 1 组');
  await act(async()=>begin.click());
  expect(reviewBatch).toHaveBeenCalledWith(expect.objectContaining({window:2,volume:'manuscript/乙',includeChanged:false,groups:[chapters.slice(1)]}));
});

it('首页直达当前分组，助手显示相同进度和预约按钮，组间保留输入但不发送冲突任务',async()=>{
  const book=project();
  book.reviewProgress={id:'batch',window:2,status:'running',done:0,total:2,current:[filePath],gaps:0};
  const onReview=vi.fn(), onAssist=vi.fn(), reviewBatch=vi.fn(), cancelAgent=vi.fn(),onRefresh=vi.fn();
  window.workbench={reviewBatch,cancelAgent} as unknown as WorkbenchApi;
  const props={project:book,onReview,onAssist,onRefresh,settings:DEFAULT_SETTINGS,events:[],contextPack:null,
    agents:[{id:'codex',name:'示例',available:true}],buffer:null,preset:{role:'navigator',objective:'丈夫提前回来的时候她在想什么',nonce:1}};
  await act(async()=>root.render(createElement(WritingHome,props as never)));
  const batch=[...host.querySelectorAll<HTMLButtonElement>('.home-row')].find(b=>b.textContent?.includes('分组审阅'))!;
  expect(batch?.textContent).toContain('0/2 组');
  await act(async()=>batch.click());
  expect(onReview).toHaveBeenCalledOnce();
  expect(onAssist).not.toHaveBeenCalled();
  await act(async()=>root.render(createElement(AssistPanel,props as never)));
  expect(host.querySelector<HTMLButtonElement>('.run-agent')?.disabled).toBe(true);
  expect(host.textContent).toContain('暂停分组审阅后可发送');
  const report={...readingFixture([filePath]),batchId:'batch',batchPlan:{ordinal:1,total:2,window:2},status:'running' as const};
  const current={...book,reviews:[report],agentTasks:[{...book.agentTasks[0],id:report.taskId,role:'observer',state:'running',creativeTaskId:undefined}]};
  await act(async()=>root.render(createElement(AssistPanel,{...props,project:current} as never)));
  const control=[...host.querySelectorAll<HTMLButtonElement>('.agent-pinned button')].find(b=>b.textContent==='读完本组暂停')!;
  expect(control).toBeDefined();
  await act(async()=>control.click());
  expect(reviewBatch).toHaveBeenCalledWith(expect.objectContaining({action:'boundary',batchId:'batch',done:0,enabled:true}));
  expect(cancelAgent).not.toHaveBeenCalled();
});

it('续审不把有缺口的组算作完整，允许只读下一组，切换范围清掉重读授权',async()=>{
 const state=project(), paths=['1','2','3'].map(n=>'manuscript/'+n+'.md');
 state.files=paths.map(path=>({...state.files[0],path,size:210}));
 state.manuscriptStats.draftedChapterCount=paths.length;
 state.reviews=[{...readingFixture(paths.slice(0,2)),batchId:'a',batchPlan:{window:2,ordinal:1,total:2},status:'incomplete',gaps:['疑点没有确认']}];
 state.tasks=[];state.agentTasks=[];
 const reviewBatch=vi.fn().mockResolvedValue({});
 window.workbench={reviewBatch} as unknown as WorkbenchApi;
 const props={project:state,currentFile:paths[2],agents:[{id:'codex',available:true,name:'测试'}],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',onRefresh:vi.fn()};
 await act(async()=>root.render(createElement(ReviewPanel,props as never)));
 const view=()=>host.querySelector<HTMLButtonElement>('.review-active-task button')!;
 await act(async()=>view().click());
 const extra=()=>host.querySelector<HTMLInputElement>('.review-incomplete input')!;
 const begin=()=>host.querySelector<HTMLButtonElement>('.review-compose button.primary')!;
 expect(host.querySelector('header')?.textContent).toContain('0 / 3');
 expect(host.querySelector('.review-plan')?.textContent).not.toContain('沿用 1 组');
 expect(host.querySelector('.review-plan')?.textContent).toContain('有缺口，未纳入 · 1、2');
 expect(extra().checked).toBe(false);
 expect(begin().textContent).toContain('继续检查 1 组');
 await act(async()=>extra().click());
 expect(begin().textContent).toContain('开始检查 2 组');
 await act(async()=>view().click());
 expect(extra().checked).toBe(false);
 await act(async()=>begin().click());
 expect(reviewBatch).toHaveBeenCalledWith(expect.objectContaining({groups:[paths.slice(1)],includeIncomplete:false}));
});

it('有完整首读的复核超时可沿用原范围，缺少凭据的失败不提供复用',async()=>{
 const state=project();
 const paths=['manuscript/1.md','manuscript/2.md'];
 state.files=paths.map(path=>({...state.files[0],path,size:120}));
 state.manuscriptStats.draftedChapterCount=paths.length;
 const first={...readingFixture(paths),status:'failed' as const,windowing:'prose-v1' as const,reviewWindow:2,summary:'未等到有效回复'};
 state.reviews=[first];
 state.tasks=[];
 const call={phase:'独立阅读',startedAt:'1',endedAt:'2',promptCharacters:350};
 const task={...state.agentTasks[0],role:'observer' as const,id:first.taskId,state:'failed' as const,endedAt:'2',workId:'one',
   snapshotHash:'current',promptVersion:'v',scope:paths,calls:[call,{...call,phase:'依据复核'}],changedFiles:[],finalMessage:'',
   materialSummary:paths.map(source=>({title:'审阅正文',source,hash:'current',characters:40}))};
 const onRun=vi.fn().mockResolvedValue(undefined);
 const props={currentFile:paths[1],agents:[{id:'codex',available:true,name:'测试'}],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',onRefresh:vi.fn(),onRun};
 const show=async(coldReadAfterTimeout?:string)=>act(async()=>root.render(createElement(ReviewPanel,
   {...props,project:{...state,agentTasks:[{...task,coldReadAfterTimeout}]}} as never)));
 const once=()=>[...host.querySelectorAll<HTMLButtonElement>('.review-report button')].find(b=>b.textContent==='沿用首读，只复核 · 1 次');
 await show();
 expect(once()).toBeUndefined();
 await show('a'.repeat(64));
 expect(host.textContent).toContain('第二遍未收到回复，审阅还没有完成');
 expect(host.querySelector('header')?.textContent).toContain('0 / 2');
 await act(async()=>once()!.click());
 expect(onRun).toHaveBeenCalledTimes(1);
 expect(onRun).toHaveBeenCalledWith(paths[1],'sequence',2,undefined,paths,true,expect.anything(),first.id);
});

it('有缺口的分组报告能单独做第二遍，完整重读仍是两遍，复用过程和取舍原话在报告可见',async()=>{
 const state=project();
 const paths=['manuscript/1.md','manuscript/2.md'];
 state.files=paths.map(path=>({...state.files[0],path,size:120}));
 const first={...readingFixture(paths),status:'incomplete' as const,windowing:'prose-v1' as const,gaps:['manuscript/1.md的首次阅读疑点尚未逐条处理：保留这半拍'],batchId:'read',reviewWindow:2};
 state.reviews=[first];
 state.tasks=[];
 const call={phase:'独立阅读',startedAt:'1',endedAt:'2',promptCharacters:350};
 state.agentTasks=[{...state.agentTasks[0],role:'observer',id:first.taskId,state:'completed',endedAt:'2',workId:'one',
   snapshotHash:'current',promptVersion:'2026.12.16.14',scope:paths,calls:[call,{...call,phase:'依据复核'}],
   materialSummary:paths.map(source=>({title:'审阅正文',source,hash:'current',characters:40}))}];
 const onRun=vi.fn().mockResolvedValue(undefined);
 const props={project:state,currentFile:paths[1],agents:[{id:'codex',available:true,name:'测试'}],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',onRefresh:vi.fn(),onRun};
 await act(async()=>root.render(createElement(ReviewPanel,props as never)));
 const button=(name:string)=>[...host.querySelectorAll<HTMLButtonElement>('.review-report button')].find(b=>b.textContent===name);
 expect(host.querySelector('.review-gaps')?.textContent).not.toContain('manuscript/');
 const once=button('沿用首读，只复核 · 1 次');
 expect(once).toBeDefined();
 await act(async()=>once!.click());
 expect(onRun).toHaveBeenCalledWith(paths[1],'sequence',2,undefined,paths,true,expect.anything(),first.id);
 await act(async()=>button('按原范围重新精读 · 2 次')!.click());
 expect(onRun.mock.calls[1][7]).toBeUndefined();
 const next={...first,id:'next',status:'clear' as const,gaps:[],reusedReadingId:first.id,
   coldResolutions:[{decision:'author-choice',choice:{commentId:'c',messageId:'m',hash:'check',evidenceIndex:0},quote:'半拍',filePath:paths[0],reason:'这份迟疑值得保留'}]};
 const current={...state,reviews:[next],comments:[{id:'c',status:'rejected',anchor:{filePath:paths[0]},messages:[{id:'m',source:'author',body:'保留这半拍，别让他解释。'}]}]};
 await act(async()=>root.render(createElement(ReviewPanel,{...props,project:current} as never)));
 expect(host.textContent).toContain('本轮仅复核资料');
 expect(host.textContent).toContain('尊重作者取舍');
 expect(host.textContent).toContain('保留这半拍，别让他解释。');
 expect(button('沿用首读，只复核 · 1 次')).toBeUndefined();
});

it('首页与助手按同一次任务显示二次复核、联合章名和缺口，别把另一份已交付报告误作完成',async()=>{
 const state=project();
 const paths=[filePath,'manuscript/二.md'];
 const reports=['first','again'].map((taskId,i)=>({...readingFixture(paths),id:taskId,taskId,
   createdAt:'2026-12-'+(10+i),batchId:i?undefined:'batch',reusedReadingId:i?'first':undefined,
   status:i?'running' as const:'incomplete' as const,gaps:i?[]:['还有疑点']}));
 state.reviews=reports;
 state.agentTasks=reports.map((row,i)=>({...state.agentTasks[0],role:'observer' as const,id:row.taskId,creativeTaskId:undefined,
   state:i?'running' as const:'completed' as const,objective:'联合审阅 manuscript/二.md',error:undefined,
   startedAt:row.createdAt,reusedReadingId:row.reusedReadingId,scope:paths,observation:'manual' as const}));
 const props={project:state,onReview:vi.fn(),onAssist:vi.fn(),onRefresh:vi.fn(),settings:DEFAULT_SETTINGS,events:[],contextPack:null,
   agents:[{id:'codex',name:'示例',available:true}],buffer:null};
 await act(async()=>root.render(createElement(WritingHome,props as never)));
 const link=host.querySelector<HTMLButtonElement>('.home-row')!;
 expect(link.textContent).toContain('沿用同稿首读');
 expect(link.textContent).toContain('一、二');
 expect(link.textContent).not.toMatch(/manuscript|独立审阅/);
 await act(async()=>link.click());
 expect(props.onReview).toHaveBeenCalledOnce();
 await act(async()=>root.render(createElement(AssistPanel,props as never)));
 const heads=[...host.querySelectorAll('.agent-record-head')].map(el=>el.textContent);
 expect(heads[0]).toContain('资料复核一、二');
 expect(heads[1]).toContain('分组审阅一、二有检查缺口');
 expect(heads[1]).not.toContain('已交付');
});

it.each(['对照','换稿','排除'])('手改后在交付卡同时核对本轮要求与另选的前文 · %s',async variant=>{
 const state=project(),paths=[filePath,'manuscript/二.md','manuscript/三.md'];
 const main=paths[2];
 state.files=paths.map(path=>({...state.files[0],path,hash:'current',bodyCharacters:30}));
 state.tasks=[{...state.tasks[0],id:'t',latestRunId:'r',links:[main]}];
 state.agentTasks=[{...state.agentTasks[1],id:'r',creativeTaskId:'t',changedFiles:[main],deliveryHashes:{[main]:'before'},
   materialChoices:variant==='排除'?[{kind:'manuscript',source:filePath,included:false} as never]:[]}];
 state.reviews=[readingFixture([main])];
 const onRun=vi.fn();
 const draw=()=>act(async()=>root.render(createElement(ReviewPanel,{project:{...state},currentFile:main,
   agents:[{id:'codex',available:true,name:'测试'}],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',onRefresh:vi.fn(),onRun} as never)));
 await draw();
 const card=()=>[...host.querySelectorAll<HTMLButtonElement>('.delivery-actions button')].find(b=>b.textContent?.includes('核对本轮要求'))!;
 expect(card().textContent).not.toContain('另对照');
 await act(async()=>host.querySelector<HTMLButtonElement>('[aria-label="另对照一章"]')!.click());
 const option=[...host.querySelectorAll<HTMLButtonElement>('[role=option]')].find(b=>b.textContent==='一');
 await act(async()=>option!.click());
 if(variant==='换稿'){
   state.files=state.files.map(row=>row.path===filePath?{...row,hash:'later'}:row);
   await draw();
 }
 if(variant!=='对照'){
   expect(card().disabled).toBe(true);
   expect(card().textContent).toContain('清除对照章');
   expect(onRun).not.toHaveBeenCalled();
   return;
 }
 expect(card().textContent).toContain('另对照一');
 await act(async()=>card().click());
 expect(onRun).toHaveBeenCalledTimes(1);
 expect(onRun).toHaveBeenCalledWith(main,'chapter',1,'r',[main],undefined,expect.anything(),undefined,undefined,filePath);
 expect(host.querySelector('[aria-label="另对照一章"]')?.textContent).toContain('不添加');
});

it.each(['手改','漏选','已对照','换稿','排除','超长','相邻','缺少路径','未手改'])(
 '手改后的交付卡让作者主动重选交稿时的对照章 · %s', async variant => {
  const state=project(), main='manuscript/三.md', middle='manuscript/二.md';
  state.files=[filePath,middle,main].map(path=>({...state.files[0],path,bodyCharacters:30,
    hash:path===filePath && variant==='换稿'?'new':'current',
    textLength:path===filePath && variant==='超长'?48_000:30}));
  state.tasks=[{...state.tasks[0],id:'t',latestRunId:'r',links:[main]}];
  state.agentTasks=[{...state.agentTasks[1],id:'r',creativeTaskId:'t',changedFiles:[main],
    deliveryHashes:{[main]:variant==='未手改'?'current':'before'},readPaths:[filePath,middle],
    reviewAfter:{check:'full',adapter:'codex',effort:'high',interval:3,window:2,referenceHash:'current',
      referencePath:variant==='缺少路径'?undefined:variant==='相邻'?middle:filePath},
    materialChoices:variant==='排除'?[{kind:'manuscript',source:filePath,included:false} as never]:[]}];
  state.reviews=variant==='漏选'||variant==='已对照'?[{...readingFixture([main]),sourceWriterTaskId:'r',
    earlierReference:variant==='已对照'?filePath:undefined}]:[];
  if(variant==='已对照'){
    const report=state.reviews[0];
    report.sources.push({filePath,hash:'current',referenceOnly:true});
    const world=report.assessments!.find(row=>row.dimension==='world')!;
    world.evidence=[...world.evidence!,{filePath,quote:'她在门口撑开伞。'}];
  }
  const onRun=vi.fn();
  const draw=()=>act(async()=>root.render(createElement(ReviewPanel,{project:{...state},currentFile:main,
    agents:[{id:'codex',available:true,name:'测试'}],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',
    onRefresh:vi.fn(),onRun} as never)));
  await draw();
  const action=(text:string)=>[...host.querySelectorAll<HTMLButtonElement>('.delivery-actions button')]
    .find(b=>b.textContent?.includes(text));
  const choose=action('再选交稿时的对照章 · 一');
  if(variant!=='手改'&&variant!=='漏选'){
    expect(action('再选交稿时的对照章')).toBeUndefined();
    if(variant==='已对照')expect(action('我已读完，确认这版')).toBeDefined();
    return;
  }
  if(variant==='漏选')expect(action('我已读完，确认这版')).toBeDefined();
  expect(action('另对照一')).toBeUndefined();
  await act(async()=>choose!.click());
  expect(action('再选交稿时的对照章')).toBeUndefined();
  expect(onRun).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-label="另对照一章"]')?.textContent).toContain('一');
  await act(async()=>action('另对照一')!.click());
  expect(onRun).toHaveBeenCalledTimes(1);
  expect(onRun).toHaveBeenCalledWith(main,'chapter',1,'r',[main],undefined,expect.anything(),undefined,undefined,filePath);
  expect(host.querySelector('[aria-label="另对照一章"]')?.textContent).toContain('不添加');
});

it('交付只把当前章放在审改首屏，不截掉最后一条要求，作者对照与重新调用明确分开',async()=>{
 const state=project(),paths=[filePath,'manuscript/二.md','manuscript/三.md'];
 state.files=paths.map(path=>({...state.files[0],path}));
 state.tasks=paths.map((path,i)=>({...state.tasks[0],id:'t'+i,latestRunId:'r'+i,links:[path]}));
 const goal='保持她说话的口气。'+ '保留开头的两句。'.repeat(14)+'\n最后一件事是别把留白讲透。';
 state.agentTasks=paths.map((path,i)=>({...state.agentTasks[1],id:'r'+i,creativeTaskId:'t'+i,
   startedAt:'2026-12-'+(10+i),objective:i?'别的交付':goal,changedFiles:[path],deliveryHashes:{[path]:'current'}}));
 state.reviews=[readingFixture(paths)];
 const onRun=vi.fn();
 const props={project:state,currentFile:filePath,agents:[{id:'codex',available:true,name:'测试'}],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',onRefresh:vi.fn(),onRun};
 await act(async()=>root.render(createElement(ReviewPanel,props as never)));
 const matching=(name:string)=>[...host.querySelectorAll<HTMLButtonElement>('.delivery-list button')].find(b=>b.textContent?.includes(name));
 const front=()=>host.querySelector('.delivery-item');
 expect(host.querySelectorAll('.delivery-item')).toHaveLength(1);
 expect(front()?.querySelector('b')?.textContent).toBe('一');
 expect(front()?.textContent).toContain('未核对本轮要求');
 expect(front()?.textContent).not.toContain('别的交付');
 expect(matching('核对本轮要求')?.textContent).toContain('2 次');
 await act(async()=>matching('完整要求')!.click());
 expect(front()?.textContent).toContain(goal);
 await act(async()=>matching('由我自行审稿')!.click());
 expect(front()?.textContent).toContain('别把留白讲透');
 expect(front()?.textContent).toContain('不调用助手');
 expect(onRun).not.toHaveBeenCalled();
 await act(async()=>matching('再看看')!.click());
 await act(async()=>matching('其他交付')!.click());
 expect(host.querySelectorAll('.delivery-item')).toHaveLength(3);
 const opinions=[...host.querySelectorAll<HTMLButtonElement>('.review-switch button')].find(b=>b.textContent?.includes('意见'));
 await act(async()=>opinions!.click());
 expect(front()).toBeNull();
});

it('切换审改范围时保留同一报告区域供键盘和辅助功能定位，只展示当前选择的内容',async()=>{
 const book=project();
 const props={project:book,agents:[],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',onRefresh:vi.fn(),onRun:vi.fn()};
 await act(async()=>root.render(createElement(ReviewPanel,props as never)));
 const switches=()=>Array.from(host.querySelectorAll<HTMLButtonElement>('.review-switch button'));
 const pane=host.querySelector('[aria-label="当前审阅报告"]');
 expect(pane?.id).toBeTruthy();
 for(const [i,name] of [[2,'以前的审阅'],[1,'审稿意见'],[0,'当前审阅报告']] as const) {
   const trigger=switches()[i];
   await act(async()=>trigger.click());
   expect(trigger.getAttribute('aria-controls')).toBe(pane!.id);
   expect(host.querySelector('[aria-label="'+name+'"]')).toBe(pane);
   expect(trigger.getAttribute('aria-pressed')).toBe('true');
 }
});

it('交稿后的读者试读在审改页说明只读本章，不误称是改动附近或整章精读', async () => {
  const book = project();
  book.agentTasks = [{
    id: 'cold', role: 'observer', state: 'completed', scope: [filePath], snapshotHash: 'current',
    observation: 'selection', readingLens: 'reader', checkedWriterId: 'prior',
    startedAt: '2026-05', finalMessage: '读到这里有点迟疑。',
  }] as never;
  const props = {project: book, currentFile: filePath, agents: [], settings: DEFAULT_SETTINGS,
    actions: {}, adapter: 'codex', onRun: vi.fn(), onReadPassage: vi.fn()};
  await act(async () => root.render(createElement(ReviewPanel, props as never)));
  const item = host.querySelector('.passage-reading');
  expect(item?.textContent).toContain('读者试读');
  expect(item?.textContent).toContain('只读本章，未核对前文');
  expect(item?.textContent).not.toMatch(/改动附近|只读了局部|精读/);
});

it('历史报告和选段按时间只出现一次，可搜原问题、引文和两处各自的读法，跨书及现稿不入旧稿',async()=>{
 const book=project();
 const make=(id:string,time:string,extra:object={})=>({id,role:'observer',state:'completed',scope:[filePath],snapshotHash:'old',
   observation:'selection',startedAt:time,finalMessage:'读法 '+id,readingExcerpt:{start:0,end:2,quote:'落雪'},...extra});
 book.agentTasks=[
   make('q','2026-05',{readingQuestion:'是哪一部手机？'}),
   make('near','2026-03',{checkedExcerpts:[{start:1,end:3,quote:'明天',summary:'第一处的疑问'},{start:40,end:42,quote:'昨天',summary:'第二处的读法'}]}),
   make('last','2025-02',{readingQuestion:'另一种可能'}),
   make('new','2026-01',{snapshotHash:'current',readingQuestion:'新版问题'}),
   make('foreign','2026-09',{workId:'other',readingQuestion:'别部问题'})
 ] as never;
 book.reviews=Array.from({length:7},(_,i)=>({...readingFixture([filePath],'old','她把钥匙又装了回去。'),id:'r-'+i,taskId:'r'+i,createdAt:'2026-04-0'+(i+1),completedAt:'2026-04-0'+(i+1)+'T10:30:00Z',stale:true,summary:'全文摘要 '+i}));
 const onReadPassage=vi.fn();
 const props={project:book,currentFile:filePath,agents:[],settings:DEFAULT_SETTINGS,actions:{},adapter:'codex',onRun:vi.fn(),onReadPassage};
 await act(async()=>root.render(createElement(ReviewPanel,props as never)));
 const button=(name:string)=>[...host.querySelectorAll<HTMLButtonElement>('.review-switch button,.report-pager button')].find(b=>b.textContent===name)!;
 await act(async()=>button('历史报告').click());
 const area=()=>host.querySelector('.reading-records')!;
 const count=()=>area().querySelectorAll('.passage-reading,.review-report').length;
 const find=async(value:string)=>act(async()=>{
  const el=area().querySelector<HTMLInputElement>('.report-pager input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,value);
  el.dispatchEvent(new Event('input',{bubbles:true}));
 });
 for(const term of ['哪一部手机','读法 q','第二处的读法','昨天','另一种可能']){
   await find(term);
   expect(area().querySelectorAll('.passage-reading')).toHaveLength(1);
   expect(area().querySelector('.passage-reading')?.textContent).toContain(term);
   expect(area().querySelector('.passage-reading button')).toBeNull();
   expect(count()).toBe(1);
 }
 await find('钥匙又装');
 expect(area().querySelector('.matched-quote')?.textContent).toContain('当时的引句她把钥匙又装了回去。');
 expect(area().querySelector('.matched-quote button')).toBeNull();
 await find('落雪');
 expect(count()).toBe(2);
 for(const term of ['新版问题','别部问题']){
  await find(term);
  expect(count()).toBe(0);
 }
 await find('');
 expect(area().querySelector('.report-pager')?.textContent).toContain('1–5 / 10 份');
 expect(area().textContent).toContain('哪一部手机');
 expect(area().textContent).not.toContain('另一种可能');
 expect(count()).toBe(5);
 await act(async()=>button('下一页').click());
 expect(area().textContent).not.toContain('哪一部手机');
 expect(area().textContent).toContain('另一种可能');
 expect(count()).toBe(5);
 await act(async()=>button('上一页').click());
 expect(area().textContent).toContain('哪一部手机');
 const scope=async(name:string)=>{
  await act(async()=>area().querySelector<HTMLButtonElement>('.choice-trigger')!.click());
  const item=[...area().querySelectorAll<HTMLButtonElement>('[role=option]')].find(b=>b.textContent===name);
  await act(async()=>item!.click());
 };
 await scope('只看精读');
 expect(count()).toBe(5);
 expect(area().textContent).not.toContain('哪一部手机');
 await scope('试读与局部检查');
 expect(count()).toBe(3);
 expect(area().querySelector('.review-report')).toBeNull();
 await find('不可能出现的问题');
 expect(area().textContent).toContain('未找到报告');
 await find('');
 expect(count()).toBe(3);
 await scope('全部记录');
 expect(count()).toBe(5);
 expect(onReadPassage).not.toHaveBeenCalled();
});

it('新书审改不列 0/0 或空白的仅某章，能从空章去写，移走最后一章后仍能创建和回看',async()=>{
 const book=project();
 book.manuscriptStats.draftedChapterCount=0;
 book.files[0].bodyCharacters=0;
 const onOpen=vi.fn(),onNewChapter=vi.fn(),onRun=vi.fn();
 const draw=()=>act(async()=>root.render(createElement(ReviewPanel,{project:{...book},settings:DEFAULT_SETTINGS,actions:{},agents:[],adapter:'codex',onOpen,onNewChapter,onRun} as never)));
 await draw();
 expect(host.querySelector('header')?.textContent).not.toMatch(/0\s*\/\s*0/);
 expect(host.textContent).toContain('选段提问');
 const action=(name:string)=>[...host.querySelectorAll('button')].find(item=>item.textContent===name)!;
 await act(async()=>action('去写一').click());
 expect(onOpen).toHaveBeenCalledWith(filePath);
 book.files=[];
 await draw();
 expect(host.querySelector('.review-switch input')).toBeNull();
 await act(async()=>action('新建正文章节').click());
 expect(onNewChapter).toHaveBeenCalledOnce();
 await act(async()=>action('历史报告').click());
 expect(host.textContent).toContain('还没有往期审阅记录');
 expect(onRun).not.toHaveBeenCalled();
});

it('首页可收起并立即撤销便签，未回执时不把旧要求带入助手，切换作品不显示旧撤销', async () => {
  const book = project(),
    note = '先看一眼身后的灯。';
  const work = book.manifest.works[0];
  work.nextNote = note;
  book.manuscriptStats.planVersion = 'initial';
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  const onWriter = vi.fn();
  let resolve!: (project: ProjectState) => void;
  const api = vi.fn(
    () =>
      new Promise<ProjectState>((r) => {
        resolve = r;
      })
  );
  window.workbench = { updateWritingPlan: api } as never;
  const draw = () =>
    root.render(createElement(WritingHome, { project: book, refresh: async () => draw(), onWriter } as never));
  await act(async () => draw());
  await act(async () => button('这条写完了')!.click());
  expect(button('带着便签续写')?.disabled).toBe(true);
  expect(button('停笔便签与计划')?.disabled).toBe(true);
  expect(api).toHaveBeenCalledWith(
    expect.objectContaining({
      projectRoot: 'test',
      workId: 'one',
      action: 'finish-note',
      expectedPlan: 'initial',
      nextNote: note,
    })
  );
  work.nextNote = undefined;
  book.manuscriptStats.planVersion = 'finished';
  await act(async () => resolve(book));
  expect(host.textContent).not.toContain(note);
  expect(button('带着便签续写')).toBeUndefined();
  await act(async () => button('撤销收起')!.click());
  expect(api).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: 'restore-note', expectedPlan: 'finished', nextNote: note })
  );
  work.nextNote = note;
  book.manuscriptStats.planVersion = 'again';
  await act(async () => resolve(book));
  expect(host.textContent).toContain(note);
  expect(button('带着便签续写')?.disabled).toBe(false);
  await act(async () => button('这条写完了')!.click());
  work.nextNote = undefined;
  book.manuscriptStats.planVersion = 'finished';
  await act(async () => resolve(book));
  expect(button('撤销收起')).toBeDefined();
  book.manifest.projectId = 'b';
  await act(async () => draw());
  expect(button('撤销收起')).toBeUndefined();
  expect(onWriter).not.toHaveBeenCalled();
});
it('便签写入失败会保留原句并允许重试', async () => {
  const book = project();
  book.manifest.works[0].nextNote = '保留的便签';
  window.workbench = {
    updateWritingPlan: vi.fn(async () => {
      throw new Error('写作计划已更新。');
    }),
  } as never;
  await act(async () => root.render(createElement(WritingHome, { project: book } as never)));
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('这条写完了'))!;
  await act(async () => button.click());
  expect(host.querySelector('[role=alert]')?.textContent).toContain('写作计划已更新');
  expect(host.textContent).toContain('保留的便签');
  expect(button.disabled).toBe(false);
});

it('原章移走后，审改历史只保留旧引文和取舍。不能定位同名章、复查或把旧决定带到当前稿', async () => {
  const book = project();
  const report = readingFixture([filePath], 'current', '旧章用语');
  book.reviews = [
    { ...report, stale: true, sourceRemoved: true, removedSources: [filePath], summary: '移走前的评语' },
  ];
  book.archivedComments = [
    {
      id: 'old',
      summary: '旧章的评语',
      suggestedAction: '读到这里先停一停',
      anchor: { filePath, quote: '旧章用语' },
      createdAt: '2026-10-10',
      messages: [{ source: 'author', body: '仍然保留' }],
    },
  ] as never;
  const onRun = vi.fn(),
    onOpen = vi.fn(),
    onReturn = vi.fn();
  await act(async () =>
    root.render(
      createElement(ReviewPanel, {
        project: book,
        currentFile: filePath,
        settings: DEFAULT_SETTINGS,
        agents: [],
        adapter: 'codex',
        actions: {},
        onRun,
        onOpen,
        onReturn,
      } as never)
    )
  );
  const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name);
  const records = () => host.querySelector('.reading-records')!;
  expect(button('意见 · 0 待处理')).toBeTruthy();
  await act(async () => button('历史报告')!.click());
  const local = host.querySelector<HTMLInputElement>('.review-switch input')!;
  if (local.checked) await act(async () => local.click());
  await act(async () => button('原稿已移走 · 1 条意见')!.click());
  expect(records().textContent).toContain('仍然保留');
  expect(records().textContent).toContain('移走前的评语');
  expect(records().textContent).not.toMatch(/用当前稿再读|按原范围|一起复查|回到正文|退回修改/);
  expect(records().querySelector('.review-source-list button:not(:disabled)')).toBeNull();
  await act(async () => local.click());
  expect(records().textContent).not.toMatch(/旧章|移走前|仍然保留/);
  for (const callback of [onRun, onOpen, onReturn]) expect(callback).not.toHaveBeenCalled();
});
it('任务只剩部分有效链接时，先重新关联，不从重试唤起旧委托', async () => {
  const book = project();
  book.tasks = [
    {
      ...book.tasks[0],
      latestRunId: 'a',
      kind: 'revision',
      status: 'blocked',
      priority: 'normal',
      assignee: 'writer',
      removedLinks: ['manuscript/移走.md'],
      writePaths: [],
      readPaths: [],
    },
  ];
  const onPrepare = vi.fn(),
    onRetry = vi.fn();
  await act(async () =>
    root.render(
      createElement(TasksPanel, { project: book, currentFile: filePath, onPrepare, onRetry } as never)
    )
  );
  const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name);
  expect(host.textContent).not.toMatch(/准备执行|检查后重试/);
  await act(async () => button('重新关联')!.click());
  expect(document.body.textContent).toContain('按所选文件重新关联');
  expect(document.body.textContent).toContain('不会自动换成同名稿');
  expect(onPrepare).not.toHaveBeenCalled();
  expect(onRetry).not.toHaveBeenCalled();
});

it('历史稿盲读先记选择后揭晓，不写正文，不显示批注，换版本立即退出', async () => {
  window.sessionStorage.clear();
  const onRestore = vi.fn();
  const buffer = {
    projectRoot: 'root',
    path: filePath,
    content: '门外传来一个声音。<!--新批注-->',
    savedContent: '门外传来一个声音。<!--新批注-->',
    diskHash: 'new',
    version: 1,
    state: 'saved' as const,
  };
  const entry = {
    path: filePath,
    id: 'a',
    createdAt: '2026-12-15',
    reason: 'before-writer',
    size: 10,
    contentHash: 'old',
  };
  window.workbench = {
    listRecovery: async () => [entry],
    restoreRecovery: async () => ({ path: filePath, content: '有人敲门。<!--旧批注-->', hash: 'new' }),
  } as unknown as WorkbenchApi;
  const props = { buffer, locked: false, onRestore, onClose: vi.fn() };
  await act(async () => root.render(createElement(RecoveryDialog, props)));
  const button = (text: string) =>
    [...modal().querySelectorAll('button')].find((b) => b.textContent === text);
  const press = (text: string) => act(async () => button(text)!.click());
  await press('匿名读两稿');
  expect(modal().textContent).not.toMatch(/新批注|旧批注|当前稿|备份稿|揭晓来源/);
  expect(modal().textContent).toContain('有人敲门。');
  expect(modal().textContent).toContain('门外传来一个声音。');
  await press('记录偏好');
  await press('各有所长');
  await press('保存首次判断');
  const state = window.sessionStorage.getItem(window.sessionStorage.key(0)!)!;
  expect(state).not.toMatch(/敲门|门外|root/);
  expect(JSON.parse(state)).toMatchObject({ source: 'author' });
  expect(Object.values(JSON.parse(state).votes)).toMatchObject([{ choice: 'mixed', seen: true }]);
  expect(modal().textContent).not.toMatch(/当前稿|备份稿/);
  await press('揭晓来源');
  expect(modal().textContent).toContain('备份稿');
  await press('返回列表');
  await press('匿名读两稿');
  expect(button('保存首次判断')).toBeUndefined();
  expect(modal().textContent).toContain('已选「各有所长」');
  await act(async () =>
    root.render(createElement(RecoveryDialog, { ...props, buffer: { ...buffer, version: 2 } }))
  );
  expect(modal().textContent).toContain('当前稿有变化');
  expect(modal().textContent).not.toContain('有人敲门。');
  expect(onRestore).not.toHaveBeenCalled();
  window.sessionStorage.clear();
});
