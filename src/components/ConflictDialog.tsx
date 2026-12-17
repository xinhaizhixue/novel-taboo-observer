import { useFileNames } from '../lib/file-names';
import { useMemo, useRef, useState } from 'react';
import { documentScope, type BufferState } from '../lib/document-session';
import { mergeThreeWay, renderThreeWayMerge, type MergeChoice } from '../lib/three-way-merge';
import { errorMessage } from '../lib/format';
import { editorText, originalNewlines } from '../shared/text-position';
import { invalidPaste, pastedText } from '../lib/paste';
import { Disclosure } from './Disclosure';
import { Modal } from './Modal';

type Props = {
  buffer: BufferState;
  onDraft(content: string | undefined, composing?: boolean): void;
  onResolve(content?: string): Promise<void | string>;
};

export function ConflictDialog(props: Props) {
  const { fileTitle } = useFileNames();
  const { buffer } = props;
  if (!buffer.conflict) return null;
  const { actualHash, diskContent } = buffer.conflict;
  const removed = actualHash === 'missing',
    unreadable = actualHash === 'unreadable';
  const title = unreadable ? '暂时读不到原文件' : removed ? '原文件已被移走' : '这份稿件在别处也改过';
  return (
    <Modal title={title + ' · ' + fileTitle(buffer.path)} onClose={() => {}} locked>
      <Comparison
        key={actualHash}
        {...props}
        disk={diskContent}
        hash={actualHash}
        removed={removed}
        unreadable={unreadable}
      />
    </Modal>
  );
}

/** Never reuse per-paragraph choices against another outside version.
 * The session, not the modal, owns text the author has actually typed. */
