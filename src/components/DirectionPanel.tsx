import { useNavigationNames } from '../lib/file-names';
import { directionExcerpt, directionRoom, mergedDirection, type DirectionExcerpt } from '../shared/direction-notes';
import { viewScope } from '../shared/work-scope';
import { useState } from 'react';
import { Compass, Lightbulb, LoaderCircle } from 'lucide-react';
import { Modal } from './Modal';
import { Select } from './Select';
import { errorMessage } from '../lib/format';
import { ASSISTANTS, resumeChapter } from '../shared/creative-actions';
import type { CreativeTask, NavigationProposal, ProjectState, StoryRoute, WorkbenchApi } from '../shared/types';

interface Props {
  project: ProjectState;
  onPrepare(task: CreativeTask): void;
  onOpenPlan(route?: StoryRoute): void;
  onInspect(): void;
  onPlan(): void;
  onTalk?(route?: DirectionExcerpt):void;
  onNext(): void;
  onStuck(): void;
  onFollow(route: StoryRoute, chapter?: string): void;
  onRefresh(): Promise<void>;
}

type Decision = Parameters<WorkbenchApi['decideProposal']>[0];
function routeText(items: string[]) {
  return items
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value, i) => (i && !/[！。？…“”]$/.test(items[i - 1].trim()) ? '、' + value : value))
    .join('');
}
function Proposal({ proposal, actions }: { proposal: NavigationProposal; actions: Props }) {
  const { chapterLabel } = useNavigationNames();
  const { project } = actions;
  const [combined, setCombined] = useState<string[]>([]);
  const [combining, setCombining] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [chapter, setChapter] = useState(proposal.sourceFile || resumeChapter(project) || '');
  const options = project.files.filter((file) => file.category === 'manuscript');
  const [followFile, setFollowFile] = useState<string>();
  const destination = followFile ?? resumeChapter(project) ?? '';
  const canFollow = options.some((file) => file.path === destination);
  const valid = options.some((file) => file.path === chapter);
  const active = proposal.status === 'pending';
  const work = proposal.planningScope === 'work';
  const selected = proposal.routes.find((route) => route.id === proposal.selectedRouteId);
  const task = project.tasks.find((item) => item.id === proposal.resultTaskId);
  const [compareOthers, toggleComparison] = useState(false);
  const shown = selected && !compareOthers ? [selected] : proposal.routes;
  function explore(route: StoryRoute) {
    if (!actions.onTalk) return;
    const excerpt = directionExcerpt(proposal,route.id);
    if (!excerpt) return;
    return excerpt.text.length > directionRoom ? <small>这条走法较长。可以摘一处带去讨论。</small> :
      <button disabled={busy} onClick={()=>actions.onTalk?.(excerpt)}>拿这条路试想中段</button>;
  }
  const decide = async (data: Omit<Decision, 'proposalId'>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await window.workbench.decideProposal(
        { proposalId: proposal.id, ...data, chapterPath: work ? undefined : valid ? chapter : '' },
        viewScope(project)
      );
      await actions.onRefresh();
      setCombining(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="direction-proposal">
      <small>
        {work ? '全书方向' : '近期剧情'} · {active ? '待选择' : selected ? '已采用' : '已搁置'}
      </small>
      <h3>{proposal.title}</h3>
      <p>{proposal.diagnosis}</p>
      {!!proposal.authorConstraints?.length && (
        <p className="direction-tip">
          <strong>写时保留你的要求</strong>　{proposal.authorConstraints.join('　')}
        </p>
      )}
      {active && proposal.recommendedGoal && proposal.recommendedGoal !== proposal.diagnosis && (
        <p className="direction-tip">{proposal.recommendedGoal}</p>
      )}
      {selected && proposal.routes.length > 1 && (
        <button aria-expanded={compareOthers} onClick={() => toggleComparison((value) => !value)}>
          {compareOthers ? '只看选定方向' : '再看其他方向'}
        </button>
      )}
      {!!proposal.highImpactQuestions.length && (
        <details>
          <summary>还可以想一想</summary>
          <ul>
            {proposal.highImpactQuestions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </details>
      )}
      {active && !work && !!options.length && (
        <label className="proposal-destination">
          准备写入
          <Select
            aria-label="采用后准备写入的章节"
            value={valid ? chapter : ''}
            onChange={(e) => setChapter(e.target.value)}
          >
            <option value="">稍后选章</option>
            {options.map((file) => (
              <option key={file.path} value={file.path}>
                {chapterLabel(file.path)}
              </option>
            ))}
          </Select>
          <small>确认方向只记下任务。开始写作前可以再调整。</small>
        </label>
      )}
      <div className="directions">
        {shown.map((route) => (
          <section key={route.id} className={selected === route ? 'adopted' : ''}>
            <h4>{route.title}</h4>
            <p>{route.pitch}</p>
            <dl>
              {route.tradeoffs.length > 0 && (
                <div>
                  <dt>取舍</dt>
                  <dd>{routeText(route.tradeoffs)}</dd>
                </div>
              )}
              {!(route === selected && mergedDirection(proposal)) && route.firstChapterGoal && (
                <div>
                  <dt>下一场</dt>
                  <dd>{route.firstChapterGoal}</dd>
                </div>
              )}
            </dl>
            <details>
              <summary>
                {route === selected && mergedDirection(proposal)
                  ? '查看组合前的候选细节，写作按你的取舍'
                  : '看人物选择、铺垫和风险'}
              </summary>
              <dl>
                {[
                  ['人物的选择', routeText(route.causalChain)],
                  ['读者能看到什么', route.effect],
                  ['风险', routeText(route.risks)],
                  ['后续影响', route.followUpImpact],
                  ['需要铺垫', routeText(route.requiredSetup)],
                ].map(
                  ([term, detail]) =>
                    detail && (
                      <div key={term}>
                        <dt>{term}</dt>
                        <dd>{detail}</dd>
                      </div>
                    )
                )}
              </dl>
            </details>
            {active ? (
              <div className="route-choice">
                {explore(route)}
                <button disabled={busy} onClick={() => void decide({ decision: 'confirm', routeId: route.id })}>
                  采用这个方向
                </button>
                {proposal.routes.length > 1 && (
                  <label>
                    <input
                      type="checkbox"
                      checked={combined.includes(route.id)}
                      onChange={(e) =>
                        setCombined(
                          e.target.checked ? [...combined, route.id] : combined.filter((id) => id !== route.id)
                        )
                      }
                    />
                    参与组合
                  </label>
                )}
              </div>
            ) : selected===route && actions.onTalk ? <div className="route-choice">{explore(route)}</div> : null}
          </section>
        ))}
      </div>
      {active && (
        <div className="direction-actions">
          {proposal.routes.length > 1 && (
            <button disabled={busy || combined.length < 2} onClick={() => setCombining(true)}>
              组合所选方向
            </button>
          )}
          <button disabled={busy} onClick={() => void decide({ decision: 'reject' })}>
            都不采用
          </button>
        </div>
      )}
      {selected && (
        <div className="direction-actions">
          {!work && task && !task.latestRunId && ['next', 'now'].includes(task.status) ? (
            <button className="primary" onClick={() => actions.onPrepare(task)}>
              按选定方向写
            </button>
          ) : (
            <>
              <label className="proposal-destination">
                接着哪一章写
                <Select
                  aria-label="下一场所在章节"
                  value={canFollow ? destination : ''}
                  onChange={(e) => setFollowFile(e.target.value)}
                >
                  {!canFollow && <option value="">请选择一章</option>}
                  {options.map((file) => (
                    <option key={file.path} value={file.path}>
                      {chapterLabel(file.path)}
                    </option>
                  ))}
                </Select>
              </label>
              <button disabled={!canFollow} onClick={() => actions.onFollow(selected, destination)}>
                用这个方向准备下一场
              </button>
            </>
          )}
          <button onClick={() => actions.onOpenPlan(selected)}>把选择加入大纲</button>
        </div>
      )}
      {!combining && error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {combining && (
        <Modal title="组合方向" locked={busy} onClose={() => setCombining(false)}>
          <p>
            {proposal.routes
              .filter((route) => combined.includes(route.id))
              .map((route) => route.title)
              .join('、')}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const combinationNote = String(new FormData(e.currentTarget).get('note') || '').trim();
              if (!combinationNote) {
                setError('说说分别保留什么。');
                return;
              }
              void decide({ decision: 'confirm', routeIds: combined, combinationNote });
            }}
          >
            <label>
              分别保留什么
              <textarea name="note" autoFocus rows={4} />
            </label>
            {error && <p className="form-error">{error}</p>}
            <div className="modal-actions">
              <button disabled={busy} className="primary">
                采用组合
              </button>
            </div>
          </form>
        </Modal>
      )}
    </article>
  );
}
export function DirectionPanel(props: Props) {
  const { project } = props;
  const active = project.agentTasks.find(
    (row) => ['running', 'queued'].includes(row.state) && ['architect', 'navigator'].includes(row.role)
  );
  const proposals = [...project.proposals].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const current = proposals.filter((item, i) => !i || item.status === 'pending');
  const history = proposals.filter((item) => !current.includes(item));
  const [limit, setLimit] = useState(5);
  const proposal = (item: NavigationProposal) => <Proposal key={item.id} proposal={item} actions={props} />;
  return (
    <div className="page direction-page">
      <header>
        <h2>创作方向</h2>
        <p>{project.continueCard.goal?.description || '想先写起来，可以随时回到正文。'}</p>
      </header>
      {active ? (
        <div className="direction-actions" role="status">
          <LoaderCircle className="spin" size={16} />
          {ASSISTANTS[active.role].name}正在进行<button onClick={props.onInspect}>查看进度</button>
        </div>
      ) : (
        <div className="direction-actions">
          {props.onTalk && <button onClick={()=>props.onTalk?.()}>接着聊想法</button>}
          <button onClick={props.onNext}>
            <Compass size={16} />
            下一步写什么
          </button>
          <button className="primary" onClick={props.onStuck}>
            <Lightbulb size={16} />
            推演几种走法
          </button>
          <button onClick={props.onPlan}>推演全书方向</button>
        </div>
      )}
      {current.map(proposal)}
      {!!history.length && (
        <details>
          <summary>以前的方向 · {history.length}</summary>
          {history.slice(0, limit).map(proposal)}
          {history.length > limit && <button onClick={() => setLimit(limit + 10)}>查看更多</button>}
        </details>
      )}
      <details className="direction-notes">
        <summary>大纲里已经写了什么</summary>
        <p>这里只列出大纲中找到的相关记录。不必填完，故事的好坏仍由你判断。</p>
        {project.planningAudit.items.map((item) => (
          <div key={item.key}>
            <b>{item.label}</b>
            <p>{item.status === 'recorded' ? '已有记录' : item.question}</p>
          </div>
        ))}
        <button onClick={() => props.onOpenPlan()}>打开大纲</button>
      </details>
    </div>
  );
}
