// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expect, it, beforeEach, afterEach, vi } from 'vitest';
import { GoalPanel } from '../src/components/GoalPanel';
import type { Goal, ProjectState } from '../src/shared/types';

const first = 'manuscript/雨季/一.md',
  second = 'manuscript/旱季/二.md';
const updateGoal = vi.fn();
const refresh = vi.fn(async () => {});
let root: Root, host: HTMLDivElement;

const goal = (id: string, title: string, level: Goal['level'], filePath?: string): Goal => ({
  id,
  title,
  level,
  filePath,
  status: 'active',
  authority: 'author-pinned',
  description: '留下原来的口气',
  updatedAt: 'v1',
});
const book = goal('b', '找到地图', 'work'),
  volume = goal('v', '水淹桥面', 'volume', 'manuscript/雨季'),
  chapter = goal('c', '借来一只船', 'chapter', first),
  other = goal('d', '预备渡河', 'chapter', second);
const render = async (goals: Goal[], currentFile = first) => {
  const project = {
    root: 'sandbox',
    localCopyId: 'copy',
    manifest: { projectId: 'p', activeWorkId: 'w' },
    files: [first, second].map((path) => ({ category: 'manuscript', path })),
    goals,
    continueCard: { lastFile: second },
  } as unknown as ProjectState;
  await act(async () =>
    root.render(<GoalPanel project={project} currentFile={currentFile} onRefresh={refresh} />)
  );
};
const click = async (name: string) => {
  const button = [...(document.querySelector('[role=dialog]') ?? document).querySelectorAll('button')].find(
    (el) => el.textContent?.trim() === name
  );
  if (!button) throw Error('未找到 ' + name);
  await act(async () => button.click());
};
const title = () => document.querySelector<HTMLInputElement>('input[name=title]')!;
const selected = () => document.querySelector('.goal-levels [aria-pressed=true]')?.textContent;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('workbench', { updateGoal });
  host = document.createElement('div');
  host.id = 'root';
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it('同时呈现书、卷和当前章，保存只改所选卷的版本', async () => {
  await render([book, volume, chapter, other]);
  expect(selected()).toBe('本章');
  for (const row of [book, volume, chapter]) expect(host.textContent).toContain(row.title);
  expect(host.textContent).not.toContain(other.title);
  await click('本卷');
  await click('调整目标');
  expect(title().value).toBe(volume.title);
  title().value = '河床露出来';
  await click('保存目标');
  expect(updateGoal).toHaveBeenCalledWith(
    expect.objectContaining({
      id: volume.id,
      title: '河床露出来',
      expectedUpdatedAt: 'v1',
      filePath: volume.filePath,
      level: 'volume',
    }),
    { projectRoot: 'sandbox', localCopyId: 'copy', projectId: 'p', workId: 'w' }
  );
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role=status]')?.textContent).toContain('已保存');
});
it('编辑中刷新和切章不能重定向到新章，冲突后保留输入', async () => {
  await render([chapter, other]);
  await click('调整目标');
  title().value = '留住这行字';
  await render([{ ...chapter, updatedAt: 'v2', title: '改成上岸' }, other], second);
  updateGoal.mockRejectedValueOnce(new Error('目标或适用章节已经变化'));
  await click('保存目标');
  expect(updateGoal.mock.calls[0][0]).toMatchObject({
    id: 'c',
    expectedUpdatedAt: 'v1',
    title: '留住这行字',
    filePath: first,
  });
  expect(title().value).toBe('留住这行字');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('变化');
  await click('取消');
  expect(host.querySelector('h3')?.textContent).toBe(other.title);
});
it('暂停后仍停在本章，可恢复原目标，并发新增时隐藏恢复入口', async () => {
  await render([book, volume, chapter]);
  await click('暂停目标');
  expect(updateGoal.mock.calls[0][0]).toMatchObject({ id: 'c', status: 'paused', expectedUpdatedAt: 'v1' });
  const paused: Goal = { ...chapter, status: 'paused', updatedAt: 'v2' };
  await render([book, volume, paused]);
  expect(selected()).toBe('本章');
  expect(host.querySelector('h3')?.textContent).toContain('尚未设置');
  await click('恢复目标');
  expect(updateGoal.mock.calls[1][0]).toMatchObject({
    id: 'c',
    filePath: first,
    status: 'active',
    expectedUpdatedAt: 'v2',
  });
  await render([book, paused, { ...chapter, id: 'new' }]);
  expect(host.textContent).not.toContain('恢复目标');
});
it('没有章节的旧路线可带入编辑，取消不保存，确认时只创建所选章目标', async () => {
  const earlier = goal('old', '旧路线', 'chapter');
  await render([earlier]);
  await click('本章');
  await click('用作本章目标');
  expect(title().value).toBe('旧路线');
  await click('取消');
  expect(updateGoal).not.toHaveBeenCalled();
  await click('用作本章目标');
  await click('保存目标');
  expect(updateGoal.mock.calls[0][0]).toMatchObject({
    id: undefined,
    title: '旧路线',
    level: 'chapter',
    filePath: first,
    expectedUpdatedAt: '',
  });
});

