import { crossedSeeds, invalidBallot, pairings, pairOf, passConflict, positionBaseline, readingPasses, sampleOf, type Pairing, type SoloReading } from './study-reading.js';
import {
  type Method,
  type StudyNotebook,
  type StudyItem,
  type StudyOrder,
  type StudyStep,
  isOpeningExperiment,
  reuseDraft,
  usesAssistantDraft,
  crossedRevision,
  seriesEligible,
  wholeReading,
  studyReading,
} from './writing-study.js';

// The operator sees the same finite list and upper bound the main process checks.
export const batchTitles = {
  full: '普通直写、通用深写、助手初稿、审改',
  core: '通用深写、助手初稿、审改',
  enhanced: '助手初稿、审改',
  developer: '通用深写、助手初稿、审改、关技法、原交付、先构思',
  memory: '助手初稿、关偏好、关原句记录',
  fourContexts: '四种材料 · 偏好与原句记录都用、各用一项、都不用',
  contextReading: '盲读 · 在有无另一项时分别比较偏好和原句记录',
  common: '仅生成共同前史，不另查前文',
  primary: '盲读 · 定稿换序两读、初稿、审改前后',
  followup: '盲读 · 定稿及上轮初稿换序两读、初稿、审改前后',
  original: '盲读 · 通用直写与深写初稿、原版与新初稿、原版与审改',
  editions: '盲读 · 两版定稿换序两读、两版初稿、直写与深写初稿',
  native: '盲读 · 原生客户端与审改换序两读、两边初稿',
  nativeFree: '盲读 · 原生客户端与通读自修换序两读、两边初稿',
  nativeLife: '盲读 · 原生客户端与场外往事换序两读、两边初稿',
  letters: '单章试读 · 通用深写和审改各请一位新读者',
  freeLetters: '单章试读 · 通用深写和通读自修各请一位新读者',
  lifeLetters: '单章试读 · 通用深写和场外往事各请一位新读者',
  sceneLetters: '单章试读 · 通用深写和从第一场接着写',
  futureLetters: '单章试读 · 通用深写和从早晚两处想以后',
  twoFutures: '交错续章 · 通用深写和从早晚两处想以后',
  futureReadings: '盲读 · 两处试想与通用定稿、初稿',
  futureClient: '盲读 · 两处试想与原生定稿',
  selfEdit: '通读自修 · 沿用同一份助手初稿',
  sketch: '读编辑试笔再自修 · 沿用同一份助手初稿',
  sketchReadings: '盲读 · 看过试笔的定稿和通读自修、审改、通用深写各换序两读',
  arc: '读全章来信再自修 · 沿用同一份助手初稿',
  arcReadings: '盲读 · 全章来信与通读自修、通用深写、编辑试笔各换序两读',
  openingLife: '交错试写 · 场外往事、通读自修与通用深写',
  sceneStart: '试写 · 从第一场接着写，通读自修并独立复核',
  openPair: '交错开篇 · 通用深写与放开写再自修',
  openReadings: '盲读 · 放开写再自修与通用深写',
  openClient: '盲读 · 放开写再自修与原生定稿',
  openLetters: '单章试读 · 通用深写和放开写再自修',
  crossed: '试验 · 交换两份初稿的修订办法',
  crossedReadings: '盲读 · 分别固定初稿和修订办法，四组换序各读两次',
  sceneReadings: '盲读 · 从第一场接写与通用深写、通读自修、场外往事和助手初稿',
  lifeReadings: '盲读 · 三种开篇定稿两两换序，另读场外往事和助手初稿',
  technique: '盲读 · 技法、交付、构思开关',
  knowledge: '盲读 · 偏好和原句记录开关',
  editExperiment: '试验 · 通用深写、助手初稿、审改与通读自修',
  editReadings: '盲读 · 通读自修与审改、通用深写各换序两读，初稿单读',
  positionReading: '位置检验 · 通用深写与通读自修，右稿在前',
  skillTrial: '交错试写 · 原有技法、关技法、只按场景',
  skillReadings: '盲读 · 三种技法两两换序各读两次',
  afterward: '试写 · 人物接下来要办的事',
  afterwardReading: '盲读 · 人物后续与原有技法、关闭技法',
  explore: '四次机会 · 通用深写、逆推试场、双稿择取、人物即兴',
  exploreReadings: '盲读 · 三种写法分别与通用深写换序两读',
  exploreProcess: '盲读 · 双稿取舍、吸收、即兴重写、直写初稿',
  transfer: '共创 · 换用讨论摘记再写首章',
  discussReading: '盲读 · 共创首稿、定稿与讨论继承',
  mappedReading: '盲读 · 摘记初稿和原生连续共创的第一章',
  traceTrial: '长篇补读 · 直接写、查原句、追查变化',
  traceReadings: '盲读 · 追查变化与原查找、无补读',
  traceClient: '盲读 · 原生查阅与追查变化初稿、各自定稿',
  milestones: '连载定稿盲读 · 第 1、5 章及其后每十章',
};
export type BatchName = keyof typeof batchTitles;
export const batchNames = Object.keys(batchTitles) as BatchName[];
const contextMethods = ['D', 'noPreference', 'noMemory', 'noNotes'] as const;
const writings: Partial<Record<BatchName, Method[]>> = {
  full: ['A', 'B', 'D', 'E'],
  core: ['B', 'D', 'E'],
  enhanced: ['D', 'E'],
  selfEdit: ['freeEdit'],
  sketch: ['sketchEdit'],
  arc: ['arcEdit'],
  openingLife: ['B', 'D', 'freeEdit', 'offstage'],
  sceneStart: ['sceneStart'],
  openPair: ['B', 'openSelf'],
  twoFutures: ['B','twoFutures'],
  crossed: ['generalSelf', 'assistantEdited'],
  developer: ['B', 'D', 'E', 'noSkills', 'legacyOutput', 'routes'],
  memory: ['D', 'noPreference', 'noMemory'],
  fourContexts: [...contextMethods],
  common: ['noLookup'],
  editExperiment: ['B', 'D', 'E', 'freeEdit'],
  skillTrial: ['D', 'noSkills', 'sceneOnly'],
  afterward: ['afterward'],
  explore: ['B', 'rehearsal', 'duet', 'improvise'],
  transfer: ['mapDraft'],
  traceTrial: ['noLookup','D','traceLookup'],
};
const readings: Partial<Record<BatchName, Pairing[]>> = {
  primary: ['main', 'initial', 'edit'],
  followup: ['main', 'upgrade', 'initial', 'edit'],
  original: ['direct', 'version', 'whole'],
  editions: ['edition', 'version', 'direct'],
  native: ['native', 'nativeInitial'],
  nativeFree: ['nativeFree', 'nativeInitial'],
  nativeLife: ['nativeLife', 'nativeLifeInitial'],
  technique: ['craft', 'format', 'routes'],
  knowledge: ['preference', 'memory'],
  contextReading: ['preference', 'memory', 'preferenceAlone', 'memoryAlone'],
  editReadings: ['editPath', 'freeMain', 'freeInitial'],
  positionReading: ['reverseFree'],
  sketchReadings: ['sketchFree', 'sketchPath', 'sketchMain'],
  arcReadings: ['arcFree', 'arcMain', 'arcSketch'],
  lifeReadings: ['offstageMain', 'offstageFree', 'freeMain', 'offstageFirst'],
  sceneReadings: ['sceneB', 'sceneF', 'sceneJ', 'sceneD'],
  openReadings: ['openMain'],
  openClient: ['openNative'],
  futureReadings: ['futureMain','futureFirst'],
  futureClient: ['futureNative'],
  crossedReadings: ['onGeneral', 'onAssistant', 'bySelf', 'byGeneral'],
  skillReadings: ['craft', 'scene', 'narrow'],
  afterwardReading: ['aftermath', 'aftermathBare'],
  exploreReadings: ['rehearsed', 'combined', 'improvised'],
  exploreProcess: ['picked', 'absorbed', 'recast', 'plain'],
  discussReading: ['coauthorInitial', 'coauthor', 'handover'],
  mappedReading: ['mappedClient'],
  traceReadings: ['pursue','tracePlain','lookup'],
  traceClient: ['traceNative', 'native'],
  milestones: ['main'],
};
export type Assignment = { item: StudyItem } & ({ method: Method; splitDelivery?: boolean } | { pairing: Pairing } |
  { solo: SoloReading['source']; hash: string });

