import { expect, it, vi } from 'vitest';
import { anchor, cueWord, currentTrail, joinTrail, type Trail } from '../src/shared/prior-trail';
import { mentionsBefore, precedingText } from '../src/shared/prior-text';
import type { ProjectFile } from '../src/shared/types';

const [a,b,c,d,e] = ['第九章','第十章','第十一章','第十二章','第十三章'].map(x=>'manuscript/'+x+'.md');
const files = [e,a,c,b,d].map(path=>({path,category:'manuscript',hash:'v'})) as ProjectFile[];
const first = '早先答应了。阿岩提起灯。次晨出发。';
const from = anchor(mentionsBefore(first,a,'v','阿岩',first.length,1)[0]);
const time: Trail = { from, cue: {kind:'time'} };
const text = '两天后。\r\n阿岩。<!--天亮-->𠮷。黎明时说好了，再见。阿岩保密。明天见。';
const start = text.lastIndexOf('阿岩');
const passage = {filePath:d,hash:'dirty',start,end:start+2,quote:'阿岩'};
const load = (s: Record<string,string>) => vi.fn(async(file:ProjectFile)=>({hash:'v',content:s[file.path]}));

it('从早先引句接着读，人物没有再次出场也能看到中途的时间和改口。显示片段不越过两端',async()=>{
  const read = load({[a]:first,[b]:'又过一夜。<!--反悔。-->',[c]:'改口。天色才刚亮。'});
  const ask={path:d,term:'先生',alias:'阿岩'};
  const page=await precedingText({...ask,trail:time},files,read);
  expect(read.mock.calls.map(([f])=>f.path)).toEqual([a,b,c]);
  expect(page.hits.map(h=>h.quote)).toEqual(['次晨','一夜','天色才刚亮']);
  expect(page.hits[0].before).toBe('提起灯。');
  const decision=await precedingText({...ask,trail:{from,cue:{kind:'promise'}}},files,read);
  expect(decision.hits.map(h=>h.quote)).toEqual(['改口']);
  const local=currentTrail(text,passage,time);
  expect(local.hits.map(h=>h.quote)).toEqual(['两天后','黎明']);
  const localFrom=anchor(mentionsBefore(text,d,'dirty','阿岩',start,1)[0]);
  const near=currentTrail(text,passage,{...time,from:localFrom});
  expect(near.hits).toEqual([expect.objectContaining({quote:'黎明',start:text.indexOf('黎明'),before:'。 𠮷。',hash:'dirty'})]);
  expect(JSON.stringify([page,decision,local,near])).not.toMatch(/保密|明天|反悔|早先|天亮/);
});

it('单独看星期和日期，保留过往约好的日子，分开座号和明确的月日',async()=>{
  const read=load({
    [a]:first+'礼拜六不来。',
    [b]:'小周一开口，说七排二十号有空。上上个星期日也有。',
    [c]:'𠮷。2023年12月31日。五月初六，下周三。八月十五。一月一千。'
  });
  const dates:Trail={from,cue:{kind:'calendar'}};
  const prior=await precedingText({path:d,term:'阿岩',trail:dates},files,read);
  const content='昨天。<!--周末-->周<!--省略-->五。正月初一。今晚。腊月廿九。２月１号。今儿一早。阿岩。下星期天。';
  const at=content.indexOf('阿岩');
  const selected={...passage,start:at,end:at+2};
  const local=currentTrail(content,selected,dates);
  expect(joinTrail(prior,local).hits.map(h=>h.quote)).toEqual([
    '礼拜六','上上个星期日','2023年12月31日','五月初六','下周三','八月十五','正月初一','腊月廿九','２月１号'
  ]);
  for(const h of local.hits)expect(content.slice(h.start,h.end)).toBe(h.quote);
  expect(currentTrail(content,selected,time).hits.map(h=>h.quote)).toEqual([
    '昨天','正月初一','今晚','腊月廿九','２月１号','今儿一早'
  ]);
  expect(currentTrail(content,selected,{from,cue:{kind:'change'}}).hits).toHaveLength(0);
  expect(JSON.stringify(local)).not.toMatch(/下星期天|周末|省略/);
});

it('周不一定指星期，月份并列不当成月日，仍可按原字寻找',()=>{
  const s='周二娘说每周二来。每周一次，三周两次。四周一片黑。九月十月都是这样。周五下午改到星期一。周末姐姐来。阿岩。';
  const at=s.indexOf('阿岩');
  const look=(cue:Trail['cue'])=>currentTrail(s,{...passage,start:at,end:at+2},{from,cue}).hits.map(h=>h.quote);
  expect(look({kind:'calendar'})).toEqual(['每周二','周五','星期一','周末']);
  expect(look({kind:'word',word:'周二'})).toEqual(['周二','周二']);
});

it('词句按字面查。前后文和批注不能拼成一次出现，正文偏移不被注释、换行或增补字符挤掉',()=>{
  const literal='小[楼].*';
  const s='小[楼]<!--作者-->.*。小楼。𠮷\r\n'+literal+'。阿岩。'+literal;
  const at=s.indexOf('阿岩');
  const hit=currentTrail(s,{...passage,start:at,end:at+2},{from,cue:{kind:'word',word:literal}});
  expect(hit.hits).toEqual([expect.objectContaining({start:s.indexOf(literal),quote:literal,after:'。'})]);
  for(const word of ['a\nb','甲'.repeat(41),'…','\0','   ',undefined,5])expect(cueWord(word)).toBe('');
  expect(()=>currentTrail(text,passage,{from,cue:{kind:'word',word:''}})).toThrow('词句');
  expect(()=>currentTrail(text,passage,{...time,from:{...from,path:d,hash:'dirty',start,end:start+2}})).toThrow('变动');
  expect(()=>currentTrail(text,{...passage,quote:'大岩'},time)).toThrow('变动');
});

