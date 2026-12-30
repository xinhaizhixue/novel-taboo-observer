import { memoryNotes } from './study-memory.js';
import { editorText, requireEditableText } from './text-position.js';
import type { AgentTaskRecord, WritingMode } from './types.js';
import { hasDraftedChapter } from './manuscript.js';

export const studyModes = {
  接写: 'continue',
  重写: 'rewrite',
  对白: 'dialogue',
  润色: 'polish',
  扩写: 'expand',
  压缩: 'compress',
} as const satisfies Record<string, WritingMode>;

export interface WritingBrief {
  number: string;
  title: string;
  intent: string;
  references: string;
  history: string[];
  /** A series starts at 1. A shared prefix can precede independent branches. */
  series?: { chapter: number; common: number };
  preference?: string;
  memories?: string[];
  manuscript: string;
  selection?: string;
  mode: (typeof studyModes)[keyof typeof studyModes];
}

/** The author can paste several tasks at once. No supplied text is a path or executable instruction. */
export function parseBriefs(value: string): WritingBrief[] {
  requireEditableText(value);
  if (value.length > 600_000 || value.includes('<!--')) throw new Error('请分批录入纯文字，先移除隐藏批注。');
  const records = editorText(value)
    .trim()
    .split(/^【试写】/m);
  const prefix = records.shift()?.trim();
  const serial = prefix?.match(/^【连载】(?:分线|共同前史\s+([1-9]\d?))$/);
  const common = Number(serial?.[1] ?? 0);
  if ((prefix && !serial) || !records.length || records.length > (serial ? 64 : 24))
    throw new Error('每篇用“【试写】编号 书名”起头，独立试写最多二十四篇，连载最多六十四章。');
  if (serial && (records.length < 2 || common >= records.length))
    throw Error('连载至少两章，共同前史后须留出续写任务。');
  const numbers = new Set<string>();
  return records.map((record, index) => {
    const [header, ...rest] = record.trim().split('\n');
    const parts = header.match(/^([A-Za-z0-9_-]{1,32})\s+(.{1,80})$/u);
    if (!parts || numbers.has(parts[1])) throw new Error('请核对编号和书名。每个编号在本批只能用一次。');
    const [, number, title] = parts;
    numbers.add(number);
    const fields = rest
      .join('\n')
      .trim()
      .split(/^【(要求|资料|前文|原稿|选段|写法|本书偏好|原句记录)】/m);
    if (fields.shift()) throw new Error(number + ' 请在书名下另起一行写【要求】。');
    const map = new Map<string, string>();
    const history: string[] = [];
    const memories: string[] = [];
    for (let i = 0; i < fields.length; i += 2) {
      const name = fields[i],
        content = fields[i + 1]?.trim();
      if (!content || map.has(name)) throw new Error(number + ' 有重复或空白的“' + name + '”。');
      if (name === '前文') history.push(content);
      else if (name === '原句记录') memories.push(content);
      else map.set(name, content);
    }
    const intent = map.get('要求') ?? '';
    const references = map.get('资料') ?? '';
    const manuscript = map.get('原稿') ?? '';
    const selection = map.get('选段');
    const method = map.get('写法') ?? '接写';
    if (!intent || intent.length > 4000 || !Object.hasOwn(studyModes, method))
      throw new Error(number + ' 请核对意图或写法。');
    const mode = studyModes[method as keyof typeof studyModes];
    if (mode !== 'continue' && !hasDraftedChapter(manuscript))
      throw new Error(number + ' 改稿需要提供原稿。');
    if (
      selection &&
      (mode === 'continue' ||
        !manuscript.includes(selection) ||
        manuscript.indexOf(selection) !== manuscript.lastIndexOf(selection))
    )
      throw new Error(number + ' 选段须在原稿中逐字唯一，并选择改稿写法。');
    if (
      history.some((item) => !hasDraftedChapter(item)) ||
      history.length > 500 ||
      references.length > 20_000 ||
      manuscript.length > 20_000
    )
      throw new Error(number + ' 前文须有正文，单篇资料与原稿各不超过两万字符。');
    const preference = map.get('本书偏好');
    if (preference && preference.length > 800) throw Error('请把本书偏好控制在八百字以内。');
    if (serial && (history.length || memories.length || mode !== 'continue' || manuscript))
      throw Error('连载逐章沿用存稿。只填章题、要求、资料或本书偏好，不能另填前文或原稿。');
    memoryNotes(memories, history);
    return {
      number,
      title,
      intent,
      references,
      manuscript,
      selection,
      mode,
      history,
      ...(serial ? { series: { chapter: index + 1, common } } : {}),
      ...(preference ? { preference } : {}),
      ...(memories.length ? { memories } : {}),
    };
  });
}

