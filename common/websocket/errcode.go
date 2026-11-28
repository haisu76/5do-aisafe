// Copyright (c) 2024-2026 Tencent Zhuque Lab. All rights reserved.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package websocket

import (
	"net/http"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
)

// ErrorDetail 是面向使用者的统一错误说明：
// 一句话结论（Summary）+ 错误码（Code）+ 可操作建议（Suggestions），
// 原始输出（Raw/Stderr）只作为折叠详情，不直接顶到界面上。
type ErrorDetail struct {
	Code        string   `json:"code"`
	Category    string   `json:"category"`
	Summary     string   `json:"summary"`
	Suggestions []string `json:"suggestions"`
	Raw         string   `json:"raw,omitempty"`
	ExitCode    int      `json:"exitCode,omitempty"`
	Stderr      string   `json:"stderr,omitempty"`
}

// ErrorEventOut 是写入 task_messages 并推送给前端的 error 事件结构。
type ErrorEventOut struct {
	Id          string   `json:"id"`
	Type        string   `json:"type"`
	Timestamp   int64    `json:"timestamp"`
	Message     string   `json:"message"`
	Code        string   `json:"code"`
	Category    string   `json:"category"`
	Summary     string   `json:"summary"`
	Suggestions []string `json:"suggestions"`
	Raw         string   `json:"raw,omitempty"`
	ExitCode    int      `json:"exitCode,omitempty"`
	Stderr      string   `json:"stderr,omitempty"`
}

var pyMissingModuleRe = regexp.MustCompile(`No module named ['"]([^'"]+)['"]`)

// ClassifyError 把原始错误文本归一化为错误码 + 中文结论 + 处理建议。
// raw 为错误消息，stderr 为命令输出尾部（可为空），exitCode 为进程退出码（未知为 0）。
func ClassifyError(raw string, exitCode int, stderr string) ErrorDetail {
	msg := strings.TrimSpace(raw)
	out := strings.TrimSpace(stderr)
	text := msg
	if out != "" {
		text = msg + "\n" + out
	}
	lower := strings.ToLower(text)

	detail := ErrorDetail{Raw: msg, ExitCode: exitCode, Stderr: out}

	switch {
	// 依赖缺失：Python 虚拟环境/模块、解释器、外部命令不存在
	case containsAny(lower,
		"modulenotfounderror", "no module named", "importerror",
		"command not found", "缺少独立 python", "缺少独立python",
		"resolve agent-scan directory", "resolve agent scan directory",
		"resolve mcp-scan directory", "resolve skill-scan directory",
		"unable to locate", "uv: not found",
	) || (strings.Contains(lower, "no such file or directory") &&
		containsAny(lower, "python", "uv")):
		detail.Code = "AIG-3001"
		detail.Category = "dependency"
		if m := pyMissingModuleRe.FindStringSubmatch(text); len(m) > 1 {
			detail.Summary = "评估引擎缺少 Python 依赖：" + m[1]
		} else {
			detail.Summary = "评估引擎的运行依赖缺失"
		}
		detail.Suggestions = []string{
			"联系管理员为对应扫描器补齐虚拟环境依赖（uv sync / pip install -r requirements.txt）",
			"确认 /etc/ai-infra-guard.env 中的解释器路径（*_PYTHON）指向可用 Python",
			"修复后可在任务详情点「再次评估」重跑，无需重新填写参数",
		}

	// 参数校验失败
	case containsAny(lower,
		"参数错误", "invalid parameters", "无效的会话id", "invalid sessionid",
		"is required", "required", "不能为空", "缺少", "请选择",
		"unsupported task type", "unknown task type", "no default model",
		"failed to resolve default model",
	):
		detail.Code = "AIG-4001"
		detail.Category = "validation"
		detail.Summary = "请求参数校验未通过"
		detail.Suggestions = []string{
			"按提示补齐必填项：评估类型、评估目标、研判模型",
			"sessionId 需为 <毫秒时间戳>_<随机串> 格式",
			"修正后重新提交任务",
		}

	// 模型鉴权失败
	case containsAny(lower,
		"401", "unauthorized", "authentication failed", "invalid api key",
		"invalid_api_key", "incorrect api key", "鉴权失败", "token 无效", "token无效",
	):
		detail.Code = "AIG-2001"
		detail.Category = "model"
		detail.Summary = "模型鉴权失败，API Key 或权限不正确"
		detail.Suggestions = []string{
			"到「模型管理」重新填写并校验该模型的 API Key",
			"确认所选模型与服务端账号的可用模型一致",
			"确认 base_url 与供应商匹配（不要带 /v1/chat/completions 等路径）",
		}

	// 模型接口地址/模型名不可用，或任务引用的模型配置不存在
	case containsAny(lower, "404", "not_found_error", "model not found", "模型接口不可用") ||
		(strings.Contains(lower, "模型") && strings.Contains(lower, "不存在")):
		detail.Code = "AIG-2002"
		detail.Category = "model"
		detail.Summary = "模型配置不存在或接口不可用"
		detail.Suggestions = []string{
			"在「模型管理」确认该模型配置存在，并重新选择研判模型",
			"base_url 只填服务根地址，例如 https://api.deepseek.com",
			"确认模型名与供应商提供的一致（区分大小写与版本后缀）",
		}

	// 限流/配额
	case containsAny(lower, "429", "rate limit", "too many requests", "insufficient_quota", "quota exceeded"):
		detail.Code = "AIG-2003"
		detail.Category = "model"
		detail.Summary = "模型侧限流或配额不足"
		detail.Suggestions = []string{
			"降低任务并发或稍后重试",
			"在模型供应商侧提升配额/额度",
		}

	// 目标/依赖服务不可达（放在模型通用错误之前：连接被拒绝时更应提示网络排查）
	case containsAny(lower,
		"no such host", "connection refused", "dial tcp", "network is unreachable",
		"connection reset", "不可达",
	):
		if containsAny(lower, "openai", "llm", "base_url", "api_key", "模型", "chat/completions") {
			detail.Code = "AIG-2004"
			detail.Category = "model"
			detail.Summary = "模型服务不可达"
			detail.Suggestions = []string{
				"确认 base_url 可从服务器访问（curl -v <base_url>）",
				"检查出网代理、防火墙与 DNS 设置",
				"确认模型服务本身处于可用状态",
			}
		} else {
			detail.Code = "AIG-1003"
			detail.Category = "network"
			detail.Summary = "目标或依赖服务不可达"
			detail.Suggestions = []string{
				"确认目标地址与端口可从服务器访问（curl -v <目标>）",
				"检查防火墙、安全组与出网代理设置",
			}
		}

	// 模型/接口调用失败（其余上游错误）
	case containsAny(lower,
		"execution failed", "model call", "模型调用", "openai", "llm", "api error",
		"connection error", "bad gateway", "502", "503", "504", "internal server error",
	):
		detail.Code = "AIG-2004"
		detail.Category = "model"
		detail.Summary = "模型/接口调用失败"
		detail.Suggestions = []string{
			"确认模型服务可用（可在「模型管理」做连通性检查）",
			"展开「原始输出」查看上游返回的错误详情",
			"确认 base_url、API Key、模型名三者匹配后重跑",
		}

	// 任务下发超时：事件通道未建立
	case containsAny(lower, "sse连接建立超时", "sse 连接建立超时", "sse connection timeout"):
		detail.Code = "AIG-1004"
		detail.Category = "task"
		detail.Summary = "任务下发超时：事件通道未建立"
		detail.Suggestions = []string{
			"重新提交任务；若持续失败，检查 Agent 是否在线",
			"确认服务端与 Agent 之间的 WebSocket 连接正常",
		}

	// 超时
	case containsAny(lower, "timeout", "timed out", "deadline exceeded", "超时", "context deadline"):
		detail.Code = "AIG-1002"
		detail.Category = "task"
		detail.Summary = "任务执行超时"
		detail.Suggestions = []string{
			"缩小扫描范围，或拆分为多个任务分批执行",
			"确认目标网络稳定后点「再次评估」",
		}

	// 权限不足
	case containsAny(lower, "无权限", "permission denied", "forbidden", "403"):
		detail.Code = "AIG-5001"
		detail.Category = "auth"
		detail.Summary = "当前账号无权执行该操作"
		detail.Suggestions = []string{
			"确认该任务属于当前账号，或使用有权限的账号操作",
			"如为共享任务，请联系创建人开启分享",
		}

	// 执行进程非零退出（典型：exit status 1）
	case containsAny(lower, "exit status", "signal: killed", "非零退出", "执行进程"):
		detail.Code = "AIG-1001"
		detail.Category = "task"
		detail.Summary = "任务执行进程异常退出"
		detail.Suggestions = []string{
			"展开「原始输出」查看最后几行 stderr 定位失败步骤",
			"修正输入或环境后点「再次评估」重跑",
			"仍无法定位时，把任务号与错误码一并反馈给管理员",
		}

	default:
		detail.Code = "AIG-9001"
		detail.Category = "unknown"
		detail.Summary = "任务执行失败"
		detail.Suggestions = []string{
			"展开「原始输出」查看详细报错",
			"修正后点「再次评估」重跑",
			"无法定位时，把任务号与错误码一并反馈给管理员",
		}
	}

	return detail
}

