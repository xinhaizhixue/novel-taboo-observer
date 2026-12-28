import {readingFixture} from './reading-fixture';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectService } from '../electron/main/project.js';
import { deliveryGroups } from '../src/shared/review-plan.js';
import { buildReviewBundle, coldReadingGaps, validateReviewQuotes, writerReviewOutcome } from '../electron/main/literary-review.js';
import { characters } from '../src/lib/format.js';
import { hashText } from '../electron/main/utils.js';
import type { AnalysisSnapshot, ColdReading, ReviewReport } from '../src/shared/types.js';
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root,{recursive:true,force:true}))); });
async function project() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reading-boundary-'));
  roots.push(root);
  const instance = new ProjectService('reading-test');
  await instance.create({root,title:'验证书',kind:'novel',idea:'只是一条灵感，不能充当第一章。'});
  return instance;
}
const snapshot = (content: string, name = '第一章'): AnalysisSnapshot => ({ id: 'source', content, filePath: 'manuscript/' + name + '.md', hash: hashText(content), editorVersion: 0, createdAt: '2026-12-15T00:00:00Z' });
describe('稿件与审阅读取边界', () => {
  it('标题与多行注释不计入正文，罕用字按一个文字计数', async () => {
    const item = await project();
    const content = '# 第一章\r\n\r\n<!-- 一个\n注释 -->\n𠀀 是谁？';
    expect(characters(content)).toBe(4);
    await item.writeFile('manuscript/第一章.md', content);
    const state = await item.state();
    expect(state.manuscriptStats.totalCharacters).toBe(4);
    expect(state.continueCard.next.map(t => t.title)).not.toContain('完成开书最小准备');
    expect(state.continueCard.focus).not.toContain('灵感');
    expect(state.continueCard.stage).toMatch(/创作与修订/);
  });
  it('只有标题和灵感时不能开始精读，本章阅读不把邻章当成主章', async () => {
    const item = await project();
    await expect(buildReviewBundle(item,{snapshot:snapshot('# 第一章\n<!-- 只有灵感 -->'),adapterId:'codex',mode:'manual'})).rejects.toThrow('正文');
    await item.writeFile('manuscript/第二章.md', '# 第二章\n只供对照。', undefined, true);
    const bundle = await buildReviewBundle(item,{snapshot:snapshot('# 第一章\n当前稿。'),adapterId:'codex',mode:'manual'});
    expect(bundle.sources.filter(s=>!s.referenceOnly).map(s=>s.filePath)).toEqual(['manuscript/第一章.md']);
    expect(validateReviewQuotes(bundle,{filePath:'manuscript/第二章.md',quote:'只供对照。'}).reason).toBeTruthy();
  });
  it('独立短对白有对应检查，引用之前的线索不能来自下一行', () => {
    const source = snapshot('她指着钥匙。\n“拿走。”\n他开了门。');
    const reading: ColdReading = { readings: [{ filePath:source.filePath,quote:'她指着钥匙。',understanding:'她让他拿走钥匙，接着他把门打开。',frictions:[],sceneTrace:[{windowIndex:1,quote:'他开了门。',placeAndPeople:'门前两人',immediateGoal:'开门',actionAndResult:'拿到钥匙开门',bridge:'承接指令',clarity:'clear',readerQuestion:''}]}] };
    expect(coldReadingGaps(reading,[source]).join('')).toContain('对白');
    const check = {quote:'拿走。',intendedAction:'拿走钥匙',basis:'prior-text',priorEvidence:'他开了门。'};
    reading.readings[0].dialogueChecks=[check];
    expect(coldReadingGaps(reading,[source]).join('')).toContain('所引原文不在这句之前');
    check.priorEvidence = '';
    expect(coldReadingGaps(reading,[source]).join('')).toContain('没有附上引句');
    check.priorEvidence = '钥匙在桌边。';
    const issue = coldReadingGaps(reading,[source]).join('');
    expect(issue).toContain('找不到逐字相同');
    expect(issue).not.toContain(check.priorEvidence);
    check.priorEvidence = '她指着钥匙。';
    expect(coldReadingGaps(reading,[source])).toEqual([]);
  });
  it('联读开篇的依据限于明示的上一份已读正文，不能倒查以后、借旁证或把同章依据偷偷改作跨章', () => {
    const before = snapshot('她把行李箱推过来。<!--没收门票-->');
    const after = snapshot('“拿走。”\n他抬起箱子。', '第二章');
    const next = snapshot('屋里还有一只木箱。', '第三章');
    const turn = { quote: '拿走。', intendedAction: '搬箱子', basis: 'previous-chapter', priorEvidence: '行李箱' };
    const check = (...sources: AnalysisSnapshot[]) => {
      const readings = sources.filter(s => !s.referenceOnly).map(source => {
        const [row] = readingFixture([source.filePath], 'h', source.content.split(/[<\n]/)[0]).coldReading!.readings;
        if (source === after) row.dialogueChecks = [turn];
        return row;
      });
      return coldReadingGaps({readings: readings.reverse()}, sources);
    };
    expect(check(before, after, next)).toEqual([]);
    expect(check(after)).toHaveLength(1);
    expect(check({...before, referenceOnly:true}, after)).toHaveLength(1);
    for (const cue of ['没收门票', '行旅箱', '他抬起', '一只木箱', '']) {
      turn.priorEvidence = cue;
      expect(check(before, after, next).join()).toContain('上一章');
    }
    turn.priorEvidence = '一只木箱';
    expect(check(next, after)).toHaveLength(1);
    turn.priorEvidence = '行李箱';
    expect(check(before, {...next,filePath:'manuscript/第一章续.md'}, after)).toHaveLength(1);
    turn.basis = 'prior-text';
    expect(check(before, after).join()).toContain('本章');
  });
  it('同一交付的旧无意见结论不能消除更新报告的问题', () => {
    const base:ReviewReport = {...readingFixture(['a'],'1'),id:'first',createdAt:'2026-12-01',sourceWriterTaskId:'write'};
    expect(writerReviewOutcome('write',['a'],[base]).complete).toBe(true);
    const newer: ReviewReport = {...base, id:'second',createdAt:'2026-12-02', status:'findings'};
    expect(writerReviewOutcome('write',['a'],[newer,base]).complete).toBe(false);
  });
  it('自动分组随实际窗口大小，第一章不强行跨章',()=>{
    const files = Array.from({length:5},(_,i)=>'manuscript/'+(i+1)+'.md');
    const chapters=files.map(path=>({path,bodyCharacters:1000,category:'manuscript',textLength:1200} as import('../src/shared/types.js').ProjectFile));
    expect(deliveryGroups(chapters,files,true,3).groups).toEqual([files.slice(0,3),files.slice(3)]);
    expect(deliveryGroups(chapters,[files[0]],true,3).groups).toEqual([[files[0]]]);
    expect(deliveryGroups(chapters,[files[4]],true,3).groups).toEqual([files.slice(2)]);
    expect(deliveryGroups(chapters,[files[4]],true,5,new Set([files[2]])).groups).toEqual([files.slice(3)]);
    expect(deliveryGroups(chapters,[files[4]],true,5,new Set([files[3]])).groups).toEqual([[files[4]]]);
  });
});
