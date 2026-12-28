// @vitest-environment jsdom
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { undo } from '@codemirror/commands';
import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readingFixture } from './reading-fixture';
import App from '../src/App';
import { createBrowserWorkbench } from '../src/browser-workbench';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import type { AgentTaskRecord, ProjectState, WorkbenchApi } from '../src/shared/types';

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement('div');
  host.id = 'root';
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

it.each(['普通','对照','旧版'])('从报告自己改原句，保存后保留原意见、原对照与返回路径 · %s', async variant => {
  const {api,write,state,paths,material}=await fixture(3,0,1);
  const path=paths[2],note=state.comments[0],report=readingFixture([path],'fixture-2','单元测试');
  if(variant!=='普通'){
    report.earlierReference=paths[0];
    report.sources.push({filePath:paths[0],hash:variant==='旧版'?'before':'fixture-0',referenceOnly:true});
    report.assessments?.find(a=>a.dimension==='world')?.evidence.push({filePath:paths[0],quote:'单元测试'});
  }
  report.status='findings';
  report.commentIds=[note.id];
  state.reviews=[report];
  state.comments=[{...note,taskId:report.taskId,status:'accepted',version:'current',
    anchor:{...note.anchor,filePath:path,quote:'单元测试',start:0,end:4,snapshotHash:'fixture-2'}}];
  const content='新稿'+material.slice(4);
  const {createHash}=await import('node:crypto');
  const hash=createHash('sha256').update(content).digest('hex');
  let changed=false;
  write.mockImplementation(async request=>{
    changed=true;
    return {path,content:request.content,hash,size:content.length,modifiedAt:'2'};
  });
  api.syncProject=vi.fn(async()=>({state:changed?{...state,
    files:state.files.map(file=>file.path===path?{...file,hash}:file),
    comments:[{...state.comments[0],version:'needs-review' as const}],
    reviews:[{...report,stale:true}]}:state,version:changed?'fresh':'old'}));
  vi.mocked(api.runObserver).mockResolvedValue({id:'again',role:'observer',state:'running'} as AgentTaskRecord);
  vi.spyOn(api,'listAgents').mockResolvedValue([{id:'codex',name:'Codex',available:true} as never]);
  await act(async()=>root.render(<App />));
  await clickAt('.rail nav button','审改');
  await clickAt('[data-comment] button','我来改');
  const nav=()=>host.querySelector('.chapter-nav')?.textContent;
  expect(nav()).toContain('返回审阅处');
  expect(nav()).not.toContain('复查刚改');
  const view=editor();
  await act(async()=>view.dispatch({changes:{from:0,to:4,insert:'新稿'},userEvent:'input.type'}));
  expect(nav()).not.toContain('复查刚改');
  await key(view.contentDOM,'s',{metaKey:true});
  expect(write).toHaveBeenCalledTimes(1);
  expect(nav()).not.toContain('复查刚改');
  vi.mocked(api.readFile).mockResolvedValue({path,content,hash,size:content.length,modifiedAt:'2'});
  // The filesystem watcher and window focus both refresh the on-disk opinion.
  await act(async()=>{window.dispatchEvent(new Event('focus'))});
  expect(nav()).toContain('返回审阅处');
  expect(nav()).toContain('复查刚改的一处');
  expect(api.runObserver).not.toHaveBeenCalled();
  if(variant==='对照')expect(nav()).toContain('对照第1章');
  if(variant==='旧版')expect(nav()).toContain('不带原对照');
  const detail=variant==='旧版'?' · 不带原对照':variant==='对照'?' · 对照第1章':'';
  await clickAt('.chapter-nav button','复查刚改的一处'+detail+' · 最多 2 次');
  await act(async()=>{await new Promise(r=>setTimeout(r,20))});
  expect(api.runObserver).toHaveBeenCalledTimes(1);
  expect(api.runObserver).toHaveBeenCalledWith(expect.objectContaining({
    mode:'review',snapshot:expect.objectContaining({filePath:path,hash,content}),
    recheckPins:[expect.objectContaining({id:note.id,hash:'fixture-2'})],
  }));
  const request=vi.mocked(api.runObserver).mock.calls[0][0];
  if(variant==='对照'){
    expect(request.earlierReference).toBe(paths[0]);
    expect(request.referenceHashes).toEqual({[paths[0]]:'fixture-0',[paths[1]]:'fixture-1'});
    expect(request.expectedHashes).toEqual({[path]:hash});
  }else expect(request.earlierReference).toBeUndefined();
});

async function fixture(count = 3, runs = 30, comments = 12) {
  const demo = createBrowserWorkbench();
  const state: ProjectState = await demo.openProject('test');
  const material = '单元测试'.repeat(750);
  const paths = Array.from({ length: count }, (_, i) => 'manuscript/第' + (i + 1) + '章.md');
  const last = paths[count - 1];
  let reads = 0,
    layers = 0;
  const row = state.files.find((file) => file.category === 'manuscript')!;
  state.files = paths.map((path, index) => ({
    ...row,
    path,
    name: path.slice(11),
    hash: 'fixture-' + index,
    size: 9000,
    bodyCharacters: material.length,
    get category() {
      layers++;
      return 'manuscript' as const;
    },
  }));
  state.continueCard.lastFile = last;
  state.manuscriptStats = {
    ...state.manuscriptStats,
    totalCharacters: material.length * count,
    draftedChapterCount: count,
  };
  state.tasks = [];
  state.facts = [];
  state.reviews = [];
  state.agentTasks = Array.from(
    { length: runs },
    (_, i) =>
      ({
        id: 't' + i,
        get state() {
          reads++;
          return 'cancelled';
        },
        adapterId: 'codex',
        role: 'writer',
        startedAt: String(i).padStart(6, '0'),
        endedAt: String(i + 1).padStart(6, '0'),
        changedFiles: [],
        objective: '夹具',
        scope: [paths[i % count]],
        completionCriteria: [],
        startHashes: {},
      } as AgentTaskRecord)
  );
  const sample = state.comments[0];
  state.comments = Array.from({ length: comments }, (_, i) => ({
    ...sample,
    id: 'c' + i,
    status: 'rejected',
    anchor: { ...sample.anchor, filePath: paths[i % count] },
    version: 'historical',
  }));
  const write = vi.fn();
  const settings = {
    ...DEFAULT_SETTINGS,
    autosave: { ...DEFAULT_SETTINGS.autosave, enabled: false, saveOnBlur: false },
  };
  const api = {
    ...demo,
    platform: 'darwin',
    getSettings: async () => settings,
    getRecentProject: async () => null,
    readFile: vi.fn(async (path: string) => ({
      path,
      content: material,
      hash: state.files.find((f) => f.path === path)!.hash!,
      modifiedAt: '1',
      size: 9000,
    })),
    writeFile: write,
    runAgent: vi.fn(),
    runObserver: vi.fn(),
    resumeSession: async () => ({
      project: state,
      activePath: last,
      observer: { active: false, count: 0, budget: 40 },
    }),
  } as unknown as WorkbenchApi;
  vi.stubGlobal('workbench', api);
  return {
    api,
    write,
    paths,
    material,
    state,
    traffic: () => ({ runs: reads, files: layers }),
    reset: () => {
      reads = layers = 0;
    },
  };
}
const editor = () => EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-content')!)!;
const key = async (target: Element, key: string, extra: KeyboardEventInit = {}) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...extra }));
  });
it('挂载完整工作台。长篇手写不会刷新历史任务或反复遍历整本目录', async () => {
  const large = process.env.XUZHOU_RENDER_BENCH === '1';
  const book = await fixture(large ? 1000 : 340, large ? 6000 : 2500, large ? 25000 : 10000);
  const frames: number[] = [];
  const start = performance.now();
  await act(async () =>
    root.render(
      <Profiler id="whole" onRender={(_id, _phase, duration) => frames.push(duration)}>
        <App />
      </Profiler>
    )
  );
  const mounted = performance.now() - start;
  const view = editor();
  expect(view.state.doc.length).toBe(3000);
  const top = host.querySelector('.file-tree-row');
  const count = host.querySelectorAll('.file-tree-row').length;
  book.reset();
  frames.length = 0;
  for (let i = 0; i < 12; i++) {
    await act(async () =>
      view.dispatch({ changes: { from: view.state.doc.length, insert: '0' }, userEvent: 'input.type' })
    );
  }
  const lookups = book.traffic();
  if (process.env.XUZHOU_RENDER_BENCH)
    console.info(
      '整窗渲染夹具',
      JSON.stringify({
        rows: count,
        mounted: Math.round(mounted),
        render: frames.map((n) => Math.round(n * 10) / 10),
        lookups,
      })
    );
  expect(lookups.runs).toBeLessThan(120);
  expect(lookups.files).toBeLessThan(100);
  expect(count).toBeLessThanOrEqual(50);
  expect(top).not.toBeNull();
  expect(view.state.doc.length).toBe(3012);
  expect(editor()).toBe(view);
  expect(host.querySelector('.file-tree-row')).toBe(top);
  expect(book.api.runAgent).not.toHaveBeenCalled();
  expect(book.api.runObserver).not.toHaveBeenCalled();
  expect(book.write).not.toHaveBeenCalled();
}, 20000);
it('从正文进入内部查找，第一次 Esc 返回写作，第二次退出专注，隐藏侧栏不可聚焦', async () => {
  const book = await fixture();
  await act(async () => root.render(<App />));
  const view = editor();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="切换专注写作"]')!.click());
  const aside = host.querySelector<HTMLElement>('.project-sidebar')!;
  expect(aside.hidden).toBe(true);
  await key(view.contentDOM, 'f', { metaKey: true });
  const input = host.querySelector<HTMLInputElement>('input[aria-label="文内查找"]')!;
  expect(document.activeElement).toBe(input);
  await key(input, 'Escape', { isComposing: true });
  expect(document.activeElement).toBe(input);
  await key(input, 'Escape');
  expect(aside.hidden).toBe(true);
  expect(view.hasFocus).toBe(true);
  await key(view.contentDOM, 'Escape');
  expect(aside.hidden).toBe(false);
  expect(book.write).not.toHaveBeenCalled();
});

