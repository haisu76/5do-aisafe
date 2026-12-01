import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ConsoleShell } from '../../components/console/TopBar';
import { RiskBars, RiskChips, StatusBadge, TypeTag, EmptyState, RISK_COLORS } from '../../components/console/ConsoleBits';
import { ErrorNotice } from '../../components/console/FriendlyError';
import { friendlyFromCaught, friendlyFromEvent, type FriendlyError } from '../../lib/errorCodes';
import {
  deriveFindings,
  deriveTimeline,
  downloadReportArchive,
  fmtDateTime,
  fmtDuration,
  fmtTime,
  invalidateDetail,
  loadTaskDetail,
  rerunTask,
  typeMeta,
  type TimelineItem,
} from '../../lib/taskInsights';

const TABS = [
  { k: 'timeline', t: '执行时间线' },
  { k: 'findings', t: '风险发现' },
  { k: 'raw', t: '原始事件' },
];

const TaskDetailPage: React.FC = () => {
  const { sessionId = '' } = useParams();
  const [detail, setDetail] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('timeline');
  const [err, setErr] = useState<FriendlyError | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;

    const tick = async (first: boolean) => {
      try {
        invalidateDetail(sessionId);
        const d = await loadTaskDetail(sessionId);
        if (!alive) return;
        setDetail(d);
        setLoading(false);
        const running = d?.status === 'doing' || d?.status === 'todo';
        if (running) timer = window.setTimeout(() => tick(false), 5000);
      } catch (e: any) {
        if (!alive) return;
        if (first) setErr(friendlyFromCaught(e, '任务详情加载失败'));
        setLoading(false);
      }
    };

    tick(true);
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [sessionId]);

  const timeline = useMemo(() => (detail ? deriveTimeline(detail) : []), [detail]);

  // 高频「调用工具」事件默认按连续段折叠，只保留关键节点，需要时再展开
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [shown, setShown] = useState<Record<string, number>>({});
  const [expandAll, setExpandAll] = useState(false);
  const timelineGroups = useMemo(() => {
    type G = { key: string; tool: boolean; items: TimelineItem[] };
    const groups: G[] = [];
    timeline.forEach((it, i) => {
      const isTool = it.type === 'tool';
      const prev = groups[groups.length - 1];
      if (isTool && prev?.tool) prev.items.push(it);
      else groups.push({ key: `${it.ts}-${i}`, tool: isTool, items: [it] });
    });
    return groups;
  }, [timeline]);
  const toolGroups = useMemo(() => timelineGroups.filter(g => g.tool).length, [timelineGroups]);
  const toolTotal = useMemo(() => timeline.filter(it => it.type === 'tool').length, [timeline]);
  const resultEvent = useMemo(() => {
    const msgs: any[] = Array.isArray(detail?.messages) ? detail.messages : [];
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i]?.type === 'resultUpdate' || msgs[i]?.type === 'result') return msgs[i]?.event;
    }
    return null;
  }, [detail]);
  const findings = useMemo(() => deriveFindings(resultEvent, 40), [resultEvent]);
  const risk = detail?.riskSummary || null;
  // Token 用量：全部评估任务类型均采集；null 表示未记录（历史任务或引擎未上报）
  const tokenUsage = detail?.tokenUsage || null;
  const tokenUsageSupported = !!detail?.tokenUsageSupported;
  const target = String(detail?.target || detail?.content || '').trim();
  const duration = typeof detail?.durationMs === 'number' ? detail.durationMs : null;
  const errorEvent = useMemo(() => {
    const msgs: any[] = Array.isArray(detail?.messages) ? detail.messages : [];
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i]?.type === 'error') return msgs[i]?.event;
    }
    return null;
  }, [detail]);

  const rawText = useMemo(() => {
    const msgs: any[] = Array.isArray(detail?.messages) ? detail.messages : [];
    return msgs
      .map((m: any) => {
        const ts = m?.timestamp ? fmtTime(Number(m.timestamp)) : '--:--:--';
        let body = '';
        try {
          body = JSON.stringify(m?.event ?? {});
        } catch {
          body = String(m?.event);
        }
        return `[${ts}] ${String(m?.type || 'event').padEnd(14)} ${body}`;
      })
      .join('\n');
  }, [detail]);

  const handleRerun = async () => {
    if (!detail) return;
    setBusy(true);
    setErr(null);
    try {
      const newId = await rerunTask(sessionId);
      navigate(`/tasks/${newId}`);
    } catch (e: any) {
      setErr(friendlyFromCaught(e, '再次评估失败'));
    } finally {
      setBusy(false);
    }
  };

  const meta = typeMeta(detail?.taskType || '');
  const status = detail?.status || '';
  const running = status === 'doing' || status === 'todo';
  const errorDetail = useMemo(() => friendlyFromEvent(errorEvent), [errorEvent]);

  return (
    <ConsoleShell runningCount={running ? 1 : 0}>
      <main className="page">
        <div className="crumb">
          <Link to="/tasks">评估任务</Link>
          <span>/</span>
          {loading ? '加载中…' : String(sessionId).slice(0, 24)}
        </div>

        {err && <ErrorNotice error={err} style={{ marginBottom: 14 }} />}

        <section className="detail-head">
          <div className="dh-top">
            <div style={{ minWidth: 0 }}>
              <h1 className="dh-title">
                {loading ? '加载中…' : detail?.title || detail?.rawTitle || meta.label}
              </h1>
              <div className="dh-tags">
                <StatusBadge status={status || 'todo'} />
                <TypeTag type={detail?.taskType || ''} />
                {risk ? <RiskChips risk={risk} /> : <span className="tag tag-dash" title="该任务结果中没有可识别的风险等级字段">—</span>}
                <span className="tag tag-mono">{sessionId.slice(0, 13)}</span>
                {detail?.sourceLabel && <span className="tag">{detail.sourceLabel}</span>}
              </div>
            </div>
            <div className="head-actions">
              <Link className="btn" to={`/workspace/${sessionId}`}>
                执行过程
              </Link>
              <Link className="btn" to={`/report/${sessionId}`} target="_blank" rel="noopener noreferrer">
                查看报告
              </Link>
              <button className="btn btn-primary" disabled={busy || !detail} onClick={handleRerun}>
                {busy ? '提交中…' : '再次评估'}
              </button>
            </div>
          </div>

          <div className="kv-grid">
            <div className="kv">
              <div className="kv-k">目标</div>
              <div className="kv-v mono" title={target}>
                {target && target.length > 26 ? `${target.slice(0, 26)}…` : target || '—'}
              </div>
            </div>
            <div className="kv">
              <div className="kv-k">研判模型</div>
              <div className="kv-v mono">{detail?.params?.model_id || detail?.params?.eval_model_id || '—'}</div>
            </div>
            <div className="kv">
              <div className="kv-k">开始时间</div>
              <div className="kv-v mono">{fmtDateTime(detail?.startedAt || detail?.createdAt)}</div>
            </div>
            <div className="kv">
              <div className="kv-k">结束时间</div>
              <div className="kv-v mono">{fmtDateTime(detail?.completedAt)}</div>
            </div>
            <div className="kv">
              <div className="kv-k">耗时</div>
              <div className="kv-v mono">{running ? '执行中' : duration == null ? '—' : fmtDuration(duration)}</div>
            </div>
            <div className="kv">
              <div className="kv-k">事件数</div>
              <div className="kv-v mono">{Array.isArray(detail?.messages) ? detail.messages.length : 0}</div>
            </div>
          </div>
        </section>

        <div className="split mt">
          <section className="card" style={{ minWidth: 0 }}>
            <div className="tabs">
              {TABS.map(t => (
                <button key={t.k} className={`tab ${tab === t.k ? 'is-on' : ''}`} onClick={() => setTab(t.k)}>
                  {t.t}
                  {t.k === 'findings' && findings.length > 0 && <span className="cnt">{findings.length}</span>}
                  {t.k === 'timeline' && timeline.length > 0 && <span className="cnt">{timeline.length}</span>}
                </button>
              ))}
            </div>

            <div className="card-body">
              <div className={`tabpanel ${tab === 'timeline' ? 'is-on' : ''}`}>
                {loading ? (
                  <div className="loading">加载中…</div>
                ) : timeline.length === 0 ? (
                  <EmptyState text={errorEvent ? '任务在生成执行计划前就失败了，请查看「原始事件」' : '暂无执行事件'} />
                ) : (
                  <div className="tl">
                    {toolTotal > 0 && (
                      <div className="tl-tools-bar">
                        <span>
                          已把 {toolGroups} 组「调用工具」共 {toolTotal} 条高频事件折叠，优先展示关键节点
                        </span>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setExpandAll(v => !v)}>
                          {expandAll ? '全部收起' : '全部展开'}
                        </button>
                      </div>
                    )}
                    {timelineGroups.map(g => {
                      const first = g.items[0];
                      if (!g.tool) {
                        const it = first;
                        return (
                          <div className="tl-item" key={g.key}>
                            <span className={`tl-dot ${it.kind}`} />
                            <div className="tl-time">{fmtTime(it.ts)}</div>
                            <div className="tl-title">{it.title}</div>
                            {it.desc && <div className="tl-desc">{it.desc}</div>}
                          </div>
                        );
                      }
                      const open = expandAll || !!openGroups[g.key];
                      const limit = shown[g.key] || 100;
                      const last = g.items[g.items.length - 1];
                      const visible = open ? g.items.slice(0, limit) : [];
                      return (
                        <div className="tl-item tl-group" key={g.key}>
                          <span className={`tl-dot ${open ? 'run' : 'ok'}`} />
                          <div className="tl-time">
                            {fmtTime(first.ts)}
                            {g.items.length > 1 ? ` – ${fmtTime(last.ts)}` : ''}
                          </div>
                          <button
                            type="button"
                            className="tl-group-head"
                            aria-expanded={open}
                            onClick={() => setOpenGroups(s => ({ ...s, [g.key]: !s[g.key] }))}
                          >
                            <span className="tl-title">调用工具 ×{g.items.length}</span>
                            <span className="tl-chev">{open ? '收起' : '展开'}</span>
                          </button>
                          <div className="tl-group-body">
                            {visible.map((it, idx) => (
                              <div className="tl-sub" key={`${it.ts}-${idx}`}>
                                <span className="tl-sub-time">{fmtTime(it.ts)}</span>
                                <span className="tl-sub-title">{it.title}</span>
                                {it.desc && <span className="tl-sub-desc">{it.desc}</span>}
                              </div>
                            ))}
                            {open && g.items.length > visible.length && (
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost tl-more"
                                onClick={() =>
                                  setShown(s => ({ ...s, [g.key]: (s[g.key] || 100) + 200 }))
                                }
                              >
                                再显示 200 条（剩余 {g.items.length - visible.length} 条）
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {running && (
                      <div className="tl-item">
                        <span className="tl-dot run" />
                        <div className="tl-time">进行中</div>
                        <div className="tl-title">等待执行器返回下一条事件</div>
                        <div className="tl-desc">页面每 5 秒自动刷新</div>
                      </div>
                    )}
                  </div>
                )}

                {errorDetail && <ErrorNotice error={errorDetail} />}
              </div>

              <div className={`tabpanel ${tab === 'findings' ? 'is-on' : ''}`}>
                {findings.length === 0 ? (
                  <EmptyState
                    text={
                      risk
                        ? '结果中未包含可枚举的风险条目'
                        : '当前任务结果里没有可识别的等级字段（后端结果结构未统一），可到报告页查看原始结果'
                    }
                  />
                ) : (
                  <div className="stack" style={{ gap: 9 }}>
                    {findings.map((f, i) => (
                      <div className={`finding is-${f.severity}`} key={`${f.title}-${i}`}>
                        <span className={`f-sev ${f.severity}`}>
                          {f.severity === 'h' ? '高危' : f.severity === 'm' ? '中危' : f.severity === 'l' ? '低危' : '信息'}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div className="f-title">{f.title}</div>
                          {f.meta && <div className="f-meta">{f.meta}</div>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className={`tabpanel ${tab === 'raw' ? 'is-on' : ''}`}>
                <div className="logbox">
                  {rawText ? (
                    rawText.split('\n').map((ln, i) => (
                      <div className="ln" key={i}>
                        {ln}
                      </div>
                    ))
                  ) : (
                    <div className="ln">暂无事件</div>
                  )}
                </div>
                <div className="hint" style={{ marginTop: 8 }}>
                  原始事件来自 <code>task_messages</code> 表，与「执行工作台」中看到的事件流一致。
                </div>
              </div>
            </div>
          </section>

          <div className="stack">
            <section className="card">
              <div className="card-head">
                <div className="card-title">风险摘要</div>
                <span className="card-sub">{risk ? '服务端汇总' : '结果未含等级字段'}</span>
              </div>
              <div className="card-body">
                {risk ? (
                  <RiskBars risk={risk} />
                ) : (
                  <>
                    <div className="rbar">
                      <i style={{ width: '100%', background: 'var(--paper-2)' }} />
                    </div>
                    <div className="hint">
                      服务端未从该任务结果中解析出风险等级（{meta.label} 的输出结构不含等级字段）。
                      可到报告页查看完整结果。
                    </div>
                  </>
                )}
              </div>
            </section>

            <section className="card">
              <div className="card-head">
                <div className="card-title">报告</div>
              </div>
              <div className="card-body">
                <div className="srow">
                  <dt>报告状态</dt>
                  <dd>{status === 'done' ? '可查看' : '待任务完成'}</dd>
                </div>
                <div className="srow">
                  <dt>归档状态</dt>
                  <dd>{detail?.reportArchived ? '已归档' : status === 'done' ? '待归档' : '—'}</dd>
                </div>
                <div className="srow">
                  <dt>归档时间</dt>
                  <dd>{detail?.reportArchived ? fmtDateTime(detail.reportGeneratedAt) : '—'}</dd>
                </div>
                <div className="srow">
                  <dt>导出</dt>
                  <dd>浏览器打印 / PDF / 归档快照</dd>
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                  <Link className="btn btn-sm" to={`/report/${sessionId}`} target="_blank" rel="noopener noreferrer" style={{ flex: 1, justifyContent: 'center' }}>
                    打开报告页
                  </Link>
                  <button
                    className="btn btn-sm"
                    style={{ flex: 1, justifyContent: 'center' }}
                    disabled={!detail?.reportArchived}
                    onClick={async () => {
                      try {
                        await downloadReportArchive(sessionId, detail?.title || meta.label);
                      } catch (e: any) {
                        setErr(friendlyFromCaught(e, '下载归档失败'));
                      }
                    }}
                    title={detail?.reportArchived ? '下载服务端归档快照（JSON）' : '任务完成后自动归档'}
                  >
                    下载归档
                  </button>
                </div>
                <div className="hint" style={{ marginTop: 8 }}>
                  任务完成时服务端会把结果、目标、起止时间与风险汇总落成归档快照（<code>reports/&lt;sessionId&gt;.json</code>）。
                </div>
              </div>
            </section>

            {tokenUsageSupported && (
              <section className="card">
                <div className="card-head">
                  <div className="card-title">Token 用量</div>
                  <span className="card-sub">{tokenUsage ? '引擎上报' : '未记录'}</span>
                </div>
                <div className="card-body" style={{ paddingTop: 4 }}>
                  {tokenUsage ? (
                    <>
                      <div className="srow">
                        <dt>合计</dt>
                        <dd className="mono">{usageTotalText(tokenUsage)}</dd>
                      </div>
                      {(Array.isArray(tokenUsage.roles) ? tokenUsage.roles : []).map((r: any) => (
                        <div className="srow" key={r?.role || r?.label}>
                          <dt title={(Array.isArray(r?.models) ? r.models.join('、') : '') || undefined}>
                            {usageRoleLabel(r?.role, r?.label)}
                          </dt>
                          <dd className="mono">{usageRoleText(r)}</dd>
                        </div>
                      ))}
                      <div className="hint" style={{ marginTop: 8 }}>
                        按引擎接口真实返回的 usage 统计，多个角色时分列展示。接口不返回 usage
                        时标「未知」，平台不做估算。
                      </div>
                    </>
                  ) : (
                    <div className="hint">
                      该任务没有 token 统计记录（历史任务或引擎未上报），平台不做估算。
                    </div>
                  )}
                </div>
              </section>
            )}

            <section className="card">
              <div className="card-head">
                <div className="card-title">任务信息</div>
              </div>
              <div className="card-body" style={{ paddingTop: 4 }}>
                <div className="srow">
                  <dt>Session</dt>
                  <dd className="mono" style={{ fontSize: 11 }}>
                    {sessionId}
                  </dd>
                </div>
                <div className="srow">
                  <dt>类型编码</dt>
                  <dd className="mono">{detail?.taskType || '—'}</dd>
                </div>
                <div className="srow">
                  <dt>附件</dt>
                  <dd>
                    {Array.isArray(detail?.attachments) && detail.attachments.length
                      ? detail.attachments.map((a: any) => a?.filename || a?.fileUrl).join('、')
                      : '无'}
                  </dd>
                </div>
                <div className="srow">
                  <dt>来源</dt>
                  <dd>{detail?.sourceLabel || detail?.source || 'web'}</dd>
                </div>
              </div>
            </section>

            <section className="card">
              <div className="card-head">
                <div className="card-title">风险图例</div>
              </div>
              <div className="card-body" style={{ paddingTop: 8 }}>
                <div className="rlist">
                  {(
                    [
                      ['高危', RISK_COLORS.high],
                      ['中危', RISK_COLORS.medium],
                      ['低危', RISK_COLORS.low],
                      ['信息', RISK_COLORS.info],
                    ] as [string, string][]
                  ).map(([n, c]) => (
                    <div className="rlline" key={n}>
                      <span className="sw" style={{ background: c }} />
                      <span className="nm">{n}</span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
        </div>
      </main>
    </ConsoleShell>
  );
};

const TOKEN_ROLE_LABEL: Record<string, string> = {
  simulator: '仿真模型（攻击生成）',
  target: '被测模型',
  evaluator: '评测模型',
};

function usageRoleLabel(role: string, label?: string) {
  return TOKEN_ROLE_LABEL[role] || label || role || '未知角色';
}

function fmtTokens(n: any) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '0';
  return v.toLocaleString('en-US');
}

/** 单角色展示：已知给 token 数，部分/全部缺失时如实标注，不估算 */
function usageRoleText(r: any) {
  const calls = Number(r?.calls) || 0;
  const total = fmtTokens(r?.totalTokens);
  if (r?.status === 'unknown') return `${calls} 次调用 · 未知（接口未返回 usage）`;
  if (r?.status === 'partial') return `${calls} 次调用 · ${total} tokens（部分调用未知）`;
  return `${calls} 次调用 · ${total} tokens`;
}

function usageTotalText(u: any) {
  const t = u?.total || {};
  const calls = Number(t.calls) || 0;
  if (t.status === 'unknown') return `${calls} 次调用 · 未知`;
  if (t.status === 'partial') return `${calls} 次调用 · ${fmtTokens(t.totalTokens)} tokens（部分未知）`;
  return `${calls} 次调用 · ${fmtTokens(t.totalTokens)} tokens`;
}

export default TaskDetailPage;
