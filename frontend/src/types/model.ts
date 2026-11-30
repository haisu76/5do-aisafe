export interface Model {
  model: string;
  token: string;
  base_url: string;
  note: string;
  /** 模型分类：usage=使用模型（研判/评测）、target=待测模型（被评估对象） */
  category?: string;
  limit?: number;
  /** 随每次模型请求发送的额外请求头，值在读取接口里是掩码 */
  extra_headers?: Record<string, string>;
  /** 合并进请求体的额外字段，支持 provider.order 这类点号路径 */
  extra_body?: Record<string, unknown>;
}

export interface ModelItem {
  model_id: string;
  model: Model;
  /** 模型分类（顶层，与 model.category 同步） */
  category?: string;
  default?: string[] | string;
  /** 是否为用户显式设置的默认模型 */
  is_default?: boolean;
  /** 落库时间戳（毫秒）；内置 db/model.yaml 模型为 0，不可设为默认 */
  created_at?: number;
}

export interface CreateModelRequest {
  model_id: string;
  model: Model;
}

export interface UpdateModelRequest {
  model: Model;
}

export interface DeleteModelRequest {
  model_ids: string[];
}

export interface ApiResponse<T = any> {
  status?: number;
  code?: number;
  message?: string;
  msg?: string;
  data: T;
} 