import { ipcMain, type BrowserWindow } from 'electron';
import type { IdeaScope } from '../../src/shared/ideas.js';
import type { IdeaStore } from './ideas.js';
import type { ProjectService } from './project.js';
import { hashText } from './utils.js';
import { scopedJournal } from './relocation.js';
import { reduceEvents } from './project-journal.js';

export function registerIdeaChannels(
  desk: IdeaStore,
  project: ProjectService,
  currentWindow: () => BrowserWindow | null,
  qualityBuild: boolean,
  packaged: boolean
) {
  function ownerOf(scope: IdeaScope) {
    if (!scope || typeof scope !== 'object') throw Error('请先选择要讨论的作品。');
    if ('study' in scope) {
      if (!qualityBuild || typeof scope.study !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(scope.study))
        throw Error('请核对独立讨论编号。');
      return hashText(JSON.stringify(['study', scope.study]));
    }
    if (!project.isActive || project.activeRoot !== scope.projectRoot || !project.localCopyId ||
        project.localCopyId !== scope.localCopyId || project.activeManifest.projectId !== scope.projectId ||
        project.activeManifest.activeWorkId !== scope.workId)
      throw Error('作品或分部已经切换，请重新打开讨论。');
    return hashText(JSON.stringify(['work', project.localCopyId, scope.projectId, scope.workId]));
  }
  for (const method of ['read', 'change', 'stop'] as const) {
    ipcMain.handle('ideas:' + method, async (event, scope: IdeaScope, ...args: unknown[]) => {
      const window = currentWindow();
      const sender = window?.webContents;
      if (!sender || sender !== event.sender || event.senderFrame !== sender.mainFrame ||
        (packaged && !sender.getURL().startsWith('file:')) || !window.isEnabled())
        throw Error('请从当前写作窗口发起。');
      const owner = ownerOf(scope);
      const count = { read: 0, change: 2, stop: 1 }[method];
      if (args.length !== count || (count && typeof args[0] !== 'string')) throw Error('请重新打开讨论。');
      if (method === 'stop') return desk.stop(owner, args[0] as string);
      const chapter = 'study' in scope ? undefined : async (file: string) => {
        ownerOf(scope);
        // readFile enforces the active volume, permitted file type and real path.
        const page = await project.readFile(file);
        ownerOf(scope);
        return page;
      };
      const plans = 'study' in scope ? undefined : async () => {
        ownerOf(scope);
        // Resolve the visible proposal without collecting other manuscripts.
        const store=project.eventStore;
        const events=await store.view();
        ownerOf(scope);
        if(store!==project.eventStore)throw Error('作品已切换，请重新选择走法。');
        return reduceEvents(scopedJournal(events,project.activeManifest).rows).proposals;
      };
      const result = method === 'read' ? await desk.read(owner) :
        await desk.change(owner, args[0] as string, args[1], chapter, plans);
      ownerOf(scope);
      return result;
    });
  }
}
