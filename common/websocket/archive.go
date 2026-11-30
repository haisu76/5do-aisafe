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
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"trpc.group/trpc-go/trpc-go/log"
)

// defaultTaskRetentionDays 软删除任务的默认留存天数
const defaultTaskRetentionDays = 30

// reportArchive 任务报告归档快照：与任务事件流同源，可离线回看与导出
type reportArchive struct {
	SessionID      string          `json:"sessionId"`
	Title          string          `json:"title"`
	TaskType       string          `json:"taskType"`
	Status         string          `json:"status"`
	Target         string          `json:"target"`
	CountryIsoCode string          `json:"countryIsoCode"`
	StartedAt      *int64          `json:"startedAt"`
	CompletedAt    *int64          `json:"completedAt"`
	DurationMs     *int64          `json:"durationMs"`
	RiskSummary    interface{}     `json:"riskSummary"`
	Result         json.RawMessage `json:"result,omitempty"`
	GeneratedAt    int64           `json:"generatedAt"`
}

// reportDir 报告归档目录（可用 REPORT_DIR 覆盖）
func reportDir() string {
	if v := strings.TrimSpace(os.Getenv("REPORT_DIR")); v != "" {
		return v
	}
	return "reports"
}

// archiveTaskReport 把任务结果落成归档快照文件，并记录路径与生成时间
func (tm *TaskManager) archiveTaskReport(sessionID string) error {
	session, err := tm.taskStore.GetSession(sessionID)
	if err != nil {
		return fmt.Errorf("任务不存在: %v", err)
	}
	if session.Status != TaskStatusDone {
		return fmt.Errorf("任务未完成，暂不归档: %s", session.Status)
	}

	events, err := tm.taskStore.GetSessionEventsByType(sessionID, "resultUpdate")
	if err != nil || len(events) == 0 {
		return fmt.Errorf("结果事件不存在")
	}
	raw := events[len(events)-1].EventData
	var envelope map[string]json.RawMessage
	result := json.RawMessage(raw)
	if err := json.Unmarshal(raw, &envelope); err == nil {
		if inner, ok := envelope["result"]; ok && len(inner) > 0 {
			result = inner
		}
	}

	now := time.Now().UnixMilli()
	archive := reportArchive{
		SessionID:      session.ID,
		Title:          session.Title,
		TaskType:       session.TaskType,
		Status:         session.Status,
		Target:         tm.resolveTaskTarget(session),
		CountryIsoCode: session.CountryIsoCode,
		StartedAt:      session.StartedAt,
		CompletedAt:    session.CompletedAt,
		DurationMs:     resolveTaskDuration(session),
		RiskSummary:    parseStoredRiskSummary(session.RiskSummary),
		Result:         result,
		GeneratedAt:    now,
	}

	data, err := json.MarshalIndent(archive, "", "  ")
	if err != nil {
		return fmt.Errorf("序列化归档失败: %v", err)
	}

	dir := reportDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("创建归档目录失败: %v", err)
	}
	path := filepath.Join(dir, sessionID+".json")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return fmt.Errorf("写入归档失败: %v", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		return fmt.Errorf("归档落盘失败: %v", err)
	}

	return tm.taskStore.UpdateSessionReportArchive(sessionID, path, now)
}

// ArchiveMissingReports 为历史已完成任务补齐报告归档（一次性，尽力而为）
func (tm *TaskManager) ArchiveMissingReports(limit int) {
	sessions, err := tm.taskStore.GetDoneSessionsMissingReport(limit)
	if err != nil {
		log.Errorf("读取待归档任务失败: %v", err)
		return
	}
	count := 0
	for _, session := range sessions {
		if err := tm.archiveTaskReport(session.ID); err != nil {
			log.Warnf("历史任务归档跳过: sessionId=%s, error=%v", session.ID, err)
			continue
		}
		count++
	}
	if count > 0 {
		log.Infof("历史任务报告归档完成: %d 条", count)
	}
}

