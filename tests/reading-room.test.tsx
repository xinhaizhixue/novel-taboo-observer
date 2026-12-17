// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { ReadingRoom } from '../src/components/blind/ReadingRoom';
import {
  continueReading,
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
function enter(key = 1, contents = book) {
  act(() => root.render(<ReadingRoom key={key} book={contents} />));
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

const anthology: ReadingBook = {
  ...book,
  expected: 2,
  spreads: [book.spreads[0], { ...book.spreads[0], id: 'two', title: '新故事' }],
};
function switchTo(position: number) {
  const select = host.querySelector<HTMLSelectElement>('[aria-label="阅读篇目"]')!;
  act(() => {
    select.value = String(position);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
it('暂时换篇或切到单稿阅读，未提交的选择、标记和本稿位置仍在，本机没有抢先记票', () => {
  enter(1, anthology);
  const article = host.querySelector('article')!;
  article.scrollTop = 340;
  click('右稿');
  click('并排');
  expect(host.querySelector('article')?.scrollTop).toBe(340);
  const range = document.createRange();
  range.setStart(article.firstChild!, 1);
  range.setEnd(article.firstChild!, 4);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  act(() => {
    article.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  click('标出这句');
  click('记录偏好');
  click('各有所长');
  switchTo(1);
  expect(host.querySelector('mark')).toBeNull();
  switchTo(0);
  expect(host.querySelector('mark')?.textContent).toBe('页文字');
  click('记录偏好');
  expect(host.querySelector('button[aria-pressed="true"]')?.textContent).toBe('各有所长');
  expect(readerStore(localStorage, anthology, '读者').session?.votes).toEqual({});
  click('保存首次判断');
  expect(host.textContent).not.toContain('揭晓来源');
  click('下一篇');
  expect(host.querySelector('mark')).toBeNull();
});
it('篇目增加时保留原有顺序和第一票，不能在新增篇目判断前揭晓', () => {
  enter();
  click('记录偏好');
  click('左稿更好');
  click('保存首次判断');
  const previous = readerStore(localStorage, book, '读者').session!;
  enter(2, anthology);
  expect(host.textContent).toContain('新故事');
  expect(host.textContent).not.toContain('揭晓来源');
  const next = readerStore(localStorage, anthology, '读者').session!;
  expect(next.order).toHaveLength(2);
  expect(next.order[0]).toEqual(previous.order[0]);
  expect(next.votes).toEqual(previous.votes);
  const closed = reveal(previous);
  expect(continueReading(anthology, closed)).toBe(closed);
});
it('读票不能恢复无效身份、未列篇目、伪造时间或知情状态缺失的判断', () => {
  const first = submitVote(newReader(book, '读者', 'reader'), book.spreads[0], pick);
  const v = first.votes.one;
  const invalid = [
    { ...first, source: 'other' },
    { ...first, votes: { ...first.votes, extra: v } },
    { ...first, revealed: '1999-01-01T00:00:00.000Z' },
    ...[{ seen: undefined }, { saved: 'x' }, { reason: null }, { dimensions: { next: 'skip' } }].map(
      (change) => ({
        ...first,
        votes: { one: { ...v, ...change } },
      })
    ),
  ];
  for (const session of invalid) {
    expect(() =>
      readerStore({ getItem: () => JSON.stringify(session), setItem: vi.fn() }, book, '读者')
    ).toThrow();
  }
});

it('同部连载只抽一次左右，后续到稿接着同侧阅读。独立故事仍分别抽取', () => {
  const serial = { ...anthology, ordered: true };
  for (const flip of [true, false]) {
    const rolls = flip ? [0.1, 0.8, 0.9] : [0.9, 0.2, 0.8];
    const reader = newReader(serial, '甲', 'reader', () => rolls.shift()!);
    expect(reader.order.map((x) => x.id)).toEqual(serial.spreads.map((x) => x.id));
    expect(reader.order.map((x) => x.swap)).toEqual([flip, flip]);
    const started = submitVote(
      newReader({ ...book, ordered: true }, '乙', 'reader', () => (flip ? 0 : 1)),
      book.spreads[0],
      pick
    );
    const continued = continueReading(serial, started);
    expect(continued.order.map((x) => x.swap)).toEqual([flip, flip]);
    expect(continued.votes).toBe(started.votes);
  }
  const rolls = [0.1, 0.9, 0.1];
  expect(
    new Set(newReader(anthology, '丙', 'reader', () => rolls.shift()!).order.map((x) => x.swap)).size
  ).toBe(2);
});

it('可先沿一侧顺读连载，不代替读者投票，不丢字号和未保存的取舍', () => {
  const serial = { ...anthology, ordered: true };
  enter(1, serial);
  click('大字');
  click('左稿');
  click('记录偏好');
  click('各有所长');
  click('收起');
  click('顺读下一章');
  expect(host.textContent).toContain('新故事');
  expect(host.querySelector('.br-large .br-single')).toBeTruthy();
  expect(host.textContent).not.toContain('揭晓来源');
  expect(readerStore(localStorage, serial, '读者').session?.votes).toEqual({});
  switchTo(0);
  click('记录偏好');
  expect(
    Array.from(host.querySelectorAll('button[aria-pressed=true]')).map((el) => el.textContent)
  ).toContain('各有所长');
});
