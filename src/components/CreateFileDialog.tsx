import { useFileNames } from '../lib/file-names';
import { LoaderCircle, Plus } from 'lucide-react';
import type { ProjectFile } from '../shared/types';
import { Modal } from './Modal';

export interface FileCreation {
  category: ProjectFile['category'];
  name: string;
  error: string;
  submitting: boolean;
  epoch: number;
  continuation?: { from: string; note?: string; carry?: boolean };
}

export function CreateFileDialog({
  request,
  update,
  submit,
  close,
}: {
  request: FileCreation;
  update(value: FileCreation): void;
  submit(name: string): void;
  close(): void;
}) {
  const { chapterLabel } = useFileNames();
  const { category, submitting, continuation } = request;
  const kind =
    category === 'manuscript'
      ? '章节'
      : category === 'planning'
      ? '大纲与剧情'
      : category === 'research'
      ? '研究资料'
      : category === 'canon'
      ? '人物与世界'
      : '决定';
  return (
    <Modal title={'新建' + kind} locked={submitting} onClose={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!submitting) submit(String(new FormData(event.currentTarget).get('path') || ''));
        }}
      >
        <p className="modal-lead">
          {continuation
            ? '按「' + chapterLabel(continuation.from) + '」所在位置准备下一章。'
            : category === 'manuscript'
            ? '沿用当前分卷。'
            : ''}
          {category === 'manuscript' ? '要创建新卷，可以填写“卷名/章名”。' : ''}同名文件会保留。
        </p>
        <label>
          名称
          <input
            name="path"
            autoFocus
            disabled={submitting}
            value={request.name}
            onChange={(e) => update({ ...request, name: e.target.value, error: '' })}
            placeholder={category === 'manuscript' ? '例如 第一卷/第002章-新的转折.md' : '文件或目录/文件名'}
          />
        </label>
        {continuation?.note && (
          <div className="next-note">
            <label>
              <input
                type="checkbox"
                checked={!!continuation.carry}
                disabled={submitting}
                onChange={(e) =>
                  update({ ...request, continuation: { ...continuation, carry: e.target.checked } })
                }
              />
              把停笔便签带到新章的写作助手
            </label>
            <blockquote>{continuation.note}</blockquote>
            <p>只准备本章的写作要求，由你决定何时发送。</p>
          </div>
        )}
        {request.error && (
          <p className="form-error" role="alert">
            {request.error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" onClick={close} disabled={submitting}>
            取消
          </button>
          <button type="submit" className="primary" disabled={submitting}>
            {submitting ? <LoaderCircle className="spin" size={15} /> : <Plus size={15} />}
            {submitting ? '正在创建…' : continuation?.carry ? '创建并准备续写' : '创建并打开'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
