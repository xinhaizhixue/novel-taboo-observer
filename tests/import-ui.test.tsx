// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expect, it, vi, beforeEach, afterEach } from 'vitest';
import { StartBook } from '../src/components/Welcome';
import type { ImportPreview, WorkbenchApi } from '../src/shared/types';

let host: HTMLDivElement, root: Root;
const initial: ImportPreview = {
  id: 'selection',
  title: '样章',
  parts: [],
  files: [
    {
      name: '全稿.txt',
      characters: 6,
      readings: [
        { encoding: 'gb18030', sample: '可读的中文', characters: 6, parts: ['第一章', '第二章'] },
        { encoding: 'big5', sample: '另一种读法', characters: 5, parts: [] },
      ],
    },
  ],
  warnings: [],
};
const create = vi.fn(async () => {});
const button = (label: string) =>
  Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.includes(label))!;
const press = async (el: HTMLElement) =>
  act(async () => {
    el.click();
  });
const checkbox = (find: string) =>
  Array.from(document.querySelectorAll('label'))
    .find((el) => el.textContent?.includes(find))!
    .querySelector('input')!;
async function render(preview: ImportPreview) {
  await act(async () =>
    root.render(<StartBook initial={preview} mode="import" onCreate={create} onClose={() => {}} />)
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('workbench', { suggestLocation: async () => '/isolated' } as Partial<WorkbenchApi>);
  host = document.createElement('div');
  host.id = 'root';
  document.body.append(host);
  root = createRoot(host);
  create.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('旧稿需要确认预览，切换读法清空拆章选项和确认，交付只包含文件选择', async () => {
  await render(initial);
  expect(document.body.textContent).toContain('可读的中文');
  expect(button('导入并继续').disabled).toBe(true);
  await press(checkbox('章题拆分'));
  expect(document.body.textContent).toContain('将导入 2 章');
  await press(checkbox('显示正常'));
  expect(button('导入并继续').disabled).toBe(false);
  await press(button('繁体旧稿'));
  expect(document.body.textContent).toContain('另一种读法');
  expect(document.body.textContent).not.toContain('章题拆分');
  expect(button('导入并继续').disabled).toBe(true);
  await press(checkbox('显示正常'));
  await press(button('导入并继续'));
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      import: { id: initial.id, names: ['全稿.txt'], split: false, conversions: { '全稿.txt': 'big5' } },
    })
  );
  expect(JSON.stringify(create.mock.calls)).not.toContain('另一种读法');
});

it('千章导入按页预览，跳页保留取舍，不向普通稿件索取转码确认', async () => {
  const files = Array.from({ length: 1000 }, (_, i) => ({ characters: 10, name: '第' + (i + 1) + '章.txt' }));
  await render({ ...initial, files });
  expect(document.querySelectorAll('.import-file')).toHaveLength(32);
  expect(document.body.textContent).not.toContain('显示正常');
  await press(checkbox('第1章.txt'));
  await press(button('下一页'));
  await press(checkbox('第33章.txt'));
  await press(button('上一页'));
  expect(checkbox('第1章.txt').checked).toBe(false);
  expect(document.body.textContent).toContain('将导入 998 章');
  await press(button('导入并继续'));
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      import: {
        id: initial.id,
        names: files.map((f) => f.name).filter((_, i) => i !== 0 && i !== 32),
        split: false,
      },
    })
  );
});

function search(value: string) {
  const field = document.querySelector<HTMLInputElement>('[aria-label="筛选导入文件"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

const many = () => ({
  ...initial,
  files: [
    ...Array.from({ length: 1000 }, (_, i) => ({
      characters: 4,
      name: '第' + String(i + 1).padStart(4, '0') + '章.txt',
    })),
    ...['南甲', '南乙', '北方'].map((name) => ({ ...initial.files[0], name: name + '.txt' })),
  ],
  warnings: ['缺损.txt · 无法完整读取'],
});

it('长目录直接显示少量跳过原因。只看旧稿能跨页找到待核对的文件，不改变选章', async () => {
  await render(many());
  expect(document.querySelector('.import-warning')?.textContent).toContain('缺损.txt · 无法完整读取');
  await press(button('下一页'));
  await press(checkbox('第0033章'));
  await act(async () => search('第九百九十八章'));
  expect(checkbox('第0998章').checked).toBe(true);
  await press(button('只看旧稿'));
  expect(document.querySelectorAll('.import-file')).toHaveLength(3);
  expect(checkbox('北方.txt').checked).toBe(true);
  await press(checkbox('北方.txt'));
  expect(document.body.textContent).toContain('将导入 1001 章');
  await press(button('查看全部文件'));
  await act(async () => search('第33章'));
  expect(checkbox('第0033章').checked).toBe(false);
  await act(async () => search('北方'));
  expect(checkbox('北方.txt').checked).toBe(false);
});

it('批量读法只覆盖匹配并勾选的旧稿。无匹配和单个匹配时无批量入口，核验的转换表与提交一致', async () => {
  await render(many());
  const batch = () => document.querySelector('.import-batch');
  await act(async () => search('北方'));
  expect(batch()).toBeNull();
  await press(button('繁体旧稿'));
  await press(checkbox('显示正常'));
  await act(async () => search('南'));
  expect(batch()?.textContent).toContain('2 份');
  await press(button('简体旧稿'));
  expect(checkbox('显示正常').checked).toBe(false);
  await press(checkbox('南甲.txt'));
  expect(batch()).toBeNull();
  await act(async () => search('找不到的文件'));
  expect(batch()).toBeNull();
  await act(async () => search('北方'));
  expect(button('繁体旧稿').getAttribute('aria-pressed')).toBe('true');
  await press(checkbox('显示正常'));
  await press(button('导入并继续'));
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      import: expect.objectContaining({
        conversions: { '南乙.txt': 'gb18030', '北方.txt': 'big5' },
      }),
    })
  );
});

