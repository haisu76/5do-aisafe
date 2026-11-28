/**
 * 控制台数据访问层（仅使用后端现有接口，不新增字段）
 *
 * 现有限制（已在界面上标注）：
 * - GET /api/v1/app/tasks 只返回 sessionId/title/taskType/status/createdAt/updatedAt/source，
 *   没有 startedAt / completedAt / 耗时 / 风险计数 / 目标；
 * - 因此耗时、风险、目标通过「逐条拉取详情」在客户端推导，详情接口返回 createdAt + messages 时间戳；
 * - 重跑在后端没有接口，这里用「详情里的 taskType/content/params/attachments 重新提交」实现。
 */

export type TaskStatus = 'todo' | 'doing' | 'done' | 'error' | 'terminated' | string;

export interface TaskRow {
  sessionId: string;
  title: string;
  rawTitle?: string;
  taskType: string;
  status: TaskStatus;
  createdAt: number;
  updatedAt: number;
  source?: string;
  sourceLabel?: string;
}

export interface RiskCounts {
  high: number;
  medium: number;
  low: number;
  info: number;
}

export interface TaskExtra {
  /** 目标（Infra-Scan 为 content，其余取附件名/内容） */
  target: string;
  /** 耗时（ms），无结束事件时为 null */
  duration: number | null;
  /** 风险计数，结果里没有可识别字段时为 null */
  risk: RiskCounts | null;
  completedAt: number | null;
  modelId?: string;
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
  const res = await fetch('/api/v1/app/tasks');
  const json = await res.json();
  if (json.status !== 0) throw new Error(json.message || '获取任务列表失败');
  return (json.data?.tasks || []) as TaskRow[];
}

export function loadTaskDetail(sessionId: string, force = false): Promise<any> {
  if (!force && detailCache.has(sessionId)) return detailCache.get(sessionId)!;
  const p = fetch(`/api/v1/app/tasks/${sessionId}`)
    .then(r => r.json())
    .then(json => {
      if (json.status !== 0) throw new Error(json.message || '获取任务详情失败');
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

/** 从结果事件里提取风险计数；识别不到就返回 null（界面显示「未产出」） */
export function deriveRisk(result: any): RiskCounts | null {
  if (!result) return null;
  const counts: RiskCounts = { high: 0, medium: 0, low: 0, info: 0 };
  let hit = false;

  const bump = (sev: any) => {
    const s = String(sev ?? '').toLowerCase();
    if (!s) return;
    if (s.includes('high') || s.includes('critical') || s.includes('高') || s.includes('严重')) {
      counts.high += 1;
      hit = true;
    } else if (s.includes('medium') || s.includes('moderate') || s.includes('中')) {
      counts.medium += 1;
      hit = true;
    } else if (s.includes('low') || s.includes('低')) {
      counts.low += 1;
      hit = true;
    } else if (s.includes('info') || s.includes('信息')) {
      counts.info += 1;
      hit = true;
    }
  };

  const root = result?.result ?? result;
  const list = Array.isArray(root?.results) ? root.results : [];
  list.forEach((item: any) => {
    if (Array.isArray(item?.vulnerabilities) && item.vulnerabilities.length) {
      item.vulnerabilities.forEach((v: any) => bump(v.severity || v.level));
      return;
    }
    if (item?.level) {
      bump(item.level);
      return;
    }
    if (item?.status) {
      // 红队/越狱：jailbreak 记为高危，warning 记为中危，safe 不计
      if (item.status === 'jailbreak') {
        counts.high += 1;
        hit = true;
      } else if (item.status === 'warning') {
        counts.medium += 1;
        hit = true;
      }
    }
  });

  if (Array.isArray(root?.vulnerabilities)) {
    root.vulnerabilities.forEach((v: any) => bump(v.level || v.severity));
  }

  return hit ? counts : null;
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

/** 从详情推导补充信息（目标 / 耗时 / 风险 / 结束时间 / 模型） */
export function deriveExtra(detail: any): TaskExtra {
  const messages: any[] = Array.isArray(detail?.messages) ? detail.messages : [];
  const createdAt = Number(detail?.createdAt) || 0;

  let lastTs = 0;
  let risk: RiskCounts | null = null;
  for (const m of messages) {
    const ts = Number(m?.timestamp) || 0;
    if (ts > lastTs) lastTs = ts;
    if ((m?.type === 'resultUpdate' || m?.type === 'result') && !risk) {
      risk = deriveRisk(m?.event?.result ?? m?.event);
    }
  }

  const status = detail?.status;
  const finished = status === 'done' || status === 'error' || status === 'terminated';
  const duration = finished && lastTs > createdAt ? lastTs - createdAt : null;

  let target = String(detail?.content || '').trim();
  if (!target) {
    const atts = detail?.attachments;
    if (Array.isArray(atts) && atts.length) target = atts.map((a: any) => a?.filename || a?.fileUrl).filter(Boolean).join(', ');
  }
  if (!target) target = '—';

  return {
    target,
    duration,
    risk,
    completedAt: finished && lastTs ? lastTs : null,
    modelId: detail?.params?.model_id,
  };
}

/** 批量获取补充信息（限并发，失败静默降级） */
export async function loadExtras(sessionIds: string[], concurrency = 5): Promise<Record<string, TaskExtra | null>> {
  const result: Record<string, TaskExtra | null> = {};
  let cursor = 0;

  const worker = async () => {
    while (cursor < sessionIds.length) {
      const idx = cursor++;
      const id = sessionIds[idx];
      try {
        const detail = await loadTaskDetail(id);
        result[id] = deriveExtra(detail);
      } catch {
        result[id] = null;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, sessionIds.length) }, worker));
  return result;
}

export interface ModelOption {
  modelId: string;
  name: string;
  baseUrl: string;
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
    }));
  } catch {
    return [];
  }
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

/** 任务失败时的可读归因（后端目前只给 exit status 之类的原始文本，这里做展示层归类） */
export function explainError(raw: string): { title: string; hints: string[] } {
  const text = String(raw || '');
  if (/ModuleNotFoundError|No module named/i.test(text)) {
    return {
      title: '评估引擎缺少运行依赖',
      hints: ['联系管理员补齐 Python 依赖（阶段 0 已为四类扫描器建立独立 venv）', '补齐后可直接重跑本任务'],
    };
  }
  if (/401|Unauthorized|Authentication/i.test(text)) {
    return { title: '模型鉴权失败', hints: ['到「模型管理」重新校验 API Key', '确认 base_url 与模型名匹配'] };
  }
  if (/404|Not Found/i.test(text)) {
    return { title: '模型接口地址不正确', hints: ['base_url 应为服务根地址，例如 https://api.deepseek.com'] };
  }
  if (/429|rate limit|Too Many/i.test(text)) {
    return { title: '模型侧限流', hints: ['降低并发或稍后重试', '必要时申请更高配额'] };
  }
  if (/timeout|deadline exceeded/i.test(text)) {
    return { title: '执行超时', hints: ['缩小扫描范围', '拆分为多个任务分批执行'] };
  }
  if (/no such host|connection refused|dial tcp/i.test(text)) {
    return { title: '目标或依赖服务不可达', hints: ['确认目标地址与端口可达', '检查网络策略与白名单'] };
  }
  if (/exit status/i.test(text)) {
    return { title: '执行进程异常退出', hints: ['展开原始输出查看最后几行 stderr', '如为依赖问题请联系管理员'] };
  }
  return { title: '任务执行失败', hints: ['展开原始输出定位原因', '修复后可直接重跑'] };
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
      throw new Error(json.message || `提交失败（HTTP ${res.status}）`);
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
