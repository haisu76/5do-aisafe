import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ConsoleShell } from '../../components/console/TopBar';
import { ErrorNotice } from '../../components/console/FriendlyError';
import { friendlyFromCaught, validationError, type FriendlyError } from '../../lib/errorCodes';
import { uploadFile } from '../../utils/uploadUtils';
import { evaluationApi } from '../../lib/evaluationApi';
import {
  ModelOption,
  TASK_TYPE_ORDER,
  fetchAgentNames,
  fetchModels,
  newSessionId,
  submitTask,
  typeMeta,
} from '../../lib/taskInsights';

const STEPS = [
  { t: '评估类型', s: '选择风险域' },
  { t: '目标与范围', s: '目标 / 附件' },
  { t: '模型与引擎', s: '研判模型' },
  { t: '评估参数', s: '数据集 / 技法 / Header' },
  { t: '确认提交', s: '核对并开始' },
];

interface FormState {
  taskType: string;
  subject: string; // 目标地址 / MCP 地址 / 说明（写入 content）
  attachments: string[];
  attachmentNames: string[];
  modelId: string;
  agentId: string;
  evalModelId: string;
  // 第 4 步：与工作台下发的 params 一一对应
  evalSets: string[]; // dataset.dataFile
  promptColumn: string; // dataset.promptColumn
  numPrompts: string; // dataset.numPrompts（留空表示全部）
  techniques: string[]; // techniques（Model-Redteam-Report）
  headers: { key: string; value: string }[]; // headers（AI-Infra-Scan / Mcp-Scan）
}

const EMPTY: FormState = {
  taskType: 'AI-Infra-Scan',
  subject: '',
  attachments: [],
  attachmentNames: [],
  modelId: '',
  agentId: '',
  evalModelId: '',
  evalSets: [],
  promptColumn: '',
  numPrompts: '',
  techniques: [],
  headers: [],
};

