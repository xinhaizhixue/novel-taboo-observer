import { Square } from 'lucide-react';
import type { BatchProgress } from '../shared/types';

export function ReviewBatchControls({
  progress,
  disabled,
  sidebar,
  onStop,
  onBoundary,
}: {
  progress: BatchProgress;
  disabled: boolean;
  sidebar?: boolean;
  onStop(): void;
  onBoundary?(): void;
}) {
  return (
    <>
      {onBoundary && progress.done + 1 < progress.total && (
        <button className={sidebar ? 'manual-check' : undefined} disabled={disabled} onClick={onBoundary}>
          {progress.pauseAtBoundary ? '取消预约暂停' : '读完本组暂停'}
        </button>
      )}
      <button
        className={sidebar ? 'manual-check is-cancel' : undefined}
        disabled={disabled}
        onClick={onStop}
        title="立即停止。读过的组会保留，未读完的一组需要重新读。"
      >
        <Square size={13} />
        {sidebar ? '立即停止分组审阅' : '立即停止'}
      </button>
    </>
  );
}
