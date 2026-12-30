import { Select } from '../Select';
import { duration } from '../../lib/format';
import { crossedRevision, isOpeningExperiment, maySplitDelivery, wholeReading } from '../../shared/writing-study';
import { Disclosure } from '../Disclosure';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { baselineManifest, methodLabels, studyReading, seriesEligible, reuseDraft, openReading, type Method, type StudyApi, type StudyStatus } from '../../shared/writing-study';
import { ReadingRoom } from '../blind/ReadingRoom';
import { OpeningReading } from '../blind/OpeningReading';
import { openingBook } from '../../shared/opening-reading';
import { makeBook,type ReadingBook } from '../../shared/blind-book';
import { BatchPreview } from './BatchPreview';
import { SerialRun } from './SerialRun';
import { defaultSerialLength, draftMissing, maxSerialLength, splitEditLimit } from '../../shared/study-batches';
import { IdeaEntry } from './IdeaEntry';
import { JudgeControls,ModelReadings,SingleReadings } from './ModelReadings';
import { ReadingLedger } from './ReadingLedger';
import { AttemptView, BriefEditor, BriefView, Inbox, readingQuestions, stateLabel } from './StudyPages';
import './workshop.css';

function lastWriting(status: StudyStatus) {
  const rows = status.book?.items.flatMap(item => item.attempts.map(a=>({
    number: item.brief.number, method:a.method, started:a.started, model:a.model, effort:a.effort,
  }))) ?? [];
  const latest = rows.filter(a => Number.isFinite(Date.parse(a.started)))
    .sort((a,b) => Date.parse(b.started)-Date.parse(a.started))[0];
  if (!latest) return;
  const uniform = /^[\w.][\w.-]{0,79}$/.test(latest.model) &&
    rows.every(a=>a.model===latest.model && a.effort===latest.effort);
  return { ...latest, uniform };
}

