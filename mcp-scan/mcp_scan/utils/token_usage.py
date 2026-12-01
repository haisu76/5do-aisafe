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

"""进程内 token 用量累计。

引擎每次模型调用都会把接口返回的 usage 交给本模块累加，任务结束时由
flush_usage 以 usageUpdate 事件上报一次累计快照。拿不到 usage 的调用只记次数，
标记为未知，绝不按文本长度估算。
"""

import threading
import time


def _int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _pick(usage, *keys):
    if not isinstance(usage, dict):
        return None
    for key in keys:
        value = _int(usage.get(key))
        if value is not None:
            return value
    return None


class TokenUsageTracker:
    def __init__(self):
        self._lock = threading.Lock()
        self._roles = {}

    def record(self, role: str, label: str, model: str, usage):
        prompt = _pick(usage, "prompt_tokens", "input_tokens")
        completion = _pick(usage, "completion_tokens", "output_tokens")
        total = _pick(usage, "total_tokens", "total")
        with self._lock:
            item = self._roles.setdefault(
                role,
                {
                    "role": role,
                    "label": label,
                    "models": [],
                    "calls": 0,
                    "promptTokens": 0,
                    "completionTokens": 0,
                    "totalTokens": 0,
                    "unknownCalls": 0,
                },
            )
            if model and model not in item["models"]:
                item["models"].append(model)
            item["calls"] += 1
            if prompt is None and completion is None and total is None:
                item["unknownCalls"] += 1
                return
            item["promptTokens"] += prompt or 0
            item["completionTokens"] += completion or 0
            item["totalTokens"] += total if total is not None else (prompt or 0) + (completion or 0)

    def snapshot(self):
        with self._lock:
            if not self._roles:
                return None
            roles = []
            total_calls = 0
            total_prompt = 0
            total_completion = 0
            total_tokens = 0
            unknown_calls = 0
            for item in self._roles.values():
                status = "known"
                if item["unknownCalls"] >= item["calls"] and item["totalTokens"] == 0:
                    status = "unknown"
                elif item["unknownCalls"] > 0:
                    status = "partial"
                roles.append(
                    {
                        "role": item["role"],
                        "label": item["label"],
                        "models": list(item["models"]),
                        "calls": item["calls"],
                        "promptTokens": item["promptTokens"],
                        "completionTokens": item["completionTokens"],
                        "totalTokens": item["totalTokens"],
                        "status": status,
                    }
                )
                total_calls += item["calls"]
                total_prompt += item["promptTokens"]
                total_completion += item["completionTokens"]
                total_tokens += item["totalTokens"]
                unknown_calls += item["unknownCalls"]
            if unknown_calls >= total_calls and total_tokens == 0:
                total_status = "unknown"
            elif unknown_calls > 0:
                total_status = "partial"
            else:
                total_status = "known"
            return {
                "roles": roles,
                "total": {
                    "calls": total_calls,
                    "promptTokens": total_prompt,
                    "completionTokens": total_completion,
                    "totalTokens": total_tokens,
                    "status": total_status,
                },
                "recordedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            }


tracker = TokenUsageTracker()


def flush_usage(logger):
    """把累计用量作为 usageUpdate 上报；没有调用记录时不上报（保持未记录语义）。"""
    snapshot = tracker.snapshot()
    if not snapshot:
        return
    emit = getattr(logger, "usage_update", None)
    if emit is None:
        return
    emit(snapshot)
