// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { ReadingRoom } from '../src/components/blind/ReadingRoom';
import {
  newReader,
  readerStore,
  submitVote,
  reveal,
  type ReadingBook,
  type Preference,
} from '../src/shared/blind-book';

const paper = {
  title: '测试',
  intent: '匿名阅读',
  notes: '其他资料',
  id: 'one',
  papers: [
    { text: '甲页文字。\n\n第二段。', version: '01', label: '未公开甲' },
    { text: '乙页文字。\n\n第二段。', version: '02', label: '未公开乙' },
  ],
} as const;
const book: ReadingBook = {
  id: 'set',
  title: '试验',
  expected: 1,
  spreads: [{ ...paper, papers: [...paper.papers] }],
};
const pick: Preference = { choice: 'left', reason: '测试', seen: false, marks: [], dimensions: {} };
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function click(name: string) {
  const el = Array.from(host.querySelectorAll('button')).find((x) => x.textContent === name)!;
  expect(el, name).toBeTruthy();
  act(() => el.click());
}
function enter(key = 1) {
  act(() => root.render(<ReadingRoom key={key} book={book} />));
  const input = host.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '读者');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  click('开始或继续阅读');
}
it('匿名顺序与首次记录稳定，身份不混算，跨标签页不覆盖', () => {
  const source = newReader(book, '试用', 'test', () => 0.3);
  const a = readerStore(localStorage, book, '试用');
  a.save(source);
  const b = readerStore(localStorage, book, '试用');
  expect(() => reveal(source)).toThrow();
  expect(() =>
    submitVote(source, book.spreads[0], {
      ...pick,
      marks: [{ side: 'right', quote: '虚构', start: 0, end: 2 }],
    })
  ).toThrow();
  const first = submitVote(source, book.spreads[0], pick);
  expect(first.votes.one.leftVersion).toBe('02');
  a.save(first);
  expect(() => b.save(first)).toThrow();
  expect(() => submitVote(first, book.spreads[0], pick)).toThrow();
  expect(readerStore(localStorage, book, '试用').session?.source).toBe('test');
  expect(readerStore(localStorage, book, '另一个人').session).toBeUndefined();
  expect(reveal(first).revealed).toBeTruthy();
});
it('完整双稿可标记原句，来源只在保存并揭晓后出现，重开可继续', () => {
  enter();
  expect(host.textContent).not.toContain('未公开');
  const article = host.querySelector('article')!;
  const range = document.createRange();
  range.setStart(article.firstChild!, 1);
  range.setEnd(article.firstChild!, 4);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  act(() => {
    article.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  click('标出这句');
  expect(article.querySelector('mark')?.textContent).toBe('页文字');
  click('记录偏好');
  click('各有所长');
  expect(host.textContent).not.toContain('揭晓来源');
  click('保存首次判断');
  expect(host.textContent).not.toContain('未公开');
  expect(readerStore(localStorage, book, '读者').session?.votes.one).toMatchObject({
    choice: 'mixed',
    marks: [{ quote: '页文字', side: 'left', start: 1, end: 4 }],
  });
  enter(2);
  click('揭晓来源');
  expect(host.textContent).toContain('未公开甲');
  expect(host.textContent).toContain('未公开乙');
  click('查看记录');
  expect(host.textContent).not.toContain('保存首次判断');
});
it('本机存储拒绝写入不能显示成功和来源', () => {
  enter();
  click('记录偏好');
  click('均不可接受');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw Error('保存被拒绝');
  });
  click('保存首次判断');
  expect(host.textContent).toContain('保存被拒绝');
  expect(host.textContent).not.toContain('未公开甲');
  expect(host.textContent).not.toContain('揭晓来源');
});

it('导出包含首次判断和原句定位，不导出两稿全文、答案或模型提示', async () => {
  enter();
  click('记录偏好');
  click('两者相当');
  click('保存首次判断');
  let sent: Blob | undefined;
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL(blob: Blob) {
        sent = blob;
        return 'blob:test';
      }
      static revokeObjectURL() {}
    }
  );
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  click('导出选择');
  expect(save).toHaveBeenCalledTimes(1);
  const data = await sent!.text();
  expect(JSON.parse(data).votes.one.choice).toBe('tie');
  expect(data).not.toMatch(/未公开|甲页文字|匿名阅读/);
});
