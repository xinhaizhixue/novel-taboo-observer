import { it, expect } from 'vitest';
import {
  outputInstructions,
  outputSchema,
  prepareWriting,
  writingFormat,
} from '../electron/main/agents/writer-output';
import { hashText } from '../electron/main/utils';
import { splitWriting } from '../electron/main/agents/split-writing';
import type { AgentRunRequest, WritingMode } from '../src/shared/types';
const path = 'manuscript/第1章.md';
const content = '# 标题\r\n\r\n先前有重复。\r\n　重复。\r\n后面。';
const hash = hashText(content);
const targets = new Map([[path, { path, content, hash, size: 1, modifiedAt: '' }]]);
const start = content.indexOf('　');
const quote = '　重复。\r\n';
const passage = { filePath: path, start, end: start + quote.length, quote, hash };
const input: AgentRunRequest = {
  adapterId: 'codex',
  scope: [path],
  role: 'writer',
  mode: 'continue',
  objective: '测试',
  completionCriteria: [],
};
const write = (text: string) => JSON.stringify({ action: 'write', text });
const whole = (value:string):AgentRunRequest=>({
  ...input, mode:'reread',compareRevision:true,writePaths:[path],
  contextPack:{items:[{kind:'current-buffer',source:path,hash:hashText(value),content:value,included:true}]} as AgentRunRequest['contextPack'],
});
it('已经有稿的分次接写核对整章，两次新增和备份都保留原稿换行与字节',async()=>{
  const request={...input,writePaths:[path],twoPart:true,twoPartFromHash:hash,contextPack:whole(content).contextPack};
  const existing=request.contextPack!.items[0];
  for(const change of [{included:false},{source:'另一本'},{truncated:true},{hash:'另一稿'},{content:content.slice(3)}]){
    const other={...request,contextPack:{...request.contextPack!,items:[{...existing,...change}]}};
    expect(()=>splitWriting(other,targets,async()=>{})).toThrow(/完整原稿/);
  }
  let stored='';
  const parts=splitWriting(request,targets,async edit=>{stored=edit.after})!;
  const held=await parts.hold(write('往下接。\n\n有人来。'),'本次任务');
  expect(stored).toBe(content+'\r\n\r\n往下接。\r\n\r\n有人来。');
  expect(held?.saved.hash).toBe(hashText(stored));
  expect(prepareWriting(held!.continuation,targets,write('下一段。')).edits[0].after)
    .toBe(stored+'\r\n\r\n下一段。');
  expect(()=>prepareWriting(held!.continuation,new Map([[path,{...targets.get(path)!,hash:'另存'}]]),write('末段。'))).toThrow();
});
it('通读改一版只取整章正文，保留章题、换行、保护句，允许交回同文',()=>{
  const request=whole(content);
  expect(writingFormat(request)).toBe('chapter');
  expect(outputInstructions(request)).toContain('不重写章题');
  expect(outputInstructions(request)).toContain('keep');
  const next='先前有重复。\n\n他走了。';
  expect(prepareWriting(request,targets,write(next)).edits[0].after).toBe('# 标题\r\n\r\n先前有重复。\r\n\r\n他走了。');
  expect(prepareWriting(request,targets,write(content.slice(content.indexOf('先前')).replaceAll('\r',''))).advice).toBe('kept');
  expect(prepareWriting(request,targets,JSON.stringify({action:'keep',text:'最后一句值得留'})).advice).toBe('kept');
  for(const bad of ['# 标题\n他走了。','<!--夹带-->他走了。','第二章\n\n他走了。','   '])
    expect(()=>prepareWriting(request,targets,write(bad))).toThrow();
  expect(()=>prepareWriting({...request,keepPassages:[{...passage,quote:'　重复',end:start+3}]},targets,write(next))).toThrow(/原句/);
});
it('通读带行内批注或小标题的书稿时按位置交改动，不准吞掉或改写原注和标题',()=>{
  const annotated='# 第一章\n\n她看见<!--我的话-->他。\n## 过了一年\n她想起他。';
  const request=whole(annotated);
  const saved=new Map([[path,{...targets.get(path)!,content:annotated,hash:hashText(annotated)}]]);
  expect(writingFormat(request)).toBe('edits');
  const replace=(original:string,replacement:string)=>prepareWriting(request,saved,JSON.stringify({
    disposition:'edit',summary:'读感',files:[{path,changes:[{kind:'replace',original,replacement}]}],notes:[],
  }));
  expect(replace('她想起他。','她想起他来。').edits[0].after).toBe(annotated.replace('想起他。','想起他来。'));
  for(const text of ['<!--我的话-->','# 第一章','## 过了一年'])
    expect(()=>replace(text,'另一行')).toThrow();
  expect(()=>replace('她想起他。','<!--又一批注-->她改口。')).toThrow();
  expect(()=>replace('她想起他。','第三章 新的一天\n她改口。')).toThrow();
  expect(()=>replace('她看见<!--我的话-->他。','<!--我的话-->她看见他。')).toThrow();
});

it('通读时印刷体章题及尾部换行保留，原稿有另存改动则拒绝交付',()=>{
  const old='第一章 夜里\n\n他走了。\n\n';
  const request=whole(old);
  const saved=new Map([[path,{...targets.get(path)!,content:old,hash:hashText(old)}]]);
  expect(prepareWriting(request,saved,write('他没走。')).edits[0].after).toBe('第一章 夜里\n\n他没走。\n\n');
  expect(()=>prepareWriting(request,targets,write('他没走。'))).toThrow(/变化/);
  expect(writingFormat(whole('# 两行\n\n两行'))).toBe('edits');
  expect(writingFormat(whole('第一章 夜里\n\n甲。\n第二节\n乙。'))).toBe('edits');
});

