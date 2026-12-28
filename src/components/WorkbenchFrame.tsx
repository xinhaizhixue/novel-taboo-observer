import { type ComponentProps, type ReactNode, useMemo } from 'react';
import {
  Archive,
  BookOpen,
  Bot,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Eye,
  History,
  PanelLeft,
  Plus,
  Settings as SettingsIcon,
  Users,
} from 'lucide-react';
import { PaperTheme } from '../lib/paper-theme';
import { paperStyles } from '../lib/paper-styles';
import { FileTree } from './FileTree';
import { ProjectSearch } from './ProjectSearch';
import { Select } from './Select';
import { viewScope } from '../shared/work-scope';
import { confirmedContent, type BufferState } from '../lib/document-session';
import { characters } from '../lib/format';
import { manuscriptSize } from '../shared/manuscript';
import { fileCharacterLabel } from '../lib/file-labels';
import type { ProjectFile, ProjectState, Settings, SaveState, WorkbenchApi } from '../shared/types';

export type View =
  | 'review'
  | 'continue'
  | 'journey'
  | 'editor'
  | 'planning'
  | 'story'
  | 'tasks'
  | 'agents'
  | 'comments'
  | 'git'
  | 'style'
  | 'settings'
  | 'help';
const NAVIGATION: Array<{ id: View; label: string; icon: typeof BookOpen }> = [
  { id: 'editor', label: '写作', icon: BookOpen },
  { id: 'story', label: '故事资料', icon: Users },
  { id: 'review', label: '审改', icon: Eye },
  { id: 'git', label: '版本', icon: History },
  { id: 'settings', label: '设置', icon: SettingsIcon },
  { id: 'help', label: '帮助', icon: CircleHelp },
];
export const singleSidebar = (width: number) => width < 1140;
export const areaFor = (view: View) =>
  ['journey', 'planning', 'story', 'style'].includes(view)
    ? 'story'
    : ['continue', 'editor', 'tasks', 'agents', 'comments'].includes(view)
    ? 'editor'
    : view;
const WORKSPACE_TABS: Partial<Record<View, Array<[View, string]>>> = {
  editor: [
    ['continue', '写作首页'],
    ['editor', '正文'],
    ['tasks', '任务'],
  ],
  story: [
    ['story', '设定'],
    ['journey', '方向'],
    ['planning', '大纲'],
    ['style', '风格'],
  ],
};

type Navigate = (next: View, rail?: boolean) => void;
interface Frame {
  focusMode: boolean;
  showLeft: boolean;
  showRight: boolean;
  browserPreview?: boolean;
  switching?: boolean;
  appearance: Settings['appearance'];
  children: ReactNode;
}
export function WorkbenchFrame({
  focusMode,
  showLeft,
  showRight,
  browserPreview,
  switching,
  appearance,
  children,
}: Frame) {
  return (
    <div
      inert={switching || undefined}
      aria-busy={switching || undefined}
      data-paper={appearance.theme}
      style={paperStyles(appearance)}
      className={[
        'app',
        focusMode ? 'is-focus' : '',
        showLeft ? '' : 'is-left-closed',
        showRight ? '' : 'is-right-closed',
      ].join(' ')}
    >
      {browserPreview && (
        <div className="web-preview-banner">
          <b>浏览器界面预览</b>
          <span>只显示示例，不接入本机作品、助手或版本库</span>
        </div>
      )}
      <PaperTheme.Provider value={appearance.theme}>{children}</PaperTheme.Provider>
    </div>
  );
}