export function studyChapter(brief: WritingBrief) {
  const name = brief.history.length ? '第' + (brief.history.length + 1) + '章' : '第一章';
  const header = '# ' + name + '\n\n';
  return { name, path: 'manuscript/' + name + '.md', text: header + brief.manuscript };
}

/** Anchor inspection and delivery to exactly the same prefix and suffix. */
export function studyFrame(brief: WritingBrief, content: string) {
  const original = studyChapter(brief).text;
  const position = brief.selection
    ? original.indexOf(brief.selection)
    : brief.mode === 'continue'
      ? original.length
      : original.length - brief.manuscript.length;
  const prefix = original.slice(0, position);
  const suffix = brief.selection ? original.slice(position + brief.selection.length) : '';
  if (
    position < 0 ||
    !content.startsWith(prefix) ||
    !content.endsWith(suffix) ||
    content.length < prefix.length + suffix.length
  )
    return;
  return { start: prefix.length, end: content.length - suffix.length };
}

export const studyMethods = [
  'A',
  'B',
  'C',
  'frozenFinal',
  'D',
  'E',
  'freeEdit',
  'generalSelf',
  'assistantEdited',
  'sketchEdit',
  'arcEdit',
  'revisit',
  'previous',
  'noSkills',
  'sceneOnly',
  'afterward',
  'rehearsal',
  'duet',
  'improvise',
  'offstage',
  'sceneStart',
  'openSelf',
  'twoFutures',
  'splitEdit',
  'wholeSelf',
  'laterPreference',
  'legacyOutput',
  'routes',
  'noLookup',
  'traceLookup',
  'noPreference',
  'noMemory',
  'noNotes',
  'mapDraft',
] as const;
export type Method = (typeof studyMethods)[number];
export const methodLabels: Record<Method, string> = {
  A: '通用直写',
  B: '通用深写',
  C: '原版初稿',
  frozenFinal: '原版审改定稿',
  D: '写作助手初稿',
  E: '写作与审改',
  freeEdit: '试验 · 通读自修',
  generalSelf: '试验 · 通用初稿交给叙舟自修',
  assistantEdited: '试验 · 助手初稿交给通用审改',
  sketchEdit: '试验 · 读编辑试笔再自修',
  arcEdit: '试验 · 读全章来信再自修',
  revisit: '另存复查 · 现稿待核对处',
  previous: '上轮交付初稿',
  noSkills: '试验 · 关闭写作技法',
  sceneOnly: '试验 · 仅当次场景技法',
  afterward: '试验 · 人物接下来要办的事',
  rehearsal: '试验 · 逆推与试场',
  duet: '试验 · 双稿择取',
  improvise: '试验 · 人物即兴与重写',
  offstage: '试验 · 带着场外往事写开篇',
  sceneStart: '试验 · 从第一场接着写',
  openSelf: '试验 · 放开写再自修',
  twoFutures: '试验 · 从早晚两处想以后',
  splitEdit: '试验 · 分段续写与审改',
  wholeSelf: '试验 · 通读全稿自行定稿',
  laterPreference: '试验 · 自修时再看本书偏好',
  legacyOutput: '试验 · 原交付格式',
  routes: '试验 · 先比较走法',
  noLookup: '试验 · 不另查前文',
  traceLookup: '试验 · 追查前后变化',
  noPreference: '试验 · 不用本书偏好',
  noMemory: '试验 · 不用原句记录',
  noNotes: '试验 · 同时不用偏好和原句记录',
  mapDraft: '试验 · 讨论摘记初稿',
};
export interface StudyStep {
  stage: string;
  task: Pick<
    AgentTaskRecord,
    | 'id'
    | 'role'
    | 'startedAt'
    | 'endedAt'
    | 'state'
    | 'usage'
    | 'calls'
    | 'appliedSkills'
    | 'promptVersion'
    | 'writerFormat'
    | 'promptCharacters'
    | 'inputHash'
    | 'promptDigest'
    | 'historyReading'
    | 'materialSummary'
    | 'contextGaps'
  >;
  text?: string;
  hash?: string;
  explanation?: string;
  copy?: string;
  copyFolder?: string;
  issues?: { accepted: number; total: number };
  localHints?: string[];
  reviewedHash?: string;
  answer?: string;
  answerHash?: string;
  rejected?: { hash: string; characters: number; text?: string };
  inherited?: string;
  /** Provenance for the two anonymous drafts. Independent of the later adoption vote. */
  selectedDraft?: { side: 'left' | 'right'; firstOnLeft: boolean; hash: string; otherHash: string };
  comparison?: {
    contender: 'left' | 'right';
    vote: {
      choice: import('./reading-votes.js').ReadingChoice;
      leftQuote: string;
      rightQuote: string;
      reason: string;
      risk: string;
    };
    adopt: boolean;
    original: string;
    candidate: string;
  };
}
export interface StudyAttempt {
  id: string;
  splitDelivery?: boolean;
  method: Method;
  briefHash: string;
  model: string;
  effort: 'medium' | 'high';
  state: 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled';
  started: string;
  ended?: string;
  stage: string;
  problem?: string;
  finalHash?: string;
  priorChapters?: Array<{ number: string; method: Method; attempt: string; hash: string }>;
  comparisonSide?: 'left' | 'right';
  steps: StudyStep[];
}
export interface NativeTurn {
  id: string;
  model: string;
  effort: StudyAttempt['effort'];
  text: string;
  hash: string;
}
export interface NativeSource {
  number: string;
  thread: string;
  briefHash: string;
  /** Prior to the two prose deliveries. Material fingerprints show availability, not proof of reading. */
  lookup?: { turn: NativeTurn; history: string[] };
  turns: [NativeTurn, NativeTurn];
}
export interface StudyItem {
  letters?: import('./study-reading.js').SoloReading[];
  conversation?: ConversationSource;
  judgments?: import('./study-reading.js').Judgment[];
  native?: NativeSource;
  brief: WritingBrief;
  hash: string;
  attempts: StudyAttempt[];
}
export interface ConversationSource {
  thread: string;
  code: string;
  ordinal: number;
  briefHash: string;
  requests: string[];
  discussionHash: string;
  map: string;
  turn: NativeTurn;
  digest: string;
}
export interface StudyNotebook {
  id: string;
  title: string;
  created: string;
  items: StudyItem[];
  /** Original draft and revision records are kept, including any failed attempts. */
  frozen?: { at: string; digest: string };
}
export interface StudyStatus {
  books: { id: string; title: string; created: string }[];
  book?: StudyNotebook;
  available: Method[];
  work?: { id: string; batchId?: string; remaining: number; stopping: boolean; judging?: string; method?: Method };
  /** Session-only receipt, issued after the last successful notebook write. */
  finishedBatch?: string;
  /** The interrupted writing attempt in this notebook, once saved. Never starts a retry. */
  stoppedWriting?: { number: string; method: Method };
  warning?: string;
}
export interface StudyOrder {
  id: string;
  splitDelivery?: boolean;
  numbers: string[];
  method: Method;
  model: string;
  effort: StudyAttempt['effort'];
  observer: boolean;
  retry?: boolean;
}
export interface StudyApi {
  inbox?(kind: 'brief' | 'native', name?: string): Promise<{ folder: string; names: string[] } | { text: string }>;
  state(id?: string): Promise<StudyStatus>;
  register(title: string, source: string): Promise<StudyStatus>;
  start(order: StudyOrder): Promise<StudyStatus>;
  judge(order: import('./study-reading.js').ReadingOrder): Promise<StudyStatus>;
  combine(order: import('./study-batches.js').BatchOrder): Promise<StudyStatus>;
  attach(id: string, receipts: string): Promise<StudyStatus>;
  freeze?(id: string, manifest: string[]): Promise<StudyStatus>;
  stop(finishCurrent: boolean): Promise<void>;
}

