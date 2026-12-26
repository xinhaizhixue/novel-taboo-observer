import type { GitFileVersions } from '../shared/types';
import { diffLines } from 'diff';
import { versionName } from './version-labels';
import { ASSISTANTS } from '../shared/creative-actions';

const labels: Record<string, string> = {
  'agent.task': '助手任务',
  'comment.created': '新增意见',
  'comment.updated': '意见取舍',
  'file.changed': '文件保存',
  'file.moved': '移动或改名',
  'file.trashed': '移入回收站',
  'file.restored': '从回收站恢复',
  'task.upsert': '创作任务',
  'goal.upsert': '创作目标',
  'project.position': '创作位置',
  'proposal.created': '剧情路线候选',
  'proposal.updated': '剧情路线决定',
  'fact.upsert': '故事事实',
  'fact.removed': '删除已停用记录',
  'fact.recovered': '找回已停用记录',
  'author-profile.linked': '写作偏好',
  'acceptance.recorded': '验收记录',
  'review.report': '审阅报告',
  'story.note': '线索取舍',
};
const states: Record<string, string> = {
  running: '进行中',
  cancelled: '已停止',
  completed: '已完成',
  interrupted: '已中断',
  failed: '未完成',
  kept: '建议保留原文',
  'needs-input': '等你补充要求',
  queued: '等待中',
  'awaiting-author': '等你核对',
  clear: '未发现新问题',
  findings: '有意见',
  incomplete: '未读完',
  pending: '待取舍',
  confirmed: '已选定',
  rejected: '已拒绝',
  accepted: '已采纳',
  deferred: '暂缓',
  intentional: '有意保留',
  resolved: '已解决',
  open: '待处理',
  now: '当前',
  next: '下一步',
  blocked: '有阻碍',
  'text-explicit': '有原文',
  'author-confirmed': '作者确认',
  unverified: '存疑',
  deprecated: '已停用',
};

function short(text: unknown) {
  return typeof text === 'string' ? text.slice(0, 160) + (text.length > 160 ? '…' : '') : '';
}
export function eventSummary(line: string) {
  try {
    const row = JSON.parse(line);
    if (!row || typeof row.type !== 'string') throw Error();
    const p = row.payload ?? {};
    const label = Object.hasOwn(labels, row.type) ? labels[row.type] : '其他记录';
    const location = typeof (p.path ?? p.filePath) === 'string' ? versionName(p.path ?? p.filePath) : '';
    const moved =
      row.type === 'file.moved' && typeof p.from === 'string' && typeof p.to === 'string'
        ? versionName(p.from) + ' → ' + versionName(p.to)
        : '';
    const title = short(
      moved || p.title || p.summary || p.objective || p.subject || location || p.focus || label
    );

    const status = p.state ?? p.status;
    const role =
      typeof p.role === 'string' && Object.hasOwn(ASSISTANTS, p.role)
        ? ASSISTANTS[p.role as keyof typeof ASSISTANTS].name
        : '';
    const detail = [
      role,
      typeof status === 'string' && Object.hasOwn(states, status) ? states[status] : '',
      short(p.statement || p.focus),
    ]
      .filter(Boolean)
      .join(' · ');
    return { label, title, detail, at: short(row.createdAt) };
  } catch {
    return { label: '无法识别', title: '请查看原始差异核对这一行。', detail: '', at: '' };
  }
}

export type LogChange = { removed: boolean; line: string };
/** Parse only the visible rows. Append-only logs should not diff a decade of older work. */
export function logChanges(versions: GitFileVersions) {
  const { path, oldContent: before, newContent: after } = versions;
  if (!path.startsWith('.novel/events/') || versions.binary || before === after) return;
  const lines: LogChange[] = [];
  let added = 0,
    removed = 0;
  const add = (text: string, deleting: boolean) => {
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      if (deleting) removed++;
      else added++;
      lines.push({ line, removed: deleting });
    }
  };
  if ((!before || before.endsWith('\n')) && after.startsWith(before)) add(after.slice(before.length), false);
  else if ((!after || after.endsWith('\n')) && before.startsWith(after)) add(before.slice(after.length), true);
  else {
    const changes = diffLines(before, after, { maxEditLength: 800, timeout: 45 });
    if (!changes) return;
    for (const change of changes) if (change.removed || change.added) add(change.value, !!change.removed);
  }
  return lines.length ? { added, removed, lines } : undefined;
}

export function formattingChanges(before: string, after: string) {
  const messages: string[] = [];
  const end = (s: string) => /[\r\n]$/.test(s);
  if (before && after && end(before) !== end(after))
    messages.push(end(after) ? '文末增加了换行。' : '文末去掉了换行。');
  if (before && after && before.includes('\r\n') !== after.includes('\r\n'))
    messages.push('两版的换行格式不同。');
  if (before.startsWith('\uFEFF') !== after.startsWith('\uFEFF')) messages.push('文件开头的编码标记有变化。');
  return messages;
}

export const maxDiffLines = 1500;

export function needsPagedPreview({ oldContent, newContent }: GitFileVersions) {
  for (const text of [oldContent, newContent]) {
    if (text.length > 150000) return true;
    let count = 1,
      lastBreak = -1;
    for (let i = 0; i < text.length; i++) {
      if (i - lastBreak > 9000) return true;
      if (text[i] === '\n') {
        lastBreak = i;
        if (++count > maxDiffLines) return true;
      }
    }
  }
  return false;
}

export interface Page {
  start: number;
  end: number;
  line: number;
  endLine: number;
  changed: boolean;
}
/** Split by line and character limits without dropping whitespace or separating CRLF / surrogates. */
export function textPages(text: string, from: number, until: number) {
  const pages: Page[] = [];
  let line = 1,
    start = 0,
    first = 1;
  for (let i = 0; i < text.length; i++) {
    const next = text[i + 1];
    const newLine = text[i] === '\n' || (text[i] === '\r' && next !== '\n');
    const last = line;
    if (newLine) line++;
    if (
      i + 1 < text.length &&
      ((i + 1 - start < 7200 && line - first < 90) ||
        (text[i] === '\r' && next === '\n') ||
        /[\ud800-\udbff]/.test(text[i]))
    )
      continue;
    const end = i + 1;
    pages.push({ start, end, line: first, endLine: last, changed: start < until && end > from });
    start = end;
    first = line;
  }
  return pages;
}

export function pageComparison(before: string, after: string) {
  let left = 0,
    right = 0;
  const common = Math.min(before.length, after.length);
  while (left < common && before[left] === after[left]) left++;
  while (right < common - left && before[before.length - 1 - right] === after[after.length - 1 - right])
    right++;
  if (/[\udc00-\udfff]/.test(before[left] || '') || /[\udc00-\udfff]/.test(after[left] || ''))
    left = Math.max(0, left - 1);
  if (
    /[\udc00-\udfff]/.test(before[before.length - right] || '') ||
    /[\udc00-\udfff]/.test(after[after.length - right] || '')
  )
    right = Math.max(0, right - 1);
  const groups = [before, after].map((text) => ({
    text,
    from: left,
    until: text.length - right,
    pages: textPages(text, left, text.length - right),
  }));
  const count = Math.max(...groups.map((group) => group.pages.length));
  const first = Math.min(
    ...groups.map((group) => {
      const index = group.pages.findIndex((page) => page.changed);
      return index < 0 ? count : index;
    })
  );
  return { groups, count, first: first === count ? 0 : first };
}