const clickAt = async (selector: string, match?: string) => {
  const target = [...host.querySelectorAll<HTMLButtonElement>(selector)].find(
    (button) => !match || button.textContent?.trim() === match
  );
  expect(target, selector + ' ' + match).toBeDefined();
  await act(async () => target!.click());
};
const typeIn = async (field: HTMLTextAreaElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const objective = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="这次的创作意图"]')!;
it('长目录随正在写的章节展开，跨组跳转或折叠不会指错文件，也不会引入整组删除', async () => {
  const { api, paths } = await fixture(120);
  await act(async () => root.render(<App />));
  const here = () => host.querySelector('.file-tree-row [aria-current="page"]')?.getAttribute('title');
  expect(here()).toBe(paths.at(-1));
  expect(host.querySelectorAll('.file-range>button')).toHaveLength(3);
  expect(host.querySelector('.file-range>.file-delete')).toBeNull();
  await clickAt('.file-range>button');
  await clickAt('.file-tree-row [title="' + paths[49] + '"]');
  expect(here()).toBe(paths[49]);
  await clickAt('.chapter-nav button', '下一章');
  expect(here()).toBe(paths[50]);
  expect(api.readFile).toHaveBeenLastCalledWith(paths[50], expect.anything());
  await clickAt('.file-range:nth-of-type(2)>button');
  expect(here()).toBeFalsy();
  await clickAt('.chapter-nav button', '下一章');
  expect(here()).toBe(paths[51]);
  expect(api.runAgent).not.toHaveBeenCalled();
});
it('首次打开才挂载助手，切到评论、返回和收起后仍保留未发送的创作意图', async () => {
  await fixture();
  await act(async () => root.render(<App />));
  expect(objective()).toBeNull();
  await clickAt('.statusbar button', '写作助手');
  await typeIn(objective(), '测试输入');
  await clickAt('.right-tabs button:first-child');
  expect(objective().value).toBe('测试输入');
  await clickAt('.right-tabs button', '助手');
  await clickAt('[aria-label="收起助手"]');
  await clickAt('.statusbar button', '写作助手');
  expect(objective().value).toBe('测试输入');
});

it('换章后仅可显式找回原章未发送的文字，换助手或进入联网问题时不会夹带旧稿和权限', async () => {
  const { api, paths } = await fixture();
  await act(async () => root.render(<App />));
  const role = async (name: string) => {
    await clickAt('button[aria-label="想做什么"]');
    await clickAt('[role="option"]', name);
  };
  const drawer = () => host.querySelector('.unsent-drawer');
  const openAt = (index: number) => clickAt('.file-tree-row [title="' + paths[index] + '"]');
  await clickAt('.statusbar button', '写作助手');
  await clickAt('button[aria-label="写作方式"]');
  await clickAt('[role="option"]', '精简');
  await typeIn(objective(), '仅在最后一章收短');
  expect(drawer()).toBeNull();
  await openAt(0);
  expect(drawer()).toBeNull();
  expect(objective().value).toBe('');
  await typeIn(objective(), '第一章不使用');
  await openAt(2);
  expect(objective().value).toBe('');
  expect(drawer()?.textContent).toContain('精简');
  expect(drawer()?.textContent).not.toContain('第一章不使用');
  expect(host.querySelector('[aria-label="写作方式"]')?.textContent).toBe('接着写');
  await role('整理资料');
  expect(drawer()).toBeNull();
  await typeIn(objective(), '不公开的核对意图');
  await clickAt('.network-task-toggle input');
  const query = () => host.querySelector<HTMLTextAreaElement>('[aria-label="可公开检索的问题"]');
  expect(query()?.value).toBe('');
  expect(drawer()).toBeNull();
  await typeIn(query()!, '这句公开问题不暂存');
  await role('帮我写');
  expect(objective().value).toBe('');
  await clickAt('.unsent-drawer summary');
  await clickAt('.unsent-drawer button', '填入创作意图');
  expect(objective().value).toBe('仅在最后一章收短');
  expect(drawer()).toBeNull();
  await role('整理资料');
  expect(query()).toBeNull();
  expect(drawer()?.textContent).toContain('不公开的核对意图');
  expect(drawer()?.textContent).not.toContain('这句公开问题');
  expect(JSON.stringify(localStorage)).not.toMatch(/第一章不使用|仅在最后一章收短|不公开的核对意图/);
  expect(api.runAgent).not.toHaveBeenCalled();
});

it('回到桌面时漏掉的整稿替换会刷新正文，已打开的文档不会无条件重读', async () => {
  const { state, api, paths } = await fixture();
  const current = paths.at(-1)!;
  const next = {
    ...state,
    files: state.files.map((row) => (row.path === current ? { ...row, hash: 'new-on-disk' } : row)),
  };
  api.syncProject = vi.fn(async () => ({ state: next, version: 'new' }));
  await act(async () => root.render(<App />));
  vi.mocked(api.readFile).mockResolvedValue({
    path: current,
    hash: 'new-on-disk',
    content: '已核实的磁盘内容',
    modifiedAt: '2',
    size: 27,
  });
  const signal = async () =>
    act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
  await signal();
  expect(api.syncProject).toHaveBeenCalledTimes(1);
  expect(editor().state.doc.toString()).toBe('已核实的磁盘内容');
  await signal();
  expect(api.readFile).toHaveBeenCalledTimes(2);
  expect(api.writeFile).not.toHaveBeenCalled();
});

it('工作台保存失败可看见重试，手动重试成功后清掉丢稿警示，不吞掉其他保存警告', async () => {
  const book = await fixture();
  const recovery = vi.spyOn(book.api, 'createRecovery').mockResolvedValue();
  await act(async () => root.render(<App />));
  const view = editor();
  const type = async () =>
    act(async () =>
      view.dispatch({ changes: { from: view.state.doc.length, insert: '0' }, userEvent: 'input.type' })
    );
  book.write
    .mockRejectedValueOnce(Error('EROFS'))
    .mockImplementationOnce(async ({ path, content }) => ({ path, content, hash: 'new' }))
    .mockImplementationOnce(async ({ path, content }) => ({
      path,
      content,
      hash: 'next',
      warning: '位置记录暂时不可用',
    }));
  await type();
  await key(view.contentDOM, 's', { metaKey: true });
  expect(host.querySelector('.toast.error')?.textContent).toContain('只可读取');
  expect(host.querySelector('.save-state')?.textContent).toContain('可重试');
  expect(recovery).toHaveBeenCalledWith(
    expect.objectContaining({ reason: 'save-failed', content: book.material + '0' })
  );
  expect(editor()).toBe(view);
  await clickAt('button[aria-label="重试保存"]');
  expect(host.querySelector('.toast.error')).toBeNull();
  expect(host.querySelector('.save-state')?.textContent).toBe('已保存');
  await type();
  await key(view.contentDOM, 's', { metaKey: true });
  expect(host.querySelector('.toast.error')?.textContent).toContain('位置记录暂时不可用');
  expect(host.querySelector('.save-state')?.textContent).toBe('已保存');
  expect(view.state.doc.toString()).toBe(book.material + '00');
});

