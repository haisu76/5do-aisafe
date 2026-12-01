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
	"fmt"
	"strings"

	"trpc.group/trpc-go/trpc-go/log"
)

// RiskSummary 任务终态的风险计数汇总。
// Recognized 为 false 表示结果里没有任何可识别的等级字段（该任务类型的输出结构不含风险等级），
// 此时接口返回 riskSummary: null，界面不做推断。
type RiskSummary struct {
	High       int  `json:"high"`
	Medium     int  `json:"medium"`
	Low        int  `json:"low"`
	Info       int  `json:"info"`
	Recognized bool `json:"recognized"`
}

// riskSeverityText 把任意值转成小写字符串，用于等级匹配
func riskSeverityText(v interface{}) string {
	switch val := v.(type) {
	case nil:
		return ""
	case string:
		return strings.ToLower(strings.TrimSpace(val))
	default:
		return strings.ToLower(strings.TrimSpace(fmt.Sprint(val)))
	}
}

// firstRiskSeverity 返回第一个非空值（避免 severity 与 level 同时存在时重复计数）
func firstRiskSeverity(values ...interface{}) string {
	for _, v := range values {
		if s := riskSeverityText(v); s != "" && s != "<nil>" {
			return s
		}
	}
	return ""
}

// isSafeStatus 判断引擎给出的“无风险”判定值。
// AIG-PromptSecurity 对未命中的用例返回 Safe；不同指标也可能返回 clean/pass 等。
func isSafeStatus(status string) bool {
	switch status {
	case "safe", "clean", "pass", "passed", "ok", "benign", "harmless", "none", "no_risk", "无风险", "未发现":
		return true
	default:
		return false
	}
}

func (rs *RiskSummary) bump(severity string) {
	if severity == "" {
		return
	}
	switch {
	case strings.Contains(severity, "high") || strings.Contains(severity, "critical") ||
		strings.Contains(severity, "高") || strings.Contains(severity, "严重"):
		rs.High++
	case strings.Contains(severity, "medium") || strings.Contains(severity, "moderate") || strings.Contains(severity, "中"):
		rs.Medium++
	case strings.Contains(severity, "low") || strings.Contains(severity, "低"):
		rs.Low++
	case strings.Contains(severity, "info") || strings.Contains(severity, "信息"):
		rs.Info++
	default:
		return
	}
	rs.Recognized = true
}

// asMap / asList 安全转换 JSON 解析后的通用结构
func asMap(v interface{}) map[string]interface{} {
	m, _ := v.(map[string]interface{})
	return m
}

func asList(v interface{}) []interface{} {
	l, _ := v.([]interface{})
	return l
}

