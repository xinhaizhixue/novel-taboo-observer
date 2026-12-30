import { readingNotes } from '../../shared/study-memory';
import { writerOutputLabels } from '../../shared/creative-actions';
import { useMemo, useRef, useState } from 'react';
import { firstModelMarker, markerWarning } from '../../shared/model-markers';
import { revisionReading } from '../../shared/reading-votes';
import { questionAddresses } from '../../shared/reading-addresses';
import { completeUsage, stepUsage } from '../../shared/task-usage';
import { RevisionEvidence, revisionQuotes } from '../RevisionEvidence';
import { CheckQuestion, ReadCitations } from '../TrialReadingNote';
import { Disclosure } from '../Disclosure';
import {
  unassignedReading,
  wholeReading,
  methodLabels, parseBriefs, studyFrame, type StudyApi, type StudyAttempt, type StudyItem, type StudyStep, type WritingBrief,
} from '../../shared/writing-study';
import { hanCharacters, manuscriptCharacters, manuscriptSize, nonSpaceCharacters } from '../../shared/manuscript';

export const stateLabel: Record<StudyAttempt['state'], string> = {
  completed: '已完成',
  running: '进行中',
  interrupted: '中断待核对',
  failed: '失败',
  cancelled: '已停止',
};
export function Inbox({ inbox, kind, disabled, onSelect }: {
  inbox: StudyApi['inbox'];
  kind: 'brief' | 'native';
  disabled: boolean;
  onSelect(text: string, name: string): void;
}) {
  const [files, setFiles] = useState<{ folder: string; names: string[] }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  if (!inbox) return null;
  const open = async (name?: string) => {
    setError('');
    setLoading(true);
    try {
      const response = await inbox(kind, name);
      if ('names' in response) setFiles(response);
      else if (name) onSelect(response.text, name);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  return <div>
    <button disabled={disabled || loading} onClick={() => void open()}>{files ? '刷新待选材料' : '查看本机待选材料'}</button>
    {files && <>
      <p>{files.folder} · {kind === 'brief' ? '纯文本 .txt，选入后先预览' : '对话回执 .json，选入后核对来源'}</p>
      {files.names.length === 0 && <p>还没有可选的文件。</p>}
      {files.names.map(name => <button key={name} disabled={disabled || loading}
        onClick={() => void open(name)}>{kind === 'brief' ? '预览 ' : '核对回执 '}{name}</button>)}
    </>}
    {error && <p role="alert" className="study-bad">{error}</p>}
  </div>;
}

export function BriefEditor({
  creating,
  onRegister,
  inbox,
}: {
  creating: boolean;
  onRegister: (title: string, raw: string) => void;
  inbox?: StudyApi['inbox'];
}) {
  const [title, setTitle] = useState('');
  const [raw, setRaw] = useState('');
  const [loading, setLoading] = useState(false);
  const [fileError, setFileError] = useState('');
  const [source, setSource] = useState('');
  function preview(text: string, name: string) {
    parseBriefs(text);
    setRaw(previous => previous || text);
    setFileError('');
    setSource(name);
    setTitle(previous => previous || name?.replace(/\.[^.]+$/, '') || '');
  }
  async function importText(file: File) {
    setLoading(true);
    setFileError('');
    try {
      if (file.size > 2_400_000) throw Error('文件过大，请分批选入。');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      preview(text, file.name);
    } catch (error) {
      setFileError(error instanceof TypeError ? '请选入 UTF-8 纯文本。' : (error as Error).message);
    } finally {
      setLoading(false);
    }
  }
  let confirmation = '',
    invalid = '';
  if (raw) {
    try {
      const entries = parseBriefs(raw);
      confirmation = entries.length + ' 篇 · ' + entries.map((x) => x.number + ' ' + x.title +
        (x.history.length ? '（前文 ' + x.history.length + ' 章）' : '')).join('、');
    } catch (e) {
      invalid = String((e as Error).message);
    }
  }
  return (
    <section className="study-entry">
      <h1>留一份共同的起稿</h1>
      <p>每次试写都会用独立副本。封存后仍可查看原稿和资料，修改要求请另存一批。</p>
      <details>
        <summary>可选的本书偏好和原句依据</summary>
        <p>【本书偏好】填已确认的写法。原句记录可重复，分三行写，时点与人名可以不填。</p>
        <pre>{'【原句记录】前文序号｜分类｜对象｜时点｜知情人｜不知情人\n对应前文中的原句\n确认的说明'}</pre>
        <p>可用分类包括人物、关系、知情范围、情绪与余波、伏笔、声音与文风。通用深写也会读到这些资料。</p>
      </details>
      <label>
        试写名称
        <input placeholder="给这一批起个名字" value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      {!raw && <label>
        从本机选入题目和前文（可选，UTF-8 纯文本）
        <input type="file" accept=".txt,.md" disabled={loading || creating} onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file) void importText(file);
        }} />
      </label>}
      {!raw && <Inbox inbox={inbox} kind="brief" disabled={loading || creating} onSelect={preview} />}
      {source && <p>选入 {source} · {raw.length.toLocaleString()} 字符</p>}
      {fileError && <div role="alert" className="study-bad">{fileError}</div>}
      <label>
        题目和作品资料
        <textarea
          disabled={loading || creating}
          spellCheck={false}
          value={raw}
          onChange={(e) => { setFileError(''); setSource(''); setRaw(e.target.value); }}
          placeholder={
            '【试写】01 书名\n【要求】你想让读者经历什么？\n【资料】人物、世界和作者约定（可选）\n【前文】每章一段，可重复\n【原稿】要接着写或修改的正文（可选）'
          }
        />
      </label>
      <p>
        默认接写。另起一行加【写法】可选重写、对白、润色、扩写或压缩。加【选段】可将修改限制在原稿中一处。下一篇同样从【试写】开始。
      </p>
      <p>
        若要连载，先单独写一行【连载】分线，再按顺序列出各章要求。若要共用开头，可改为【连载】共同前史 10（数字为共用章数）。
      </p>
      <p aria-live="polite" className={invalid ? 'study-bad' : ''}>
        {invalid || confirmation}
      </p>
      <button
        className="study-main"
        disabled={loading || creating || !confirmation || !title.trim()}
        onClick={() => onRegister(title, raw)}
      >
        核对并封存在本机
      </button>{' '}
      此步不调用模型
    </section>
  );
}

