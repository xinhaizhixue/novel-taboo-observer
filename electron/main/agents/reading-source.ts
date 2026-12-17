import type { ContextRequest, ProjectState } from '../../../src/shared/types.js';
import { sameLine } from '../../../src/shared/kept-lines.js';
import { readingAdvice } from '../../../src/shared/reading-ref.js';
import { visibleQuote } from '../../../src/shared/manuscript.js';
import { characterEdges } from '../../../src/shared/prose-break.js';
import type { MaterialCandidate } from '../material-budget.js';
import { hashText, uid } from '../utils.js';

/** Only resolve a specific completed opinion in this work. An opinion
 * cannot convey file authority, prior conversation or unrelated findings. */
export function linkedReading(state: ProjectState, input: ContextRequest) {
  const link = input.intent?.readingRef;
  if (!link) return;
  const { runId, index, range } = link;
  const run = state.agentTasks.find((row) => row.id === runId);
  const finding = run?.findings?.[index];
  const first = finding?.sources[0];
  const selected = range === 'selection';
  const voice = run?.role === 'style-coach';
  if (
    typeof runId !== 'string' ||
    !runId ||
    !run ||
    run.state !== 'completed' ||
    run.retiredScope ||
    run.workId !== state.manifest.activeWorkId ||
    (!voice && run.role !== 'editor') ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    (!selected && range !== 'chapter') ||
    !finding?.advice?.trim() ||
    !first ||
    finding.basis !== 'reading' ||
    finding.category !== (voice ? 'voice' : 'structure') ||
    input.role !== 'writer' ||
    input.mode !== (voice ? 'polish' : 'revise') ||
    (!selected && voice) ||
    input.intent?.authorReviewId ||
    input.intent?.commentIds?.length ||
    input.writePaths?.length !== 1 ||
    input.writePaths[0] !== first.filePath ||
    input.filePath !== first.filePath ||
    input.content === undefined ||
    (selected ? !input.passage || !sameLine(first, input.passage) : !!input.passage)
  ) {
    throw new Error('读稿建议与这次要改的文字不符，请从原建议重新选择。');
  }
  const files = new Map(state.files.map((file) => [file.path, file]));
  const edge = characterEdges(input.content);
  if (
    hashText(input.content) !== first.hash ||
    first.end !== first.start + first.quote.length ||
    first.quote.length > 240 ||
    !edge(first.start) ||
    !edge(first.end) ||
    !visibleQuote(input.content, first.quote, first.start) ||
    !finding.sources.every((row) => {
      const file = files.get(row.filePath);
      return (
        !!row.hash &&
        row.filePath.startsWith('manuscript/') &&
        file?.category === 'manuscript' &&
        !file.unreadable &&
        file.hash === row.hash
      );
    })
  )
    throw new Error('建议引用的原稿或旁证已有变化，请按现稿重新核对。');

  const content = readingAdvice(finding, range);
  const item: MaterialCandidate = {
    id: uid('ctx'),
    kind: 'reading-advice',
    source: 'reading://' + encodeURIComponent(runId) + '/' + index,
    title: voice ? '文风建议' : '结构诊断建议',
    reason: '只供这次改稿参考，可排除。以你的意图和选定范围为准。',
    content,
    hash: hashText(content),
    characters: content.length,
    included: false,
    score: 9500,
  };
  return { item, basis: Object.fromEntries(finding.sources.map((row) => [row.filePath, row.hash])) };
}
