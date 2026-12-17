// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BatchPreview } from '../src/components/study/BatchPreview';
import { AttemptView } from '../src/components/study/StudyPages';
import { Workshop } from '../src/components/study/Workshop';
import {
  parseBriefs,
  type StudyApi,
  type StudyAttempt,
  type StudyNotebook,
  type StudyStatus,
} from '../src/shared/writing-study';
import { batchTitles } from '../src/shared/study-batches';

let holder: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  holder = document.createElement('div');
  document.body.append(holder);
  root = createRoot(holder);
});
afterEach(async () => {
  await act(async () => root.unmount());
  holder.remove();
  vi.unstubAllGlobals();
});
function single(): StudyNotebook {
  return {
    id: 'local',
    title: '隔离检查',
    created: 'time',
    items: [{ brief: parseBriefs('【试写】01 临时\n【要求】核验')[0], hash: 'sha', attempts: [] }],
  };
}
function click(label: string) {
  const button = [...holder.querySelectorAll('button')].find((el) => el.textContent?.includes(label));
  expect(button).toBeDefined();
  return act(async () => button!.click());
}
it('换组只改窗口里的预览，点击执行后清单与预算一致', async () => {
  const run = vi.fn();
  await act(async () =>
    root.render(<BatchPreview book={single()} model="test" effort="medium" disabled={false} run={run} />)
  );
  await click(batchTitles.core);
  expect(holder.querySelectorAll('[role=option]')).toHaveLength(Object.keys(batchTitles).length);
  await click(batchTitles.developer);
  expect(holder.querySelector('[role=listbox]')).toBeNull();
  expect(document.activeElement?.textContent).toBe(batchTitles.developer);
  expect(holder.textContent).toContain('1 篇 · 6 项 · 最多 11 次请求');
  expect(holder.textContent).toContain('试验 · 原交付格式 × 1');
  expect(run).not.toHaveBeenCalled();
  await click('按预览执行本批');
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0][0]).toMatchObject({
    name: 'developer',
    maximum: 11,
    manifest: ['B', 'D', 'E', 'noSkills', 'legacyOutput', 'routes'].map((k) => 'sha/write/' + k),
  });
});
it('查看冻结稿时发起其他批次，也能暂停并隐藏初稿，全文可逐段浏览', async () => {
  const book = single();
  const text = '段落甲。\n\n　段落乙。\n';
  book.items[0].attempts.push({
    id: 'old',
    method: 'C',
    briefHash: 'sha',
    state: 'completed',
    model: 'test',
    effort: 'medium',
    started: new Date().toISOString(),
    stage: '完成',
    steps: [
      { stage: '初稿', task: { id: 'a', role: 'writer', state: 'completed', startedAt: 'time' }, text },
    ],
  });
  const s: StudyStatus = {
    books: [{ id: book.id, title: book.title, created: book.created }],
    book,
    available: ['D', 'B', 'E'],
  };
  const api: StudyApi = {
    state: async () => s,
    register: vi.fn(),
    attach: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(async () => {}),
    judge: vi.fn(),
    combine: async () => ({ ...s, work: { id: book.id, remaining: 2, stopping: false, method: 'B' } }),
  };
  await act(async () => root.render(<Workshop api={api} workspace={null} />));
  await click('写作助手初稿');
  await click('原版初稿 · 只读');
  expect(holder.querySelector('article')).toBeNull();
  expect(holder.querySelector('.study-attempt .study-receipt')!.textContent).toContain('8 字 · 6 汉字');
  await click('阅读全文与意见');
  expect(holder.querySelector('article')?.textContent).toBe(text);
  expect(holder.querySelectorAll('article [role=paragraph]').length).toBeGreaterThan(1);
  await act(async () => holder.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click('按预览执行本批');
  expect(holder.textContent).toContain('通用深写 · 另有 2 项');
  expect(holder.textContent).toContain('立即停止');
  await click('本项后暂停');
  expect(api.stop).toHaveBeenCalledWith(true);
});

it.each([
  ['【原稿】甲。', '# 第一章\n\n甲。\n\n𠀀乙？', '已保存 5 字 · 3 汉字 · 接写部分 3 字 · 2 汉字'],
  ['【原稿】前中后\n【写法】润色\n【选段】中', '# 第一章\n\n前“乙。”后', '改后选段 4 字 · 1 汉字'],
  ['【原稿】前中后\n【写法】润色\n【选段】中', '# 第一章\n\n前乙错', '未定位本次范围'],
  ['【原稿】甲。\n【写法】重写', '# 第一章\n\n第一章\n\n甲1。<!--注-->', '已保存 3 字 · 1 汉字'],
])('存稿页区分整章与本次交付，%s', async (source, text, label) => {
  const brief = parseBriefs('【试写】01 计数\n【要求】校验\n' + source)[0];
  const attempt = {
    id: 'check',
    method: 'D',
    briefHash: 'sha',
    state: 'completed',
    model: 'fixture',
    effort: 'medium',
    started: 'time',
    stage: '完成',
    steps: [
      { stage: '初稿', task: { id: 'a', role: 'writer', state: 'completed', startedAt: 'time' }, text },
    ],
  } satisfies StudyAttempt;
  await act(async () => root.render(<AttemptView brief={brief} attempt={attempt} />));
  expect(holder.querySelector('.study-receipt')!.textContent).toContain(label);
  expect(holder.textContent).not.toContain('undefined');
});

it('首次读本轮存稿跳过补读与落选稿，改稿完成时不偷换正在读的页', async () => {
  const { brief } = single().items[0];
  const step = (id: string) => ({ id, role: 'writer' as const, state: 'completed' as const, startedAt: 'time' });
  const attempt: StudyAttempt = {
    id: 'a', method: 'B', briefHash: 'sha', state: 'running', model: 'fixture', effort: 'medium',
    started: 'time', stage: '试改', finalHash: 'v1',
    steps: [
      { stage: '查找前文', task: step('1'), explanation: '已补读' },
      { stage: '初稿', task: step('2'), text: '首稿内容', hash: 'v1' },
    ],
  };
  const render = (a: StudyAttempt) => act(async () => root.render(<AttemptView brief={brief} attempt={a} />));
  const article = () => holder.querySelector('article')?.textContent;
  await render(attempt);
  await click('阅读全文与意见');
  expect(article()).toBe('首稿内容');
  const final: StudyAttempt = { ...attempt, state: 'completed', finalHash: 'v2', steps: [
    ...attempt.steps,
    { stage: '试改', task: step('3'), text: '本轮定稿', hash: 'v2' },
    { stage: '复核两稿', task: step('4'), reviewedHash: 'v2', text: '本轮定稿', hash: 'v2' },
  ] };
  await render(final);
  expect(article()).toBe('首稿内容');
  expect(holder.textContent).toContain('当前查看的正文与本轮存稿不同');
  await click('收起全文与意见');
  expect(holder.querySelector('.study-receipt')?.textContent).toContain('试改');
  await click('阅读全文与意见');
  expect(article()).toBe('本轮定稿');
  expect(holder.textContent).not.toContain('与本轮存稿不同');
  await click('查找前文');
  expect(article()).toBeUndefined();
  expect(holder.textContent).toContain('已补读');
});
