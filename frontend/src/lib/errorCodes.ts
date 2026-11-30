/**
 * 统一错误模型：错误码 + 一句话结论 + 可操作建议 + 折叠原始输出。
 *
 * 后端在 error 事件与任务接口里已经给出 code/summary/suggestions/exitCode/stderr，
 * 前端直接透传；对历史任务（老事件只有 message）与网络异常，用本地同一套规则归类，
 * 保证界面呈现方式一致。
 */

export interface FriendlyError {
  code: string;
  category?: string;
  summary: string;
  suggestions: string[];
  /** 原始错误消息（折叠展示） */
  raw?: string;
  /** 命令输出尾部 / stderr 摘要（折叠展示） */
  stderr?: string;
  /** 进程退出码，未知为 0/undefined */
  exitCode?: number;
}

/** Error 上挂载结构化错误，便于 catch 后直接渲染 */
export interface ErrorWithDetail extends Error {
  detail?: FriendlyError;
}

/** 本地归类（历史事件、网络错误与后端未覆盖的场景） */
export function classifyErrorText(raw: string, fallbackSummary = '操作失败'): FriendlyError {
  const text = String(raw || '');
  const lower = text.toLowerCase();

  if (
    /modulenotfounderror|no module named|importerror|command not found|缺少独立 ?python|unable to locate|no such file or directory/i.test(
      text,
    ) &&
    /python|uv|venv|module|模块|scanner|no such file/i.test(lower)
  ) {
    const m = text.match(/No module named ['"]([^'"]+)['"]/);
    return {
      code: 'AIG-3001',
      category: 'dependency',
      summary: m ? `评估引擎缺少 Python 依赖：${m[1]}` : '评估引擎的运行依赖缺失',
      suggestions: [
        '联系管理员为对应扫描器补齐虚拟环境依赖（uv sync / pip install -r requirements.txt）',
        '确认服务端解释器路径配置正确',
        '修复后点「再次评估」重跑，无需重新填写参数',
      ],
      raw: text,
    };
  }
  if (/参数错误|invalid parameters|无效的会话id|is required|不能为空|请选择|缺少|no default model/i.test(text)) {
    return {
      code: 'AIG-4001',
      category: 'validation',
      summary: '请求参数校验未通过',
      suggestions: ['按提示补齐必填项：评估类型、评估目标、研判模型', '修正后重新提交任务'],
      raw: text,
    };
  }
  if (/401|unauthorized|authentication failed|invalid api key|invalid_api_key|鉴权失败/i.test(text)) {
    return {
      code: 'AIG-2001',
      category: 'model',
      summary: '模型鉴权失败，API Key 或权限不正确',
      suggestions: ['到「设置 → 模型配置」重新填写并校验该模型的 API Key', '确认 base_url 与供应商匹配'],
      raw: text,
    };
  }
  if (/404|not_found_error|model not found|模型接口不可用/i.test(text) || (/模型/.test(text) && /不存在/.test(text))) {
    return {
      code: 'AIG-2002',
      category: 'model',
      summary: '模型配置不存在或接口不可用',
      suggestions: ['在「设置 → 模型配置」确认该模型配置存在，并重新选择研判模型', 'base_url 只填服务根地址，例如 https://api.deepseek.com'],
      raw: text,
    };
  }
  if (/429|rate limit|too many requests|insufficient_quota|quota exceeded/i.test(text)) {
    return {
      code: 'AIG-2003',
      category: 'model',
      summary: '模型侧限流或配额不足',
      suggestions: ['降低并发或稍后重试', '在模型供应商侧提升配额'],
      raw: text,
    };
  }
  if (/execution failed|模型调用|llm|openai|bad gateway|50[234]/i.test(text)) {
    return {
      code: 'AIG-2004',
      category: 'model',
      summary: '模型/接口调用失败',
      suggestions: ['确认模型服务可用', '展开原始输出查看上游返回的错误详情'],
      raw: text,
    };
  }
  if (/timeout|timed out|deadline exceeded|超时/i.test(text)) {
    return {
      code: 'AIG-1002',
      category: 'task',
      summary: '任务执行超时',
      suggestions: ['缩小扫描范围或拆分任务', '确认目标网络稳定后重跑'],
      raw: text,
    };
  }
  if (/no such host|connection refused|dial tcp|network is unreachable|connection reset|不可达/i.test(text)) {
    if (/openai|llm|base_url|api_key|模型|chat\/completions/i.test(text)) {
      return {
        code: 'AIG-2004',
        category: 'model',
        summary: '模型服务不可达',
        suggestions: ['确认 base_url 可从服务器访问', '检查出网代理、防火墙与 DNS 设置'],
        raw: text,
      };
    }
    return {
      code: 'AIG-1003',
      category: 'network',
      summary: '目标或依赖服务不可达',
      suggestions: ['确认目标地址与端口可从服务器访问', '检查防火墙、安全组与出网代理'],
      raw: text,
    };
  }
  if (/exit status|signal: killed|非零退出|执行进程/i.test(text)) {
    return {
      code: 'AIG-1001',
      category: 'task',
      summary: '任务执行进程异常退出',
      suggestions: ['展开原始输出查看最后几行 stderr 定位失败步骤', '修正后点「再次评估」重跑'],
      raw: text,
    };
  }

  return {
    code: 'AIG-9001',
    category: 'unknown',
    summary: fallbackSummary,
    suggestions: ['展开原始输出查看详细报错', '修正后重试，或把错误码反馈给管理员'],
    raw: text || undefined,
  };
}

