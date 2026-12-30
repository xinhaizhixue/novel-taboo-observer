// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { UnsentText } from '../src/lib/unsent-text';
import { watchPreview } from '../src/lib/context-pack';
import { ContextPanel } from '../src/components/ContextPanel';
import type { ContextPack, StoryFact } from '../src/shared/types';

let root: Root, host: HTMLDivElement;
function materials(): ContextPack {
  return {
    id: 'prior',
    role: 'writer',
    previewed: true,
    task: '试写',
    budget: 1000,
    characters: 2,
    gaps: [],
    createdAt: '',
    items: Array.from({ length: 470 }, (_, i) => ({
      id: 'item' + i,
      title: '第' + i + '章.md',
      kind: 'manuscript',
      source: 'manuscript/work-1/第二卷/第' + i + '章.md',
      included: i === 468,
      content: '样本',
      characters: 2,
      reason: '参考',
    })),
  };
}
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function type(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

it('旧声音从本部资料取原话和理由，点选只提交对应引用，材料页可以撤回',async()=>{
  const onBuild=vi.fn(async (_pack: ContextPack)=>{});
  const ref={id:'a',hash:'revision'};
  const fact:StoryFact={id:'a',subject:'窗下',status:'author-confirmed',statement:'读到最后才停一口气。',category:'style-sample',
    evidence:[{filePath:'manuscript/第一章.md',quote:'一句话的出处。',hash:'h'}],updatedAt:'now'};
  const facts=[fact,{...fact,id:'secret',subject:'不该展示的'}];
  const pack={...materials(),mode:'continue' as const,items:[],voiceChoices:[ref]};
  const show=async(p:ContextPack)=>act(async()=>root.render(<ContextPanel pack={p} facts={facts} onBuild={onBuild}/>));
  await show(pack);
  await act(async()=>host.querySelector<HTMLButtonElement>('.context-facts button')!.click());
  expect(host.textContent).toContain(fact.statement);
  expect(host.textContent).toContain(fact.evidence[0].quote);
  expect(host.textContent).not.toContain('不该展示的');
  const choose=async(index:number)=>act(async()=>host.querySelectorAll<HTMLInputElement>('.context-facts input')[index].click());
  await choose(1);
  const next=onBuild.mock.calls[0][0];
  expect(next.selectedVoice).toEqual(ref);
  expect(JSON.stringify(next)).not.toContain(fact.statement);
  await show({...next,id:'again'});
  expect(host.textContent).toContain('本次指定的声音 · 窗下');
  await choose(0);
  expect(onBuild.mock.calls[1][0].selectedVoice).toBeUndefined();
  const stale=watchPreview({...next,readingBasis:{'manuscript/第一章.md':'old'}},[]);
  expect(stale?.(null)).toBe('manuscript/第一章.md');
});

it('勾过参考章时列出实际选用情况，一次只排除自动选入的正文，保留关联稿和手选', async () => {
  const p = materials();
  p.items = p.items.slice(0, 9).map((item, i) => ({
    ...item,
    kind: i === 8 ? 'canon' : i === 0 ? 'current-buffer' : 'manuscript',
    included: i !== 4,
    manual: i === 3,
    truncated: i === 6,
  }));
  p.filePath = p.items[0].source;
  p.writePaths = [p.filePath];
  p.readPaths = [p.items[1].source, p.items[4].source];
  p.readingBasis = { [p.items[5].source]: 'citation' };
  p.characters = 16;
  const onBuild = vi.fn(async (_next: ContextPack) => {});
  const show = (pack: ContextPack, sending = false) =>
    act(async () => root.render(<ContextPanel pack={pack} sending={sending} onBuild={onBuild}/>));
  const exclude = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('排除自动'));
  await show({ ...p, previewed: false });
  expect(exclude()).toBeUndefined();
  await show({ ...p, role: 'observer' });
  expect(exclude()).toBeUndefined();
  await show({ ...p, readPaths: [] });
  expect(exclude()).toBeUndefined();
  await show(p, true);
  expect(exclude()?.disabled).toBe(true);
  await show(p);
  expect(host.textContent).toContain('指定参考已选 1 / 2 章 · 另勾选 1 章 · 关联原文 1 章 · 自动选入 3 章');
  expect(host.textContent).toContain('第6章（节选）');
  await act(async () => type(host.querySelector<HTMLInputElement>('.context-find')!, '第二卷 第七章'));
  await act(async () => exclude()!.click());
  expect(onBuild).toHaveBeenCalledTimes(1);
  const next = onBuild.mock.calls[0][0];
  expect(next).toMatchObject({ previewed: true, readPaths: p.readPaths, characters: 10 });
  expect(next.items.filter(t => t.included).map(t => t.id)).toEqual(['item0','item1','item3','item5','item8']);
  expect(next.items.filter(t => !t.included && t.manual).map(t => t.id)).toEqual(['item2','item6','item7']);
  expect(p.items[2].included).toBe(true);
  await show({ ...next, id: 'updated' });
  expect(exclude()).toBeUndefined();
  await act(async () => host.querySelector<HTMLInputElement>('.context-list input')!.click());
  expect(onBuild.mock.calls[1][0].items[7]).toMatchObject({ manual: true, included: true });
});

