// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Workshop } from '../src/components/study/Workshop';
import { openingBook, openingExcerpt } from '../src/shared/opening-reading';
import { makeBook } from '../src/shared/blind-book';
import { parseBriefs, type StudyApi, type StudyItem } from '../src/shared/writing-study';

const sample = (tag: string) => tag + '甲'.repeat(127) + '。';
function item(no: string): StudyItem {
  const brief = parseBriefs('【试写】' + no + ' 样例\n【要求】任务说明\n【资料】不应复制的资料')[0];
  return {
    brief, hash: no,
    attempts: (['B', 'E'] as const).map(method => ({
      id: method, method, briefHash: no, model: 'sample', effort: 'medium', state: 'completed',
      started: new Date().toISOString(), stage: '完成', finalHash: method + no,
      steps: [{
        stage: '初稿', task: { id: method, role: 'writer', state: 'completed', startedAt: 'time' },
        hash: method + no, reviewedHash: method + no, copy: 'book-' + method,
        text: '# 标题\n\n<!-- 批注 -->\n' + sample((method === 'B' ? '丙' : '乙') + no) + '\n\n后文。',
      }],
    })),
  };
}

it('从第一字起，先选自然段，平距取早，跨段和引号不截断，保留扩展汉字', () => {
  const early = '𠮷'.repeat(119) + '。';
  expect(openingExcerpt(early + '\n\n' + '乙'.repeat(19) + '。\n' + early)).toBe(early);
  const quoted = '“' + '问'.repeat(126) + '？！”';
  expect(openingExcerpt(quoted + '文'.repeat(130))).toBe(quoted);
  expect(openingExcerpt('丙。\n\n' + early + '\n\n' + early)).toBe('丙。\n\n' + early);
  expect(openingExcerpt('长'.repeat(300))).toBe('');
  expect(openingExcerpt('短。')).toBe('短。');
});

it('开头相同时不向下挑段，缺稿或未核对现稿时不开始', () => {
  const x = item('1');
  x.attempts[1].steps[0].text = x.attempts[0].steps[0].text + '另一个结尾。';
  expect(() => openingBook(x, 'main')).toThrow(/相同/);
  x.attempts[1].steps[0].reviewedHash = '另一版';
  expect(() => openingBook(x, 'main')).toThrow(/没有两篇/);
});

let root: Root, host: HTMLDivElement;
const copyText = vi.fn(async (_text: string) => {});
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('workbench', { copyText });
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  copyText.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function button(id: string) {
  return [...host.querySelectorAll('button')].find(x => x.textContent?.startsWith(id));
}
async function press(id: string) {
  const b = button(id);
  expect(b, id).toBeDefined();
  await act(async () => b!.click());
}
async function start() {
  const book = { id: 'id', title: '试写', created: 'time', items: [item('1'), item('2')] };
  const api: StudyApi = {
    state: async () => ({ books: [book], book, available: ['D', 'B', 'E'] }),
    register: vi.fn(), attach: vi.fn(), start: vi.fn(), stop: vi.fn(), judge: vi.fn(), combine: vi.fn(),
  };
  await act(async () => root.render(<Workshop api={api} workspace={null} />));
  await press('2　');
  await press('一题快读');
  return { book, api };
}
it('所选篇目一键直读，不填表，复制只含眼前两段，先存判断再看来源', async () => {
  const { book, api } = await start();
  expect(host.querySelector('input,textarea,select')).toBeNull();
  const visible = [...host.querySelectorAll('article p')].map(el => el.textContent);
  expect(new Set(visible)).toEqual(new Set([sample('丙2'), sample('乙2')]));
  expect(host.textContent).not.toMatch(/标题|批注|后文|资料|任务说明|通用深写|写作与审改/);
  expect(button('看来源')).toBeUndefined();
  expect(copyText).not.toHaveBeenCalled();
  await press('复制问题和两段文字');
  expect(copyText).toHaveBeenCalledWith(
    '哪一篇让你想接着看？\n\n1\n' + visible[0] + '\n\n2\n' + visible[1] + '\n\n回 1、2、差不多，或者都不想看就好。'
  );
  await press('差不多');
  const key = localStorage.key(0)!;
  const saved = JSON.parse(localStorage.getItem(key)!);
  expect(saved.book).not.toBe(makeBook(book, 'main').id);
  expect(saved.source).toBe('test');
  expect(Object.values(saved.votes)).toMatchObject([{ choice: 'tie', seen: true }]);
  expect(saved.revealed).toBeUndefined();
  expect(JSON.stringify(saved)).not.toMatch(/甲|资料|来源/);
  await press('返回试写');
  await press('一题快读');
  expect([...host.querySelectorAll('article p')].map(el => el.textContent)).toEqual(visible);
  expect(button('都不想看')!.disabled).toBe(true);
  await press('看来源');
  expect(host.textContent).toContain('通用深写');
  expect(host.textContent).toContain('写作与审改');
  await press('复制问题和两段文字');
  expect(copyText.mock.calls[1]).toEqual(copyText.mock.calls[0]);
  await press('返回试写');
  await press('整章盲读');
  expect(host.textContent).toContain('读者代号');
  for (const f of [api.judge, api.start, api.combine]) expect(f).not.toHaveBeenCalled();
});

it('本机选择写不进去就不揭晓，复制失败也不谎报成功', async () => {
  await start();
  copyText.mockRejectedValueOnce(Error('不允许'));
  await press('复制问题和两段文字');
  expect(host.textContent).toContain('复制失败');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('已满'); });
  await press('都不想看');
  expect(host.textContent).toContain('没有保存');
  expect(button('看来源')).toBeUndefined();
  expect(host.textContent).not.toContain('写作与审改');
});
