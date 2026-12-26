import { useEffect, useState } from 'react';
import { useFileNames } from '../lib/file-names';
import { errorMessage } from '../lib/format';
import { previewSources } from '../lib/use-note-preview';
import { perspective } from '../shared/story-awareness';
import { canReaffirm } from '../shared/story';
import { TURN_NAMES } from '../shared/story-turns';
import type { ProjectState, StoryFact, StoryDecision, ViewScope } from '../shared/types';
import { viewScope } from '../shared/work-scope';
import { Modal } from './Modal';

type Result = Awaited<ReturnType<typeof previewSources>>;

export function ReaffirmStory({ project, item, unsaved, pending, error, close, decide }: {
  project: ProjectState;
  item: StoryFact;
  unsaved?: string;
  pending: boolean;
  error: string;
  close(): void;
  decide(request: StoryDecision & ViewScope): Promise<void>;
}) {
  const { chapterLabel } = useFileNames();
  // Hold exactly the sources first shown, even when a project refreshes behind the dialog.
  const [opened] = useState({ project, item, unsaved });
  const [rows, setRows] = useState<Result>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let current = true;
    void previewSources(opened.item.evidence, opened.project, opened.unsaved,
      (path, scope) => window.workbench.readFile(path, scope))
      .then(result => { if (current) setRows(result); })
      .catch(cause => { if (current) setProblem(errorMessage(cause)); });
    return () => { current = false; };
  }, [opened]);
  const fact = opened.item, scope = viewScope(opened.project);
  const live = project.facts.find(f => f.id === fact.id);
  const stale = !live || !canReaffirm(live) || live.updatedAt !== fact.updatedAt ||
    JSON.stringify(scope) !== JSON.stringify(viewScope(project)) ||
    rows?.some(({ source }) => source.filePath === unsaved ||
      !project.files.some(file => file.path === source.filePath && file.hash === source.hash));
  const issue = error || problem || (stale && '章节或记录已有变化。请关掉窗口，按最新版本核对。');
  return <Modal title="对照现稿，保留变化经过" locked={pending} onClose={close}>
    <div className="story-form">
      <section className="clue-preview">
        <strong>{fact.subject}</strong>
        <p>请对照原句前后，看看当时发生的事和知情人是否还成立。确认只更新出处，保留每次变化。含义变了请取消，另作修正。</p>
        {issue ? <p role="alert">{issue}</p> : !rows ? <p role="status">正在查找各处原句…</p> :
          rows.map(({source,before,after}, i) => {
            const step = fact.evidence[i].turn;
            const then = fact.evidence.slice(i+1).find(s => s.turn)?.turn?.before ?? fact;
            return <blockquote key={i}>
              <b>{chapterLabel(source.filePath)} · {step ? TURN_NAMES[step.kind] :
                fact.evidence[i].purpose ? '兑现' : '原记载'} · {source.originalHash === source.hash
                  ? '版本未变' : source.originalHash.slice(0,8) + ' → ' + source.hash.slice(0,8)}</b>
              <p>{before}<mark>{source.quote}</mark>{after}</p>
              <div>{then.when && then.when + ' · '}{then.statement}</div>
              {(then.knownBy || then.unknownTo) && <div>{perspective(then)}</div>}
            </blockquote>;
          })}
      </section>
      <div className="modal-actions">
        <button disabled={pending} onClick={close}>取消</button>
        <button className="primary" disabled={pending || !rows?.length || !!issue} onClick={() => {
          if (rows && !issue) void decide({ ...scope, action:'reaffirm', id:fact.id,
            updatedAt:fact.updatedAt, sources:rows.map(r => r.source) });
        }}>各处含义仍然成立，更新出处</button>
      </div>
    </div>
  </Modal>;
}