it('长列表先列已选，折叠时不挂载内容。按卷章定位勾选并等待后端刷新', async () => {
  const onBuild = vi.fn(async (_pack: ContextPack) => {});
  const pack = materials();
  await act(async () => root.render(createElement(ContextPanel, { pack, onBuild })));
  expect(host.querySelectorAll('.context-list > .context-material')).toHaveLength(24);
  expect(host.querySelector<HTMLInputElement>('.context-list input')!.checked).toBe(true);
  expect(host.querySelector('.context-list pre')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('.context-list > .text-action')!.click());
  expect(host.querySelectorAll('.context-list > .context-material')).toHaveLength(48);
  await act(async () => type(host.querySelector<HTMLInputElement>('.context-find')!, '2卷 四百六十九'));
  expect(host.querySelectorAll('.context-list > .context-material')).toHaveLength(1);
  const last = host.querySelector<HTMLInputElement>('.context-list input')!;
  expect(last.getAttribute('aria-label')).toContain('第二卷 · 第469章');
  await act(async () => last.click());
  expect(onBuild.mock.calls[0][0].items[469]).toMatchObject({ manual: true, included: true });
  expect(onBuild.mock.calls[0][0].previewed).toBe(true);
  expect(pack.items[469].included).toBe(false);
});

it('边翻边改时原章留在手下，换了材料编号、正文和返回顺序也能原位读新稿、再勾回去', async () => {
  const pack = materials();
  pack.items = pack.items.slice(0, 31).map((item, i) => ({ ...item, included: i > 0 && i <= 25 }));
  pack.characters = 50;
  const onBuild = vi.fn(async (_next: ContextPack) => {});
  const show = async (p: ContextPack) =>
    act(async () => root.render(<ContextPanel pack={p} onBuild={onBuild} />));
  await show(pack);
  const checks = () => host.querySelectorAll<HTMLInputElement>('.context-list input');
  const second = checks()[1];
  const card = second.closest('.context-material')!;
  await act(async () => card.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());
  await act(async () => second.click());
  const changed = onBuild.mock.calls[0][0];
  expect(changed.items[2]).toMatchObject({ included: false, manual: true });
  const fresh = {
    ...changed, id: 'fresh',
    items: changed.items.map((row, i) => ({
      ...row, id: 'fresh-' + i, content: i === 2 ? '改稿' : '样本',
    })).reverse(),
  };
  await show(fresh);
  expect(checks()[1] === second).toBe(true);
  expect(second.checked).toBe(false);
  expect(card.textContent).toContain('改稿');
  expect(host.textContent).toContain('已选 24 份 · 48');
  expect(checks()).toHaveLength(24);
  await act(async () => second.click());
  const restored = onBuild.mock.calls[1][0];
  expect(restored.items.map((row) => row.id)).toEqual(fresh.items.map((row) => row.id));
  expect(restored.items.find((row) => row.id === 'fresh-2')).toMatchObject({ included: true, content: '改稿' });
  expect(restored.characters).toBe(50);
  await show({ ...restored, id: 'again' });
  expect(checks()[1] === second).toBe(true);
  expect(second.checked).toBe(true);
  expect(card.querySelector('[aria-expanded=true]')).not.toBeNull();
  await show({ ...fresh, task: '另一次任务' });
  expect(checks()[0].getAttribute('aria-label')).toContain('第25章');
  expect(second.isConnected).toBe(false);
});

