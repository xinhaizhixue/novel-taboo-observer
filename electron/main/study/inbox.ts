import { mkdir, readdir } from 'node:fs/promises';
import { checkedPath } from '../utils.js';
import { readLimitedText } from '../limited-text.js';

// Only a dedicated folder inside this installation's data directory. Selection
// is a preview, never a registration, a write to a project, or an agent call.
export async function studyInbox(root: string, kind: unknown, name?: unknown) {
  if (kind !== 'brief' && kind !== 'native') throw Error('未知的试写材料类型。');
  const pattern = kind === 'brief' ? /^[\p{L}\p{N}_ -]{1,76}\.txt$/u : /^[\p{L}\p{N}_ -]{1,76}\.json$/u;
  const dir = await checkedPath(root, '待选材料');
  if (name === undefined) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return { folder: dir, names: (await readdir(dir, { withFileTypes: true }))
      .filter(f => f.isFile() && pattern.test(f.name)).map(f => f.name).sort() };
  }
  if (typeof name !== 'string' || !pattern.test(name)) throw Error('请选择本机待选材料中的文件。');
  const text = await readLimitedText(await checkedPath(root, '待选材料/' + name), {
    singleLink: true, limit: kind === 'brief' ? 2_400_000 : 4 * 1024 * 1024,
    invalid: '请检查材料版本和 UTF-8 格式。', tooLarge: '文件过大，请分批选入。',
  });
  return { text };
}
