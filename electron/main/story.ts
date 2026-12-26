import { awareness, contextualMemory } from '../../src/shared/story-awareness.js';
import { visibleQuote } from '../../src/shared/manuscript.js';
import type { CreativeTask, StoryDecision, StoryDraft, StoryFact } from '../../src/shared/types.js';
import {
  evidenceParagraph,
  FACT_STATUS,
  STORY_GROUPS,
  storyNotes,
  noteSources,
  THREADS,
  usableFact,
  canReaffirm,
  factWithCurrentEvidence,
  type StoryCandidate,
} from '../../src/shared/story.js';
import { canDevelop, canLinkPayoff, setupOnly, storyOrder } from '../../src/shared/story-range.js';
import { hasTurns, moment, nextThread, TURN_NAMES, validSequence } from '../../src/shared/story-turns.js';
import { analyzeCanonImpact } from './canon-impact.js';
import type { ProjectService } from './project.js';
import { hashText, now, uid } from './utils.js';

function cleanDraft(draft: StoryDraft) {
  const subject = draft.subject.trim(),
    statement = draft.statement.trim();
  const when = draft.when?.trim() || undefined;
  if (!subject || !statement || !Object.hasOwn(STORY_GROUPS, draft.category))
    throw new Error('请填写人物或事项、内容和分类。');
  if (subject.length > 150 || statement.length > 3000 || (when?.length ?? 0) > 200)
    throw new Error('条目太长，请分条记录。');
  const tracking = ['foreshadowing', 'promise'].includes(draft.category);
  if (draft.thread && !Object.hasOwn(THREADS, draft.thread)) throw new Error('请选择跟进状态。');
  const thread = tracking ? (draft.thread ?? 'open') : undefined;
  return { subject, statement, category: draft.category, when, thread, ...awareness(draft) };
}

// A manually pasted quote needs a unique match. A real selection can
// distinguish repetitions, but its offset is valid for one saved hash only.
interface StorySource {
  sourceRemoved?: boolean;
  filePath?: string;
  quote?: string;
  hash?: string;
  start?: number;
}
async function verifyStoryEvidence(
  project: ProjectService,
  chapters: Set<string>,
  references: StorySource[],
  ensureSaved: (path: string) => void
): Promise<StoryFact['evidence']> {
  const evidence: StoryFact['evidence'] = [];
  for (const { filePath, quote, hash, start: supplied, sourceRemoved } of references) {
    if (sourceRemoved) throw new Error('出处的原稿已移走。请恢复原稿或重新指定原句。');
    if (!filePath || !quote?.trim() || !chapters.has(filePath))
      throw new Error('请同时指定本书章节和原句，也可以两项留空自行确认。');
    if (quote.length > 2000) throw new Error('请选择一段更短的原句。');
    ensureSaved(filePath);
    const file = await project.readFile(filePath);
    if (hash !== file.hash) throw new Error('章节已改动，请重新核对原句。');
    const start = supplied ?? file.content.indexOf(quote);
    if (
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !visibleQuote(file.content, quote, start) ||
      (supplied === undefined && start !== file.content.lastIndexOf(quote))
    )
      throw new Error('找不到唯一的原句，请选择能定位的连续文字。');
    const paragraphHash = hashText(evidenceParagraph(file.content, start, quote.length));
    evidence.push({ filePath, quote, start, end: start + quote.length, hash: file.hash, paragraphHash });
  }
  for (const row of evidence) ensureSaved(row.filePath);
  return evidence;
}

// The old delivery remains historical. Reusing a clue requires an explicit
// new version for every source and a fresh unique match on disk. Old offsets
// and any offsets supplied by the caller are intentionally discarded.
function proposedSources(source: StoryCandidate | undefined, draft: StoryDraft): StorySource[] {
  const { filePath, quote, sourceHash, sourceStart, note, recheckedSources } = draft;
  const expired = '本轮线索已过期或处理过，请按当前稿重新核对。';
  if (recheckedSources !== undefined) {
    if (
      !note ||
      !source ||
      source.current ||
      source.ignored ||
      source.path !== filePath ||
      source.quote !== quote ||
      sourceStart !== undefined ||
      !Array.isArray(recheckedSources) ||
      !recheckedSources.length ||
      sourceHash !== recheckedSources[0]?.hash
    )
      throw new Error(expired);
    const originals = noteSources(source);
    if (originals.length !== recheckedSources.length) throw new Error('请逐一核对这条线索的所有出处。');
    return originals.map((original, i) => {
      const preview = recheckedSources[i];
      if (
        !original.hash ||
        !preview?.hash ||
        original.hash !== preview.originalHash ||
        original.quote !== preview.quote ||
        original.filePath !== preview.filePath
      )
        throw new Error('线索的出处已变化，请重新核对。');
      return { filePath: original.filePath, quote: original.quote, hash: preview.hash };
    });
  }
  if (note) {
    if (
      !source?.current ||
      source.ignored ||
      source.path !== filePath ||
      source.quote !== quote ||
      source.hash !== sourceHash
    )
      throw new Error(expired);
    return noteSources(source);
  }
  return filePath || quote ? [{ filePath, quote, hash: sourceHash, start: sourceStart }] : [];
}

