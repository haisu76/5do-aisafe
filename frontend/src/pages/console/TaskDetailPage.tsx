import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ConsoleShell } from '../../components/console/TopBar';
import { RiskBars, RiskChips, StatusBadge, TypeTag, EmptyState, RISK_COLORS } from '../../components/console/ConsoleBits';
import {
  deriveFindings,
  deriveTimeline,
  downloadReportArchive,
  explainError,
  fmtDateTime,
  fmtDuration,
  fmtTime,
  invalidateDetail,
  loadTaskDetail,
  rerunTask,
  typeMeta,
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
  const [err, setErr] = useState('');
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
        if (first) setErr(String(e?.message || e));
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
  const resultEvent = useMemo(() => {
    const msgs: any[] = Array.isArray(detail?.messages) ? detail.messages : [];
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i]?.type === 'resultUpdate' || msgs[i]?.type === 'result') return msgs[i]?.event;
    }
    return null;
  }, [detail]);
  const findings = useMemo(() => deriveFindings(resultEvent, 40), [resultEvent]);
  const risk = detail?.riskSummary || null;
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
    setErr('');
    try {
      const newId = await rerunTask(sessionId);
      navigate(`/tasks/${newId}`);
    } catch (e: any) {
      setErr(`再次评估失败：${e?.message || e}`);
    } finally {
      setBusy(false);
    }
  };

  const meta = typeMeta(detail?.taskType || '');
  const status = detail?.status || '';
  const running = status === 'doing' || status === 'todo';
  const rawError = String(errorEvent?.message || errorEvent?.error || errorEvent?.msg || '');
  const explain = errorEvent ? explainError(rawError) : null;

  return (
    <ConsoleShell runningCount={running ? 1 : 0}>
      <main className="page">
        <div className="crumb">
          <Link to="/tasks">评估任务</Link>
          <span>/</span>
          {loading ? '加载中…' : String(sessionId).slice(0, 24)}
        </div>

        {err && (
          <div className="notice" style={{ marginBottom: 14 }}>
            <div className="notice-title">加载失败</div>
            <ul className="notice-list">
              <li>{err}</li>
            </ul>
          </div>
        )}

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
              <Link className="btn" to={`/report/${sessionId}`}>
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
                    {timeline.map((it, i) => (
                      <div className="tl-item" key={`${it.ts}-${i}`}>
                        <span className={`tl-dot ${it.kind}`} />
                        <div className="tl-time">{fmtTime(it.ts)}</div>
                        <div className="tl-title">{it.title}</div>
                        {it.desc && <div className="tl-desc">{it.desc}</div>}
                      </div>
                    ))}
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

                {explain && (
                  <div className="notice">
                    <div className="notice-title">
                      <span className="notice-code">TASK_ERROR</span>
                      {explain.title}
                    </div>
                    <ul className="notice-list">
                      {explain.hints.map(h => (
                        <li key={h}>{h}</li>
                      ))}
                    </ul>
                    {rawError && <div className="notice-raw">{rawError}</div>}
                  </div>
                )}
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
                  <Link className="btn btn-sm" to={`/report/${sessionId}`} style={{ flex: 1, justifyContent: 'center' }}>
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
                        setErr(`下载归档失败：${e?.message || e}`);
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

export default TaskDetailPage;
