import type { AgentRunRequest } from '../../../src/shared/types.js';

/** Set in the isolated workshop only. Symbols survive object spread but cannot
 * be forged in a request crossing Electron's structured-clone IPC boundary. */
const variant = Symbol('writing study');
type Condition = 'noSkills' | 'legacyOutput' | 'routes' | 'sceneOnly' | 'afterward';
type WritingTrial = AgentRunRequest & { [variant]?: Condition };

export function withVariant(input: AgentRunRequest, condition: Condition): WritingTrial {
  if (input.role !== 'writer' || input.mode === 'baseline') throw new Error('只可在独立的写作副本上对照。');
  return { ...input, [variant]: condition };
}
export function variantOf(input: WritingTrial) {
  return input[variant];
}
