/* global settings */
const { contextBridge, ipcRenderer } = require('electron');
const ignore = () => () => {};
contextBridge.exposeInMainWorld('workbench', {
  platform: process.platform,
  getSettings: async () => settings,
  listAgents: async () => [],
  listRecent: async () => [],
  getRecentProject: async () => null,
  resumeSession: async () => null,
  onExternalFileChange: ignore,
  onAgentEvent: ignore,
  onProjectChange: ignore,
  onPrepareClose: ignore,
});
const observer = new MutationObserver(() => {
  if (document.querySelectorAll('.welcome-desk .welcome-options button').length < 3) return;
  observer.disconnect();
  const rendered = performance.now();
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      ipcRenderer.send('sample:welcome', {
        rendered,
        frame: performance.now(),
        controls: document.querySelectorAll('.welcome-desk .welcome-options button').length,
      });
    })
  );
});
observer.observe(document, { childList: true, subtree: true });
