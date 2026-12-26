import { useState } from 'react';
import type { AuthorStyleRule, ViewScope } from '../shared/types';
import { errorMessage } from '../lib/format';
import { Modal } from './Modal';

interface Props {
  view: ViewScope;
  rules: AuthorStyleRule[];
  onSaved(message: string): void;
  onClose(): void;
}

export function ProfileExport({ view, rules, onClose, onSaved }: Props) {
  const adopted = () => new Set(rules.filter((rule) => rule.status === 'confirmed').map((rule) => rule.id));
  const [ids, setIds] = useState(adopted);
  const [include, attach] = useState(false);
  const select = (next: Set<string>) => {
    setIds(next);
    attach(false);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chosen = rules.filter((rule) => ids.has(rule.id));
  const evidence = chosen.reduce((count, row) => count + row.evidence.length, 0);
  async function save() {
    if (!chosen.length || busy) return;
    setBusy(true);
    setError('');
    try {
      const includeEvidence = !!evidence && include;
      const file = await window.workbench.exportAuthorProfile({
        ...view,
        selection: {
          selected: chosen.map(({ id, updatedAt }) => ({ id, updatedAt })),
          includeEvidence,
        },
      });
      if (file)
        onSaved(
          '已保存 ' +
            chosen.length +
            ' 条偏好' +
            (includeEvidence ? '及 ' + evidence + ' 条依据' : '，未附例句或理由') +
            '。文件位于 ' +
            file
        );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="另存写作偏好" locked={busy} onClose={onClose}>
      <div className="export-rules">
        <p>默认只选本书已采用的规则。分享前请检查规则里的人名和情节。</p>
        <div className="export-choices">
          <button disabled={busy} onClick={() => select(adopted())}>
            只选已采用
          </button>
          <button disabled={busy} onClick={() => select(new Set(rules.map((row) => row.id)))}>
            全选
          </button>
          <button disabled={busy} onClick={() => select(new Set())}>
            清空
          </button>
        </div>
        <div className="export-options">
          {rules.map((row) => (
            <label key={row.id}>
              <input
                type="checkbox"
                checked={ids.has(row.id)}
                disabled={busy}
                onChange={(event) => {
                  const next = new Set(ids);
                  if (event.target.checked) next.add(row.id);
                  else next.delete(row.id);
                  select(next);
                }}
              />
              <span>
                <b>
                  {row.status === 'confirmed' ? '已采用' : row.status === 'candidate' ? '待确认' : '未采用'}
                </b>
                {row.chapterKey && <b>仅单章</b>}
                {row.focus === 'person' && <b>仅{row.person || '指定人物'}</b>}
                {row.focus === 'taste' && <b>长期审美</b>}
                {row.text}
              </span>
            </label>
          ))}
        </div>
        {chosen.some((row) => row.chapterKey) && (
          <p>单章偏好导入后，需重新选择适用范围。附上依据时可能带有章名和原文。</p>
        )}
        {chosen.some((row) => row.focus === 'person') && (
          <p>不附人物名字段，导入后须重新指定人物。请自行检查要求和例句里写到的人名。</p>
        )}
        {chosen.some((row) => row.status === 'rejected') && <p>未采用的规则只作存档，其他书导入时会跳过。</p>}
        {!!evidence && (
          <label>
            <input
              type="checkbox"
              checked={include}
              disabled={busy}
              onChange={(e) => attach(e.target.checked)}
            />
            同时附上 {evidence} 条例句和理由，可能含有原稿
          </label>
        )}
        {include && !!evidence && (
          <details>
            <summary>查看随附内容</summary>
            <ul>
              {chosen.flatMap((row) => row.evidence.map((line, i) => <li key={row.id + '-' + i}>{line}</li>))}
            </ul>
          </details>
        )}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button disabled={busy} onClick={onClose}>
            取消
          </button>
          <button className="primary" disabled={busy || !chosen.length} onClick={() => void save()}>
            另存 {chosen.length} 条偏好
          </button>
        </div>
      </div>
    </Modal>
  );
}
