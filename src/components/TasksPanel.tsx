import { useFileNames } from '../lib/file-names';
import { TaskLinks, taskLinkLabel } from './TaskLinks';
import { GoalPanel } from './GoalPanel';
import { adviceLabel, closeUnchanged, revisedPlan } from '../shared/attempts';
import { Disclosure } from './Disclosure';
import { TaskUsage } from './TaskUsage';
import { taskAttempts } from '../shared/task-usage';
import { viewScope } from '../shared/work-scope';
import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { errorMessage } from '../lib/format';
import { ASSISTANTS } from '../shared/creative-actions';
import { deliveryIndex } from '../shared/delivery-state';
import { taskDetails, taskProgress, taskOrder } from '../shared/task-progress';
import type { AgentTaskRecord, CreativeTask, ProjectState, TaskKind, TaskStatus } from '../shared/types';
import { Modal } from './Modal';
import { Select } from './Select';

const kinds: Record<TaskKind, string> = {
  writing: '写作',
  planning: '构思',
  canon: '设定',
  research: '资料',
  revision: '改稿',
  review: '审阅',
  release: '交稿',
};
const statuses: Record<TaskStatus, string> = {
  now: '当前',
  next: '稍后',
  blocked: '待决定',
  completed: '完成',
  cancelled: '取消',
};
const priorities = { low: '有空再做', normal: '普通', high: '优先', critical: '关键' };
const groups = { doing: '现在', decision: '需要你决定', next: '接下来', closed: '已结束' };
const actions = {
  retry: '检查后重试',
  prepare: '准备执行',
  relink: '重新关联',
  inspect: '查看进度与结果',
  review: '审改与验收',
  route: '比较路线',
  history: '查看记录',
};

interface Props {
  project: ProjectState;
  currentFile?: string;
  onRefresh(): Promise<void>;
  onOpen(path: string): void;
  onPrepare(task: CreativeTask): void;
  onRetry(run: AgentTaskRecord): void;
  onReview(run: AgentTaskRecord): void;
  onRoutes(): void;
  onInspect(record: AgentTaskRecord): void;
}
type Draft = Partial<CreativeTask> &
  Pick<CreativeTask, 'title' | 'description' | 'kind' | 'level' | 'assignee' | 'priority' | 'status'>;
const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
const options = (items: Record<string, string>) =>
  Object.entries(items).map(([value, label]) => (
    <option value={value} key={value}>
      {label}
    </option>
  ));

