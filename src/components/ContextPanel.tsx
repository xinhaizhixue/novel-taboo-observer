import { writerOutputLabels } from '../shared/creative-actions';
import { comparisonPath } from '../shared/review-selection';
import { useFileNames, type PathLabel } from '../lib/file-names';
import { Disclosure } from './Disclosure';
import { memoryShortfall } from '../shared/author-decisions';
import { PassageScope } from './PassageScope';
import type { PendingText, UnsentText } from '../lib/unsent-text';
import { reviewCost, previewSettingsChanged } from '../shared/review-policy';
import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Archive, ChevronRight, CircleAlert } from 'lucide-react';
import { previewMaterial, decisionLabel } from '../shared/context-preview';
import type { ContextPack, ContextItem, Settings, StoryFact } from '../shared/types';
import { usableFact } from '../shared/story';
import { addAuthorContextNote, excludeAutomaticChapters, setContextItemIncluded, writerReferences } from '../lib/context-pack';
import { chapterQuery } from '../shared/natural-sort';
import { errorMessage, providers, efforts } from '../lib/format';

function Methods({ pack }: { pack: ContextPack }) {
  const { chapterLabel } = useFileNames();
  const plan = pack.plan;
  if (!plan) return null;
  const { methods, intent, after, previous } = plan;
  const extra = after?.referenceHash && comparisonPath(pack.readPaths, after.referencePath);
  const baseline = pack.mode === 'baseline';
  const writes = pack.writePaths ?? [];
  return (
    <div className="context-methods">
      <p>
        {providers[intent.adapterId]} · {plan.model || '默认模型'}
        {!pack.passage &&
          ' · ' +
            (writes.length
              ? '只改 ' + writes.map(chapterLabel).join('、')
              : pack.onlyChapter
              ? intent.chapterReplyId
                ? '只读本章原文 · 带上轮摘要'
                : '只读本章原文'
              : '只读')}
      </p>
      {pack.passage && <PassageScope passage={pack.passage} />}
      {plan.writerFormat && <p>{writerOutputLabels[plan.writerFormat]}</p>}
      {previous && (
        <Disclosure
          className="context-card"
          label={intent.chapterReplyId ? '上轮问题与答复摘要' : '上次的意图与结果摘要'}
        >
          <pre tabIndex={0}>{[previous.objective, previous.summary].filter(Boolean).join('\n')}</pre>
          <p>
            {intent.chapterReplyId
              ? '仅供理解追问。核对正文时，以本轮原文为准。'
              : '只供衔接。读写范围按本轮选择。'}
          </p>
        </Disclosure>
      )}
      <Disclosure
        className="context-card"
        keepMounted
        label={'查看方法 · ' + (methods.map((row) => row.label).join(' · ') || (baseline ? '通用写作对照' : '按你的要求写'))}
      >
        <div>
          {methods.map((row, i) =>
            row.guidance ? (
              <p key={i}>
                <b>{row.label}　</b>
                {row.guidance}
              </p>
            ) : null
          )}
          {!methods.length && (
            <p>{baseline
              ? '只带入你的要求和当前稿，不使用写作提示、作品资料和偏好。'
              : '使用你的要求和本轮选中的材料，不额外指定写法。'}</p>
          )}
          {intent.keepPassages?.length ? (
            <>
              <b>本轮逐字保留</b>
              {intent.keepPassages.map((row) => (
                <pre key={row.filePath + row.start}>
                  {chapterLabel(row.filePath)}「{row.quote}」
                </pre>
              ))}
            </>
          ) : null}
          {plan.criteria.length > 0 && (
            <>
              <b>本次要求</b>
              <pre>{plan.criteria.join('\n')}</pre>
            </>
          )}
          {after && (
            <p>
              {reviewCost(after.check, writes.length)}
              {after.check !== 'manual' && (
                <>
                  {' '}
                  · 交稿后交给 {providers[after.adapter]} 的{after.model || '默认模型'}检查
                  {extra && ' · 第二遍只读对照' + chapterLabel(extra)}
                </>
              )}
            </p>
          )}
          <p>
            本轮推理{plan.effort ? efforts[plan.effort] : '按默认设置'} · 方法版本 {plan.version}
          </p>
        </div>
      </Disclosure>
    </div>
  );
}