it('从第二页勾选不跳回去，过滤、清除和主动重新准备能核对新的已选顺序', async () => {
  const pack = materials();
  const onBuild = vi.fn(async (_next: ContextPack) => {});
  const show = async (p: ContextPack) =>
    act(async () => root.render(<ContextPanel pack={p} onBuild={onBuild} />));
  await show(pack);
  await act(async () => host.querySelector<HTMLButtonElement>('.context-list > .text-action')!.click());
  const checks = () => host.querySelectorAll<HTMLInputElement>('.context-list input');
  const extra = checks()[40];
  await act(async () => extra.click());
  const next = { ...onBuild.mock.calls[0][0], id: 'added' };
  await show(next);
  expect(checks()[40] === extra).toBe(true);
  expect(extra.checked).toBe(true);
  const field = host.querySelector<HTMLInputElement>('.context-find')!;
  await act(async () => type(field, '2卷 三十九'));
  expect(checks()[0] === extra).toBe(true);
  await act(async () => type(field, ''));
  expect(checks()).toHaveLength(24);
  expect(checks()[0].getAttribute('aria-label')).toContain('第468章');
  await act(async () => host.querySelector<HTMLButtonElement>('.context-header button')!.click());
  expect(onBuild.mock.calls[1][0].previewed).toBe(false);
  await show({ ...next, id: 'rebuilt' });
  expect(checks()[0].getAttribute('aria-label')).toContain('第39章');
});

it('重新准备失败时留住作者输入，成功后才清空，提交期间锁定本轮勾选', async () => {
  const pack = materials();
  const onBuild = vi.fn(async (_pack: ContextPack) => {}).mockRejectedValueOnce(new Error('材料变化'));
  const unsent = new UnsentText();
  const render = async (sending: boolean) =>
    act(async () =>
      root.render(createElement(ContextPanel, { pack, onBuild, sending, unsent, draftPath: 'a' }))
    );
  await render(false);
  const note = host.querySelector('textarea')!;
  const add = host.querySelector<HTMLButtonElement>('.context-author-note button')!;
  await act(async () => type(note, '只在这一场保留误会'));
  await act(async () => add.click());
  expect(note.value).toBe('只在这一场保留误会');
  expect(unsent.snapshot()).toEqual([
    expect.objectContaining({ path: 'a', role: 'writer', text: '只在这一场保留误会' }),
  ]);
  expect(unsent.snapshot()[0].noteId).toBeUndefined();
  expect(host.querySelector('[role=alert]')?.textContent).toBe('材料变化');
  await act(async () => add.click());
  expect(note.value).toBe('');
  expect(onBuild.mock.calls[1][0].items.at(-1)).toMatchObject({
    kind: 'author-note',
    content: '只在这一场保留误会',
  });
  const accepted = onBuild.mock.calls[1][0];
  expect(unsent.snapshot()[0].noteId).toBe(accepted.items.at(-1)!.id);
  unsent.onSubmission('a', 'writer', undefined, accepted)();
  expect(unsent.snapshot()).toHaveLength(0);
  await render(true);
  expect(note.disabled).toBe(true);
  expect(host.querySelector<HTMLInputElement>('.context-list input')!.disabled).toBe(true);
});

