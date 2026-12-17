/**
 * Diverse deterministic index pages for long-book recall. No prose, author data or provider calls.
 * Run with node --import tsx scripts/benchmark-retrieval.ts [340|1000]
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ProjectService } from '../electron/main/project.js';
import { ContextAssembler } from '../electron/main/context.js';

const count = Math.max(20, Math.min(2000, Number(process.argv[2]) || 340));
const root = await mkdtemp(path.join(os.tmpdir(), 'xuzhou-retrieval-'));
let seed = 47141;
function filler(size: number) {
  const buffer = [];
  for (let i = 0; i < size; ++i) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    buffer.push(i % 22 === 21 ? '。' : String.fromCharCode(0x4e00 + ((seed >>> 14) % 1200)));
  }
  return buffer.join('');
}
const anchor = '琉璃铭牌';
const common = filler(155);
const files = Array.from({ length: count }, (_, index) => ({
  path: '第' + (index + 1) + '章.md',
  content:
    filler(2845) +
    (index === 4 ? anchor + filler(151) : index % 3 === 0 || index === count - 1 ? common : filler(155)),
}));
try {
  const project = new ProjectService('recall-fixtures');
  await project.create({ root, title: '检索夹具', kind: 'novel' }, files);
  await project.state();
  const assembler = new ContextAssembler(project);
  const filePath = 'manuscript/' + files.at(-1)!.path;
  const request = {
    role: 'writer' as const,
    mode: 'continue' as const,
    task: '接着前章，核对“' + anchor + '”的来历。',
    filePath,
    content: files.at(-1)!.content,
    writePaths: [filePath],
    budget: 15000,
  };
  const timings = [];
  let firstHash = '';
  for (let i = 0; i < 4; i++) {
    if (i === 2) {
      await project.writeFile('manuscript/' + files[4].path, files[4].content.replace(anchor, '失效标识'));
      await project.writeFile('manuscript/' + files[7].path, files[7].content + anchor);
    }
    const start = performance.now();
    const pack = await assembler.build(request);
    const duration = Math.round((performance.now() - start) * 10) / 10;
    const included = pack.items.filter((item) => item.included);
    const target = 'manuscript/' + files[i < 2 ? 4 : 7].path;
    const anchored = included.find((item) => item.source === target && item.content.includes(anchor));
    if (i % 2 === 0) firstHash = pack.inputHash ?? '';
    if (firstHash !== pack.inputHash || pack.characters > pack.budget)
      throw new Error('不稳定的检索或预算超出');
    timings.push({
      ms: duration,
      hit: !!anchored,
      nearest: included.some((row) => row.source === 'manuscript/' + files[count - 2].path),
      files: included.filter((row) => row.kind === 'manuscript').map((row) => row.source.slice(11, -3)),
      chars: pack.characters,
    });
  }
  console.log(JSON.stringify({ count, chars: count * 3000, timings }));
  if (timings.some((row) => !row.hit || !row.nearest)) process.exitCode = 1;
} finally {
  await rm(root, { recursive: true, force: true });
}