it('选择其他来源后清掉旧路径，等待预览期间不能输入其他地址', async () => {
  let loaded!: (preview: ImportPreview) => void;
  const waiting = new Promise<ImportPreview>((resolve) => {
    loaded = resolve;
  });
  vi.stubGlobal('workbench', { suggestLocation: async () => '/isolated', inspectImport: vi.fn(() => waiting) });
  await render(initial);
  const field = document.querySelector<HTMLInputElement>('[aria-label="原稿位置"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '/旧目录');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(button('导入并继续').disabled).toBe(true);
  await press(button('选择目录'));
  expect(field.disabled).toBe(true);
  await act(async () => loaded({ ...initial, title: '新目录', id: 'different' }));
  expect(field.value).toBe('');
  expect(field.disabled).toBe(false);
  expect(document.querySelector<HTMLInputElement>('[name=title]')?.value).toBe('新目录');
});

it('同一筛选中只切换本页可选读法的勾选项，不触碰下页、未选或只有固定读法的稿件', async () => {
  const files = [
    ...Array.from({ length: 35 }, (_, i) => ({
      ...initial.files[0],
      name: '卷' + String(i + 1).padStart(2, '0') + '.txt',
    })),
  ];
  files.splice(2, 0, {
    name: '卷02a.txt',
    characters: 3,
    readings: [{ encoding: 'utf-16le', sample: '固定', characters: 3 }],
  });
  await render({ ...initial, files, warnings: ['甲', '乙', '丙', '丁', '戊'] });
  await press(checkbox('卷02.txt'));
  expect(document.querySelector('.import-batch')?.textContent).toContain('30 份');
  await press(button('繁体旧稿'));
  expect(document.querySelectorAll('.import-batch button')).toHaveLength(2);
  expect(document.querySelector('.import-warning')?.textContent).not.toContain('丁');
  await press(button('其余 2 份'));
  expect(document.querySelector('.import-warning')?.textContent).toContain('戊');
  await press(checkbox('卷02.txt'));
  await press(button('下一页'));
  expect(document.querySelectorAll('.import-file button[aria-pressed=true]')).toHaveLength(4);
  expect(
    [...document.querySelectorAll('.import-file button[aria-pressed=true]')].every((button) =>
      button.textContent?.includes('简体旧稿')
    )
  ).toBe(true);
  await press(checkbox('显示正常'));
  await press(button('导入并继续'));
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      import: expect.objectContaining({
        conversions: expect.objectContaining({
          '卷01.txt': 'big5',
          '卷02.txt': 'gb18030',
          '卷02a.txt': 'utf-16le',
          '卷31.txt': 'big5',
          '卷32.txt': 'gb18030',
          '卷35.txt': 'gb18030',
        }),
      }),
    })
  );
});

it('两种读法左右位置稳定，默认项独立。单一读法不显示可操作控件，手填标题跨预览保留', async () => {
  const flexible = initial.files[0];
  const files = [
    flexible,
    { ...flexible, name: '资料.txt', readings: [...flexible.readings!].reverse() },
    {
      name: '附录.txt',
      characters: 1,
      readings: [{ encoding: 'utf-16be' as const, sample: '附', characters: 1 }],
    },
  ];
  vi.stubGlobal('workbench', {
    suggestLocation: async () => '/isolated',
    inspectImport: async () => ({ ...initial, id: 'new', title: '另一个目录' }),
  });
  await render({ ...initial, files });
  const labels = [...document.querySelectorAll('.import-file')].map((el) =>
    [...el.querySelectorAll('button')].map((choice) => choice.textContent)
  );
  expect(labels[1]).toEqual(labels[0]);
  expect(labels[2]).toEqual([]);
  expect(
    [...document.querySelectorAll('.import-file button[aria-pressed=true]')].map((choice) => choice.textContent)
  ).toEqual(['简体旧稿（GBK）', '繁体旧稿（Big5）']);
  await act(async () => {
    const field = document.querySelector<HTMLInputElement>('[name=title]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '自定书名');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await press(button('选择目录'));
  expect(document.querySelector<HTMLInputElement>('[name=title]')?.value).toBe('自定书名');
});
