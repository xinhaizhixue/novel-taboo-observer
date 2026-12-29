import { writerOutputLabels } from '../shared/creative-actions';
import { comparisonPath } from '../shared/review-selection';
import { useFileNames, type PathLabel } from '../lib/file-names';
import { PassageScope } from './PassageScope';
import { Disclosure } from './Disclosure';
import { RevisionEvidence } from './RevisionEvidence';
import { revisionReading } from '../shared/reading-votes';
import { duration, efforts, providers, relativeTime } from '../lib/format';
import { completeUsage, intervals, stepUsage } from '../shared/task-usage';
import type { AgentTaskRecord } from '../shared/types';

function sourceLabel(title: string, path: string, chapterLabel: PathLabel) {
  const name = path.split('/').at(-1)!;
  const label = title.endsWith(name) ? title.slice(0, -name.length) : title + ' · ';
  return label + chapterLabel(path);
}
export function RunInformation({ record, active }: { record: AgentTaskRecord; active: boolean }) {
  const seconds = active ? null : intervals([record])?.inCalls;
  const count = record.calls?.length;
  const summary = [
    active ? '' : relativeTime(record.endedAt || record.startedAt),
    count ? count + ' 次请求' : '',
    seconds != null ? '等待 ' + duration(seconds) : '',
    '运行信息',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Disclosure className="run-meta" label={summary}>
      <RunDetails record={record} active={active} />
    </Disclosure>
  );
}

