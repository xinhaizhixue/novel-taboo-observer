// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expect, it, beforeEach, afterEach, vi } from 'vitest';
import { Modal } from '../src/components/Modal';
import { Select } from '../src/components/Select';

let el: HTMLDivElement, root: Root;
const close = vi.fn();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  el = document.createElement('div');
  el.id = 'root';
  document.body.append(el);
  root = createRoot(el);
  close.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
  vi.unstubAllGlobals();
});
function press(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
  document.activeElement!.dispatchEvent(event);
  return event.defaultPrevented;
}

it('异步弹窗加载期间已有焦点，进入列表后焦点落在内容，Esc 在焦点意外丢失时仍可用', async () => {
  const modal = (ready: boolean) => (
    <Modal title="本地历史" onClose={close}>
      {ready ? <button>比较</button> : <p>正在读取</p>}
    </Modal>
  );
  await act(async () => root.render(modal(false)));
  const dialog = document.querySelector('[role=dialog]')!;
  expect(dialog.contains(document.activeElement)).toBe(true);
  await act(async () => root.render(modal(true)));
  expect(document.activeElement?.textContent).toBe('比较');
  (document.activeElement as HTMLButtonElement).blur();
  expect(press('Escape')).toBe(true);
  expect(close).toHaveBeenCalledTimes(1);
});
it('内容移除、禁用和上屏期间保留弹窗，仅关闭最上层，最后恢复原焦点', async () => {
  const inner = vi.fn();
  const view = (depth: number, locked = false) => (
    <>
      <button>外面</button>
      {depth > 0 && (
        <Modal title="外层" onClose={close}>
          <button>向下</button>
          {depth === 2 && (
            <Modal title="内层" locked={locked} onClose={inner}>
              <button disabled={locked}>确定</button>
            </Modal>
          )}
        </Modal>
      )}
    </>
  );
  await act(async () => root.render(view(0)));
  const opener = el.querySelector('button')!;
  opener.focus();
  await act(async () => root.render(view(1)));
  const trigger = document.activeElement;
  expect(trigger?.textContent).toBe('向下');
  await act(async () => root.render(view(2, true)));
  press('Escape');
  expect(inner).not.toHaveBeenCalled();
  await act(async () => root.render(view(2)));
  press('Escape', { isComposing: true });
  expect(inner).not.toHaveBeenCalled();
  press('Escape');
  expect(inner).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  await act(async () => root.render(view(1)));
  expect(document.activeElement).toBe(trigger);
  await act(async () => root.render(view(0)));
  expect(document.activeElement).toBe(opener);
  expect(el.inert).toBe(false);
});
it('弹窗选择器先收起选项，Tab 和反向 Tab 不越过对话框', async () => {
  await act(async () =>
    root.render(
      <Modal title="选择步骤" onClose={close}>
        <Select aria-label="选项" value="1">
          <option value="1">一</option>
        </Select>
        <button>确认</button>
      </Modal>
    )
  );
  const picker = document.querySelector<HTMLButtonElement>('.choice-trigger')!;
  await act(async () => picker.click());
  await act(async () => {
    press('Escape');
  });
  expect(close).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(picker);
  await act(async () => {
    expect(press('Tab')).toBe(true);
  });
  expect(document.activeElement?.textContent).toBe('确认');
  press('Tab');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('关闭对话框');
  press('Tab', { shiftKey: true });
  expect(document.activeElement?.textContent).toBe('确认');
  press('Escape');
  expect(close).toHaveBeenCalledOnce();
});

it('千章范围按中文章号和卷名缩小，方向键只预览，输入法选词不会切换章节', async () => {
  const picked = vi.fn();
  const entries = Array.from({ length: 1000 }, (_, i) => ({
    value: 'p' + i,
    label: '第一卷 · 第' + (i + 1) + '章',
  }));
  entries[11].label = '第一卷 · 第十二章 失约';
  entries[222].label = '第二卷 · 第012章 夜车';
  await act(async () =>
    root.render(
      <Modal title="审阅" onClose={close}>
        <Select entries={entries} value="p910" aria-label="选章" onChange={picked} />
        <button>开始</button>
      </Modal>
    )
  );
  const trigger = document.querySelector<HTMLButtonElement>('.choice-trigger')!;
  await act(async () => trigger.click());
  const field = document.querySelector<HTMLInputElement>('[role=combobox]')!;
  const highlighted = () =>
    document.getElementById(field.getAttribute('aria-activedescendant') ?? '')?.textContent;
  expect(document.activeElement).toBe(field);
  expect(document.querySelectorAll('[role=option]').length).toBeLessThanOrEqual(24);
  expect(highlighted()).toContain('911');
  await act(async () => {
    press('PageDown');
  });
  expect(highlighted()).toContain('935');
  await act(async () => {
    press('Home');
  });
  expect(highlighted()).toContain('第1章');
  await act(async () => {
    press('End');
  });
  expect(highlighted()).toContain('1000');
  const type = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await type('没有这章');
  expect(highlighted()).toBeUndefined();
  await act(async () => {
    press('Enter');
  });
  await type('１２');
  expect(document.querySelectorAll('[role=option]').length).toBe(2);
  expect(highlighted()).toContain('失约');
  await act(async () => {
    press('ArrowDown');
  });
  expect(highlighted()).toContain('夜车');
  await type('2卷  十二章');
  expect(highlighted()).toContain('夜车');
  await act(async () => {
    press('Enter', { isComposing: true });
    press('Escape', { isComposing: true });
  });
  expect(picked).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await act(async () => {
    press('Enter');
  });
  expect(picked).toHaveBeenCalledWith({ target: { value: 'p222' } });
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector('[role=listbox]')).toBeNull();
});

