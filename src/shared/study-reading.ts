import { manuscriptBody } from './manuscript.js';
import { type ReadingChoice, type Outcome, verdict } from './reading-votes.js';
import {
  methodLabels,
  selfRevision,
  crossedRevision,
  seriesEligible,
  type Method,
  type StudyAttempt,
  type StudyItem,
  type StudyStep,
} from './writing-study.js';

export const lenses = {
  next: '想读下去',
  appeal: '故事吸引力',
  voice: '人物辨识度',
  choice: '人物的选择',
  dialogue: '对白与话外音',
  flow: '句段衔接与语感',
  texture: '语言质感',
  fresh: '少一些机械腔',
  detail: '生活细节与现场感',
  emotion: '情绪积累',
  scene: '场景的价值',
  plot: '推进与因果',
  payoff: '铺垫与回报',
  continuity: '事实和状态连续',
  intent: '意图与原作风格',
  distinct: '独特与难忘',
};
export const choiceLabels = {
  left: '左稿更好',
  right: '右稿更好',
  tie: '两者相当',
  mixed: '各有所长',
  neither: '均不可接受',
};
export const sampleLabels = {
  ...methodLabels,
  B0: '通用深写初稿',
  E0: '审改前初稿',
  N0: '原生客户端初稿',
  N: '原生客户端定稿',
  trial: '审改试改稿',
  Btrial: '通用试改稿',
  freeTrial: '通读自修试改稿',
  lead: '双稿选中的原稿',
  alt: '双稿未选的原稿',
  blended: '选择性吸收后的试稿',
  firstScene: '人物即兴初稿',
  offstageDraft: '场外往事初稿',
  sceneLead: '从第一场接写的完整初稿',
  recasting: '自行重写试稿',
  clientStory: '原生连续共创',
};
export type Sample = keyof typeof sampleLabels;
export const pairings = {
  main: ['B', 'E'],
  initial: ['B0', 'D'],
  edit: ['E0', 'E'],
  direct: ['A', 'B0'],
  version: ['C', 'D'],
  whole: ['C', 'E'],
  edition: ['frozenFinal', 'E'],
  upgrade: ['previous', 'D'],
  native: ['N', 'E'],
  nativeInitial: ['N0', 'D'],
  nativeFree: ['N', 'freeEdit'],
  nativeLife: ['N', 'offstage'],
  nativeLifeInitial: ['N0', 'offstageDraft'],
  craft: ['noSkills', 'D'],
  scene: ['noSkills', 'sceneOnly'],
  narrow: ['sceneOnly', 'D'],
  aftermath: ['D', 'afterward'],
  aftermathBare: ['noSkills', 'afterward'],
  format: ['legacyOutput', 'D'],
  routes: ['D', 'routes'],
  lookup: ['noLookup', 'D'],
  pursue: ['D','traceLookup'],
  tracePlain: ['noLookup','traceLookup'],
  traceNative: ['N0', 'traceLookup'],
  preference: ['noPreference', 'D'],
  memory: ['noMemory', 'D'],
  preferenceAlone: ['noNotes', 'noMemory'],
  memoryAlone: ['noNotes', 'noPreference'],
  trial: ['E0', 'trial'],
  controlTrial: ['B0', 'Btrial'],
  editPath: ['E', 'freeEdit'],
  revisited: ['E', 'revisit'],
  freeMain: ['B', 'freeEdit'],
  reverseFree: ['B', 'freeEdit'],
  freeInitial: ['D', 'freeEdit'],
  freeSwapped: ['D', 'freeEdit'],
  sketchFree: ['freeEdit', 'sketchEdit'],
  sketchPath: ['E', 'sketchEdit'],
  sketchMain: ['B', 'sketchEdit'],
  arcFree: ['freeEdit', 'arcEdit'],
  arcMain: ['B', 'arcEdit'],
  arcSketch: ['sketchEdit', 'arcEdit'],
  offstageMain: ['B', 'offstage'],
  offstageFree: ['freeEdit', 'offstage'],
  offstageFirst: ['D', 'offstageDraft'],
  sceneB: ['B', 'sceneStart'],
  openMain: ['B', 'openSelf'],
  openNative: ['N', 'openSelf'],
  futureMain: ['B','twoFutures'],
  futureFirst: ['B0','twoFutures'],
  futureNative: ['N','twoFutures'],
  sceneF: ['freeEdit', 'sceneStart'],
  sceneJ: ['offstage', 'sceneStart'],
  sceneD: ['D', 'sceneLead'],
  onGeneral: ['B', 'generalSelf'],
  onAssistant: ['assistantEdited', 'freeEdit'],
  bySelf: ['generalSelf', 'freeEdit'],
  byGeneral: ['B', 'assistantEdited'],
  freeCandidate: ['D', 'freeTrial'],
  rehearsed: ['B', 'rehearsal'],
  combined: ['B', 'duet'],
  improvised: ['B', 'improvise'],
  picked: ['alt', 'lead'],
  absorbed: ['lead', 'blended'],
  recast: ['firstScene', 'recasting'],
  plain: ['B0', 'firstScene'],
  coauthorInitial: ['clientStory', 'E0'],
  coauthor: ['clientStory', 'E'],
  handover: ['mapDraft', 'E0'],
  mappedClient: ['clientStory', 'mapDraft'],
} as const satisfies Record<string, readonly [Sample, Sample]>;
export type Pairing = keyof typeof pairings;
export const pairingKeys = Object.keys(pairings) as Pairing[];
export const pairingLabel = (key: Pairing) => pairings[key].map((k) => sampleLabels[k]).join(' / ') +
  (key === 'freeSwapped' ? ' · 换序两读' : key === 'reverseFree' ? ' · 位置检验，右稿在前' : '');

