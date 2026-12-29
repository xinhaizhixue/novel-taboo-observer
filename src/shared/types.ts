import type { ReplaceRange,ReplacementDecision,ReplacementPreview,ReplacementReceipt,ReplacementResult } from './manuscript-replace.js';
import type { SubmissionScope, SubmissionPreview } from './submission.js';
import type { DEFAULT_SETTINGS } from './constants.js';

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type Settings = typeof DEFAULT_SETTINGS;
export type SaveState = 'saved' | 'dirty' | 'saving' | 'agent-editing' | 'observer-running' | 'stale-analysis' | 'conflict';
export type EventSource = 'author' | AgentRole | 'system' | 'agent';
export type TaskStatus = 'now' | 'next' | 'blocked' | 'completed' | 'cancelled';
export type TaskKind = 'writing' | 'planning' | 'canon' | 'research' | 'revision' | 'review' | 'release';
export type ScopeLevel = 'series' | 'work' | 'volume' | 'chapter' | 'scene' | 'session';
export type FactStatus = 'unverified' | 'author-confirmed' | 'text-explicit' | 'agent-inferred' | 'ai-suggested' | 'conflict' | 'deprecated';
export type AgentRole = 'writer' | 'observer' | 'navigator' | 'architect' | 'canon-keeper' | 'style-coach' | 'researcher' | 'editor' | 'release-assistant' | 'memory-curator';
export type GitPolicy = 'author-checkpoints' | 'local-only';

export interface ProjectManifest {
  schemaVersion: number;
  projectId: string;
  title: string;
  kind: 'series' | 'novel';
  language: string;
  createdAt: string;
  updatedAt: string;
  targetCharacters?: number;
  gitPolicy?: GitPolicy;
  activeWorkId?: string;
  /** Monotonic, including directories currently in the recovery bin. */
  nextWorkNumber?: number;
  works: Array<{ id: string; title: string; manuscriptRoot: string; status: 'planning' | 'serializing' | 'revision' | 'completed';
    targetCharacters?:number; nextNote?:string; completedVersion?:string }>;
  workProfiles?:Record<string,{id:string;snapshot?:string}>;
  authorProfile?: { id: string; snapshot?: string };
}

export interface ProjectFile {
  /** The source is preserved on disk but cannot serve as manuscript evidence. */
  unreadable?:true;
  /** Full UTF-16 length, including title, spacing and notes, for review budgets. */
  textLength?: number;
  /** Optional saved heading for navigation only. Never part of a file grant. */
  chapterSubtitle?: string;
  bodyCharacters?: number;
  /** UTF-16 length after removing headings and author notes for discussion. */
  readingLength?: number;
  hash?: string;
  path: string;
  name: string;
  extension: string;
  category: 'manuscript' | 'canon' | 'planning' | 'research' | 'decision' | 'system' | 'other';
  size: number;
  modifiedAt: string;
}
export interface SearchResult { markOffset?:number; start?:number; end?:number; column?:number; quote?:string; path: string; line: number; excerpt: string }

export interface NovelEvent<T = JsonValue> {
  /** A single user action may have several ordinary JSONL rows. Replay only intact groups. */
  transaction?: { id:string; index:number; size:number };
  workId?: string;
  schemaVersion: number;
  id: string;
  type: string;
  createdAt: string;
  sessionId: string;
  source: EventSource;
  payload: T;
}

export interface Goal {
  /** Chapter file or volume folder this direction concerns. Never a write grant. */
  filePath?: string;
  id: string;
  level: ScopeLevel;
  title: string;
  description: string;
  authority: 'author-pinned' | 'active-task' | 'confirmed-plan' | 'agent-suggestion';
  status: 'active' | 'completed' | 'paused';
  target?: string;
  updatedAt: string;
}

/** Editing a reminder does not assign files to an agent or certify a delivery. */
export type AuthorTaskEdit = Partial<Pick<CreativeTask, 'id' | 'title' | 'description' | 'assignee' | 'level' |
  'status' | 'kind' | 'priority' | 'links' | 'whyNow' | 'completionCriteria' | 'cancellationReason'>> &
  { expectedUpdatedAt?: string };

export interface CreativeTask {
  /** Projection only. The author must choose new links or restore the originals. */
  removedLinks?:string[];
  /** The author has changed the plan since this unsuccessful attempt. */
  revisedAfterRunId?:string;
  readPaths?: string[];
  writePaths?: string[];
  latestRunId?: string;
  authorAcceptedAt?: string;
  authorAcceptedHashes?: Record<string,string>;
  authorReviewedReports?: string[];
  starter?: boolean;
  id: string;
  title: string;
  description: string;
  level: ScopeLevel;
  status: TaskStatus;
  kind: TaskKind;
  assignee: 'author' | AgentRole;
  source: EventSource;
  priority: 'low' | 'normal' | 'high' | 'critical';
  whyNow: string;
  known: string[];
  missingDecisions: string[];
  aiPreAnalysis: string;
  authorDecision: string;
  agentWork: string;
  completionCriteria: string[];
  /** A model review may finish, but this task closes only after the author can read the prose. */
  requiresAuthorReadability?: boolean;
  links: string[];
  dependencies: string[];
  createdAt: string;
  updatedAt: string;
  cancellationReason?: string;
}

export interface TextAnchor {
  filePath: string;
  start: number;
  end: number;
  quote: string;
  prefix: string;
  suffix: string;
  snapshotId: string;
  snapshotHash: string;
  currentHash?: string;
}

export type CommentStatus = 'open' | 'accepted' | 'rejected' | 'deferred' | 'review-requested' | 'resolved' | 'partial' | 'unresolved' | 'intentional' | 'obsolete' | 'stale';
export interface CommentMessage {
  id:string; source:EventSource; body:string; createdAt:string;
  intent?:'decision'|'workflow'; hasReason?:boolean;
  /** The text at the time the author gave this reason, before any subsequent re-anchoring. */
  decisionQuote?:string;
}

