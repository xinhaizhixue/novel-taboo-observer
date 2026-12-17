import { rejectedAnswer } from './rejected.js';
import type { StudyStep } from '../../../src/shared/writing-study.js';
import { hashText, uid } from '../utils.js';
import { independentTurn, type IndependentTurn } from '../agents/isolated-turn.js';
import { stepRecord, type StudyContext } from './copies.js';

export async function studyTurn<T>(
  ctx: StudyContext,
  input: Pick<IndependentTurn, 'role' | 'stage' | 'version' | 'prompt' | 'schema'>,
  parse: (message: string) => T
) {
  const { base, adapter, attempt, signal } = ctx;
  const { stage } = input;
  let step: StudyStep | undefined;
  const prior = ctx.item.attempts
    .filter((a) => a.id !== attempt.id && a.method === attempt.method)
    .flatMap((a) => a.steps)
    .find((s) => s.stage === stage && s.task.state === 'completed' && !s.inherited);
  if (prior) {
    if (
      !prior.answer ||
      prior.answerHash !== hashText(prior.answer) ||
      hashText(input.prompt) !== prior.task.inputHash ||
      input.version !== prior.task.promptVersion
    )
      throw new Error('已交付过本步。原始条件发生变化，不能重写。');
    step = {
      stage,
      task: { ...prior.task, id: uid('reuse'), usage: undefined, calls: [], promptCharacters: 0 },
      inherited: prior.task.id,
    };
    attempt.steps.push(step);
    await ctx.update(stage + ' · 沿用此前交付');
    signal.throwIfAborted();
    return { step, value: parse(prior.answer) };
  }
  const value = await independentTurn(
    {
      ...input,
      base,
      adapter,
      projectId: attempt.id,
      signal,
      model: attempt.model,
      effort: attempt.effort,
    },
    (message) => {
      try {
        const parsed = parse(message);
        step!.answer = message;
        step!.answerHash = hashText(message);
        return parsed;
      } catch (cause) {
        step!.rejected = rejectedAnswer(message);
        throw cause;
      }
    },
    async (record) => {
      const task = stepRecord(record);
      if (!step) {
        step = { stage, task };
        attempt.steps.push(step);
      } else step.task = task;
      await ctx.update(
        (task.role === 'writer' ? 'Writer' : task.role === 'observer' ? 'Observer' : '独立阅读') +
          ' · ' +
          stage
      );
    }
  );
  signal.throwIfAborted();
  return { step: step!, value };
}
