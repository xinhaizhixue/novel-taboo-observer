import { afterEach,beforeEach,it,expect } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp,rm,writeFile } from 'node:fs/promises';
import { ProjectService } from '../electron/main/project.js';
import { AuthorProfileStore } from '../electron/main/profile.js';
import { ContextAssembler } from '../electron/main/context.js';
import { selectedRuleEvidence } from '../electron/main/agents/author-memory.js';

let root:string, project:ProjectService, profile:AuthorProfileStore;
beforeEach(async()=>{
  root=await mkdtemp(path.join(os.tmpdir(),'memory-scope-'));
  project=new ProjectService('scope');
  profile=new AuthorProfileStore(root,project);
  await project.create({root:path.join(root,'a'),kind:'series',title:'甲'});
});
afterEach(async()=>{await rm(root,{recursive:true,force:true});});
async function sent(){
  const pack=await new ContextAssembler(project).build({role:'writer',task:'接写'});
  return pack.items.find(row=>row.kind==='author-profile')?.content;
}
it('作品内的偏好随稿件走，同一作者的下一本书和同系列下一部默认不继承',async()=>{
  await profile.upsert({category:'voice',text:'叙述只用现在时',status:'confirmed'});
  expect(await sent()).toContain('现在时');
  await project.addWork('乙');
  expect((await profile.get()).rules).toHaveLength(0);
  expect(await sent()).toBeUndefined();
  await profile.upsert({category:'voice',text:'叙述改用过去时',status:'confirmed'});
  await project.activateWork('work-1');
  expect(await sent()).not.toContain('过去时');
  await project.create({root:path.join(root,'b'),kind:'novel',title:'丙'});
  expect((await profile.get()).rules).toEqual([]);
  await project.open(path.join(root,'a'));
  expect((await profile.get()).rules[0].text).toContain('现在时');
});
it('并发写入不吞规则，导入其他书的规则只生成候选，不携带原书引文',async()=>{
  await Promise.all(['甲','乙','丙'].map(text=>profile.upsert({text,status:'confirmed'})));
  const data=await profile.get();
  expect(data.rules).toHaveLength(3);
  const file=path.join(root,'profile.json');
  await writeFile(file,JSON.stringify({...data,rules:[{...data.rules[0],text:'外来',evidence:['未授权的原文']}]}));
  const next=await profile.importFile(file);
  expect(next.rules).toHaveLength(4);
  expect(next.rules.find(row=>row.text==='外来')).toMatchObject({status:'candidate'});
  expect(JSON.stringify(next)).not.toContain('未授权的原文');
  expect(await sent()).not.toContain('外来');
  await expect(profile.upsert({id:'other',status:'confirmed'})).rejects.toThrow();
});
it('仅采信材料中的反馈编号，不以重复引文和重复事件充数',()=>{
  const entry=(id:string,quote:string,event:string)=>({id,anchor:{filePath:'manuscript/第一章.md',quote},latestAuthorFeedback:{id:event,body:'保留停顿',source:'author'}});
  const rows=[entry('a','夜雨。','u1'),entry('b','夜雨。','u2'),entry('c','人鱼。','u1'),entry('d','晨雾。','u3')];
  const evidence=selectedRuleEvidence(['a','a','b','c','d','伪造的原句'],rows);
  expect(evidence).toHaveLength(2);
  expect(evidence.join('')).toContain('晨雾。');
  expect(evidence.join('')).not.toContain('人鱼。');
});

it('采纳按钮、流程操作与撤回不构成写作偏好',()=>{
  const rows=['接受建议','已交给助手修订：本轮合并修订','已撤回选择','没有写理由'].map((body,id)=>({
    id:String(id),anchor:{filePath:'chapter',quote:'台词'+id},latestAuthorFeedback:{id:'message'+id,source:'author',body,hasReason:id===3?false:undefined}
  }));
  expect(selectedRuleEvidence(rows.map(row=>row.id),rows)).toEqual([]);
});