export function Workshop({ api, workspace }: { api: StudyApi; workspace: ReactNode }) {
  const [pages, setPages] = useState<{ book: ReadingBook; quick: boolean }>();
  const [regular, setRegular] = useState(false);
  const [reveal, setReveal] = useState<string>();
  const [discussing, discuss] = useState(false);
  const [data, setData] = useState<StudyStatus>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [editing, setEditing] = useState(false);
  const [observer, setObserver] = useState(false);
  const [deliveryChoice, setDeliveryChoice] = useState<{ key: string; split: boolean }>();
  const [model, setModel] = useState('gpt-6-astra');
  const [effort, setEffort] = useState<'medium' | 'high'>('medium');
  const [number, setNumber] = useState('');
  const [exitAfter, setExitAfter] = useState<string>();
  const [method, setMethod] = useState<Method>();
  const [previous, showPrevious] = useState<ReturnType<typeof lastWriting>>();
  const opened = useRef('');
  const stamp = useRef(0);
  const receive = useCallback(async (read: () => Promise<StudyStatus>, monitor = false) => {
    const ticket = ++stamp.current;
    if (!monitor) setBusy(true);
    try {
      const next = await read();
      if (ticket !== stamp.current) return;
      if (next.book && opened.current !== next.book.id) {
        opened.current = next.book.id;
        const last = lastWriting(next);
        showPrevious(last);
        setNumber(last?.number ?? '');
        setMethod(last && next.available.includes(last.method) ? last.method : undefined);
        // Restore the location, never the activation or a pending request.
        if (last?.uniform) {
          setModel(last.model);
          setEffort(last.effort);
        }
        setObserver(false);
      }
      setData(next);
      setProblem('');
      if (!monitor) setEditing(!next.book);
    } catch (error) {
      if (ticket === stamp.current) setProblem((error as Error).message);
    } finally {
      if (ticket === stamp.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    void receive(() => api.state());
  }, [api, receive]);
  const { book, work, available = [] } = data ?? {};
  const prior = book && api.freeze && !work && baselineManifest(book);
  // Only the batch the operator is looking at may close this test window.
  // Electron still performs the normal busy check and safe shutdown.
  useEffect(() => {
    if (!exitAfter) return;
    if (problem || data?.warning || work?.stopping || regular || editing || discussing || pages ||
        (work && work.batchId !== exitAfter)) {
      setExitAfter(undefined);
      return;
    }
    if (work || busy) return;
    setExitAfter(undefined);
    if (book && data?.finishedBatch === exitAfter) window.close();
  }, [exitAfter, work, busy, data, problem, regular, editing, discussing, pages, book]);
  useEffect(() => {
    if (!work || busy || regular) return;
    const timer = window.setTimeout(() => void receive(() => api.state(book?.id), true), 2200);
    return () => clearTimeout(timer);
  }, [api, book?.id, busy, work, receive, regular]);
  if (pages) {
    const Reader = pages.quick ? OpeningReading : ReadingRoom;
    return <Reader book={pages.book} onExit={() => setPages(undefined)} />;
  }
  if (regular) return <>{workspace}</>;
  if (book && reveal === book.id && !work)
    return <ReadingLedger book={book} close={() => setReveal(undefined)} />;
  const visible = [
    ...new Set([
      ...available.filter(m => (m !== 'mapDraft' || book?.items[0].conversation) &&
        (m !== 'laterPreference' || book?.items.some(x=>x.brief.preference)) &&
        (!(wholeReading(m) || ['twoFutures', 'splitEdit'].includes(m)) || book?.items.some(x=>seriesEligible(x.brief,m))) &&
        (m !== 'revisit' || book?.items[0].brief.series)),
      ...(book?.items.flatMap((row) => row.attempts.map((attempt) => attempt.method)) ?? []),
    ]),
  ];
  const chosen = method && visible.includes(method) ? method : available[0];
  const archived = !available.includes(chosen);
  const item = book?.items.find((row) => row.brief.number === number) ?? book?.items[0];
  const stopped = data?.stoppedWriting;
  const has = (no: string) =>
    book?.items
      .find((row) => row.brief.number === no)
      ?.attempts.filter((attempt) => attempt.method === chosen) ?? [];
  const tried = item && has(item.brief.number);
  const retry = !!tried?.length && !tried.some((x) => x.state === 'completed');
  const canSplit = !!item && chosen !== 'splitEdit' && maySplitDelivery(item.brief,chosen);
  const previousTry = retry ? tried?.at(-1) : undefined;
  const splitKey = JSON.stringify([book?.id, chosen, item?.brief.number, previousTry?.id]);
  const held = retry && tried?.find(a => a.steps.some(s =>
    (s.stage === '初稿前段' || s.stage === '初稿') &&
    (s.task.state === 'completed' || s.task.state === 'kept' || s.hash || s.answerHash)));
  // A stopped batch may have been started from a different chapter. Restore
  // this attempt's choice even before its first fragment has arrived.
  const split = canSplit && (held ? !!held.splitDelivery :
    deliveryChoice?.key === splitKey ? deliveryChoice.split : !!previousTry?.splitDelivery);
  const retryLabel = held ? '沿用存稿继续本篇' : split || chosen === 'splitEdit' ? '分段重试本篇' :
    previousTry?.splitDelivery ? '改为一次交稿并重试' : '按原条件重试本篇';
  const remaining = book?.items.filter((x) => seriesEligible(x.brief,chosen) && !has(x.brief.number).length).slice(0,24).map((x) => x.brief.number) ?? [];
  const needsDraft = item && draftMissing(item, chosen, model, effort);
  const needed = !item?.brief.series && book?.items.find(x =>
    remaining.includes(x.brief.number) && draftMissing(x, chosen, model, effort));
  const start = (numbers: string[], again = false) => {
    if (!book || !chosen) return;
    void receive(() =>
      api.start({ id: book.id, method: chosen, numbers, model, effort, observer, retry: again,
        ...(split ? {splitDelivery:true} : {}) })
    );
  };
  const stop = (after: boolean) => {
    setExitAfter(undefined);
    void receive(async () => {
      await api.stop(after);
      return api.state(book?.id);
    });
  };
  const current = work?.id === book?.id && work && !work.judging
    ? book?.items.find(x => x.attempts.some(a => a.state === 'running'))
    : undefined;
  const active = current?.attempts.find(a => a.state === 'running');
  const ongoing = active?.steps.find(step => step.task.state === 'running')?.task;
  // The existing batch refresh also updates this clock. Don't time a reused or finished call.
  const elapsed = ongoing && !ongoing.endedAt ? Date.now() - Date.parse(ongoing.startedAt) : NaN;
  const disabled = !!work || busy;
  return (
    <main className="study">
      <div className="study-top">
        <strong>叙舟　/　试写与盲读</strong>
        <span>隔离验收 · 本机副本</span>
        {window.ideas && <button disabled={disabled || (editing && !!book)} onClick={()=>discuss(true)}>聊个想法</button>}
        <button
          disabled={disabled || (editing && !!book)}
          onClick={() => setRegular(true)}
          title="重启后可回到试写"
        >
          进入常规工作台
        </button>
      </div>
      <section className="study-body">
        <aside>
          <div className="study-row">
            <h2>试写集</h2>
            <button disabled={disabled || editing} onClick={() => setEditing(true)}>
              新建
            </button>
          </div>
          {!editing && book && (
            <>
              <Select
                disabled={disabled}
                aria-label="当前试写集"
                value={book.id}
                onChange={(e) => {
                  const id = e.target.value;
                  void receive(() => api.state(id));
                }}
              >
                {data?.books.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title}
                  </option>
                ))}
              </Select>
              <p>
                {book.items.length} 篇 · {methodLabels[chosen]}已完成{' '}
                {book.items.filter((x) => has(x.brief.number).some((a) => a.state === 'completed')).length} 篇
              </p>
              {previous && !work && !observer && <p><small>
                打开时定位到 {previous.number} · {methodLabels[previous.method]}。{previous.uniform ?
                  '已填入本集原有的模型和力度。' : '本集条件不一致，没有自动填入。'}请核对后开启审阅。
              </small></p>}
              {book.frozen && <p>已保留原版初稿和审改定稿。<br/>
                <small>原件摘要 {book.frozen.digest.slice(0,12)}</small></p>}
              {book.items.some(row => row.judgments?.length) && (
                <button disabled={disabled} onClick={() => setReveal(book.id)}>揭晓全组模型判断</button>
              )}
              {prior && <details key={book.id + '-freeze'}>
                <summary>把整组存稿留作原版对照</summary>
                <p>保留原始记录、所有中断和副本。现有两组稿件将列在原版下，只可查阅。以后再写初稿、审改计作另一版。此操作只做一次，不调用模型。</p>
                <button disabled={disabled} onClick={() => {
                  setMethod('frozenFinal');
                  void receive(() => api.freeze!(book.id, prior));
                }}>确认保留全部 {book.items.length} 篇原版</button>
              </details>}
              {(!book.items[0].brief.series || book.title.endsWith(' · 讨论原话')) && <Disclosure
                key={book.id}
                label={`原生对话证据 · 已核对 ${book.items.filter(x => x.native || x.conversation).length} 篇`}
              >
                <p>选入本机对话记录。按本组题意和资料摘要核对，只供对读，不写入作品。</p>
                {book.title.endsWith(' · 讨论原话') && <p>整本共创需先完成审改。逐轮核对作者输入，保留各章交稿。读者只看共同委托与原话、两边各自的前文。首章可另用摘记试写。</p>}
                <Inbox key={book.id} inbox={api.inbox} kind="native" disabled={disabled}
                  onSelect={text => void receive(() => api.attach(book.id, text))} />
                <input aria-label="选入原生对话证据" type="file" disabled={disabled} accept=".json" onChange={e=>{
                  const f=e.currentTarget.files?.[0];
                  e.currentTarget.value='';
                  if(f) void receive(async()=>{
                    if(f.size>4*1024*1024)throw Error('文件过大，请拆分记录。');
                    return api.attach(book.id,await f.text());
                  });
                }}/>
              </Disclosure>}
              <nav aria-label="试写篇目">
                {book.items.map((row) => {
                  const n = row.brief.number;
                  const a = has(n).at(-1);
                  return (
                    <button key={n} aria-current={item === row} onClick={() => setNumber(n)}>
                      <b>
                        {n}　{row.brief.title}
                      </b>
                      <small>{row === current && active && active.method !== chosen
                        ? '另一组进行中'
                        : a ? (readingQuestions(a).length ? '已读待核对' : stateLabel[a.state]) : '待试写'}</small>
                    </button>
                  );
                })}
              </nav>
            </>
          )}
          {editing && book && (
            <button disabled={disabled} onClick={() => setEditing(false)}>
              取消新建
            </button>
          )}
        </aside>
        <div className="study-paper">
          {(problem || data?.warning) && (
            <div role="alert" className="study-bad">
              {problem || data?.warning}
              {!problem && !editing && !work && stopped &&
                (item?.brief.number !== stopped.number || chosen !== stopped.method) && (
                <button disabled={busy} onClick={() => {
                  setNumber(stopped.number);
                  setMethod(stopped.method);
                }}>查看中断的 {stopped.number} · {methodLabels[stopped.method]}</button>
              )}
              <button onClick={() => void receive(() => api.state(book?.id), true)}>重读记录</button>
            </div>
          )}
          {editing ? (
            <BriefEditor
              inbox={api.inbox}
              creating={busy}
              onRegister={(title, raw) => {
                setNumber('');
                void receive(() => api.register(title, raw));
              }}
            />
          ) : (
            item &&
            book && (
              <>
                <section className="study-settings">
                  {item.brief.series && <p>连载第 {item.brief.series.chapter} 章 · {item.brief.series.common ? '共同前史 '+item.brief.series.common+' 章用「不另查前文」生成，随后各自续写。' : '只沿用本组前文，审改组独立写初稿。'} 单一方法默认最多 {defaultSerialLength} 章，可选到 {maxSerialLength} 章。多组对照按下面的请求预算执行。</p>}
                  <div className="study-row">
                    <strong>Codex CLI</strong>
                    <input
                      aria-label="试写模型"
                      disabled={disabled}
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                    />
                    <Select
                      aria-label="推理力度"
                      disabled={disabled}
                      value={effort}
                      onChange={(e) => setEffort(e.target.value === 'medium' ? 'medium' : 'high')}
                    >
                      <option value="medium">适中</option>
                      <option value="high">深入</option>
                    </Select>
                    <Select
                      aria-label="试写方法"
                      value={chosen}
                      disabled={disabled}
                      onChange={(e) => setMethod(e.target.value as Method)}
                    >
                      {visible.map((key) => (
                        <option key={key} value={key}>
                          {methodLabels[key]}
                          {!available.includes(key) && ' · 只读'}
                        </option>
                      ))}
                    </Select>
                    <label>
                      <input
                        type="checkbox"
                        disabled={disabled}
                        checked={observer}
                        onChange={(e) => setObserver(e.target.checked)}
                      />
                      开启随写审阅
                    </label>
                  </div>
                  {archived && !work ? (
                    <p>此组由冻结版本生成。可核对存稿与用量，不能用新版本重写。</p>
                  ) : work ? (
                    <div className="study-row" role="status">
                      <strong>
                        {work.judging || [
                          current && current.brief.number + '　' + current.brief.title,
                          active ? methodLabels[active.method] : work.method && methodLabels[work.method],
                          active?.stage,
                        ].filter(Boolean).join(' · ')} · 另有 {work.remaining} 项
                      </strong>
                      {Number.isFinite(elapsed) && elapsed >= 0 &&
                        <span aria-live="off">本步已用 {duration(elapsed / 1000)}</span>}
                      <button disabled={work.stopping} onClick={() => stop(true)}>
                        {work.stopping ? '正在收尾' : '本项后暂停'}
                      </button>
                      <button onClick={() => stop(false)}>立即停止</button>
                      {work.batchId && !work.stopping && !problem && !data?.warning && <label
                        title="仅本批，全部保存后退出。暂停、中断或记录异常时保留窗口。">
                        <input type="checkbox" disabled={busy} checked={exitAfter === work.batchId}
                          onChange={e => setExitAfter(e.target.checked ? work.batchId : undefined)} />
                        本批完成后退出试写版
                      </label>}
                    </div>
                  ) : (
                    <>
                      <p>
                        {wholeReading(chosen)
                          ? (chosen === 'laterPreference'
                              ? '初稿不附当章单列的本书偏好，自修和试读时才附。要求、资料和前文中的话仍从头可见。'
                              : '') +
                            '只用于分线连载。每章初写、自修和独立试读都附本组全部前文。只存两稿，试读只看定稿，意见留给你。每章最多 3 次请求。整套原材料超过 22 万字符会停下，不会略去早期章节。'
                          : chosen === 'splitEdit'
                          ? '独立续章。分两次写成一份初稿，再通读整章、按需试改与复核，每篇最多 ' + splitEditLimit + ' 次请求。前段留存，不能重抽。只选有 1 至 9 篇前文、连同资料不超过 2.4 万字符且没有待改原稿的接写题。'
                          : chosen === 'traceLookup'
                          ? '先看前文线索再查找原句，每篇补读一次、写作一次。'
                          : chosen === 'mapDraft'
                          ? '只写首章一次。与讨论原话采用同一组作者输入和原始要求，搭档的回答只附摘记。'
                          : chosen === 'afterward'
                          ? '独立开篇一次。只请写手想一想眼前的事后来会让谁改主意，按原委托写这一章。'
                          : isOpeningExperiment(chosen)
                          ? '仅限独立开篇，最多四次请求。' + ({
                              rehearsal: '先比较不同走法、试写关键片段，再写整章。试读意见另存。',
                              duet: '两份同题独立初稿，匿名选出主稿并酌情吸收另一稿长处，有改动时复核取舍，否则试读。',
                              improvise: '从人物处境即兴写作，读完一封读者来信再自由重写。改过则另作复核。',
                              offstage: '先想象一个人开篇以前的一件事。只给写初稿的人看，写完照常通读自修、独立复核。',
                              sceneStart: '先写开头一场戏，从它停下的地方接着写完这章。两段合成初稿后，整章通读自修、独立复核。',
                              openSelf: '与通用深写用同样的委托，各自起稿。直接通读自修，再独立复核两稿。',
                            })[chosen]
                          : chosen === 'E' && !reuseDraft(item.brief)
                          ? '先依本组前文创作一稿，再试读并按需试改与复核。每章 2 至 4 次请求。'
                          : chosen === 'E'
                          ? '核对同条件初稿，另存副本试读。开篇只读正文，有资料时兼查衔接。允许把有依据的意见送改一次，再匿名复核两稿。新增 1 至 3 次请求。'
                          : chosen === 'revisit'
                          ? '只另存当前章。先回查现稿尚未解决的意见，可试改一次，改后匿名复核。共 1 至 3 次。保留原审改和后续各章，不改变续写依据。'
                          : chosen === 'generalSelf'
                          ? '用通用深写的原始初稿，交给叙舟通读自修一次并独立复核。另存，新增 2 次请求。'
                          : chosen === 'assistantEdited'
                          ? '用助手初稿，交给通用写手通读，可以不改。改后独立复核。另存，新增 1 至 3 次请求。'
                          : chosen === 'freeEdit'
                          ? '仅限独立篇。核对同一份助手初稿，在新副本上通读后自行改稿一次，无需先列问题。改过则匿名复核，未改则独立读现稿。新增 2 次请求。'
                          : chosen === 'sketchEdit'
                          ? '仅限独立篇。编辑读完同一份助手初稿，可另写一小段供参考。写手看过再通读自修，改过则匿名复核。保留原稿和编辑的信。新增 2 至 3 次请求。'
                          : chosen === 'arcEdit'
                          ? '仅限独立篇。搭档读同一份助手初稿，聊聊读到前后两处时的期待和感受。写手自行取舍，改过则匿名复核。保留原稿和来信。新增 2 至 3 次请求。'
                          : chosen === 'twoFutures'
                          ? '只读第一章和只读最近两章，分别试想一段以后会发生的事。两段都可以舍弃。整章写完后独立通读，意见另存。每篇四次请求。'
                          : chosen === 'B'
                          ? '通用模型读授权资料、写作、自查。必要时试改一次，匿名复核后取舍。每篇 2 至 4 次请求。'
                          : chosen === 'A'
                            ? '仅发送当前原稿、选段和要求，直接写作一次。'
                            : '每篇一次写作，初稿不送改。当前稿件和所选参考资料将发送给上述模型。'}{' '}
                        随写提醒在本机执行，模型调用可能消耗额度。
                        {(chosen === 'traceLookup' || (!!item.brief.series && ['D','E'].includes(chosen))) &&
                          ' 追查变化时，补读会先从授权前文中浏览最多一千五百字符，再选最多六千字符原文。'}
                        {!crossedRevision(chosen) && !isOpeningExperiment(chosen) && !wholeReading(chosen) && !['A', 'noLookup', 'freeEdit', 'sketchEdit', 'revisit', 'mapDraft','traceLookup', 'splitEdit'].includes(chosen) && (chosen!=='E'|| !reuseDraft(item.brief)) && book.items.some(x=>studyReading(x.brief).ask || (x.brief.series?.chapter??0)>1) &&
                          ' 续写满十篇前文或资料超过 2.4 万字符时，授权查阅本题全部前文，另用一次请求补读，超长资料只附节选。'}
                      </p>
                      {canSplit && <div className="study-row">
                        <label><input type="checkbox" aria-label="分两次交一份初稿" checked={split}
                          disabled={busy || !!held} onChange={e=>setDeliveryChoice({key:splitKey, split:e.target.checked})} />
                          分两次交一份初稿</label>
                        <small>{held ? '已收到文字，沿用原来的交稿方式。' :
                          '长章等不到回复时可试。每章多一次请求，接完再读整章。前段留存，不能重抽。'}</small>
                      </div>}
                      <div className="study-row">
                        <button
                          className="study-main"
                          disabled={busy || !observer || needsDraft || !seriesEligible(item.brief,chosen) || (!!tried?.length && !retry) ||
                            (chosen === 'revisit' && !openReading(item,model,effort))}
                          onClick={() => start([item.brief.number], retry)}
                        >
                          {needsDraft ? (crossedRevision(chosen)?'请先核对两份同条件的独立开篇':'请先用相同条件完成本篇助手初稿') : retry ?
                            retryLabel : chosen === 'revisit' ?
                            openReading(item,model,effort) ? '另存并复查本章' : '请选同条件下有待核对处的存稿' : '试写本篇'} · {item.brief.number}
                        </button>
                        {chosen !== 'revisit' && (item.brief.series ? (
                          <SerialRun key={book.id + '/' + chosen} book={book} method={chosen} splitDelivery={split}
                            model={model} effort={effort} disabled={busy || !observer} start={start} />
                        ) : <button
                          disabled={busy || !observer || !remaining.length || !!needed}
                          onClick={() => start(remaining)}
                        >
                          {needed ? '整批还缺 ' + needed.brief.number + ' 的同条件初稿'
                            : chosen === 'splitEdit' ? '只续写符合条件的 ' + remaining.length + ' 篇 · 最多 ' + remaining.length * splitEditLimit + ' 次请求'
                            : '依次试写未写的 ' + remaining.length + ' 篇'}
                        </button>)}
                      </div>
                    </>
                  )}
                </section>
                <div className="study-scroll" key={book.id + item.brief.number}>
                  {!work && <BatchPreview book={book} model={model} effort={effort} disabled={busy||!observer} run={plan=>void receive(()=>api.combine(plan))}/>}
                  {!work && <JudgeControls book={book} item={item} model={model} effort={effort} disabled={busy||!observer} onRead={(key, quick = false) => {
                    try {
                      setPages({ book: quick ? openingBook(item, key) : makeBook(book, key), quick });
                      setProblem('');
                    } catch (e) {
                      setProblem((e as Error).message);
                    }
                  }} onJudge={plan=>void receive(()=>api.judge(plan))}/>}
                  <ModelReadings item={item}/>
                  <SingleReadings item={item}/>
                  <BriefView item={item} />
                  {chosen === 'E' && available.includes('revisit') && openReading(item,model,effort) &&
                    <button disabled={busy} onClick={()=>setMethod('revisit')}>
                      {item.attempts.some(a=>a.method==='revisit') ? '查看另存的复查' : '准备另存复查 · 现稿仍有疑问'}
                    </button>}
                  {chosen === 'revisit' && !item.attempts.some(a => a.method === 'revisit') &&
                    openReading(item,model,effort)?.reviewBoth &&
                    <p>先前的试改没有采用。这次会一起核对保留稿的原意见和比较时的疑问，另存结果，原连载不动。</p>}
                  {chosen === 'revisit' &&
                    <button disabled={busy} onClick={()=>setMethod('E')}>回看原存稿与疑问</button>}
                  {item.conversation && <Disclosure label="连续共创 · 已核对逐轮输入与本章答复">
                    <p>本机讨论版本 {item.conversation.discussionHash.slice(0,12)}</p>
                    {item.conversation.requests.map((r,i)=><p key={i}>{r}</p>)}
                    {item.conversation.map && <details><summary>对照首章使用的摘记</summary><p>{item.conversation.map}</p></details>}
                    <p>原生第 {item.conversation.ordinal} 章 · {item.conversation.turn.hash.slice(0,12)}</p>
                    <p>{item.conversation.turn.text}</p>
                  </Disclosure>}
                  {item.native && <Disclosure label={item.native.lookup ? '原生对话 · 已核对查阅回执和两次交稿' : '原生对话 · 已核对两轮答复'}>
                    {item.native.lookup && (
                      <Disclosure label={'查阅答复 · 可用前文 ' + item.native.lookup.history.length + ' 章'}>
                        <p>已对照每章内容与顺序。能查阅不代表实际读过。查阅答复不会作为小说交给读者。</p>
                        <article>{item.native.lookup.turn.text}</article>
                      </Disclosure>
                    )}
                    {item.native.turns.map((x, k) => (
                      <Disclosure key={x.id} label={`${k ? '自主修订' : '首次交稿'} · ${x.model} · ${x.effort} · ${x.hash.slice(0,12)}`}>
                        <article>{x.text}</article>
                      </Disclosure>
                    ))}
                  </Disclosure>}
                  {[...item.attempts]
                    .reverse()
                    .filter((a) => a.method === chosen)
                    .map((a) => (
                      <AttemptView key={a.id} attempt={a} brief={item.brief} />
                    ))}
                </div>
              </>
            )
          )}
        </div>
      </section>
      {discussing && window.ideas && <IdeaEntry api={api} ideas={window.ideas}
        defaultModel={model} defaultEffort={effort} close={()=>discuss(false)}
        onDone={(next,m,e)=>{
          ++stamp.current;
          opened.current=next.book?.id ?? '';
          showPrevious(undefined);setObserver(false);
          setModel(m);setEffort(e);setData(next);setNumber('');setProblem('');setEditing(false);
        }}/>}
    </main>
  );
}
