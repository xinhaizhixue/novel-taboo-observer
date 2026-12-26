import { perspective } from '../shared/story-awareness';
import { useFileNames } from '../lib/file-names';
import { viewScope } from '../shared/work-scope';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Plus, Search } from 'lucide-react';
import type { ProjectState, StoryDecision, StoryFact } from '../shared/types';
import {
  FACT_STATUS,
  STORY_GROUPS,
  threadLabel,
  openThread,
  runNoteIds,
  storyNotes,
  usableFact,
  canReaffirm,
} from '../shared/story';
import { errorMessage } from '../lib/format';
import { StoryForm, type Change } from './StoryForm';
import { ReaffirmStory } from './ReaffirmStory';
import { firstAppearance, placement, storyAt, storyOrder } from '../shared/story-range';
import { Select } from './Select';
import { TURN_NAMES } from '../shared/story-turns';

type Section = '全部' | '待回收' | '需核对' | '已停用' | StoryFact['category'];
export interface StoryBookmark {
  query: string;
  section: Section;
  source: 'current' | 'ignored' | 'old';
  limit: number;
  noteLimit: number;
  through: string;
  point: string;
  runId?: string;
  chronological?: boolean;
}
interface Props {
  resume?: StoryBookmark;
  initialRun?: string;
  threadsThrough?: string;
  onResumed?(): void;
  project: ProjectState;
  currentChapter?: string;
  unsavedChapter?: string;
  onAnalyze?(item?: StoryFact, target?: string): void;
  onRefresh(): Promise<void>;
  onLocate(path: string, quote: string, hash?: string, start?: number, mark?: StoryBookmark): Promise<void>;
}
function matches(subject: string, query: string) {
  return subject.toLocaleLowerCase('zh-CN').includes(query.trim().toLocaleLowerCase('zh-CN'));
}
const groupKeys = Object.keys(STORY_GROUPS) as StoryFact['category'][];