it('整窗从联合审读跳到前章再返回，准备作者退改只锁定主章，换章后仅能找回要求', async () => {
  const { api, paths, state } = await fixture(3, 0, 0);
  const report = readingFixture([paths[1], paths[2]], 'current', '单元测试');
  report.sources.forEach((row, i) => (row.hash = 'fixture-' + (i + 1)));
  state.reviews = [report];
  await act(async () => root.render(<App />));
  const here = () => host.querySelector('.file-tree-row [aria-current="page"]')?.getAttribute('title');
  const only = () => host.querySelector<HTMLInputElement>('.review-switch input')!;
  await clickAt('.rail nav button', '审改');
  await clickAt('.review-switch input');
  expect(only().checked).toBe(true);
  expect(host.querySelector('.review-report-heading h3')?.textContent).toContain('联合审读 · 第2章、第3章');
  const fold = '.review-assessments > .disclosure-trigger';
  expect(host.querySelector(fold)?.getAttribute('aria-expanded')).toBe('false');
  await clickAt(fold);
  await clickAt('.review-assessments .disclosure > .disclosure-trigger');
  expect(host.querySelector('.review-assessments [data-evidence]')?.closest('[hidden]')).toBeNull();
  await clickAt('.review-assessments [data-evidence] button');
  expect(here()).toBe(paths[1]);
  await clickAt('button', '返回审阅处');
  expect(only().checked).toBe(true);
  expect(only().parentElement?.textContent).toContain('第3章');
  expect(host.querySelector('.statusbar')?.textContent).not.toContain('本章');
  expect(host.querySelector('.review-hint')?.textContent).toMatch(/第3章.*3,?000 字/);
  expect(host.querySelector('.statusbar')?.textContent).toContain('全书');
  expect(api.readFile).toHaveBeenLastCalledWith(paths[2], expect.anything());
  expect(document.activeElement).toBe(host.querySelector('.review-assessments [data-evidence] button'));
  expect(host.querySelector(fold)?.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement?.closest('[hidden]')).toBeNull();
  await clickAt(fold);
  expect(host.querySelector(fold)?.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('.review-assessments [data-evidence]')?.closest('[hidden]')).not.toBeNull();
  await clickAt('.review-report button', '读起来不对，退回改稿');
  const form = document.querySelector<HTMLFormElement>('form.author-revision')!;
  await typeIn(form.querySelector('textarea')!, '只改第三章第一个样本');
  await act(async () => form.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
  expect(here()).toBe(paths[2]);
  expect(objective().value).toBe('只改第三章第一个样本');
  expect(host.querySelector('.writer-chapter-scope')?.textContent).toContain('只改 第3章');
  expect(host.querySelector('.writer-chapter-scope')?.textContent).not.toContain('第2章');
  expect(host.querySelector('[aria-label="写作方式"]')?.textContent).toBe('按意见改稿');
  const open = (index: number) => clickAt('.file-tree-row [title="' + paths[index] + '"]');
  await open(0);
  expect(objective().value).toBe('');
  expect(host.querySelector('.unsent-drawer')).toBeNull();
  await open(2);
  expect(host.querySelector('.unsent-drawer')?.textContent).toContain('按意见改稿');
  expect(host.querySelector('[aria-label="写作方式"]')?.textContent).toBe('接着写');
  await clickAt('.unsent-drawer summary');
  await clickAt('.unsent-drawer button', '填入创作意图');
  expect(objective().value).toBe('只改第三章第一个样本');
  expect(host.querySelector('.writer-chapter-scope button')).not.toBeNull();
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(api.runObserver).not.toHaveBeenCalled();
});

it('从最近写作直达这一轮留下的旧线索和已存记录，可回到全书。只读对照不重新调用助手', async () => {
  const { state, paths, api } = await fixture(3, 2, 0);
  const path = paths[2];
  const note = (observation: string) => ({ path, quote: '单元测试', observation });
  state.agentTasks[0] = {
    ...state.agentTasks[0],
    state: 'completed',
    notes: [note('其他轮次的线索')],
    deliveryHashes: { [path]: 'fixture-2' },
  };
  state.agentTasks[1] = {
    ...state.agentTasks[1],
    state: 'completed',
    notes: [note('本次的线索'), note('已取舍')],
    deliveryHashes: { [path]: 'previous' },
  };
  state.facts = [
    {
      id: 'selected',
      category: 'character',
      statement: '本轮已存记录',
      subject: '样本',
      sourceNote: 't1/1',
      status: 'author-confirmed',
      evidence: [],
      updatedAt: 'time',
    },
    {
      id: 'manual',
      category: 'character',
      statement: '独立手记',
      subject: '样本',
      status: 'author-confirmed',
      evidence: [],
      updatedAt: 'time',
    },
  ];
  await act(async () => root.render(<App />));
  await clickAt('.statusbar button', '写作助手');
  await clickAt('.agent-record button', '查看故事资料 · 本轮提出 2 条线索');
  const panel = () => host.querySelector('.story-page')!.textContent!;
  expect(panel()).toContain('只看这次写作');
  expect(panel()).toContain('本次的线索');
  expect(panel()).toContain('本轮已存记录');
  expect(panel()).not.toContain('独立手记');
  expect(panel()).not.toContain('其他轮次的线索');
  expect(panel()).not.toContain('已取舍');
  await clickAt('.story-suggestions button', '对照现稿');
  expect(document.querySelector('.clue-preview')?.textContent).toContain('多处相同');
  await act(async () =>
    document.querySelector<HTMLButtonElement>('.story-form .modal-actions button')!.click()
  );
  await clickAt('.story-run-filter button', '查看全部记录');
  expect(panel()).toContain('其他轮次的线索');
  expect(panel()).toContain('独立手记');
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(api.runObserver).not.toHaveBeenCalled();
});

it('助手三个页签共享一个 Tab 停靠点。方向键和首尾键切换，折叠后可继续在原稿用键盘写作', async () => {
  const { api } = await fixture();
  await act(async () => root.render(<App />));
  await clickAt('.statusbar button', '写作助手');
  const tabs = () => Array.from(host.querySelectorAll<HTMLButtonElement>('.right-tabs [role=tab]'));
  expect(tabs()).toHaveLength(3);
  const selected = (i: number) => {
    const control = tabs()[i];
    expect(document.activeElement).toBe(control);
    expect(control.getAttribute('aria-selected')).toBe('true');
    expect(tabs().filter((item) => item.tabIndex === 0)).toEqual([control]);
    expect(document.getElementById(control.getAttribute('aria-controls')!)?.hidden).toBe(false);
    expect(host.querySelectorAll('.right-panel [role=tabpanel]:not([hidden])')).toHaveLength(1);
  };
  selected(1);
  await typeIn(objective(), '还在考虑这一句怎么说');
  await key(tabs()[1], 'ArrowRight');
  selected(2);
  await key(tabs()[2], 'ArrowRight');
  selected(0);
  await key(tabs()[0], 'End');
  selected(2);
  await key(tabs()[2], 'Home');
  selected(0);
  await key(tabs()[0], 'ArrowLeft');
  selected(2);
  await key(tabs()[2], 'ArrowLeft');
  selected(1);
  expect(objective().value).toBe('还在考虑这一句怎么说');
  await key(tabs()[1], 'Escape');
  expect(host.querySelector<HTMLElement>('.right-panel')!.hidden).toBe(true);
  expect(document.activeElement).toBe(host.querySelector('.cm-content'));
  expect(api.runAgent).not.toHaveBeenCalled();
});

it('系统组合键不折叠目录，输入法选字和重复键不会发起创作任务', async () => {
  const { api } = await fixture();
  await act(async () => root.render(<App />));
  const tree = host.querySelector<HTMLElement>('.project-sidebar')!;
  const visible = !tree.hidden;
  await key(editor().contentDOM, 'b', { metaKey: true, ctrlKey: true });
  expect(!tree.hidden).toBe(visible);
  await key(editor().contentDOM, 'b', { ctrlKey: true });
  expect(!tree.hidden).toBe(!visible);
  await clickAt('.statusbar button', '写作助手');
  await typeIn(objective(), '不要在选字时意外发出。');
  for (const more of [
    { repeat: true },
    { ctrlKey: true },
    { shiftKey: true },
    { altKey: true },
    { isComposing: true },
  ]) {
    const press = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      metaKey: true,
      ...more,
    });
    await act(async () => {
      objective().dispatchEvent(press);
    });
    expect(press.defaultPrevented).toBe(false);
  }
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(objective().value).toBe('不要在选字时意外发出。');
});
it('助手面板可直接检查模型、重试保存并回到原指令，不挪动文稿、清空选区或自动发起任务', async () => {
  const { api } = await fixture();
  const request = vi.spyOn(api, 'updateSettings').mockRejectedValueOnce(new Error('只读，稍后重试'));
  await act(async () => root.render(<App />));
  const view = editor();
  await act(async () => view.dispatch({ selection: { anchor: 34, head: 42 } }));
  await clickAt('.statusbar button', '写作助手');
  await typeIn(objective(), '只改这一句话，留下转折。');
  const trigger = [...host.querySelectorAll<HTMLButtonElement>('.agent-compose button')].find(
    (b) => b.textContent === '模型设置'
  )!;
  trigger.focus();
  await act(async () => trigger.click());
  const modal = () => document.querySelector<HTMLElement>('[role=dialog][aria-label="模型与连接"]');
  expect(modal()).toBeTruthy();
  const input = () => modal()!.querySelector<HTMLInputElement>('input[aria-label="写作模型"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), 'new-model');
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => modal()!.querySelector<HTMLButtonElement>('.agent-model-settings .primary')!.click());
  expect(modal()?.querySelector('[role=alert]')?.textContent).toContain('只读');
  expect(input().value).toBe('new-model');
  await act(async () => modal()!.querySelector<HTMLButtonElement>('.agent-model-settings .primary')!.click());
  expect(request).toHaveBeenLastCalledWith({
    agents: { ...DEFAULT_SETTINGS.agents, codexWriterModel: 'new-model' },
  });
  expect(modal()).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(editor()).toBe(view);
  expect(view.state.selection.main).toMatchObject({ from: 34, to: 42 });
  expect(objective().value).toBe('只改这一句话，留下转折。');
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(api.runObserver).not.toHaveBeenCalled();
});

it('未连接时从评论和审改可原地检查，恢复后仍在刚才的页面', async () => {
  const { api } = await fixture();
  await act(async () => root.render(<App />));
  await clickAt('button[aria-label="查看本章意见"]');
  expect(host.querySelector<HTMLButtonElement>('.manual-check')!.disabled).toBe(true);
  for (const source of ['.comments-panel', '.review-compose']) {
    if (source === '.review-compose') await clickAt('.rail nav button', '审改');
    await clickAt(source + ' button', '检查连接');
    const modal = document.querySelector<HTMLElement>('[role=dialog][aria-label="模型与连接"]')!;
    expect(modal.textContent).toContain('重新检测');
    await key(modal, 'Escape');
    expect(modal.isConnected).toBe(false);
    expect(host.querySelector(source)).toBeTruthy();
  }
  expect(api.runObserver).not.toHaveBeenCalled();
});

it('空意见栏区分已存稿的整章精读和正在输入的文字，不自行发起复查', async () => {
  const { api, state, paths } = await fixture(2, 0, 0);
  state.reviews = [readingFixture([paths[1]], 'fixture-1', '单元测试')];
  await act(async () => root.render(<App />));
  await clickAt('button[aria-label="查看本章意见"]');
  const status = () => host.querySelector('.comments-panel .panel-empty')?.textContent;
  expect(status()).toContain('对应当前保存');
  await act(async () => editor().dispatch({changes:{from:0,insert:'改'}}));
  expect(status()).toContain('未保存的改动');
  expect(status()).not.toContain('对应当前保存');
  expect(api.runObserver).not.toHaveBeenCalled();
});