/** Before any readings, keep an entire edition as a point of comparison.
 * A label change is never a way to resample just one story. */
export function baselineManifest(book: StudyNotebook) {
  if (book.frozen || !book.items.length) return;
  const rows: string[] = [];
  const first = book.items[0].attempts[0];
  if (!first) return;
  for (const row of book.items) {
    if (row.brief.series || row.judgments?.length || row.letters?.length || row.native || row.conversation ||
        row.attempts.some(a => !['D', 'E'].includes(a.method) || a.state === 'running' ||
          a.briefHash !== row.hash || a.model !== first.model || a.effort !== first.effort)) return;
    const delivered = row.attempts.filter(a => a.state === 'completed');
    const [draft, final] = delivered;
    if (delivered.length !== 2 || draft.method !== 'D' || final.method !== 'E' ||
      !draft.finalHash || !final.finalHash || !final.steps.some(s =>
        s.reviewedHash === final.finalHash && s.task.state === 'completed')) return;
    const origin = draft.steps.find(s => s.stage === '初稿');
    const copy = final.steps.find(s => s.stage === '初稿');
    if (!origin?.text || !copy?.text || !origin.copy || !copy.copy || origin.copy === copy.copy ||
      origin.hash !== draft.finalHash || copy.hash !== origin.hash || copy.text !== origin.text ||
      copy.inherited !== origin.task.id) return;
    rows.push(JSON.stringify([row.hash, row.attempts.map(a => [a.id, a.method, a.state, a.finalHash])]));
  }
  return rows;
}

