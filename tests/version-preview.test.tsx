// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { act } from 'react';
import { RoundComparison } from '../src/components/RoundComparison';
import type { AgentTaskRecord } from '../src/shared/types';
import { createRoot, type Root } from 'react-dom/client';
import { expect, it, beforeEach, afterEach, vi } from 'vitest';
import { GitDiffViewer } from '../src/components/GitDiffViewer';
import { formattingChanges, logChanges, needsPagedPreview, pageComparison } from '../src/lib/version-preview';

const versions = (oldContent: string, newContent: string, path = '开篇.md') => ({
  path,
  oldContent,
  newContent,
  binary: false,
  oldExists: true,
  newExists: true,
});
const log = '.novel/events/test.jsonl';
let el: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 8 }),
  } as CanvasRenderingContext2D);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
});
afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const render = async (data: ReturnType<typeof versions>) =>
  act(async () => root.render(<GitDiffViewer versions={data} />));
async function press(copy: string) {
  const button = Array.from(el.querySelectorAll('button')).find((b) => b.textContent === copy)!;
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
}

it('普通稿件保留逐行对比，末句无换行时可见，能切并排', async () => {
  await render(versions('第一行\n改前的末行\n', '第一行\n写过的末行'));
  expect(el.textContent).toContain('文末去掉了换行');
  expect(el.querySelector('.diff-component')?.textContent).toContain('写过的末行');
  await press('并排视图');
  expect(el.querySelector('.diff-component')?.textContent).toContain('改前的末行');
  expect(el.textContent).toContain('写过的末行');
  await press('自动换行');
  expect(el.querySelectorAll('button[aria-pressed=true]')).toHaveLength(1);
});
it('完整对照直接显示开头和结尾，长段之间无需展开英文控件', async () => {
  const text = (word: string) =>
    '廊灯亮了。\n' + '等。\n'.repeat(8) + word + '\n' + '远处。\n'.repeat(9) + '灯灭了。';
  await render(versions(text('旧'), text('新'), 'manuscript/第一章.md'));
  for (const mode of ['逐行视图', '并排视图']) {
    if (mode === '并排视图') await press(mode);
    const diff = el.querySelector('.diff-component')!;
    expect(diff.textContent).toContain('廊灯亮了。');
    expect(diff.textContent).toContain('灯灭了。');
    expect(diff.querySelector('[title^=Expand]')).toBeNull();
  }
});
it('记录摘要保留删除和损坏行，旧记录不展开，按页翻阅并可对照原文', async () => {
  const make = (id: number) =>
    JSON.stringify({ type: 'task.upsert', payload: { title: '任务 ' + id, status: 'completed' } }) + '\n';
  const before = make(210) + make(280);
  const after = make(210) + 'wrong\n' + Array.from({ length: 44 }, (_, i) => make(i)).join('');
  await render(versions(before, after, log));
  expect(el.textContent).toContain('删除 1 条记录');
  expect(el.textContent).toContain('无法识别');
  expect(el.textContent).not.toContain('任务 210');
  expect(el.querySelectorAll('article')).toHaveLength(32);
  await press('下一页');
  expect(el.textContent).toContain('任务 43');
  await press('查看原始差异');
  expect(el.textContent).toContain('wrong');
  await press('返回事件摘要');
  expect(el.textContent).toContain('任务 43');
});
it('长篇两版按差异所在页展开，可跳转开头或回到首处差异', async () => {
  const prefix = '原文\n'.repeat(50000);
  await render(versions(prefix + '旧句', prefix + '新句'));
  expect([...el.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['旧', '新']);
  await press('并排视图');
  expect(el.querySelector('.paged-comparison.split')).toBeTruthy();
  const input = el.querySelector('input')!;
  input.value = '1';
  await press('跳转');
  expect(el.querySelector('mark')).toBeNull();
  await press('首处差异');
  expect(el.textContent).toContain('旧句');
  expect(el.querySelector('pre')!.textContent!.length).toBeLessThan(7204);
});
it('百万字分页不拆代理对或换行，增删、替换边界都能拼回原版本', () => {
  const core = ('字'.repeat(7199) + '😀\r\n中\r\n').repeat(150);
  const a = core + '🚐\r\n',
    b = core + '🚑\r\n';
  for (const [left, right] of [
    [a, b],
    ['', a],
    [a, ''],
    ['字'.repeat(7199) + '\r\n甲', b],
  ]) {
    expect(needsPagedPreview(versions(left, right))).toBe(true);
    const { groups, first } = pageComparison(left, right);
    expect(groups.some((s) => s.pages[first]?.changed)).toBe(true);
    for (const { pages, text, from, until } of groups) {
      const parts = pages.map((p) => text.slice(p.start, p.end));
      expect(parts.join('')).toBe(text);
      expect(parts.every((s) => !/^[\udc00-\udfff]|[\ud800-\udbff\r]$/.test(s))).toBe(true);
      expect(text.slice(from, until)).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/);
    }
  }
  expect(formattingChanges('例\r\n', '\uFEFF例\n')).toHaveLength(2);
  expect(logChanges(versions(a, b))).toBeUndefined();
  expect(logChanges(versions(a, a + 'one\ntwo\n', log))).toMatchObject({ added: 2, removed: 0 });
});

