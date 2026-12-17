import { app, BrowserWindow, session } from 'electron';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { strict as assert } from 'node:assert';

const dir = app.getAppPath();
assert.equal(app.commandLine.getSwitchValue('user-data-dir'), join(dir, 'profile'));
app.setPath('userData', join(dir, 'profile'));
app.setPath('logs', join(dir, 'profile'));
app.dock?.hide();
app.on('window-all-closed', () => {});
async function measure(build) {
  const start = performance.now();
  const window = new BrowserWindow({
    width: 1140,
    height: 720,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      preload: join(dir, 'watch.cjs'),
    },
  });
  const resources = new Set();
  let timer;
  session.defaultSession.webRequest.onCompleted({ urls: ['file://*/*'] }, ({ url }) => {
    const name = new URL(url).pathname.split('/').pop();
    if (name.endsWith('.js')) resources.add(name);
  });
  try {
    const result = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Welcome never reached layout')), 6000);
      window.webContents.ipc.once('sample:welcome', (_, value) =>
        resolve({ ...value, window: performance.now() - start })
      );
      window.webContents.once('preload-error', (_, __, e) => reject(e));
      window.webContents.once('render-process-gone', () => reject(new Error('Renderer exited')));
      window.webContents.on('console-message', (details) => {
        if (details.level === 'error') reject(new Error(details.message));
      });
    });
    const [sample] = await Promise.all([result, window.loadFile(build.page)]);
    sample.resources = [...resources].sort();
    assert.ok(sample.controls >= 3);
    assert.ok(sample.rendered > 0 && sample.frame >= sample.rendered);
    assert.ok(sample.resources.some((name) => name.startsWith('index-')));
    assert.ok(!sample.resources.some((name) => /^(?:Style|Help|Git|Settings)Panel-/.test(name)));
    return sample;
  } finally {
    session.defaultSession.webRequest.onCompleted(null);
    clearTimeout(timer);
    window.destroy();
  }
}
async function run() {
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, cb) =>
    cb({ cancel: true })
  );
  const { runs, builds } = JSON.parse(await readFile(join(dir, 'samples.json'), 'utf8'));
  for (const build of builds) build.samples = [];
  // One untimed warm-up per build. Alternate ordering so neither is always first.
  for (let i = 0; i <= runs; i++) {
    for (const build of i % 2 ? [...builds].reverse() : builds) {
      const sample = await measure(build);
      if (i) build.samples.push(sample);
    }
  }
  for (const { name, samples, entryBytes } of builds) {
    const metrics = {};
    for (const key of ['rendered', 'frame', 'window']) {
      const values = samples.map((row) => Number(row[key].toFixed(1)));
      const sorted = [...values].sort((a, b) => a - b);
      const at = (p) => sorted[Math.ceil(p * runs) - 1];
      metrics[key] = { median: at(0.5), p95: at(0.95), values };
    }
    console.log(JSON.stringify({ name, runs, entryBytes, resources: samples[0].resources, ms: metrics }));
  }
  console.log('STARTUP_SAMPLE_OK');
  app.exit(0);
}
void run().catch((error) => {
  console.error(error);
  app.exit(1);
});
