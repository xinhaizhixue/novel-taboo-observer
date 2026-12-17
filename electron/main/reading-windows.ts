import { breakNear } from '../../src/shared/prose-break.js';
import { readingText } from '../../src/shared/manuscript.js';
export { readingText } from '../../src/shared/manuscript.js';
export type Windowing = 'fixed' | 'prose-v1';

/** The old partition remains available to verify existing reports. Cuts in a
 * new report respect paragraphs and punctuation without hiding any prose. */
export function readingWindows(source: string, mode: Windowing = 'prose-v1') {
  const content = readingText(source);
  const count = Math.min(8, Math.max(1, Math.ceil(content.length / 850)));
  const radius = Math.min(220, Math.floor((content.length / count) * 0.24));
  const edges = [0];
  for (let i = 1; i < count; i++) {
    const ideal = Math.floor((content.length * i) / count);
    const end = mode === 'fixed' ? ideal : breakNear(content, ideal, radius);
    edges.push(end);
  }
  edges.push(content.length);
  return edges
    .slice(1)
    .map((end, index) => {
      const start = edges[index];
      return { start, end, content: content.slice(start, end) };
    })
    .filter((window) => window.content.trim())
    .map((window, index) => ({ ...window, index: index + 1 }));
}
