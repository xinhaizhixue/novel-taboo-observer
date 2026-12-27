import { contextBridge, ipcRenderer } from 'electron';
import type { AgentEvent, WorkbenchApi } from '../../src/shared/types.js';

const invoke = <T,>(name: keyof WorkbenchApi, ...args: unknown[]) => ipcRenderer.invoke(`workbench:${String(name)}`, ...args) as Promise<T>;
// Use a fixed channel and return only the outcome. The editor sends its
// draft through updateBufferState, with the same work and copy checks as typing.
let confirmDraft: Parameters<WorkbenchApi['onPrepareClose']>[0] | undefined;
ipcRenderer.on('workbench:prepare-close', async (_event, request: string, choice?: unknown) => {
  if (typeof request !== 'string' || !request) return;
  let result = 'failed';
  try {
    const state = confirmDraft ? await (choice==='keep'||choice==='discard' ? confirmDraft(choice) : confirmDraft()) : choice ? 'changed' : 'ready';
    if (state === 'ready' || state === 'changed' || state === 'composing' || state==='unsent' || state==='unsent-error') result = state;
  } catch { /* Keep the window open without forwarding editor details. */ }
  ipcRenderer.send('workbench:close-result', request, result);
});
const api: WorkbenchApi = {
  platform: process.platform,
  inspectImport: mode => invoke('inspectImport',mode),
  suggestLocation: title=>invoke('suggestLocation',title),
  chooseProject: () => invoke('chooseProject'),
  createProject: (input) => invoke('createProject', input),
  openProject: (root) => invoke('openProject', root),
  addWork: (...args) => invoke('addWork', ...args),
  activateWork: (...args) => invoke('activateWork', ...args),
  refreshProject: (...args) => invoke('refreshProject', ...args),
  syncProject: (...args) => invoke('syncProject', ...args),
  readFile: (...args) => invoke('readFile', ...args),
  previewReplacement: (...args) => invoke('previewReplacement', ...args),
  lastReplacement: (...args) => invoke('lastReplacement', ...args),
  applyReplacement: (...args) => invoke('applyReplacement', ...args),
  searchProject: (...args) => invoke('searchProject', ...args),
  previousMentions: (...args) => invoke('previousMentions', ...args),
  findDiscussionPages: (...args) => invoke('findDiscussionPages', ...args),
  writeFile: (input) => invoke('writeFile', input),
  moveFile: (input) => invoke('moveFile', input),
  repositoryInfo: (...args) => invoke('repositoryInfo', ...args),
  updateWritingPlan: (input) => invoke('updateWritingPlan',input),
  updateGitPolicy: (...args) => invoke('updateGitPolicy', ...args),
  revealProjectFolder: (...args) => invoke('revealProjectFolder', ...args),
  previewSubmission: input => invoke('previewSubmission', input),
  exportSubmission: input => invoke('exportSubmission', input),
  copyText: (text) => invoke('copyText', text),
  analyzeTrash: (...args) => invoke('analyzeTrash', ...args),
  trashProjectItem: (...args) => invoke('trashProjectItem', ...args),
  listTrash: (...args) => invoke('listTrash', ...args),
  restoreTrash: (...args) => invoke('restoreTrash', ...args),
  trashCurrentProject: (...args) => invoke('trashCurrentProject', ...args),
  createRecovery: (input) => invoke('createRecovery', input),
  listRecovery: (...args) => invoke('listRecovery', ...args),
  readBackup: (...args) => invoke('readBackup', ...args),
  exportBackup: (...args) => invoke('exportBackup', ...args),
  restoreRecovery: (...args) => invoke('restoreRecovery', ...args),
  decideStory: (input) => invoke('decideStory', input),
  runVersions: (...args) => invoke('runVersions',...args),
  gitFileVersions: (...args) => invoke('gitFileVersions',...args),
  gitCommit: (...args) => invoke('gitCommit', ...args),
  listAgents: () => invoke('listAgents'),
  runAgent: (input) => invoke('runAgent', input),
  reviewBatch: (input) => invoke('reviewBatch',input),
  runObserver: (input) => invoke('runObserver', input),
  cancelAgent: (id) => invoke('cancelAgent', id),
  stopAllAgents: (...args) => invoke('stopAllAgents', ...args),
  sendAgentMessage: (id, message, scope) => invoke('sendAgentMessage', id, message, scope),
  createContextPack: (input) => invoke('createContextPack', input),
  observerSession: (...args) => invoke('observerSession', ...args),
  commentFeedback: (...args) => invoke('commentFeedback', ...args),
  analyzeCanonImpact: (...args) => invoke('analyzeCanonImpact', ...args),
  acknowledgeChange: (input) => invoke('acknowledgeChange',input),
  acceptDelivery: (input) => invoke('acceptDelivery',input),
  updateTask: (...args) => invoke('updateTask', ...args),
  updateGoal: (...args) => invoke('updateGoal', ...args),
  decideProposal: (...args) => invoke('decideProposal', ...args),
  getEditExamples: (...args) => invoke('getEditExamples', ...args),
  saveEditPreference: (...args) => invoke('saveEditPreference', ...args),
  getAuthorProfile: (...args) => invoke('getAuthorProfile', ...args),
  upsertStyleRule: (...args) => invoke('upsertStyleRule', ...args),
  deleteStyleRule: (...args) => invoke('deleteStyleRule', ...args),
  exportAuthorProfile: (...args) => invoke('exportAuthorProfile', ...args),
  importAuthorProfile: (...args) => invoke('importAuthorProfile', ...args),
  getSettings: () => invoke('getSettings'),
  updateSettings: (input) => invoke('updateSettings', input),
  listRecent:()=>invoke('listRecent'),
  forgetRecent:root=>invoke('forgetRecent',root),
  resumeSession: () => invoke('resumeSession'),
  backupDrafts: () => invoke('backupDrafts'),
  getRecentProject: () => invoke('getRecentProject'),
  updateBufferState: (input) => invoke('updateBufferState', input),
  readUnsent: (...args) => invoke('readUnsent', ...args),
  saveUnsent: (...args) => invoke('saveUnsent', ...args),
  askUnsent: (...args) => invoke('askUnsent', ...args),
  onPrepareClose: (listener) => {
    confirmDraft = listener;
    return () => { if (confirmDraft === listener) confirmDraft = undefined; };
  },
  onAgentEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AgentEvent) => listener(payload);
    ipcRenderer.on('workbench:agent-event', handler);
    return () => ipcRenderer.off('workbench:agent-event', handler);
  },
  onExternalFileChange: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof listener>[0]) => listener(payload);
    ipcRenderer.on('workbench:external-file-change', handler);
    return () => ipcRenderer.off('workbench:external-file-change', handler);
  },
  onProjectChange: (listener) => {
    const handler = () => listener();
    ipcRenderer.on('workbench:project-change', handler);
    return () => ipcRenderer.off('workbench:project-change', handler);
  }
};