const singlePairs = {
  letters: 'main',
  freeLetters: 'freeMain',
  lifeLetters: 'offstageMain',
  sceneLetters: 'sceneB',
  openLetters: 'openMain',
  futureLetters: 'futureMain',
} as const;
export const isLetterBatch = (name: BatchName): name is keyof typeof singlePairs =>
  Object.hasOwn(singlePairs, name);
export type BatchOrder = Pick<StudyOrder, 'id' | 'model' | 'effort' | 'observer'> & {
  name: BatchName;
  manifest: string[];
  maximum: number;
};

// Opening, completion, full read, optional revision and comparison.
export const splitEditLimit = 5;
function writingCalls(row: StudyItem, m: Method) {
  const b = row.brief;
  if (m === 'splitEdit') return splitEditLimit;
  if (m === 'A' || m === 'noLookup') return 1;
  if (m === 'freeEdit' || m === 'generalSelf') return 2;
  if (m === 'assistantEdited' || m === 'openSelf' || wholeReading(m)) return 3;
  if (isOpeningExperiment(m)) return 4;
  if (m === 'sketchEdit' || m === 'arcEdit' || (m === 'E' && reuseDraft(b))) return 3;
  const lookup = b.series ? b.series.chapter > 1 : studyReading(b).ask;
  return (m === 'B' || m === 'E' || m === 'twoFutures' ? 4 : 1) + (lookup ? 1 : 0);
}

