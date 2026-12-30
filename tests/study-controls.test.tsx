// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BatchPreview } from '../src/components/study/BatchPreview';
import { AttemptView, BriefEditor } from '../src/components/study/StudyPages';
import { CheckQuestion } from '../src/components/TrialReadingNote';
import { Workshop } from '../src/components/study/Workshop';
import { ModelReadings, SingleReadings } from '../src/components/study/ModelReadings';
import {
  parseBriefs,
  type StudyApi,
  type StudyAttempt,
  type StudyNotebook,
  type StudyStatus,
} from '../src/shared/writing-study';
import { batchTitles } from '../src/shared/study-batches';
import { lenses, swappedReading, type Answer, type Judgment } from '../src/shared/study-reading';

let holder: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  holder = document.createElement('div');
  document.body.append(holder);
  root = createRoot(holder);
});
afterEach(async () => {
  await act(async () => root.unmount());
  holder.remove();
  vi.unstubAllGlobals();
});
function single(): StudyNotebook {
  return {
    id: 'local',
    title: '隔离检查',
    created: 'time',
    items: [{ brief: parseBriefs('【试写】01 临时\n【要求】核验')[0], hash: 'sha', attempts: [] }],
  };
}
function click(label: string) {
  const button = [...holder.querySelectorAll('button')].find((el) => el.textContent?.includes(label));
  expect(button).toBeDefined();
  return act(async () => button!.click());
}
it.each(['wholeSelf','laterPreference'] as const)('写手沿用整章时只有一份标作存稿，能定位独立读者留给作者的意见 %s', async method => {
  const task = { id:'draft', role:'writer' as const, startedAt:'x', state:'completed' as const };
  const attempt: StudyAttempt = {
    id:'whole', method, model:'mock', effort:'high', state:'completed',
    briefHash:'source', started:'x', stage:'定稿试读', finalHash:'stamp',
    steps:[
      { stage:'初稿', task, text:'同一页。', hash:'stamp' },
      { stage:'自行定稿', task:{...task,id:'final'}, text:'同一页。', hash:'stamp' },
      { stage:'定稿试读', task:{...task,id:'look',role:'observer'}, reviewedHash:'stamp',
        explanation:'定稿试读，仅记录意见', issues:{total:1,accepted:0} },
    ],
  };
  await act(async()=>root.render(<AttemptView attempt={attempt} brief={single().items[0].brief}/>));
  expect(holder.querySelector('[aria-pressed=true]')?.textContent).toBe('自行定稿 · 存稿');
  expect(holder.textContent).toContain('初稿 · 与定稿相同');
  expect(holder.textContent).toContain('现稿有 1 处意见未送改');
  await click('查看定稿试读的依据');
  expect(holder.textContent).toContain('仅记录意见');
});
it('单章来信单列正文版本，展开前不展示判断，失败不计入核对份数', async()=>{
  const row=single().items[0];
  const task={id:'read-one',role:'editor' as const,startedAt:'x',state:'completed' as const};
  row.letters=[
    {model:'mock',effort:'high',source:'B',hash:'12'.repeat(32),task,
      impression:{readOn:'enough',follow:'sample',fatigue:'some',letter:'读感甲',quote:'来时那条路'}},
    {model:'mock',effort:'high',source:'E',hash:'32'.repeat(32),task:{...task,id:'second',state:'failed'},problem:'这次未核实'},
  ];
  await act(async()=>root.render(<SingleReadings item={row}/>));
  expect(holder.textContent).not.toContain('读感甲');
  await click('单章来信 · 已核对 1 份');
  expect(holder.textContent).toContain('读感甲');
  expect(holder.textContent).toContain('121212121212');
  expect(holder.textContent).toContain('这次未核实');
  expect(holder.textContent).toContain('到这里已满足 · 再试几章 · 有些疲劳');
});
it.each([true,false])('重开定位到最近一次试写，不自动重发或展开正文，仅在条件统一时填模型 %s',async uniform=>{
  const book=single();
  book.items=parseBriefs('【连载】分线'+Array.from({length:4},(_,i)=>
    '\n【试写】t'+(i+1)+' 本章\n【要求】下一章').join('')).map((brief,i)=>({
      brief,hash:brief.number,attempts:i>=3?[]:[{
        id:brief.number,method:'B',model:!uniform&&i===0?'first':'book-writer',effort:'high',
        state:i===1?'interrupted':'completed',briefHash:brief.number,stage:'初稿',
        started:new Date([1000,3000,2000][i]).toISOString(),
        steps:[{stage:'初稿',task:{id:'k',role:'writer',state:'completed',startedAt:'x'},text:'这一句在未展开前看不见。'}],
      }],
    }));
  const data:StudyStatus={books:[book],book,available:['D','B']};
  const api:StudyApi={state:async()=>data,start:vi.fn(),register:vi.fn(),stop:vi.fn(),
    judge:vi.fn(),combine:vi.fn(),attach:vi.fn()};
  await act(async()=>root.render(<Workshop api={api} workspace={null}/>));
  expect(holder.querySelector('[aria-current=true]')?.textContent).toContain('t2');
  expect(holder.textContent).toContain('通用深写已完成 2 篇');
  expect(holder.querySelector<HTMLInputElement>('input[aria-label="试写模型"]')?.value).toBe(uniform?'book-writer':'gpt-6-astra');
  expect(holder.querySelector('[aria-label="推理力度"]')?.textContent).toContain(uniform?'深入':'适中');
  expect(holder.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(false);
  expect(holder.querySelector<HTMLButtonElement>('.study-main')?.disabled).toBe(true);
  expect(holder.textContent).not.toContain('这一句在未展开前看不见');
  expect(api.start).not.toHaveBeenCalled();
  expect(api.combine).not.toHaveBeenCalled();
});
it('同条件首稿未交时，单篇和整批均在发送前说明缺的稿件', async () => {
  const book = single();
  const s: StudyStatus = { books: [book], book, available: ['E'] };
  const start = vi.fn(async () => s);
  const api: StudyApi = { state: async () => s, start, register: vi.fn(), stop: vi.fn(),
    judge: vi.fn(), combine: vi.fn(), attach: vi.fn() };
  await act(async () => root.render(<Workshop api={api} workspace={null} />));
  await act(async () => holder.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  const blocked = [...holder.querySelectorAll('button')].filter(b => b.textContent?.includes('初稿') && b.disabled);
  expect(blocked.map(b => b.textContent)).toEqual(expect.arrayContaining([
    '请先用相同条件完成本篇助手初稿 · 01', '整批还缺 01 的同条件初稿',
  ]));
  expect(start).not.toHaveBeenCalled();
});
it('分段续写与审改单列，按独立续章范围显示上限且不捎带别题',async()=>{
  const book=single();
  book.items=parseBriefs('【试写】X 续章\n【要求】再写一章\n【前文】开头几句。\n【试写】Y 新章\n【要求】写开头')
    .map(brief=>({brief,hash:brief.number,attempts:[]}));
  const s:StudyStatus={books:[book],book,available:['D','splitEdit']};
  const start=vi.fn(async()=>s);
  const api:StudyApi={state:async()=>s,start,register:vi.fn(),stop:vi.fn(),judge:vi.fn(),combine:vi.fn(),attach:vi.fn()};
  await act(async()=>root.render(<Workshop api={api} workspace={null}/>));
  await click('写作助手初稿');
  await click('分段续写与审改');
  expect(holder.textContent).toContain('每篇最多 5 次请求');
  expect(holder.textContent).toContain('只续写符合条件的 1 篇');
  expect(holder.querySelector('[aria-label="分两次交一份初稿"]')).toBeNull();
  await act(async()=>holder.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click('只续写符合条件的 1 篇');
  expect(start).toHaveBeenCalledWith(expect.objectContaining({method:'splitEdit',numbers:['X'],observer:true}));
});
it('连载作者指定本批收笔处后，只发到该章，先显示包含查书和复核的上限', async () => {
  const book = single();
  book.items = parseBriefs('【连载】分线' +
    Array.from({ length: 32 }, (_, i) => '\n【试写】t' + (i+1) + ' 本章\n【要求】接着写').join('')
  ).map(brief => ({ brief, hash: brief.number, attempts: [] }));
  const s: StudyStatus = { books: [book], book, available: ['E'] };
  const start = vi.fn(async () => s);
  const api: StudyApi = { state: async () => s, start, register: vi.fn(), stop: vi.fn(),
    judge: vi.fn(), combine: vi.fn(), attach: vi.fn() };
  await act(async () => root.render(<Workshop api={api} workspace={null} />));
  expect(holder.textContent).toContain('t1 至 t24 · 最多 119 次请求');
  expect(holder.textContent).toContain('默认最多 24 章，可选到 30 章');
  await click('写到第 24 章');
  await click('写到第 30 章');
  expect(holder.textContent).toContain('t1 至 t30 · 最多 149 次请求');
  expect(holder.textContent).not.toContain('写到第 31 章');
  expect(start).not.toHaveBeenCalled();
  await click('写到第 30 章');
  await click('写到第 3 章');
  expect(holder.textContent).toContain('t1 至 t3 · 最多 14 次请求');
  await click('从第 1 章起连写 3 章');
  expect(start).not.toHaveBeenCalled();
  await act(async () => holder.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click('从第 1 章起连写 3 章');
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ numbers: ['t1', 't2', 't3'], observer: true, method: 'E' }));
  const split = holder.querySelector<HTMLInputElement>('input[aria-label="分两次交一份初稿"]')!;
  expect(split.checked).toBe(false);
  await act(async()=>split.click());
  expect(holder.textContent).toContain('t1 至 t3 · 最多 17 次请求');
  await click('从第 1 章起连写 3 章');
  expect(start).toHaveBeenLastCalledWith(expect.objectContaining({splitDelivery:true,numbers:['t1','t2','t3']}));
});
it.each(['B','E'] as const)('分线 %s 打开未收到前段的失败章默认沿用原方式，只在明确改变时切换', async method => {
  const book = single();
  const [first, second] = parseBriefs('【连载】分线\n【试写】t1 旧章\n【要求】续写\n【试写】t2 往后\n【要求】续写');
  const failure: StudyAttempt = {
    id:'missing', method, briefHash:'x', model:'mock', effort:'high', splitDelivery:true,
    started:'2026-01-01T08:00:00Z', state:'failed', stage:'初稿前段',
    steps:[{stage:'初稿前段',task:{id:'a',role:'writer',state:'failed',startedAt:'time'}}],
  };
  book.items = [{brief:first, hash:'x', attempts:[failure]}, {brief:second, hash:'y', attempts:[]}];
  const s: StudyStatus = {books:[book], book, available:[method]};
  const start = vi.fn(async (_order:Parameters<StudyApi['start']>[0]) => s);
  const api: StudyApi = {state:async()=>s, start, register:vi.fn(), stop:vi.fn(), judge:vi.fn(), combine:vi.fn(), attach:vi.fn()};
  await act(async()=>root.render(<Workshop api={api} workspace={null}/>));
  const check = () => holder.querySelector<HTMLInputElement>('[aria-label="分两次交一份初稿"]')!;
  expect(check().checked).toBe(true);
  expect(start).not.toHaveBeenCalled();
  await act(async()=>holder.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click('分段重试本篇');
  expect(start).toHaveBeenLastCalledWith(expect.objectContaining({numbers:['t1'], method, model:'mock', effort:'high', retry:true, splitDelivery:true}));
  await act(async()=>check().click());
  expect(check().checked).toBe(false);
  await click('改为一次交稿并重试');
  expect(start.mock.calls[1][0]).not.toHaveProperty('splitDelivery');
  await click('往后');
  expect(check().checked).toBe(false);
  await click('旧章');
  expect(check().checked).toBe(false);
  failure.id = 'received';
  failure.steps[0].task.state = 'completed';
  await click('往后');
  await click('旧章');
  expect(check().checked).toBe(true);
  expect(check().disabled).toBe(true);
  expect(holder.textContent).toContain('沿用存稿继续本篇 · t1');
});
it.each(['完成', '未选择', '取消勾选', '换批', '警告', '暂停', '停止', '读取失败'])(
  '退出试写版只认勾选的这一批全部存妥 · %s', async mode => {
    vi.useFakeTimers();
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    try {
      const book = single();
      const state: StudyStatus = { books: [book], book, available: ['D'] };
      const status = vi.fn(async () => state);
      const api: StudyApi = {
        state: status, stop: vi.fn(), start: vi.fn(), register: vi.fn(),
        attach: vi.fn(), judge: vi.fn(), combine: vi.fn(),
      };
      status.mockResolvedValueOnce({ ...state, work: { id:book.id, batchId:'one', remaining:0, stopping:false } });
      await act(async () => root.render(<Workshop api={api} workspace={null} />));
      const check = holder.querySelector<HTMLInputElement>('[role=status] input[type=checkbox]')!;
      expect(check.checked).toBe(false);
      if (mode !== '未选择') await act(async () => check.click());
      if (mode === '取消勾选') await act(async () => check.click());
      expect(close).not.toHaveBeenCalled();
      state.finishedBatch = mode === '换批' ? 'two' : 'one';
      if (mode === '警告') state.warning = '未能保存';
      if (mode === '读取失败') status.mockRejectedValueOnce(Error('未能读取'));
      if (mode === '暂停' || mode === '停止') await click(mode === '暂停' ? '本项后暂停' : '立即停止');
      await act(async () => vi.advanceTimersByTimeAsync(2300));
      if (mode === '读取失败') await click('重读记录');
      expect(close).toHaveBeenCalledTimes(Number(mode === '完成'));
      expect(api.start).not.toHaveBeenCalled();
      expect(api.stop).toHaveBeenCalledTimes(Number(mode === '暂停' || mode === '停止'));
    } finally {
      close.mockRestore();
      vi.useRealTimers();
    }
  }
);
it('试写委托在本机解码并预览，拒绝损坏和超限输入，不能覆盖已填内容或自动封存', async () => {
  const register = vi.fn();
  await act(async () => root.render(<BriefEditor creating={false} onRegister={register} />));
  const input = holder.querySelector<HTMLInputElement>('input[type=file]')!;
  const load = async (data: Uint8Array, size = data.length) => {
    Object.defineProperty(input, 'files', { configurable: true, value: [{ size, arrayBuffer: async () => data.buffer }] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  await load(new Uint8Array([255]));
  expect(holder.textContent).toContain('请选入 UTF-8');
  await load(new Uint8Array(), 2_400_001);
  expect(holder.textContent).toContain('文件过大');
  await load(new TextEncoder().encode('缺少题头'));
  expect(holder.querySelector('textarea')?.value).toBe('');
  const text = '【试写】01 临时\n【要求】检查格式\n【前文】这是测试用的前文。';
  await load(new TextEncoder().encode(text));
  expect(holder.textContent).toContain('前文 1 章');
  expect(holder.querySelector('textarea')?.value).toBe(text);
  expect(holder.querySelector('input[type=file]')).toBeNull();
  expect(register).not.toHaveBeenCalled();
});
it('原生对话证据由可聚焦按钮展开，核对计数变化不丢焦点，原文按轮次单独打开', async () => {
  const book = single();
  const status: StudyStatus = { books: [book], book, available: ['D'] };
  const turn = { model: 'fixture', effort: 'medium' as const };
  const api: StudyApi = {
    state: async () => status, register: vi.fn(), start: vi.fn(), judge: vi.fn(), combine: vi.fn(), stop: vi.fn(),
    attach: vi.fn(async () => {
      const item = book.items[0];
      return { ...status, book: { ...book, items: [{ ...item, native: {
        number: item.brief.number, thread: 'thread', briefHash: item.hash, turns: [
          { ...turn, id: 'a', hash: 'one', text: '首轮文字' },
          { ...turn, id: 'b', hash: 'two', text: '次轮文字' },
        ],
      } }] } } satisfies StudyStatus;
    }),
  };
  await act(async () => root.render(<Workshop api={api} workspace={null} />));
  const button = [...holder.querySelectorAll<HTMLButtonElement>('aside button')].find(
    (el) => el.textContent === '原生对话证据 · 已核对 0 篇'
  );
  expect(button?.tabIndex).toBe(0);
  expect(button!.getAttribute('aria-expanded')).toBe('false');
  button!.focus();
  await click('原生对话证据');
  const panel = document.getElementById(button!.getAttribute('aria-controls')!)!;
  expect(panel.hidden).toBe(false);
  const input = panel.querySelector<HTMLInputElement>('input[type=file]')!;
  expect(input.accept).toBe('.json');
  Object.defineProperty(input, 'files', { value: [{ size: 2, text: async () => '[]' }] });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(api.attach).toHaveBeenCalledWith('local', '[]');
  expect(document.activeElement).toBe(button);
  expect(button!.textContent).toContain('已核对 1 篇');
  expect(button!.getAttribute('aria-expanded')).toBe('true');
  await click('原生对话证据');
  expect(panel.hidden).toBe(true);
  expect(holder.querySelector('article')).toBeNull();
  await click('已核对两轮答复');
  await click('首次交稿');
  expect(holder.querySelector('article')?.textContent).toBe('首轮文字');
  expect(holder.textContent).not.toContain('次轮文字');
  await click('已核对两轮答复');
  expect(holder.querySelector('article')).toBeNull();
  expect(api.start).not.toHaveBeenCalled();
  expect(api.judge).not.toHaveBeenCalled();
});

it('模型阅读记录只在主动展开后挂载判断，刷新时保留展开状态，换题收起', async () => {
  const item = single().items[0];
  item.judgments = [{
    id: 'a', pairing: 'main', model: 'fixture', effort: 'medium', started: 'time',
    state: 'running', sourceHashes: ['a','b'], firstSide: 'left', readings: [],
  }];
  const view = () => act(async () => root.render(<ModelReadings item={{...item}} />));
  await view();
  expect(holder.textContent).not.toContain('进行中');
  await click('模型阅读记录');
  await click('进行中');
  item.judgments[0] = { ...item.judgments[0], state: 'failed', problem: '核验没有通过' };
  await view();
  expect(holder.textContent).toContain('核验没有通过');
  item.hash = 'another';
  await view();
  expect(holder.textContent).not.toContain('核验没有通过');
  expect(holder.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
});

it.each([
  ['right', 'right', '换序后有分歧'],
  ['left', 'left', '换序后有分歧'],
  ['mixed', 'tie', '换序后有分歧'],
  ['left', 'mixed', '换序后有分歧'],
  ['mixed', 'mixed', '各有所长'],
  ['left', 'right', '后者胜'],
  ['right', 'left', '前者胜'],
  ['tie', 'tie', '相当'],
  ['neither', 'neither', '均不可接受'],
] as const)('换序摘要按同一稿件核对，两次原选项 %s 和 %s', async (first, second, expected) => {
  const item = single().items[0];
  const reading = (side: 'left' | 'right', choice: Answer['choice']): Judgment['readings'][number] => ({
    side,
    task: { id: side, state: 'completed', role: 'observer', startedAt: 'time' },
    vote: {
      choice, reason: '阅读理由', leftQuote: '甲', rightQuote: '乙',
      dimensions: Object.fromEntries(Object.keys(lenses).map((k) => [k, 'unknown'])) as Answer['dimensions'],
    },
  });
  item.judgments = [{
    id: 'pair', pairing: 'main', model: 'fixture', effort: 'high', started: 'time',
    state: 'completed', sourceHashes: ['a', 'b'], firstSide: 'left',
    readings: [reading('left', first), reading('right', second)],
  }];
  const record = item.judgments[0];
  const [a, b] = record.readings;
  expect(swappedReading(record)?.samples[0].page).toBeUndefined();
  for (const changed of [
    { readings: [a] },
    { readings: [a, { ...b, vote: undefined }] },
    { readings: [a, { ...b, task: a.task }] },
    { readings: [a, { ...b, side: a.side }] },
    { readings: [a, { ...b, task: { ...b.task, state: 'failed' as const } }] },
    { readings: [b, a] },
    { identical: true as const },
    { pairing: 'initial' as const },
    { pairing: 'craft' as const, readings: [{ ...a, task: { ...a.task, promptVersion: 'paired-reader-4' } }, b] },
  ]) expect(swappedReading({ ...record, ...changed })).toBeUndefined();
  await act(async () => root.render(<ModelReadings item={item} />));
  await click('模型阅读记录');
  expect(holder.textContent).toContain('通用深写 / 写作与审改 · ' + expected);
  expect(holder.textContent).not.toContain('阅读理由');
  expect(holder.textContent).not.toContain('左稿为');
  await click('查看通用深写 / 写作与审改');
  if (first === second && (first === 'left' || first === 'right')) {
    expect(holder.textContent).toContain('两次都选' + (first === 'left' ? '左' : '右') + '边，选中的稿件不同');
  } else {
    expect(holder.textContent).not.toContain('选中的稿件不同');
  }
  expect(holder.textContent).toContain('左稿为写作与审改　·　右稿为通用深写');
  expect(holder.textContent).toContain('左稿为通用深写　·　右稿为写作与审改');
  expect(holder.textContent).toContain('阅读理由');
  const toggle = holder.querySelector('button')!;
  expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.getAttribute('aria-label'))
    .toContain('模型阅读记录');
  await click('收起模型阅读记录');
  expect(holder.textContent).not.toContain('阅读理由');
  await click('查看模型阅读记录');
  expect(holder.textContent).not.toContain('左稿为');
});

it('只在揭晓后按存稿而非位置展示两读追更、直接采用和同侧选择，保留原有总数', async () => {
  const book = single();
  const yes = { follow: 'follow', edit: 'keep', fatigue: 'fresh' } as const;
  const no = { follow: 'sample', edit: 'touch', fatigue: 'some' } as const;
  const item = book.items[0];
  for (const method of ['B', 'E'] as const) {
    const task = { id: method, state: 'completed', role: 'writer', startedAt: 'time' } as const;
    item.attempts.push({
      id: method, method, started: 'time', briefHash: item.hash, model: 'm', effort: 'high',
      state: 'completed', finalHash: method, stage: '交稿', steps: [
        { stage: '初稿', text: method, hash: method, task, copy: method },
        { stage: '复核', reviewedHash: method, task: { ...task, id: method + '-review', role: 'observer' } },
      ],
    });
  }
  const pair = (id: string, first: Answer['choice'], second: Answer['choice']): Judgment => ({
    id, state: 'completed', model: 'm', effort: 'high', pairing: 'main', started: 'time',
    firstSide: 'right', sourceHashes: ['B', 'E'],
    readings: (['right', 'left'] as const).map((side, i) => ({
      side, task: { id: id + i, role: 'observer', state: 'completed', startedAt: 'time' },
      vote: {
        choice: i ? second : first, leftQuote: '甲', rightQuote: '乙', dimensions: {} as Answer['dimensions'],
        reason: '未展开', readOn: { left: 'next', right: i ? 'next' : 'stop' },
        assessment: i ? { left: yes, right: no } : { left: no, right: yes },
      },
    })),
  });
  const add = (...judgments: Judgment[]) => book.items.push({
    ...item, brief: { ...item.brief, number: judgments[0].id }, judgments,
  });
  item.judgments = [pair('a', 'right', 'right'), pair('again', 'left', 'left')];
  const old = pair('old', 'right', 'left');
  for (const r of old.readings) { delete r.vote!.assessment; delete r.vote!.readOn; }
  add(old);
  add(pair('neutral', 'tie', 'mixed'));
  add({ ...pair('changed', 'left', 'left'), sourceHashes: ['B', 'other'] });
  add({ ...pair('bad', 'left', 'left'), state: 'interrupted' }, pair('retry', 'left', 'left'));
  const api: StudyApi = { state: async () => ({ books: [book], book, available: ['B'] }),
    start: vi.fn(), register: vi.fn(), stop: vi.fn(), judge: vi.fn(), combine: vi.fn(), attach: vi.fn() };
  await act(async () => root.render(<Workshop api={api} workspace={null} />));
  expect(holder.textContent).not.toContain('左右换过以后');
  await click('揭晓全组模型判断');
  expect(holder.textContent).toContain('按全组 5 篇列出');
  expect(holder.textContent).toContain('原稿待核 1');
  expect(holder.textContent).toContain('左右换过以后 · 3 对');
  expect(holder.textContent).toContain('仍选同一稿 1 · 都选左边 0 · 都选右边 1 · 其他 1');
  expect(holder.textContent).toContain('通用深写　想再读一页 2/2 · 愿长期追更 0/2 · 可直接用 0/2');
  expect(holder.textContent).toContain('写作与审改　想再读一页 0/2 · 愿长期追更 2/2 · 可直接用 2/2');
  expect(holder.textContent).not.toContain('未展开');
  await click('收起并返回试写');
  expect(holder.textContent).not.toContain('左右换过以后');
  expect(api.judge).not.toHaveBeenCalled();
  expect(api.start).not.toHaveBeenCalled();
});

it('本组首次对读需主动揭晓，失败不被补读替代，未安排和缺稿都保留，不发请求', async () => {
  const book=single();
  const one=book.items[0];
  const first:Judgment={
    id:'first',model:'a',effort:'high',pairing:'main',sourceHashes:['x','y'],firstSide:'left',
    started:'time',state:'failed',problem:'无法确认返回的票',readings:[{
      side:'left',task:{id:'t',state:'failed',role:'observer',startedAt:'time'},response:'未完成的答复',
    }],
  };
  const retry:Judgment={...first,id:'retry',problem:undefined,state:'completed',identical:true,readings:[]};
  one.judgments=[first,retry,{...retry,id:'initial',pairing:'initial'}];
  book.items.push({...one,brief:{...one.brief,number:'02'},hash:'b',judgments:[]});
  const api:StudyApi={state:async()=>({books:[book],book,available:['B']}),start:vi.fn(),register:vi.fn(),
    stop:vi.fn(),judge:vi.fn(),combine:vi.fn(),attach:vi.fn()};
  await act(async()=>root.render(<Workshop api={api} workspace={null}/>));
  expect(holder.textContent).not.toContain('同文相当');
  await click('揭晓全组模型判断');
  expect(holder.textContent).toContain('无效票 1 · 无记录 1');
  expect(holder.textContent).toContain('补读 1 · 同文相当');
  expect(holder.textContent).toContain('原稿待核 1');
  expect(holder.textContent).not.toContain('未完成的答复');
  const detail=holder.querySelector('details')!;
  await act(async()=>{
    detail.open=true;
    detail.dispatchEvent(new Event('toggle'));
  });
  expect(holder.textContent).toContain('未完成的答复');
  await click('通用深写初稿 / 写作助手初稿');
  expect(holder.textContent).not.toContain('未完成的答复');
  expect(holder.textContent).toContain('尚未核对上当前两份稿件');
  await click('收起并返回试写');
  expect(holder.textContent).not.toContain('同文相当');
  expect(api.judge).not.toHaveBeenCalled();
  expect(api.start).not.toHaveBeenCalled();
});

it('预览把同条件的两次失败列为一份缺稿，继续时不自动重试', async()=>{
  const book=single(), item=book.items[0], run=vi.fn();
  item.brief=parseBriefs('【试写】01 新稿\n【要求】试写\n【前文】我停了。\n【本书偏好】慢些。\n【原句记录】1｜声音与文风｜小工\n我停了。\n停一停。')[0];
  for(const id of ['one','two'])item.attempts.push({
    id,stage:'初稿',briefHash:item.hash,model:'test',effort:'medium',method:'noNotes',state:'failed',
    started:'time',ended:'later',steps:[{stage:'初稿',task:{id,role:'writer',startedAt:'time',state:'failed',
      calls:[{phase:'写作交付',startedAt:'time',endedAt:'later',promptCharacters:60,metered:false}]}}],
  });
  await act(async()=>root.render(<BatchPreview book={book} model="test" effort="medium" disabled={false} run={run}/>));
  await click(batchTitles.core);
  await click(batchTitles.fourContexts);
  expect(holder.textContent).toContain('缺稿 1 份');
  expect(holder.textContent).toContain('同时不用偏好和原句记录 · 失败 2 次');
  expect(holder.textContent).toContain('3 项 · 最多 3 次请求');
  expect(run).not.toHaveBeenCalled();
  await click('按预览执行本批');
  expect(run.mock.calls[0][0].manifest).toContain('sha/missing/noNotes/2');
});

it('换组只改窗口里的预览，点击执行后清单与预算一致', async () => {
  const run = vi.fn();
  await act(async () =>
    root.render(<BatchPreview book={single()} model="test" effort="medium" disabled={false} run={run} />)
  );
  await click(batchTitles.core);
  expect(holder.querySelectorAll('[role=option]')).toHaveLength(Object.keys(batchTitles).length);
  await click(batchTitles.developer);
  expect(holder.querySelector('[role=listbox]')).toBeNull();
  expect(document.activeElement?.textContent).toBe(batchTitles.developer);
  expect(holder.textContent).toContain('1 篇 · 6 项 · 最多 11 次请求');
  expect(holder.textContent).toContain('试验 · 原交付格式 × 1');
  expect(run).not.toHaveBeenCalled();
  await click('按预览执行本批');
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0][0]).toMatchObject({
    name: 'developer',
    maximum: 11,
    manifest: ['B', 'D', 'E', 'noSkills', 'legacyOutput', 'routes'].map((k) => 'sha/write/' + k),
  });
});
it('等正文时可看已经发出的两次请求，旧批中断后不再说等待中',async()=>{
  const brief=single().items[0].brief;
  const startedAt=new Date().toISOString();
  const a:StudyAttempt={
    id:'writer',model:'test',effort:'high',started:startedAt,method:'D',briefHash:'sha',
    state:'running',stage:'已查前文，正在写作',steps:[{
      stage:'初稿',task:{id:'w',role:'writer',state:'running',startedAt,
        calls:[{promptCharacters:90,phase:'查找前文',metered:true,startedAt,endedAt:startedAt,
          usage:{inputTokens:123,cachedTokens:2,outputTokens:8}},
          {promptCharacters:300,phase:'写作交付',metered:false,startedAt:new Date(Date.now()+1000).toISOString()}]},
    }],
  };
  await act(async()=>root.render(<AttemptView brief={brief} attempt={a}/>));
  expect(holder.textContent).toContain('本轮材料与用量 · 2 次请求');
  expect(holder.textContent).toContain('写作交付 · 300 字符 · 等待中');
  expect(holder.textContent).toContain('查找前文 · 90 字符 · 0.0 秒 · 输入 123，其中缓存 2，输出 8');
  expect(holder.textContent).not.toContain('已回传合计');
  expect(holder.textContent).toContain('只计已有计量回执');
  await act(async()=>root.render(<AttemptView brief={brief} attempt={{...a,state:'interrupted'}}/>));
  expect(holder.textContent).toContain('未收到终态');
  expect(holder.textContent).toContain('最后记录 · 已查前文');
  expect(holder.textContent).toContain('无结束记录');
  expect(holder.textContent).not.toMatch(/等待中|进行中|已交付/);
});

it('浏览旧失败稿时上方可切到刚中断的一篇，按钮点名且切篇不重试', async () => {
  const book = single();
  book.items = parseBriefs('【试写】03 夏天\n【要求】甲\n【试写】06 夏天\n【要求】乙')
    .map((brief, i) => ({ brief, hash: brief.number, attempts: [{
      id: brief.number, method: 'D', briefHash: brief.number, model: 'test', effort: 'high',
      state: 'failed', stage: '初稿', steps: [], started: `2026-01-0${i + 1}T11:00:00Z`,
    }] }));
  const state: StudyStatus = { books: [book], book, available: ['D','A'],
    warning: '06 · 写作助手初稿 · 已停止', stoppedWriting: {number:'06', method:'D'} };
  const start = vi.fn(async () => state);
  const api = { state: async () => state, start } as unknown as StudyApi;
  await act(async () => root.render(<Workshop api={api} workspace={null} />));
  const singleAction = () => holder.querySelector('.study-settings .study-main')?.textContent;
  await click('03　夏天');
  expect(singleAction()).toBe('按原条件重试本篇 · 03');
  await act(async () => holder.querySelector<HTMLInputElement>('.study-settings input[type=checkbox]')!.click());
  await click('查看中断的 06');
  expect(singleAction()).toBe('按原条件重试本篇 · 06');
  expect(holder.querySelector('[role=alert]')?.textContent).not.toContain('查看中断的');
  expect(start).not.toHaveBeenCalled();
  await click('按原条件重试本篇 · 06');
  expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ numbers: ['06'], method: 'D', retry: true }));
});

