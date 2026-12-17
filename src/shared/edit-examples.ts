import { roundDiff } from './round-diff.js';
import { readingText } from './manuscript.js';

export interface EditExample {
  id: string;
  filePath: string;
  chapterKey: string;
  writerHash: string;
  currentHash: string;
  from: number;
  to: number;
  before: string;
  after: string;
  action: '删除' | '对白留白' | '精简' | '补写' | '合段' | '分段' | '另写' | '仍在原处';
}
export interface EditSelection {
  ids: string[];
  scope: 'chapter' | 'work';
  text: string;
}

function action(before: string, after: string): EditExample['action'] {
  if (before === after) return '仍在原处';
  if (!after) return '删除';
  const direct = before.match(/[“「][^”」\n]+[”」]/u)?.[0];
  if (direct && after === direct && before.length - direct.length >= 5) return '对白留白';
  const lines = (s: string) => s.split('\n').filter((t) => t.trim()).length;
  const length = (s: string) => Array.from(s.replace(/\s/gu, '')).length;
  const ratio = length(after) / length(before);
  if (ratio <= 0.69) return '精简';
  if (ratio >= 1.5) return '补写';
  if (lines(before) > lines(after)) return '合段';
  if (lines(before) < lines(after)) return '分段';
  return '另写';
}

// Only the lines introduced or changed by Writer are relevant. A continuation
// following an author's existing text does not make those paragraphs AI prose.
export function editExamples(original: string, delivered: string, saved: string) {
  if ([original, delivered, saved].some((s) => s.length > 80_000)) return [];
  const masked = readingText(delivered);
  const spans: { start: number; end: number }[] = [];
  let offset = 0;
  for (const part of roundDiff(readingText(original), masked)) {
    if (part.changed && part.after.trim()) spans.push({ start: offset, end: offset + part.after.length });
    offset += part.after.length;
  }
  let a = 0,
    b = 0;
  const rows: Pick<EditExample, 'before' | 'after' | 'from' | 'to' | 'action'>[] = [];
  const kept: typeof rows = [];
  const add = (left: string, right: string, from: number, to: number) => {
    const before = left.trim(),
      after = right.trim();
    if (
      !before ||
      original.includes(before) ||
      before.length > 360 ||
      after.length > 360 ||
      /^\s*#/mu.test(before + '\n' + after) ||
      !spans.some((p) => from >= p.start && from + before.length <= p.end) ||
      !delivered.startsWith(before, from) ||
      !saved.startsWith(after, to)
    )
      return;
    if (before === after) {
      if (kept.length >= 2 || before.length < 8) return;
      kept.push({ before, after, from, to, action: '仍在原处' });
    } else if (before.replace(/\s/gu, '') !== after.replace(/\s/gu, '')) {
      rows.push({ before, after, from, to, action: action(before, after) });
    }
  };
  const lead = (s: string) => s.length - s.trimStart().length;
  for (const part of roundDiff(masked, readingText(saved))) {
    if (part.changed) add(part.before, part.after, a + lead(part.before), b + lead(part.after));
    else if (kept.length < 2) {
      let delta = 0;
      for (const line of part.before.split('\n')) {
        const at = delta + lead(line);
        add(line, line, a + at, b + at);
        delta += line.length + 1;
        if (kept.length >= 2) break;
      }
    }
    a += part.before.length;
    b += part.after.length;
    if (rows.length >= 8) break;
  }
  return [...rows, ...kept];
}

// A description of repeated edits is a possible preference, never evidence
// of their motive. The author can rewrite it before it has any effect.
export function suggestedPreference(rows: Pick<EditExample, 'before' | 'action'>[]) {
  if (new Set(rows.map((r) => r.before.trim())).size < 2 || !rows.every((r) => r.action === rows[0].action))
    return '';
  const choices: Record<EditExample['action'], string> = {
    对白留白: '有些话单独放着就够了。读者听得出语气时，让对白自己收住。',
    精简: '这类段落写紧些，留住最能让人感到变化的那一笔。',
    补写: '碰到这种转折，给人物多一点反应的时间。',
    合段: '同一口气说得完的动作和感受，让它们自然接在一段里。',
    分段: '说话人或注意力转移的时候，给读者留个停顿。',
    删除: '',
    另写: '',
    仍在原处: '',
  };
  return choices[rows[0].action];
}
