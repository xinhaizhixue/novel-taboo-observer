import { useFileNames } from '../lib/file-names';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Modal } from './Modal';
import { readingTrial, type ReadingChoice } from '../lib/reading-choice';

export function ReadingChoiceDialog({
  choice,
  ready,
  choose,
  close,
}: {
  choice: ReadingChoice;
  ready: boolean;
  choose: (action: 'omit' | 'quote' | 'chapter') => boolean;
  close: () => void;
}) {
  const { chapterLabel } = useFileNames();
  const source = choice.finding.sources[0];
  const { before, after, canOmit, changesVisibility } = useMemo(
    () => readingTrial(choice.draft, source),
    [choice, source]
  );
  const [omitting, setOmitting] = useState(false);
  const reading = useRef<HTMLParagraphElement>(null);
  const seam = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const body = reading.current;
    const target = seam.current;
    if (body && target) {
      const start = target.getBoundingClientRect().top - body.getBoundingClientRect().top;
      body.scrollTop = Math.max(0, body.scrollTop + start - body.clientHeight * 0.36);
    }
  }, [choice, omitting]);
  const [blocked, setBlocked] = useState(false);
  const available = ready && !blocked;
  const pick = (action: Parameters<typeof choose>[0]) => {
    if (available && !choose(action)) setBlocked(true);
  };
  return (
    <Modal title="试读与改稿" onClose={close}>
      <div className="reading-choice">
        <header>
          <b>{chapterLabel(source.filePath)}</b>
          <div role="group" aria-label="对照引句">
            <button aria-pressed={!omitting} onClick={() => setOmitting(false)}>
              原文
            </button>
            <button aria-pressed={omitting} onClick={() => setOmitting(true)} disabled={!canOmit}>
              试读删去后
            </button>
          </div>
        </header>
        <p
          tabIndex={0}
          aria-label={omitting ? '删去引句后' : '含引句的原文'}
          ref={reading}
          aria-live="polite"
          className="trial-reading"
        >
          {before}
          <span ref={seam}>{omitting ? null : <mark>{source.quote}</mark>}</span>
          {after}
        </p>
        <small>
          {changesVisibility
            ? '删去这处会改变批注范围，请回正文手动调整。'
            : !canOmit
            ? '删去这处将没有正文。可以保留或准备试改。'
            : omitting
            ? '只在此处试读。采用时只删除原引句，回到正文可撤销。'
            : '标记为建议涉及的第一处原文。试读不会修改稿件。'}
        </small>
        <details>
          <summary>回看建议</summary>
          <p>{choice.finding.advice}</p>
        </details>
        {available ? (
          <>
            <div className="trial-actions">
              <button onClick={close}>保留原文</button>
              {omitting && canOmit && (
                <button className="primary" onClick={() => pick('omit')}>
                  采用删句
                </button>
              )}
            </div>
            <footer>
              <span>交给助手改写，先看要求和范围</span>
              <button onClick={() => pick('quote')}>只改引句</button>
              <button onClick={() => pick('chapter')}>调整本章</button>
            </footer>
          </>
        ) : (
          <p role="alert">稿件或编辑状态有变化，未执行改动。请回正文确认后再试。</p>
        )}
      </div>
    </Modal>
  );
}
