import { useState } from 'react';
import { useFileNames } from '../lib/file-names';
import { relativeTime } from '../lib/format';
import type { ObserverComment } from '../shared/types';
import { Disclosure } from './Disclosure';

/** A former filename may already belong to a different chapter. These excerpts
 * have no live target and cannot be selected for a revision or a recheck. */
export function ArchivedOpinions({ rows, query }: { rows: ObserverComment[]; query: string }) {
  const { chapterLabel } = useFileNames();
  const [limit, setLimit] = useState(5);
  const text = query.trim().toLowerCase();
  const matches = text
    ? rows.filter((row) =>
        [
          chapterLabel(row.anchor.filePath),
          row.anchor.quote,
          row.summary,
          row.suggestedAction,
          ...row.messages.filter((entry) => entry.source === 'author').map((entry) => entry.body),
        ].some((value) => value?.toLowerCase().includes(text))
      )
    : rows;
  if (!matches.length) return null;
  return (
    <Disclosure className="review-report review-archive" label={'原稿已移走 · ' + matches.length + ' 条意见'}>
      <p className="review-hint">以下意见只随原稿恢复。同名新章不会继承这些意见。</p>
      {matches.slice(0, limit).map((row) => {
        const reply = row.messages
          .filter((message) => message.source === 'author' && message.intent !== 'workflow')
          .at(-1);
        return (
          <article key={row.id}>
            <small>
              {chapterLabel(row.anchor.filePath)} · {relativeTime(row.createdAt)}
            </small>
            <p>
              <b>{row.summary}</b>
            </p>
            <blockquote>{row.anchor.quote}</blockquote>
            {row.suggestedAction && <p>{row.suggestedAction}</p>}
            {reply && <p>当时的回应 · {reply.body}</p>}
          </article>
        );
      })}
      {matches.length > limit && (
        <button onClick={() => setLimit((count) => count + 10)}>
          再看 {Math.min(10, matches.length - limit)} 条
        </button>
      )}
    </Disclosure>
  );
}
