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
  // Only diff the visible layers. Context lines can otherwise bring a private
  // note back into the second reading, including one deleted since delivery.
  const add = (file: string, from: string, to: string, oldLabel: string, newLabel: string) => {
    if (remaining > 0 && from.length <= 1_000_000 && to.length <= 1_000_000) {
      const diff = createPatch(file, readingText(from), readingText(to), oldLabel, newLabel,
        { context: 2, timeout: 120, maxEditLength: 3000 });
      if (diff !== undefined && diff.length <= remaining) {
        pieces.push(diff);
        remaining -= diff.length;
        return;
      }
    }
    gaps.push(file + ' 从' + oldLabel + '到' + newLabel + '的差异未能完整展开。');
  };
  for (const source of sources) {
    const { filePath } = source;
    const hash = writer.startHashes[filePath];
    const delivered = writer.deliveryHashes?.[filePath];
    const changed = !!delivered && delivered !== source.hash;
    const sent = changed ? await read?.(filePath, delivered).catch(() => undefined) : source.content;
    if (sent === undefined) {
      gaps.push(filePath + ' 的写手交稿无法在这份作品里核对，不能把改前到现稿的全部变化归给写手。');
      continue;
    }
    if (!delivered) pieces.push(filePath + ' 未记交稿版次，只能比较改前与现稿，不能断定每处变化由谁所作。');
    const before = hash && hash !== 'missing' ? await read?.(filePath, hash).catch(() => undefined) : undefined;
    if (hash === 'missing') {
      pieces.push(filePath + ' 是新文件，没有改前正文。');
    } else if (before === undefined) {
      gaps.push(filePath + ' 的改前版本无法在这份作品里核对。');
    } else if (before.length > 1_000_000 || remaining <= 0) {
      gaps.push(filePath + ' 的差异超出本轮核对范围。');
    } else if (!hasDraftedChapter(before)) {
      const title = readingText(before).trim();
      pieces.push(filePath + ' 没有改前正文。现稿见主章。' + (title ? ' 原章题 ' + title.slice(0, 160) : ''));
    } else {
      add(filePath, before, sent, '本轮改稿前', changed ? '写手交稿' : '送审正文');
    }
    if (changed) {
      pieces.push(filePath + ' 下列变化发生在交稿后，不能归给写手或据此判写手越界。仍以送审正文判断读感和要求是否达到。');
      add(filePath, sent, source.content, '写手交稿', '送审正文');
    }
  }
  if (gaps.length) {
    bundle.comparisonGaps = gaps;
    bundle.gaps.push(...gaps);
    pieces.push(...gaps, '请按已提供的正文给出阅读意见。改前后差异不完整，无法确认本轮修改是否充分。');
  }
  return pieces.join('\n');
}
