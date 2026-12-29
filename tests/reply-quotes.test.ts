import { describe, expect, it, vi } from 'vitest';
import { checkReplyQuotes, replyQuotes } from '../src/shared/reply-quotes';

const first = {path:'manuscript/一.md',hash:'1'.repeat(64)};
const next = {path:'manuscript/二.md',hash:'2'.repeat(64)};
const a = '隔壁正在排练。';
const b = '你也唱一遍！';
describe('从这轮回答回到一起读过的稿子',()=>{
  it('只取成对引号里的短句，保留标点，合并重复，略去单声应答和超长引句',()=>{
    const text = '今天“嗯。” 她又说“'+a+'”他说「'+b+'」原来是“'+a+'”。\n"还有人要来吗"『请你喝杯茶』“'+'甲'.repeat(181)+'”';
    expect(replyQuotes(text)).toEqual([a,b,'还有人要来吗','请你喝杯茶']);
    expect(replyQuotes('前“她想试试”后“谁也\n别说”')).toEqual(['她想试试']);
  });
  it('同一句可能在几章，按读过的顺序各给第一处，前后文遇批注即停',async()=>{
    const read=vi.fn(async(path:string)=>path===first.path
      ? {...first,content:'# 头一章\n\n<!--私话-->他问：“'+a+'” 她点头。<!--以后-->别忘'}
      : {...next,content:'门后'+a+'有人回来，'+b+'\n\n'+a});
    const r=await checkReplyQuotes([b,a],[next,first],read);
    expect(r.skipped).toEqual([]);
    expect(read.mock.calls.map(row=>row[0])).toEqual([next.path,first.path]);
    expect(r.matches[0].hits.map(h=>h.path)).toEqual([next.path]);
    expect(r.matches[1].hits).toMatchObject([{...next,before:'门后'},{...first,before:'他问：“',after:'” 她点头。'}]);
    expect(JSON.stringify(r)).not.toMatch(/私话|以后|别忘|头一章/);
  });
  it('题目、隐去的字、隔开的话、改一个标点和切开字形均不能作证',async()=>{
    const read=async()=>({...first,content:'# '+a+'\n<!--'+a+'-->\n隔壁正<!--私-->在排练。\n你也唱一遍？\n这首曲子a\u0301'});
    const r=await checkReplyQuotes([a,b,'这首曲子a'],[first],read);
    expect(r.matches.map(t=>t.hits)).toEqual([[],[],[]]);
  });
  it('改过或无法读的章不能替原答背书，别的章还能查。路径错误、重复和越界不发起读取',async()=>{
    const read=vi.fn(async(path:string)=>path===first.path ? {...first,content:b} : {...next,hash:'a'.repeat(64),content:a});
    const r=await checkReplyQuotes([b,a],[next,first],read);
    expect(r.skipped.map(t=>t.path)).toEqual([next.path]);
    expect(r.matches[0].hits).toHaveLength(1);
    expect(r.matches[1].hits).toHaveLength(0);
    read.mockClear();
    for(const refs of [[first,first],[first,{...next,path:'research/旧稿.md'}],Array(61).fill(first)]){
      await expect(checkReplyQuotes([b],refs,read)).rejects.toThrow();
    }
    expect(read).not.toHaveBeenCalled();
  });
});
