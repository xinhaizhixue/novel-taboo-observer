import { useState } from 'react';
import { Select } from './Select';
import { checkPages, ideaPage, pageCount, type IdeaFileReader, type IdeaPage } from '../shared/idea-pages';
import { chapterLabel } from '../shared/work-scope';
import { errorMessage } from '../lib/format';
import { FindChapters } from './FindChapters';
import type { DiscussionMatches, DiscussionQuery } from '../shared/prior-phrases';

export interface DiscussionShelf {
  chapters: string[];
  read: IdeaFileReader;
  unsaved?: string;
  find?(query:DiscussionQuery):Promise<DiscussionMatches>;
}

export function IdeaPages({ shelf, pages, select, wait, question }: {
  question: string;
  shelf: DiscussionShelf;
  pages: IdeaPage[];
  select(pages: IdeaPage[]): void;
  wait(value: boolean): void;
}) {
  const [problem, warn] = useState('');
  const [loading, load] = useState(false);
  async function add(path: string, hash?: string) {
    if (!path || loading) return;
    if (shelf.unsaved === path || !shelf.chapters.includes(path)) {
      warn('这章还没保存或已移走，请重新选择。');
      return;
    }
    wait(true);
    load(true);
    warn('');
    try {
      const file = await shelf.read(path);
      if (file.path !== path || (hash !== undefined && file.hash !== hash))
        throw Error('章节已变化，请重新找章再选。');
      const next = pages.concat(ideaPage(file));
      checkPages(next);
      select(next);
    } catch (e) { warn(errorMessage(e)); }
    finally { wait(false); load(false); }
  }
  return <div className="idea-pages">
    <div className="idea-row">
      <Select value="" aria-label="给搭档读本部正文" disabled={loading || pages.length >= pageCount}
        onChange={e=>void add(e.target.value)} collection="章节" entries={[
          { value:'', label:loading ? '正在读取正文…' : '选正文给搭档读…', disabled:true },
          ...shelf.chapters.map(path=>({
            value:path, label:chapterLabel(path)+(path === shelf.unsaved ? ' · 请先保存' : ''),
            disabled:path === shelf.unsaved || pages.some(p=>p.path === path),
          })),
        ]}/>
      <small>{pages.length ? '仅这轮选读 · 共 ' + pages.reduce((n,p)=>n+p.text.length,0) + ' 字符' : '可选，最多三章'}</small>
    </div>
    {shelf.find && <FindChapters key={JSON.stringify([shelf.unsaved, !!question])}
      question={question} find={shelf.find} pages={pages} chapters={shelf.chapters} omit={shelf.unsaved}
      attach={add} wait={value=>{if(value)warn('');wait(value);}}/>}
    {pages.map(p=><div key={p.path} className="idea-page">
      <details>
        <summary>{chapterLabel(p.path)} · {p.text.length} 字符 · 预览</summary>
        <small>已保存版本 {p.hash.slice(0,12)} · 不含章题及批注</small>
        <p>{p.text}</p>
      </details>
      <button disabled={loading} aria-label={'移除选读 ' + chapterLabel(p.path)} onClick={()=>{
        warn('');
        select(pages.filter(entry=>entry!==p));
      }}>移除</button>
    </div>)}
    {problem && <div role="alert">{problem}</div>}
    {pages.length>0 && <small>下次不重发原稿。回复和摘记可能引用正文，可在讨论记录中停用这一轮。</small>}
  </div>;
}
