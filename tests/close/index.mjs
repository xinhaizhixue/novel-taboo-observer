import { app, BrowserWindow, ipcMain } from 'electron';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { confirmEditorForClose } from './shutdown.js';

const dir = app.getAppPath();
assert.ok(app.commandLine.hasSwitch('user-data-dir'));
app.setPath('userData', join(dir, 'profile'));
app.setPath('logs', join(dir, 'profile'));
app.dock?.hide();
app.on('window-all-closed', () => {});
const received = [];
ipcMain.handle('workbench:updateBufferState', (_event, token) => {
  received.push(token);
  if (token === 4) throw new Error('fixture');
});
async function check() {
  await app.whenReady();
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: join(dir, 'index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  try {
    await window.loadFile(join(dir, 'window.html'));
    const target = window.webContents;
    const before = target.ipc.listenerCount('workbench:close-result');
    for (const code of [null, '选字', '变化', '确认', null]) {
      window.setEnabled(false);
      if (code) await assert.rejects(confirmEditorForClose(target), (error) => error.message.includes(code));
      else await confirmEditorForClose(target);
      assert.equal(target.ipc.listenerCount('workbench:close-result'), before);
      window.setEnabled(true);
    }
    let asked = 0;
    const choose = (result) => confirmEditorForClose(target, 4000, async () => {
      asked++;
      assert.equal(target.ipc.listenerCount('workbench:close-result'), before);
      return result;
    });
    window.setEnabled(false);
    assert.equal(await choose('cancel'), false);
    await assert.rejects(choose('keep'), /未能保留/);
    assert.equal(await choose('keep'), undefined);
    assert.equal(await choose('discard'), undefined);
    assert.equal(asked, 4);
    assert.equal(target.ipc.listenerCount('workbench:close-result'), before);
    window.setEnabled(true);
    assert.deepEqual(received, Array.from({ length: 12 }, (_, i) => i + 1));
    console.log('CLOSE_IPC_OK 12 轮交接，含选字、迟到修改、取消、暂存失败、重试、保留与放弃，监听已释放');
  } finally {
    window.destroy();
  }
}
check()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