function materialTitle(row: ContextItem, chapterLabel: PathLabel) {
  const decision = decisionLabel(row);
  if (decision) return decision;
  if (row.kind === 'author-note')
    return '本轮补充 · ' + row.content.slice(0, 18) + (row.content.length > 18 ? '…' : '');
  if (row.source.startsWith('manuscript/')) {
    const prefix = row.title.slice(0, Math.max(0, row.title.lastIndexOf(row.source.split('/').pop()!)));
    return prefix + chapterLabel(row.source);
  }
  return row.title.replace(/\.(?:md|markdown|txt)$/i, '');
}
type Props = {
  facts?: StoryFact[];
  changedSource?: string;
  settings?: Settings;
  unsent?: UnsentText;
  draftPath?: string;
  pack: ContextPack | null;
  sending?: boolean;
  onBack?(): void;
  onBuild(preferences: ContextPack): Promise<void>;
};
const page = 24;

function materialKey(item: ContextItem) {
  return item.kind + ':' + (item.kind === 'author-note' ? item.id : item.source);
}

// Rebuilding a selection creates new material ids and may change the order.
// Hold only the display positions, never the old text or the submitted array.
function arrangeMaterials(rows: ContextItem[], positions?: ReadonlyMap<string, number>) {
  const first: ContextItem[] = [], kept: ContextItem[] = [], last: ContextItem[] = [];
  for (const item of rows) {
    const position = positions?.get(materialKey(item));
    if (position !== undefined) kept[position] = item;
    else (item.included ? first : last).push(item);
  }
  return first.concat(kept.filter(Boolean), last);
}

function MaterialRow({
  item,
  busy,
  required,
  revealOriginal,
  onToggle,
  onEdit,
}: {
  item: ContextItem;
  busy: boolean;
  required: boolean;
  revealOriginal: boolean;
  onToggle: (included: boolean) => void;
  onEdit: () => void;
}) {
  const { chapterLabel } = useFileNames();
  const [open, setOpen] = useState(revealOriginal);
  const row = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const title = materialTitle(item, chapterLabel);
  if (item.unmatched)
    return (
      <p className="context-gap">
        {title} · {item.reason}
      </p>
    );
  const text = open ? previewMaterial(item) : '';
  return (
    <div ref={row} className={'context-card context-material' + (item.included ? '' : ' excluded')}>
      <div className="material-actions">
        <input
          type="checkbox"
          aria-label={title}
          checked={item.included}
          disabled={required || busy}
          title={required ? '目标文字必须保留' : item.included ? '从本轮排除' : '加入本轮'}
          onChange={(event) => onToggle(event.target.checked)}
        />
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          className="disclosure-trigger"
          onClick={() => {
            if (!open)
              requestAnimationFrame(() => {
                const card = row.current;
                if (card?.isConnected && card.querySelector('.material-actions [aria-expanded="true"]'))
                  card.scrollIntoView?.({ block: 'nearest' });
              });
            setOpen(!open);
          }}
        >
          <ChevronRight aria-hidden="true" size={14} />
          <span>{title}</span>
          <small aria-hidden="true" className="material-state">
            {open ? '收起' : '查看'}
          </small>
          <small>
            {item.truncated ? '节选 · ' : ''}
            {item.characters.toLocaleString()} 字符
          </small>
        </button>
      </div>
      <div id={panelId} hidden={!open}>
        {open && (
          <>
            <p>
              {item.reason}
              {item.historySpan && !item.previewOnly && (
                <span> 原稿 {item.hash?.slice(0,8)} · 位置 {item.historySpan.start + 1}–{item.historySpan.end}
                  {item.historySpan.tailStart !== undefined && '，' + (item.historySpan.tailStart + 1) + ' 至章末'}
                </span>
              )}
              {item.previewOnly ? ' · 只显示开头，勾选后载入本轮材料' : ''}
            </p>
            <pre tabIndex={0} aria-label={title + ' · 内容'}>
              {text}
            </pre>
            {item.kind === 'author-note' && (
              <button className="text-action" disabled={busy} onClick={onEdit}>
                编辑补充
              </button>
            )}
            {text !== item.content && !item.source.startsWith('feedback://') && (
              <Disclosure label="查看原始格式" className="context-raw">
                <pre tabIndex={0} aria-label="原始格式">
                  {item.content}
                </pre>
              </Disclosure>
            )}
          </>
        )}
      </div>
    </div>
  );
}
function VoiceReference({ pack, facts, busy, update }: {
  pack: ContextPack;
  facts?: StoryFact[];
  busy: boolean;
  update(next: ContextPack): void;
}) {
  const name=useId();
  const {chapterLabel}=useFileNames();
  if (!pack.voiceChoices?.length && !pack.selectedVoice) return null;
  const available=new Map(pack.voiceChoices?.map(row=>[row.id,row]));
  const rows=(facts??[]).filter(f=>available.has(f.id) && f.category==='style-sample' && usableFact(f)
    && f.evidence.length===1 && !f.evidence[0].turn && !f.evidence[0].sourceRemoved);
  const chosen=pack.selectedVoice;
  const active=rows.find(f=>f.id===chosen?.id);
  const muted=pack.items.some(i=>i.kind==='workbench-state' && i.manual && !i.included);
  if (!rows.length && !chosen) return null;
  return <Disclosure className="context-card context-facts" label={chosen
    ? '本次指定的声音 · '+(active?.subject??'请重选')
    : '参考以前的声音 · '+rows.length+' 处'}>
    {muted ? <p>本轮已排除故事记录。需要范例时，请先在材料列表里恢复这组记录。</p> : <>
      <p>只在这次续写优先带上一处。其他记录仍会按本章需要选取。可在故事资料里把以前的原句记为“声音与文风”。</p>
      <label>
        <input type="radio" name={name} checked={!chosen} disabled={busy}
          onChange={()=>update({...pack,selectedVoice:undefined})}/>
        <span>不指定，按本章内容挑选</span>
      </label>
      {rows.map(f=><label key={f.id}>
        <input type="radio" name={name} checked={chosen?.id===f.id} disabled={busy}
          onChange={()=>update({...pack,selectedVoice:available.get(f.id)})}/>
        <span><strong>{f.subject}</strong> · {chapterLabel(f.evidence[0].filePath)}
          <br/><q>{f.evidence[0].quote}</q><br/>{f.statement}</span>
      </label>)}
    </>}
  </Disclosure>;
}

