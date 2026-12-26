import { useFileNames } from '../lib/file-names';
import type { CanonImpactFile } from '../shared/types';

const headings = {
  direct: '本条记录引用的原文',
  related: '其他相关记录的出处',
  phrase: '只找到相近字词',
  common: '只找到常见字词，可能也有同名',
  person: '只找到人名或姓名片段',
};

export function ImpactSources({ files }: { files: CanonImpactFile[] }) {
  const { chapterLabel } = useFileNames();
  return <>
    <p>按已保存的文字检查。字词或名字相同的地方，先看上下文再决定改不改。</p>
    {files.some(f=>f.basis==='common') && <small>常见字词指至少五章、且全书三分之一以上章节都出现的字词。</small>}
    {(Object.keys(headings) as (keyof typeof headings)[]).map(kind => {
      const rows = files.filter(f => (f.basis ?? 'phrase') === kind);
      if (!rows.length) return null;
      return <details key={kind} open={kind === 'direct'}>
        <summary>{headings[kind]} · {rows.length} 份</summary>
        {rows.map(entry => <section key={entry.filePath}>
          <b>{entry.filePath.startsWith('planning/') ? '计划 · ' : ''}{chapterLabel(entry.filePath)}</b>
          {entry.cites?.length ? entry.cites.map((cite,i) =>
            <p key={i}>
              <small>
                {cite.related && '另条记录「' + cite.subject + '」 · '}
                {cite.label}
                {cite.line && ' · 第 ' + cite.line + ' 行'}
              </small>
              {cite.quote ? <span>{cite.quote}</span> : <span>原句位置或版本待核对。</span>}
            </p>
          ) : <p>
            <small>{entry.matches.join('、')}</small>
            <span>{entry.excerpt || '请回到文件核对原文。'}</span>
          </p>}
        </section>)}
      </details>;
    })}
  </>;
}
