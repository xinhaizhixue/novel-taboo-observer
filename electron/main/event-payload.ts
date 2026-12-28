import { SELECTION_LIMIT, QUESTION_LIMIT } from '../../src/shared/reading-question.js';
import { validKeptLines } from '../../src/shared/kept-lines.js';
import { reportedUsage } from '../../src/shared/task-usage.js';
import type { NovelEvent } from '../../src/shared/types.js';

type Fields = Record<string, unknown>;
const keyed = new Set([
  'agent.task',
  'review.report',
  'comment.created',
  'comment.updated',
  'task.upsert',
  'goal.upsert',
  'fact.upsert',
  'fact.removed',
  'fact.recovered',
  'proposal.created',
  'proposal.updated',
]);
const text = (input: unknown): input is string => typeof input === 'string';
const object = (input: unknown): input is Fields =>
  !!input && typeof input === 'object' && !Array.isArray(input);
const texts = (input: unknown) => Array.isArray(input) && input.every(text);

function invalid(label: string): never {
  throw new Error(label + '内容损坏');
}

function strings(value: Fields, fields: string[], label: string) {
  for (const field of fields) if (value[field] != null && !text(value[field])) invalid(label);
}
function lists(value: Fields, fields: string[], label: string, defaultEmpty = false) {
  for (const name of fields) {
    if (defaultEmpty) value[name] ??= [];
    if (value[name] != null && !texts(value[name])) invalid(label);
  }
}
function records(value: Fields, field: string, label: string, required: string[] = []) {
  const input = value[field];
  if (input == null) return [];
  if (!Array.isArray(input) || !input.every((item) => object(item) && required.every((k) => text(item[k]))))
    invalid(label);
  return input as Fields[];
}
function hashes(value: Fields, fields: string[], label: string) {
  for (const name of fields) {
    const map = value[name];
    if (map != null && (!object(map) || !Object.values(map).every(text))) invalid(label);
  }
}
function evidence(value: Fields, label: string) {
  value.evidence ??= [];
  records(value, 'evidence', label, ['filePath', 'quote']);
}

function task(value: Fields, row: NovelEvent) {
  strings(value,['reusedReadingId','readingQuestion'],'任务');
  if (value.readingLens !== undefined && (!(value.readingLens==='reader'||value.readingLens==='editor') || value.observation!=='selection' || !value.readingRange || value.readingQuestion)) invalid('任务');
  if (value.selectedOnly !== undefined && (value.selectedOnly !== true || !value.readingQuestion)) invalid('任务');
  const range=value.readingRange;
  if(range!=null && (!object(range) || value.role!=='observer' || value.observation!=='selection' ||
      typeof range.start!=='number' || typeof range.end!=='number' || !Number.isSafeInteger(range.start) ||
      !Number.isSafeInteger(range.end) || range.start<0 || range.end<=range.start || range.end-range.start>SELECTION_LIMIT))invalid('任务');
  if(value.readingQuestion!=null && (!range || !text(value.readingQuestion) ||
     !value.readingQuestion.trim() || value.readingQuestion.length>QUESTION_LIMIT)) invalid('任务');
  const label = '任务';
  strings(
    value,
    [
      'id',
      'title',
      'description',
      'status',
      'kind',
      'assignee',
      'agentWork',
      'authorDecision',
      'whyNow',
      'aiPreAnalysis',
      'latestRunId',
      'revisedAfterRunId',
      'authorAcceptedAt',
      'cancellationReason',
    ],
    label
  );
  lists(value, ['links', 'dependencies', 'known', 'missingDecisions', 'completionCriteria'], label, true);
  lists(value, ['readPaths', 'writePaths', 'authorReviewedReports'], label);
  hashes(value, ['authorAcceptedHashes'], label);
  value.title ??= '早期任务';
  value.description ??= '';
  value.status ??= 'next';
  value.createdAt ??= row.createdAt;
  value.updatedAt ??= row.createdAt;
}

