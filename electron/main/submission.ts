import path from 'node:path';
import { saveNewCopy } from './export-file.js';
import { activeWork, editableFile, within } from '../../src/shared/work-scope.js';
import { checkSequence, cleanChapter, submissionText, type SubmissionPreview, type SubmissionScope } from '../../src/shared/submission.js';
import { volumeOf } from '../../src/shared/review-plan.js';
import type { ProjectService } from './project.js';
import { hashText } from './utils.js';

export async function prepareSubmission(project: ProjectService, scope: SubmissionScope & {token?: string},
  dirty: (file: string) => boolean = () => false): Promise<SubmissionPreview> {
  const manifest = project.activeManifest;
  const work = activeWork(manifest);
  function checkScope() {
    if (project.activeRoot !== scope.projectRoot || project.activeManifest !== manifest ||
        manifest.activeWorkId !== scope.workId) throw new Error('作品已切换，请重新预览。');
  }
  checkScope();
  const files = (await project.files()).filter(file => file.category === 'manuscript' &&
    editableFile(manifest, file.path) && within(work.manuscriptRoot, file.path) &&
    (!scope.volume || volumeOf(file.path) === scope.volume) && (!scope.chapter || file.path === scope.chapter));
  checkScope();
  if (!files.length || (scope.volume && scope.chapter)) throw new Error('所选范围没有可读章节，请重新选择。');
  function checkSaved() {
    checkScope();
    if (files.some(file => dirty(file.path))) throw new Error('还有未保存的稿件，请先保存再预览。');
  }
  checkSaved();
  const chapters: SubmissionPreview['chapters'] = [];
  for (let offset = 0; offset < files.length; offset += 16) {
    const batch = await Promise.all(files.slice(offset, offset + 16).map(async file => {
      const {content, hash} = await project.readFile(file.path);
      return {path: file.path, hash, ...cleanChapter(content)};
    }));
    checkScope();
    chapters.push(...batch);
  }
  checkSaved();
  checkSequence(chapters);
  const token = hashText(JSON.stringify([manifest.projectId, work.id, scope.volume, scope.chapter,
    chapters.map(item => [item.path, item.hash])]));
  if (scope.token !== undefined && scope.token !== token) throw new Error('预览后章节或正文有变化。请刷新预览再导出。');
  return { token, chapters };
}

export async function saveCopy(destination: string, root: string, preview: SubmissionPreview) {
  if (path.extname(destination).toLowerCase() !== '.txt') throw new Error('请用 .txt 文件名保存正文。');
  const text = submissionText(preview);
  if (!text) throw new Error('所选章节还没有正文。');
  await saveNewCopy(destination,root,text);
}
