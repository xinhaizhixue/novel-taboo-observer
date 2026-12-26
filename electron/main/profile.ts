import { parseAuthorProfile, validateProfile, PROFILE_VERSION } from './author-guidance.js';
import { profileWithProposals, suggestionKey } from './agents/author-memory.js';
import { readLimitedText } from './limited-text.js';
import path from 'node:path';
import { saveNewCopy } from './export-file.js';
import type { AuthorProfile, AuthorProfileSelection, AuthorStyleRule } from '../../src/shared/types.js';
import type { ProjectService } from './project.js';
import { chooseChapter, fixedPreferenceEvidence, preferenceChapters, readablePreference, validPreferenceFocus } from '../../src/shared/preference-scope.js';
import { workProfile } from '../../src/shared/work-scope.js';
import { exists, SerialQueue, now, readJson, uid, writeJson } from './utils.js';

function fresh(): AuthorProfile {
  return {
    schemaVersion: 1,
    id: uid('author'),
    name: '我的作者档案',
    rules: [],
    updatedAt: now(),
  };
}

function rememberChoice(profile: AuthorProfile, rule: AuthorStyleRule): AuthorProfile {
  return {
    ...profile,
    dismissedSuggestions: [
      ...new Set([...(profile.dismissedSuggestions ?? []), suggestionKey(rule.text, rule.chapterKey)]),
    ],
  };
}

function checkVersion(rule: AuthorStyleRule, updatedAt?: string) {
  if (!updatedAt || updatedAt !== rule.updatedAt)
    throw new Error('这条规则已经变化，请关闭编辑框并核对最新版本。');
}

function savedProfile(profile: AuthorProfile): AuthorProfile {
  const { warning, ...snapshot } = profile;
  return { ...snapshot, rules: snapshot.rules.filter((rule) => !rule.proposedBy) };
}

function uniqueEvidence(...groups: string[][]) {
  return [
    ...new Set(
      groups
        .flat()
        .map((item) => item.trim())
        .filter(Boolean)
    ),
  ];
}

function schemaFor(rules: AuthorStyleRule[]) {
  if (rules.some((r) => r.focus === 'person' || r.focus === 'taste')) return PROFILE_VERSION;
  return rules.some((rule) => rule.chapterKey) ? 2 : 1;
}

function sameFocus(left: Partial<AuthorStyleRule>, right: Partial<AuthorStyleRule>) {
  return (left.focus ?? 'book') === (right.focus ?? 'book') && left.person === right.person;
}

function consolidateExactDuplicates(profile: AuthorProfile) {
  const groups = new Map<string, AuthorStyleRule[]>();
  for (const rule of profile.rules) {
    const key = JSON.stringify([rule.category, rule.chapterKey, rule.focus ?? 'book', rule.person, rule.text.trim()]);
    groups.set(key, [...(groups.get(key) || []), rule]);
  }
  let changed = false;
  const rules: AuthorStyleRule[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      const [only] = group;
      const evidence = uniqueEvidence(only.evidence);
      const text = only.text.trim();
      changed ||= text !== only.text || evidence.length !== only.evidence.length;
      rules.push({ ...only, text, evidence });
      continue;
    }
    const authorStatuses = new Set(group.map((item) => item.status).filter((status) => status !== 'candidate'));
    if (authorStatuses.size > 1) {
      rules.push(...group);
      continue;
    }
    const chosen = group.find((item) => item.status !== 'candidate') || group[0];
    rules.push({
      ...chosen,
      text: chosen.text.trim(),
      evidence: uniqueEvidence(...group.map((item) => item.evidence)),
      updatedAt:
        group
          .map((item) => item.updatedAt)
          .sort()
          .at(-1) || chosen.updatedAt,
    });
    changed = true;
  }
  return { profile: changed ? { ...profile, rules, updatedAt: now() } : { ...profile, rules }, changed };
}