func containsAny(s string, subs ...string) bool {
	for _, sub := range subs {
		if sub != "" && strings.Contains(s, sub) {
			return true
		}
	}
	return false
}

// normalizeErrorEvent 把 Agent 上报的原始 error 事件补齐为结构化错误事件。
// 老版本 Agent 只上报 message，这里同样能归类（分类依据是 message 文本）。
func normalizeErrorEvent(event interface{}) interface{} {
	var src struct {
		Id        string `json:"id"`
		Type      string `json:"type"`
		Timestamp int64  `json:"timestamp"`
		Message   string `json:"message"`
		Error     string `json:"error"`
		ExitCode  int    `json:"exitCode"`
		Stderr    string `json:"stderr"`
	}
	if _, err := convertToStruct(event, &src); err != nil {
		return event
	}
	msg := strings.TrimSpace(src.Message)
	if msg == "" {
		msg = strings.TrimSpace(src.Error)
	}
	if msg == "" {
		msg = "任务执行失败（未提供错误详情）"
	}

	detail := ClassifyError(msg, src.ExitCode, src.Stderr)
	return ErrorEventOut{
		Id:          src.Id,
		Type:        "error",
		Timestamp:   src.Timestamp,
		Message:     msg,
		Code:        detail.Code,
		Category:    detail.Category,
		Summary:     detail.Summary,
		Suggestions: detail.Suggestions,
		Raw:         detail.Raw,
		ExitCode:    detail.ExitCode,
		Stderr:      detail.Stderr,
	}
}

// failTaskRequest 以统一结构返回任务相关接口的错误：
// status=1 + message（中文结论）+ error（错误码/建议/原始输出）。
func failTaskRequest(c *gin.Context, raw string) {
	detail := ClassifyError(raw, 0, "")
	c.JSON(http.StatusOK, gin.H{
		"status":  1,
		"message": detail.Summary,
		"error":   detail,
		"data":    nil,
	})
}
