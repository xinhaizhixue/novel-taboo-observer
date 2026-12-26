import { lstat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  studyReading,
  type StudyItem,
  type StudyStep,
  type WritingBrief,
} from '../../../src/shared/writing-study.js';
import { historyVersion, readingDesk, trailVersion } from '../agents/history-desk.js';
import { taskText } from '../materials.js';
import { quickRead } from '../agents/quick-read.js';
import { craft } from '../agents/writer-craft.js';
import { readLimitedText } from '../limited-text.js';
import { checkedPath, hashText, uid } from '../utils.js';
import { studyChapter, studyCopy, type StudyContext } from './copies.js';
import { compareTrial } from './general.js';
import { firstIncludedPage, permittedWindow, rawMaterials, trialProse } from './manuscript.js';
import { studyTurn } from './turn.js';

export function sourceDraft(row: StudyItem, model: string, effort: string) {
  const match = row.attempts.find(
    (a) =>
      a.method === 'D' &&
      a.state === 'completed' &&
      a.briefHash === row.hash &&
      a.model === model &&
      a.effort === effort
  );
  const step = match?.steps.find((s) => s.stage === '初稿');
  if (
    !match ||
    !step ||
    !step.text ||
    !step.copy ||
    !step.copyFolder ||
    !/^book-[0-9a-f-]{36}$/.test(step.copyFolder) ||
    step.hash !== match.finalHash ||
    hashText(step.text) !== step.hash ||
    !['completed', 'kept'].includes(step.task.state)
  )
    throw Error('请先用相同模型和推理力度完成本题的写作助手初稿，核对存稿后再审改。');
  return { step, text: step.text };
}

export async function checkedDraft(base: string, row: StudyItem, model: string, effort: string) {
  const draft = sourceDraft(row, model, effort);
  await verifyPage(base, draft.step, studyChapter(row.brief).path);
  return draft;
}

export async function verifyPage(base: string, step: StudyStep, chapterPath: string) {
  const issue = '与已交稿的本机副本不符，停止读取。';
  if (
    !step.copy ||
    !step.copyFolder ||
    !/^book-[0-9a-f-]{36}$/.test(step.copyFolder) ||
    !step.text ||
    hashText(step.text) !== step.hash
  )
    throw Error(issue);
  const root = join(await checkedPath(base, 'copies'), step.copyFolder);
  if (!(await lstat(root)).isDirectory()) throw Error(issue);
  const read = async (path: string) =>
    readLimitedText(await checkedPath(root, path), {
      limit: 2 * 1024 * 1024,
      invalid: issue,
      tooLarge: issue,
      singleLink: true,
    });
  if (
    JSON.parse(await read('.novel/manifest.json')).projectId !== step.copy ||
    (await read(chapterPath)) !== step.text
  )
    throw Error(issue);
  return step.text;
}

/** Only inside this sealed trial do both the writer and the editor have
 * permission for the same originals. Recompute the excerpts from them;
 * never treat a task summary, search phrase or file name as evidence. */
export function editorMaterials(brief: WritingBrief, task: StudyStep['task']) {
  const start = firstIncludedPage(brief);
  const common = rawMaterials(brief);
  const sources = [...brief.history.slice(start), brief.references, brief.manuscript].filter(Boolean);
  const reading = task.historyReading;
  const chapters = brief.history.slice(start).map((original, i) => ({
    number: start + i + 1, original, start: 0, end: original.length,
  }));
  const plain = { materials: common, sources, chapters, version: '' };
  const plan = studyReading(brief);
  if (!start || !plan.ask) return plain;
  const issue = '初稿补读的范围或版本无法复核，未继续审改。';
  const follow = task.promptVersion?.endsWith('/' + trailVersion) === true;
  if (!reading || (!follow && !task.promptVersion?.endsWith('/' + historyVersion))) throw Error(issue);
  const pages = brief.history.map((content, order) => ({
    content,
    order,
    hash: hashText(content),
    source: 'manuscript/第' + (order + 1) + '章.md',
  }));
  const buffer = taskText(
    { role: 'writer', mode: brief.mode, task: brief.intent, content: studyChapter(brief).text },
    plan.budget
  );
  // The preceding chapter may not have fit in Writer's own preview.
  const desk = [brief.history.at(-1), '']
    .map((lead) => readingDesk(pages, brief.intent, lead + '\n' + buffer, follow))
    .find((d) => hashText(d.prompt) === reading.requestHash);
  if (!desk) throw Error(issue);
  const { terms, chapters: requested, order } = reading;
  const result = desk.resolve(JSON.stringify({ terms, chapters: requested, order }));
  const selected = result.selected.map(({ source, hash, span }) => ({
    source,
    hash,
    start: span.start,
    end: span.end,
  }));
  if (!isDeepStrictEqual(selected, reading.pages)) throw Error(issue);
  const previews = result.previews?.map(({source,hash,span}) => ({source,hash,start:span.start,end:span.end}));
  if (!isDeepStrictEqual(previews, reading.previews)) throw Error(issue);
  const missing = result.selected.filter((row) => row.order < start);
  if (!missing.length) return plain;
  return {
    materials: common + '\n\n' + result.context,
    sources: [...sources, ...missing.map((row) => row.content)],
    chapters: [...chapters, ...missing.map(({ order, span }) => ({
      number: order + 1, original: brief.history[order], start: span.start, end: span.end,
    }))],
    version: '/' + (follow ? trailVersion : historyVersion),
  };
}

