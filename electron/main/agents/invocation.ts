import {
  excerptOfReply,
  readsManuscript,
  isReadingDepth,
  readingDepthFor,
} from '../../../src/shared/reading-ref.js';
import { checkKeptLines } from '../../../src/shared/kept-lines.js';
import { comparisonPath } from '../../../src/shared/review-selection.js';
import { adviceLabel } from '../../../src/shared/attempts.js';
import { defaultDeliveryCheck, deliveryReview } from '../../../src/shared/review-policy.js';
import type {
  AgentTaskRecord,
  AgentRunRequest,
  ContextPack,
  PreviewIntent,
  InvocationPreview,
  Settings,
} from '../../../src/shared/types.js';
import { selectSkills, CAPABILITY_VERSION } from './capabilities.js';
import { hashText } from '../utils.js';
import { writingFormat } from './writer-output.js';

export function reasoningEffortFor(
  role: AgentTaskRecord['role'],
  plan?: AgentRunRequest['navigationScope']
): 'low' | 'medium' | 'high' {
  if (readsManuscript(role)) return readingDepthFor(role);
  if (['observer', 'memory-curator'].includes(role)) return 'low';
  if (role === 'navigator' || (role === 'architect' && plan !== 'work')) return 'medium';
  if (['writer', 'researcher', 'release-assistant'].includes(role)) return 'medium';
  return 'high';
}

/** The same defaults must drive the inspected preview and the actual adapter. */
export function configuredTask(input: AgentRunRequest, settings: Settings, files: number): AgentRunRequest {
  if (input.mode === 'baseline' && !settings.evaluation.enabled) throw new Error('请先在设置里开启写作对照。');
  if (
    readsManuscript(input.role) &&
    input.reasoningEffort !== undefined &&
    !isReadingDepth(input.reasoningEffort)
  )
    throw new Error('请重新选择本次阅读深度。');
  const check =
    input.mode === 'baseline'
      ? 'manual'
      : input.checkAfter ?? defaultDeliveryCheck(settings.review, input, files);
  if (!['manual', 'changes', 'reader', 'full'].includes(check) ||
      ((check === 'changes' || check === 'reader') && files !== 1))
    throw new Error('片段检查和读者试读只适用于单章任务，请重新选择。');
  const reviewAfter = input.role === 'writer' ? deliveryReview(settings, check) : undefined;
  if (input.reviewReferenceHash !== undefined || input.reviewReferencePath !== undefined) {
    const hash = input.reviewReferenceHash;
    const path = comparisonPath(input.readPaths, input.reviewReferencePath);
    const pack = input.contextPack;
    if (!reviewAfter || check !== 'full' || files !== 1 || input.onlyChapter ||
        typeof hash !== 'string' || !hash || !path ||
        !path.startsWith('manuscript/') || input.scope.includes(path) ||
        !pack || comparisonPath(pack.readPaths, input.reviewReferencePath) !== path ||
        !pack.items.some(row => row.kind === 'manuscript' && row.source === path && row.included &&
          row.hash === hash && row.truncated === false && row.content.trim()) ||
        pack.items.some(row => row.kind === 'manuscript' && row.source === path && !row.included))
      throw new Error('本次整章精读需要一份完整的只读对照章。请核对版本与材料，或取消对照。');
    reviewAfter.referenceHash = hash;
    if (input.reviewReferencePath !== undefined) reviewAfter.referencePath = path;
  }
  return {
    ...input,
    reviewAfter,
    navigationPreferences: settings.navigator,
    ...(input.adapterId === 'codex'
      ? {
          model: input.model || settings.agents.codexWriterModel || undefined,
          reasoningEffort:
            input.reasoningEffort || (input.role === 'writer' ? settings.agents.writerReasoning : undefined),
        }
      : {}),
  };
}

export function previousSummary(
  parent: AgentTaskRecord,
  input: Pick<
    AgentRunRequest,
    | 'mode'
    | 'role'
    | 'authorReviewId'
    | 'writePaths'
    | 'readPaths'
    | 'contextPack'
    | 'passage'
    | 'chapterReplyId'
    | 'parentRunId'
  >,
  original?: AgentTaskRecord
) {
  if (input.chapterReplyId) {
    const pack = input.contextPack;
    const retry = ['failed', 'cancelled', 'interrupted'].includes(parent.state);
    const reply = retry ? original : parent;
    if (
      !pack?.onlyChapter ||
      !parent.onlyChapter ||
      parent.id !== input.parentRunId ||
      (retry && parent.chapterReplyId !== input.chapterReplyId) ||
      !reply ||
      reply.id !== input.chapterReplyId ||
      !reply.onlyChapter ||
      !readsManuscript(input.role) ||
      input.role !== reply.role ||
      reply.state !== 'completed' ||
      !reply.finalMessage?.trim() ||
      !pack.workId ||
      pack.workId !== reply.workId ||
      reply.retiredScope ||
      reply.removedFiles?.length ||
      reply.allowNetwork ||
      reply.primaryFile !== pack.filePath ||
      reply.scope.length !== 1 ||
      reply.scope[0] !== pack.filePath ||
      reply.writePaths?.length ||
      reply.readPaths?.length ||
      input.passage ||
      input.writePaths?.length ||
      input.readPaths?.length
    )
      throw new Error('无法核对上轮摘要的来源，请取消带入摘要或从原文重新提问。');
    const draft = pack.items.find(
      (item) => item.kind === 'current-buffer' && item.source === pack.filePath && item.included
    );
    const prior = reply.materialSummary?.find((item) => item.source === pack.filePath);
    if (!draft?.hash || !prior?.hash || prior.truncated || draft.truncated || draft.hash !== prior.hash)
      throw new Error('本章较上轮有变化，请取消带入上轮摘要，按当前稿重新提问。');
    return excerptOfReply(reply);
  }
  if (
    parent.onlyChapter ||
    (parent.state !== 'completed' && !adviceLabel(parent.state)) ||
    input.contextPack?.onlyChapter ||
    input.mode === 'baseline' ||
    input.role === 'memory-curator'
  )
    return;
  // Do not bring back excluded material through free text. Advice and
  // clarification replies still belong to their original scope.
  const material = input.contextPack;
  if (
    input.passage ||
    material?.omittedFactIds?.length ||
    material?.items.some((item) => item.manual && !item.included) ||
    parent.writePaths?.some((path) => !input.writePaths?.includes(path)) ||
    parent.readPaths?.some((path) => !input.readPaths?.includes(path))
  )
    return;
  // After delivery the current manuscript is the source of truth. An
  // earlier batch can contain obsolete quotes, optional fixes and private
  // requirements for other chapters that this turn did not select.
  if (
    input.role === 'writer' &&
    parent.state === 'completed' &&
    (input.authorReviewId || parent.authorReviewId || parent.commentIds?.length || parent.mode === 'revise')
  )
    return;
  return { objective: parent.objective.slice(0, 900), summary: parent.finalMessage?.slice(0, 800) };
}

