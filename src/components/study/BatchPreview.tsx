import { Select } from '../Select';
import { useState } from 'react';
import {
  batchNames,
  batchTitles,
  batchPlan,
  isLetterBatch,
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
            : plan?.missing.length
              ? '没有可继续的项目，仍有缺稿。'
            : plan?.invalid.length
              ? '已结束，有无效判断。'
              : '已完成所选组合。')}
      </p>
      {!!plan?.missing.length && (
        <div className="study-bad" role="status">
          <p>缺稿 {plan.missing.length} 份。保留失败记录，不重试，不用其他稿件替补。</p>
          {plan.missing.map(x => (
            <p key={x.number + '/' + x.method}>{x.number} · {methodLabels[x.method]} · 失败 {x.failures} 次</p>
          ))}
          {!!plan.unpaired.length && <p>
            缺少一方或双方的 {plan.unpaired.length} 项对读留空，不计作相当。
            {plan.unpaired.map(x => x.number + ' · ' + pairingLabel(x.pairing)).join('　')}
          </p>}
        </div>
      )}
      {isLetterBatch(name) && book.items.some(i=>i.letters?.some(r=>r.problem)) &&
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
          {name === 'fourContexts'
            ? '只切换本书偏好和原句记录。按原定次序写余下各稿，保留缺项。'
            : name === 'contextReading'
            ? '每对只读一次。只发送有两份完整稿件的对读，保留缺项和无效判断。'
            : isLetterBatch(name)
            ? '两个读者分别只看一稿正文，不看题意、讨论或另一稿。逐题交替先后，同题相同正文只读一次，已有来信或未完成的也不重读。不计入两稿对读。'
            : name === 'milestones'
            ? '按章节对读通用深写与审改的定稿。每个节点交换次序读两次，含各自前文节选。结果是同一故事的不同进度，不能当作多个独立故事。'
            : name === 'editions'
            ? '两版定稿换序两读，两版初稿读一次，直写与深写初稿读一次。'
            : name === 'native'
            ? '原生客户端和写作审改的定稿换序两读，初稿读一次。'
            : name === 'nativeFree' || name === 'nativeLife'
            ? '两边定稿换序两读，初稿读一次。原生客户端用两轮各自交出的稿件，读者看不到来源、写前准备和两轮之间的对话。'
            : name === 'selfEdit'
            ? '独立篇沿用相同初稿，自行改写或保留，另作复核。'
            : name === 'sketch'
            ? '每篇另存同一份助手初稿。编辑读全文，可试写其中一处。写手独立决定如何自修，有变化再匿名复核。'
            : name === 'sketchReadings'
            ? '先看同一份初稿自修前有无编辑试笔的区别，再与审改、通用深写比较。只对读定稿，同文免读，保留无效票。'
            : name === 'arc'
            ? '搭档通读助手初稿，给写手一封谈前后两处的信。写手另存副本自行取舍，改过再复核。'
            : name === 'arcReadings'
            ? '分别比较看过来信的定稿与通读自修、通用深写、看过试笔的定稿。各换序两读，来信与试笔不发给读者。'
            : name === 'openingLife'
            ? '限独立开篇。三种写法轮流先写。场外往事只给本组写初稿的人看。两种自修各取自己的初稿，改过另作比较，原样保留也要独立试读。'
            : name === 'lifeReadings'
            ? '先比较场外往事与通用深写，再读另外两对定稿。最后比较有无场外往事的初稿。各换序两读，只给原委托和稿件。'
            : name === 'traceTrial'
            ? '各写一份。追查变化先浏览本题授权前文中最多一千五百字符线索，两种补读都另用一次请求，取至多六千字符原文。'
            : name === 'traceReadings'
            ? '追查变化分别对原查找、无补读换序两读。另读无补读与原查找一次。'
            : name === 'transfer'
            ? '保留作者逐轮输入，搭档的话只用当时的摘记。相同条件另写一份首章初稿。'
            : name === 'mappedReading'
            ? '只读已有的两份第一章。换序读两次，只带双方共同收到的作者要求，不带搭档的建议或以往的评价。'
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
            : name === 'crossed'
            ? '分别取通用和助手最初交的独立开篇，各换一种办法另存修订。按篇轮换先后，互相不看对方的意见，不动以前的稿件。'
            : name === 'crossedReadings'
            ? '先看两份初稿各用哪种办法改得好，再看同样改法下哪份初稿更好。四组分别换序读两次，同文不重复发。'
            : name === 'editExperiment'
            ? '独立篇的两条修订路径各取同一份助手初稿。审改先读后决定是否试改，通读自修直接改一次或留原文。各自独立复核。'
            : name === 'positionReading'
            ? '检验是否偏爱后读的稿。沿用原两读的左右分配，先呈现右稿。另存两次判断，不替换原票。原票无效的篇目跳过。'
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