it('在方向键循环和 Tab 离开时跳过不可选项目，短列表不需要逐个 Tab', async () => {
  await act(async () =>
    root.render(
      <Modal title="选择" onClose={close}>
        <Select value="1">
          <option value="1">甲</option>
          <option value="2" disabled>
            乙
          </option>
          <option value="3">丙</option>
        </Select>
        <button>下一步</button>
      </Modal>
    )
  );
  await act(async () => {
    press('ArrowDown');
  });
  expect(document.activeElement?.textContent).toBe('甲');
  await act(async () => {
    press('ArrowDown');
  });
  expect(document.activeElement?.textContent).toBe('丙');
  await act(async () => {
    press('Tab');
  });
  expect(document.activeElement?.textContent).toBe('下一步');
  expect(document.querySelector('[role=listbox]')).toBeNull();
});

import { ProfileExport } from '../src/components/ProfileExport';

it('偏好默认只选择已确认的项，范围有变化需单独勾选依据，取消文件选择保留当前勾选', async () => {
  const save = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('偏好.json');
  vi.stubGlobal('workbench', { exportAuthorProfile: save });
  const rules = (['confirmed', 'candidate', 'rejected'] as const).map((status, i) => ({
    id: 'key' + i,
    text: '规则' + i,
    status,
    category: 'voice' as const,
    evidence: ['例句' + i],
    updatedAt: 'v' + i,
    createdAt: 'T',
  }));
  const view = { projectRoot: 'sample', projectId: 'book', localCopyId: 'copy' };
  const done = vi.fn();
  await act(async () =>
    root.render(<ProfileExport view={view} rules={rules} onClose={close} onSaved={done} />)
  );
  const boxes = () =>
    Array.from(document.querySelectorAll<HTMLInputElement>('[role=dialog] input[type=checkbox]'));
  const saveButton = () => document.querySelector<HTMLButtonElement>('.modal-actions .primary')!;
  expect(boxes().map((b) => b.checked)).toEqual([true, false, false, false]);
  expect(document.body.textContent).not.toContain('例句0');
  await act(async () => boxes()[3].click());
  expect(document.body.textContent).toContain('例句0');
  await act(async () => boxes()[1].click());
  expect(boxes()[3].checked).toBe(false);
  await act(async () => saveButton().click());
  expect(save).toHaveBeenCalledWith({
    ...view,
    selection: {
      includeEvidence: false,
      selected: [
        { id: 'key0', updatedAt: 'v0' },
        { id: 'key1', updatedAt: 'v1' },
      ],
    },
  });
  expect(done).not.toHaveBeenCalled();
  await act(async () => boxes()[3].click());
  await act(async () => saveButton().click());
  expect(save.mock.calls[1][0].selection.includeEvidence).toBe(true);
  expect(done).toHaveBeenCalledWith(expect.stringContaining('2 条依据'));
});