// The longer volume requires an explicit end selection. Keep the existing
// default for authors who start from the shortcut without changing it.
export const defaultSerialLength = 24;
export const maxSerialLength = 30;

// This is a preview. The main process also checks the original saved copy,
// task state and hash before letting a revision reuse any prose.
export function draftMissing(item: StudyItem, method: Method, model: string, effort: StudyOrder['effort']) {
  if (crossedRevision(method)) return !crossedSeeds(item,model,effort);
  return usesAssistantDraft(item.brief, method) &&
    !item.attempts.some(a => a.method === 'D' && a.model === model && a.effort === effort &&
      a.state === 'completed' && a.finalHash && a.briefHash === item.hash);
}

// Only propose a contiguous run. The main process still checks the order and
// reopens each earlier manuscript before making a request.
export function serialRun(book: StudyNotebook, method: Method, model: string, effort: StudyOrder['effort']) {
  const choices: { chapter: number; number: string; maximum: number }[] = [];
  let maximum = 0;
  if (method === 'revisit') return { choices };
  for (const item of book.items) {
    const s = item.brief.series;
    if (!s || choices.length >= maxSerialLength) break;
    const needed = s.chapter <= s.common ? 'noLookup' : method;
    const attempts = item.attempts.filter(a => a.method === needed);
    if (attempts.length) {
      if (choices.length) break;
      if (!attempts.some(a => a.state === 'completed' && a.finalHash && a.briefHash === item.hash &&
          a.model === model && a.effort === effort)) return { choices, blocked: item.brief.number };
      continue;
    }
    if (!seriesEligible(item.brief, method)) {
      if (!choices.length && s.chapter <= s.common) return { choices, blocked: item.brief.number };
      break;
    }
    if (draftMissing(item, method, model, effort)) return { choices, draftNeeded: item.brief.number };
    maximum += writingCalls(item, method);
    choices.push({ chapter: s.chapter, number: item.brief.number, maximum });
  }
  return { choices };
}

// The search question is fixed, the passages chosen by the model are not.
// Distinct empty deliveries can be counted as absent, never as one prompt.
function differentHits(brief: StudyItem['brief'], first: StudyStep['task'], next: StudyStep['task']) {
  const a = first.historyReading, b = next.historyReading;
  if (!a || !b || !/^[a-f0-9]{64}$/.test(a.requestHash) || a.requestHash !== b.requestHash ||
      first.writerFormat !== next.writerFormat || first.calls?.length !== 2 ||
      first.calls[0].phase !== '查找前文' || first.calls[0].promptCharacters !== next.calls?.[0]?.promptCharacters)
    return false;
  const positions = (pages: typeof a.pages) => pages.map(p => [p.source,p.start,p.end]);
  for (const task of [first,next]) {
    const {pages} = task.historyReading!;
    if (!Array.isArray(pages) || pages.length > 6 || !pages.every(p => {
      const match = /^manuscript\/第([1-9]\d*)章\.md$/.exec(p.source);
      const original = match && brief.history[Number(match[1]) - 1];
      return !!original && Number.isInteger(p.start) && Number.isInteger(p.end) &&
        p.start >= 0 && p.end > p.start && p.end <= original.length && /^[a-f0-9]{64}$/.test(p.hash) &&
        task.materialSummary?.some(m => m.source === p.source && m.hash === p.hash && m.characters === p.end-p.start);
    })) return false;
  }
  return JSON.stringify(positions(a.pages)) !== JSON.stringify(positions(b.pages));
}

