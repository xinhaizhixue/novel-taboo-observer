import { useFileNames, type PathLabel } from '../lib/file-names';
import { useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react';
import { ChevronRight, FileText, Folder, FolderOpen, Pencil, Plus, Trash2 } from 'lucide-react';
import { contentObjectLabel } from '../lib/content-labels';
import { compareNaturalPath } from '../shared/natural-sort';
import type { ManagedContentCategory, ProjectState, ProjectFile, TrashKind } from '../shared/types';

type FileLeaf = { kind: 'file'; name: string; file: ProjectFile };
type FileBlock = { kind: 'range'; name: string; count: number; children: FileLeaf[] };
type FileTreeEntry =
  | FileBlock
  | { kind: 'directory'; name: string; path: string; count: number; children: FileTreeEntry[] }
  | FileLeaf;

interface MutableFileTreeDirectory {
  name: string;
  path: string;
  directories: Map<string, MutableFileTreeDirectory>;
  files: ProjectFile[];
}

// Virtual ranges are navigation only. Never use a range as a filesystem path, volume or trash target.
function groupLongRuns(entries: FileTreeEntry[]): FileTreeEntry[] {
  if (entries.length < 100) return entries;
  const result: FileTreeEntry[] = [];
  let leaves: FileLeaf[] = [];
  function emit() {
    if (leaves.length < 100) result.push(...leaves);
    else
      for (let i = 0; i < leaves.length; i += 50) {
        const block = leaves.slice(i, i + 50);
        result.push({ kind: 'range', name: block[0].name, count: block.length, children: block });
      }
    leaves = [];
  }
  for (const entry of entries) {
    if (entry.kind === 'file') leaves.push(entry);
    else {
      emit();
      result.push(entry);
    }
  }
  emit();
  return result;
}

function buildFileTree(files: ProjectFile[], fileTitle: PathLabel) {
  const root: MutableFileTreeDirectory = {
    name: '',
    path: files[0]?.path.split('/')[0] ?? '',
    directories: new Map(),
    files: [],
  };
  for (const file of files) {
    const parts = file.path.split('/').slice(1);
    parts.pop();
    let directory = root;
    for (const name of parts) {
      let child = directory.directories.get(name);
      if (!child) {
        child = {
          name,
          path: [directory.path, name].filter(Boolean).join('/'),
          directories: new Map(),
          files: [],
        };
        directory.directories.set(name, child);
      }
      directory = child;
    }
    directory.files.push(file);
  }

  const finalize = (directory: MutableFileTreeDirectory): FileTreeEntry[] => {
    const children: FileTreeEntry[] = [
      ...[...directory.directories.values()].map((child) => {
        const nested = finalize(child);
        return {
          kind: 'directory' as const,
          name: child.name,
          path: child.path,
          count: nested.reduce((sum, item) => sum + (item.kind === 'file' ? 1 : item.count), 0),
          children: nested,
        };
      }),
      ...directory.files.map((file) => ({
        kind: 'file' as const,
        name: /^README$/i.test(fileTitle(file.path)) ? '使用说明' : fileTitle(file.path),
        file,
      })),
    ];
    return groupLongRuns(children.sort((left, right) => compareNaturalPath(left.name, right.name)));
  };
  return finalize(root);
}

function fileAncestors(filePath?: string) {
  if (!filePath) return [];
  const parts = filePath.split('/').slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join('/')).slice(1);
}

const CONTENT_GROUPS: Array<{ key: ManagedContentCategory; label: string }> = [
  { key: 'manuscript', label: '正文' },
  { key: 'planning', label: '大纲与剧情' },
  { key: 'research', label: '研究资料' },
  { key: 'canon', label: '人物与世界' },
  { key: 'decision', label: '已确认决定' },
];

