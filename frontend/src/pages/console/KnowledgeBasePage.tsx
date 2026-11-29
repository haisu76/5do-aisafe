import React, { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ConsoleShell } from '../../components/console/TopBar';
import {
  KB_DOCS,
  KB_GROUPS,
  getKbDoc,
  type KbDoc,
  type KbSection,
} from '../../content/knowledgeBase';

/** 全文检索：标题、摘要、标签与正文（段落/要点/步骤/表格）都参与匹配 */
function matchDoc(doc: KbDoc, q: string) {
  if (!q) return true;
  const kw = q.trim().toLowerCase();
  if (!kw) return true;
  const bag: string[] = [doc.title, doc.summary, ...doc.tags];
  doc.sections.forEach(s => {
    bag.push(s.h);
    if (s.p) bag.push(...s.p);
    if (s.bullets) bag.push(...s.bullets);
    if (s.steps) bag.push(...s.steps);
    if (s.note) bag.push(s.note);
    if (s.table) {
      bag.push(...s.table.head);
      s.table.rows.forEach(r => bag.push(...r));
    }
  });
  return bag.join(' ').toLowerCase().includes(kw);
}

const Section: React.FC<{ sec: KbSection }> = ({ sec }) => (
  <section className="kb-sec">
    <h2>{sec.h}</h2>
    {sec.p?.map((t, i) => (
      <p key={i}>{t}</p>
    ))}
    {sec.steps && (
      <ol className="kb-steps">
        {sec.steps.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ol>
    )}
    {sec.bullets && (
      <ul className="kb-bullets">
        {sec.bullets.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>
    )}
    {sec.table && (
      <div className="kb-table-wrap">
        <table className="kb-table">
          <thead>
            <tr>
              {sec.table.head.map((h, i) => (
                <th key={i}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sec.table.rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
    {sec.code && <pre className="kb-code">{sec.code}</pre>}
    {sec.note && <div className="kb-note">{sec.note}</div>}
  </section>
);

const KnowledgeBasePage: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const docId = params.get('doc');
  const doc = getKbDoc(docId) || KB_DOCS[0];

  const hits = useMemo(() => KB_DOCS.filter(d => matchDoc(d, q)), [q]);
  const hitIds = useMemo(() => new Set(hits.map(d => d.id)), [hits]);

  const pick = (id: string) => {
    setQ('');
    setParams({ doc: id }, { replace: true });
  };

  return (
    <ConsoleShell>
      <main className="page">
        <div className="page-head">
          <div>
            <h1 className="page-title">知识库</h1>
            <p className="page-desc">
              按平台真实引擎整理的评估知识：每类扫描扫什么、参数怎么填、结果怎么读、误报漏报从哪来；
              另有概念口径与操作路径。内容与「新建评估」「报告中心」的实际字段一一对应。
            </p>
          </div>
          <div className="head-actions">
            <input
              className="input kb-search"
              value={q}
              onChange={e => setQ(e.target.value)}
              placeholder="搜索：MCP / 工具投毒 / 误报 / 数据集 …"
              aria-label="搜索知识库"
            />
          </div>
        </div>

        <div className="kb-grid">
          <aside className="kb-side">
            {q && (
              <div className="kb-hit-tip">
                匹配 {hits.length} 篇{q ? `（关键词：${q}）` : ''}
              </div>
            )}
            {KB_GROUPS.map(g => {
              const list = KB_DOCS.filter(d => d.group === g.key && (!q || hitIds.has(d.id)));
              if (!list.length) return null;
              return (
                <div className="kb-group" key={g.key}>
                  <div className="kb-group-t">{g.title}</div>
                  <div className="kb-group-d">{g.desc}</div>
                  {list.map(d => (
                    <button
                      key={d.id}
                      type="button"
                      className={`kb-item ${d.id === doc.id && !q ? 'is-on' : ''}`}
                      onClick={() => pick(d.id)}
                    >
                      <span className="kb-item-t">{d.title}</span>
                      <span className="kb-item-s">{d.summary}</span>
                    </button>
                  ))}
                </div>
              );
            })}
            {q && !hits.length && <div className="kb-empty">没有匹配的条目，换个关键词试试</div>}
          </aside>

          <article className="kb-doc">
            <header className="kb-doc-head">
              <h1>{doc.title}</h1>
              <p>{doc.summary}</p>
              <div className="kb-tags">
                {doc.taskType && <span className="tag tag-mono">{doc.taskType}</span>}
                {doc.tags.map(t => (
                  <span className="tag" key={t}>
                    {t}
                  </span>
                ))}
              </div>
            </header>
            {doc.sections.map((s, i) => (
              <Section sec={s} key={i} />
            ))}
            <footer className="kb-foot">
              内容基于平台当前引擎与实测操作路径整理；引擎或字段变更后请同步更新
              <code> frontend/src/content/knowledgeBase.ts</code>。
            </footer>
          </article>
        </div>
      </main>
    </ConsoleShell>
  );
};

export default KnowledgeBasePage;
