import { observeAnswer } from './rejected.js';
import { basename } from 'node:path';
import { memoryNotes } from '../../../src/shared/study-memory.js';
import { decideStory } from '../story.js';
import { AuthorProfileStore } from '../profile.js';
import { earlierFiles } from '../../../src/shared/history-grant.js';
import { studyReading } from '../../../src/shared/writing-study.js';
import { ContextAssembler } from '../context.js';
import type { AgentRunRequest, AgentTaskRecord, Passage } from '../../../src/shared/types.js';
import type { StudyAttempt, StudyItem, StudyStep, WritingBrief } from '../../../src/shared/writing-study.js';
import { hasDraftedChapter } from '../../../src/shared/manuscript.js';
import { proofHints } from '../../../src/shared/proofreading.js';
import { withVariant } from '../agents/writer-variant.js';
import { AgentHub } from '../agents/hub.js';
import type { AgentAdapter } from '../agents/adapter.js';
import { ProjectService } from '../project.js';
import { checkedPath, hashText, uid } from '../utils.js';

export function studyChapter(brief: WritingBrief) {
  const name = brief.history.length ? '第' + (brief.history.length + 1) + '章' : '第一章';
  const header = '# ' + name + '\n\n';
  return { name, path: 'manuscript/' + name + '.md', text: header + brief.manuscript };
}

/** New, independent, inspectable workbench projects. Neither author labels nor model outputs can name files. */
export async function studyCopy(base: string, brief: WritingBrief, initial = studyChapter(brief).text) {
  const project = new ProjectService(uid('study'));
  const root = await checkedPath(base, 'copies/' + uid('book'));
  const chapter = studyChapter(brief);
  const readPaths: string[] = [];
  const files = brief.history.map((content, index) => {
    const path = '第' + (index + 1) + '章.md';
    readPaths.push('manuscript/' + path);
    return { path, content };
  });
  files.push({ path: chapter.name + '.md', content: initial });
  await project.create({ root, title: brief.title, kind: 'novel' }, files);
  if (brief.references) {
    const path = 'canon/本次作品资料.md';
    await project.writeFile(path, brief.references, undefined, true);
    readPaths.push(path);
  }
  const target = await project.readFile(chapter.path);
  if (target.content !== initial) throw new Error('副本和本轮原稿不一致，请核对。');
  let passage: Passage | undefined;
  if (brief.selection) {
    const start = initial.indexOf(brief.selection);
    if (start < 0 || start !== initial.lastIndexOf(brief.selection)) throw new Error('原稿中的选段已改变。');
    passage = {
      filePath: chapter.path,
      start,
      end: start + brief.selection.length,
      quote: brief.selection,
      hash: target.hash,
    };
  }
  return { project, readPaths, target, passage };
}

export function stepRecord(task: AgentTaskRecord): StudyStep['task'] {
  const {
    id,
    role,
    startedAt,
    endedAt,
    state,
    usage,
    calls,
    appliedSkills,
    promptVersion,
    writerFormat,
    promptCharacters,
    inputHash,
    promptDigest,
    historyReading,
    materialSummary,
    contextGaps,
  } = task;
  return {
    id,
    role,
    startedAt,
    endedAt,
    state,
    usage,
    calls,
    appliedSkills,
    promptVersion,
    writerFormat,
    promptCharacters,
    inputHash,
    promptDigest,
    historyReading,
    materialSummary,
    contextGaps,
  };
}

export interface StudyContext {
  base: string;
  item: StudyItem;
  attempt: StudyAttempt;
  adapter: AgentAdapter;
  signal: AbortSignal;
  update(stage: string): Promise<void>;
}

