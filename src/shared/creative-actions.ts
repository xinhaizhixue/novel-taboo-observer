import type { AgentTaskRecord, AgentRole, ProjectManifest, ProjectState, WritingMode } from './types.js';

export const writerOutputLabels = {
  append: '只接写，原稿逐字保留',
  chapter: '试改本章正文，保留章题，新旧两稿匿名比较',
  passage: '只替换选段，保留选段外的字句',
  edits: '按授权范围核对逐处改动',
} as const;

export const WRITING_ACTIONS = {
  continue: { label: '接着写', hint: '从停笔处往下写，保留已有正文。' },
  revise: { label: '按意见改稿', hint: '只处理指定问题，保留其他段落。' },
  reread: { label: '通读改一版', hint: '把现稿放回我的要求里通读一遍，交出你最想给读者看的一稿。原稿好就留着。' },
  polish: { label: '润色', hint: '理顺句子和段落，保留原意和语气。' },
  expand: { label: '扩写', hint: '展开关键动作、感受或选择，保留叙事视角。' },
  compress: { label: '精简', hint: '删去复述和多余解释，保留必要的因果。' },
  dialogue: { label: '调整对白', hint: '让不同人物说出自己的话，保留话外之意。' },
  rewrite: { label: '重写', hint: '重新组织这一场戏，保留已确定的事实和人物动机。' },
  baseline: { label: '通用写作对照', hint: '仅提供同一份作者指令和本章原文，不使用写作技法和故事记忆。' },
} satisfies Record<WritingMode, { label: string; hint: string }>;

export const ASSISTANTS = {
  writer: { name: '帮我写', hint: '按我指定的目标改动正文。' },
  navigator: { name: '确定下一步', hint: '根据目前的稿件，帮我找到现在最值得推进的一件事。' },
  architect: { name: '卡文推演', hint: '找出卡住的原因，比较几条可能的路线与各自代价。' },
  editor: { name: '结构诊断', hint: '指出本章哪一场戏最需要调整，以及它对整卷节奏的影响。' },
  'canon-keeper': { name: '核对设定', hint: '根据原文核对人物状态、知识、伏笔和时间线。' },
  'style-coach': { name: '揣摩文风', hint: '选一处原文，说明它的声音，并给出保留语气的替代写法。' },
  researcher: { name: '整理资料', hint: '整理现有资料，标出来源、推断和待核实事项。' },
  'memory-curator': { name: '提炼长期偏好', hint: '只看本书有理由的取舍，从不同原句提炼待确认的偏好。' },
  'release-assistant': { name: '交稿准备', hint: '找出交稿前缺章、留有草注或需要确认之处。' },
  observer: { name: '独立审阅', hint: '先独立阅读，再核对作品资料。' },
} satisfies Record<AgentRole, { name: string; hint: string }>;

export function defaultRole(path?: string): AgentRole {
  if (path?.startsWith('manuscript/')) return 'writer';
  if (path?.startsWith('research/')) return 'researcher';
  if (path?.startsWith('canon/')) return 'canon-keeper';
  return 'navigator';
}

export function currentWorkTitle(manifest: ProjectManifest) {
  return manifest.works.find((item) => item.id === manifest.activeWorkId)?.title || manifest.title;
}

export function resumeChapter(project: ProjectState) {
  const chapters = project.files.filter((file) => file.category === 'manuscript' && !file.unreadable);
  return (
    chapters.find((file) => file.path === project.continueCard.lastWritten)?.path ??
    chapters.find((file) => file.path === project.continueCard.lastFile)?.path ??
    chapters.filter((file) => file.bodyCharacters).at(-1)?.path ??
    chapters.at(-1)?.path
  );
}

/** The same write set drives admission control and editor locking. Only
 * legacy Writer runs predate explicit writePaths. A reference never locks. */
export function editingPaths(run: Pick<AgentTaskRecord, 'role' | 'writePaths' | 'scope'>) {
  if (run.role === 'writer') return run.writePaths ?? run.scope;
  if (run.role === 'researcher') return run.writePaths ?? [];
  return [];
}

export function editingTask(runs: AgentTaskRecord[], file: string) {
  return runs.find(
    (row) =>
      row.state === 'running' &&
      editingPaths(row).some((name) => file === name || file.startsWith(name.replace(/\/$/, '') + '/'))
  );
}
