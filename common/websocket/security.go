// 安全设置：登录 IP 白名单。
//
//   - 存储为平台级配置 security.ip_whitelist（app_settings 表，按行分隔）；
//   - 支持单 IP 与 CIDR 网段；列表为空时保持原有行为，放行全部来源；
//   - 回环地址（127.0.0.1 / ::1）始终放行，作为管理员被锁在系统外时的恢复通道；
//   - 保存时校验「当前来源 IP 是否仍在名单内」，避免一次操作把当前管理员锁死；
//   - 被拒绝的登录会返回明确的中文提示，并记入操作日志（login / denied）。
package websocket

import (
	"fmt"
	"net"
	"net/http"
	"strings"

	"github.com/Tencent/AI-Infra-Guard/pkg/database"
	"github.com/gin-gonic/gin"
)

const ipWhitelistKey = "security.ip_whitelist"

type ipRule struct {
	ip      net.IP
	network *net.IPNet
}

func (r ipRule) contains(ip net.IP) bool {
	if r.network != nil {
		return r.network.Contains(ip)
	}
	return r.ip != nil && r.ip.Equal(ip)
}

// normalizeIPRule 校验并归一化一条白名单（单 IP 或 CIDR）。
func normalizeIPRule(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", false
	}
	if strings.Contains(s, "/") {
		_, n, err := net.ParseCIDR(s)
		if err != nil {
			return "", false
		}
		return n.String(), true
	}
	ip := net.ParseIP(s)
	if ip == nil {
		return "", false
	}
	return ip.String(), true
}

// splitWhitelist 支持换行、逗号、分号、空格分隔。
func splitWhitelist(raw string) []string {
	return strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == '\n' || r == '\r' || r == '\t' || r == ' '
	})
}

// parseWhitelist 解析全部规则，返回归一化条目、非法条目与匹配规则。
func parseWhitelist(raw string) (items, invalid []string, rules []ipRule) {
	seen := map[string]bool{}
	for _, f := range splitWhitelist(raw) {
		n, ok := normalizeIPRule(f)
		if !ok {
			invalid = append(invalid, f)
			continue
		}
		if seen[n] {
			continue
		}
		seen[n] = true
		items = append(items, n)
		if strings.Contains(n, "/") {
			_, netw, err := net.ParseCIDR(n)
			if err == nil {
				rules = append(rules, ipRule{network: netw})
			}
			continue
		}
		rules = append(rules, ipRule{ip: net.ParseIP(n)})
	}
	return
}

func whitelistStore() *database.TaskStore {
	store, cfg := opLogSink()
	if store != nil {
		return store
	}
	if cfg != nil {
		return cfg.userStore()
	}
	return nil
}

// currentWhitelist 读取已保存的白名单（归一化条目 + 匹配规则）。
func currentWhitelist() ([]string, []ipRule) {
	store := whitelistStore()
	if store == nil {
		return nil, nil
	}
	raw, err := store.GetAppSetting(ipWhitelistKey)
	if err != nil {
		return nil, nil
	}
	items, _, rules := parseWhitelist(raw)
	return items, rules
}

func ipAllowedInRules(ipStr string, rules []ipRule) bool {
	ip := net.ParseIP(strings.TrimSpace(ipStr))
	if ip == nil {
		return false
	}
	for _, r := range rules {
		if r.contains(ip) {
			return true
		}
	}
	return false
}

// loginIPCheck 判断该来源 IP 是否允许登录：白名单为空放行全部，回环地址始终放行。
func loginIPCheck(ip string) (allowed bool, reason string) {
	items, rules := currentWhitelist()
	if len(items) == 0 {
		return true, ""
	}
	if isLoopback(ip) {
		return true, ""
	}
	if ipAllowedInRules(ip, rules) {
		return true, ""
	}
	return false, "当前来源 IP " + ip + " 不在登录白名单内，请联系管理员开通后重试"
}

// registerSecurityRoutes 需在鉴权中间件之后注册；所有接口仅管理员可调用。
func registerSecurityRoutes(r *gin.Engine, cfg *authConfig) {
	r.GET("/api/v1/security/ip-whitelist", func(c *gin.Context) {
		if !needAdmin(c, cfg) {
			return
		}
		items, _ := currentWhitelist()
		if items == nil {
			items = []string{}
		}
		c.JSON(http.StatusOK, gin.H{"status": 0, "message": "ok", "data": gin.H{
			"items":                 items,
			"currentIp":             realRemoteIP(c.Request),
			"loopbackAlwaysAllowed": true,
		}})
	})

	r.PUT("/api/v1/security/ip-whitelist", func(c *gin.Context) {
		if !needAdmin(c, cfg) {
			return
		}
		var body struct {
			Items []string `json:"items"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "请求格式不正确，应为 {items: [IP 或 CIDR]}", "data": nil})
			return
		}

		items, invalid, rules := parseWhitelist(strings.Join(body.Items, "\n"))
		if len(invalid) > 0 {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "白名单条目格式不正确：" + strings.Join(invalid, ", ") +
				"（支持单 IP 或 CIDR 网段，如 10.10.40.166、10.10.40.0/24）", "data": nil})
			return
		}

		if items == nil {
			items = []string{} // 清空时返回空数组，避免前端 join(null)
		}
		current := realRemoteIP(c.Request)
		if len(items) > 0 && !isLoopback(current) && !ipAllowedInRules(current, rules) {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "保存后当前来源 IP " + current +
				" 将无法登录，请先把该 IP 或其所在网段加入白名单；回环地址 127.0.0.1 始终放行，可作为恢复通道", "data": nil})
			return
		}

		store := whitelistStore()
		if store == nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "配置存储未就绪", "data": nil})
			return
		}
		if err := store.SetAppSetting(ipWhitelistKey, strings.Join(items, "\n")); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "保存白名单失败：" + err.Error(), "data": nil})
			return
		}

		detail := "已关闭限制，允许全部来源登录"
		if len(items) > 0 {
			detail = fmt.Sprintf("共 %d 条：%s", len(items), strings.Join(items, ", "))
		}
		RecordOp(c, "security_ip_whitelist", "ip_whitelist", "success", detail)

		c.JSON(http.StatusOK, gin.H{"status": 0, "message": "ok", "data": gin.H{
			"items":                 items,
			"currentIp":             current,
			"loopbackAlwaysAllowed": true,
		}})
	})
}
