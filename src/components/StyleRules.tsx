import { useFileNames, type PathLabel } from '../lib/file-names';
import { readablePreference } from '../shared/preference-scope';
import { Disclosure } from './Disclosure';
import { useMemo, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import type { AuthorStyleRule } from '../shared/types';

export const ruleCategories = {
  preference: '偏好',
  strength: '保留的优点',
  improvement: '改进方向',
  boundary: '内容边界',
  voice: '人物与叙事声音',
} satisfies Record<AuthorStyleRule['category'], string>;
const statuses = { candidate: '待确认', confirmed: '本书已采用', rejected: '未采用' };
type Filter = 'all' | AuthorStyleRule['status'];
const choices = ['all', 'candidate', 'confirmed', 'rejected'] as const;
const page = 18;
const normalized = (text: string) => text.normalize('NFKC').toLowerCase();

function basis(text: string, chapterLabel: PathLabel) {
  return text.replace(/^manuscript\/[^\n]*?\.(?:md|markdown|txt)(?= · )/iu, (path) => chapterLabel(path));
}
export function StyleEvidence({ entries, expanded = false }: { entries: string[]; expanded?: boolean }) {
  const { chapterLabel } = useFileNames();
  if (!entries.length) return null;
  return (
    <Disclosure className="style-evidence" defaultOpen={expanded} label={'查看依据 · ' + entries.length}>
      <ul>
        {entries.map((text, i) => (
          <li key={i}>{basis(text, chapterLabel)}</li>
        ))}
      </ul>
    </Disclosure>
  );
}
function scopeLabel(rule: AuthorStyleRule, chapterLabel: PathLabel, chapters?: ReadonlyMap<string, string>) {
  if (rule.focus === 'taste') return '长期审美 · 仅本书';
  const who = rule.focus === 'person' ? (rule.person ? '人物「' + rule.person + '」' : '适用人物待选') : '';
  if (!rule.chapterKey) return who || '整部作品';
  const path = chapters?.get(rule.chapterKey);
  return [who, path ? '仅' + chapterLabel(path) : '适用章节待选'].filter(Boolean).join(' · ');
}

interface Props {
  chapters?: ReadonlyMap<string, string>;
  rules: AuthorStyleRule[];
  busy: boolean;
  onEdit(rule: AuthorStyleRule): void;
  onDelete(rule: AuthorStyleRule): void;
  onDecide(rule: AuthorStyleRule, status: 'confirmed' | 'rejected'): void;
}

export function StyleRules({ chapters, rules, busy, onEdit, onDelete, onDecide }: Props) {
  const { chapterLabel } = useFileNames();
  const [filter, choose] = useState<Filter>('all');
  const [search, searchFor] = useState('');
  const [limit, setLimit] = useState(page);
  const query = normalized(search.trim());
  const filtered = useMemo(() => {
    const counts = { all: 0, candidate: 0, confirmed: 0, rejected: 0 };
    const found: AuthorStyleRule[] = [];
    const hits = new Set<string>();
    for (const row of rules) {
      if (
        query &&
        !normalized(row.text).includes(query) &&
        !normalized(scopeLabel(row, chapterLabel, chapters)).includes(query) &&
        !normalized(ruleCategories[row.category]).includes(query)
      ) {
        if (!row.evidence.some((text) => normalized(text).includes(query))) continue;
        hits.add(row.id);
      }
      counts.all++;
      counts[row.status]++;
      if (filter === 'all' || row.status === filter) found.push(row);
    }
    return { counts, found, hits };
  }, [rules, filter, query, chapters, chapterLabel]);
  const { counts, found, hits } = filtered;
  if (!rules.length) return <p className="style-empty">还没有记录。可以先写作，需要时再回来补充。</p>;
  return (
    <>
      {(rules.length > 6 || search || filter !== 'all') && (
        <div className="rule-filter">
          <input
            type="search"
            aria-label="查找规则或依据"
            placeholder="查找规则、人物或例句"
            value={search}
            onChange={(e) => {
              searchFor(e.target.value);
              setLimit(page);
            }}
          />
          <div>
            {choices.map((value) => (
              <button
                key={value}
                aria-pressed={value === filter}
                onClick={() => {
                  choose(value);
                  setLimit(page);
                }}
              >
                {value === 'all' ? '全部' : statuses[value]} {counts[value]}
              </button>
            ))}
          </div>
        </div>
      )}
      {!found.length && (
        <p className="style-explainer">
          没有符合条件的规则。
          <button
            className="text-action"
            onClick={() => {
              searchFor('');
              choose('all');
              setLimit(page);
            }}
          >
            查看全部
          </button>
        </p>
      )}
      <div className="style-rule-list">
        {found.slice(0, limit).map((rule) => {
          const inactive = (!!rule.chapterKey && !chapters?.has(rule.chapterKey)) ||
            (rule.focus === 'person' && !rule.person);
          const reword = !readablePreference(rule);
          return (
            <article key={rule.id} className={'style-rule status-' + rule.status}>
              <header>
                <span>{ruleCategories[rule.category]}</span>
                <span>{scopeLabel(rule, chapterLabel, chapters)}</span>
                <b>
                  {inactive && rule.status === 'confirmed'
                    ? '暂不生效'
                    : rule.proposedBy
                    ? '来自本书取舍 · 待确认'
                    : rule.chapterKey && rule.status === 'confirmed'
                    ? '已采用'
                    : statuses[rule.status]}
                </b>
              </header>
              <p>{rule.text}</p>
              {reword && <div className="preference-note">请先整理带有临时编号的建议。</div>}
              <StyleEvidence
                key={hits.has(rule.id) ? 'match' : 'rule'}
                entries={rule.evidence}
                expanded={hits.has(rule.id)}
              />
              <footer>
                {rule.status !== 'confirmed' && !inactive && !reword && (
                  <button disabled={busy} onClick={() => onDecide(rule, 'confirmed')}>
                    确认使用
                  </button>
                )}
                {rule.status !== 'rejected' && (
                  <button disabled={busy} onClick={() => onDecide(rule, 'rejected')}>
                    {rule.status === 'candidate' ? '不采用' : '停用'}
                  </button>
                )}
                <button disabled={busy} onClick={() => onEdit(rule)}>
                  <Pencil size={14} />
                  {inactive ? '选择范围' : reword ? '整理建议' : '编辑'}
                </button>
                <button disabled={busy} onClick={() => onDelete(rule)}>
                  <Trash2 size={14} />
                  删除
                </button>
              </footer>
            </article>
          );
        })}
      </div>
      {found.length > limit && (
        <button className="text-action" onClick={() => setLimit((n) => n + page)}>
          查看更多 · 还有 {found.length - limit} 条
        </button>
      )}
    </>
  );
}
