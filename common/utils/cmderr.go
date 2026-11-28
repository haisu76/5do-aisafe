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

package utils

import "errors"

// CmdError 表示外部命令非零退出。
//
// 只回传 "exit status 1" 无法定位问题，因此这里同时携带退出码与输出尾部
// （stdout/stderr 已合并），由 Agent 随 error 事件一并发回服务端。
type CmdError struct {
	ExitCode int    // 进程退出码，无法获取时为 -1
	Output   string // 输出尾部若干行（已截断）
	Err      error  // 原始错误
}

func (e *CmdError) Error() string {
	if e == nil || e.Err == nil {
		return "command failed"
	}
	return e.Err.Error()
}

func (e *CmdError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

// ErrorDetails 从错误链中提取退出码与输出摘要；非 CmdError 返回 0 与空串。
func ErrorDetails(err error) (int, string) {
	var ce *CmdError
	if errors.As(err, &ce) && ce != nil {
		return ce.ExitCode, ce.Output
	}
	return 0, ""
}
