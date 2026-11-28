import React, { useCallback, useEffect, useState } from 'react';
import { ConsoleShell } from '../../components/console/TopBar';
import { EmptyState } from '../../components/console/ConsoleBits';
import { ErrorNotice } from '../../components/console/FriendlyError';
import { friendlyFromCaught, type FriendlyError } from '../../lib/errorCodes';
import { fmtDateTime } from '../../lib/taskInsights';
import { MeInfo, OpLogRow, fetchMe, listOpLogs } from '../../lib/authApi';

const ROLE_LABEL: Record<string, string> = { admin: '管理员', user: '普通用户' };

const ACTION_LABEL: Record<string, string> = {
  login: '登录',
  logout: '登出',
  password_change: '修改口令',
  task_create: '创建任务',
  task_rerun: '再次评估',
  task_update: '编辑任务',
  task_delete: '删除任务',
  task_terminate: '终止任务',
  task_share: '分享任务',
  user_create: '新增用户',
  user_update: '用户变更',
  user_admin: '越权访问',
  model_create: '新增模型',
  model_update: '修改模型',
  model_delete: '删除模型',
  model_set_default: '设为默认模型',
  config_update: '保存配置',
  config_delete: '删除配置',
  data_update: '更新数据',
};

const RESULT_LABEL: Record<string, string> = { success: '成功', failed: '失败', forbidden: '拒绝' };

const LOG_PAGE_SIZE = 20;