it('审改里请解释其他章，不切换编辑器、不丢勾选、不重写上次阅读位置', async () => {
  const { api, state, paths, material } = await fixture(3, 0, 1);
  const path = paths[1];
  const report = readingFixture([path], 'fixture-1', '单元测试');
  const note = state.comments[0];
  report.commentIds = [note.id];
  report.status = 'findings';
  state.reviews = [report];
  state.comments = [
    {
      ...note,
      taskId: report.taskId,
      status: 'open',
      version: 'current',
      anchor: {
        ...note.anchor,
        filePath: path,
        snapshotHash: 'fixture-1',
        start: 0,
        end: 4,
        quote: '单元测试',
      },
    },
  ];
  vi.mocked(api.runObserver).mockResolvedValue({
    id: 'question',
    role: 'observer',
    state: 'running',
  } as AgentTaskRecord);
  vi.spyOn(api, 'listAgents').mockResolvedValue([{ id: 'codex', name: 'Codex', available: true } as never]);
  await act(async () => root.render(<App />));
  await clickAt('.rail nav button', '审改');
  await clickAt('.comment-meta input');
  expect(host.querySelector('.comment-meta input:checked')).not.toBeNull();
  await clickAt('.comment-actions button', '请解释');
  expect(host.querySelector('.comment-meta input:checked')).not.toBeNull();
  expect(host.querySelector('.review-compose')).not.toBeNull();
  expect(host.querySelector('.cm-editor')).toBeNull();
  expect(api.runObserver).toHaveBeenCalledWith(
    expect.objectContaining({
      commentId: note.id,
      mode: 'explain',
      snapshot: expect.objectContaining({ filePath: path, hash: 'fixture-1', content: material }),
    })
  );
  expect(host.querySelector('.statusbar')?.textContent).toContain('解释意见');
  await clickAt('.rail nav button', '写作');
  expect(host.querySelector('.file-tree-row [aria-current="page"]')?.getAttribute('title')).toBe(paths[2]);
  expect(api.writeFile).not.toHaveBeenCalled();
});

it.each([false, true])(
  '右侧意见直接查看前章原文，返回同一意见、勾选和写作目标，异步历史读取 %s',
  async (delayed) => {
    const { api, state, paths } = await fixture(3, 0, 1);
    const [first, , path] = paths;
    const report = readingFixture([path], 'fixture-2', '单元测试');
    report.sources.push({ filePath: first, hash: 'fixture-0', referenceOnly: true });
    const note = state.comments[0];
    report.commentIds = [note.id];
    report.status = 'findings';
    report.commentSources = [
      {
        commentId: note.id,
        filePath: path,
        start: 0,
        end: 4,
        quote: '单元测试',
        evidence: [{ filePath: first, quote: '旁证' }],
      },
    ];
    state.reviews = [report];
    state.comments = [
      {
        ...note,
        taskId: report.taskId,
        status: 'open',
        version: 'current',
        anchor: {
          ...note.anchor,
          filePath: path,
          snapshotHash: 'fixture-2',
          start: 0,
          end: 4,
          quote: '单元测试',
        },
      },
    ];
    const read = vi.mocked(api.readFile).getMockImplementation()!;
    vi.mocked(api.readFile).mockImplementation(async (file, scope) => {
      const result = await read(file, scope);
      return file === first ? { ...result, content: '临时旁证材料' } : result;
    });
    await act(async () => root.render(<App />));
    const here = () => host.querySelector('.file-tree-row [aria-current="page"]')?.getAttribute('title');
    await clickAt('button[aria-label="查看本章意见"]');
    await clickAt('.right-panel .comment-meta input');
    await clickAt('.right-panel .comment-sources .disclosure-trigger');
    await clickAt('.right-panel .comment-sources [data-evidence] button');
    expect(here()).toBe(first);
    expect(editor().state.doc.toString()).toBe('临时旁证材料');
    let finish!: () => void;
    if (delayed)
      vi.spyOn(api, 'listRecovery').mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return [];
      });
    await clickAt('button', '返回审阅处');
    if (delayed) {
      // Electron responds in two turns: the editor mounts before the local
      // recovery list resolves and the sidebar can resume.
      expect(here()).toBe(path);
      expect(host.querySelector('.right-panel[hidden]')).not.toBeNull();
      await act(async () => finish());
    }
    expect(here()).toBe(path);
    expect(host.querySelector('.right-panel .comment-meta input:checked')).not.toBeNull();
    expect(host.querySelector('.right-panel .comment-sources > [aria-expanded=true]')).not.toBeNull();
    expect(document.activeElement).toBe(
      host.querySelector('.right-panel .comment-sources [data-evidence] button')
    );
    expect(host.querySelector('.right-panel[hidden]')).toBeNull();
    expect(host.querySelector('.review-compose')).toBeNull();
    await clickAt('.right-panel .comment-meta input');
    await clickAt('.statusbar button', '写作助手');
    expect(host.querySelector('.writer-chapter-scope')?.textContent).toContain('第3章');
    await clickAt('button[aria-label="查看本章意见"]');
    expect(host.querySelector('.right-panel .comment-meta input:checked')).toBeNull();
    expect(api.runObserver).not.toHaveBeenCalled();
    expect(api.runAgent).not.toHaveBeenCalled();
  }
);

it('有书未开章的首页不报文件状态。打开后显示保存情况，离开编辑器仍警示未保存', async () => {
  const { api, state, paths } = await fixture(3, 0, 0);
  api.resumeSession = async () => ({ project: state, observer: { active: false, count: 0, budget: 40 } });
  await act(async () => root.render(<App />));
  const status = () => host.querySelector('.statusbar')!;
  expect(status().textContent).toContain('全书');
  expect(status().textContent).not.toMatch(/未打开文件|已保存/);
  await clickAt('.file-tree-row button', '第3章');
  expect(status().textContent).toContain('已保存');
  const view = editor();
  await act(async () =>
    view.dispatch({ changes: { from: view.state.doc.length, insert: '。' }, userEvent: 'input.type' })
  );
  await clickAt('.rail nav button', '审改');
  expect(status().textContent).toContain('未保存');
  expect(status().textContent).not.toContain('本章');
  expect(api.readFile).toHaveBeenCalledWith(paths[2], expect.anything());
});

async function diagnosis() {
  const { api, paths, state, write } = await fixture(2, 0, 0);
  const material = '他捧着样品。\r\n她没有回头。最后一句。';
  const quote = '最后一句。',
    filePath = paths[1],
    hash = 'fixture-1';
  vi.mocked(api.readFile).mockImplementation(async (path) => ({
    path,
    hash,
    content: material,
    size: material.length,
    modifiedAt: '1',
  }));
  state.agentTasks.push({
    role: 'editor',
    state: 'completed',
    adapterId: 'codex',
    id: 'diagnosis',
    scope: [filePath],
    objective: '收在哪里',
    summary: '两种选择',
    changedFiles: [],
    startedAt: '2026-12-16',
    endedAt: '2026-12-16',
    startHashes: {},
    completionCriteria: [],
    materialChoices: [{ source: 'planning/a.md', kind: 'planning', included: false }],
    findings: [
      {
        subject: '收尾',
        category: 'structure',
        basis: 'reading',
        observation: '比较两个落点',
        preserve: '不解释',
        advice: '删去末句',
        sources: [{ filePath, hash, start: material.indexOf(quote), end: material.length, quote }],
      },
    ],
  } as AgentTaskRecord);
  await act(async () => root.render(<App />));
  await clickAt('.statusbar button', '写作助手');
  if (!host.querySelector('.source-readings')) await clickAt('.agent-record-head');
  await clickAt('.source-readings .text-action', '试读与改稿');
  const dialog = () => document.querySelector<HTMLElement>('[role=dialog][aria-label="试读与改稿"]');
  const choose = async (label: string) => {
    const button = Array.from(dialog()!.querySelectorAll('button')).find((el) => el.textContent === label)!;
    expect(button, label).toBeTruthy();
    await act(async () => button.click());
  };
  return { api, write, dialog, choose, original: material.replace('\r', ''), quote };
}
it('真实编辑器中试删不写入，采用只去掉对应引句，保留换行，一次撤销可还原', async () => {
  const { api, write, dialog, choose, original, quote } = await diagnosis();
  expect(dialog()?.textContent).toContain(quote);
  await choose('试读删去后');
  expect(dialog()?.querySelector('.trial-reading')?.textContent).not.toContain(quote);
  expect(editor().state.doc.toString()).toBe(original);
  await choose('采用删句');
  expect(dialog()).toBeNull();
  const view = editor();
  expect(view.state.doc.toString()).toBe(original.slice(0, -quote.length));
  await act(async () => {
    expect(undo(view)).toBe(true);
  });
  expect(view.state.doc.toString()).toBe(original);
  expect(write).not.toHaveBeenCalled();
  expect(api.runAgent).not.toHaveBeenCalled();
});
it('准备仅改引句时不会放大为整章或忽略原先排除的材料', async () => {
  const { api, choose, dialog, quote, original } = await diagnosis();
  await choose('只改引句');
  expect(dialog()).toBeNull();
  expect(host.inert).toBe(false);
  expect(host.querySelector('.passage-scope')?.textContent).toContain('只改选中部分 · 第2章');
  await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(document.activeElement).toBe(objective());
  expect(editor().state.sliceDoc(editor().state.selection.main.from, editor().state.selection.main.to)).toBe(
    quote
  );
  expect(objective().value).not.toContain('删去末句');
  expect(host.querySelector('.chosen-issues')?.textContent).toContain('删去末句');
  expect(host.querySelector('.draft-passage')?.textContent).toContain(quote);
  expect(host.querySelector('.agent-compose')?.textContent).toContain('局部检查');
  expect(host.querySelector('.material-notice')?.textContent).toContain('排除');
  expect(editor().state.doc.toString()).toBe(original);
  expect(api.runAgent).not.toHaveBeenCalled();
});
it('只有选了调整全章才允许整章准备，仍须本人发起', async () => {
  const { api, choose, original } = await diagnosis();
  await choose('调整本章');
  expect(host.querySelector('.draft-passage')).toBeNull();
  expect(host.querySelector('.agent-compose')?.textContent).toContain('整章精读');
  expect(objective().value).not.toContain('删去末句');
  expect(host.querySelector('.chosen-issues')?.textContent).toContain('删去末句');
  expect(document.activeElement).toBe(objective());
  expect(editor().state.doc.toString()).toBe(original);
  expect(api.runAgent).not.toHaveBeenCalled();
});

