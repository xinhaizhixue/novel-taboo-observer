import { alignDialogue } from '../../src/shared/dialogue.js';
import type { ColdReading } from '../../src/shared/types.js';

type Checks = ColdReading['readings'][number];
const bases = new Set(['self-contained', 'prior-text', 'previous-chapter', 'later-text', 'unclear', 'not-a-command']);
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Ordering can be checked against the text. Whether the listener could
 * understand a remark is a reading judgment, not a length threshold. */
export function dialogueGaps(row: Checks, content: string, previous?: string) {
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
    const cross = check.basis === 'previous-chapter';
    const before = cross ? previous : content.slice(0, position);
    if ((cue || cross || check.basis === 'prior-text') && (!cue || !before?.includes(cue))) {
      const reason = !cue ? '读者没有附上引句' : cross && !previous ? '本次没有联读上一章'
        : !cross && content.includes(cue) ? '所引原文不在这句之前'
        : '找不到逐字相同的引句';
      issues.push('对白「' + line + '」已找到，前文依据待核对（' + (cross ? '联读的上一章' : '本章') +
        '），' + reason + '。请重新精读，无须因此改写台词。');
    }
    if (
      ['later-text', 'unclear'].includes(check.basis) &&
      !(row.frictions ?? []).some((item) => text(item?.quote).includes(line))
    )
      issues.push('对白需要倒推却没有对应疑点 ' + line);
  }
  return issues.map((issue) => row.filePath + ' ' + issue);
}
