import { readingQuestion } from '../../../src/shared/reading-question.js';
import { reusableReading, sameDraftQuestions, sameReadingScope } from '../../../src/shared/reused-reading.js';
import { matchesSavedReading } from '../reading-recovery.js';
import { bindExplanation } from './explanation.js';
import { writerComparison } from './writer-comparison.js';
import { observerPrompt } from './prompts.js';
import {
  isSpotCheck,
  priorReading,
  reviewFingerprint,
  spotBundle,
  spotName,
  spotPrompt,
} from './spot-check.js';
import { bindingMaterial, latestReadingByChapter, readingPaths } from '../../../src/shared/review-state.js';
import { commentVersion } from '../../../src/shared/comment-decisions.js';
import { checkedComparisonQuestions, checkedRechecks, MAX_RECHECKS, reviewTargets } from '../../../src/shared/recheck.js';
import { canCompareChapter, originalComparison } from '../../../src/shared/review-selection.js';
import { chapterPositions, continuousGroup, excludedChapters } from '../../../src/shared/review-plan.js';
import { hasDraftedChapter } from '../../../src/shared/manuscript.js';
import { belongsToWork } from '../../../src/shared/work-scope.js';
import type { AgentRunRequest, AgentTaskRecord, ObserverRunRequest } from '../../../src/shared/types.js';
import { authorGuidance } from '../author-guidance.js';
import { buildReviewBundle, coldReadingGaps } from '../literary-review.js';
import { prepareAuthorMaterials, type CheckAuthorMaterials } from './author-materials.js';
import type { ProjectService } from '../project.js';
import { hashText, now, uid } from '../utils.js';
import type { Launch } from './launches.js';

type ReadingPlan =
  | { cached: AgentTaskRecord }
  | { run: AgentRunRequest; input: ObserverRunRequest; prompt: string; checkMaterials?: CheckAuthorMaterials };

/** Owns the evidence in an isolated reading. The hub only starts processes,
 * records their lifecycle and decides when to revalidate the selected inputs. */