it('试读后保留原文不发任务。若编辑器在对照中收到新内容，旧删句按钮即时失效', async () => {
  const { api, write, choose, dialog, original } = await diagnosis();
  await choose('试读删去后');
  await choose('保留原文');
  expect(dialog()).toBeNull();
  const view = editor();
  expect(view.state.doc.toString()).toBe(original);
  await clickAt('.source-readings .text-action', '试读与改稿');
  await choose('试读删去后');
  await act(async () => view.dispatch({ changes: { from: 0, insert: '插入' } }));
  expect(dialog()?.querySelector('[role=alert]')?.textContent).toMatch(/变化/);
  expect(dialog()?.textContent).not.toContain('采用删句');
  expect(view.state.doc.toString()).toBe('插入' + original);
  expect(write).not.toHaveBeenCalled();
  expect(api.runAgent).not.toHaveBeenCalled();
});

it.each([false, true])(
  '从首页定位到另一章的具体退出稿，变更过的备份不会被当成预选项 · 更新 %s',
  async (changed) => {
    const { api, state, paths, write } = await fixture(3, 0, 0);
    state.files[0].modifiedAt = '2025-11-01T00:00:00Z';
    const ref = {
      path: paths[0],
      id: 'target',
      createdAt: '2026-04-01T09:00:00Z',
      reason: 'session-end',
      size: 15,
      contentHash: 'draft',
    };
    const seen = vi.spyOn(api, 'listRecovery').mockImplementation(async (path) => {
      if (typeof path === 'string' && path !== paths[0]) return [];
      return [
        { ...ref, id: 'other', createdAt: '2026-04-01T10:00:00Z', reason: 'after-writer' },
        typeof path === 'string' && changed ? { ...ref, contentHash: 'new' } : ref,
      ];
    });
    const read = vi.spyOn(api, 'restoreRecovery').mockResolvedValue({
      path: paths[0],
      content: '上次退出前的最后一句。',
      hash: state.files[0].hash!,
      size: 12,
      modifiedAt: '1',
    });
    await act(async () => root.render(<App />));
    await clickAt('button', '写作首页');
    expect(seen).toHaveBeenCalledWith({ kind: 'drafts' }, expect.objectContaining({ projectRoot: state.root }));
    await clickAt('.draft-reminder button');
    expect(host.querySelector('.file-tree-row [aria-current="page"]')?.getAttribute('title')).toBe(paths[0]);
    const dialog = document.querySelector('[role=dialog]')!;
    if (changed) {
      expect(dialog.textContent).toContain('有变化或已清理');
      expect(read).not.toHaveBeenCalled();
      expect(dialog.querySelector('.history-comparison')).toBeNull();
    } else {
      expect(read).toHaveBeenCalledWith(
        { id: 'target', path: paths[0], contentHash: 'draft' },
        expect.objectContaining({ projectRoot: state.root })
      );
      expect(read).toHaveBeenCalledTimes(1);
      expect(dialog.textContent).toContain('上次退出前的最后一句。');
    }
    expect(write).not.toHaveBeenCalled();
  }
);
it('主窗口关闭前的握手会交接最后一次未保存的编辑，卸载后解除监听', async () => {
  const { api, write } = await fixture();
  const unbind = vi.fn();
  const bind = vi.spyOn(api, 'onPrepareClose').mockReturnValue(unbind);
  const mirror = vi.spyOn(api, 'updateBufferState');
  await act(async () => root.render(<App />));
  const check = bind.mock.calls.at(-1)![0];
  await act(async () => editor().dispatch({ changes: { from: 0, insert: '最后一行。' } }));
  mirror.mockClear();
  await expect(check()).resolves.toBe('ready');
  expect(mirror).toHaveBeenLastCalledWith(
    expect.objectContaining({ content: expect.stringMatching(/^最后一行。/), dirty: true })
  );
  expect(write).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  expect(unbind).toHaveBeenCalledOnce();
});

it('保存任务遇到更早发起的刷新，表单一直等到包含新任务的那次读取结束', async () => {
  const { api, state } = await fixture(3, 0, 0);
  const older = Promise.withResolvers<{ state: ProjectState; version: string }>();
  const latest = Promise.withResolvers<{ state: ProjectState; version: string }>();
  const sync = vi
    .spyOn(api, 'syncProject')
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(latest.promise);
  const title = '在雨停前还伞';
  const task = {
    id: 'saved',
    title,
    status: 'next',
    assignee: 'author',
    source: 'author',
    level: 'work',
    kind: 'writing',
    priority: 'normal',
    links: [],
    description: '',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  } as unknown as ProjectState['tasks'][number];
  const update = vi.spyOn(api, 'updateTask').mockResolvedValue(task);
  await act(async () => root.render(<App />));
  await clickAt('button', '任务');
  await clickAt('button', '记一件事');
  const dialog = () => document.querySelector<HTMLElement>('[role=dialog]');
  const submit = () => dialog()?.querySelector<HTMLButtonElement>('.modal-actions .primary');
  dialog()!.querySelector<HTMLInputElement>('[name=title]')!.value = title;
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await act(async () => submit()!.click());
  expect(sync).toHaveBeenCalledTimes(1);
  expect(submit()?.disabled).toBe(true);
  await act(async () => older.resolve({ state, version: 'before' }));
  expect(sync).toHaveBeenCalledTimes(2);
  expect(sync.mock.calls[1][0]).toBe('before');
  expect(submit()?.disabled).toBe(true);
  await act(async () => latest.resolve({ state: { ...state, tasks: [task] }, version: 'after' }));
  expect(dialog()).toBeNull();
  expect(host.querySelector('.task-section')?.textContent).toContain(title);
  expect(update).toHaveBeenCalledOnce();
});
it('收到另一份同名副本的快照不能替换当前书，重试时丢弃错位基线', async () => {
  const { api, state, paths } = await fixture(3, 0, 0);
  const sync = vi
    .spyOn(api, 'syncProject')
    .mockResolvedValueOnce({
      version: 'bad',
      state: { ...state, localCopyId: 'another-copy', manifest: { ...state.manifest, title: '别处的稿件' } },
    })
    .mockResolvedValueOnce({ version: 'good', state });
  await act(async () => root.render(<App />));
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(host.textContent).not.toContain('别处的稿件');
  expect(host.querySelector('.file-tree-row [aria-current=page]')?.getAttribute('title')).toBe(paths.at(-1));
  expect(host.querySelector('[role=alert]')?.textContent).toContain('刷新');
  await clickAt('button', '重试刷新');
  expect(sync.mock.calls[1][0]).toBeUndefined();
  expect(host.querySelector('[role=alert]')).toBeNull();
});
it('刷新失败与稿件保存警告分别保留，重试刷新不重复提交文件', async () => {
  const { api, state, write } = await fixture();
  vi.spyOn(api, 'syncProject')
    .mockRejectedValueOnce(Error('记录暂不可读'))
    .mockResolvedValue({ version: 'ready', state });
  write.mockRejectedValueOnce(Error('EROFS'));
  await act(async () => root.render(<App />));
  const view = editor();
  await act(async () => view.dispatch({ changes: { from: 0, insert: '一个字。' } }));
  await key(view.contentDOM, 's', { metaKey: true });
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(host.querySelector('.toast.error')?.textContent).toContain('只可读取');
  await clickAt('button[aria-label=关闭提示]');
  expect(host.querySelector('.toast.error')?.textContent).toContain('记录暂不可读');
  await clickAt('button', '重试刷新');
  expect(host.querySelector('.toast.error')).toBeNull();
  expect(host.querySelector('.save-state')?.textContent).toContain('可重试');
  expect(write).toHaveBeenCalledTimes(1);
  expect(editor().state.doc.toString().startsWith('一个字。')).toBe(true);
});

