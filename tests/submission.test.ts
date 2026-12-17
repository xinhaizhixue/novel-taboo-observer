import {mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {afterEach,expect,it} from 'vitest';
import {ProjectService} from '../electron/main/project.js';
import {prepareSubmission, saveCopy} from '../electron/main/submission.js';
import {cleanChapter, submissionText} from '../src/shared/submission.js';

const roots:string[]=[];
afterEach(async()=>{await Promise.all(roots.splice(0).map(dir=>rm(dir,{recursive:true,force:true})));});
async function sample(){
  const root=await mkdtemp(path.join(os.tmpdir(),'xuzhou-export-'));roots.push(root);
  const project=new ProjectService('export');
  await project.create({title:'回归',kind:'series',root:path.join(root,'book')});
  await project.writeFile('manuscript/work-1/第一章.md','另一部');
  const work=await project.addWork('下册');
  const scope={projectRoot:work.root,workId:work.manifest.activeWorkId};
  const volume='manuscript/work-2/第一卷';
  await project.writeFile('planning/'+scope.workId+'/大纲.md','禁止带出');
  await project.writeFile(volume+'/第十章.md','# 第十章\n\n他把车票装进口袋。\n<!--草注-->');
  await project.writeFile(volume+'/第二章.md','# 第二章\n\n灯亮。【待补】');
  await project.writeFile('manuscript/work-2/第二卷/另一章.md','# 第二章\n\n尾声。');
  return {root,project,scope,volume};
}

it('纯文本预览排除注释和稿件头信息，保留缩进、正文标点和双换行',()=>{
  const text='\uFEFF---\r\nnote: private\r\n---\r\n# 第一章 寄信\r\n\r\n　　“别动。”<!--隐去\n备注-->她说。<br> **灯**灭了。\n第二行 2 < 3，8 > 4。\n';
  const result=cleanChapter(text);
  expect(result.text).toBe('第一章 寄信\n\n　　“别动。”她说。\n 灯灭了。\n第二行 2 < 3，8 > 4。');
  expect(result.title).toBe('第一章 寄信');
  expect(result.text).not.toMatch(/note|备注|private/);
  expect(cleanChapter('# 第一章\n<!--草注-->').text).toBe('');
  expect(cleanChapter('第一章 夜里\n\n她看见了光。').title).toBe('第一章 夜里');
  expect(cleanChapter('　　正文。').text).toBe('　　正文。');
  expect(cleanChapter('故事里出现了 2 * 3 * 4。').text).toBe('故事里出现了 2 * 3 * 4。');
  expect(cleanChapter('院子。<!--未关').warnings.join('')).toContain('注释');
});

it('按本部、卷和章选择，空章不进稿，标出重名、跳号与草注，不导出其他内容',async()=>{
  const {scope,project,volume}=await sample();
  const whole=await prepareSubmission(project,scope);
  expect(submissionText(whole)).toBe('第二章\n\n灯亮。【待补】\n\n第十章\n\n他把车票装进口袋。\n\n第二章\n\n尾声。\n');
  expect(whole.chapters.some(ch=>!ch.text)).toBe(true);
  const messages=whole.chapters.flatMap(ch=>ch.warnings).join(' ');
  expect(messages).toMatch(/重复/);expect(messages).toMatch(/跳号/);expect(messages).toMatch(/写作标记/);
  const subset=await prepareSubmission(project,{...scope,volume});
  expect(subset.chapters).toHaveLength(2);
  const chapter=await prepareSubmission(project,{...scope,chapter:volume+'/第十章.md'});
  expect(chapter.chapters).toHaveLength(1);
  await expect(prepareSubmission(project,{...scope,chapter:'manuscript/work-1/第一章.md'})).rejects.toThrow(/范围/);
  await expect(prepareSubmission(project,{...scope,workId:'work-1'})).rejects.toThrow(/切换/);
  await expect(prepareSubmission(project,scope,()=>true)).rejects.toThrow(/未保存/);
});

it('选择保存位置后重校验，外部改稿、增章、删章或选择已有文件都不覆盖',async()=>{
  const {project,scope,root,volume}=await sample();
  const preview=await prepareSubmission(project,scope);
  const out=path.join(root,'成稿.txt');
  await saveCopy(out,scope.projectRoot,preview);
  expect(await readFile(out,'utf8')).toBe(submissionText(preview));
  await writeFile(out,'保留');
  await expect(saveCopy(out,scope.projectRoot,preview)).rejects.toThrow(/已存在/);
  expect(await readFile(out,'utf8')).toBe('保留');
  const alias=path.join(root,'alias');
  await symlink(volume.startsWith('/')?volume:path.join(scope.projectRoot,volume),alias,'dir');
  await expect(saveCopy(path.join(alias,'成稿.txt'),scope.projectRoot,preview)).rejects.toThrow(/作品目录/);
  await project.writeFile(volume+'/第十章.md','改过了');
  await expect(prepareSubmission(project,{...scope,token:preview.token})).rejects.toThrow(/变化/);
  const changed=await prepareSubmission(project,scope);
  await project.writeFile(volume+'/第十一章.md','新增的一章。');
  await expect(prepareSubmission(project,{...scope,token:changed.token})).rejects.toThrow(/变化/);
  const added=await prepareSubmission(project,scope);
  await rm(path.join(scope.projectRoot,volume,'第十一章.md'));
  await expect(prepareSubmission(project,{...scope,token:added.token})).rejects.toThrow(/变化/);
});
