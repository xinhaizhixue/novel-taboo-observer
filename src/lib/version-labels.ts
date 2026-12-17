import type { GitFileVersions, ProjectManifest } from '../shared/types';
import { compareNaturalPath } from '../shared/natural-sort';

const names: Record<string, string> = {
  '.novel/manifest.json': '作品信息与设置',
  '.novel/README.md': '作品记录说明',
  '.novel/roles/writer.md': '代笔说明',
  '.novel/roles/observer.md': '审阅说明',
  'AGENTS.md': '创作协作规则',
  'README.md': '作品说明',
  '.gitignore': '版本忽略规则',
};
const categories: Record<string, string> = {
  manuscript: '正文',
  planning: '大纲与剧情',
  canon: '人物与世界',
  research: '研究资料',
  decisions: '已确认决定',
};

export function versionName(path: string, works: ProjectManifest['works'] = []) {
  if (Object.hasOwn(names, path)) return names[path];
  const [group, ...parts] = path.split('/');
  if (!Object.hasOwn(categories, group)) return path;
  const work = parts.length > 1 ? works.find((w) => w.id === parts[0])?.title : undefined;
  if (work) parts.shift();
  if (parts.at(-1) === 'README.md') parts[parts.length - 1] = categories[group] + '说明';
  return [...(work ? [work] : []), ...parts].join(' / ');
}
export function versionLabels(paths: string[], works: ProjectManifest['works']) {
  const counters = new Map<string, number>();
  const labels = new Map<string, string>();
  const named = new Map<string, string[]>();
  for (const path of [...paths].sort(compareNaturalPath)) {
    if (path.startsWith('.novel/events/')) {
      const month = path.match(/\/(\d{4}-\d\d)\//)?.[1] ?? '旧版';
      const next = (counters.get(month) ?? 0) + 1;
      counters.set(month, next);
      labels.set(path, '记录 ' + next + ' · ' + month);
      continue;
    }
    const title = versionName(path, works);
    const duplicates = named.get(title) ?? [];
    duplicates.push(path);
    named.set(title, duplicates);
  }
  for (const [title, group] of named)
    for (const file of group) {
      const category = file.split('/')[0];
      labels.set(
        file,
        group.length === 1
          ? title
          : Object.hasOwn(categories, category)
          ? categories[category] + ' / ' + title
          : file
      );
    }
  return labels;
}

const manifestKeys: Record<string, string> = {
  schemaVersion: '格式版本',
  projectId: '作品编号',
  title: '书名',
  kind: '作品类型',
  language: '语言',
  targetCharacters: '目标字数',
  gitPolicy: '版本管理',
  works: '分部及写作进度',
  activeWorkId: '正在写的分部',
  authorProfile: '写作偏好',
  workProfiles: '各部写作偏好',
  nextWorkNumber: '下一部编号',
  createdAt: '建立时间',
  updatedAt: '最近更新',
};
const readable: Record<string, string> = {
  novel: '单本',
  series: '系列',
  'zh-CN': '简体中文',
  'author-checkpoints': '作者手动保留',
  'local-only': '不建立版本',
  planning: '构思',
  serializing: '连载',
  revision: '修订',
  completed: '已完结',
};
function summary(field: string, value: unknown, data: Record<string, unknown>) {
  if (value === undefined) return '未设置';
  if (field === 'targetCharacters' && typeof value === 'number')
    return value ? value.toLocaleString('zh-CN') + ' 字' : '不限字数';
  if (field === 'activeWorkId' && Array.isArray(data.works)) {
    const work = data.works.find((w) => w?.id === value);
    if (typeof work?.title === 'string') return work.title.slice(0, 100);
  }
  if (field === 'projectId' && typeof value === 'string' && value.length > 16) return '尾号 ' + value.slice(-8);
  if (
    (field === 'createdAt' || field === 'updatedAt') &&
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value))
  )
    return new Date(value).toLocaleString('zh-CN');
  if (field === 'works' && Array.isArray(value)) {
    const titles = value
      .slice(0, 6)
      .map((w) =>
        typeof w?.title === 'string'
          ? w.title + (Object.hasOwn(readable, w.status) ? '（' + readable[w.status] + '）' : '')
          : '未命名'
      );
    return titles.join('、') + (value.length > 6 ? ' 等 ' + value.length + ' 部' : '');
  }
  if (['workProfiles', 'authorProfile'].includes(field)) return '包含偏好资料';
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string') return '详见原始差异';
  if (field !== 'title' && Object.hasOwn(readable, value)) return readable[value];
  return value.slice(0, 100) + (value.length > 100 ? '…' : '');
}
export function manifestChanges(version: GitFileVersions) {
  if (version.binary || version.path !== '.novel/manifest.json') return undefined;
  try {
    const read = (s: string, exists: boolean) => {
      if (!exists) return {};
      const data = JSON.parse(s.replace(/^\uFEFF/, ''));
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error();
      return data as Record<string, unknown>;
    };
    const left = read(version.oldContent, version.oldExists),
      right = read(version.newContent, version.newExists);
    const rows = [];
    for (const field of new Set([...Object.keys(left), ...Object.keys(right)])) {
      const a = Object.hasOwn(left, field) ? left[field] : undefined,
        b = Object.hasOwn(right, field) ? right[field] : undefined;
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
      const title = Object.hasOwn(manifestKeys, field) ? manifestKeys[field] : '其他信息';
      const before = summary(field, a, left),
        after = summary(field, b, right);
      const text =
        before === after
          ? '内容已更新，请查看原始差异'
          : a === undefined
          ? after
          : b === undefined
          ? '已移除 ' + before
          : before + ' → ' + after;
      rows.push({ title, text });
    }
    return rows.length ? rows : [{ title: '排版', text: '字段内容相同，文件的格式有变化。' }];
  } catch {
    return [{ title: '无法识别作品信息', text: '请核对原始差异，保留现有备份。' }];
  }
}
