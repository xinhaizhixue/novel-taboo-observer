import { expect, it } from 'vitest';
import { taskAttempts, intervals, metering, completeUsage, stepUsage } from '../src/shared/task-usage';
import { validatePayload } from '../electron/main/event-payload';
import { measuredRun } from '../electron/main/agents/usage';
import type { AgentAdapter, AdapterRunOptions } from '../electron/main/agents/adapter';
import type { AgentTaskRecord, NovelEvent, ReviewReport } from '../src/shared/types';

function run(id: string, more: Partial<AgentTaskRecord> = {}): AgentTaskRecord {
  return {
    id,
    role: 'writer',
    objective: '测试',
    state: 'completed',
    adapterId: 'codex',
    startedAt: '2026-04-10',
    scope: [],
    completionCriteria: [],
    changedFiles: [],
    startHashes: {},
    workId: 'one',
    ...more,
  };
}

const receipt = JSON.stringify({
  type: 'turn.completed',
  usage: { input_tokens: 100, cached_input_tokens: 10, output_tokens: 8 },
});
function call(record: AgentTaskRecord, kind: 'stream' | 'done' | 'missing' | 'fail') {
  const raw = kind === 'missing' ? [] : [receipt];
  const adapter = {
    run(options: AdapterRunOptions) {
      if (kind === 'stream') options.recordRaw?.(receipt);
      if (kind === 'fail') throw new Error('未启动');
      return { process: {} as never, completed: Promise.resolve({ raw, exitCode: 0, finalMessage: '' }) };
    },
  } as AgentAdapter;
  return measuredRun(adapter, { prompt: '指令' } as AdapterRunOptions, record, '模型请求').completed;
}

it('第一轮实时用量不重复计入，第二轮结束才有回执也能累计', async () => {
  const job = run('reader');
  await call(job, 'stream');
  await call(job, 'done');
  expect(completeUsage(job)).toEqual({ inputTokens: 200, cachedTokens: 20, outputTokens: 16 });
  expect(job.promptCharacters).toBe(4);
  expect(job.calls?.every((entry) => entry.metered && entry.endedAt)).toBe(true);
  expect(job.calls?.map(c=>c.usage)).toEqual([
    {inputTokens:100,cachedTokens:10,outputTokens:8},
    {inputTokens:100,cachedTokens:10,outputTokens:8},
  ]);
  const next=JSON.parse(JSON.stringify(job)) as AgentTaskRecord;
  validatePayload({type:'agent.task',payload:next} as NovelEvent);
  expect(completeUsage(next)).toEqual(job.usage);
  next.calls![1].usage!.inputTokens=-1;
  validatePayload({type:'agent.task',payload:next} as NovelEvent);
  expect(next.calls![1].usage).toBeUndefined();
  expect(completeUsage(next)).toBeUndefined();
});
it('分步与合计要对得上，旧回执只使用本来就有的合计',async()=>{
  const job=run('two');
  await call(job,'stream');
  await call(job,'stream');
  job.calls![0].usage!.cachedTokens=11;
  expect(completeUsage(job)).toBeUndefined();
  expect(job.usage!.cachedTokens).toBe(20);
  delete job.calls![0].usage;
  expect(completeUsage(job)).toBeUndefined();
  delete job.calls![1].usage;
  expect(stepUsage(job.calls![0])).toBe('');
  expect(completeUsage(job)).toEqual(job.usage);
});
it('复核没有回执时不能将第一遍消耗显示成总数，启动异常不增加调用', async () => {
  const job = run('reader');
  await call(job, 'done');
  await call(job, 'missing');
  expect(job.usage?.inputTokens).toBe(100);
  expect(stepUsage(job.calls![0])).toContain('输入 100，其中缓存 10，输出 8');
  expect(stepUsage(job.calls![1])).toContain('未回传用量');
  expect(completeUsage(job)).toBeUndefined();
  expect(() => call(job, 'fail')).toThrow('未启动');
  expect(metering([job])).toMatchObject({ input: null, output: null, cached: null, calls: 2 });
});
it('合并重试与有明确交付归属的审阅。独立检查、不同分部、重复记录不重复计入', () => {
  const one = run('attempt', { creativeTaskId: 'task', state: 'failed' });
  const two = run('new', { creativeTaskId: 'task' });
  const observer = run('obs', { role: 'observer', checkedWriterId: 'new' });
  const legacy = run('old', { role: 'observer' });
  const standalone = run('free', { role: 'observer' });
  const other = run('other', { role: 'observer', checkedWriterId: 'new', workId: 'two' });
  const groups = taskAttempts({
    agentTasks: [one, two, two, standalone, observer, legacy, other],
    reviews: [{ taskId: 'old', sourceWriterTaskId: 'new' } as ReviewReport],
  });
  expect(groups.get('task')).toEqual([one, two, observer, legacy]);
  expect(intervals(groups.get('task')!)).toBeNull();
});
