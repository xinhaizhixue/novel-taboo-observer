import { expect, it } from 'vitest';
import { beginChange, changedNote } from '../src/lib/manual-recheck';
import type { BufferState } from '../src/lib/document-session';
import type { ObserverComment } from '../src/shared/types';
import type { ReviewVisit } from '../src/lib/evidence-navigation';

const path = 'manuscript/1.md';
const before: BufferState = { projectId:'p',projectRoot:'r',workId:'w',localCopyId:'copy',path,editorId:2,
  version:1,diskHash:'v1',state:'saved',content:'甲',savedContent:'甲' };
const saved = { ...before,version:2,diskHash:'v2',content:'乙',savedContent:'乙' };
const note = { id:'opinion',version:'current',status:'accepted',updatedAt:'2',createdAt:'1',
  anchor:{filePath:path,snapshotHash:'v1'},messages:[{source:'author',id:'accept-1'}] } as ObserverComment;
const old = {...note,version:'needs-review' as const};
const feedback = {id:note.id,control:'locate' as const,limits:{},choices:new Map<string,string>()};
const mark = beginChange(note,before,undefined,true);

it('从报告、审改列表或侧栏明确点我来改，保存后只找回原来的一条', () => {
  const report: ReviewVisit = {reportId:'r',point:'',feedback};
  const desk: ReviewVisit = {desk:{...feedback,filter:'all',query:'原句'}};
  expect(beginChange(note,before,report)).toEqual(mark);
  expect(beginChange(note,before,desk)).toEqual(mark);
  expect(changedNote(mark,saved,[{...old,id:'other'},old])).toBe(old);
  expect(beginChange(note,before)).toBeUndefined();
  expect(beginChange(note,before,{...report,feedback:{...feedback,control:'title'}})).toBeUndefined();
  expect(beginChange(note,before,{...report,feedback:{...feedback,id:'other'}})).toBeUndefined();
  expect(beginChange({...note,status:'open'},before,report)).toBeUndefined();
  expect(beginChange(old,before,report)).toBeUndefined();
  expect(beginChange(note,{...before,diskHash:'different'},report)).toBeUndefined();
});

it('未修改、未保存、选字、同名副本、换稿或恢复外部版本都没有快捷复查', () => {
  for(const change of [{diskHash:'v1'},{version:1},{editorId:3},{state:'saving' as const},{state:'dirty' as const},
    {composing:true},{path:path+'2'},{projectId:'other'},{localCopyId:'other'},{workId:'other'},
    {content:'丙'},{unverifiedBase:true},{mergeComposing:true}]){
    expect(changedNote(mark,{...saved,...change},[old])).toBeUndefined();
  }
  expect(changedNote(mark,null,[old])).toBeUndefined();
  expect(changedNote(undefined,saved,[old])).toBeUndefined();
});

it('意见换了版本、决定、依据、章节或处理状态时不沿用旧标记', () => {
  for(const candidate of [note,{...old,updatedAt:'3'},{...old,version:'historical' as const},
    {...old,id:'other'},{...old,messages:[]},{...old,status:'rejected' as const},
    {...old,anchor:{...old.anchor,filePath:'other'}},{...old,anchor:{...old.anchor,snapshotHash:'other'}}]){
    expect(changedNote(mark,saved,[candidate])).toBeUndefined();
  }
});
