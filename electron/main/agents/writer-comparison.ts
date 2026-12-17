import { hasDraftedChapter, readingText } from '../../../src/shared/manuscript.js';
import { createPatch } from 'diff';
import type { AgentTaskRecord, AnalysisSnapshot, ReviewBundle } from '../../../src/shared/types.js';
import type { ProjectService } from '../project.js';
import { comparisonReader } from '../recovery.js';

/** Use the exact text sent for reading. Looking up the current disk file again
 * could compare a different revision from the one being reviewed. */
export async function writerComparison(
  base: string,
  project: ProjectService,
  writer: AgentTaskRecord,
  sources: AnalysisSnapshot[],
  bundle: ReviewBundle
) {
  const pieces: string[] = [],
    gaps: string[] = [];
  let remaining = 40_000;
  const read = await comparisonReader(base, project).catch(() => undefined);
  for (const source of sources) {
    const { filePath } = source;
    const hash = writer.startHashes[filePath];
    if (hash === 'missing') {
      pieces.push(filePath + ' 是新文件，没有改前正文。');
      continue;
    }
    let before: string | undefined;
    if (read && hash) before = await read(filePath, hash).catch(() => undefined);
    if (before === undefined) {
      gaps.push(filePath + ' 的改前版本无法在这份作品里核对。');
      continue;
    }
    if (before.length > 1_000_000 || remaining <= 0) {
      gaps.push(filePath + ' 的差异超出本轮核对范围。');
      continue;
    }
    // A first draft is already included once, in full, as a primary source.
    // Compare the same visible layers on both sides so a hidden note cannot
    // re-enter the second read through unchanged lines of diff context.
    if (!hasDraftedChapter(before)) {
      const title = readingText(before).trim();
      pieces.push(filePath + ' 没有改前正文。现稿见主章。' + (title ? ' 原章题 ' + title.slice(0, 160) : ''));
      continue;
    }
    const diff = createPatch(
      filePath,
      readingText(before),
      readingText(source.content),
      '本轮改稿前',
      '送审正文',
      {
        context: 2,
        timeout: 120,
        maxEditLength: 3000,
      }
    );
    if (diff === undefined || diff.length > remaining) {
      gaps.push(filePath + ' 的差异未能完整展开。');
      if (diff) pieces.push(diff.slice(0, remaining));
      remaining = 0;
    } else {
      pieces.push(diff);
      remaining -= diff.length;
    }
  }
  if (gaps.length) {
    bundle.comparisonGaps = gaps;
    bundle.gaps.push(...gaps);
    pieces.push(...gaps, '请按已提供的正文给出阅读意见。改前后差异不完整，无法确认本轮修改是否充分。');
  }
  return pieces.join('\n');
}
