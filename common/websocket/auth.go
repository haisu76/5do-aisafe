// 5Do 登录鉴权与口令管理。
//
// 设计要点：
//  1. 签名 Cookie（HMAC-SHA256），令牌内含口令版本号，改口令后旧会话自动失效；
//  2. 口令摘要持久化到 db/auth.json，环境变量只作为初始值；
//  3. agent 的 websocket 与扫描器回连均来自本机回环，按 TCP 对端地址放行
//     （不能用 gin 的 ClientIP()，它信任 X-Forwarded-For，可被伪造）；
//  4. 登录失败按 IP 限流。
package websocket

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	authCookieName = "aig_session"
	loginMaxFails  = 5
	loginWindow    = 5 * time.Minute
	authMinPassLen = 8
)

type authConfig struct {
	Enabled bool
	User    string
	PassSHA string
	Secret  []byte
	TTL     time.Duration
	File    string

	mu sync.RWMutex
}

type credentialFile struct {
	User      string `json:"user"`
	PassSHA   string `json:"password_sha256"`
	UpdatedAt string `json:"updated_at"`
}

type attemptRec struct {
	count int
	first time.Time
}

var (
	attemptMu sync.Mutex
	attempts  = map[string]*attemptRec{}
)

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// loadAuthConfig 读取鉴权配置：环境变量作为初始值，db/auth.json（若存在）优先。
func loadAuthConfig() *authConfig {
	cfg := &authConfig{Enabled: true, User: "admin", TTL: 12 * time.Hour}

	if v := strings.TrimSpace(os.Getenv("AIG_AUTH_USER")); v != "" {
		cfg.User = v
	}
	if v := strings.TrimSpace(os.Getenv("AIG_AUTH_PASSWORD_SHA256")); v != "" {
		cfg.PassSHA = strings.ToLower(v)
	} else if v := os.Getenv("AIG_AUTH_PASSWORD"); v != "" {
		cfg.PassSHA = sha256Hex(v)
	}
	if v := strings.TrimSpace(os.Getenv("AIG_AUTH_SECRET")); v != "" {
		cfg.Secret = []byte(v)
	}
	if len(cfg.Secret) == 0 {
		cfg.Secret = []byte("5do-insecure-default-secret")
	}
	if v := strings.TrimSpace(os.Getenv("AIG_AUTH_TTL_HOURS")); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.TTL = time.Duration(n) * time.Hour
		}
	}

	cfg.File = strings.TrimSpace(os.Getenv("AIG_AUTH_FILE"))
	if cfg.File == "" {
		cfg.File = filepath.Join("db", "auth.json")
	}

	// 持久化的口令优先于环境变量
	if data, err := os.ReadFile(cfg.File); err == nil {
		var cf credentialFile
		if json.Unmarshal(data, &cf) == nil && strings.TrimSpace(cf.PassSHA) != "" {
			if strings.TrimSpace(cf.User) != "" {
				cfg.User = cf.User
			}
			cfg.PassSHA = strings.ToLower(strings.TrimSpace(cf.PassSHA))
		}
	}

	if cfg.PassSHA == "" {
		cfg.Enabled = false
	}
	return cfg
}

func (c *authConfig) sign(payload string) string {
	m := hmac.New(sha256.New, c.Secret)
	_, _ = m.Write([]byte(payload))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// passVer 口令版本：摘要前 8 位。改口令后令牌自然失效。
func (c *authConfig) passVer() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if len(c.PassSHA) < 8 {
		return ""
	}
	return c.PassSHA[:8]
}

func (c *authConfig) issueToken(user string) string {
	payload := fmt.Sprintf("%s|%d|%s", user, time.Now().Add(c.TTL).Unix(), c.passVer())
	enc := base64.RawURLEncoding.EncodeToString([]byte(payload))
	return enc + "." + c.sign(enc)
}

func (c *authConfig) verifyToken(tok string) bool {
	parts := strings.SplitN(tok, ".", 2)
	if len(parts) != 2 {
		return false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return false
	}
	if !hmac.Equal([]byte(c.sign(parts[0])), []byte(parts[1])) {
		return false
	}
	segs := strings.Split(string(raw), "|")
	if len(segs) != 3 || segs[0] != c.User {
		return false
	}
	exp, err := strconv.ParseInt(segs[1], 10, 64)
	if err != nil || time.Now().Unix() > exp {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(segs[2]), []byte(c.passVer())) == 1
}

