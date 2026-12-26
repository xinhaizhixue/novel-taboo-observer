import type { WorkbenchApi } from './shared/types';

declare global {
  interface Window {
    ideas?: import('./shared/ideas').IdeasApi;
    study?: import('./shared/writing-study').StudyApi;
    workbench: WorkbenchApi;
    onReadingCheck?: (callback: () => void) => void;
  }
}
export {};
