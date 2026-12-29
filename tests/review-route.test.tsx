// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expect, it, beforeEach, afterEach, vi } from 'vitest';
import { ReviewPanel } from '../src/components/ReviewPanel';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import type { ObserverComment, ProjectState } from '../src/shared/types';
import { evidenceBack, restoreEvidenceFocus, type ReviewVisit } from '../src/lib/evidence-navigation';
import { readingQuestions } from '../src/lib/reading-questions';
import { pinRecheck } from '../src/shared/recheck';
import { readingFixture } from './reading-fixture';
import { ReviewEvidence } from '../src/components/ReviewEvidence';
import { CommentList } from '../src/components/CommentsPanel';

let container: HTMLDivElement, root: Root;
const first = 'manuscript/第一章.md',
  second = 'manuscript/第二章.md';
const actions = {
  onSelect: vi.fn(),
  onRevise: vi.fn(async () => {}),
  onFeedback: vi.fn(async () => {}),
};
const run = vi.fn();
const trace = vi.fn();
const row = (i: number, status: ObserverComment['status'] = 'open') =>
  ({
    id: 'c-' + i,
    updatedAt: '1',
    createdAt: '1',
    severity: 'suggestion',
    issueType: '衔接',
    anchor: { filePath: first, snapshotHash: 'current', quote: '第' + i + '行', start: i, end: i + 3 },
    summary: '雨伞 ' + i,
    status,
    version: 'current',
    evidence: '原句',
    messages: [],
  } as unknown as ObserverComment);