func (c *authConfig) passwordMatches(pass string) bool {
	c.mu.RLock()
	cur := c.PassSHA
	c.mu.RUnlock()
	given := sha256Hex(pass)
	return subtle.ConstantTimeCompare([]byte(given), []byte(cur)) == 1
}

// savePassword 原子写入 db/auth.json 并更新内存中的摘要。
func (c *authConfig) savePassword(newSHA string) error {
	dir := filepath.Dir(c.File)
	if dir != "." && dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	cf := credentialFile{User: c.User, PassSHA: newSHA, UpdatedAt: time.Now().Format(time.RFC3339)}
	data, err := json.MarshalIndent(cf, "", "  ")
	if err != nil {
		return err
	}
	tmp := c.File + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, c.File); err != nil {
		return err
	}
	_ = os.Chmod(c.File, 0o600)

	c.mu.Lock()
	c.PassSHA = newSHA
	c.mu.Unlock()
	return nil
}

// realRemoteIP 取真实 TCP 对端地址，忽略任何转发头。
func realRemoteIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	return host
}

func isLoopback(host string) bool {
	if host == "::1" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func failureLimited(ip string) bool {
	attemptMu.Lock()
	defer attemptMu.Unlock()
	rec, ok := attempts[ip]
	if !ok {
		return false
	}
	if time.Since(rec.first) > loginWindow {
		delete(attempts, ip)
		return false
	}
	return rec.count >= loginMaxFails
}

func recordFailure(ip string) {
	attemptMu.Lock()
	defer attemptMu.Unlock()
	rec, ok := attempts[ip]
	if !ok || time.Since(rec.first) > loginWindow {
		attempts[ip] = &attemptRec{count: 1, first: time.Now()}
		return
	}
	rec.count++
}

func clearFailures(ip string) {
	attemptMu.Lock()
	defer attemptMu.Unlock()
	delete(attempts, ip)
}

// safeNext 只接受站内相对路径，避免开放重定向。
func safeNext(raw string) string {
	if raw == "" || !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") {
		return "/"
	}
	return raw
}

func authMiddleware(cfg *authConfig) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !cfg.Enabled {
			c.Next()
			return
		}
		p := c.Request.URL.Path

		if p == "/login" || p == "/logout" {
			c.Next()
			return
		}
		// 本机回环的内部调用放行（仅 /api/ 路径）：
		//   - agent 的 websocket 注册：/api/v1/agents/ws
		//   - 扫描器回连读取指纹库/漏洞库：/api/v1/knowledge/...
		if strings.HasPrefix(p, "/api/") && isLoopback(realRemoteIP(c.Request)) {
			c.Next()
			return
		}
		if ck, err := c.Cookie(authCookieName); err == nil && cfg.verifyToken(ck) {
			c.Next()
			return
		}
		if strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/docs") {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
				"status": 1, "message": "未登录或登录已失效，请重新登录", "data": nil,
			})
			return
		}
		c.Redirect(http.StatusFound, "/login?next="+url.QueryEscape(c.Request.URL.RequestURI()))
		c.Abort()
	}
}

func registerAuthRoutes(r *gin.Engine, cfg *authConfig) {
	r.GET("/login", func(c *gin.Context) {
		if !cfg.Enabled {
			c.Redirect(http.StatusFound, "/")
			return
		}
		if ck, err := c.Cookie(authCookieName); err == nil && cfg.verifyToken(ck) {
			c.Redirect(http.StatusFound, safeNext(c.Query("next")))
			return
		}
		c.Header("Content-Type", "text/html; charset=utf-8")
		c.String(http.StatusOK, renderLoginPage(cfg.User, safeNext(c.Query("next")), ""))
	})

	r.POST("/login", func(c *gin.Context) {
		if !cfg.Enabled {
			c.Redirect(http.StatusFound, "/")
			return
		}
		ip := realRemoteIP(c.Request)
		if failureLimited(ip) {
			c.Header("Content-Type", "text/html; charset=utf-8")
			c.String(http.StatusTooManyRequests, renderLoginPage(cfg.User, safeNext(c.PostForm("next")), "尝试次数过多，请 5 分钟后再试"))
			return
		}
		user := strings.TrimSpace(c.PostForm("username"))
		pass := c.PostForm("password")
		if user != cfg.User || !cfg.passwordMatches(pass) {
			recordFailure(ip)
			c.Header("Content-Type", "text/html; charset=utf-8")
			c.String(http.StatusUnauthorized, renderLoginPage(user, safeNext(c.PostForm("next")), "账号或口令错误"))
			return
		}
		clearFailures(ip)
		http.SetCookie(c.Writer, &http.Cookie{
			Name:     authCookieName,
			Value:    cfg.issueToken(cfg.User),
			Path:     "/",
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   int(cfg.TTL.Seconds()),
		})
		c.Redirect(http.StatusFound, safeNext(c.PostForm("next")))
	})

	r.GET("/logout", func(c *gin.Context) {
		http.SetCookie(c.Writer, &http.Cookie{
			Name:     authCookieName,
			Value:    "",
			Path:     "/",
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   -1,
		})
		c.Redirect(http.StatusFound, "/login")
	})
}

