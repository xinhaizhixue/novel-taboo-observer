import {
  movedSource,
  selectedSources,
  selectionProblems,
  sourceProblemText,
} from '../../src/shared/file-selection.js';
import { readsManuscript } from '../../src/shared/reading-ref.js';
import { linkedReading } from './agents/reading-source.js';
import { goalBasis } from './fact-basis.js';
import { storyMaterials } from './fact-selection.js';
import { feedbackForTask } from './feedback-context.js';
import { memoryContext } from './agents/memory-context.js';
import { sceneDirections, sceneGuidance } from './scene-guidance.js';
import { authorGuidance } from './author-guidance.js';
import { editableFile } from '../../src/shared/work-scope.js';
import path from 'node:path';
import type { ContextPack, ContextRequest, AgentTaskRecord } from '../../src/shared/types.js';
import { ProjectService } from './project.js';
import { hashText, now, uid } from './utils.js';

import { catalogMaterials } from './material-catalogue.js';
import { type MaterialCandidate, allocateMaterials, materialPreview } from './material-budget.js';
import { chapterTargets } from '../../src/shared/preference-scope.js';
import { taskText, materialSignals } from './materials.js';

export interface ReadingScope {
  chapters: readonly string[];
  /** Trusted main-process reading bundle. Never accepted from the renderer. */
  sources?: readonly import('../../src/shared/types.js').AnalysisSnapshot[];
  writer?: Pick<AgentTaskRecord, 'materialChoices' | 'omittedFactIds'>;
}

// The same assembly also runs while checking a returned result. Only
// the caller knows whether a model request has already taken place.
export class SelectedSourceError extends Error {}
export class ContextAssembler {
  constructor(private readonly project: ProjectService, private readonly reading?: ReadingScope) {}

