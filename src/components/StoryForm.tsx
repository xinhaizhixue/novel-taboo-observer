import { contextualMemory } from '../shared/story-awareness';
import { useFileNames } from '../lib/file-names';
import { useMemo, useState } from 'react';
import { useNotePreview } from '../lib/use-note-preview';
import { viewScope } from '../shared/work-scope';
import type {
  ProjectState,
  StoryDecision,
  StoryDraft,
  StoryFact,
  CanonImpactAnalysis,
  Passage,
  ViewScope,
} from '../shared/types';
import { STORY_GROUPS, THREADS, usableFact, type storyNotes } from '../shared/story';
import { errorMessage } from '../lib/format';
import { Modal } from './Modal';
import { canDevelop, canLinkPayoff, storyOrder } from '../shared/story-range';
import { hasTurns } from '../shared/story-turns';
import { StoryDevelopment, type Development } from './StoryDevelopment';
import { ImpactSources } from './ImpactSources';
import { Select } from './Select';

type Note = ReturnType<typeof storyNotes>[number];
const groupKeys = Object.keys(STORY_GROUPS) as StoryFact['category'][];
export type Change =
  | { action: 'edit' | 'deprecate' | 'restore'; item: StoryFact }
  | { action: 'add'; note?: Note; passage?: Passage };

