import { importPlan, ImportChoices } from './ImportChoices';
import { Disclosure } from './Disclosure';
import { RecentWorks } from './RecentWorks';
import { useEffect, useState } from 'react';
import { ArrowRight, BookOpen, FileText, FolderOpen, LoaderCircle, Plus, Upload } from 'lucide-react';
import { Modal } from './Modal';
import type { ImportPreview, ProjectCreateInput, LegacyEncoding } from '../shared/types';
import { errorMessage } from '../lib/format';
import { targetFromWan } from '../lib/numbers';

export type CreateBook = (input: ProjectCreateInput, talkFirst?:boolean) => Promise<void>;
export type StartMode = 'create' | 'import';

export function StartBook({
  mode,
  initial,
  onClose,
  onCreate,
}: {
  mode: StartMode;
  initial?: ImportPreview;
  onClose(): void;
  onCreate: CreateBook;
}) {
  const [typedTitle, setTitle] = useState<string>();
  const [idea, setIdea] = useState('');
  const [suggestion, setSuggestion] = useState('');
  const [root, setRoot] = useState('');
  const [target, setTarget] = useState('');
  const [series, setSeries] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | undefined>(initial);
  const title = typedTitle ?? preview?.title ?? '';
  const [provisional] = useState(() => {
    const now = new Date();
    return '未定名 ' + [now.getFullYear(), now.getMonth()+1, now.getDate()].join('-') + ' ' +
      [now.getHours(), now.getMinutes()].map(n=>String(n).padStart(2,'0')).join('');
  });
  const proposed = title.trim() || (mode==='create' && idea.trim() && window.ideas ? provisional : '');
  const [source, setSource] = useState('');
  const [chosen, setChosen] = useState<string[]>(() => initial?.files.map((item) => item.name) ?? []);
  const [split, setSplit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const incoming = mode === 'import';
  useEffect(() => {
    let stopped = false;
    void window.workbench
      .suggestLocation(proposed)
      .then((path) => {
        if (!stopped) setSuggestion(path);
      })
      .catch(() => {});
    return () => {
      stopped = true;
    };
  }, [proposed]);
  const [choices, changeEncoding] = useState<Record<string, LegacyEncoding>>({});
  const [confirmed, confirm] = useState(false);
  const plan = importPlan(preview, chosen, choices);
  const updateSelection = (names: string[]) => {
    setChosen(names);
    confirm(false);
    setSplit(false);
    setError('');
  };
  const convert = (options: Record<string, LegacyEncoding>) => {
    changeEncoding((old) => ({ ...old, ...options }));
    confirm(false);
    setSplit(false);
    setError('');
  };
  const inspect = async (kind: 'folder' | 'files' | { location: string }) => {
    setBusy(true);
    setError('');
    try {
      const result = await window.workbench.inspectImport(kind);
      if (!result) return;
      setPreview(result);
      if (typeof kind === 'string') setSource('');
      setTitle((value) => (value?.trim() ? value : undefined));
      changeEncoding({});
      updateSelection(result.files.map((f) => f.name));
    } catch (e) {
      setError(errorMessage(e));
      setPreview(undefined);
    } finally {
      setBusy(false);
    }
  };
  const chooseRoot = async () => {
    setBusy(true);
    setError('');
    try {
      const selection = await window.workbench.chooseProject();
      if (selection) setRoot(selection);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const create = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const talk = !incoming && !!window.ideas && (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='discuss';
    const name = String(new FormData(event.currentTarget).get('title') || '').trim() || (talk && idea.trim() ? provisional : '');
    if (!name) {
      setError('先给作品起个暂定名。');
      return;
    }
    if (incoming && (!preview || !chosen.length)) {
      setError('请选择要导入的稿件。');
      return;
    }
    if (incoming && plan.needsCheck && !confirmed) {
      setError('请先核对所选旧稿的预览文字。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const input: ProjectCreateInput = {
        root: root.trim() || (await window.workbench.suggestLocation(name)),
        title: name,
        kind: series ? 'series' : 'novel',
        idea: idea.trim(),
        targetCharacters: targetFromWan(target),
        import:
          incoming && preview
            ? {
                id: preview.id,
                names: chosen,
                split,
                ...(plan.needsCheck ? { conversions: plan.conversions } : {}),
              }
            : undefined,
      };
      if(talk) await onCreate(input,true);
      else await onCreate(input);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={incoming ? '导入已有稿件' : '从一句灵感开始'} locked={busy} onClose={onClose}>
      <form className="book-form" aria-busy={busy} onSubmit={create}>
        <fieldset disabled={busy}>
          {incoming && (
            <>
              <p className="modal-lead">
                {initial?.id && initial.id === preview?.id
                  ? '这里是原稿目录。已为你列出可导入的章节，确认后会复制到新作品，原目录不会改动。'
                  : '把选中的文字复制到新作品。保留原件，按原来的卷和章排序。支持 TXT 和 Markdown，旧稿可预览后转成新副本。'}
              </p>
              <div className="book-options">
                <button disabled={busy} type="button" onClick={() => void inspect('files')}>
                  <FileText size={16} />
                  选择文件
                </button>
                <button disabled={busy} type="button" onClick={() => void inspect('folder')}>
                  <FolderOpen size={16} />
                  选择目录
                </button>
              </div>
              <details className="import-by-location">
                <summary>粘贴文件或文件夹位置</summary>
                <div className="local-path">
                  <input
                    aria-label="原稿位置"
                    disabled={busy}
                    placeholder="TXT、Markdown 或章节目录"
                    value={source}
                    onChange={(e) => {
                      setSource(e.target.value);
                      setPreview(undefined);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        if (!busy && source.trim()) void inspect({ location: source });
                      }
                    }}
                  />
                  <button
                    type="button"
                    disabled={busy || !source.trim()}
                    onClick={() => void inspect({ location: source })}
                  >
                    预览原稿
                  </button>
                </div>
              </details>
              {preview && (
                <>
                  <ImportChoices
                    key={preview.id}
                    plan={plan}
                    choose={updateSelection}
                    convert={convert}
                    split={split}
                    setSplit={setSplit}
                    checked={confirmed}
                    confirm={confirm}
                  />
                  {!!preview.warnings.length && (
                    <section className="import-warning" aria-label="未导入的文件">
                      <strong>已跳过 {preview.warnings.length} 份文件</strong>
                      {preview.warnings.slice(0, 3).map((warning, i) => (
                        <p key={i}>{warning}</p>
                      ))}
                      {preview.warnings.length > 3 && (
                        <Disclosure label={'其余 ' + (preview.warnings.length - 3) + ' 份的原因'}>
                          {preview.warnings.slice(3).map((warning, i) => (
                            <p key={i}>{warning}</p>
                          ))}
                        </Disclosure>
                      )}
                    </section>
                  )}
                </>
              )}
            </>
          )}
          <label>
            作品名
            <input
              autoFocus={!incoming}
              name="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={!incoming && window.ideas ? '先聊想法可以不填' : '暂定名也可以'}
            />
          </label>
          {!incoming && (
            <label>
              最初的念头（选填）
              <textarea
                rows={3}
                name="idea"
                value={idea}
                onChange={(e) => setIdea(e.target.value)}
                placeholder="一个画面、一句对白，或是你想问人物的问题。"
              />
            </label>
          )}
          <details className="book-more">
            <summary>
              篇幅与系列 · {series ? '系列作品' : '独立作品'} ·{' '}
              {target ? '计划 ' + target + ' 万字' : '暂不设字数'}
            </summary>
            <label>
              预计篇幅（万字）
              <input
                type="number"
                min="0.0001"
                max="1000"
                step="0.0001"
                placeholder="不设目标"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              />
            </label>
            <label className="inline-choice">
              <input type="checkbox" checked={series} onChange={(e) => setSeries(e.target.checked)} />
              这是系列的第一部
            </label>
          </details>
          <label>
            新作品位置
            <div className="path-input light">
              <input
                placeholder={suggestion || '选择空白目录或填写新位置'}
                value={root}
                onChange={(e) => setRoot(e.target.value)}
                aria-label="新作品位置"
              />
              <button type="button" disabled={busy} onClick={() => void chooseRoot()}>
                选择
              </button>
            </div>
          </label>
          <small>默认保存在本机的“文稿 / 叙舟”目录。已有文件不会被覆盖。</small>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </fieldset>
        <div className="modal-actions">
          <button type="button" disabled={busy} onClick={onClose}>
            取消
          </button>
          {!incoming && !!window.ideas && !!idea.trim() && <button type="submit" value="discuss" disabled={busy}
            title="新建这本书并把念头带到讨论页。由你确认后再发送。">先聊这个想法</button>}
          <button
            type="submit"
            disabled={busy || (incoming && (!preview || !chosen.length || (plan.needsCheck && !confirmed)))}
            className="primary"
          >
            {busy && <LoaderCircle size={15} className="spin" />}
            {incoming ? '导入并继续' : '开始创作'}
            <ArrowRight size={15} />
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function Welcome({
  onOpen,
  onCreate,
  notice,
}: {
  onOpen(root?: string): void;
  onCreate: CreateBook;
  notice: { kind: string; text: string } | null;
}) {
  const [mode, setMode] = useState<StartMode>();
  return (
    <main className="welcome-desk">
      <div className="welcome-title">
        <img src="./icon.svg" alt="" />
        叙舟
      </div>
      <section>
        <span>长篇小说写作工作台</span>
        <h1>今天，从哪一页开始？</h1>
        <p>写下第一个场景，或回到上次停笔的地方。</p>
        <div className="welcome-options">
          <button className="primary" onClick={() => setMode('create')}>
            <Plus size={18} />
            从一句灵感开始
          </button>
          <button onClick={() => onOpen()}>
            <BookOpen size={18} />
            打开已有作品
          </button>
          <button onClick={() => setMode('import')}>
            <Upload size={17} />
            导入稿件
          </button>
        </div>
        <RecentWorks onOpen={onOpen} />
        {notice && (
          <p className="form-error" role="alert">
            {notice.text}
          </p>
        )}
      </section>
      <footer>稿件保存在本机。需要 AI 写作或审阅时，再连接你的助手。</footer>
      {mode && <StartBook mode={mode} onClose={() => setMode(undefined)} onCreate={onCreate} />}
    </main>
  );
}
