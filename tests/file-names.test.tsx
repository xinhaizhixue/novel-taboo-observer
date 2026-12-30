import { chapterSubtitle } from '../src/shared/chapter-subtitle';
// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { bookFileNames, FileNames } from '../src/lib/file-names';
import { ChapterPicker } from '../src/components/ChapterPicker';
import { ReplacementReview } from '../src/components/ReplacementReview';
import { FileTree } from '../src/components/FileTree';
import type { ProjectFile } from '../src/shared/types';
const files = (...paths: string[]) =>
  paths.map(
    (path) => ({ path: 'manuscript/' + path, category: 'manuscript', bodyCharacters: 62 } as ProjectFile)
  );
it('一份同名原件仅补卷名，同卷重名才显示后缀。资料和分部标题不互相覆盖', () => {
  const all = files(
    '第一章.md',
    '上卷/第二章.md',
    '下卷/第二章.md',
    '上卷/第三章.md',
    '上卷/第三章.txt',
    '下卷/第三章.txt',
    '上卷/第三章.md.txt'
  );
  const names = bookFileNames(all);
  expect(all.map((f) => names.fileTitle(f.path))).toEqual([
    '第一章',
    '上卷 · 第二章',
    '下卷 · 第二章',
    '上卷/第三章.md',
    '上卷/第三章.txt',
    '下卷 · 第三章',
    '上卷/第三章.md.txt',
  ]);
  expect(all.map((f) => names.treeTitle(f.path))).toEqual([
    '第一章',
    '第二章',
    '第二章',
    '第三章.md',
    '第三章.txt',
    '第三章',
    '第三章.md.txt',
  ]);
  expect(names.chapterLabel('manuscript/上卷/第二章.md')).toBe('上卷 · 第二章');
  const mixed = bookFileNames([
    { path: 'canon/母亲.md' },
    { path: 'research/母亲.txt' },
    { path: 'manuscript/work-1/母亲.md' },
  ]);
  expect(mixed.fileTitle('canon/母亲.md')).toBe('canon · 母亲');
  expect(mixed.fileTitle('manuscript/work-1/母亲.md')).toBe('母亲');
});
it('筛选只剩一份时，目录、只读与可改范围、跨章预览用同一名称定位，不把后缀拼进实际授权', async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const all = files('第三章.md', '第三章.txt', '第四章.md');
  const [md, txt] = all.map((row) => row.path);
  const onOpen = vi.fn(),
    onChoose = vi.fn(),
    onApply = vi.fn();
  try {
    await act(async () =>
      root.render(
        <FileNames.Provider value={bookFileNames(all)}>
          <FileTree
            materials={false}
            files={all}
            works={[]}
            onOpen={onOpen}
            onCreate={vi.fn()}
            onMove={vi.fn()}
            onTrash={vi.fn()}
          />
          <ChapterPicker chapters={all} blocked={[txt]} selected={[]} onChoose={onChoose} />
          <ChapterPicker reference chapters={all} blocked={[md]} selected={[]} onChoose={onChoose} />
          <ReplacementReview
            pending={false}
            onApply={onApply}
            onBack={vi.fn()}
            preview={{
              find: '青禾',
              replacement: '青和',
              id: 'demo',
              scanned: 3,
              skipped: [],
              chapters: [{ path: txt, hits: [{ left: '', right: '出门。', line: 7 }] }],
            }}
          />
        </FileNames.Provider>
      )
    );
    expect(host.querySelector('button[title="' + md + '"]')?.textContent).toContain('第三章.md');
    const txtButton = host.querySelector<HTMLButtonElement>('button[title="' + txt + '"]')!;
    expect(txtButton.textContent).toContain('第三章.txt');
    const [canWrite, canRead] = Array.from(host.querySelectorAll('.chapter-picker'));
    expect(canWrite.textContent).toContain('第三章.md');
    expect(canWrite.textContent).not.toContain('第三章.txt');
    expect(canRead.textContent).toContain('第三章.txt');
    expect(host.querySelector('[aria-label="选择整章 第三章.txt · 1 处"]')).not.toBeNull();
    await act(async () => {
      txtButton.click();
      canWrite.querySelector('input')!.click();
      canRead.querySelector('input')!.click();
    });
    expect(onChoose.mock.calls).toEqual([[[md]], [[txt]]]);
    expect(onOpen).toHaveBeenCalledWith(txt);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('名称只在当前选章时补题，保留卷名和重名后缀，也不能制造新的同名选项', () => {
  const all = files(
    '第一章.md',
    '第二章.md',
    '第二章 雨夜来信.txt',
    '上卷/第三章.md',
    '下卷/第三章.md',
    '第四章.md',
    '第四章.txt'
  );
  all.forEach((file) => (file.chapterSubtitle = '雨夜来信'));
  const labels = bookFileNames(all);
  expect(labels.navigation.chapterLabel(all[0].path)).toBe('第一章 雨夜来信');
  expect(labels.chapterLabel(all[0].path)).toBe('第一章');
  const choices = all.map((file) => labels.navigation.chapterLabel(file.path));
  expect(new Set(choices).size).toBe(choices.length);
  expect(choices[3]).toBe('上卷 · 第三章 雨夜来信');
  expect(choices[5]).toContain('第四章.md');
  expect(choices[6]).toContain('第四章.txt');
});
it('前后章可跨卷，遇到空稿、失效或不可读的章节不越过它们补选', async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'), root = createRoot(host);
  const rows = files('1/第9章.md', '1/第10章.md', '2/第1章.md', '2/第2章.md', '2/第3章.md');
  const [a, b, target, c, far] = rows;
  const onChoose = vi.fn();
  const render = async (chapters: ProjectFile[], blocked: string[] = [], reference = true) =>
    act(async () => root.render(
      <FileNames.Provider value={bookFileNames(chapters)}>
        <ChapterPicker reference={reference} chapters={chapters} revising={target.path}
          blocked={blocked} selected={[]} onChoose={onChoose} />
      </FileNames.Provider>
    ));
  const group = () => host.querySelector('[aria-label="改稿时对照前后章"]')!;
  try {
    await render([far, c, target, b, a]);
    expect([...group().querySelectorAll('label')].map((node) => node.title)).toEqual([a.path, b.path, c.path]);
    expect(host.querySelector('label[title="' + target.path + '"]')).toBeNull();
    await act(async () => group().querySelector('button')!.click());
    expect(onChoose).toHaveBeenCalledWith([a.path, b.path, c.path]);
    await render([a, { ...b, bodyCharacters: 0 }, target, { ...c, unreadable: true }, far], [a.path]);
    expect(group().textContent).toMatch(/本次不可选.*还没有正文.*无法读取/);
    expect(group().querySelectorAll('button,input')).toHaveLength(0);
    expect(host.querySelector('label[title="' + far.path + '"]')).toBeTruthy();
    await render(rows, [], false);
    expect(group()).toBeNull();
    expect(onChoose).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});
it('能在多章列表按序号和题名一起挑选，改动授权仍是准确路径', async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'),
    root = createRoot(host);
  document.body.append(host);
  const rows = files(...Array.from({ length: 12 }, (_, i) => '第' + (i + 1) + '章.md'));
  const file = rows[6];
  file.chapterSubtitle = '落雪后';
  const choose = vi.fn(),
    open = vi.fn();
  try {
    await act(async () =>
      root.render(
        <FileNames.Provider value={bookFileNames(rows)}>
          <FileTree
            materials={false}
            files={rows}
            works={[]}
            onOpen={open}
            onCreate={vi.fn()}
            onMove={vi.fn()}
            onTrash={vi.fn()}
          />
          <ChapterPicker chapters={rows} selected={[]} onChoose={choose} />
        </FileNames.Provider>
      )
    );
    const target = host.querySelector<HTMLButtonElement>('button[title="' + file.path + '"]')!;
    expect(target.textContent).toContain('第7章 落雪后');
    const search = host.querySelector<HTMLInputElement>('.chapter-picker input[type=search]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '七 落雪');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const results = host.querySelectorAll<HTMLInputElement>('.chapter-picker input[type=checkbox]');
    expect(results).toHaveLength(1);
    expect(results[0].parentElement?.textContent).toContain('第7章 落雪后');
    await act(async () => {
      results[0].click();
      target.click();
    });
    expect(choose).toHaveBeenCalledWith([file.path]);
    expect(open).toHaveBeenCalledWith(file.path);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('只补明确且同号的章题，作者原有文件名、分卷名、长行、批注、链接和序号冲突都不改写', () => {
  const subtitle = (file: string, text: string) => chapterSubtitle('manuscript/' + file + '.md', text);
  expect(subtitle('００８', '### 第八章　渡口 ###\n正文')).toBe('渡口');
  expect(subtitle('第8章', '# 回家\n正文')).toBe('回家');
  expect(subtitle('第八回', '第8回 · 回家\n正文')).toBe('回家');
  expect(subtitle('008', '# ８． 渡口')).toBe('渡口');
  expect(subtitle('章八', '# 章八 归人')).toBe('归人');
  expect(subtitle('第8章', '# 一周之后')).toBe('一周之后');
  expect(subtitle('第8章', '# 1984年的雪')).toBe('1984年的雪');
  expect(subtitle('第8章', '<!-- 提纲 -->\n# 第八章 烟雨 <!--夹注--> 之后')).toBe('烟雨 之后');
  for (const [file, text] of [
    ['第八章 回家', '# 第八章 渡口'],
    ['第八章', '# 第九章 渡口'],
    ['第八章', '# 第八回 渡口'],
    ['第八章', '# 章九 渡口'],
    ['章八', '# 九章 · 渡口'],
    ['008', '# 009. 渡口'],
    ['008', '# 第九幕 渡口'],
    ['第八章', '第八章之后，剧情有了变化。'],
    ['第八章', '一段文字\n# 第八章 被删除的场景'],
    ['第八章', '# 第八章 [旧标题](example)'],
    ['第八章', '<!-- ' + '注'.repeat(4000) + ' -->\n# 第8章 雨后'],
    ['第八章', '# ' + '长'.repeat(90)],
    ['第八章', '# 第一卷 归途'],
    ['第8章', '# 第八章'],
  ])
    expect(subtitle(file, text)).toBeUndefined();
  expect(chapterSubtitle('planning/第一章.md', '# 第一章 设想')).toBeUndefined();
});

it('筛选结果之外的已选章计入总数，可只看已选再退回原筛选，不隐藏授权范围', async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'),
    root = createRoot(host);
  const list = files(...Array.from({ length: 41 }, (_, i) => '第' + (i + 1) + '章.md'));
  const selected = [list[1].path, list[39].path],
    onChoose = vi.fn();
  const named = (name: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.includes(name))!;
  const shown = () => [...host.querySelectorAll('label')].map((row) => row.title);
  try {
    await act(async () =>
      root.render(<ChapterPicker chapters={list} selected={selected} onChoose={onChoose} />)
    );
    const input = host.querySelector<HTMLInputElement>('input[type=search]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '第40章');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(shown()).toEqual([list[39].path]);
    expect(host.textContent).toContain('已选 2 章');
    expect(host.textContent).toContain('筛选外 1 章');
    await act(async () => named('查看已选').click());
    expect(shown()).toEqual(selected);
    await act(async () => named('返回筛选').click());
    expect(host.querySelector<HTMLInputElement>('input[type=search]')!.value).toBe('第40章');
    expect(shown()).toEqual([list[39].path]);
    expect(onChoose).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
