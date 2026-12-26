import {readingFixture} from './reading-fixture';
import {describe,it,expect} from 'vitest';
import { proofHints, editedRange } from '../src/shared/proofreading.js';
import { checkedSpotResult,focusRange,spotPrompt,reviewFingerprint,spotBundle,priorReading } from '../electron/main/agents/spot-check.js';
import { hashText } from '../electron/main/utils.js';
import { readingVersion } from '../electron/main/agents/capabilities.js';
import type { ObserverRunRequest,ProjectState } from '../src/shared/types.js';

function request(text:string):ObserverRunRequest{
  const left='远端材料不应发送'+ '风'.repeat(510)+'轻声说。';
  const content=left+text+'天'.repeat(510)+'结局未公开';
  return {adapterId:'codex',mode:'selection',snapshot:{id:'part',filePath:'manuscript/01.md',
    content,hash:hashText(content),selection:{start:left.length,end:left.length+text.length},editorVersion:8,createdAt:'T'}};
}
const check=(s:string,quote:string)=>checkedSpotResult(request(s),{summary:'选段建议',excerpt:s,comments:[{quote,summary:'位置',reason:'理由',suggestion:'可选改法'}]},'a');
describe('低打扰的随写检查',()=>{
  it('只在本机提示明显重复与遗留标记，保持 CRLF 和字符偏移',()=>{
    const phrase='今夜过了十二点，它就不再是我的了。';
    const content=['你去。','你去。',phrase,'',phrase,'【待查】','<<<<<<< HEAD'].join('\r\n');
    const hints=proofHints(content);
    expect(hints.map(h=>content.slice(h.start,h.end))).toEqual([phrase,'【待查】','<<<<<<< HEAD']);
    expect(hints[0].start).toBe(content.lastIndexOf(phrase));
    expect(proofHints('TODO: 核实\n'.repeat(10))).toHaveLength(6);
  });
  it('增删末尾、中间改字、空段与大段粘贴边界',()=>{
    const before='水'.repeat(2200)+'🚢'+'山'.repeat(2200);
    const after=before.replace('🚢','桨');
    const range=editedRange(before,after)!;
    expect(after.slice(range.start,range.end)).toContain('桨');
    expect(range.end-range.start).toBeLessThan(500);
    expect(editedRange(before,before)).toBeUndefined();
    expect(editedRange(before,'')).toBeUndefined();
    expect(editedRange('','江'.repeat(5000))?.start).toBe(2600);
    expect(editedRange(before,before.slice(0,-15))!.end).toBe(before.length-15);
  });
  it('交稿后的引句范围聚焦有改动的段落，删除后仍检查接缝',()=>{
    const before='以前的话。\n\n没有改动的动作。\n\n新的段落。';
    const after=before.replace('新的','改好的');
    const range=editedRange(before,after,5600,0)!;
    expect(after.slice(range.start,range.end)).toBe('改好的段落。');
    const deleted=before.slice(0,-7);
    const join=editedRange(before,deleted,5600,0)!;
    expect(deleted.slice(join.start,join.end).trim()).toContain('动作');
  });
  it('模型只看选段及少量相邻文本，引文只在选区内唯一匹配',()=>{
    const input=request('轻声说。');
    const prompt=spotPrompt(input);
    expect(prompt).not.toMatch(/结局未公开|远端材料不应发送/);
    expect(focusRange(input).before).toHaveLength(450);
    expect(check('轻声说。','轻声说。').issues[0].anchor.start).toBe(input.snapshot.selection!.start);
    expect(()=>check('停。停。','停。')).toThrow('唯一定位');
    expect(()=>check('撤船。','轻声说。')).toThrow('唯一定位');
    expect(()=>focusRange(request('词'.repeat(6001)))).toThrow('超过');
    expect(()=>focusRange(request('  '))).toThrow();
  });
  it('没有意见的局部判断也必须符合原句，无法确定唯一位置时不跳转',()=>{
    const read=(selected:string,excerpt:string)=>checkedSpotResult(request(selected),{summary:'读到这里才认出他。',excerpt,comments:[]},'b');
    expect(()=>read('她举起笔。','她拿起笔。')).toThrow('原句');
    expect(()=>read('她举起笔。','轻声说。')).toThrow('原句');
    expect(()=>read('她举起笔。',' ')).toThrow('原句');
    expect(read('她举起笔。','举起笔').excerpt?.start).toBe(request('她举起笔。').snapshot.selection!.start+1);
    expect(read('咚，咚。','咚').excerpt).toBeUndefined();
  });
  it('全文复用需核对审查方式、邻章、作者要求与有效结果',()=>{
    const input=request('轻声说。');
    input.mode='manual';
    const bundle=spotBundle(input.snapshot);
    const key=reviewFingerprint(input,bundle);
    expect(reviewFingerprint({...input,writingRequirements:'留白'},bundle)).not.toBe(key);
    expect(reviewFingerprint({...input,model:'other'},bundle)).not.toBe(key);
    bundle.sources.push({...input.snapshot,filePath:'manuscript/02.md',referenceOnly:true});
    expect(reviewFingerprint(input,bundle)).not.toBe(key);
    const state={agentTasks:[{id:'p',reviewKey:key,state:'completed',role:'observer'}],reviews:[{...readingFixture([input.snapshot.filePath],input.snapshot.hash,input.snapshot.content),taskId:'p'}]} as unknown as ProjectState;
    expect(priorReading(input,state,key)?.reused).toBe(true);
    expect(priorReading({...input,force:true},state,key)).toBeUndefined();
    state.reviews![0].stale=true;
    expect(priorReading(input,state,key)).toBeUndefined();
    state.reviews![0].stale=false;
    state.reviews![0].status='incomplete';
    expect(priorReading(input,state,key)).toBeUndefined();
  });
});


