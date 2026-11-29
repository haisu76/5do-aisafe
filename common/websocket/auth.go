// 5Do 登录鉴权、账号与口令管理。
//
// 设计要点：
//  1. 签名 Cookie（HMAC-SHA256），令牌内含口令版本号，改口令后该账号旧会话自动失效；
//  2. 账号与口令摘要存放在 users 表（AutoMigrate），环境变量 + db/auth.json 作为
//     初始口令与兜底管理员入口：即使 users 表被清空，重启后也会按 auth.json 重建 admin；
//  3. 兼容老的单口令登录：users 表里查不到该账号时，仍按 auth.json 单口令校验，
//     该账号固定视为管理员，老 Cookie（passVer 来自 auth.json）继续有效；
//  4. agent 的 websocket 与扫描器回连均来自本机回环，按 TCP 对端地址放行
//     （不能用 gin 的 ClientIP()，它信任 X-Forwarded-For，可被伪造）；
//  5. 登录失败按 IP 限流；登录、改密与账号管理动作写入 db/audit.log 审计日志。
package websocket

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Tencent/AI-Infra-Guard/pkg/database"
	"github.com/gin-gonic/gin"
)

const (
	authCookieName = "aig_session"
	loginMaxFails  = 5
	loginWindow    = 5 * time.Minute
	authMinPassLen = 8

	authRoleAdmin = "admin"
	authRoleUser  = "user"

	// authUserKey / authRoleKey 由鉴权中间件写入，供后续 handler 读取登录身份
	authUserKey = "auth_user"
	authRoleKey = "auth_role"
)

