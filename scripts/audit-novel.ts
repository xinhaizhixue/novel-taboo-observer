import { activeWork } from '../src/shared/work-scope.js';
import { manuscriptBody } from '../src/shared/manuscript.js';
import { cleanChapter } from '../src/shared/submission.js';
import { workspaceArgument } from './workspace-argument.js';
import path from 'node:path';
import { ProjectService } from '../electron/main/project.js';
import { hashText } from '../electron/main/utils.js';

const root = await workspaceArgument(process.argv[2]);
const allowIncomplete = process.env.NOVEL_ALLOW_INCOMPLETE === '1';
const project = new ProjectService('novel-audit');
const state = await project.inspect(root);
const workRoot = activeWork(state.manifest).manuscriptRoot;
const plan = state.files.find(file => file.category === 'planning' && /总纲|全书路线/.test(file.name));
const outline = plan ? (await project.readFile(plan.path)).content : '';
const plannedChapters = Number(outline.match(/(?:合计|全书(?:共计|合计|计划)?|计划(?:章节|章数)?)[^\d\n]{0,8}(\d+)\s*章/)?.[1] || 0);
const style = state.files.find(file => file.category === 'canon' && /^作品风格\./.test(file.name));
const range = style && (await project.readFile(style.path)).content.match(/(?:目标区间|常规章节)[^\d\n]{0,12}(\d{2,6})\s*[—–~-]\s*(\d{2,6})/);
const chapterRange = { min: Number(range?.[1] || 0), max: Number(range?.[2] || 0), source: range ? style?.path : null };
const chapters = state.files.filter((item) => item.category === 'manuscript');
const details = await Promise.all(chapters.map(async (item) => {
  const {content}=await project.indexedText(item);
  const characters=item.bodyCharacters??0;
  const heading=cleanChapter(content).title;
  const volume=path.posix.dirname(item.path.slice(workRoot.length+1));
  return {path:item.path,volume:volume==='.'?'未分卷':volume,heading,characters,hash:hashText(manuscriptBody(content).replace(/\s/g,''))};
}));
const hashes = new Map<string, string[]>();
for (const item of details) if(item.characters) hashes.set(item.hash, [...(hashes.get(item.hash) || []), item.path]);
const duplicateGroups = [...hashes.values()].filter((items) => items.length > 1);
const shortChapters = details.filter((item) => !item.characters || item.characters < chapterRange.min);
const longChapters = chapterRange.max ? details.filter((item) => item.characters > chapterRange.max) : [];
const missingHeadings = details.filter((item) => !item.heading);
const volumes = Object.entries(Object.groupBy(details, (item) => item.volume)).map(([volume, items]) => ({ volume, chapters: items?.length || 0, characters: items?.reduce((sum, item) => sum + item.characters, 0) || 0 }));
const report = {
  root,
  title: state.manifest.title,
  targetCharacters: state.manuscriptStats.targetCharacters,
  totalCharacters: state.manuscriptStats.totalCharacters,
  completion: Number((state.manuscriptStats.progress * 100).toFixed(2)),
  chapters: details.length,
  averageCharactersPerChapter: details.length ? Math.round(state.manuscriptStats.totalCharacters / details.length) : 0,
  projectedChaptersAtTarget: state.manuscriptStats.totalCharacters ? Math.ceil(state.manuscriptStats.targetCharacters / (state.manuscriptStats.totalCharacters / details.length)) : 0,
  plannedChapters,
  projectedCharactersAtPlannedChapters: details.length && plannedChapters ? Math.round(state.manuscriptStats.totalCharacters / details.length * plannedChapters) : 0,
  chapterRange,
  restoredState: { currentGoal: state.continueCard.goal?.title || null, currentTask: state.continueCard.focus, facts: state.facts.length, comments: state.comments.length, agentTasks: state.agentTasks.length },
  volumes,
  qualityGates: { shortChapters: shortChapters.map((item) => ({ path: item.path, characters: item.characters })), longChapters: longChapters.map((item) => ({ path: item.path, characters: item.characters })), missingHeadings: missingHeadings.map((item) => item.path), duplicateGroups, missingActiveGoal: Boolean(state.continueCard.focus && !state.continueCard.goal) }
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (!allowIncomplete && state.manuscriptStats.totalCharacters < state.manuscriptStats.targetCharacters) {
  process.stderr.write(`正文尚未达到目标：${state.manuscriptStats.totalCharacters}/${state.manuscriptStats.targetCharacters}\n`);
  process.exitCode = 2;
}
if (shortChapters.length || longChapters.length || duplicateGroups.length || missingHeadings.length) process.exitCode = 3;
if (state.continueCard.focus && !state.continueCard.goal) process.exitCode = 4;