export function studyReading(brief: WritingBrief) {
  const raw = brief.manuscript.length + brief.references.length;
  const total = brief.history.reduce((sum, page) => sum + page.length, raw);
  const long = total > 24_000;
  return {
    total,
    ask: brief.mode === 'continue' && brief.history.length > 0 && (long || brief.history.length >= 10),
    // New chapters can select from all of the earlier text instead of forcing
    // a 50-chapter paste. A named reference can still be included by the author.
    fitAll: !long,
    budget: Math.min(80_000, Math.max(28_000, raw + 8_000)),
  };
}

export function selfRevision(method: string) {
  return method === 'freeEdit' || method === 'sketchEdit' || method === 'arcEdit';
}

export function crossedRevision(method: string): method is 'generalSelf' | 'assistantEdited' {
  return method === 'generalSelf' || method === 'assistantEdited';
}

export function usesAssistantDraft(brief: WritingBrief, method: Method) {
  return selfRevision(method) || (method === 'E' && reuseDraft(brief));
}

export function wholeReading(method: Method) {
  return method === 'wholeSelf' || method === 'laterPreference';
}

export function seriesEligible(brief: WritingBrief, method: Method) {
  if (wholeReading(method)) return !!brief.series && brief.series.common === 0 &&
    brief.mode === 'continue' && !brief.manuscript && !brief.selection;
  // This is a separate continuation, never the shared D draft in a D/E comparison.
  if (method === 'splitEdit') return !brief.series && brief.mode === 'continue' &&
    !brief.manuscript && !brief.selection && brief.history.length > 0 && !studyReading(brief).ask;
  if (method === 'twoFutures') return !brief.series && !brief.manuscript && !brief.selection &&
    brief.mode === 'continue' && brief.history.length >= 3;
  if (crossedRevision(method)) return !brief.series && brief.mode === 'continue' && !brief.manuscript &&
    !brief.history.length && !brief.selection && !brief.preference && !brief.memories?.length;
  if (method === 'revisit') return !!brief.series && brief.series.chapter > brief.series.common;
  if (method === 'traceLookup') return !brief.series && studyReading(brief).ask;
  if (method === 'mapDraft') return (!brief.series || brief.series.chapter === 1) &&
    !brief.manuscript && !brief.history.length && brief.mode === 'continue';
  if (isOpeningExperiment(method) || method === 'afterward')
    return !brief.series && brief.mode === 'continue' && !brief.manuscript && !brief.history.length;
  const serial = brief.series;
  if (!serial) return true;
  return serial.chapter <= serial.common
    ? method === 'noLookup'
    : ['D', 'B', 'E', 'noLookup'].includes(method);
}

