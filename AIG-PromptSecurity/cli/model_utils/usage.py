# Copyright (c) 2024-2026 Tencent Zhuque Lab. All rights reserved.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
#
# Requirement: Any integration or derivative work must explicitly attribute
# Tencent Zhuque Lab (https://github.com/Tencent/AI-Infra-Guard) in its
# documentation or user interface, as detailed in the NOTICE file.

"""任务级 token 用量统计。

引擎以「一条任务 = 一个 python 进程」的方式运行（Go 侧为每次任务拉起一次
cli_run.py），所以这里用进程级累加器即可，无需跨进程通信。

口径：
- 只统计模型接口真实返回的 usage；目标端不返回 usage 时只累加调用次数，
  并把该角色标记为 unknown/partial，绝不按字符数或次数估算 token。
- 角色固定为 simulator（仿真模型 / 攻击生成）、target（被测模型）、
  evaluator（评测模型），同一角色下按模型名再分项（被测模型常配置多个）。
"""

import threading
import time

ROLE_SIMULATOR = "simulator"
ROLE_TARGET = "target"
ROLE_EVALUATOR = "evaluator"

ROLE_LABELS = {
    ROLE_SIMULATOR: "仿真模型（攻击生成）",
    ROLE_TARGET: "被测模型",
    ROLE_EVALUATOR: "评测模型",
}

# 事件节流：引擎一次任务可能有上千次模型调用，逐次上报会把 stdout 打满
EMIT_INTERVAL_SECONDS = 3.0

_lock = threading.Lock()
_emit_lock = threading.Lock()
_buckets = {}
_emitter = None
_last_emit = 0.0


def _new_bucket():
    return {
        "calls": 0,
        "usageCalls": 0,
        "promptTokens": 0,
        "completionTokens": 0,
        "totalTokens": 0,
    }


def _usage_value(usage, name):
    if usage is None:
        return None
    if isinstance(usage, dict):
        raw = usage.get(name)
    else:
        raw = getattr(usage, name, None)
    if raw is None:
        return None
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None
    return value if value >= 0 else None


def register_emitter(fn):
    """注册上报回调；回调收到 snapshot() 结构，异常会被吞掉不影响任务。"""
    global _emitter
    _emitter = fn


def record_usage(role: str, model: str, usage) -> None:
    """记录一次模型调用。

    usage 为接口返回对象（或等价的 dict）；为空表示该端没有返回 usage。
    """
    role = (role or "unknown").strip() or "unknown"
    model = (model or "").strip()

    prompt = _usage_value(usage, "prompt_tokens")
    completion = _usage_value(usage, "completion_tokens")
    total = _usage_value(usage, "total_tokens")
    if total is None and (prompt is not None or completion is not None):
        total = (prompt or 0) + (completion or 0)
    # 有的网关会返回全 0 的 usage，等价于没有返回，不能当成「消耗 0 token」
    has_usage = bool(total and total > 0)

    with _lock:
        bucket = _buckets.get((role, model))
        if bucket is None:
            bucket = _new_bucket()
            _buckets[(role, model)] = bucket
        bucket["calls"] += 1
        if has_usage:
            bucket["usageCalls"] += 1
            bucket["promptTokens"] += prompt or 0
            bucket["completionTokens"] += completion or 0
            bucket["totalTokens"] += total or 0

    maybe_emit()


def _role_status(calls: int, usage_calls: int) -> str:
    if calls <= 0:
        return "unknown"
    if usage_calls <= 0:
        return "unknown"
    if usage_calls < calls:
        return "partial"
    return "known"


def snapshot() -> dict:
    """导出当前累计快照（按角色聚合 + 每个模型一行明细）。"""
    with _lock:
        roles = {}
        details = []
        for (role, model), bucket in sorted(_buckets.items()):
            calls = bucket["calls"]
            usage_calls = bucket["usageCalls"]
            item = {
                "role": role,
                "model": model,
                "calls": calls,
                "usageCalls": usage_calls,
                "promptTokens": bucket["promptTokens"],
                "completionTokens": bucket["completionTokens"],
                "totalTokens": bucket["totalTokens"],
                "status": _role_status(calls, usage_calls),
            }
            details.append(item)
            agg = roles.get(role)
            if agg is None:
                agg = {
                    "role": role,
                    "label": ROLE_LABELS.get(role, role),
                    "models": [],
                    "calls": 0,
                    "usageCalls": 0,
                    "promptTokens": 0,
                    "completionTokens": 0,
                    "totalTokens": 0,
                }
                roles[role] = agg
            agg["models"].append(model)
            agg["calls"] += calls
            agg["usageCalls"] += usage_calls
            agg["promptTokens"] += bucket["promptTokens"]
            agg["completionTokens"] += bucket["completionTokens"]
            agg["totalTokens"] += bucket["totalTokens"]

    for agg in roles.values():
        agg["status"] = _role_status(agg["calls"], agg["usageCalls"])
        agg["models"] = sorted({m for m in agg["models"] if m})

    role_list = sorted(roles.values(), key=lambda r: (r["role"] not in ROLE_LABELS, r["role"]))
    total = {
        "calls": sum(r["calls"] for r in role_list),
        "usageCalls": sum(r["usageCalls"] for r in role_list),
        "promptTokens": sum(r["promptTokens"] for r in role_list),
        "completionTokens": sum(r["completionTokens"] for r in role_list),
        "totalTokens": sum(r["totalTokens"] for r in role_list),
        "status": "unknown",
    }
    if total["calls"] > 0:
        if total["usageCalls"] >= total["calls"]:
            total["status"] = "known"
        elif total["usageCalls"] > 0:
            total["status"] = "partial"

    return {
        "roles": role_list,
        "details": details,
        "total": total,
        "recordedAt": int(time.time() * 1000),
    }


def maybe_emit(force: bool = False) -> None:
    """按节流间隔上报快照；force=True 时立即上报（任务结束时调用）。"""
    global _last_emit
    emitter = _emitter
    if emitter is None:
        return
    now = time.monotonic()
    with _emit_lock:
        if not force and (now - _last_emit) < EMIT_INTERVAL_SECONDS:
            return
        _last_emit = now
    try:
        emitter(snapshot())
    except Exception:
        # 统计失败不能影响评估任务本身
        pass


def reset() -> None:
    """清空累加器（仅测试使用）。"""
    global _last_emit
    with _lock:
        _buckets.clear()
    _last_emit = 0.0
