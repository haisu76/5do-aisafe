import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ConsoleShell } from '../../components/console/TopBar';
import { ErrorNotice } from '../../components/console/FriendlyError';
import { RiskChips, StatusBadge, TypeTag, EmptyState } from '../../components/console/ConsoleBits';
import { friendlyFromCaught, type FriendlyError } from '../../lib/errorCodes';
import {
  TaskRow,
  fetchApiCheckerHealth,
  fetchTaskList,
  fmtDateTime,
  fmtDuration,
  fmtPercent,
  shortTaskNo,
  typeMeta,
  type EngineHealth,
} from '../../lib/taskInsights';

function dayKey(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

const TrendChart: React.FC<{ days: { label: string; done: number; fail: number }[] }> = ({ days }) => {
  const W = 620;
  const H = 170;
  const padL = 26;
  const padB = 22;
  const padT = 10;
  const max = Math.max(4, ...days.map(d => Math.max(d.done, d.fail)));
  const slot = (W - padL) / days.length;
  const bw = Math.min(13, slot * 0.32);
  const y = (v: number) => H - padB - (v / max) * (H - padB - padT);

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="近七日任务趋势">
      {[0, 0.5, 1].map(r => (
        <line key={r} className="gl" x1={padL} x2={W} y1={y(max * r)} y2={y(max * r)} />
      ))}
      <text x={2} y={y(max) + 4}>{max}</text>
      <text x={2} y={y(0) + 4}>0</text>
      {days.map((d, i) => {
        const cx = padL + slot * i + slot / 2;
        return (
          <g key={d.label}>
            <rect className="bar-done" x={cx - bw - 1.5} y={y(d.done)} width={bw} height={Math.max(0, H - padB - y(d.done))} rx={1.5} />
            <rect className="bar-fail" x={cx + 1.5} y={y(d.fail)} width={bw} height={Math.max(0, H - padB - y(d.fail))} rx={1.5} />
            <text x={cx} y={H - 7} textAnchor="middle">{d.label}</text>
          </g>
        );
      })}
    </svg>
  );
};

