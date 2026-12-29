// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expect, it, beforeEach, afterEach, vi } from 'vitest';
import { CommentList, FeedbackDesk } from '../src/components/CommentsPanel';
import type { ObserverComment } from '../src/shared/types';

let container: HTMLDivElement, root: Root;
const actions = {
  running: false,
  onSelect: vi.fn(),
  onRevise: vi.fn(async (_items: ObserverComment[]) => {}),
  onFeedback: vi.fn(async () => {}),
};
const row = (i: number, status: ObserverComment['status'] = 'open') =>
  ({
    id: 'c' + i,
    updatedAt: '2026',
    severity: 'suggestion',
    issueType: '衔接',
    anchor: { filePath: 'manuscript/第' + i + '章.md', quote: '第' + i + '行' },
    summary: '建议' + i,
    status,
    version: 'current',
    evidence: '原句',
    messages: [{ body: i === 350 ? '作者有意留白' : '反馈' }],
  } as ObserverComment);
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.clearAllMocks();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
async function click(button: string) {
  const node = [...container.querySelectorAll('button')].find((item) => item.textContent?.includes(button));
  expect(node, button).toBeTruthy();
  await act(async () => node!.click());
}
it('万条评论只创建第一页，报告的链接可以在尾部定位，不隐式选中其余条目', async () => {
  const rows = Array.from({ length: 10000 }, (_, i) => row(i));
  await act(async () =>
    root.render(<CommentList {...actions} comments={rows} target={{ nonce: 1, id: 'c9999' }} />)
  );
  expect(container.querySelectorAll('[data-comment]')).toHaveLength(21);
  expect(container.querySelector('.highlighted')?.textContent).toContain('建议9999');
  await click('选中显示的 21 条');
  await click('一起改 21 处');
  expect(actions.onRevise.mock.calls[0][0]).toHaveLength(21);
  await click('再看 20 条');
  expect(container.querySelectorAll('[data-comment]')).toHaveLength(41);
});
it.each([true, false])('在第一个勾选处就能区分单条和合改，未勾选不能代发，紧凑模式 %s', async (compact) => {
  const one = row(1);
  const two = row(2);
  two.anchor.filePath = one.anchor.filePath;
  const comments = [one, two, row(3)];
  await act(async () => root.render(<CommentList {...actions} comments={comments} compact={compact} />));
  const first = container.querySelector('[data-comment=c1]')!;
  const second = container.querySelector('[data-comment=c2]')!;
  const other = container.querySelector('[data-comment=c3]')!;
  const check = async (card: Element) => act(async () => card.querySelector<HTMLInputElement>('input')!.click());
  const send = async (card: Element, label: string) => {
    const button = [...card.querySelectorAll('button')].find(b => b.textContent === label)!;
    button.focus();
    expect(document.activeElement).toBe(button);
    await act(async () => button.click());
  };
  await check(first);
  await send(first, '交给助手改');
  await check(second);
  expect(other.textContent).not.toContain('改勾选的');
  await send(first, '交给助手改勾选的 2 处');
  await send(second, '只改这一条');
  await check(other);
  await send(second, '交给助手改勾选的 2 章共 3 处');
  expect(actions.onRevise.mock.calls.map(([items]) => items.map(item => item.id))).toEqual([
    ['c1'], ['c1', 'c2'], ['c2'], ['c1', 'c2', 'c3'],
  ]);
  await act(async () => root.render(
    <CommentList {...actions} comments={[one, two, { ...comments[2], status: 'deferred' }]} compact={compact} />
  ));
  expect(container.textContent).toContain('请重新核对勾选');
  expect(container.textContent).not.toContain('改勾选的');
});
it('跨审阅选择只汇入显式勾选项，搜索取舍理由后不会误带隐藏的已采纳意见', async () => {
  const rows = Array.from({ length: 450 }, (_, i) => row(i, i === 1 ? 'accepted' : 'open'));
  await act(async () => root.render(<FeedbackDesk {...actions} comments={rows} />));
  expect(container.textContent).not.toContain('一起改');
  const boxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  await act(async () => boxes[0].click());
  await act(async () => boxes[2].click());
  await click('一起改 2 处');
  expect(actions.onRevise.mock.calls[0][0].map((x) => x.id)).toEqual(['c0', 'c2']);
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '有意留白');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(container.textContent).toContain('第350章');
  expect(container.textContent).not.toContain('一起改');
  await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await click('一起改 1 处');
  expect(actions.onRevise.mock.calls[1][0].map((x) => x.id)).toEqual(['c350']);
});
it('旧版和暂缓意见可以查阅和撤回，不能合并修订', async () => {
  const rows = [row(1, 'deferred'), row(2, 'intentional'), row(3, 'rejected')];
  await act(async () => root.render(<FeedbackDesk {...actions} comments={rows} />));
  await click('待处理');
  await click('全部');
  expect(container.querySelectorAll('[data-comment]')).toHaveLength(3);
  expect(container.textContent).toContain('撤回决定');
  expect(container.textContent).not.toContain('一起改');
  expect(container.querySelector('input[type="checkbox"]')).toBeNull();
});

