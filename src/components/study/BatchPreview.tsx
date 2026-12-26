import { Select } from '../Select';
import { useState } from 'react';
import {
  batchNames,
  batchTitles,
  batchPlan,
  type BatchName,
  type BatchOrder,
} from '../../shared/study-batches';
import { methodLabels, type StudyNotebook } from '../../shared/writing-study';
import { pairingLabel } from '../../shared/study-reading';

export function BatchPreview({
  book,
  model,
  effort,
  disabled,
  run,
}: {
  book: StudyNotebook;
  model: string;
  effort: BatchOrder['effort'];
  disabled: boolean;
  run(input: BatchOrder): void;
}) {
  const [name, setName] = useState<BatchName>('core');
  let plan: ReturnType<typeof batchPlan> | undefined;
  let issue = '';
  try {
    plan = batchPlan(book, name, model, effort);
  } catch (e) {
    issue = (e as Error).message;
  }
  const numbers = plan && Array.from(new Set(plan.jobs.map((j) => j.item.brief.number)));
  const pending = new Map<string, number>();
  for (const job of plan?.jobs ?? []) {
    const title = 'solo' in job ? '单章试读 · ' + methodLabels[job.solo] :
      'method' in job ? methodLabels[job.method] : pairingLabel(job.pairing);
    pending.set(title, (pending.get(title) ?? 0) + 1);
  }
  const start = () => {
    if (plan)
      run({
        id: book.id,
        model,
        effort,
        observer: true,
        name,
        manifest: plan.manifest,
        maximum: plan.maximum,
      });
  };
  return (
    <details>
      <summary>多组对照与请求预算</summary>
      <div className="study-row">
        <Select aria-label="本次对照组合" value={name} onChange={(e) => setName(e.target.value as BatchName)}>
          {batchNames.map((k) => (
            <option key={k} value={k}>
              {batchTitles[k]}
            </option>
          ))}
        </Select>
        <button disabled={disabled || !plan?.jobs.length} onClick={start}>
          按预览执行本批
        </button>
      </div>
      <p role="status">
        {issue ||
          (plan?.jobs.length
            ? numbers?.length +
              ' 篇 · ' +
              plan.jobs.length +
              ' 项 · 最多 ' +
              plan.maximum +
              ' 次请求。题号 ' +
              numbers?.join('、')
            : plan?.invalid.length
              ? '已结束，有无效判断。'
              : '已完成所选组合。')}
      </p>
      {name==='letters' && book.items.some(i=>i.letters?.some(r=>r.problem)) &&
        <p className="study-bad">有单章来信未完成或无效，保留首次记录，不会重抽。</p>}
      {!!plan?.invalid.length && (
        <p className="study-bad">
          保留无效判断，不重抽　
          {plan.invalid.map((x) => x.number + ' · ' + pairingLabel(x.pairing)).join('　')}
        </p>
      )}
      {pending.size > 0 && (
        <p className="study-receipt">
          本批待办　{Array.from(pending, ([title, count]) => title + ' × ' + count).join('　')}
        </p>
      )}
      {!!plan?.jobs.length && (
        <p>
          仅用上方模型和力度。已完成的步骤跳过，失败或停止后不自动重试。
          {name === 'letters'
            ? '两个读者分别只看一稿正文，不看题意、讨论或另一稿。逐题交替先后，同文只读一次。不计入两稿对读。'
            : name === 'milestones'
            ? '按章节对读通用深写与审改的定稿。每个节点交换次序读两次，含各自前文节选。结果是同一故事的不同进度，不能当作多个独立故事。'
            : name === 'editions'
            ? '两版定稿换序两读，两版初稿读一次，直写与深写初稿读一次。'
            : name === 'native'
            ? '原生客户端和写作审改的定稿换序两读，初稿读一次。'
            : name === 'selfEdit'
            ? '独立篇沿用相同初稿，自行改写或保留，另作复核。'
            : name === 'traceTrial'
            ? '各写一份。追查变化先浏览本题授权前文中最多一千五百字符线索，两种补读都另用一次请求，取至多六千字符原文。'
            : name === 'traceReadings'
            ? '追查变化分别对原查找、无补读换序两读。另读无补读与原查找一次。'
            : name === 'transfer'
            ? '保留作者逐轮输入，搭档的话只用当时的摘记。相同条件另写一份首章初稿。'
            : name === 'discussReading'
            ? '原生对共创初稿读首章，对定稿读第一、三、五章，再比较首章原话和摘记。各换序两次。首章原稿未变时沿用初稿对读。只发共同的作者输入及各自前文。'
            : name === 'explore'
            ? '每篇每种最多四次，按题轮换先后。四种写法分别用于一稿通读与修订、构思与试场、双稿择取、人物即兴与重写。独立保存候选和复核结果。'
            : name === 'exploreReadings'
            ? '三种写法的最终稿分别和通用深写定稿换序各读两次。'
            : name === 'exploreProcess'
            ? '同题两份独立稿换序复读，另读主稿吸收前后、即兴重写前后、即兴与通用深写初稿各一次。'
            : name === 'skillTrial'
            ? '三种初稿沿用相同材料，按六种次序轮换。请在回执中检查实际启用的技法。未匹配时，提示可能完全相同。'
            : name === 'skillReadings'
            ? '先比较关闭与原有技法，再比较仅当次场景分别与两者。各换序两读。同文免读，无效票不重抽。'
            : name === 'editExperiment'
            ? '独立篇的两条修订路径各取同一份助手初稿。审改先读后决定是否试改，通读自修直接改一次或留原文。各自独立复核。'
            : name === 'editReadings'
            ? '先与写作审改对读，再与通用深写对读，均换序两次。最后与初稿读一次。同文免读，无效票不重抽。'
            : 'method' in plan.jobs[0]
            ? '各篇在独立副本写作，连载按本组前文接写。通用深写和审改允许通读、试改一次、匿名复核。长篇可补读本题既有前文。'
            : '发送两稿全文与本题资料。通用深写定稿、上轮交付初稿、原生客户端和技法开关各换序两读。同文免读。无效票保留为失败，调用中断时暂停。'}
        </p>
      )}
    </details>
  );
}
