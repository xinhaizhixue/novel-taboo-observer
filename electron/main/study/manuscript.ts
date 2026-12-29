import { basename } from 'node:path';
import { readingNotes } from '../../../src/shared/study-memory.js';
import type { AgentRunRequest, FileReadResult, Passage } from '../../../src/shared/types.js';
import { studyFrame, type StudyStep, type WritingBrief } from '../../../src/shared/writing-study.js';
import { proofHints } from '../../../src/shared/proofreading.js';
import { hasDraftedChapter } from '../../../src/shared/manuscript.js';
import { checkModelMarkers, prepareDelivery } from '../agents/delivery.js';
import { hashText } from '../utils.js';
import type { ProjectService } from '../project.js';
import { studyChapter } from './copies.js';

export function proseOnly(message: string) {
  const prose = message.trim();
  if (
    !hasDraftedChapter(prose) ||
    /<!--|^\s*(?:```|#\s|以下是(?:本|续|修)|[\[{]"(?:files|summary)")/m.test(prose)
  )
    throw new Error('未收到可直接阅读的正文，已保留原稿。');
  return prose;
}

/** Reject before marking a writing turn successful, including a proposed revision. */
export function trialProse(existing: string) {
  return (message: string) => {
    const prose = proseOnly(message);
    checkModelMarkers(existing, prose);
    return prose;
  };
}

export function assignment(brief: WritingBrief) {
  if (brief.selection) return '只交付下面选段的完整替代文字，保留衔接，不要带出前后文。\n' + brief.selection;
  return brief.mode === 'continue'
    ? '只交付新写正文，从现稿末尾往下写。空稿直接开篇。'
    : '交付整章修改后的完整正文。';
}

const numbered = (text: string, index: number) => '前文 ' + (index + 1) + '\n' + text;

// A source can only support an editorial finding if this particular page
// was supplied. Searching the assembled prompt for a matching string can
// accidentally credit a different page, or the author’s task itself.
export function firstIncludedPage(brief: WritingBrief) {
  let room = 80_000 - brief.references.length - brief.manuscript.length;
  for (let i = brief.history.length - 1; i >= 0; i--) {
    room -= numbered(brief.history[i], i).length;
    if (room < 0) return i + 1;
  }
  return 0;
}

export function rawMaterials(brief: WritingBrief, full = true) {
  return materialsFor(brief, full, studyChapter(brief).text);
}

export function wholeMaterials(brief: WritingBrief) {
  const materials = materialsFor(brief, true, studyChapter(brief).text, true);
  if (materials.length > 220_000)
    throw Error('本章原材料超过 22 万字符，无法通读全稿。未删节或发送。');
  return materials;
}

function materialsFor(brief: WritingBrief, full: boolean, current: string, complete = false) {
  const start = full && !complete ? firstIncludedPage(brief) : 0;
  const prior = full ? brief.history.slice(start).map((page, i) => numbered(page, start + i)) : [];
  if (start) prior.unshift('前 ' + start + ' 篇未整篇附上。未读到的事情保持未知。');
  return [
    '作者要求\n' + brief.intent,
    full && brief.references && '资料\n' + brief.references,
    full && brief.preference && '作者确认的本书写法\n' + brief.preference,
    ...(full ? readingNotes(brief.memories, brief.history) : []),
    ...prior,
    '当前原稿\n' + current,
    brief.selection && '原稿中只许改的选段\n' + brief.selection,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The workshop adds one file heading even for an empty page. It is never a
 * contestant's title. Keep the author's own headings, the exact selection and
 * any extra history. Stored files and the hashes tied to them stay intact. */
export function comparisonPages(brief: WritingBrief, original: string, trial: string, materials: string) {
  const header = studyChapter({ ...brief, manuscript: '' }).text;
  const base = rawMaterials(brief);
  if (!original.startsWith(header) || !trial.startsWith(header) ||
      (materials !== base && !materials.startsWith(base + '\n\n')))
    throw Error('复核的章题或原稿材料与本篇不符，已保留两稿。');
  return {
    original: original.slice(header.length),
    trial: trial.slice(header.length),
    materials: materialsFor(brief, true, brief.manuscript) + materials.slice(base.length),
  };
}

/** The replacement window always comes from the sealed input, never from model instructions. */
export function permittedWindow(brief: WritingBrief, file: FileReadResult) {
  const frame = studyFrame(brief, file.content);
  if (!frame) throw new Error('选段外有变化，无法沿用原来的授权。');
  const { start, end } = frame;
  const quote = file.content.slice(start, end);
  return { filePath: file.path, start, end, hash: file.hash, quote } satisfies Passage;
}

export async function publishProse(
  project: ProjectService,
  brief: WritingBrief,
  target: FileReadResult,
  prose: string,
  step: StudyStep,
  signal: AbortSignal
) {
  const selected = permittedWindow(brief, target);
  const append = brief.mode === 'continue' && !selected.quote;
  const input: AgentRunRequest = {
    role: 'writer',
    adapterId: 'codex',
    objective: brief.intent,
    scope: [target.path],
    completionCriteria: [],
    mode: append ? 'continue' : brief.mode === 'continue' ? 'revise' : brief.mode,
    passage: append ? undefined : selected,
  };
  const replacement =
    brief.mode === 'continue' && !append ? (selected.quote.match(/^\s*/)?.[0] ?? '') + prose : prose;
  let expected = target.hash;
  if (append || replacement !== selected.quote) {
    const prepared = prepareDelivery(input, new Map([[target.path, target]]), {
      summary: step.stage,
      files: [
        { path: target.path, changes: [{ kind: append ? 'append' : 'passage', original: '', replacement }] },
      ],
    });
    expected = hashText(prepared.edits[0].after);
    signal.throwIfAborted();
    await project.publishDelivery(step.task.id, prepared.edits, () => signal.throwIfAborted());
  }
  const saved = await project.readFile(target.path);
  if (saved.hash !== expected || !hasDraftedChapter(saved.content))
    throw new Error('交稿内容和保存版本不一致。');
  step.hash = saved.hash;
  step.text = saved.content;
  step.copy = project.activeManifest.projectId;
  step.copyFolder = basename(project.activeRoot);
  step.localHints = proofHints(saved.content, 'submission').map((row) => row.reason + ' · ' + row.quote);
  return saved;
}