it('可从修改前的引文、补充要求或旧任务原文找到对应意见，不把未关联任务或审阅要求当作作者意见', async () => {
  const comment = { ...row(4, 'resolved'), originalQuote: '原先的话' };
  const runs = [
    {
      id: 'old',
      role: 'writer',
      commentIds: [comment.id],
      objective: '旧稿这句话保留语气',
      state: 'completed',
    },
    {
      id: 'new',
      role: 'writer',
      commentIds: [comment.id],
      objective: '意见数据',
      revisionNote: '声音再放轻',
      state: 'completed',
    },
    { id: 'other', role: 'writer', commentIds: ['else'], objective: '无关' },
    { id: 'read', role: 'observer', commentIds: [comment.id], objective: '自动复查' },
  ] as import('../src/shared/types').AgentTaskRecord[];
  await act(async () => root.render(<FeedbackDesk {...actions} comments={[comment]} runs={runs} />));
  await click('待处理');
  await click('历史取舍');
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  for (const query of ['原先的话', '再放轻', '保留语气', '自动复查', '无关']) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(Boolean(container.querySelector('[data-comment]'))).toBe(!['无关', '自动复查'].includes(query));
  }
});

it('待核实按本页的章分组，一次最多十二条，不扩大到未展示的意见', async () => {
  const onRecheck = vi.fn(async (_items: ObserverComment[]) => {});
  const notes = Array.from({ length: 30 }, (_, i) => {
    const data = row(i, 'accepted');
    return {
      ...data,
      version: 'needs-review' as const,
      anchor: { ...data.anchor, filePath: i % 5 ? 'manuscript/卷一/一.md' : 'manuscript/卷二/一.md' },
    };
  });
  await act(async () =>
    root.render(
      <CommentList {...actions} onRecheck={onRecheck} comments={notes} recheckTime="上次精读用时 75 秒" />
    )
  );
  expect(container.textContent).toContain('上次精读用时 75 秒');
  expect(container.querySelectorAll('.recheck-group')).toHaveLength(3);
  const buttons = container.querySelectorAll<HTMLButtonElement>('.recheck-group header button');
  for (const button of buttons) await act(async () => button.click());
  expect(onRecheck.mock.calls.map(([items]) => items.length).sort((a, b) => a - b)).toEqual([4, 4, 12]);
  const shown = new Set(
    Array.from(container.querySelectorAll('[data-comment]')).map((node) => node.getAttribute('data-comment'))
  );
  expect(shown.size).toBe(20);
  for (const [items] of onRecheck.mock.calls) {
    expect(new Set(items.map((row) => row.anchor.filePath)).size).toBe(1);
    for (const note of items) expect(shown.delete(note.id)).toBe(true);
  }
  expect(shown.size).toBe(0);
});

it('联读中本章没改时解释待核实的缘故，只提供复查',async()=>{
  const old={...row(2),version:'needs-review' as const,otherChapterChanged:true as const};
  await act(async()=>root.render(<FeedbackDesk {...actions} comments={[old]} />));
  const text=container.querySelector('[data-comment="c2"]')!.textContent;
  expect(text).toContain('本章没改，联读的其他章节有改动');
  expect(text).toContain('复查这条');
  expect(text).not.toMatch(/采纳|交给助手改|已解决/);
  await click('复查这条');
  expect(actions.onFeedback).toHaveBeenCalledWith(old,'review',undefined);
});

it('采纳后从评论自己动手改，旧稿对照只放在选中的那条旁边', async () => {
  const first = row(1, 'accepted'),
    sibling = row(2);
  const other = { ...row(3), version: 'needs-review' as const };
  const show = async (id: string, text: string) =>
    act(async () =>
      root.render(
        <CommentList
          {...actions}
          comments={[first, sibling, other]}
          target={{ id, nonce: 1, comparison: { message: '对照提示', text } }}
        />
      )
    );
  await show(first.id, '刚改的这一句。');
  expect(container.querySelectorAll('.comment-current')).toHaveLength(1);
  expect(container.querySelector('.highlighted .comment-current')?.textContent).toContain('刚改的这一句。');
  await click('我来改');
  expect(actions.onSelect).toHaveBeenCalledWith(first, undefined, true);
  await show(other.id, '');
  expect(container.querySelector('.highlighted .comment-current')?.textContent).toContain('已无内容');
  expect(container.textContent).not.toContain('刚改的这一句。');
});

