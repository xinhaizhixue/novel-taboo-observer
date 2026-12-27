import { useId, useRef, useState } from 'react';
import { errorMessage } from '../lib/format';
import { Select } from './Select';
import { Modal } from './Modal';
import type { AgentAdapterInfo, Settings } from '../shared/types';

interface SettingsProps {
  settings: Settings;
  agents: AgentAdapterInfo[];
  onChange(patch: Partial<Settings>): Promise<void>;
}
interface ConnectionProps {
  agents: AgentAdapterInfo[];
  onDetect(): Promise<AgentAdapterInfo[]>;
}
const efforts = { low: '较低', medium: '标准', high: '较高', xhigh: '最高' } as const;
export function Connections({ agents, onDetect }: ConnectionProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [updated, setUpdated] = useState(false);
  const detecting = useRef(false);
  const detect = async () => {
    if (detecting.current) return;
    detecting.current = true;
    setBusy(true);
    setUpdated(false);
    setError('');
    try {
      await onDetect();
      setUpdated(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      detecting.current = false;
      setBusy(false);
    }
  };
  return (
    <section role="group" aria-label="助手连接" className="connection-settings">
      <div className="connections-title">
        <h3>助手连接</h3>
        <button type="button" disabled={busy} onClick={() => void detect()}>
          {busy ? '正在检查…' : '重新检测'}
        </button>
      </div>
      {!agents.length && <p>还没有检测到助手。可以继续在本机写作。</p>}
      {agents.map((agent) => (
        <div key={agent.id} className="preference">
          <div>
            <b>{agent.name}</b>
            <p>
              {agent.authenticated && agent.available
                ? '已登录，模型能否使用以实际任务为准。'
                : agent.reason || agent.diagnostic || agent.version || '请在本机安装并登录，再重新检测。'}
            </p>
          </div>
          <span>{agent.available ? '可选' : '不可用'}</span>
        </div>
      ))}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {updated && <p role="status">已检测，{agents.filter((a) => a.available).length} 个助手可选。</p>}
    </section>
  );
}

export function AgentModelSettings({
  settings,
  agents,
  onChange,
  onSaving,
  onSaved,
}: SettingsProps & {
  onSaving?(active: boolean): void;
  onSaved?(): void;
}) {
  // An unrelated settings write (e.g. changing the review adapter) returns a
  // fresh object for every preference. It must not clobber unsent model names.
  const [edited, edit] = useState<Settings['agents']>();
  const draft = edited ?? settings.agents;
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);
  const list = useId();
  const models = agents.find((a) => a.id === 'codex')?.models ?? [];
  const apply = async () => {
    if (pending.current) return;
    pending.current = true;
    setNotice('');
    setError('');
    setSaving(true);
    onSaving?.(true);
    try {
      await onChange({ agents: draft });
      edit(undefined);
      setNotice('已保存。后续任务使用新设置。');
      onSaved?.();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      pending.current = false;
      setSaving(false);
      onSaving?.(false);
    }
  };
  const change = (patch: Partial<Settings['agents']>) => {
    setNotice('');
    setError('');
    edit({ ...draft, ...patch });
  };
  return (
    <section role="group" aria-label="模型偏好" className="agent-model-settings">
      <h3>Codex 写作与审阅模型</h3>
      <p>
        适用于这台设备上的所有作品。留空使用默认模型。
        {models.length ? '候选来自本机，账号可用范围可能不同。' : '也可以填写当前账号可用的模型名称。'}
      </p>
      <datalist id={list}>
        {models.map((model) => (
          <option key={model} value={model} />
        ))}
      </datalist>
      {(['writer', 'review'] as const).map((role) => {
        const title = role === 'writer' ? '写作' : '审阅';
        const name = role === 'writer' ? 'codexWriterModel' : 'codexReviewModel';
        const effort = role === 'writer' ? 'writerReasoning' : 'reviewReasoning';
        return (
          <div className="model-row" key={role}>
            <label>
              {title}模型
              <input
                aria-label={title + '模型'}
                list={list}
                value={draft[name]}
                placeholder="默认模型"
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                disabled={saving}
                onChange={(event) => change({ [name]: event.target.value })}
              />
            </label>
            <div>
              <span>{title}推理强度</span>
              <Select
                aria-label={title + '推理强度'}
                value={draft[effort]}
                disabled={saving}
                onChange={(e) => change({ [effort]: e.target.value })}
              >
                {Object.entries(efforts).map(([level, label]) => (
                  <option key={level} value={level}>
                    {label}
                  </option>
                ))}
              </Select>
            </div>
          </div>
        );
      })}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <div className="model-actions">
        <button type="button" className="primary" disabled={saving} onClick={() => void apply()}>
          {saving ? '正在保存…' : onSaved ? '保存并返回' : '保存模型选择'}
        </button>
        {draft.codexWriterModel && draft.codexReviewModel !== draft.codexWriterModel && (
          <button
            type="button"
            disabled={saving}
            onClick={() => change({ codexReviewModel: draft.codexWriterModel })}
          >
            审阅也用写作模型
          </button>
        )}
      </div>
    </section>
  );
}

export type ConnectionTarget = 'models' | 'connection';
export function ModelDialog({
  target,
  onClose,
  onSaved,
  ...props
}: SettingsProps &
  ConnectionProps & {
    target: ConnectionTarget;
    onClose(): void;
    onSaved(): void;
  }) {
  const [saving, setSaving] = useState(false);
  return (
    <Modal title="模型与连接" locked={saving} onClose={onClose}>
      <div className="models-dialog">
        {target === 'connection' && <Connections {...props} />}
        <AgentModelSettings {...props} onSaving={setSaving} onSaved={onSaved} />
        {target === 'models' && <Connections {...props} />}
      </div>
    </Modal>
  );
}