export function BriefView({ item }: { item: StudyItem }) {
  const { brief, hash } = item;
  return (
    <header>
      <h1>{brief.title}</h1>
      <p className="study-intent">{brief.intent}</p>
      <details>
        <summary>
          查看共同资料 · 前文 {brief.series?brief.series.chapter-1:brief.history.length} 章 · 起稿 {manuscriptCharacters(brief.manuscript)} 字 ·{' '}
          {hash.slice(0, 12)}
        </summary>
        {brief.references && (
          <p>
            作品资料
            <br />
            {brief.references}
          </p>
        )}
        {brief.preference && <p>本书偏好 · {brief.preference}</p>}
        {readingNotes(brief.memories, brief.history).map((text, i) => (
          <article key={i}>{text}</article>
        ))}
        {brief.history.map((text, i) => (
          <details key={i}>
            <summary>第 {i + 1} 章</summary>
            <article>{text}</article>
          </details>
        ))}
        {brief.manuscript && <article>{brief.manuscript}</article>}
        {brief.selection && (
          <p>
            只改所选文字
            <br />
            {brief.selection}
          </p>
        )}
        <small>封存摘要 {hash}</small>
      </details>
    </header>
  );
}
function savedLength(brief: WritingBrief, text: string) {
  const { count, han } = manuscriptSize(text);
  const whole = `已保存 ${count} 字 · ${han} 汉字`;
  if (!brief.selection && (brief.mode !== 'continue' || !brief.manuscript)) return whole;
  const frame = studyFrame(brief, text);
  if (!frame) return whole + ' · 未定位本次范围';
  const part = text.slice(frame.start, frame.end);
  const label = brief.selection ? '改后选段' : '接写部分';
  return `${whole} · ${label} ${nonSpaceCharacters(part)} 字 · ${hanCharacters(part)} 汉字`;
}