export function StoryForm({
  change,
  category,
  unsavedChapter,
  project,
  pending,
  error,
  onDecide,
  close,
}: {
  change: Change;
  category?: StoryFact['category'];
  unsavedChapter?: string;
  project: ProjectState;
  pending: boolean;
  error: string;
  onDecide(value: StoryDecision & ViewScope): Promise<void>;
  close(): void;
}) {
  const { chapterLabel, navigation } = useFileNames();
  const item = 'item' in change ? change.item : undefined;
  const note = 'note' in change ? change.note : undefined;
  const preview = useNotePreview(note, project, unsavedChapter);
  const passage = 'passage' in change ? change.passage : undefined;
  const payoffs = useMemo(() => {
    if (!passage) return [];
    const { positions } = storyOrder(project.files);
    return project.facts.filter((fact) => canLinkPayoff(fact, passage, positions));
  }, [project.facts, project.files, passage]);
  const [payoff, choosePayoff] = useState<StoryFact>();
  const earlierFacts = useMemo(() => {
    if (!passage) return [];
    const { positions } = storyOrder(project.files);
    return project.facts.filter(fact => canDevelop(fact, passage, positions));
  }, [project.facts, project.files, passage]);
  const [development, develop] = useState<Development>();
  const outdated =
    (!!payoff && !payoffs.some((row) => row.id === payoff.id && row.updatedAt === payoff.updatedAt)) ||
    (!!development && !earlierFacts.some(row => row.id === development.item.id && row.updatedAt === development.item.updatedAt));
  const [draft, setDraft] = useState<StoryDraft>({
    category: item?.category || note?.category || category || 'character',
    subject: item?.subject || note?.subject || '',
    statement: item?.statement || note?.observation || passage?.quote || '',
    filePath: note?.path ?? passage?.filePath,
    quote: note?.quote ?? passage?.quote,
    note: note?.id,
    sourceHash: note?.hash ?? passage?.hash,
    sourceStart: passage?.start,
    uncertain: item ? !usableFact(item) : !!preview,
    when: item?.when || note?.when,
    knownBy: item?.knownBy,
    unknownTo: item?.unknownTo,
    thread: item?.thread,
  });
  const [reason, setReason] = useState('');
  const [retcon, setRetcon] = useState(false);
  const [createTask, requestTask] = useState(true);
  const [onlySources, limitTask] = useState(false);
  const [checking, setChecking] = useState(false);
  const [impact, setImpact] = useState<CanonImpactAnalysis>();
  const [warning, warn] = useState('');
  const linked = item?.evidence.some((entry) => entry.purpose === 'payoff');
  const removing =
    linked &&
    draft.thread !== 'resolved' &&
    !draft.replaceEvidence &&
    item?.statement === draft.statement &&
    item.subject === draft.subject &&
    item.category === draft.category;
  const action = change.action;
  const adding = action === 'add';
  const writable = adding || action === 'edit';
  const update = (patch: Partial<StoryDraft>) => {
    setDraft({ ...draft, ...patch });
    setImpact(undefined);
    warn('');
  };
  const confirm = async () => {
    if (pending || checking) return;
    if (development) {
      const { item, kind, now } = development;
      if (passage && !outdated && now.statement.trim()) await onDecide({
        ...viewScope(project), action: 'develop', id: item.id, updatedAt: item.updatedAt, passage, now, kind,
      });
      return;
    }
    if (payoff) {
      if (passage && !outdated)
        await onDecide({
          ...viewScope(project),
          action: 'payoff',
          id: payoff.id,
          updatedAt: payoff.updatedAt,
          passage,
        });
      return;
    }
    if (action === 'add' && preview) {
      if (!preview.rows?.length) return;
      const recheckedSources = preview.rows.map((row) => row.source);
      return onDecide({
        ...viewScope(project),
        action,
        draft: { ...draft, sourceHash: recheckedSources[0].hash, recheckedSources },
      });
    }
    if (action === 'add') return onDecide({ ...viewScope(project), action, draft });
    if (!item) return;
    if (!impact) {
      warn('');
      limitTask(false);
      setChecking(true);
      try {
        setImpact(
          await window.workbench.analyzeCanonImpact(
            {
              factId: item.id,
              subject: draft.subject,
              statement: draft.statement,
              category: draft.category,
              knownBy: draft.knownBy,
              unknownTo: draft.unknownTo,
            },
            viewScope(project)
          )
        );
      } catch (e) {
        warn(errorMessage(e));
      } finally {
        setChecking(false);
      }
      return;
    }
    await onDecide({
      ...viewScope(project),
      action,
      id: item.id,
      updatedAt: item.updatedAt,
      draft,
      impactKey: impact.impactKey || '',
      reason,
      retcon,
      createTask,
      ...(createTask && onlySources && { sourceTaskOnly: true }),
    });
  };
  const chapters = project.files.filter((file) => file.category === 'manuscript');
  const related = impact ? [...impact.affectedChapters, ...impact.affectedPlans] : [];
  const taskPaths = (sourcesOnly: boolean) => new Set([
    ...related.filter(row=>!sourcesOnly || row.basis==='direct').map(row=>row.filePath),
    ...(draft.replaceEvidence && draft.filePath ? [draft.filePath] : []),
  ]).size;
  const verb = { add: '记录', edit: '更新', deprecate: '停用', restore: '恢复' }[action];
  return (
    <Modal
      title={preview ? '对照现稿' : note ? '核对写作线索' : verb + '故事资料'}
      locked={pending}
      onClose={close}
    >
      <form
        className="story-form"
        onSubmit={(e) => {
          e.preventDefault();
          void confirm();
        }}
      >
        <fieldset disabled={pending || checking || (!!preview && !preview.rows?.length)}>
          {preview && (
            <section className="clue-preview">
              {preview.error ? (
                <p role="alert" className="form-error">
                  {preview.error}
                </p>
              ) : preview.message ? (
                <p role="status">{preview.message}</p>
              ) : (
                <>
                  <p className="muted">原句还在。请结合前后文核对旧稿中的判断，拿不准可以先存疑。</p>
                  {preview.rows?.map(({ source, before, after }, i) => (
                    <blockquote key={i}>
                      {chapterLabel(source.filePath)} · 现稿
                      <p>
                        {before}
                        <mark>{source.quote}</mark>
                        {after}
                      </p>
                    </blockquote>
                  ))}
                </>
              )}
            </section>
          )}
          {(earlierFacts.length > 0 || development || payoffs.length > 0 || payoff) && (
            <label>
              这段原文
              <Select
                aria-label="记录方式"
                value={outdated ? 'stale' : development ? 'change/' + development.item.id : payoff?.id || ''}
                onChange={(e) => {
                  const previous = earlierFacts.find(row => 'change/' + row.id === e.target.value);
                  develop(previous ? { item: previous, kind: 'changed', now: { statement: '' } } : undefined);
                  choosePayoff(payoffs.find((row) => row.id === e.target.value));
                }}
                entries={[
                  { value: '', label: '记一条新线索' },
                  ...(outdated ? [{ value: 'stale', label: '原记录有变，请重新选择', disabled: true }] : []),
                  ...payoffs.map((row) => ({
                    value: row.id,
                    label: '兑现 · ' + row.subject + ' · ' + row.statement.slice(0, 100),
                  })),
                  ...earlierFacts.map(row => ({
                    value: 'change/' + row.id,
                    label: '记下变化 · ' + row.subject + ' · ' + row.statement.slice(0, 100),
                  })),
                ]}
              />
            </label>
          )}
          {development ? <StoryDevelopment value={development} onChange={develop} /> : payoff ? (
            <section>
              <strong>
                {STORY_GROUPS[payoff.category]} · {payoff.subject}
              </strong>
              <p>{payoff.statement}</p>
              {payoff.evidence.map((entry, i) => (
                <blockquote key={i}>
                  {chapterLabel(entry.filePath)} · 原记录依据<p>{entry.quote}</p>
                </blockquote>
              ))}
              <p className="muted">关联后标为已兑现。{hasTurns(payoff) ? '保留此前的变化。如果又有约定，请选新原句记下变化。'
                : '保留原记录和所选原句，可以从故事资料改回待回收。'}</p>
            </section>
          ) : writable ? (
            <>
              <div className="fact-inputs">
                <label>
                  类型
                  <Select
                    value={draft.category}
                    aria-label="故事类型"
                    onChange={(e) => update({ category: e.target.value as StoryFact['category'] })}
                  >
                    {groupKeys.map((key) => (
                      <option key={key} value={key}>
                        {STORY_GROUPS[key]}
                      </option>
                    ))}
                  </Select>
                </label>
                <label>
                  人物或事项
                  <input
                    autoFocus
                    required
                    maxLength={150}
                    value={draft.subject}
                    placeholder="用一个好找的名字"
                    onChange={(e) => update({ subject: e.target.value })}
                  />
                </label>
              </div>
              <label>
                要记住的事
                <textarea
                  required
                  maxLength={3000}
                  value={draft.statement}
                  rows={3}
                  placeholder={
                    draft.category === 'emotion'
                      ? '哪件事还没过去？后来他对什么变得敏感？'
                      : draft.category === 'style-sample'
                        ? '这段话的口气、节奏或留白好在哪里？适用于谁？'
                        : '发生了什么？对后面有什么影响？'
                  }
                  onChange={(e) => update({ statement: e.target.value })}
                />
              </label>
              <details open={draft.category === 'knowledge' || !!item?.knownBy || !!item?.unknownTo}>
                <summary>当时谁知道（选填）</summary>
                <div className="fact-inputs">
                  <label>
                    知情
                    <input
                      value={draft.knownBy || ''}
                      maxLength={240}
                      onChange={(e) => update({ knownBy: e.target.value })}
                      placeholder="用顿号分隔人名"
                    />
                  </label>
                  <label>
                    尚不知情
                    <input
                      value={draft.unknownTo || ''}
                      maxLength={240}
                      onChange={(e) => update({ unknownTo: e.target.value })}
                      placeholder="只填有依据的人"
                    />
                  </label>
                </div>
                <small>没写的人保持未知。若后来得知，另记当时的原句和故事时间。</small>
              </details>
              {contextualMemory(draft) && (
                <p className="muted">按当时的原文记录。整章版本改变后，重新确认才会再用于写作。</p>
              )}
              <div className="fact-inputs">
                <label>
                  故事时间（选填）
                  <input
                    value={draft.when || ''}
                    placeholder="例如，返乡那天傍晚"
                    maxLength={200}
                    onChange={(e) => update({ when: e.target.value })}
                  />
                </label>
                {['foreshadowing', 'promise'].includes(draft.category) && (
                  <label>
                    跟进
                    <Select
                      aria-label="跟进状态"
                      value={draft.thread || 'open'}
                      onChange={(e) => update({ thread: e.target.value as StoryFact['thread'] })}
                    >
                      {Object.entries(THREADS).map(([key, title]) => (
                        <option key={key} value={key}>
                          {title}
                        </option>
                      ))}
                    </Select>
                  </label>
                )}
              </div>
            </>
          ) : (
            <p>
              {item?.subject} · {item?.statement}
            </p>
          )}
          {adding &&
            !preview &&
            note &&
            (note.sources ?? [{ filePath: note.path, quote: note.quote }]).map(({ filePath, quote }, i) => (
              <blockquote key={i}>
                {chapterLabel(filePath)}
                <p>{quote}</p>
              </blockquote>
            ))}
          {adding && passage && (
            <blockquote>
              {chapterLabel(passage.filePath)} · 所选原句<p>{passage.quote}</p>
            </blockquote>
          )}
          {writable && !payoff && !development && (
            <label className="check-line">
              <input
                type="checkbox"
                checked={!!draft.uncertain}
                onChange={(e) => update({ uncertain: e.target.checked })}
              />
              先存疑，不作为写作依据
            </label>
          )}
          {action === 'edit' && item && hasTurns(item) && (
            <p className="muted">{draft.replaceEvidence ?
              '重新指定出处会以新记录取代这条变化经过。要保留原有经过，可以先停用旧记录。' :
              '这里只修正最近一次的说法。要记录之后发生的事，请在正文选中原句，点“记下线索”，再选“记下变化”。'}</p>
          )}
          {action === 'edit' && removing && (
            <p className="muted">将解除兑现处的关联，重新核对原出处。正文保持原样。</p>
          )}
          {action === 'edit' &&
            ['foreshadowing', 'promise'].includes(draft.category) &&
            draft.thread === 'resolved' &&
            (!linked || draft.replaceEvidence) && (
              <p className="muted">
                此处的跟进状态用于全书。要记录具体兑现位置，请先存为待回收，再在正文选中兑现处，点“记下线索”。
              </p>
            )}
          {action === 'edit' && (
            <label className="check-line">
              <input
                type="checkbox"
                checked={!!draft.replaceEvidence}
                onChange={(e) => update({ replaceEvidence: e.target.checked })}
              />
              {item?.evidence.length ? '重新指定原句' : '补充原文出处'}
            </label>
          )}
          {((adding && !note && !passage) || (action === 'edit' && draft.replaceEvidence)) && (
            <>
              <label>
                {adding ? (contextualMemory(draft) ? '原文出处' : '原文出处（选填）') : '新出处'}
                <Select
                  aria-label="来源章节"
                  value={draft.filePath || ''}
                  onChange={(e) => {
                    const source = chapters.find((c) => c.path === e.target.value);
                    update({ filePath: source?.path, sourceHash: source?.hash, quote: '' });
                  }}
                >
                  <option value="">
                    {adding && !contextualMemory(draft)
                      ? draft.uncertain
                        ? '暂不填写'
                        : '由我直接确认'
                      : '请选择章节'}
                  </option>
                  {chapters.map((file) => (
                    <option key={file.path} value={file.path}>
                      {navigation.chapterLabel(file.path)}
                    </option>
                  ))}
                </Select>
              </label>
              {draft.filePath && (
                <label>
                  原句
                  <textarea
                    required
                    value={draft.quote || ''}
                    maxLength={2000}
                    rows={2}
                    onChange={(e) => update({ quote: e.target.value })}
                  />
                </label>
              )}
            </>
          )}
          {!adding && (
            <>
              {item?.evidence.map((entry, i) => (
                <blockquote key={i}>
                  {entry.sourceRemoved && '原稿已移走 · '}
                  {chapterLabel(entry.filePath)} · {entry.purpose === 'payoff' ? '兑现处' : '原记录依据'}
                  <p>{entry.quote}</p>
                </blockquote>
              ))}
              {!!item?.evidence.length &&
                action === 'edit' &&
                !removing &&
                (draft.replaceEvidence ||
                  item.needsCheck ||
                  item.statement !== draft.statement ||
                  item.category !== draft.category ||
                  item.subject !== draft.subject) && (
                  <p>
                    {draft.replaceEvidence
                      ? '新出处将替换本条全部旧出处。'
                      : draft.uncertain
                      ? '保留为存疑记录。'
                      : '更新后将按你的确认使用。'}
                    原句随旧版保留。
                  </p>
                )}
              <label>
                调整理由（选填）
                <input value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
              <label className="check-line">
                <input type="checkbox" checked={retcon} onChange={(e) => setRetcon(e.target.checked)} />
                我打算追溯修改前文
              </label>
            </>
          )}
          {impact && (
            <section className="impact-report">
              <h4>可能需要回看</h4>
              {impact.warnings.map((message, i) => (
                <p key={i}>{message}</p>
              ))}
              {related.length ? (
                <>
                  <ImpactSources files={related} />
                  <label className="check-line">
                    <input
                      type="checkbox"
                      checked={createTask}
                      onChange={(e) => requestTask(e.target.checked)}
                    />
                    加到待办，稍后核对原文（{taskPaths(onlySources)} 份）
                  </label>
                  {createTask && taskPaths(true) > 0 && taskPaths(true) < taskPaths(false) && (
                    <label className="check-line">
                      <input type="checkbox" checked={onlySources} onChange={e => limitTask(e.target.checked)} />
                      待办只列本条记录的{draft.replaceEvidence ? '新旧' : ''}出处（{taskPaths(true)} 份）
                    </label>
                  )}
                </>
              ) : (
                <p>没有匹配的段落，仍可能有间接影响。</p>
              )}
              <button type="button" className="text-action" onClick={() => setImpact(undefined)}>
                重新检查
              </button>
            </section>
          )}
        </fieldset>
        {(error || warning) && (
          <p role="alert" className="form-error">
            {warning || error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" disabled={pending} onClick={close}>
            取消
          </button>
          <button
            className="primary"
            disabled={
              checking ||
              (!!preview && !preview.rows?.length) ||
              pending ||
              outdated ||
              (development ? !development.now.statement.trim() : !payoff &&
                (!draft.subject.trim() ||
                  !draft.statement.trim() ||
                  (!!draft.replaceEvidence && (!draft.filePath || !draft.quote?.trim()))))
            }
          >
            {checking
              ? '检查中…'
              : pending
              ? '保存中…'
              : development
              ? '确认这次变化'
              : payoff
              ? '确认已兑现'
              : adding || impact
              ? writable && draft.uncertain
                ? '存为待核对'
                : '确认' + verb
              : '检查影响'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function SelectionNote({
  passage,
  project,
  close,
  onSaved,
}: {
  passage: Passage;
  project: ProjectState;
  close(): void;
  onSaved(paid: boolean): Promise<void>;
}) {
  const [error, fail] = useState('');
  const [pending, setPending] = useState(false);
  return (
    <StoryForm
      change={{ action: 'add', passage }}
      project={project}
      pending={pending}
      close={close}
      error={error}
      onDecide={async (decision) => {
        if (pending) return;
        setPending(true);
        fail('');
        try {
          await window.workbench.decideStory(decision);
          close();
          await onSaved(decision.action === 'payoff');
        } catch (e) {
          fail(errorMessage(e));
        } finally {
          setPending(false);
        }
      }}
    />
  );
}
