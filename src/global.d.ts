import type { WorkbenchApi } from './shared/types';

declare global {
  interface Window {
    workbench: WorkbenchApi;
    onReadingCheck?: (callback: () => void) => void;
  }
}
export {};
