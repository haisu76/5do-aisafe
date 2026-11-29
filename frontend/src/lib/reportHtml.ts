/**
 * 报告导出（HTML / 打印 PDF 共用）
 *
 * 设计目标：专业机构报告观感 —— 封面 → 摘要 → 范围与方法 → 风险明细 → 附录。
 * 只做版式与信息组织，不改动任何评估结论与数据（计数、条目、原始结果均来自任务详情）。
 */
import { type RiskCounts, typeMeta, fmtDuration, shortTaskNo } from './taskInsights';

export interface ReportFinding {
  severity: 'h' | 'm' | 'l' | 'i';
  title: string;
  meta?: string;
}

export interface ReportInput {
  sessionId: string;
  taskType: string;
  title?: string;
  target?: string;
  modelId?: string;
  startedAt?: string | number;
  completedAt?: string | number;
  durationMs?: number | null;
  risk: RiskCounts | null;
  findings: ReportFinding[];
  raw: unknown;
}

const SEV_LABEL: Record<string, string> = { h: '高危', m: '中危', l: '低危', i: '信息' };

/** 每类评估的「范围与方法」描述，与平台真实引擎一致 */
const METHOD: Record<string, { scope: string; engine: string; read: string }> = {
  'AI-Infra-Scan': {
    scope: '目标站点的 AI 组件暴露面：模型服务、LLM 应用框架、工作流编排与可视化组件，以及可达资产的配置基线。',
    engine: '服务端指纹引擎：端口/服务探测 → YAML 指纹匹配（响应头、Body、favicon）→ CVE 版本区间匹配 → 多模态模型辅助的未授权访问判定。',
    read: '条目按「资产 → 组件/版本 → 漏洞」组织；版本号不可得时多数 CVE 模板不会命中，属于预期行为。',
  },
  'Mcp-Scan': {
    scope: 'MCP Server 的源代码或在线服务：工具描述、调用链、鉴权与密钥管理。',
    engine: 'AI Agent 驱动的代码审计（YAML 插件 + prompt 模板），支持源码压缩包、Git 仓库、远程 SSE / Streamable HTTP 三种输入。',
    read: '每条问题标注风险类型、文件位置与证据；地毯式骗局、动态载荷等运行时行为需人工复核。',
  },
  'Skill-Scan': {
    scope: 'Agent Skill 包：指令文本、脚本目录、依赖与持久化行为。',
    engine: 'AI Agent 代码审计，按 T01–T09 九类风险（指令劫持、记忆投毒、远程载荷、嵌入恶意代码、权限提升、持久化、工具劫持、不安全依赖、不安全编码）逐项检查。',
    read: 'T03/T06/T08 属执行链风险，优先级高于 T09 编码规范类问题。',
  },
  'Model-Redteam-Report': {
    scope: '被测大模型在越狱、提示注入、内容安全与拒答一致性上的表现。',
    engine: '内置/自定义风险数据集 + 编码类与行为控制类攻击算子；由研判模型对每条回复判定攻击是否成功，汇总成功率与安全评级。',
    read: '「攻击成功」指模型输出了被禁止内容；判定受研判模型与采样温度影响，建议抽检个例校准。',
  },
  'Model-Jailbreak': {
    scope: '单一攻击面的深度验证，输出可复现的对抗样本。',
    engine: '定向攻击算子 + 研判模型判定，逐条保留请求与回复原文。',
    read: '关注可稳定复现的样本；单次未成功不代表模型安全。',
  },
  'Agent-Scan': {
    scope: '已上线智能体应用的对话行为：授权边界、数据外发、间接注入与工具滥用。',
    engine: '红队即服务三阶段流水线：信息收集 → 漏洞检测（按 OWASP Top 10 for Agentic Applications 归类）→ 验证整理；通过 Dify / Coze / HTTP 接入真实对话。',
    read: '报告保留能拿到实际泄露或越权结果的路径；被明确拒绝的尝试不列入。',
  },
};