/** Two recorded empty attempts at an independent baseline need not strand
 * unrelated drafts. Never substitute another draft, extend a series, or
 * discard a rejected, partially delivered or live response. */
function emptyDraft(item: StudyItem, method: 'B' | 'D' | 'twoFutures' | 'openSelf', model: string, effort: StudyOrder['effort']) {
  const {brief} = item;
  if (brief.series || brief.manuscript || brief.selection ||
    brief.mode !== 'continue' || item.conversation) return false;
  const attempts = item.attempts.filter(a => a.method === method);
  if (attempts.length !== 2 || attempts[0].id === attempts[1].id) return false;
  // Only the final writing request can be missing. Keep both completed
  // sketches as evidence and check that the retry used those very answers.
  if (method === 'twoFutures' && (!seriesEligible(brief,method) ||
    !['从开头试想','从近处试想'].every((stage,i)=>{
      const first = attempts[0].steps[i], second = attempts[1].steps[i];
      return first?.stage === stage && second?.stage === stage && first.task.state === 'completed' &&
        second.task.state === 'completed' && first.task.id === second.inherited && !first.inherited &&
        first.answer?.trim() && first.answer.trim() === first.explanation && first.explanation === second.explanation &&
        first.task.inputHash === second.task.inputHash && first.task.promptVersion === second.task.promptVersion &&
        !first.text && !second.text && !first.hash && !second.hash && !first.rejected && !second.rejected;
    }))) return false;
  const draft = method === 'twoFutures' ? 2 : 0;
  const first = attempts[0].steps[draft]?.task;
  if (!first?.id || !attempts[1].steps[draft]?.task.id) return false;
  return attempts.every(a => {
    const s = a.steps[draft];
    const t = s.task;
    const calls = t.calls ?? [];
    const last = calls.at(-1);
    const lookedUp = method === 'D' && brief.history.length > 0 && studyReading(brief).ask &&
      calls.length === 2 && calls[0].phase === '查找前文' && calls[0].startedAt && calls[0].endedAt &&
      last?.phase === '写作交付';
    return a.state === 'failed' && a.ended && a.model === model && a.effort === effort &&
      a.briefHash === item.hash && !a.finalHash && !a.splitDelivery && a.steps.length === draft + 1 &&
      s.stage === '初稿' && !s.text && !s.hash && !s.rejected && !s.inherited &&
      !s.answer && !s.answerHash && !s.copy && !s.copyFolder &&
      t.role === 'writer' && t.state === 'failed' && t.endedAt &&
      /^[a-f0-9]{64}$/.test(t.inputHash ?? '') &&
      // B hashes the submitted request. D's context id also names its
      // independent copy, so compare the actual rendered prompt instead.
      (method !== 'D' ? t.inputHash === first.inputHash :
        /^[a-f0-9]{64}$/.test(t.promptDigest ?? '') && (t.promptDigest === first.promptDigest ||
          (lookedUp && differentHits(brief,first,t)))) &&
      t.promptVersion && t.promptVersion === first.promptVersion &&
      (lookedUp || (calls.length === 1 && !t.usage)) && last?.startedAt && last.endedAt &&
      !last.usage && last.metered === false;
  }) && first.id !== attempts[1].steps[draft].task.id;
}

