import { useEffect, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { errorMessage, relativeTime } from '../lib/format';
import type { RecentWork } from '../shared/types';

export function RecentWorks({ active, onOpen }: { active?: string; onOpen(root: string): void }) {
  const [list, show] = useState<RecentWork[]>([]);
  const [folder, setFolder] = useState('');
  const [error, fail] = useState('');
  useEffect(() => {
    let current = true;
    window.workbench
      .listRecent()
      .then((value) => {
        if (current) show(value);
      })
      .catch(() => {
        if (current) fail('暂时无法读取最近作品，可按位置打开。');
      });
    return () => {
      current = false;
    };
  }, [active]);
  const rows = list.filter((row) => row.root !== active);
  if (String(window.workbench.platform) === 'browser') return null;
  const row = (item: RecentWork) => (
    <li key={item.root}>
      <button onClick={() => onOpen(item.root)} title={item.root}>
        <b>{item.title}</b>
        <small>
          {item.updatedAt ? relativeTime(item.updatedAt) : '上次打开'} · {item.root.split('/').at(-1)}
        </small>
        <ChevronRight size={14} />
      </button>
      <button
        title={'从最近列表移除 ' + item.title + '，保留作品文件'}
        aria-label={'从列表移除 ' + item.title}
        onClick={async () => {
          try {
            show(await window.workbench.forgetRecent(item.root));
          } catch (e) {
            fail(errorMessage(e));
          }
        }}
      >
        <X size={14} />
      </button>
    </li>
  );
  return (
    <div className="recent-works">
      {rows.length > 0 && (
        <>
          <b>最近打开</b>
          <ul>{rows.slice(0, 3).map(row)}</ul>
        </>
      )}
      {rows.length > 3 && (
        <details>
          <summary>其他作品 · {rows.length - 3}</summary>
          <ul>{rows.slice(3).map(row)}</ul>
        </details>
      )}
      <details>
        <summary>按位置打开已有作品</summary>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (folder.trim()) onOpen(folder.trim());
          }}
          className="local-path"
        >
          <input
            aria-label="已有作品位置"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            placeholder="粘贴叙舟作品目录的位置"
          />
          <button type="submit" disabled={!folder.trim()}>
            打开
          </button>
        </form>
      </details>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
