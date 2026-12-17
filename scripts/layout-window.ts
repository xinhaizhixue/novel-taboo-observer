// Standalone Electron test process, started only from check-layout.ts in a temporary directory.
// It loads a single bundled HTML fixture without the production preload or any IPC handlers.
import { app, BrowserWindow } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import type { Scene } from '../tests/layout/scenes.js';
import type { scanReading } from '../src/lib/readability.js';

type Sample = ReturnType<typeof scanReading> & {
  scene: Scene;
  width: number;
  height: number;
  unnamed: string[];
  overflow: string[];
  bright: string[];
  error?: string;
};
const base = join(__dirname, '..');
app.setPath('userData', join(__dirname, 'profile'));
app.setPath('logs', join(__dirname, 'logs'));
app.dock?.hide();
app.on('window-all-closed', () => {});
const timeout = () => new Error('布局样本没有按时返回。');
// The first compositor frame of a hidden BrowserWindow can still be
// blank after layout. Reject solid placeholders, even when isEmpty is false.
async function painted(win: BrowserWindow, width: number) {
  for (let i = 0; i < 8; i++) {
    await delay(70);
    const frame = await win.capturePage();
    if (frame.isEmpty()) continue;
    const data = frame.resize({ width: 64, quality: 'good' }).toBitmap();
    let min = 255,
      max = 0;
    for (let j = 0; j < data.length; j += 4) {
      min = Math.min(min, data[j + 1]);
      max = Math.max(max, data[j + 1]);
    }
    if (max - min >= 24) return frame.resize({ width, quality: 'best' }).toPNG();
  }
  throw new Error('等待窗口绘制后仍只有空白画面。');
}
async function main() {
  const { scenes, sizes, signal, screenshots, night } = JSON.parse(
    await readFile(join(__dirname, 'samples.json'), 'utf8')
  ) as {
    scenes: Scene[];
    sizes: [number, number][];
    signal: string;
    screenshots: boolean;
    night: boolean;
  };
  await app.whenReady();
  const records: Sample[] = [];
  for (const [width, height] of sizes) {
    const win = new BrowserWindow({
      width,
      height,
      useContentSize: true,
      frame: false,
      show: false,
      enableLargerThanScreen: true,
      webPreferences: {
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        partition: 'layout-only',
      },
    });
    const page = win.webContents;
    page.setWindowOpenHandler(() => ({ action: 'deny' }));
    page.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, next) =>
      next({ cancel: true })
    );
    for (const scene of scenes) {
      const result = new Promise<Sample>((resolve, reject) => {
        const timer = setTimeout(() => reject(timeout()), 12000);
        const listener = ({ message, level }: Electron.WebContentsConsoleMessageEventParams) => {
          if (!message.startsWith(signal)) {
            if (level === 'error') console.error(scene, message.slice(0, 350));
            return;
          }
          page.removeListener('console-message', listener);
          clearTimeout(timer);
          try {
            resolve(JSON.parse(message.slice(signal.length)));
          } catch (error) {
            reject(error);
          }
        };
        page.on('console-message', listener);
      });
      const [sample] = await Promise.all([
        result,
        win.loadFile(join(__dirname, 'web/tests/layout/page.html'), {
          query: { scene, night: night ? '1' : '0' },
        }),
      ]);
      if (sample.error) throw new Error(scene + ' ' + sample.error);
      if (sample.scene !== scene || sample.width !== width || sample.height !== height || !sample.checked)
        throw new Error('未测得预期的页面或窗口尺寸 ' + scene + ' ' + JSON.stringify(sample).slice(0, 300));
      records.push(sample);
      if (screenshots) {
        await writeFile(join(base, scene + '-' + width + '.png'), await painted(win, width));
      }
    }
    win.destroy();
  }
  await writeFile(join(base, 'layout.json'), JSON.stringify(records, null, 2));
  const failures = records.filter(
    (r) => r.low || r.narrow || r.overflow.length || r.unnamed.length || r.bright.length
  );
  console.log(
    '组件布局',
    records.length,
    '个样本，需排查',
    failures.length,
    '个，背景需目测',
    records.reduce((n, r) => n + r.unknown, 0),
    '处'
  );
  for (const r of failures)
    console.log(
      r.width,
      r.scene,
      [...r.details, ...r.overlaps, ...r.overflow, ...r.unnamed, ...r.bright].slice(0, 5).join(' / ')
    );
  return failures.length ? 1 : 0;
}
main().then(
  (code) => app.exit(code),
  (error) => {
    console.error(error);
    app.exit(1);
  }
);
