import { useFileNames } from '../lib/file-names';
import { useState } from 'react';
import { changeVersions, comparisonReady, pendingChange, sameChanges } from '../shared/change-review';
import { viewScope } from '../shared/work-scope';
import type { AgentTaskRecord, ProjectState } from '../shared/types';
import { errorMessage, relativeTime } from '../lib/format';

interface Props {
  project: ProjectState;
  focusRun?: string;
  onRefresh(): Promise<void>;
  onOpen(path: string): void;
  onCompare(run: AgentTaskRecord): void;
}

function Inspection({
  run,
  project,
  onOpen,
  onCompare,
  onRefresh,
  done,
}: Props & {
  run: AgentTaskRecord;
  done(): void;
}) {
  const { chapterLabel } = useFileNames();
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const observed = changeVersions(project, run);
  const [versions, inspect] = useState(observed);
  const stale = !sameChanges(observed, versions);
  const paths = Object.keys(versions);
  const unknown = run.changedFiles.length - paths.length;
  async function finish() {
    if (busy || stale) return;
    wait(true);
    fail('');
    try {
      await window.workbench.acknowledgeChange({ ...viewScope(project), runId: run.id, hashes: versions });
      done();
      await onRefresh();
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      wait(false);
    }
  }
  return (
    <article className="delivery-item interrupted-change">
      <header>
        <strong>有改动待核对</strong>
        <span>{relativeTime(run.endedAt || run.startedAt)}</span>
      </header>
      <p>{run.objective.split('\n')[0].slice(0, 160)}</p>
      <p>{run.error || '执行没有正常结束。请先查看现稿，避免重复写入。'}</p>
      <div className="delivery-actions">
        {paths.some((file) => comparisonReady(run, file)) && (
          <button onClick={() => onCompare(run)}>比较两稿</button>
        )}
        {paths.slice(0, 8).map((file) =>
          versions[file] === 'missing' ? (
            <small key={file}>{chapterLabel(file)} 已移走或不可读</small>
          ) : (
            <button key={file} onClick={() => onOpen(file)}>
              查看 {chapterLabel(file)}
            </button>
          )
        )}
      </div>
      {paths.length > 8 && (
        <details>
          <summary>另有 {paths.length - 8} 个文件</summary>
          <div className="delivery-actions">
            {paths.slice(8).map((file) => (
              <button key={file} disabled={versions[file] === 'missing'} onClick={() => onOpen(file)}>
                {chapterLabel(file)}
              </button>
            ))}
          </div>
        </details>
      )}
      {!!unknown && <p>另有 {unknown} 个变动不在本书可核对范围内，未读取内容。</p>}
      <p>结束本轮会保留原有记录和当前文件，不会再次写入或标为交付成功。</p>
      <div className="delivery-actions">
        {stale && (
          <>
            <span role="status">核对期间稿件已变化，请再看一次。</span>
            <button
              disabled={busy}
              onClick={() => {
                inspect(observed);
                fail('');
              }}
            >
              按最新版本核对
            </button>
          </>
        )}
        <button disabled={busy || stale} onClick={() => void finish()}>
          {busy ? '正在记录…' : '已核对，保留现稿并结束本轮'}
        </button>
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </article>
  );
}

export function InterruptedChanges(props: Props) {
  const [message, tell] = useState('');
  const [limit, more] = useState(3);
  const rows = props.project.agentTasks
    .filter(pendingChange)
    .sort(
      (a, b) =>
        Number(b.id === props.focusRun) - Number(a.id === props.focusRun) ||
        b.startedAt.localeCompare(a.startedAt)
    );
  if (!rows.length && !message) return null;
  return (
    <div className="delivery-list">
      {message && <p role="status">{message}</p>}
      {rows.slice(0, limit).map((run) => (
        <Inspection
          {...props}
          key={run.id}
          run={run}
          done={() => tell('本轮已结束。当前稿件已保留，可以继续写作。')}
        />
      ))}
      {rows.length > limit && (
        <button onClick={() => more(limit + 10)}>其余 {rows.length - limit} 项待核对</button>
      )}
    </div>
  );
}
