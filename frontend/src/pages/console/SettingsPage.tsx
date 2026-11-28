import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ConsoleShell } from '../../components/console/TopBar';
import { EmptyState } from '../../components/console/ConsoleBits';
import { fmtDateTime } from '../../lib/taskInsights';
import {
  MeInfo,
  UserRow,
  changeMyPassword,
  createUser,
  fetchMe,
  listUsers,
  updateUser,
} from '../../lib/authApi';

const ROLE_LABEL: Record<string, string> = { admin: '管理员', user: '普通用户' };

const SettingsPage: React.FC = () => {
  const [me, setMe] = useState<MeInfo | null>(null);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ username: '', email: '', password: '', role: 'user' });
  const [pwd, setPwd] = useState({ old: '', next: '', confirm: '' });

  const isAdmin = me?.role === 'admin';

  const reload = useCallback(() => {
    setLoading(true);
    return listUsers()
      .then(data => {
        setUsers(data?.items || []);
        setErr('');
      })
      .catch((e: any) => setErr(`读取用户列表失败：${e?.message || e}`))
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
        setErr(`读取登录身份失败：${e?.message || e}`);
        setLoading(false);
      });
  }, [reload]);

  const stats = useMemo(() => {
    const total = users.length;
    const active = users.filter(u => u.isActive).length;
    const admins = users.filter(u => u.role === 'admin' && u.isActive).length;
    return { total, active, admins };
  }, [users]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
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
      setErr(`创建失败：${e2?.message || e2}`);
    } finally {
      setBusy('');
    }
  };

  const handleToggle = async (u: UserRow) => {
    setErr('');
    setMsg('');
    setBusy(u.username);
    try {
      await updateUser(u.username, { isActive: !u.isActive });
      setMsg(`${u.username} 已${u.isActive ? '停用' : '启用'}`);
      await reload();
    } catch (e: any) {
      setErr(`操作失败：${e?.message || e}`);
    } finally {
      setBusy('');
    }
  };

  const handleRole = async (u: UserRow, role: string) => {
    if (role === u.role) return;
    setErr('');
    setMsg('');
    setBusy(u.username);
    try {
      await updateUser(u.username, { role });
      setMsg(`${u.username} 角色已调整为${ROLE_LABEL[role] || role}`);
      await reload();
    } catch (e: any) {
      setErr(`调整角色失败：${e?.message || e}`);
    } finally {
      setBusy('');
    }
  };

  const handleResetPassword = async (u: UserRow) => {
    const next = window.prompt(`为 ${u.username} 设置新口令（至少 8 位）`);
    if (next == null) return;
    if (next.length < 8) {
      setErr('口令至少 8 位');
      return;
    }
    setErr('');
    setMsg('');
    setBusy(u.username);
    try {
      await updateUser(u.username, { password: next });
      setMsg(`${u.username} 的口令已重置，该账号其他会话将失效`);
    } catch (e: any) {
      setErr(`重置口令失败：${e?.message || e}`);
    } finally {
      setBusy('');
    }
  };

  const handleChangeMyPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (pwd.next.length < 8) {
      setErr('新口令至少 8 位');
      return;
    }
    if (pwd.next !== pwd.confirm) {
      setErr('两次输入的新口令不一致');
      return;
    }
    setBusy('self');
    try {
      await changeMyPassword(pwd.old, pwd.next);
      setMsg('口令已更新，当前会话保持登录');
      setPwd({ old: '', next: '', confirm: '' });
    } catch (e2: any) {
      setErr(`修改口令失败：${e2?.message || e2}`);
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
              账号与访问控制。登录身份会写入任务归属，账号管理动作记入
              <b> db/audit.log </b>审计日志。
            </p>
          </div>
          {isAdmin && (
            <div className="head-actions">
              <button className="btn btn-primary" onClick={() => setCreating(v => !v)}>
                {creating ? '收起' : '新增账号'}
              </button>
            </div>
          )}
        </div>

        {err && <div className="notice"><div className="notice-title">{err}</div></div>}
        {msg && <div className="banner"><span className="ok-text">{msg}</span></div>}

        {!isAdmin && !loading ? (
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
          </>
        )}
      </main>
    </ConsoleShell>
  );
};

export default SettingsPage;