it('读本轮材料能分辨后文证据、发生时点、原句和伏笔状态，无需查看内部字段', async () => {
  const pack = materials();
  const fact = {
    category: 'foreshadowing',
    subject: '包裹',
    statement: '没有封口',
    scope: '后文参考，不能当作当前人物已知事实',
    thread: 'open',
    when: '大雪后',
    status: 'text-explicit',
    evidence: [{ filePath: 'manuscript/第二卷/第三章.md', quote: '他没封口。' }],
  };
  pack.items = [
    {
      ...pack.items[0],
      kind: 'workbench-state',
      title: '事实',
      source: '.novel/events/',
      content: JSON.stringify({ relevantFacts: [fact] }),
      included: true,
    },
  ];
  await act(async () => root.render(createElement(ContextPanel, { pack, onBuild: vi.fn() })));
  const details = host.querySelector<HTMLDivElement>('.context-list .context-material')!;
  await act(async () => {
    details.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click();
  });
  const text = host.querySelector('.context-list pre')?.textContent;
  for (const word of ['伏笔', '待回收', '大雪后', '后文参考', '第二卷 · 第三章', '他没封口。'])
    expect(text).toContain(word);
});

it('本轮只排除一条记录，恢复不动别的条目，模型提交和整组未选时禁止逐条改变', async () => {
  const book = materials(),
    onBuild = vi.fn(async () => {});
  const choices = [
    { id: 'n1', subject: '钟叔', statement: '只听见声音' },
    { id: 'n2', subject: '小双', statement: '认识来人' },
  ];
  const draw = async (omittedFactIds: string[], sending = false, included = true) => {
    const pack = {
      ...book,
      storyChoices: choices,
      omittedFactIds,
      items: [{ ...book.items[0], kind: 'workbench-state', title: '设定', included, content: '{}' }],
    };
    await act(async () => root.render(createElement(ContextPanel, { pack, onBuild, sending })));
  };
  const picks = () => host.querySelectorAll<HTMLInputElement>('.context-facts input');
  await draw([]);
  expect(picks()).toHaveLength(2);
  expect(host.querySelector('.context-facts')?.textContent).toContain('认识来人');
  await act(async () => picks()[1].click());
  expect(onBuild).toHaveBeenLastCalledWith(expect.objectContaining({ omittedFactIds: ['n2'] }));
  await draw(['n2']);
  expect(picks()[0].checked).toBe(true);
  expect(picks()[1].checked).toBe(false);
  await act(async () => picks()[1].click());
  expect(onBuild).toHaveBeenLastCalledWith(expect.objectContaining({ omittedFactIds: [] }));
  await draw(['n1'], true);
  expect(picks()[0].disabled).toBe(true);
  await draw(['n1'], false, false);
  expect(picks()[1].checked).toBe(false);
  expect(picks()[1].disabled).toBe(true);
  expect(host.textContent).toContain('整组未选');
});

it('材料页区分方法说明和真正的发送，显示不计入材料的完整要求，返回不触发刷新', async () => {
  const pack = materials();
  pack.plan = { intent: { adapterId: 'codex' }, methods: [{label:'接着写'}],
    criteria: [], signature: 'm', version: 'v', effort: 'high' };
  pack.task = '本章要求\n' + '带上的原话。'.repeat(1100);
  const onBuild = vi.fn(), onBack = vi.fn();
  await act(async () => root.render(<ContextPanel pack={pack} onBuild={onBuild} onBack={onBack} />));
  const button = (name:string) => [...host.querySelectorAll('button')].find(el => el.textContent === name)!;
  expect(button('接着写')).toBeUndefined();
  await act(async () => button('查看方法 · 接着写').click());
  await act(async () => button('本次任务与说明 · 另有 ' + pack.task.length.toLocaleString() + ' 字符').click());
  expect(host.querySelector('[aria-label="本次任务原文"]')?.textContent).toBe(pack.task);
  expect(onBack).not.toHaveBeenCalled();
  await act(async () => button('返回助手').click());
  expect(onBack).toHaveBeenCalledOnce();
  expect(onBuild).not.toHaveBeenCalled();
});
it('没有额外写法时仍能带上所选资料，只有通用对照排除这些材料', async () => {
  const pack = materials();
  pack.plan = {
    intent: { adapterId: 'codex' }, methods: [], criteria: [], signature: 'm', version: 'v', effort: 'high',
  };
  const render = async (mode: 'continue' | 'baseline') => {
    await act(async () => root.render(createElement(ContextPanel, { pack: { ...pack, mode }, onBuild: vi.fn() })));
    return host.querySelector('.context-methods')!.textContent;
  };
  const fresh = await render('continue');
  expect(fresh).not.toContain('通用写作对照');
  expect(fresh).toContain('本轮选中的材料');
  expect(fresh).not.toContain('不使用写作提示、作品资料和偏好');
  const contrast = await render('baseline');
  expect(contrast).toContain('通用写作对照');
  expect(contrast).toContain('不使用写作提示、作品资料和偏好');
});