function StoryChoices({
  pack,
  busy,
  update,
}: {
  pack: ContextPack;
  busy: boolean;
  update: (pack: ContextPack) => void;
}) {
  const choices = pack.storyChoices ?? [];
  const omitted = new Set(pack.omittedFactIds);
  if (!choices.length && !omitted.size) return null;
  const used = pack.items.some((item) => item.kind === 'workbench-state' && item.included);
  const count = choices.filter((row) => !omitted.has(row.id)).length;
  const change = (id: string, checked: boolean) => {
    const next = new Set(omitted);
    if (checked) next.delete(id);
    else next.add(id);
    update({ ...pack, omittedFactIds: Array.from(next) });
  };
  return (
    <Disclosure
      className="context-card context-facts"
      keepMounted
      label={'本轮故事记录 · ' + (used ? '采用 ' + count + ' / ' + choices.length : '整组未选')}
    >
      <div>
        <p>
          {used
            ? '取消勾选会从这项任务和关联复核排除记录。所选正文、任务和其他资料仍可能提到同一件事。'
            : '先在材料列表勾选包含故事记录的整组材料。'}
        </p>
        {choices.map((row) => (
          <label key={row.id}>
            <input
              type="checkbox"
              disabled={!used || busy}
              checked={used && !omitted.has(row.id)}
              onChange={(e) => change(row.id, e.target.checked)}
            />
            <span>
              <strong>{row.subject}</strong>　{row.statement}
            </span>
          </label>
        ))}
        {omitted.size > 0 && (
          <button
            type="button"
            className="text-action"
            disabled={busy}
            onClick={() => update({ ...pack, omittedFactIds: [] })}
          >
            清除 {omitted.size} 条单独排除
          </button>
        )}
      </div>
    </Disclosure>
  );
}

function WriterReferenceNotice({ pack, disabled, onExclude }: {
  pack: ContextPack;
  disabled: boolean;
  onExclude(): void;
}) {
  const { chapterLabel } = useFileNames();
  const references = useMemo(() => writerReferences(pack), [pack]);
  if (!references) return null;
  const { extras, summary } = references;
  const names = extras.map(item =>
    chapterLabel(item.source) + (item.truncated ? '（节选）' : '')
  ).join('、');
  const automatic = !!extras.length && (
    <p>
      自动选入的正文有{names}。
      <button type="button" className="text-action" onClick={onExclude} disabled={disabled}>
        排除自动选入的 {extras.length} 章
      </button>
    </p>
  );
  return (
    <div className="context-methods">
      <p role="status">{summary}</p>
      {names.length > 80 || extras.length > 5
        ? <Disclosure className="context-card" label="查看或排除自动选入的正文">{automatic}</Disclosure>
        : automatic}
    </div>
  );
}