function Comparison({
  buffer,
  onDraft,
  onResolve,
  disk,
  hash,
  removed,
  unreadable,
}: Props & { disk: string; hash: string; removed: boolean; unreadable: boolean }) {
  const [choices, setChoices] = useState<Record<string, MergeChoice>>({});
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const [kept, keep] = useState<string[]>([]);
  const composing = useRef(false);
  const available = !removed && !unreadable;
  const analysis = useMemo(
    () =>
      available && !buffer.unverifiedBase
        ? mergeThreeWay(buffer.savedContent, buffer.content, disk)
        : undefined,
    [available, buffer.unverifiedBase, buffer.savedContent, buffer.content, disk]
  );
  const draft = buffer.mergeDraft;
  const stale = !!draft && draft.comparedHash !== hash;
  const manual = stale ? undefined : draft?.content;
  const unresolved = analysis?.conflicts.filter((item) => !choices[item.id]).length ?? 0;
  const result = manual ?? (analysis ? renderThreeWayMerge(analysis, choices) : buffer.content);
  const needChoice = manual === undefined && available && (!analysis || unresolved > 0);
  const locked = busy || !!buffer.mergeComposing;
  const [approveEmpty, allowEmpty] = useState(false);
  const empty = !result.trim() && !!(buffer.content.trim() || disk.trim());
  const attempt = async (action: () => Promise<void | string>) => {
    if (locked || composing.current) return;
    setBusy(true);
    fail('');
    try {
      const warning = await action();
      if (warning) fail(warning);
    } catch (cause) {
      fail(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const archive = () =>
    void attempt(async () => {
      if (!draft) return;
      await window.workbench.createRecovery({
        ...documentScope(buffer),
        path: buffer.path,
        content: draft.content,
        reason: 'merge-interrupted',
      });
      keep((list) => [draft.content, ...list.filter((text) => text !== draft.content)]);
      onDraft(undefined);
      allowEmpty(false);
    });
  const input = (text: string, active = false) => {
    allowEmpty(false);
    fail('');
    onDraft(text, active);
  };
  const versions = [
    { title: '我的编辑稿', text: buffer.content, action: '用编辑稿开始' },
    ...(analysis ? [{ title: '开始编辑时', text: buffer.savedContent, action: '用原底稿开始' }] : []),
    { title: '外部最新版', text: disk, action: '用外部稿开始' },
  ];
  const readOnly = unreadable || stale || needChoice || busy;
  const whole = (
    <div className="merge-columns">
      {versions.map(({ title, text, action }) => (
        <section key={title}>
          <b>{title}</b>
          <pre tabIndex={0}>{text || '（空稿）'}</pre>
          <button disabled={locked || !!draft} onClick={() => input(text)}>
            {action}
          </button>
        </section>
      ))}
    </div>
  );
  return (
    <div className="merge-workspace">
      <div className="merge-scroll">
        {draft && (stale || unreadable) && (
          <section className="merge-previous">
            <b>{unreadable ? '手动合并的文字仍在这里。' : '外部稿又有变化。手动合并的文字仍在这里。'}</b>
            <pre tabIndex={0}>{draft.content || '（空稿）'}</pre>
            {!unreadable && (
              <button disabled={locked} onClick={() => input(draft.content)}>
                核对后放回合并框
              </button>
            )}
          </section>
        )}
        {draft && !unreadable && (
          <p className="merge-draft">
            {stale ? '先保留这份手改，再按新版本选择。' : '正在手动合并。请通读后再保存。'}
            <button disabled={locked} onClick={archive}>
              备份手改并重新选择
            </button>
          </p>
        )}
        {kept.length > 0 && (
          <Disclosure defaultOpen className="merge-previous" label={'刚才备份的手改 · ' + kept.length}>
            {kept.map((text, i) => (
              <section key={i}>
                <pre tabIndex={0}>{text || '（空稿）'}</pre>
                <button disabled={locked || !!draft} onClick={() => input(text)}>
                  放回合并框
                </button>
              </section>
            ))}
          </Disclosure>
        )}
        {unreadable ? (
          <p className="merge-summary conflicted">
            无法核对外部稿。请先复制下方文字，或备份到本机后关闭本章。原文件会保持不变。
          </p>
        ) : removed ? (
          <p>可以把文字写回原位置，也可以备份到本机后关闭本章。</p>
        ) : !analysis ? (
          <>
            <p className="merge-summary conflicted">
              找不到可靠的编辑底稿。
              {stale
                ? '请核对两份全文和上方手改。'
                : draft
                ? '请核对两份全文和合并结果。'
                : '请对照两份全文，选一份开始手动整理。'}
            </p>
            {whole}
          </>
        ) : (
          <>
            <p className={'merge-summary ' + (analysis.automatic ? 'clean' : 'conflicted')}>
              {analysis.automatic
                ? '两份稿件的修改没有冲突。请通读下方结果，保存后才会写回。'
                : '相同位置有不同改法。逐段选择后再润色，也可以用下面的一份全文开始。'}
            </p>
            {analysis.conflicts.map((part, i) => (
              <section className="merge-conflict-card" key={part.id}>
                <header>
                  <b>第 {i + 1} 处</b>
                  <span>
                    {stale ? '先核对上方手改' : draft ? '使用手改结果' : choices[part.id] ? '已选' : '待决定'}
                  </span>
                </header>
                <div>
                  {(['ours', 'base', 'theirs'] as const).map((side, index) => (
                    <article key={side}>
                      <b>{versions[index].title}</b>
                      <pre tabIndex={0}>
                        {part[side] || (side === 'base' ? '（原本为空）' : '（删除此段）')}
                      </pre>
                      <button
                        type="button"
                        aria-pressed={choices[part.id] === side}
                        disabled={locked || !!draft}
                        className={choices[part.id] === side ? 'selected' : ''}
                        onClick={() => {
                          allowEmpty(false);
                          setChoices((row) => ({ ...row, [part.id]: side }));
                        }}
                      >
                        {['用我的', '用底稿', '用外部稿'][index]}
                      </button>
                    </article>
                  ))}
                </div>
              </section>
            ))}
            <Disclosure className="merge-whole-versions" label="对照三份全文，或选择一份开始手改">
              {whole}
            </Disclosure>
          </>
        )}
        <label>
          {unreadable
            ? '我的编辑稿'
            : removed
            ? '准备恢复的稿件'
            : needChoice
            ? '预览（请先完成选择）'
            : '合并结果'}
          <textarea
            className="merge-editor"
            value={editorText(unreadable ? buffer.content : result)}
            readOnly={readOnly}
            onPaste={(event) => {
              if (readOnly || pastedText(event.clipboardData) !== undefined) return;
              event.preventDefault();
              fail(invalidPaste);
            }}
            onCompositionStart={(event) => {
              if (readOnly) return;
              composing.current = true;
              input(originalNewlines(result, event.currentTarget.value), true);
            }}
            onCompositionEnd={(event) => {
              if (!composing.current) return;
              composing.current = false;
              input(originalNewlines(result, event.currentTarget.value));
            }}
            onChange={(event) => {
              if (!readOnly) input(originalNewlines(result, event.currentTarget.value), composing.current);
            }}
          />
        </label>
      </div>
      <div className="merge-footer">
        {empty && !unreadable && !needChoice && !stale && (
          <label className="merge-empty">
            <input type="checkbox" checked={approveEmpty} onChange={(e) => allowEmpty(e.target.checked)} />
            已核对，确实要保存为空稿
          </label>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button disabled={locked} onClick={() => void attempt(() => onResolve())}>
            {available ? '备份编辑稿，使用外部稿' : '备份并关闭本章'}
          </button>
          {!unreadable && (
            <button
              className="primary"
              disabled={locked || needChoice || stale || (empty && !approveEmpty)}
              onClick={() => void attempt(() => onResolve(result))}
            >
              {stale
                ? '先核对上方手改'
                : needChoice && unresolved
                ? '还有 ' + unresolved + ' 处未决定'
                : removed
                ? '恢复原文件'
                : '保存合并结果'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
