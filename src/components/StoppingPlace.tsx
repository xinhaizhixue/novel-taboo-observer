import { useFileNames } from '../lib/file-names';
import { useEffect, useState } from 'react';
import type { ProjectState } from '../shared/types';
import { viewScope } from '../shared/work-scope';
import { manuscriptBody } from '../shared/manuscript';
import { sameDocumentScope, type BufferState } from '../lib/document-session';

function lastLines(content: string) {
  const paragraphs = manuscriptBody(content)
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  const ending = paragraphs.slice(-3).join('\n');
  const tail = ending.slice(-170).replace(/^[\udc00-\udfff]/, '');
  return (tail.length < ending.length ? '…' : '') + tail;
}

export function StoppingPlace({
  project,
  chapter,
  preview,
  alternate,
  draft,
  onOpen,
}: {
  project: ProjectState;
  chapter: string;
  preview?: string;
  alternate?: string;
  draft?: BufferState | null;
  onOpen(path: string): void;
}) {
  const { chapterLabel } = useFileNames();
  const scope = viewScope(project);
  const { projectRoot, projectId, localCopyId, workId } = scope;
  const { lastViewed } = project.continueCard;
  const row = project.files.find(
    (file) => file.path === preview && file.category === 'manuscript' && !file.unreadable
  );
  const previous =
    lastViewed &&
    lastViewed !== chapter &&
    lastViewed !== alternate &&
    project.files.some(
      (file) => file.path === lastViewed && file.category === 'manuscript' && !file.unreadable
    );
  const current =
    draft &&
    draft.path === preview &&
    sameDocumentScope(draft, scope) &&
    (draft.state !== 'saved' || draft.diskHash === row?.hash)
      ? draft
      : undefined;
  const hash = row?.hash;
  const [open, setOpen] = useState(false);
  const [sample, show] = useState<{ text?: string; error?: string }>();
  const inEditor = !!current;
  useEffect(() => {
    if (!open || inEditor || !hash || !preview) return;
    let live = true;
    show(undefined);
    void window.workbench.readFile(preview, { projectRoot, projectId, localCopyId, workId }).then(
      (file) => {
        if (live)
          show(
            file.hash === hash && file.path === preview
              ? { text: lastLines(file.content) }
              : { error: '稿件已变动，请回到正文查看。' }
          );
      },
      () => {
        if (live) show({ error: '暂时找不到这份稿件，请核对文件位置。' });
      }
    );
    return () => {
      live = false;
    };
  }, [open, inEditor, hash, preview, projectRoot, projectId, localCopyId, workId]);
  const text = open && current ? lastLines(current.content) : sample?.text;
  return (
    <div className="stopping-place">
      <div>
        {(hash || inEditor) && (
          <button className="text-action" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open
              ? '收起章尾'
              : preview && preview !== chapter
              ? '回看「' + chapterLabel(preview) + '」结尾'
              : '看一眼章尾'}
          </button>
        )}
        {previous && (
          <button className="text-action" title={chapterLabel(lastViewed)} onClick={() => onOpen(lastViewed)}>
            上次查阅 · {chapterLabel(lastViewed)}
          </button>
        )}
      </div>
      {open && (inEditor || hash) && (
        <div className="ending-preview" role="status">
          {preview && preview !== chapter && <small>{chapterLabel(preview)} · 章尾</small>}
          {current && current.state !== 'saved' && (
            <small>{current.conflict ? '本机草稿，与磁盘版本有冲突' : '编辑中的草稿'}</small>
          )}
          <p>{text === undefined ? sample?.error || '正在读取章尾…' : text || '这一章还没有正文。'}</p>
        </div>
      )}
    </div>
  );
}