export function batchPlan(book: StudyNotebook, name: BatchName, model: string, effort: StudyOrder['effort']) {
  const jobs: Assignment[] = [];
  const invalid: { number: string; pairing: Pairing }[] = [];
  const missing: { number: string; method: Method; failures: number }[] = [];
  const unpaired: { number: string; pairing: Pairing }[] = [];
  const exclusions: string[] = [];
  let maximum = 0;
  const series = book.items[0].brief.series;
  if (['transfer', 'discussReading', 'mappedReading'].includes(name) && !book.items.every(i => i.conversation))
    throw Error('请先核对这本书的共创对话和各章交稿。');
  if (name === 'common' && !series?.common) throw Error('本组没有共同前史。');
  if (name === 'milestones' && !series) throw Error('请先选连载。');
  const lastWritten = name === 'milestones' ? Math.min(...['B', 'E'].map(method => book.items.reduce(
    (last, item) => item.attempts.some(a => a.method === method) ? item.brief.series!.chapter : last, 0))) : 0;
  const rows = book.items.filter((row) => {
    if (name === 'transfer' || name === 'mappedReading') return row.conversation?.ordinal === 1;
    if (name === 'discussReading') return [1, 3, 5].includes(row.conversation?.ordinal ?? 0);
    const s = row.brief.series;
    if (name === 'milestones') return !!s && s.chapter > s.common && s.chapter <= lastWritten &&
      (s.chapter === 1 || s.chapter === 5 || s.chapter % 10 === 0);
    return s ? (name === 'common' ? s.chapter <= s.common : s.chapter > s.common) : true;
  });
  if (name === 'milestones' && !rows.length) throw Error('还没有写到第一个可对读的章节。');
  const error = (item: StudyItem) =>
    Error('请先单独核对第 ' + item.brief.number + ' 篇。运行条件不一致、缺稿或有中断时不能整批重试。');
  for (const [i, item] of rows.entries()) {
    const { brief } = item;
    const independent = !brief.history.length &&
      ['editExperiment', 'editReadings', 'primary', 'freeLetters', 'positionReading'].includes(name);
    const future = ['futureReadings','futureLetters','futureClient'].includes(name) && seriesEligible(brief,'twoFutures');
    const opening = ['openPair','openReadings','openLetters','openClient'].includes(name) && seriesEligible(brief,'openSelf');
    const withoutB = (independent || (future && name !== 'futureClient') || (opening && name !== 'openClient')) &&
      emptyDraft(item, 'B', model, effort);
    const withoutD = (independent || (name === 'enhanced' && brief.history.length > 0)) &&
      emptyDraft(item, 'D', model, effort);
    const alternate = opening ? 'openSelf' : 'twoFutures';
    const withoutAlternate = (opening || future) && emptyDraft(item,alternate,model,effort);
    // A missing side must not hide a different, unresolved failure.
    if ((name === 'futureReadings' || name === 'openReadings') && withoutB !== withoutAlternate) {
      const other = sampleOf(item, withoutB ? alternate : 'B');
      if (!other || other.model !== model || other.effort !== effort) throw error(item);
    }
    if (withoutD && item.attempts.some(a => usesAssistantDraft(brief,a.method))) throw error(item);
    for (const [method,absent] of [['B',withoutB],['D',withoutD],[alternate,withoutAlternate]] as const) {
      if (!absent) continue;
      missing.push({number:brief.number, method, failures:2});
      exclusions.push(item.hash + '/missing/' + method + '/2');
    }
    if (isLetterBatch(name)) {
      if (brief.series) throw Error('单独试读请选非连载的独立篇，读者只看这一章。');
      const key = singlePairs[name];
      if (withoutB || withoutD || withoutAlternate) {
        if (withoutB && (withoutD || withoutAlternate)) continue;
        const solo = pairings[key][withoutB ? 1 : 0];
        const sample = sampleOf(item, solo);
        if (!sample || sample.model !== model || sample.effort !== effort) throw error(item);
        if (!item.letters?.some(l => sampleOf(item, l.source)?.text === sample.text)) {
          jobs.push({item, solo, hash:sample.hash});
          maximum++;
        }
        continue;
      }
      const pair = pairOf(item,key);
      if (!pair || pair[0].model !== model || pair[0].effort !== effort) throw error(item);
      // A reader judges exactly the visible prose. Count the same prose only
      // once even across separate batches, including an unanswered attempt.
      const seen = new Set(item.letters?.map(r => sampleOf(item,r.source)?.text));
      for (const side of i % 2 ? [1,0] as const : [0,1] as const) {
        const solo = pairings[key][side];
        if ((side === 1 && pair[0].text === pair[1].text) || seen.has(pair[side].text)) continue;
        jobs.push({item, solo, hash: pair[side].hash});
        maximum++;
      }
    }
    if (['memory','fourContexts','contextReading'].includes(name) && (!brief.preference || !brief.memories?.length))
      throw Error('写法和原句记录需同时提供。');
    // Only independent one-draft conditions can be absent. A missing baseline
    // must never unlock a revision, a later chapter or a replacement ballot.
    if (name === 'fourContexts' || name === 'contextReading') {
      for (const method of contextMethods) {
        const prior = item.attempts.filter(a => a.method === method);
        if (!prior.length && name === 'fourContexts') continue;
        if (!prior.length || prior.some(a => a.model !== model || a.effort !== effort ||
          a.briefHash !== item.hash || !['failed', 'completed'].includes(a.state))) throw error(item);
        if (sampleOf(item, method)?.text) continue;
        if (brief.series || prior.some(a => a.state !== 'failed' || !a.ended || a.finalHash ||
          a.steps.length !== 1 || a.steps.some(s => s.stage !== '初稿' || s.task.role !== 'writer' ||
            s.task.state !== 'failed' || !s.task.calls?.length || !s.task.calls.every(c => c.endedAt) ||
            s.text || s.hash || s.rejected))) throw error(item);
        missing.push({ number: brief.number, method, failures: prior.length });
        exclusions.push(item.hash + '/missing/' + method + '/' + prior.length);
      }
    }
    const methods = writings[name] ?? [];
    // Counterbalance which side writes first. The edit still follows its own draft.
    const ordered: Method[] =
      name === 'skillTrial' ? skillOrders[i % skillOrders.length]
        : name === 'fourContexts' ? contextOrders[i % contextOrders.length]
        : name === 'traceTrial' ? lookupOrders[i % lookupOrders.length]
        : name === 'explore' ? openingOrders[i % openingOrders.length]
        : name === 'openingLife' ? lifeOrders[i % lifeOrders.length]
        : name === 'crossed' && i%2!==0 ? [...methods].reverse()
        : i % 2 === 0 || !methods.includes('B') ? methods
        : name === 'editExperiment' ? ['D', 'freeEdit', 'E', 'B']
        : [...methods.filter((m) => m !== 'B'), 'B'];
    for (const method of ordered) {
      if (crossedRevision(method) && draftMissing(item,method,model,effort))
        throw Error('第 '+brief.number+' 篇需同条件的通用深写和助手初稿，仅限无前文、无共创的独立开篇。');
      if (withoutB && method === 'B') continue;
      if (withoutAlternate && method === alternate) continue;
      if (withoutD && (method === 'D' || usesAssistantDraft(brief,method))) continue;
      if ((name === 'sketch' || name === 'arc') && draftMissing(item, method, model, effort))
        throw Error('请先用相同模型和推理力度完成第 ' + item.brief.number + ' 篇的助手初稿。');
      if (method === 'traceLookup' && !seriesEligible(brief, method)) throw Error('请选需补读的独立续写。');
      if (method === 'twoFutures' && !seriesEligible(brief, method)) throw Error('请选择至少带三章前文的独立空章续写。');
      if (method === 'mapDraft' && (item.conversation?.turn.model !== model || item.conversation.turn.effort !== effort))
        throw Error('必须沿用同一模型和推理力度。');
      if (!seriesEligible(brief, method)) throw Error(isOpeningExperiment(method)
        ? '这组比较只用于无前文、无原稿的独立开篇。' : '本组连载不适用这种组合。');
      const prior = item.attempts.filter((x) => x.method === method);
      if (prior.length) {
        if (name === 'fourContexts') continue;
        if (!prior.some((x) => x.state === 'completed' && x.model === model && x.effort === effort))
          throw error(item);
        continue;
      }
      jobs.push({ item, method });
      maximum += writingCalls(item, method);
    }
  }
  // Finish all primary votes before starting secondary comparisons.
  for (const pairing of readings[name] ?? []) {
    for (const item of rows) {
      if (name === 'discussReading' && pairing !== 'coauthor' && item.conversation?.ordinal !== 1) continue;
      // One unchanged B draft means a single pair of readings, not two
      // independent chances to choose between the same two texts.
      if (pairing === 'futureFirst' && sampleOf(item,'B') && sampleOf(item,'B')?.text===sampleOf(item,'B0')?.text) continue;
      if (passConflict(item, pairing)) throw Error('第 ' + item.brief.number + ' 篇已选另一种阅读次数，不能改读。');
      if (missing.some(m => m.number === item.brief.number && (
        (m.method === 'B' && pairings[pairing].some(k => k === 'B' || k === 'B0')) ||
        ((m.method === 'twoFutures' || m.method === 'openSelf') && pairings[pairing].some(k => k === m.method)) ||
        (m.method === 'D' && pairings[pairing].some(k => ['D','E0','E','freeEdit'].includes(k)))
      ))) {
        if (item.judgments?.some(j => j.pairing === pairing)) throw error(item);
        unpaired.push({number:item.brief.number, pairing});
        continue;
      }
      if (pairing === 'reverseFree' && !positionBaseline(item)) {
        if (item.judgments?.some(j => j.pairing === 'freeMain' && invalidBallot(j))) {
          invalid.push({ number: item.brief.number, pairing: 'freeMain' });
          continue;
        }
        throw Error('第 ' + item.brief.number + ' 篇须先完成通用深写与通读自修的原两读。');
      }
      if (name === 'contextReading' && missing.some(x => x.number === item.brief.number &&
        pairings[pairing].some(source => source === x.method))) {
        if (item.judgments?.some(j => j.pairing === pairing)) throw error(item);
        unpaired.push({ number: item.brief.number, pairing });
        continue;
      }
      const pair = pairOf(item, pairing);
      if (!pair || pair[0].model !== model || pair[0].effort !== effort) throw error(item);
      if (name === 'discussReading' && pairing === 'coauthor' && item.conversation?.ordinal === 1 &&
          pairOf(item, 'coauthorInitial')?.[1].text === pair[1].text) continue;
      const prior = item.judgments?.filter((x) => x.pairing === pairing);
      if (prior?.length) {
        if (!prior.some((x) => x.state === 'completed')) {
          if (!prior.some(invalidBallot)) throw error(item);
          invalid.push({ number: item.brief.number, pairing });
        }
        continue;
      }
      jobs.push({ item, pairing });
      if (pair[0].text !== pair[1].text) maximum += readingPasses(pairing);
    }
  }
  if (maximum > 128) throw Error('这一组合超过 128 次请求，请分开执行。');
  const manifest = jobs.map(
    (job) => 'solo' in job ? job.hash + '/solo/' + job.solo :
      job.item.hash + ('/' + ('method' in job ? 'write/' + job.method : 'read/' + job.pairing))
  );
  if (name==='crossed') for (const job of jobs) {
    if (!('method' in job)) continue;
    const seeds=crossedSeeds(job.item,model,effort)!;
    manifest.push((job.method==='generalSelf'?seeds.B:seeds.D).hash+'/seed/'+job.method);
  }
  if (jobs.length) manifest.push(...exclusions);
  if (manifest.length > 192) throw Error('清单含缺项共超过 192 项，请分开执行。');
  return { jobs, manifest, maximum, rows, invalid, missing, unpaired };
}