/** This diagnostic reuses the original assignment and never replaces its votes. */
export function positionBaseline(item: StudyItem) {
  return item.judgments?.find(j => j.pairing === 'freeMain' && j.state === 'completed' &&
    (j.identical || (j.readings.length === 2 && j.readings.every(r => r.task.promptVersion === 'paired-reader-5'))));
}

/** Choose before the first model response. Personal reading never locks a ballot. */
export function passConflict(item: StudyItem, key: Pairing) {
  const other = key === 'freeSwapped' ? 'freeInitial' : key === 'freeInitial' ? 'freeSwapped' : undefined;
  return !!other && !!item.judgments?.some(j => j.pairing === other);
}
export function sharedConversation(item: StudyItem, key: Pairing) {
  if (!['coauthorInitial', 'coauthor', 'handover', 'mappedClient'].includes(key)) return;
  if (!item.conversation) throw Error('缺少共创原始回执。');
  return ['作者历次输入。不同发展方向都可以成立。', ...item.conversation.requests].join('\n');
}

export const readOnChoices = ['next', 'enough', 'stop', 'unsure'] as const;
export const readOnLabels = {
  next: '想再读一页',
  enough: '到这里已满足',
  stop: '会放下',
  unsure: '拿不准',
} satisfies Record<(typeof readOnChoices)[number], string>;

/** Never apply a new second pass to a stored one-pass ballot. */
export function readingPasses(key: Pairing, version?: string) {
  if (key === 'native' && version && /^paired-reader-[123]$/.test(version)) return 1;
  if (key === 'craft' && version && /^paired-reader-[1234]$/.test(version)) return 1;
  return ['main', 'upgrade', 'native', 'editPath', 'freeMain', 'reverseFree', 'freeSwapped', 'craft', 'scene', 'narrow', 'edition',
    'sketchFree', 'sketchPath', 'sketchMain',
    'arcFree', 'arcMain', 'arcSketch',
    'offstageMain', 'offstageFree', 'offstageFirst', 'nativeFree', 'nativeLife',
    'sceneB', 'sceneF', 'sceneJ', 'sceneD',
    'openMain', 'openNative',
    'futureMain', 'futureFirst', 'futureNative',
    'onGeneral', 'onAssistant', 'bySelf', 'byGeneral',
    'rehearsed', 'combined', 'improvised', 'picked', 'coauthorInitial', 'coauthor', 'handover', 'mappedClient',
    'pursue', 'tracePlain', 'traceNative', 'aftermath', 'aftermathBare', 'revisited'].includes(key) ? 2 : 1;
}

