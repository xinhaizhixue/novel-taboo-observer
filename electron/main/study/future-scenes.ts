import { futureScenes, otherPossibilities } from '../agents/future-scenes.js';
import { type StudyContext } from './copies.js';
import { trialProse } from './manuscript.js';
import { studyTurn } from './turn.js';

export const futureVersion = 'two-futures-1';

export async function tryFutures(ctx:StudyContext) {
  const {early,late} = futureScenes(ctx.item.brief.history);
  async function imagine(stage:string,prompt:string) {
    const result = await studyTurn(ctx, {
      role:'writer', stage, version:futureVersion, prompt,
    },trialProse(''));
    result.step.explanation=result.value;
    await ctx.update(stage+' · 已存试戏，不是交稿');
    ctx.signal.throwIfAborted();
    return result.value;
  }
  const a=await imagine('从开头试想',early);
  const b=await imagine('从近处试想',late);
  return otherPossibilities(a,b,parseInt(ctx.item.hash[0],16)%2===0);
}