function recordedStatus(
  draft: StoryDraft,
  evidence: StoryFact['evidence'],
  uncertain?: boolean
): StoryFact['status'] {
  if (uncertain) return 'unverified';
  if (draft.knownBy || draft.unknownTo) return 'author-confirmed';
  return evidence.some((row) => row.quote.trim() === draft.statement) ? 'text-explicit' : 'author-confirmed';
}

function previousStatus(item: StoryFact) {
  const before = item.change?.restoreStatus;
  return before && before !== 'deprecated' && Object.hasOwn(FACT_STATUS, before) ? before : 'unverified';
}

/** The renderer can propose a decision, never a signed-off event or an arbitrary piece of evidence. */
export async function decideStory(
  project: ProjectService,
  input: StoryDecision,
  ensureSaved: (path: string) => void = () => {}
) {
  const state = await project.state();
  if (input.projectRoot !== state.root || input.workId !== state.manifest.activeWorkId)
    throw new Error('作品已切换，请重新选择当前作品的资料。');
  if (input.action === 'remove') {
    const row = state.facts.find(f => f.id === input.id);
    if (!row || row.status !== 'deprecated' || row.updatedAt !== input.updatedAt)
      throw Error('只能删除已停用的记录。请重新核对当前版本。');
    await project.eventStore.append('fact.removed', { id:row.id, updatedAt:row.updatedAt }, 'author');
    return;
  }
  if (input.action === 'recover') {
    const row = state.removedFacts?.find(f => f.id === input.id && f.deletion === input.deletion);
    if (!row) throw Error('回收站里的记录已变化，请重新核对。');
    await project.eventStore.append('fact.recovered', { id:row.id, deletion:row.deletion }, 'author');
    return;
  }
  const notes = storyNotes(state);
  if ('note' in input) {
    const source = notes.find((row) => row.id === input.note);
    if (!source || !['ignore', 'reconsider'].includes(input.action)) throw new Error('这条线索已处理。');
    await project.eventStore.append(
      'story.note',
      { note: source.id, ignored: input.action === 'ignore' },
      'author'
    );
    return;
  }
  const time = now();
  const chapters = new Set(
    state.files.filter((file) => file.category === 'manuscript').map((file) => file.path)
  );
  if (input.action === 'reaffirm') {
    const fact = state.facts.find(row => row.id === input.id);
    if (!fact || !canReaffirm(fact) || fact.updatedAt !== input.updatedAt ||
        !Array.isArray(input.sources) || input.sources.length !== fact.evidence.length)
      throw Error('记录已经变化，请重新核对各处原句。');
    const sources = fact.evidence.map((old, i) => {
      const checked = input.sources[i];
      if (!checked || checked.originalHash !== old.hash || checked.filePath !== old.filePath ||
          checked.quote !== old.quote || !checked.hash)
        throw Error('请逐一核对原记录的所有出处。');
      // Never accept a new offset, a new subject or a new interpretation here.
      return { filePath:old.filePath, quote:old.quote, hash:checked.hash,
        start:checked.hash === old.hash ? old.start : undefined };
    });
    const anchors = await verifyStoryEvidence(project, chapters, sources, ensureSaved);
    const evidence = fact.evidence.map((old, i) => ({ ...old, ...anchors[i] }));
    const next = { ...fact, evidence, needsCheck:undefined, updatedAt:time };
    const check = await Promise.all([...new Set(anchors.map(row => row.filePath))].map(async path =>
      [path, await project.readFile(path)] as const));
    const files = new Map(check);
    if (anchors.some(row => files.get(row.filePath)?.hash !== row.hash) ||
        factWithCurrentEvidence(next, new Map(check.map(([p,f]) => [p,f.content])),
          Object.fromEntries(check.map(([p,f]) => [p,f.hash])), hashText).needsCheck)
      throw Error('原文或先后次序无法核实，请按现稿重新核对。');
    for (const [path] of check) ensureSaved(path);
    await project.eventStore.append('fact.upsert', next, 'author');
    return;
  }
  if (input.action === 'payoff' || input.action === 'develop') {
    const item = state.facts.find((fact) => fact.id === input.id);
    if (!item || item.updatedAt !== input.updatedAt) throw new Error('资料已经更新，请重新选择。');
    const passage = input.passage;
    if (
      !passage ||
      typeof passage.quote !== 'string' ||
      !Number.isSafeInteger(passage.start) ||
      passage.start < 0 ||
      passage.end !== passage.start + passage.quote.length ||
      !(input.action === 'payoff' ? canLinkPayoff : canDevelop)(item, passage, storyOrder(state.files).positions)
    )
      throw new Error(input.action === 'payoff' ? '请选择埋下线索之后的原句，关联仍待回收的伏笔或承诺。'
        : '请先核实旧记录，再选它之后发生变化的原句。');
    // Never trust a selection or the source list from a previous renderer snapshot.
    const evidence = await verifyStoryEvidence(project, chapters, [...item.evidence, passage], ensureSaved);
    if (input.action === 'develop' || hasTurns(item)) {
      const kind = input.action === 'payoff' ? 'fulfilled' : input.kind;
      if (!Object.hasOwn(TURN_NAMES, kind)) throw Error('请选择发生了什么变化。');
      const update = input.action === 'develop' ? input.now : item;
      const before = moment(item);
      if (['promise', 'foreshadowing'].includes(item.category)) before.thread ??= 'open';
      const next = cleanDraft({
        category: item.category, subject: item.subject, statement: update.statement,
        when: update.when, knownBy: update.knownBy, unknownTo: update.unknownTo,
        thread: nextThread(before.thread, kind),
      });
      for (const [index, source] of item.evidence.entries()) {
        if (source.turn) evidence[index].turn = source.turn;
        if (source.purpose === 'payoff') {
          evidence[index].turn = { kind: 'fulfilled', before: { ...before, thread: 'open' } };
        }
      }
      evidence[evidence.length - 1].turn = { kind, before };
      const fact: StoryFact = { ...item, ...next, evidence, status: 'author-confirmed', updatedAt: time };
      if (!validSequence(fact)) throw Error('先后次序无法核实，请检查原句和章序。');
      await project.eventStore.append('fact.upsert', fact, 'author');
      return;
    }
    evidence[evidence.length - 1].purpose = 'payoff';
    const fact: StoryFact = { ...item, thread: 'resolved', evidence, updatedAt: time };
    await project.eventStore.append('fact.upsert', fact, 'author');
    return;
  }
  const draft = cleanDraft(input.draft);
  const { note, filePath, quote, sourceHash, sourceStart, uncertain, replaceEvidence } = input.draft;
  const manual = { filePath, quote, hash: sourceHash, start: note ? undefined : sourceStart };
  const duplicate = (id?: string) =>
    state.facts.some(
      (fact) =>
        fact.id !== id &&
        fact.status !== 'deprecated' &&
        fact.category === draft.category &&
        fact.subject === draft.subject &&
        fact.statement === draft.statement &&
        fact.when === draft.when
    );

  if (input.action === 'add') {
    const references = proposedSources(
      notes.find((row) => row.id === note),
      input.draft
    );
    const evidence = await verifyStoryEvidence(project, chapters, references, ensureSaved);
    if (contextualMemory(draft) && !evidence.length)
      throw new Error('记录情绪、文风或知情范围时，请附上发生当时的原句。');
    if (duplicate()) throw new Error('已经有相同的记录。');
    const fact: StoryFact = {
      ...draft,
      id: uid('fact'),
      sourceNote: note,
      evidence,
      status: recordedStatus(draft, evidence, uncertain),
      updatedAt: time,
    };
    await project.eventStore.append('fact.upsert', fact, 'author');
    return;
  }
  const item = state.facts.find((fact) => fact.id === input.id);
  if (!item || input.updatedAt !== item.updatedAt || !['edit', 'deprecate', 'restore'].includes(input.action))
    throw new Error('资料已经更新，请重新选择。');
  const { action } = input;
  if ((action === 'restore') !== (item.status === 'deprecated'))
    throw new Error('记录状态已变，请重新选择。');
  if (action !== 'edit') {
    if (
      item.subject !== draft.subject ||
      item.statement !== draft.statement ||
      item.category !== draft.category
    )
      throw new Error('停用或恢复时请保留原有记录。');
    // Status transitions are never an alternative path to edit time or thread.
    draft.when = item.when;
    draft.thread = item.thread;
    draft.knownBy = item.knownBy;
    draft.unknownTo = item.unknownTo;
  }
  if (action !== 'deprecate' && duplicate(item.id)) throw new Error('已经有相同的记录。');

  const impact = await analyzeCanonImpact(project, { factId: item.id, ...draft });
  if (!input.impactKey || impact.impactKey !== input.impactKey)
    throw new Error('资料或所涉章节已变，请重新检查影响。');
  const links = Array.from(
    new Set([...impact.affectedChapters, ...impact.affectedPlans].map((ref) => ref.filePath))
  );
  const reason = input.reason?.trim();
  const changed =
    item.statement !== draft.statement || item.subject !== draft.subject || item.category !== draft.category;
  let evidence = item.evidence;
  let status: StoryFact['status'];
  if (action === 'edit') {
    if (hasTurns(item) && !replaceEvidence &&
        (draft.subject !== item.subject || draft.category !== item.category || draft.thread !== item.thread ||
          item.needsCheck))
      throw Error('请为改变归属、进度或失效的记录重新指定出处。也可以先停用旧记录，保留历次变化。');
    if (replaceEvidence) {
      evidence = await verifyStoryEvidence(project, chapters, [manual], ensureSaved);
      if (filePath && !links.includes(filePath)) links.push(filePath);
    } else if (
      !changed &&
      draft.thread !== 'resolved' &&
      item.evidence.some((row) => row.purpose === 'payoff')
    ) {
      // If just the closing quote disappeared, do not throw away a valid setup.
      evidence = await verifyStoryEvidence(project, chapters, setupOnly(item).evidence, ensureSaved);
    } else if (hasTurns(item)) {
      await verifyStoryEvidence(project, chapters, evidence, ensureSaved);
    } else if (changed || item.needsCheck) evidence = [];
    const unsure = typeof uncertain === 'boolean' ? uncertain : !usableFact(item);
    if (!unsure && evidence.some((source) => source.unversioned)) {
      const renewed = await verifyStoryEvidence(project, chapters, evidence, ensureSaved);
      evidence = renewed.map((source, index) => ({ ...source, purpose: evidence[index].purpose }));
    }
    if (contextualMemory(draft)) {
      if (!evidence.length) throw new Error('说明或出处已变。请重新指定支持这条记录的原句。');
      if (!replaceEvidence) await verifyStoryEvidence(project, chapters, evidence, ensureSaved);
    }
    status = recordedStatus(draft, evidence, unsure);
  } else status = action === 'deprecate' ? 'deprecated' : previousStatus(item);
  for (const file of new Set([...links, ...evidence.map((row) => row.filePath)])) ensureSaved(file);
  const fact: StoryFact = {
    ...item,
    ...draft,
    updatedAt: time,
    needsCheck: undefined,
    status,
    evidence,
    change: {
      action,
      impactId: impact.id,
      previous: item.statement,
      reason,
      retcon: !!input.retcon,
      sourcePaths: links,
      restoreStatus: action === 'deprecate' ? item.status : undefined,
    },
  };
  // Choosing fewer files for a follow-up never changes the impact snapshot,
  // save guards or the audit trail above. Recompute from this exact preview.
  const taskLinks = input.sourceTaskOnly === true
    ? links.filter(path => (replaceEvidence && path === filePath) ||
        item.evidence.some(source => !source.sourceRemoved && source.filePath === path))
    : links;
  if (input.createTask && input.sourceTaskOnly && !taskLinks.length)
    throw new Error('没有可放入待办的原出处，请重新核对范围。');
  // One journal entry links the optional follow-up. A crash cannot separate it from the decision.
  const followUp: CreativeTask | undefined =
    input.createTask && taskLinks.length
      ? {
          id: uid('task'),
          title: '复核“' + draft.subject + '”的改动',
          description: reason || '查看相关章节与计划是否仍然连贯。',
          level: 'work',
          status: 'next',
          kind: 'revision',
          assignee: 'author',
          source: 'author',
          priority: taskLinks.filter(path => chapters.has(path)).length > 3 ? 'high' : 'normal',
          whyNow: '故事资料有调整，需复核原稿是否受影响。',
          known: usableFact(fact) ? [draft.statement] : [],
          missingDecisions: [],
          aiPreAnalysis: '',
          authorDecision: reason || '',
          agentWork: '',
          completionCriteria: ['核对受影响正文与计划', '确认人物所知和时间线正确'],
          links: taskLinks,
          writePaths: [],
          readPaths: [],
          dependencies: [],
          createdAt: time,
          updatedAt: time,
        }
      : undefined;
  await project.eventStore.append('fact.upsert', { ...fact, followUp }, 'author');
}