function FileRange({
  range,
  active,
  depth,
  children,
}: {
  range: FileBlock;
  active?: string;
  depth: number;
  children: React.ReactNode;
}) {
  const contains = range.children.some((leaf) => leaf.file.path === active);
  const [manual, setManual] = useState<boolean>();
  // Follow navigation from the editor or a search result. Other ranges the author opened stay open.
  useLayoutEffect(() => {
    if (contains) setManual((value) => (value === false ? undefined : value));
  }, [active, contains]);
  const open = manual ?? contains;
  const first = range.name,
    last = range.children.at(-1)!.name;
  const title = first === last && range.count === 1 ? first : first + ' 至 ' + last;
  return (
    <div className="file-range">
      <button
        type="button"
        aria-label={title + '，共 ' + range.count + ' 项'}
        title={title}
        aria-expanded={open}
        className={contains ? 'contains-active' : ''}
        style={{ paddingLeft: 7 + depth * 13 }}
        onClick={() => setManual(!open)}
      >
        <ChevronRight className={open ? 'rotate' : ''} size={13} />
        <span>{first}</span>
        {range.count > 1 && (
          <>
            <span>–</span>
            <span>{last}</span>
          </>
        )}
      </button>
      {open && children}
    </div>
  );
}

function FileTreeEntries({
  entries,
  category,
  active,
  depth,
  expanded,
  activeRow,
  onToggle,
  onOpen,
  onMove,
  onTrash,
  workByRoot,
}: {
  entries: FileTreeEntry[];
  category: ManagedContentCategory;
  active?: string;
  depth: number;
  expanded: Set<string>;
  activeRow: React.RefObject<HTMLDivElement | null>;
  onToggle(path: string): void;
  onOpen(path: string): void;
  onMove(file: ProjectFile): void;
  onTrash(kind: TrashKind, path: string): void;
  workByRoot: Map<string, ProjectState['manifest']['works'][number]>;
}) {
  const {navigation}=useFileNames();
  return entries.map((entry) => {
    if (entry.kind === 'range') {
      return (
        <FileRange range={entry} key={'range:' + entry.children[0].file.path} active={active} depth={depth}>
          <FileTreeEntries
            entries={entry.children}
            category={category}
            active={active}
            depth={depth}
            expanded={expanded}
            activeRow={activeRow}
            onToggle={onToggle}
            onOpen={onOpen}
            onMove={onMove}
            onTrash={onTrash}
            workByRoot={workByRoot}
          />
        </FileRange>
      );
    }
    if (entry.kind === 'directory') {
      const open = expanded.has(entry.path);
      const containsActive = Boolean(active && (active === entry.path || active.startsWith(`${entry.path}/`)));
      const work = workByRoot.get(entry.path);
      const deletable = !work || workByRoot.size > 1;
      const kind: TrashKind = work ? 'work' : 'directory';
      return (
        <div className={`file-tree-directory ${containsActive ? 'contains-active' : ''}`} key={entry.path}>
          <div className="file-tree-folder-row">
            <button
              className="file-tree-folder"
              style={{ paddingLeft: `${7 + depth * 13}px` }}
              aria-expanded={open}
              onClick={() => onToggle(entry.path)}
              title={entry.path}
            >
              <ChevronRight className={open ? 'rotate' : ''} size={12} />
              {open ? <FolderOpen size={14} /> : <Folder size={14} />}
              <span>
                {work?.title ||
                  (category !== 'manuscript' && depth === 0
                    ? [...workByRoot.values()].find((item) => item.id === entry.name)?.title
                    : undefined) ||
                  entry.name}
              </span>
              <small>{entry.count}</small>
            </button>
            {deletable && (
              <button
                className="file-delete"
                title={`删除${contentObjectLabel(kind, category)} ${work?.title || entry.name}`}
                onClick={() => onTrash(kind, entry.path)}
              >
                <Trash2 size={11} />
              </button>
            )}
          </div>
          {open && (
            <FileTreeEntries
              entries={entry.children}
              category={category}
              active={active}
              depth={depth + 1}
              expanded={expanded}
              activeRow={activeRow}
              onToggle={onToggle}
              onOpen={onOpen}
              onMove={onMove}
              onTrash={onTrash}
              workByRoot={workByRoot}
            />
          )}
        </div>
      );
    }
    return (
      <div
        className="file-tree-row"
        ref={active === entry.file.path ? activeRow : undefined}
        style={{ marginLeft: `${depth * 13}px` }}
        key={entry.file.path}
      >
        <button
          aria-current={active === entry.file.path ? 'page' : undefined}
          className={active === entry.file.path ? 'active' : ''}
          onClick={() => onOpen(entry.file.path)}
          title={entry.file.unreadable ? '文件不可读，请保留原件并转换为 UTF-8 副本。' : entry.file.path}
        >
          <FileText size={14} />
          <span>
            {entry.file.unreadable ? '不可读 · ' : ''}
            {entry.file.chapterSubtitle ? navigation.treeTitle(entry.file.path) : entry.name}
          </span>
        </button>
        <button className="file-move" title={`移动或重命名 ${entry.name}`} onClick={() => onMove(entry.file)}>
          <Pencil size={11} />
        </button>
        <button
          className="file-delete"
          title={`删除${contentObjectLabel('file', category)} ${entry.name}`}
          onClick={() => onTrash('file', entry.file.path)}
        >
          <Trash2 size={11} />
        </button>
      </div>
    );
  });
}