import { ProjectHubModal, TrashDialog } from '../src/components/LibraryDialogs';
import type { ProjectState, WorkbenchApi, TrashEntry } from '../src/shared/types';
function book(id: string): ProjectState {
  return {
    root: '/books/' + id,
    git: { branch: 'main', clean: true, files: [] },
    manifest: {
      kind: 'novel',
      title: id,
      activeWorkId: 'a',
      projectId: id,
      works: [{ id: 'a', title: id, manuscriptRoot: 'manuscript' }],
    },
  } as ProjectState;
}
function binItem(index: number): TrashEntry {
  return {
    id: String(index),
    title: '第一章',
    category: 'manuscript',
    originalPath: 'manuscript/第' + index + '卷/第一章.md',
    kind: 'chapter',
    files: 1,
    characters: 100,
    trashPath: 'hidden',
    createdAt: '2026-12-01T05:06:00.000Z',
  };
}
const libraryProps = {
  mode: 'home' as const,
  onRestore: vi.fn(),
  onReveal: vi.fn(),
  onOpen: vi.fn(),
  onCreate: vi.fn(),
  onMode: vi.fn(),
  onClose: vi.fn(),
  onTrashRepository: vi.fn(),
};
it('作品库只在展开后读取版本，同名章节按原卷区分。千条回收先看十二项，可按位置定位恢复', async () => {
  const list = Array.from({ length: 1000 }, (_, i) => binItem(i + 1));
  const onRestore = vi.fn(async () => {}),
    repositoryInfo = vi.fn(async () => {
      throw new Error('版本工具未就绪');
    });
  window.workbench = {
    listRecent: async () => [],
    listTrash: async () => list,
    repositoryInfo,
  } as unknown as WorkbenchApi;
  await act(async () =>
    root.render(<ProjectHubModal {...libraryProps} project={book('shelf')} onRestore={onRestore} />)
  );
  expect(repositoryInfo).not.toHaveBeenCalled();
  const area = () => document.querySelector('.trash-section')!;
  expect(area().querySelectorAll('article')).toHaveLength(12);
  expect(area().textContent).toContain('正文 › 第1卷 › 第一章.md');
  const summary = document.querySelector<HTMLDetailsElement>('.repository-card details')!;
  await act(async () => {
    summary.open = true;
    summary.dispatchEvent(new Event('toggle'));
  });
  expect(repositoryInfo).toHaveBeenCalled();
  expect(document.body.textContent).toContain('版本工具未就绪');
  const input = area().querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '第911卷');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(area().querySelectorAll('article')).toHaveLength(1);
  await act(async () => area().querySelector<HTMLButtonElement>('article button')!.click());
  expect(onRestore).toHaveBeenCalledWith(list[910]);
});
it('旧书回收列表晚到不会进入新书，读取失败可重试，不冒充空回收站', async () => {
  let finish!: (data: TrashEntry[]) => void;
  const delayed = new Promise<TrashEntry[]>((resolve) => {
    finish = resolve;
  });
  const listTrash = vi
    .fn()
    .mockReturnValueOnce(delayed)
    .mockRejectedValueOnce(new Error('索引暂时不可读'))
    .mockResolvedValueOnce([binItem(72)]);
  window.workbench = { listRecent: async () => [], listTrash } as unknown as WorkbenchApi;
  await act(async () => root.render(<ProjectHubModal {...libraryProps} project={book('A')} />));
  await act(async () => root.render(<ProjectHubModal {...libraryProps} project={book('B')} />));
  await act(async () => finish([binItem(91)]));
  expect(document.body.textContent).not.toMatch(/第91卷|回收站为空/);
  expect(document.body.textContent).toContain('索引暂时不可读');
  await act(async () => document.querySelector<HTMLButtonElement>('.trash-section button')!.click());
  expect(document.body.textContent).toContain('第72卷');
});
it('移走前的预览失败可重新检查，必须看清变化并重新确认', async () => {
  const analyzeTrash = vi
    .fn()
    .mockRejectedValueOnce(new Error('位置被占用'))
    .mockResolvedValueOnce({
      title: '第二卷',
      kind: 'volume',
      category: 'manuscript',
      warnings: [],
      files: ['二.md'],
      characters: 6,
      token: 'second',
    });
  window.workbench = { analyzeTrash } as unknown as WorkbenchApi;
  await act(async () =>
    root.render(
      <TrashDialog
        target={{ path: 'manuscript/第二卷', kind: 'volume' }}
        project={book('test')}
        onClose={close}
        onTrash={vi.fn()}
      />
    )
  );
  expect(document.body.textContent).toContain('位置被占用');
  await act(async () => document.querySelector<HTMLButtonElement>('.form-error button')!.click());
  expect(document.querySelector('input')!.value).toBe('');
  expect(document.querySelector<HTMLButtonElement>('.danger-confirm')!.disabled).toBe(true);
  expect(document.body.textContent).toContain('第二卷');
});

it('跨部的回收项保留可查的原位置，说明如何恢复，并阻止把章节放进当前部', async () => {
  const project = book('shelf');
  project.manifest.kind = 'series';
  project.manifest.works = [
    { id: 'a', title: '上册', manuscriptRoot: 'manuscript/work-1' },
    { id: 'b', title: '下册', manuscriptRoot: 'manuscript/work-2' },
  ] as typeof project.manifest.works;
  const list = [{ ...binItem(2), workId: 'b', originalPath: 'manuscript/work-2/二卷/序.md' }];
  window.workbench = { listRecent: async () => [], listTrash: async () => list } as unknown as WorkbenchApi;
  await act(async () => root.render(<ProjectHubModal {...libraryProps} project={project} />));
  const item = document.querySelector('.trash-section article')!;
  expect(item.textContent).toContain('请先切换到《下册》');
  expect(item.querySelector('button')?.disabled).toBe(true);
});

it('弹窗真正退出后才回到入口，避免把焦点交给已离开文稿的控件', async () => {
  const render = (open: boolean) =>
    act(async () =>
      root.render(
        <>
          <button>原入口</button>
          {open && (
            <Modal title="试读" onClose={close}>
              <button>保留</button>
            </Modal>
          )}
        </>
      )
    );
  await render(false);
  const opener = el.querySelector('button')!;
  opener.focus();
  let visibleAtReturn = true;
  opener.addEventListener('focus', () => {
    visibleAtReturn = !!document.querySelector('[aria-modal=true]');
  });
  await render(true);
  await render(false);
  expect(visibleAtReturn).toBe(false);
  expect(document.activeElement).toBe(opener);
});
