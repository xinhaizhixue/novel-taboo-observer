import { useFileNames } from '../lib/file-names';
import type { AgentTaskRecord, ManuscriptFinding, ProjectState, ReadingSource } from '../shared/types';
import type { BufferState } from '../lib/document-session';
import { Disclosure } from './Disclosure';
import { STORY_GROUPS } from '../shared/story';

const explanation = {
  reading: '阅读感受',
  explicit: '原文线索',
  unknown: '尚不清楚',
  inference: '可能的解释',
  conflict: '疑似冲突',
};
const kind = { ...STORY_GROUPS, structure: '场景结构', voice: '叙述声音' };

export type FollowReading = (
  source: ReadingSource,
  prepare?: ManuscriptFinding,
  record?: AgentTaskRecord
) => void;
export function ManuscriptFindings({
  record,
  project,
  buffer,
  onRead,
}: {
  record: AgentTaskRecord;
  project: ProjectState;
  buffer: BufferState | null;
  onRead: FollowReading;
}) {
  const { chapterLabel } = useFileNames();
  if (!record.findings) return null;
  const facts = record.role === 'canon-keeper';
  const hashes = new Map(project.files.map((file) => [file.path, file.hash]));
  const current = (ref: ReadingSource) =>
    !record.removedFiles?.includes(ref.filePath) &&
    hashes.get(ref.filePath) === ref.hash &&
    (buffer?.path !== ref.filePath ||
      (buffer.content === buffer.savedContent &&
        buffer.diskHash === ref.hash &&
        !buffer.composing &&
        !buffer.conflict));
  return (
    <section className="source-readings" aria-label="助手引用的正文">
      {record.findings.map((finding, i) => {
        const valid = finding.sources.length > 0 && finding.sources.every(current);
        const moment = facts
          ? [
              finding.sources[0] && chapterLabel(finding.sources[0].filePath),
              finding.when || '第' + (i + 1) + '条',
            ]
              .filter(Boolean)
              .join(' · ')
          : '';
        return (
          <Disclosure
            key={record.id + '-' + i}
            defaultOpen={i === 0}
            label={
              <>
                <span className="reading-basis">
                  {valid ? explanation[finding.basis] : '旧稿'} · {kind[finding.category]}
                </span>{' '}
                {finding.subject}
                {moment && <small className="reading-moment">{moment}</small>}
              </>
            }
          >
            <p>{finding.observation}</p>
            {finding.sources.map((ref, n) => (
              <button key={n} className="source-jump" disabled={!current(ref)} onClick={() => onRead(ref)}>
                {chapterLabel(ref.filePath)} · <q>{ref.quote}</q>
              </button>
            ))}
            {finding.preserve && (
              <p>
                <b>值得保留</b> {finding.preserve}
              </p>
            )}
            {finding.advice && (
              <p>
                <b>可以试试</b> {finding.advice}
              </p>
            )}
            {!valid ? (
              <small>引用的稿件已有变化。请重新核对。</small>
            ) : (
              !facts &&
              finding.advice && (
                <button className="text-action" onClick={() => onRead(finding.sources[0], finding, record)}>
                  {finding.category === 'voice' ? '准备试改这一处' : '试读与改稿'}
                </button>
              )
            )}
          </Disclosure>
        );
      })}
      {record.readingLimits?.map((item, index) => (
        <small key={index}>{item}</small>
      ))}
      {facts && !!record.findings.length && (
        <small>只有能定位的原文线索可以提交给你确认。推断和疑点保留在这里。</small>
      )}
    </section>
  );
}