/** 后端返回的结构化错误 → FriendlyError（缺失时按 message 本地归类） */
export function friendlyFromApi(json: any, httpStatus: number, fallbackSummary: string): FriendlyError {
  const err = json?.error;
  if (err && typeof err === 'object' && err.code && err.summary) {
    return {
      code: String(err.code),
      category: err.category,
      summary: String(err.summary),
      suggestions: Array.isArray(err.suggestions) ? err.suggestions.map(String) : [],
      raw: err.raw || undefined,
      stderr: err.stderr || undefined,
      exitCode: typeof err.exitCode === 'number' ? err.exitCode : undefined,
    };
  }
  const msg = String(json?.message || '');
  if (msg) return classifyErrorText(msg, fallbackSummary);
  return {
    code: 'AIG-9001',
    category: 'unknown',
    summary: `${fallbackSummary}（HTTP ${httpStatus || '?'}）`,
    suggestions: ['稍后重试；若持续失败请联系管理员'],
  };
}

/** 构造一个带结构化 detail 的 Error，供 catch 处直接取用 */
export function apiError(json: any, httpStatus: number, fallbackSummary: string): ErrorWithDetail {
  const detail = friendlyFromApi(json, httpStatus, fallbackSummary);
  const e = new Error(detail.summary) as ErrorWithDetail;
  e.detail = detail;
  return e;
}

/** 任意异常 → FriendlyError */
export function friendlyFromCaught(e: any, fallbackSummary = '操作失败'): FriendlyError {
  if (e?.detail?.code) return e.detail as FriendlyError;
  const msg = String(e?.message || e || '').trim();
  if (!msg) {
    return {
      code: 'AIG-9001',
      category: 'unknown',
      summary: fallbackSummary,
      suggestions: ['稍后重试；若持续失败请联系管理员'],
    };
  }
  return classifyErrorText(msg, fallbackSummary);
}

/** 前端本地校验失败的统一结构 */
export function validationError(summary: string, suggestions: string[]): FriendlyError {
  return { code: 'AIG-4001', category: 'validation', summary, suggestions };
}

/** 后端 error 事件 → FriendlyError（字段不全是兼容历史任务） */
export function friendlyFromEvent(ev: any): FriendlyError | null {
  if (!ev) return null;
  if (ev.code && ev.summary) {
    return {
      code: String(ev.code),
      category: ev.category,
      summary: String(ev.summary),
      suggestions: Array.isArray(ev.suggestions) ? ev.suggestions.map(String) : [],
      raw: ev.raw || String(ev.message || '') || undefined,
      stderr: ev.stderr || undefined,
      exitCode: typeof ev.exitCode === 'number' ? ev.exitCode : undefined,
    };
  }
  const raw = String(ev.message || ev.error || ev.msg || '');
  if (!raw) return null;
  const detail = classifyErrorText(raw);
  return { ...detail, exitCode: typeof ev.exitCode === 'number' && ev.exitCode ? ev.exitCode : undefined };
}
