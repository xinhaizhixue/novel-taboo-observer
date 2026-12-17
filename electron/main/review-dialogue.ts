import { alignDialogue } from '../../src/shared/dialogue.js';
import type { ColdReading } from '../../src/shared/types.js';

type Checks = ColdReading['readings'][number];
const bases = new Set(['self-contained', 'prior-text', 'later-text', 'unclear', 'not-a-command']);
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Ordering can be checked against the text. Whether the listener could
 * understand a remark is a reading judgment, not a length threshold. */
export function dialogueGaps(row: Checks, content: string) {
  const turns = row.dialogueChecks ?? [];
  const { missing, positions } = alignDialogue(content, turns);
  const issues = missing.map((line) => '短对白缺少话轮判断 ' + line);
  for (const [i, check] of turns.entries()) {
    const { line, position } = positions[i];
    if (position < 0) {
      issues.push('对白检查引文未在本章找到');
      continue;
    }
    if (!text(check?.intendedAction) || !bases.has(check.basis)) {
      issues.push('对白缺少话轮判断 ' + line);
      continue;
    }
    const cue = text(check.priorEvidence);
    if ((cue || check.basis === 'prior-text') && (!cue || !content.slice(0, position).includes(cue)))
      issues.push('对白没有可核实的前文依据 ' + line);
    if (
      ['later-text', 'unclear'].includes(check.basis) &&
      !(row.frictions ?? []).some((item) => text(item?.quote).includes(line))
    )
      issues.push('对白需要倒推却没有对应疑点 ' + line);
  }
  return issues.map((issue) => row.filePath + ' ' + issue);
}
