import { z } from 'zod';
import type {
  AgentRole,
  AgentRunRequest,
  ContextPack,
  ManuscriptFinding,
  ReadingSource,
} from '../../../src/shared/types.js';
import { STORY_GROUPS } from '../../../src/shared/story.js';
import { hasDraftedChapter, visibleQuote } from '../../../src/shared/manuscript.js';
import { hashText } from '../utils.js';
import type { ProjectService } from '../project.js';

import { readsManuscript } from '../../../src/shared/reading-ref.js';
export { readsManuscript };

const categories = Object.keys(STORY_GROUPS);
const facts = ['explicit', 'inference', 'conflict', 'unknown'];
function kinds(role: AgentRole) {
  return role === 'canon-keeper' ? categories : [role === 'editor' ? 'structure' : 'voice'];
}
function bases(role: AgentRole) {
  return role === 'canon-keeper' ? facts : ['reading'];
}

const string = { type: 'string' };
const group = (properties: Record<string, unknown>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const range = (items: unknown, maxItems: number, minItems = 0) => ({
  type: 'array',
  minItems,
  maxItems,
  items,
});

export function readingSchema(role: AgentRole) {
  return group({
    summary: string,
    limits: range(string, 4),
    items: range(
      group({
        category: { ...string, enum: kinds(role) },
        subject: string,
        basis: { ...string, enum: bases(role) },
        when: string,
        observation: string,
        preserve: string,
        advice: string,
        sources: range(group({ filePath: string, quote: string }), 3, 1),
      }),
      role === 'canon-keeper' ? 8 : 3
    ),
  });
}

export function readingInstructions(role: AgentRole) {
  return [
    '按给定结构交付。summary 用一两句回答作者此刻的问题，limits 只写实际缺少的材料。items 按重要性排列。先说本稿里具体发生了什么。每项 sources 从本轮所见的正文逐字摘录一至三处可唯一定位的短引句（每处最多 240 字符），给出材料标题后的完整路径。作者的说明、任务描述与设想都不能充当原句。',
    role === 'canon-keeper'
      ? 'category 在 ' +
        Object.entries(STORY_GROUPS)
          .map(([id, name]) => id + ' ' + name)
          .join('、') +
        ' 中选择。subject 用人物或物件的准确名字。when 为故事内时间，未交代则空。basis 逐条区分 explicit 原文明示、inference 合理推断、conflict 疑似冲突（至少两处不同证据）、unknown 尚不确定。人物自述只证实他说过这些话。observation 要能独立读懂，包含人物名、状态和限制。仅 explicit 会供作者核对后记录。没有必要改的地方 advice 和 preserve 留空。'
      : '只挑一至三处值得作者亲手试读的地方，basis 填 reading。subject 是可辨识的场面或声音。when 留空。observation 描述阅读感受及成因，preserve 写出必须保留的原文效果，只在建议动笔时填 advice，写清具体调整和可能损失。第一处原句要准确覆盖建议改动或删除的文字，前后文作为其他依据。原文恰当或作者只想听分析时 advice 留空。',
    '不用任务术语。未读到或不能定位时，items 留空并说明限制。不能为了填满条数解释作者刻意留下的空白。',
  ].join('\n');
}

const nonEmpty = z.string().trim().min(1);
const envelope = z.object({
  summary: nonEmpty.max(1300),
  limits: z.array(nonEmpty.max(500)).max(4),
  items: z.array(z.unknown()).max(8),
});
const entry = z.object({
  category: nonEmpty,
  subject: nonEmpty.max(150),
  basis: nonEmpty,
  observation: nonEmpty.max(1200),
  when: z.string().trim().max(200),
  preserve: z.string().trim().max(600),
  advice: z.string().trim().max(1000),
  sources: z
    .array(z.object({ filePath: nonEmpty, quote: z.string().min(1).max(240) }))
    .min(1)
    .max(3),
});

function supplied(pack?: ContextPack) {
  return (pack?.items ?? []).filter(
    (item) =>
      item.included &&
      item.source.startsWith('manuscript/') &&
      (item.kind === 'manuscript' || item.kind === 'current-buffer') &&
      !!item.hash &&
      hasDraftedChapter(item.content)
  );
}

export function ensureReading(input: AgentRunRequest) {
  if (!readsManuscript(input.role)) return;
  const selected = supplied(input.contextPack);
  if (!selected.length) throw new Error('请先打开写过内容的章节，或把正文加入本轮材料。没有调用模型。');
  if (
    input.role !== 'canon-keeper' &&
    input.contextPack?.filePath?.startsWith('manuscript/') &&
    !selected.some((item) => item.source === input.contextPack?.filePath)
  )
    throw new Error('当前章还没有正文，请先选择要读的稿件。');
}

/** Being in the repository does not establish that the model saw a quotation.
 * Validate it against both the sent excerpt and the original at the same version. */
export async function readFindings(project: ProjectService, input: AgentRunRequest, raw: unknown) {
  const parsed = envelope.safeParse(raw);
  if (
    !parsed.success ||
    !readsManuscript(input.role) ||
    (input.role !== 'canon-keeper' && parsed.data.items.length > 3)
  )
    throw new Error('未收到完整的原文分析，请缩小问题或重新检查。');
  const { summary, items, limits } = parsed.data;
  const selected = supplied(input.contextPack);
  const actual = new Map<string, { content: string; hash: string }>();
  const files = await project.files();
  const findings: ManuscriptFinding[] = [];
  const seen = new Set<string>();
  for (const value of items) {
    const checked = entry.safeParse(value);
    if (!checked.success) continue;
    const item = checked.data;
    if (!kinds(input.role).includes(item.category) || !bases(input.role).includes(item.basis)) continue;
    const sources: ReadingSource[] = [];
    for (const { filePath, quote } of item.sources) {
      const material = selected.find(
        (candidate) => candidate.source === filePath && candidate.content.includes(quote)
      );
      if (!material || !quote.trim()) break;
      const file = files.find(
        (candidate) => candidate.path === filePath && candidate.category === 'manuscript'
      );
      if (!file) break;
      if (!actual.has(filePath)) actual.set(filePath, await project.indexedText(file));
      const { content, hash } = actual.get(filePath)!;
      if (material.hash !== hash || hashText(content) !== hash)
        throw new Error('分析期间原稿已变化，请在保存后重新核对。本轮没有写入故事记录。');
      const start = content.indexOf(quote);
      if (start < 0 || start !== content.lastIndexOf(quote) || !visibleQuote(content, quote, start)) break;
      if (
        sources.some((ref) => ref.filePath === filePath && start < ref.end && start + quote.length > ref.start)
      )
        break;
      sources.push({ filePath, quote, hash, start, end: start + quote.length });
    }
    if (
      !sources.length ||
      sources.length !== item.sources.length ||
      (item.basis === 'conflict' && sources.length < 2)
    )
      continue;
    if (input.role !== 'canon-keeper') {
      const focus = input.contextPack?.filePath;
      if ((focus?.startsWith('manuscript/') && sources[0].filePath !== focus) || !item.preserve) continue;
    }
    const key = JSON.stringify([
      item.category,
      item.subject,
      item.observation,
      sources[0].filePath,
      sources[0].quote,
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({
      ...item,
      category: item.category as ManuscriptFinding['category'],
      basis: item.basis as ManuscriptFinding['basis'],
      sources,
    });
  }
  if (!findings.length && items.length)
    throw new Error('本次分析没有一处能同时核对原句、位置和判断依据。未录入。请缩小范围重试。');
  if (!findings.length && !limits.length) throw new Error('没有收到可核对的原文或资料不足的原因。');
  if (items.length !== findings.length)
    limits.push('另有 ' + (items.length - findings.length) + ' 项重复或缺少可靠依据，未收录。');
  if (selected.some((row) => row.truncated)) limits.push('材料含节选，结论只对所读片段有效。');
  return { summary, findings, readingLimits: limits };
}