it('材料页区分整章与选中部分，能核对完整首尾和中间原句', async () => {
  const pack = materials(),
    filePath = 'manuscript/第二卷/第一章.md';
  const quote = '开头。' + '长'.repeat(101) + '\r\n中段。' + '短'.repeat(99) + '末句。';
  pack.writePaths = [filePath];
  pack.passage = { filePath, hash: 'h', start: 15, end: 15 + quote.length, quote };
  pack.plan = {
    intent: { adapterId: 'codex' },
    methods: [],
    criteria: [],
    signature: '1',
    version: '1',
    effort: undefined,
  };
  const render = () =>
    act(async () => root.render(createElement(ContextPanel, { pack: { ...pack }, onBuild: vi.fn() })));
  await render();
  const scope = () => host.querySelector('.context-methods')!;
  expect(scope().textContent).toContain('只改选中部分 · 第二卷 · 第一章');
  expect(scope().textContent).toContain('开头。');
  expect(scope().textContent).toContain('末句。');
  expect(scope().textContent).not.toContain('中段。');
  expect(scope().textContent).not.toContain('只改 第二卷');
  expect(scope().querySelector('.passage-scope b')!.textContent).toContain('209 字 · 2 段');
  await act(async () => scope().querySelector<HTMLButtonElement>('.passage-scope button')!.click());
  expect(scope().textContent).toContain(quote);
  expect(scope().textContent?.split('开头。')).toHaveLength(2);
  expect(scope().querySelector('.passage-scope button')?.getAttribute('aria-expanded')).toBe('true');
  await act(async () => scope().querySelector<HTMLButtonElement>('.passage-scope button')!.click());
  expect(scope().textContent).not.toContain('中段。');
  const small = '甲𠮷。\r\n\r\n　乙。\n';
  pack.passage = { filePath, hash: 'h', start: 0, end: small.length, quote: small };
  await render();
  expect(scope().querySelector('.passage-scope b')!.textContent).toContain('5 字 · 2 段');
  expect(scope().querySelector('blockquote')!.textContent).toBe(small);
  delete pack.passage;
  await render();
  expect(scope().textContent).toContain('只改 第二卷 · 第一章');
  expect(scope().querySelector('.passage-scope')).toBeNull();
});

it('暂时没有匹配的排除组只显示说明，不能直接勾回空材料', async () => {
  const pack = materials();
  pack.items = [
    {
      id: 'empty',
      title: '与选段相关的事实',
      kind: 'workbench-state',
      source: '.novel/events/',
      included: false,
      manual: true,
      unmatched: true,
      characters: 0,
      content: '',
      reason: '再次匹配时仍会排除',
    },
  ];
  const { setContextItemIncluded } = await import('../src/lib/context-pack');
  expect(setContextItemIncluded(pack, 'empty', true)).toMatchObject({
    pack,
    error: expect.stringContaining('重新匹配'),
  });
  await act(async () => root.render(createElement(ContextPanel, { pack, onBuild: vi.fn() })));
  expect(host.querySelector('.context-list')?.textContent).toContain('再次匹配时仍会排除');
  expect(host.querySelector('.context-list input')).toBeNull();
});

it('提炼偏好时作者附言不凑取舍数。警示只出现一次，其他缺口仍可读', async () => {
  const { memoryShortfall } = await import('../src/shared/author-decisions');
  const pack = materials();
  pack.role = 'memory-curator';
  pack.items = pack.items.slice(0, 3).map((item, index) => ({
    ...item,
    kind: index === 0 ? 'author-note' : 'author-feedback',
    included: index !== 2,
  }));
  const gap = memoryShortfall(pack.items);
  pack.gaps = [gap, '其他缺口'];
  await act(async () => root.render(createElement(ContextPanel, { pack, onBuild: vi.fn() })));
  expect(gap).toContain('只选了 1 处');
  expect(host.textContent?.split(gap)).toHaveLength(2);
  expect(host.textContent).toContain('其他缺口');
});