function StepNotes({ step, attempt }: { step: StudyStep; attempt: StudyAttempt }) {
  if ((attempt.splitDelivery || attempt.method==='sceneStart') && step.stage==='初稿前段' && step.task.state==='completed') {
    const part=step.explanation?.trim() || step.answer?.trim();
    if (!part) return <p>未找到这次收到的前段，请核对原始记录。</p>;
    return <>
      <p>只看前段 · {hanCharacters(part)} 汉字 · {step.inherited ? '沿用上次收到的文字' : '不单独交稿'}</p>
      <article aria-label="初稿前段（仅此部分）">
        {studyParagraphs(part,undefined,()=>{})}
      </article>
    </>;
  }
  if (!step.comparison) {
    // Keep the full report in its original order. Surface pending passages
    // separately only when the saved headings agree with the recorded count.
    const todo = step.issues && step.issues.total - step.issues.accepted;
    const paragraphs = step.issues && step.explanation ? step.explanation.split(/\n\n/u) : [];
    const pending = paragraphs.filter((part) => part.startsWith('留给作者 · '));
    return step.explanation ? (
      <>
        {!!todo && pending.length === todo && (
          <section className="study-questions" aria-label="未送改的意见">
            <strong>{step.reviewedHash && step.reviewedHash === attempt.finalHash ? '现稿待核对' : '请对照现稿再判断'}</strong>
            {pending.map((text, i) => <article key={i}>
              {text.split('\n').map((line, j) => <p key={j}>{line}</p>)}
            </article>)}
          </section>
        )}
        <Disclosure label="查看本轮说明" defaultOpen={!step.text}>
          {paragraphs.length ? paragraphs.map((text, i) => <p key={i}>{text}</p>) : <p>{step.explanation}</p>}
        </Disclosure>
      </>
    ) : null;
  }
  const { vote, contender, adopt, original, candidate } = step.comparison;
  const { preference, decision, concern } = revisionReading(vote.choice, contender, adopt, vote.risk);
  const expected = adopt ? candidate : original;
  const checked = attempt.state === 'completed' && step.task.state === 'completed' &&
    expected && attempt.finalHash === expected && step.reviewedHash === expected;
  const text = (hash: string) => attempt.steps.find(item => item.hash === hash &&
    item.text && item.task.state === 'completed')?.text;
  const before = checked && text(original);
  const after = checked && text(candidate);
  return (
    <section aria-label="两稿复核意见">
      {attempt.method === 'duet' && <p>这里的原稿为两份候选中选出的主稿，摘要 {original.slice(0,12)}。</p>}
      <h3>独立比较 · {preference} · {checked ? decision : '存稿待核对'}</h3>
      <RevisionEvidence vote={vote} contender={contender} concern={concern} />
      {before && after && <ReadCitations original={before} candidate={after} {...revisionQuotes(vote, contender)} />}
      {before && after && vote.risk && <CheckQuestion original={before} candidate={after} question={vote.risk}
        comparison={usesPassages(step.task.promptVersion) ? { contender, adopt, workshop: true } : undefined} />}
    </section>
  );
}

const usesPassages = (version?: string) => version === 'choose-2' || version === 'choose-3';

