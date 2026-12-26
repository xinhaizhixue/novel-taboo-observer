// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RunInformation } from '../src/components/RunInformation';
import { TaskUsage } from '../src/components/TaskUsage';
import { Select } from '../src/components/Select';
import type { AgentTaskRecord } from '../src/shared/types';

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
const record: AgentTaskRecord = {
  id: 'read',
  role: 'observer',
  objective: '检查原稿',
  state: 'completed',
  adapterId: 'codex',
  scope: ['manuscript/第一卷/第一章.md'],
  completionCriteria: [],
  changedFiles: [],
  startHashes: {},
  workId: 'one',
  model: 'test-model',
  reasoningEffort: 'high',
  startedAt: '2026-01-01T00:00:00Z',
  endedAt: '2026-01-01T00:02:32Z',
  calls: [
    {
      phase: '独立阅读',
      promptCharacters: 180,
      startedAt: '2026-01-01T00:00:01Z',
      endedAt: '2026-01-01T00:01:01Z',
      metered: true,
    },
    {
      phase: '依据复核',
      promptCharacters: 230,
      startedAt: '2026-01-01T00:01:04Z',
      endedAt: '2026-01-01T00:02:31Z',
      metered: true,
    },
  ],
  usage: { inputTokens: 600, outputTokens: 80, cachedTokens: 220 },
  materialSummary: [
    { title: '审阅正文', source: 'manuscript/第一卷/第一章.md', characters: 77 },
    { title: '邻章参考', source: 'manuscript/序卷/第一章.md', characters: 125 },
  ],
};
function toggle(selector = '.disclosure-trigger') {
  return holder.querySelector<HTMLButtonElement>(selector)!;
}
it('进度刷新不会关闭展开的运行记录，按调用计时，资料标题区分不同卷的同名章节', async () => {
  await act(async () =>
    root.render(
      <RunInformation record={{ ...record, state: 'running', endedAt: undefined, usage: undefined }} active />
    )
  );
  const trigger = toggle();
  const region = document.getElementById(trigger.getAttribute('aria-controls')!)!;
  expect(region.hidden).toBe(true);
  expect(trigger.textContent).not.toContain('等待');
  await act(async () => {
    trigger.focus();
    trigger.click();
  });
  expect(region.hidden).toBe(false);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  expect(region.textContent).toContain('推理深入');
  expect(region.textContent).not.toContain('没有收到');
  await act(async () => root.render(<RunInformation record={record} active={false} />));
  expect(document.activeElement).toBe(trigger);
  expect(trigger.textContent).toContain('2 次请求 · 等待 2 分 27 秒');
  expect(region.textContent).toContain('模型报告 · 输入 600，其中缓存 220，输出 80');
  expect(region.textContent).toContain('不能按正文字符数折算');
  expect(region.textContent).not.toContain('第一卷');
  await act(async () => toggle('.run-meta .disclosure > button').click());
  expect(region.textContent).toContain('第一卷 · 第一章');
  expect(region.textContent).toContain('序卷 · 第一章');
  expect(region.textContent).not.toContain('manuscript/');
  await act(async () => trigger.click());
  expect(region.hidden).toBe(true);
  expect(region.textContent).toBe('');
});
it('两次请求各列实际回执。第二步未返回时第一步仍然能看，合计待核对',async()=>{
  const first={inputTokens:210,cachedTokens:90,outputTokens:60};
  const next={inputTokens:390,cachedTokens:130,outputTokens:20};
  const [a,b]=record.calls!;
  const view=(ok:boolean)=>act(async()=>root.render(<RunInformation record={{...record,
    calls:[{...a,usage:first},{...b,metered:ok,usage:ok?next:undefined}],
    usage:ok?record.usage:first}} active={false}/>));
  await view(false);
  await act(async()=>toggle().click());
  expect(holder.textContent).toContain('60.0 秒 · 输入 210，其中缓存 90，输出 60');
  expect(holder.textContent).toContain('87.0 秒 · 这一步未回传用量');
  expect(holder.textContent).not.toContain('模型报告 · 输入');
  await view(true);
  expect(holder.textContent).toContain('87.0 秒 · 输入 390，其中缓存 130，输出 20');
  expect(holder.textContent).toContain('模型报告 · 输入 600，其中缓存 220，输出 80');
});
it('缺失一步回执时，详情与总用量都不把剩余部分显示成全部，仍可追溯到这次审稿', async () => {
  const partial = {
    ...record,
    calls: record.calls!.map((call, i) => (i ? { ...call, metered: false } : call)),
  };
  const inspect = vi.fn();
  await act(async () =>
    root.render(
      <>
        <RunInformation record={partial} active={false} />
        <TaskUsage attempts={[partial]} onInspect={inspect} />
      </>
    )
  );
  await act(async () => {
    toggle('.run-meta > button').click();
    toggle('.task-usage > button').click();
  });
  expect(holder.textContent).not.toContain('输入 600');
  expect(holder.textContent).toContain('部分步骤未回传');
  expect(holder.textContent).toContain('部分用量未回传');
  await act(async () => toggle('.task-usage li button').click());
  expect(inspect).toHaveBeenCalledWith(partial);
});
it('当前选择与用途共同组成可访问名称，切换时仍使用稳定且唯一的字段标识', async () => {
  const draw = async (value: string) =>
    act(async () =>
      root.render(
        <>
          <Select aria-label="选章" value={value}>
            <option value="a">一卷 · 第一章</option>
            <option value="b">二卷 · 第二章</option>
          </Select>
          <Select aria-label="审阅模式" value="a">
            <option value="a">独立审读</option>
          </Select>
        </>
      )
    );
  await draw('a');
  const buttons = [...holder.querySelectorAll<HTMLButtonElement>('.choice-trigger')];
  const names = () =>
    buttons.map((button) =>
      button
        .getAttribute('aria-labelledby')!
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent)
        .join(' ')
    );
  expect(names()).toEqual(['选章 一卷 · 第一章', '审阅模式 独立审读']);
  await draw('b');
  expect(names()[0]).toBe('选章 二卷 · 第二章');
  expect(buttons[0].title).toBe('二卷 · 第二章');
});

