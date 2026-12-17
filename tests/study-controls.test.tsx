// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BatchPreview } from '../src/components/study/BatchPreview';
import { Workshop } from '../src/components/study/Workshop';
import {
  parseBriefs,
  type StudyApi,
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