interface NavigationProps {
  project: ProjectState;
  view: View;
  buffer: Pick<BufferState, 'path' | 'version'> | null;
  focusMode: boolean;
  showLeft: boolean;
  navigate: Navigate;
  toggleLeft(): void;
  openProjectHub(): void;
  activateWork(id: string): void;
  newWork(): void;
  search: Omit<ComponentProps<typeof ProjectSearch>, 'view' | 'version'>;
  tree: Pick<ComponentProps<typeof FileTree>, 'onOpen' | 'onCreate' | 'onMove' | 'onTrash'>;
}
export function WorkspaceNavigation({
  project,
  view,
  buffer,
  focusMode,
  showLeft,
  navigate,
  toggleLeft,
  openProjectHub,
  activateWork,
  newWork,
  search,
  tree,
}: NavigationProps) {
  const area = areaFor(view);
  return (
    <>
      <aside className="rail" aria-label="工作区导航" hidden={focusMode}>
        <button
          className="brand-mark"
          aria-label="打开或新建作品"
          onClick={openProjectHub}
          title="叙舟 · 作品库"
        >
          <img src="./icon.svg" alt="" aria-hidden="true" />
        </button>
        <nav aria-label="工作区">
          {NAVIGATION.map((item, i) => (
            <button
              key={item.id}
              className={(area === item.id ? 'active ' : '') + (i === 3 ? 'rail-secondary' : '')}
              aria-current={area === item.id ? 'page' : undefined}
              onClick={() => navigate(item.id, true)}
              title={item.label}
            >
              <item.icon size={20} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <button
          className="rail-toggle"
          onClick={toggleLeft}
          aria-pressed={showLeft}
          title="显示或隐藏目录 (⌘B)"
        >
          <PanelLeft size={17} />
          目录
        </button>
      </aside>

      <aside className="project-sidebar" aria-label="作品目录" hidden={!showLeft}>
        <div className="project-heading">
          <div>
            <span className="eyebrow">{project.manifest.kind === 'series' ? '系列作品' : '长篇小说'}</span>
            <h1 title={project.manifest.title}>{project.manifest.title}</h1>
            {project.manifest.kind === 'series' && (
              <div className="work-switcher">
                <Select
                  aria-label="切换系列分部"
                  value={project.manifest.activeWorkId}
                  onChange={(event) => activateWork(event.target.value)}
                >
                  {project.manifest.works.map((work) => (
                    <option key={work.id} value={work.id}>
                      {work.title}
                    </option>
                  ))}
                </Select>
                <button title="添加系列作品" aria-label="添加系列作品" onClick={() => newWork()}>
                  <Plus size={12} />
                </button>
              </div>
            )}
          </div>
          <button
            className="icon-button"
            aria-label="作品与仓库"
            title="打开作品库"
            onClick={() => void openProjectHub()}
          >
            <Archive size={17} />
          </button>
        </div>
        <ProjectSearch view={viewScope(project)} version={buffer?.version} {...search} />
        {WORKSPACE_TABS[area] && (
          <nav className="section-tabs" aria-label={area === 'story' ? '故事资料' : '写作'}>
            {WORKSPACE_TABS[area].map(([id, label]) => (
              <button key={id} aria-current={id === view ? 'page' : undefined} onClick={() => navigate(id)}>
                {label}
              </button>
            ))}
          </nav>
        )}
        <FileTree
          key={area === 'story' ? 'materials' : 'prose'}
          materials={area === 'story'}
          files={project.files}
          active={view === 'continue' ? undefined : buffer?.path}
          works={project.manifest.works}
          {...tree}
        />
        <div className="sidebar-summary">
          <button onClick={openProjectHub}>
            <Archive size={15} />
            作品与回收站
            <ChevronRight size={14} />
          </button>
        </div>
      </aside>
    </>
  );
}

const saveLabel: Record<SaveState, string> = {
  saved: '已保存',
  dirty: '未保存',
  saving: '正在保存',
  'agent-editing': '助手正在修改',
  'observer-running': '正在审阅',
  'stale-analysis': '分析结果已过期',
  conflict: '存在冲突',
};

interface StatusProps {
  discussion?: ReactNode;
  project: ProjectState;
  buffer: BufferState | null;
  focusMode: boolean;
  activeBufferFile?: ProjectFile;
  view?: View;
  explaining?: boolean;
  assistantBusy: boolean;
  reviewBusy: boolean;
  hintCount: number;
  settings: Settings;
  observer: Awaited<ReturnType<WorkbenchApi['observerSession']>>;
  navigate: Navigate;
}
export function WritingStatus({
  discussion,
  project,
  buffer,
  focusMode,
  activeBufferFile,
  view = 'editor',
  explaining,
  assistantBusy,
  reviewBusy,
  hintCount,
  settings,
  observer,
  navigate,
}: StatusProps) {
  const editing = view === 'editor' || view === 'planning';
  const confirmed = buffer ? confirmedContent(buffer) : '';
  const { count, han } = useMemo(() => manuscriptSize(confirmed), [confirmed]);
  const chapter = editing && buffer && activeBufferFile?.category === 'manuscript';
  const detail = chapter ? `本章含标点等共 ${count.toLocaleString()} 字，其中汉字 ${han.toLocaleString()} 个。章题、批注和空白不计。` : undefined;
  const totalNow =
    project.manuscriptStats.totalCharacters +
    (activeBufferFile?.category === 'manuscript' && buffer
      ? count - (activeBufferFile.bodyCharacters ?? characters(buffer.savedContent))
      : 0);
  return (
    <footer className="statusbar" hidden={focusMode}>
      {buffer && (editing || buffer.state !== 'saved' || activeBufferFile?.unreadable) && (
        <span role="status" className={`save-state state-${buffer.state}`}>
          {buffer.state === 'conflict' && <CircleAlert size={13} />}
          {activeBufferFile?.unreadable
            ? '磁盘文件不可读'
            : buffer.composing || buffer.mergeComposing
            ? '选字中'
            : buffer.state === 'dirty' && buffer.failedSaves
            ? '保存失败 · 可重试'
            : saveLabel[buffer.state]}
        </span>
      )}
      {discussion}
      <button onClick={() => navigate('git')}>
        <History size={14} />
        {project.git.files.length ? project.git.files.length + ' 项变更' : '版本'}
      </button>
      <button data-assistant-toggle onClick={() => navigate('agents')}>
        <Bot size={14} />
        {assistantBusy ? '助手工作中' : '写作助手'}
      </button>
      <button className={observer.active ? 'observer-on' : ''} onClick={() => navigate('comments')}>
        <Eye size={14} />
        {explaining
          ? '正在解释意见'
          : reviewBusy
          ? '审阅中'
          : observer.active
          ? settings.observer.mode === 'manual'
            ? '仅手动审阅'
            : settings.observer.inline === 'local'
            ? hintCount
              ? '本机提醒 · ' + hintCount + ' 处'
              : '随写检查已开启 · 本机'
            : '随写审阅已开启 · ' + observer.count + '/' + observer.budget
          : '随写审阅已关闭'}
      </button>
      <span className="status-spacer" />
      <span>全书 {totalNow.toLocaleString()} 字</span>
      <span title={detail}>
        {buffer && editing
          ? `${fileCharacterLabel(activeBufferFile?.category)} ${count.toLocaleString()} 字`
          : ''}
      </span>
      {chapter && <span className="status-han" title={detail}>{han.toLocaleString()} 汉字</span>}
    </footer>
  );
}
