import { LearnFromEdits } from './LearnFromEdits';
import { useFileNames } from '../lib/file-names';
import { ProfileExport } from './ProfileExport';
import { viewScope } from '../shared/work-scope';
import { explainedChoices } from '../shared/author-decisions';
import { useEffect, useState, useMemo, useRef } from 'react';
import { StyleRules, StyleEvidence, ruleCategories } from './StyleRules';
import { currentWorkTitle } from '../shared/creative-actions';
import type { AuthorProfile, AuthorStyleRule, ProjectState } from '../shared/types';
import { Modal } from './Modal';
import { Select } from './Select';
import { fixedPreferenceEvidence, preferenceChapters, readablePreference } from '../shared/preference-scope';
import { errorMessage } from '../lib/format';

const order = { candidate: 0, confirmed: 1, rejected: 2 };

export function StylePanel({
  project,
  onAgent,
  onCoach,
}: {
  project: ProjectState;
  onAgent(): void;
  onCoach(): void;
}) {
  const { chapterLabel } = useFileNames();
  const api = window.workbench;
  const choices = useMemo(() => explainedChoices(project.comments).length, [project.comments]);
  const [profile, setProfile] = useState<AuthorProfile>();
  const chapters = useMemo(() => preferenceChapters(project), [project.files, project.chapterKeys]);
  const [chapter, setChapter] = useState('');
  const [focus, setFocus] = useState<NonNullable<AuthorStyleRule['focus']>>('book');
  const [draftText, setDraftText] = useState<string>();
  const [category, setCategory] = useState('preference');
  const [editing, setEditing] = useState<AuthorStyleRule | 'new'>();
  const [exporting, setExporting] = useState<AuthorStyleRule[]>();
  const [deleting, setDeleting] = useState<AuthorStyleRule>();
  const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const proposals = project.agentTasks.filter(
    (row) => row.role === 'memory-curator' && row.state === 'completed' && row.styleProposals?.length
  );
  const sources = new Set(
    proposals.flatMap((run) => run.styleProposals!.flatMap((item) => item.feedback.map((ref) => ref.commentId)))
  );
  const revision = JSON.stringify([
    proposals.map((row) => row.id),
    sources.size
      ? project.comments.filter((row) => sources.has(row.id)).map((row) => [row.id, row.updatedAt, row.status])
      : [],
  ]);
  const generation = useRef(0);
  useEffect(() => {
    const reading = ++generation.current;
    void api
      .getAuthorProfile(viewScope(project))
      .then((data) => {
        if (generation.current === reading) setProfile(data);
      })
      .catch((e) => {
        if (generation.current === reading) {
          setProfile(undefined);
          setError(errorMessage(e));
        }
      });
    return () => {
      generation.current++;
    };
  }, [project.manifest.updatedAt, project.root, project.localCopyId, project.manifest.activeWorkId, revision]);
  const change = async (action: () => Promise<AuthorProfile | null>, notice: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await action();
      if (result) {
        // An older read can return after an explicit decision. Its candidate
        // must not replace the saved profile or reopen an author decision.
        generation.current++;
        setProfile(result);
        closeEditor();
        setDeleting(undefined);
        setMessage(result.warning || notice);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const rules = useMemo(
    () =>
      [...(profile?.rules ?? [])].sort(
        (a, b) => order[a.status] - order[b.status] || b.updatedAt.localeCompare(a.updatedAt)
      ),
    [profile]
  );
  const edit = editing === 'new' ? undefined : editing;
  const cited = edit && fixedPreferenceEvidence(edit) && !!edit.evidence.length;
  const closeEditor = () => {
    setEditing(undefined);
    setError('');
    setDraftText(undefined);
  };
  const needsScope = !!chapter && !chapters.has(chapter);
  const scopeOptions = editing
    ? [
        { label: '整部作品', value: '' },
        ...(needsScope ? [{ label: '请重新选择章节', value: chapter, disabled: true }] : []),
        ...Array.from(chapters, ([key, path]) => ({ label: '仅' + chapterLabel(path), value: key })),
      ]
    : [];
  const notice = (key?: string, person?: string) =>
    (person ? '只用于「' + person + '」。' : '') + (key && chapters.has(key)
      ? '仅在「' + chapterLabel(chapters.get(key)!) + '」作为本轮目标时采用。'
      : '已在这部作品中采用。');
  const failure = error && (
    <p className="form-error" role="alert">
      {error}
    </p>
  );
  return (
    <div className="page style-page">
      <header className="page-header-row">
        <div>
          <span className="eyebrow">{currentWorkTitle(project.manifest)}</span>
          <h2>本书风格</h2>
          <p>记下想保留和改变的写法。助手只用你已确认的偏好。</p>
        </div>
        <div className="profile-actions">
          <button
            disabled={busy}
            onClick={() =>
              void change(
                () => api.importAuthorProfile(viewScope(project)),
                '已合并档案。新规则会列在待确认中，其他作品的原句不会带入。'
              )
            }
          >
            导入为候选
          </button>
          <button
            disabled={busy || !rules.length}
            onClick={() => {
              setMessage('');
              setError('');
              setExporting(rules);
            }}
          >
            导出偏好
          </button>
        </div>
      </header>
      <section className="candidate-memory">
        <div className="direction-actions">
          <button
            className="primary"
            disabled={busy}
            onClick={() => {
              setError('');
              setChapter('');
              setFocus('book');
              setCategory('preference');
              setEditing('new');
            }}
          >
            记一条规则
          </button>
          <button disabled={busy} onClick={() => setCompare(true)}>从改稿里选偏好</button>
          <button onClick={onCoach}>揣摩当前文风</button>
          <button onClick={onAgent} disabled={choices < 2}>
            从取舍中提炼
          </button>
        </div>
        <p className="style-explainer">
          {choices < 2
            ? '已有 ' + choices + ' 处取舍理由。到审改里写下为什么采纳、拒绝或保留，至少两处才能提炼。'
            : '可从最近 ' + choices + ' 处取舍提炼候选。'}
          同章的取舍默认只用于该章。撤回依据后，支持不足的候选会自动移除。
        </p>
        {message && <p role="status">{message}</p>}
        {!editing && !deleting && failure}
        {profile && (
          <StyleRules
            chapters={chapters}
            rules={rules}
            busy={busy}
            onEdit={(rule) => {
              setError('');
              setChapter(rule.chapterKey ?? '');
              setFocus(rule.focus ?? 'book');
              setCategory(rule.category);
              setEditing(rule);
            }}
            onDelete={(rule) => {
              setError('');
              setDeleting(rule);
            }}
            onDecide={(rule, status) =>
              void change(
                () =>
                  api.upsertStyleRule({ id: rule.id, updatedAt: rule.updatedAt, status }, viewScope(project)),
                status === 'confirmed' ? notice(rule.chapterKey, rule.person) : '这条规则不再生效。'
              )
            }
          />
        )}
      </section>
      {compare && (
        <LearnFromEdits
          key={JSON.stringify(viewScope(project))}
          view={viewScope(project)}
          onClose={() => setCompare(false)}
          onSaved={next => {
            generation.current++;
            setProfile(next);
            setError('');
            setMessage(next.warning || '已保存这条写法。写作时只用确认过的偏好。');
            setCompare(false);
          }}
        />
      )}
      {exporting && (
        <ProfileExport
          rules={exporting}
          view={viewScope(project)}
          onClose={() => setExporting(undefined)}
          onSaved={(notice) => {
            setExporting(undefined);
            setMessage(notice);
          }}
        />
      )}
      {editing && (
        <Modal title={edit ? '编辑风格规则' : '记录本书偏好'} locked={busy} onClose={closeEditor}>
          <form
            onInput={() => setError('')}
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const adopt = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'adopt';
              const status = adopt ? 'confirmed' : edit?.status ?? 'confirmed';
              const text = String(data.get('text') || '').trim();
              const person = focus === 'person' ? String(data.get('person') || '').trim() : undefined;
              if (focus === 'person' && !person) {
                setError('写下这条要求只适用的人物名或称呼。');
                return;
              }
              if (focus === 'taste' && chapter) {
                setError('如要把单章写法记为长期审美，请先将适用范围改为整部作品。');
                return;
              }
              if (!text) {
                setError('请写下想保留或改变的地方。');
                return;
              }
              const evidence = cited
                ? edit.evidence
                : String(data.get('evidence') || '')
                    .split('\n')
                    .map((item) => item.trim())
                    .filter(Boolean);
              if (status === 'confirmed' && needsScope) {
                setError('请先选择要使用这条规则的范围。');
                return;
              }
              if (edit && status === 'confirmed' && !readablePreference({ ...edit, text, evidence })) {
                setError('请把依据编号改成具体写法，再采用这条偏好。');
                return;
              }
              void change(
                () =>
                  api.upsertStyleRule(
                    {
                      id: edit?.id,
                      updatedAt: edit?.updatedAt,
                      category: String(data.get('category')) as AuthorStyleRule['category'],
                      text,
                      status,
                      chapterKey: chapter,
                      focus,
                      person,
                      evidence,
                    },
                    viewScope(project)
                  ),
                status === 'confirmed' ? notice(chapter, person) : '已保存，尚未启用。'
              );
            }}
          >
            <label>
              类型
              <Select name="category" value={category} onChange={(e) => setCategory(e.target.value)}>
                {Object.entries(ruleCategories).map(([id, title]) => (
                  <option key={id} value={id}>
                    {title}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              适用范围
              <Select
                aria-label="偏好适用范围"
                value={chapter}
                entries={scopeOptions}
                onChange={(event) => {
                  setChapter(event.target.value);
                  setError('');
                }}
              />
            </label>
            <label>
              这是谁的写法
              <Select
                aria-label="偏好适用对象"
                value={focus}
                onChange={(event) => {
                  setFocus(event.target.value as NonNullable<AuthorStyleRule['focus']>);
                  setError('');
                }}
              >
                <option value="book">这本书的写法</option>
                <option value="person">只给一个人物</option>
                <option value="taste">我的长期审美</option>
              </Select>
            </label>
            {focus === 'person' && (
              <label>
                人物名或称呼
                <input name="person" defaultValue={edit?.person} maxLength={80} placeholder="只约束这个人物，不影响旁人和叙述" />
              </label>
            )}
            {focus === 'taste' && (
              <p className="preference-note">仅在本书生效。其他作品不会自动使用，想带去另一本时可单独导出。</p>
            )}
            {edit && !readablePreference({ ...edit, text: draftText ?? edit.text }) && (
              <p className="preference-note">删去临时编号，只留下具体写法和例外。原话可在下方核对。</p>
            )}
            <label>
              写作要求和例外
              <textarea
                name="text"
                required
                autoFocus
                defaultValue={edit?.text}
                onInput={(event) => setDraftText(event.currentTarget.value)}
                placeholder="如，母亲紧张时会改用乡音，其他人物照常说话。"
              />
            </label>
            {cited ? (
              <StyleEvidence entries={edit.evidence} />
            ) : (
              <label>
                例句或理由，每行一条，可留空
                <textarea name="evidence" defaultValue={edit?.evidence.join('\n')} />
              </label>
            )}
            {failure}
            <div className="modal-actions">
              <button type="button" onClick={closeEditor}>
                取消
              </button>
              {edit && edit.status !== 'confirmed' && (
                <button type="submit" value="keep" disabled={busy}>
                  保存修改
                </button>
              )}
              <button type="submit" className="primary" value="adopt" disabled={busy || needsScope}>
                {edit?.status === 'confirmed' ? '保存修改' : '保存并采用'}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && (
        <Modal title="删除这条规则" locked={busy} onClose={() => setDeleting(undefined)}>
          <p>从本书移除这条规则和依据。已有正文保持原样。</p>
          <blockquote>{deleting.text}</blockquote>
          {failure}
          <div className="modal-actions">
            <button onClick={() => setDeleting(undefined)}>取消</button>
            <button
              disabled={busy}
              className="danger-confirm"
              onClick={() =>
                void change(
                  () => api.deleteStyleRule(deleting.id, deleting.updatedAt, viewScope(project)),
                  '已移除规则。'
                )
              }
            >
              确认删除
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