export interface RecheckPin {
  id: string;
  version: string;
  hash: string;
  updatedAt: string;
}
export interface RecheckTarget {
  commentId: string; filePath: string; quote: string; summary: string; suggestion: string;
  lastDecision?: string; decisionQuote?:string; version: string;
  sameDraft?: true;
}
export interface RecheckResult {
  commentId: string; filePath: string; quote: string; reason: string;
  result: 'resolved' | 'partial' | 'unresolved' | 'obsolete' | 'unknown';
  version: string; anchor?: TextAnchor;
}
export interface ObserverComment {
  /** Derived from a matching completed explanation, never persisted on the comment. */
  explanation?:{id:string;body:string;quote:string;evidenceCount?:number};
  version?: 'current' | 'historical' | 'needs-review';
  /** Projected only. This page still matches a joint reading whose other pages changed. */
  otherChapterChanged?: true;
  recheckReportId?: string;
  /** Historical resolution only. It says nothing about coverage of the current chapter. */
  pastRecheck?: {reportId:string; result:'resolved'|'obsolete'; quote:string; reason:string};
  originalStatus?: CommentStatus;
  originalQuote?:string;

  id: string;
  issueType: string;
  severity: 'suggestion' | 'warning' | 'blocking';
  summary: string;
  evidence: string;
  suggestedAction: string;
  anchor: TextAnchor;
  status: CommentStatus;
  taskId?: string;
  reviewCount: number;
  messages: CommentMessage[];
  createdAt: string;
  updatedAt: string;
}

export type StoryTurn = 'changed' | 'reversed' | 'fulfilled' | 'expired' | 'reframed' | 'renewed';
export type StoryMoment = Pick<StoryFact, 'statement' | 'when' | 'knownBy' | 'unknownTo' | 'thread'>;
export type RemovedFact = Pick<StoryFact, 'id' | 'category' | 'subject' | 'sourceNote'> & {
  deletion: string;
  at: string;
};
export interface StoryFact {
  knownBy?:string;
  unknownTo?:string;
  id: string;
  category: 'character' | 'relationship' | 'emotion' | 'style-sample' | 'timeline' | 'knowledge' | 'foreshadowing' | 'world-rule' | 'promise' | 'decision';
  subject: string;
  statement: string;
  status: FactStatus;
  evidence: Array<{ filePath: string; quote: string; start?: number; end?: number; hash?:string; paragraphHash?:string; unversioned?:true; purpose?:'payoff'; sourceRemoved?:boolean;
    turn?: {kind: StoryTurn; before: StoryMoment} }>;
  sourceNote?:string;
  needsCheck?:boolean;
  when?:string;
  thread?:'open'|'resolved'|'dropped';
  change?:{action:string;reason?:string;impactId:string;previous:string;retcon?:boolean;sourcePaths:string[];restoreStatus?:FactStatus};
  updatedAt: string;
}

export interface StoryDraft {
  knownBy?:string;unknownTo?:string;
  category:StoryFact['category'];subject:string;statement:string;
  when?:string;thread?:StoryFact['thread'];
  filePath?:string;quote?:string;sourceHash?:string;note?:string;
  sourceStart?:number;uncertain?:boolean;replaceEvidence?:boolean;
  recheckedSources?: Array<{filePath:string; quote:string; originalHash:string; hash:string}>;
}
export type StoryDecision={projectRoot:string;workId?:string}&(
  | {action:'add';draft:StoryDraft}
  | {action:'remove';id:string;updatedAt:string}
  | {action:'recover';id:string;deletion:string}
  | {action:'reaffirm';id:string;updatedAt:string;sources:NonNullable<StoryDraft['recheckedSources']>}
  | {action:'payoff';id:string;updatedAt:string;passage:Passage}
  | {action:'develop';id:string;updatedAt:string;passage:Passage;kind:StoryTurn;now:Omit<StoryMoment,'thread'>}
  | {action:'ignore'|'reconsider';note:string}
  | {action:'edit'|'deprecate'|'restore';id:string;updatedAt:string;impactKey:string;
     draft:StoryDraft;reason?:string;retcon?:boolean;createTask?:boolean;sourceTaskOnly?:boolean}
);

export interface CanonImpactFile {
  filePath: string;
  matches: string[];
  excerpt: string;
  basis?: 'direct' | 'related' | 'phrase' | 'person' | 'common';
  cites?: Array<{ subject: string; related: boolean; label: string; line?: number; quote?: string }>;
}
export interface CanonImpactAnalysis {
  id: string;
  factId: string;
  generatedAt: string;
  impactKey?:string;
  previous: Pick<StoryFact, 'category' | 'subject' | 'statement' | 'status'>;
  proposed: Pick<StoryFact, 'category' | 'subject' | 'statement'>;
  affectedChapters: CanonImpactFile[];
  affectedPlans: CanonImpactFile[];
  relatedFactIds: string[];
  relatedTaskIds: string[];
  warnings: string[];
}

export interface StoryRoute {
  id: string;
  title: string;
  pitch: string;
  effect: string;
  causalChain: string[];
  tradeoffs: string[];
  risks: string[];
  followUpImpact: string;
  requiredSetup: string[];
  firstChapterGoal?: string;
}

export interface NavigationProposal {
  sourceFile?:string;
  resultTaskId?:string;
  id: string;
  kind: 'opening' | 'routes' | 'guidance';
  status: 'pending' | 'confirmed' | 'rejected';
  title: string;
  diagnosis: string;
  authorConstraints?:string[];
  highImpactQuestions: string[];
  recommendedGoal: string;
  planningScope?: 'work';
  routes: StoryRoute[];
  selectedRouteId?: string;
  selectedRouteIds?: string[];
  sourceTaskId: string;
  createdAt: string;
  updatedAt: string;
}

