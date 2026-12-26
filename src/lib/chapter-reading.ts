import { currentReport, readingCoverage, readingPaths, DIRECTIONS_MATERIAL } from '../shared/review-state';
import type { ProjectFile, ReviewReport } from '../shared/types';

/** A quiet margin may just mean that the author changed the text. Do not
 * transport a verdict or an actionable note from another saved version. */
export function chapterReading(
  path: string,
  diskHash: string,
  files: ReadonlyArray<Pick<ProjectFile, 'path' | 'hash' | 'unreadable'>>,
  reports: ReviewReport[]
) {
  const report = currentReport(reports, path);
  if (!report) {
    return reports.some(row => row.stale && !row.sourceRemoved && readingPaths(row).includes(path))
      ? '精读记录对应旧稿。可在审改页查看历史报告。'
      : '这版正文还没有整章精读记录。';
  }
  if (report.status === 'running') return '这章还在精读，结果尚未出来。';
  if (report.status === 'cancelled') return '上次整章精读已停止。';
  if (report.status === 'failed') return '上次整章精读失败。可到审改页查看原因。';
  const source = report.sources.find(row => !row.referenceOnly && row.filePath === path);
  if (source && source.hash !== diskHash) return '正文版本与上次精读不一致。';
  const coverage = readingCoverage(files)(report);
  if (coverage === 'missing') return '本章精读有缺口。请到审改页核对检查依据。';
  if (coverage === 'changed') return '精读后设定或约定有变化，需重新核对。';
  if (report.changedMaterials?.includes(DIRECTIONS_MATERIAL)) return '精读后写作目标有调整，请核对原来的要求。';
  if (report.taskAlignment?.status === 'unmet') return '已精读。还有写作要求未满足。';
  if (report.taskAlignment?.status === 'insufficient') return '已精读。写作要求是否达成仍待核实。';
  return '本章精读对应当前保存的正文。';
}
