import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ProjectService} from '../electron/main/project.js';
import {RecoveryStore} from '../electron/main/recovery.js';
import {DEFAULT_SETTINGS} from '../src/shared/constants.js';

/** Unit fixture. Never inject test sentences into an author's current chapter. */
export async function recoveryFixture() {
  const temp=await mkdtemp(path.join(os.tmpdir(),'xuzhou-recovery-'));
  try {
    const project=new ProjectService('recovery-fixture');
    const state=await project.create({root:path.join(temp,'book'),title:'恢复夹具',kind:'novel'});
    const recovery=new RecoveryStore(path.join(temp,'data'),async()=>DEFAULT_SETTINGS);
    const filePath=state.files.find(file=>file.category==='manuscript')!.path;
    const original=await project.readFile(filePath);
    const unsaved=original.content+'buffer fixture';
    await recovery.create(state.manifest.projectId,filePath,unsaved,'periodic-dirty-buffer',true);
    const disk=original.content+'disk fixture';
    const external=await project.writeFile(filePath,disk,original.hash);
    if('conflict' in external)throw new Error('测试版本写入失败。');
    const conflict=await project.writeFile(filePath,unsaved,original.hash);
    if(!('conflict' in conflict)||conflict.conflict.diskContent!==disk)throw new Error('旧稿保护失败。');
    const [entry]=await recovery.list(state.manifest.projectId,filePath);
    const restored=await recovery.restore(state.manifest.projectId,entry.id);
    if(restored.content!==unsaved)throw new Error('备份回读失败。');
    const reverted=await project.writeFile(filePath,original.content,external.hash);
    if('conflict' in reverted||reverted.hash!==original.hash)throw new Error('恢复后稿件不一致。');
    return {kind:'temporary-fixture',conflictProtected:true,recoveryMatchesUnsaved:true,formalFileRestored:true,
      recoveryStoreRootOutsideRepository:true};
  } finally {await rm(temp,{recursive:true,force:true});}
}