export class ReviewInput {
  constructor(
    private readonly appData: string,
    private readonly project: ProjectService,
    private readonly draftFor: (path: string) => string | undefined
  ) {}
  async prepare(input: ObserverRunRequest, launch: Launch): Promise<ReadingPlan> {
    if (
      !input.snapshot.filePath.startsWith('manuscript/') ||
      !belongsToWork(this.project.activeManifest, input.snapshot.filePath)
    )
      throw new Error('请选择当前作品的正文。');
    input = {
      ...input,
      snapshot: { ...input.snapshot, referenceOnly: false, createdAt: now() },
      quoteNormalizations: [],
      alignmentPaths: undefined,
      bundle: undefined,
      reportId: undefined,
      reviewKey: undefined,
      explanationKey: undefined,
      explanationEvidence: undefined,
      recheckTargets: undefined,
      writingRequirements: undefined,
      writingComparison: undefined,
      coldReading: undefined,
    };
    if (input.lens !== undefined && input.mode !== 'selection') throw new Error('当前试读方式只适用于单章。');
    if (input.recheckPins !== undefined && input.mode !== 'review') throw new Error('只可在复查中选取原意见。');
    if (input.comparisonQuestions !== undefined && !input.earlierReference)
      throw new Error('仅在选择对照章时可一并核对本稿的意见。');
    if (
      input.reuseReadingId !== undefined &&
      (typeof input.reuseReadingId !== 'string' ||
        !input.reuseReadingId ||
        input.mode !== 'manual' ||
        input.force !== true ||
        !input.expectedHashes ||
        input.batchId ||
        input.commentId)
    )
      throw new Error('请从原报告明确选择沿用首读，本次未调用助手。');
    if (input.earlierReference !== undefined && (!canCompareChapter(input) || isSpotCheck(input)))
      throw new Error('只能在本章精读时选择较早的对照章。');
    if (isSpotCheck(input)) return this.prepareSpotCheck(input, launch);
    const bundle = await buildReviewBundle(this.project, input);
    const state = await this.project.state();
    if (bundle.scope === 'sequence') {
      const positions = chapterPositions(state.files);
      if (
        bundle.omittedPaths.length ||
        !continuousGroup(bundle.requestedPaths, positions) ||
        bundle.requestedPaths.length < 2
      )
        throw new Error('连读的章节不再连续、内容不完整或超出上限。请重新选择范围，本次没有调用模型。');
    }
    const sameDraft = new Set(checkedComparisonQuestions(input, state));
    if (input.reuseReadingId) {
      const previous = state.reviews?.find((row) => row.id === input.reuseReadingId);
      const reader = state.agentTasks.find((row) => row.id === previous?.taskId);
      const latest = latestReadingByChapter(state.reviews ?? []);
      if (
        !previous ||
        readingPaths(previous).some((path) => latest.get(path)?.id !== previous.id) ||
        !reusableReading(previous, reader, state.manifest.activeWorkId) ||
        !matchesSavedReading(previous, reader) ||
        !sameReadingScope(previous, {
          ...bundle,
          primaryFile: input.snapshot.filePath,
          earlierReference: input.earlierReference,
          sourceWriterTaskId: input.sourceWriterTaskId,
        }) ||
        coldReadingGaps(previous.coldReading!, bundle.sources, previous.windowing).length
      )
        throw new Error('首读记录、正文或范围已经变化，无法沿用。请核对后重新精读，本次未调用助手。');
      input.coldReading = previous.coldReading;
      for (const note of sameDraftQuestions(previous, state.comments)) sameDraft.add(note.id);
    }
    const pinned = checkedRechecks(input, state);
    // An explicit recheck can follow a change in a different chapter.
    // Infer this from the verified manuscript, never the client's label.
    for (const note of pinned ?? []) {
      if (note.anchor.snapshotHash === input.snapshot.hash) sameDraft.add(note.id);
    }
    if (input.mode === 'review' && input.earlierReference !== undefined) {
      const extra = input.earlierReference;
      const original = pinned?.length === 1 && originalComparison(pinned[0], state);
      if (!original || original.earlierReference !== extra ||
          input.referenceHashes?.[extra] !== original.referenceHashes[extra] ||
          input.snapshot.hash !== original.expectedHashes[input.snapshot.filePath])
        throw new Error('原意见的对照章或正文已变，请重新核对。本次没有调用助手。');
    }
    if (input.mode === 'review' && (input.commentId || pinned) && !input.sourceWriterTaskId) {
      const sources = new Map(state.reviews?.map((report) => [report.taskId, report.sourceWriterTaskId]));
      const origins = pinned ?? state.comments.filter((comment) => comment.id === input.commentId);
      const writers = new Set(origins.map((note) => note.taskId && sources.get(note.taskId)));
      const [writer] = writers;
      if (
        writers.size === 1 &&
        writer &&
        state.agentTasks.some((run) => run.id === writer && run.changedFiles.includes(input.snapshot.filePath))
      )
        input.sourceWriterTaskId = writer;
    }
    let linkedWriter: AgentTaskRecord | undefined;
    if (input.sourceWriterTaskId) {
      const writer = state.agentTasks.find((run) => run.id === input.sourceWriterTaskId);
      const paths = bundle.sources.filter(
        (source) => !source.referenceOnly && writer?.changedFiles.includes(source.filePath)
      );
      if (!paths.length || writer?.role !== 'writer' || writer.state !== 'completed')
        throw new Error('本次写作与选中稿件不匹配，请重新选择。');
      linkedWriter = writer;
      const excluded = excludedChapters(writer);
      if (input.earlierReference && excluded.has(input.earlierReference))
        throw new Error('写作时已排除这份正文，请重新选择对照章。本次没有调用助手。');
      if (bundle.sources.some((row) => !row.referenceOnly && excluded.has(row.filePath)))
        throw new Error('连读范围包含这次写作排除的章节。未调用模型，请在审改中独立选择连读范围。');
      if (excluded.size) {
        bundle.sources = bundle.sources.filter((row) => !row.referenceOnly || !excluded.has(row.filePath));
        bundle.requestedPaths = bundle.requestedPaths.filter((path) => !excluded.has(path));
        bundle.characters = bundle.sources.reduce((total, row) => total + row.content.length, 0);
        if (input.referenceHashes)
          input.referenceHashes = Object.fromEntries(
            Object.entries(input.referenceHashes).filter(([file]) => !excluded.has(file))
          );
      }
      input.alignmentPaths = paths.map((source) => source.filePath);
      input = {
        ...input,
        writingRequirements: `${writer.objective}\n完成条件：${[
          ...writer.completionCriteria,
          ...(writer.authorNotes ?? []),
        ].join('。')}`,
        writingComparison: await writerComparison(this.appData, this.project, writer, paths, bundle),
      };
    }
    const selected =
      pinned?.map((row) => row.id) ??
      (input.commentId
        ? [input.commentId]
        : state.agentTasks.find((item) => item.id === input.sourceWriterTaskId)?.commentIds ?? []);
    input.recheckTargets = reviewTargets(state.comments, bundle.sources, selected);
    if (sameDraft.size) {
      // Preserve implicit cross-version targets too. A nonempty explicit
      // list passed directly to reviewTargets would otherwise replace them.
      const ids = new Set([...input.recheckTargets.map((row) => row.commentId), ...sameDraft]);
      if (input.comparisonQuestions && ids.size > MAX_RECHECKS)
        throw new Error('待核对的意见超过 ' + MAX_RECHECKS + ' 条。请先处理其中几条，或取消一并核对。');
      input.recheckTargets = reviewTargets(state.comments, bundle.sources, [...ids]).map((row) =>
        sameDraft.has(row.commentId) ? { ...row, sameDraft: true } : row
      );
      if (input.recheckTargets.length !== ids.size) throw new Error('首读意见有变化，请重新核对。');
    }
    if (pinned && pinned.length !== input.recheckTargets.length) throw new Error('本轮意见与当前稿件不匹配。');
    if (input.mode === 'review' && !input.recheckTargets.length)
      throw new Error('该意见不属于当前章节，或作者已经处理。');
    // Rebuild evidence in the trusted backend; never trust caller-supplied coverage.
    input = { ...input, bundle, reportId: input.mode === 'explain' ? undefined : uid('review') };
    if (
      input.contextPack?.projectId &&
      (input.contextPack.projectId !== state.manifest.projectId ||
        input.contextPack.workId !== state.manifest.activeWorkId)
    )
      throw new Error('原审阅材料来自其他作品，请重新选择。');
    const { pack, checkMaterials } = await prepareAuthorMaterials(
      this.project,
      {
        task:
          input.contextPack?.task ||
          (input.recheckTargets?.length
            ? '逐条复查 ' +
              input.recheckTargets
                .map((row) => row.summary)
                .join(' / ')
                .slice(0, 1200)
            : '逐项精读文字连贯、对话承接、语言自然度、主角选择、节奏与事实连续性'),
        role: 'observer',
        filePath: input.snapshot.filePath,
        content: input.snapshot.content,
        budget: 20_000,
      },
      input.contextPack,
      {
        writer: linkedWriter,
        chapters: bundle.sources.filter((item) => !item.referenceOnly).map((item) => item.filePath),
        sources: bundle.sources,
      }
    );
    input.contextPack = pack;
    if (input.contextPack) {
      const items = input.contextPack.items.filter(
        (item) => !['manuscript', 'current-buffer'].includes(item.kind)
      );
      input.contextPack = {
        ...input.contextPack,
        items,
        characters: items.filter((item) => item.included).reduce((sum, item) => sum + item.characters, 0),
      };
    }
    input.reviewKey = reviewFingerprint(input, bundle);
    await this.checkSelectedFiles(input);
    launch.check();
    await checkMaterials?.();
    const previous = priorReading(input, state, input.reviewKey);
    if (previous) return { cached: previous };
    const run: AgentRunRequest = {
      model: input.model,
      reasoningEffort: input.reasoningEffort,
      adapterId: input.adapterId,
      role: 'observer',
      commentIds: input.recheckTargets?.map((target) => target.commentId),
      objective: `${input.bundle!.scope === 'sequence' ? '联合审阅' : '逐项精读'} ${input.snapshot.filePath}`,
      scope: input.bundle!.sources.map((source) => source.filePath),
      completionCriteria: ['完成六个维度的有证据审阅；缺项、失效或未定位意见不能宣布通过'],
      contextPack: input.contextPack,
    };
    return { run, input, prompt: observerPrompt(input), checkMaterials };
  }