it('采纳仅代表认可，取消最后的勾选、取消全选都不会退回到默认修改所有已采纳意见', async () => {
  const comments = [row(1, 'accepted'), row(2), row(3, 'accepted')];
  await act(async () => root.render(<CommentList {...actions} comments={comments} />));
  const box = container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1];
  await act(async () => box.click());
  await click('一起改 1 处');
  expect(actions.onRevise.mock.calls[0][0].map((c) => c.id)).toEqual(['c2']);
  await act(async () => box.click());
  expect(container.textContent).not.toContain('一起改');
  await click('全选');
  await click('取消全选');
  expect(container.textContent).not.toContain('一起改');
  expect(container.querySelectorAll('input:checked')).toHaveLength(0);
  await click('只选已采纳');
  expect(container.querySelectorAll('input:checked')).toHaveLength(2);
  expect(container.querySelector('.comment-batch')?.textContent).toContain('2 章');
  expect(container.querySelector('button[aria-label="一起改 2 处"]')?.textContent).toBe('一起改 2 处');
  await click('一起改 2 处');
  expect(actions.onRevise.mock.calls[1][0].map((c) => c.id)).toEqual(['c1', 'c3']);
});
it('已失效的勾选清空后，不能把剩下的已采纳项当作勾选', async () => {
  const older = row(1);
  const accepted = row(2, 'accepted');
  await act(async () => root.render(<CommentList {...actions} comments={[older, accepted]} />));
  await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await act(async () =>
    root.render(<CommentList {...actions} comments={[{ ...older, status: 'deferred' }, accepted]} />)
  );
  await click('清除失效勾选');
  expect(container.textContent).not.toContain('一起改');
  expect(actions.onRevise).not.toHaveBeenCalled();
});

function chooseInDesk(change?: 'quote' | 'decision' | 'advice' | 'failed') {
  const first = { ...row(1), createdAt: '2026-02' };
  let second = { ...row(2), createdAt: '2026-01' };
  const draw = () => root.render(<CommentList {...actions} comments={[first, second]} onFeedback={decide} />);
  async function decide(comment: ObserverComment, action: string) {
    if (change === 'failed') throw new Error('本轮没有保存');
    const receipt: ObserverComment = {
      ...comment,
      version: undefined,
      status: action === 'accept' ? 'accepted' : 'open',
      updatedAt: '2026-03',
      messages: [
        ...comment.messages,
        { id: 'mine-' + action, source: 'author', body: action, createdAt: '2026-03' },
      ],
    };
    second = { ...receipt, version: 'current' };
    if (change === 'quote') second.anchor = { ...second.anchor, quote: '另一段' };
    if (change === 'advice') second.suggestedAction = '该用另一种改法';
    if (change === 'decision')
      second.messages = [
        ...second.messages,
        { id: 'other', source: 'author', body: '另有意见', createdAt: '2026-03' },
      ];
    draw();
    return receipt;
  }
  const choose = async (label: string) => {
    const button = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-comment=c2] button')).find(
      (b) => b.textContent?.trim() === label
    )!;
    button.focus();
    await act(async () => button.click());
  };
  return { draw, choose };
}
it('作者采纳自己已选的第二条时保留原批次、位置和键盘焦点，撤回仅移除该条', async () => {
  const { draw, choose } = chooseInDesk();
  await act(draw);
  await click('全选');
  await choose('采纳');
  expect(container.textContent).not.toContain('请重新核对勾选');
  expect(container.querySelectorAll('input:checked')).toHaveLength(2);
  expect(container.querySelector('[data-comment]')?.getAttribute('data-comment')).toBe('c1');
  expect(document.activeElement?.textContent).toBe('撤回采纳');
  await click('一起改 2 处');
  expect(actions.onRevise.mock.calls[0][0].map((c) => [c.id, c.status])).toEqual([
    ['c1', 'open'],
    ['c2', 'accepted'],
  ]);
  await choose('撤回采纳');
  expect(container.textContent).not.toContain('请重新核对勾选');
  await click('一起改 1 处');
  expect(actions.onRevise.mock.calls[1][0].map((c) => c.id)).toEqual(['c1']);
});
it.each(['quote', 'decision', 'advice'] as const)(
  '收到自己的采纳回执，另一次变更 %s 仍须核对',
  async (change) => {
    const { draw, choose } = chooseInDesk(change);
    await act(draw);
    await click('全选');
    await choose('采纳');
    expect(container.querySelectorAll('input:checked')).toHaveLength(1);
    expect(container.textContent).toContain('请重新核对勾选');
    expect(container.textContent).not.toContain('一起改');
  }
);
it('只采纳未勾选的评论不增加范围，未能落盘不会清掉勾选', async () => {
  const { draw, choose } = chooseInDesk();
  await act(draw);
  await choose('采纳');
  expect(container.querySelectorAll('input:checked')).toHaveLength(0);
  const failed = chooseInDesk('failed');
  await act(failed.draw);
  await click('全选');
  await failed.choose('采纳');
  expect(container.querySelectorAll('input:checked')).toHaveLength(2);
  expect(container.textContent).toContain('本轮没有保存');
});