function run(value: Fields, row: NovelEvent) {
  const label = '运行记录';
  if (!text(value.state) || !text(value.role)) invalid(label);
  strings(
    value,
    [
      'objective',
      'startedAt',
      'endedAt',
      'error',
      'finalMessage',
      'explanationKey',
      'promptVersion',
      'chapterReplyId',
      'adapterId',
      'model',
      'mode',
      'creativeTaskId',
      'authorReviewId',
      'workId',
      'revisionNote',
      'primaryFile',
      'inspectedAt',
    ],
    label
  );
  if(value.inspectedVersions!=null&&(!object(value.inspectedVersions)||!Object.values(value.inspectedVersions).every(text)))
    invalid('已核对版本');
  value.objective ??= '';
  value.startedAt ??= row.createdAt;
  lists(value, ['scope', 'changedFiles', 'completionCriteria'], label, true);
  lists(
    value,
    [
      'authorNotes',
      'omittedFactIds',
      'readPaths',
      'writePaths',
      'concurrentAuthorFiles',
      'concurrentAgentFiles',
      'commentIds',
      'contextSources',
      'contextGaps',
      'appliedSkills',
    ],
    label
  );
  value.startHashes ??= {};
  hashes(value, ['startHashes', 'deliveryHashes'], label);
  for (const item of records(value,'styleProposals',label,['text','category'])){
    if(!['preference','strength','improvement','boundary','voice'].includes(String(item.category)))invalid(label);
    if(records(item,'feedback',label,['commentId','messageId']).length<2)invalid(label);
  }
  records(value, 'notes', label, ['path', 'quote', 'observation']);
  lists(value,['readingLimits'],label);
  for(const finding of records(value,'findings',label,['category','basis','subject','observation'])){
    strings(finding,['preserve','advice','when'],label);
    const quotes=records(finding,'sources',label,['filePath','quote','hash']);
    if(!quotes.length||!quotes.every(quote=>Number.isSafeInteger(quote.start)&&Number.isSafeInteger(quote.end)))invalid(label);
  }
  records(value,'factBasis',label,['id','hash']);
  records(value,'goalBasis',label,['id','hash']);
  records(value, 'verifiedTextFiles', label, ['path']);
  if (value.revisionVerdict !== undefined) {
    const choice = value.revisionVerdict;
    if(!object(choice)||!['choice','leftQuote','rightQuote','reason','risk','originalHash','candidateHash','requestHash'].every(k=>text(choice[k]))||
      !['left','right'].includes(String(choice.contender))||typeof choice.adopt!=='boolean'||typeof choice.stored!=='boolean') invalid(label);
  }
  if (value.openingSaved !== undefined) {
    const opening = value.openingSaved;
    if (!object(opening) || !text(opening.hash) || !text(opening.promptHash) ||
        !Number.isSafeInteger(opening.han) || Number(opening.han) < 0) invalid(label);
  }
  if (value.historyReading !== undefined) {
    const history = value.historyReading;
    if (!object(history) || !texts(history.terms) || !Array.isArray(history.chapters) ||
      !history.chapters.every(Number.isSafeInteger) || !Array.isArray(history.pages)) invalid(label);
    if (history.skippedTerms !== undefined && (!Array.isArray(history.skippedTerms) ||
      history.skippedTerms.length > 5 || !history.skippedTerms.every(t => text(t) && /^\p{Script=Han}$/u.test(t))))
      invalid(label);
    for(const page of [...records(history,'pages',label,['source','hash']), ...records(history,'previews',label,['source','hash'])])
      if(!Number.isSafeInteger(page.start)||!Number.isSafeInteger(page.end)||
        (page.reminder!==undefined&&page.reminder!==true)) invalid(label);
  }
  for(const row of records(value, 'materialSummary', label, ['title', 'source'])) strings(row,['hash'],label);
  for (const choice of records(value,'materialChoices',label,['kind','source'])){
    strings(choice,['hash'],label);
    if(typeof choice.included!=='boolean')invalid(label);
  }
  if(value.navigationScope!=null&&value.navigationScope!=='work')invalid(label);
  if(value.allowNetwork!=null&&typeof value.allowNetwork!=='boolean')invalid(label);
  for (const call of records(value, 'calls', label, ['phase', 'startedAt'])) {
    if (!Number.isFinite(call.promptCharacters)) invalid(label);
    if(call.metered!=null&&typeof call.metered!=='boolean')call.metered=false;
    if (call.usage !== undefined && !reportedUsage(call.usage)) {
      delete call.usage;
      call.metered = false;
    }
    strings(call, ['endedAt'], label);
  }
  const coverage=value.coverage;
  if(coverage!=null){
    if(!object(coverage)||!Array.isArray(coverage.ranges)||typeof coverage.partial!=='boolean')invalid(label);
    const ranges=records(coverage,'ranges',label);
    if(!ranges.length||ranges.length>3||!ranges.every(row=>Number.isSafeInteger(row.start)&&Number.isSafeInteger(row.end)&&Number(row.start)>=0&&Number(row.start)<Number(row.end)))invalid(label);
  }
  const excerpts=records(value,'checkedExcerpts',label,['quote','summary']);
  if(excerpts.length>3||!excerpts.every(row=>Number.isSafeInteger(row.start)&&Number.isSafeInteger(row.end)&&Number(row.start)>=0&&Number(row.start)<Number(row.end)))invalid(label);
  const old = value.retiredScope;
  if (old != null && (!object(old) || !texts(old.scope))) invalid(label);
  if (!reportedUsage(value.usage)) delete value.usage;
  const reading=value.readingRef;
  if(reading!=null&&(!object(reading)||!text(reading.runId)||!Number.isSafeInteger(reading.index)||Number(reading.index)<0||
    (reading.range!=='selection'&&reading.range!=='chapter'))) invalid(label);
  if(value.keepPassages!=null&&!validKeptLines(value.keepPassages))invalid(label);
  for (const field of ['readingExcerpt', 'passage']) {
    const item = value[field];
    if (
      item != null &&
      (!object(item) || !text(item.quote) || !Number.isInteger(item.start) || !Number.isInteger(item.end))
    )
      invalid(label);
  }
}