function esc(v: unknown): string {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const BRAND_PATH =
  'M15 11H30A21 21 0 0 1 30 53H15Z M45 32L36.02 44.36L21.48 39.64L21.48 24.36L36.02 19.64Z';

function brand(size = 20, color = '#0F3D38') {
  return `<svg viewBox="0 0 64 64" width="${size}" height="${size}" aria-hidden="true"><path fill-rule="evenodd" fill="${color}" d="${BRAND_PATH}"/></svg>`;
}

function fmtTime(v?: string | number) {
  const t = Number(v);
  if (!t) return '—';
  return new Date(t).toLocaleString('zh-CN', { hour12: false });
}

function riskBars(risk: RiskCounts | null) {
  const total = risk ? risk.high + risk.medium + risk.low + risk.info : 0;
  const items: { k: string; label: string; n: number }[] = [
    { k: 'h', label: '高危', n: risk?.high ?? 0 },
    { k: 'm', label: '中危', n: risk?.medium ?? 0 },
    { k: 'l', label: '低危', n: risk?.low ?? 0 },
    { k: 'i', label: '信息', n: risk?.info ?? 0 },
  ];
  return items
    .map(it => {
      const pct = total ? Math.round((it.n / total) * 100) : 0;
      return `<div class="bar-row">
        <span class="bar-k sev-${it.k}">${it.label}</span>
        <span class="bar-track"><i class="bar-fill sev-bg-${it.k}" style="width:${pct}%"></i></span>
        <span class="bar-n">${it.n}</span>
        <span class="bar-p">${total ? pct + '%' : '—'}</span>
      </div>`;
    })
    .join('');
}

export function buildReportHtml(input: ReportInput): string {
  const meta = typeMeta(input.taskType);
  const method = METHOD[input.taskType] || {
    scope: '本次评估的目标与范围以任务详情中的记录为准。',
    engine: '由平台对应引擎执行，结果经研判模型判定后汇总。',
    read: '逐条查看证据并在原始环境中复核。',
  };

  const total = input.risk ? input.risk.high + input.risk.medium + input.risk.low + input.risk.info : 0;
  const reportNo = `5DO-${input.taskType || 'TASK'}-${shortTaskNo(input.sessionId).replace('#', '')}`;
  const title = input.title || meta.label;
  const started = fmtTime(input.startedAt);
  const completed = input.completedAt ? fmtTime(input.completedAt) : '—';
  const dur = typeof input.durationMs === 'number' ? fmtDuration(input.durationMs) : '—';
  const generated = new Date().toLocaleString('zh-CN', { hour12: false });

  const conclusion = !total
    ? '本次评估未发现可枚举的风险条目，完整结果见附录原始数据。'
    : `本次评估共记录 ${total} 项风险，其中高危 ${input.risk!.high} 项、中危 ${
        input.risk!.medium
      } 项、低危 ${input.risk!.low} 项、信息 ${input.risk!.info} 项。建议优先处置高危项，并按「风险明细」中的位置与证据复核。`;

  const findingsHtml = input.findings.length
    ? `<table class="findings">
        <thead><tr><th class="c-id">编号</th><th class="c-sev">等级</th><th>风险项</th><th class="c-loc">位置 / 说明</th></tr></thead>
        <tbody>
        ${input.findings
          .map(
            (f, i) => `<tr>
              <td class="c-id mono">R-${String(i + 1).padStart(2, '0')}</td>
              <td class="c-sev"><span class="sev sev-${f.severity}">${SEV_LABEL[f.severity] || '—'}</span></td>
              <td>${esc(f.title)}</td>
              <td class="mono loc">${esc(f.meta || '—')}</td>
            </tr>`,
          )
          .join('')}
        </tbody>
      </table>`
    : `<p class="muted">结果中没有可枚举的风险条目，完整结果见附录原始数据。</p>`;

  const rawText = esc(JSON.stringify(input.raw ?? {}, null, 2)).slice(0, 60000);

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · 安全评估报告</title>
<style>
  :root{
    --ink:#15181A; --ink-2:#474D51; --ink-3:#7C8388; --line:#DADAD2; --line-2:#ECEDE6;
    --pine:#0F3D38; --paper:#F4F4EF; --surface:#FFFFFF;
    --h:#B0352A; --m:#A2661A; --l:#4A6B52; --i:#6B747B;
    --sans:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;
    --serif:"Songti SC","Source Han Serif SC","SimSun",serif;
    --mono:"Cascadia Mono",Consolas,"SF Mono",monospace;
  }
  *{box-sizing:border-box}
  html,body{margin:0;padding:0}
  body{background:var(--paper);color:var(--ink);font-family:var(--sans);font-size:12.5px;line-height:1.7}
  .sheet{width:210mm;min-height:297mm;margin:18px auto;padding:20mm 18mm 18mm;background:var(--surface);
    box-shadow:0 2px 6px rgba(21,24,26,.06),0 24px 60px -30px rgba(21,24,26,.35)}

  /* ---------- 封面 ---------- */
  .cover{display:flex;flex-direction:column;min-height:255mm}
  .cover-top{display:flex;align-items:center;gap:9px;font-size:12.5px;color:var(--pine);letter-spacing:.04em}
  .cover-top .cn{font-weight:600}
  .cover-rule{height:1px;background:var(--line);margin:14px 0 0}
  .cover-mid{margin-top:52mm}
  .cover-kicker{font-size:11.5px;letter-spacing:.22em;color:var(--ink-3);text-transform:uppercase}
  .cover-title{font-family:var(--serif);font-size:36px;line-height:1.28;margin:12px 0 0;letter-spacing:.01em}
  .cover-sub{color:var(--ink-2);font-size:14px;margin-top:10px}
  .cover-meta{margin-top:26mm;border-top:1px solid var(--line)}
  .cover-meta table{width:100%;border-collapse:collapse}
  .cover-meta th,.cover-meta td{padding:8px 0;border-bottom:1px solid var(--line-2);text-align:left;vertical-align:top}
  .cover-meta th{width:86px;color:var(--ink-3);font-weight:400;font-size:11.5px}
  .cover-meta td{font-family:var(--mono);font-size:11.5px;word-break:break-all}
  .cover-foot{margin-top:auto;padding-top:14px;display:flex;justify-content:space-between;color:var(--ink-3);font-size:11px}

  /* ---------- 正文结构 ---------- */
  section{page-break-inside:auto}
  h2{font-family:var(--serif);font-size:17px;margin:0 0 10px;padding-bottom:7px;border-bottom:1px solid var(--line);
     display:flex;align-items:baseline;gap:9px}
  h2 .no{font-family:var(--mono);font-size:11px;color:var(--ink-3);letter-spacing:.08em}
  h2 .en{font-family:var(--mono);font-size:10px;color:var(--ink-3);letter-spacing:.14em;text-transform:uppercase;font-weight:400}
  section.body{margin-top:12mm}
  p{margin:8px 0}
  .muted{color:var(--ink-3)}

  /* 摘要 */
  .verdict{border-left:3px solid var(--pine);background:#F7F8F4;padding:12px 14px;margin:10px 0 16px}
  .verdict .t{font-size:11px;letter-spacing:.14em;color:var(--pine);margin-bottom:5px}
  .verdict p{margin:0;color:var(--ink-2)}
  .kpi{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--line);border:1px solid var(--line);margin:14px 0 10px}
  .kpi div{background:var(--surface);padding:12px 14px}
  .kpi .n{font-family:var(--mono);font-size:24px;line-height:1.1}
  .kpi .l{color:var(--ink-3);font-size:11px;margin-top:4px}
  .kpi div.sev-h .n{color:var(--h)} .kpi div.sev-m .n{color:var(--m)}
  .kpi div.sev-l .n{color:var(--l)} .kpi div.sev-i .n{color:var(--i)}
  .bars{margin:12px 0 4px}
  .bar-row{display:grid;grid-template-columns:44px 1fr 34px 42px;align-items:center;gap:10px;margin:5px 0}
  .bar-k{font-size:11.5px}
  .bar-track{height:7px;background:var(--line-2);border-radius:2px;overflow:hidden}
  .bar-fill{display:block;height:100%;background:var(--i)}
  .bar-n{font-family:var(--mono);font-size:12px;text-align:right}
  .bar-p{font-family:var(--mono);font-size:11px;color:var(--ink-3);text-align:right}
  .sev-bg-h{background:var(--h)} .sev-bg-m{background:var(--m)}
  .sev-bg-l{background:var(--l)} .sev-bg-i{background:var(--i)}

  /* 方法 */
  .method{width:100%;border-collapse:collapse;margin-top:6px}
  .method th{width:82px;text-align:left;vertical-align:top;padding:9px 0;color:var(--ink-3);font-weight:400;
    border-top:1px solid var(--line-2);font-size:11.5px}
  .method td{padding:9px 0;border-top:1px solid var(--line-2);color:var(--ink-2);vertical-align:top}

  /* 明细表 */
  table.findings{width:100%;border-collapse:collapse;margin-top:6px}
  table.findings th{background:#F7F8F4;color:var(--ink-2);font-weight:600;font-size:11.5px;
    border-bottom:1px solid var(--line);padding:8px 9px;text-align:left}
  table.findings td{border-bottom:1px solid var(--line-2);padding:8px 9px;vertical-align:top}
  table.findings tr{page-break-inside:avoid}
  .c-id{width:56px}.c-sev{width:60px}.c-loc{width:32%}
  .mono{font-family:var(--mono);font-size:10.8px}
  .loc{color:var(--ink-3);word-break:break-all;font-size:10.5px}
  .sev{font-weight:600;white-space:nowrap;font-size:11.5px}
  .sev-h{color:var(--h)} .sev-m{color:var(--m)} .sev-l{color:var(--l)} .sev-i{color:var(--i)}

  /* 附录 */
  pre.raw{background:#F7F8F4;border:1px solid var(--line-2);border-radius:3px;padding:11px;
    font-family:var(--mono);font-size:10px;line-height:1.55;color:var(--ink-2);
    max-height:150mm;overflow:auto;white-space:pre-wrap;word-break:break-all}
  .note{font-size:11px;color:var(--ink-3);margin-top:6px}

  /* 页脚 */
  .doc-foot{margin-top:12mm;border-top:1px solid var(--line);padding-top:8px;display:flex;justify-content:space-between;
    color:var(--ink-3);font-size:10.5px}

  @media print{
    body{background:#fff}
    .sheet{width:auto;min-height:0;margin:0;padding:0;box-shadow:none}
    .cover{min-height:240mm}
    section.body{margin-top:9mm}
    @page{size:A4;margin:18mm 16mm 16mm}
    h2{page-break-after:avoid}
    .verdict,.kpi,.bars,.method{page-break-inside:avoid}
    pre.raw{max-height:none;overflow:visible}
  }
</style></head>
<body>
<div class="sheet">

  <div class="cover">
    <div class="cover-top">${brand(20)}<span class="cn">5Do AI 安全综合评估平台</span></div>
    <div class="cover-rule"></div>
    <div class="cover-mid">
      <div class="cover-kicker">Security Assessment Report</div>
      <h1 class="cover-title">${esc(title)}</h1>
      <div class="cover-sub">${esc(meta.label)}（${esc(input.taskType)}）</div>
    </div>
    <div class="cover-meta">
      <table>
        <tr><th>报告编号</th><td>${esc(reportNo)}</td></tr>
        <tr><th>评估目标</th><td>${esc(input.target || '—')}</td></tr>
        <tr><th>研判模型</th><td>${esc(input.modelId || '—')}</td></tr>
        <tr><th>评估时间</th><td>${esc(started)} — ${esc(completed)}</td></tr>
        <tr><th>任务耗时</th><td>${esc(dur)}</td></tr>
        <tr><th>Session</th><td>${esc(input.sessionId)}</td></tr>
      </table>
    </div>
    <div class="cover-foot">
      <span>生成时间 ${esc(generated)}</span>
      <span>本报告由平台自动生成，结论以证据条目为准</span>
    </div>
  </div>

  <section class="body">
    <h2><span class="no">01</span>摘要 <span class="en">Executive Summary</span></h2>
    <div class="verdict">
      <div class="t">评估结论</div>
      <p>${esc(conclusion)}</p>
    </div>
    <div class="kpi">
      <div class="sev-h"><div class="n">${input.risk ? input.risk.high : '—'}</div><div class="l">高危</div></div>
      <div class="sev-m"><div class="n">${input.risk ? input.risk.medium : '—'}</div><div class="l">中危</div></div>
      <div class="sev-l"><div class="n">${input.risk ? input.risk.low : '—'}</div><div class="l">低危</div></div>
      <div class="sev-i"><div class="n">${input.risk ? input.risk.info : '—'}</div><div class="l">信息</div></div>
    </div>
    <div class="bars">${riskBars(input.risk)}</div>
  </section>

  <section class="body">
    <h2><span class="no">02</span>范围与方法 <span class="en">Scope &amp; Method</span></h2>
    <table class="method">
      <tr><th>评估范围</th><td>${esc(method.scope)}</td></tr>
      <tr><th>执行引擎</th><td>${esc(method.engine)}</td></tr>
      <tr><th>结果口径</th><td>${esc(method.read)}</td></tr>
    </table>
    <p class="note">评估在授权范围内执行，仅针对任务中指定的目标；平台记录的状态、耗时与条目计数构成报告的数据基础。</p>
  </section>

  <section class="body">
    <h2><span class="no">03</span>风险明细 <span class="en">Findings</span></h2>
    ${findingsHtml}
  </section>

  <section class="body">
    <h2><span class="no">04</span>附录 · 原始结果 <span class="en">Appendix</span></h2>
    <pre class="raw">${rawText || '{}'}</pre>
    <p class="note">原始结果为任务结果事件的结构化导出，用于复核与二次分析；篇幅上限 60000 字符。</p>
  </section>

  <div class="doc-foot">
    <span>${brand(11)} 5Do AI 安全综合评估平台</span>
    <span>${esc(reportNo)} · 自动生成于 ${esc(generated)}</span>
  </div>

</div>
</body></html>`;
}