async function conflictScreen(options: { base?: string; disk?: string; merge?: string; unreadable?: boolean }) {
  const { api, state, paths, write } = await fixture(3, 0, 0);
  const current = paths.at(-1)!;
  const disk =
    options.disk === undefined
      ? undefined
      : { path: current, hash: 'external', content: options.disk, size: 20, modifiedAt: '1' };
  const recover = vi.spyOn(api, 'createRecovery').mockResolvedValue();
  const watching = vi.spyOn(api, 'onExternalFileChange');
  const mirror = vi.spyOn(api, 'updateBufferState');
  const draft = {
    path: current,
    hash: 'base',
    baseContent: options.base,
    content: '开头\r\n我的改动\r\n末句',
    disk,
    unreadable: options.unreadable,
    mergeDraft: options.merge === undefined ? undefined : { content: options.merge, comparedHash: 'external' },
  };
  api.resumeSession = async () => ({
    project: state,
    draft,
    observer: { active: false, count: 0, budget: 40 },
  });
  write.mockImplementation(async ({ content, path }) => ({
    path,
    content,
    hash: 'reconciled',
    size: 15,
    modifiedAt: '3',
  }));
  await act(async () => root.render(<App />));
  const dialog = () => document.querySelector<HTMLElement>('[role=dialog]');
  const button = (text: string) =>
    [...(dialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === text);
  const press = async (text: string) => {
    expect(button(text), text).toBeDefined();
    await act(async () => button(text)!.click());
  };
  const text = () => dialog()?.querySelector<HTMLTextAreaElement>('.merge-editor')!;
  const outside = async () =>
    act(async () => {
      watching.mock.calls.at(-1)![0]({
        path: current,
        hash: 'later',
        content: '开头\r\n更新的外部版本\r\n末句',
      });
    });
  return { api, dialog, button, press, text, outside, mirror, recover, write, draft };
}
it('重新打开两边都修改过的稿件，必须逐段取舍，手改并重新备份后能取回，保留换行与真正的外部稿', async () => {
  const local = await conflictScreen({ base: '开头\r\n底稿词\r\n末句', disk: '开头\r\n外部改动\r\n末句' });
  expect(local.dialog()?.textContent).toContain('底稿词');
  expect(local.button('还有 1 处未决定')?.disabled).toBe(true);
  expect(local.text().readOnly).toBe(true);
  await local.press('用我的');
  await typeIn(local.text(), '开头\n合在一起\n末句');
  expect(local.mirror).toHaveBeenLastCalledWith(
    expect.objectContaining({
      mergeDraft: { comparedHash: 'external', content: '开头\r\n合在一起\r\n末句' },
      content: local.draft.content,
    })
  );
  expect(local.button('用底稿')?.disabled).toBe(true);
  local.recover.mockRejectedValueOnce(Error('本机已满'));
  await local.press('备份手改并重新选择');
  expect(local.dialog()?.querySelector('[role=alert]')?.textContent).toContain('本机已满');
  expect(local.text().value).toContain('合在一起');
  await local.press('备份手改并重新选择');
  await local.press('放回合并框');
  await local.press('保存合并结果');
  expect(local.write).toHaveBeenCalledWith(
    expect.objectContaining({ content: '开头\r\n合在一起\r\n末句', expectedHash: 'external' })
  );
  for (const text of [local.draft.content, local.draft.disk?.content, '开头\r\n合在一起\r\n末句'])
    expect(local.recover).toHaveBeenCalledWith(expect.objectContaining({ content: text }));
  expect(local.dialog()).toBeNull();
});
it('合并中外部稿再变时保留当前手改，必须核对后再写入。没有可靠底稿时不能推荐自动合并', async () => {
  const local = await conflictScreen({ disk: '外部版本' });
  expect(local.dialog()?.textContent).toContain('找不到可靠的编辑底稿');
  expect(local.text().readOnly).toBe(true);
  expect(local.button('保存合并结果')?.disabled).toBe(true);
  await local.press('用编辑稿开始');
  await typeIn(local.text(), '手写的一句');
  await local.outside();
  expect(local.dialog()?.textContent).toContain('手写的一句');
  expect(local.button('先核对上方手改')?.disabled).toBe(true);
  expect(local.write).not.toHaveBeenCalled();
  await local.press('核对后放回合并框');
  expect(local.text().value).toBe('手写的一句');
  await local.press('保存合并结果');
  expect(local.write).toHaveBeenCalledWith(
    expect.objectContaining({ content: '手写的一句', expectedHash: 'later' })
  );
});
it('还原合并框时一并带回空手稿，需要确认再写空，不可默认采用外部版', async () => {
  const local = await conflictScreen({ disk: '另一版', merge: '' });
  expect(local.text().value).toBe('');
  expect(local.button('保存合并结果')?.disabled).toBe(true);
  await act(async () => local.dialog()!.querySelector<HTMLInputElement>('.merge-empty input')!.click());
  await local.press('保存合并结果');
  expect(local.write).toHaveBeenCalledWith(expect.objectContaining({ content: '', expectedHash: 'external' }));
});
it('重连后发现外部文件损坏时不显示恢复原文件。备份失败留在原处重试，成功才能关闭本章', async () => {
  const local = await conflictScreen({ unreadable: true, merge: '正在手改' });
  expect(local.dialog()?.textContent).toContain('正在手改');
  expect(local.button('恢复原文件')).toBeUndefined();
  expect(local.button('保存合并结果')).toBeUndefined();
  local.recover.mockRejectedValueOnce(Error('无法写备份'));
  await local.press('备份并关闭本章');
  expect(local.dialog()?.textContent).toContain('无法写备份');
  expect(local.text().value).toContain('我的改动');
  await local.press('备份并关闭本章');
  expect(local.dialog()).toBeNull();
  expect(local.write).not.toHaveBeenCalled();
  expect(local.recover).toHaveBeenCalledWith(expect.objectContaining({ content: '正在手改' }));
});

it('在合并结果里粘贴空剪贴板，不能覆盖手改和选区', async () => {
  const local = await conflictScreen({ disk: '外部版本', merge: '我补充了一句话' });
  const editor = local.text();
  editor.focus();
  editor.select();
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => '' } });
  await act(async () => {
    editor.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
  expect(editor.selectionEnd).toBe(editor.value.length);
  expect(editor.selectionStart).toBe(0);
  expect(local.dialog()?.querySelector('[role=alert]')?.textContent).toContain('未粘贴');
  await local.press('保存合并结果');
  expect(local.write).toHaveBeenCalledWith(expect.objectContaining({ content: '我补充了一句话' }));
});

it.each([
  ['一', false],
  ['二', true],
] as const)('正在精读时侧栏和审改页都说明第%s遍、实际章节和耗时，不再声称本章没有待办', async (_, second) => {
  const { api, state, paths } = await fixture(3, 0, 0);
  const report = readingFixture([paths[1]], 'fixture-1', '单元测试');
  report.status = 'running';
  report.sources.unshift({ filePath: paths[0], hash: 'fixture-0', referenceOnly: true });
  if (!second) report.coldReading = undefined;
  state.reviews = [report];
  state.agentTasks = [
    {
      role: 'observer',
      id: report.taskId,
      observation: 'manual',
      state: 'running',
      scope: [paths[1]],
      adapterId: 'codex',
      startedAt: new Date(Date.now() - 64500).toISOString(),
      changedFiles: [],
      objective: '检查',
      startHashes: {},
      completionCriteria: [],
    } as AgentTaskRecord,
  ];
  await act(async () => root.render(<App />));
  await clickAt('button[aria-label="查看本章意见"]');
  const reading = () => host.querySelector('.reading-progress');
  expect(reading()?.textContent).toContain(second ? '第 2 遍 · 核对资料与证据' : '第 1 遍 · 独立阅读');
  expect(reading()?.textContent).toContain('第2章');
  expect(reading()?.textContent).not.toContain('第1章');
  expect(reading()?.textContent).not.toContain('第3章');
  expect(reading()?.textContent).toContain('用时 1 分');
  expect(reading()?.querySelector('[role=status]')?.textContent).not.toContain('用时');
  expect(host.querySelector('.comments-panel')?.textContent).not.toContain('没有待处理意见');
  expect(host.querySelector('.manual-check')?.textContent).toContain('停止本次检查');
  await clickAt('.rail nav button', '审改');
  expect(reading()?.textContent).toContain(second ? '第 2 遍' : '第 1 遍');
  expect(reading()?.textContent).toContain('用时 1 分');
  expect(host.querySelector('.review-active-task')?.textContent).toContain('停止审阅');
  expect(api.runObserver).not.toHaveBeenCalled();
});
it('分组精读在组间准备时仍能从侧栏按本轮编号暂停，不误发新检查或单独取消下一任务', async () => {
  const { api, state, paths } = await fixture(3, 0, 0);
  state.reviewProgress = {
    id: 'this-run',
    status: 'running',
    total: 2,
    done: 1,
    gaps: 0,
    current: paths.slice(1),
  };
  const pause = vi.spyOn(api, 'reviewBatch').mockResolvedValue({ ...state.reviewProgress, status: 'paused' });
  const cancel = vi.spyOn(api, 'cancelAgent');
  await act(async () => root.render(<App />));
  await clickAt('button[aria-label="查看本章意见"]');
  expect(host.querySelector('.reading-progress')?.textContent).toContain('已读 1/2 组');
  expect(host.querySelector('.reading-progress')?.textContent).toContain('第2章、第3章');
  expect(host.textContent).not.toContain('读完本组暂停');
  await clickAt('.manual-check', '立即停止分组审阅');
  expect(pause).toHaveBeenCalledWith(expect.objectContaining({ action: 'pause', batchId: 'this-run', done: 1 }));
  expect(cancel).not.toHaveBeenCalled();
  expect(api.runObserver).not.toHaveBeenCalled();
});

it('从回看的旧章回首页，卡文推演跟着停笔章走。只准备，不隐式运行', async () => {
  const { state, api, paths } = await fixture(3, 0, 0);
  state.continueCard.lastWritten = paths[2];
  state.continueCard.location = '第一章';
  await act(async () => root.render(<App />));
  await clickAt('.file-tree-row button', '第1章');
  await clickAt('button', '写作首页');
  expect(host.querySelector('.writing-home h2')?.textContent).toBe('第3章');
  await clickAt('.home-actions button', '卡住了');
  expect(host.querySelector('.editor-document-heading h2')?.textContent).toBe('第3章');
  expect(objective().value).toContain('第3章');
  expect(objective().value).not.toContain('第一章');
  expect(api.runAgent).not.toHaveBeenCalled();
  expect(api.runObserver).not.toHaveBeenCalled();
});

