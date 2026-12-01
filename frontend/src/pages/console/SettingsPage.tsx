import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { ConsoleShell } from '../../components/console/TopBar';
import { EmptyState } from '../../components/console/ConsoleBits';
import { ErrorNotice } from '../../components/console/FriendlyError';
import { friendlyFromCaught, validationError, type FriendlyError } from '../../lib/errorCodes';
import { runDataSync } from '../../lib/updateData';
import { fmtDateTime } from '../../lib/taskInsights';
import ModelManagementSettings from '../../components/management/ModelManagementDialog';
import AgentManagementDialog from '../../components/management/AgentManagementDialog';
import KnowledgeBaseSettings, { type KnowledgeBaseSettingsRef } from '../../components/management/KnowledgeBaseDialog';
import Changelog from '../../components/Changelog';
import {
  MeInfo,
  UserRow,
  changeMyPassword,
  createUser,
  fetchMe,
  listUsers,
  updateUser,
  fetchIpWhitelist,
  saveIpWhitelist,
} from '../../lib/authApi';

const ROLE_LABEL: Record<string, string> = { admin: '管理员', user: '普通用户' };

const SETTING_TABS = [
  { k: 'account', t: '账号管理' },
  { k: 'security', t: '安全设置' },
  { k: 'models', t: '模型配置' },
  { k: 'agents', t: '智能体配置' },
  { k: 'kb', t: '插件配置' },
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
  const [wl, setWl] = useState({ text: '', currentIp: '', loaded: false });
  // 「更新数据」状态：与执行工作台「插件管理」共用同一接口
  const [updating, setUpdating] = useState(false);
  const [updateProgress, setUpdateProgress] = useState('');
  const [updateErr, setUpdateErr] = useState<FriendlyError | null>(null);
  const [updateOk, setUpdateOk] = useState('');
  const kbRef = useRef<KnowledgeBaseSettingsRef>(null);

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

  // 触发数据目录同步（与「执行工作台 → 设置 → 插件管理 → 更新数据」同一后端接口与逻辑）
  const handleUpdateData = async () => {
    if (updating) return;
    setUpdating(true);
    setUpdateErr(null);
    setUpdateOk('');
    setUpdateProgress('');
    try {
      const res = await runDataSync(msg => setUpdateProgress(msg));
      setUpdateOk(
        res.filesUpdated > 0
          ? `数据已更新，共写入 ${res.filesUpdated} 个文件`
          : '数据已是最新，无需更新',
      );
      kbRef.current?.refreshAll();
      setUpdateProgress('');
    } catch (e: any) {
      setUpdateErr(friendlyFromCaught(e, '更新数据失败'));
      setUpdateProgress('');
    } finally {
      setUpdating(false);
    }
  };

  // 切换页签时清掉上一次的更新结果，避免跨页签残留
  useEffect(() => {
    setUpdateErr(null);
    setUpdateOk('');
    setUpdateProgress('');
  }, [tab]);

  const stats = useMemo(() => {
    const total = users.length;
    const active = users.filter(u => u.isActive).length;
    const admins = users.filter(u => u.role === 'admin' && u.isActive).length;
    return { total, active, admins };
  }, [users]);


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

  // 安全设置：进入页签时读取已保存的白名单与当前来源 IP
  useEffect(() => {
    if (tab !== 'security') return;
    let alive = true;
    fetchIpWhitelist()
      .then(info => {
        if (!alive) return;
        setWl({ text: info.items.join('\n'), currentIp: info.currentIp, loaded: true });
      })
      .catch((e: any) => {
        if (alive) setErr(friendlyFromCaught(e, '读取登录白名单失败'));
      });
    return () => {
      alive = false;
    };
  }, [tab]);

  const handleSaveWhitelist = async () => {
    setErr(null);
    setMsg('');
    if (busy === 'wl') return;
    setBusy('wl');
    try {
      const items = wl.text
        .split(/[\n,;]+/)
        .map(v => v.trim())
        .filter(Boolean);
      const info = await saveIpWhitelist(items);
      setWl({ text: info.items.join('\n'), currentIp: info.currentIp, loaded: true });
      setMsg(items.length ? `白名单已保存，共 ${info.items.length} 条` : '白名单已清空，现允许全部来源登录');
    } catch (e: any) {
      const raw = String(e?.message || '');
      // 服务端的校验结论（当前 IP 会被锁死 / 条目格式不对）直接作为主提示，避免埋在技术详情里
      if (raw.indexOf('将无法登录') >= 0 || raw.indexOf('格式不正确') >= 0) {
        setErr(validationError(raw, ['把当前来源 IP 或其所在网段加入名单后再保存', '条目写法：单 IP（10.100.220.3）或 CIDR（10.100.220.0/24）']));
      } else {
        setErr(friendlyFromCaught(e, '保存登录白名单失败'));
      }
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

        {tab === 'security' && (
          <section className="card">
            <div className="card-head">
              <span className="card-title">登录 IP 白名单</span>
              <span className="card-sub">留空表示不限制来源，任何 IP 均可登录</span>
            </div>
            <div className="card-body">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
                <span className="mono" style={{ fontSize: 13 }}>
                  当前来源 IP：{wl.currentIp || '读取中…'}
                </span>
                <span className="tag tag-pine">回环地址 127.0.0.1 / ::1 始终放行</span>
              </div>
              <textarea
                className="input mono"
                style={{ width: '100%', height: 150, padding: '10px 12px', lineHeight: 1.7, resize: 'vertical' }}
                value={wl.text}
                onChange={e => setWl(v => ({ ...v, text: e.target.value }))}
                placeholder={'每行一条，支持单 IP 或 CIDR 网段\n10.10.40.166\n10.10.40.0/24\n2001:db8::/32'}
              />
              <p className="page-desc" style={{ marginTop: 8 }}>
                保存时会校验当前来源 IP：若新名单不包含当前 IP，服务端会拒绝保存，避免一次操作把自己锁在系统外。
                被拒绝的登录会提示来源 IP，并记入「操作日志」。
              </p>
              <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
                <button className="btn btn-primary" disabled={busy === 'wl'} onClick={handleSaveWhitelist}>
                  {busy === 'wl' ? '保存中…' : '保存白名单'}
                </button>
                <button className="btn" disabled={busy === 'wl'} onClick={() => setWl(v => ({ ...v, text: '' }))}>
                  清空输入
                </button>
              </div>
              <div className="banner" style={{ marginTop: 14 }}>
                <b>被锁在系统外时的恢复方式</b>
                <div style={{ marginTop: 6, lineHeight: 1.9 }}>
                  1. 回环地址始终允许登录：在服务器上执行
                  <code style={{ margin: '0 4px' }}>ssh -L 8088:127.0.0.1:8088 haisu@10.10.40.166</code>
                  ，浏览器访问 <code>http://127.0.0.1:8088</code>，在 设置 → 安全设置 中清空白名单。
                  <br />
                  2. 兜底方式：在服务器上清空该配置并重启服务——
                  <code style={{ margin: '0 4px' }}>
                    sqlite3 db/tasks.db &quot;delete from app_settings where key='security.ip_whitelist'&quot;
                  </code>
                </div>
              </div>
            </div>
          </section>
        )}

        {tab === 'models' && (
          <section className="card">
            <div className="card-body" style={{ padding: 0, height: 620, overflow: 'hidden' }}>
              <ModelManagementSettings />
            </div>
          </section>
        )}
        {tab === 'agents' && (
          <section className="card">
            {searchParams.get('from') === 'tasks-new' && (
              <div className="hint" style={{ padding: '10px 14px 0' }}>
                在这里新增或修改被测智能体，保存后返回「新建评估」第 2 步会自动选中刚保存的配置。
              </div>
            )}
            <div className="card-body" style={{ padding: 0, height: 620, overflow: 'hidden' }}>
              <AgentManagementDialog />
            </div>
          </section>
        )}
        {tab === 'kb' && (
          <section className="card">
            <div className="card-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <span className="card-title">插件配置</span>
                <span
                  className="card-sub"
                  style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {updating
                    ? updateProgress || '正在更新数据…'
                    : '与执行工作台「插件管理」同源，同步官方 main 分支的指纹、漏洞库、评测集与 MCP 插件'}
                </span>
              </div>
              <button className="btn btn-sm" onClick={handleUpdateData} disabled={updating}>
                <RefreshCw size={13} className={updating ? 'animate-spin' : ''} />
                {updating ? '更新中…' : '更新数据'}
              </button>
            </div>
            {updateErr && (
              <div style={{ padding: '12px 17px 0' }}>
                <ErrorNotice error={updateErr} />
              </div>
            )}
            {updateOk && (
              <div style={{ padding: '12px 17px 0' }}>
                <div className="banner">
                  <span className="ok-text">{updateOk}</span>
                </div>
              </div>
            )}
            <div className="card-body" style={{ padding: 0, height: 620, overflow: 'hidden' }}>
              <KnowledgeBaseSettings ref={kbRef} />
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

          </>
        ))}
      </main>
    </ConsoleShell>
  );
};

export default SettingsPage;
