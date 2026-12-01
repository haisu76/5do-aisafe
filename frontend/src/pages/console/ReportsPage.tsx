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
  fmtTokenUsage,
  shortTaskNo,
  typeMeta,
} from '../../lib/taskInsights';
import { buildReportHtml } from '../../lib/reportHtml';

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
    return buildReportHtml({
      sessionId: task.sessionId,
      taskType: detail?.taskType || task.taskType || '',
      title: task.title,
      target: detail?.target || detail?.content || '',
      modelId: detail?.params?.model_id || '',
      startedAt: detail?.startedAt || detail?.createdAt,
      completedAt: detail?.completedAt,
      durationMs: typeof detail?.durationMs === 'number' ? detail.durationMs : null,
      risk: detail?.riskSummary || null,
      findings: deriveFindings(result, 100).map(f => ({
        severity: f.severity,
        title: f.title,
        meta: f.meta,
      })),
      raw: result ?? {},
    });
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
            <table className="table table-reports">
              <thead>
                <tr>
                  <th style={{ width: 96 }}>任务号</th>
                  <th>报告</th>
                  <th style={{ width: 128 }}>类型</th>
                  <th style={{ width: 96 }}>评估时间</th>
                  <th style={{ width: 78 }}>耗时</th>
                  <th style={{ width: 84 }}>Token量</th>
                  <th style={{ width: 104 }}>风险</th>
                  <th style={{ width: 236 }} className="right">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(task => (
                  <tr key={task.sessionId}>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>{shortTaskNo(task.sessionId).replace('#', '')}</td>
                    <td>
                      <Link className="t-name" to={`/report/${task.sessionId}`} target="_blank" rel="noopener noreferrer">
                        {(task.title || typeMeta(task.taskType).label).slice(0, 40)}
                      </Link>
                      <div className="t-meta">
                        {task.reportArchived ? `归档于 ${fmtDateTime(task.reportGeneratedAt)}` : '尚未归档'}
                      </div>
                    </td>
                    <td>
                      <TypeTag type={task.taskType} />
                    </td>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(task.completedAt || task.createdAt)}</td>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>{task.durationMs == null ? '—' : fmtDuration(task.durationMs)}</td>
                    <td
                      className="num"
                      title={
                        task.tokenUsage && task.tokenUsage.calls
                          ? `${task.tokenUsage.calls} 次调用 / ${task.tokenUsage.totalTokens} tokens`
                          : '该任务没有 token 统计记录'
                      }
                    >
                      {fmtTokenUsage(task.tokenUsage)}
                    </td>
                    <td>
                      <RiskChips risk={task.riskSummary} compact />
                    </td>
                    <td className="right">
                      <div className="row-actions">
                        <Link className="btn btn-sm btn-ghost" to={`/report/${task.sessionId}`} target="_blank" rel="noopener noreferrer">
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