export class AuthorProfileStore {
  private readonly target: string;
  private readonly changes = new SerialQueue();
  constructor(appData: string, private readonly project?: ProjectService) {
    this.target = path.join(appData, 'author-profile.json');
  }

  private transact<T>(action: (check: () => void) => Promise<T>) {
    const root = this.project?.activeRoot;
    const work = this.project?.activeManifest.activeWorkId;
    const store = this.project?.eventStore;
    const check = () => {
      if (
        store !== this.project?.eventStore ||
        root !== this.project?.activeRoot ||
        work !== this.project?.activeManifest.activeWorkId
      )
        throw new Error('作品已切换，未保存规则。');
    };
    return this.changes.run(() => {
      check();
      return action(check);
    });
  }

  private async save(profile: AuthorProfile, check: () => void) {
    check();
    profile = {
      ...profile,
      schemaVersion: schemaFor(profile.rules),
    };
    validateProfile(profile);
    if (this.project) {
      const warning = await this.project.linkAuthorProfile(savedProfile(profile));
      return warning ? { ...profile, warning } : profile;
    }
    await writeJson(this.target, profile);
    return profile;
  }

  async get() {
    return (await this.current()).profile;
  }
  private async current(): Promise<{ profile: AuthorProfile; chapters?: Map<string, string> }> {
    if (this.project) {
      const store = this.project.eventStore;
      const snapshot = workProfile(this.project.activeManifest)?.snapshot;
      const profile = snapshot ? consolidateExactDuplicates(parseAuthorProfile(snapshot)).profile : fresh();
      // Only an explicit decision persists a proposal. Never trust projection
      // metadata in older or imported snapshots.
      profile.rules = profile.rules.map(({ proposedBy, ...row }) => ({
        ...row,
        updatedAt: row.updatedAt || profile.updatedAt || 'legacy',
      }));
      const state = await this.project.state();
      if (store !== this.project.eventStore || workProfile(state.manifest)?.snapshot !== snapshot)
        throw new Error('作品或规则发生变化，请刷新后再试。');
      return { profile: profileWithProposals(profile, state), chapters: preferenceChapters(state) };
    }
    if (!(await exists(this.target))) {
      const profile = fresh();
      await writeJson(this.target, profile);
      return { profile };
    }
    const normalized = consolidateExactDuplicates(validateProfile(await readJson<AuthorProfile>(this.target)));
    if (normalized.changed) await writeJson(this.target, normalized.profile);
    return { profile: normalized.profile };
  }

  upsert(input: Partial<AuthorStyleRule> & { id?: string }, verify?: () => Promise<void>) {
    return this.transact(async (check) => {
      const { profile, chapters } = await this.current();
      const current = input.id ? profile.rules.find((row) => row.id === input.id) : undefined;
      // Cited decisions belong to the original feedback, not the editable
      // rule. Preserve them verbatim, including line breaks.
      if (current && fixedPreferenceEvidence(current))
        input = { ...input, evidence: current.evidence };
      // Only an explicit empty string broadens a chapter rule to the whole work.
      if (input.chapterKey !== undefined && typeof input.chapterKey !== 'string')
        throw new Error('请重新选择适用范围。');
      if (
        current &&
        input.status === 'confirmed' &&
        !readablePreference({
          ...current,
          text: input.text?.trim() || current.text,
          evidence: input.evidence ?? current.evidence,
        })
      )
        throw new Error('请把依据编号改成具体写法，再采用这条偏好。');
      const chapterKey = input.chapterKey === undefined ? current?.chapterKey : input.chapterKey || undefined;
      const focus = input.focus === undefined ? current?.focus : input.focus;
      const person = input.person === undefined
        ? (focus === 'person' ? current?.person : undefined)
        : input.person;
      const status = input.status ?? current?.status ?? 'candidate';
      if (!validPreferenceFocus({ focus, person, chapterKey, status }))
        throw new Error('请核对适用对象。人物写法要指明本书人物，长期审美不能限定章节。');
      if (
        chapterKey &&
        !chapters?.has(chapterKey) &&
        (chapterKey !== current?.chapterKey || (input.status ?? current?.status) === 'confirmed')
      )
        throw new Error('原章节不在当前作品中，请先选择适用范围。');
      if (
        this.project &&
        profile.rules.some(
          (item) =>
            item.id !== input.id &&
            sameFocus(item, { focus, person }) &&
            item.chapterKey === chapterKey &&
            item.text === (input.text ?? current?.text)?.trim()
        )
      )
        throw new Error('本书已经有这条偏好，请直接编辑已有规则或选择是否采用。');
      await verify?.();
      return this.save(this.applyRule(profile, { ...input, chapterKey, focus, person }), check);
    });
  }