it('采纳仍为一次点击，随后可补充采纳理由供本书修订，编辑时只回填自己的理由', async () => {
  const original = row(1, 'accepted');
  original.messages.push({
    source: 'author',
    id: 'mine',
    createdAt: '2',
    body: '接受建议：留住语气',
    hasReason: true,
    intent: 'decision',
  });
  original.messages.push({ source: 'observer', id: 'later', createdAt: '3', body: '审阅者的补充' });
  await act(async () => root.render(<CommentList {...actions} comments={[original]} />));
  await click('采纳理由');
  const dialog = document.querySelector<HTMLElement>('[role=dialog]')!;
  const reason = dialog.querySelector('textarea')!;
  expect(reason.value).toBe('留住语气');
  expect(reason.required).toBe(true);
  reason.value = '只改断句，保留语气';
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
  expect(actions.onFeedback).toHaveBeenCalledWith(original, 'accept', '只改断句，保留语气');
  expect(container.textContent).toContain('采纳理由已保存');
  expect(container.textContent).not.toContain('一起改');
});

it('取舍让最后一条意见离开当前列表后仍能读到保存结果并直接回到历史', async () => {
  const view = (comments: ObserverComment[]) => (
    <FeedbackDesk
      {...actions}
      comments={comments}
      onFeedback={async () => {
        const changed = row(1, 'rejected');
        root.render(view([changed]));
        return changed;
      }}
    />
  );
  await act(async () => root.render(view([row(1)])));
  await click('不采纳');
  await act(async () => document.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click());
  expect(container.textContent).toContain('已记录');
  expect(container.textContent).not.toContain('下方历史');
  await click('查看 1 条历史取舍');
  expect(container.querySelector('[data-comment="c1"]')).toBeTruthy();
});

it('已核实原句仍在的旧取舍留在历史，能搜到复查理由也不会冒充本版已解决', async () => {
  const note = {
    ...row(8, 'accepted'),
    version: 'historical' as const,
    pastRecheck: {
      reportId: 'old',
      result: 'resolved' as const,
      quote: '她收好了伞。',
      reason: '动作已补在进门之前。',
    },
  };
  await act(async () => root.render(<FeedbackDesk {...actions} comments={[note]} runs={[]} />));
  await click('历史取舍');
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  for (const query of ['进门之前', '收好了伞']) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const proof = [...container.querySelectorAll('button')].find((node) =>
      node.textContent?.includes('上次复查依据')
    );
    expect(proof?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => proof!.click());
    expect(proof?.getAttribute('aria-expanded')).toBe('true');
    const shown = container.querySelector('[data-comment]')?.textContent;
    expect(shown).toContain('旧稿已解决');
    expect(shown).toContain('收好了伞');
    expect(shown).toContain('进门之前');
    await act(async () => proof!.click());
    expect(proof?.getAttribute('aria-expanded')).toBe('false');
    const buttons = [...container.querySelectorAll('[data-comment] button')].map((button) =>
      button.textContent?.trim()
    );
    expect(buttons).not.toContain('复查这条');
    expect(buttons.join()).not.toMatch(/现在采纳|交给助手改/);
  }
});

it('从旧意见直接跳到历史卡片会先展开取舍组，收起后再次定位仍能看到同一条', async () => {
  const comments = [{ ...row(5, 'rejected'), version: 'historical' as const }];
  const renderTarget = async (nonce: number) =>
    act(async () => root.render(
      <CommentList {...actions} comments={comments} target={{ nonce, id: 'c5' }} />
    ));
  await renderTarget(1);
  const group = container.querySelector<HTMLButtonElement>('.past-feedback > button')!;
  expect(group?.getAttribute('aria-expanded')).toBe('true');
  await act(async () => group.click());
  expect(group.getAttribute('aria-expanded')).toBe('false');
  await renderTarget(2);
  expect(group.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('[data-comment=c5]')?.closest('[hidden]')).toBeNull();
});
