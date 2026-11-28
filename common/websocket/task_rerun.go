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
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"trpc.group/trpc-go/trpc-go/log"
)

// rerunSessionIDChars 生成新会话ID用的字符集
const rerunSessionIDChars = "abcdefghijklmnopqrstuvwxyz0123456789"

// 重跑时不从历史任务复制的参数字段（凭据类，由后端按 model_id 重新注入）
var rerunDroppedParams = map[string]bool{
	"model":      true,
	"eval_model": true,
	"token":      true,
	"api_key":    true,
	"apiKey":     true,
}

// newRerunSessionID 生成与前端一致的 task sessionId：<毫秒时间戳>_<9位随机串>
func newRerunSessionID() string {
	buf := make([]byte, 9)
	if _, err := rand.Read(buf); err != nil {
		// 极端情况下退化为纳秒随机，仍满足 [a-zA-Z0-9_-]+ 且长度合规
		return fmt.Sprintf("%d_%d", time.Now().UnixMilli(), time.Now().UnixNano()%1e9)
	}
	for i := range buf {
		buf[i] = rerunSessionIDChars[int(buf[i])%len(rerunSessionIDChars)]
	}
	return fmt.Sprintf("%d_%s", time.Now().UnixMilli(), string(buf))
}

// RerunTask 复制历史任务的类型、目标、参数与附件，重新发起一次评估。
// 走 AddTaskApi（不等待 SSE 连接），创建成功后由 Agent 侧推送事件。
func (tm *TaskManager) RerunTask(sessionId string, username string, traceID string) (*TaskCreateRequest, error) {
	session, err := tm.taskStore.GetSession(sessionId)
	if err != nil {
		return nil, fmt.Errorf("任务不存在")
	}
	if !session.Share && session.Username != username {
		return nil, fmt.Errorf("无权限重跑此任务")
	}

	params := map[string]interface{}{}
	if len(session.Params) > 0 {
		if err := json.Unmarshal(session.Params, &params); err != nil {
			log.Warnf("解析历史任务参数失败，按空参数重跑: trace_id=%s, sessionId=%s, error=%v", traceID, sessionId, err)
			params = map[string]interface{}{}
		}
	}
	for key := range rerunDroppedParams {
		delete(params, key)
	}

	attachments := []string{}
	if len(session.Attachments) > 0 {
		if err := json.Unmarshal(session.Attachments, &attachments); err != nil {
			log.Warnf("解析历史任务附件失败，按无附件重跑: trace_id=%s, sessionId=%s, error=%v", traceID, sessionId, err)
			attachments = []string{}
		}
	}

	req := &TaskCreateRequest{
		ID:             generateUUID(),
		SessionID:      newRerunSessionID(),
		Username:       username,
		Task:           session.TaskType,
		Timestamp:      time.Now().UnixMilli(),
		Content:        session.Content,
		Params:         params,
		Attachments:    attachments,
		CountryIsoCode: session.CountryIsoCode,
	}

	if err := tm.AddTaskApi(req); err != nil {
		log.Errorf("再次评估失败: trace_id=%s, sourceSessionId=%s, error=%v", traceID, sessionId, err)
		return nil, err
	}

	log.Infof("再次评估已下发: trace_id=%s, sourceSessionId=%s, sessionId=%s", traceID, sessionId, req.SessionID)
	return req, nil
}

// HandleRerunTask 再次评估接口：POST /api/v1/app/tasks/:sessionId/rerun
func HandleRerunTask(c *gin.Context, tm *TaskManager) {
	traceID := getTraceID(c)
	sessionId := c.Param("sessionId")
	if sessionId == "" || !isValidSessionID(sessionId) {
		RecordOp(c, "task_rerun", sessionId, "failed", "无效的会话ID格式")
		c.JSON(http.StatusOK, gin.H{
			"status":  1,
			"message": "无效的会话ID格式",
			"data":    nil,
		})
		return
	}

	username := c.GetString("username")
	req, err := tm.RerunTask(sessionId, username, traceID)
	if err != nil {
		RecordOp(c, "task_rerun", sessionId, "failed", err.Error())
		c.JSON(http.StatusOK, gin.H{
			"status":  1,
			"message": "再次评估失败: " + err.Error(),
			"data":    nil,
		})
		return
	}

	RecordOp(c, "task_rerun", sessionId, "success", "new="+req.SessionID+" type="+req.Task)

	c.JSON(http.StatusOK, gin.H{
		"status":  0,
		"message": "已重新发起评估",
		"data": gin.H{
			"sessionId": req.SessionID,
			"title":     tm.generateTaskTitle(req),
		},
	})
}