it('同章两条取舍在选择前显示不同的决定和原句，不把本机引用标成完整发送内容', async () => {
  const pack = materials();
  pack.role = 'memory-curator';
  pack.items = ['拒绝建议：他在骗人', '接受建议：保留口音'].map((body, i) => {
    const quote = i ? '问路去。' : '我没去过。';
    const source = {
      id: 'local-id',
      anchor: { quote, filePath: 'manuscript/第一章.md' },
      latestAuthorFeedback: { id: 'local-key', body },
    };
    return {
      ...pack.items[i],
      kind: 'author-feedback',
      included: i === 0,
      source: 'feedback://c' + i + '/m' + i,
      title: '作者取舍 ' + (i + 1) + ' · 第一章.md',
      content: JSON.stringify({ recentAuthorFeedback: [source] }),
    };
  });
  await act(async () => root.render(createElement(ContextPanel, { pack, onBuild: vi.fn() })));
  const entries = host.querySelectorAll<HTMLDivElement>('.context-list > .context-material');
  expect(entries[0].querySelector('button[aria-expanded]')?.textContent).toMatch(/不采纳.*我没去过。/u);
  expect(entries[1].querySelector('button[aria-expanded]')?.textContent).toMatch(/采纳.*问路去。/u);
  const open = entries[0];
  await act(async () => {
    open.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click();
  });
  expect(open.textContent).toContain('拒绝建议：他在骗人');
  expect(open.textContent).not.toMatch(/local-key|local-id|recentAuthorFeedback|完整发送内容/);
});