it('分页可停在一章中间，重读起点和断点后继续。换版、暗注、错误顺序及越界均拒绝',async()=>{
  const many='答应。'.repeat(41);
  const content={[a]:first,[b]:many,[c]:'反悔。'};
  const read=load(content);
  const ask=(trail:Trail)=>precedingText({path:d,term:'阿岩',trail},files,read);
  const q:Trail={from,cue:{kind:'promise'}};
  const p=await ask(q);
  expect(p.hits).toHaveLength(18);
  expect(p.more).toBe(true);
  expect(read.mock.calls.map(([f])=>f.path)).toEqual([a,b]);
  const after=anchor(p.hits.at(-1)!);
  const second=await ask({...q,after});
  const third=await ask({...q,after:anchor(second.hits.at(-1)!)});
  expect(third.more).toBe(false);
  expect(p.hits.concat(second.hits,third.hits).map(h=>h.start)).toEqual([...Array.from({length:41},(_,i)=>i*3),0]);
  for (const bad of [{...from,hash:'old'},{...from,start:1},{...from,end:1},{...from,path:d},{...from,path:e},{...from,path:'canon/设定.md'}])
    await expect(ask({...q,from:bad})).rejects.toThrow('变动');
  for(const bad of [from,{...after,hash:'old'},{...after,path:d},{...after,path:e}])
    await expect(ask({...q,after:bad})).rejects.toThrow('变动');
  content[a]='丙'.repeat(from.start-4)+'<!--阿岩-->';
  await expect(ask({...q,after})).rejects.toThrow('变动');
  expect(read.mock.calls.every(([f])=>[a,b,c].includes(f.path))).toBe(true);
});

it('原文读不到不能假装从它开始。中间缺章明确提示，不用当前章补齐',async()=>{
  const read=load({[a]:first,[b]:'天亮',[c]:'入夜'});
  const query={path:d,term:'阿岩',trail:time};
  const hide=(path:string)=>files.map(f=>({...f,unreadable:f.path===path}));
  expect(await precedingText(query,hide(b),read)).toMatchObject({skipped:1,more:false});
  await expect(precedingText(query,hide(a),read)).rejects.toThrow('变动');
  await expect(precedingText({...query,term:'旁人'},files,read)).rejects.toThrow('引句');
  await expect(precedingText({...query,resumeAfter:c},files,read)).rejects.toThrow('引句');
});

it('先看两头跨章合并，略过缺章，保留锚点和前后文边界。拒绝混用分页断点和错误开关',async()=>{
  const read=load({[a]:first+'天亮。'.repeat(60), [c]:'<!--入夜-->次晨。'});
  const chapters=files.map(f=>({...f,unreadable:f.path===b}));
  const ask=(trail:Trail)=>precedingText({path:d,term:'阿岩',trail},chapters,read);
  const q={...time,ends:true} as const;
  const earlier=await ask(q);
  expect(read.mock.calls.map(([f])=>f.path)).toEqual([a,c]);
  expect(earlier).toMatchObject({more:true,skipped:1});
  const view=joinTrail(earlier,currentTrail(text,passage,q),true);
  expect(view.hits.map(h=>h.quote)).toEqual(['次晨','天亮','天亮','次晨','两天后','黎明']);
  expect(view.hits.map(h=>h.path)).toEqual([a,a,a,c,d,d]);
  expect(view.hits.at(-1)).toMatchObject({hash:'dirty',start:text.indexOf('黎明')});
  expect(JSON.stringify(view)).not.toMatch(/早先|入夜|保密|明天/);
  expect(view.skipped).toBe(1);
  for(const bad of [{...q,after:anchor(earlier.hits[0])},{...q,ends:'yes'} as unknown as Trail,{...q,from:{...from,hash:'old'}}])
    await expect(ask(bad)).rejects.toThrow('变动');
  expect(()=>currentTrail(text,passage,{...q,after:anchor(view.hits.at(-1)!)})).toThrow('变动');
});

it('恰好六处不省略。从上一章跨到未存稿的一组最多十八处，顺着翻不重复跳段',async()=>{
  const local=(n:number,trail:Trail)=>{
    const start=n*2;
    return currentTrail('次晨'.repeat(n)+'阿岩天亮',{...passage,start,end:start+2},trail);
  };
  const six=local(6,{...time,ends:true});
  expect(six.more).toBe(false);
  expect(six.hits.map(h=>h.start)).toEqual([0,2,4,6,8,10]);
  const seven=local(7,{...time,ends:true});
  expect(seven.more).toBe(true);
  expect(seven.hits.map(h=>h.start)).toEqual([0,2,4,8,10,12]);
  for(const n of [0,1,2,3,4,6,7,17,18,19,39]){
    const read=load({[a]:first,[b]:'天亮。'.repeat(n),[c]:'夜色'});
    const ask=(trail:Trail)=>precedingText({path:d,term:'阿岩',trail},files,read);
    const view=joinTrail(await ask({...time,ends:true}),six,true);
    let after, hits=[];
    for(;;){
      const trail={...time,after};
      const page=after?.path===d?local(6,trail):joinTrail(await ask(trail),local(6,trail));
      expect(page.hits.length).toBeLessThanOrEqual(18);
      hits.push(...page.hits);
      if(!page.more)break;
      expect(page.hits.length).toBe(18);
      after=anchor(page.hits.at(-1)!);
    }
    expect(hits).toHaveLength(n+7);
    expect(new Set(hits.map(h=>h.path+h.start)).size).toBe(n+7);
    expect(view.hits).toEqual(hits.slice(0,3).concat(hits.slice(-3)));
  }
});