export interface StyleProposal {
  category: AuthorStyleRule['category'];
  text:string;
  feedback:{commentId:string;messageId:string}[];
}

export interface AuthorStyleRule {
  /** Explicit author attribution, never inferred from a single edit or applied across books. */
  focus?: 'book' | 'person' | 'taste';
  person?: string;
  /** Missing means the whole active work. A removed chapter never falls back to a global rule. */
  chapterKey?:string;
  /** A projected candidate. Only an author's decision creates a saved rule. */
  proposedBy?: string;
  id: string;
  category: 'preference' | 'strength' | 'improvement' | 'boundary' | 'voice';
  text: string;
  status: 'candidate' | 'confirmed' | 'rejected';
  evidence: string[];
  createdAt: string;
  updatedAt: string;
}

export interface AuthorProfileSelection {
  selected: Pick<AuthorStyleRule,'id'|'updatedAt'>[];
  includeEvidence: boolean;
}

export interface AuthorProfile {
  /** Suppress older AI suggestions on explicit deletion or editing. */
  dismissedSuggestions?:string[];
  warning?:string;
  schemaVersion: number;
  id: string;
  name: string;
  rules: AuthorStyleRule[];
  updatedAt: string;
}

export interface ContinueCard {
  location: string;
  stage: string;
  lastFile?: string;
  lastWritten?:string;
  lastViewed?:string;
  goal?: Goal;
  focus: string;
  next: CreativeTask[];
  blockers: CreativeTask[];
  importantComments: ObserverComment[];
}

export interface GitFileStatus { path: string; index: string; workingTree: string; category: ProjectFile['category']; origin: 'pre-existing' | 'author' | 'agent' | 'external' | 'unknown' }
export interface GitStatus { branch: string; ahead: number; behind: number; files: GitFileStatus[]; clean: boolean }
export interface GitFileVersions { token?: string; path: string; oldContent: string; newContent: string; oldExists: boolean; newExists: boolean; binary: boolean }
export interface RepositoryInfo { root: string; branch: string; remote?: string; head?: string; clean: boolean; changedFiles: number }

export type ManagedContentCategory = 'manuscript' | 'canon' | 'planning' | 'research' | 'decision';
/** `chapter`/`volume` are retained so older local trash indexes remain readable. */
export type TrashKind = 'file' | 'directory' | 'work' | 'chapter' | 'volume';

export interface TrashImpact {
  token?:string;
  kind: TrashKind;
  category: ManagedContentCategory;
  path: string;
  title: string;
  files: string[];
  characters: number;
  linkedFacts: number;
  linkedTasks: number;
  linkedComments: number;
  linkedAgents: number;
  warnings: string[];
}

export type TrashSummary = Omit<TrashEntry,'filePaths'|'trashPath'|'references'|'work'> & {
  work?: { item: Pick<ProjectManifest['works'][number],'id'|'title'|'manuscriptRoot'> };
};

export interface TrashEntry {
  legacy?:boolean;
  workId?:string;
  id: string;
  kind: TrashKind;
  category?: ManagedContentCategory;
  originalPath: string;
  trashPath: string;
  title: string;
  files: number;
  characters: number;
  createdAt: string;
  filePaths?: string[];
  work?: { item: ProjectManifest['works'][number]; index: number; wasActive: boolean };
  references?: {
    facts: Array<{ id: string; status: FactStatus }>;
    tasks: Array<{ id: string; status: TaskStatus; whyNow: string; cancellationReason?: string }>;
    comments: Array<{ id: string; status: CommentStatus }>;
  };
}

export interface AgentCapabilities {
  persistentSession: boolean;
  resumeSession: boolean;
  appendMessage: boolean;
  cancel: boolean;
  structuredOutput: boolean;
  fileModification: boolean;
  interAgentMessaging: boolean;
  approvalEvents: boolean;
  usage: boolean;
}

export interface AgentAdapterInfo {
  models?: string[];
  id: 'codex' | 'claude' | 'traex';
  name: string;
  command: string;
  available: boolean;
  version?: string;
  reason?: string;
  authenticated?: boolean;
  diagnostic?: string;
  checkedAt?: string;
  capabilities: AgentCapabilities;
}