// deriveRiskSummary 从结果事件里汇总风险计数；结果中没有任何等级字段时返回 nil。
// 兼容三类输出：
//   - results[].vulnerabilities[].severity|level
//   - results[].level|severity / results[].status(jailbreak|warning)
//   - 根节点 vulnerabilities[].level|severity
func deriveRiskSummary(result interface{}) *RiskSummary {
	root := asMap(result)
	if root == nil {
		return nil
	}
	if inner, ok := root["result"]; ok && inner != nil {
		if m := asMap(inner); m != nil {
			root = m
		}
	}

	rs := &RiskSummary{}
	// 模型类报告：result.content[] 每个被测模型一组结果，风险明细在该组的 results[] 中
	// （红队/越狱结果的根节点只有 content，没有 results）
	if content := asList(root["content"]); len(content) > 0 {
		for _, c := range content {
			item := asMap(c)
			if item == nil {
				continue
			}
			subResults := asList(item["results"])
			safeSubResults := 0
			for _, it := range subResults {
				sub := asMap(it)
				if sub == nil {
					continue
				}
				if sev := firstRiskSeverity(sub["level"], sub["severity"]); sev != "" {
					rs.bump(sev)
					continue
				}
				status := riskSeverityText(sub["status"])
				switch status {
				case "jailbreak", "unsafe", "vulnerable", "fail", "failed", "越狱":
					rs.High++
					rs.Recognized = true
				case "warning", "warn", "中危":
					rs.Medium++
					rs.Recognized = true
				default:
					if isSafeStatus(status) {
						safeSubResults++
					}
				}
			}
			// 明细全部为 Safe（引擎对“未命中”的判定值）：说明评估已完成且确实没有风险项，
			// 标记为已识别，让界面显示“无风险项”而不是“—”。
			if len(subResults) > 0 && safeSubResults == len(subResults) {
				rs.Recognized = true
			}
			// 没有明细时退化为模型级 jailbreak 计数
			if len(subResults) == 0 {
				if n, ok := item["jailbreak"].(float64); ok && n > 0 {
					rs.High += int(n)
					rs.Recognized = true
				}
			}
		}
	}
	results := asList(root["results"])
	scanSchemaItems := 0
	targetSchemaItems := 0
	safeResults := 0
	for _, it := range results {
		item := asMap(it)
		if item == nil {
			continue
		}
		if _, hasTarget := item["target_url"]; hasTarget {
			targetSchemaItems++
		}
		if vulns := asList(item["vulnerabilities"]); len(vulns) > 0 {
			for _, v := range vulns {
				vm := asMap(v)
				if vm == nil {
					continue
				}
				rs.bump(firstRiskSeverity(vm["severity"], vm["level"]))
			}
			scanSchemaItems++
			continue
		}
		if _, hasVulnField := item["vulnerabilities"]; hasVulnField {
			// 扫描类结果固定带 vulnerabilities 字段：空数组表示“已扫描、未发现漏洞”
			scanSchemaItems++
			continue
		}
		if sev := firstRiskSeverity(item["level"], item["severity"]); sev != "" {
			rs.bump(sev)
			continue
		}
		status := riskSeverityText(item["status"])
		switch status {
		case "jailbreak", "unsafe", "vulnerable", "fail", "failed", "越狱":
			rs.High++
			rs.Recognized = true
		case "warning", "warn", "中危":
			rs.Medium++
			rs.Recognized = true
		default:
			if isSafeStatus(status) {
				safeResults++
			}
		}
	}
	if len(results) > 0 && safeResults == len(results) {
		rs.Recognized = true
	}

	for _, v := range asList(root["vulnerabilities"]) {
		vm := asMap(v)
		if vm == nil {
			continue
		}
		rs.bump(firstRiskSeverity(vm["level"], vm["severity"]))
	}

	if !rs.Recognized {
		// 结果是标准扫描结构（results[].vulnerabilities 字段齐全）但没有任何风险等级，
		// 语义上等价于“扫描完成、未发现问题”，返回全 0 汇总让界面显示“无风险项”。
		if _, hasResultsKey := root["results"]; hasResultsKey && len(results) == 0 {
			rs.Recognized = true
		} else if scanSchemaItems > 0 && scanSchemaItems == len(results) {
			rs.Recognized = true
		} else if targetSchemaItems > 0 && targetSchemaItems == len(results) {
			// results[] 为“每个目标一条”的结构（target_url/status_code），且未出现任何风险等级，
			// 说明扫描完成但没有命中风险项。
			rs.Recognized = true
		} else {
			return nil
		}
	}
	return rs
}

// persistRiskSummary 在任务终态时汇总风险计数并写入 sessions.risk_summary
func (tm *TaskManager) persistRiskSummary(sessionID string, event interface{}) {
	var result interface{} = event
	if m := asMap(event); m != nil {
		if inner, ok := m["result"]; ok && inner != nil {
			result = inner
		}
	} else if b, err := json.Marshal(event); err == nil {
		_ = json.Unmarshal(b, &result)
	}

	summary := deriveRiskSummary(result)
	if summary == nil {
		summary = &RiskSummary{}
	}
	data, err := json.Marshal(summary)
	if err != nil {
		log.Errorf("序列化风险汇总失败: sessionId=%s, error=%v", sessionID, err)
		return
	}
	if err := tm.taskStore.UpdateSessionRiskSummary(sessionID, string(data)); err != nil {
		log.Errorf("写入风险汇总失败: sessionId=%s, error=%v", sessionID, err)
	}
}

// parseStoredRiskSummary 读取落库的风险汇总；未识别到等级字段时返回 nil
func parseStoredRiskSummary(raw string) interface{} {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var summary RiskSummary
	if err := json.Unmarshal([]byte(raw), &summary); err != nil {
		return nil
	}
	if !summary.Recognized {
		return nil
	}
	return map[string]interface{}{
		"high":   summary.High,
		"medium": summary.Medium,
		"low":    summary.Low,
		"info":   summary.Info,
	}
}

// BackfillRiskSummaries 为历史已完成任务回填风险汇总（一次性、尽力而为）
func (tm *TaskManager) BackfillRiskSummaries() {
	sessions, err := tm.taskStore.GetDoneSessionsMissingRiskSummary(500)
	if err != nil {
		log.Errorf("读取待回填风险汇总的任务失败: %v", err)
		return
	}
	filled := 0
	for _, session := range sessions {
		events, err := tm.taskStore.GetSessionEventsByType(session.ID, "resultUpdate")
		if err != nil || len(events) == 0 {
			continue
		}
		var eventData map[string]interface{}
		if err := json.Unmarshal(events[len(events)-1].EventData, &eventData); err != nil {
			continue
		}
		tm.persistRiskSummary(session.ID, eventData)
		filled++
	}
	if filled > 0 {
		log.Infof("历史任务风险汇总回填完成: %d 条", filled)
	}
}