import { TasksPanel } from '../src/components/TasksPanel';

async function tasks() {
  const updateTask = vi.fn();
  vi.stubGlobal('workbench', { updateTask, updateGoal });
  const project = {
    root: 'sandbox',
    localCopyId: 'copy',
    manifest: { projectId: 'p', activeWorkId: 'w' },
    files: [
      ...[first, second, ...Array.from({ length: 80 }, (_, n) => 'manuscript/春/第' + n + '章.md')].map(
        (path) => ({ category: 'manuscript', path })
      ),
      { category: 'canon', path: 'canon/河道.md' },
      { category: 'canon', path: 'canon/坏文件.md', unreadable: true },
    ],
    goals: [book],
    continueCard: { lastFile: second },
    comments: [],
    proposals: [],
    reviews: [],
    agentTasks: [],
    tasks: ['normal', 'low', 'critical', 'high'].map((priority, i) => ({
      priority,
      id: 'task' + i,
      title: '第' + i + '件事',
      description: '',
      level: 'chapter',
      kind: 'writing',
      status: 'next',
      assignee: 'author',
      updatedAt: 'v' + i,
      links: [first],
      completionCriteria: [],
    })),
  } as unknown as ProjectState;
  const props = {
    project,
    currentFile: first,
    onRefresh: refresh,
    onOpen: vi.fn(),
    onPrepare: vi.fn(),
    onRetry: vi.fn(),
    onReview: vi.fn(),
    onRoutes: vi.fn(),
    onInspect: vi.fn(),
  };
  await act(async () => root.render(<TasksPanel {...props} />));
  return { updateTask, props };
}
it('优先级在任务列表可见，点同名文件时能核对卷名', async () => {
  const { props } = await tasks();
  const cards = [...host.querySelectorAll('article')];
  expect(cards.map((card) => card.querySelector('b')?.textContent)).toEqual([
    '第2件事',
    '第3件事',
    '第0件事',
    '第1件事',
  ]);
  expect(cards[0].textContent).toContain('关键');
  await click('雨季 · 一');
  expect(props.onOpen).toHaveBeenCalledWith(first);
});
it('记事时按名称关联当前章和资料，解除关联不会删除文件或改变权限', async () => {
  const { updateTask } = await tasks();
  await click('记一件事');
  title().value = '别忘了船吃水多深';
  const summary = document.querySelector<HTMLElement>('[role=dialog] details summary')!;
  await act(async () => summary.click());
  expect(document.querySelector('textarea[name=links]')).toBeNull();
  await click('关联当前文件 · 雨季 · 一');
  await click('添加关联文件');
  const search = document.querySelector<HTMLInputElement>('[role=dialog] [role=combobox]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '河道');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.querySelectorAll('[role=option]')).toHaveLength(1);
  await click('设定 · 河道');
  await click('雨季 · 一');
  await click('关联当前文件 · 雨季 · 一');
  await click('保存任务');
  const [data, scope] = updateTask.mock.calls[0];
  expect(data).toMatchObject({ level: 'chapter', links: ['canon/河道.md', first], title: '别忘了船吃水多深' });
  expect(data).not.toHaveProperty('writePaths');
  expect(data).not.toHaveProperty('readPaths');
  expect(scope).toMatchObject({ projectId: 'p', workId: 'w' });
});