const DashboardPage: React.FC = () => {
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<FriendlyError | null>(null);
  // API Checker 真实探测结果：null 表示尚未返回
  const [apiChecker, setApiChecker] = useState<EngineHealth | null>(null);

  useEffect(() => {
    let alive = true;
    fetchApiCheckerHealth()
      .then(h => {
        if (alive) setApiChecker(h);
      })
      .catch(() => {
        if (alive) setApiChecker({ configured: true, status: 'down', message: '状态接口不可用' });
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetchTaskList()
      .then(list => {
        if (!alive) return;
        setTasks(list);
        setLoading(false);
      })
      .catch(err => {
        if (!alive) return;
        setError(friendlyFromCaught(err, '任务列表加载失败'));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const stats = useMemo(() => {
    const now = Date.now();
    const weekAgo = now - 7 * 24 * 3600 * 1000;
    const running = tasks.filter(t => t.status === 'doing' || t.status === 'todo').length;
    const done = tasks.filter(t => t.status === 'done').length;
    const fail = tasks.filter(t => t.status === 'error').length;
    const recent = tasks.filter(t => t.createdAt >= weekAgo);
    const recentFinished = recent.filter(t => t.status === 'done' || t.status === 'error' || t.status === 'terminated');
    const successRate = recentFinished.length ? recentDone(recentFinished) / recentFinished.length : 0;

    const buckets = new Map<string, { done: number; fail: number }>();
    tasks.forEach(t => {
      if (t.createdAt < weekAgo) return;
      const k = dayKey(t.createdAt);
      const b = buckets.get(k) || { done: 0, fail: 0 };
      if (t.status === 'done') b.done += 1;
      else if (t.status === 'error' || t.status === 'terminated') b.fail += 1;
      buckets.set(k, b);
    });
    const days = Array.from({ length: 7 }).map((_, i) => {
      const d = new Date(now - (6 - i) * 24 * 3600 * 1000);
      const k = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
      const b = buckets.get(k) || { done: 0, fail: 0 };
      return {
        label: `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
        done: b.done,
        fail: b.fail,
      };
    });

    const byType = new Map<string, number>();
    tasks.forEach(t => byType.set(t.taskType, (byType.get(t.taskType) || 0) + 1));

    const durations = tasks
      .map(t => t.durationMs)
      .filter((v): v is number => typeof v === 'number' && v > 0);
    const avgDuration = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null;

    const riskTotal = { high: 0, medium: 0, low: 0, info: 0 };
    let riskSamples = 0;
    tasks.forEach(t => {
      const risk = t.riskSummary;
      if (!risk) return;
      riskSamples += 1;
      riskTotal.high += risk.high;
      riskTotal.medium += risk.medium;
      riskTotal.low += risk.low;
      riskTotal.info += risk.info;
    });

    return { running, done, fail, successRate, days, byType, avgDuration, riskTotal, riskSamples, recentFinished: recentFinished.length };
  }, [tasks]);

  // 只显示 4 条：与右列三张卡片的总高更接近，配合等高拉伸后底边齐平且卡片内留白更小
  const recent = useMemo(() => tasks.slice(0, 4), [tasks]);
  const riskSum = stats.riskTotal.high + stats.riskTotal.medium + stats.riskTotal.low + stats.riskTotal.info;
  const agentHint = tasks.some(t => t.status === 'done')
    ? '最近任务执行成功'
    : tasks.some(t => t.status === 'doing')
      ? '有任务正在执行'
      : '尚无成功执行记录';

  // API Checker 展示态：以服务端 /healthz 探测结果为准，不再写死「未探测」
  const apiCheckerView = useMemo(() => {
    if (!apiChecker) {
      return { dot: 'dot-off', text: '检测中', cls: 'muted', title: '正在探测 API Checker 服务' };
    }
    if (apiChecker.status === 'ok') {
      return {
        dot: 'dot-ok',
        text: apiChecker.version ? `正常 · v${apiChecker.version}` : '正常',
        cls: 'muted',
        title: `健康检查通过，耗时 ${apiChecker.latencyMs ?? 0} ms${apiChecker.upstream ? `；上游 ${apiChecker.upstream}` : ''}`,
      };
    }
    if (apiChecker.status === 'unconfigured') {
      return { dot: 'dot-off', text: '未配置', cls: 'muted', title: apiChecker.message || '未配置 API Checker 上游地址' };
    }
    return { dot: 'dot-off', text: '异常', cls: 'danger-text', title: apiChecker.message || '健康检查失败' };
  }, [apiChecker]);

  return (
    <ConsoleShell runningCount={stats.running}>
      <main className="page">
        <div className="page-head">
          <div>
            <h1 className="page-title">总览</h1>
            <p className="page-desc">
              当前共 <b>{tasks.length}</b> 条评估记录，其中 <b>{stats.running}</b> 个运行中；
              风险统计来自 <b>{stats.riskSamples}</b> 个含等级字段的已完成任务。
            </p>
          </div>
          <div className="head-actions">
            <Link className="btn" to="/tasks">
              查看全部任务
            </Link>
            <Link className="btn btn-primary" to="/tasks/new">
              新建评估
            </Link>
          </div>
        </div>

        {error && <ErrorNotice error={error} style={{ marginBottom: 14 }} />}

        <div className="metrics">
          <div className="metric">
            <div className="metric-label">累计任务</div>
            <div className="metric-value">{loading ? '—' : tasks.length}</div>
            <div className="metric-foot">
              <span>已完成 {stats.done}</span>
              <span className="muted">·</span>
              <span className={stats.fail ? 'danger-text' : 'muted'}>失败 {stats.fail}</span>
            </div>
          </div>
          <div className="metric">
            <div className="metric-label">近 7 日成功率</div>
            <div className="metric-value">
              {loading ? '—' : stats.recentFinished ? fmtPercent(stats.successRate) : '—'}
            </div>
            <div className="metric-foot">近 7 日完成 {stats.recentFinished} 个任务</div>
          </div>
          <div className="metric">
            <div className="metric-label">运行中任务</div>
            <div className="metric-value">{loading ? '—' : stats.running}</div>
            <div className="metric-foot">
              <i className={`dot ${stats.running ? 'dot-run' : 'dot-off'}`} />
              {stats.running ? '执行器正在处理' : '当前为空闲'}
            </div>
          </div>
          <div className="metric">
            <div className="metric-label">平均耗时</div>
            <div className="metric-value">{stats.avgDuration ? fmtDuration(stats.avgDuration) : '—'}</div>
            <div className="metric-foot" title="按服务端记录的开始时间到结束时间计算">
              统计 {tasks.filter(t => typeof t.durationMs === 'number' && t.durationMs > 0).length} 个已完成任务
            </div>
          </div>
        </div>

        <div className="grid g-dash mt">
          <div className="stack">
            <section className="card">
              <div className="card-head">
                <div>
                  <div className="card-title">任务趋势</div>
                  <div className="card-sub">按创建时间统计近 7 日任务的完成与失败数量</div>
                </div>
                <div className="legend">
                  <span>
                    <i style={{ background: 'var(--pine)' }} />
                    完成
                  </span>
                  <span>
                    <i style={{ background: '#C57F72' }} />
                    失败 / 终止
                  </span>
                </div>
              </div>
              <div className="card-body">
                <TrendChart days={stats.days} />
              </div>
            </section>

            <section className="card">
              <div className="card-head">
                <div className="card-title">最近任务</div>
                <Link className="link-btn" to="/tasks">
                  全部任务 →
                </Link>
              </div>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th style={{ width: 58 }}>任务号</th>
                      <th>任务</th>
                      <th style={{ width: 132 }}>类型</th>
                      <th style={{ width: 92 }}>状态</th>
                      <th style={{ width: 96 }}>创建时间</th>
                      <th style={{ width: 110 }}>风险</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map(t => (
                      <tr key={t.sessionId}>
                        <td className="num">{shortTaskNo(t.sessionId).replace('#', '')}</td>
                        <td>
                          <Link className="t-name" to={`/tasks/${t.sessionId}`}>
                            {(t.title || typeMeta(t.taskType).label).slice(0, 46)}
                          </Link>
                          <div className="t-meta">{t.sourceLabel || t.source || 'web'}</div>
                        </td>
                        <td>
                          <TypeTag type={t.taskType} />
                        </td>
                        <td>
                          <StatusBadge status={t.status} />
                        </td>
                        <td className="num">{fmtDateTime(t.createdAt)}</td>
                        <td>
                          <RiskChips risk={t.riskSummary} compact />
                        </td>
                      </tr>
                    ))}
                    {!loading && recent.length === 0 && (
                      <tr>
                        <td colSpan={6}>
                          <EmptyState text="还没有评估任务，点击右上角「新建评估」开始" />
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="card-foot">
                <span>{loading ? '加载中…' : `共 ${tasks.length} 条记录`}</span>
                <span>任务默认存档，可随时回看结果与执行过程</span>
              </div>
            </section>
          </div>

          <div className="stack">
            <section className="card">
              <div className="card-head">
                <div className="card-title">风险分布</div>
                <span className="card-sub">来自 {stats.riskSamples} 个含等级字段的已完成任务</span>
              </div>
              <div className="card-body">
                {riskSum === 0 ? (
                  <div className="empty" style={{ padding: '22px 0' }}>
                    暂无风险计数
                    <div className="hint" style={{ marginTop: 6 }}>
                      已完成任务的输出里没有可识别的风险等级字段
                    </div>
                  </div>
                ) : (
                  <div className="rlist">
                    {(
                      [
                        ['高危', stats.riskTotal.high, 'var(--danger)'],
                        ['中危', stats.riskTotal.medium, '#C0801F'],
                        ['低危', stats.riskTotal.low, 'var(--low)'],
                        ['信息', stats.riskTotal.info, 'var(--ink-4)'],
                      ] as [string, number, string][]
                    ).map(([name, val, color]) => (
                      <div className="rlline" key={name}>
                        <span className="sw" style={{ background: color }} />
                        <span className="nm">{name}</span>
                        <span className="vl">{val}</span>
                        <span className="pc">{riskSum ? Math.round((val / riskSum) * 100) : 0}%</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <section className="card">
              <div className="card-head">
                <div className="card-title">评估类型分布</div>
              </div>
              <div className="card-body">
                {stats.byType.size === 0 ? (
                  <EmptyState text="暂无数据" />
                ) : (
                  <div className="dist">
                    {Array.from(stats.byType.entries())
                      .sort((a, b) => b[1] - a[1])
                      .map(([type, count]) => (
                        <div className="dist-row" key={type}>
                          <span className="n">{typeMeta(type).label}</span>
                          <span className="v">{count}</span>
                          <span className="dist-bar">
                            <i style={{ width: `${Math.round((count / tasks.length) * 100)}%` }} />
                          </span>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </section>

            <section className="card">
              <div className="card-head">
                <div className="card-title">引擎状态</div>
                <span className="card-sub">本机 10.10.40.166</span>
              </div>
              <div className="card-body" style={{ paddingTop: 6, paddingBottom: 8 }}>
                <div className="eng">
                  <div className="eng-row">
                    <i className="dot dot-ok" />
                    <span className="eng-name">
                      控制台服务
                      <small>:8088</small>
                    </span>
                    <span className="eng-st muted">正常</span>
                  </div>
                  <div className="eng-row">
                    <i className={`dot ${tasks.length ? 'dot-ok' : 'dot-off'}`} />
                    <span className="eng-name">
                      任务执行 Agent
                      <small>aig-agent.service</small>
                    </span>
                    <span className="eng-st muted">{agentHint}</span>
                  </div>
                  <div className="eng-row">
                    <i className={`dot ${tasks.some(t => t.status === 'done') ? 'dot-ok' : 'dot-off'}`} />
                    <span className="eng-name">
                      Python 评估引擎
                      <small>4 × venv</small>
                    </span>
                    <span className="eng-st muted">已就绪</span>
                  </div>
                  <div className="eng-row">
                    <i className={`dot ${apiCheckerView.dot}`} />
                    <span className="eng-name">
                      API Checker
                      <small>:8000</small>
                    </span>
                    <span className={`eng-st ${apiCheckerView.cls}`} title={apiCheckerView.title}>
                      {apiCheckerView.text}
                    </span>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
      </main>
    </ConsoleShell>
  );
};

function recentDone(list: TaskRow[]) {
  return list.filter(t => t.status === 'done').length;
}

export default DashboardPage;