export function previewFor(
  pack: ContextPack,
  intent: PreviewIntent,
  settings: Settings,
  parent?: AgentTaskRecord,
  original?: AgentTaskRecord
) {
  if (intent.chapterReplyId && !parent) throw new Error('上轮摘要已失效，请重新发起。');
  if (parent?.onlyChapter && !pack.onlyChapter) throw new Error('单章追问不能扩大阅读范围，请另起一项任务。');
  if (!pack.role) throw new Error('请选择写作方式。');
  const { adapterId, checkAfter, revisionNote, commentIds, navigationScope, parentRunId, completionCriteria } =
    intent;
  const input: AgentRunRequest = {
    adapterId,
    reasoningEffort: readsManuscript(pack.role) ? intent.reasoningEffort : undefined,
    creativeTaskId: intent.creativeTaskId,
    readingRef: intent.readingRef,
    authorReviewId: intent.authorReviewId,
    keepPassages: intent.keepPassages,
    checkAfter,
    reviewReferenceHash: intent.reviewReferenceHash,
    reviewReferencePath: intent.reviewReferencePath,
    revisionNote,
    commentIds,
    navigationScope,
    parentRunId,
    chapterReplyId: intent.chapterReplyId,
    completionCriteria,
    role: pack.role,
    onlyChapter: pack.onlyChapter,
    mode: pack.mode,
    objective: pack.task,
    contextPack: pack,
    writePaths: pack.writePaths,
    readPaths: pack.readPaths,
    scope: pack.writePaths ?? [],
    passage: pack.passage,
  };
  if (parent) input.priorRound = previousSummary(parent, input, original);
  return invocationPreview(configuredTask(input, settings, input.scope.length));
}

export function criteriaFor(input: AgentRunRequest) {
  if (input.onlyChapter || input.mode === 'baseline' || input.role === 'memory-curator' || input.allowNetwork)
    return [];
  return [...new Set(input.completionCriteria)].filter((item) => item.trim() && item !== input.objective);
}

export function invocationPreview(input: AgentRunRequest): InvocationPreview {
  const { adapterId, checkAfter, revisionNote, commentIds, navigationScope, parentRunId, completionCriteria } =
    input;
  checkKeptLines(input, input.writePaths ?? input.scope);
  const skills = selectSkills(input);
  const writerFormat=input.role==='writer'?writingFormat(input):undefined;
  const effort = input.reasoningEffort ?? reasoningEffortFor(input.role, navigationScope);
  const criteria = criteriaFor(input);
  const previous = input.priorRound;
  const after = input.reviewAfter;
  const signature = hashText(
    JSON.stringify([
      CAPABILITY_VERSION,
      writerFormat,
      input.role,
      input.onlyChapter,
      input.mode,
      adapterId,
      input.model,
      effort,
      after?.check === 'manual' ? 'manual' : after,
      criteria,
      previous?.objective,
      previous?.summary,
      input.chapterReplyId,
      parentRunId,
      input.creativeTaskId,
      input.authorReviewId,
      input.readingRef,
      commentIds,
      input.keepPassages?.map((row) => [row.filePath, row.hash, row.start, row.end, row.quote]),
      skills,
    ])
  );
  return {
    intent: {
      reasoningEffort: readsManuscript(input.role) ? effort : undefined,
      creativeTaskId: input.creativeTaskId,
      readingRef: input.readingRef,
      authorReviewId: input.authorReviewId,
      keepPassages: input.keepPassages,
      adapterId,
      checkAfter,
      reviewReferenceHash: input.reviewReferenceHash,
      reviewReferencePath: input.reviewReferencePath,
      revisionNote,
      commentIds,
      navigationScope,
      parentRunId,
      chapterReplyId: input.chapterReplyId,
      completionCriteria,
    },
    signature,
    writerFormat,
    version: CAPABILITY_VERSION,
    model: input.model,
    effort,
    after,
    criteria,
    previous,
    methods: skills.map(({ label, text }) => ({
      label,
      guidance: ['writer', 'editor', 'style-coach', 'canon-keeper'].includes(input.role) ? text : undefined,
    })),
  };
}
