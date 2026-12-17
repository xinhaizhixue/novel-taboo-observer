import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AppErrorBoundary, BridgeMissing } from './components/AppErrorBoundary';
import './styles.css';
import './workspace.css';

const isElectron = navigator.userAgent.includes('Electron');
async function boot() {
  if (!window.workbench && !isElectron) {
    try {
      window.workbench = (await import('./browser-workbench')).createBrowserWorkbench();
    } catch {
      console.error('网页预览加载失败');
    }
  }
  window.onReadingCheck?.(
    () => void import('./lib/readability').then((module) => module.displayReadingCheck())
  );

  const Study = window.study ? (await import('./components/study/Workshop')).Workshop : undefined;
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <AppErrorBoundary>{Study && window.study ? <Study api={window.study} workspace={<App />} /> : window.workbench ? <App /> : <BridgeMissing />}</AppErrorBoundary>
    </StrictMode>
  );
  document.documentElement.dataset.rendererReady = 'true';
}
void boot();