// taskRetentionDays 读取软删任务留存天数
func taskRetentionDays() int {
	if v := strings.TrimSpace(os.Getenv("TASK_RETENTION_DAYS")); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	return defaultTaskRetentionDays
}

// PurgeExpiredDeletedTasks 物理清理超过留存期的软删任务（含附件与归档文件）
func (tm *TaskManager) PurgeExpiredDeletedTasks() {
	days := taskRetentionDays()
	cut := time.Now().AddDate(0, 0, -days).UnixMilli()
	sessions, err := tm.taskStore.GetSessionsDeletedBefore(cut, 200)
	if err != nil {
		log.Errorf("读取过期软删任务失败: %v", err)
		return
	}
	for _, session := range sessions {
		if err := tm.deleteSessionAttachments(session); err != nil {
			log.Warnf("清理附件失败: sessionId=%s, error=%v", session.ID, err)
		}
		reportPath := session.ReportPath
		if reportPath == "" {
			reportPath = filepath.Join(reportDir(), session.ID+".json")
		}
		if err := os.Remove(reportPath); err != nil && !os.IsNotExist(err) {
			log.Warnf("清理报告归档失败: sessionId=%s, error=%v", session.ID, err)
		}
		if err := tm.taskStore.DeleteSessionWithMessages(session.ID); err != nil {
			log.Errorf("物理清理任务失败: sessionId=%s, error=%v", session.ID, err)
			continue
		}
		log.Infof("留存期到期，已物理清理任务: sessionId=%s, retentionDays=%d", session.ID, days)
	}
}

// RunArchiveAndRetention 启动时补齐历史归档，并定期执行留存期清理
func (tm *TaskManager) RunArchiveAndRetention() {
	tm.ArchiveMissingReports(500)
	tm.PurgeExpiredDeletedTasks()

	ticker := time.NewTicker(6 * time.Hour)
	defer ticker.Stop()
	for range ticker.C {
		tm.PurgeExpiredDeletedTasks()
	}
}

// HandleGetTaskReport 下载任务报告归档快照：GET /api/v1/app/tasks/:sessionId/report
func HandleGetTaskReport(c *gin.Context, tm *TaskManager) {
	traceID := getTraceID(c)
	sessionId := c.Param("sessionId")
	if sessionId == "" || !isValidSessionID(sessionId) {
		c.JSON(http.StatusOK, gin.H{"status": 1, "message": "无效的会话ID格式", "data": nil})
		return
	}

	username := c.GetString("username")
	session, err := tm.taskStore.GetSession(sessionId)
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"status": 1, "message": "任务不存在", "data": nil})
		return
	}
	if !session.Share && session.Username != username {
		c.JSON(http.StatusOK, gin.H{"status": 1, "message": "无权限查看此任务", "data": nil})
		return
	}

	path := session.ReportPath
	if path == "" {
		if err := tm.archiveTaskReport(sessionId); err != nil {
			log.Errorf("归档报告失败: trace_id=%s, sessionId=%s, error=%v", traceID, sessionId, err)
			c.JSON(http.StatusOK, gin.H{"status": 1, "message": "报告归档失败: " + err.Error(), "data": nil})
			return
		}
		if refreshed, err := tm.taskStore.GetSession(sessionId); err == nil {
			path = refreshed.ReportPath
		}
	}

	data, err := os.ReadFile(path)
	if err != nil {
		log.Errorf("读取报告归档失败: trace_id=%s, sessionId=%s, path=%s, error=%v", traceID, sessionId, path, err)
		c.JSON(http.StatusOK, gin.H{"status": 1, "message": "报告归档不存在", "data": nil})
		return
	}

	c.Header("Content-Disposition", fmt.Sprintf("attachment; filename=%q", sessionId+".json"))
	c.Data(http.StatusOK, "application/json; charset=utf-8", data)
}
