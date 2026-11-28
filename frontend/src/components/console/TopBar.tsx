import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { getUserInfo } from '../../lib/userApi';

interface NavItem {
  key: string;
  to?: string;
  label: string;
  soon?: boolean;
}

const NAV: NavItem[] = [
  { key: 'dashboard', to: '/', label: '总览' },
  { key: 'tasks', to: '/tasks', label: '评估任务' },
  { key: 'new', to: '/tasks/new', label: '新建评估' },
  { key: 'reports', to: '/reports', label: '报告中心' },
  { key: 'workspace', to: '/workspace', label: '执行工作台' },
  { key: 'kb', label: '知识库', soon: true },
  { key: 'models', label: '模型管理', soon: true },
  { key: 'logs', label: '操作日志', soon: true },
];

function activeKey(pathname: string) {
  if (pathname === '/' || pathname === '') return 'dashboard';
  if (pathname.startsWith('/tasks/new')) return 'new';
  if (pathname.startsWith('/tasks')) return 'tasks';
  if (pathname.startsWith('/reports') || pathname.startsWith('/report/')) return 'reports';
  if (pathname.startsWith('/workspace')) return 'workspace';
  return '';
}

export const TopBar: React.FC<{ runningCount?: number }> = ({ runningCount }) => {
  const location = useLocation();
  const active = activeKey(location.pathname);
  const user = (() => {
    try {
      return getUserInfo()?.username || 'admin';
    } catch {
      return 'admin';
    }
  })();

  return (
    <header className="topbar">
      <div className="topbar-in">
        <Link className="brand" to="/">
          <span className="brand-mark">5</span>
          <span className="brand-name">
            5<em>Do</em>
          </span>
          <span className="brand-div" />
          <span className="brand-sub">大模型安全评估平台</span>
        </Link>

        <nav className="nav">
          {NAV.map(item =>
            item.soon ? (
              <a
                key={item.key}
                href="#"
                title="该模块在方案中属二期范围，本次未展开"
                onClick={e => e.preventDefault()}
              >
                {item.label}
                <span className="soon">二期</span>
              </a>
            ) : (
              <Link key={item.key} to={item.to!} className={active === item.key ? 'is-active' : ''}>
                {item.label}
              </Link>
            ),
          )}
        </nav>

        <div className="top-right">
          <span className="env" title="任务与 agent 均在 10.10.40.166 本机运行">
            <i className="dot dot-ok" />
            生产环境
          </span>
          {typeof runningCount === 'number' && (
            <span className="env">
              <i className={`dot ${runningCount > 0 ? 'dot-run' : 'dot-off'}`} />
              运行中 {runningCount}
            </span>
          )}
          <div className="user-chip">
            <span className="avatar">{(user || 'A').slice(0, 1).toUpperCase()}</span>
            <span className="user-name">{user}</span>
          </div>
        </div>
      </div>
    </header>
  );
};

export const ConsoleFooter: React.FC = () => (
  <div className="foot">
    <span>5Do 大模型安全评估平台 · 基于 AI-Infra-Guard v4.6.12 二次开发</span>
    <span>{new Date().toISOString().slice(0, 10)}</span>
  </div>
);

/** 控制台页面外壳：设计令牌作用域限定在 .c5，避免影响旧聊天工作台 */
export const ConsoleShell: React.FC<{ children: React.ReactNode; runningCount?: number }> = ({
  children,
  runningCount,
}) => (
  <div className="c5">
    <TopBar runningCount={runningCount} />
    {children}
    <ConsoleFooter />
  </div>
);