it('交错写作时标出另一组正在写的篇号，计时不跟随查阅的旧稿', async () => {
  const book = single();
  const start = new Date(Date.now() - 125000).toISOString();
  book.items[0].attempts.push({
    id: 'b', method: 'B', briefHash: 'sha', model: 'test', effort: 'high', state: 'running',
    started: start, stage: '通读', steps: [
      { stage: '通读', task: { id: 'live', role: 'observer', startedAt: start, state: 'running' } },
    ],
  }, {
    id: 'd', method: 'D', briefHash: 'sha', model: 'test', effort: 'high', state: 'completed',
    started: new Date().toISOString(), stage: '完成', steps: [],
  });
  const s: StudyStatus = {
    books: [{ id: book.id, title: book.title, created: book.created }], book, available: ['D','B'],
    work: { id: book.id, remaining: 3, stopping: false, method: 'B' },
  };
  const api = { state: async () => s } as unknown as StudyApi;
  await act(async () => root.render(<Workshop api={api} workspace={null} />));
  expect(holder.querySelector('nav[aria-label="试写篇目"] small')?.textContent).toBe('另一组进行中');
  expect(holder.textContent).toContain('01　临时 · 通用深写 · 通读 · 另有 3 项');
  expect(holder.textContent).toContain('本步已用 2 分');
});

