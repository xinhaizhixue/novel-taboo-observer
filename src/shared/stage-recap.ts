import type { ProjectState, ReviewReport, SceneTrace, StoryFact } from './types.js';
import { cleanChapter, type SubmissionChapter } from './submission.js';
import { isFullReading } from './review-state.js';
import { storyAt, storyOrder } from './story-range.js';
import { usableFact } from './story.js';

export interface RecapEntry {
  index: number;
  path: string;
  reading?: { change: string; quote: string; scenes: SceneTrace[]; joint: boolean };
  facts: Array<{ fact: StoryFact; quote: string; sourceStart?: number }>;
}

/** Review interpretations and author evidence remain separate. An entry
 * based on several chapters first belongs at its latest cited chapter. */
export function stageRecap(
  project: Pick<ProjectState, 'files' | 'facts'>,
  chapters: SubmissionChapter[],
  latest: Map<string, ReviewReport>
) {
  const { chapters: ordered, positions } = storyOrder(project.files);
  const rows = new Map<string, RecapEntry>();
  const usable = new Map<ReviewReport, boolean>();
  for (const [index, chapter] of chapters.entries()) {
    const target = positions.get(chapter.path);
    if (target === undefined || !chapter.text || !chapter.hash || chapter.hash !== ordered[target].hash)
      continue;
    const row: RecapEntry = { index, path: chapter.path, facts: [] };
    rows.set(chapter.path, row);
    const report = latest.get(chapter.path);
    if (!report) continue;
    if (!usable.has(report))
      usable.set(
        report,
        !report.changedMaterials?.length &&
          isFullReading(report) &&
          report.sources.every((source) => {
            const idx = positions.get(source.filePath);
            return idx !== undefined && ordered[idx].hash === source.hash;
          })
      );
    if (!usable.get(report)) continue;
    const detail = report.chapterReadings?.find((item) => item.filePath === chapter.path);
    const quote = detail?.evidence.find((item) => item.filePath === chapter.path)?.quote;
    const scenes =
      report.coldReading?.readings.find((item) => item.filePath === chapter.path)?.sceneTrace ?? [];
    if (detail && quote)
      row.reading = { change: detail.change, quote, scenes, joint: report.scope === 'sequence' };
  }
  for (const fact of project.facts) {
    if (!usableFact(fact) || !fact.evidence?.length) continue;
    let final = -1,
      setup = -1;
    for (const source of fact.evidence) {
      const idx = positions.get(source.filePath);
      if (idx === undefined || !source.quote.trim() || !source.hash || source.hash !== ordered[idx].hash) {
        final = -1;
        break;
      }
      if (source.purpose !== 'payoff') setup = Math.max(setup, idx);
      final = Math.max(idx, final);
    }
    if (final < 0) continue;
    if (fact.evidence.some(source => source.turn)) {
      const origins = fact.evidence.filter(s => !s.turn);
      const start = Math.max(...origins.map(s => positions.get(s.filePath)!));
      const milestones = new Map(fact.evidence.filter(s => s.turn || positions.get(s.filePath) === start)
        .map(s => [s.filePath, s]));
      for (const [at, point] of milestones) {
        const page = rows.get(at);
        if (page) page.facts.push({
          fact: storyAt(fact, positions, at), quote: point.quote, sourceStart: point.start,
        });
      }
      continue;
    }
    const row = rows.get(ordered[final].path);
    const payoff = fact.evidence.find((source) => source.purpose === 'payoff');
    const source =
      row &&
      (payoff?.filePath === row.path ? payoff : fact.evidence.find((entry) => entry.filePath === row.path));
    if (payoff && setup >= 0 && setup < final) {
      const first = rows.get(ordered[setup].path);
      const initial = first && fact.evidence.find((entry) => entry.filePath === first.path);
      if (first && initial?.quote)
        first.facts.push({
          fact: storyAt(fact, positions, first.path),
          quote: initial.quote,
          sourceStart: initial.start,
        });
    }
    if (row && source?.quote) row.facts.push({ fact, quote: source.quote, sourceStart: source.start });
  }
  return Array.from(rows.values()).filter((row) => row.reading || row.facts.length);
}

export function locateRecap(text: string, source: string, offset?: number) {
  const quote = source.replace(/\r\n?/gu, '\n');
  if (offset !== undefined) {
    if (
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      quote.trim() &&
      text.slice(offset, offset + quote.length) === quote
    )
      return { start: offset, end: offset + quote.length };
    return { message: '预览内容有变化，请刷新后再定位。' };
  }
  const start = text.indexOf(quote);
  if (!quote.trim() || start < 0)
    return { message: '交稿预览清理了部分格式，未找到完全相同的原句。可到原章核对。' };
  if (start !== text.lastIndexOf(quote))
    return { message: '本章不止一处相同的文字，已打开对应章节。请核对前后文。' };
  return { start, end: start + quote.length };
}

// Never apply a manuscript offset to the exported text. Mark both ends in
// memory and replay the real formatter. If either marker changes the
// formatting or gets stripped, there is no defensible exact location.
export function locateManuscriptQuote(
  preview: string,
  raw: string,
  source: string,
  start: number
): ReturnType<typeof locateRecap> {
  const missing = { message: '原句在交稿格式中无法准确定位，请回原章核对。' };
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !source.trim() ||
    raw.slice(start, start + source.length) !== source
  )
    return missing;
  const left = '\uE000\uE011\uE002',
    right = '\uE000\uE012\uE002';
  if ([raw, preview].some((text) => text.includes(left) || text.includes(right))) return missing;
  const marked = cleanChapter(
    raw.slice(0, start) + left + source + right + raw.slice(start + source.length)
  ).text;
  const at = marked.indexOf(left);
  if (at < 0) return missing;
  const quote = source.replace(/\r\n?/gu, '\n');
  if (marked !== preview.slice(0, at) + left + quote + right + preview.slice(at + quote.length)) return missing;
  return locateRecap(preview, source, at);
}
