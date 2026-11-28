import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ConsoleShell } from '../../components/console/TopBar';
import { EmptyState } from '../../components/console/ConsoleBits';
import { ErrorNotice } from '../../components/console/FriendlyError';
import { friendlyFromCaught, validationError, type FriendlyError } from '../../lib/errorCodes';
import { fmtDateTime } from '../../lib/taskInsights';
import ModelManagementSettings from '../../components/management/ModelManagementDialog';
import AgentManagementDialog from '../../components/management/AgentManagementDialog';
import KnowledgeBaseSettings from '../../components/management/KnowledgeBaseDialog';
import LanguageSwitcher from '../../components/LanguageSwitcher';
import Changelog from '../../components/Changelog';
import {
  MeInfo,
  OpLogRow,
  UserRow,
  changeMyPassword,
  createUser,
  fetchMe,
  listOpLogs,
  listUsers,
  updateUser,
} from '../../lib/authApi';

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
  config_update: '保存配置',
  config_delete: '删除配置',
};

const RESULT_LABEL: Record<string, string> = { success: '成功', failed: '失败', forbidden: '拒绝' };

const LOG_PAGE_SIZE = 20;

const SETTING_TABS = [
  { k: 'account', t: '账号与权限' },
  { k: 'models', t: '模型配置' },
  { k: 'agents', t: '智能体配置' },
  { k: 'kb', t: '插件与知识库' },
  { k: 'language', t: '语言' },
  { k: 'changelog', t: '更新日志' },
] as const;

type SettingTab = (typeof SETTING_TABS)[number]['k'];