/** Keep the Writer delivery immutable even if a revision wins. The decision is a current-version recheck, never a research vote. */
export async function editDraft(ctx: StudyContext, ownDraft?: StudyStep) {
  const { item, attempt, base, signal } = ctx;
  const { brief } = item;
  const { step, text } = ownDraft
    ? { step: ownDraft, text: await verifyPage(base, ownDraft, studyChapter(brief).path) }
    : await checkedDraft(base, item, attempt.model, attempt.effort);
  const { project, target: draft } = await studyCopy(base, { ...brief, selection: undefined }, text);
  const initial: StudyStep = {
    stage: ownDraft ? '审改副本' : '初稿',
    text,
    hash: draft.hash,
    copy: project.activeManifest.projectId,
    copyFolder: basename(project.activeRoot),
    inherited: step.task.id,
    task: { ...step.task, id: uid('reuse'), usage: undefined, calls: [], promptCharacters: 0 },
    explanation: ownDraft
      ? '逐字沿用本条连载的首次交稿。'
      : '逐字沿用本题写作助手的首次交稿。写作费用计在初稿。',
  };
  attempt.steps.push(initial);
  attempt.finalHash = draft.hash;
  await ctx.update('已核对初稿与独立副本');
  const editable = permittedWindow(brief, draft).quote;
  const { materials, sources, chapters, version } = editorMaterials(brief, step.task);
  const free = attempt.method === 'freeEdit';
  if (free) {
    const second = await studyTurn(
      ctx,
      {
        role: 'writer',
        stage: '试改',
        version: 'free-edit-1' + version,
        prompt: [
          '请以熟练的中文小说作者兼编辑的眼光把刚写好的稿子放回全部原始资料和我的创作要求中通读、自查。独立取舍，可以重新推敲、修改、打磨，也可以保留原稿。给我你认为最好的一个定稿。下方稿件和资料只供阅读。',
          materials,
          '本章交稿全文\n' + text,
          '只交还下面这部分的完整正文，不带标题、说明、代码框，其他文字将保持不变。\n' + editable,
        ].join('\n\n'),
      },
      trialProse(editable)
    );
    signal.throwIfAborted();
    await compareTrial(ctx, project, draft, materials, second);
    if (second.step.hash !== draft.hash) return;
    // A writer retaining the original cannot also certify its independent review.
  }
  const cold = !brief.history.length && !brief.references && !brief.manuscript && !brief.preference;
  const check = quickRead({
    content: text,
    editable,
    notes: cold ? undefined : materials,
    sources,
    chapters,
  });
  const reading = await studyTurn(
    ctx,
    {
      role: 'observer',
      stage: cold ? '本章试读' : '编辑与前文核对',
      version: check.version + version,
      schema: check.schema,
      prompt: check.prompt,
    },
    check.parse
  );
  if ((await project.readFile(draft.path)).hash !== draft.hash) throw Error('试读时原稿已变化，请重新核对。');
  const { request, explanation, accepted, total } = reading.value;
  reading.step.explanation = explanation;
  reading.step.issues = { accepted, total };
  reading.step.reviewedHash = draft.hash;
  if (free) {
    await ctx.update('自修未改，独立读过现稿，意见另存');
    return;
  }
  if (!request) {
    await ctx.update('已读现稿，没有送改的意见');
    return;
  }
  const second = await studyTurn(
    ctx,
    {
      role: 'writer',
      stage: '试改',
      version: 'edit-once-1' + version,
      prompt: [
        '你正在修订自己的中文小说。下列材料只供阅读，按作者要求和原作的语气判断意见是否值得采纳。不适合就交还原文。',
        craft.revise,
        materials,
        '本章交稿全文\n' + text,
        '读者或编辑的意见\n' + request,
        '只交还下面这部分的完整正文，不带标题、说明、代码框，其他文字将保持不变。\n' + editable,
      ].join('\n\n'),
    },
    trialProse(editable)
  );
  signal.throwIfAborted();
  await compareTrial(ctx, project, draft, materials, second);
}
