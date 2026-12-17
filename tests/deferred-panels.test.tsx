// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { deferredPanel } from '../src/components/DeferredPanels';

it('低频页面初次打开才加载，换书后迟到的页面只拿最新参数，切走再进不重载', async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  const panel = ({ book }: { book: string }) => <b>{book}</b>;
  let finish!: (page: typeof panel) => void;
  const load = vi.fn(
    () =>
      new Promise<typeof panel>((resolve) => {
        finish = resolve;
      })
  );
  const Page = deferredPanel('帮助', load);
  await act(async () => root.render(<p>正文</p>));
  expect(load).not.toHaveBeenCalled();
  await act(async () => root.render(<Page book="旧书" />));
  expect(host.querySelector('[role=status]')?.textContent).toContain('帮助');
  await act(async () => root.render(<Page book="新书" />));
  await act(async () => finish(panel));
  expect(host.textContent).toBe('新书');
  await act(async () => root.render(<p>正文</p>));
  await act(async () => root.render(<Page book="另一部" />));
  expect(host.textContent).toBe('另一部');
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});
it('页面资源加载失败不连带重置正文，能原处重试。切走后的晚到响应也不能抢走焦点', async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  const panel = () => <b>已打开</b>;
  let finish!: (page: typeof panel) => void;
  const load = vi
    .fn<() => Promise<typeof panel>>()
    .mockRejectedValueOnce(new Error('chunk failure'))
    .mockResolvedValueOnce(panel);
  const Page = deferredPanel('版本', load);
  await act(async () =>
    root.render(
      <>
        <textarea defaultValue="手写稿" />
        <Page />
      </>
    )
  );
  const field = host.querySelector('textarea')!;
  expect(host.querySelector('[role=alert]')?.textContent).toContain('版本');
  field.value += '还没保存';
  await act(async () => host.querySelector('button')!.click());
  expect(host.textContent).toContain('已打开');
  expect(host.querySelector('textarea')).toBe(field);
  expect(field.value).toBe('手写稿还没保存');
  const Late = deferredPanel(
    '设置',
    () =>
      new Promise<typeof panel>((r) => {
        finish = r;
      })
  );
  await act(async () => root.render(<Late />));
  await act(async () => root.render(<p>回到正文</p>));
  await act(async () => finish(panel));
  expect(host.textContent).toBe('回到正文');
  await act(async () => root.unmount());
});
