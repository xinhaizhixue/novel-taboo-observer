import { useFileNames, type PathLabel } from '../lib/file-names';
import { previousReading, type SpeechReference } from '../shared/dialogue';
import { Disclosure } from './Disclosure';
import { Fragment, type ReactNode } from 'react';
import { readingQuestions } from '../lib/reading-questions';
import type { ReviewEvidence as Evidence, ReviewReport } from '../shared/types';
import { REVIEW_DIMENSIONS } from '../shared/constants';
import { evidenceTarget, type TraceEvidence } from '../lib/evidence-navigation';

interface ReferenceProps {
  report: ReviewReport;
  point: string;
  item: Evidence;
  start?: number;
  onTrace?: TraceEvidence;
  children?: ReactNode;
  speech?: SpeechReference;
}

export function Reference({ report, point, item, start, onTrace, children, speech }: ReferenceProps) {
  const { chapterLabel, fileTitle } = useFileNames();
  const target = onTrace && evidenceTarget(report, point, item, start);
  const title = item.filePath.startsWith('manuscript/')
    ? chapterLabel(item.filePath)
    : fileTitle(item.filePath);
  return (
    <blockquote tabIndex={-1} data-evidence={point}>
      {target ? (
        <button
          type="button"
          aria-label={'定位原句 · ' + title + ' · ' + item.quote.slice(0, 26)}
          onClick={() => onTrace!(speech ? { ...target, speech } : target)}
        >
          {title} · 定位原句
        </button>
      ) : (
        <small className="evidence-file">{title}</small>
      )}
      {item.quote}
      {children}
    </blockquote>
  );
}

function readableGap(message: string, report: ReviewReport, chapterLabel: PathLabel) {
  const path = report.sources.find((s) => message.startsWith(s.filePath))?.filePath;
  return path ? chapterLabel(path) + message.slice(path.length) : message;
}