const OpLogPage: React.FC = () => {
  const [me, setMe] = useState<MeInfo | null>(null);
  const [checking, setChecking] = useState(true);
  const [rows, setRows] = useState<OpLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [actors, setActors] = useState<string[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<FriendlyError | null>(null);
  const [filters, setFilters] = useState({
    actor: '',
    action: '',
    result: '',
    keyword: '',
    from: '',
    to: '',
  });

  const isAdmin = me?.role === 'admin';

  useEffect(() => {
    let alive = true;
    fetchMe()
      .then(info => {
        if (alive) setMe(info);
      })
      .catch((e: any) => {
        if (alive) setErr(friendlyFromCaught(e, '读取登录身份失败'));
      })
      .finally(() => {
        if (alive) setChecking(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const loadLogs = useCallback(
    (pageNum: number) => {
      setLoading(true);
      setErr(null);
      return listOpLogs({
        actor: filters.actor || undefined,
        action: filters.action || undefined,
        result: filters.result || undefined,
        keyword: filters.keyword.trim() || undefined,
        from: filters.from ? new Date(filters.from).getTime() : undefined,
        to: filters.to ? new Date(filters.to).getTime() : undefined,
        page: pageNum,
        pageSize: LOG_PAGE_SIZE,
      })
        .then(data => {
          setRows(data?.items || []);
          setTotal(data?.total || 0);
          setActors(data?.actors || []);
          setActions(data?.actions || []);
          setPage(pageNum);
        })
        .catch((e: any) => setErr(friendlyFromCaught(e, '读取操作日志失败')))
        .finally(() => setLoading(false));
    },
    [filters],
  );

  useEffect(() => {
    if (isAdmin) loadLogs(1);
  }, [isAdmin, loadLogs]);

  const totalPages = Math.max(1, Math.ceil(total / LOG_PAGE_SIZE));

  return (
    <ConsoleShell>
      <main className="page">
        <div className="page-head">
          <div>
            <h1 className="page-title">操作日志</h1>
            <p className="page-desc">
              登录/登出、任务、用户、模型与配置变更统一留痕；token、口令等敏感信息已脱敏。
            </p>
          </div>
        </div>

        {checking ? (
          <div className="card">
            <div className="empty loading">正在加载…</div>
          </div>
        ) : !isAdmin ? (
          <div className="card">
            <EmptyState text="仅管理员可查看操作日志。" />
          </div>
        ) : (
          <>
            {err && <ErrorNotice error={err} style={{ marginBottom: 14 }} />}
            <section className="card">
              <div className="filters">
                <select
                  className="select"
                  value={filters.actor}
                  onChange={e => setFilters({ ...filters, actor: e.target.value })}
                >
                  <option value="">全部操作人</option>
                  {actors.map(name => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  value={filters.action}
                  onChange={e => setFilters({ ...filters, action: e.target.value })}
                >
                  <option value="">全部动作</option>
                  {actions.map(action => (
                    <option key={action} value={action}>
                      {ACTION_LABEL[action] || action}
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  value={filters.result}
                  onChange={e => setFilters({ ...filters, result: e.target.value })}
                >
                  <option value="">全部结果</option>
                  <option value="success">成功</option>
                  <option value="failed">失败</option>
                  <option value="forbidden">拒绝</option>
                </select>
                <input
                  className="input"
                  type="datetime-local"
                  style={{ width: 190 }}
                  value={filters.from}
                  onChange={e => setFilters({ ...filters, from: e.target.value })}
                  title="开始时间"
                />
                <span className="filter-count">至</span>
                <input
                  className="input"
                  type="datetime-local"
                  style={{ width: 190 }}
                  value={filters.to}
                  onChange={e => setFilters({ ...filters, to: e.target.value })}
                  title="结束时间"
                />
                <input
                  className="input"
                  placeholder="搜索对象 / 说明"
                  value={filters.keyword}
                  onChange={e => setFilters({ ...filters, keyword: e.target.value })}
                  onKeyDown={e => {
                    if (e.key === 'Enter') loadLogs(1);
                  }}
                />
                <span className="spacer" />
                <span className="filter-count">
                  共 <b>{total}</b> 条
                </span>
                <button
                  className="btn"
                  onClick={() => setFilters({ actor: '', action: '', result: '', keyword: '', from: '', to: '' })}
                >
                  重置
                </button>
                <button className="btn btn-primary" onClick={() => loadLogs(1)} disabled={loading}>
                  {loading ? '查询中…' : '查询'}
                </button>
              </div>
              <div className="card-body flush">
                {loading && rows.length === 0 ? (
                  <div className="empty loading">正在加载操作日志…</div>
                ) : rows.length === 0 ? (
                  <EmptyState text="暂无符合条件的操作日志" />
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>时间</th>
                          <th>操作人</th>
                          <th>动作</th>
                          <th>对象</th>
                          <th>结果</th>
                          <th>来源</th>
                          <th>说明</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map(row => (
                          <tr key={row.id}>
                            <td className="num">{fmtDateTime(row.ts)}</td>
                            <td>
                              <span className="t-name">{row.actor}</span>
                              {row.role && <div className="t-meta">{ROLE_LABEL[row.role] || row.role}</div>}
                            </td>
                            <td>
                              <span className="tag tag-mono">{ACTION_LABEL[row.action] || row.action}</span>
                            </td>
                            <td>
                              <span className="mono" style={{ fontSize: 12 }} title={row.target}>
                                {row.target || '—'}
                              </span>
                            </td>
                            <td>
                              <span
                                className={`st ${
                                  row.result === 'success'
                                    ? 'st-done'
                                    : row.result === 'forbidden'
                                      ? 'st-stop'
                                      : 'st-fail'
                                }`}
                              >
                                {RESULT_LABEL[row.result] || row.result || '—'}
                              </span>
                            </td>
                            <td>
                              <span className="mono" style={{ fontSize: 12 }}>
                                {row.ip || '—'}
                              </span>
                              {row.ua && (
                                <div className="t-meta" title={row.ua}>
                                  {row.ua.length > 28 ? `${row.ua.slice(0, 28)}…` : row.ua}
                                </div>
                              )}
                            </td>
                            <td>
                              <span style={{ fontSize: 12.5 }} title={row.detail}>
                                {row.detail || '—'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <div className="card-foot">
                <span className="mono">AutoMigrate · op_logs</span>
                <div className="pager">
                  <button disabled={page <= 1 || loading} onClick={() => loadLogs(page - 1)}>
                    ‹
                  </button>
                  <span>
                    {page} / {totalPages}
                  </span>
                  <button disabled={page >= totalPages || loading} onClick={() => loadLogs(page + 1)}>
                    ›
                  </button>
                </div>
              </div>
            </section>
          </>
        )}
      </main>
    </ConsoleShell>
  );
};

export default OpLogPage;