export async function runStudioWriter(ctx: StudyContext) {
  const {
    base,
    item: { brief },
    attempt,
    adapter,
    signal,
  } = ctx;
  const { project, readPaths, target, passage } = await studyCopy(base, brief);
  if (brief.preference && attempt.method !== 'noPreference')
    await new AuthorProfileStore(base, project).upsert({ text: brief.preference, status: 'confirmed' });
  if (attempt.method !== 'noMemory')
    for (const { chapter, ...note } of memoryNotes(brief.memories, brief.history)) {
      const filePath = readPaths[chapter - 1];
      const source = await project.readFile(filePath);
      await decideStory(project, {
        action: 'add',
        projectRoot: project.activeRoot,
        workId: project.activeManifest.activeWorkId,
        draft: { ...note, filePath, sourceHash: source.hash },
      });
    }
  const plan = studyReading(brief);
  const pages =
    plan.ask && attempt.method !== 'noLookup' ? earlierFiles((await project.state()).files, target.path) : [];
  if (pages.length && pages.length !== brief.history.length)
    throw new Error('副本中的前文章节不完整，未发送。');
  const chosen = plan.fitAll ? readPaths : readPaths.filter((file) => !file.startsWith('manuscript/'));
  const response = observeAnswer(adapter);
  const hub = new AgentHub(base, project, [response.observed]);
  const cancel = () => void hub.cancelAll().catch(() => hub.forceStopAll());
  signal.addEventListener('abort', cancel, { once: true });
  const input: AgentRunRequest = {
    adapterId: 'codex',
    role: 'writer',
    mode: brief.mode,
    objective: brief.intent,
    projectRoot: project.activeRoot,
    workId: project.activeManifest.activeWorkId,
    trackIntent: true,
    writePaths: [target.path],
    scope: [target.path],
    readPaths: chosen,
    historyGrant: pages.length ? pages.map(({ filePath, hash }) => ({ filePath, hash })) : undefined,
    passage,
    expectedHashes: { [target.path]: target.hash },
    model: attempt.model,
    reasoningEffort: attempt.effort,
    completionCriteria: ['保留作者明确指定的情节、语气和留白', '只修改本次授权的文字'],
  };
  try {
    if (plan.budget > 28_000) {
      input.contextPack = await new ContextAssembler(project).build({
        role: 'writer',
        mode: brief.mode,
        task: brief.intent,
        filePath: target.path,
        content: target.content,
        passage,
        readPaths: chosen,
        writePaths: input.writePaths,
        budget: plan.budget,
      });
    }
    await ctx.update(pages.length ? 'Writer · 按需查找前文后写作' : 'Writer · 写作中');
    signal.throwIfAborted();
    const { method } = attempt;
    const task = await hub.runTask(
      method === 'noSkills' || method === 'legacyOutput' || method === 'routes'
        ? withVariant(input, method)
        : input
    );
    const step: StudyStep = { stage: '初稿', task: stepRecord(task) };
    attempt.steps.push(step);
    // An interruption should leave a task id and started calls, even before delivery.
    try {
      await ctx.update(pages.length ? 'Writer · 按需查找前文后写作' : 'Writer · 写作中');
    } catch (cause) {
      await hub.cancelAll().catch(() => hub.forceStopAll());
      await hub.waitForTask(task.id);
      throw cause;
    }
    await hub.waitForTask(task.id);
    const record = await hub.record(task.id);
    if (!record) throw new Error('未找到本轮写作回执。');
    step.task = stepRecord(record);
    step.explanation = record.finalMessage;
    const saved = await project.readFile(target.path);
    if (record.state === 'kept' && saved.hash === target.hash && hasDraftedChapter(saved.content)) {
      step.explanation = '建议保留原稿 · ' + (record.finalMessage ?? '');
    } else if (
      record.state !== 'completed' ||
      record.deliveryHashes?.[target.path] !== saved.hash ||
      record.startHashes[target.path] !== target.hash ||
      !hasDraftedChapter(saved.content)
    ) {
      if (record.state === 'failed') step.rejected = response.rejected();
      throw new Error(record.error || '没有收到与本轮原稿和现稿一致的交付，请核对。');
    }
    step.text = saved.content;
    step.hash = saved.hash;
    step.copy = project.activeManifest.projectId;
    step.copyFolder = basename(project.activeRoot);
    step.localHints = proofHints(saved.content, 'submission').map((row) => row.reason + ' · ' + row.quote);
    await ctx.update('已核对初稿与保存版本');
    return step;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export function briefDigest(brief: WritingBrief) {
  return hashText(JSON.stringify(brief));
}