export function readingQuestions(attempt: StudyAttempt) {
  if (attempt.state !== 'completed' || !attempt.finalHash) return [];
  return attempt.steps.flatMap(({ task, reviewedHash, issues, comparison }, index) => {
    if (!reviewedHash || task.state !== 'completed') return [];
    const result: { index: number; question: string }[] = [];
    if (issues && issues.total > issues.accepted) {
      const version = reviewedHash === attempt.finalHash ? '现稿' : '先前一稿';
      result.push({ index, question: version + '有 ' + (issues.total - issues.accepted) + ' 处意见未送改，请看依据。' });
    }
    const risk = comparison?.vote.risk.trim();
    if (comparison && risk && reviewedHash === attempt.finalHash &&
        reviewedHash === (comparison.adopt ? comparison.candidate : comparison.original)) {
      const addresses = usesPassages(task.promptVersion) ? questionAddresses(risk, comparison.contender) : [];
      const kept = comparison.adopt ? '试改' : '原稿';
      const other = [...new Set(addresses.filter(a => a.draft !== kept).map(a => a.id))];
      const hint = other.length ? '（' + other.join('、') + ' 指向未采用的' +
        (comparison.adopt ? '原稿' : '试改') + '，请核对存稿）' : '';
      result.push({ index, question: '比较两稿时留下的问题' + hint + ' · ' + risk });
    }
    return result;
  });
}

// Reconcile the ambiguous label on older, sealed attempts without rewriting the record.
function readingStage(attempt: StudyAttempt) {
  if (attempt.state !== 'completed' || attempt.stage !== '已读现稿，没有送改的意见') return attempt.stage;
  const last = attempt.steps.at(-1);
  return last?.task.state === 'completed' && last.reviewedHash && last.reviewedHash === attempt.finalHash &&
    last.issues?.accepted === 0 ? unassignedReading(last.issues.total) : '请核对审阅记录';
}