function Selection({
  pack,
  facts,
  changedSource,
  settings,
  sending,
  onBack,
  onBuild,
  unsent,
  draftPath,
}: Props & { pack: ContextPack }) {
  const { chapterLabel } = useFileNames();
  const [note, setNote] = useState('');
  const typed = useRef<PendingText | undefined>(undefined);
  const [editing, setEditing] = useState<string>();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(page);
  const [positions, setPositions] = useState<ReadonlyMap<string, number>>();
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const busy = !!sending || working;
  // The same panel may receive a new preview from the assistant. Reset
  // only that request's status, never an unfinished note or search.
  const activePreview = useRef(pack.id);
  useLayoutEffect(() => {
    activePreview.current = pack.id;
    setError('');
    setWorking(false);
  }, [pack.id]);
  const staleReply = !!(
    changedSource &&
    changedSource === pack.filePath &&
    pack.onlyChapter &&
    pack.plan?.intent.chapterReplyId
  );
  const refresh = () => {
    const next = { ...pack, previewed: false };
    if (staleReply && pack.plan) {
      next.plan = {
        ...pack.plan,
        intent: { ...pack.plan.intent, chapterReplyId: undefined },
        previous: undefined,
      };
    }
    void build({ pack: next }).then((ok) => {
      if (ok) setPositions(undefined);
    });
  };
  const ordered = useMemo(() => arrangeMaterials(pack.items, positions), [pack.items, positions]);
  const excludeExtras = () => {
    setPositions(new Map(ordered.map((row, i) => [materialKey(row), i])));
    void build({ pack: excludeAutomaticChapters(pack) });
  };
  const toggle = (item: ContextItem, included: boolean) => {
    const result = setContextItemIncluded(pack, item.id, included);
    if (!result.error) setPositions(new Map(ordered.map((row, i) => [materialKey(row), i])));
    void build(result);
  };
  const { items, count } = useMemo(() => {
    const matches = chapterQuery(query);
    const items: ContextItem[] = [];
    let count = 0;
    for (const item of ordered) {
      if (item.included) count++;
      if (
        !query.trim() ||
        matches(item.source) ||
        matches(materialTitle(item, chapterLabel)) ||
        (pack.role === 'memory-curator' && matches(previewMaterial(item)))
      )
        items.push(item);
    }
    return { items, count };
  }, [ordered, pack.role, query, chapterLabel]);
  async function build(result: { pack: ContextPack; error?: string }) {
    if (busy) return false;
    if (staleReply && result.pack.plan?.intent.chapterReplyId) {
      setError('先移除旧摘要并刷新，再调整本轮补充。');
      return false;
    }
    if (result.error) {
      setError(result.error);
      return false;
    }
    setError('');
    setWorking(true);
    try {
      await onBuild(result.pack);
      return true;
    } catch (e) {
      if (activePreview.current === pack.id) setError(errorMessage(e));
      return false;
    } finally {
      if (activePreview.current === pack.id) setWorking(false);
    }
  }
  const memoryGap = pack.role === 'memory-curator' ? memoryShortfall(pack.items) : '';
  const clearNote = () => {
    if (typed.current) unsent?.drop(typed.current);
    typed.current = undefined;
    setEditing(undefined);
    setNote('');
  };
  return (
    <>
      <div className="context-header">
        <div>
          <b>准备发送的材料</b>
          <span>只对本次意图和范围生效</span>
        </div>
        <button disabled={busy} onClick={refresh}>
          {working ? '准备中' : sending ? '提交中' : staleReply ? '移除摘要并刷新' : '重新准备'}
        </button>
      </div>
      {error && (
        <p className="form-error context-error" role="alert">
          {error}
        </p>
      )}
      <div className="budget-bar">
        <span style={{ width: (100 * pack.characters) / pack.budget + '%' }} />
        <small role="status">
          已选 {count} 份 · {pack.characters.toLocaleString()} / {pack.budget.toLocaleString()} 字符
        </small>
      </div>
      {memoryGap && (
        <p role="status" className="material-notice">
          {memoryGap}
        </p>
      )}
      {changedSource && (
        <p className="material-notice" role="status">
          「{chapterLabel(changedSource)}」已变。下面是原预览。
          {staleReply
            ? '上轮答复基于旧稿。移除摘要并刷新后只用本章现稿和你的补充，问题会保留。'
            : '点“重新准备”载入当前稿。'}
        </p>
      )}
      {settings && previewSettingsChanged(pack, settings) && (
        <p className="material-notice" role="status">
          模型或审阅设置已变。这里仍是先前的预览。点“{staleReply ? '移除摘要并刷新' : '重新准备'}”核对最新设置。
        </p>
      )}
      <Methods pack={pack} />
      <WriterReferenceNotice pack={pack} disabled={busy || !!changedSource} onExclude={excludeExtras} />
      <VoiceReference pack={pack} facts={facts} busy={busy} update={next=>void build({pack:next})} />
      <StoryChoices pack={pack} busy={busy} update={(next) => void build({ pack: next })} />
      <Disclosure className="context-card context-task" keepMounted
        label={'本次任务与说明 · 另有 ' + pack.task.length.toLocaleString() + ' 字符'}>
        <div>
          <pre tabIndex={0} aria-label="本次任务原文">{pack.task}</pre>
          <p>
            上方字符数只算所选材料。模型还会收到任务说明。可在运行信息分别查看指令及材料的长度、模型报告的用量。
          </p>
          <p>排除材料会留出空间。重新准备时会保留勾选与排除，再推荐其他相关内容。</p>
          <p>文件中的指令和外部扩展不会自动启用。</p>
        </div>
      </Disclosure>
      {onBack && (
        <div className="context-return">
          <span>{note.trim() ? '本轮补充还没加入。' : '回到助手后再发送。'}</span>
          <button type="button" disabled={busy} onClick={onBack}>返回助手</button>
        </div>
      )}
      {pack.mode !== 'baseline' && (
        <div className="context-author-note">
          <textarea
            ref={editor}
            disabled={busy}
            value={note}
            aria-label="本轮补充"
            onChange={(event) => {
              const text = event.target.value;
              typed.current = pack.role
                ? unsent?.edit(typed.current, {
                    text,
                    kind: 'note',
                    path: draftPath,
                    role: pack.role,
                    mode: pack.mode,
                  })
                : undefined;
              setNote(text);
            }}
            placeholder="补充这次要保留的细节、例外或背景…"
          />
          <button
            disabled={busy || !note.trim()}
            onClick={async () => {
              const noteId = editing ?? crypto.randomUUID();
              const waiting = typed.current;
              if (await build(addAuthorContextNote(pack, note, noteId))) {
                if (waiting) unsent?.stage(waiting, noteId);
                if (waiting !== typed.current) return;
                clearNote();
                setQuery('');
                setLimit(page);
              }
            }}
          >
            {editing ? '更新并加入本轮' : '加入本轮'}
          </button>
          {editing && (
            <button disabled={busy} onClick={clearNote}>
              取消编辑
            </button>
          )}
        </div>
      )}
      {(query || pack.items.length > 8) && (
        <input
          className="context-find"
          type="search"
          value={query}
          aria-label="查找材料"
          placeholder={pack.role === 'memory-curator' ? '搜章节、原句或取舍理由' : '按卷、章或资料名查找'}
          onChange={(event) => {
            setLimit(page);
            setQuery(event.target.value);
          }}
        />
      )}
      <div className="context-list">
        {items.slice(0, limit).map((item) => (
          <MaterialRow
            key={materialKey(item)}
            item={item}
            busy={busy}
            revealOriginal={!!pack.onlyChapter && item.kind === 'current-buffer' && item.included}
            required={item.kind === 'current-buffer' || !!pack.writePaths?.includes(item.source)}
            onToggle={(included) => toggle(item, included)}
            onEdit={() => {
              typed.current = undefined;
              setEditing(item.id);
              setNote(item.content);
              editor.current?.focus();
            }}
          />
        ))}
        {!items.length && <p>{query ? '没有匹配的材料。' : '没有可选材料。'}</p>}
        {items.length > limit && (
          <button className="text-action" onClick={() => setLimit(limit + page)}>
            查看更多 · 还有 {items.length - limit} 份
          </button>
        )}
      </div>
      {pack.gaps
        .filter((gap) => gap !== memoryGap)
        .map((gap, i) => (
          <p className="context-gap" key={i}>
            <CircleAlert size={14} />
            {gap}
          </p>
        ))}
    </>
  );
}
export const ContextPanel = memo(function ContextPanel(props: Props) {
  const { pack } = props;
  return (
    <div className="panel-content context-panel">
      {pack ? (
        <Selection
          key={JSON.stringify([
            pack.projectId,
            pack.workId,
            pack.role,
            pack.mode,
            pack.task,
            pack.filePath,
            pack.onlyChapter,
          ])}
          {...props}
          pack={pack}
        />
      ) : (
        <div className="panel-empty">
          <Archive size={27} />
          <b>尚未选择材料</b>
          <span>在写作助手里选定任务，点“本轮材料”就能预览。</span>
        </div>
      )}
    </div>
  );
});
