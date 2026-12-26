import { workProfile } from '../../src/shared/work-scope.js';
import { validPreferenceFocus } from '../../src/shared/preference-scope.js';
import type { AuthorProfile, ProjectManifest } from '../../src/shared/types.js';
import { hashText } from './utils.js';

export const PROFILE_VERSION = 3;
export function validateProfile(value: AuthorProfile) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.rules)) throw new Error('作者档案格式无效');
  if (value.schemaVersion !== undefined && !/^[0-9]+$/.test(String(value.schemaVersion)))
    throw new Error('无法识别作者档案版本，保留当前记录。');
  if (Number(value.schemaVersion) > PROFILE_VERSION)
    throw new Error(`作者档案版本 ${value.schemaVersion} 高于当前支持版本 ${PROFILE_VERSION}`);
  if (
    typeof value.id !== 'string' ||
    (value.updatedAt != null && typeof value.updatedAt !== 'string') ||
    new Set(value.rules.map((rule) => rule?.id)).size !== value.rules.length ||
    value.rules.some(
      (rule) =>
        !rule ||
        !validPreferenceFocus(rule) ||
        (rule.focus && rule.focus !== 'book' && Number(value.schemaVersion || 1) < 3) ||
        typeof rule.id !== 'string' ||
        !rule.id.trim() ||
        (rule.createdAt != null && typeof rule.createdAt !== 'string') ||
        (rule.updatedAt != null && typeof rule.updatedAt !== 'string') ||
        (rule.chapterKey !== undefined && (typeof rule.chapterKey !== 'string' || !rule.chapterKey.trim())) ||
        typeof rule.text !== 'string' ||
        !rule.text.trim() ||
        !['preference', 'strength', 'improvement', 'boundary', 'voice'].includes(rule.category) ||
        !['confirmed', 'candidate', 'rejected'].includes(rule.status) ||
        !Array.isArray(rule.evidence) ||
        rule.evidence.some((item) => typeof item !== 'string')
    )
  )
    throw new Error('档案中有无法识别的规则，已保留当前记录。');
  if (
    value.dismissedSuggestions !== undefined &&
    (!Array.isArray(value.dismissedSuggestions) ||
      value.dismissedSuggestions.some((item) => typeof item !== 'string'))
  )
    throw new Error('偏好处理记录格式无效。');
  return value;
}

export function parseAuthorProfile(raw: string) {
  let value: AuthorProfile;
  try {
    value = JSON.parse(raw.replace(/^\uFEFF/u, '')) as AuthorProfile;
  } catch {
    throw new Error('无法读取写作偏好，请检查档案是否完整。');
  }
  return validateProfile(value);
}

// Hash only confirmed, usable rules. Imported metadata, example passages,
// proposal provenance and parse errors must never enter writing materials.

export function guidanceForWork(manifest: ProjectManifest) {
  const raw = workProfile(manifest)?.snapshot;
  let rules: AuthorProfile['rules'] = [];
  if (raw) {
    try {
      rules = parseAuthorProfile(raw).rules.filter((rule) => rule.status === 'confirmed');
    } catch {
      return (_targets?: Record<string, string>) => ({
        active: false,
        hash: undefined,
        content: '',
        warning: '作者档案无法读取，本次没有使用其中的规则。请到本书风格核对。',
      });
    }
  }
  const global = rules.filter((rule) => !rule.chapterKey);
  const local = new Set(rules.flatMap((rule) => (rule.chapterKey ? [rule.chapterKey] : [])));
  const collect = (paths: Map<string, string>) => {
    const selected = (paths.size ? rules : global).flatMap(({ category, text, status, chapterKey, focus, person }) => {
      const filePath = chapterKey && paths.get(chapterKey);
      if (chapterKey && !filePath) return [];
      return [{
        category, text, status, ...(filePath ? { filePath } : {}),
        ...(focus === 'person' ? { onlyFor: person } : {}),
        ...(focus === 'taste' ? { authorTaste: true } : {}),
      }];
    });
    const content = selected.length
      ? JSON.stringify(
          {
            authorProfileSnapshot: {
              ...(paths.size ? { scope: '带 filePath 的偏好只用于对应章节。' } : {}),
              ...(selected.some((r) => r.onlyFor) ? {
                voice: '带 onlyFor 的要求只适用于指明的人物。不要套用到其他人或叙述者身上，也不必让这个人物出场。',
              } : {}),
              rules: selected,
            },
          },
          null,
          2
        )
      : '';
    return { active: !!content, content, warning: '', hash: content ? hashText(content) : undefined };
  };
  // A large journal usually has the same book preferences across all its
  // readings. Parse and hash them just once per state, not once per report.
  const base = collect(new Map());
  return (targets?: Record<string, string>) => {
    if (!local.size || !targets) return base;
    const paths = new Map(
      Object.entries(targets).flatMap(([path, key]) => (local.has(key) ? [[key, path] as const] : []))
    );
    return paths.size ? collect(paths) : base;
  };
}
export function authorGuidance(manifest: ProjectManifest, targets?: Record<string, string>) {
  return guidanceForWork(manifest)(targets);
}
