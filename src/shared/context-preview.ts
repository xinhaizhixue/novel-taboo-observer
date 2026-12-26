import { perspective } from './story-awareness.js';
import { chapterLabel, decisionTitle } from './work-scope.js';
import { STORY_GROUPS, FACT_STATUS, threadLabel } from './story.js';
import type { ContextItem, StoryFact, ReviewDimension, ReviewEvidence } from './types.js';
import { REVIEW_DIMENSIONS } from './constants.js';

export function decisionLabel(row: ContextItem) {
  if (row.kind !== 'author-feedback' || row.unmatched) return;
  if (row.source === '.novel/events/' && row.decisionKeys) return row.title;
  try {
    const notes = JSON.parse(row.content).recentAuthorFeedback;
    if (row.source === '.novel/events/')
      return decisionTitle(notes.map((n: { anchor: ReviewEvidence }) => n.anchor.filePath));
    if (!row.source.startsWith('feedback://')) return;
    const note = notes[0];
    // A resolved issue can still represent an acceptance at the time of writing.
    const body = note.latestAuthorFeedback.body;
    const action = /^接受建议[:：]/u.test(body)
      ? '采纳'
      : /^拒绝建议[:：]/u.test(body)
      ? '不采纳'
      : /^作者有意保留[:：]/u.test(body)
      ? '有意保留'
      : '取舍';
    const quote = Array.from(String(note.anchor.quote).replace(/\s+/gu, ' ').trim());
    const index = row.title.match(/^作者取舍 (\d+)/u)?.[1];
    return (
      (index ? index + ' · ' : '') +
      chapterLabel(note.anchor.filePath) +
      ' · ' +
      action +
      '「' +
      quote.slice(0, 18).join('') +
      (quote.length > 18 ? '…' : '') +
      '」'
    );
  } catch {
    return;
  }
}

function passage(source: ReviewEvidence) {
  return chapterLabel(source.filePath) + '「' + source.quote + '」';
}

function factPreview(fact: StoryFact & { scope?: string }) {
  const title = [
    FACT_STATUS[fact.status] ?? '待核对',
    STORY_GROUPS[fact.category],
    fact.subject,
    threadLabel(fact),
  ]
    .filter(Boolean)
    .join(' · ');
  return [
    title,
    fact.when ? '时间 · ' + fact.when : '',
    fact.statement,
    perspective(fact),
    fact.category === 'style-sample' && '体会声音和节奏，不照搬原句。',
    fact.scope,
    ...(fact.evidence ?? []).map(
      (source) =>
        (source.purpose === 'payoff' ? '兑现于' : '') +
        chapterLabel(source.filePath) +
        '「' +
        source.quote +
        '」'
    ),
  ]
    .filter(Boolean)
    .join('\n');
}
// Keep the same words as the request. Summarizing a task by its title alone
// hides its assumptions and decisions, which can make a spoiler hard to detect.
export function previewMaterial(row: ContextItem, strict = false) {
  if (!['author-feedback', 'workbench-state', 'author-profile'].includes(row.kind)) return row.content;
  try {
    const data = JSON.parse(row.content);
    const lines: string[] = [];
    const add = (...parts: Array<string | undefined | false>) => lines.push(parts.filter(Boolean).join('\n'));
    for (const rule of data.authorProfileSnapshot?.rules ?? []) {
      if (rule.status !== 'confirmed') continue;
      const scope = [
        rule.filePath && '仅' + chapterLabel(rule.filePath),
        rule.onlyFor && '只用于人物「' + rule.onlyFor + '」，不用于其他人或旁白，不要求出场',
        rule.authorTaste && '作者的长期审美，仅本书',
      ].filter(Boolean);
      add(['已确认', ...scope, rule.text].join(' · '));
    }
    for (const note of data.recentAuthorFeedback ?? [])
      add(
        passage(note.anchor),
        note.summary && '当时的意见 · ' + note.summary,
        '作者取舍 · ' + note.latestAuthorFeedback.body
      );
    for (const goal of [...(data.broaderGoals ?? []), data.currentGoal, ...(data.scopedGoals ?? [])]) {
      if (!goal) continue;
      const subject = goal.filePath ? chapterLabel(goal.filePath) : '本书';
      add(
        (goal.authority === 'author-pinned' ? '作者指定 · ' : '创作方向 · ') + subject + ' · ' + goal.title,
        goal.description,
        goal.target && '目标 · ' + goal.target
      );
    }
    for (const [label, items] of [
      ['相关任务', data.nextTasks],
      ['受阻任务', data.blockers],
    ]) {
      for (const item of items ?? [])
        add(
          label + ' · ' + item.title,
          item.whyNow,
          ...(item.known ?? []).map((text: string) => '任务线索 · ' + text),
          ...(item.missingDecisions ?? []).map((text: string) => '待决定 · ' + text),
          ...(item.completionCriteria ?? []).map((text: string) => '要求 · ' + text)
        );
    }
    for (const fact of data.relevantFacts ?? []) add(factPreview(fact));
    for (const review of data.literaryReviews ?? []) {
      add('审阅观察 · ' + review.summary);
      for (const reading of review.chapterReadings ?? [])
        add(chapterLabel(reading.filePath) + ' · ' + reading.change, ...(reading.evidence ?? []).map(passage));
      for (const finding of review.findings ?? [])
        add(
          (REVIEW_DIMENSIONS[finding.dimension as ReviewDimension] ?? '阅读疑点') + ' · ' + finding.finding,
          ...(finding.evidence ?? []).map(passage)
        );
    }
    for (const note of data.openComments ?? [])
      add(
        '待取舍 · ' + note.summary,
        note.anchor && passage(note.anchor),
        note.suggestedAction && '审阅建议 · ' + note.suggestedAction
      );
    return lines.join('\n\n') || '没有相关记录。';
  } catch {
    if(strict) throw new Error('记录格式有误，请重新准备材料。');
    return '记录格式有误，请重新准备材料。';
  }
}