const SettingsPage: React.FC = () => {
  // 支持 /settings?tab=models 深链（工作台的「管理模型」入口跳到这里）
  const [searchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab') as SettingTab | null;
  const [tab, setTab] = useState<SettingTab>(
    requestedTab && SETTING_TABS.some(t => t.k === requestedTab) ? requestedTab : 'account',
  );
  const [me, setMe] = useState<MeInfo | null>(null);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState<FriendlyError | null>(null);
  const [msg, setMsg] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ username: '', email: '', password: '', role: 'user' });
  const [pwd, setPwd] = useState({ old: '', next: '', confirm: '' });
  const [logRows, setLogRows] = useState<OpLogRow[]>([]);
  const [logTotal, setLogTotal] = useState(0);
  const [logActors, setLogActors] = useState<string[]>([]);
  const [logActions, setLogActions] = useState<string[]>([]);
  const [logPage, setLogPage] = useState(1);
  const [logLoading, setLogLoading] = useState(false);
  const [logErr, setLogErr] = useState<FriendlyError | null>(null);
  const [logFilters, setLogFilters] = useState({
    actor: '',
    action: '',
    result: '',
    keyword: '',
    from: '',
    to: '',
  });

  const isAdmin = me?.role === 'admin';

  const reload = useCallback(() => {
    setLoading(true);
    return listUsers()
      .then(data => {
        setUsers(data?.items || []);
        setErr(null);
      })
      .catch((e: any) => setErr(friendlyFromCaught(e, '读取用户列表失败')))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    fetchMe()
      .then(meInfo => {
        setMe(meInfo);
        if (meInfo.role === 'admin') reload();
        else setLoading(false);
      })
      .catch((e: any) => {
        setErr(friendlyFromCaught(e, '读取登录身份失败'));
        setLoading(false);
      });
  }, [reload]);

  const loadLogs = useCallback(
    (pageNum: number) => {
      setLogLoading(true);
      setLogErr(null);
      return listOpLogs({
        actor: logFilters.actor || undefined,
        action: logFilters.action || undefined,
        result: logFilters.result || undefined,
        keyword: logFilters.keyword.trim() || undefined,
        from: logFilters.from ? new Date(logFilters.from).getTime() : undefined,
        to: logFilters.to ? new Date(logFilters.to).getTime() : undefined,
        page: pageNum,
        pageSize: LOG_PAGE_SIZE,
      })
        .then(data => {
          setLogRows(data?.items || []);
          setLogTotal(data?.total || 0);
          setLogActors(data?.actors || []);
          setLogActions(data?.actions || []);
          setLogPage(pageNum);
        })
        .catch((e: any) => setLogErr(friendlyFromCaught(e, '读取操作日志失败')))
        .finally(() => setLogLoading(false));
    },
    [logFilters],
  );

  useEffect(() => {
    if (isAdmin) loadLogs(1);
  }, [isAdmin, loadLogs]);

  const stats = useMemo(() => {
    const total = users.length;
    const active = users.filter(u => u.isActive).length;
    const admins = users.filter(u => u.role === 'admin' && u.isActive).length;
    return { total, active, admins };
  }, [users]);

  const logTotalPages = Math.max(1, Math.ceil(logTotal / LOG_PAGE_SIZE));

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg('');
    if (busy === 'create') return;
    setBusy('create');
    try {
      await createUser(form);
      setMsg(`账号 ${form.username} 已创建`);
      setForm({ username: '', email: '', password: '', role: 'user' });
      setCreating(false);
      await reload();
    } catch (e2: any) {
      setErr(friendlyFromCaught(e2, '创建账号失败'));
    } finally {
      setBusy('');
    }
  };

  const handleToggle = async (u: UserRow) => {
    setErr(null);
    setMsg('');
    setBusy(u.username);
    try {
      await updateUser(u.username, { isActive: !u.isActive });
      setMsg(`${u.username} 已${u.isActive ? '停用' : '启用'}`);
      await reload();
    } catch (e: any) {
      setErr(friendlyFromCaught(e, '账号状态调整失败'));
    } finally {
      setBusy('');
    }
  };

  const handleRole = async (u: UserRow, role: string) => {
    if (role === u.role) return;
    setErr(null);
    setMsg('');
    setBusy(u.username);
    try {
      await updateUser(u.username, { role });
      setMsg(`${u.username} 角色已调整为${ROLE_LABEL[role] || role}`);
      await reload();
    } catch (e: any) {
      setErr(friendlyFromCaught(e, '调整角色失败'));
    } finally {
      setBusy('');
    }
  };

  const handleResetPassword = async (u: UserRow) => {
    const next = window.prompt(`为 ${u.username} 设置新口令（至少 8 位）`);
    if (next == null) return;
    if (next.length < 8) {
      setErr(validationError('口令至少 8 位', ['重新设置一个不少于 8 位的新口令']));
      return;
    }
    setErr(null);
    setMsg('');
    setBusy(u.username);
    try {
      await updateUser(u.username, { password: next });
      setMsg(`${u.username} 的口令已重置，该账号其他会话将失效`);
    } catch (e: any) {
      setErr(friendlyFromCaught(e, '重置口令失败'));
    } finally {
      setBusy('');
    }
  };

  const handleChangeMyPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg('');
    if (pwd.next.length < 8) {
      setErr(validationError('新口令至少 8 位', ['口令建议使用字母、数字与符号组合']));
      return;
    }
    if (pwd.next !== pwd.confirm) {
      setErr(validationError('两次输入的新口令不一致', ['重新输入并确认新口令']));
      return;
    }
    setBusy('self');
    try {
      await changeMyPassword(pwd.old, pwd.next);
      setMsg('口令已更新，当前会话保持登录');
      setPwd({ old: '', next: '', confirm: '' });
    } catch (e2: any) {
      setErr(friendlyFromCaught(e2, '修改口令失败'));
    } finally {
      setBusy('');
    }
  };

  const selfName = me?.user || '';

  return (
    <ConsoleShell>
      <main className="page">
        <div className="page-head">
          <div>
            <h1 className="page-title">设置</h1>
            <p className="page-desc">
              账号与访问控制。登录身份会写入任务归属；关键操作统一记入
              <b> 平台操作日志</b>，可按时间与操作人检索。
            </p>
          </div>
          {isAdmin && tab === 'account' && (
            <div className="head-actions">
              <button className="btn btn-primary" onClick={() => setCreating(v => !v)}>
                {creating ? '收起' : '新增账号'}
              </button>
            </div>
          )}
        </div>

        <div className="tabs" style={{ marginBottom: 14 }}>
          {SETTING_TABS.map(t => (
            <button key={t.k} className={`tab ${tab === t.k ? 'is-on' : ''}`} onClick={() => setTab(t.k)}>
              {t.t}
            </button>
          ))}
        </div>

        {err && <ErrorNotice error={err} style={{ marginBottom: 14 }} />}
        {msg && <div className="banner"><span className="ok-text">{msg}</span></div>}

        {tab === 'models' && (
          <section className="card">
            <div className="card-body" style={{ padding: 0, height: 620, overflow: 'hidden' }}>
              <ModelManagementSettings />
            </div>
          </section>
        )}
        {tab === 'agents' && (
          <section className="card">
            <div className="card-body" style={{ padding: 0, height: 620, overflow: 'hidden' }}>
              <AgentManagementDialog />
            </div>
          </section>
        )}
        {tab === 'kb' && (
          <section className="card">
            <div className="card-body" style={{ padding: 0, height: 620, overflow: 'hidden' }}>
              <KnowledgeBaseSettings />
            </div>
          </section>
        )}
        {tab === 'language' && (
          <section className="card">
            <div className="card-head">
              <span className="card-title">界面语言</span>
              <span className="card-sub">切换后立即生效</span>
            </div>
            <div className="card-body" style={{ display: 'flex', justifyContent: 'center', padding: '48px 0' }}>
              <div style={{ transform: 'scale(1.5)' }}>
                <LanguageSwitcher />
              </div>
            </div>
          </section>
        )}
        {tab === 'changelog' && (
          <section className="card">
            <div className="card-body" style={{ padding: 0, height: 620, overflow: 'hidden' }}>
              <Changelog />
            </div>
          </section>
        )}

        {tab === 'account' && (!isAdmin && !loading ? (
          <div className="card">
            <EmptyState text="当前账号不是管理员，无法管理用户。如需权限请联系管理员。" />
          </div>
        ) : (
          <>
            {isAdmin && creating && (
              <form className="card mt" onSubmit={handleCreate}>
                <div className="card-head">
                  <span className="card-title">新增账号</span>
                  <span className="card-sub">账号创建后即可登录，口令至少 8 位</span>
                </div>
                <div className="card-body">
                  <div className="form-row">
                    <div className="field">
                      <label className="label">
                        账号<span className="req">*</span>
                      </label>
                      <input
                        className="input mono"
                        value={form.username}
                        onChange={e => setForm({ ...form, username: e.target.value })}
                        placeholder="3-32 位字母、数字或 _ . -"
                        required
                      />
                    </div>
                    <div className="field">
                      <label className="label">邮箱（可选）</label>
                      <input
                        className="input"
                        value={form.email}
                        onChange={e => setForm({ ...form, email: e.target.value })}
                        placeholder="留空则使用 账号@5do.local"
                      />
                    </div>
                    <div className="field">
                      <label className="label">
                        初始口令<span className="req">*</span>
                      </label>
                      <input
                        className="input"
                        type="password"
                        value={form.password}
                        onChange={e => setForm({ ...form, password: e.target.value })}
                        placeholder="至少 8 位"
                        required
                      />
                    </div>
                    <div className="field">
                      <label className="label">角色</label>
                      <select
                        className="select"
                        value={form.role}
                        onChange={e => setForm({ ...form, role: e.target.value })}
                      >
                        <option value="user">普通用户</option>
                        <option value="admin">管理员</option>
                      </select>
                    </div>
                  </div>
                </div>
                <div className="card-foot">
                  <span>管理员可管理账号；普通用户仅能使用评估任务与报告</span>
                  <button className="btn btn-primary" type="submit" disabled={busy === 'create'}>
                    {busy === 'create' ? '创建中…' : '创建账号'}
                  </button>
                </div>
              </form>
            )}

            <div className="metrics mt">
              <div className="metric">
                <div className="metric-label">账号总数</div>
                <div className="metric-value">{stats.total}</div>
                <div className="metric-foot">含停用账号</div>
              </div>
              <div className="metric">
                <div className="metric-label">启用账号</div>
                <div className="metric-value">{stats.active}</div>
                <div className="metric-foot">可正常登录</div>
              </div>
              <div className="metric">
                <div className="metric-label">启用管理员</div>
                <div className="metric-value">{stats.admins}</div>
                <div className="metric-foot">至少保留 1 个</div>
              </div>
              <div className="metric">
                <div className="metric-label">当前身份</div>
                <div className="metric-value" style={{ fontSize: 18 }}>
                  {selfName || '—'}
                </div>
                <div className="metric-foot">{ROLE_LABEL[me?.role || ''] || me?.role || ''}</div>
              </div>
            </div>

            <div className="card mt">
              <div className="card-head">
                <span className="card-title">用户列表</span>
                <span className="card-sub">
                  {loading ? '加载中…' : `共 ${users.length} 个账号`}
                </span>
              </div>
              <div className="card-body flush">
                {loading ? (
                  <div className="empty loading">正在加载用户…</div>
                ) : users.length === 0 ? (
                  <EmptyState text="暂无账号" />
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>账号</th>
                          <th>角色</th>
                          <th>状态</th>
                          <th>最近登录</th>
                          <th>创建时间</th>
                          <th className="right">操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {users.map(u => {
                          const self = u.username === selfName;
                          return (
                            <tr key={u.username}>
                              <td>
                                <span className="t-name">
                                  {u.username}
                                  {self && (
                                    <span className="tag tag-pine" style={{ marginLeft: 6 }}>
                                      当前账号
                                    </span>
                                  )}
                                </span>
                                <div className="t-meta">{u.email}</div>
                              </td>
                              <td>
                                <select
                                  className="select"
                                  style={{ height: 28, width: 108, fontSize: 12.5 }}
                                  value={u.role}
                                  disabled={busy === u.username || self}
                                  onChange={e => handleRole(u, e.target.value)}
                                >
                                  <option value="admin">管理员</option>
                                  <option value="user">普通用户</option>
                                </select>
                              </td>
                              <td>
                                <span className={`st ${u.isActive ? 'st-done' : 'st-fail'}`}>
                                  {u.isActive ? '启用' : '已停用'}
                                </span>
                              </td>
                              <td className="num">
                                {u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : '从未登录'}
                              </td>
                              <td className="num">{fmtDateTime(u.createdAt)}</td>
                              <td>
                                <div className="row-actions">
                                  <button
                                    className="link-btn"
                                    onClick={() => handleResetPassword(u)}
                                    disabled={busy === u.username}
                                  >
                                    重置口令
                                  </button>
                                  <button
                                    className={`switch ${u.isActive ? 'is-on' : ''}`}
                                    style={{ marginLeft: 10 }}
                                    disabled={busy === u.username || self}
                                    title={self ? '不能停用当前登录账号' : u.isActive ? '停用' : '启用'}
                                    onClick={() => handleToggle(u)}
                                    aria-label={u.isActive ? '停用账号' : '启用账号'}
                                  />
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <div className="card-foot">
                <span>停用后该账号的既有会话立即失效，重新启用即可恢复登录</span>
                <span className="mono">AutoMigrate · users</span>
              </div>
            </div>

            <div className="card mt">
              <div className="card-head">
                <span className="card-title">修改我的口令</span>
                <span className="card-sub">改密后该账号在其他设备上的会话会失效</span>
              </div>
              <form className="card-body" onSubmit={handleChangeMyPassword}>
                <div className="form-row-3">
                  <div className="field">
                    <label className="label">当前口令</label>
                    <input
                      className="input"
                      type="password"
                      value={pwd.old}
                      onChange={e => setPwd({ ...pwd, old: e.target.value })}
                      autoComplete="current-password"
                      required
                    />
                  </div>
                  <div className="field">
                    <label className="label">新口令</label>
                    <input
                      className="input"
                      type="password"
                      value={pwd.next}
                      onChange={e => setPwd({ ...pwd, next: e.target.value })}
                      autoComplete="new-password"
                      placeholder="至少 8 位"
                      required
                    />
                  </div>
                  <div className="field">
                    <label className="label">确认新口令</label>
                    <input
                      className="input"
                      type="password"
                      value={pwd.confirm}
                      onChange={e => setPwd({ ...pwd, confirm: e.target.value })}
                      autoComplete="new-password"
                      required
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
                  <button className="btn btn-primary" type="submit" disabled={busy === 'self'}>
                    {busy === 'self' ? '提交中…' : '更新口令'}
                  </button>
                </div>
              </form>
            </div>

            <div className="card mt">
              <div className="card-head">
                <span className="card-title">平台操作日志</span>
                <span className="card-sub">
                  登录/登出、任务、用户、模型与配置变更统一留痕；token、口令等敏感信息已脱敏
                </span>
              </div>
              <div className="filters">
                <select
                  className="select"
                  value={logFilters.actor}
                  onChange={e => setLogFilters({ ...logFilters, actor: e.target.value })}
                >
                  <option value="">全部操作人</option>
                  {logActors.map(name => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  value={logFilters.action}
                  onChange={e => setLogFilters({ ...logFilters, action: e.target.value })}
                >
                  <option value="">全部动作</option>
                  {logActions.map(action => (
                    <option key={action} value={action}>
                      {ACTION_LABEL[action] || action}
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  value={logFilters.result}
                  onChange={e => setLogFilters({ ...logFilters, result: e.target.value })}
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
                  value={logFilters.from}
                  onChange={e => setLogFilters({ ...logFilters, from: e.target.value })}
                  title="开始时间"
                />
                <span className="filter-count">至</span>
                <input
                  className="input"
                  type="datetime-local"
                  style={{ width: 190 }}
                  value={logFilters.to}
                  onChange={e => setLogFilters({ ...logFilters, to: e.target.value })}
                  title="结束时间"
                />
                <input
                  className="input"
                  placeholder="搜索对象 / 说明"
                  value={logFilters.keyword}
                  onChange={e => setLogFilters({ ...logFilters, keyword: e.target.value })}
                  onKeyDown={e => {
                    if (e.key === 'Enter') loadLogs(1);
                  }}
                />
                <span className="spacer" />
                <span className="filter-count">
                  共 <b>{logTotal}</b> 条
                </span>
                <button
                  className="btn"
                  onClick={() =>
                    setLogFilters({ actor: '', action: '', result: '', keyword: '', from: '', to: '' })
                  }
                >
                  重置
                </button>
                <button className="btn btn-primary" onClick={() => loadLogs(1)} disabled={logLoading}>
                  {logLoading ? '查询中…' : '查询'}
                </button>
              </div>
              <div className="card-body flush">
                {logErr ? (
                  <div style={{ padding: 12 }}>
                    <ErrorNotice error={logErr} />
                  </div>
                ) : logLoading && logRows.length === 0 ? (
                  <div className="empty loading">正在加载操作日志…</div>
                ) : logRows.length === 0 ? (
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
                        {logRows.map(row => (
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
                  <button disabled={logPage <= 1 || logLoading} onClick={() => loadLogs(logPage - 1)}>
                    ‹
                  </button>
                  <span>
                    {logPage} / {logTotalPages}
                  </span>
                  <button
                    disabled={logPage >= logTotalPages || logLoading}
                    onClick={() => loadLogs(logPage + 1)}
                  >
                    ›
                  </button>
                </div>
              </div>
            </div>
          </>
        ))}
      </main>
    </ConsoleShell>
  );
};

export default SettingsPage;