export function StoryPanel({
  project,
  onRefresh,
  onLocate,
  onAnalyze,
  currentChapter,
  unsavedChapter,
  resume,
  initialRun,
  threadsThrough,
  onResumed,
}: Props) {
  const { chapterLabel,navigation } = useFileNames();
  const page = useRef<HTMLDivElement>(null);
  const [query, search] = useState(resume?.query ?? '');
  const [section, choose] = useState<Section>(resume?.section ?? (threadsThrough ? '待回收' : '全部'));
  const [runId, focusRun] = useState(resume?.runId ?? initialRun);
  const chosenRun = useMemo(
    () => (runId ? project.agentTasks.find((run) => run.id === runId) : undefined),
    [runId, project.agentTasks]
  );
  const links = useMemo(() => runNoteIds(chosenRun), [chosenRun]);
  const [limit, more] = useState(resume?.limit ?? 32);
  const [noteLimit, moreNotes] = useState(resume?.noteLimit ?? 4);
  const [change, edit] = useState<Change>();
  const [reaffirm, compare] = useState<StoryFact>();
  const [error, fail] = useState('');
  const [message, tell] = useState('');
  const [pending, wait] = useState(false);
  const [chronological, byAppearance] = useState(resume?.chronological ?? !!threadsThrough);
  const byText = chronological || section === 'timeline';
  const [through, readThrough] = useState(resume?.through ?? threadsThrough ?? '');
  useLayoutEffect(() => {
    if (!resume || !page.current) return;
    const button = Array.from(page.current.querySelectorAll<HTMLButtonElement>('[data-story-link]')).find(
      (row) => row.dataset.storyLink === resume.point && !row.disabled
    );
    if (!button) tell('原记录已变化，已保留之前的筛选条件。');
    const target = button ?? page.current.querySelector<HTMLInputElement>('.story-search input');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center' });
    onResumed?.();
  }, [resume]);
  const { chapters, positions } = useMemo(() => storyOrder(project.files), [project.files]);
  const limited = !!through;
  const scope = (sources: StoryFact['evidence']) => placement(sources, positions, through);
  const allNotes = useMemo(() => {
    return storyNotes(runId ? { ...project, agentTasks: chosenRun ? [chosenRun] : [] } : project);
  }, [project, runId, chosenRun]);
  const notes = limited
    ? allNotes.filter((row) => scope(row.sources ?? [{ filePath: row.path, quote: row.quote }]) === 'through')
    : allNotes;
  const target = through || currentChapter;
  const hasTarget = chapters.some((file) => file.path === target && file.bodyCharacters);
  const byChapter = (path: string) => {
    readThrough(path);
    more(32);
    moreNotes(4);
    tell('');
    fail('');
  };
  const offered = notes.filter((row) => !row.ignored && row.current);
  const history = notes.filter((row) => row.ignored);
  const prior = notes.filter((row) => !row.ignored && !row.current);
  const [source, filterSource] = useState<StoryBookmark['source']>(
    () =>
      resume?.source ??
      (!runId || offered.length ? 'current' : prior.length ? 'old' : history.length ? 'ignored' : 'current')
  );
  const list = (source === 'current' ? offered : source === 'old' ? prior : history).filter((row) =>
    matches(row.quote + row.observation + row.path, query)
  );
  const earlier = new Set<string>();
  const related = runId
    ? project.facts.filter((item) => item.sourceNote && links.has(item.sourceNote))
    : project.facts;
  const records = limited
    ? related.map((item) => {
        const copy = storyAt(item, positions, through);
        if (item !== copy) earlier.add(item.id);
        return copy;
      })
    : related;
  const inScope = limited
    ? records.filter((item) => !item.needsCheck && scope(item.evidence) === 'through')
    : records;
  const excludedLater = limited ? records.filter((item) => scope(item.evidence) === 'later').length : 0;
  const missing = records.length - inScope.length - excludedLater;
  const facts = query.trim()
    ? inScope.filter((item) =>
        matches(
          [
            item.subject,
            item.statement,
            item.when,
            perspective(item),
            ...item.evidence.map((ev) => ev.filePath + ' ' + ev.quote),
          ].join(' '),
          query
        )
      )
    : inScope;
  const visible = facts.filter((item) => item.status !== 'deprecated');
  const unchecked = (item: StoryFact) => item.status !== 'deprecated' && !usableFact(item);
  const getList = (key: Section) =>
    key === '全部'
      ? visible
      : key === '已停用'
      ? facts.filter((item) => item.status === 'deprecated')
      : key === '待回收'
      ? visible.filter(openThread)
      : key === '需核对'
      ? visible.filter(unchecked)
      : visible.filter((item) => item.category === key);
  const rows = [...getList(section)];
  const appearances = new Map<string, ReturnType<typeof firstAppearance>>();
  if (byText) {
    for (const row of rows) appearances.set(row.id, firstAppearance(row, positions));
    rows.sort((a, b) => {
      const first = appearances.get(a.id)!;
      const next = appearances.get(b.id)!;
      return first.order - next.order || first.start - next.start;
    });
  } else
    rows.sort(
      (a, b) => Number(!!unchecked(b)) - Number(!!unchecked(a)) || b.updatedAt.localeCompare(a.updatedAt)
    );
  const start = (value: Change) => {
    tell('');
    fail('');
    edit(value);
  };
  const decide = async (input: StoryDecision & import('../shared/types').ViewScope) => {
    wait(true);
    fail('');
    tell('');
    try {
      await window.workbench.decideStory(input);
      edit(undefined);
      compare(undefined);
      if (input.action === 'reaffirm') choose('全部');
      if (input.action === 'recover' || input.action === 'remove') {
        focusRun(undefined);
        choose('已停用');
        search('');
        readThrough('');
      }
      if ('draft' in input) {
        if (input.action === 'add' && !input.draft.note) focusRun(undefined);
        choose(input.action === 'deprecate' ? '已停用' : '全部');
        search('');
        readThrough('');
      }
      tell(
        input.action === 'remove'
          ? '已移入记录回收站。原文和过往版本不变。'
          : input.action === 'recover'
          ? '已找回，仍然停用。请核对后再决定是否恢复使用。'
          : input.action === 'ignore'
          ? '已搁置，可在搁置记录中找回。'
          : input.action === 'reconsider'
          ? '已恢复，请重新核对。'
          : input.action === 'add' && input.draft.recheckedSources
          ? input.draft.uncertain
            ? '已按现稿存为“需核对”。确认前不会当作写作依据。'
            : '已按现稿记录，保留本次核对的出处。'
          : input.action === 'reaffirm'
          ? '各处原句已按现稿核对，已保留原有变化经过。'
          : '故事资料已更新。'
      );
      await onRefresh();
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      wait(false);
    }
  };
  const locate = async (point: string, path: string, quote: string, hash?: string, offset?: number) => {
    fail('');
    tell('');
    try {
      await onLocate(path, quote, hash, offset, {
        query,
        section,
        source,
        limit,
        noteLimit,
        through,
        runId,
        point,
        chronological,
      });
    } catch (e) {
      fail(errorMessage(e));
    }
  };
  return (
    <div className="page story-page" ref={page}>
      <header className="page-header-row">
        <div>
          <span className="eyebrow">
            {project.manifest.works.find((w) => w.id === project.manifest.activeWorkId)?.title ||
              project.manifest.title}
          </span>
          <h2>故事记录</h2>
        </div>
        <div className="story-header-actions">
          <label className="story-search">
            <Search size={15} />
            <input
              aria-label="搜索故事记录"
              value={query}
              onChange={(e) => {
                search(e.target.value);
                more(32);
              }}
              placeholder="人物、原句或线索"
            />
            {query && <button onClick={() => search('')}>清除</button>}
          </label>
          {onAnalyze && project.files.some((file) => file.category === 'manuscript' && file.bodyCharacters) && (
            <button
              onClick={() => onAnalyze(undefined, through || undefined)}
              title="从已写章节找人物、时间和伏笔，逐条核对后再记录"
            >
              从正文提取
            </button>
          )}
          <button onClick={() => start({ action: 'add' })}>
            <Plus size={15} />
            记一条
          </button>
        </div>
      </header>
      {runId && (
        <div className="story-run-filter">
          <span>
            {chosenRun?.role === 'canon-keeper' ? '只看这次设定核对' : '只看这次写作'}
            {notes.length && notes.every((item) => item.path === notes[0].path)
              ? ' · ' + chapterLabel(notes[0].path)
              : ''}
          </span>
          <button
            className="text-action"
            onClick={() => {
              focusRun(undefined);
              filterSource('current');
              choose('全部');
              search('');
              byChapter('');
            }}
          >
            查看全部记录
          </button>
        </div>
      )}
      {chapters.length > 0 && (
        <section className="story-range" aria-label="按原文章序查看">
          <label>
            读到
            <Select
              aria-label="故事记录截止章节"
              value={through}
              onChange={(e) => byChapter(e.target.value)}
              entries={[
                { value: '', label: '全书' },
                ...(limited && !positions.has(through) ? [{ value: through, label: '章节已移动' }] : []),
                ...chapters.map((file) => ({ value: file.path, label: navigation.chapterLabel(file.path) })),
              ]}
            />
          </label>
          {currentChapter && currentChapter !== through && positions.has(currentChapter) && (
            <button onClick={() => byChapter(currentChapter)} className="text-action">
              到当前章
            </button>
          )}
          {section !== 'timeline' && (chronological || rows.length > 1) && (
            <label>
              <input
                type="checkbox"
                checked={chronological}
                onChange={(e) => {
                  byAppearance(e.target.checked);
                  more(32);
                }}
              />
              按原文顺序看
            </label>
          )}
          {limited && (
            <>
              <button onClick={() => byChapter('')} className="text-action">
                看全书
              </button>
              <p className="muted">
                {!positions.has(through)
                  ? '所选章节已移动，请重新选择。'
                  : '仅显示截至本章已有原文出处的记录。后文 ' +
                    excludedLater +
                    ' 条，出处不明或待重核 ' +
                    missing +
                    ' 条。人物是否知情仍要看场景。'}
              </p>
            </>
          )}
        </section>
      )}
      {!change && !reaffirm && error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {!!notes.length && (
        <section className="story-suggestions">
          <header>
            <h3>待核对的正文线索</h3>
            <Select
              aria-label="线索筛选"
              value={source}
              onChange={(e) => filterSource(e.target.value as typeof source)}
            >
              <option value="current">待取舍 {offered.length}</option>
              <option value="old">旧稿 {prior.length}</option>
              <option value="ignored">已搁置 {history.length}</option>
            </Select>
          </header>
          {!list.length && source === 'current' && prior.length > 0 && !query ? (
            <p>
              还有{' '}
              <button
                className="text-action"
                onClick={() => {
                  filterSource('old');
                  moreNotes(4);
                }}
              >
                {prior.length} 条旧稿线索
              </button>
              ，可对照现稿再决定。
            </p>
          ) : !list.length ? (
            <p>{query ? '这里没有匹配的线索。' : '这一组没有待处理的线索。'}</p>
          ) : (
            <p>选择要留下的内容，再核对是谁、何时、发生了什么。尚未记录的线索不会当作事实使用。</p>
          )}
          {list.slice(0, noteLimit).map((note) => (
            <article key={note.id}>
              <div>
                {note.subject && (
                  <b>
                    {note.category && STORY_GROUPS[note.category]} · {note.subject}
                    {note.when ? ' · ' + note.when : ''}
                  </b>
                )}
                <p>{note.observation}</p>
                {(note.sources ?? [{ filePath: note.path, quote: note.quote }]).map(({ filePath, quote }, i) =>
                  !note.current ? (
                    <blockquote key={i} className="source-archive">
                      <span>{chapterLabel(filePath)} · 来自旧稿</span>
                      <q>{quote}</q>
                    </blockquote>
                  ) : (
                    <button
                      key={i}
                      className="source-jump"
                      data-story-link={'note/' + note.id + '/' + i}
                      onClick={() =>
                        void locate(
                          'note/' + note.id + '/' + i,
                          filePath,
                          quote,
                          note.sources?.[i]?.hash ?? note.hash,
                          note.sources?.[i]?.start
                        )
                      }
                    >
                      {chapterLabel(filePath)} · <q>{quote}</q>
                      <ArrowUpRight size={14} />
                    </button>
                  )
                )}
              </div>
              <footer>
                {!note.current && !note.ignored && (
                  <button disabled={pending} onClick={() => start({ action: 'add', note })}>
                    对照现稿
                  </button>
                )}
                {note.current && !note.ignored && (
                  <button className="primary" onClick={() => start({ action: 'add', note })}>
                    核对并记录
                  </button>
                )}
                <button
                  disabled={pending}
                  onClick={() =>
                    void decide({
                      ...viewScope(project),
                      action: note.ignored ? 'reconsider' : 'ignore',
                      note: note.id,
                    })
                  }
                >
                  {note.ignored ? '放回' : '搁置'}
                </button>
              </footer>
            </article>
          ))}
          {list.length > noteLimit && (
            <button className="text-action" onClick={() => moreNotes(noteLimit + 12)}>
              更多线索
            </button>
          )}
        </section>
      )}
      <nav className="fact-filter" aria-label="故事记录筛选">
        {(['全部', '待回收', '需核对', ...groupKeys, '已停用'] as Section[]).map((key) => (
          <button
            key={key}
            aria-pressed={section === key}
            onClick={() => {
              choose(key);
              more(32);
            }}
          >
            {Object.hasOwn(STORY_GROUPS, key) ? STORY_GROUPS[key as StoryFact['category']] : key}{' '}
            <small>{getList(key).length}</small>
          </button>
        ))}
      </nav>
      {!limited && !runId && !!project.removedFacts?.length && (
        <details className="story-bin">
          <summary>记录回收站 · {project.removedFacts.length} 条</summary>
          <p className="muted">这些记录不再用作故事依据。原文、历史任务和版本记录仍保留。找回后先放在“已停用”里。</p>
          {project.removedFacts.map(item=><div key={item.deletion}>
            <span>{STORY_GROUPS[item.category]} · {item.subject}</span>
            <small>{new Date(item.at).toLocaleString()}</small>
            <button disabled={pending} onClick={()=>void decide({
              ...viewScope(project),action:'recover',id:item.id,deletion:item.deletion,
            })}>找回</button>
          </div>)}
        </details>
      )}
      {section === '待回收' && limited && (
        <p className="muted">
          仅统计已有依据的伏笔与承诺。以后才兑现的线索在这里仍待回收。请另核对没有记录、已改稿或只标了全书兑现的线索。
        </p>
      )}
      {byText && rows.length > 0 && <p className="muted">按最早一处原文排列。回忆和倒叙另看记录的故事时间。</p>}
      <div className="story-ledger">
        {rows.slice(0, limit).map((item, index) => {
          const appearance = appearances.get(item.id);
          const group =
            appearance &&
            (index === 0 || appearance.filePath !== appearances.get(rows[index - 1].id)?.filePath);
          return (
            <article key={item.id}>
              {group && (
                <h3 className="story-appearance">
                  {appearance.filePath ? chapterLabel(appearance.filePath) : '原文位置待核对'}
                </h3>
              )}
              <header>
                <strong>{item.subject}</strong>
                <span>{STORY_GROUPS[item.category]}</span>
                <span>{item.needsCheck ? '原句需重核' : item.status!=='deprecated' && item.evidence.some(s=>s.unversioned) ? '旧版含义待核对' : FACT_STATUS[item.status]}</span>
                {item.thread && <b>{threadLabel(item)}</b>}
                {item.when && <time>{item.when}</time>}
              </header>
              <p>{item.statement}</p>
              {(item.knownBy || item.unknownTo) && <p>{perspective(item)}</p>}
              {item.evidence.map((entry, i) => (
                <div key={i}>
                {entry.turn && <details>
                  <summary>{TURN_NAMES[entry.turn.kind]}之前 · {entry.turn.before.statement.slice(0, 52)}</summary>
                  <p>{entry.turn.before.statement}</p>
                  {entry.turn.before.when && <time>{entry.turn.before.when}</time>}
                  {perspective(entry.turn.before) && <p>{perspective(entry.turn.before)}</p>}
                </details>}
                <button
                  className="source-jump"
                  title={entry.filePath}
                  disabled={entry.sourceRemoved}
                  data-story-link={'fact/' + item.id + '/' + i}
                  onClick={() =>
                    void locate(
                      'fact/' + item.id + '/' + i,
                      entry.filePath,
                      entry.quote,
                      entry.hash,
                      entry.start
                    )
                  }
                >
                  {entry.sourceRemoved && '原稿已移走 · '}
                  {entry.turn ? TURN_NAMES[entry.turn.kind] + ' · ' : entry.purpose === 'payoff' ? '兑现处 · ' : ''}
                  {entry.hash && '原稿 ' + entry.hash.slice(0, 8) + ' · '}
                  {chapterLabel(entry.filePath)} · <q>{entry.quote}</q>
                  {!entry.sourceRemoved && <ArrowUpRight size={14} />}
                </button>
                </div>
              ))}
              {item.change && (
                <details>
                  <summary>上次调整</summary>
                  <p>{item.change.previous}</p>
                  <p>
                    {item.change.retcon ? '追溯修改 · ' : ''}
                    {item.change.reason}
                  </p>
                </details>
              )}
              <footer>
                {item.status !== 'deprecated' && onAnalyze && chapters.some((file) => file.bodyCharacters) && (
                  <button
                    disabled={limited && !hasTarget}
                    title="用本章与原文出处核对，先检查材料再开始"
                    onClick={() => onAnalyze(item, hasTarget ? target : undefined)}
                  >
                    核对这条线索
                  </button>
                )}
                {earlier.has(item.id) ? (
                  <button onClick={() => byChapter('')}>看全书再调整</button>
                ) : (
                  <>
                    {!limited && canReaffirm(item) && (
                      <button onClick={() => { fail(''); tell(''); compare(item); }}>对照各处原句</button>
                    )}
                    {item.status !== 'deprecated' && (
                      <button onClick={() => start({ action: 'edit', item })}>
                        {unchecked(item) ? '重新核对' : '编辑'}
                      </button>
                    )}
                    <button
                      onClick={() =>
                        start({ action: item.status === 'deprecated' ? 'restore' : 'deprecate', item })
                      }
                    >
                      {item.status === 'deprecated' ? '恢复' : '停用'}
                    </button>
                    {!limited && item.status==='deprecated' &&
                      <button disabled={pending} onClick={()=>void decide({
                        ...viewScope(project),action:'remove',id:item.id,updatedAt:item.updatedAt,
                      })}>移入记录回收站</button>}
                  </>
                )}
              </footer>
            </article>
          );
        })}
      </div>
      {rows.length > limit && (
        <button className="fact-load-more" onClick={() => more(limit + 32)}>
          再看 {Math.min(32, rows.length - limit)} 条
        </button>
      )}
      {!rows.length && (
        <section className="story-empty">
          <h3>
            {runId && !query && section === '全部'
              ? '这次还没有记录到故事资料'
              : query
              ? '没有找到相关记录'
              : section === '全部'
              ? '想记住什么？'
              : '这一组还没有记录'}
          </h3>
          <p>
            {runId && !query && section === '全部'
              ? notes.length
                ? '可从上面的线索中选择要保留的内容。'
                : '可以切换到全部记录，查看其他来源。'
              : query
              ? '换个关键词或看看其他分类。'
              : '人物刚知道的秘密、还未兑现的约定、一次时间跳跃，都可以记在这里。'}
          </p>
        </section>
      )}
      {reaffirm && <ReaffirmStory project={project} item={reaffirm} unsaved={unsavedChapter}
        pending={pending} error={error} decide={decide} close={() => { compare(undefined); fail(''); }} />}
      {change && (
        <StoryForm
          change={change}
          unsavedChapter={unsavedChapter}
          project={project}
          category={
            groupKeys.includes(section as StoryFact['category'])
              ? (section as StoryFact['category'])
              : undefined
          }
          pending={pending}
          close={() => {
            edit(undefined);
            fail('');
          }}
          onDecide={decide}
          error={error}
        />
      )}
    </div>
  );
}
