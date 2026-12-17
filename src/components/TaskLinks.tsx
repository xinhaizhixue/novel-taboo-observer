import { useNavigationNames, type PathLabel } from '../lib/file-names';
import { useMemo } from 'react';
import { X } from 'lucide-react';
import type { ProjectFile } from '../shared/types';
import { Select } from './Select';

const kinds: Record<string, string> = { canon: '设定', planning: '规划', decisions: '决定', research: '资料' };

export function taskLinkLabel(path: string, chapterLabel: PathLabel) {
  if (path.startsWith('manuscript/')) return chapterLabel(path);
  const [folder, ...parts] = path.split('/');
  return kinds[folder] ? kinds[folder] + ' · ' + chapterLabel(parts.join('/')) : chapterLabel(path);
}

export function TaskLinks({
  files,
  links,
  currentFile,
  onChange,
}: {
  files: ProjectFile[];
  links: string[];
  currentFile?: string;
  onChange: (links: string[]) => void;
}) {
  const { chapterLabel } = useNavigationNames();
  const candidates = useMemo(
    () =>
      new Map(
        files
          .filter(
            (file) =>
              !file.unreadable &&
              ['manuscript', 'canon', 'planning', 'decision', 'research'].includes(file.category)
          )
          .map((row) => [row.path, taskLinkLabel(row.path, chapterLabel)])
      ),
    [files, chapterLabel]
  );
  const linked = new Set(links);
  const choices = Array.from(candidates, ([value, label]) => ({ label, value })).filter(
    (row) => !linked.has(row.value)
  );
  const add = (path: string) => {
    if (!linked.has(path) && candidates.has(path)) onChange([...linked, path]);
  };
  return (
    <div className="task-links" role="group" aria-label="关联文件">
      <p>关联章节或资料仅供定位。委托写作时另选可改章节。</p>
      {linked.size > 0 && (
        <div className="linked-files">
          {Array.from(linked, (path) => (
            <button
              type="button"
              key={path}
              aria-label={'解除关联 · ' + taskLinkLabel(path, chapterLabel)}
              onClick={() => onChange(links.filter((item) => item !== path))}
            >
              {!candidates.has(path) && '已不可用 · '}
              {taskLinkLabel(path, chapterLabel)} <X size={14} />
            </button>
          ))}
        </div>
      )}
      {choices.length > 0 && (
        <div className="task-link-picker">
          {currentFile && candidates.has(currentFile) && !linked.has(currentFile) && (
            <button type="button" onClick={() => add(currentFile)}>
              关联当前文件 · {candidates.get(currentFile)}
            </button>
          )}
          <Select
            entries={[{ value: '', label: '添加关联文件', disabled: true }, ...choices]}
            value=""
            collection="文件"
            aria-label="添加关联文件"
            onChange={(event) => add(event.target.value)}
          />
        </div>
      )}
    </div>
  );
}