it('查看冻结稿时发起其他批次，也能暂停并隐藏初稿，全文可逐段浏览', async () => {
  const book = single();
  const text = '段落甲。\n\n　段落乙。\n';
  book.items[0].attempts.push({
    id: 'old',
    method: 'C',
    briefHash: 'sha',
    state: 'completed',
    model: 'test',
    effort: 'medium',
    started: new Date().toISOString(),
    stage: '完成',
    steps: [
      { stage: '初稿', task: { id: 'a', role: 'writer', state: 'completed', startedAt: 'time' }, text },
    ],
  });
  const s: StudyStatus = {
    books: [{ id: book.id, title: book.title, created: book.created }],
    book,
    available: ['D', 'B', 'E'],
  };
  const api: StudyApi = {
    state: async () => s,
    register: vi.fn(),
    attach: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(async () => {}),
    judge: vi.fn(),
    combine: async () => ({ ...s, work: { id: book.id, remaining: 2, stopping: false, method: 'B' } }),
  };
  await act(async () => root.render(<Workshop api={api} workspace={null} />));
  await click('写作助手初稿');
  await click('原版初稿 · 只读');
  expect(holder.querySelector('article')).toBeNull();
  expect(holder.querySelector('.study-attempt .study-receipt')!.textContent).toContain('8 字 · 6 汉字');
  await click('阅读全文与意见');
  expect(holder.querySelector('article')?.textContent).toBe(text);
  expect(holder.querySelectorAll('article [role=paragraph]').length).toBeGreaterThan(1);
  await act(async () => holder.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click('按预览执行本批');
  expect(holder.textContent).toContain('通用深写 · 另有 2 项');
  expect(holder.textContent).toContain('立即停止');
  await click('本项后暂停');
  expect(api.stop).toHaveBeenCalledWith(true);
});

it.each([
  ['【原稿】甲。', '# 第一章\n\n甲。\n\n𠀀乙？', '已保存 5 字 · 3 汉字 · 接写部分 3 字 · 2 汉字'],
  ['【原稿】前中后\n【写法】润色\n【选段】中', '# 第一章\n\n前“乙。”后', '改后选段 4 字 · 1 汉字'],
  ['【原稿】前中后\n【写法】润色\n【选段】中', '# 第一章\n\n前乙错', '未定位本次范围'],
  ['【原稿】甲。\n【写法】重写', '# 第一章\n\n第一章\n\n甲1。<!--注-->', '已保存 3 字 · 1 汉字'],
])('存稿页区分整章与本次交付，%s', async (source, text, label) => {
  const brief = parseBriefs('【试写】01 计数\n【要求】校验\n' + source)[0];
  const attempt = {
    id: 'check',
    method: 'D',
    briefHash: 'sha',
    state: 'completed',
    model: 'fixture',
    effort: 'medium',
    started: 'time',
    stage: '完成',
    steps: [
      { stage: '初稿', task: { id: 'a', role: 'writer', state: 'completed', startedAt: 'time' }, text },
    ],
  } satisfies StudyAttempt;
  await act(async () => root.render(<AttemptView brief={brief} attempt={attempt} />));
  expect(holder.querySelector('.study-receipt')!.textContent).toContain(label);
  expect(holder.textContent).not.toContain('undefined');
});

it('旧的落选草稿含模型残留时只提示对应版本，展开定位不改变存稿', async () => {
  const {brief}=single().items[0];
  const step=(id:string)=>({id,role:'writer' as const,state:'completed' as const,startedAt:'time'});
  const text='还要出门。\n\n有人等着呢。Final response only. I am a model in analysis.';
  const attempt:StudyAttempt={id:'b',method:'E',briefHash:'sha',state:'completed',model:'fixture',effort:'high',
    started:'time',stage:'已核对',finalHash:'saved',steps:[
      {stage:'初稿',hash:'before',text,task:step('1')},
      {stage:'审改副本',hash:'before',text,task:step('2')},
      {stage:'试改',hash:'saved',text:'还要出门。',task:step('3')},
    ]};
  await act(async()=>root.render(<AttemptView brief={brief} attempt={attempt}/>));
  expect(holder.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(holder.querySelector('[role="alert"]')?.textContent).toContain('未入选');
  expect(holder.textContent).not.toContain('Final response');
  await click('核对初稿');
  expect(holder.querySelector('article')?.textContent).toBe(text);
  expect(holder.querySelector('article mark')?.textContent).toBe('I am a model in analysis');
  expect(holder.querySelectorAll('article [role=paragraph]')).toHaveLength(3);
  expect(document.activeElement).toBe(holder.querySelector('article mark'));
  await click('核对初稿');
  expect(document.activeElement).toBe(holder.querySelector('article mark'));
  await click('试改 · 存稿');
  expect(holder.querySelector('article mark')).toBeNull();
  expect(holder.querySelector('article')?.textContent).toBe('还要出门。');
});

it('首次读本轮存稿跳过补读与落选稿，改稿完成时不偷换正在读的页', async () => {
  const { brief } = single().items[0];
  const step = (id: string) => ({ id, role: 'writer' as const, state: 'completed' as const, startedAt: 'time' });
  const attempt: StudyAttempt = {
    id: 'a', method: 'B', briefHash: 'sha', state: 'running', model: 'fixture', effort: 'medium',
    started: 'time', stage: '试改', finalHash: 'v1',
    steps: [
      { stage: '查找前文', task: step('1'), explanation: '已补读' },
      { stage: '初稿', task: step('2'), text: '首稿内容', hash: 'v1' },
    ],
  };
  const render = (a: StudyAttempt) => act(async () => root.render(<AttemptView brief={brief} attempt={a} />));
  const article = () => holder.querySelector('article')?.textContent;
  await render(attempt);
  await click('阅读全文与意见');
  expect(article()).toBe('首稿内容');
  const final: StudyAttempt = { ...attempt, state: 'completed', finalHash: 'v2', steps: [
    ...attempt.steps,
    { stage: '试改', task: step('3'), text: '本轮定稿', hash: 'v2' },
    { stage: '复核两稿', task: step('4'), reviewedHash: 'v2', text: '本轮定稿', hash: 'v2' },
  ] };
  await render(final);
  expect(article()).toBe('首稿内容');
  expect(holder.textContent).toContain('当前查看的正文与本轮存稿不同');
  await click('收起全文与意见');
  expect(holder.querySelector('.study-receipt')?.textContent).toContain('试改');
  await click('阅读全文与意见');
  expect(article()).toBe('本轮定稿');
  expect(holder.textContent).not.toContain('与本轮存稿不同');
  await click('查找前文');
  expect(article()).toBeUndefined();
  expect(holder.textContent).toContain('已补读');
});

it('初稿前段可以逐段阅读，章末能读到，不误报已交稿和已审读', async()=>{
  const {brief}=single().items[0];
  const story='一行文字。\n\n'.repeat(90)+'末行句子。';
  const a: StudyAttempt={id:'split',method:'B',briefHash:'test',model:'mock',effort:'high',
    started:'time',state:'failed',stage:'初稿',splitDelivery:true,
    steps:[{stage:'初稿前段',task:{id:'test',role:'writer',state:'completed',startedAt:'time'},
      answer:story,explanation:story}]};
  await act(async()=>root.render(<AttemptView brief={brief} attempt={a}/>));
  expect(holder.textContent).toContain('前段不计作整章');
  expect(holder.textContent).not.toContain('末行句子');
  await click('阅读全文与意见');
  const part=holder.querySelector('article[aria-label="初稿前段（仅此部分）"]');
  expect(part?.querySelectorAll('[role="paragraph"]').length).toBeGreaterThan(90);
  expect(part?.textContent).toBe(story);
  expect(holder.textContent).toContain('364 汉字');
  expect(holder.textContent).not.toMatch(/已交付|本轮存稿|已核对现稿阅读/);
});
it.each([true, false])('复核时直接读原句、偏好和实际取舍，试改采用 %s', async (adopt) => {
  const { brief } = single().items[0];
  const task = (id: string) => ({ id, role: 'writer' as const, state: 'completed' as const, startedAt: 'time' });
  const selected = adopt ? 'new' : 'old';
  const attempt: StudyAttempt = {
    id: 'a', method: 'E', briefHash: 'sha', model: 'fixture', effort: 'high',
    started: 'time', state: 'completed', stage: '已核对', finalHash: selected,
    steps: [
      { stage: '初稿', task: task('a'), text: '初稿原句', hash: 'old' },
      { stage: '试改', task: task('b'), text: '候选原句', hash: 'new' },
      {
        stage: '复核两稿', task: task('c'), reviewedHash: selected,
        ...(adopt && { text: '候选原句', hash: 'new' }),
        comparison: {
          original: 'old', candidate: 'new', adopt, contender: 'left',
          vote: { choice: 'left', leftQuote: '候选原句', rightQuote: '初稿原句',
            reason: '指代更清楚', risk: adopt ? '' : '时间仍待核实，“原句”要看。' },
        },
        explanation: '旧版合并说明',
      },
    ],
  };
  const render = (run: StudyAttempt) => act(async () => root.render(<AttemptView brief={brief} attempt={run} />));
  await render(attempt);
  expect(holder.textContent).not.toContain('指代更清楚');
  expect(!!holder.querySelector('[aria-label="等你核对"]')).toBe(!adopt);
  expect(holder.textContent?.includes('时间仍待核实')).toBe(!adopt);
  await click('复核两稿');
  const section = holder.querySelector('section[aria-label="两稿复核意见"]');
  expect(section?.closest('details')).toBeNull();
  expect(section?.textContent).toContain('偏向试改');
  expect(section?.textContent).toContain(adopt ? '采用试改' : '保留原稿');
  expect(section?.textContent).toContain('指代更清楚');
  expect(section?.textContent?.includes('时间仍待核实')).toBe(!adopt);
  expect(section?.textContent).not.toContain('旧版合并说明');
  expect(section?.querySelectorAll('blockquote')[0].textContent).toContain('原稿（右稿 R）　初稿原句');
  expect(section?.querySelectorAll('blockquote')[1].textContent).toContain('试改（左稿 L）　候选原句');
  await click('把复核引文放回两稿');
  expect(section?.querySelector('.trial-citations')?.textContent).toContain('原稿引文在第 1 处，试改引文在第 1 处');
  expect(section?.textContent).not.toContain('去选段核对');
  await click('把复核引文放回两稿');
  expect(section?.textContent?.includes('回两稿找这处疑问')).toBe(!adopt);
  if (!adopt) {
    await click('回两稿找这处疑问');
    expect(section?.querySelectorAll('.trial-hits mark')).toHaveLength(2);
    const last = attempt.steps.at(-1)!;
    last.comparison!.vote.risk = 'L1 改完后，R1 还有吗？L1。';
    await render({ ...attempt });
    expect(holder.textContent).not.toContain('指向未采用');
    last.task.promptVersion = 'choose-2';
    await render({ ...attempt });
    expect(holder.textContent).toContain('L1 指向未采用的试改，请核对存稿');
    const addresses = section?.querySelector('.trial-addresses')?.textContent;
    expect(addresses).toContain('L1 · 试改（当时未用）　候选原句');
    expect(addresses).toContain('R1 · 原稿（当时留用）　初稿原句');
    last.task.promptVersion = 'choose-3';
    await render({ ...attempt });
    expect(holder.textContent).toContain('L1 指向未采用的试改，请核对存稿');
    expect(section?.querySelector('.trial-addresses')?.textContent).toBe(addresses);
  }
  await render({ ...attempt, state: 'interrupted' });
  expect(holder.textContent).not.toContain('回两稿找这处疑问');
  expect(holder.textContent).not.toContain('把复核引文放回两稿');
  expect(holder.textContent).toContain('存稿待核对');
  expect(holder.textContent).not.toContain('采用试改');
  await render({ ...attempt, finalHash: 'stale' });
  expect(holder.querySelector('[aria-label="等你核对"]')).toBeNull();
  expect(holder.textContent).toContain('存稿待核对');
  await click('收起全文与意见');
  expect(holder.textContent).not.toContain('指代更清楚');
});

it('段号按复核时两稿查，保留失效地址，不用勾选稿或作者批注充当原文', async () => {
  const render = (workshop = false) => act(async () => root.render(
    <CheckQuestion original={'# 标题\r\n\r\n  <!--私下的记号-->\n旧一\n旧二'} candidate={'新一\n新二'}
      assembled="拼出来的一段" question="R2 的事，L2 和 R91 核对。R2。XLR3 L0 R10day L2_1"
      comparison={{ contender: 'right', adopt: true, workshop }} />));
  await render();
  await click('回两稿找这处疑问');
  const addresses = holder.querySelector('.trial-addresses')!;
  expect(addresses.querySelectorAll('strong')).toHaveLength(3);
  expect(addresses.textContent).toContain('R2 · 试改（当时留用）　新二');
  expect(addresses.textContent).toContain('L2 · 原稿（当时未用）　旧二');
  expect(addresses.textContent).toContain('R91 · 试改（当时留用）　找不到这个段号');
  expect(holder.textContent).not.toContain('私下的记号');
  expect(holder.textContent).not.toContain('拼出来的一段');
  await render(true);
  expect(holder.querySelector('.trial-addresses')).toBeNull();
});

it('原稿的未送改旁证在长报告前单列，不冒充现稿问题，标题数量异常时仍可查看原记录', async () => {
  const { brief } = single().items[0];
  const task = { id:'check', state:'completed' as const, role:'observer' as const, startedAt:'time' };
  const lines = ['读感'.repeat(400), '送一次试改\n本次改动', '留给作者 · 有待确认\n日期需核对\n旁证 · 前文 2 · 周一'];
  const attempt: StudyAttempt = {
    id:'memo', method:'E', briefHash:'sha',model:'fixture', effort:'high', started:'time', state:'completed',
    stage:'已交稿', finalHash:'saved', steps:[
      {stage:'试改',task:{...task,id:'draft',role:'writer'},text:'现稿',hash:'saved'},
      {stage:'试读',task,reviewedHash:'early',explanation:lines.join('\n\n'),issues:{accepted:1,total:2}},
    ],
  };
  await act(async()=>root.render(<AttemptView brief={brief} attempt={attempt}/>));
  await click('查看试读的依据');
  const pending = () => holder.querySelector('[aria-label="未送改的意见"]');
  expect(pending()?.textContent).toContain('请对照现稿再判断');
  expect(pending()?.textContent).toContain('旁证 · 前文 2 · 周一');
  expect(pending()?.textContent).not.toContain('本次改动');
  attempt.steps[1].explanation += '\n\n留给作者 · 多的一项';
  await act(async()=>root.render(<AttemptView brief={brief} attempt={{...attempt}}/>));
  expect(pending()).toBeNull();
  expect(holder.textContent).toContain('多的一项');
});

it('现稿读过仍有未送改意见，可直接查到原处，未完成的审读不计为读过', async () => {
  const { brief } = single().items[0];
  const task = { id:'check', state:'completed' as const, role:'observer' as const, startedAt:'time' };
  const attempt: StudyAttempt = {
    id:'run', method:'E', briefHash:'sha',model:'fixture', effort:'high', started:'time', state:'completed',
    stage:'已读现稿，没有送改的意见', finalHash:'saved', steps:[
      {stage:'初稿',task:{...task,id:'draft',role:'writer'},text:'留在本地',hash:'saved'},
      {stage:'试读',task,reviewedHash:'saved',explanation:'原句仍有疑问',issues:{accepted:0,total:1}},
    ],
  };
  await act(async()=>root.render(<AttemptView brief={brief} attempt={attempt}/>));
  expect(holder.textContent).toContain('现稿有 1 处意见未送改');
  expect(holder.textContent).toContain('已读现稿，1 处意见等你核对');
  expect(holder.textContent).not.toContain('没有送改的意见');
  await click('查看试读的依据');
  expect(holder.textContent).toContain('原句仍有疑问');
  const pending = {...attempt,steps:[attempt.steps[0],{...attempt.steps[1],task:{...task,state:'failed' as const}}]};
  await act(async()=>root.render(<AttemptView brief={brief} attempt={pending}/>));
  expect(holder.textContent).toContain('未做模型审读');
  expect(holder.querySelector('[aria-label="等你核对"]')).toBeNull();
});

it('待选委托须点名选取，可改名称，核对按钮之外不封存', async () => {
  const text = '【试写】01 临时\n【要求】核验';
  const inbox: NonNullable<StudyApi['inbox']> = async (_kind, name) =>
    name ? { text } : { folder: '本机', names: ['第一组.txt'] };
  const register = vi.fn();
  await act(async () => root.render(<BriefEditor creating={false} onRegister={register} inbox={inbox} />));
  await click('查看本机待选材料');
  expect(holder.querySelector('textarea')!.value).toBe('');
  await click('预览 第一组.txt');
  expect(holder.querySelector('textarea')!.value).toBe(text);
  expect(register).not.toHaveBeenCalled();
  await click('核对并封存在本机');
  expect(register).toHaveBeenCalledWith('第一组', text);
});