type authConfig struct {
	Enabled bool
	User    string
	PassSHA string
	Secret  []byte
	TTL     time.Duration
	File    string

	mu      sync.RWMutex
	store   *database.TaskStore
	auditMu sync.Mutex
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

// passwordVersion 口令版本：摘要前 8 位。改口令后令牌自然失效。
func passwordVersion(sha string) string {
	sha = strings.ToLower(strings.TrimSpace(sha))
	if len(sha) < 8 {
		return sha
	}
	return sha[:8]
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

// attachStore 注入用户表存储（须在数据库初始化之后调用）。
func (c *authConfig) attachStore(store *database.TaskStore) {
	c.mu.Lock()
	c.store = store
	c.mu.Unlock()
}

func (c *authConfig) userStore() *database.TaskStore {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.store
}

// credential 从 users 表读取账号凭据；found=false 表示该账号未落库（走老单口令兼容）。
func (c *authConfig) credential(username string) (passSHA, role string, active, found bool) {
	store := c.userStore()
	if store == nil {
		return "", "", false, false
	}
	u, err := store.GetUser(username)
	if err != nil || u == nil {
		return "", "", false, false
	}
	return strings.ToLower(strings.TrimSpace(u.PasswordSHA)), u.Role, u.IsActive, true
}

func (c *authConfig) sign(payload string) string {
	m := hmac.New(sha256.New, c.Secret)
	_, _ = m.Write([]byte(payload))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// passVer 兼容用的单口令版本：auth.json 摘要前 8 位。
func (c *authConfig) passVer() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return passwordVersion(c.PassSHA)
}

func (c *authConfig) issueToken(user, passVer string) string {
	payload := fmt.Sprintf("%s|%d|%s", user, time.Now().Add(c.TTL).Unix(), passVer)
	enc := base64.RawURLEncoding.EncodeToString([]byte(payload))
	return enc + "." + c.sign(enc)
}

// verifyToken 校验令牌并解析登录身份；返回用户名与角色。
func (c *authConfig) verifyToken(tok string) (string, string, bool) {
	parts := strings.SplitN(tok, ".", 2)
	if len(parts) != 2 {
		return "", "", false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", "", false
	}
	if !hmac.Equal([]byte(c.sign(parts[0])), []byte(parts[1])) {
		return "", "", false
	}
	segs := strings.Split(string(raw), "|")
	if len(segs) != 3 {
		return "", "", false
	}
	exp, err := strconv.ParseInt(segs[1], 10, 64)
	if err != nil || time.Now().Unix() > exp {
		return "", "", false
	}

	user, tokenVer := segs[0], segs[2]
	if passSHA, role, active, found := c.credential(user); found {
		if !active {
			return "", "", false
		}
		if subtle.ConstantTimeCompare([]byte(tokenVer), []byte(passwordVersion(passSHA))) != 1 {
			return "", "", false
		}
		return user, role, true
	}

	// 老单口令兼容路径
	if !c.Enabled || user != c.User {
		return "", "", false
	}
	if subtle.ConstantTimeCompare([]byte(tokenVer), []byte(c.passVer())) != 1 {
		return "", "", false
	}
	return user, authRoleAdmin, true
}

func (c *authConfig) passwordMatches(pass string) bool {
	c.mu.RLock()
	cur := c.PassSHA
	c.mu.RUnlock()
	given := sha256Hex(pass)
	return subtle.ConstantTimeCompare([]byte(given), []byte(cur)) == 1
}

// authenticate 校验账号口令：优先 users 表，其次 auth.json 单口令（兼容）。
func (c *authConfig) authenticate(username, password string) (string, bool) {
	username = strings.TrimSpace(username)
	if username == "" {
		return "", false
	}
	if passSHA, role, active, found := c.credential(username); found {
		if !active || passSHA == "" {
			return "", false
		}
		given := sha256Hex(password)
		if subtle.ConstantTimeCompare([]byte(given), []byte(passSHA)) != 1 {
			return "", false
		}
		return role, true
	}
	if c.Enabled && username == c.User && c.passwordMatches(password) {
		return authRoleAdmin, true
	}
	return "", false
}

// versionFor 返回账号当前的口令版本号，用于签发令牌。
func (c *authConfig) versionFor(username string) string {
	if passSHA, _, _, found := c.credential(username); found {
		return passwordVersion(passSHA)
	}
	return c.passVer()
}

// setPassword 更新账号口令：已落库账号写 users 表，老单口令账号写 auth.json。
func (c *authConfig) setPassword(username, newSHA string) error {
	store := c.userStore()
	if store != nil {
		if u, err := store.GetUser(username); err == nil && u != nil {
			return store.UpdateUser(username, map[string]interface{}{
				"password_sha": newSHA,
				"first_login":  false,
			})
		}
	}
	if username == c.User {
		return c.savePassword(newSHA)
	}
	return fmt.Errorf("账号不存在")
}

// savePassword 原子写入 db/auth.json 并更新内存中的摘要（老单口令兜底账号）。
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

// audit 追加一条审计记录（JSONL）。失败不影响主流程。
func (c *authConfig) audit(actor, action, target, detail, ip string) {
	rec := map[string]string{
		"ts":     time.Now().Format(time.RFC3339),
		"actor":  actor,
		"action": action,
		"target": target,
		"detail": detail,
		"ip":     ip,
	}
	line, err := json.Marshal(rec)
	if err != nil {
		return
	}
	path := filepath.Join(filepath.Dir(c.File), "audit.log")
	c.auditMu.Lock()
	defer c.auditMu.Unlock()
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	defer func() { _ = f.Close() }()
	_, _ = f.Write(append(line, '\n'))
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
		// 有有效会话时优先按登录身份处理（本机反向代理/端口转发场景同样适用）
		if ck, err := c.Cookie(authCookieName); err == nil {
			if user, role, ok := cfg.verifyToken(ck); ok {
				c.Set(authUserKey, user)
				c.Set(authRoleKey, role)
				c.Next()
				return
			}
		}
		// 本机回环的内部调用放行（仅 /api/ 路径）：
		//   - agent 的 websocket 注册：/api/v1/agents/ws
		//   - 扫描器回连读取指纹库/漏洞库：/api/v1/knowledge/...
		if strings.HasPrefix(p, "/api/") && isLoopback(realRemoteIP(c.Request)) {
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

func setSessionCookie(c *gin.Context, cfg *authConfig, user, passVer string) {
	// HTTPS 部署时给会话 Cookie 加 Secure；纯 HTTP 内网部署保持兼容
	secure := c.Request.TLS != nil || strings.EqualFold(c.GetHeader("X-Forwarded-Proto"), "https")
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     authCookieName,
		Value:    cfg.issueToken(user, passVer),
		Path:     "/",
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(cfg.TTL.Seconds()),
	})
}

// currentUser 返回当前请求的登录身份（回环内部调用可能为空）。
func currentUser(c *gin.Context) (string, string) {
	user := c.GetString(authUserKey)
	role := c.GetString(authRoleKey)
	if user == "" {
		return "", ""
	}
	if role == "" {
		role = authRoleUser
	}
	return user, role
}

func registerAuthRoutes(r *gin.Engine, cfg *authConfig) {
	r.GET("/login", func(c *gin.Context) {
		if !cfg.Enabled {
			c.Redirect(http.StatusFound, "/")
			return
		}
		if ck, err := c.Cookie(authCookieName); err == nil {
			if _, _, ok := cfg.verifyToken(ck); ok {
				c.Redirect(http.StatusFound, safeNext(c.Query("next")))
				return
			}
		}
		c.Header("Content-Type", "text/html; charset=utf-8")
		c.String(http.StatusOK, renderLoginPage("", safeNext(c.Query("next")), ""))
	})

	r.POST("/login", func(c *gin.Context) {
		if !cfg.Enabled {
			c.Redirect(http.StatusFound, "/")
			return
		}
		ip := realRemoteIP(c.Request)
		next := safeNext(c.PostForm("next"))
		if failureLimited(ip) {
			RecordOpAs(c, strings.TrimSpace(c.PostForm("username")), "", "login", strings.TrimSpace(c.PostForm("username")), "failed", "尝试次数过多，已限流")
			c.Header("Content-Type", "text/html; charset=utf-8")
			c.String(http.StatusTooManyRequests, renderLoginPage("", next, "尝试次数过多，请 5 分钟后再试"))
			return
		}
		user := strings.TrimSpace(c.PostForm("username"))
		pass := c.PostForm("password")
		role, ok := cfg.authenticate(user, pass)
		if !ok {
			recordFailure(ip)
			RecordOpAs(c, user, "", "login", user, "failed", "账号或口令错误")
			c.Header("Content-Type", "text/html; charset=utf-8")
			c.String(http.StatusUnauthorized, renderLoginPage(user, next, "账号或口令错误"))
			return
		}
		clearFailures(ip)
		setSessionCookie(c, cfg, user, cfg.versionFor(user))
		if store := cfg.userStore(); store != nil {
			_ = store.TouchUserLogin(user)
		}
		RecordOpAs(c, user, role, "login", user, "success", "")
		c.Redirect(http.StatusFound, next)
	})

	r.GET("/logout", func(c *gin.Context) {
		if ck, err := c.Cookie(authCookieName); err == nil {
			if user, role, ok := cfg.verifyToken(ck); ok {
				RecordOpAs(c, user, role, "logout", user, "success", "")
			}
		}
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
		user, role := currentUser(c)
		c.JSON(http.StatusOK, gin.H{"status": 0, "message": "ok", "data": gin.H{
			"user": user, "username": user, "role": role, "enabled": cfg.Enabled,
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
		user, _ := currentUser(c)
		if user == "" {
			c.JSON(http.StatusUnauthorized, gin.H{"status": 1, "message": "未登录或登录已失效", "data": nil})
			return
		}
		if _, ok := cfg.authenticate(user, body.OldPassword); !ok {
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
		if err := cfg.setPassword(user, sha256Hex(body.NewPassword)); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "口令保存失败: " + err.Error(), "data": nil})
			return
		}
		RecordOp(c, "password_change", user, "success", "self")
		// 换发当前会话的 Cookie（旧令牌因口令版本变化已失效）
		setSessionCookie(c, cfg, user, cfg.versionFor(user))
		c.JSON(http.StatusOK, gin.H{"status": 0, "message": "口令已更新", "data": nil})
	})
}

func renderLoginPage(user, next, errMsg string) string {
	errBlock := ""
	if errMsg != "" {
		errBlock = `<div class="err">` + html.EscapeString(errMsg) + `</div>`
	}
	return fmt.Sprintf(loginPageTpl, errBlock, html.EscapeString(next), html.EscapeString(strings.TrimSpace(user)))
}

const loginPageTpl = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录 · 5Do AI安全综合评估平台</title>
<style>
*{box-sizing:border-box}
html,body{height:100%%}
body{margin:0;display:grid;place-items:center;padding:24px;
background:radial-gradient(1100px 520px at 12%% -12%%,#FFFFFF 0%%,rgba(255,255,255,0) 62%%),
radial-gradient(900px 420px at 96%% 0%%,#F7F7F2 0%%,rgba(247,247,242,0) 55%%),#F3F3EE;
color:#15181A;font-family:"HarmonyOS Sans SC","MiSans","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
font-size:14px;line-height:1.55;-webkit-font-smoothing:antialiased}
.shell{width:100%%;max-width:920px;display:grid;grid-template-columns:minmax(0,1fr) 392px;
background:#fff;border:1px solid #E1E1D9;border-radius:12px;overflow:hidden;
box-shadow:0 18px 48px -24px rgba(21,24,26,.28),0 2px 6px rgba(21,24,26,.05)}
.side{padding:38px 34px;display:flex;flex-direction:column;gap:26px;position:relative;overflow:hidden;
background:linear-gradient(180deg,#0F3D38 0%%,#13403A 58%%,#0C332F 100%%);color:#fff}
.side::after{content:"";position:absolute;right:-90px;bottom:-110px;width:300px;height:300px;border-radius:50%%;
background:radial-gradient(circle at 50%% 50%%,rgba(255,255,255,.15),rgba(255,255,255,0) 65%%)}
.brand{display:flex;align-items:center;gap:10px;position:relative;z-index:1}
.mark{width:30px;height:30px;display:grid;place-items:center}
.brand b{font-size:15px;font-weight:650;letter-spacing:-.01em}
.brand em{font-style:normal;color:#BFE0D4}
.side h1{margin:0;font-family:"Source Han Serif SC","Songti SC",Georgia,serif;font-size:29px;font-weight:600;
line-height:1.3;letter-spacing:.01em;position:relative;z-index:1}
.side p{margin:-14px 0 0;font-size:13px;line-height:1.75;color:rgba(255,255,255,.68);position:relative;z-index:1}
.pts{margin:auto 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:11px;
font-size:12.5px;color:rgba(255,255,255,.8);position:relative;z-index:1}
.pts li{display:flex;align-items:center;gap:9px}
.pts i{width:5px;height:5px;border-radius:50%%;background:#7FC3A8;flex-shrink:0}
.meta{font:11px/1.6 "Cascadia Mono",Consolas,monospace;color:rgba(255,255,255,.38);
border-top:1px solid rgba(255,255,255,.12);padding-top:14px;position:relative;z-index:1}
.form{padding:40px 36px 32px;display:flex;flex-direction:column}
.form h2{margin:0;font-family:"Source Han Serif SC","Songti SC",Georgia,serif;font-size:21px;font-weight:600}
.form .sub{margin:7px 0 0;font-size:12.5px;color:#838A8E}
.err{margin-top:16px;padding:10px 12px;border-radius:8px;background:#FCF6F5;border:1px solid #EBD6D2;
border-left:3px solid #B0352A;color:#8E2D24;font-size:12.5px}
label{display:block;font-size:12.5px;font-weight:550;color:#474D51;margin:18px 0 6px}
input{width:100%%;height:38px;padding:0 11px;border:1px solid #E1E1D9;border-radius:5px;background:#fff;
font:inherit;font-size:13.5px;outline:none;transition:border-color .14s,box-shadow .14s}
input:focus{border-color:#0F3D38;box-shadow:0 0 0 3px rgba(15,61,56,.09)}
button{width:100%%;height:40px;margin-top:24px;border:0;border-radius:5px;cursor:pointer;background:#0F3D38;
color:#fff;font:550 14px/1 inherit;letter-spacing:.06em;box-shadow:0 1px 2px rgba(15,61,56,.28);
transition:background .14s}
button:hover{background:#1A544C}
.foot{margin-top:22px;padding-top:14px;border-top:1px solid #EDEEE7;display:flex;justify-content:space-between;
font:11px/1.6 "Cascadia Mono",Consolas,monospace;color:#A8ADB0}
@media (max-width:760px){.shell{grid-template-columns:minmax(0,1fr)}.side{padding:26px 24px}
.side h1{font-size:23px}.pts,.meta{display:none}.form{padding:26px 24px}}
</style>
</head>
<body>
<div class="shell">
  <section class="side">
    <div class="brand"><span class="mark"><svg viewBox="0 0 64 64" width="30" height="30" aria-hidden="true"><path fill-rule="evenodd" fill="#E6EFEA" d="M15 11H30A21 21 0 0 1 30 53H15Z M45 32L36.02 44.36L21.48 39.64L21.48 24.36L36.02 19.64Z"/></svg></span><b>5<em>Do</em></b></div>
    <h1>AI安全<br>综合评估平台</h1>
    <p>面向大模型应用与基础设施的自动化风险评估，覆盖任务编排、证据留存与报告归档。</p>
    <ul class="pts">
      <li><i></i>多账号登录，操作身份贯穿任务与审计</li>
      <li><i></i>评估任务默认存档，结果可回看、可复跑</li>
      <li><i></i>报告按任务归档，支持随时导出</li>
    </ul>
    <div class="meta">5Do @ Usst &amp; Zhuque Lab</div>
  </section>
  <form class="form" method="post" action="/login">
    <h2>账号登录</h2>
    <p class="sub">请输入账号与口令后进入控制台</p>
    %s
    <input type="hidden" name="next" value="%s">
    <label for="username">账号</label>
    <input id="username" name="username" autocomplete="username" value="%s" placeholder="请输入账号" required autofocus>
    <label for="password">口令</label>
    <input id="password" name="password" type="password" autocomplete="current-password" placeholder="请输入口令" required>
    <button type="submit">登 录</button>
    <div class="foot"><span>授权人员专用</span><span>v4.6.12</span></div>
  </form>
</div>
</body>
</html>`