export function TasksPanel(props: Props) {
  const { chapterLabel } = useFileNames();
  const { project, onRefresh } = props;
  const [draft, setDraft] = useState<Draft>();
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(20);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const index = useMemo(() => deliveryIndex(project), [project]);
  const attempts = useMemo(() => taskAttempts(project), [project.agentTasks, project.reviews]);
  const rows = useMemo(
    () =>
      project.tasks
        .filter(
          (task) =>
            !task.starter &&
            (task.title + ' ' + task.description).toLowerCase().includes(search.trim().toLowerCase())
        )
        .map((task) => ({ task, ...taskProgress(project, task, index) })),
    [project, search, index]
  );
  const history = search.trim() ? 'search' : rows.every((row) => row.group === 'closed') ? 'only' : 'mixed';
  const handle = async (action: () => Promise<unknown>) => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await action();
      await onRefresh();
      setDraft(undefined);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  const change = (patch: Partial<Draft>) => setDraft((value) => value && { ...value, ...patch });
  const open = (task?: CreativeTask) => {
    setError('');
    setDraft(
      task || {
        title: '',
        description: '',
        kind: 'writing',
        level: 'chapter',
        status: 'next',
        assignee: 'author',
        priority: 'normal',
      }
    );
  };
  const delivery =
    draft?.latestRunId &&
    draft.latestRunId !== draft.revisedAfterRunId &&
    project.agentTasks.some((row) => row.id === draft.latestRunId && row.role === 'writer');
  return (
    <div className="page task-list">
      <header className="page-header-row">
        <h2>任务</h2>
        <button className="primary" onClick={() => open()}>
          <Plus size={16} />
          记一件事
        </button>
      </header>
      <GoalPanel project={project} currentFile={props.currentFile} onRefresh={onRefresh} />
      {project.tasks.length > 6 && (
        <input
          className="task-search"
          placeholder="查找任务"
          aria-label="查找任务"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {!rows.length && (
        <p className="task-empty">
          {search ? '没有找到相关任务。' : '可以先写。等有了想记下的事，或请助手动笔后，再来这里查看。'}
        </p>
      )}
      {!draft && error && <p className="form-error">{error}</p>}
      {Object.entries(groups).map(([key, label]) => {
        const items = rows
          .filter((row) => row.group === key)
          .sort((a, b) =>
            key === 'closed' ? b.task.updatedAt.localeCompare(a.task.updatedAt) : taskOrder(a.task, b.task)
          );
        if (!items.length) return null;
        return (
          <Disclosure
            className="task-section"
            key={key === 'closed' ? key + '-' + history : key}
            defaultOpen={key !== 'closed' || history !== 'mixed'}
            label={label + ' · ' + items.length}
          >
            {items.slice(0, limit).map(({ task, run, action, label }) => {
              const advice = run && adviceLabel(run.state);
              const work = () => {
                if (action === 'relink') return open(task);
                if (action === 'retry' && run) return props.onRetry(run);
                if (action === 'route') return props.onRoutes();
                if (action === 'review' && run) return props.onReview(run);
                if ((action === 'inspect' || action === 'history') && run) return props.onInspect(run);
                props.onPrepare(task);
              };
              return (
                <article key={task.id}>
                  <div>
                    <b>{task.title}</b>
                    <span>
                      {key !== 'closed' && task.priority && task.priority !== 'normal'
                        ? priorities[task.priority] + ' · '
                        : ''}
                      {label}
                    </span>
                  </div>
                  {taskDetails(task) && <p>{taskDetails(task)}</p>}
                  {action === 'relink' && (
                    <p>
                      移走的文件 · {task.removedLinks?.map(chapterLabel).join('、')}
                      。也可以从作品库的回收站恢复原稿。
                    </p>
                  )}
                  {action === 'prepare' && revisedPlan(task) && (
                    <p>要求已调整。上次尝试保留在记录中，本轮重新选材。</p>
                  )}
                  {action !== 'relink' && advice && <p>助手未改稿。{run?.finalMessage}</p>}
                  {run?.error && <p className="form-error">{run.error}</p>}
                  {task.status === 'cancelled' && task.cancellationReason && <p>{task.cancellationReason}</p>}
                  {task.links?.length > 0 && (
                    <div className="linked-files">
                      {task.links.map((path) =>
                        index.files.has(path) ? (
                          <button onClick={() => props.onOpen(path)} key={path} title={path}>
                            {taskLinkLabel(path, chapterLabel)}
                          </button>
                        ) : (
                          <small key={path}>找不到 {taskLinkLabel(path, chapterLabel)}</small>
                        )
                      )}
                    </div>
                  )}
                  {(task.completionCriteria?.length > 0 || task.authorDecision || task.whyNow) && (
                    <Disclosure label="目标和判断依据">
                      <p>
                        {[task.whyNow, task.authorDecision, ...(task.completionCriteria || [])]
                          .filter(Boolean)
                          .join('\n')}
                      </p>
                    </Disclosure>
                  )}
                  {attempts.has(task.id) && (
                    <TaskUsage attempts={attempts.get(task.id)!} onInspect={props.onInspect} />
                  )}
                  <div className="task-actions">
                    {(action !== 'history' || run) && (
                      <button onClick={work}>
                        {run?.state === 'awaiting-author' && action === 'review'
                          ? '核对改动'
                          : advice && action === 'retry'
                          ? '补充要求'
                          : actions[action]}
                      </button>
                    )}
                    {key !== 'closed' && action !== 'relink' && advice && (
                      <button
                        disabled={saving}
                        onClick={() =>
                          void handle(() =>
                            window.workbench.updateTask(closeUnchanged(task), viewScope(project))
                          )
                        }
                      >
                        结束本次委托
                      </button>
                    )}
                    {key !== 'closed' && !run && (
                      <button
                        onClick={() =>
                          void handle(() =>
                            window.workbench.updateTask(
                              { id: task.id, status: 'completed', expectedUpdatedAt: task.updatedAt },
                              viewScope(project)
                            )
                          )
                        }
                      >
                        自己已完成
                      </button>
                    )}
                    {key !== 'closed' && action !== 'relink' && run?.state !== 'running' && (
                      <button onClick={() => open(task)}>编辑</button>
                    )}
                  </div>
                </article>
              );
            })}
            {items.length > limit && <button onClick={() => setLimit(limit + 30)}>再看 30 条</button>}
          </Disclosure>
        );
      })}
      {draft && (
        <Modal locked={saving} title={draft.id ? '编辑任务' : '记一件事'} onClose={() => setDraft(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const title = String(data.get('title') || '').trim();
              if (!title) {
                setError('请给任务起个名字。');
                return;
              }
              void handle(() =>
                window.workbench.updateTask(
                  {
                    id: draft.id,
                    expectedUpdatedAt: draft.updatedAt,
                    title,
                    description: String(data.get('description') || '').trim(),
                    level: draft.id
                      ? draft.level
                      : draft.links?.filter((path) => path.startsWith('manuscript/')).length === 1
                      ? 'chapter'
                      : 'work',
                    kind: draft.kind,
                    assignee: draft.assignee,
                    status: draft.status,
                    priority: draft.priority,
                    links: draft.links ?? [],
                    whyNow: String(data.get('why') || '').trim(),
                    completionCriteria: lines(String(data.get('criteria') || '')),
                    cancellationReason:
                      draft.status === 'cancelled'
                        ? String(data.get('cancellation') || '').trim() || '作者取消'
                        : undefined,
                  },
                  viewScope(project)
                )
              );
            }}
          >
            <label>
              要做什么
              <input name="title" autoFocus required defaultValue={draft.title} />
            </label>
            <label>
              想法与要求
              <textarea name="description" rows={3} defaultValue={taskDetails(draft)} />
            </label>
            <div className="task-form-grid">
              <label>
                进度
                <Select value={draft.status} onChange={(e) => change({ status: e.target.value as TaskStatus })}>
                  {options(statuses).filter((option) => !delivery || option.key !== 'completed')}
                </Select>
              </label>
              <label>
                交给谁
                <Select
                  value={draft.assignee}
                  onChange={(e) => change({ assignee: e.target.value as Draft['assignee'] })}
                >
                  <option value="author">自己</option>
                  {Object.entries(ASSISTANTS).map(([id, item]) => (
                    <option value={id} key={id}>
                      {item.name}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
            {draft.status === 'cancelled' && (
              <label>
                取消原因（可选）
                <input name="cancellation" defaultValue={draft.cancellationReason} />
              </label>
            )}
            {!!draft.removedLinks?.length && (
              <p>移走的文件不会自动换成同名稿。保存后，以这里选择的文件为准，委托写作时再指定可改范围。</p>
            )}
            <details open={draft.removedLinks?.length ? true : undefined}>
              <summary>优先级、要求和关联文件{draft.links?.length ? ' · ' + draft.links.length : ''}</summary>
              <div className="task-form-grid">
                <label>
                  类型
                  <Select value={draft.kind} onChange={(e) => change({ kind: e.target.value as TaskKind })}>
                    {options(kinds)}
                  </Select>
                </label>
                <label>
                  优先级
                  <Select
                    value={draft.priority}
                    onChange={(e) => change({ priority: e.target.value as Draft['priority'] })}
                  >
                    {options(priorities)}
                  </Select>
                </label>
              </div>
              <label>
                为什么现在做
                <input name="why" defaultValue={draft.whyNow} />
              </label>
              <label>
                何时算完成（每行一项）
                <textarea name="criteria" defaultValue={draft.completionCriteria?.join('\n')} />
              </label>
              <TaskLinks
                files={project.files}
                currentFile={props.currentFile}
                links={draft.links ?? []}
                onChange={(links) => change({ links })}
              />
            </details>
            {error && <p className="form-error">{error}</p>}
            <div className="modal-actions">
              <button type="button" onClick={() => setDraft(undefined)}>
                返回
              </button>
              <button className="primary" disabled={saving}>
                {draft.removedLinks?.length
                  ? draft.links?.length
                    ? '按所选文件重新关联'
                    : '保存为独立任务'
                  : '保存任务'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