function review(value: Fields, row: NovelEvent) {
  const label = '审阅报告';
  if (!Array.isArray(value.sources)) throw new Error('报告缺少审阅范围');
  records(value, 'sources', label, ['filePath', 'hash']);
  strings(
    value,
    [
      'summary',
      'scope',
      'status',
      'taskId',
      'primaryFile',
      'completedAt',
      'writingRequirements',
      'sourceWriterTaskId',
      'earlierReference',
      'reusedReadingId',
      'batchId',
    ],
    label
  );
  const grouping=value.batchPlan;
  if (grouping != null) {
    if(!object(grouping) || !value.batchId) invalid(label);
    strings(grouping,['volume'],label);
    const {ordinal,total,window}=grouping;
    if(typeof ordinal!=='number' || typeof total!=='number' || typeof window!=='number' ||
       ![ordinal,total,window].every(Number.isSafeInteger) || ordinal<1 || total<ordinal || window<2 || window>5) invalid(label);
  }
  value.summary ??= '';
  value.createdAt ??= row.createdAt;
  value.primaryFile ??= (value.sources[0] as Fields | undefined)?.filePath ?? '';
  lists(value, ['commentIds', 'gaps', 'omittedPaths'], label, true);
  lists(value, ['requestedPaths', 'alignmentPaths'], label);
  hashes(value, ['requestedHashes'], label);
  if (value.attemptedCheck != null && value.attemptedCheck !== 'changes' && value.attemptedCheck !== 'reader' && value.attemptedCheck !== 'full') invalid(label);
  if (value.requestedHashes != null) {
    const paths = new Set(value.requestedPaths as string[] | undefined);
    if (Object.keys(value.requestedHashes as Fields).some(file=>!paths.has(file))) invalid(label);
  }
  value.assessments ??= [];
  value.unanchored ??= [];
  for (const item of records(value, 'assessments', label, ['dimension', 'finding', 'status']))
    evidence(item, label);
  for (const item of records(value, 'chapterReadings', label, ['filePath', 'change'])) evidence(item, label);
  records(value, 'unanchored', label, ['filePath', 'quote', 'summary', 'reason']);
  for (const target of records(value, 'recheckTargets', label, ['filePath', 'commentId', 'quote']))
    strings(target, ['decisionQuote','lastDecision','summary','suggestion','version'], label);
  for (const item of records(value, 'rechecks', label, [
    'filePath',
    'commentId',
    'quote',
    'reason',
    'result',
  ])) {
    if (item.anchor != null) anchor(item.anchor, label);
  }
  for(const row of records(value, 'coldResolutions', label, ['filePath', 'quote', 'decision', 'reason'])){
    if (row.evidence!=null) evidence(row,label);
    const proof=row.choice;
    if (proof!=null) {
      if(!object(proof) || !['messageId','commentId','hash'].every(key=>text(proof[key]) && proof[key]) ||
         row.decision!=='author-choice' || !Array.isArray(row.evidence) || typeof proof.evidenceIndex!=='number' ||
         !Number.isSafeInteger(proof.evidenceIndex) || !row.evidence[proof.evidenceIndex]) invalid(label);
    }
  }
  for(const row of records(value,'commentSources',label,['commentId','filePath','quote'])) {
    if(!Number.isSafeInteger(row.start)||!Number.isSafeInteger(row.end))invalid(label);
    evidence(row,label);
  }
  records(value, 'quoteNormalizations', label, ['filePath', 'quote', 'originalQuote']);
  if (value.taskAlignment != null) {
    if (!object(value.taskAlignment) || !text(value.taskAlignment.finding)) invalid(label);
    evidence(value.taskAlignment, label);
  }
  const cold = value.coldReading;
  if (cold != null) {
    if (!object(cold) || !Array.isArray(cold.readings)) invalid(label);
    for (const item of records(cold, 'readings', label, ['filePath', 'quote', 'understanding'])) {
      item.frictions ??= [];
      records(item, 'frictions', label, ['quote', 'difficulty', 'suggestion']);
      for(const trace of records(item,'sceneTrace',label,['quote']))strings(trace,['readerQuestion','actionAndResult','immediateGoal','bridge','placeAndPeople','readerInference','clarity'],label);
      for(const check of records(item,'dialogueChecks',label,['quote']))strings(check,['intendedAction','priorEvidence','basis'],label);
    }
  }
}
function anchor(value: unknown, label: string) {
  if (!object(value) || !text(value.filePath) || !text(value.quote)) invalid(label);
  strings(value, ['prefix', 'suffix', 'snapshotId', 'snapshotHash', 'currentHash'], label);
  value.prefix ??= '';
  value.suffix ??= '';
  if (!Number.isSafeInteger(value.start) || !Number.isSafeInteger(value.end)) invalid(label);
}

