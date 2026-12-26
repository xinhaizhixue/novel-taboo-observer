import type { StoryRoute } from '../../src/shared/types.js';
import { currentWritingIntent } from '../../src/shared/ideas.js';

export function combineStoryRoutes(routes: StoryRoute[], note: string, id: string): StoryRoute {
  if (routes.length < 2) throw new Error('至少选择两条路线才能组合');
  if (!note.trim()) throw new Error('组合路线需要说明如何取舍与组合');
  return {
    id,
    title: `组合：${routes.map((item) => item.title).join(' + ')}`,
    pitch: note.trim(),
    effect: routes.map((item) => item.effect).filter(Boolean).join('；'),
    causalChain: [...new Set(routes.flatMap((item) => item.causalChain))],
    tradeoffs: [...new Set(routes.flatMap((item) => item.tradeoffs))],
    risks: [...new Set(routes.flatMap((item) => item.risks))],
    followUpImpact: routes.map((item) => item.followUpImpact).filter(Boolean).join('；'),
    requiredSetup: [...new Set(routes.flatMap((item) => item.requiredSetup))],
    // Explicit combination instructions can reject the first route's opening.
    firstChapterGoal: undefined
  };
}

/** A route may carry forward the author's story constraints, never the agent's
 * paraphrase or permission to change a file. Keep complete clauses including negation. */
export function authorConstraints(objective:string,excerpts:unknown){
  if(!Array.isArray(excerpts))return [];
  const instructions=currentWritingIntent(objective,true);
  const boundary=/[，,。！？!?\n；;：:]/;
  const result=new Set<string>();
  for(const raw of excerpts){
    if(typeof raw!=='string')continue;
    const clause=raw.trim();
    if(!clause||clause.length>180||/授权|目标文件|联网|调用|写入文件|[Cc][Ll][Ii]|只[给说提].{0,6}建议|(?:不要|不|别|不得|不能)(?:动|写|改|修改)(?:文件|正文|稿件)/u.test(clause))continue;
    const start=instructions.indexOf(clause);
    if(start<0)continue;
    const left=instructions.slice(0,start).trimEnd(),right=instructions.slice(start+clause.length).trimStart();
    if(left&&!boundary.test(left.at(-1)!))continue;
    if(right&&!boundary.test(right[0])&&!boundary.test(clause.at(-1)!))continue;
    result.add(clause);
    if(result.size===5)break;
  }
  return [...result];
}
