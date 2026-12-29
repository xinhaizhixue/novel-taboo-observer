import { CAPABILITY_VERSION, readingVersion, selectSkills } from './capabilities.js';
import { historyVersion, trailVersion } from './history-desk.js';
import { reasoningEffortFor } from './invocation.js';
import { focusRanges, isSpotCheck, spotName, spotSchema } from './spot-check.js';
import { readingSchema } from './reading.js';
import { navigationSchema, observerSchema, styleSchema } from './prompts.js';
import { outputSchema, writingFormat } from './writer-output.js';
import { hashText, now } from '../utils.js';
import { imaginedPastOf, variantOf } from './writer-variant.js';
import type { AgentRunRequest, AgentTaskRecord, ObserverRunRequest } from '../../../src/shared/types.js';

export type StructuredResult = 'navigation' | 'reading' | 'style';
interface AttemptInput {
  id: string;
  workId?: string;
  input: AgentRunRequest;
  prompt: string;
  startHashes: Record<string, string>;
  writable: boolean;
  observer?: ObserverRunRequest;
  structured?: StructuredResult;
}

/** Keep the effective model, tools, selection, skills, material summaries and
 * delivery contract in the same plan. No model call or file writes here. */
export function planAttempt({
  id,
  workId,
  input,
  prompt,
  startHashes: persistedStartHashes,
  writable,
  observer,
  structured,
}: AttemptInput) {
  const reasoningEffort =
    input.reasoningEffort ??
    (observer
      ? observer.reviewScope === 'sequence'
        ? 'high'
        : 'medium'
      : reasoningEffortFor(input.role, input.navigationScope));
  const spot = observer && isSpotCheck(observer) ? focusRanges(observer) : undefined;
  const record: AgentTaskRecord = {
    workId,
    factBasis: observer?.contextPack?.factBasis,
    goalBasis: observer?.contextPack?.goalBasis,
    coverage: spot ? observer?.coverage : undefined,
    reviewAfter: input.reviewAfter,
    checkedWriterId: observer?.sourceWriterTaskId,
    observation: observer?.mode,
    readingLens: observer?.lens,
    selectedOnly: observer?.selectedOnly,
    readingQuestion: observer?.mode === 'selection' ? observer.question : undefined,
    readingRange:
      observer?.mode === 'selection' && !observer.coverage && (!observer.sourceWriterTaskId || observer.lens) && spot?.length === 1
        ? { start: spot[0].start, end: spot[0].end }
        : undefined,
    explanationKey: observer?.explanationKey,
    reviewKey: observer?.reviewKey,
    reusedReadingId: observer?.reuseReadingId,
    snapshotHash: observer?.snapshot.hash,
    mode: input.mode,
    readPaths: input.readPaths,
    onlyChapter: input.onlyChapter,
    chapterReplyId: input.chapterReplyId,
    writePaths: input.writePaths,
    revisionNote:
      input.role === 'writer' &&
      input.commentIds?.length &&
      input.revisionNote &&
      input.objective.endsWith('\n' + input.revisionNote)
        ? input.revisionNote
        : undefined,
    readingRef: input.readingRef,
    passage: input.passage,
    keepPassages: input.keepPassages,
    authorReviewId: input.authorReviewId,
    commentIds: input.commentIds,
    parentRunId: input.parentRunId,
    contextId: input.contextPack?.id,
    primaryFile: input.contextPack?.filePath,
    navigationScope: input.navigationScope,
    omittedFactIds: input.contextPack?.omittedFactIds,
    materialChoices: input.contextPack?.items
      .filter(
        (item) =>
          item.kind !== 'author-note' &&
          (item.manual || (input.role === 'memory-curator' && item.kind === 'author-feedback'))
      )
      .map(({ kind, source, included, hash }) => ({ kind, source, included, hash })),
    authorNotes: input.contextPack?.items
      .filter((item) => item.included && item.kind === 'author-note')
      .map((item) => item.content),
    promptVersion: observer
      ? readingVersion(observer)
      : [CAPABILITY_VERSION, input.role === 'memory-curator' && 'preferences-2',
          variantOf(input), imaginedPastOf(input) && 'offstage-1',
          input.twoPart && (input.twoPartFromHash ? 'append-parts-1' : 'opening-1'),
          input.historyGrant && input.briefRepeats === true && 'brief-repeats-1',
          input.historyGrant && (input.followChanges === true ? trailVersion : historyVersion)].filter(Boolean).join('/'),
    promptDigest: input.role === 'writer' || input.role === 'memory-curator' ? hashText(prompt) : undefined,
    inputHash: input.contextPack?.inputHash,
    appliedSkills: observer
      ? spot
        ? [spotName(observer)]
        : observer.reuseReadingId
        ? ['沿用首读', '依据复核']
        : ['独立阅读', '依据复核']
      : selectSkills(input).map((skill) => skill.label),
    materialSummary: [
      ...(observer?.bundle?.sources.map((item) => ({
        title: observer.lens
          ? '仅本章正文'
          : observer.selectedOnly
          ? '只读选段'
          : spot
          ? '局部与前后文'
          : item.referenceOnly
          ? item.filePath === observer.earlierReference ? '对照章' : '邻章参考'
          : '审阅正文',
        source: item.filePath,
        truncated: !!spot && !observer.lens,
        characters: spot
          ? spot.reduce((sum, item) => sum + item.before.length + item.text.length + item.after.length, 0)
          : item.content.length,
        hash: item.hash,
      })) ?? []),
      ...(observer?.explanationEvidence?.map(({ filePath, quote, hash }) => ({
        title: '意见旁证',
        source: filePath,
        characters: quote.length,
        hash,
        truncated: true,
      })) ?? []),
      ...(input.contextPack?.items
        .filter((item) => item.included)
        .map(({ title, source, hash, characters, truncated }) => ({
          title,
          source,
          hash,
          characters,
          truncated,
        })) ?? []),
    ],
    contextGaps: input.contextPack?.gaps,
    contextSources: input.contextPack?.items.filter((item) => item.included).map((item) => item.source),
    promptCharacters: prompt.length,
    writerFormat: input.role === 'writer' ? writingFormat(input) : undefined,
    model: input.model,
    reasoningEffort,
    id,
    adapterId: input.adapterId,
    role: input.role,
    state: 'running',
    objective: input.objective,
    creativeTaskId: input.creativeTaskId,
    scope: input.scope,
    completionCriteria: input.completionCriteria,
    allowNetwork: input.allowNetwork,
    startedAt: now(),
    startHashes: persistedStartHashes,
    changedFiles: [],
  };

  const schema = writable
    ? outputSchema(input)
    : spot
    ? spotSchema(spot.length)
    : observer
    ? observerSchema(observer)
    : structured === 'navigation'
    ? navigationSchema(input.role)
    : structured === 'reading'
    ? readingSchema(input.role)
    : structured === 'style'
    ? styleSchema(input.contextPack)
    : undefined;
  return { record, schema, spot: !!spot };
}
