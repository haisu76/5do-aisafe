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
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// apiCheckerHealth 首页「引擎状态」卡片中 API Checker 的探测结果。
// status 取值：ok（健康）/ down（已配置但探测失败）/ unconfigured（未配置上游地址）。
type apiCheckerHealth struct {
	Configured bool   `json:"configured"`
	Status     string `json:"status"`
	Version    string `json:"version,omitempty"`
	LatencyMs  int64  `json:"latencyMs"`
	Message    string `json:"message,omitempty"`
	Upstream   string `json:"upstream,omitempty"`
	CheckedAt  int64  `json:"checkedAt"`
}

const (
	// apiCheckerHealthTTL 缓存探测结果，避免多个前端页面同时打开时反复占用上游；
	// 5 秒足以让首页刷新看到最新状态，又不会把 /healthz 打成压力源。
	apiCheckerHealthTTL = 5 * time.Second
	// apiCheckerProbeTimeout 单次探测超时，必须显著小于接口整体超时，保证页面快速降级。
	apiCheckerProbeTimeout = 3 * time.Second
)

var (
	apiCheckerHealthMu    sync.Mutex
	apiCheckerHealthValue *apiCheckerHealth
	apiCheckerHealthUntil time.Time
)

// probeAPIChecker 访问上游 /healthz 并解析 status/version。
func probeAPIChecker(upstream string) apiCheckerHealth {
	now := time.Now()
	up := strings.TrimSpace(upstream)
	if up == "" {
		return apiCheckerHealth{
			Status:    "unconfigured",
			Message:   "未配置 AIG_API_CHECKER_URL",
			CheckedAt: now.UnixMilli(),
		}
	}
	base := strings.TrimRight(up, "/")
	client := &http.Client{Timeout: apiCheckerProbeTimeout}
	started := now
	resp, err := client.Get(base + "/healthz")
	latency := time.Since(started).Milliseconds()
	if err != nil {
		return apiCheckerHealth{
			Configured: true,
			Status:     "down",
			LatencyMs:  latency,
			Message:    err.Error(),
			Upstream:   up,
			CheckedAt:  now.UnixMilli(),
		}
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode != http.StatusOK {
		return apiCheckerHealth{
			Configured: true,
			Status:     "down",
			LatencyMs:  latency,
			Message:    fmt.Sprintf("健康检查返回 HTTP %d", resp.StatusCode),
			Upstream:   up,
			CheckedAt:  now.UnixMilli(),
		}
	}
	var payload struct {
		Status  string `json:"status"`
		Version string `json:"version"`
	}
	_ = json.Unmarshal(body, &payload)
	if !strings.EqualFold(strings.TrimSpace(payload.Status), "ok") {
		return apiCheckerHealth{
			Configured: true,
			Status:     "down",
			LatencyMs:  latency,
			Message:    "健康检查未返回 ok",
			Upstream:   up,
			CheckedAt:  now.UnixMilli(),
		}
	}
	return apiCheckerHealth{
		Configured: true,
		Status:     "ok",
		Version:    payload.Version,
		LatencyMs:  latency,
		Upstream:   up,
		CheckedAt:  now.UnixMilli(),
	}
}

// HandleAPICheckerHealth 返回 API Checker 的实时探测结果（带 5 秒缓存）。
func HandleAPICheckerHealth(c *gin.Context, upstream string) {
	apiCheckerHealthMu.Lock()
	if apiCheckerHealthValue != nil && time.Now().Before(apiCheckerHealthUntil) {
		cached := *apiCheckerHealthValue
		apiCheckerHealthMu.Unlock()
		c.JSON(http.StatusOK, gin.H{"status": 0, "message": "", "data": cached})
		return
	}
	apiCheckerHealthMu.Unlock()

	health := probeAPIChecker(upstream)

	apiCheckerHealthMu.Lock()
	apiCheckerHealthValue = &health
	apiCheckerHealthUntil = time.Now().Add(apiCheckerHealthTTL)
	apiCheckerHealthMu.Unlock()

	c.JSON(http.StatusOK, gin.H{"status": 0, "message": "", "data": health})
}
