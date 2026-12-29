import { expect, it } from 'vitest';
import { checkPages, fitIdeaRange, ideaPage, resolvePages, type IdeaPage } from '../src/shared/idea-pages';
import { manuscriptLengths } from '../src/shared/manuscript';

const paths = Array.from({length:65},(_,i)=>'manuscript/第'+(i+1)+'章.md');
const page = (i:number, n:number):IdeaPage=>({path:paths[i],hash:String(i).repeat(64),text:'云'.repeat(n)});

it('可选的两头恰好到六十章，已选过的在范围外也占位置，资料不全不猜',()=>{
  const sizes = new Map(paths.map(p=>[p,7]));
  const result = fitIdeaRange(paths.slice(1),[page(0,10)],sizes);
  expect(result.last).toBe(paths[59]);
  expect(result.first).toBe(paths[6]);
  expect(fitIdeaRange(paths.slice(0,60),[],sizes)).toEqual({problem:''});
  sizes.delete(paths[35]);
  expect(fitIdeaRange(paths,[],sizes)).toEqual({problem:expect.stringContaining('60 章')});
});

it('十六万字符正好能放下，已选正文即使目录换版也按当时预览扣除',()=>{
  const earlier = paths.slice(0,13).map((_,i)=>page(i,12000));
  const sizes = new Map(paths.map(p=>[p,1]));
  sizes.set(paths[13],4000);
  expect(fitIdeaRange([paths[13]],earlier,sizes).problem).toBe('');
  expect(()=>checkPages([...earlier,page(13,4000)])).not.toThrow();
  expect(()=>checkPages([...earlier,page(13,4000),page(14,1)])).toThrow(/16 万/);
  expect(fitIdeaRange(paths.slice(13,15),earlier,sizes)).toMatchObject({last:paths[13],first:paths[14]});
  expect(fitIdeaRange([paths[14]],[...earlier,page(13,4000)],sizes))
    .toEqual({problem:expect.stringContaining('16 万'),first:undefined,last:undefined});
});

it('预估和可见正文用同一计量，估得下也要核对最后发出的版本',async()=>{
  const sample={path:paths[0],hash:'a'.repeat(64),content:'# 第1章\n\n春<!--批语-->雨\n\n𠮷'};
  const selected=ideaPage(sample);
  expect(manuscriptLengths(sample.content).readingLength).toBe(selected.text.length);
  await expect(resolvePages([selected],async()=>({...sample,hash:'b'.repeat(64)}))).rejects.toThrow(/已变化/);
});
