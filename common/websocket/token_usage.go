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
//
// Requirement: Any integration or derivative work must explicitly attribute
// Tencent Zhuque Lab (https://github.com/Tencent/AI-Infra-Guard) in its
// documentation or user interface, as detailed in the NOTICE file.

package websocket

import (
	"encoding/json"
	"strings"

	"github.com/Tencent/AI-Infra-Guard/common/agent"
	"trpc.group/trpc-go/trpc-go/log"
)

// tokenUsageTaskTypes 覆盖全部评估任务类型。
// 红队/越狱由 AIG-PromptSecurity 上报；MCP/Skill/Agent 扫描由各自引擎上报；
// AI-Infra-Scan 在 Go 侧累加后上报。引擎没上报的任务保持「未记录」。
var tokenUsageTaskTypes = map[string]bool{
	agent.TaskTypeModelRedteamReport: true,
	agent.TaskTypeModelJailbreak:     true,
	agent.TaskTypeAIInfraScan:        true,
	agent.TaskTypeMcpScan:            true,
	agent.TaskTypeSkillScan:          true,
	agent.TaskTypeAgentScan:          true,
}

// supportsTokenUsage 判断该任务类型是否有 token 统计口径。
func supportsTokenUsage(taskType string) bool {
	return tokenUsageTaskTypes[taskType]
}

// normalizeTokenUsage 从 usageUpdate 事件中取出可落库的用量快照。
// 返回 nil 表示这次事件没有任何可用调用记录（例如引擎尚未调用模型），
// 此时不写库，保持「未记录」语义。
func normalizeTokenUsage(event interface{}) map[string]interface{} {
	root := asMap(event)
	if root == nil {
		raw, err := json.Marshal(event)
		if err != nil {
			return nil
		}
		if err := json.Unmarshal(raw, &root); err != nil {
			return nil
		}
	}
	// 事件外层是 {id,type,timestamp,result:{...}}
	if inner, ok := root["result"]; ok && inner != nil {
		if m := asMap(inner); m != nil {
			root = m
		}
	}
	total := asMap(root["total"])
	if total == nil {
		return nil
	}
	calls, _ := total["calls"].(float64)
	if calls <= 0 {
		return nil
	}
	// 有总量但没有角色分项说明数据结构异常，宁可不落库也不展示残缺数字
	if len(asList(root["roles"])) == 0 {
		return nil
	}
	return map[string]interface{}{
		"roles":      root["roles"],
		"details":    root["details"],
		"total":      root["total"],
		"recordedAt": root["recordedAt"],
	}
}

// persistTokenUsage 把引擎上报的 token 快照写入 sessions.token_usage。
// 引擎每次上报都是累计快照（不是增量），因此直接覆盖即可。
func (tm *TaskManager) persistTokenUsage(sessionID string, event interface{}) {
	payload := normalizeTokenUsage(event)
	if payload == nil {
		return
	}
	data, err := json.Marshal(payload)
	if err != nil {
		log.Errorf("序列化 token 用量失败: sessionId=%s, error=%v", sessionID, err)
		return
	}
	if err := tm.taskStore.UpdateSessionTokenUsage(sessionID, string(data)); err != nil {
		log.Errorf("写入 token 用量失败: sessionId=%s, error=%v", sessionID, err)
	}
}

// summarizeTokenUsage 返回任务列表需要的精简用量；未采集或未记录时返回 nil。
// 列表只需要「大概用量」，分角色明细留给任务详情页。
func summarizeTokenUsage(raw string, taskType string) interface{} {
	if !supportsTokenUsage(taskType) {
		return nil
	}
	payload := asMap(parseStoredTokenUsage(raw))
	if payload == nil {
		return nil
	}
	total := asMap(payload["total"])
	if total == nil {
		return nil
	}
	return map[string]interface{}{
		"calls":       total["calls"],
		"totalTokens": total["totalTokens"],
		"status":      total["status"],
	}
}

// parseStoredTokenUsage 读取落库的 token 快照；空值表示该任务没有记录。
func parseStoredTokenUsage(raw string) interface{} {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var payload map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		return nil
	}
	return payload
}