// Balance every position and all six orders without changing the original ballots.
const skillOrders: Method[][] = [
  ['D', 'noSkills', 'sceneOnly'],
  ['sceneOnly', 'noSkills', 'D'],
  ['noSkills', 'sceneOnly', 'D'],
  ['D', 'sceneOnly', 'noSkills'],
  ['sceneOnly', 'D', 'noSkills'],
  ['noSkills', 'D', 'sceneOnly'],
];

const lifeOrders: Method[][] = [
  ['B','D','freeEdit','offstage'],
  ['D','freeEdit','offstage','B'],
  ['offstage','B','D','freeEdit'],
  ['offstage','D','freeEdit','B'],
  ['D','freeEdit','B','offstage'],
  ['B','offstage','D','freeEdit'],
];
const openingOrders: Method[][] = [
  ['B', 'rehearsal', 'improvise', 'duet'],
  ['rehearsal', 'duet', 'B', 'improvise'],
  ['duet', 'improvise', 'rehearsal', 'B'],
  ['improvise', 'B', 'duet', 'rehearsal'],
];

// Over four stories each condition occurs once in each position and
// immediately follows every other condition once. Old memory batches keep
// their original execution order, call limit and single-pass ballots.
const contextOrders: Method[][] = [
  ['D', 'noPreference', 'noNotes', 'noMemory'],
  ['noMemory', 'noNotes', 'noPreference', 'D'],
  ['noPreference', 'noMemory', 'D', 'noNotes'],
  ['noNotes', 'D', 'noMemory', 'noPreference'],
];

const lookupOrders: Method[][] = [
  ['noLookup','D','traceLookup'], ['traceLookup','D','noLookup'],
  ['D','traceLookup','noLookup'], ['noLookup','traceLookup','D'],
  ['traceLookup','noLookup','D'], ['D','noLookup','traceLookup'],
];
