/**
 * 数据目录同步：POST 触发 + 轮询 GET 进度。
 *
 * 「执行工作台 → 设置 → 插件管理」与「设置 → 插件与知识库」共用这一套逻辑：
 *   POST /api/v1/system/update-data  触发异步同步（GitHub 默认分支，全部 data/ 子目录）
 *   GET  /api/v1/system/update-data  查询（或轮询）同步状态
 *
 * 后端只允许同时跑一个同步任务；重复触发会直接返回当前进度。
 */
import { apiError, type ErrorWithDetail, type FriendlyError } from './errorCodes';

export interface DataSyncResult {
  /** 本次更新写入的文件数，0 表示已是最新 */
  filesUpdated: number;
  /** 后端返回的最终状态描述 */
  message: string;
}

const POLL_INTERVAL = 2000;
const POLL_TIMEOUT = 5 * 60 * 1000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function timeoutError(lastMessage: string): ErrorWithDetail {
  const detail: FriendlyError = {
    code: 'AIG-9003',
    category: 'timeout',
    summary: '更新数据超时（已等待 5 分钟）',
    suggestions: [
      '同步可能仍在后台执行，稍后刷新页面确认数据是否已更新',
      '若长时间无变化，检查服务器到 GitHub 的网络连通性，或稍后重试',
    ],
    raw: lastMessage || undefined,
  };
  const e = new Error(detail.summary) as ErrorWithDetail;
  e.detail = detail;
  return e;
}

/**
 * 触发并等待一次数据同步完成。
 * 失败时抛出带 detail 的 Error（错误提示组件可直接渲染）。
 */
export async function runDataSync(onProgress?: (message: string) => void): Promise<DataSyncResult> {
  const triggerResp = await fetch('/api/v1/system/update-data', { method: 'POST' });
  const trigger = await triggerResp.json();
  if (trigger.status !== 0) {
    throw apiError(trigger, triggerResp.status, '更新数据失败');
  }

  let status: number = trigger.status;
  let message: string = trigger.message || '';
  let data: any = trigger.data;
  onProgress?.(data?.message || message || '正在同步数据…');

  const startTs = Date.now();
  while (data?.running) {
    if (Date.now() - startTs > POLL_TIMEOUT) {
      throw timeoutError(data?.message || message);
    }
    await sleep(POLL_INTERVAL);
    const pollResp = await fetch('/api/v1/system/update-data');
    const poll = await pollResp.json();
    status = poll.status;
    message = poll.message || message;
    data = poll.data;
    if (data?.running) {
      onProgress?.(data?.message || '正在同步数据…');
    }
  }

  if (!(status === 0 && data?.success !== false)) {
    throw apiError({ message: data?.message || message }, 200, '更新数据失败');
  }

  return {
    filesUpdated: data?.files_updated ?? 0,
    message: data?.message || message,
  };
}
