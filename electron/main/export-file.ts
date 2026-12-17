import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite } from './utils.js';

/** A portable copy always uses a new name. Resolve the folder selected in
 * the OS dialog before checking containment, including macOS folder aliases. */
export async function saveNewCopy(
  destination: string,
  root: string | undefined,
  content: string,
  verify?: () => Promise<void>
) {
  const folder = await realpath(path.dirname(destination));
  const checkFolder = async () => {
    if ((await realpath(folder)) !== folder) throw new Error('保存目录已变化，请重新选择。');
    if (root) {
      const relative = path.relative(await realpath(root), folder);
      if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
        throw new Error('请另存到作品目录外，避免影响原稿。');
    }
    if (folder.split(path.sep).some((part) => /^\.(?:git|novel)$/i.test(part)))
      throw new Error('请在作品和版本管理目录外保存副本。');
    await verify?.();
  };
  await checkFolder();
  try {
    await atomicWrite(path.join(folder, path.basename(destination)), content, {
      exclusive: true,
      beforePublish: checkFolder,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error('文件已存在，请选择新的文件名。未覆盖原稿。');
    throw error;
  }
}