it('盲读只收正文，明示其他材料用于复核。首遍中止不把准备的材料说成已发送', async () => {
  const first = { ...record, state: 'failed' as const, calls: record.calls!.slice(0, 1) };
  await act(async () => root.render(<RunInformation record={first} active={false} />));
  await act(async () => toggle().click());
  await act(async () => toggle('.run-meta .disclosure > button').click());
  expect(holder.textContent).toContain('第一遍只读本次正文');
  expect(holder.textContent).toContain('尚无第二遍请求记录');
  await act(async () => root.render(<RunInformation record={record} active={false} />));
  expect(holder.textContent).toContain('第二遍核对');
  expect(holder.textContent).not.toContain('尚无第二遍请求记录');
  const spot = { ...record, calls: [{ ...record.calls![0], phase: '片段检查' }] };
  await act(async () => root.render(<RunInformation record={spot} active={false} />));
  expect(holder.textContent).not.toMatch(/第一遍|第二遍/);
});

it('写作记录能核对当时交给助手的选段，范围撤销后不再标作可改', async () => {
  const filePath = record.scope[0],
    quote = '他还没答应。';
  const run = {
    ...record,
    role: 'writer' as const,
    writePaths: [filePath],
    passage: { filePath, hash: 'h', quote, start: 5, end: 5 + quote.length },
  };
  await act(async () => root.render(<RunInformation record={run} active={false} />));
  await act(async () => toggle().click());
  expect(holder.textContent).toContain('只改选中部分 · 第一卷 · 第一章');
  expect(holder.textContent).toContain(quote);
  expect(holder.textContent).not.toContain('可改动 · 第一卷');
  const old = { ...run, passage: { ...run.passage, filePath: undefined } as never };
  await act(async () => root.render(<RunInformation record={old} active={false} />));
  expect(holder.textContent).toContain('未记录章节');
  await act(async () =>
    root.render(<RunInformation record={{ ...run, retiredScope: { scope: [filePath] } }} active={false} />)
  );
  expect(holder.textContent).toContain('原授权已结束');
  expect(holder.textContent).not.toContain('只改选中部分');
});

it.each(['left', 'right'] as const)('把比较里的段号与原稿和试改对应起来 %s', async (contender) => {
  const revisionVerdict = {
    leftQuote: '左句', rightQuote: '右句', reason: '读到 R6', risk: '', stored: true,
    choice: contender, contender, adopt: true, originalHash: 'before', candidateHash: 'after', requestHash: 'q',
  };
  await act(async () =>
    root.render(<RunInformation record={{ ...record, role: 'writer', revisionVerdict }} active={false} />)
  );
  await act(async () => toggle().click());
  await act(async () => toggle('.run-meta .disclosure > button').click());
  const lines = [...holder.querySelectorAll('blockquote')].map((el) => el.textContent);
  expect(lines[0]).toContain(contender === 'left' ? '原稿（右稿 R）　右句' : '原稿（左稿 L）　左句');
  expect(lines[1]).toContain(contender === 'left' ? '试改（左稿 L）　左句' : '试改（右稿 R）　右句');
  expect(holder.textContent).toContain('本次比较的段号');
});

it('复核偏向试改但风险未解时，不把退回说成读者偏向原稿', async () => {
  const revisionVerdict = {
    leftQuote: '甲句', rightQuote: '乙句', reason: '语气更自然', risk: '前文未核实', stored: true,
    choice: 'right' as const, contender: 'right' as const, adopt: false,
    originalHash: 'before', candidateHash: 'after', requestHash: 'q',
  };
  await act(async () =>
    root.render(<RunInformation record={{ ...record, state: 'kept', role: 'writer', revisionVerdict }} active={false} />)
  );
  await act(async () => toggle().click());
  expect(holder.textContent).toContain('偏向试改');
  expect(holder.textContent).toContain('保留原稿');
  expect(holder.textContent).not.toContain('原稿优先');
  await act(async () => toggle('.run-meta .disclosure > button').click());
  expect(holder.textContent).toContain('尚需核对 · 前文未核实');
  expect(holder.textContent).toContain('另存于本地历史');
});
