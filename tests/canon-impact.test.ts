import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeCanonImpact } from '../electron/main/canon-impact.js';
import { ProjectService } from '../electron/main/project.js';
import { hashText } from '../electron/main/utils.js';
import type { StoryFact } from '../src/shared/types';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe('正典变更影响分析', () => {
  it('高频短语与同名另列，交集里更少见的原话优先。同一章重复不重复计数',async()=>{
    const chapters=Array.from({length:15},(_,i)=>({
      path:'manuscript/第'+(i+1)+'章.md',category:'manuscript',hash:'v'+i,
      content:(i<5?'她自己来了。':'')+(i===0?'天黑。'.repeat(52)+'布鞋。':'')+
        (i===9?'红帽'.repeat(30):'')+(i===12?'小方':'')
    }));
    const fact={id:'f',category:'character',subject:'红帽',statement:'罗小方。自己。布鞋',knownBy:'罗小方',evidence:[]};
    const service={state:async()=>({manifest:{},files:chapters,facts:[fact],tasks:[]}),indexedText:async(f:unknown)=>f};
    const result=await analyzeCanonImpact(service as never,{factId:'f',subject:'红帽',category:'character',statement:'新说法'});
    expect(result.affectedChapters.map(x=>x.basis)).toEqual(['phrase','phrase','common','common','common','common','person']);
    expect(result.affectedChapters[0].excerpt).toContain('布鞋');
    expect(result.affectedChapters[1].filePath).toBe(chapters[9].path);
  });
  it('核对原始引句与几次变动的当前版本，行号跨批注仍准确。名字、相似字词和旁证各有位置',async()=>{
    const files=[
      '小川散步。','小川看云。<!--契书-->','<!--小川的契书。-->',
      'İ远处。'+'x'.repeat(251)+'契书封存。','所托非人。','失效的句子。',
      '小川站着。\r\n<!--两行\r\n批注-->\r\n旧话。\r\n另作打算。','<!--小川-->\n无关。'
    ].map((content,i)=>({path:'manuscript/第'+(i+1)+'章.md',category:'manuscript',content,hash:hashText(content)}));
    const ref=(i:number,quote:string)=>{
      const file=files[i],start=file.content.indexOf(quote);
      return {filePath:file.path,start,end:start+quote.length,hash:file.hash,quote};
    };
    const fact:StoryFact={id:'one',category:'promise',subject:'契书',statement:'林小川。契书封存',knownBy:'林小川',
      status:'author-confirmed',updatedAt:'1',
      evidence:[{...ref(5,'失效的句子'),hash:'old'},ref(6,'旧话。'),
        {...ref(6,'另作打算。'),turn:{kind:'reversed',before:{statement:'答应'}}},
        {...ref(7,'小川'),unversioned:true}]};
    const sibling={...fact,id:'two',subject:'新契书',evidence:[ref(4,'所托非人。')]};
    const service={state:async()=>({manifest:{},files,facts:[fact,sibling],tasks:[]}),indexedText:async(f:unknown)=>f};
    const result=await analyzeCanonImpact(service as never,{factId:'one',...fact});
    expect(result.warnings.join('')).toContain('后续仍未定');
    expect(result.warnings.join('')).not.toContain('已确认事实');
    const rows=result.affectedChapters;
    expect(rows.map(r=>r.basis)).toEqual(['direct','direct','direct','related','phrase','person','person']);
    expect(rows[1].cites).toEqual([
      {subject:'契书',related:false,label:'出处',line:4,quote:'旧话。'},
      {subject:'契书',related:false,label:'反悔',line:5,quote:'另作打算。'}
    ]);
    expect(rows[3].cites![0]).toMatchObject({subject:'新契书',related:true,line:1,quote:'所托非人。'});
    expect(rows[4].excerpt).toContain('契书封存');
    for(const row of [rows[0],rows[2]]){
      expect(row.excerpt).toBe('');
      expect(row.cites![0].quote).toBeUndefined();
    }
    expect(JSON.stringify(rows)).not.toMatch(/失效的句子|批注|<!--|第3章/);
  });
  it('在确认修改前列出依赖旧事实的正文、计划、事实和任务', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-canon-impact-'));
    roots.push(root);
    const project = new ProjectService('canon-impact');
    await project.create({ root, title: '雾城伤情', kind: 'novel' });
    await project.writeFile('manuscript/第一章.md', '# 第一章\n\n林遥的左手骨折，三天内不能持刀。\n');
    await project.writeFile('manuscript/第二章.md', '# 第二章\n\n林遥改用右手完成训练。\n', undefined, true);
    await project.writeFile('planning/近期章纲.md', '# 近期章纲\n\n林遥左手骨折期间改走调查线。\n');
    await project.eventStore.append('fact.upsert', { id: 'fact-injury', category: 'character', subject: '林遥的伤势', statement: '左手骨折，三天内不能持刀。', status: 'author-confirmed', evidence: [{ filePath: 'manuscript/第一章.md', quote: '林遥的左手骨折，三天内不能持刀。' }], updatedAt: new Date().toISOString() }, 'author');
    await project.eventStore.append('fact.upsert', { id: 'fact-training', category: 'timeline', subject: '林遥训练', statement: '受左手骨折影响改用右手。', status: 'text-explicit', evidence: [{ filePath: 'manuscript/第二章.md', quote: '改用右手' }], updatedAt: new Date().toISOString() }, 'system');
    await project.eventStore.append('task.upsert', { id: 'task-recovery', title: '处理林遥左手骨折后的行动', description: '保持伤势连续', level: 'chapter', status: 'next', kind: 'revision', assignee: 'author', source: 'author', priority: 'normal', whyNow: '', known: ['左手骨折'], missingDecisions: [], aiPreAnalysis: '', authorDecision: '', agentWork: '', completionCriteria: [], links: ['manuscript/第二章.md'], dependencies: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, 'author');

    const impact = await analyzeCanonImpact(project, { factId: 'fact-injury', category: 'character', subject: '林遥的伤势', statement: '左手只是轻微扭伤，当天可以持刀。' });
    expect(impact.affectedChapters.map((item) => item.filePath)).toEqual(expect.arrayContaining(['manuscript/第一章.md', 'manuscript/第二章.md']));
    expect(impact.affectedPlans.map((item) => item.filePath)).toContain('planning/近期章纲.md');
    expect(impact.relatedFactIds).toContain('fact-training');
    expect(impact.relatedTaskIds).toContain('task-recovery');
    expect(impact.warnings.join('')).toContain('作者已确认事实');
  });

  it('事实使用废弃与恢复状态保留审计历史，而不是物理删除事件', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'novel-observer-canon-deprecate-'));
    roots.push(root);
    const project = new ProjectService('canon-deprecate');
    await project.create({ root, title: '正典状态测试', kind: 'novel' });
    const base = { id: 'fact-status', category: 'world-rule' as const, subject: '雨夜来信', statement: '只在雨夜出现。', evidence: [], updatedAt: new Date().toISOString() };
    await project.eventStore.append('fact.upsert', { ...base, status: 'author-confirmed' }, 'author');
    await project.eventStore.append('fact.upsert', { ...base, status: 'deprecated', updatedAt: new Date().toISOString() }, 'author');
    expect((await project.state()).facts.find((fact) => fact.id === base.id)?.status).toBe('deprecated');
    await project.eventStore.append('fact.upsert', { ...base, status: 'author-confirmed', updatedAt: new Date().toISOString() }, 'author');
    expect((await project.state()).facts.find((fact) => fact.id === base.id)?.status).toBe('author-confirmed');
    expect((await project.eventStore.all()).filter((event) => event.type === 'fact.upsert' && (event.payload as { id?: string }).id === base.id)).toHaveLength(3);
  });
});
