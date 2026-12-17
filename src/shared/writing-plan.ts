import type { ProjectManifest } from './types.js';

export type WritingPhase = ProjectManifest['works'][number]['status'];
export const phaseNames: Record<WritingPhase, string> = {
  planning: '构思',
  serializing: '连载中',
  revision: '修订中',
  completed: '已完结',
};
export type WritingPlanInput = {
  projectRoot: string;
  workId: string;
  expectedPlan: string;
  nextNote: string;
} & (
  | {
      action?: 'save';
      manuscriptVersion: string;
      targetCharacters: number;
      status: WritingPhase;
    }
  | { action: 'finish-note' }
  | { action: 'restore-note' }
);

/** Finishing a reminder never reaffirms a previous completion or changes the book's target. */
export function nextWritingNote(current: string | undefined, input: WritingPlanInput) {
  if (typeof input.nextNote !== 'string' || input.nextNote.length > 600)
    throw new Error('停笔便签最多 600 字。');
  const value = input.nextNote.trim();
  switch (input.action) {
    case undefined:
    case 'save':
      return value || undefined;
    case 'finish-note':
      if (!value || current !== input.nextNote) throw new Error('便签已变化，请核对最新内容。');
      return undefined;
    case 'restore-note':
      if (!value || current) throw new Error('已有新便签，请核对最新内容。');
      return value;
    default:
      throw new Error('请重新打开写作计划。');
  }
}

/** Zero means no target. Never quietly clamp or round the author's plan. */
export function checkedTarget(characters: number) {
  if (!Number.isSafeInteger(characters) || characters < 0 || characters > 10_000_000)
    throw new Error('篇幅请填写 1 至 1000 万之间的字数，或留空。');
  return characters;
}

export function currentPhase(
  work: ProjectManifest['works'][number],
  version: string,
  chapterCount: number
): WritingPhase {
  if (!chapterCount) return 'planning';
  if (work.status === 'completed' && work.completedVersion && work.completedVersion !== version)
    return 'revision';
  return work.status === 'completed' || work.status === 'revision' ? work.status : 'serializing';
}
