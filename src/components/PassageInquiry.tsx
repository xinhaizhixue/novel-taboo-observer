import { useState } from 'react';
import { sameDraft, type BufferState } from '../lib/document-session';
import type { Inquiry } from '../lib/passage-inquiry';
import { QUESTION_LIMIT } from '../shared/reading-question';
import { Modal } from './Modal';
import { Disclosure } from './Disclosure';
import { PassageScope } from './PassageScope';

interface Props {
  inquiry: Inquiry;
  buffer: BufferState | null;
  adapter?: string;
  busy: boolean;
  error?: string;
  onSend(text: string, selectedOnly?: true): Promise<void>;
  onClose(): void;
}

export function PassageInquiry({ inquiry, buffer, adapter, busy, error, onSend, onClose }: Props) {
  const [sending, setSending] = useState(false);
  const [text, setText] = useState(inquiry.previous ?? '');
  const {
    passage,
    window: { text: visible, before, after },
  } = inquiry;
  const [attach, setAttach] = useState(!inquiry.selectedOnly);
  const adjacent = !!(before || after);
  const wholeChapter =
    visible.length + (attach ? before.length + after.length : 0) === inquiry.draft.content.length;
  const message =
    !sameDraft(buffer, inquiry.draft) || buffer?.conflict
      ? '当前稿有变化，请重新选段。'
      : buffer?.composing
      ? '请先完成选字。'
      : !adapter
      ? '请在评论面板选择可用的审阅助手。'
      : busy && !sending
      ? '正在审阅，结束后可以提问。'
      : text.length > QUESTION_LIMIT
      ? '问题请写在 500 字符以内。'
      : '';
  return (
    <Modal title="问选段" onClose={onClose}>
      <form
        className="passage-inquiry"
        onSubmit={(e) => {
          e.preventDefault();
          if (sending || message || !text.trim()) return;
          setSending(true);
          void onSend(text.trim(), attach ? undefined : true).finally(() => setSending(false));
        }}
      >
        <PassageScope
          passage={visible === passage.quote ? passage : { ...passage, quote: visible }}
          purpose="read"
        />
        <label>
          想让读者留意什么？
          <textarea
            autoFocus
            readOnly={sending}
            rows={3}
            aria-label="选段问题"
            value={text}
            placeholder="比如，哪句话让你开始不信他了？"
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {adjacent && (
          <label className="inquiry-attach">
            <input
              type="checkbox"
              disabled={sending}
              checked={attach}
              onChange={(e) => setAttach(e.target.checked)}
            />
            附上前后文，帮助判断衔接
          </label>
        )}
        <p aria-live="polite">
          {wholeChapter ? '本次材料覆盖全章。' : attach ? '只发选段和下列前后文。' : '只发选段，不附前后文。'}
          仅回答这次的问题，不带上次对话，不会改稿，不算整章精读。
        </p>
        {adjacent && attach && (
          <Disclosure
            className="inquiry-context"
            label={'附带前文 ' + before.length + '、后文 ' + after.length + ' 字符'}
          >
            {before && <blockquote>前文　{before}</blockquote>}
            {after && <blockquote>后文　{after}</blockquote>}
          </Disclosure>
        )}
        <div className="inquiry-cost">
          <span>{adapter && adapter + ' · '}最多一次调用，同一问题和材料可沿用回答</span>
          <span>
            {text.length}/{QUESTION_LIMIT}
          </span>
        </div>
        {(message || error) && (
          <p role="alert" className="form-error">
            {message || error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            {sending ? '回评论看进度' : '取消'}
          </button>
          <button type="submit" className="primary" disabled={sending || !text.trim() || !!message}>
            {sending ? '正在发起…' : '只问这段'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
