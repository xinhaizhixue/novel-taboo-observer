import { describe, expect, it } from 'vitest';
import { chapterReading } from '../src/lib/chapter-reading';
import { readingFixture } from './reading-fixture';
import type { ReviewReport } from '../src/shared/types';

const path = 'manuscript/第二章.md';
const files = [{ path, hash: 'new' }, { path: 'manuscript/第一章.md', hash: 'then' }];
const report = readingFixture([path], 'new');
const label = (...rows: ReviewReport[]) => chapterReading(path, 'new', files, rows);
describe('没有待办时仍说明这版正文读到哪里', () => {
  it('新稿不能借用旧稿、前章、局部或只读参考的结论', () => {
    const ref = readingFixture([files[1].path], 'then');
    ref.sources.push({filePath:path,hash:'new',referenceOnly:true});
    expect(label(ref, { ...report, attemptedCheck:'reader' })).toContain('还没有');
    expect(label({ ...report, stale:true })).toContain('旧稿');
    expect(label(readingFixture([path], 'old'))).toContain('不一致');
    expect(label(report)).toContain('对应当前保存');
  });
  it('同章新尝试优先，较早通过的精读不能盖住最新缺口', () => {
    const current = {...report,createdAt:'5'};
    expect(label({...current, status:'failed'},report)).toContain('失败');
    expect(label(report,{...current, status:'cancelled'})).toContain('停止');
    expect(label(report,{...current, status:'running'})).toContain('结果尚未');
    expect(label(report,{...current, gaps:['疑问未答复']})).toContain('缺口');
    expect(label({...report, sources:[...report.sources,{filePath:files[1].path,hash:'old',referenceOnly:true}]})).toContain('缺口');
  });
  it('说明设定变化和要求未满足，不把整章读完说成验收通过', () => {
    expect(label({...report,changedMaterials:['story://facts']})).toContain('约定有变化');
    expect(label({...report,changedMaterials:['story://directions']})).toContain('目标有调整');
    expect(label({...report,sourceWriterTaskId:'writer',status:'findings',taskAlignment:{...report.taskAlignment!,status:'unmet'}})).toContain('未满足');
    expect(label({...report,sourceWriterTaskId:'writer',taskAlignment:{...report.taskAlignment!,status:'unmet'}})).toContain('缺口');
    expect(label({...report,taskAlignment:{...report.taskAlignment!,status:'insufficient'}})).toContain('待核实');
  });
});
