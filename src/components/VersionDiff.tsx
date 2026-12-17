import { lazy, Suspense } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { GitFileVersions } from '../shared/types';

const DeferredGitDiffViewer = lazy(() =>
  import('@/components/GitDiffViewer').then((module) => ({ default: module.GitDiffViewer }))
);
export function VersionDiff({ versions }: { versions: GitFileVersions }) {
  return (
    <Suspense
      fallback={
        <div className="diff-empty">
          <LoaderCircle className="spin" />
          <b>正在加载差异阅读器…</b>
        </div>
      }
    >
      <DeferredGitDiffViewer key={JSON.stringify([versions.path, versions.token])} versions={versions} />
    </Suspense>
  );
}
