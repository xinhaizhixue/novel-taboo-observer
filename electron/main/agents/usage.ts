import type { AgentAdapter, AdapterRunOptions, AdapterRunResult } from './adapter.js';
import { now } from '../utils.js';
import type { AgentTaskRecord } from '../../../src/shared/types.js';
const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** Only final provider counters. Streaming deltas, estimates and partial messages would double count. */
export function accountUsage(record: Pick<AgentTaskRecord, 'usage' | 'adapterId'>, line: string) {
  if (!line.includes('"usage"')) return;
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return;
  }
  const claude = record.adapterId === 'claude';
  if (event?.type !== (claude ? 'result' : 'turn.completed')) return;
  const cost = event.usage;
  if (
    !cost ||
    ![cost.input_tokens, cost.output_tokens].every((value) => Number.isSafeInteger(value) && value >= 0)
  )
    return;
  const totals = (record.usage ??= { inputTokens: 0, outputTokens: 0, cachedTokens: 0 });
  const cached = count(claude ? cost.cache_read_input_tokens : cost.cached_input_tokens);
  totals.cachedTokens += cached;
  totals.inputTokens +=
    count(cost.input_tokens) + (claude ? cached + count(cost.cache_creation_input_tokens) : 0);
  totals.outputTokens += count(cost.output_tokens);
}

/** Meter the adapter invocation, including its startup and cancellation. A cold
 * read and a fact check may report counters in different ways or not at all. */
export function measuredRun(
  adapter: AgentAdapter,
  options: AdapterRunOptions,
  record: AgentTaskRecord,
  phase: string
): AdapterRunResult {
  const call: NonNullable<AgentTaskRecord['calls']>[number] = {
    phase,
    promptCharacters: options.prompt.length,
    startedAt: now(),
    metered: false,
  };
  const calls = (record.calls ??= []);
  calls.push(call);
  record.promptCharacters = calls.reduce((sum, row) => sum + row.promptCharacters, 0);
  let streamed = false;
  const counter: Pick<AgentTaskRecord, 'adapterId' | 'usage'> = { adapterId: record.adapterId };
  const receive = (line: string) => {
    streamed = true;
    accountUsage(counter, line);
    options.recordRaw?.(line);
  };
  let run: AdapterRunResult;
  try {
    run = adapter.run({ ...options, recordRaw: receive });
  } catch (error) {
    // Synchronous launch failure created no adapter process.
    calls.pop();
    record.promptCharacters -= call.promptCharacters;
    throw error;
  }
  return {
    process: run.process,
    completed: run.completed
      .then((result) => {
        if (!streamed) for (const line of result.raw) receive(line);
        else if (!counter.usage) for (const line of result.raw) accountUsage(counter, line);
        return result;
      })
      .finally(() => {
        call.endedAt = now();
        if (counter.usage) {
          call.metered = true;
          call.usage = { ...counter.usage };
          const totals = (record.usage ??= { inputTokens: 0, outputTokens: 0, cachedTokens: 0 });
          totals.inputTokens += counter.usage.inputTokens;
          totals.outputTokens += counter.usage.outputTokens;
          totals.cachedTokens += counter.usage.cachedTokens;
        }
      }),
  };
}