// registerPasswordRoutes 需在鉴权中间件之后注册，才能要求登录。
func registerPasswordRoutes(r *gin.Engine, cfg *authConfig) {
	r.GET("/api/v1/auth/me", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": 0, "message": "ok", "data": gin.H{
			"user": cfg.User, "enabled": cfg.Enabled,
		}})
	})

	r.POST("/api/v1/auth/password", func(c *gin.Context) {
		var body struct {
			OldPassword string `json:"old_password"`
			NewPassword string `json:"new_password"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "请求格式错误", "data": nil})
			return
		}
		if !cfg.passwordMatches(body.OldPassword) {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "当前口令不正确", "data": nil})
			return
		}
		if len(body.NewPassword) < authMinPassLen {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": fmt.Sprintf("新口令至少 %d 位", authMinPassLen), "data": nil})
			return
		}
		if body.NewPassword == body.OldPassword {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "新口令不能与当前口令相同", "data": nil})
			return
		}
		if err := cfg.savePassword(sha256Hex(body.NewPassword)); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "口令保存失败: " + err.Error(), "data": nil})
			return
		}
		// 换发当前会话的 Cookie（旧令牌因口令版本变化已失效）
		http.SetCookie(c.Writer, &http.Cookie{
			Name:     authCookieName,
			Value:    cfg.issueToken(cfg.User),
			Path:     "/",
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   int(cfg.TTL.Seconds()),
		})
		c.JSON(http.StatusOK, gin.H{"status": 0, "message": "口令已更新", "data": nil})
	})
}

func renderLoginPage(user, next, errMsg string) string {
	errBlock := ""
	if errMsg != "" {
		errBlock = `<div class="err">` + errMsg + `</div>`
	}
	if user == "" {
		user = "admin"
	}
	return fmt.Sprintf(loginPageTpl, errBlock, next, user)
}

const loginPageTpl = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录 · 大模型安全评估</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:linear-gradient(135deg,#1e3a8a 0%%,#4c1d95 55%%,#0f172a 100%%);
font-family:-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.card{width:390px;background:#fff;border-radius:16px;padding:36px 32px;box-shadow:0 24px 60px rgba(0,0,0,.35)}
.logo{width:46px;height:46px;border-radius:12px;background:linear-gradient(135deg,#2563eb,#7c3aed);
display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:15px;letter-spacing:.5px}
h1{font-size:19px;margin:14px 0 6px;color:#111827}
.sub{font-size:13px;color:#6b7280;margin-bottom:8px}
label{display:block;font-size:13px;color:#374151;margin:16px 0 6px}
input{width:100%%;padding:11px 12px;border:1px solid #d1d5db;border-radius:10px;font-size:14px;outline:none;font-family:inherit}
input:focus{border-color:#6366f1;box-shadow:0 0 0 3px rgba(99,102,241,.15)}
button{width:100%%;margin-top:22px;padding:12px;border:0;border-radius:10px;color:#fff;font-size:15px;font-weight:500;
background:linear-gradient(135deg,#2563eb,#7c3aed);cursor:pointer;font-family:inherit}
button:hover{opacity:.94}
.err{margin-top:16px;padding:10px 12px;border-radius:8px;background:#fef2f2;color:#b91c1c;font-size:13px;border:1px solid #fecaca}
.foot{margin-top:22px;font-size:12px;color:#9ca3af;text-align:center;line-height:1.7;white-space:pre-wrap}
</style>
</head>
<body>
<form class="card" method="post" action="/login">
  <div class="logo">5Do</div>
  <h1>大模型安全评估平台</h1>
  <div class="sub">请输入账号与口令后使用</div>
  %s
  <input type="hidden" name="next" value="%s">
  <label for="username">账号</label>
  <input id="username" name="username" autocomplete="username" value="%s" required>
  <label for="password">口令</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required>
  <button type="submit">登 录</button>
  <div class="foot">本平台仅限授权人员使用<br>Power by： 5Do@Usst  &amp; Zhuque Lab</div>
</form>
</body>
</html>`