it('另一个章节有未存手稿时，首页回到手稿，不能把保存时间当作最后停笔位置', async () => {
  const { state, write, paths } = await fixture(3, 0, 0);
  state.continueCard.lastWritten = paths[0];
  await act(async () => root.render(<App />));
  const line = '尚未落盘的段落。';
  await act(async () =>
    editor().dispatch({ changes: { from: editor().state.doc.length, insert: '\n' + line } })
  );
  await clickAt('button', '写作首页');
  expect(host.querySelector('.writing-home h2')?.textContent).toBe('第3章');
  expect(host.querySelector('.home-stats')?.textContent).toContain('未保存');
  await clickAt('.stopping-place button', '看一眼章尾');
  expect(host.querySelector('.ending-preview')?.textContent).toContain(line);
  await clickAt('.home-actions button', '回到停笔处');
  expect(editor().state.doc.toString()).toContain(line);
  expect(write).not.toHaveBeenCalled();
});

it('关闭前确认为本机暂存，重新挂载只列原章文字，主动选择才填入。只读旁证与写作方式都不恢复',async()=>{
 const {api,paths,state}=await fixture(3,0,0);
 state.localCopyId='one';
 const scope=viewScope(state);
 const saved={revision:'a',rows:[{text:'这句只动说话口气',role:'writer' as const,mode:'dialogue' as const,kind:'intent' as const,target:paths[0]}]};
 const load=vi.spyOn(api,'readUnsent').mockResolvedValueOnce({revision:null,rows:[]}).mockResolvedValue(saved);
 const store=vi.spyOn(api,'saveUnsent').mockResolvedValue('a');
 const close=vi.spyOn(api,'onPrepareClose');
 await act(async()=>root.render(<App/>));
 await clickAt('.file-tree-row [title="'+paths[0]+'"]');
 await clickAt('.statusbar button','写作助手');
 await clickAt('button[aria-label="写作方式"]');
 await clickAt('[role="option"]','调整对白');
 await typeIn(objective(),saved.rows[0].text);
 expect(store).not.toHaveBeenCalled();
 expect(host.querySelector('.unsent-choice')?.textContent).toContain('仅本次打开');
 const check=close.mock.calls.at(-1)![0];
 await act(async()=>objective().dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));
 expect(await check()).toBe('composing');
 await act(async()=>objective().dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
 expect(await check()).toBe('unsent');
 await act(async()=>{expect(await check('keep')).toBe('ready');});
 expect(store).toHaveBeenCalledWith({revision:null,rows:saved.rows},scope);
 expect(host.querySelector('.unsent-choice')?.textContent).toContain('已在本机暂存');
 await act(async()=>root.render(null));
 await act(async()=>root.render(<App/>));
 expect(load).toHaveBeenCalledTimes(2);
 await clickAt('button','写作首页');
 await clickAt('.unsent-home button','未发送的文字 · 1 份');
 expect(host.querySelector('.unsent-home')?.textContent).toContain('第1章');
 await clickAt('.unsent-home button','去助手找回');
 expect(objective().value).toBe('');
 expect(host.querySelector('[aria-label="写作方式"]')?.textContent).toBe('接着写');
 expect(host.querySelector<HTMLDetailsElement>('.unsent-drawer')?.open).toBe(true);
 await clickAt('.unsent-drawer button','填入创作意图');
 expect(objective().value).toBe(saved.rows[0].text);
 expect(host.querySelector('.agent-compose')?.textContent).not.toContain('只读参考');
 expect(JSON.stringify(localStorage)).not.toContain(saved.rows[0].text);
 expect(api.runAgent).not.toHaveBeenCalled();
});

import {viewScope} from '../src/shared/work-scope';

it('正文侧栏和审改使用同一组的预约与撤销，按钮不重开检查', async () => {
  const { api, state, paths } = await fixture(3, 0, 0);
  const progress = { id: 'now', window: 2, adapter: 'codex' as const, status: 'running' as const, total: 2, done: 0, gaps: 0, current: paths.slice(0,2) };
  state.reviewProgress = progress;
  let version = 0;
  api.syncProject = vi.fn(async () => ({ state: {...state}, version: 'group-' + ++version }));
  const change = vi.spyOn(api, 'reviewBatch').mockImplementation(async (input) => {
    state.reviewProgress = { ...progress, ...('enabled' in input && input.enabled ? { pauseAtBoundary:true as const } : {}) };
    return state.reviewProgress;
  });
  await act(async () => root.render(<App />));
  await clickAt('button[aria-label="查看本章意见"]');
  await clickAt('.manual-check', '读完本组暂停');
  expect(change).toHaveBeenCalledWith(expect.objectContaining({action:'boundary',batchId:'now',done:0,enabled:true}));
  await clickAt('.rail nav button', '审改');
  expect(host.querySelector('.reading-progress')?.textContent).toContain('本组读完后暂停');
  expect(host.querySelector('.review-compose button[aria-label="审阅范围"]')).toBeNull();
  expect(host.querySelector('.review-compose .review-hint')).toBeNull();
  expect(host.querySelector('.review-compose')?.textContent).toContain('全书分组');
  expect(host.querySelector('.review-compose')?.textContent).toContain('每次最多 2 章');
  expect(host.querySelector('.review-compose')?.textContent).not.toContain('开始精读');
  await clickAt('.review-active-task button', '取消预约暂停');
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({action:'boundary',batchId:'now',done:0,enabled:false}));
  await clickAt('.review-active-task button', '立即停止');
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({action:'pause',batchId:'now',done:0}));
  expect(api.runObserver).not.toHaveBeenCalled();
});