export function AttemptView({ attempt, brief }: { attempt: StudyAttempt; brief: WritingBrief }) {
  // A lookup can precede the first text, and a later decision can retain
  // either draft. Follow the saved version until the reader opens a page.
  const [opened, setOpened] = useState<number>();
  const saved = wholeReading(attempt.method)
    ? attempt.steps.findIndex(s => s.stage === '自行定稿' && s.hash && s.hash === attempt.finalHash)
    : attempt.steps.findIndex(s => s.text && s.hash && s.hash === attempt.finalHash);
  const which = opened ?? Math.max(0, saved);
  const show = opened !== undefined;
  const chosen = attempt.steps[which];
  const active = attempt.state==='running' && chosen?.task.state==='running';
  const perStep = chosen?.task.calls?.some(c=>c.usage);
  const received = chosen && (perStep ? completeUsage(chosen.task) : chosen.task.usage);
  const stepState = chosen?.task.state==='running' && !active ? '未收到终态' :
    chosen?.task.state==='completed' ? chosen.stage==='初稿前段' ? '收到前段' : '已交付' :
      chosen?.task.state==='running' ? '进行中' : chosen?.task.state;
  const questions = readingQuestions(attempt);
  const flagged = useMemo(() => {
    const seen = new Set<string>();
    return attempt.steps.flatMap(({ hash, text, stage }, index) => {
      if (!text || !hash || seen.has(hash)) return [];
      seen.add(hash);
      const marker = firstModelMarker(text);
      return marker ? [{ index, hash, stage, marker }] : [];
    });
  }, [attempt.steps]);
  const marker = flagged.find(entry => entry.hash === chosen?.hash)?.marker;
  const jump = useRef(false);
  const currentMark = useRef<HTMLElement | null>(null);
  const focusMark = (element: HTMLElement | null) => {
    currentMark.current = element;
    if (!element || !jump.current) return;
    jump.current = false;
    element.focus({ preventScroll: true });
    element.scrollIntoView?.({ block: 'center' });
  };
  return (
    <section className="study-attempt">
      <h2>
        {methodLabels[attempt.method]} · {stateLabel[attempt.state]}
      </h2>
      {(attempt.splitDelivery || attempt.method==='sceneStart') && <p>分两次交一份初稿 · {attempt.steps.some(s=>s.stage==='初稿' && s.hash)
        ? '已接成整章' : '前段不计作整章'}</p>}
      <p>
        {attempt.model} · {attempt.effort === 'medium' ? '推理适中' : '深入推理'} · {attempt.state!=='running' && attempt.state!=='completed' && '最后记录 · '}{readingStage(attempt)} ·{' '}
        {new Date(attempt.started).toLocaleTimeString()}
      </p>
      {attempt.priorChapters && attempt.priorChapters.length > 0 && (
        <details><summary>已核实沿用的 {attempt.priorChapters.length} 章</summary>
          {attempt.priorChapters.map(x=><p key={x.number}>{x.number}　{methodLabels[x.method]} · {x.hash.slice(0,12)}</p>)}
        </details>
      )}
      {attempt.problem && (
        <p role="alert" className="study-bad">
          {attempt.problem}
        </p>
      )}
      {attempt.finalHash && (
        <p>
          本轮存稿 {attempt.finalHash.slice(0, 12)} ·{' '}
          {attempt.steps.some((s) => s.task.state === 'completed' && s.reviewedHash === attempt.finalHash)
            ? '已核对现稿阅读'
            : '未做模型审读'}
        </p>
      )}
      {flagged.map(({ hash, index, stage }) => (
        <p role="alert" className="study-bad" key={hash}>
          {!attempt.finalHash ? stage : hash === attempt.finalHash ? '本轮存稿' : '未入选的' + stage}
          {markerWarning}。保留原始记录。
          <button onClick={() => {
            jump.current = true;
            if (opened === index) focusMark(currentMark.current);
            else setOpened(index);
          }}>核对{stage}</button>
        </p>
      ))}
      {questions.length > 0 && (
        <section aria-label="等你核对" className="study-questions">
          <strong>等你核对</strong>
          {questions.map(({ index, question }) => (
            <p key={index}>
              {question}
              <button type="button" onClick={() => setOpened(index)}>
                查看{attempt.steps[index].stage}的依据
              </button>
            </p>
          ))}
        </section>
      )}
      {attempt.steps.length > 1 && (
        <div className="study-row">
          {attempt.steps.map((step, i) => (
            <button
              key={i}
              aria-pressed={i === which}
              onClick={() => setOpened(i)}
            >
              {step.stage}
              {step.hash && step.hash === attempt.finalHash
                ? wholeReading(attempt.method) && i !== saved ? ' · 与定稿相同' : ' · 存稿'
                : ''}
            </button>
          ))}
        </div>
      )}
      {chosen && (
        <div key={chosen.task.id}>
          <p className="study-receipt" title="本章字数含标点，略去章题、批注和空白。汉字另计。局部改稿按选段内的实文统计。">
            {chosen.stage} · {stepState}{' '}
            {chosen.text && ' · ' + savedLength(brief, chosen.text)}
            {chosen.hash && ' · ' + chosen.hash.slice(0, 12)}
          </p>
          <details>
            <summary>本轮材料与用量 · {chosen.task.calls?.length ?? 0} 次请求</summary>
            <p>
              {chosen.task.id} · {chosen.task.promptVersion} · {chosen.task.appliedSkills?.join('、')}
            </p>
            {chosen.task.writerFormat && <p>{writerOutputLabels[chosen.task.writerFormat]}</p>}
            {chosen.task.historyReading && <p>查找前文 · {chosen.task.historyReading.terms.join('、') || '未点词句'}
              {chosen.task.historyReading.chapters.length > 0 && ' · 指定目录第 ' + chosen.task.historyReading.chapters.join('、') + ' 篇'}
              {!!chosen.task.historyReading.skippedTerms?.length && ' · 未单独查找单字“' + chosen.task.historyReading.skippedTerms.join('”“') + '”'}
              {chosen.task.historyReading.previews && ' · 先浏览 ' + chosen.task.historyReading.previews.length + ' 处'}
              {' · 补读 ' + chosen.task.historyReading.pages.length + ' 处'}
            </p>}
            {chosen.task.calls?.map((call) => (
              <p key={call.startedAt}>
                {call.phase} · {call.promptCharacters} 字符 ·{' '}
                {call.endedAt
                  ? ((Date.parse(call.endedAt) - Date.parse(call.startedAt)) / 1000).toFixed(1) + ' 秒'
                  : active ? '等待中' : '无结束记录'}
                {(chosen.task.calls?.length ?? 0) > 1 && stepUsage(call)}
              </p>
            ))}
            {chosen.task.calls?.some(c=>!c.endedAt||!c.metered) && <p>下列用量只计已有计量回执的请求。</p>}
            {chosen.task.calls?.every(c=>c.endedAt && c.metered) && perStep && !received &&
              <p>分步回执不全或不一致，无法确认本轮总数。</p>}
            <p>
              {received
                ? '已回传合计 · 输入 ' +
                  received.inputTokens +
                  ' · 其中缓存 ' +
                  received.cachedTokens +
                  ' · 输出 ' +
                  received.outputTokens +
                  ' 词元'
                : perStep ? '仅列各步已回传的用量' : '用量未返回'}
            </p>
            {chosen.task.materialSummary?.map((m, i) => (
              <p key={i}>
                {m.title} · {m.source} · {m.characters} 字符 {m.truncated ? '节选' : ''}{' '}
                {m.hash?.slice(0, 12)}
              </p>
            ))}
            {chosen.task.contextGaps?.map((gap, i) => (
              <p key={i}>{gap}</p>
            ))}
            {chosen.copy && <p>独立作品 {chosen.copy}</p>}
            {chosen.task.promptDigest && <p>写作请求摘要 {chosen.task.promptDigest}</p>}
            {chosen.hash && <p>保存摘要 {chosen.hash}</p>}
          </details>
          {chosen.inherited && <p>沿用已保存结果 · {chosen.inherited}</p>}
          {chosen.issues && <p>共 {chosen.issues.total} 处意见 · 送改 {chosen.issues.accepted} 处</p>}
          {chosen.reviewedHash && <p>审阅版本 {chosen.reviewedHash.slice(0, 12)}</p>}
          {show && chosen.text && chosen.hash && attempt.finalHash && chosen.hash !== attempt.finalHash && (
            <p role="status">当前查看的正文与本轮存稿不同。可在上方选带有“存稿”的步骤。</p>
          )}
          <button aria-expanded={show} onClick={() => setOpened(show ? undefined : which)}>
            {show ? '收起全文与意见' : '阅读全文与意见'}
          </button>
          {show && (
            <>
              {chosen.rejected && (
                <details>
                  <summary>未通过核对的回复 · {chosen.rejected.characters} 字符，未作正文</summary>
                  <p>回复摘要 {chosen.rejected.hash}</p>
                  <pre>{chosen.rejected.text ?? '回复过长，只保留长度和摘要。'}</pre>
                </details>
              )}
              {chosen.localHints && (
                <p>
                  本机提醒 {chosen.localHints.length} 处。仅查文字标记。{chosen.localHints.join(' · ')}
                </p>
              )}
              <StepNotes step={chosen} attempt={attempt} />
              {chosen.text && (
                <article aria-label={chosen.stage + '正文'}>
                  {studyParagraphs(chosen.text, marker, focusMark)}
                </article>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function studyParagraphs(text: string, marker: RegExpExecArray | undefined, focus: (el: HTMLElement | null) => void) {
  let offset = 0;
  return text.split(/(?<=\n)/u).map((line, i) => {
    const at = (marker?.index ?? -1) - offset;
    offset += line.length;
    if (!marker || at < 0 || at >= line.length) return <span role="paragraph" key={i}>{line}</span>;
    const end = Math.min(line.length, at + marker[0].length);
    return (
      <span role="paragraph" key={i}>
        {line.slice(0, at)}
        <mark tabIndex={-1} ref={focus}>{line.slice(at, end)}</mark>
        {line.slice(end)}
      </span>
    );
  });
}
