import { intentChoice } from '../../../src/shared/intent-choice.js';
import { hasDraftedChapter } from '../../../src/shared/manuscript.js';
import type { AgentRunRequest, WritingMode } from '../../../src/shared/types.js';
import type { Skill } from './capabilities.js';
import type { writingHints } from './style-context.js';

export const craft: Record<WritingMode, string> = {
  reread:
    '请以熟练的中文小说作者兼编辑的眼光把刚写好的稿子放回全部原始资料和我的创作要求中通读、自查。独立取舍，可以重新推敲、修改、打磨，也可以保留原稿。给我你认为最好的一个定稿。下方稿件和资料只供阅读。',
  continue:
    '人物当下想要什么，习惯怎样去要？让他自己试，也给旁人照自己的心思办事的余地。写到你最在意的地方，读者已经跟他们经过了什么，能尝出这一刻的滋味？顺着动作和话头连读，舍不得走的地方写足，旁处尽可直说或跳过。',
  revise:
    '按作者指出的问题确定改动范围。连着上一句和下一句读，哪里真会绊住？补信息时可以换个落脚处，试着用对方的反应接住上句，别把新修饰都挂在一个名词前。辨别机械罗列步骤和刻意的回环，原句更好就保留。',
  polish:
    '把原句和试改放回前后文念一遍。换个动词、主语或停顿，动作还清楚吗？人的口气、看事的眼光，有时正在那句不大顺的中文里。没有把握更好就留原句。',
  rewrite:
    '找出作者想改变的阅读感受。可以换进场时机、信息先后或人物追求目的的办法，让他在新的过程中自己做出选择。复核必须留下的细节和下场戏的起因。',
  expand:
    '在指定的一瞬多待一会儿。这个人有心看什么，又错过什么？让动作遇到具体的人和物，写出当时的迟疑或兴味。保住原来的时长感、声音和事实。',
  compress:
    '先找最舍不得丢的一句。删减重说、预告和事后解释，保住动作缘由、对白停顿和情绪落脚。连读删口两边，仍能跟着人走过去吗？',
  dialogue:
    '各人想办的未必是同一件事。听着上句往下接，哪个字让这个人偏在此刻开口？他肯答对方哪半句，又想从谁嘴里听出什么？照各人惯用的说法和称呼写。',
  baseline: '',
};

// Evidence of a lead-in has to be in this request. An empty target in the
// opening chapters can still follow a fully written scene.
export function hasLeadIn(input: AgentRunRequest) {
  return input.contextPack?.items.some((row) =>
    row.included &&
    (row.kind === 'current-buffer' || (row.kind === 'manuscript' && row.retrieval === 'previous')) &&
    hasDraftedChapter(row.content)
  ) ?? false;
}

export const carryForward =
  '听听前文看人说事的口气，哪里肯细讲，哪里一句就过去了。接住未尽的事，把读者已经历过的也算进去。上回的事还留在哪个人身上？顺着话头和动作连读，若有人改了主意，什么使他偏在这时肯这么做？';

const scenes: Array<Skill & { pattern: RegExp }> = [
  {
    id: 'payoff',
    label: '回收与回报',
    pattern: /伏笔|兑现|回收|揭晓|高潮|阶段回报|真相大白/gu,
    text: '顺着读者记得的旧细节，让它在眼下的选择中起作用。分清谁当时就知道，谁到现在才懂。让得到或失去的东西改变下一步，留给读者认出来的乐趣。',
  },
  {
    id: 'action',
    label: '行动与方位',
    pattern: /追逐|追击|交手|逃脱|突围|打斗|动作戏|混战|巷战|行动场面/gu,
    text: '跟住视点人物此刻能听见、够到和来不及做的事。复杂处先让读者摸清彼此的位置，再从前一招的后果长出下一招。',
  },
  {
    id: 'ensemble',
    label: '多人对话',
    pattern: /多人|群像|三人对话|众人|群戏|轮番|七嘴八舌/gu,
    text: '让在场的人各有要办的事和不便说的话。谁听岔了，谁装作没听见，谁一开口就让别人换了说法？不必依次发言。',
  },
  {
    id: 'emotion',
    label: '情绪延续',
    pattern: /情绪|伤心|难过|克制|动人|情感积累|感动|激动|压抑|委屈|心疼/gu,
    text: '给感情一点来路。留意人物照旧想做却做不下去，或者出乎意料做得很在行的事。让刚受的那一下影响后来怎么看人、怎么说话，点到多深听原作的。',
  },
  {
    id: 'still',
    label: '日常与留白',
    pattern: /安静|日常|平静|松弛|闲笔|慢下来|舒缓/gu,
    text: '允许一件日常小事按自己的时间发生。兴趣可以落在人物独有的讲究、彼此的默契、周遭的声音和空闲里。无需额外安排冲突或转折。',
  },
  {
    id: 'choice',
    label: '关键选择',
    pattern: /关键选择|抉择|左右为难|两难|背叛|决裂/gu,
    text: '让另一条路也真的走得通。读者能从这个人过去做过的事，看出他为什么偏偏舍不下这点东西，也能看到他为此放掉了什么。',
  },
  {
    id: 'routes',
    label: '构思后试写',
    pattern: /先构思|想几种|多想几种|不同走法|不同方向|几种可能/gu,
    text: '可以先在心里试两种后果不同的走法，挑更贴近作者本意、更像这些人会做的一种写下去。只交完整的那一稿。',
  },
];
export function sceneFocus(input: AgentRunRequest, hints: ReturnType<typeof writingHints>) {
  if (input.mode === 'polish' || input.mode === 'compress') return;
  if (input.mode === 'revise') {
    const note = input.commentIds?.length || input.authorReviewId ? input.revisionNote ?? '' : input.objective;
    const request = intentChoice(note);
    if (request?.role === 'writer' && request.focus === 'emotion') {
      const { id, label, text } = scenes.find((s) => s.id === 'emotion')!;
      return { id, label, text };
    }
    return;
  }
  const best = scenes
    .flatMap(({ pattern, ...skill }) => {
      const rank = hints.rank(pattern, true);
      return rank ? [{ skill, ...rank }] : [];
    })
    .sort((a, b) => a.source - b.source || b.clause - a.clause || a.offset - b.offset)[0];
  return best?.skill;
}
