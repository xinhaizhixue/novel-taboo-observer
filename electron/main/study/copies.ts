import { observeAnswer } from './rejected.js';
import { basename } from 'node:path';
import { memoryNotes } from '../../../src/shared/study-memory.js';
import { decideStory } from '../story.js';
import { AuthorProfileStore } from '../profile.js';
import { earlierFiles } from '../../../src/shared/history-grant.js';
import { studyChapter, studyReading } from '../../../src/shared/writing-study.js';
import { ContextAssembler } from '../context.js';
import type { AgentRunRequest, AgentTaskRecord, Passage } from '../../../src/shared/types.js';
import type { StudyAttempt, StudyItem, StudyStep, WritingBrief } from '../../../src/shared/writing-study.js';
import { hasDraftedChapter } from '../../../src/shared/manuscript.js';
import { proofHints } from '../../../src/shared/proofreading.js';
import { withVariant, withFirstPart, withImaginedPast } from '../agents/writer-variant.js';
import { AgentHub } from '../agents/hub.js';
import type { AgentAdapter } from '../agents/adapter.js';
import { ProjectService } from '../project.js';
import { checkedPath, hashText, uid } from '../utils.js';

export { studyChapter };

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

// A long wait for the draft can follow a very short lookup. Save both starts
// as they happen, without allowing the first save to overwrite the second.
async function waitForDraft(ctx: StudyContext, hub: AgentHub, task: AgentTaskRecord, step: StudyStep) {
  const writing = () => !!task.historyReading && task.calls?.some(call=>call.phase==='写作交付');
  const afterReading = '已查前文，正在写作';
  const recorded = writing();
  await ctx.update(recorded ? afterReading : step.task.calls?.[0]?.phase==='查找前文' ? '正在查找前文' : '正在写作');
  let save: Promise<void> | undefined;
  let failure: { cause: unknown } | undefined;
  const capture = () => {
    if (recorded || save || !writing() || task.state!=='running') return;
    step.task = structuredClone(stepRecord(task));
    save = ctx.update(afterReading).catch(async cause=>{
      failure = { cause };
      await hub.cancelAll().catch(()=>hub.forceStopAll());
    });
  };
  const off = hub.subscribe(event=>{
    if (event.taskId===task.id && event.type==='state') capture();
  });
  try {
    capture(); // The follow-up might have started during the first save.
    await hub.waitForTask(task.id);
  } finally {
    off();
    await save;
  }
  if (failure) throw failure.cause;
}

export async function runStudioWriter(ctx: StudyContext, firstPart?: string, imaginedPast?: string) {
  const {
    base,
    item: { brief },
    attempt,
    adapter,
    signal,
  } = ctx;
  const { project, readPaths, target, passage } = await studyCopy(base, brief);
  const usePreference = !!brief.preference && attempt.method !== 'noPreference' && attempt.method !== 'noNotes';
  const notes = attempt.method === 'noMemory' || attempt.method === 'noNotes'
    ? [] : memoryNotes(brief.memories, brief.history);
  if (brief.preference && usePreference)
    await new AuthorProfileStore(base, project).upsert({ text: brief.preference, status: 'confirmed' });
  for (const { chapter, ...note } of notes) {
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
    followChanges: pages.length > 0 && (!!brief.series || attempt.method === 'traceLookup'),
    passage,
    expectedHashes: { [target.path]: target.hash },
    model: attempt.model,
    reasoningEffort: attempt.effort,
    completionCriteria: ['保留作者明确指定的情节、语气和留白', '只修改本次授权的文字'],
  };
  try {
    if (plan.budget > 28_000 || brief.memories?.length) {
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
      if (brief.memories?.length) {
        // Registering a citation does not guarantee the normal writer will
        // receive it. Check the actual selection, then require AgentHub to
        // reproduce that preview before launching even the first call.
        const pack = input.contextPack;
        const included = pack.items.filter(x=>x.included);
        const profile = included.find(x=>x.kind==='author-profile');
        const selected = included.some(x=>x.kind==='workbench-state') ? pack.storyChoices ?? [] : [];
        if (!!profile!==usePreference || profile?.truncated)
          throw Error('本书偏好与要比较的条件不符，未发送。请核对本次材料。');
        if (selected.length!==notes.length ||
            notes.some(n=>!selected.some(s=>s.subject===n.subject && s.statement===n.statement)))
          throw Error('实际选中的原句记录与试写条件不符，未发送。请在要求里点明相关人物或对象，核对篇目和材料长度。');
        pack.previewed = true;
      }
    }
    await ctx.update(pages.length ? 'Writer · 按需查找前文后写作' : 'Writer · 写作中');
    signal.throwIfAborted();
    const { method } = attempt;
    const task = await hub.runTask(
      method === 'noSkills' || method === 'legacyOutput' || method === 'routes' || method === 'sceneOnly' || method === 'afterward'
        ? withVariant(input, method)
        : firstPart ? withFirstPart(input,firstPart)
        : imaginedPast ? withImaginedPast(input,imaginedPast) : input
    );
    const step: StudyStep = { stage: '初稿', task: structuredClone(stepRecord(task)) };
    attempt.steps.push(step);
    // An interruption should leave a task id and started calls, even before delivery.
    try {
      await waitForDraft(ctx,hub,task,step);
    } catch (cause) {
      await hub.cancelAll().catch(() => hub.forceStopAll());
      await hub.waitForTask(task.id);
      step.task = stepRecord(task);
      throw cause;
    }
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
