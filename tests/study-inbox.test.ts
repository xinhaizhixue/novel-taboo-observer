import { mkdtemp, writeFile, link, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { studyInbox } from '../electron/main/study/inbox';

it('隔离版只预览待选目录内同类型、未链接的 UTF-8 普通文件', async () => {
  const root = await mkdtemp(join(tmpdir(), 'study-inbox-'));
  try {
    const folder = join(root, '待选材料');
    expect(await studyInbox(root, 'brief')).toEqual({ folder, names: [] });
    await writeFile(join(folder,'委托 1.txt'), '题头');
    await writeFile(join(folder,'核对.json'), '[]');
    await writeFile(join(root,'别处.txt'), '不应选入');
    await symlink(join(root,'别处.txt'), join(folder,'软链.txt'));
    expect(await studyInbox(root, 'brief')).toEqual({ folder, names: ['委托 1.txt'] });
    expect(await studyInbox(root, 'native')).toEqual({ folder, names: ['核对.json'] });
    expect(await studyInbox(root, 'brief', '委托 1.txt')).toEqual({ text: '题头' });
    await link(join(root,'别处.txt'),join(folder,'硬链.txt'));
    for (const file of ['../别处.txt','软链.txt','硬链.txt','核对.json'])
      await expect(studyInbox(root, 'brief', file)).rejects.toThrow();
    await expect(studyInbox(root, 'other')).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