  private applyRule(profile: AuthorProfile, input: Partial<AuthorStyleRule>) {
    const current = input.id
      ? profile.rules.find((item) => item.id === input.id)
      : profile.rules.find(
          (item) =>
            item.category === input.category &&
            sameFocus(item, input) &&
            item.chapterKey === input.chapterKey &&
            item.text === input.text?.trim()
        );
    if (input.id && !current) throw new Error('原规则已移除或属于其他作品，请刷新后再试。');
    if (this.project && current && input.id) {
      checkVersion(current, input.updatedAt);
      profile = rememberChoice(profile, current);
    }
    const mergeExisting = !input.id && Boolean(current);
    const time = now();
    const timestamp = current?.updatedAt === time ? new Date(Date.parse(time) + 1).toISOString() : time;
    const rule: AuthorStyleRule = {
      id: input.id || current?.id || uid('style'),
      ...(input.chapterKey ? { chapterKey: input.chapterKey } : {}),
      ...(input.focus === 'person' ? { focus: 'person', person: input.person } : {}),
      ...(input.focus === 'taste' ? { focus: 'taste' } : {}),
      category: input.category ?? current?.category ?? 'preference',
      text: input.text?.trim() || current?.text || '',
      status: mergeExisting ? current!.status : input.status ?? current?.status ?? 'candidate',
      evidence: mergeExisting
        ? uniqueEvidence(current!.evidence, input.evidence || [])
        : uniqueEvidence(input.evidence ?? current?.evidence ?? []),
      createdAt: current?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    if (!rule.text) throw new Error('风格规则不能为空');
    const rules = profile.rules.filter((item) => item.id !== rule.id);
    rules.push(rule);
    const next = consolidateExactDuplicates({ ...profile, rules, updatedAt: timestamp }).profile;
    return next;
  }

  remove(id: string, updatedAt?: string) {
    return this.transact(async (check) => {
      const profile = await this.get();
      const current = profile.rules.find((item) => item.id === id);
      if (!current) throw new Error('风格规则不存在或原有依据已撤回。');
      if (this.project) checkVersion(current, updatedAt);
      return this.save(
        {
          ...(this.project ? rememberChoice(profile, current) : profile),
          rules: profile.rules.filter((item) => item.id !== id),
          updatedAt: now(),
        },
        check
      );
    });
  }

  importFile(target: string) {
    return this.transact(async (check) => {
      await this.project?.verifyDirectory(true);
      const value = parseAuthorProfile(
        await readLimitedText(target, {
          limit: 16 * 1024 * 1024,
          invalid: '请检查偏好文件是否完整、内容是否为 UTF-8，或重新选择原文件。',
          tooLarge: '导入档案过大。请分批导出偏好，每份不超过 16 MB。',
        })
      );
      if (!this.project)
        return this.save(
          consolidateExactDuplicates({ ...value, schemaVersion: PROFILE_VERSION, updatedAt: now() }).profile,
          check
        );
      check();
      const current = await this.get();
      const key = (rule: AuthorStyleRule) =>
        JSON.stringify([rule.text.trim(), rule.focus ?? 'book', !!rule.chapterKey]);
      const seen = new Set(current.rules.map(key));
      const additions: AuthorStyleRule[] = [];
      const timestamp = now();
      for (const rule of value.rules) {
        const text = rule.text.trim();
        if (rule.status === 'rejected' || seen.has(key(rule))) continue;
        seen.add(key(rule));
        additions.push({
          id: uid('style'),
          text,
          category: rule.category,
          ...(rule.focus ? { focus: rule.focus } : {}),
          status: 'candidate',
          ...(rule.chapterKey ? { chapterKey: chooseChapter } : {}),
          evidence: ['作者导入，待确认在本书中的用法'],
          createdAt: timestamp,
          updatedAt: timestamp,
        });
      }
      if (!additions.length) return { ...current, warning: '没有新的偏好。已跳过重复内容和未采用的规则。' };
      return this.save({ ...current, rules: [...current.rules, ...additions], updatedAt: timestamp }, check);
    });
  }

  async importSnapshot(snapshot: string) {
    if (this.project) throw new Error('请通过作品中的导入功能选择需要参考的作者档案。');
    const value = consolidateExactDuplicates(parseAuthorProfile(snapshot)).profile;
    if (!(await exists(this.target))) {
      await writeJson(this.target, value);
      return value;
    }
    const current = await this.get();
    if (!current.rules.length) {
      await writeJson(this.target, value);
      return value;
    }
    if (current.id !== value.id) return current;
    const rules = new Map(current.rules.map((item) => [item.id, item]));
    for (const item of value.rules) {
      const existing = rules.get(item.id);
      if (!existing || item.updatedAt > existing.updatedAt) rules.set(item.id, item);
    }
    const merged = consolidateExactDuplicates({
      ...current,
      rules: [...rules.values()],
      schemaVersion: schemaFor([...rules.values()]),
      updatedAt: now(),
    }).profile;
    await writeJson(this.target, merged);
    return merged;
  }

  exportFile(target: string, selection?: AuthorProfileSelection) {
    return this.transact(async (check) => {
      if (path.extname(target).toLowerCase() !== '.json') throw new Error('请用 JSON 文件名保存偏好。');
      const verify = async () => {
        check();
        await this.project?.verifyDirectory(true);
        check();
      };
      await verify();
      const profile = await this.get();
      let share: AuthorProfile;
      if (this.project) {
        const selected = selection
          ? selection.selected
          : profile.rules.filter((item) => item.status === 'confirmed');
        if (!Array.isArray(selected) || !selected.length) throw new Error('请先选择要导出的规则。');
        const available = new Map(profile.rules.map((item) => [item.id, item]));
        const seen = new Set<string>();
        const rules = selected.map((item) => {
          const current = available.get(item?.id);
          if (!current || seen.has(item.id) || !item.updatedAt || current.updatedAt !== item.updatedAt)
            throw new Error('所选规则已变化，请重新查看后再导出。');
          seen.add(item.id);
          return {
            id: uid('style'),
            text: current.text,
            ...(current.chapterKey ? { chapterKey: chooseChapter } : {}),
            ...(current.focus ? { focus: current.focus } : {}),
            category: current.category,
            status: current.focus === 'person' && current.status === 'confirmed'
              ? 'candidate' as const : current.status,
            evidence: selection?.includeEvidence === true ? current.evidence : [],
            createdAt: current.createdAt,
            updatedAt: current.updatedAt,
          };
        });
        // A reusable set of rules has no need for a source book ID, proposal
        // provenance, rejected suggestion hashes or arbitrary legacy fields.
        share = { ...fresh(), schemaVersion: schemaFor(rules), rules };
      } else {
        const { warning, dismissedSuggestions, ...saved } = profile;
        share = { ...saved, rules: saved.rules.map(({ proposedBy, ...rule }) => rule) };
      }
      await saveNewCopy(target, this.project?.activeRoot, JSON.stringify(share, null, 2) + '\n', verify);
    });
  }
}