it('作者能直接问选段，发前查看实际材料，取消不花费，光标移动不扩权，不把批注和写入带进问题',async()=>{
 const {api,write,paths}=await fixture(2,0,0);
 const before='<!-- 未发表的草注 -->她先回来。', middle='阿姐把纸条还给他。', after='门外的灯亮了。';
 const content=before+middle+after;
 vi.spyOn(api,'listAgents').mockResolvedValue([{id:'codex',name:'Codex',available:true} as never]);
 vi.mocked(api.runObserver).mockResolvedValue({id:'pinned',role:'observer',state:'running'} as AgentTaskRecord);
 vi.mocked(api.readFile).mockImplementation(async path=>({path,content,hash:'fixture-1',size:content.length,modifiedAt:'1'}));
 await act(async()=>root.render(<App/>));
 const view=editor(),start=before.length,end=start+middle.length;
 await act(async()=>view.dispatch({selection:{anchor:start,head:end}}));
 const dialog=()=>document.querySelector<HTMLDivElement>('[role=dialog][aria-label="问选段"]');
 // SubtleCrypto.digest may still be in the thread pool when the click resolves.
 const ask=async()=>{
   await clickAt('.selection-tools button','问选段');
   await vi.waitFor(async()=>{
     await act(async()=>{});
     expect(dialog()).toBeTruthy();
   },{interval:8,timeout:2000});
 };
 await ask();
 expect(dialog()?.textContent).toContain('提问选段 · 第2章');
 expect(dialog()?.textContent).toContain(middle);
 expect(dialog()?.textContent).not.toContain('未发表的草注');
 expect(dialog()?.querySelector('button[type=submit]:disabled')).not.toBeNull();
 await act(async()=>dialog()!.querySelector<HTMLButtonElement>('.inquiry-context .disclosure-trigger')!.click());
 expect(dialog()?.textContent).toContain(after);
 expect(dialog()?.textContent).toContain('覆盖全章');
 expect(dialog()?.textContent).not.toContain('未发表的草注');
 await act(async()=>dialog()!.querySelector<HTMLButtonElement>('.modal-actions button')!.click());
 expect(api.runObserver).not.toHaveBeenCalled();
 expect(api.runAgent).not.toHaveBeenCalled();
 await ask();
 await typeIn(dialog()!.querySelector('textarea')!,'谁知道里面写了什么？');
 await act(async()=>dialog()!.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
 expect(dialog()?.textContent).not.toContain(after);
 expect(dialog()?.textContent).not.toContain('覆盖全章');
 expect(dialog()?.textContent).toContain('不附前后文');
 await act(async()=>view.dispatch({selection:{anchor:0,head:content.length}}));
 await act(async()=>dialog()!.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
 expect(dialog()).toBeNull();
 expect(api.runObserver).toHaveBeenCalledTimes(1);
 expect(api.runObserver).toHaveBeenCalledWith(expect.objectContaining({question:'谁知道里面写了什么？',selectedOnly:true,
   mode:'selection',snapshot:expect.objectContaining({filePath:paths[1],selection:{start,end}})}));
 expect(api.runAgent).not.toHaveBeenCalled();
 expect(write).not.toHaveBeenCalled();
 expect(view.state.doc.toString()).toBe(content);
});

it('回答新问题时评论区显示正在问的内容，旧答复不挡住停止操作',async()=>{
 const {state,paths}=await fixture(2,0,0);
 const prior={role:'observer',observation:'selection',id:'yesterday',state:'completed',scope:[paths[1]],snapshotHash:'fixture-1',
  adapterId:'codex',changedFiles:[],objective:'选段检查',readingExcerpt:{start:0,end:2,quote:'测试'},
  finalMessage:'这是上一次的判断',startHashes:{},completionCriteria:[],startedAt:'2025-01-01',endedAt:'2025-01-02'};
 state.agentTasks=[prior,{...prior,id:'new',startedAt:new Date().toISOString(),endedAt:undefined,state:'running',
    objective:'选段提问',readingQuestion:'这一段的人物知道门牌号吗？',finalMessage:undefined}] as never;
 await act(async()=>root.render(<App/>));
 await clickAt('button[aria-label="查看本章意见"]');
 const area=host.querySelector('.comments-panel')!;
 expect(area.textContent).toContain('正在回答选段问题');
 expect(area.textContent).toContain('这一段的人物知道门牌号吗？');
 expect(area.textContent).toContain('停止本次检查');
 expect(area.textContent).not.toContain('这是上一次的判断');
});

it('回头改过旧章，首页默认从正文末章接便签，准备只限该章，不自动调用；另可显式回到上次修改',async()=>{
 const {state,paths,api}=await fixture(3,0,0);
 state.continueCard.lastWritten=paths[1];
 state.continueCard.lastViewed=paths[1];
 state.manifest.works[0].nextNote='让她决定要不要买票。';
 await act(async()=>root.render(<App/>));
 await clickAt('button','写作首页');
 const home=()=>host.querySelector('.writing-home h2')?.textContent;
 expect(home()).toBe('第3章');
 expect(host.querySelector('.file-tree-row [aria-current="page"]')).toBeNull();
 expect(host.querySelector('.home-positions')?.textContent).toContain('上次修改');
 expect(host.querySelector('.stopping-place')?.textContent).not.toContain('上次查阅');
 await clickAt('.home-actions button','带着便签续写');
 expect(host.querySelector('.editor-document-heading h2')?.textContent).toBe('第3章');
 expect(objective().value).toBe('让她决定要不要买票。');
 expect(host.querySelector('.agent-compose')?.textContent).toContain('只改 · 第3章');
 await clickAt('button','写作首页');
 expect(host.querySelector('.assistant-pane:not([hidden])')).toBeNull();
 const earlier=host.querySelector<HTMLButtonElement>('.home-positions button[data-position=edited]')!;
 await act(async()=>earlier.click());
 expect(home()).toBe('第2章');
 await clickAt('.home-actions button','卡住了');
 expect(host.querySelector('.editor-document-heading h2')?.textContent).toBe('第2章');
 expect(objective().value).toContain('第2章');
 expect(api.runAgent).not.toHaveBeenCalled();expect(api.runObserver).not.toHaveBeenCalled();
});
it('另起一章按目录末章编号。取消不会写盘，也不会把便签交给任何助手',async()=>{
 const {state,paths,write,api}=await fixture(3,0,0);
 state.continueCard.lastWritten=paths[0];
 state.manifest.works[0].nextNote='留到下一章再揭开。';
 await act(async()=>root.render(<App/>));
 await clickAt('button','写作首页');
 await clickAt('.home-actions button','另起一章');
 const form=document.querySelector<HTMLFormElement>('[role=dialog] form')!;
 expect(form.querySelector<HTMLInputElement>('input[name=path]')?.value).toBe('第4章');
 expect(form.textContent).toContain('留到下一章再揭开。');
 expect(form.textContent).toContain('只准备');
 expect(form.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(false);
 await act(async()=>form.querySelector<HTMLButtonElement>('button[type=button]')!.click());
 expect(write).not.toHaveBeenCalled();
 expect(api.runAgent).not.toHaveBeenCalled();expect(api.runObserver).not.toHaveBeenCalled();
});

it.each([false,true])('另起只建立标题，作者主动带入时仅预填新章。读回已经变化的版本不再装入便签，变化=%s',async changed=>{
 const {state,paths,api,write}=await fixture(3,0,0);
 state.continueCard.lastWritten=paths[1];
 const note='先写车窗里的倒影。';
 state.manifest.works[0].nextNote=note;
 const path='manuscript/第4章.md';
 const heading='# 第4章\n\n';
 const created={path,content:heading,hash:'fresh',size:heading.length,modifiedAt:'4'};
 const disk=changed?{...created,hash:'later',content:'外部更新的稿件'}:created;
 const next={...state,files:[...state.files,{...state.files[0],path,name:'第4章.md',hash:disk.hash,bodyCharacters:0}]};
 write.mockResolvedValue(created);
 api.syncProject=vi.fn(async()=>({state:next,version:'fresh'}));
 const read=api.readFile;
 api.readFile=vi.fn(async(p,scope)=>p===path?disk:read(p,scope));
 await act(async()=>root.render(<App/>));
 await clickAt('button','写作首页');
 await clickAt('.home-actions button','另起一章');
 const form=document.querySelector<HTMLFormElement>('[role=dialog] form')!;
 await act(async()=>form.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
 await act(async()=>form.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
 expect(write).toHaveBeenCalledTimes(1);
 expect(write).toHaveBeenCalledWith(expect.objectContaining({path,createOnly:true,content:heading,workId:state.manifest.activeWorkId}));
 expect(host.querySelector('.editor-document-heading h2')?.textContent).toBe('第4章');
 if(!changed){
   expect(objective().value).toBe(note);
   expect(host.querySelector('.agent-compose')?.textContent).toContain('只改 · 第4章');
 } else expect(objective()?.value).not.toBe(note);
 expect(api.runAgent).not.toHaveBeenCalled();expect(api.runObserver).not.toHaveBeenCalled();
});

it('选字中的拼音不充字数，最近确认的未存稿继续计入，确认后整词只计一次',async()=>{
 const {api}=await fixture(1,0,0);
 await act(async()=>root.render(<App/>));
 await clickAt('.file-tree-row button','第1章');
 const view=editor();
 const status=()=>host.querySelector('.statusbar')!;
 const counts=()=>[...status().querySelectorAll('span')].filter(n=>/全书|本章/.test(n.textContent||'')).map(n=>Number(n.textContent!.replace(/\D/g,'')));
 const type=async(text:string,from=view.state.doc.length)=>act(async()=>view.dispatch({changes:{from,to:view.state.doc.length,insert:text},userEvent:'input.type'}));
 await type('还有');
 const han=()=>status().querySelector('.status-han')?.textContent;
 const initialHan=han();
 expect(initialHan).toContain('汉字');
 const before=counts();
 expect(before).toHaveLength(2);
 const at=view.state.doc.length;
 await act(async()=>view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));
 await type("che'piao");
 expect(counts()).toEqual(before);
 expect(han()).toBe(initialHan);
 expect(status().textContent).toContain('选字中');
 expect(host.querySelector('.save-tool')?.getAttribute('aria-label')).toContain('选字');
 expect(host.querySelector('.save-tool')?.hasAttribute('disabled')).toBe(true);
 expect(api.writeFile).not.toHaveBeenCalled();
 await type('车票',at);
 await act(async()=>{
   view.contentDOM.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
   await new Promise(r=>setTimeout(r,35));
 });
 expect(counts()).toEqual(before.map(n=>n+2));
 expect(Number(han()!.replace(/\D/g,''))).toBe(Number(initialHan!.replace(/\D/g,''))+2);
 expect(status().textContent).not.toContain('选字中');
});

it('写作首页分开未处理和改后未核实，直达第一章复查，返回仍在第三章', async () => {
  const { api, state, paths, material } = await fixture(3, 0, 2);
  const { webcrypto,createHash } = await import('node:crypto');
  vi.stubGlobal('crypto',webcrypto);
  const hash=createHash('sha256').update(material).digest('hex');
  state.files[0].hash=hash;
  state.files[1].hash='a'.repeat(64);
  const note=state.comments[0];
  state.comments=[
    {...note,status:'accepted',version:'needs-review',summary:'旧版收伞',anchor:{...note.anchor,filePath:paths[0],snapshotHash:'old',quote:'测试'}},
    {...state.comments[1],status:'open',version:'current',summary:'另一条待办'}
  ];
  api.syncProject=vi.fn(async()=>({state:{...state},version:'refreshed'}));
  vi.mocked(api.runObserver).mockResolvedValue({id:'again',role:'observer',state:'running'} as AgentTaskRecord);
  vi.spyOn(api,'listAgents').mockResolvedValue([{id:'codex',name:'Codex',available:true} as never]);
  await act(async()=>root.render(<App />));
  await clickAt('button','写作首页');
  const home=host.querySelector('.writing-home')!;
  expect(home.textContent).toContain('1 条待处理');
  expect(home.textContent).toContain('1 条待核实');
  await clickAt('.home-row b','1 条待核实');
  expect(host.querySelector('.feedback-desk')?.textContent).toContain('旧版收伞');
  expect(host.querySelector('.review-compose button[aria-label="选章"]')?.textContent).toContain('第1章');
  expect(host.querySelector('.feedback-desk')?.textContent).not.toContain('另一条待办');
  await clickAt('.feedback-desk button','复查这条');
  await act(async()=>{await new Promise(r=>setTimeout(r,20))});
  expect(api.runObserver).toHaveBeenCalledTimes(1);
  expect(api.runObserver).toHaveBeenCalledWith(expect.objectContaining({
    mode:'review',reviewScope:'chapter',adapterId:'codex',
    snapshot:expect.objectContaining({filePath:paths[0],hash,content:material}),
    recheckPins:[expect.objectContaining({id:note.id,hash:'old'})],
    expectedHashes:{[paths[0]]:hash},referenceHashes:{[paths[1]]:state.files[1].hash}
  }));
  expect(host.querySelector('.review-compose')).toBeTruthy();
  expect(host.querySelector('.cm-editor')).toBeNull();
  await clickAt('.rail nav button','写作');
  expect(host.querySelector('.file-tree-row [aria-current="page"]')?.getAttribute('title')).toBe(paths[2]);
  expect(api.writeFile).not.toHaveBeenCalled();
});
