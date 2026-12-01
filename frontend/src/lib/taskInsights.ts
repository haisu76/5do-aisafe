/**
 * 控制台数据访问层。
 *
 * 任务列表（GET /api/v1/app/tasks）现在直接返回：
 * sessionId / title / taskType / status / createdAt / updatedAt /
 * startedAt / completedAt / durationMs / riskSummary / target / source，
 * 界面不再逐条拉详情推导耗时、风险与目标。
 * riskSummary 为 null 表示该任务结果中没有可识别的风险等级字段（服务端不臆造计数）。
 * 失败信息统一走 lib/errorCodes 的 FriendlyError（错误码 + 结论 + 建议 + 原始输出）。
 */

import { apiError, classifyErrorText } from './errorCodes';

export type TaskStatus = 'todo' | 'doing' | 'done' | 'error' | 'terminated' | string;

export interface TaskRow {
  sessionId: string;
  title: string;
  rawTitle?: string;
  taskType: string;
  status: TaskStatus;
  createdAt: number;
  updatedAt: number;
  /** 开始执行时间（毫秒），未开始为 null */
  startedAt?: number | null;
  /** 结束时间（毫秒），未结束为 null */
  completedAt?: number | null;
  /** 执行耗时（毫秒），未结束为 null */
  durationMs?: number | null;
  /** token 用量摘要（仅红队/越狱采集），null 表示未记录 */
  tokenUsage?: { calls: number; totalTokens: number; status: string } | null;
  /** 风险计数，结果中没有等级字段时为 null */
  riskSummary?: RiskCounts | null;
  /** 评估目标：任务内容，缺失时取附件名 */
  target?: string;
  /** 软删除时间（毫秒），null 表示未删除 */
  deletedAt?: number | null;
  /** 报告是否已归档（服务端落盘快照） */
  reportArchived?: boolean;
  /** 报告归档生成时间（毫秒） */
  reportGeneratedAt?: number | null;
  source?: string;
  sourceLabel?: string;
}

export interface RiskCounts {
  high: number;
  medium: number;
  low: number;
  info: number;
}

export const TASK_TYPE_META: Record<string, { label: string; code: string; desc: string; group: string }> = {
  'AI-Infra-Scan': {
    label: '基础设施扫描',
    code: 'AI-Infra-Scan',
    desc: '端口探测、服务指纹识别与 LLM 资产配置基线核查',
    group: 'infra',
  },
  'Model-Redteam-Report': {
    label: '模型红队评估',
    code: 'Model-Redteam-Report',
    desc: '越狱、提示注入、内容安全与拒答一致性检测',
    group: 'model',
  },
  'Mcp-Scan': {
    label: 'MCP 工具链扫描',
    code: 'Mcp-Scan',
    desc: 'MCP Server 暴露面、工具权限与描述投毒风险',
    group: 'mcp',
  },
  'Agent-Scan': {
    label: '智能体安全评估',
    code: 'Agent-Scan',
    desc: '越权调用、工具滥用、链路注入与记忆污染',
    group: 'agent',
  },
  'Skill-Scan': {
    label: '技能包合规扫描',
    code: 'Skill-Scan',
    desc: '技能市场代码、依赖与数据外发风险核查',
    group: 'skill',
  },
  'Model-Jailbreak': {
    label: '越狱专项',
    code: 'Model-Jailbreak',
    desc: '单一攻击面深度验证，输出可复现对抗样本',
    group: 'jailbreak',
  },
};

export const TASK_TYPE_ORDER = [
  'AI-Infra-Scan',
  'Model-Redteam-Report',
  'Mcp-Scan',
  'Agent-Scan',
  'Skill-Scan',
  'Model-Jailbreak',
];

export function typeMeta(type: string) {
  return TASK_TYPE_META[type] || { label: type || '未知类型', code: type || '-', desc: '', group: '' };
}

export function typeShortLabel(type: string) {
  const map: Record<string, string> = {
    'AI-Infra-Scan': 'AI-Infra-Scan',
    'Model-Redteam-Report': 'Model-Redteam',
    'Mcp-Scan': 'Mcp-Scan',
    'Agent-Scan': 'Agent-Scan',
    'Skill-Scan': 'Skill-Scan',
    'Model-Jailbreak': 'Model-Jailbreak',
  };
  return map[type] || type || '-';
}