it('省略、材料缺口及节选标注影响实际审阅，不可以静默复用',()=>{
  const input=request('走了两步。');
  input.mode='manual';
  const bundle=spotBundle(input.snapshot);
  input.contextPack={...input.contextPack,gaps:[],items:[
    {kind:'canon',source:'canon/资料.md',title:'人物',included:true,content:'简称',truncated:false}
  ]} as unknown as NonNullable<typeof input.contextPack>;
  const key=reviewFingerprint(input,bundle);
  expect(reviewFingerprint(input,{...bundle,gaps:['参考不全']})).not.toBe(key);
  expect(reviewFingerprint(input,{...bundle,omittedPaths:['manuscript/第二章.md']})).not.toBe(key);
  const pack=input.contextPack;
  expect(reviewFingerprint({...input,contextPack:{...pack,gaps:['这章没有时间记录']}},bundle)).not.toBe(key);
  pack.items[0].truncated=true;
  expect(reviewFingerprint(input,bundle)).not.toBe(key);
});

it('只沿用当前整章报告中已逐条定位的同一版本复查，不沿用未知、旧报告或已更新的依据',()=>{
  const input=request('轻声说。');
  const {filePath,hash,content}=input.snapshot;
  const target={filePath,commentId:'note',summary:'过渡',suggestion:'调整一句',version:'v1',quote:content};
  input.mode='review';
  input.commentId=target.commentId;
  input.recheckTargets=[target];
  const bundle=spotBundle(input.snapshot);
  const key=reviewFingerprint(input,bundle);
  const report={...readingFixture([filePath],hash,content),status:'findings',recheckTargets:[target],
    rechecks:[{filePath,commentId:target.commentId,result:'partial',version:target.version,quote:content,reason:'转折还有距离',
      anchor:{start:0,end:content.length,quote:content,filePath,snapshotHash:hash}}]};
  const state={agentTasks:[{role:'observer',state:'completed',reviewKey:key,id:report.taskId}],
    comments:[{id:'note',version:'current',recheckReportId:report.id}],reviews:[report]} as unknown as ProjectState;
  expect(priorReading(input,state,key)?.reused).toBe(true);
  state.reviews[0].changedMaterials=['planning/计划.md'];
  expect(priorReading(input,state,key)).toBeUndefined();
  delete state.reviews[0].changedMaterials;
  state.comments[0].recheckReportId='later';
  expect(priorReading(input,state,key)).toBeUndefined();
  state.comments[0].recheckReportId=report.id;
  state.reviews[0].rechecks![0].result='unknown';
  expect(priorReading(input,state,key)).toBeUndefined();
  expect(reviewFingerprint({...input,recheckTargets:[{...target,version:'v2'}]},bundle)).not.toBe(key);
});