export const followChoices = ['follow', 'sample', 'drop', 'unsure'] as const;
export const effortChoices = ['keep', 'touch', 'rebuild', 'decline', 'unsure'] as const;
export const fatigueChoices = ['fresh', 'some', 'tired', 'unsure'] as const;
export const assessmentLabels = {
  follow: '愿长期追更', sample: '再试几章', drop: '不会追更', unsure: '拿不准',
  keep: '可直接用', touch: '需局部修改', rebuild: '需大改', decline: '不采用',
  fresh: '读来轻松', some: '有些疲劳', tired: '读得累',
};
export interface Assessment {
  follow: (typeof followChoices)[number];
  edit: (typeof effortChoices)[number];
  fatigue: (typeof fatigueChoices)[number];
}
/** A fresh single-page response is never cast as a comparison vote. */
export type Impression = Pick<Assessment, 'follow' | 'fatigue'> & {
  readOn: (typeof readOnChoices)[number];
  quote: string;
  letter: string;
};
export const soloSources = ['B', 'E', 'freeEdit', 'offstage', 'sceneStart', 'openSelf', 'twoFutures'] as const;
export interface SoloReading {
  source: (typeof soloSources)[number];
  hash: string;
  model: string;
  effort: StudyAttempt['effort'];
  task: StudyStep['task'];
  response?: string;
  responseHash?: string;
  impression?: Impression;
  problem?: string;
}
export type Answer = {
  /** Absent on historical ballots. These two responses never change the overall vote. */
  readOn?: Record<'left' | 'right', (typeof readOnChoices)[number]>;
  assessment?: Record<'left' | 'right', Assessment>;
  choice: ReadingChoice;
  leftQuote: string;
  rightQuote: string;
  reason: string;
  dimensions: Record<keyof typeof lenses, 'left' | 'right' | 'tie' | 'unknown'>;
};
export interface Judgment {
  id: string;
  pairing: Pairing;
  started: string;
  ended?: string;
  problem?: string;
  state: 'running' | 'failed' | 'completed' | 'interrupted' | 'cancelled';
  model: string;
  effort: StudyAttempt['effort'];
  sourceHashes: [string, string];
  firstSide: 'left' | 'right';
  identical?: true;
  readings: Array<{
    side: 'left' | 'right';
    task: StudyStep['task'];
    response?: string;
    responseHash?: string;
    vote?: Answer;
  }>;
}
/** Distinguish a returned but invalid ballot from an interrupted or unverified attempt. */
export function invalidBallot(j: Judgment) {
  return j.state === 'failed' && j.readings.some((r) => r.response !== undefined && !r.vote);
}

export interface ReadingOrder {
  id: string;
  pairing: Pairing;
  numbers: string[];
  model: string;
  effort: StudyAttempt['effort'];
  retry?: true;
}

// Take the first saved draft, even when another version won publication.
// No letter, judgment or later revision is a source of prose here.
export function crossedSeeds(item: StudyItem, model: string, effort: StudyAttempt['effort']) {
  if (!seriesEligible(item.brief,'generalSelf') || item.conversation) return;
  const seed = (method:'B'|'D') => {
    const attempts = item.attempts.filter(a=>a.method===method && a.state==='completed');
    const a = attempts[0];
    if (attempts.length!==1 || a.briefHash!==item.hash || a.model!==model ||
        a.effort!==effort || !a.finalHash || a.splitDelivery) return;
    const steps = a.steps.filter(s=>s.stage==='初稿');
    const s = steps[0];
    if (steps.length!==1 || !s.copy || !s.copyFolder || !s.hash || !s.text || !s.task.id ||
        !['completed','kept'].includes(s.task.state) ||
        (method==='B' ? !a.steps.some(t=>t.task.state==='completed' && t.reviewedHash===a.finalHash) :
          s.hash!==a.finalHash)) return;
    return s;
  };
  const B=seed('B'), D=seed('D');
  if (B && D && B.task.id!==D.task.id && B.copy!==D.copy && B.copyFolder!==D.copyFolder) return {B,D};
}

