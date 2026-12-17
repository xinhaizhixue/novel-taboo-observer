import type { StudyStep } from '../../../src/shared/writing-study.js';
import type { AgentAdapter } from '../agents/adapter.js';
import { hashText } from '../utils.js';

/** A model answer that couldn't be used isn't a saved draft. Keep it only in the
 * isolated notebook. Never copy CLI frames, diagnostics or the process environment. */
export function rejectedAnswer(message: string): NonNullable<StudyStep['rejected']> {
  return {
    hash: hashText(message),
    characters: message.length,
    ...(message.length <= 100_000 ? { text: message } : {}),
  };
}

/** Observe the final message only. The AgentHub still controls all execution,
 * validation, cancellation and publication. Keep no extra copy on success. */
export function observeAnswer(adapter: AgentAdapter) {
  let last: string | undefined;
  const observed: AgentAdapter = {
    id: adapter.id,
    info: () => adapter.info(),
    run(options) {
      last = undefined;
      const run = adapter.run(options);
      return {
        process: run.process,
        completed: run.completed.then((result) => {
          if (result.exitCode === 0 && result.finalMessage.trim()) last = result.finalMessage;
          return result;
        }),
      };
    },
  };
  return {
    observed,
    rejected: () => (last ? rejectedAnswer(last) : undefined),
  };
}
