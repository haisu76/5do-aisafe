import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ConsoleShell } from '../../components/console/TopBar';
import { ErrorNotice } from '../../components/console/FriendlyError';
import { RiskChips, StatusBadge, TypeTag, EmptyState } from '../../components/console/ConsoleBits';
import { friendlyFromCaught, type FriendlyError } from '../../lib/errorCodes';
import {
  TaskRow,
  TASK_TYPE_ORDER,
  deleteTask,
  fetchTaskList,
  fmtDateTime,
  fmtDuration,
  fmtTokenUsage,
  rerunTask,
  shortTaskNo,
  typeMeta,
} from '../../lib/taskInsights';

const PAGE_SIZE = 10;

const TaskListPage: React.FC = () => {
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState('');
  const [removing, setRemoving] = useState('');
  const [err, setErr] = useState<FriendlyError | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetchTaskList()
      .then(list => {
        if (!alive) return;
        setTasks(list);
        setLoading(false);
      })
      .catch(e => {
        if (!alive) return;
        setErr(friendlyFromCaught(e, '任务列表加载失败'));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return tasks.filter(t => {
      if (type && t.taskType !== type) return false;
      if (status && t.status !== status) return false;
      if (!kw) return true;
      return (
        String(t.title || '').toLowerCase().includes(kw) ||
        String(t.sessionId).toLowerCase().includes(kw)
      );
    });
  }, [tasks, keyword, type, status]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const rows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const counts = useMemo(() => {
    const c = { all: tasks.length, doing: 0, done: 0, error: 0 };
    tasks.forEach(t => {
      if (t.status === 'doing' || t.status === 'todo') c.doing += 1;
      else if (t.status === 'done') c.done += 1;
      else if (t.status === 'error' || t.status === 'terminated') c.error += 1;
    });
    return c;
  }, [tasks]);

  const handleRerun = async (task: TaskRow) => {
    setBusy(task.sessionId);
    setErr(null);
    try {
      const newId = await rerunTask(task.sessionId);
      navigate(`/tasks/${newId}`);
    } catch (e: any) {
      setErr(friendlyFromCaught(e, '再次评估失败'));
    } finally {
      setBusy('');
    }
  };

  const handleDelete = async (task: TaskRow) => {
    const label = task.title || typeMeta(task.taskType).label;
    if (!window.confirm(`删除任务「${label}」？\n任务会从列表隐藏，结果、事件流与附件按留存期保留，期间仍可通过任务号回看。`)) return;
    setRemoving(task.sessionId);
    setErr(null);
    try {
      await deleteTask(task.sessionId);
      setTasks(prev => prev.filter(x => x.sessionId !== task.sessionId));
    } catch (e: any) {
      setErr(friendlyFromCaught(e, '删除任务失败'));
    } finally {
      setRemoving('');
    }
  };

  return (
    <ConsoleShell runningCount={counts.doing}>
      <main className="page">
        <div className="page-head">
          <div>
            <h1 className="page-title">评估任务</h1>
            <p className="page-desc">
              所有执行过的评估默认存档，可回看结果、重新发起并记录评估时间；当前共 <b>{counts.all}</b> 条记录。
            </p>
          </div>
          <div className="head-actions">
            <Link className="btn" to="/workspace">
              对话式工作台
            </Link>
            <Link className="btn btn-primary" to="/tasks/new">
              新建评估
            </Link>
          </div>
        </div>

        <div className="banner" style={{ marginBottom: 14 }}>
          <span>
            <b>存档说明</b>：任务与事件流默认全量留存，可回看、可再次评估；删除为软删除，留存期内仍可按任务号查看，到期后自动清理。
          </span>
        </div>

        {err && <ErrorNotice error={err} style={{ marginBottom: 14 }} />}

        <section className="card">
          <div className="filters">
            <input
              className="input"
              placeholder="搜索任务名 / 任务号"
              value={keyword}
              onChange={e => {
                setKeyword(e.target.value);
                setPage(1);
              }}
            />
            <select
              className="select"
              value={type}
              onChange={e => {
                setType(e.target.value);
                setPage(1);
              }}
            >
              <option value="">全部类型</option>
              {TASK_TYPE_ORDER.map(t => (
                <option key={t} value={t}>
                  {typeMeta(t).label}
                </option>
              ))}
            </select>
            <select
              className="select"
              value={status}
              onChange={e => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="">全部状态</option>
              <option value="doing">运行中</option>
              <option value="done">已完成</option>
              <option value="error">失败</option>
              <option value="terminated">已终止</option>
            </select>
            <span className="spacer" />
            <span className="filter-count">
              命中 <b>{filtered.length}</b> 条 · 运行中 {counts.doing} · 完成 {counts.done} · 失败 {counts.error}
            </span>
          </div>

          <div className="table-wrap">
            <table className="table table-tasks">
              <thead>
                <tr>
                  <th style={{ width: 96 }}>任务号</th>
                  <th style={{ width: 112 }}>类型</th>
                  <th style={{ width: '17%' }}>任务</th>
                  <th style={{ width: '19%' }}>目标</th>
                  <th style={{ width: 88 }}>状态</th>
                  <th style={{ width: 96 }}>创建时间</th>
                  <th style={{ width: 78 }}>耗时</th>
                  <th style={{ width: 84 }} title="仅红队/一键越狱采集；历史任务显示未记录">Token量</th>
                  <th style={{ width: 104 }}>风险</th>
                  <th style={{ width: 196 }} className="right">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(t => {
                  const target = t.target || '—';
                  return (
                    <tr key={t.sessionId}>
                      <td className="num">{shortTaskNo(t.sessionId).replace('#', '')}</td>
                      <td>
                        <TypeTag type={t.taskType} />
                      </td>
                      <td>
                        <Link className="t-name" to={`/tasks/${t.sessionId}`} title={t.title || typeMeta(t.taskType).label}>
                          {t.title || typeMeta(t.taskType).label}
                        </Link>
                        <div className="t-meta">{t.sourceLabel || t.source || 'web'}</div>
                      </td>
                      <td>
                        <span className="t-target" title={target}>
                          {target.length > 28 ? `${target.slice(0, 28)}…` : target}
                        </span>
                      </td>
                      <td>
                        <StatusBadge status={t.status} />
                      </td>
                      <td className="num">{fmtDateTime(t.createdAt)}</td>
                      <td className="num">{t.durationMs == null ? '—' : fmtDuration(t.durationMs)}</td>
                      <td
                        className="num"
                        title={
                          t.tokenUsage && t.tokenUsage.calls
                            ? `${t.tokenUsage.calls} 次调用 / ${t.tokenUsage.totalTokens} tokens`
                            : '该任务没有 token 统计记录'
                        }
                      >
                        {fmtTokenUsage(t.tokenUsage)}
                      </td>
                      <td>
                        <RiskChips risk={t.riskSummary} compact />
                      </td>
                      <td className="right">
                        <div className="row-actions">
                          <Link className="btn btn-sm btn-ghost" to={`/tasks/${t.sessionId}`}>
                            详情
                          </Link>
                          {t.status === 'done' && (
                            <Link className="btn btn-sm btn-ghost" to={`/report/${t.sessionId}`} target="_blank" rel="noopener noreferrer">
                              报告
                            </Link>
                          )}
                          <button
                            className="btn btn-sm btn-ghost"
                            disabled={busy === t.sessionId}
                            onClick={() => handleRerun(t)}
                            title="用本次任务的类型、目标与参数重新发起一次评估"
                          >
                            {busy === t.sessionId ? '提交中' : '再次评估'}
                          </button>
                          <button
                            className="btn btn-sm btn-ghost"
                            disabled={removing === t.sessionId}
                            onClick={() => handleDelete(t)}
                            title="软删除：从列表隐藏，留存期内仍可按任务号回看"
                          >
                            {removing === t.sessionId ? '删除中' : '删除'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!loading && rows.length === 0 && (
                  <tr>
                    <td colSpan={10}>
                      <EmptyState text={tasks.length ? '没有符合筛选条件的任务' : '还没有评估任务'} />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="card-foot">
            <span>
              {loading ? '加载中…' : `第 ${safePage} / ${totalPages} 页 · 每页 ${PAGE_SIZE} 条`}
            </span>
            <div className="pager">
              <button disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>
                ‹
              </button>
              {Array.from({ length: Math.min(5, totalPages) }).map((_, i) => {
                const start = Math.max(1, Math.min(safePage - 2, totalPages - 4));
                const n = start + i;
                if (n > totalPages) return null;
                return (
                  <button key={n} className={n === safePage ? 'is-on' : ''} onClick={() => setPage(n)}>
                    {n}
                  </button>
                );
              })}
              <button disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)}>
                ›
              </button>
            </div>
          </div>
        </section>

        <p className="hint" style={{ marginTop: 10 }}>
          说明：目标、开始/结束时间、耗时与风险计数由 <code>GET /api/v1/app/tasks</code> 直接返回；
          风险列为「—」表示该任务结果中不含可识别的等级字段（服务端不做推断）。
        </p>
      </main>
    </ConsoleShell>
  );
};

export default TaskListPage;
