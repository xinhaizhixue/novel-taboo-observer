import { useFileNames } from '../lib/file-names';
import { sameLine } from '../shared/kept-lines';
import type { Passage } from '../shared/types';
import { passageExtent } from '../lib/passage-extent';
import { previewEnds } from '../shared/prose-break';
import { useId, useMemo, useState } from 'react';

/** The approved selection stays fixed even when the editor cursor moves. */
export function PassageScope({ passage, purpose = 'write' }: { passage: Passage; purpose?: 'write' | 'read' }) {
  const { chapterLabel } = useFileNames();
  const { quote, filePath } = passage;
  const id = useId();
  const [showing, setShowing] = useState<Passage>();
  const expanded = !!showing && sameLine(passage, showing);
  const extent = useMemo(() => passageExtent(quote), [quote]);
  const preview = useMemo(() => (quote.length > 90 ? previewEnds(quote) : null), [quote]);
  return (
    <div className="passage-scope">
      <b>
        {purpose === 'read' ? '提问选段' : '只改选中部分'} ·{' '}
        {typeof filePath === 'string' && filePath ? chapterLabel(filePath) : '未记录章节'} · {extent}
      </b>
      {preview && !expanded ? (
        <blockquote aria-label="选段首尾" id={id} className="draft-passage passage-ends">
          <span>
            <small>起</small>
            {preview.first}…
          </span>
          <span>
            <small>止</small>…{preview.last}
          </span>
        </blockquote>
      ) : (
        <blockquote id={id} className="draft-passage" tabIndex={0}>
          {quote}
        </blockquote>
      )}
      {preview && (
        <button
          type="button"
          className="text-action"
          aria-controls={id}
          aria-expanded={expanded}
          onClick={() => setShowing(expanded ? undefined : passage)}
        >
          {expanded ? '收起选段' : '查看完整选段'}
        </button>
      )}
    </div>
  );
}