export function FileTree({
  materials,
  files,
  active,
  works,
  onOpen,
  onCreate,
  onMove,
  onTrash,
}: {
  materials: boolean;
  files: ProjectFile[];
  active?: string;
  works: ProjectState['manifest']['works'];
  onOpen(path: string): void;
  onCreate(category: ProjectFile['category']): void;
  onMove(file: ProjectFile): void;
  onTrash(kind: TrashKind, path: string): void;
}) {
  const { treeTitle } = useFileNames();
  const groups = useMemo(
    () =>
      CONTENT_GROUPS.filter((group) => (group.key !== 'manuscript') === materials).map((group) => {
        const items = files.filter((file) => file.category === group.key);
        return { ...group, items, tree: buildFileTree(items, treeTitle) };
      }),
    [files, materials, treeTitle]
  );
  const workByRoot = useMemo(
    () => new Map(works.map((work) => [work.manuscriptRoot.replace(/\/$/, ''), work])),
    [works]
  );
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(fileAncestors(active)));
  const activeRow = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const ancestors = fileAncestors(active);
    if (ancestors.length) setExpanded((current) => new Set([...current, ...ancestors]));
  }, [active]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => activeRow.current?.scrollIntoView?.({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [active, expanded]);

  // Do not rebuild hundreds of chapter rows on every keystroke. Keep the handlers current.
  const actions = useRef({ onOpen, onCreate, onMove, onTrash });
  useLayoutEffect(() => {
    actions.current = { onOpen, onCreate, onMove, onTrash };
  });
  return useMemo(
    () => (
      <div className="file-tree" role="navigation" aria-label={materials ? '资料文件' : '正文章节'}>
        {groups.map((group) => {
          return (
            <section key={group.key}>
              <h3>
                {group.label}
                <span>
                  {group.items.length}
                  <button title={`新建${group.label}`} onClick={() => actions.current.onCreate(group.key)}>
                    <Plus size={12} />
                  </button>
                </span>
              </h3>
              {group.items.length ? (
                <FileTreeEntries
                  entries={group.tree}
                  category={group.key}
                  active={active}
                  depth={0}
                  expanded={expanded}
                  activeRow={activeRow}
                  onToggle={(path) =>
                    setExpanded((current) => {
                      const next = new Set(current);
                      if (next.has(path)) next.delete(path);
                      else next.add(path);
                      return next;
                    })
                  }
                  onOpen={(path) => actions.current.onOpen(path)}
                  onMove={(file) => actions.current.onMove(file)}
                  onTrash={(kind, path) => actions.current.onTrash(kind, path)}
                  workByRoot={workByRoot}
                />
              ) : (
                <p className="file-tree-empty">暂无{group.label}，可随时新建或从回收站恢复。</p>
              )}
            </section>
          );
        })}
      </div>
    ),
    [expanded, active, groups, materials, workByRoot]
  );
}
