import { useEffect, useState } from 'react';
import type { BufferState } from '../../lib/document-session';
import { newReader, readerStore, type ReaderSession, type ReadingBook } from '../../shared/blind-book';
import { manuscriptBody } from '../../shared/manuscript';
import type { BackupRef } from '../../shared/types';
import { OpenSpread } from './ReadingRoom';

/** One author's comparison. Never count this session as independent reader evidence. */
export function HistoryReading({
  buffer,
  backup,
  content,
  onExit,
}: {
  buffer: BufferState;
  backup: BackupRef;
  content: string;
  onExit(): void;
}) {
  const [current, setCurrent] = useState<{
    book: ReadingBook;
    session: ReaderSession;
    store: ReturnType<typeof readerStore>;
  }>();
  const [error, setError] = useState('');
  useEffect(() => {
    try {
      const id = [
        'history',
        buffer.projectId,
        buffer.localCopyId,
        buffer.workId,
        backup.id,
        backup.contentHash,
        buffer.diskHash,
      ].join('.');
      const book: ReadingBook = {
        id,
        expected: 1,
        title: '改稿自读',
        spreads: [
          {
            id,
            title: '两稿自读',
            intent: '读完两稿后想一想，改动解决了什么？原本喜欢的地方还在吗？',
            notes: '这里只展示正文，省略章题和隐藏批注。判断不影响任何版本。',
            papers: [
              { label: '备份稿', version: backup.contentHash, text: manuscriptBody(content) },
              { label: '当前稿', version: buffer.diskHash, text: manuscriptBody(buffer.content) },
            ],
          },
        ],
      };
      const store = readerStore(window.sessionStorage, book, '本人');
      const session = store.session ?? newReader(book, '本人', 'author');
      if (!store.session) store.save(session);
      setCurrent({ store, book, session });
    } catch {
      setError('这次无法在窗口内保存首次选择，未开始盲读。可以返回列表直接比较。');
    }
  }, [buffer, backup, content]);
  return (
    <div className="br-room history-reading">
      <header>
        <span>作者自读 · 选句和判断只存本窗口，可手动导出。不会改稿。</span>
        <button type="button" onClick={onExit}>
          返回列表
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {current && (
        <OpenSpread
          known
          spread={current.book.spreads[0]}
          session={current.session}
          position={0}
          navigate={() => {}}
          save={(session) => {
            current.store.save(session);
            setCurrent({ ...current, session });
          }}
        />
      )}
    </div>
  );
}
