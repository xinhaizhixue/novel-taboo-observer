import { useFileNames } from '../lib/file-names';
import { useMemo, useState } from 'react';
import { stageRecap } from '../shared/stage-recap';
import { FACT_STATUS, STORY_GROUPS, threadLabel } from '../shared/story';
import type { ProjectState, ReviewReport } from '../shared/types';
import type { SubmissionChapter } from '../shared/submission';
import { activeWork } from '../shared/work-scope';
import { PlanEditor } from './WritingPlan';

interface Props {
  project: ProjectState;
  chapters: SubmissionChapter[];
  latest: Map<string, ReviewReport>;
  onLocate(index: number, quote: string, sourceStart?: number): void;
  refresh?: () => Promise<void>;
  busy: boolean;
}

export function StageRecap(props: Props) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details className="stage-recap" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>回看故事进展与停笔便签</summary>
      {expanded && <RecapContents {...props} />}
    </details>
  );
}
function RecapContents({ project, chapters, latest, onLocate, refresh, busy }: Props) {
  const { chapterLabel } = useFileNames();
  const [path, choose] = useState('');
  const [editing, edit] = useState<ProjectState>();
  const rows = useMemo(
    () => stageRecap(project, chapters, latest),
    [project.files, project.facts, chapters, latest]
  );
  const index = rows.findIndex((item) => item.path === path);
  const current = index < 0 ? rows.length - 1 : index;
  const entry = rows[current];
  const work = activeWork(project.manifest);
  const reading = entry?.reading;
  const lastScene = reading?.scenes.at(-1);
  const goal = project.continueCard.goal;
  const jump = (quote: string, sourceStart?: number) => (
    <button
      className="recap-quote"
      title="在本章预览里核对"
      disabled={busy}
      onClick={() => onLocate(entry.index, quote, sourceStart)}
    >
      「{quote}」
    </button>
  );
  return (
    <div className="recap-contents">
      {goal?.title && <p>当前方向 · {goal.title}</p>}
      {entry ? (
        <>
          <div className="recap-browse">
            <button disabled={current === 0 || busy} onClick={() => choose(rows[current - 1].path)}>
              上一处
            </button>
            <select
              value={entry.path}
              aria-label="有记录的章节"
              disabled={busy}
              onChange={(e) => choose(e.target.value)}
            >
              {rows.map((row) => (
                <option key={row.path} value={row.path}>
                  {chapterLabel(row.path)}
                </option>
              ))}
            </select>
            <span>
              {current + 1} / {rows.length}
            </span>
            <button
              disabled={current === rows.length - 1 || busy}
              onClick={() => choose(rows[current + 1].path)}
            >
              下一处
            </button>
          </div>
          <div
            className="recap-evidence"
            key={entry.path}
            tabIndex={0}
            role="region"
            aria-label="本章进展与原句"
          >
            {reading && (
              <section>
                <b>{reading.joint ? '连读时的判断' : '精读时的判断'}</b>
                <p>{reading.change}</p>
                {jump(reading.quote)}
                {lastScene && (
                  <>
                    <p>
                      <b>{reading.scenes.length > 1 ? '末段初读' : '初读'} · </b>
                      {lastScene.clarity === 'unclear'
                        ? lastScene.readerQuestion
                        : [lastScene.immediateGoal, lastScene.actionAndResult].join(' → ')}
                    </p>
                    {lastScene.quote !== reading.quote && jump(lastScene.quote)}
                  </>
                )}
              </section>
            )}
            {entry.facts.map(({ fact, quote, sourceStart }) => (
              <section key={fact.id}>
                <b>
                  {[FACT_STATUS[fact.status], STORY_GROUPS[fact.category], fact.subject, threadLabel(fact)]
                    .filter(Boolean)
                    .join(' · ')}
                </b>
                <p>
                  {fact.when && fact.when + ' · '}
                  {fact.statement}
                </p>
                {jump(quote, sourceStart)}
              </section>
            ))}
          </div>
          <small>仅列所选范围内有当前原句的章节。点击引句可在下方预览核对。审阅读法供参考。</small>
        </>
      ) : (
        <p>所选章节暂无可核对的精读或故事记录。可直接读下方正文，记下下次从哪里开始。</p>
      )}
      <div className="recap-note">
        {refresh && (
          <button disabled={busy} onClick={() => edit(project)}>
            {work.nextNote ? '编辑' : '写一张'}停笔便签
          </button>
        )}
        {work.nextNote && <p>{work.nextNote}</p>}
      </div>
      {editing && refresh && <PlanEditor source={editing} refresh={refresh} onClose={() => edit(undefined)} />}
    </div>
  );
}