export function unassignedReading(total: number) {
  return total ? '已读现稿，' + total + ' 处意见等你核对' : '已读现稿，没有提出修改意见';
}

/** Only questions that still concern the adopted version. A rejected trial isn't the manuscript. */
export function openReading(row: StudyItem, model: string, effort: string) {
  const a = row.attempts.find(x => x.method === 'E' && x.state === 'completed' &&
    x.briefHash === row.hash && x.model === model && x.effort === effort);
  if (!a?.finalHash || !seriesEligible(row.brief, 'revisit')) return;
  const draft = a.steps.find(s => s.hash === a.finalHash && s.copy && s.text &&
    ['kept','completed'].includes(s.task.state));
  // A note sent to an abandoned trial may still apply to the retained draft.
  const keptWithRisk = a.steps.some(s => s.task.state === 'completed' && s.comparison &&
    !s.comparison.adopt && s.comparison.vote.risk.trim() &&
    s.comparison.original === a.finalHash && s.reviewedHash === a.finalHash);
  const questions = a.steps.filter(s => s.task.state === 'completed' && s.reviewedHash === a.finalHash &&
    ((s.issues && s.issues.total > (keptWithRisk ? 0 : s.issues.accepted)) || (s.comparison && s.comparison.vote.risk.trim() &&
      s.reviewedHash === (s.comparison.adopt ? s.comparison.candidate : s.comparison.original))));
  if (draft && questions.length) return { source: a, draft, questions,
    reviewBoth: keptWithRisk && questions.some(s => s.issues && s.issues.accepted > 0) };
}

export const openingExperiments = ['rehearsal', 'duet', 'improvise', 'offstage', 'sceneStart', 'openSelf'] as const;
export function isOpeningExperiment(method: Method): method is (typeof openingExperiments)[number] {
  return openingExperiments.some(x => x === method);
}

/** Serial stories have independent histories. On the first chapter after a common history
 * the two evaluation arms can still share a byte-identical delivery. */
export function reuseDraft(brief: WritingBrief) {
  return !brief.series || (brief.series.common > 0 && brief.series.chapter === brief.series.common + 1);
}
/** Shared drafts, passages and existing independent comparisons keep their original budgets. */
export function maySplitDelivery(brief: WritingBrief, method: Method) {
  if (method === 'splitEdit') return seriesEligible(brief, method);
  return !!brief.series && brief.mode === 'continue' && !brief.manuscript && !brief.selection &&
    !brief.series.common && (method === 'B' || method === 'E');
}
