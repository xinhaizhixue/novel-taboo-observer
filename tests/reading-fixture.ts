import { REVIEW_DIMENSIONS } from '../src/shared/constants';
import type { ReviewReport, ReviewDimension } from '../src/shared/types';

/** Only for tests. A short, one-window source per chapter with traceable evidence. */
export function readingFixture(paths: string[], hash = 'current', quote = '她打开门，收了伞。'): ReviewReport {
  const evidence = paths.map((filePath) => ({ filePath, quote }));
  return {
    id: 'report',
    taskId: 'reader',
    scope: paths.length > 1 ? 'sequence' : 'chapter',
    primaryFile: paths.at(-1)!,
    sources: paths.map((filePath) => ({ filePath, hash })),
    requestedPaths: paths,
    protocolVersion: 4,
    createdAt: '2',
    completedAt: '3',
    status: 'clear',
    summary: '门口收伞的动作可以跟上。',
    gaps: [],
    unanchored: [],
    omittedPaths: [],
    commentIds: [],
    coldReading: {
      readings: evidence.map((row) => ({
        ...row,
        understanding: '她从门外进屋，随后收起带来的伞。',
        frictions: [],
        sceneTrace: [
          {
            windowIndex: 1,
            quote,
            placeAndPeople: '门前的她',
            immediateGoal: '进门',
            actionAndResult: '开门收伞',
            bridge: '门开了便不再需要撑着伞',
            clarity: 'clear',
            readerQuestion: '',
          },
        ],
      })),
    },
    chapterReadings: evidence.map((row) => ({
      filePath: row.filePath,
      change: '从屋外到屋里',
      evidence: [row],
    })),
    taskAlignment: { status: 'met', finding: '保留了收伞这一动作。', evidence },
    assessments: (Object.keys(REVIEW_DIMENSIONS) as ReviewDimension[]).map((dimension) => ({
      dimension,
      status: 'clear',
      finding: '目前能读出先后次序。',
      evidence,
    })),
  };
}
