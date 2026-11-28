import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ConsoleShell } from '../../components/console/TopBar';
import { ErrorNotice } from '../../components/console/FriendlyError';
import { friendlyFromCaught, type FriendlyError } from '../../lib/errorCodes';
import { RiskChips, StatusBadge, TypeTag, EmptyState } from '../../components/console/ConsoleBits';
import {
  TaskRow,
  RiskCounts,
  downloadReportArchive,
  fetchTaskList,
  loadTaskDetail,
  deriveFindings,
  fmtDateTime,
  fmtDuration,
  shortTaskNo,
  typeMeta,
} from '../../lib/taskInsights';

const ReportsPage: React.FC = () => {
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState<FriendlyError | null>(null);
  const [kw, setKw] = useState('');

  useEffect(() => {
    let alive = true;
    fetchTaskList()
      .then(list => {
        if (!alive) return;
        setTasks(list.filter(t => t.status === 'done'));
        setLoading(false);
      })
      .catch(e => {
        if (!alive) return;
        setErr(friendlyFromCaught(e, '报告列表加载失败'));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const rows = useMemo(() => {
    const k = kw.trim().toLowerCase();
    return tasks.filter(t => !k || String(t.title || '').toLowerCase().includes(k) || t.sessionId.includes(k));
  }, [tasks, kw]);

  const stats = useMemo(() => {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    let withHigh = 0;
    let samples = 0;
    let durSum = 0;
    let durCount = 0;
    tasks.forEach(t => {
      const risk = t.riskSummary;
      if (risk) {
        samples += 1;
        if (risk.high > 0) withHigh += 1;
      }
      if (t.durationMs) {
        durSum += t.durationMs;
        durCount += 1;
      }
    });
    return {
      total: tasks.length,
      month: tasks.filter(t => t.createdAt >= monthStart).length,
      withHigh,
      samples,
      archived: tasks.filter(t => t.reportArchived).length,
      avg: durCount ? durSum / durCount : null,
    };
  }, [tasks]);

  const buildHtml = async (task: TaskRow) => {
    const detail = await loadTaskDetail(task.sessionId, true);
    const msgs: any[] = Array.isArray(detail?.messages) ? detail.messages : [];
    let result: any = null;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i]?.type === 'resultUpdate' || msgs[i]?.type === 'result') {
        result = msgs[i]?.event;
        break;
      }
    }
    const risk: RiskCounts | null = detail?.riskSummary || null;
    const findings = deriveFindings(result, 100);
    const meta = typeMeta(detail?.taskType || task.taskType || '');
    const startedAt = Number(detail?.startedAt) || Number(detail?.createdAt) || 0;
    const created = startedAt ? new Date(startedAt).toLocaleString('zh-CN') : '—';
    const dur = typeof detail?.durationMs === 'number' ? detail.durationMs : null;

    const rowsHtml = findings
      .map(
        f =>
          `<tr><td class="sev ${f.severity}">${
            f.severity === 'h' ? '高危' : f.severity === 'm' ? '中危' : f.severity === 'l' ? '低危' : '信息'
          }</td><td>${escapeHtml(f.title)}</td><td class="mono">${escapeHtml(f.meta || '')}</td></tr>`,
      )
      .join('');

    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(
      task.title || meta.label,
    )} · 评估报告</title><style>
      body{font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:#15181A;margin:40px auto;max-width:900px;line-height:1.65;font-size:13px}
      h1{font-family:"Songti SC",serif;font-size:22px;margin:0 0 6px}
      .sub{color:#838A8E;font-size:12px;margin-bottom:20px}
      table{width:100%;border-collapse:collapse;margin:12px 0 22px}
      th,td{border:1px solid #E1E1D9;padding:7px 9px;text-align:left;vertical-align:top}
      th{background:#FBFBF7;font-weight:600;font-size:12px;color:#474D51}
      .mono{font-family:Consolas,monospace;font-size:11.5px}
      .sev{font-weight:600;white-space:nowrap}
      .sev.h{color:#B0352A}.sev.m{color:#8A5714}.sev.l{color:#3D5B45}.sev.i{color:#6B747B}
      .kpi{display:flex;gap:26px;margin:14px 0 18px}
      .kpi div{border-left:2px solid #0F3D38;padding-left:10px}
      .kpi b{display:block;font-size:20px;font-family:Consolas,monospace}
      .kpi span{color:#838A8E;font-size:11.5px}
      pre{background:#1E2122;color:#B9C0B8;padding:12px;border-radius:4px;font-size:11px;overflow:auto;max-height:420px}
      footer{margin-top:28px;color:#A8ADB0;font-size:11px;border-top:1px solid #E1E1D9;padding-top:10px}
    </style></head><body>
      <h1>${escapeHtml(task.title || meta.label)}</h1>
      <div class="sub"><svg viewBox="0 0 64 64" width="15" height="15" style="vertical-align:-3px;margin-right:6px"><path fill-rule="evenodd" fill="#0F3D38" d="M15 11H30A21 21 0 0 1 30 53H15Z M45 32L36.02 44.36L21.48 39.64L21.48 24.36L36.02 19.64Z"/></svg>5Do AI安全综合评估平台 · ${meta.label}（${escapeHtml(detail?.taskType || '')}） · 任务号 ${escapeHtml(
      shortTaskNo(task.sessionId),
    )}</div>
      <table>
        <tr><th style="width:110px">目标</th><td class="mono">${escapeHtml(String(detail?.target || detail?.content || '—'))}</td></tr>
        <tr><th>研判模型</th><td class="mono">${escapeHtml(String(detail?.params?.model_id || '—'))}</td></tr>
        <tr><th>评估时间</th><td class="mono">${created}${dur ? ` · 耗时 ${fmtDuration(dur)}` : ''}${
        detail?.completedAt ? ` · 结束于 ${new Date(detail.completedAt).toLocaleString('zh-CN')}` : ''
      }</td></tr>
        <tr><th>Session</th><td class="mono">${escapeHtml(task.sessionId)}</td></tr>
      </table>
      <div class="kpi">
        <div><b>${risk ? risk.high : '—'}</b><span>高危</span></div>
        <div><b>${risk ? risk.medium : '—'}</b><span>中危</span></div>
        <div><b>${risk ? risk.low : '—'}</b><span>低危</span></div>
        <div><b>${risk ? risk.info : '—'}</b><span>信息</span></div>
      </div>
      ${
        findings.length
          ? `<table><thead><tr><th style="width:64px">等级</th><th>风险项</th><th style="width:40%">位置 / 说明</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
          : '<p style="color:#838A8E">结果中没有可枚举的风险条目，完整结果见下方原始数据。</p>'
      }
      <h3 style="font-size:14px;margin:22px 0 6px">原始结果</h3>
      <pre>${escapeHtml(JSON.stringify(result ?? {}, null, 2)).slice(0, 60000)}</pre>
      <footer>由 5Do 控制台导出 · 数据来源为任务结果事件（未落盘快照）</footer>
    </body></html>`;
  };

  const exportHtml = async (task: TaskRow) => {
    setBusy(task.sessionId);
    setErr(null);
    try {
      const html = await buildHtml(task);
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${task.title || typeMeta(task.taskType).label}-${shortTaskNo(task.sessionId).replace('#', '')}.html`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e: any) {
      setErr(friendlyFromCaught(e, '报告导出失败'));
    } finally {
      setBusy('');
    }
  };

  const exportPdf = async (task: TaskRow) => {
    setBusy(task.sessionId);
    setErr(null);
    try {
      const html = await buildHtml(task);
      const w = window.open('', '_blank');
      if (!w) throw new Error('浏览器拦截了新窗口，请允许弹窗后重试');
      w.document.write(html);
      w.document.close();
      w.focus();
      setTimeout(() => w.print(), 500);
    } catch (e: any) {
      setErr(friendlyFromCaught(e, '报告导出失败'));
    } finally {
      setBusy('');
    }
  };

  return (
    <ConsoleShell>
      <main className="page">
        <div className="page-head">
          <div>
            <h1 className="page-title">报告中心</h1>
            <p className="page-desc">
              已完成任务均生成可用报告，支持在线查看与导出；共 <b>{stats.total}</b> 份。
            </p>
          </div>
          <div className="head-actions">
            <Link className="btn" to="/tasks">
              全部任务
            </Link>
            <Link className="btn btn-primary" to="/tasks/new">
              新建评估
            </Link>
          </div>
        </div>

        {err && <ErrorNotice error={err} style={{ marginBottom: 14 }} />}

        <div className="metrics" style={{ marginBottom: 14 }}>
          <div className="metric">
            <div className="metric-label">报告总数</div>
            <div className="metric-value">{stats.total}</div>
            <div className="metric-foot">来自已完成任务</div>
          </div>
          <div className="metric">
            <div className="metric-label">本月新增</div>
            <div className="metric-value">{stats.month}</div>
            <div className="metric-foot">按创建时间统计</div>
          </div>
          <div className="metric">
            <div className="metric-label">含高危报告</div>
            <div className="metric-value">{stats.samples ? stats.withHigh : '—'}</div>
            <div className="metric-foot">采样 {stats.samples} 份可解析结果</div>
          </div>
          <div className="metric">
            <div className="metric-label">平均评估耗时</div>
            <div className="metric-value">{stats.avg ? fmtDuration(stats.avg) : '—'}</div>
            <div className="metric-foot">按服务端记录的开始/结束时间计算</div>
          </div>
          <div className="metric">
            <div className="metric-label">已归档报告</div>
            <div className="metric-value">{stats.archived}</div>
            <div className="metric-foot">服务端快照可离线导出</div>
          </div>
        </div>

        <section className="card">
          <div className="filters">
            <input
              className="input"
              placeholder="搜索报告名 / 任务号"
              value={kw}
              onChange={e => setKw(e.target.value)}
            />
            <span className="spacer" />
            <span className="filter-count">
              共 <b>{rows.length}</b> 份
            </span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 96 }}>任务号</th>
                  <th>报告</th>
                  <th style={{ width: 128 }}>类型</th>
                  <th style={{ width: 96 }}>评估时间</th>
                  <th style={{ width: 78 }}>耗时</th>
                  <th style={{ width: 104 }}>风险</th>
                  <th style={{ width: 236 }} className="right">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(task => (
                  <tr key={task.sessionId}>
                    <td className="num">{shortTaskNo(task.sessionId).replace('#', '')}</td>
                    <td>
                      <Link className="t-name" to={`/report/${task.sessionId}`}>
                        {(task.title || typeMeta(task.taskType).label).slice(0, 40)}
                      </Link>
                      <div className="t-meta">
                        {task.reportArchived ? `归档于 ${fmtDateTime(task.reportGeneratedAt)}` : '尚未归档'}
                      </div>
                    </td>
                    <td>
                      <TypeTag type={task.taskType} />
                    </td>
                    <td className="num">{fmtDateTime(task.completedAt || task.createdAt)}</td>
                    <td className="num">{task.durationMs == null ? '—' : fmtDuration(task.durationMs)}</td>
                    <td>
                      <RiskChips risk={task.riskSummary} compact />
                    </td>
                    <td className="right">
                      <div className="row-actions">
                        <Link className="btn btn-sm btn-ghost" to={`/report/${task.sessionId}`}>
                          查看
                        </Link>
                        <button className="btn btn-sm btn-ghost" disabled={busy === task.sessionId} onClick={() => exportPdf(task)}>
                          PDF
                        </button>
                        <button className="btn btn-sm btn-ghost" disabled={busy === task.sessionId} onClick={() => exportHtml(task)}>
                          HTML
                        </button>
                        <button
                          className="btn btn-sm btn-ghost"
                          disabled={busy === task.sessionId}
                          onClick={async () => {
                            setBusy(task.sessionId);
                            setErr(null);
                            try {
                              await downloadReportArchive(task.sessionId, task.title || typeMeta(task.taskType).label);
                            } catch (e: any) {
                              setErr(friendlyFromCaught(e, '下载归档失败'));
                            } finally {
                              setBusy('');
                            }
                          }}
                          title="下载服务端归档快照（JSON）"
                        >
                          归档
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {!loading && rows.length === 0 && (
                  <tr>
                    <td colSpan={7}>
                      <EmptyState text="还没有已完成的评估，报告会在任务完成后出现在这里" />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="card-foot">
            <span>{loading ? '加载中…' : `共 ${rows.length} 份报告`}</span>
            <span>导出为本地文件，不写入服务器</span>
          </div>
        </section>

        <p className="hint" style={{ marginTop: 10 }}>
          说明：报告内容由任务结果事件实时渲染；「PDF」通过浏览器打印生成，「HTML」为本地数据快照，
          「归档」下载服务端在任务完成时落盘的归档快照（JSON），可用于离线回看与二次导出。
        </p>
      </main>
    </ConsoleShell>
  );
};

function escapeHtml(s: string) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export default ReportsPage;
