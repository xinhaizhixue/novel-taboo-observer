import { afterEach,expect,it } from 'vitest';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SettingsStore } from '../electron/main/settings';
import { DEFAULT_SETTINGS as defaults } from '../src/shared/constants';

const folders:string[]=[];
async function setup(){
  const folder=await mkdtemp(path.join(os.tmpdir(),'writing-settings-'));
  folders.push(folder);
  return {store:new SettingsStore(folder),file:path.join(folder,'settings.json')};
}
afterEach(async()=>{await Promise.all(folders.splice(0).map(dir=>rm(dir,{recursive:true,force:true})));});

it('旧设置容忍部分缺项、非法数字和字符串开关，保留保存和预算的安全默认值',async()=>{
  const {store,file}=await setup();
  await writeFile(file,JSON.stringify({appearance:null,observer:{adapter:'claude',idleMs:0,sessionSoftBudget:-1},autosave:{enabled:false,delayMs:'1'},evaluation:{enabled:'false'},agents:{codexWriterModel:'--not-a-model'}}));
  expect(await store.get()).toMatchObject({appearance:defaults.appearance,observer:{adapter:'claude',idleMs:defaults.observer.idleMs,sessionSoftBudget:defaults.observer.sessionSoftBudget},autosave:{enabled:false,delayMs:defaults.autosave.delayMs},evaluation:{enabled:false},agents:{codexWriterModel:''}});
});
it('多个独立设置同时更新不相互覆盖，非法请求不能清空原设置',async()=>{
  const {store,file}=await setup();
  await Promise.all([store.update({appearance:{...defaults.appearance,size:23}}),store.update({autosave:{...defaults.autosave,enabled:false}}),store.update({review:{...defaults.review,afterWriter:false}})]);
  expect(await store.get()).toMatchObject({appearance:{size:23},autosave:{enabled:false},review:{afterWriter:false}});
  const before=await readFile(file,'utf8');
  await expect(store.update({review:{...defaults.review,window:987}})).rejects.toThrow(/设置/);
  expect(await readFile(file,'utf8')).toEqual(before);
});


it('旧设置保留原间隔，自动连读前章可单独关闭，关窗再打开仍有效',async()=>{
  const {store,file}=await setup();
  await writeFile(file,JSON.stringify({review:{sequenceEvery:7,window:2}}));
  const {review}=await store.get();
  expect(review).toMatchObject({autoSequence:true,sequenceEvery:7,window:2});
  await store.update({review:{...review,autoSequence:false}});
  await expect(store.update({review:{...review,autoSequence:'true' as never}})).rejects.toThrow(/设置/);
  expect((await new SettingsStore(path.dirname(file)).get()).review).toEqual({...review,autoSequence:false});
});