contextBridge.exposeInMainWorld('workbench', api);
const ideas: import('../../src/shared/ideas.js').IdeasApi = {
  read: scope => ipcRenderer.invoke('ideas:read', scope),
  change: (scope, revision, input) => ipcRenderer.invoke('ideas:change', scope, revision, input),
  stop: (scope, turn) => ipcRenderer.invoke('ideas:stop', scope, turn),
};
contextBridge.exposeInMainWorld('ideas', ideas);

if(process.argv.includes('--xuzhou-reading-check')){
  contextBridge.exposeInMainWorld('onReadingCheck',(callback:()=>void)=>{
    ipcRenderer.on('validation:reading-check',()=>callback());
  });
}

if (process.argv.includes('--xuzhou-quality')) {
  const study: import('../../src/shared/writing-study.js').StudyApi = {
    inbox: (kind, name) => ipcRenderer.invoke('study:inbox', kind, name),
    state: id => ipcRenderer.invoke('study:state', id),
    register: (title, source) => ipcRenderer.invoke('study:register', title, source),
    start: order => ipcRenderer.invoke('study:start', order),
    combine: order => ipcRenderer.invoke('study:combine', order),
    judge: order => ipcRenderer.invoke('study:judge', order),
    attach: (id, receipts) => ipcRenderer.invoke('study:attach', id, receipts),
    freeze: (id, manifest) => ipcRenderer.invoke('study:freeze', id, manifest),
    stop: finishCurrent => ipcRenderer.invoke('study:stop', finishCurrent),
  };
  contextBridge.exposeInMainWorld('study', study);
}
