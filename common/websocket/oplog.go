// 平台操作日志：统一写入与查询。
//
//   - 所有关键动作（登录/登出、任务创建/重跑/删除、用户与设置变更、模型与知识库配置修改）
//     都通过 RecordOp / RecordOpAs 落到 op_logs 表，带操作人、时间、动作、对象、结果、IP、UA；
//   - detail 写库前统一脱敏：token、口令、api_key、Cookie 等只会留下 ***；UA 截断；
//   - 保留原有的 db/audit.log JSONL 追加写，便于老使用方继续 tail 日志。
package websocket

import (
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Tencent/AI-Infra-Guard/pkg/database"
	"github.com/gin-gonic/gin"
)

var (
	opLogMu   sync.RWMutex
	opLogRepo *database.TaskStore
	opLogAuth *authConfig
)

// InitOpLog 注入操作日志存储（数据库初始化完成后调用）。
func InitOpLog(store *database.TaskStore, cfg *authConfig) {
	opLogMu.Lock()
	opLogRepo = store
	opLogAuth = cfg
	opLogMu.Unlock()
}

func opLogSink() (*database.TaskStore, *authConfig) {
	opLogMu.RLock()
	defer opLogMu.RUnlock()
	return opLogRepo, opLogAuth
}

var opSecretPattern = regexp.MustCompile(`(?i)(token|password|passwd|pwd|secret|api[_-]?key|authorization|cookie|session|credential|private[_-]?key)\s*[=:]\s*[^\s,;&]+`)

// sanitizeOpDetail 去掉 detail 里可能出现的凭据，并限制长度。
func sanitizeOpDetail(detail string) string {
	detail = strings.TrimSpace(strings.ReplaceAll(detail, "\n", " "))
	detail = opSecretPattern.ReplaceAllString(detail, "$1=***")
	runes := []rune(detail)
	if len(runes) > 400 {
		detail = string(runes[:400]) + "…"
	}
	return detail
}

func truncateRunes(s string, max int) string {
	runes := []rune(strings.TrimSpace(s))
	if len(runes) > max {
		return string(runes[:max])
	}
	return string(runes)
}

// RecordOp 以当前登录身份记录一条操作日志。
// 回环内部调用没有会话身份时，退回 setupIdentityMiddleware 注入的 username。
func RecordOp(c *gin.Context, action, target, result, detail string) {
	actor, role := currentUser(c)
	if actor == "" {
		actor = c.GetString("username")
		role = c.GetString("role")
	}
	RecordOpAs(c, actor, role, action, target, result, detail)
}

// RecordOpAs 以指定身份记录操作日志（登录尝试等尚无会话的场景使用）。
func RecordOpAs(c *gin.Context, actor, role, action, target, result, detail string) {
	store, cfg := opLogSink()
	if store == nil && cfg == nil {
		return
	}
	actor = strings.TrimSpace(actor)
	if actor == "" {
		actor = "anonymous"
	}
	ip := ""
	ua := ""
	if c != nil && c.Request != nil {
		ip = realRemoteIP(c.Request)
		ua = truncateRunes(c.Request.UserAgent(), 200)
	}
	detail = sanitizeOpDetail(detail)

	if store != nil {
		_ = store.CreateOpLog(&database.OpLog{
			Ts:     time.Now().UnixMilli(),
			Actor:  truncateRunes(actor, 64),
			Role:   role,
			Action: action,
			Target: truncateRunes(target, 200),
			Result: result,
			Detail: detail,
			IP:     ip,
			UA:     ua,
		})
	}
	if cfg != nil {
		legacyDetail := result
		if detail != "" {
			legacyDetail = result + " " + detail
		}
		cfg.audit(actor, action, target, legacyDetail, ip)
	}
}

// parseOpTime 兼容毫秒时间戳与常见日期时间串
func parseOpTime(raw string) int64 {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	if n, err := strconv.ParseInt(raw, 10, 64); err == nil {
		if n > 0 && n < 1e12 { // 秒级时间戳
			return n * 1000
		}
		return n
	}
	layouts := []string{
		time.RFC3339,
		"2006-01-02T15:04",
		"2006-01-02 15:04:05",
		"2006-01-02",
	}
	for _, layout := range layouts {
		if t, err := time.ParseInLocation(layout, raw, time.Local); err == nil {
			return t.UnixMilli()
		}
	}
	return 0
}

// registerOpLogRoutes 注册操作日志查询接口（仅管理员）。
func registerOpLogRoutes(r *gin.Engine, cfg *authConfig) {
	r.GET("/api/v1/oplogs", func(c *gin.Context) {
		if !needAdmin(c, cfg) {
			return
		}
		store := cfg.userStore()
		if store == nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "日志存储未就绪", "data": nil})
			return
		}
		page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
		pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "50"))
		q := database.OpLogQuery{
			From:     parseOpTime(c.Query("from")),
			To:       parseOpTime(c.Query("to")),
			Actor:    strings.TrimSpace(c.Query("actor")),
			Action:   strings.TrimSpace(c.Query("action")),
			Result:   strings.TrimSpace(c.Query("result")),
			Keyword:  strings.TrimSpace(c.Query("keyword")),
			Page:     page,
			PageSize: pageSize,
		}
		items, total, err := store.QueryOpLogs(q)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "查询操作日志失败: " + err.Error(), "data": nil})
			return
		}
		actors, actions, err := store.OpLogFacets()
		if err != nil {
			actors, actions = nil, nil
		}
		c.JSON(http.StatusOK, gin.H{"status": 0, "message": "ok", "data": gin.H{
			"items":    items,
			"total":    total,
			"page":     q.Page,
			"pageSize": q.PageSize,
			"actors":   actors,
			"actions":  actions,
		}})
	})
}
