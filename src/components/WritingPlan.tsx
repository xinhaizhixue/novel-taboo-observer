import { useState } from 'react';
import { PencilLine } from 'lucide-react';
import { Select } from './Select';
import { Modal } from './Modal';
import type { ProjectState } from '../shared/types';
import { activeWork, viewScope } from '../shared/work-scope';
import { phaseNames, type WritingPhase } from '../shared/writing-plan';
import { targetFromWan, targetInWan } from '../lib/numbers';
import { errorMessage } from '../lib/format';

interface PlanProps {
  project: ProjectState;
  refresh(): Promise<void>;
}

export function HomeNote({
  project,
  refresh,
  busy,
  onBusy,
}: PlanProps & {
  busy: boolean;
  onBusy(value: boolean): void;
}) {
  const work = activeWork(project.manifest);
  const version = project.manuscriptStats.planVersion || '';
  const [last, setLast] = useState<{ version: string; note: string }>();
  const [error, fail] = useState('');
  const note = work.nextNote;
  const undo = !note && last?.version === version ? last.note : undefined;
  if (!note && !undo && !error) return null;

  const change = async () => {
    const value = note || undo;
    if (busy || !value) return;
    onBusy(true);
    fail('');
    try {
      const result = await window.workbench.updateWritingPlan({
        ...viewScope(project),
        workId: work.id,
        expectedPlan: version,
        action: note ? 'finish-note' : 'restore-note',
        nextNote: value,
      });
      setLast(note ? { version: result.manuscriptStats.planVersion || '', note } : undefined);
      await refresh();
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      onBusy(false);
    }
  };
  return (
    <>
      {(note || undo) && (
        <div className="stop-note-row">
          {note ? <blockquote className="stop-note">{note}</blockquote> : <span role="status">便签已收起</span>}
          <button
            type="button"
            disabled={busy}
            onClick={change}
            title={note ? '写完后从首页移除。离开本页前可撤销。' : '重新带上这张便签'}
          >
            {busy ? '正在保存…' : note ? '这条写完了' : '撤销收起'}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </>
  );
}

export function WritingPlan({ project, refresh, disabled }: PlanProps & { disabled?: boolean }) {
  const [source, setSource] = useState<ProjectState>();
  const stats = project.manuscriptStats;
  const phase = stats.phase ?? 'planning';
  const work = activeWork(project.manifest);
  return (
    <>
      <div className="home-kicker">
        <span>
          {work.title}
          {phase !== 'planning' && ' · ' + phaseNames[phase]}
        </span>
        <button disabled={disabled} onClick={() => setSource(project)}>
          <PencilLine size={14} />
          停笔便签与计划
        </button>
      </div>
      {source && <PlanEditor source={source} onClose={() => setSource(undefined)} refresh={refresh} />}
    </>
  );
}

export function PlanEditor({
  source,
  onClose,
  refresh,
}: {
  source: ProjectState;
  onClose(): void;
  refresh(): Promise<void>;
}) {
  const stats = source.manuscriptStats;
  const work = activeWork(source.manifest);
  const [note, setNote] = useState(work.nextNote || '');
  const [target, setTarget] = useState(targetInWan(stats.targetCharacters));
  const [status, setStatus] = useState(stats.phase || (stats.draftedChapterCount ? 'serializing' : 'planning'));
  const [error, fail] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await window.workbench.updateWritingPlan({
        ...viewScope(source),
        workId: work.id,
        expectedPlan: stats.planVersion || '',
        manuscriptVersion: stats.version || '',
        nextNote: note,
        status,
        targetCharacters: targetFromWan(target),
      });
      await refresh();
      onClose();
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title={'停笔便签与计划 · ' + work.title} locked={saving} onClose={onClose}>
      <form className="book-form" onSubmit={save}>
        <label>
          下次从这里接着写
          <textarea
            autoFocus
            rows={4}
            maxLength={600}
            value={note}
            placeholder="记下一个动作、没说完的话，或还拿不准的地方。"
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <small>随本部作品保存。点“带着便签续写”时会放入可编辑的写作要求，其他任务不会自动带上。</small>
        <label>
          预计篇幅（万字）
          <input
            type="number"
            min="0.0001"
            step="0.0001"
            max="1000"
            placeholder="不设目标"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
        </label>
        {!!stats.draftedChapterCount && (
          <label>
            创作阶段
            <Select
              aria-label="创作阶段"
              value={status}
              onChange={(e) => setStatus(e.target.value as WritingPhase)}
            >
              {(['serializing', 'revision', 'completed'] as const).map((item) => (
                <option key={item} value={item}>
                  {phaseNames[item]}
                </option>
              ))}
            </Select>
          </label>
        )}
        {status === 'completed' && (
          <small>只标记当前稿完结。正文变化后会显示修订中，审阅和验收记录保持独立。</small>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button className="primary" disabled={saving} type="submit">
            {saving ? '保存中…' : '保存计划'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
