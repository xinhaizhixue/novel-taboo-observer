import { useFileNames } from '../lib/file-names';
import { useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../lib/format';
import {
  mentionsBefore,
  priorRecords,
  priorSource,
  selectedTerm,
  type EarlierText,
  type Mention,
} from '../shared/prior-text';
import { FACT_STATUS, threadLabel } from '../shared/story';
import type { ProjectState, Passage } from '../shared/types';
import { viewScope } from '../shared/work-scope';
import { Modal } from './Modal';

interface Props {
  project: ProjectState;
  text: string;
  passage: Passage;
  close(): void;
  onGo(hit: Mention): void;
}

export function PriorText({ project, text, passage, close, onGo }: Props) {
  const { chapterLabel } = useFileNames();
  const term = selectedTerm(passage.quote);
  const local = useMemo(
    () => mentionsBefore(text, passage.filePath, passage.hash, term, passage.start, 3),
    [text, passage, term]
  );
  const notes = useMemo(
    () => priorRecords(project, passage, term),
    [project.files, project.facts, passage, term]
  );
  const [result, show] = useState<EarlierText>();
  const [failure, fail] = useState('');
  const [serial, retry] = useState(0);
  const { projectRoot, projectId, workId, localCopyId } = viewScope(project);
  useEffect(() => {
    if (!term) return;
    let live = true;
    show(undefined);
    fail('');
    void window.workbench
      .previousMentions({ path: passage.filePath, term }, { projectRoot, projectId, workId, localCopyId })
      .then((answer) => {
        if (live) show(answer);
      })
      .catch((error) => {
        if (live) fail(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [passage.filePath, projectRoot, projectId, workId, localCopyId, term, serial]);
  const hits = local.concat(result?.hits ?? []);
  return (
    <Modal title={term ? '前文里的「' + term + '」' : '查前文'} onClose={close}>
      {!term ? (
        <p>请在同一行选中人名、物件或短语。</p>
      ) : (
        <div className="prior-text">
          <p>只查本书选区之前的正文。点引句可回到原文，按 Esc 继续写。</p>
          {notes.length > 0 && (
            <details>
              <summary>有前文依据的故事记录 · {notes.length} 条</summary>
              <small>这些记录引用了前文。人物是否知情还要看场景。</small>
              {notes.map(({ fact, source }) => {
                const target = priorSource(source);
                const text = chapterLabel(source.filePath) + '「' + source.quote + '」';
                return (
                  <section key={fact.id}>
                    <b>
                      {FACT_STATUS[fact.status]} · {fact.subject}
                      {fact.thread && ' · ' + threadLabel(fact)}
                    </b>
                    <p>{fact.statement}</p>
                    {target ? (
                      <button
                        className="prior-hit"
                        onClick={() => {
                          close();
                          onGo(target);
                        }}
                      >
                        {text}
                      </button>
                    ) : (
                      <small>{text}（没有准确位置）</small>
                    )}
                  </section>
                );
              })}
            </details>
          )}
          {hits.map((hit) => (
            <button
              className="prior-hit"
              key={hit.path + '-' + hit.start}
              onClick={() => {
                close();
                onGo(hit);
              }}
            >
              <b>{hit.path === passage.filePath ? '本章前文' : chapterLabel(hit.path)}</b>
              <span>
                {hit.before}
                <mark>{hit.quote}</mark>
                {hit.after}
              </span>
            </button>
          ))}
          {failure ? (
            <div role="alert">
              {failure} <button onClick={() => retry((n) => n + 1)}>重新查找</button>
            </div>
          ) : !result ? (
            <p role="status">正在查前几章…</p>
          ) : (
            <>
              {!hits.length && <p role="status">可读的前文里没有这段原话。可以试试简称或更短的词。</p>}
              {hits.length > 0 && (
                <small>
                  本章最多列最近三处，前面每章列最后一处。
                  {result.more && '已列最近十章的命中，更早的可用全局搜索。'}
                </small>
              )}
              {!!result.skipped && <p role="status">有 {result.skipped} 章无法读取，已跳过。</p>}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