export function sampleOf(item: StudyItem, source: Sample) {
  if (source === 'clientStory') {
    const record = item.conversation;
    if (!record || record.briefHash !== item.hash) return;
    const { text, model, effort, hash } = record.turn;
    return { text: manuscriptBody(text), hash, model, effort, attempt: undefined, step: undefined };
  }
  if (source === 'N' || source === 'N0') {
    const native = item.native;
    if (!native) return;
    const { text, model, effort, hash } = native.turns[source === 'N0' ? 0 : 1];
    const raw = [item.brief.manuscript, text.trim()].filter(Boolean).join('\n\n');
    return { text: manuscriptBody(raw), hash, model, effort, attempt: undefined, step: undefined };
  }
  const method: Method =
    source === 'B0' || source === 'Btrial' ? 'B'
      : source === 'E0' || source === 'trial' ? 'E'
      : source === 'freeTrial' ? 'freeEdit'
      : source === 'offstageDraft' ? 'offstage'
      : source === 'sceneLead' ? 'sceneStart'
      : source === 'lead' || source === 'alt' || source === 'blended' ? 'duet'
      : source === 'firstScene' || source === 'recasting' ? 'improvise' : source;
  const attempt = item.attempts.find(
    (x) => x.method === method && x.state === 'completed' && x.briefHash === item.hash
  );
  if (!attempt) return;
  const initial = attempt.steps.find((x) => x.stage === '初稿');
  if (method === 'twoFutures') {
    if (!seriesEligible(item.brief,method) || !initial?.hash || initial.hash!==attempt.finalHash) return;
    const start=attempt.steps.indexOf(initial);
    if (start<2 || !['从开头试想','从近处试想'].every((stage,i)=>{
      const s=attempt.steps[start-2+i];
      const original = s?.inherited ? item.attempts.find(a=>a.method===method &&
        a.briefHash===item.hash && a.model===attempt.model && a.effort===attempt.effort &&
        a.steps.some(x=>x.task.id===s.inherited))?.steps.find(x=>x.task.id===s.inherited) : s;
      return s?.stage===stage && s.task.state==='completed' && s.explanation?.trim() &&
        original?.stage===stage && original.task.state==='completed' &&
        original.task.inputHash===s.task.inputHash && original.task.promptVersion===s.task.promptVersion &&
        s.explanation===original.answer?.trim() && !s.hash && !s.text;
    })) return;
    const review=attempt.steps[start+1];
    if (review?.stage!=='通读' || review.task.state!=='completed' || review.reviewedHash!==initial.hash) return;
  }
  if (method === 'openSelf' || method === 'splitEdit') {
    const copy = attempt.steps.find(s => s.stage === '审改副本');
    if (!seriesEligible(item.brief, method) || !initial?.hash || !initial.text || !initial.copy || !copy?.copy ||
        initial.copy === copy.copy || initial.copyFolder === copy.copyFolder || initial.hash !== copy.hash ||
        initial.text !== copy.text || copy.inherited !== initial.task.id ||
        !attempt.steps.some(s => s.reviewedHash === attempt.finalHash && s.task.state === 'completed')) return;
  }
  if (method === 'splitEdit') {
    // When the review alone was interrupted the saved draft points to the
    // earlier attempt. Its first part must still match the opening of that draft.
    const original = initial?.inherited ? item.attempts.find(a => a.method === method &&
      a.model === attempt.model && a.effort === attempt.effort && a.briefHash === item.hash &&
      a.steps.some(s => s.stage === '初稿' && s.task.id === initial.inherited &&
        s.task.state === 'completed' && s.hash === initial.hash && s.text === initial.text)) : attempt;
    const prefix = original?.steps.find(s => s.stage === '初稿前段' && s.task.state === 'completed');
    const lead = prefix?.explanation?.trim();
    const body = initial?.text && manuscriptBody(initial.text);
    if (!attempt.splitDelivery || !original?.splitDelivery || !body || !lead ||
        !body.startsWith(lead + '\n\n') || !body.slice(lead.length).trim()) return;
  }
  if (method === 'sceneStart') {
    const part = attempt.steps.find(s => s.stage === '初稿前段' && s.task.state === 'completed');
    const prefix = part?.explanation?.trim();
    const body = initial?.text && manuscriptBody(initial.text);
    if (!prefix || !body || !body.startsWith(prefix + '\n\n') || !body.slice(prefix.length).trim()) return;
  }
  if (method === 'revisit') {
    const origin = item.attempts.find(a => a.method === 'E' && a.state === 'completed' &&
      a.briefHash === item.hash && a.effort === attempt.effort && a.model === attempt.model);
    const clone = attempt.steps.find(s => s.stage === '审改副本');
    const prior = origin?.steps.find(s => s.task.id === clone?.inherited);
    if (!item.brief.series || !origin?.finalHash || !clone?.copy || !prior?.copy ||
      origin.finalHash !== clone.hash || prior.hash !== clone.hash ||
      clone.copy === prior.copy || clone.text !== prior.text ||
      JSON.stringify(origin.priorChapters) !== JSON.stringify(attempt.priorChapters)) return;
  }
  if (crossedRevision(method)) {
    const seeds = crossedSeeds(item,attempt.model,attempt.effort);
    const sourceStep = method==='generalSelf' ? seeds?.B : seeds?.D;
    if (!sourceStep || !initial?.copy || !initial.copyFolder ||
        initial.inherited!==sourceStep.task.id || initial.hash!==sourceStep.hash ||
        initial.text!==sourceStep.text || initial.copy===sourceStep.copy ||
        initial.copyFolder===sourceStep.copyFolder) return;
  }
  if (selfRevision(method)) {
    const draft = item.attempts.find((a) => a.method === 'D' && a.state === 'completed' && a.briefHash === item.hash);
    const sourceStep = draft?.steps.find((s) => s.stage === '初稿');
    if (
      !draft || !sourceStep?.copy || !sourceStep.text || !initial?.inherited || item.brief.series ||
      initial.inherited !== sourceStep.task.id || initial.hash !== draft.finalHash ||
      !sourceStep.hash || sourceStep.hash !== initial.hash ||
      initial.text !== sourceStep.text || !initial.copy || initial.copy === sourceStep.copy ||
      draft.model !== attempt.model || draft.effort !== attempt.effort
    ) return;
  }
  const selection = attempt.steps.find(s => s.stage === '试改')?.selectedDraft;
  const pick = source === 'lead' || source === 'alt';
  if (pick && !selection) return;
  const step = pick && selection
    ? attempt.steps.find(s => s.stage === (((selection.side === 'left') === selection.firstOnLeft) === (source === 'lead') ? '初稿' : '另稿'))
    : source === 'B0' || source === 'E0' || source === 'C' || source === 'firstScene' || source === 'offstageDraft' || source === 'sceneLead'
      ? initial
      : source === 'trial' || source === 'Btrial' || source === 'freeTrial' || source === 'blended' || source === 'recasting'
        ? attempt.steps.find((s) => s.stage === '试改')
        : [...attempt.steps].reverse().find((s) => s.hash === attempt.finalHash && s.text);
  if (!step?.text || !step.hash || !step.copy || !['completed', 'kept'].includes(step.task.state)) return;
  if (pick && selection && step.hash !== (source === 'lead' ? selection.hash : selection.otherHash)) return;
  if (
    (selfRevision(source) || crossedRevision(source) || ['B', 'E', 'revisit', 'frozenFinal', 'rehearsal', 'duet', 'improvise', 'offstage', 'sceneStart'].includes(source)) &&
    !attempt.steps.some((s) => s.reviewedHash === step.hash && s.task.state === 'completed')
  )
    return;
  return {
    text: manuscriptBody(step.text),
    hash: step.hash,
    model: attempt.model,
    effort: attempt.effort,
    attempt,
    step,
  };
}
export type SampleText = NonNullable<ReturnType<typeof sampleOf>>;
export function pairOf(item: StudyItem, key: Pairing) {
  if ((key === 'traceNative' || key === 'futureNative') && !item.native?.lookup) return;
  if (key === 'futureFirst' && sampleOf(item,'B')?.text===sampleOf(item,'B0')?.text) return;
  if ((key === 'handover' || key === 'mappedClient') &&
      (!item.conversation?.map || item.conversation.ordinal !== 1)) return;
  const [first, second] = pairings[key].map((x) => sampleOf(item, x));
  if (!first?.text || !second?.text || first.model !== second.model || first.effort !== second.effort) return;
  if (['editPath', 'sketchFree', 'sketchPath', 'arcFree', 'arcSketch'].includes(key)) {
    const initial = (s: SampleText) => s.attempt?.steps.find((step) => step.stage === '初稿');
    const a = initial(first), b = initial(second);
    if (!a?.inherited || a.inherited !== b?.inherited || a.hash !== b.hash ||
        a.text !== b.text || !a.copy || a.copy === b.copy) return;
  }
  return [first, second] as const;
}
export function judgeOutcome(judgment: Judgment): Outcome {
  if (judgment.state !== 'completed') return 'failed';
  if (judgment.identical) return 'tie';
  return verdict(
    judgment.readings.flatMap((entry) =>
      entry.vote && entry.task.state === 'completed'
        ? [
            {
              source: 'model' as const,
              reader: entry.task.id,
              choice: entry.vote.choice,
              contender: entry.side,
            },
          ]
        : []
    ),
    'model',
    readingPasses(judgment.pairing, judgment.readings[0]?.task.promptVersion) === 2
  );
}