it('随写、解释和改动检查不把批注当正文，含跨选段边界的批注也遮住',()=>{
  const quote='她举起笔。';
  const sample=request('<!--私下笔记🚢-->'+quote+'<!--结局安排-->');
  const {snapshot}=sample;
  const start=snapshot.content.indexOf('笔记');
  const end=snapshot.content.indexOf('安排')+2;
  snapshot.selection={start,end};
  for (const mode of ['manual','explain','automatic','selection'] as const) {
    const prompt=spotPrompt({...sample,mode});
    expect(prompt).toContain(quote);
    expect(prompt).not.toMatch(/私下|笔记|结局|安排/);
  }
  const result=checkedSpotResult(sample,{excerpt:quote,summary:'笔在她手里',comments:[]},'read');
  expect(result.excerpt?.start).toBe(snapshot.content.indexOf(quote));
  expect(()=>checkedSpotResult(sample,{excerpt:'笔记',summary:'引用错误',comments:[]},'read')).toThrow();
  expect(()=>checkedSpotResult(sample,{excerpt:quote,summary:'位置',comments:[{quote:'笔记',summary:'改字',reason:'笔误',suggestion:'删掉'}]},'read')).toThrow();
  snapshot.selection={start,end:start+2};
  expect(()=>spotPrompt(sample)).toThrow();
});

it('选段提问区分阅读事实、推断和多种读法，另一个问题或普通检查必须重新判断',()=>{
 const page=request('她把书递回去。一转头，就把自己的名字写在了扉页上。');
 const ask={...page,question:'此时能确定书在谁手里吗？'};
 const prompt=spotPrompt(ask);
 expect(prompt).toContain('作者只问这一点');
 expect(prompt).toContain('推断');
 expect(prompt).toContain('其他读法');
 expect(prompt.match(/此时能确定书在谁手里吗？/gu)).toHaveLength(1);
 expect(prompt).not.toMatch(/远端材料不应发送|结局未公开/);
 expect(spotPrompt(page)).toContain('物件');
 expect(spotPrompt(page)).not.toContain(ask.question);
 expect(reviewFingerprint(page,spotBundle(page.snapshot))).not.toBe(reviewFingerprint(ask,spotBundle(ask.snapshot)));
});

it('只问选中句时，前文和后文均不能进入阅读材料，附带范围不同不能复用结论', () => {
  const input={...request('我只听过一回。'),question:'叙述者知道多少？'};
  const bundle=spotBundle(input.snapshot);
  const tight={...input,selectedOnly:true as const};
  expect(spotPrompt(input)).toContain('轻声说。');
  expect(focusRange(tight)).toMatchObject({before:'',after:'',text:'我只听过一回。'});
  expect(spotPrompt(tight)).toContain('我只听过一回。');
  expect(spotPrompt(tight)).not.toMatch(/轻声说|风风|天天/);
  expect(reviewFingerprint(tight,bundle)).not.toBe(reviewFingerprint(input,bundle));
});

it('仅编辑试读追问人物为什么这样做、读者有没有亲历关键处，不改变读者试读和局部检查', () => {
  const input = request('当前正文。');
  const reader = { ...input, lens: 'reader' as const };
  const editor = { ...input, lens: 'editor' as const };
  expect(spotPrompt(editor)).toContain('缺了来由');
  expect(spotPrompt(editor)).toContain('只听到了结果');
  expect(spotPrompt(editor)).toContain('跳过');
  expect(spotPrompt(reader)).not.toContain('只听到了结果');
  expect(spotPrompt(input)).not.toContain('只听到了结果');
  expect(readingVersion(reader)).toBe('2026.12.17.44');
  expect(readingVersion(editor)).toBe('2026.12.26.4');
  expect(spotPrompt(editor)).toContain('最想看的那一下');
  expect(spotPrompt(reader)).not.toContain('最想看的那一下');
  expect(readingVersion(input)).toBe('2026.12.16.24');
  expect(spotPrompt(reader)).not.toContain('缺了来由');
  expect(spotPrompt(input)).not.toContain('缺了来由');
  expect(spotPrompt(editor)).toContain('comments 留空');
  expect(spotPrompt(editor)).not.toContain('远端材料不应发送');
});
