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
	"github.com/Tencent/AI-Infra-Guard/common/utils"
	"github.com/Tencent/AI-Infra-Guard/internal/mcp"
	"github.com/gin-gonic/gin"
)

func GetMcpPluginList(c *gin.Context) {
	scanner := mcp.NewScanner(nil, nil)
	names, err := scanner.GetAllPluginNames()
	ret := make([]string, 0)
	notInclude := []string{"code_info_collection", "mcp_info_collection", "vuln_review"}
	for _, name := range names {
		if utils.StrInSlice(name, notInclude) {
			continue
		}
		ret = append(ret, name)
	}
	if err != nil {
		c.JSON(200, gin.H{
			"status":  1,
			"message": "获取插件列表失败: " + err.Error(),
			"data":    nil,
		})
		return
	}
	// 统一响应封装，避免与其他接口的 status/message/data 约定不一致
	c.JSON(200, gin.H{
		"status":  0,
		"message": "ok",
		"data":    ret,
	})
}
