import type { WorkbenchApi } from './shared/types';

declare global {
  interface Window {
    study?: import('./shared/writing-study').StudyApi;
    workbench: WorkbenchApi;
    onReadingCheck?: (callback: () => void) => void;
  }
}
export {};