export type AgentTaskState = 'queued' | 'running' | 'awaiting-author' | 'kept' | 'needs-input' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export interface AgentVerifiedTextFile {
  path: string;
  totalCharacters: number;
  nonWhitespaceCharacters: number;
  hash: string;
}
export type DeliveryCheck = 'manual'|'changes'|'reader'|'full';
export interface DeliveryReview {
  check:DeliveryCheck; adapter:AgentAdapterInfo['id']; model?:string; effort:AgentTaskRecord['reasoningEffort'];
  interval:number;window:number;
  /** Earlier single-reference receipts bind the hash to their only readPath. */
  referenceHash?:string;
  referencePath?:string;
}
export interface ReadingSource { filePath:string;quote:string;hash:string;start:number;end:number }
export interface ManuscriptFinding {
  category:StoryFact['category']|'structure'|'voice';
  subject:string;
  when?:string;
  basis:'explicit'|'inference'|'conflict'|'unknown'|'reading';
  observation:string;
  preserve?:string;
  advice?:string;
  sources:ReadingSource[];
}
export interface PassageCoverage {ranges:Array<{start:number;end:number}>;partial:boolean}
export interface CheckedExcerpt {start:number;end:number;quote:string;summary:string}
export type MaterialChoice = Pick<ContextItem,'kind'|'source'|'included'|'hash'>;
export type MaterialBasis = {id:string;hash:string};
export interface ReadingRef {
  runId: string;
  index: number;
  range: 'selection' | 'chapter';
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

export interface ModelCall {
  phase: string;
  promptCharacters: number;
  startedAt: string;
  endedAt?: string;
  metered?: boolean;
  /** Included in task.usage. Older receipts cannot be split retroactively. */
  usage?: ModelUsage;
}

export interface AgentTaskRecord {
  /** A local history entry only. It cannot serve as a Writer delivery or a review. */
  openingSaved?: { hash: string; han: number; promptHash: string };
  revisionVerdict?:{
    leftQuote:string;rightQuote:string;reason:string;risk:string;stored:boolean;
    choice:import('./reading-votes.js').ReadingChoice;contender:'left'|'right';adopt:boolean;
    originalHash:string;candidateHash:string;requestHash:string;
  };
  historyReading?: {
    requestHash: string; terms: string[]; chapters: number[]; order:'first'|'last'|'both';
    skippedTerms?: string[];
    previews?: Array<{source:string;hash:string;start:number;end:number}>;
    pages: Array<{source:string;hash:string;start:number;end:number;reminder?:true}>;
  };
  onlyChapter?: boolean;
  readingRef?: ReadingRef;
  factBasis?:MaterialBasis[];
  goalBasis?:MaterialBasis[];
  primaryFile?:string;
  navigationScope?:'work';
  materialChoices?:MaterialChoice[];
  omittedFactIds?:string[];
  /** The author inspected an uncertain result. This is not successful delivery. */
  inspectedAt?:string;
  inspectedVersions?:Record<string,string>;
  styleProposals?: StyleProposal[];
  coverage?:PassageCoverage;
  checkedExcerpts?:CheckedExcerpt[];
  findings?:ManuscriptFinding[];
  readingLimits?:string[];
  /** Projection only. Unrestored output or cited file, never a link to a replacement manuscript. */
  removedFiles?:string[];
  retiredScope?: {scope:string[];readPaths?:string[];writePaths?:string[];removedInputs?:string[]};
  reviewAfter?:DeliveryReview;
  changedRange?:{start:number;end:number};
  checkedWriterId?:string;
  explanationKey?:string;
  reviewKey?: string;
  reusedReadingId?: string;
  /** Verified independent read. Only issued if the following check timed out before any output. */
  coldReadAfterTimeout?: string;
  observation?:ObserverRunRequest['mode'];
  readingLens?:ObserverRunRequest['lens'];
  reused?:boolean;
  snapshotHash?:string;
  readingExcerpt?: { start:number; end:number; quote:string };
  /** Original author selection on snapshotHash. An excerpt is only the evidence cited in the reply. */
  readingRange?: { start:number; end:number };
  readingQuestion?: string;
  selectedOnly?: true;
  workId?: string;
  mode?: WritingMode;
  readPaths?: string[];
  writePaths?: string[];
  parentRunId?: string;
  chapterReplyId?: string;
  authorReviewId?: string;
  commentIds?: string[];
  revisionNote?:string;
  contextId?: string;
  contextSources?: string[];
  promptDigest?:string;
  writerFormat?:'edits'|'append'|'passage'|'chapter';
  promptVersion?: string;
  authorNotes?: string[];
  appliedSkills?: string[];
  materialSummary?: Array<{title:string;source:string;hash?:string;characters:number;truncated?:boolean}>;
  contextGaps?:string[];
  inputHash?:string;
  promptCharacters?: number;
  calls?: ModelCall[];
  notes?: Array<{ path: string; quote: string; observation: string }>;
  deliveryHashes?: Record<string, string>;
  keepPassages?: Passage[];
  passage?: Passage;
  usage?: ModelUsage;
  model?: string;
  reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh';
  id: string;
  adapterId: AgentAdapterInfo['id'];
  role: AgentRole;
  state: AgentTaskState;
  objective: string;
  creativeTaskId?: string;
  scope: string[];
  completionCriteria: string[];
  allowNetwork?: boolean;
  sessionId?: string;
  startedAt: string;
  endedAt?: string;
  startHashes: Record<string, string>;
  changedFiles: string[];
  /** Concurrent edits verified against in-process workbench save/move receipts. */
  concurrentAuthorFiles?: string[];
  concurrentAgentFiles?: string[];
  /** Workbench-computed facts. Never trust an Agent's prose summary for these values. */
  verifiedTextFiles?: AgentVerifiedTextFile[];
  finalMessage?: string;
  error?: string;
}

export interface AgentEvent {
  taskId: string;
  type: 'state' | 'message' | 'command' | 'file-change' | 'approval' | 'error' | 'usage' | 'raw';
  at: string;
  payload: JsonValue;
}

export interface AnalysisSnapshot {
  referenceOnly?: boolean;
  id: string;
  filePath: string;
  content: string;
  hash: string;
  editorVersion: number;
  selection?: { start: number; end: number };
  createdAt: string;
}

export interface ContextItem {
  /** Restricts a rebuilt preview to previously offered decisions. Never a source of text. */
  decisionKeys?: string[];
  /** Locally retained exclusion, without a matching source or any excerpt. */
  unmatched?: boolean;
  historySpan?:{start:number;end:number;at:number;term:string;tailStart?:number};
  retrieval?:'previous'|'named'|'history'; previewOnly?:boolean; manual?: boolean; truncated?: boolean; hash?: string; id: string; kind: string; title: string; source: string; content: string; reason: string; characters: number; included: boolean }
export interface ViewScope extends ProjectScope { projectId:string; localCopyId?:string }
export interface ProjectScope { projectRoot:string; workId?:string }
export type PreviewIntent=Pick<AgentRunRequest,'reasoningEffort'|'readingRef'|'creativeTaskId'|'authorReviewId'|'keepPassages'|'adapterId'|'checkAfter'|'reviewReferenceHash'|'reviewReferencePath'|'revisionNote'|'commentIds'|'navigationScope'|'parentRunId'|'chapterReplyId'|'completionCriteria'>;
export interface InvocationPreview {
  writerFormat?:AgentTaskRecord['writerFormat'];
  intent:PreviewIntent;
  signature:string;
  version:string;
  model?:string;
  effort:AgentTaskRecord['reasoningEffort'];
  after?:DeliveryReview;
  methods:{label:string;guidance?:string}[];
  previous?:AgentRunRequest['priorRound'];
  criteria:string[];
}
export interface ContextRequest {
  /** Identities remembered by the open form. These never grant file access. */
  sourceKeys?:Readonly<Record<string,string>>;
  onlyChapter?: boolean;
  intent?:PreviewIntent;
  projectRoot?:string; projectId?:string; workId?:string;
  passage?: Passage;
  preferences?: ContextPack;
  task: string; filePath?: string; content?: string; budget?: number; role?: AgentRole;
  mode?: WritingMode; readPaths?: string[]; writePaths?: string[];
}
export interface ContextPack {
  /** Local identities at preparation time. Do not forward these to the model. */
  sourceKeys?:Readonly<Record<string,string>>;
  onlyChapter?: boolean;
  /** Local exclusions suspended while reading just this chapter. No content or authorisation. */
  heldExclusions?: { sources: Pick<MaterialChoice,'kind'|'source'>[]; factIds?: string[] };
  /** Local chapter identities for validating the selected preferences. Not model input. */
  preferenceTargets?:Record<string,string>;
  /** Hashes of earlier citations, for delivery validation only. Never add these to the prompt. */
  readingBasis?: Record<string,string>;
  /** Local selection labels. Never include them in a model prompt or a task record. */
  storyChoices?:Array<{id:string; subject:string; statement:string}>;
  /** Earlier voice references offered locally. Only the selected, rebuilt
   * record can enter the story context. Neither field grants file access. */
  voiceChoices?:MaterialBasis[];
  selectedVoice?:MaterialBasis;
  omittedFactIds?:string[];
  factBasis?:MaterialBasis[];
  goalBasis?:MaterialBasis[];
  plan?:InvocationPreview;
  /** The author inspected this exact selection. Do not silently replace its contents at launch. */
  previewed?: boolean;
  stage?:string; passage?: Passage; readPaths?: string[]; projectId?: string; workId?: string; role?: AgentRole; mode?: WritingMode; filePath?: string; inputHash?: string; writePaths?: string[]; id: string; task: string; createdAt: string; budget: number; characters: number; items: ContextItem[]; gaps: string[] }

export interface BatchInput {
  includeChanged?: boolean;
  includeIncomplete?: boolean;
  hashes: Record<string,string>;
  projectRoot: string; workId?: string; volume?: string; window:number; groups:string[][];
  adapter: AgentAdapterInfo['id'];
}
/** Describes the origin of a reading. A resume still requires a fresh plan and explicit approval. */
export interface ReviewGrouping {
  volume?: string;
  window: number;
  ordinal: number;
  total: number;
}
export interface BatchProgress {
  adapter?: AgentAdapterInfo['id'];
  window?: number;
  pauseAtBoundary?: true;
  afterGroup?: true;
  id:string; volume?:string; status:'running'|'paused'|'finished'; done:number; total:number;
  current?:string[]; error?:string; gaps:number;
}
export interface ProjectState {
  /** Only chapters and materials changed by moves/removals need an override to their initial path key. */
  chapterKeys?:Readonly<Record<string,string>>;
  localCopyId?:string;
  reviewProgress?:BatchProgress;
  reviews?: ReviewReport[];
  root: string;
  manifest: ProjectManifest;
  files: ProjectFile[];
  goals: Goal[];
  tasks: CreativeTask[];
  comments: ObserverComment[];
  /** Opinions on removed originals, available for read-only history, never for new work. */
  archivedComments?: ObserverComment[];
  facts: StoryFact[];
  removedFacts?: RemovedFact[];
  ignoredNotes?:string[];
  proposals: NavigationProposal[];
  agentTasks: AgentTaskRecord[];
  dataWarnings: string[];
  manuscriptStats: { version?:string; planVersion?:string; phase?:import('./writing-plan.js').WritingPhase; totalCharacters: number; targetCharacters: number; chapterCount: number; draftedChapterCount: number; progress: number };
  planningAudit: PlanningAudit;
  continueCard: ContinueCard;
  git: GitStatus;
}

export interface PlanningAuditItem {
  key: 'promise' | 'growth' | 'world' | 'arcs' | 'ending' | 'current';
  label: string;
  question: string;
  status: 'recorded' | 'skeleton' | 'missing';
  sources: string[];
}

export interface PlanningAudit {
  items: PlanningAuditItem[];
  attention: PlanningAuditItem['key'][];
}

export interface MergeDraft {
  content:string;
  comparedHash:string;
}

export interface InterruptedDocument {
  baseContent?:string;
  mergeDraft?:MergeDraft;
  unreadable?:boolean;
  path: string;
  content: string;
  hash: string;
  disk?: FileReadResult;
}
export interface FileReadResult { path: string; content: string; hash: string; modifiedAt: string; size: number }
export interface FileWriteRequest { projectRoot: string; workId?: string; path: string; content: string; expectedHash?: string; createOnly?: boolean; reason?: string }
export interface FileWriteResult extends FileReadResult { warning?:string; conflict?: { diskContent: string; expectedHash: string; actualHash: string } }

export type WritingMode = 'continue' | 'polish' | 'rewrite' | 'expand' | 'compress' | 'dialogue' | 'revise' | 'reread' | 'baseline';
export interface Passage { filePath: string; start: number; end: number; quote: string; hash: string }
export interface AgentRunRequest {
  twoPart?: boolean;
  /** Required only when the author chose to split the additions to a saved partial chapter. */
  twoPartFromHash?: string;
  compareRevision?:boolean;
  historyGrant?:import('./history-grant.js').HistoryGrant[];
  followChanges?:boolean;
  briefRepeats?:boolean;
  onlyChapter?: boolean;
  readingRef?: ReadingRef;
  keepPassages?:Passage[];
  taskVersion?:string;
  /** Associate an explicitly re-authorized public question with its own failed task. */
  publicRetryId?:string;
  requestId?:string;
  checkAfter?: DeliveryCheck;
  reviewReferenceHash?: string;
  reviewReferencePath?: string;
  reviewAfter?:DeliveryReview;
  /** Persist an author intent only once the adapter and its exact inputs have been checked. */
  trackIntent?: boolean;
  navigationPreferences?: Settings['navigator'];
  priorRound?: {objective:string; summary?:string};
  commentVersions?: Record<string,string>;
  projectRoot?: string;
  workId?: string;
  mode?: WritingMode;
  passage?: Passage;
  readPaths?: string[];
  writePaths?: string[];
  parentRunId?: string;
  chapterReplyId?: string;
  authorReviewId?: string;
  commentIds?: string[];
  revisionNote?:string;
  expectedHashes?: Record<string, string>;
  safeguards?: string;
  model?: string;
  reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh';
  adapterId: AgentAdapterInfo['id'];
  role: AgentRole;
  objective: string;
  creativeTaskId?: string;
  scope: string[];
  completionCriteria: string[];
  contextPack?: ContextPack;
  allowNetwork?: boolean;
  navigationScope?: 'work';
}

export interface SceneTrace {
  windowIndex: number;
  quote: string;
  placeAndPeople: string;
  /** Legacy reports did not separate an imagined scene from visible action. */
  readerInference?: string;
  immediateGoal: string;
  actionAndResult: string;
  bridge: string;
  clarity: 'clear' | 'unclear';
  readerQuestion: string;
}

export interface ColdReading { readings: Array<{ filePath: string; quote: string; understanding: string; sceneTrace?: SceneTrace[]; dialogueChecks?: Array<{quote: string; intendedAction: string; basis: string; priorEvidence: string}>; frictions: Array<{ quote: string; difficulty: string; suggestion: string }> }> }

export interface ReviewQuoteNormalization { filePath: string; originalQuote: string; quote: string; phase: 'reading' | 'context' }

export interface ObserverRunRequest {
  /** Whole visible chapter, no external materials. Separate from full contextual audit. */
  lens?: 'reader' | 'editor';
  coverage?:PassageCoverage;
  requestId?:string;
  /** Immutable group versions selected by the author or captured at delivery. */
  expectedHashes?:Record<string,string>;
  /** Adjacent references shown when selecting a single saved chapter, even when none are shown. */
  referenceHashes?:Record<string,string>;
  /** Explicitly requested another reading even when all supplied evidence is identical. */
  force?:boolean;
  /** Author requests a single contextual pass. Only the main process can resolve the source. */
  reuseReadingId?: string;
  explanationKey?:string;
  /** Derived in the main process from the current verified report, never supplied by a client. */
  explanationEvidence?:Array<ReviewEvidence & {hash:string}>;
  explanationPin?: RecheckPin;
  reviewKey?:string;
  reviewPaths?: string[];
  /** One earlier chapter, chosen explicitly for the contextual pass only. */
  earlierReference?: string;
  /** Open questions visible when the author added an earlier chapter. No prose from the client. */
  comparisonQuestions?: { reportId: string; pins: RecheckPin[] };
  batchId?: string;
  batchPlan?: ReviewGrouping;
  projectRoot?: string;
  workId?: string;
  recheckTargets?: RecheckTarget[];
  alignmentPaths?: string[];
  quoteNormalizations?: ReviewQuoteNormalization[];
  coldReading?: ColdReading;
  model?: string;
  reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh';
  writingRequirements?: string;
  writingComparison?: string;
  reviewScope?: ReviewScope;
  reviewWindow?: number;
  bundle?: ReviewBundle;
  reportId?: string;
  sourceWriterTaskId?: string;
  adapterId: AgentAdapterInfo['id'];
  snapshot: AnalysisSnapshot;
  contextPack?: ContextPack;
  mode: 'automatic' | 'manual' | 'selection' | 'review' | 'explain';
  /** Only identifiers and the versions the author saw. Never accept quoted evidence from a button. */
  recheckPins?: RecheckPin[];
  commentId?: string;
  question?: string;
  /** Exclude both margins from a manual question, including on replay. */
  selectedOnly?: true;
}

export type LegacyEncoding='gb18030'|'big5'|'utf-16le'|'utf-16be';
export interface ImportReading {
  encoding:LegacyEncoding;sample:string;characters:number;parts?:string[];
}
export interface ImportPreview {
  id:string;title:string;files:Array<{name:string;characters:number;readings?:ImportReading[]}>;parts:string[];warnings:string[];
}
export interface ProjectCreateInput {
  import?:{id:string;names:string[];split:boolean;conversions?:Record<string,LegacyEncoding>};
  root:string;title:string;kind:'series'|'novel';idea?:string;targetCharacters?:number
}

export interface RecentWork {root:string; title:string; updatedAt:string}
export interface BackupRef { id:string; path:string; contentHash:string; legacy?:boolean; detached?:boolean }
export interface BackupEntry extends BackupRef { createdAt:string; reason:string; size:number }
export type CloseDraftStatus = 'ready' | 'changed' | 'composing' | 'unsent' | 'unsent-error';
export type UnsentChoice = 'keep' | 'discard' | 'cancel';
export interface StoredInput {
  /** Presence narrows the request. It never carries references or a thread. */
  singleChapterDepth?: import('./reading-ref.js').ReadingDepth;
  target?: string;
  role: AgentRole;
  mode?: WritingMode;
  kind: 'intent' | 'note';
  text: string;
}
export interface UnsentRecord {
  revision: string | null;
  rows: StoredInput[];
}
export interface WorkbenchApi {
  platform: NodeJS.Platform;
  inspectImport(mode:'files'|'folder'|{location:string;fromOpen?:boolean}):Promise<ImportPreview|null>;
  suggestLocation(title:string):Promise<string>;
  chooseProject(): Promise<string | null>;
  createProject(input: ProjectCreateInput): Promise<ProjectState>;
  openProject(root: string): Promise<ProjectState>;
  addWork(title: string, view:ViewScope): Promise<ProjectState>;
  activateWork(workId: string, view:ViewScope): Promise<ProjectState>;
  refreshProject(view: ViewScope): Promise<ProjectState>;
  syncProject(base:string|undefined, view:ViewScope):Promise<import('./project-sync.js').ProjectUpdate>;
  readFile(path: string, view:ViewScope): Promise<FileReadResult>;
  previewReplacement(input: ReplaceRange, view: ViewScope): Promise<ReplacementPreview>;
  lastReplacement(view: ViewScope): Promise<ReplacementReceipt | null>;
  applyReplacement(input: ReplacementDecision, view: ViewScope): Promise<ReplacementResult>;
  searchProject(query: string, view:ViewScope): Promise<SearchResult[]>;
  previousMentions(query: import('./prior-text.js').PriorRequest,view:ViewScope): Promise<import('./prior-text.js').EarlierText>;
  findDiscussionPages(query:import('./prior-phrases.js').DiscussionQuery,view:ViewScope):Promise<import('./prior-phrases.js').DiscussionMatches>;
  writeFile(input: FileWriteRequest & ViewScope): Promise<FileWriteResult>;
  moveFile(input: ViewScope & { from: string; to: string; expectedHash:string }): Promise<ProjectState>;
  repositoryInfo(view:ViewScope): Promise<RepositoryInfo>;
  updateWritingPlan(input:import('./writing-plan.js').WritingPlanInput & ViewScope):Promise<ProjectState>;
  updateGitPolicy(policy: GitPolicy, view:ViewScope): Promise<ProjectState>;
  revealProjectFolder(view:ViewScope): Promise<void>;
  copyText(text: string): Promise<void>;
  previewSubmission(input: ViewScope & SubmissionScope): Promise<SubmissionPreview>;
  exportSubmission(input: ViewScope & SubmissionScope & {token: string; target:'copy'|'file'; destination?:string}): Promise<string | null>;
  analyzeTrash(input: { kind: TrashKind; path: string }, view:ViewScope): Promise<TrashImpact>;
  trashProjectItem(input: { token?:string; kind: TrashKind; path: string; confirmation: string }, view:ViewScope): Promise<{ state: ProjectState; entry: TrashSummary }>;
  listTrash(view:ViewScope): Promise<TrashSummary[]>;
  restoreTrash(id: string, view:ViewScope): Promise<ProjectState>;
  trashCurrentProject(input: { confirmation: string }, view:ViewScope): Promise<void>;
  createRecovery(input: ViewScope & { path: string; content: string; reason: string; sessionEnd?: boolean }): Promise<void>;
  listRecovery(path: string | {kind:'drafts'} | undefined, view: ViewScope): Promise<BackupEntry[]>;
  readBackup(ref: BackupRef, view:ViewScope):Promise<string>;
  exportBackup(ref: BackupRef, view:ViewScope):Promise<string | null>;
  restoreRecovery(ref: BackupRef, view: ViewScope): Promise<FileReadResult>;
  decideStory(input:StoryDecision & ViewScope):Promise<void>;
  runVersions(taskId: string, path: string, view:ViewScope): Promise<GitFileVersions & { current: boolean }>;
  gitFileVersions(path: string, view:ViewScope): Promise<GitFileVersions>;
  gitCommit(input: { message: string; paths: string[]; previews: Record<string, string>; explicitAuthorization: true }, view:ViewScope): Promise<{ hash: string; summary: string; warning?: string }>;
  listAgents(): Promise<AgentAdapterInfo[]>;
  runAgent(input: AgentRunRequest & ViewScope): Promise<AgentTaskRecord>;
  reviewBatch(input:(BatchInput | {action:'pause';batchId:string;done:number} | {action:'boundary';batchId:string;done:number;enabled:boolean}) & ViewScope):Promise<BatchProgress>;
  runObserver(input: ObserverRunRequest & ViewScope): Promise<AgentTaskRecord>;
  cancelAgent(taskId: string): Promise<void>;
  stopAllAgents(view:ViewScope): Promise<void>;
  sendAgentMessage(taskId: string, message: string, scope: ViewScope): Promise<void>;
  createContextPack(input: ContextRequest & ViewScope): Promise<ContextPack>;
  observerSession(action: 'start' | 'stop' | 'status', view:ViewScope): Promise<{ active: boolean; count: number; budget: number; startedAt?: string }>;
  commentFeedback(input: { commentId: string; expectedHash?: string; expectedVersion?: string; action: 'accept' | 'reject' | 'defer' | 'review' | 'explain' | 'intentional' | 'forward' | 'undo'; reason?: string }, view:ViewScope): Promise<ObserverComment>;
  analyzeCanonImpact(input: { knownBy?:string; unknownTo?:string; factId: string; category: StoryFact['category']; subject: string; statement: string }, view:ViewScope): Promise<CanonImpactAnalysis>;
  acknowledgeChange(input: {runId:string;hashes:Record<string,string>} & ViewScope): Promise<void>;
  acceptDelivery(input: import("./delivery-state.js").DeliveryDecision & ViewScope): Promise<CreativeTask>;
  updateTask(task: AuthorTaskEdit, view:ViewScope): Promise<CreativeTask>;
  updateGoal(goal: Partial<Goal> & { expectedUpdatedAt?: string }, view:ViewScope): Promise<Goal>;
  decideProposal(input: { chapterPath?:string; proposalId: string; routeId?: string; routeIds?: string[]; combinationNote?: string; decision: 'confirm' | 'reject' }, view:ViewScope): Promise<NavigationProposal>;
  getEditExamples(view:ViewScope):Promise<import('./edit-examples.js').EditExample[]>;
  saveEditPreference(input:import('./edit-examples.js').EditSelection,view:ViewScope):Promise<AuthorProfile>;
  getAuthorProfile(view:ViewScope): Promise<AuthorProfile>;
  upsertStyleRule(rule: Partial<AuthorStyleRule> & { id?: string }, view:ViewScope): Promise<AuthorProfile>;
  deleteStyleRule(id: string, updatedAt:string, view:ViewScope): Promise<AuthorProfile>;
  exportAuthorProfile(view:ViewScope & {selection?:AuthorProfileSelection}): Promise<string | null>;
  importAuthorProfile(view:ViewScope): Promise<AuthorProfile | null>;
  getSettings(): Promise<Settings>;
  updateSettings(settings: Partial<Settings>): Promise<Settings>;
  listRecent():Promise<RecentWork[]>;
  forgetRecent(root:string):Promise<RecentWork[]>;
  resumeSession(): Promise<{ project: ProjectState; observer:{ active:boolean; count:number; budget:number; startedAt?:string }; activePath?:string; draft?: InterruptedDocument } | null>;
  backupDrafts(): Promise<void>;
  getRecentProject(): Promise<string | null>;
  updateBufferState(input: ViewScope & { path: string; dirty: boolean; hash: string; content?: string; baseContent?:string; mergeDraft?:MergeDraft }): Promise<void>;
  readUnsent(scope: ViewScope): Promise<UnsentRecord>;
  saveUnsent(input: { revision: string | null; rows: StoredInput[] | null }, scope: ViewScope): Promise<string | null>;
  askUnsent(scope: ViewScope): Promise<UnsentChoice>;
  onPrepareClose(listener: (choice?: Exclude<UnsentChoice, 'cancel'>) => Promise<CloseDraftStatus>): () => void;
  onAgentEvent(listener: (event: AgentEvent) => void): () => void;
  onExternalFileChange(listener: (change: ViewScope & { path: string; hash: string; content: string }) => void): () => void;
  onProjectChange(listener: () => void): () => void;
}

export type ReviewDimension = 'continuity' | 'dialogue' | 'naturalness' | 'agency' | 'pacing' | 'world';
export type ReviewScope = 'chapter' | 'sequence';
export interface ReviewEvidence { filePath: string; quote: string }
export interface CommentSource extends ReviewEvidence {
  commentId: string;
  start: number;
  end: number;
  evidence: ReviewEvidence[];
}
export interface ColdResolution extends ReviewEvidence {
  /** Bound by the workbench to an explicit decision present in the actual contextual pass. */
  choice?: {commentId:string;messageId:string;hash:string;evidenceIndex:number};
  decision: string;
  reason: string;
  evidence?: ReviewEvidence[];
}
export interface ReviewAssessment {
  dimension: ReviewDimension;
  status: 'issues' | 'clear' | 'insufficient';
  finding: string;
  evidence: ReviewEvidence[];
}
export interface ReviewBundle {
  /** Only set by the main process while comparing a delivery with its local baseline. */
  comparisonGaps?:string[];
  scope: ReviewScope;
  sources: AnalysisSnapshot[];
  requestedPaths: string[];
  omittedPaths: string[];
  characters: number;
  budget: number;
  gaps: string[];
}
export interface ReviewReport {
  /** Derived from the saved report. A projection gap cannot make a finished report a reusable partial. */
  reuseBlocked?: true;
  reusedReadingId?: string;
  /** Projected only. The chapter text and the material used to interpret it have separate revisions. */
  changedMaterials?:string[];
  windowing?:'prose-v1';
  orderChanged?:boolean;
  /** A source was removed and has not been restored, even if the same name or text has returned. */
  sourceRemoved?:boolean;
  removedSources?:string[];
  requestedPaths?:string[];
  earlierReference?: string;
  /** Launch failures have an intended version but no read evidence. */
  requestedHashes?: Record<string, string>;
  attemptedCheck?: Exclude<DeliveryCheck, 'manual'>;
  batchId?:string;
  batchPlan?:ReviewGrouping;
  recheckTargets?: RecheckTarget[];
  rechecks?: RecheckResult[];
  alignmentPaths?: string[];
  reviewWindow?: number;
  quoteNormalizations?: ReviewQuoteNormalization[];
  coldResolutions?: ColdResolution[];
  /** Immutable anchors and corroborating quotes from this reading, before later decisions or edits. */
  commentSources?: CommentSource[];
  coldReading?: ColdReading;
  writingRequirements?: string;
  taskAlignment?: { status: 'met' | 'unmet' | 'insufficient' | 'not-applicable'; finding: string; evidence: ReviewEvidence[] };
  protocolVersion?: number;
  chapterReadings?: Array<{ filePath: string; change: string; evidence: ReviewEvidence[] }>;
  id: string;
  taskId: string;
  scope: ReviewScope;
  status: 'running' | 'findings' | 'clear' | 'incomplete' | 'failed' | 'cancelled';
  primaryFile: string;
  createdAt: string;
  completedAt?: string;
  summary: string;
  sources: Array<{ filePath: string; hash: string; referenceOnly?: boolean }>;
  omittedPaths: string[];
  gaps: string[];
  assessments: ReviewAssessment[];
  commentIds: string[];
  unanchored: Array<{ filePath: string; quote: string; summary: string; reason: string }>;
  stale?: boolean;
  sourceWriterTaskId?: string;
}
