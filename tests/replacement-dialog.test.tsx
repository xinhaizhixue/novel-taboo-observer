// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Modal } from '../src/components/Modal';
import { ProjectSearch } from '../src/components/ProjectSearch';
import { ReplacementForm } from '../src/components/ReplacementForm';
import type { ProjectState } from '../src/shared/types';
import { viewScope } from '../src/shared/work-scope';
import type {
  ReplacementPreview,
  ReplacementReceipt,
  ReplacementResult,
} from '../src/shared/manuscript-replace';

const names = ['manuscript/上卷/第三章.md', 'manuscript/下卷/第三章.md'];
const project = {
  root: '/book',
  localCopyId: 'copy',
  manifest: { title: '测试', projectId: 'test', works: [] },
  files: names.map((path) => ({ path, category: 'manuscript' })),
} as unknown as ProjectState;
const preview: ReplacementPreview = {
  id: 'preview',
  find: '新月',
  replacement: '真月',
  scanned: 2,
  skipped: [],
  chapters: names.map((path, i) => ({
    path,
    hits: Array.from({ length: i ? 4 : 22 }, (_, j) => ({ left: '“', line: j + 1, right: '，”她说。' })),
  })),
};
const receipt: ReplacementReceipt = {
  id: 'replace',
  find: '新月',
  replacement: '真月',
  paths: names,
  count: 2,
  createdAt: '2026-01-01T00:00:00Z',
};
const get = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const all = (selector: string) => Array.from(document.querySelectorAll<HTMLInputElement>(selector));
const button = (text: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!;
const click = async (target: string | HTMLElement) =>
  act(async () => {
    (typeof target === 'string' ? button(target) : target).click();
  });
async function fill(selector: string, value: string) {
  await act(async () => {
    const input = get<HTMLInputElement>(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
let root: Root;
const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(get('#root'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});
async function start(previous: ReplacementReceipt | null = null, dirty = false) {
  const api = {
    lastReplacement: vi.fn(async () => previous),
    previewReplacement: vi.fn(async () => preview),
    applyReplacement: vi.fn(
      async (): Promise<ReplacementResult> => ({ paths: names, count: 2, undo: receipt })
    ),
    searchProject: vi.fn(async () => []),
  };
  vi.stubGlobal('workbench', api);
  const save = vi.fn(async () => true),
    refresh = vi.fn(async () => {});
  function Test() {
    const [open, show] = useState<string>(),
      [locked, lock] = useState(false);
    const close = () => show(undefined);
    return (
      <>
        <ProjectSearch
          view={viewScope(project)}
          focus={0}
          query="新月"
          onChange={vi.fn()}
          onChoose={vi.fn()}
          onReplace={show}
        />
        {open !== undefined && (
          <Modal locked={locked} title="跨章替换" onClose={close}>
            <ReplacementForm
              initial={open}
              project={project}
              dirty={dirty}
              onLock={lock}
              onSave={save}
              onClose={close}
              onChanged={refresh}
            />
          </Modal>
        )}
      </>
    );
  }
  await act(async () => root.render(<Test />));
  await click(get('.replacement-start'));
  return { api, refresh, save };
}
const input = 'input[aria-label="跨章替换为"]';
it('从搜索带入原词，拼音未确认不提交，可跨页按处取舍、整章勾选和整批撤销', async () => {
  const { api, refresh } = await start();
  expect(get<HTMLInputElement>('[aria-label="跨章查找"]').value).toBe('新月');
  expect(document.activeElement).toBe(get(input));
  await fill(input, '真月');
  await act(async () => {
    get(input).dispatchEvent(new Event('compositionstart', { bubbles: true }));
  });
  await click('预览替换');
  expect(api.previewReplacement).not.toHaveBeenCalled();
  await act(async () => {
    get(input).dispatchEvent(new Event('compositionend', { bubbles: true }));
  });
  await click('预览替换');
  expect(api.previewReplacement).toHaveBeenCalledWith(
    { find: '新月', replacement: '真月' },
    viewScope(project)
  );
  expect(api.applyReplacement).not.toHaveBeenCalled();
  expect(all('.replace-hit input')).toHaveLength(20);
  expect(button('替换所选文字').disabled).toBe(true);
  await click(get('.replace-hit input'));
  expect(get<HTMLInputElement>('.replace-list .replace-pick input').indeterminate).toBe(true);
  await click('下一页');
  expect(all('.replace-hit input')).toHaveLength(6);
  expect(get<HTMLInputElement>('.replace-list .replace-pick input').indeterminate).toBe(true);
  await click(get('.replace-list .replace-pick input'));
  expect(document.body.textContent).toContain('已选 1 章 · 22 处');
  await click(get('.replace-controls input'));
  expect(document.body.textContent).toContain('已选 2 章 · 26 处');
  await click(get('.replace-controls input'));
  await click(all('.replace-hit input')[3]);
  await click('上一页');
  await click(all('.replace-hit input')[2]);
  expect(document.body.textContent).toContain('已选 2 章 · 2 处');
  await click('替换所选文字');
  expect(api.applyReplacement).toHaveBeenCalledWith(
    { action: 'apply', id: 'preview', chosen: [23, 2] },
    viewScope(project)
  );
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('已替换');
  await click('撤销本次替换');
  expect(api.applyReplacement).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('下卷 · 第三章');
  api.applyReplacement.mockResolvedValueOnce({ paths: names, count: 2 });
  await click('确认整批撤销');
  expect(api.applyReplacement).toHaveBeenLastCalledWith({ action: 'undo', id: 'replace' }, viewScope(project));
  expect(document.body.textContent).toContain('已整批撤销');
  expect(refresh).toHaveBeenCalledTimes(2);
});
it('重启后撤销停在范围确认；执行时不能误关，失败后保留错误并重查', async () => {
  const { api, refresh } = await start(receipt);
  await click('查看撤销范围');
  const waiting = Promise.withResolvers<ReplacementResult>();
  api.applyReplacement.mockImplementationOnce(() => waiting.promise);
  await click('确认整批撤销');
  expect(get('[aria-label="关闭对话框"]')).toBeNull();
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(get('[role="dialog"]')).toBeTruthy();
  await act(async () => {
    waiting.reject(new Error('后续已改稿，未覆盖。'));
  });
  expect(get('[role="alert"]').textContent).toContain('后续已改稿');
  expect(api.lastReplacement).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(button('确认整批撤销')).toBeUndefined();
});
it('改稿冲突时不能预览，令牌过期后不能沿用勾选', async () => {
  const { save, api } = await start(null, true);
  save.mockResolvedValueOnce(false);
  await fill(input, '真月');
  await click('保存当前稿并预览');
  expect(get('[role="alert"]').textContent).toContain('未保存');
  expect(api.previewReplacement).not.toHaveBeenCalled();
  expect(api.applyReplacement).not.toHaveBeenCalled();
});
it('预览有跳过项、没有正文命中时给出提示，不可执行写入', async () => {
  const { api } = await start({ ...receipt, unavailable: '请先核对' });
  expect(button('查看撤销范围')).toBeUndefined();
  api.previewReplacement.mockResolvedValueOnce({ ...preview, scanned: 1, skipped: [names[1]], chapters: [] });
  await fill(input, '真月');
  await click('预览替换');
  expect(document.body.textContent).toContain('跳过 1 章');
  expect(document.body.textContent).toContain('没有匹配的正文');
  expect(button('替换所选文字')).toBeUndefined();
  await click('修改查找条件');
  expect(get<HTMLInputElement>(input).value).toBe('真月');
  expect(api.applyReplacement).not.toHaveBeenCalled();
});