function create(comments: ObserverComment[]) {
  return {
    root: 'temporary',
    manifest: { projectId: 'book', activeWorkId: 'a' },
    files: [first, second].map((path) => ({
      path,
      category: 'manuscript',
      hash: 'current',
      bodyCharacters: 32,
    })),
    manuscriptStats: { draftedChapterCount: 2 },
    continueCard: { lastFile: second },
    reviews: [
      { ...readingFixture([first, second]), status: 'findings', commentIds: comments.map((c) => c.id) },
    ],
    comments,
    agentTasks: [],
    tasks: [],
    facts: [],
    proposals: [],
  } as unknown as ProjectState;
}
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.clearAllMocks();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
async function render(project: ProjectState, resumeEvidence?: ReviewVisit) {
  const p = {
    project,
    actions,
    currentFile: resumeEvidence ? first : second,
    settings: DEFAULT_SETTINGS,
    agents: [{ id: 'codex' as const, name: '测试助手', available: true }],
    adapter: 'codex' as const,
    onReadPassage: vi.fn(),
    onSubmission: vi.fn(),
    onAdapter: vi.fn(),
    onOpen: vi.fn(),
    onCompare: vi.fn(),
    onCancel: vi.fn(),
    onSettings: vi.fn(),
    onRewrite: vi.fn(),
    onRefresh: vi.fn(),
    onRun: run,
    onTrace: trace,
    resumeEvidence,
  };
  await act(async () => root.render(<ReviewPanel {...p} />));
}
async function click(selector: string, title?: string) {
  const el = [...container.querySelectorAll<HTMLElement>(selector)].find(
    (e) => !title || e.textContent?.includes(title)
  );
  expect(el, title || selector).toBeTruthy();
  await act(async () => el!.click());
}
async function reopen(project: ProjectState) {
  const [note, origin] = actions.onSelect.mock.lastCall!;
  expect(note.anchor.filePath).toBe(first);
  await act(async () => root.render(null));
  await render(project, origin);
  expect(run).not.toHaveBeenCalled();
  expect(actions.onRevise).not.toHaveBeenCalled();
  expect(actions.onFeedback).not.toHaveBeenCalled();
  return origin;
}
it('从跨章报告点我来改，回到同一报告和原按钮，保留选章和未变化的勾选', async () => {
  const p = create([row(1), row(2, 'accepted')]);
  await render(p);
  await click('.review-switch input');
  await click('[data-comment="c-1"] input');
  await click('[data-comment="c-2"] button', '我来改');
  const mark = await reopen(p);
  expect(mark).toMatchObject({
    reportId: 'report',
    browser: { file: second, chapterOnly: true },
    feedback: { id: 'c-2', control: 'locate' },
  });
  expect(document.activeElement?.textContent).toBe('我来改');
  expect(container.querySelector('.review-switch label')?.textContent).toContain('第二章');
  expect(container.querySelector<HTMLInputElement>('[data-comment="c-1"] input')?.checked).toBe(true);
  await click('.comment-batch button', '一起改 1 处');
  expect(actions.onRevise).toHaveBeenCalledWith([p.comments[0]]);
});
it.each([true, false])('历史由报告决定，同稿早期意见与改稿前的意见用不同提示 · 同稿 %s', async (same) => {
  const p = create([row(9)]);
  p.comments[0].version = 'historical';
  if (!same) p.files[0].hash = 'revised';
  p.reviews!.push({ ...readingFixture([first, second]), id: 'later', createdAt: '4', completedAt: '5' });
  await render(p);
  await click('.review-switch button', '历史报告');
  const label = container.querySelector('[data-comment="c-9"]')?.textContent;
  expect(label).toContain(same ? '同稿早期意见' : '来自旧稿');
  expect(container.querySelector('.comment-actions')).toBeNull();
});
it.each([true,false])('另选前文时可以把同稿问题交给第二遍，不带邻章意见或作者拒绝的项 · %s', async carry => {
  const notes = [row(1),row(2,'rejected'),row(3)];
  for (const note of notes) note.taskId = 'reader';
  notes[0].anchor.filePath = second;
  notes[1].anchor.filePath = second;
  const p = create(notes);
  p.files.unshift({ ...p.files[0], path:'manuscript/开头.md' });
  await render(p);
  await click('[aria-label="另对照一章"]');
  await click('[role=option]', '开头');
  const label = Array.from(container.querySelectorAll('label')).find(el =>
    el.textContent?.includes('第二遍一并核对这版的 1 条待处理意见'));
  const box = label?.querySelector('input')!;
  expect(box.checked).toBe(true);
  if (!carry) {
    await act(async()=>box.click());
    expect(container.textContent).toContain('原意见移到历史');
  }
  await click('.review-compose button.primary');
  expect(run.mock.lastCall?.[9]).toBe('manuscript/开头.md');
  if (carry) expect(run.mock.lastCall?.[10]).toMatchObject({reportId:'report',pins:[{id:'c-1'}]});
  else expect(run.mock.lastCall?.[10]).toBeUndefined();
});
it('手动精读可只在本次另选较早章节，换章后不继承，普通精读仍用原先范围', async () => {
  const p = create([]);
  const earlier = 'manuscript/开头.md';
  p.files.unshift({ ...p.files[0], path: earlier });
  await render(p);
  const choice = '[aria-label="另对照一章"]';
  await click(choice);
  await click('[role=option]', '开头');
  expect(container.querySelector('.review-compose')?.textContent).toContain('仅本次在第二遍另对照');
  await click('.review-compose button.primary');
  expect(run).toHaveBeenCalledWith(second, 'chapter', 1, undefined, [second], undefined, expect.anything(),
    undefined, undefined, earlier);
  expect(container.querySelector(choice)?.textContent).toContain('不添加');
  await click(choice);
  await click('[role=option]', '开头');
  await click('[aria-label="选章"]');
  await click('[role=option]', '第一章');
  expect(container.querySelector(choice)).toBeNull();
  await click('.review-compose button.primary');
  expect(run.mock.lastCall?.[0]).toBe(first);
  expect(run.mock.lastCall?.[9]).toBeUndefined();
});
it('作者动了正文后返回，原报告转入历史，仍能查看对应那条意见，不混入现稿', async () => {
  const p = create([row(12)]);
  await render(p);
  await click('[data-comment="c-12"] button', '定位原句');
  p.reviews![0].stale = true;
  p.comments[0].version = 'historical';
  await reopen(p);
  expect(document.activeElement?.closest('[data-comment]')?.getAttribute('data-comment')).toBe('c-12');
  expect(document.activeElement?.className).toBe('history-title');
  expect(container.querySelector('.review-switch [aria-pressed=true]')?.textContent).toBe('历史报告');
  expect(container.querySelector('.comment-actions')).toBeNull();
});
it('在意见中筛选并翻页，回看第 37 条。原文版本已变的勾选不会交给助手', async () => {
  const p = create(Array.from({ length: 54 }, (_, i) => row(i, 'accepted')));
  await render(p);
  await click('.review-switch button', '意见');
  await click('.feedback-desk .choice-trigger');
  await click('[role=option]', '已采纳待改');
  const field = () => container.querySelector<HTMLInputElement>('[aria-label="搜索意见"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), '雨伞');
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('.comment-more');
  await click('[data-comment="c-16"] input');
  await click('[data-comment="c-36"] input');
  await click('[data-comment="c-36"] .comment-locate');
  p.comments[16].anchor.snapshotHash = 'edited';
  const mark = await reopen(p);
  expect(mark.desk).toMatchObject({ id: 'c-36', filter: 'accepted', query: '雨伞', limits: { open: 40 } });
  expect(field().value).toBe('雨伞');
  expect(container.querySelectorAll('[data-comment]')).toHaveLength(40);
  expect(document.activeElement?.closest('[data-comment]')?.getAttribute('data-comment')).toBe('c-36');
  expect(container.textContent).toContain('原文有变化');
  expect(container.textContent).not.toContain('一起改');
  await click('.feedback-receipt button', '仍适用');
  await click('.comment-batch button', '一起改 1 处');
  expect(actions.onRevise).toHaveBeenCalledWith([p.comments[36]]);
});
it('侧栏从第二页勾选后新增意见挤出旧选项，不修改屏幕外的内容', async () => {
  const notes = Array.from({ length: 40 }, (_, i) => row(i));
  const show = async (comments: ObserverComment[]) =>
    act(async () => root.render(<CommentList {...actions} running={false} comments={comments} />));
  await show(notes);
  await click('.comment-more');
  await click('[data-comment="c-39"] input');
  expect(container.textContent).toContain('一起改 1 处');
  await show([row(42), ...notes]);
  expect(container.querySelector('[data-comment="c-39"]')).toBeNull();
  expect(container.textContent).not.toContain('一起改');
  expect(container.textContent).toContain('重新核对');
});

function linkedProject() {
  const p = create([row(1), row(2)]);
  const report = p.reviews![0];
  report.commentSources = p.comments.map((c, i) => ({
    commentId: c.id,
    filePath: first,
    quote: c.anchor.quote,
    start: c.anchor.start,
    end: c.anchor.end,
    evidence: i ? [{ filePath: second, quote: '柜台下的伞还是湿的。' }] : [],
  }));
  return p;
}
it.each(['当前稿', '意见'])('从%s核对另一章的证据再回来，保留勾选和阅读位置', async (page) => {
  const p = linkedProject();
  await render(p);
  await click('.review-switch button', page);
  await click('[data-comment="c-1"] input');
  const selector = '[data-comment="c-2"] .comment-sources';
  expect(container.querySelectorAll('.comment-sources')).toHaveLength(1);
  await click(selector + ' .disclosure-trigger', '对照原文');
  await click(selector + ' [data-evidence] button', '第二章');
  const mark = trace.mock.lastCall![0];
  expect(mark).toMatchObject({
    reportId: 'report',
    filePath: second,
    hash: 'current',
    quote: '柜台下的伞还是湿的。',
    browser: { file: second },
  });
  expect(page === '意见' ? mark.desk : mark.feedback).toMatchObject({ id: 'c-2', point: mark.point });
  await act(async () => root.render(null));
  await render(p, evidenceBack(mark));
  expect(container.querySelector<HTMLInputElement>('[data-comment="c-1"] input')?.checked).toBe(true);
  expect(container.querySelector(selector + ' > .disclosure-trigger')?.getAttribute('aria-expanded')).toBe(
    'true'
  );
  expect(container.querySelector(selector + ' [data-evidence]')?.closest('[hidden]')).toBeNull();
  expect(document.activeElement).toBe(container.querySelector(selector + ' [data-evidence] button'));
  expect(run).not.toHaveBeenCalled();
  expect(actions.onRevise).not.toHaveBeenCalled();
});
it('复核解释可以回到之前的铺垫，历史旁证只显示原句', async () => {
  const p = linkedProject();
  const report = p.reviews![0];
  report.coldResolutions = [
    {
      filePath: second,
      quote: '她能用伞了吗？',
      reason: '此前已经交给她',
      decision: 'dismiss',
      evidence: [{ filePath: first, quote: '他递来一把伞。' }],
    },
  ];
  await render(p);
  await click('[data-evidence="counter-0-0"] button', '第一章');
  expect(trace.mock.lastCall![0]).toMatchObject({ filePath: first, quote: '他递来一把伞。' });
  await act(async () => root.render(null));
  report.stale = true;
  await render(p);
  await click('.review-switch button', '历史报告');
  expect(container.querySelector('.comment-sources')?.textContent).toContain('柜台下的伞还是湿的。');
  expect(container.querySelector('.comment-sources [data-evidence] button')).toBeNull();
  expect(container.querySelector('[data-evidence="counter-0-0"] button')).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it('同稿重读时只标出正在读的主章，已有意见不能伪装成本轮的新结论', async () => {
  const before = create([row(1)]);
  const underway = {
    ...readingFixture([first]),
    id: 'again',
    createdAt: '5',
    taskId: 'active',
    status: 'running' as const,
  };
  underway.sources.unshift({ filePath: second, hash: 'current', referenceOnly: true });
  const project = { ...before, reviews: [...before.reviews!, underway] };
  await render(project);
  expect(container.querySelector('header')?.textContent).toContain('1 章正在精读');
  expect(container.querySelector('header')?.textContent).toContain('1 / 2');
  await click('.review-switch button', '意见');
  expect(container.querySelector('.feedback-desk')?.textContent).toContain('此前的意见');
  expect(container.querySelector('.feedback-desk')?.textContent).toContain('雨伞 1');
  await render({ ...project, reviews: [...before.reviews!, { ...underway, status: 'failed' }] });
  expect(container.querySelector('header')?.textContent).not.toContain('正在精读');
  expect(container.querySelector('header')?.textContent).toContain('1 / 2');
  expect(container.querySelector('.feedback-desk')?.textContent).not.toContain('本轮还在');
  expect(run).not.toHaveBeenCalled();
});
it('仅剩旧意见时直接进入待核实。复查完成后原筛选没有结果，仍能直接转到新意见', async () => {
  const changed = { ...row(5), version: 'needs-review' as const };
  const project = create([changed]);
  await render(project);
  await click('.review-switch button', '意见');
  expect(container.querySelector('.review-switch')?.textContent).toContain('意见 · 1 待核实');
  expect(container.querySelector('.feedback-desk')?.textContent).toContain('雨伞 5');
  await render(create([{ ...row(5), status: 'resolved' }, row(6)]));
  await click('.feedback-desk button', '查看 1 条待处理');
  expect(container.querySelector('.feedback-desk')?.textContent).toContain('雨伞 6');
  expect(actions.onFeedback).not.toHaveBeenCalled();
});

it('审阅途中说明是否核对这次交付，换成只读稿件的任务不沿用上一次写作要求', async () => {
  const book = create([]);
  const active = {
    ...readingFixture([second]),
    id: 'running',
    taskId: 'reading',
    createdAt: '5',
    status: 'running' as const,
  };
  await render({
    ...book,
    reviews: [{ ...active, sourceWriterTaskId: 'writer', writingRequirements: '只改两处。' }],
  });
  expect(container.textContent).toContain('再核对资料和本轮写作要求');
  await render({ ...book, reviews: [active] });
  expect(container.textContent).not.toContain('再核对资料和本轮写作要求');
  expect(run).not.toHaveBeenCalled();
});

it('选中空章时明示全书列表的范围，不能给空章第一章的结论', async () => {
  const book = create([]);
  book.files[1].bodyCharacters = 0;
  book.manuscriptStats.draftedChapterCount = 1;
  book.reviews = [readingFixture([first])];
  await render(book);
  expect(container.querySelector('.review-switch')?.textContent).toContain('全书记录');
  expect(container.querySelector('.reading-result')?.textContent).toBe('');
  expect(container.querySelector('.review-report h3')?.textContent).toContain('第一章');
  await click('.review-switch input');
  expect(container.querySelector('.review-switch')?.textContent).not.toContain('全书记录');
  expect(container.querySelector('.review-report')).toBeNull();
  expect(container.querySelector('.review-empty')?.textContent).toContain('第二章');
});

it('连读失败后可从同版精读回原报告，不重新请求或覆盖缺口', async () => {
  const book = create([]);
  const sole = readingFixture([first]);
  const gap = { ...readingFixture([first, second]), id: 'gap', createdAt: '5', status: 'failed' as const };
  await render({ ...book, reviews: [sole, gap] });
  expect(container.querySelector('header')?.textContent).toContain('0 / 2');
  expect(container.querySelector('#report-gap')).toBeTruthy();
  await click('header .review-updates button', '另有 1 章可回看同版精读');
  await click('header .review-updates button', '第一章');
  expect(container.querySelector('#report-report')).toBeTruthy();
  expect(container.querySelector('header')?.textContent).toContain('0 / 2');
  expect(run).not.toHaveBeenCalled();
});
it('第二章重读后，早先的联合报告仅能归入第二章历史，能从第一章进入且不可再提交第二章', async () => {
  const book = create([]);
  const joint = readingFixture([first, second]);
  const recent = { ...readingFixture([second]), id: 'new', createdAt: '4', status: 'failed' as const };
  await render({ ...book, reviews: [joint, recent] });
  expect(container.querySelectorAll('.review-report')).toHaveLength(2);
  expect(container.querySelector('.reading-result')?.getAttribute('data-tone')).toBe('warning');
  const earlier = '#report-report';
  expect(container.querySelector(earlier)?.textContent).toContain('第二章已有后续审阅');
  await click('.review-switch input');
  expect(container.querySelector(earlier)).toBeNull();
  expect(container.querySelector('#report-new')).toBeTruthy();
  await click('.review-switch button', '历史报告');
  expect(container.querySelector(earlier)).toBeTruthy();
  expect(container.querySelector(earlier)?.textContent).not.toContain('退回改稿');
  await click('.review-switch button', '当前稿');
  await click('.review-switch input');
  await click(earlier + ' button', '退回改稿');
  const pick = document.querySelectorAll<HTMLInputElement>('.author-revision fieldset input');
  expect([...pick].map((c) => [c.disabled, c.checked])).toEqual([
    [false, false],
    [true, false],
  ]);
  expect(document.querySelector('.author-revision')?.textContent).toContain('请用较新的审阅记录');
  expect(run).not.toHaveBeenCalled();
});

it('只看某一章的联合报告时默认选这一章。起草中该章重读也不会改选其他章', async () => {
  const book = create([]);
  const joint = readingFixture([second, first]);
  await render({ ...book, reviews: [joint] });
  await click('.review-switch input');
  await click('#report-report button', '退回改稿');
  const selected = () =>
    [...document.querySelectorAll<HTMLInputElement>('.author-revision fieldset input')].map((b) => b.checked);
  expect(selected()).toEqual([true, false]);
  const text = document.querySelector<HTMLTextAreaElement>('.author-revision textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      text,
      '我要保留后半句。'
    );
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const submit = () => document.querySelector<HTMLButtonElement>('.author-revision button[type="submit"]')!;
  expect(submit().disabled).toBe(false);
  await render({ ...book, reviews: [joint, { ...readingFixture([second]), id: 'later', createdAt: '5' }] });
  expect(selected()).toEqual([false, false]);
  expect(text.value).toBe('我要保留后半句。');
  expect(submit().disabled).toBe(true);
  expect(document.querySelector('.author-revision')?.textContent).toContain('重新选择');
  expect(run).not.toHaveBeenCalled();
});

it.each([1, 2])('审改里对别章的 %i 条意见直接复查，用这次的结果回执，不拉起编辑器', async (count) => {
  const notes = Array.from({ length: count }, (_, i) => ({ ...row(5 + i), version: 'needs-review' as const }));
  const project = create(notes);
  const task = { id: 'picked', state: 'running', role: 'observer', adapterId: 'codex' };
  run.mockResolvedValueOnce(task);
  await render(project);
  await click('.review-switch button', '意见');
  await click('.feedback-desk button', count === 1 ? '复查这条' : '一起复查这 2 条');
  expect(run).toHaveBeenCalledTimes(1);
  expect(run.mock.lastCall?.slice(0, 6)).toEqual([first, 'chapter', 1, undefined, undefined, undefined]);
  expect(run.mock.lastCall?.[8]).toEqual(notes.map(pinRecheck));
  expect(actions.onSelect).not.toHaveBeenCalled();
  expect(actions.onFeedback).not.toHaveBeenCalled();
  const result = () => container.querySelector('.recheck-result')?.textContent;
  await render({ ...project, agentTasks: [task] as ProjectState['agentTasks'] });
  expect(result()).toContain('第一章 · 正在复查 ' + count + ' 条意见');
  const report = {
    ...readingFixture([first]),
    id: 'current1',
    taskId: task.id,
    createdAt: '4',
    completedAt: '5',
    recheckTargets: notes.map((c) => ({
      commentId: c.id,
      version: pinRecheck(c).version,
      filePath: first,
      quote: c.anchor.quote,
      summary: c.summary,
      suggestion: '原句修改',
    })),
    rechecks: notes.map((c) => ({
      commentId: c.id,
      version: pinRecheck(c).version,
      filePath: first,
      result: 'resolved' as const,
      reason: '原句修改',
      quote: '她打开门，收了伞。',
      anchor: {
        filePath: first,
        start: 0,
        end: '她打开门，收了伞。'.length,
        quote: '她打开门，收了伞。',
        prefix: '',
        suffix: '',
        snapshotId: 'a',
        snapshotHash: 'current',
      },
    })),
  };
  await render({
    ...project,
    comments: notes.map((c) => ({ ...c, status: 'resolved', version: 'historical' })),
    reviews: [report, ...(project.reviews ?? [])],
    agentTasks: [{ ...task, state: 'completed' }] as ProjectState['agentTasks'],
  });
  expect(result()).toContain('本轮复查 · ' + count + ' 条已解决');
  await click('.recheck-result button', '查看本轮依据');
  expect(container.querySelector('#report-current1')).toBeTruthy();
  expect(run).toHaveBeenCalledTimes(1);
});

it('准备复查失败不消除取舍或报成功，下次重试抹去上次的报错', async () => {
  const project = create([{ ...row(8), version: 'needs-review' }]);
  run.mockRejectedValueOnce(new Error('请先保存邻章')).mockResolvedValueOnce({ id: 'again' });
  await render(project);
  await click('.review-switch button', '意见');
  await click('.feedback-desk button', '复查这条');
  expect(container.querySelector('.recheck-result')?.textContent).toContain('请先保存邻章');
  await click('.feedback-desk button', '复查这条');
  expect(container.textContent).not.toContain('请先保存邻章');
  expect(container.textContent).toContain('尚未取得本轮复查结果');
  expect(actions.onFeedback).not.toHaveBeenCalled();
});

it('初读中有依据和读者设想分开显示，旧报告不冒称已区分，不为推想提供原文定位', async () => {
  const report = readingFixture([first]);
  const scene = report.coldReading!.readings[0].sceneTrace![0];
  const render = async () =>
    act(async () => root.render(<ReviewEvidence report={report} onOpen={vi.fn()} />));
  await render();
  const group = container.querySelector('.review-scene-map')!;
  await act(async () => group.querySelector('button')!.click());
  expect(group.textContent).toContain('位置与人物');
  expect(group.textContent).not.toContain('读时推想');
  scene.readerInference = '我猜她单手撑伞';
  await render();
  expect(group.textContent).toContain('读时推想');
  expect(group.textContent).toContain('我猜她单手撑伞');
  expect(group.querySelector('[data-evidence]')?.textContent).not.toContain('我猜她单手撑伞');
  scene.readerInference = '';
  await render();
  expect(group.textContent).not.toContain('读时推想');
});

it('对白与跨章依据分别定位，读者返回顺序不改变依据的章名', async () => {
  const report = readingFixture([first, second]);
  report.coldReading!.readings.reverse()[0].dialogueChecks = [
    {quote:'拿走。', intendedAction:'搬走行李', basis:'previous-chapter', priorEvidence:'她把箱子推过来。'},
  ];
  await act(async () => root.render(<ReviewEvidence report={report} onOpen={vi.fn()} onTrace={trace} />));
  const group = container.querySelector('.review-scene-map')!;
  await act(async () => group.querySelector('button')!.click());
  const locate = (key: string) => group.querySelector<HTMLButtonElement>('[data-evidence="'+key+'"] button')!;
  await act(async () => locate('dialogue-0-0').click());
  expect(trace).toHaveBeenLastCalledWith(expect.objectContaining({filePath:second, quote:'拿走。'}));
  await act(async () => locate('cue-0-0').click());
  expect(trace).toHaveBeenLastCalledWith(expect.objectContaining({filePath:first, quote:'她把箱子推过来。'}));
});

it('按同章同句对看初读和复核，保留正文、复核和旁证的原始返回位置', async () => {
  const report = readingFixture([first, second]);
  const quote = '往哪儿去？';
  for (const page of report.coldReading!.readings) {
    page.frictions.push({ quote, difficulty: '谁在问', suggestion: '添个称呼' });
  }
  report.coldResolutions = [
    { filePath: second, quote, decision: 'dismiss', reason: '前面提了名字', evidence: [{ filePath: first, quote: '她先招呼了。' }] },
    { filePath: first, quote, decision: 'retain', reason: '两人都在场' },
  ];
  await act(async () => root.render(<ReviewEvidence report={report} onOpen={vi.fn()} onTrace={trace} />));
  const list = container.querySelector<HTMLElement>('.review-questions')!;
  const cards = list.querySelectorAll('article');
  expect(list.querySelector('button')!.textContent).toContain('初读的 2 处疑问与复核');
  expect(cards[0].textContent).toContain('保留意见');
  expect(cards[0].textContent).toContain('两人都在场');
  expect(cards[0].textContent).not.toContain('前面提了名字');
  expect(cards[1].textContent).toContain('复核 · 已排除');
  expect(cards[1].querySelector('[data-evidence="friction-1-0"]')!.textContent).toContain('前面提了名字');
  expect(cards[1].querySelectorAll('blockquote')).toHaveLength(2);
  expect(cards[1].querySelector('[data-evidence="decision-0"]')).toBeTruthy();
  await act(async () => restoreEvidenceFocus(container, 'counter-0-0'));
  const counter = cards[1].querySelector<HTMLButtonElement>('[data-evidence="counter-0-0"] button')!;
  expect(document.activeElement).toBe(counter);
  expect(counter.closest('[hidden]')).toBeNull();
  expect(cards[1].querySelector('.disclosure:last-child [data-reveal-panel]')?.hasAttribute('hidden')).toBe(true);
  await act(async () => counter.click());
  expect(trace).toHaveBeenCalledWith(expect.objectContaining({ filePath: first, hash: 'current', point: 'counter-0-0' }));
  await act(async () => restoreEvidenceFocus(container, 'decision-1'));
  expect(document.activeElement).toBe(cards[0].querySelector('[data-evidence="decision-1"]'));
  await act(async () => cards[1].querySelector<HTMLButtonElement>('blockquote button')!.click());
  expect(trace).toHaveBeenLastCalledWith(expect.objectContaining({ filePath: second, point: 'friction-1-0', quote }));
});

it.each(['failed', 'cancelled', 'running', 'incomplete', 'clear'] as const)(
  '初读留下了疑问，%s 报告没有复核记录时不说引句对不上',
  async (status) => {
    const report = readingFixture([first]);
    report.status = status;
    report.coldReading!.readings[0].frictions = [
      { quote: '雨停了。', difficulty: '谁在等雨停', suggestion: '多等片刻' },
      { quote: '去吧。', difficulty: '说给谁听', suggestion: '' },
    ];
    if (status === 'failed') delete report.coldResolutions;
    else report.coldResolutions = [];
    await act(async () => root.render(<ReviewEvidence report={report} onOpen={vi.fn()} />));
    const list = container.querySelector('.review-questions')!;
    expect(list.textContent).toContain('初读的 2 处疑问');
    expect(list.textContent).toContain('谁在等雨停');
    expect(list.textContent).toContain('说给谁听');
    expect(list.textContent?.match(/本次没有记录这些疑问的复核结果/g)).toHaveLength(1);
    expect(list.textContent).not.toMatch(/无法单独对应|已排除|保留意见/);
  }
);

it('只答了其中一处时，其余疑问不冒用已配对的结论', async () => {
  const report = readingFixture([first]);
  report.status = 'incomplete';
  report.coldReading!.readings[0].frictions = ['回家。', '下车。'].map(quote => ({
    quote, difficulty: '说给谁听', suggestion: '',
  }));
  report.coldResolutions = [{ filePath: first, quote: '下车。', decision: 'retain', reason: '需交代' }];
  await act(async () => root.render(<ReviewEvidence report={report} onOpen={vi.fn()} />));
  const list = container.querySelector('.review-questions')!;
  const cards = list.querySelectorAll('article');
  expect(cards[0].textContent).toContain('这处疑问没有对应的复核记录');
  expect(cards[0].textContent).not.toContain('需交代');
  expect(cards[1].textContent).toContain('需交代');
  expect(list.textContent).not.toMatch(/无法单独对应|本次没有记录这些疑问的复核结果/);
});

it('同章同句多处、只重合部分和缺复核的疑点不配对，原记录各出现一次', async () => {
  const report = readingFixture([first]);
  const page = report.coldReading!.readings[0];
  page.frictions = ['等等。', '等等。', '走。', '好。', '嗯。'].map((quote, i) => ({
    quote, difficulty: '第一遍' + i, suggestion: '',
  }));
  report.coldResolutions = ['等等。', '走。', '走。', '那就好。'].map((quote, i) => ({
    filePath: first, quote, decision: 'dismiss', reason: '第二遍' + i,
  }));
  report.status = 'incomplete';
  const {pairs, separate} = readingQuestions(report);
  expect(pairs.every(row => !row.decision)).toBe(true);
  expect(separate).toHaveLength(4);
  await act(async () => root.render(<ReviewEvidence report={report} onOpen={vi.fn()} />));
  const list = container.querySelector('.review-questions')!;
  expect(list.querySelectorAll('article')).toHaveLength(9);
  expect(list.textContent?.match(/无法单独对应/g)).toHaveLength(5);
  expect(list.textContent).toContain('单列的复核原句');
  expect(list.textContent).not.toContain('已排除');
  expect(list.textContent?.match(/待核对/g)).toHaveLength(4);
  expect(new Set(Array.from(list.querySelectorAll('[data-evidence]'), row => row.getAttribute('data-evidence'))).size).toBe(9);
});

it('复核有缺项不替作者确认，旧报告缺初读仍可读复核原句', async () => {
  const report = readingFixture([first]);
  const quote = '听见啦。';
  report.coldReading!.readings[0].frictions = [{ quote, difficulty: '听见谁', suggestion: '不改' }];
  report.coldResolutions = [{ filePath: first, quote, decision: 'author-choice', reason: '留白',
    choice: { commentId: 'x', messageId: 'y', evidenceIndex: 0, hash: 'abc' } }];
  report.status = 'incomplete';
  const render = () => act(async () => root.render(<ReviewEvidence report={report} onOpen={vi.fn()} />));
  await render();
  expect(container.querySelector('.review-questions')?.textContent).toContain('复核 · 待核对');
  expect(container.textContent).not.toContain('尊重作者取舍');
  delete report.coldReading;
  await render();
  expect(container.querySelector('.review-questions')?.textContent).toContain('复核时引用的原句');
  expect(container.querySelector('[data-evidence="decision-0"]')?.textContent).toContain('留白');
});