it('单一追加无需填写路径、附加理由和记忆。程序定位并保留旧换行', () => {
  const prompt = outputInstructions(input);
  expect(prompt).not.toMatch(/replacement|original|notes|files|路径/);
  expect(outputSchema(input).required).toEqual(['action', 'text']);
  expect(prepareWriting(input, targets, write('再写\n下一行。')).edits[0]).toMatchObject({
    path,
    before: content,
    hash,
    after: content + '\r\n\r\n再写\r\n下一行。',
  });
});
it.each(['polish', 'dialogue', 'compress', 'expand', 'rewrite', 'revise'] as WritingMode[])(
  '选段 %s 只替换选中实例，保留外部换行、缩进和作者保护句',
  (mode) => {
    const request = {
      ...input,
      mode,
      passage,
      keepPassages: [{ ...passage, quote: '　重复', end: start + 3 }],
    };
    expect(writingFormat(request)).toBe('passage');
    expect(prepareWriting(request, targets, write('重复的。')).edits[0].after).toBe(
      content.replace('　重复。', '　重复的。')
    );
    expect(() => prepareWriting(request, targets, write('抹掉。'))).toThrow();
    expect(() =>
      prepareWriting({ ...request, passage: { ...passage, hash: 'old' } }, targets, write('重复的。'))
    ).toThrow();
  }
);
it('保留和询问均无正文操作，不能把保留用于追加', () => {
  const keep = JSON.stringify({ action: 'keep', text: '声音合适' });
  expect(prepareWriting({ ...input, mode: 'polish', passage }, targets, keep)).toMatchObject({
    edits: [],
    advice: 'kept',
  });
  expect(prepareWriting(input, targets, JSON.stringify({ action: 'ask', text: '不确定' }))).toMatchObject({
    edits: [],
    advice: 'needs-input',
  });
  expect(() => prepareWriting(input, targets, keep)).toThrow();
});
it('异常回复、重新指定文件、夹带控制信息不能写入', () => {
  for (const message of [
    '无结构',
    '正文前言' + write('新'),
    write(''),
    write('# 再起一章\n私加正文'),
    write('<!--a-->插入'),
    write('a\0b'),
    JSON.stringify({ action: 'write', text: '改', path: '其他' }),
    JSON.stringify({ files: [], summary: '旧协议' }),
  ]) {
    expect(() => prepareWriting(input, targets, message)).toThrow();
  }
});
it('多章、整章非定点改稿和资料员保留逐条编辑校验', () => {
  for (const request of [
    { ...input, writePaths: [path, 'more'] },
    { ...input, mode: 'polish' as const },
    { ...input, role: 'researcher' as const },
  ]) {
    expect(writingFormat(request)).toBe('edits');
    expect(outputSchema(request).required).toContain('files');
  }
});

it.each([
  '[im_end]', '<|im_start|>', '<|endoftext|>', '[IM_SEP]', '<|start_header_id|>', '<|eot_id|>',
  '</think>', '<Analysis>', '<tool_response>', 'final channel invalid', 'Unknown commentary channel',
  'Final answer only. I am the model in analysis.',
  'I’m model in the commentary channel. Check word count.',
  '}]}  (invalid JSON, retry) [END] {',
  ']]} JSON syntax error. [EOF]',
])(
  '写入前核对新出现的模型控制标记 %s，结构合法也不能静默截掉或直接写入',
  (marker) => {
    const text = '测试片段。' + marker + '后续。';
    for (const request of [input, { ...input, mode: 'revise' as const, passage }])
      expect(() => prepareWriting(request, targets, write(text))).toThrow(/控制标记/);
    const edits = JSON.stringify({
      summary: '调整',
      files: [{ path, changes: [{ kind: 'replace', original: '后面。', replacement: text }] }],
    });
    expect(() => prepareWriting({ ...input, mode: 'polish' }, targets, edits)).toThrow(/控制标记/);
  }
);
it('已有文字中的标记不阻断其他编辑，普通英文或括号不受影响', () => {
  const before = content + '[im_end]</think>';
  const file = { ...targets.get(path)!, content: before, hash: hashText(before) };
  const existing = new Map([[path, file]]);
  const next = '“Final [end]，还是 [START]？I think the final channel is here.”';
  expect(prepareWriting(input, existing, write(next)).edits[0].after).toBe(before + '\r\n\r\n' + next);
  expect(() => prepareWriting(input, existing, write(next + '[im_end]'))).toThrow(/控制标记/);
  expect(() => prepareWriting(input, existing, write(next + '</think>'))).toThrow(/控制标记/);
});
it.each(['Final answer only. I am the model in analysis.', '}] (Malformed JSON) [DONE]'])(
  '作者已有的自检引文不影响续写，但原话不能再带回一遍', (note) => {
  const before = content + note;
  const existing = new Map([[path, { ...targets.get(path)!, content: before, hash: hashText(before) }]]);
  expect(prepareWriting(input, existing, write('下一段。')).edits[0].after).toContain(note);
  expect(() => prepareWriting(input, existing, write(note))).toThrow(/控制标记/);
});
