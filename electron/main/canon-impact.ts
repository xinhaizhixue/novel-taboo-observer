import { awareness, type Awareness } from '../../src/shared/story-awareness.js';
import type { CanonImpactAnalysis, CanonImpactFile, StoryFact } from '../../src/shared/types.js';
import { searchableProse } from '../../src/shared/manuscript.js';
import { compareNaturalPath } from '../../src/shared/natural-sort.js';
import { citations, nearestExcerpt, sourceIndex } from './canon-sources.js';
import { ProjectService } from './project.js';
import { hashText, now, uid } from './utils.js';

function terms(value: string) {
  const chunks = value.match(/[\p{Script=Han}]{2,20}|[a-z\d_-]{3,}/giu) ?? [];
  const candidates = chunks.flatMap((chunk) => {
    if (!/[\p{Script=Han}]/u.test(chunk)) return [chunk];
    const chars = [...chunk];
    const grams = [2, 3, 4, 5, 6].flatMap((size) =>
      chars
        .slice(0, Math.max(0, chars.length - size + 1))
        .map((_, index) => chars.slice(index, index + size).join(''))
    );
    return [chunk, ...grams];
  });
  return [...new Set(candidates.map((item) => item.toLocaleLowerCase('zh-CN')))]
    .sort((a, b) => b.length - a.length)
    .slice(0, 48);
}

export async function analyzeCanonImpact(
  project: ProjectService,
  input: Awareness & { factId: string; category: StoryFact['category']; subject: string; statement: string }
): Promise<CanonImpactAnalysis> {
  const state = await project.state();
  const fact = state.facts.find((item) => item.id === input.factId);
  if (!fact) throw new Error('要修改的故事事实不存在');
  const scope = awareness(input);
  const people = new Set([fact.knownBy, fact.unknownTo, scope.knownBy, scope.unknownTo].flatMap(
    (t) => t?.toLowerCase().split('、') ?? []
  ));
  const queryTerms = [
    ...new Set([
      ...people,
      fact.subject.toLocaleLowerCase('zh-CN'),
      ...terms(`${fact.subject}\n${fact.statement}`),
    ]),
  ].filter((item) => item.length >= 2);
  // Chinese n-grams inside a known name are not additional evidence.
  // Keep those matches, but rank them with names rather than with details.
  const nameParts = new Set(queryTerms.filter(term => [...people].some(name => name.includes(term))));
  const relatedFacts = state.facts
    .filter(
      (item) =>
        item.id !== fact.id &&
        (item.subject === fact.subject ||
          queryTerms.some((term) =>
            [item.subject, item.statement, item.knownBy, item.unknownTo]
              .join('\n')
              .toLocaleLowerCase('zh-CN')
              .includes(term)
          ))
    )
    .slice(0, 20);
  const affectedChapters: CanonImpactAnalysis['affectedChapters'] = [];
  const affectedPlans: CanonImpactAnalysis['affectedPlans'] = [];
  const versions: Array<[string, string]> = [];
  const sources = sourceIndex(fact, relatedFacts);
  const counts = new Map<string, number>();
  const suggestions = new Map<CanonImpactFile, string>();
  let chapters = 0;
  for (const file of state.files.filter((item) => ['manuscript', 'planning'].includes(item.category))) {
    const { content, hash } = await project.indexedText(file);
    versions.push([file.path, hash]);
    const visible = searchableProse(content);
    const lower = visible.toLocaleLowerCase('zh-CN');
    const refs = sources.get(file.path) ?? [];
    const matches = queryTerms.filter((term) => lower.includes(term));
    if (file.category === 'manuscript') {
      chapters++;
      for (const term of matches) counts.set(term, (counts.get(term) ?? 0) + 1);
    }
    if (!matches.length && !refs.length) continue;
    const cites = citations(refs, content, visible, hash);
    const direct = refs.some(ref => !ref.related);
    const snippet = cites.find(c => (direct ? !c.related : c.related) && c.quote);
    const item: CanonImpactFile = {
      filePath: file.path,
      matches,
      basis: direct ? 'direct' : refs.length ? 'related' : matches.every(m=>nameParts.has(m)) ? 'person' : 'phrase',
      excerpt: snippet?.quote ?? '',
      ...(cites.length > 0 && { cites }),
    };
    if (!refs.length) suggestions.set(item, visible);
    if (file.category === 'manuscript') affectedChapters.push(item);
    else affectedPlans.push(item);
  }
  // A common two-character word must not crowd out a concrete clue on
  // a later page. Nothing is discarded from the version or follow-up list.
  const weight = (word: string) => {
    if (nameParts.has(word)) return 2;
    const frequency = counts.get(word) ?? 0;
    return frequency >= 5 && frequency * 3 >= chapters ? 1 : 0;
  };
  const rank = {direct:0,related:1,phrase:2,common:3,person:4};
  for (const list of [affectedChapters, affectedPlans]) {
    for (const row of list) {
      row.matches.sort((a,b) => weight(a)-weight(b) || b.length-a.length);
      row.matches = row.matches.slice(0, 5);
      const visible = suggestions.get(row);
      if (visible !== undefined) {
        if (weight(row.matches[0]) === 1) row.basis = 'common';
        row.excerpt = nearestExcerpt(visible, row.matches);
      }
    }
    list.sort((a,b) => rank[a.basis!]-rank[b.basis!] || compareNaturalPath(a.filePath,b.filePath));
  }
  const relatedFactIds = relatedFacts.map((item) => item.id);
  const affectedPaths = new Set([...affectedChapters, ...affectedPlans].map((item) => item.filePath));
  const relatedTaskIds = state.tasks
    .filter(
      (task) =>
        task.links.some((link) => affectedPaths.has(link)) ||
        queryTerms.some((term) =>
          `${task.title}\n${task.description}\n${task.known.join('\n')}`
            .toLocaleLowerCase('zh-CN')
            .includes(term)
        )
    )
    .slice(0, 20)
    .map((task) => task.id);
  const warnings: string[] = [];
  if (fact.status === 'author-confirmed') warnings.push(
    (fact.category === 'promise' || fact.category === 'foreshadowing') && (!fact.thread || fact.thread === 'open')
      ? '作者确认了这条线索，后续仍未定。保存后保留原有版本。'
      : '这条记录属于作者已确认事实。保存后仍保留原有版本。'
  );
  if (fact.evidence.some(entry=>entry.sourceRemoved || !sources.has(entry.filePath) || !affectedPaths.has(entry.filePath)))
    warnings.push('有原来的出处已移走或不在本次查阅范围，请另行核对。');
  if (!fact.evidence.length) warnings.push('原事实没有正文证据，建议先补充来源再扩大影响范围。');
  return {
    impactKey: hashText(
      JSON.stringify([
        state.manifest.projectId,
        state.manifest.activeWorkId,
        fact.id,
        fact.updatedAt,
        input.category,
        input.subject.trim(),
        input.statement.trim(),
        scope,
        versions,
        relatedFacts.map((item) => [item.id, item.updatedAt]),
        relatedTaskIds,
      ])
    ),
    id: uid('canon-impact'),
    factId: fact.id,
    generatedAt: now(),
    previous: {
      category: fact.category,
      subject: fact.subject,
      statement: fact.statement,
      status: fact.status,
    },
    proposed: { category: input.category, subject: input.subject.trim(), statement: input.statement.trim() },
    affectedChapters,
    affectedPlans,
    relatedFactIds,
    relatedTaskIds,
    warnings,
  };
}