  private async prepareSpotCheck(input: ObserverRunRequest, launch: Launch): Promise<ReadingPlan> {
    const delivery = input.lens === 'reader' && !!input.sourceWriterTaskId;
    input = { ...input, question: readingQuestion(delivery ? { ...input, sourceWriterTaskId: undefined } : input) };
    const { snapshot } = input;
    if (hashText(snapshot.content) !== snapshot.hash || !hasDraftedChapter(snapshot.content))
      throw new Error('请在当前正文里选择要检查的段落。');
    const state = await this.project.state();
    if (!state.files.some((file) => file.category === 'manuscript' && file.path === snapshot.filePath))
      throw new Error('这篇稿件不在当前作品中。');
    if (delivery) {
      const source = state.agentTasks.find((record) => record.id === input.sourceWriterTaskId);
      if (source?.role !== 'writer' || source.state !== 'completed' || source.reviewAfter?.check !== 'reader' ||
          source.changedFiles.length !== 1 || source.changedFiles[0] !== snapshot.filePath ||
          source.deliveryHashes?.[snapshot.filePath] !== snapshot.hash ||
          input.expectedHashes?.[snapshot.filePath] !== snapshot.hash)
        throw Error('试读与本次交稿的版本不符，请核对。');
    }
    if (input.mode === 'explain') {
      const note = state.comments.find((row) => row.id === input.commentId);
      input = { ...input, ...bindExplanation(input, note, state.reviews) };
    }
    if (input.mode === 'automatic' && !snapshot.selection)
      snapshot.selection = { start: Math.max(0, snapshot.content.length - 2200), end: snapshot.content.length };
    const bundle = spotBundle(input.snapshot);
    input = { ...input, bundle, contextPack: undefined, recheckTargets: [], reportId: undefined };
    input.reviewKey = reviewFingerprint(input, bundle);
    await this.checkSelectedFiles(input);
    launch.check();
    const prior = priorReading(input, state, input.reviewKey);
    if (prior) return { cached: prior };
    const run: AgentRunRequest = {
      adapterId: input.adapterId,
      role: 'observer',
      objective: spotName(input),
      scope: [snapshot.filePath],
      commentIds: input.mode === 'explain' && input.commentId ? [input.commentId] : undefined,
      completionCriteria: [],
      model: input.model,
      reasoningEffort: input.mode === 'automatic' ? 'low' : input.reasoningEffort ?? 'medium',
    };
    return { run, input, prompt: spotPrompt(input) };
  }

