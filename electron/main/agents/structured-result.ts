import { hasExampleNumber } from '../../../src/shared/preference-scope.js';
import { z } from 'zod';
import type {
  AgentRunRequest,
  AgentTaskRecord,
  NavigationProposal,
  StoryRoute,
} from '../../../src/shared/types.js';
import type { EventChanges } from '../events.js';
import { authorConstraints } from '../navigation.js';
import { now, uid } from '../utils.js';
import { feedbackKeys, selectedRuleSources } from './author-memory.js';

/** Do not log or display parsing errors verbatim. They can include manuscript text. */
export function parseObject(value: string): Record<string, unknown> {
  const trimmed = value
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  const fail = () => new Error('助手没有返回完整的结果，无法核对。请检查任务记录后再试。');
  let data: unknown;
  try {
    data = JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{'),
      end = trimmed.lastIndexOf('}');
    if (start < 0 || end <= start) throw fail();
    try {
      data = JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      throw fail();
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail();
  return data as Record<string, unknown>;
}

const sentence = z.string().trim().min(1);
const ideas = z.array(sentence).max(30);
const proposalShape = z.object({
  title: sentence,
  diagnosis: z.string().trim(),
  recommendedGoal: z.string().trim(),
  highImpactQuestions: ideas.max(3),
  authorConstraints: ideas.max(5).optional(),
  routes: z.array(
    z.object({
      title: sentence,
      pitch: sentence,
      firstChapterGoal: sentence,
      effect: z.string().trim(),
      causalChain: ideas.min(1),
      tradeoffs: ideas,
      risks: ideas,
      followUpImpact: z.string().trim(),
      requiredSetup: ideas,
    })
  ),
});
function normalized(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, '');
}

export function readDirections(
  input: AgentRunRequest,
  message: string,
  runId: string,
  stage: string
): NavigationProposal {
  const result = proposalShape.safeParse(parseObject(message));
  if (!result.success) throw new Error('返回的方向缺少具体场景、因果或下一步，请补充卡住的位置后再试。');
  const parsed = result.data;
  const many = input.role === 'architect';
  if (many ? parsed.routes.length < 2 || parsed.routes.length > 4 : parsed.routes.length !== 1)
    throw new Error(many ? '没有收到两到四种可比较的走法。' : '没有收到一个明确的下一步。');
  // Only exact duplicates after punctuation/space normalization. Assessing
  // literary similarity, preference and originality stays with the reader.
  const seen = new Set<string>();
  const routes: StoryRoute[] = [];
  for (const route of parsed.routes) {
    const key = JSON.stringify(
      [route.pitch, ...route.causalChain, route.firstChapterGoal, ...route.tradeoffs, route.followUpImpact].map(
        normalized
      )
    );
    if (seen.has(key)) continue;
    seen.add(key);
    routes.push({ ...route, id: uid('route') });
  }
  if (many && routes.length < 2)
    throw new Error('几条路线只有标题不同，没给出真正不同的选择。请指定一个可以改变的决定再试。');
  const stamp = now();
  return {
    id: uid('proposal'),
    title: parsed.title,
    diagnosis: parsed.diagnosis,
    highImpactQuestions: parsed.highImpactQuestions,
    authorConstraints: authorConstraints(input.objective, parsed.authorConstraints),
    sourceFile: input.contextPack?.filePath?.startsWith('manuscript/') ? input.contextPack.filePath : undefined,
    // Dropping a duplicate can make an ordinal recommendation point to
    // another route. Don't present stale numbering as advice.
    recommendedGoal:
      routes.length === parsed.routes.length
        ? parsed.recommendedGoal
        : '已合并重复走法，请直接比较下面的选择。',
    routes,
    sourceTaskId: runId,
    kind: many ? 'routes' : stage.includes('灵感') || stage.includes('开书') ? 'opening' : 'guidance',
    planningScope: input.navigationScope === 'work' ? 'work' : undefined,
    status: 'pending',
    createdAt: stamp,
    updatedAt: stamp,
  };
}

export function acceptNavigationResult(
  input: AgentRunRequest,
  record: AgentTaskRecord,
  stage: string,
  changes: EventChanges
) {
  const proposal = readDirections(input, record.finalMessage ?? '', record.id, stage);
  changes.add('proposal.created', proposal, 'navigator');
  record.finalMessage = [proposal.title, proposal.diagnosis, proposal.recommendedGoal]
    .filter(Boolean)
    .join('\n');
}
export function acceptStyleResult(input: AgentRunRequest, record: AgentTaskRecord) {
  const parsed = parseObject(record.finalMessage || '');
  if (!Array.isArray(parsed.rules) || typeof parsed.summary !== 'string')
    throw new Error('偏好整理结果不完整，未录入。');
  const entries = feedbackKeys(input.contextPack);
  const keys = new Map(entries.map(({ evidenceId, source }) => [evidenceId, source.id]));
  const feedback = entries.map((entry) => entry.source);
  const rules: NonNullable<AgentTaskRecord['styleProposals']> = [];
  const words = (source: (typeof feedback)[number]) => [source.anchor.quote, source.latestAuthorFeedback.body];
  let needEdit = 0;
  for (const item of parsed.rules.slice(0, 8)) {
    const category = item?.category;
    if (
      !['preference', 'strength', 'improvement', 'boundary', 'voice'].includes(category) ||
      typeof item.text !== 'string' ||
      !item.text.trim()
    )
      continue;
    if (!Array.isArray(item.evidence) || item.evidence.length < 2) continue;
    const ids = item.evidence.map((ref: unknown) =>
      typeof ref === 'string' ? keys.get(ref.trim()) ?? '' : ''
    );
    const selected = selectedRuleSources(ids, feedback);
    if (selected.length !== item.evidence.length) continue;
    const feedbackRefs = selected.map((source) => ({
      commentId: source.id,
      messageId: source.latestAuthorFeedback.id,
    }));
    if (hasExampleNumber(item.text, selected.flatMap(words))) needEdit++;
    rules.push({ category, text: item.text.trim(), feedback: feedbackRefs });
  }
  const rejected = parsed.rules.length - rules.length;
  if (rejected && !rules.length)
    throw new Error(
      '助手返回的候选无法对应两处不同的取舍依据，未录入。你的原句和理由仍保留，可检查本轮材料后重试。'
    );
  record.styleProposals = rules;
  const summary = hasExampleNumber(parsed.summary, feedback.flatMap(words)) ? '' : parsed.summary.trim();
  if (!rules.length) {
    record.finalMessage = [summary, '本次没有提出新规则，已保留原来的取舍。'].filter(Boolean).join('\n');
    return;
  }
  record.finalMessage = [
    rejected || needEdit ? '' : summary,
    '核对了 ' + rules.length + ' 条建议的取舍依据。到“本书风格”查看仍有效的候选，采用后才生效。',
    needEdit ? '其中 ' + needEdit + ' 条含临时编号，请先整理成写作要求。' : '',
    rejected ? '另有 ' + rejected + ' 条候选的格式或依据无法核对，已跳过。' : '',
  ]
    .filter(Boolean)
    .join('\n');
}