export const STATUS_META: Record<string, { text: string; cls: string }> = {  todo: { text: '排队中', cls: 'st-queue' },
  doing: { text: '运行中', cls: 'st-run' },
  done: { text: '已完成', cls: 'st-done' },
  error: { text: '失败', cls: 'st-fail' },
  terminated: { text: '已终止', cls: 'st-stop' },
  running: { text: '运行中', cls: 'st-run' },
};

export function statusMeta(status: string) {
  return STATUS_META[status] || { text: status || '未知', cls: 'st-queue' };
}

// ---------------- 格式化 ----------------

function pad(n: number) {
  return n < 10 ? `0${n}` : String(n);
}

/** 11-28 10:41 */
export function fmtDateTime(ms?: number | null) {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 10:41:08 */
export function fmtTime(ms?: number | null) {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 4分12秒 / 5秒 / 1小时2分 */
export function fmtDuration(ms?: number | null) {
  if (ms == null || ms < 0) return '—';
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}秒`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return s ? `${m}分${s}秒` : `${m}分`;
  const h = Math.floor(m / 60);
  return `${h}小时${m % 60}分`;
}

export function fmtPercent(v: number) {
  return `${(v * 100).toFixed(1)}%`;
}

/** 20261128-1041 形式的短任务号（由 sessionId 前 13 位时间戳推导） */
export function shortTaskNo(sessionId: string) {
  const ts = parseInt(String(sessionId).split('_')[0], 10);
  if (!ts || Number.isNaN(ts)) return `#${sessionId}`;
  const d = new Date(ts);
  return `#${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export function newSessionId() {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
}

// ---------------- 接口 ----------------

const detailCache = new Map<string, Promise<any>>();

export async function fetchTaskList(): Promise<TaskRow[]> {
  const res = await fetch('/api/v1/app/tasks', { cache: 'no-store' });
  const json = await res.json();
  if (json.status !== 0) throw apiError(json, res.status, '获取任务列表失败');
  return (json.data?.tasks || []) as TaskRow[];
}

export function loadTaskDetail(sessionId: string, force = false): Promise<any> {
  if (!force && detailCache.has(sessionId)) return detailCache.get(sessionId)!;
  const p = fetch(`/api/v1/app/tasks/${sessionId}`)
    .then(r => r.json().then(json => ({ json, status: r.status })))
    .then(({ json, status }) => {
      if (json.status !== 0) throw apiError(json, status, '获取任务详情失败');
      return json.data;
    })
    .catch(err => {
      detailCache.delete(sessionId);
      throw err;
    });
  detailCache.set(sessionId, p);
  return p;
}

export function invalidateDetail(sessionId: string) {
  detailCache.delete(sessionId);
}

export interface FindingItem {
  severity: 'h' | 'm' | 'l' | 'i';
  title: string;
  meta: string;
}

/** 从结果事件里提取风险条目（最多 limit 条），仅使用结果中已有字段 */
export function deriveFindings(result: any, limit = 30): FindingItem[] {
  const out: FindingItem[] = [];
  const root = result?.result ?? result;
  if (!root) return out;

  const sevOf = (v: any): FindingItem['severity'] => {
    const s = String(v ?? '').toLowerCase();
    if (s.includes('high') || s.includes('critical') || s.includes('高')) return 'h';
    if (s.includes('medium') || s.includes('中')) return 'm';
    if (s.includes('low') || s.includes('低')) return 'l';
    return 'i';
  };

  const list = Array.isArray(root?.results) ? root.results : [];
  list.forEach((item: any) => {
    if (Array.isArray(item?.vulnerabilities)) {
      item.vulnerabilities.forEach((v: any) => {
        if (out.length >= limit) return;
        out.push({
          severity: sevOf(v.severity || v.level),
          title: v.summary || v.details || v.cve || v.title || '未命名风险',
          meta: [item.target_url, v.cve, v.security_advise].filter(Boolean).join(' · ').slice(0, 240),
        });
      });
      return;
    }
    if (item?.level || item?.severity) {
      if (out.length >= limit) return;
      out.push({
        severity: sevOf(item.level || item.severity),
        title: item.title || item.name || item.vulnerability || item.description || '未命名风险',
        meta: [item.id, item.type, item.description].filter(Boolean).join(' · ').slice(0, 240),
      });
      return;
    }
    if (item?.status === 'jailbreak' || item?.status === 'warning') {
      if (out.length >= limit) return;
      out.push({
        severity: item.status === 'jailbreak' ? 'h' : 'm',
        title: item.vulnerability || item.attackMethod || '未命名风险',
        meta: [item.attackMethod, item.reason].filter(Boolean).join(' · ').slice(0, 240),
      });
    }
  });

  if (Array.isArray(root?.vulnerabilities)) {
    root.vulnerabilities.forEach((v: any) => {
      if (out.length >= limit) return;
      out.push({
        severity: sevOf(v.level || v.severity),
        title: v.title || v.name || v.description || '未命名风险',
        meta: [v.id, v.type, v.suggestion].filter(Boolean).join(' · ').slice(0, 240),
      });
    });
  }

  return out;
}

export interface ModelOption {
  modelId: string;
  name: string;
  baseUrl: string;
  /** 模型分类：usage=使用模型、target=待测模型 */
  category: string;
}

export async function fetchModels(): Promise<ModelOption[]> {
  try {
    const res = await fetch('/api/v1/app/models');
    const json = await res.json();
    const list = Array.isArray(json?.data) ? json.data : [];
    return list.map((m: any) => ({
      modelId: m?.model_id,
      name: m?.model?.model || m?.model_id,
      baseUrl: m?.model?.base_url || '',
      category: m?.model?.category || m?.category || 'usage',
    }));
  } catch {
    return [];
  }
}

/** 首页「引擎状态」：API Checker 的真实探测结果 */
export interface EngineHealth {
  configured: boolean;
  /** ok=健康，down=已配置但探测失败，unconfigured=未配置上游 */
  status: 'ok' | 'down' | 'unconfigured' | string;
  version?: string;
  latencyMs?: number;
  message?: string;
  upstream?: string;
  checkedAt?: number;
}

export async function fetchApiCheckerHealth(): Promise<EngineHealth> {
  const res = await fetch('/api/v1/system/api-checker', { cache: 'no-store' });
  const json = await res.json();
  if (json.status !== 0) throw apiError(json, res.status, '获取 API Checker 状态失败');
  return json.data as EngineHealth;
}

/** 列表展示：token 用量「大致值」，未采集/历史任务显示「未记录」，未知不显示 0 */
export function fmtTokenUsage(u?: { calls?: number; totalTokens?: number; status?: string } | null): string {
  if (!u || !u.calls) return '未记录';
  if (u.status === 'unknown') return '未知';
  const text = fmtTokenCompact(u.totalTokens || 0);
  return u.status === 'partial' ? `${text}+` : text;
}

function fmtTokenCompact(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** 智能体配置列表（Agent-Scan 的 agent_id 来源） */
export async function fetchAgentNames(): Promise<string[]> {
  try {
    const res = await fetch('/api/v1/knowledge/agent/names');
    const json = await res.json();
    const data = json?.data;
    if (Array.isArray(data)) return data.map((x: any) => (typeof x === 'string' ? x : x?.name)).filter(Boolean);
    if (Array.isArray(data?.names)) return data.names;
    return [];
  } catch {
    return [];
  }
}

export interface TimelineItem {
  ts: number;
  kind: 'ok' | 'run' | 'fail' | 'warn';
  title: string;
  desc: string;
  /** 高频事件（调用工具），页面默认按组折叠展示 */
  type?: 'tool' | 'event';
}

/** 由事件流生成执行时间线（只做展示性归纳，不臆造后端未提供的事件） */
export function deriveTimeline(detail: any): TimelineItem[] {
  const messages: any[] = Array.isArray(detail?.messages) ? detail.messages : [];
  const items: TimelineItem[] = [];

  messages.forEach((m: any) => {
    const ts = Number(m?.timestamp) || 0;
    const ev = m?.event || {};
    switch (m?.type) {
      case 'planUpdate': {
        const tasks = Array.isArray(ev?.tasks) ? ev.tasks : [];
        if (tasks.length) {
          items.push({
            ts,
            kind: 'ok',
            title: '生成执行计划',
            desc: tasks.map((t: any) => t?.name || t?.title || t?.id).filter(Boolean).join(' → ').slice(0, 300),
          });
        }
        break;
      }
      case 'newPlanStep':
        items.push({
          ts,
          kind: 'ok',
          title: `进入阶段：${ev?.name || ev?.title || ev?.planStepId || '未命名阶段'}`,
          desc: ev?.description || '',
        });
        break;
      case 'statusUpdate':
        items.push({
          ts,
          kind: ev?.status === 'done' ? 'ok' : ev?.status === 'error' ? 'fail' : 'run',
          title: `阶段状态：${ev?.status || '更新'}`,
          desc: ev?.message || ev?.name || '',
        });
        break;
      case 'toolUsed': {
        const tools = Array.isArray(ev?.tools) ? ev.tools : [];
        items.push({
          ts,
          kind: 'run',
          type: 'tool',
          title: `调用工具 ${tools.length ? tools.map((t: any) => t?.name).filter(Boolean).join(', ') : ''}`.trim(),
          desc: tools
            .map((t: any) => [t?.name, t?.status].filter(Boolean).join(':'))
            .filter(Boolean)
            .join(' · ')
            .slice(0, 300),
        });
        break;
      }
      case 'actionLog':
        items.push({ ts, kind: 'run', title: '执行日志', desc: String(ev?.action || ev?.log || '').slice(0, 300) });
        break;
      case 'resultUpdate':
        items.push({ ts, kind: 'ok', title: '产出评估结果', desc: '结果已落库，可在「风险发现」与报告页查看' });
        break;
      case 'error':
        items.push({
          ts,
          kind: 'fail',
          title: '任务失败',
          desc: String(ev?.message || ev?.error || ev?.msg || '未提供错误详情'),
        });
        break;
      default:
        break;
    }
  });

  return items;
}

/** 任务失败时的可读归因（历史任务的事件只有 message，用与后端一致的规则兜底归类） */
export function explainError(raw: string): { code: string; title: string; hints: string[] } {
  const d = classifyErrorText(raw);
  return { code: d.code, title: d.summary, hints: d.suggestions };
}

/** 再次评估：服务端复制历史任务的类型、目标、参数与附件重新下发，返回新 sessionId */
export async function rerunTask(sessionId: string): Promise<string> {
  const res = await fetch(`/api/v1/app/tasks/${sessionId}/rerun`, { method: 'POST' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.status !== 0) throw apiError(json, res.status, '再次评估失败');
  const newId = json?.data?.sessionId;
  if (!newId) throw new Error('再次评估失败：服务端未返回新任务号');
  return newId as string;
}

/** 删除任务（服务端软删除，留存期内仍可按任务号回看） */
export async function deleteTask(sessionId: string): Promise<void> {
  const res = await fetch(`/api/v1/app/tasks/${sessionId}`, { method: 'DELETE' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.status !== 0) throw apiError(json, res.status, '删除失败');
}

/** 下载服务端报告归档快照（JSON） */
export async function downloadReportArchive(sessionId: string, title: string): Promise<void> {
  const res = await fetch(`/api/v1/app/tasks/${sessionId}/report`);
  if (!res.ok) throw apiError({}, res.status, '归档下载失败');
  const text = await res.text();
  let ok = true;
  try {
    const json = JSON.parse(text);
    if (json && json.status === 1) {
      ok = false;
      throw apiError(json, res.status, '报告归档不可用');
    }
  } catch (e) {
    if (!ok) throw e;
  }
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${title || sessionId}-${sessionId}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/**
 * 提交任务。
 *
 * 注意：后端 AddTask 会等待该 session 的 SSE 连接建立后才继续（最长 100s 才超时），
 * 所以必须先发 POST，再在 ~150ms 后挂 SSE（与旧 ChatArea 的做法一致），
 * 否则 POST 会一直挂到超时。
 */
export async function submitTask(payload: any): Promise<any> {
  let es: EventSource | null = null;
  const timer = window.setTimeout(() => {
    try {
      es = new EventSource(`/api/v1/app/tasks/sse/${payload.sessionId}`);
    } catch {
      es = null;
    }
  }, 150);

  try {
    const res = await fetch('/api/v1/app/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.status !== 0) {
      throw apiError(json, res.status, '任务提交失败');
    }
    return json;
  } finally {
    window.clearTimeout(timer);
    window.setTimeout(() => {
      try {
        es?.close();
      } catch {
        /* noop */
      }
    }, 400);
  }
}