  checkReadingGroup(input: ObserverRunRequest, disk?: Record<string, string>) {
    for (const row of input.explanationEvidence ?? []) {
      if (this.draftFor(row.filePath) !== undefined || (disk && disk[row.filePath] !== row.hash))
        throw new Error('意见所引的原文有改动。请保存后重新核对。');
    }
    for (const row of input.contextPack?.items ?? []) {
      if (!row.included || !row.hash || !bindingMaterial(row.source)) continue;
      const profile = row.kind === 'author-profile';
      const draft = profile ? undefined : this.draftFor(row.source);
      if (
        profile
          ? authorGuidance(this.project.activeManifest, input.contextPack?.preferenceTargets).hash !== row.hash
          : (draft !== undefined && hashText(draft) !== row.hash) || (disk && disk[row.source] !== row.hash)
      )
        throw new Error('本次审阅使用的设定或作者约定有变化，请核对并保存后重新审阅。');
    }
    // The first call, including a freehand selection or a dirty draft, must
    // still match what the author saw. A pin additionally binds both passes.
    if (!input.coldReading && disk) {
      for (const row of input.bundle?.sources ?? []) {
        const draft = this.draftFor(row.filePath);
        const hash = draft === undefined ? disk[row.filePath] : hashText(draft);
        if (hash !== row.hash)
          throw new Error('正文或参考章节已经改动。请按当前版本重新检查，未发起本轮阅读。');
      }
    }
    if (!input.expectedHashes) return;
    const sources = input.bundle?.sources ?? [];
    for (const reference of [false, true]) {
      const expected = reference ? input.referenceHashes : input.expectedHashes;
      if (!expected) continue;
      const rows = sources.filter((row) => !!row.referenceOnly === reference);
      if (
        (!reference && !rows.length) ||
        rows.length !== Object.keys(expected).length ||
        rows.some(
          (row) =>
            expected[row.filePath] !== row.hash ||
            this.draftFor(row.filePath) !== undefined ||
            (disk && disk[row.filePath] !== row.hash)
        )
      )
        throw new Error('正文或参考章节已经改动。请保存并重新选择要读的章节，本次不再继续审阅旧稿。');
    }
  }

  async checkSelectedFiles(input: ObserverRunRequest, beforeCall = false) {
    if (beforeCall && (input.explanationKey || input.recheckTargets?.length)) {
      const state = await this.project.state();
      if (input.recheckPins) checkedRechecks({ ...input, sourceWriterTaskId: undefined }, state);
      const notes = new Map(state.comments.map((row) => [row.id, row]));
      if (input.explanationKey) bindExplanation(input, notes.get(input.commentId!), state.reviews);
      for (const target of input.recheckTargets ?? []) {
        const note = notes.get(target.commentId);
        if (!note || note.anchor.filePath !== target.filePath || commentVersion(note) !== target.version)
          throw new Error('作者对原意见的取舍已有变化，已停止按原要求复查。');
      }
    }
    this.checkReadingGroup(input);
    const paths =
      input.expectedHashes || !input.coldReading ? input.bundle!.sources.map((row) => row.filePath) : [];
    for (const row of input.contextPack?.items ?? []) {
      if (row.included && row.hash && row.kind !== 'author-profile' && bindingMaterial(row.source))
        paths.push(row.source);
    }
    for (const item of input.explanationEvidence ?? [])
      if (!paths.includes(item.filePath)) paths.push(item.filePath);
    if (paths.length) this.checkReadingGroup(input, await this.project.hashFiles(paths));
  }
}