it('旧版作品的取舍按实际原句标明来源，默认只展示可读原句，键盘可展开原始格式', async () => {
  const pack = materials();
  const item = {
    ...pack.items[0],
    kind: 'author-feedback',
    title: '作者对当前正文的反馈',
    source: '.novel/events/',
    included: true,
    content: JSON.stringify({
      recentAuthorFeedback: ['第一章', '第三章'].map((name) => ({
        anchor: { filePath: 'manuscript/' + name + '.md', quote: '原文片段' },
        latestAuthorFeedback: { body: '不补充解释' },
      })),
    }),
  };
  pack.items = [item];
  await act(async () => root.render(createElement(ContextPanel, { pack, onBuild: vi.fn() })));
  const entry = host.querySelector<HTMLDivElement>('.context-list > .context-material')!;
  expect(entry.querySelector('button[aria-expanded]')?.textContent).toContain('作者取舍 · 第一章 等 2 章');
  await act(async () => {
    entry.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click();
  });
  expect(entry.textContent).toContain('不补充解释');
  expect(entry.textContent).not.toContain('recentAuthorFeedback');
  const button = [...entry.querySelectorAll('button')].find((b) => b.textContent?.includes('查看原始格式'))!;
  expect(button.getAttribute('aria-expanded')).toBe('false');
  await act(async () => button.click());
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(document.getElementById(button.getAttribute('aria-controls')!)?.textContent).toBe(item.content);
  expect(entry.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('true');
});

it('查看文字不勾选材料，勾选不关闭内容；可单独核对将发送的上轮摘要', async () => {
  const book = materials();
  const pack = {
    ...book,
    items: [{ ...book.items[0], included: false }],
    plan: {
      version: 'v1',
      effort: 'low',
      signature: 'sample',
      criteria: [],
      intent: { adapterId: 'codex', chapterReplyId: 'last' },
      previous: { objective: '有几个人？', summary: '两个人在场。' },
      methods: [{ label: '结构诊断' }],
    },
  } as ContextPack;
  const onBuild = vi.fn(async () => {});
  await act(async () => root.render(createElement(ContextPanel, { pack, onBuild })));
  const summary = [...host.querySelectorAll('button')].find((item) =>
    item.textContent?.includes('上轮问题与答复摘要')
  )!;
  expect(summary?.getAttribute('aria-expanded')).toBe('false');
  await act(async () => summary.click());
  const detail = document.getElementById(summary.getAttribute('aria-controls')!)!;
  expect(detail.hidden).toBe(false);
  expect(detail.textContent).toContain('有几个人？');
  expect(detail.textContent).toContain('两个人在场。');
  const show = host.querySelector<HTMLButtonElement>('.context-material button[aria-expanded]')!;
  const toggle = host.querySelector<HTMLInputElement>('.context-material input')!;
  expect(toggle.closest('button')).toBeNull();
  await act(async () => show.click());
  expect(show.getAttribute('aria-expanded')).toBe('true');
  expect(toggle.checked).toBe(false);
  expect(onBuild).not.toHaveBeenCalled();
  await act(async () => toggle.click());
  expect(onBuild).toHaveBeenCalledTimes(1);
  expect(show.getAttribute('aria-expanded')).toBe('true');
});

it('单章咨询直接展示唯一原文，可以收起或再看，目标勾选始终保留', async () => {
  const source = materials();
  const pack: ContextPack = {
    ...source,
    role: 'editor',
    onlyChapter: true,
    items: [{ ...source.items[0], kind: 'current-buffer', included: true, content: '茶杯还搁在老地方。' }],
  };
  const onBuild = vi.fn(async () => {});
  await act(async () => root.render(createElement(ContextPanel, { pack, onBuild })));
  const item = host.querySelector<HTMLButtonElement>('.material-actions button')!;
  const area = document.getElementById(item.getAttribute('aria-controls')!)!;
  expect(area.hidden).toBe(false);
  expect(area.textContent).toContain('茶杯还搁在老地方');
  await act(async () => item.click());
  expect(area.hidden).toBe(true);
  await act(async () => item.click());
  expect(area.hidden).toBe(false);
  expect(host.querySelector('.material-actions input:checked:disabled')).toBeTruthy();
  expect(onBuild).not.toHaveBeenCalled();
});

it('批量改名后旧材料只作对照，提示重新准备；排除材料与未改过的当前缓冲稿不误报', async () => {
  const source = materials(),
    [a, b] = source.items;
  const pack: ContextPack = {
    ...source,
    items: [
      { ...a, content: '一稿', kind: 'current-buffer', included: true, hash: 'draft' },
      { ...b, kind: 'manuscript', included: false, hash: 'past' },
    ],
  };
  const files = [
    { path: a.source, hash: 'disk' },
    { path: b.source, hash: 'changed' },
  ] as never;
  const matches = watchPreview(pack, files)!;
  const draft = { path: a.source, state: 'dirty', content: '一稿' };
  expect(matches(draft)).toBeUndefined();
  expect(matches({ ...draft, content: '二稿' })).toBe(a.source);
  pack.items[1].included = true;
  const changedSource = watchPreview(pack, files)!(draft);
  expect(changedSource).toBe(b.source);
  const onBuild = vi.fn(async () => {});
  await act(async () => root.render(createElement(ContextPanel, { pack, changedSource, onBuild })));
  expect(host.textContent).toContain('下面是原预览');
  expect(host.textContent).toContain('第二卷 · 第1章');
  expect(onBuild).not.toHaveBeenCalled();
});

it('预览的明确文件即使哈希没变也要核对同名替换，作者恢复原件后不再误报', () => {
  const source = materials();
  const path = source.items[0].source;
  const files = [{ path, hash: 'same' }] as never;
  const pack = {
    ...source,
    sourceKeys: { [path]: 'original' },
    items: [{ ...source.items[0], content: '原句', hash: 'same', included: true, kind: 'current-buffer' }],
  };
  const draft = { path, content: '原句', state: 'saved', diskHash: 'same' };
  expect(watchPreview(pack, files, { [path]: 'other' })!(draft)).toBe(path);
  expect(watchPreview(pack, files, { [path]: 'original' })!(draft)).toBeUndefined();
});