it('作品设置先解释字段，能切换原文并返回', async () => {
  const data = {
    title: '旧名',
    gitPolicy: 'author-checkpoints',
    works: [{ title: '分卷', status: 'planning' }],
  };
  await render(
    versions(
      JSON.stringify(data),
      JSON.stringify({ ...data, title: '新名', gitPolicy: 'local-only' }),
      '.novel/manifest.json'
    )
  );
  expect(el.textContent).toContain('旧名 → 新名');
  expect(el.textContent).toContain('作者手动保留 → 不建立版本');
  expect(el.textContent).not.toContain('gitPolicy');
  await press('查看原始差异');
  expect(el.textContent).toContain('gitPolicy');
  await press('返回信息摘要');
  expect(el.textContent).not.toContain('gitPolicy');
});
it('作品资料和记录用中文名区分，移动同时给出原位置和新位置', async () => {
  const { versionLabels } = await import('../src/lib/version-labels');
  const { eventSummary } = await import('../src/lib/version-preview');
  const paths = [
    'research/README.md',
    'canon/README.md',
    '.novel/events/2026-12/session-2.jsonl',
    '.novel/events/2026-12/session-1.jsonl',
    'manuscript/卷一/第一章.md',
    'manuscript/卷二/第一章.md',
  ];
  const results = versionLabels(paths, []);
  expect(results.get(paths[0])).toBe('研究资料说明');
  expect(results.get(paths[3])).toBe('记录 1 · 2026-12');
  expect(new Set(results.values()).size).toBe(paths.length);
  expect(
    eventSummary(JSON.stringify({ type: 'file.moved', payload: { from: paths[4], to: paths[5] } })).title
  ).toBe('卷一 / 第一章.md → 卷二 / 第一章.md');
});

it.each(['相同', '有修改', '错章', '无法读取'])('两稿对照在拿到当前章之前不宣称零处改动 · %s', async situation => {
  const path = 'manuscript/第一章.md';
  const record = { id: 'pending', changedFiles: [path], state: 'completed' } as AgentTaskRecord;
  let complete!: () => void;
  const ready = new Promise<void>(resolve => { complete = resolve; });
  vi.stubGlobal('workbench', { runVersions: async () => {
    await ready;
    if (situation === '无法读取') throw Error('这份稿子没有读到');
    return { ...versions('最早。', situation === '相同' ? '最早。' : '后来。', situation === '错章' ? '其他.md' : path),
      current: true, token: 'test' };
  } });
  await act(async () => root.render(<RoundComparison record={record}
    view={{ projectRoot: '/test', projectId: 'p' }} onRestore={vi.fn()} onClose={vi.fn()} />));
  const dialog = document.querySelector('[role=dialog]')!;
  expect(dialog.textContent).toContain('正在读取两稿');
  expect(dialog.textContent).not.toContain('处改动');
  await act(async () => complete());
  expect(dialog.textContent).not.toContain('正在读取两稿');
  if (situation === '有修改') expect(dialog.textContent).toContain('共 1 处改动');
  else if (situation === '相同') expect(dialog.textContent).toContain('共 0 处改动');
  else {
    expect(dialog.querySelector('[role=alert]')?.textContent).toBeTruthy();
    expect(dialog.textContent).not.toContain('处改动');
  }
  expect(dialog.textContent?.includes('恢复所选')).toBe(situation === '有修改');
});

it('顺读与完整对照只切换展示。选字不打勾，按段恢复及撤销精确保留其他句子', async () => {
  const path = 'manuscript/第一章.md';
  const record = { id: 't1', changedFiles: [path], state: 'completed' } as AgentTaskRecord;
  const before = '引子。\n改前1。\n衔接。\n改前2。\n末行。';
  const after = before.replaceAll('改前', '改后');
  const restore = vi.fn(async () => {});
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('workbench', {
    runVersions: async () => ({ ...versions(before, after, path), current: true, token: 'guard' }),
  });
  await act(async () =>
    root.render(
      <RoundComparison
        record={record}
        view={{ projectRoot: '/test', projectId: 'p' }}
        onRestore={restore}
        onClose={vi.fn()}
      />
    )
  );
  const dialog = document.querySelector('[role="dialog"]')!;
  const click = async (label: string) => {
    const button = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === label);
    expect(button?.disabled, label).toBe(false);
    await act(async () => button!.click());
  };
  expect(dialog.textContent).not.toContain('衔接。');
  await click('顺读前后文');
  const paragraphs = Array.from(dialog.querySelectorAll('article p'));
  expect(paragraphs.map((p) => p.textContent)).toEqual([
    '引子。\n改前1。\n衔接。',
    '引子。\n改后1。\n衔接。',
    '衔接。\n改前2。\n末行。',
    '衔接。\n改后2。\n末行。',
  ]);
  const box = () => dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => paragraphs[0].click());
  expect(box().checked).toBe(false);
  await act(async () => box().click());
  await click('看完整对照');
  expect(dialog.textContent).not.toContain('恢复所选');
  await click('按段选择');
  expect(box().checked).toBe(true);
  await click('只看改动');
  await act(async () => {
    const save = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent === '恢复所选 1 处并保存'
    )!;
    save.click();
    await vi.waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
  });
  expect(restore).toHaveBeenCalledWith(path, 'guard', after.replace('改后1', '改前1'));
  await click('撤销刚才的恢复');
  expect(restore).toHaveBeenLastCalledWith(path, expect.stringMatching(/^[0-9a-f]{64}$/u), after);
  expect(box().checked).toBe(false);
});
