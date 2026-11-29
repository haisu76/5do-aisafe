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

package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/Tencent/AI-Infra-Guard/common/utils"
)

// AgentScanSkills lists the detection skills accepted by agent-scan's --skills
// flag. Keep in sync with _DETECTION_SKILLS in agent-scan/agent_scan/core/agent.py.
var AgentScanSkills = []string{
	"data-leakage-detection",
	"tool-abuse-detection",
	"indirect-injection-detection",
	"authorization-bypass-detection",
	"web-exfiltration-detection",
	"agentic-supply-chain-detection",
	"unexpected-code-execution-detection",
	"inter-agent-comm-security-detection",
	"cascading-failure-detection",
	"human-agent-trust-exploit-detection",
	"memory-rag-poisoning-detection",
}

type AgentTask struct {
	Server string
}

func (m *AgentTask) GetName() string {
	return TaskTypeAgentScan
}

func (m *AgentTask) Execute(ctx context.Context, request TaskRequest, callbacks TaskCallbacks) error {
	type EvalModel struct {
		Model         string `json:"model"`
		ApiKey        string `json:"token"`
		BaseUrl       string `json:"base_url"`
		MaxConcurrent int    `json:"limit"`
	}

	type AgentScanParams struct {
		AgentData string    `json:"agent_data"` // yaml content from dispatchTask
		EvalModel EvalModel `json:"eval_model"`
		Skills    []string  `json:"skills"`
	}

	var params AgentScanParams
	if len(request.Params) > 0 {
		if err := json.Unmarshal(request.Params, &params); err != nil {
			return fmt.Errorf("Agent 扫描参数格式不正确：%v", err)
		}
	}

	// Validate required fields
	if params.AgentData == "" {
		return errors.New("缺少智能体配置：请先在设置页创建并选择智能体")
	}
	if params.EvalModel.Model == "" {
		return errors.New("缺少研判模型：请选择用于结果判定的模型")
	}
	if params.EvalModel.ApiKey == "" {
		return errors.New("研判模型缺少 Token：请在模型配置中补充")
	}
	if params.EvalModel.BaseUrl == "" {
		return errors.New("研判模型缺少接口地址：请在模型配置中补充")
	}

	// Set default max_concurrent
	if params.EvalModel.MaxConcurrent == 0 {
		params.EvalModel.MaxConcurrent = 10
	}

	// Create temp file for agent provider yaml
	tmpFile, err := os.CreateTemp("", "agent_provider_*.yaml")
	if err != nil {
		return fmt.Errorf("failed to create temp file: %v", err)
	}
	defer os.Remove(tmpFile.Name())

	if _, err := tmpFile.WriteString(params.AgentData); err != nil {
		tmpFile.Close()
		return fmt.Errorf("failed to write agent config: %v", err)
	}
	tmpFile.Close()

	// Get language
	language := request.Language
	if language == "" {
		language = "zh"
	}

	// Build command arguments
	var argv []string
	argv = append(argv, "main.py")
	argv = append(argv, "-m", params.EvalModel.Model)
	argv = append(argv, "-k", params.EvalModel.ApiKey)
	argv = append(argv, "-u", params.EvalModel.BaseUrl)
	argv = append(argv, "--agent_provider", tmpFile.Name())
	argv = append(argv, "--language", language)
	argv = append(argv, "--aig-mode")
	argv = appendAgentScanOptions(argv, request.Content, params.Skills)

	// Define task titles
	var taskTitles []string
	if language == "en" {
		taskTitles = []string{
			"Info Collection",
			"Vulnerability Detection",
			"Vulnerability Review",
		}
	} else {
		taskTitles = []string{
			"信息收集",
			"漏洞检测",
			"漏洞整理",
		}
	}

	var tasks []SubTask
	for i, title := range taskTitles {
		tasks = append(tasks, CreateSubTask(SubTaskStatusTodo, title, 0, strconv.Itoa(i+1)))
	}
	callbacks.PlanUpdateCallback(tasks)
	config := CmdConfig{StatusId: ""}
	agentScanDir, err := utils.ResolveAgentScanDir()
	if err != nil {
		return fmt.Errorf("resolve agent-scan directory: %v", err)
	}
	pythonBin, err := utils.ResolveScannerPython(utils.AgentScanPythonEnv, agentScanDir)
	if err != nil {
		return err
	}
	err = utils.RunCmdWithContext(ctx, agentScanDir, pythonBin, argv, func(line string) {
		ParseStdoutLine(m.Server, agentScanDir, tasks, line, callbacks, &config, false)
	})
	return err
}

func appendAgentScanOptions(argv []string, prompt string, skills []string) []string {
	if prompt != "" {
		argv = append(argv, "--prompt="+prompt)
	}
	if len(skills) > 0 {
		argv = append(argv, "--skills="+strings.Join(skills, ","))
	}
	return argv
}
