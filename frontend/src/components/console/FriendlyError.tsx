import React from 'react';
import type { FriendlyError } from '../../lib/errorCodes';

/**
 * 统一错误提示：一句话结论 + 错误码 + 可操作建议，
 * 原始输出（消息 / stderr）折叠在下方，默认不展开。
 *
 * 任务失败、模型/接口调用失败、依赖缺失、参数校验失败都走这一个组件。
 */
export const ErrorNotice: React.FC<{
  error?: FriendlyError | null;
  style?: React.CSSProperties;
  className?: string;
}> = ({ error, style, className }) => {
  const [open, setOpen] = React.useState(false);
  if (!error) return null;

  const exit = typeof error.exitCode === 'number' && error.exitCode > 0 ? error.exitCode : null;
  const hasRaw = Boolean(error.raw || error.stderr);

  return (
    <div className={`notice ${className || ''}`} style={style} role="alert">
      <div className="notice-title">
        <span className="notice-code">{error.code}</span>
        <span className="notice-summary">{error.summary}</span>
        {exit !== null && <span className="notice-exit">退出码 {exit}</span>}
      </div>
      {!!error.suggestions?.length && (
        <ul className="notice-list">
          {error.suggestions.map((s, i) => (
            <li key={`${s}-${i}`}>{s}</li>
          ))}
        </ul>
      )}
      {hasRaw && (
        <div className="notice-details">
          <button type="button" className="notice-toggle" onClick={() => setOpen(v => !v)} aria-expanded={open}>
            {open ? '收起原始输出' : '展开原始输出（技术详情）'}
          </button>
          {open && (
            <>
              {error.raw && <div className="notice-raw">{error.raw}</div>}
              {error.stderr && (
                <>
                  <div className="notice-raw-label">命令输出（stderr 摘要）</div>
                  <div className="notice-raw">{error.stderr}</div>
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default ErrorNotice;