export function ReviewEvidence({
  report,
  comments,
  onOpen,
  onTrace,
}: {
  report: ReviewReport;
  comments?: import('../shared/types').ObserverComment[];
  onOpen(file: string): void;
  onTrace?: TraceEvidence;
}) {
  const { chapterLabel, fileTitle } = useFileNames();
  const ref = (point: string, item: Evidence, children?: ReactNode, speech?: SpeechReference) => (
    <Reference key={point} {...{ report, point, item, onTrace, speech }}>
      {children}
    </Reference>
  );
  const { pairs, separate } = readingQuestions(report);
  const hasResolutions = !!report.coldResolutions?.length;
  const finished = report.status === 'findings' || report.status === 'clear';
  const conclusion = (row: (typeof separate)[number]) => {
    const decided = finished && row.decision === 'author-choice' && row.choice;
    const label = !finished ? '待核对' : decided ? '尊重作者取舍' : row.decision === 'retain'
      ? '保留意见' : row.decision === 'dismiss' ? '已排除' : '待核对';
    return (
      <p>
        <b>复核 · {label}</b>　{row.reason}
        {decided && (
          <small className="reading-choice">
            当时的决定　
            {comments
              ?.find((note) => note.id === decided.commentId)
              ?.messages.find((m) => m.id === decided.messageId && m.source === 'author')
              ?.body ?? '原记录暂不可用'}
          </small>
        )}
      </p>
    );
  };
  const basis = (row: (typeof separate)[number]) => row.evidence?.length ? (
    <Disclosure keepMounted label={'看复核用的 ' + row.evidence.length + ' 处原文'}>
      {row.evidence.map((item, j) => ref('counter-' + row.index + '-' + j, item))}
    </Disclosure>
  ) : null;
  return (
    <div className="review-detail">
      {report.writingRequirements && (
        <Disclosure
          keepMounted
          label={
            <>
              本次写作要求 ·{' '}
              {report.taskAlignment?.status === 'met'
                ? '已核对'
                : report.taskAlignment?.status === 'unmet'
                ? '尚未达到'
                : '待核对'}
            </>
          }
        >
          <p>{report.writingRequirements}</p>
          <p>{report.taskAlignment?.finding}</p>
          {report.taskAlignment?.evidence.map((item, i) => ref('alignment-' + i, item))}
        </Disclosure>
      )}
      {!!report.sources.length && (
        <div className="review-source-list">
          {report.sources.map((source) => (
            <button
              key={source.filePath}
              disabled={
                report.sourceRemoved &&
                (!report.removedSources?.length || report.removedSources.includes(source.filePath))
              }
              onClick={() => onOpen(source.filePath)}
            >
              {source.referenceOnly ? '参考 · ' : ''}
              {fileTitle(source.filePath)}
            </button>
          ))}
        </div>
      )}
      {report.gaps.some((gap) => gap !== report.summary) && (
        <div className="review-gaps">
          <b>本次检查的限制</b>
          {report.gaps
            .filter((gap) => gap !== report.summary)
            .map((gap, i) => (
              <p key={i}>{readableGap(gap, report, chapterLabel)}</p>
            ))}
        </div>
      )}
      {!!report.chapterReadings?.length && (
        <Disclosure
          keepMounted
          className="review-chapter-readings"
          label={<>逐章阅读依据（{report.chapterReadings.length}章）</>}
        >
          {report.chapterReadings.map((reading, c) => (
            <article key={reading.filePath}>
              <b>{fileTitle(reading.filePath)}</b>
              <p>{reading.change}</p>
              {reading.evidence.map((item, i) => ref('chapter-' + c + '-' + i, item))}
            </article>
          ))}
        </Disclosure>
      )}
      {(pairs.length > 0 || separate.length > 0) && (
        <Disclosure keepMounted className="review-questions"
          label={pairs.length ? '初读的 ' + pairs.length + ' 处疑问' + (hasResolutions ? '与复核' : '') : '复核时引用的原句'}>
          {!hasResolutions && <p>本次没有记录这些疑问的复核结果。</p>}
          {pairs.map(({ question, decision }) => {
            const point = 'friction-' + question.chapter + '-' + question.index;
            return (
              <article key={point}>
                {ref(point, question, <>
                  <p><b>初读</b>　{question.difficulty}</p>
                  {decision ? (
                    <div tabIndex={-1} data-evidence={'decision-' + decision.index}>
                      {conclusion(decision)}
                    </div>
                  ) : hasResolutions && (
                    <small>{separate.length
                      ? '这处引句无法单独对应复核结果，可看下方单列的原句。'
                      : '这处疑问没有对应的复核记录。'}</small>
                  )}
                </>)}
                {decision && basis(decision)}
                {question.suggestion && (
                  <Disclosure keepMounted label="初读时想到的改法">
                    <p>{question.suggestion}</p>
                  </Disclosure>
                )}
              </article>
            );
          })}
          {pairs.length > 0 && separate.length > 0 && <b>单列的复核原句</b>}
          {separate.map((row) => (
            <article key={'decision-' + row.index}>
              {ref('decision-' + row.index, row, conclusion(row))}
              {basis(row)}
            </article>
          ))}
        </Disclosure>
      )}
      {!!report.coldReading?.readings.length && (
        <Disclosure keepMounted className="review-scene-map" label={<>第一遍盲读 · 场景与对白</>}>
          {report.coldReading.readings.map((reading, c) => (
            <div className="scene-chapter" key={reading.filePath}>
              <b>{fileTitle(reading.filePath)}</b>
              <p>{reading.understanding}</p>
              {reading.sceneTrace?.length
                ? reading.sceneTrace.map((trace, i) => (
                    <div className="reading-scene" key={trace.windowIndex}>
                      <strong>
                        {reading.sceneTrace!.length > 1 && <>第 {trace.windowIndex} 段 · </>}
                        {trace.clarity === 'unclear' ? '这里没跟上' : '能跟上这段的变化'}
                      </strong>
                      {ref('trace-' + c + '-' + i, { filePath: reading.filePath, quote: trace.quote })}
                      <dl>
                        <dt>位置与人物</dt>
                        <dd>{trace.placeAndPeople}</dd>
                        {trace.readerInference?.trim() && (
                          <>
                            <dt className="reader-inference">读时推想</dt>
                            <dd>{trace.readerInference}</dd>
                          </>
                        )}
                        <dt>眼前目标</dt>
                        <dd>{trace.immediateGoal}</dd>
                        <dt>行动与结果</dt>
                        <dd>{trace.actionAndResult}</dd>
                        <dt>前后衔接</dt>
                        <dd>{trace.bridge}</dd>
                        {trace.readerQuestion && (
                          <>
                            <dt>读者疑问</dt>
                            <dd>{trace.readerQuestion}</dd>
                          </>
                        )}
                      </dl>
                    </div>
                  ))
                : ref('reading-' + c, reading)}
              {reading.dialogueChecks?.map((turn, i, turns) => {
                const previous = turn.basis === 'previous-chapter' && previousReading(report.sources, reading.filePath);
                return (
                  <Fragment key={i}>
                    {ref(
                      'dialogue-' + c + '-' + i,
                      { filePath: reading.filePath, quote: turn.quote },
                      <p>
                        {turn.intendedAction} {turn.priorEvidence && (previous
                          ? <small>依据在联读的上一章</small>
                          : <small>依据「{turn.priorEvidence}」</small>)}
                      </p>,
                      { turns, index: i }
                    )}
                    {previous && turn.priorEvidence && ref('cue-' + c + '-' + i, {
                      filePath: previous.filePath, quote: turn.priorEvidence,
                    })}
                  </Fragment>
                );
              })}
            </div>
          ))}
        </Disclosure>
      )}
      {!!report.assessments.length && (
        <Disclosure
          keepMounted
          className="review-assessments"
          label={<>查看{report.assessments.length === 6 ? '六' : report.assessments.length}项判断和原文依据</>}
        >
          {report.assessments.map((row) => (
            <Disclosure
              keepMounted
              key={row.dimension}
              label={
                <>
                  <b>{REVIEW_DIMENSIONS[row.dimension]}</b>
                  <span>
                    {row.status === 'issues' ? '有疑点' : row.status === 'clear' ? '已检查' : '资料不足'}
                  </span>
                </>
              }
            >
              <p>{row.finding}</p>
              {row.evidence.map((item, i) => ref('assessment-' + row.dimension + '-' + i, item))}
            </Disclosure>
          ))}
        </Disclosure>
      )}
      {!!report.unanchored.length && (
        <div className="review-gaps">
          <h4>待核实意见</h4>
          {report.unanchored.map((item, i) => (
            <p key={i}>
              {fileTitle(item.filePath)} · {item.summary}（{item.reason}）「{item.quote}」
            </p>
          ))}
        </div>
      )}
      {!!report.quoteNormalizations?.length && (
        <Disclosure keepMounted label={<>引用格式核对（{report.quoteNormalizations.length}处）</>}>
          <p>已核对外层引号、首尾空格或引句后多出的分隔符。下方保留原始引句，可与送审时的原文逐字比对。</p>
          {report.quoteNormalizations.map((item, i) => (
            <article key={i}>
              <b>
                {item.phase === 'reading' ? '初读' : '复核'} · {fileTitle(item.filePath)}
              </b>
              <p>原始引句　<span style={{ whiteSpace: 'pre-wrap' }}>「{item.originalQuote}」</span></p>
              {ref('normalization-' + i, item)}
            </article>
          ))}
        </Disclosure>
      )}
    </div>
  );
}