function proposal(value: Fields) {
  const label = '路线';
  strings(value, ['sourceFile', 'title', 'diagnosis', 'recommendedGoal', 'sourceTaskId'], label);
  lists(value, ['authorConstraints', 'highImpactQuestions', 'selectedRouteIds'], label);
  value.highImpactQuestions ??= [];
  value.routes ??= [];
  for (const item of records(value, 'routes', label, ['id', 'title', 'pitch'])) {
    strings(item, ['effect', 'followUpImpact', 'firstChapterGoal'], label);
    lists(item, ['causalChain', 'tradeoffs', 'risks', 'requiredSetup'], label, true);
  }
}

/** On replay, check fields consumed by the UI and context assembler before freezing them.
 * Defaults only supply missing legacy structure. Never infer evidence, success or access.
 * Unknown event types and original project bytes remain untouched. */
export function validatePayload(row: NovelEvent) {
  if (
    !keyed.has(row.type) &&
    !['file.changed', 'file.moved', 'project.position', 'story.note'].includes(row.type)
  )
    return;
  const value: unknown = row.payload;
  if (!object(value) || (keyed.has(row.type) && (!text(value.id) || !value.id.trim())))
    throw new Error('没有有效的记录内容');
  strings(value, ['createdAt', 'updatedAt'], '记录日期');
  switch (row.type) {
    case 'agent.task':
      return run(value, row);
    case 'review.report':
      return review(value, row);
    case 'task.upsert':
      return task(value, row);
    case 'goal.upsert':
      strings(value, ['title', 'description', 'authority', 'status', 'target', 'filePath'], '目标');
      break;
    case 'proposal.created':
    case 'proposal.updated':
      return proposal(value);
    case 'comment.created':
    case 'comment.updated':
      delete value.explanation;
      anchor(value.anchor, '意见');
      if (!text(value.summary) || !Array.isArray(value.messages)) invalid('意见');
      for (const item of records(value, 'messages', '意见', ['body']))
        strings(item, ['source', 'id', 'createdAt','decisionQuote'], '意见');
      strings(value, ['evidence', 'issueType', 'suggestedAction', 'status', 'severity', 'taskId','originalQuote'], '意见');
      value.updatedAt ??= row.createdAt;
      value.createdAt ??= row.createdAt;
      value.reviewCount ??= 0;
      value.evidence ??= '';
      value.suggestedAction ??= '';
      if (!Number.isFinite(value.reviewCount)) invalid('意见');
      break;
    case 'fact.removed':
      if (row.source !== 'author' || !text(value.updatedAt) || !value.updatedAt) invalid('移除故事记录');
      break;
    case 'fact.recovered':
      if (row.source !== 'author' || !text(value.deletion) || !value.deletion) invalid('找回故事记录');
      break;
    case 'fact.upsert':
      if (!text(value.statement) || !text(value.subject)) invalid('故事资料');
      strings(value, ['when', 'thread', 'category', 'sourceNote', 'status','knownBy','unknownTo'], '故事资料');
      value.updatedAt ??= row.createdAt;
      evidence(value, '故事资料');
      if (value.followUp != null) {
        if (!object(value.followUp) || !text(value.followUp.id)) invalid('资料关联任务');
        task(value.followUp, row);
      }
      if (value.change != null) {
        if (!object(value.change)) invalid('资料修改记录');
        strings(value.change, ['previous', 'reason', 'action', 'restoreStatus'], '资料修改记录');
        lists(value.change, ['sourcePaths'], '资料修改记录', true);
      }
      break;
    case 'file.moved':
      if (!text(value.from) || !text(value.to)) invalid('移动记录');
      break;
    case 'project.position':
      strings(value, ['filePath', 'stage', 'focus'], '写作进度');
      break;
  }
}