  async build(input: ContextRequest, preferences?: ContextPack): Promise<ContextPack> {
    const budget = Math.min(80_000, Math.max(4_000, input.budget ?? 28_000));
    const state = await this.project.state();
    if (
      input.onlyChapter &&
      (!input.role ||
        !readsManuscript(input.role) ||
        !input.filePath?.startsWith('manuscript/') ||
        input.content === undefined ||
        input.passage ||
        input.mode ||
        input.writePaths?.length ||
        input.readPaths?.length ||
        input.intent?.readingRef)
    )
      throw new Error('只读本章仅适用于单章咨询，请重新选择章节并移除其他参考。');
    const suggestion = linkedReading(state, input);
    if (input.role === 'memory-curator') return memoryContext(state, input, budget, preferences);
    const workId = state.manifest.activeWorkId;
    const projectId = state.manifest.projectId;
    const writes = new Set(input.writePaths || []);
    const reads = new Set(input.readPaths || []);
    for (const file of [...writes, ...reads, ...(input.filePath ? [input.filePath] : [])]) {
      if (!editableFile(state.manifest, file)) throw new Error('上下文包含其他分部的文件，请重新选择。');
    }
    const sourceKeys = selectedSources(input, state.chapterKeys);
    if (input.sourceKeys && movedSource(input.sourceKeys, state.chapterKeys))
      throw new SelectedSourceError('所选原稿或资料已移走。请重新选择文件，同名文件不能沿用上次的选择。');
    if (writes.size || reads.size) {
      const problems = selectionProblems(new Map(state.files.map((file) => [file.path, file])), input);
      for (const [name, problem] of problems) {
        // A detached draft can preview its own supplied text before its first
        // save. It is neither a selectable reference nor a grant. At submission
        // the hub must open the actual target and verify its version.
        if (
          problem === 'missing' &&
          name === input.filePath &&
          input.content !== undefined &&
          !input.sourceKeys &&
          !reads.has(name)
        )
          continue;
        throw new SelectedSourceError(
          sourceProblemText(name.split('/').at(-1)!, problem) + '请核对原件或移除失效选择。'
        );
      }
    }
    const unreadable = state.files.filter((item) => item.unreadable);
    if (unreadable.some((item) => input.filePath === item.path))
      throw new Error('所选文件不可读，请保留原件并转换为 UTF-8 副本。');
    const baseline = input.role === 'writer' && input.mode === 'baseline';
    const local = Boolean(input.passage);
    const buffer = taskText(input, budget);
    const reusable =
      !baseline &&
      preferences &&
      preferences.passage?.start === input.passage?.start &&
      preferences.passage?.end === input.passage?.end &&
      preferences.passage?.hash === input.passage?.hash &&
      JSON.stringify(preferences.readPaths ?? []) === JSON.stringify([...reads]) &&
      preferences.projectId === projectId &&
      preferences.workId === workId &&
      preferences.task === input.task &&
      preferences.role === input.role &&
      !!preferences.onlyChapter === !!input.onlyChapter &&
      preferences.mode === input.mode &&
      preferences.filePath === input.filePath &&
      JSON.stringify(preferences.writePaths ?? []) === JSON.stringify([...writes])
        ? preferences
        : undefined;
    const manual = new Map(
      reusable?.items
        .filter((item) => item.manual && item.kind !== 'author-note')
        .map((item) => [item.kind + ':' + item.source, item.included])
    );
    // Transfer exclusions, never Writer selections, prose, or file authority.
    const linked = input.role === 'observer' ? this.reading?.writer : undefined;
    for (const row of linked?.materialChoices ?? [])
      if (!row.included) manual.set(row.kind + ':' + row.source, false);
    const notes = reusable?.items.filter((item) => item.kind === 'author-note') || [];
    const candidates: MaterialCandidate[] = [];
    if (suggestion) candidates.push(suggestion.item);
    for (const note of notes)
      candidates.push({
        id: note.id,
        kind: 'author-note',
        source: 'author://task-context',
        title: '作者补充',
        reason: '仅用于本轮',
        included: note.included,
        score: 10001,
        manual: true,
        fixed: note.included,
        characters: note.content.length,
        content: note.content,
      });
    if (input.filePath && input.content !== undefined && input.role !== 'observer') {
      candidates.push({
        id: uid('ctx'),
        kind: 'current-buffer',
        hash: hashText(input.content),
        title: (local ? '选段及前后文 · ' : '当前稿 · ') + path.basename(input.filePath),
        source: input.filePath,
        content: buffer,
        truncated: buffer !== input.content,
        reason: local
          ? '只改动所选文字，前后文用于衔接'
          : buffer !== input.content
          ? '本章较长，接写时只提供末尾'
          : '本轮直接使用的文本，包含未保存修改',
        characters: buffer.length,
        included: true,
        score: 10_000,
        fixed: true,
      });
    }
    if (input.onlyChapter) {
      // Only the current buffer and the author's explicit additions may enter
      // this pack. No chapter search, story summaries, style or feedback.
      const excluded =
        reusable?.items
          .filter((item) => item.manual && !item.included && item.kind !== 'author-note')
          .map(({ kind, source }) => ({ kind, source })) ?? [];
      const heldExclusions =
        reusable?.heldExclusions ??
        (excluded.length || reusable?.omittedFactIds?.length
          ? { sources: excluded, factIds: reusable?.omittedFactIds }
          : undefined);
      const items = candidates.map(({ score: _score, fixed: _fixed, ...item }) => item);
      const included = items.filter((row) => row.included);
      const characters = included.reduce((sum, row) => sum + row.content.length, 0);
      if (characters > budget)
        throw new Error(
          '本章和补充超过 ' + budget.toLocaleString() + ' 字符。请减少补充，或在原文里选择一段提问。'
        );
      return {
        projectId,
        workId,
        role: input.role,
        filePath: input.filePath,
        onlyChapter: true,
        sourceKeys,
        heldExclusions,
        writePaths: [],
        readPaths: [],
        task: input.task,
        budget,
        characters,
        id: uid('context'),
        createdAt: now(),
        gaps: [],
        items,
        inputHash: hashText(
          JSON.stringify([
            'chapter',
            sourceKeys,
            projectId,
            workId,
            input.task,
            input.role,
            input.filePath,
            included.map((row) => [row.kind, row.source, hashText(row.content)]),
          ])
        ),
      };
    }
    if (baseline) {
      if (
        writes.size !== 1 ||
        !input.filePath ||
        !writes.has(input.filePath) ||
        reads.size ||
        !candidates.length ||
        local
      )
        throw new Error('通用对照只支持单章接写，请选择一章，移除其他参考。');
      return {
        projectId,
        workId,
        filePath: input.filePath,
        role: input.role,
        mode: input.mode,
        writePaths: [...writes],
        readPaths: [],
        sourceKeys,
        inputHash: hashText(
          JSON.stringify([
            projectId,
            workId,
            input.task,
            input.filePath,
            sourceKeys,
            hashText(input.content || ''),
            budget,
          ])
        ),
        id: uid('context'),
        task: input.task,
        createdAt: now(),
        budget,
        characters: buffer.length,
        gaps: [],
        items: candidates.map(({ score: _score, fixed: _fixed, ...item }) => item),
      };
    }
    const directions = sceneDirections(state, input, this.reading?.chapters);
    const considerGoals = !local && manual.get('workbench-state:.novel/events/') !== false;
    const { match, factRank, firstOccurrence } = materialSignals(
      input,
      notes,
      buffer,
      considerGoals ? directions.goals.map((goal) => goal.title).join(' ') || undefined : undefined
    );
    const catalog = await catalogMaterials({
      project: this.project,
      files: state.files,
      authorNotes: notes.filter((note) => note.included).map((note) => note.content).reverse(),
      input,
      writes,
      reads,
      manual,
      match,
      firstOccurrence,
    });
    const { future, excluded, skippedLater, documents } = catalog;
    candidates.push(...documents);
    const story = storyMaterials({
      facts: state.facts,
      input,
      catalog,
      factRank,
      firstOccurrence,
      reusable,
      authorExclusions: linked?.omittedFactIds,
    });
    const { relevantFacts } = story;
    const preferenceTargets = chapterTargets(directions.targets, state.chapterKeys);
    const guidance = authorGuidance(state.manifest, preferenceTargets);
    const hasConfirmedRules = guidance.active;
    const { scopedComments, feedback } = feedbackForTask(input, state.comments, catalog, buffer, this.reading);
    if (guidance.content) {
      const content = guidance.content;
      candidates.push({
        id: uid('ctx'),
        kind: 'author-profile',
        hash: guidance.hash,
        title: '作者已确认规则',
        source: '.novel/manifest.json',
        content,
        reason: '已确认的作者规则独立于工作台历史保留，候选规则不生效',
        characters: content.length,
        included: false,
        score: 9_100,
      });
    }
    const guidanceForScene = local
      ? undefined
      : sceneGuidance(state, input, scopedComments, (file) => future(file) || excluded(file), directions);
    const labels = [
      guidanceForScene && directions.goals.length && '当前目标',
      (guidanceForScene?.nextTasks.length || guidanceForScene?.blockers.length) && '相关任务',
      story.hasChoices && (local ? '与选段相关的事实' : '故事记录'),
      guidanceForScene?.literaryReviews.length && '审阅观察',
      guidanceForScene?.openComments.length && '待取舍意见',
    ].filter(Boolean);
    if (labels.length) {
      const structured = JSON.stringify({ ...guidanceForScene, relevantFacts });
      candidates.push({
        id: uid('ctx'),
        kind: 'workbench-state',
        title: labels.join('、'),
        source: '.novel/events/',
        content: structured,
        reason: story.reason,
        characters: structured.length,
        included: false,
        score: 90,
      });
    }
    const { available, used, missingFeedback, offeredFacts, reduced, usedState, directionsKept } =
      allocateMaterials({
        feedback,
        candidates,
        budget,
        manual,
        preview: reusable,
        relevantFacts,
      });
    if (suggestion && !suggestion.item.included && !suggestion.item.manual)
      throw new Error('读稿建议未能完整纳入材料，请减少其他参考或从正文另起任务。');
    const gaps =
      local || relevantFacts.length
        ? []
        : state.manuscriptStats.draftedChapterCount
        ? ['尚无匹配的故事记录，以正文为准。']
        : [];
    if (skippedLater) gaps.push('没有主动带入仅提到章号的后文。需要对照时，请在“指定参考章节”里选择。');
    if (reduced) gaps.push(reduced);
    if (guidance.warning) gaps.push(guidance.warning);
    if (unreadable.length) gaps.push(unreadable.length + ' 份稿件或资料不可读，未作为依据。');
    for (const item of available.filter((candidate) => candidate.requested && !candidate.included)) {
      gaps.push(`任务明确引用的 ${item.source} 未能纳入上下文预算，请调整资料选择或缩小任务范围。`);
    }
    for (const item of available.filter((candidate) => candidate.style && !candidate.included)) {
      gaps.push(`材料空间不足，未带入完整作品风格 ${item.source}。可精简风格文件或减少其他材料。`);
    }
    for (const [kind, label] of [
      ['canon', '情节正典'],
      ['planning', '章节规划'],
      ['workbench-state', '当前目标、任务与事实状态'],
    ] as const) {
      const category = available.filter((candidate) => candidate.kind === kind && !candidate.style);
      if (category.length > 0 && category.every((candidate) => !candidate.included)) {
        gaps.push(`材料空间不足，未带入${label}。请核对本轮选择，避免仅凭风格推断情节。`);
      }
    }
    if (
      hasConfirmedRules &&
      manual.get('author-profile:.novel/manifest.json') !== false &&
      !available.some((candidate) => candidate.kind === 'author-profile' && candidate.included)
    ) {
      gaps.push('材料空间不足，未带入作者档案中的已确认风格规则。可精简规则或减少其他材料。');
    }
    if (missingFeedback)
      gaps.push(
        missingFeedback +
          ' 条作者取舍未进入本轮材料。只带入放得下且已列出的完整原句和理由。可减少材料后重新选取。'
      );
    for (const item of candidates) {
      if (item.kind === 'author-note') continue;
      if (item.manual && !item.included) gaps.push('作者已排除 ' + item.title + '，不据此推断既有事实。');
      else if (item.included && item.truncated && item.kind !== 'author-feedback')
        gaps.push(item.source + ' 只提供了节选。');
    }
    const readingBasis = suggestion?.item.included ? suggestion.basis : undefined;
    if (story.voiceBasis && readingBasis && Object.entries(story.voiceBasis)
      .some(([path, hash])=>readingBasis[path] && readingBasis[path]!==hash))
      throw Error('读稿建议和声音范例来自不同版本，请按现稿重新核对。');
    const inputHash = hashText(
      JSON.stringify([
        projectId,
        workId,
        state.continueCard.stage,
        input.task,
        input.role,
        input.mode,
        input.filePath,
        input.passage,
        sourceKeys,
        [...writes],
        [...reads],
        gaps,
        ...(story.voiceBasis ? [story.voiceBasis] : []),
        candidates
          .filter((item) => item.included)
          .map((item) => [
            item.kind,
            item.source,
            state.chapterKeys?.[item.source] ?? item.source,
            item.title,
            item.hash,
            hashText(item.content),
          ]),
      ])
    );
    const items = materialPreview(candidates, available);
    // A group can disappear temporarily when its only cited chapter is
    // deselected. Remember a negative choice without retaining any old text,
    // identifiers supplied by the renderer, or positive authority.
    for (const [kind, source, title] of [
      ['workbench-state', '.novel/events/', local ? '与选段相关的事实' : '目标与故事记录'],
      ['author-feedback', '.novel/events/', '原文上的作者取舍'],
      ['author-profile', '.novel/manifest.json', '作者已确认规则'],
    ]) {
      if (manual.get(kind + ':' + source) !== false || items.some((row) => row.kind === kind)) continue;
      items.push({
        id: uid('ctx'),
        kind,
        source,
        title,
        reason: '暂时没有匹配内容。本轮再次匹配时仍会排除。',
        included: false,
        manual: true,
        unmatched: true,
        content: '',
        characters: 0,
      });
    }
    return {
      projectId,
      workId,
      ...story.metadata(offeredFacts, usedState),
      goalBasis:
        input.role === 'observer' && !local && usedState && directionsKept && directions.goals.length
          ? directions.goals.map(goalBasis)
          : undefined,
      stage: state.continueCard.stage,
      readingBasis: story.voiceBasis ? { ...readingBasis, ...story.voiceBasis } : readingBasis,
      passage: input.passage,
      readPaths: [...reads],
      role: input.role,
      mode: input.mode,
      filePath: input.filePath,
      writePaths: [...writes],
      inputHash,
      sourceKeys,
      id: uid('context'),
      task: input.task,
      createdAt: now(),
      budget,
      characters: used,
      items,
      preferenceTargets,
      gaps,
    };
  }
}
