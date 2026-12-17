import { useFileNames } from '../lib/file-names';
import { useState, useMemo } from 'react';
import { Pencil } from 'lucide-react';
import {
  chapterVolume,
  goalsAt,
  goalScope,
  isBlankGoal,
  sameGoalScope,
  type GoalScope,
} from '../shared/creative-goals';
import { viewScope } from '../shared/work-scope';
import { errorMessage } from '../lib/format';
import type { Goal, ProjectState, WorkbenchApi } from '../shared/types';
import { Select } from './Select';
import { Modal } from './Modal';

const labels = { work: '本书', volume: '本卷', chapter: '本章' };
type Direction = { level: GoalScope; filePath?: string; goal?: Goal; source?: Goal };

export function GoalPanel({
  project,
  currentFile,
  onRefresh,
}: {
  project: ProjectState;
  currentFile?: string;
  onRefresh(): Promise<void>;
}) {
  const { chapterLabel } = useFileNames();
  const scopeName = (draft: Direction) => (draft.filePath ? chapterLabel(draft.filePath) : '本书');
  const [picked, selectFile] = useState<string>();
  const [scope, selectScope] = useState<GoalScope>();
  const [draft, edit] = useState<Direction>();
  const [error, setError] = useState('');
  const [notice, notify] = useState('');
  const [saving, lock] = useState(false);
  const chapters = useMemo(
    () =>
      project.files
        .filter((row) => row.category === 'manuscript' && !row.unreadable)
        .map((row) => ({ value: row.path, label: chapterLabel(row.path) })),
    [project.files, chapterLabel]
  );
  const file = [picked, currentFile, project.continueCard.lastFile, chapters[0]?.value].find(
    (value) => value && chapters.some((row) => row.value === value)
  );
  const volume = file && chapterVolume(file);
  const active = goalsAt(project.goals ?? [], file);
  const options: GoalScope[] = ['work'];
  if (volume) options.push('volume');
  if (file) options.push('chapter');
  const level =
    scope && options.includes(scope) ? scope : active.chapter ? 'chapter' : active.volume ? 'volume' : 'work';
  const filePath = level === 'volume' ? volume : level === 'chapter' ? file : undefined;
  const selected = active[level];
  const current = selected && !isBlankGoal(selected) ? selected : undefined;
  const earlier = (project.goals ?? []).filter((row) => row.status === 'active' && !goalScope(row));
  const paused = (project.goals ?? [])
    .filter((row) => row.status === 'paused' && !isBlankGoal(row) && sameGoalScope(row, { level, filePath }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const change = async (input: Parameters<WorkbenchApi['updateGoal']>[0], message: string) => {
    if (saving) return;
    lock(true);
    setError('');
    notify('');
    try {
      await window.workbench.updateGoal(input, viewScope(project));
      edit(undefined);
      notify(message);
      await onRefresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      lock(false);
    }
  };
  const toggle = (goal: Goal) => {
    selectScope(level);
    const pause = goal.status === 'active';
    void change(
      { id: goal.id, expectedUpdatedAt: goal.updatedAt, level, filePath, status: pause ? 'paused' : 'active' },
      scopeName({ level, filePath }) + (pause ? '的目标已暂停，下轮不再使用。' : '的目标已恢复。')
    );
  };
  const save = async (data: FormData) => {
    if (!draft || saving) return;
    const title = String(data.get('title') || '').trim();
    if (!title) {
      setError('请填写目标。');
      return;
    }
    await change(
      {
        id: draft.goal?.id,
        expectedUpdatedAt: draft.goal?.updatedAt ?? '',
        title,
        description: String(data.get('description') || '').trim(),
        level: draft.level,
        filePath: draft.filePath,
        status: 'active',
        authority: 'author-pinned',
      },
      scopeName(draft) + '的目标已保存。'
    );
  };
  const initial = draft?.source ?? draft?.goal;
  return (
    <section className="current-goal" aria-label="创作目标">
      <div>
        <div className="goal-levels" role="group" aria-label="目标适用范围">
          {options.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={level === value}
              onClick={() => {
                selectScope(value);
                notify('');
                setError('');
              }}
            >
              {labels[value]}
            </button>
          ))}
          {level !== 'work' && chapters.length > 1 ? (
            <Select
              entries={chapters}
              value={file}
              aria-label="查看章节的目标"
              onChange={(event) => {
                selectFile(event.target.value);
                notify('');
                setError('');
                if (level === 'volume' && !chapterVolume(event.target.value)) selectScope('chapter');
              }}
            />
          ) : filePath ? (
            <small>{chapterLabel(filePath)}</small>
          ) : null}
        </div>
        <h3>{current?.title || (level === 'work' ? '自由创作' : '尚未设置' + labels[level] + '目标')}</h3>
        {current?.description && <p>{current.description}</p>}
        {level === 'chapter' && active.volume && <small>本卷目标 · {active.volume.title}</small>}
        {level !== 'work' && active.work && !isBlankGoal(active.work) && (
          <small>本书方向 · {active.work.title}</small>
        )}
        {paused.length > 0 && (
          <details className="goals-unbound">
            <summary>
              已暂停的{labels[level]}目标 · {paused.length}
            </summary>
            {current && <p>要换回之前的目标，请先暂停当前目标。</p>}
            {paused.map((row) => (
              <div key={row.id}>
                <p>
                  <b>{row.title}</b>
                  {'　'}
                  {row.description}
                </p>
                {!selected && (
                  <button type="button" disabled={saving} onClick={() => toggle(row)}>
                    恢复目标
                  </button>
                )}
              </div>
            ))}
          </details>
        )}
        {earlier.length > 0 && (
          <details className="goals-unbound">
            <summary>未指定章节的目标 · {earlier.length}</summary>
            <p>
              暂不用于写作。
              {file &&
                (level !== 'chapter'
                  ? '切到本章可选用。'
                  : current
                  ? '要选用其他目标，请先暂停本章目标。'
                  : '选用后可以先调整再保存。')}
            </p>
            {earlier.map((row) => (
              <div key={row.id}>
                <p>
                  <b>{row.title}</b>
                  {'　'}
                  {row.description}
                </p>
                {level === 'chapter' && !selected && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setError('');
                      edit({ level, filePath, source: row });
                    }}
                  >
                    用作本章目标
                  </button>
                )}
              </div>
            ))}
          </details>
        )}
        {notice && <p role="status">{notice}</p>}
        {!draft && error && <p role="alert">{error}</p>}
      </div>
      <aside className="goal-actions">
        <button
          type="button"
          disabled={saving}
          onClick={() => {
            setError('');
            edit({ level, filePath, goal: selected });
          }}
        >
          <Pencil size={14} />
          调整目标
        </button>
        {current && (
          <button type="button" disabled={saving} onClick={() => toggle(current)}>
            暂停目标
          </button>
        )}
      </aside>
      {draft && (
        <Modal
          title={'调整' + labels[draft.level] + '目标'}
          locked={saving}
          onClose={() => {
            setError('');
            edit(undefined);
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save(new FormData(event.currentTarget));
            }}
          >
            <p className="modal-lead">仅用于{scopeName(draft)}。临时要求可以写在助手的本轮补充里。</p>
            <label>
              当前想写到哪里
              <input
                name="title"
                autoFocus
                defaultValue={initial && !isBlankGoal(initial) ? initial.title : ''}
              />
            </label>
            <label>
              希望保留什么
              <textarea name="description" rows={4} defaultValue={initial?.description} />
            </label>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setError('');
                  edit(undefined);
                }}
              >
                取消
              </button>
              <button type="submit" className="primary" disabled={saving}>
                保存目标
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
