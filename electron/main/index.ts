import { app, BrowserWindow, shell, dialog, Menu, nativeImage, screen, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { existsSync,readFileSync } from 'node:fs';
import { WritingWorkshop } from './study/workshop.js';
import { Notebooks } from './study/notebooks.js';
import { studyInbox } from './study/inbox.js';
import { IdeaStore } from './ideas.js';
import { hashText } from './utils.js';
import type { IdeaScope } from '../../src/shared/ideas.js';
import { PRODUCT_NAME } from '../../src/shared/constants.js';
import { WorkbenchController } from './controller.js';
import { confirmEditorForClose, ShutdownCoordinator } from './shutdown.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
// Keep the existing development/packaged data locations across the rename.
const developmentData = path.join(app.getPath('appData'), 'novel-observer');
const packagedData = path.join(app.getPath('appData'), '禁忌观察者');
const legacyData = app.isPackaged && existsSync(packagedData) ? packagedData : developmentData;
// A separate validation bundle must never reopen the author's daily library on double-click.
const variant = app.isPackaged && JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')).xuzhouVariant;
const studyId = typeof variant === 'string' && /^study-[a-z0-9]{1,16}$/.test(variant) ? variant.slice(6) : '';
if (typeof variant === 'string' && variant.startsWith('study-') && !studyId)
  throw new Error('独立试写版标识无效，未打开作品库。');
const qualityBuild = variant === 'quality' || !!studyId;
const isolatedBuild = variant === 'validation' || qualityBuild;
if (studyId) app.setPath('userData', path.join(app.getPath('appData'), '叙舟-独立试写-' + studyId));
else if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', isolatedBuild
  ? path.join(app.getPath('appData'), qualityBuild ? '叙舟-写作质量验收' : '叙舟-本机验收') : legacyData);
app.setName(studyId ? '叙舟试写-' + studyId : qualityBuild ? '叙舟深度验收' : PRODUCT_NAME);
let workshop: WritingWorkshop | undefined;
let ideas: IdeaStore | undefined;
const iconPath = path.join(currentDir, '../../../assets/icon.png');
let controller: WorkbenchController;
let mainWindow: BrowserWindow | null = null;

const shutdown = new ShutdownCoordinator(
  async () => {
    if (workshop?.busy || ideas?.busy) {
      dialog.showMessageBoxSync({type:'info',message:'讨论或试写仍在进行，请先停止或等任务完成。',buttons:['返回']});
      return false;
    }
    const window = mainWindow;
    if (window && !window.isDestroyed()) {
      window.setEnabled(false);
      if (controller?.project.isActive && await confirmEditorForClose(window.webContents,6000,()=>controller.chooseUnsent(true))===false) {
        if(!window.isDestroyed())window.setEnabled(true);
        return false;
      }
    }
    await controller?.prepareToClose();
    await workshop?.prepareClose();
  },
  // Defer past the original native close event; a nested quit can be cancelled
  // by that event's preventDefault on macOS.
  () => { setImmediate(() => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setEnabled(true);
    app.quit();
  }); },
  (error) => {
    console.error('Could not safely close workbench:', error);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setEnabled(true);
    dialog.showMessageBoxSync({ type: 'error', title: `${PRODUCT_NAME} · 暂未退出`, message: '还有操作没有确认完成，窗口已保留。', detail: `${String(error)}\n请先核对正文和保存状态，再尝试退出。`, buttons: ['返回作品'] });
  }
);

