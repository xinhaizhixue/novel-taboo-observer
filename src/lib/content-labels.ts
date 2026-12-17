import type { ManagedContentCategory, TrashKind } from '../shared/types';

export function contentObjectLabel(kind: TrashKind, category?: ManagedContentCategory) {
  if (kind === 'work') return '系列作品';
  if (kind === 'directory' || kind === 'volume') return category === 'manuscript' ? '分卷或目录' : '目录';
  return category === 'manuscript'
    ? '章节'
    : category === 'planning'
    ? '大纲与剧情文件'
    : category === 'research'
    ? '研究资料'
    : category === 'canon'
    ? '人物与世界文件'
    : category === 'decision'
    ? '决定文件'
    : '内容文件';
}
