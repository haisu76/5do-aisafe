# 隔离的漏洞规则（误报）

## CVE-2025-15063 — 已隔离

**隔离时间**: 2026-11-26
**原因**: 规则误归属（false positive），非漏洞本身不存在于本机。

### 事实
- CVE-2025-15063 的受影响产品是 **NightTrek/Ollama-mcp**（第三方 Node.js MCP Server），
  不是 Ollama 守护进程。CVE 记录中 affected.product = "Ollama MCP Server"，
  受影响版本是一个 git commit（80cf2e17…），CWE-78。
- 本地规则 `data/vuln/ollama/CVE-2025-15063.yaml` 写的是 `info.name: ollama` 且 `rule: ""`。
- 引擎语义（`pkg/vulstruct/advisory.go:107`）：当 `rule` 为空时**跳过版本判断**，
  只要资产指纹是 `ollama` 就无条件判定为受影响 → 任何 Ollama 主机都会命中，与本机是否安装
  Ollama-mcp 无关。

### 本机核实
- Ollama 0.40.16，仅监听 127.0.0.1:11434（局域网不可达）
- 全盘无 ollama-mcp 组件；Ollama 二进制中 `execAsync` 出现 0 次
- 无 node 进程、无 MCP 配置文件、无容器

### 恢复方法
```bash
cd /opt/AI-Infra-Guard
mv data-quarantine/vuln-zh/ollama/CVE-2025-15063.yaml data/vuln/ollama/
mv data-quarantine/vuln-en/ollama/CVE-2025-15063.yaml data/vuln_en/ollama/
systemctl restart ai-infra-guard
```
注意：控制台「数据更新」或 git 同步会用上游版本覆盖 `data/`，届时该误报规则会重新出现，
需重新执行上述隔离步骤。