function RunDetails({ record, active }: { record: AgentTaskRecord; active: boolean }) {
  const { chapterLabel, fileTitle } = useFileNames();
  const extra = record.reviewAfter?.referenceHash && comparisonPath(record.readPaths, record.reviewAfter.referencePath);
  const receipt = completeUsage(record);
  const verdict = record.revisionVerdict;
  const reminders = record.historyReading?.pages.filter(p => p.reminder).length ?? 0;
  const comparison = verdict && revisionReading(verdict.choice, verdict.contender, verdict.adopt, verdict.risk);
  const independent = record.role === 'observer' && record.calls?.some((call) => call.phase === '独立阅读');
  const contextual = independent && record.calls?.some((call) => call.phase === '依据复核');
  return (
    <>
      <p>
        {providers[record.adapterId] || record.adapterId} · {record.model || '未指定模型'} ·{' '}
        {record.reasoningEffort ? '推理' + efforts[record.reasoningEffort] : '默认推理'}
        <br />
        {record.promptVersion || '早期任务未标记版本'}
      </p>
      {record.writerFormat && <p>{writerOutputLabels[record.writerFormat]}</p>}
      {!!record.appliedSkills?.length && <p>本轮方法 · {record.appliedSkills.join('、')}</p>}
      {record.calls?.map((call, i) => (
        <p key={i}>
          {call.phase} · 指令及材料 {call.promptCharacters.toLocaleString()} 字符
          {call.endedAt && Date.parse(call.endedAt) >= Date.parse(call.startedAt)
            ? ' · ' + ((Date.parse(call.endedAt) - Date.parse(call.startedAt)) / 1000).toFixed(1) + ' 秒'
            : ''}
          {(record.calls?.length ?? 0) > 1 && stepUsage(call)}
        </p>
      ))}
      {receipt ? (
        <p>
          模型报告 · 输入 {receipt.inputTokens.toLocaleString()}，其中缓存 {receipt.cachedTokens.toLocaleString()}
          ，输出 {receipt.outputTokens.toLocaleString()} 个词元
          <br />
          输入还可能包含模型的内置说明，不能按正文字符数折算。
        </p>
      ) : (
        !active && <p>{record.usage ? '部分步骤未回传用量或回执不一致，无法确认本轮总数。' : '没有收到模型用量。'}</p>
      )}
      {record.reviewAfter && (
        <p>
          交付后 ·{' '}
          {record.reviewAfter.check === 'manual'
            ? '不自动审阅'
            : record.reviewAfter.check === 'reader'
            ? '读者试读本章'
            : record.reviewAfter.check === 'changes'
            ? '改动片段'
            : '整章精读'}
          {extra && ' · 第二遍只读对照' + chapterLabel(extra)}
        </p>
      )}
      {record.retiredScope ? (
        <p>有关文件已移动，原授权已结束。原范围 · {record.retiredScope.scope.map(chapterLabel).join('、')}</p>
      ) : record.passage ? (
        <PassageScope passage={record.passage} />
      ) : (
        <p>可改动 · {record.writePaths?.map(chapterLabel).join('、') || '无'}</p>
      )}
      <p>{record.allowNetwork ? '本轮允许查找公开资料' : '未启用外部检索'} · 本地保留运行记录</p>
      {verdict && comparison && (
        <Disclosure label={'独立比较 · ' + comparison.preference + ' · ' +
          (record.state === (verdict.adopt ? 'completed' : 'kept') ? comparison.decision : '存稿待核对')}>
          <p>原稿 {verdict.originalHash.slice(0,8)} · 试改 {verdict.candidateHash.slice(0,8)}</p>
          <RevisionEvidence vote={verdict} contender={verdict.contender} concern={comparison.concern} />
          {verdict.stored && <p>试改另存于本地历史，按备份设置保留。</p>}
        </Disclosure>
      )}
      {record.openingSaved && <p>{record.promptVersion?.split('/').includes('append-parts-1')
        ? '已另存原稿和新增的 ' : '已另存前段 '}{record.openingSaved.han} 汉字 · 可在本章的本地历史查找
        “分次写作的前段” · 前段不算交稿</p>}
      {record.historyReading && (
        <p>按需补读 · 另查 {record.historyReading.pages.length} 处
          {reminders > 0 && ' · 其中 ' + reminders + ' 处已有全文，只提示位置'}
          {record.historyReading.previews && ' · 先浏览 ' + record.historyReading.previews.length + ' 处线索'}
          {record.historyReading.terms.length > 0 && ' · 查找“' + record.historyReading.terms.join('”“') + '”'}
          {record.historyReading.chapters.length > 0 && ' · 另点目录第 ' + record.historyReading.chapters.join('、') + ' 篇'}
          {!!record.historyReading.skippedTerms?.length && ' · 未单独查找单字“' + record.historyReading.skippedTerms.join('”“') + '”'}
        </p>
      )}
      {record.materialSummary?.length ? (
        <Disclosure
          label={
            (independent && !contextual ? '准备的材料 · ' : '本轮材料 · ') +
            record.materialSummary.length +
            ' 份' +
            (record.onlyChapter ? ' · 只读本章原文' : '') +
            (record.chapterReplyId ? ' · 带上轮摘要' : '')
          }
        >
          {independent && (
            <p>
              第一遍只读本次正文。
              {contextual ? '其余材料供第二遍核对。' : '其余材料供复核，尚无第二遍请求记录。'}
            </p>
          )}
          {record.materialSummary.map((item, i) => (
            <p key={i} title={item.source.startsWith('manuscript/') ? item.source : undefined}>
              {item.source.startsWith('manuscript/') ? sourceLabel(item.title, item.source, chapterLabel) : item.title}
              {item.truncated ? ' · 节选' : ''} · {item.characters} 字符
              {item.hash && /^(补读前文|查找线索)/.test(item.title) && ' · 版本 ' + item.hash.slice(0,12)}
            </p>
          ))}
          {record.keepPassages?.map((row) => (
            <blockquote className="draft-passage" key={row.filePath + row.start}>
              指定保留 · {row.quote}
            </blockquote>
          ))}
          {record.authorNotes?.map((text, i) => (
            <blockquote className="draft-passage" key={i}>
              本轮补充 · {text}
            </blockquote>
          ))}
          {record.contextGaps?.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
        </Disclosure>
      ) : record.contextSources?.length ? (
        <p>参考 · {record.contextSources.map(fileTitle).join('、')}</p>
      ) : null}
    </>
  );
}