/** Describe two recorded passes. Never repair a missing pass or change the verdict. */
export function swappedReading(j: Judgment) {
  const [a, b] = j.readings;
  if (j.state !== 'completed' || j.identical || j.readings.length !== 2 ||
      !a.vote || !b.vote || a.side !== j.firstSide || a.side === b.side ||
      readingPasses(j.pairing, a.task.promptVersion) !== 2 ||
      judgeOutcome(j) === 'missing') return;
  const first = a.vote, second = b.vote;
  const choice = (first.choice === 'left' || first.choice === 'right') &&
      (second.choice === 'left' || second.choice === 'right')
    ? first.choice === second.choice ? first.choice : 'same'
    : 'other';
  // In each pass "side" belongs to the second manuscript. Old ballots may
  // lack some questions. Keep absence distinct from a recorded negative.
  const responses = (sa: typeof a.side, sb: typeof b.side) => {
    const ca = first.assessment?.[sa], cb = second.assessment?.[sb];
    const pa = first.readOn?.[sa], pb = second.readOn?.[sb];
    return {
      page: pa && pb ? pa === 'next' && pb === 'next' : undefined,
      follow: ca && cb ? ca.follow === 'follow' && cb.follow === 'follow' : undefined,
      keep: ca && cb ? ca.edit === 'keep' && cb.edit === 'keep' : undefined,
    };
  };
  return { choice, samples: [responses(b.side, a.side), responses(a.side, b.side)] };
}

export const resultLabels: Record<Outcome, string> = {
  win: '后者胜',
  loss: '前者胜',
  tie: '相当',
  mixed: '各有所长',
  neither: '均不可接受',
  failed: '执行失败',
  missing: '未评完',
};
