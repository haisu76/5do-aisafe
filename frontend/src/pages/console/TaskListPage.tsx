import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ConsoleShell } from '../../components/console/TopBar';
import { RiskChips, StatusBadge, TypeTag, EmptyState, SkeletonText } from '../../components/console/ConsoleBits';
import {
  TaskRow,
  TaskExtra,
  TASK_TYPE_ORDER,
  fetchTaskList,
  loadTaskDetail,
  loadExtras,
  fmtDateTime,
  fmtDuration,
  newSessionId,
  shortTaskNo,
  submitTask,
  typeMeta,
  typeShortLabel,
} from '../../lib/taskInsights';

const PAGE_SIZE = 10;

const TaskListPage: React.FC = () => {
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [extras, setExtras] = useState<Record<string, TaskExtra | null>>({});
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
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
        setErr(String(e?.message || e));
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

  // 只为当前页的行拉详情（用于目标/耗时/风险），后端列表接口没有这些字段
  useEffect(() => {
    const ids = rows.map(r => r.sessionId).filter(id => !(id in extras));
    if (!ids.length) return;
    let alive = true;
    loadExtras(ids).then(map => {
      if (alive) setExtras(prev => ({ ...prev, ...map }));
    });
    return () => {
      alive = false;
    };
  }, [tasks, safePage, keyword, type, status]);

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
    setErr('');
    try {
      const detail = await loadTaskDetail(task.sessionId, true);
      const params: Record<string, any> = {};
      Object.entries(detail?.params || {}).forEach(([k, v]) => {
        // 不带任何凭据字段，模型信息由后端按 model_id 重新注入
        if (['model', 'eval_model', 'token', 'api_key', 'apiKey'].includes(k)) return;
        params[k] = v;
      });
      const sessionId = newSessionId();
      const payload = {
        id: `${Date.now()}-${Math.random().toString(16).slice(2, 12)}`,
        sessionId,
        taskType: detail?.taskType || task.taskType,
        timestamp: Date.now(),
        content: detail?.content || '',
        params,
        attachments: (detail?.attachments || []).map((a: any) => a?.fileUrl).filter(Boolean),
        countryIsoCode: detail?.countryIsoCode || 'zh',
      };
      await submitTask(payload);
      navigate(`/tasks/${sessionId}`);
    } catch (e: any) {
      setErr(`再次评估失败：${e?.message || e}`);
    } finally {
      setBusy('');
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
            <b>存档说明</b>：任务与事件流已全量入库，删除操作目前是物理删除（后端保留策略在阶段 2 落地）。
          </span>
        </div>

        {err && (
          <div className="notice" style={{ marginBottom: 14 }}>
            <div className="notice-title">操作失败</div>
            <ul className="notice-list">
              <li>{err}</li>
            </ul>
          </div>
        )}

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
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 96 }}>任务号</th>
                  <th>任务</th>
                  <th style={{ width: 128 }}>类型</th>
                  <th style={{ width: 180 }}>目标</th>
                  <th style={{ width: 88 }}>状态</th>
                  <th style={{ width: 96 }}>创建时间</th>
                  <th style={{ width: 78 }}>耗时</th>
                  <th style={{ width: 104 }}>风险</th>
                  <th style={{ width: 150 }} className="right">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(t => {
                  const extra = extras[t.sessionId];
                  const target = extra ? extra.target : '';
                  return (
                    <tr key={t.sessionId}>
                      <td className="num">{shortTaskNo(t.sessionId).replace('#', '')}</td>
                      <td>
                        <Link className="t-name" to={`/tasks/${t.sessionId}`}>
                          {(t.title || typeMeta(t.taskType).label).slice(0, 40)}
                        </Link>
                        <div className="t-meta">{t.sourceLabel || t.source || 'web'}</div>
                      </td>
                      <td>
                        <TypeTag type={t.taskType} />
                      </td>
                      <td>
                        {extra === undefined ? (
                          <SkeletonText w={72} />
                        ) : (
                          <span className="t-target" title={target}>
                            {target.length > 22 ? `${target.slice(0, 22)}…` : target}
                          </span>
                        )}
                      </td>
                      <td>
                        <StatusBadge status={t.status} />
                      </td>
                      <td className="num">{fmtDateTime(t.createdAt)}</td>
                      <td className="num">{extra === undefined ? '…' : fmtDuration(extra?.duration ?? null)}</td>
                      <td>
                        <RiskChips risk={extra?.risk} compact />
                      </td>
                      <td className="right">
                        <div className="row-actions">
                          <Link className="btn btn-sm btn-ghost" to={`/tasks/${t.sessionId}`}>
                            详情
                          </Link>
                          {t.status === 'done' && (
                            <Link className="btn btn-sm btn-ghost" to={`/report/${t.sessionId}`}>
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
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!loading && rows.length === 0 && (
                  <tr>
                    <td colSpan={9}>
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
          说明：后端 <code>GET /api/v1/app/tasks</code> 目前只返回任务名、类型、状态与创建时间；
          「目标 / 耗时 / 风险」为前端按任务详情与结果事件推导，标记为「未产出」表示结果中不含可识别的等级字段。
        </p>
      </main>
    </ConsoleShell>
  );
};

export default TaskListPage;
