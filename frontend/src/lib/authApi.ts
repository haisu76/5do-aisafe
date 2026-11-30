// 账号与登录相关接口（多账号体系）

export interface MeInfo {
  user: string;
  username: string;
  role: string;
  enabled: boolean;
}

export interface UserRow {
  username: string;
  email: string;
  role: string;
  isActive: boolean;
  firstLogin: boolean;
  lastLoginAt: number;
  createdAt: number;
  updatedAt: number;
}

const BASE = '/api/v1';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let body: any = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { message: text || `HTTP ${res.status}` };
  }
  if (!res.ok || body?.status !== 0) {
    throw new Error(body?.message || `请求失败（HTTP ${res.status}）`);
  }
  return body.data as T;
}

let mePromise: Promise<MeInfo> | null = null;

/** 当前登录身份；同一页面内复用同一次请求 */
export function fetchMe(force = false): Promise<MeInfo> {
  if (!mePromise || force) {
    mePromise = request<MeInfo>('/auth/me').catch(err => {
      mePromise = null;
      throw err;
    });
  }
  return mePromise;
}

export function listUsers(): Promise<{ items: UserRow[]; total: number }> {
  return request('/users');
}

export function createUser(input: {
  username: string;
  password: string;
  role: string;
  email?: string;
}): Promise<UserRow> {
  return request('/users', { method: 'POST', body: JSON.stringify(input) });
}

export function updateUser(
  username: string,
  patch: { isActive?: boolean; role?: string; password?: string },
): Promise<UserRow> {
  return request(`/users/${encodeURIComponent(username)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export function changeMyPassword(oldPassword: string, newPassword: string): Promise<void> {
  return request('/auth/password', {
    method: 'POST',
    body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
  });
}

export interface OpLogRow {
  id: number;
  ts: number;
  actor: string;
  role: string;
  action: string;
  target: string;
  result: string;
  detail: string;
  ip: string;
  ua: string;
}

export interface OpLogPage {
  items: OpLogRow[];
  total: number;
  page: number;
  pageSize: number;
  actors: string[];
  actions: string[];
}

export interface OpLogQuery {
  from?: number;
  to?: number;
  actor?: string;
  action?: string;
  result?: string;
  keyword?: string;
  page?: number;
  pageSize?: number;
}

export function listOpLogs(query: OpLogQuery = {}): Promise<OpLogPage> {
  const search = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    search.set(key, String(value));
  });
  const suffix = search.toString();
  return request(`/oplogs${suffix ? `?${suffix}` : ''}`);
}

export interface IpWhitelistInfo {
  items: string[];
  currentIp: string;
  loopbackAlwaysAllowed: boolean;
}

/** 读取登录 IP 白名单（仅管理员） */
export function fetchIpWhitelist(): Promise<IpWhitelistInfo> {
  return request('/security/ip-whitelist');
}

/** 保存登录 IP 白名单；空数组表示允许全部来源（仅管理员） */
export function saveIpWhitelist(items: string[]): Promise<IpWhitelistInfo> {
  return request('/security/ip-whitelist', { method: 'PUT', body: JSON.stringify({ items }) });
}