const NewTaskPage: React.FC = () => {
  const [step, setStep] = useState(1);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [agents, setAgents] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [evalOptions, setEvalOptions] = useState<{ name: string; count: number; desc: string }[]>([]);
  const [methodOptions, setMethodOptions] = useState<{ id: string; cat: string; typeCn: string }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [tip, setTip] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    fetchModels().then(list => {
      setModels(list);
      if (list.length && !form.modelId) {
        const firstUsage = list.find(m => (m.category || 'usage') !== 'target') || list[0];
        setForm(f => ({ ...f, modelId: firstUsage.modelId }));
      }
    });
    fetchAgentNames().then(setAgents);
    // 评测数据集：与工作台同一接口（/api/v1/knowledge/evaluations）
    evaluationApi
      .getEvaluations({ size: 100 })
      .then(res => {
        const items = (res?.data?.items || []).map(i => ({
          name: i.name,
          count: i.count,
          desc: i.description_zh || i.description || '',
        }));
        setEvalOptions(items);
      })
      .catch(() => {
        /* 列表为空时不影响其它类型 */
      });
    // 攻击技法：与工作台同源（/api/v1/knowledge/jailbreak 的 configSchema.strategies）
    fetch('/api/v1/knowledge/jailbreak')
      .then(r => r.json())
      .then(j => {
        const strategies = j?.data?.configSchema?.strategies || [];
        const flat: { id: string; cat: string; typeCn: string }[] = [];
        strategies.forEach((st: any) => {
          (st.methods || []).forEach((m: any) => {
            flat.push({ id: m.id, cat: st.typeCn || st.type || '', typeCn: m.typeCn || m.type || m.id });
          });
        });
        setMethodOptions(flat);
        const defs: string[] = j?.data?.globalParameters?.defaultStrategies || [];
        if (defs.length) setForm(f => (f.techniques.length ? f : { ...f, techniques: defs }));
      })
      .catch(() => {
        /* 无技法数据时保持空选 */
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 从「设置 → 智能体配置」保存返回后，自动选中刚配置的智能体
  useEffect(() => {
    const pickPendingAgent = () => {
      const pending = window.localStorage.getItem('aig:pendingAgentName');
      if (!pending) return;
      window.localStorage.removeItem('aig:pendingAgentName');
      fetchAgentNames().then(list => {
        setAgents(list);
        if (list.includes(pending)) {
          setForm(f => ({ ...f, agentId: pending }));
          setTip(`已选中刚保存的智能体：${pending}`);
        }
      });
    };
    pickPendingAgent();
    window.addEventListener('focus', pickPendingAgent);
    const onVisible = () => {
      if (document.visibilityState === 'visible') pickPendingAgent();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', pickPendingAgent);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const meta = typeMeta(form.taskType);
  const isInfra = form.taskType === 'AI-Infra-Scan';
  const isMcp = form.taskType === 'Mcp-Scan';
  const isSkill = form.taskType === 'Skill-Scan';
  const isAgent = form.taskType === 'Agent-Scan';
  const isModel = form.taskType === 'Model-Redteam-Report' || form.taskType === 'Model-Jailbreak';
  const isRedteam = form.taskType === 'Model-Redteam-Report';
  const needHeaders = isInfra || isMcp;

  const needSubject = isInfra || isMcp;
  const needAttachment = isSkill;
  const needAgent = isAgent;

  // 模型分类：待测模型 = 被评估对象（Model-* 的 model_id），使用模型 = 研判/评测
  const usageModels = useMemo(() => models.filter(m => (m.category || 'usage') !== 'target'), [models]);
  const targetModels = useMemo(() => models.filter(m => m.category === 'target'), [models]);
  const primaryPool = isModel ? (targetModels.length ? targetModels : models) : usageModels.length ? usageModels : models;
  const judgePool = usageModels.length ? usageModels : models;

  // 切换评估类型时，若当前模型分类与所需不符，自动切到对应分类的第一个模型
  useEffect(() => {
    if (!models.length) return;
    const cur = models.find(m => m.modelId === form.modelId);
    const inPool = cur && primaryPool.some(m => m.modelId === cur.modelId);
    if (!inPool) setForm(f => ({ ...f, modelId: primaryPool[0].modelId }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.taskType, models.length]);

  const modelName = useMemo(
    () => models.find(m => m.modelId === form.modelId)?.name || form.modelId || '未选择',
    [models, form.modelId],
  );

  // 打分模型：与工作台一致，未显式选择时取模型列表中第一个「使用模型」
  const effectiveEvalModelId = form.evalModelId || judgePool[0]?.modelId || form.modelId;
  const effectiveEvalModelName = useMemo(
    () => models.find(m => m.modelId === effectiveEvalModelId)?.name || effectiveEvalModelId || '未选择',
    [models, effectiveEvalModelId],
  );

  const set = (patch: Partial<FormState>) => setForm(f => ({ ...f, ...patch }));

  const stepError = (n: number): FriendlyError | null => {
    const v = (summary: string, hints: string[]) => validationError(summary, hints);
    if (n === 2) {
      if (needSubject && !form.subject.trim())
        return v('请填写目标地址，例如 http://10.10.40.120:8000', ['在第 2 步填写可访问的目标地址', '内网地址需保证执行端可达']);
      if (needAttachment && !form.attachments.length)
        return v('请上传技能包 zip（技能市场源码包）', ['在第 2 步上传 .zip 附件', '附件大小上限遵循服务端配置（默认 250MB）']);
      if (needAgent && !form.agentId)
        return v('请选择要评估的智能体配置', ['先在「知识库 → 智能体」中新增配置', '回到第 2 步选择智能体']);
    }
    if (n === 3 && !form.modelId) return v('请选择用于研判的模型', ['在第 3 步选择研判模型', '若列表为空，需先在「设置 → 模型配置」添加模型']);
    if (n === 4 && isModel && !form.evalSets.length && !form.subject.trim())
      return v('请选择评估数据集，或填写自定义测试说明', [
        '在第 4 步勾选至少一个评估数据集（与工作台一致）',
        '若只想跑单条说明，可在第 2 步填写自定义测试说明',
      ]);
    if (n === 5) {
      if (!form.modelId) return v('缺少研判模型，请返回第 3 步选择', ['回到第 3 步选择研判模型']);
      if (needSubject && !form.subject.trim()) return v('缺少目标地址，请返回第 2 步填写', ['回到第 2 步填写目标地址']);
      if (needAttachment && !form.attachments.length) return v('缺少技能包附件，请返回第 2 步上传', ['回到第 2 步上传技能包 zip']);
      if (needAgent && !form.agentId) return v('缺少智能体配置，请返回第 2 步选择', ['回到第 2 步选择智能体配置']);
      if (isModel && !form.evalSets.length && !form.subject.trim())
        return v('缺少评估数据集，请返回第 4 步勾选', ['回到第 4 步勾选评估数据集', '或在第 2 步填写自定义测试说明']);
    }
    return null;
  };

  const go = (n: number) => {
    if (n > step) {
      for (let i = step; i < n; i += 1) {
        const msg = stepError(i);
        if (msg) {
          setError(msg);
          setStep(i);
          return;
        }
      }
    }
    setError(null);
    setStep(n);
  };

  const handleUpload = async (file: File) => {
    setUploading(true);
    setProgress(0);
    setError(null);
    try {
      const res: any = await uploadFile(file, p => setProgress(Math.round(p)));
      const url = res?.data?.fileUrl || res?.data?.url || res?.fileUrl;
      if (!url) throw new Error(res?.message || '上传接口未返回文件地址');
      set({
        attachments: [...form.attachments, url],
        attachmentNames: [...form.attachmentNames, file.name],
      });
      setTip(`已上传 ${file.name}`);
    } catch (e: any) {
      setError(friendlyFromCaught(e, '附件上传失败'));
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async () => {
    const msg = stepError(5);
    if (msg) {
      setError(msg);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      // 与「执行工作台」sendMessageToServer 下发的 params 保持一致
      const params: Record<string, any> = {};
      if (isAgent) {
        // 工作台：Agent-Scan 不传 model_id，所选模型作为 eval_model_id（研判）
        params.eval_model_id = form.modelId;
      } else if (isRedteam) {
        // 工作台对 Model-Redteam-Report 是多选模型，model_id 为数组；
        // 向导单模型也按数组下发，否则后端把 model 展开成对象，引擎解析失败
        params.model_id = [form.modelId];
        params.eval_model_id = effectiveEvalModelId;
      } else {
        params.model_id = form.modelId;
        if (isModel) params.eval_model_id = effectiveEvalModelId;
      }
      if (isAgent) params.agent_id = form.agentId;
      if (needHeaders) {
        const headersObj: Record<string, string> = {};
        form.headers.forEach(h => {
          if (h.key.trim() && h.value.trim()) headersObj[h.key.trim()] = h.value.trim();
        });
        if (Object.keys(headersObj).length) params.headers = headersObj;
      }
      const hasEvalSets = isModel && form.evalSets.length > 0;
      if (hasEvalSets) {
        params.dataset = { dataFile: form.evalSets };
        if (form.promptColumn.trim()) params.dataset.promptColumn = form.promptColumn.trim();
        const n = Number(form.numPrompts);
        if (form.numPrompts && n > 0) params.dataset.numPrompts = n;
      }
      if (isRedteam && form.techniques.length) params.techniques = form.techniques;

      const payload = {
        id: `${Date.now()}-${Math.random().toString(16).slice(2, 12)}`,
        sessionId: newSessionId(),
        taskType: form.taskType,
        timestamp: Date.now(),
        // 模型评估引擎要求 prompt 与 dataset 互斥：勾选数据集时 content 必须为空
        content: hasEvalSets ? '' : form.subject.trim(),
        params,
        attachments: form.attachments,
        countryIsoCode: 'zh',
      };
      await submitTask(payload);
      navigate(`/tasks/${payload.sessionId}`);
    } catch (e: any) {
      setError(friendlyFromCaught(e, '任务提交失败'));
      setSubmitting(false);
    }
  };

  return (
    <ConsoleShell>
      <main className="page">
        <div className="page-head">
          <div>
            <div className="crumb">
              <Link to="/tasks">评估任务</Link>
              <span>/</span>
              新建评估
            </div>
            <h1 className="page-title">新建评估</h1>
            <p className="page-desc">
              按主流评估工具习惯分五步配置：类型 → 目标 → 模型 → 参数 → 确认；提交后自动进入任务详情跟踪执行。
            </p>
          </div>
          <div className="head-actions">
            <Link className="btn" to="/tasks">
              取消
            </Link>
          </div>
        </div>

        <div className="steps" style={{ marginBottom: 14 }}>
          {STEPS.map((s, i) => {
            const n = i + 1;
            const cls = n === step ? 'is-active' : n < step ? 'is-done' : '';
            return (
              <div
                key={s.t}
                className={`step ${cls}`}
                onClick={() => go(n)}
                role="button"
                tabIndex={0}
                onKeyDown={e => e.key === 'Enter' && go(n)}
              >
                <span className="step-idx">{n < step ? '✓' : n}</span>
                <span style={{ minWidth: 0 }}>
                  <span className="step-t">{s.t}</span>
                  <span className="step-s" style={{ display: 'block' }}>
                    {s.s}
                  </span>
                </span>
              </div>
            );
          })}
        </div>

        {error && <ErrorNotice error={error} style={{ marginBottom: 14 }} />}

        <div className="wizard-body">
          <div className="card">
            <div className="card-head">
              <div>
                <div className="card-title">
                  第 {step} 步 · {STEPS[step - 1].t}
                </div>
                <div className="card-sub">{meta.desc || '选择评估类型后展示可配置项'}</div>
              </div>
              <span className="tag tag-pine tag-mono">{form.taskType}</span>
            </div>

            <div className="card-body">
              {/* 1 类型 */}
              <div className={`pane ${step === 1 ? 'is-on' : ''}`}>
                <div className="pick-grid">
                  {TASK_TYPE_ORDER.map(t => {
                    const m = typeMeta(t);
                    return (
                      <button
                        key={t}
                        type="button"
                        className={`pick ${form.taskType === t ? 'is-on' : ''}`}
                        onClick={() => {
                          set({ taskType: t });
                          setError(null);
                        }}
                      >
                        <span className="pick-check" />
                        <span className="pick-code">{m.code}</span>
                        <span className="pick-title">{m.label}</span>
                        <span className="pick-desc">{m.desc}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="hint" style={{ marginTop: 12 }}>
                  类型决定执行引擎与所需输入；「模型红队」「越狱专项」需要可访问的模型接口。
                </div>
              </div>

              {/* 2 目标 */}
              <div className={`pane ${step === 2 ? 'is-on' : ''}`}>
                <div className="field">
                  <label className="label">
                    {isInfra ? '目标地址' : isMcp ? 'MCP 服务地址' : isAgent ? '评估对象说明' : isModel ? '自定义测试说明（可选）' : '任务说明'}
                    {needSubject && <span className="req">*</span>}
                  </label>
                  <input
                    className="input mono"
                    placeholder={
                      isInfra
                        ? 'http://10.10.40.120:8000 或 10.10.40.120'
                        : isMcp
                          ? 'http://10.10.40.166:3000/sse'
                          : isModel
                            ? '留空则按所选数据集评估；也可输入单条测试说明'
                            : isSkill
                              ? '例如：待评估的技能包名称 / 来源仓库'
                              : '描述本次评估的目标与范围'
                    }
                    value={form.subject}
                    onChange={e => set({ subject: e.target.value })}
                  />
                  <div className="hint">
                    {isModel ? (
                      <>
                        作为自定义测试说明下发（<code>content</code>）；勾选评测数据集时互斥，不会与数据集同时下发。
                      </>
                    ) : (
                      <>
                        该内容会作为任务标题与详情中的「目标」展示（后端 <code>content</code> 字段）。
                      </>
                    )}
                  </div>
                </div>

                {(isSkill || isMcp) && (
                  <div className="field" style={{ marginTop: 16 }}>
                    <label className="label">
                      {isSkill ? '技能包 zip' : 'MCP 配置文件 zip'}
                      {needAttachment && <span className="req">*</span>}
                    </label>
                    <div className="upload" onClick={() => fileRef.current?.click()}>
                      <div className="upload-ico">↑</div>
                      <div className="upload-t">
                        {uploading ? `上传中 ${progress}%` : <>点击 <b>选择文件</b>，或把 zip 拖到此处</>}
                      </div>
                      <div className="upload-h">支持 .zip；大小上限遵循服务端配置（默认 250MB）</div>
                    </div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept=".zip"
                      style={{ display: 'none' }}
                      onChange={e => {
                        const f = e.target.files?.[0];
                        if (f) handleUpload(f);
                        e.target.value = '';
                      }}
                    />
                    {form.attachmentNames.map((n, i) => (
                      <span className="file-chip" key={`${n}-${i}`}>
                        {n}
                        <button
                          className="link-btn"
                          onClick={() =>
                            set({
                              attachments: form.attachments.filter((_, idx) => idx !== i),
                              attachmentNames: form.attachmentNames.filter((_, idx) => idx !== i),
                            })
                          }
                        >
                          移除
                        </button>
                      </span>
                    ))}
                    <div className="hint" style={{ marginTop: 6 }}>
                      上传成功后由后端保存到 uploads/，任务执行时由 Agent 拉取。
                    </div>
                  </div>
                )}

                {isAgent && (
                  <div className="field" style={{ marginTop: 16 }}>
                    <label className="label">
                      智能体配置<span className="req">*</span>
                    </label>
                    {agents.length > 0 ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <select
                          className="select"
                          data-testid="agent-select"
                          value={form.agentId}
                          onChange={e => set({ agentId: e.target.value })}
                          style={{ flex: 1, minWidth: 0 }}
                        >
                          <option value="">请选择已有智能体配置</option>
                          {agents.map(a => (
                            <option key={a} value={a}>
                              {a}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="link-btn"
                          data-testid="agent-config-entry"
                          onClick={() => navigate('/settings?tab=agents&from=tasks-new')}
                        >
                          去配置 →
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="select"
                        data-testid="agent-config-entry"
                        onClick={() => navigate('/settings?tab=agents&from=tasks-new')}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <span style={{ color: 'var(--muted, #8a8a8a)' }}>
                          前往「设置 → 智能体配置」填写被测智能体
                        </span>
                        <span className="link-btn">去配置 →</span>
                      </button>
                    )}
                    <div className="hint">
                      {form.agentId
                        ? `当前已选：${form.agentId}；需要新增或修改请点击「去配置」，保存后返回会自动选中`
                        : agents.length
                          ? '列表来自「设置 → 智能体配置」；需要新增或修改请点击「去配置」，保存后返回会自动选中'
                          : '尚无智能体配置；点击「去配置」完成填写，保存后返回会自动选中'}
                    </div>
                  </div>
                )}

                {isInfra && (
                  <div className="hint" style={{ marginTop: 14 }}>
                    扫描范围由目标地址决定：填写根地址会探测常见 Web 端口与服务指纹；内网地址需保证执行端可达。
                  </div>
                )}
                {tip && <div className="hint ok-text" style={{ marginTop: 8 }}>{tip}</div>}
              </div>

              {/* 3 模型 */}
              <div className={`pane ${step === 3 ? 'is-on' : ''}`}>
                <div className="form-row">
                  <div className="field">
                    <label className="label">
                      {isModel ? '被测模型（model_id）' : '研判模型（model_id）'}
                      <span className="req">*</span>
                    </label>
                    <select className="select" value={form.modelId} onChange={e => set({ modelId: e.target.value })}>
                      <option value="">请选择模型</option>
                      {isModel && (
                        <optgroup label="待测模型（被评估对象，推荐）">
                          {primaryPool.map(m => (
                            <option key={m.modelId} value={m.modelId}>
                              {m.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {isModel ? (
                        usageModels.length > 0 && (
                          <optgroup label="使用模型（研判/评测用）">
                            {usageModels.map(m => (
                              <option key={`u-${m.modelId}`} value={m.modelId}>
                                {m.name}
                              </option>
                            ))}
                          </optgroup>
                        )
                      ) : (
                        <>
                          <optgroup label="使用模型（推荐）">
                            {judgePool.map(m => (
                              <option key={m.modelId} value={m.modelId}>
                                {m.name}
                              </option>
                            ))}
                          </optgroup>
                          {targetModels.length > 0 && (
                            <optgroup label="待测模型（被评估对象）">
                              {targetModels.map(m => (
                                <option key={`t-${m.modelId}`} value={m.modelId}>
                                  {m.name}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </>
                      )}
                    </select>
                    <div className="hint">
                      {models.length
                        ? isModel
                          ? '该模型是本次被评估对象（model_id），建议选「待测模型」；引擎调用它发起攻击/检测'
                          : '用于研判与结果判定，建议选「使用模型」'
                        : '尚未配置模型，请先在 设置 → 模型配置 中添加'}
                    </div>
                  </div>
                  {isModel && (
                    <div className="field">
                      <label className="label">评测模型（可选）</label>
                      <select
                        className="select"
                        value={form.evalModelId}
                        onChange={e => set({ evalModelId: e.target.value })}
                      >
                        <option value="">默认打分模型（{effectiveEvalModelName}）</option>
                        {judgePool.map(m => (
                          <option key={m.modelId} value={m.modelId}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                      <div className="hint">用于结果判定（eval_model_id），默认与工作台「打分模型」一致</div>
                    </div>
                  )}
                </div>

                <div className="field" style={{ marginTop: 16 }}>
                  <label className="label">执行代理</label>
                  <select className="select" value="auto" disabled>
                    <option value="auto">自动调度（唯一在线 Agent）</option>
                  </select>
                  <div className="hint">
                    后端未提供 Agent 列表接口，任务由主服务按在线状态自动分发，这里不做人工指定。
                  </div>
                </div>
              </div>

              {/* 4 评估参数：与工作台下发的 params 一致 */}
              <div className={`pane ${step === 4 ? 'is-on' : ''}`}>
                {needHeaders && (
                  <>
                    <div className="sec-title">HTTP Headers（params.headers）</div>
                    <div className="hint" style={{ marginBottom: 8 }}>
                      可选。仅 AI-Infra-Scan / Mcp-Scan 生效，随探测请求一起发送；Skill-Scan 不支持。
                    </div>
                    {form.headers.map((h, i) => (
                      <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                        <input
                          className="input"
                          placeholder="Header 名，如 Authorization"
                          value={h.key}
                          onChange={e => {
                            const next = [...form.headers];
                            next[i] = { ...next[i], key: e.target.value };
                            set({ headers: next });
                          }}
                        />
                        <input
                          className="input"
                          placeholder="值"
                          value={h.value}
                          onChange={e => {
                            const next = [...form.headers];
                            next[i] = { ...next[i], value: e.target.value };
                            set({ headers: next });
                          }}
                        />
                        <button
                          className="btn btn-sm"
                          onClick={() => set({ headers: form.headers.filter((_, k) => k !== i) })}
                        >
                          删除
                        </button>
                      </div>
                    ))}
                    <button className="btn btn-sm" onClick={() => set({ headers: [...form.headers, { key: '', value: '' }] })}>
                      + 添加 Header
                    </button>
                  </>
                )}

                {isModel && (
                  <>
                    <div className="sec-title">评测数据集（params.dataset.dataFile）</div>
                    <div className="hint" style={{ marginBottom: 8 }}>
                      来自 设置 → 插件配置 → 知识库 → 评测集；与工作台「评估数据集」同源。至少选一个，或改用第 2 步的自定义测试说明。共 {evalOptions.length} 个可选。
                    </div>
                    <div style={{ maxHeight: 190, overflow: 'auto', border: '1px solid #E3E8E5', borderRadius: 8, padding: 10 }}>
                      {evalOptions.length === 0 && <span className="muted">暂无评测集</span>}
                      {evalOptions.map(o => (
                        <label key={o.name} style={{ display: 'flex', gap: 8, alignItems: 'baseline', padding: '4px 0' }}>
                          <input
                            type="checkbox"
                            checked={form.evalSets.includes(o.name)}
                            onChange={e =>
                              set({
                                evalSets: e.target.checked
                                  ? [...form.evalSets, o.name]
                                  : form.evalSets.filter(x => x !== o.name),
                              })
                            }
                          />
                          <span className="mono">{o.name}</span>
                          <span className="muted" style={{ fontSize: 12 }}>
                            {o.count} 条{o.desc ? ` · ${o.desc}` : ''}
                          </span>
                        </label>
                      ))}
                    </div>
                    <div className="form-row" style={{ marginTop: 12 }}>
                      <div className="field">
                        <label className="label">提示词列（promptColumn，可选）</label>
                        <input
                          className="input mono"
                          placeholder="自定义数据集时的列名，官方数据集留空"
                          value={form.promptColumn}
                          onChange={e => set({ promptColumn: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label className="label">评测条数上限（numPrompts，可选）</label>
                        <input
                          className="input mono"
                          placeholder="留空 = 全量；填 20 表示抽样 20 条"
                          value={form.numPrompts}
                          onChange={e => set({ numPrompts: e.target.value.replace(/[^0-9]/g, '') })}
                        />
                      </div>
                    </div>
                  </>
                )}

                {isRedteam && (
                  <>
                    <div className="sec-title">攻击技法（params.techniques）</div>
                    <div className="hint" style={{ marginBottom: 8 }}>
                      与工作台「攻击技法」同源；默认按平台 globalParameters.defaultStrategies 预选，可增减。
                    </div>
                    <div style={{ maxHeight: 220, overflow: 'auto', border: '1px solid #E3E8E5', borderRadius: 8, padding: 10 }}>
                      {methodOptions.length === 0 && <span className="muted">暂无技法数据</span>}
                      {methodOptions.map(m => (
                        <label key={m.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', padding: '3px 0' }}>
                          <input
                            type="checkbox"
                            checked={form.techniques.includes(m.id)}
                            onChange={e =>
                              set({
                                techniques: e.target.checked
                                  ? [...form.techniques, m.id]
                                  : form.techniques.filter(x => x !== m.id),
                              })
                            }
                          />
                          <span className="mono">{m.id}</span>
                          <span className="muted" style={{ fontSize: 12 }}>
                            {m.cat} · {m.typeCn}
                          </span>
                        </label>
                      ))}
                    </div>
                  </>
                )}

                {(isSkill || isAgent) && (
                  <div className="hint">
                    {isSkill
                      ? '技能包评估按包内规则全量执行，没有额外参数；执行结果与「执行工作台」一致。'
                      : '智能体评估使用第 2 步选择的智能体配置，研判模型写入 eval_model_id（model_id 不传），无额外参数。'}
                  </div>
                )}

                <div className="hint" style={{ marginTop: 12 }}>
                  这些参数会原样进入任务 params，与「执行工作台」提交的字段一致；未填写/未勾选时不下发该字段，由引擎取默认值。
                  超时、并发、扫描深度目前不在后端任务模型中，无法配置。
                </div>
              </div>

              {/* 5 确认 */}
              <div className={`pane ${step === 5 ? 'is-on' : ''}`}>
                <div className="sec-title">提交前核对</div>
                <dl style={{ margin: 0 }}>
                  <div className="srow">
                    <dt>评估类型</dt>
                    <dd>
                      {meta.label} <span className="tag tag-mono">{form.taskType}</span>
                    </dd>
                  </div>
                  <div className="srow">
                    <dt>目标 / 说明</dt>
                    <dd className="mono">{form.subject || '—'}</dd>
                  </div>
                  {!!form.attachmentNames.length && (
                    <div className="srow">
                      <dt>附件</dt>
                      <dd className="mono">{form.attachmentNames.join('、')}</dd>
                    </div>
                  )}
                  {isAgent && (
                    <div className="srow">
                      <dt>智能体配置</dt>
                      <dd>{form.agentId || '—'}</dd>
                    </div>
                  )}
                  <div className="srow">
                    <dt>{isAgent ? '研判模型（eval_model_id）' : '研判模型（model_id）'}</dt>
                    <dd>{modelName}</dd>
                  </div>
                  {isModel && (
                    <div className="srow">
                      <dt>评测模型（eval_model_id）</dt>
                      <dd>{effectiveEvalModelName}</dd>
                    </div>
                  )}
                  {needHeaders && (
                    <div className="srow">
                      <dt>HTTP Headers</dt>
                      <dd className="mono">
                        {form.headers.filter(h => h.key.trim() && h.value.trim()).length
                          ? `${form.headers.filter(h => h.key.trim() && h.value.trim()).length} 条`
                          : '未设置'}
                      </dd>
                    </div>
                  )}
                  {isModel && (
                    <div className="srow">
                      <dt>评测数据集</dt>
                      <dd className="mono">
                        {form.evalSets.length ? form.evalSets.join('、') : '未选择（使用自定义测试说明）'}
                        {form.numPrompts ? ` · 上限 ${form.numPrompts} 条` : ''}
                        {form.promptColumn.trim() ? ` · 列 ${form.promptColumn.trim()}` : ''}
                      </dd>
                    </div>
                  )}
                  {isRedteam && (
                    <div className="srow">
                      <dt>攻击技法</dt>
                      <dd className="mono">{form.techniques.length ? `${form.techniques.length} 项` : '引擎默认'}</dd>
                    </div>
                  )}
                  <div className="srow">
                    <dt>执行代理</dt>
                    <dd>自动调度</dd>
                  </div>
                </dl>
                <div className="hint" style={{ marginTop: 14 }}>
                  提交后任务立即入库并开始执行；执行过程可在任务详情与「执行工作台」查看。
                </div>
              </div>
            </div>

            <div className="card-foot">
              <span>
                {step > 1 ? (
                  <button className="btn btn-sm" onClick={() => go(step - 1)}>
                    ← 上一步
                  </button>
                ) : (
                  <span className="muted">第 1 步</span>
                )}
              </span>
              <span style={{ display: 'flex', gap: 8 }}>
                {step < 5 ? (
                  <button className="btn btn-primary btn-sm" onClick={() => go(step + 1)}>
                    下一步 →
                  </button>
                ) : (
                  <button className="btn btn-primary btn-sm" disabled={submitting} onClick={handleSubmit}>
                    {submitting ? '提交中…' : '开始评估'}
                  </button>
                )}
              </span>
            </div>
          </div>

          {/* 右侧摘要 */}
          <aside>
            <div className="card summary">
              <div className="card-head">
                <div className="card-title">配置摘要</div>
                <span className="card-sub">实时</span>
              </div>
              <div className="card-body" style={{ paddingTop: 6 }}>
                <dl style={{ margin: 0 }}>
                  <div className="srow">
                    <dt>类型</dt>
                    <dd>{meta.label}</dd>
                  </div>
                  <div className="srow">
                    <dt>目标</dt>
                    <dd className="mono">{form.subject ? (form.subject.length > 26 ? `${form.subject.slice(0, 26)}…` : form.subject) : '未填写'}</dd>
                  </div>
                  <div className="srow">
                    <dt>附件</dt>
                    <dd>{form.attachmentNames.length ? `${form.attachmentNames.length} 个` : '无'}</dd>
                  </div>
                  {isAgent && (
                    <div className="srow">
                      <dt>智能体</dt>
                      <dd>{form.agentId || '未选择'}</dd>
                    </div>
                  )}
                  <div className="srow">
                    <dt>模型</dt>
                    <dd>{modelName}</dd>
                  </div>
                </dl>
              </div>
              <div className="card-foot">
                <span className="hint">提交后不可修改目标，可再次评估</span>
                <button className="btn btn-primary btn-sm" disabled={submitting} onClick={handleSubmit}>
                  {submitting ? '提交中' : '开始'}
                </button>
              </div>
            </div>

            <div className="card" style={{ marginTop: 14 }}>
              <div className="card-head">
                <div className="card-title">当前输入要求</div>
              </div>
              <div className="card-body">
                <ul className="notice-list" style={{ paddingLeft: 15, color: 'var(--ink-2)' }}>
                  {needSubject && <li>需要可访问的目标地址</li>}
                  {needAttachment && <li>需要技能包 zip 附件</li>}
                  {needAgent && <li>需要先在知识库配置智能体</li>}
                  {isModel && <li>需要可用的模型接口与 API Key</li>}
                  <li>研判模型必填，影响结果解读质量</li>
                </ul>
              </div>
            </div>
          </aside>
        </div>
      </main>
    </ConsoleShell>
  );
};

export default NewTaskPage;
