import React from 'react';
import { RiskCounts, statusMeta, typeShortLabel } from '../../lib/taskInsights';

export const StatusBadge: React.FC<{ status: string }> = ({ status }) => {
  const meta = statusMeta(status);
  return <span className={`st ${meta.cls}`}>{meta.text}</span>;
};

/** 列表用风险计数：无数据时明确标注「未产出」而不是显示 0 */
export const RiskChips: React.FC<{ risk?: RiskCounts | null; compact?: boolean }> = ({ risk, compact }) => {
  if (!risk) {
    return (
      <span className="tag tag-dash" title="后端列表接口未返回风险统计，结果中也没有可识别的等级字段">
        未产出
      </span>
    );
  }
  const total = risk.high + risk.medium + risk.low + risk.info;
  if (!total) return <span className="tag tag-dash">无风险项</span>;
  return (
    <span className="risk">
      {risk.high > 0 || !compact ? (
        <span className={`rv rv-h ${risk.high ? '' : 'rv-zero'}`} title="高危">
          <i />
          {risk.high}
        </span>
      ) : null}
      {risk.medium > 0 || !compact ? (
        <span className={`rv rv-m ${risk.medium ? '' : 'rv-zero'}`} title="中危">
          <i />
          {risk.medium}
        </span>
      ) : null}
      {risk.low > 0 || !compact ? (
        <span className={`rv rv-l ${risk.low ? '' : 'rv-zero'}`} title="低危">
          <i />
          {risk.low}
        </span>
      ) : null}
      {risk.info > 0 || !compact ? (
        <span className={`rv rv-i ${risk.info ? '' : 'rv-zero'}`} title="信息">
          <i />
          {risk.info}
        </span>
      ) : null}
    </span>
  );
};

export const TypeTag: React.FC<{ type: string }> = ({ type }) => (
  <span className="tag tag-mono" title={type}>
    {typeShortLabel(type)}
  </span>
);

export const EmptyState: React.FC<{ text: string }> = ({ text }) => <div className="empty">{text}</div>;

export const SkeletonText: React.FC<{ w?: number }> = ({ w = 42 }) => (
  <span className="skeleton" style={{ width: w }} />
);

export const RISK_COLORS = {
  high: 'var(--danger)',
  medium: '#C0801F',
  low: 'var(--low)',
  info: 'var(--ink-4)',
};

export const RiskBars: React.FC<{ risk: RiskCounts }> = ({ risk }) => {
  const total = Math.max(1, risk.high + risk.medium + risk.low + risk.info);
  const pct = (n: number) => `${(n / total) * 100}%`;
  return (
    <>
      <div className="rbar">
        {risk.high > 0 && <i style={{ width: pct(risk.high), background: RISK_COLORS.high }} />}
        {risk.medium > 0 && <i style={{ width: pct(risk.medium), background: RISK_COLORS.medium }} />}
        {risk.low > 0 && <i style={{ width: pct(risk.low), background: RISK_COLORS.low }} />}
        {risk.info > 0 && <i style={{ width: pct(risk.info), background: RISK_COLORS.info }} />}
      </div>
      <div className="rlist">
        {(
          [
            ['高危', risk.high, RISK_COLORS.high],
            ['中危', risk.medium, RISK_COLORS.medium],
            ['低危', risk.low, RISK_COLORS.low],
            ['信息', risk.info, RISK_COLORS.info],
          ] as [string, number, string][]
        ).map(([name, val, color]) => (
          <div className="rlline" key={name}>
            <span className="sw" style={{ background: color }} />
            <span className="nm">{name}</span>
            <span className="vl">{val}</span>
            <span className="pc">{Math.round((val / total) * 100)}%</span>
          </div>
        ))}
      </div>
    </>
  );
};