function createWindow() {
  let rendererRecoveryAttempts = 0;
  let rendererVerificationSequence = 0;
  const window = new BrowserWindow({
    title: PRODUCT_NAME,
    icon: iconPath,
    width: 1500,
    height: 960,
    minWidth: 850,
    minHeight: 600,
    backgroundColor: '#171510',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 17 },
    webPreferences: {
      additionalArguments: isolatedBuild ? ['--xuzhou-reading-check', ...(qualityBuild ? ['--xuzhou-quality'] : [])] : [],
      preload: path.join(currentDir, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Agent and Observer tasks intentionally continue while the author
      // writes in another app or the workbench is occluded. Keep renderer
      // timers and IPC-driven state reconciliation alive in the background.
      backgroundThrottling: false
    }
  });
  const developmentUrl = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL;
  const loadRenderer = () => developmentUrl
    ? window.loadURL(developmentUrl)
    : window.loadFile(path.join(currentDir, '../../../dist/index.html'));
  mainWindow = window;
  window.on('closed', () => { mainWindow = null; });
  window.on('close', (event) => {
    if (shutdown.finished) return;
    event.preventDefault();
    void shutdown.request();
  });
  window.webContents.on('preload-error', (_event, preloadPath, error) => console.error(`Preload error (${preloadPath}):`, error));
  window.webContents.on('did-fail-load', (_event, code, description, url) => console.error(`Renderer load failed ${code} ${description}: ${url}`));
  window.webContents.on('render-process-gone', async (_event,details)=>{
    if(window.isDestroyed() || shutdown.finished || details.reason==='clean-exit')return;
    ++rendererVerificationSequence;
    console.error('Renderer process ended unexpectedly:',details.reason);
    let backupError=false;
    try { await controller.backupDrafts(); }
    catch (error) {backupError=true;console.error('Cannot back up editor after interruption:',error);}
    if(window.isDestroyed() || shutdown.finished)return;
    if(++rendererRecoveryAttempts>2 || backupError) {
      const answer=await dialog.showMessageBox(window,{
        type:'warning',title:PRODUCT_NAME,message:'写作界面意外中断',
        detail:backupError?'本地副本写入失败。请保持叙舟打开，重载后核对刚才输入的文字。':'可以重新加载界面，再核对当前稿和历史版本。',
        buttons:['重新加载','暂不重试'],cancelId:1
      });
      if(answer.response!==0||window.isDestroyed()||shutdown.finished)return;
    }
    await loadRenderer().catch(error=>console.error('Cannot reopen editor:',error));
  });
  window.webContents.on('console-message', (details) => {
    if (details.level === 'debug') return;
    const source = details.sourceId ? ` (${details.sourceId}:${details.lineNumber})` : '';
    const message = `[renderer:${details.level}] ${details.message}${source}`;
    if (details.level === 'error') console.error(message);
    else if (details.level === 'warning') console.warn(message);
    else console.info(message);
  });
  window.webContents.on('did-finish-load', () => {
    const verificationSequence = ++rendererVerificationSequence;
    setTimeout(() => {
      if (window.isDestroyed() || verificationSequence !== rendererVerificationSequence) return;
      void window.webContents.executeJavaScript("document.documentElement.dataset.rendererReady === 'true'")
        .then((ready) => {
          if (ready || window.isDestroyed() || verificationSequence!==rendererVerificationSequence) return;
          if (rendererRecoveryAttempts >= 2) {
            console.error('Renderer bootstrap did not finish after two recovery attempts.');
            return;
          }
          rendererRecoveryAttempts += 1;
          console.warn(`Renderer bootstrap stalled; retrying (${rendererRecoveryAttempts}/2).`);
          return loadRenderer();
        })
        .catch((error) => console.error('Renderer bootstrap verification failed:', error));
    }, 2_000);
  });
  window.webContents.on('will-navigate',(event,url)=>{
    if (url!==window.webContents.getURL())event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  void loadRenderer().catch((error) => console.error('Renderer could not be loaded:', error));
  if (!app.isPackaged && process.env.NOVEL_OBSERVER_SCREENSHOT) window.webContents.once('did-finish-load', () => {
    setTimeout(() => void window.webContents.capturePage().then((image) => writeFile(process.env.NOVEL_OBSERVER_SCREENSHOT!, image.toPNG())), 800);
  });
}

// Use the existing writing window for an explicit activation. Reopening the
// app should also bring back a minimized window without reloading the draft.
function returnToWindow() {
  if (!mainWindow || mainWindow.isDestroyed() || shutdown.finished || !mainWindow.isEnabled()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  if (!mainWindow.isFocused()) mainWindow.focus();
}

function chooseLayout(width:number,height:number){
  returnToWindow();
  if(!mainWindow || mainWindow.isDestroyed() || mainWindow.isFullScreen())return;
  if(mainWindow.isMaximized())mainWindow.unmaximize();
  const {workArea}=screen.getDisplayMatching(mainWindow.getBounds());
  width=Math.min(width,workArea.width);height=Math.min(height,workArea.height);
  mainWindow.setBounds({width,height,x:workArea.x+Math.round((workArea.width-width)/2),y:workArea.y+Math.round((workArea.height-height)/2)});
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', returnToWindow);
  void app.whenReady().then(() => {
    const icon = nativeImage.createFromPath(iconPath);
    if (!icon.isEmpty()) app.dock?.setIcon(icon);
    app.setAboutPanelOptions({ applicationName: PRODUCT_NAME, applicationVersion: app.getVersion(), iconPath });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: PRODUCT_NAME, submenu: [{ role: 'about', label: `关于${PRODUCT_NAME}` }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit', label: `退出${PRODUCT_NAME}` }] },
      { role:'editMenu',label:'编辑' },
      {label:'显示',submenu:[
        {label:'紧凑窗口',accelerator:'CommandOrControl+Alt+1',click:()=>chooseLayout(850,620)},
        {label:'宽窗口',accelerator:'CommandOrControl+Alt+2',click:()=>chooseLayout(1500,960)},
        ...(isolatedBuild ? [
          {label:'检查本页文字对比度',accelerator:'CommandOrControl+Alt+8',click:()=>mainWindow?.webContents.send('validation:reading-check')},
        ]:[]),
        {type:'separator'},
        {role:'zoomIn',label:'放大界面'},{role:'zoomOut',label:'缩小界面'},{role:'resetZoom',label:'实际大小'},
        {type:'separator'},{role:'togglefullscreen',label:'切换全屏'},
        ...(!app.isPackaged ? [{role:'toggleDevTools' as const,label:'开发工具'}]:[])
      ]},
      { role:'windowMenu',label:'窗口' }
    ]));
    controller = new WorkbenchController(app.getPath('userData'),isolatedBuild);
    controller.register();
    const desk = ideas = new IdeaStore(app.getPath('userData'));
    function ownerOf(scope: IdeaScope) {
      if (!scope || typeof scope !== 'object') throw Error('请先选择要讨论的作品。');
      if ('study' in scope) {
        if (!qualityBuild || typeof scope.study !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(scope.study))
          throw Error('请核对独立讨论编号。');
        return hashText(JSON.stringify(['study', scope.study]));
      }
      const p = controller.project;
      if (!p.isActive || p.activeRoot !== scope.projectRoot || !p.localCopyId || p.localCopyId !== scope.localCopyId ||
          p.activeManifest.projectId !== scope.projectId || p.activeManifest.activeWorkId !== scope.workId)
        throw Error('作品或分部已经切换，请重新打开讨论。');
      return hashText(JSON.stringify(['work', p.localCopyId, scope.projectId, scope.workId]));
    }
    for (const method of ['read','change','stop'] as const) {
      ipcMain.handle('ideas:' + method, (event, scope: IdeaScope, ...args: unknown[]) => {
        const sender = mainWindow?.webContents;
        if (!sender || sender !== event.sender || event.senderFrame !== sender.mainFrame ||
          (app.isPackaged && !sender.getURL().startsWith('file:')) || !mainWindow?.isEnabled())
          throw Error('请从当前写作窗口发起。');
        const owner = ownerOf(scope);
        if (method === 'read') return desk.read(owner);
        if (method === 'stop') return desk.stop(owner, String(args[0]));
        const chapter = 'study' in scope ? undefined : async (file: string) => {
          ownerOf(scope);
          const page = await controller.project.readFile(file);
          ownerOf(scope);
          return page;
        };
        return desk.change(owner, String(args[0]), args[1], chapter);
      });
    }
    if (qualityBuild) {
      const service = workshop = new WritingWorkshop(new Notebooks(path.join(app.getPath('userData'), '试写')));
      for (const method of ['state','register','start','stop','attach','judge','combine','inbox','freeze'] as const) {
        ipcMain.handle('study:'+method, (event, ...args: unknown[])=>{
          const sender = mainWindow?.webContents;
          if (!sender || event.sender !== sender || event.senderFrame !== sender.mainFrame || !sender.getURL().startsWith('file:'))
            throw new Error('请从试写窗口发起。');
          if (method === 'inbox') return studyInbox(app.getPath('userData'), args[0], args[1]);
          return Reflect.apply(service[method], service, args);
        });
      }
    }
    createWindow();
    app.on('activate', () => {
      if (!mainWindow && !shutdown.finished) createWindow();
      else returnToWindow();
    });
  });
  app.on('before-quit', (event) => {
    if (shutdown.finished) return;
    event.preventDefault();
    void shutdown.request();
  });
  app.on('window-all-closed', () => {
    if (!shutdown.finished) void shutdown.request();
    else setImmediate(() => app.quit());
  });
}
