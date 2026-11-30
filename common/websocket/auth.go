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
		// 登录 IP 白名单：名单为空放行全部；命中失败时给出明确中文提示并记入操作日志
		if allowed, reason := loginIPCheck(ip); !allowed {
			RecordOpAs(c, strings.TrimSpace(c.PostForm("username")), "", "login", strings.TrimSpace(c.PostForm("username")), "denied", reason)
			c.Header("Content-Type", "text/html; charset=utf-8")
			c.String(http.StatusForbidden, renderLoginPage("", next, reason))
			return
		}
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
		errBlock = `<div class="err" role="alert">` + html.EscapeString(errMsg) + `</div>`
	}
	return fmt.Sprintf(loginPageTpl, errBlock, html.EscapeString(next), html.EscapeString(strings.TrimSpace(user)))
}

const loginPageTpl = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>登录 · 5Do AI安全综合评估平台</title>
<style>
*{box-sizing:border-box}
html,body{height:100%%}
body{margin:0;min-height:100%%;display:grid;place-items:center;padding:28px 20px;position:relative;overflow-x:hidden;
color:#E7F1EC;font-family:"HarmonyOS Sans SC","MiSans","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
font-size:14px;line-height:1.55;-webkit-font-smoothing:antialiased;
background:
radial-gradient(900px 620px at 8%% -10%%,rgba(45,160,128,.22),rgba(7,11,10,0) 62%%),
radial-gradient(760px 520px at 102%% 108%%,rgba(38,110,150,.20),rgba(7,11,10,0) 60%%),
#070B0A}
body::before{content:"";position:fixed;inset:0;pointer-events:none;
background-image:linear-gradient(rgba(126,196,175,.055) 1px,transparent 1px),linear-gradient(90deg,rgba(126,196,175,.055) 1px,transparent 1px);
background-size:44px 44px;
-webkit-mask-image:radial-gradient(1100px 680px at 50%% 42%%,#000 28%%,transparent 78%%);
mask-image:radial-gradient(1100px 680px at 50%% 42%%,#000 28%%,transparent 78%%)}
.shell{position:relative;width:100%%;max-width:1000px;display:grid;grid-template-columns:minmax(0,1.06fr) 424px;
border:1px solid rgba(126,196,175,.16);border-radius:16px;overflow:hidden;background:rgba(11,18,17,.84);
box-shadow:0 42px 96px -44px rgba(0,0,0,.85),0 0 0 1px rgba(255,255,255,.02) inset}
.shell::before{content:"";position:absolute;left:0;right:0;top:0;height:1px;z-index:3;
background:linear-gradient(90deg,transparent,rgba(94,231,190,.75),transparent);
animation:beam 6s linear infinite}
.side{position:relative;padding:42px 40px 32px;display:flex;flex-direction:column;gap:22px;overflow:hidden;
border-right:1px solid rgba(126,196,175,.12);
background:linear-gradient(158deg,rgba(18,50,44,.9) 0%%,rgba(9,20,18,.92) 55%%,rgba(6,13,12,.96) 100%%)}
.side::before{content:"";position:absolute;width:460px;height:460px;right:-170px;top:-150px;border-radius:50%%;
background:radial-gradient(circle,rgba(74,214,170,.20),rgba(74,214,170,0) 62%%)}
.side::after{content:"";position:absolute;inset:0;pointer-events:none;
background-image:radial-gradient(rgba(140,230,205,.16) 1px,transparent 1px);background-size:22px 22px;
opacity:.35;
-webkit-mask-image:linear-gradient(120deg,transparent 42%%,#000 100%%);
mask-image:linear-gradient(120deg,transparent 42%%,#000 100%%)}
.brand{display:flex;align-items:center;gap:10px;position:relative;z-index:1}
.mark{width:30px;height:30px;display:grid;place-items:center;filter:drop-shadow(0 0 10px rgba(120,232,196,.35))}
.brand b{font-size:15px;font-weight:650;letter-spacing:-.01em;color:#F2FAF6}
.brand em{font-style:normal;color:#7FE0BD}
.brand .tag{margin-left:2px;font:10px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.16em;
color:rgba(160,235,210,.7);border:1px solid rgba(126,196,175,.28);border-radius:3px;padding:4px 6px}
.kicker{position:relative;z-index:1;font:10.5px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.3em;
color:rgba(126,224,192,.72)}
.side h1{margin:0;position:relative;z-index:1;
font-family:"Source Han Serif SC","Songti SC",Georgia,serif;font-size:30px;font-weight:600;line-height:1.28;letter-spacing:.01em;
background:linear-gradient(180deg,#F4FBF7 20%%,#A7D9C6 100%%);-webkit-background-clip:text;background-clip:text;color:transparent}
.side .desc{margin:-8px 0 0;position:relative;z-index:1;font-size:12.5px;line-height:1.8;color:rgba(214,235,226,.66);max-width:34em}
.status{display:flex;gap:8px;flex-wrap:wrap;position:relative;z-index:1}
.chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:999px;
font:11px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.06em;color:rgba(190,235,216,.86);
background:rgba(24,60,52,.55);border:1px solid rgba(126,196,175,.2)}
.chip i{width:6px;height:6px;border-radius:50%%;background:#57E0A9;box-shadow:0 0 0 3px rgba(87,224,169,.16);
animation:pulse 2.4s ease-in-out infinite}
.pts{margin:auto 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:9px;
font-size:12.5px;color:rgba(214,235,226,.78);position:relative;z-index:1}
.pts li{display:flex;gap:9px;align-items:flex-start}
.pts li::before{content:">";font-family:"Cascadia Mono",Consolas,monospace;color:#5FD3AC;font-size:11px;line-height:1.7}
.meta{position:relative;z-index:1;padding-top:14px;border-top:1px solid rgba(126,196,175,.14);
font:11px/1.7 "Cascadia Mono",Consolas,monospace;color:rgba(190,220,208,.42);letter-spacing:.02em;
display:flex;justify-content:space-between;align-items:baseline;gap:8px 14px;flex-wrap:wrap}
.meta span{white-space:nowrap}
.form{position:relative;z-index:1;padding:42px 38px 30px;display:flex;flex-direction:column;
background:linear-gradient(180deg,rgba(13,21,19,.92),rgba(9,15,14,.96))}
.form h2{margin:0;font-size:19px;font-weight:600;letter-spacing:.01em;color:#F2FAF6}
.form .sub{margin:7px 0 0;font-size:12px;color:rgba(180,205,195,.62)}
.err{margin-top:16px;padding:10px 12px;border-radius:6px;font-size:12.5px;
background:rgba(150,40,36,.18);border:1px solid rgba(214,96,84,.34);border-left:3px solid #E0665A;color:#FFD8D2}
.field{margin-top:18px}
label{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:7px;
font-size:12.5px;font-weight:550;color:#A9BDB6}
label .k{font:10px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.18em;color:rgba(140,190,172,.55)}
input{width:100%%;height:42px;padding:0 12px;border-radius:6px;font:inherit;font-size:13.5px;color:#EEF8F3;
background:rgba(4,10,9,.72);border:1px solid rgba(126,196,175,.18);
transition:border-color .16s,box-shadow .16s,background .16s}
input::placeholder{color:rgba(150,178,168,.45)}
input:hover{border-color:rgba(126,196,175,.3)}
input:focus{outline:none;border-color:#4FD1A5;background:rgba(6,15,13,.9);
box-shadow:0 0 0 4px rgba(79,209,165,.14),0 0 24px -8px rgba(79,209,165,.45)}
input:focus-visible{outline:2px solid #4FD1A5;outline-offset:1px}
button{display:flex;align-items:center;justify-content:center;gap:10px;width:100%%;height:44px;margin-top:26px;
border:0;border-radius:6px;cursor:pointer;color:#04120E;font:600 14px/1 inherit;letter-spacing:.1em;
background:linear-gradient(180deg,#7FE7C2 0%%,#43C79A 100%%);
box-shadow:0 10px 26px -14px rgba(79,209,165,.9),0 0 0 1px rgba(255,255,255,.16) inset;
transition:transform .14s,box-shadow .16s,filter .16s}
button .arr{font-family:"Cascadia Mono",Consolas,monospace;transition:transform .16s}
button:hover{filter:brightness(1.05);box-shadow:0 14px 30px -14px rgba(79,209,165,1),0 0 0 1px rgba(255,255,255,.2) inset}
button:hover .arr{transform:translateX(3px)}
button:active{transform:translateY(1px)}
button:focus-visible{outline:2px solid #A9F5D8;outline-offset:3px}
@keyframes beam{0%%{opacity:0;transform:translateX(-60%%)}18%%{opacity:1}50%%{opacity:.7;transform:translateX(60%%)}100%%{opacity:0;transform:translateX(60%%)}}
@keyframes pulse{0%%,100%%{opacity:1}50%%{opacity:.35}}
@media (max-width:860px){
.shell{grid-template-columns:minmax(0,1fr);max-width:460px}
.side{padding:30px 26px 22px;border-right:0;border-bottom:1px solid rgba(126,196,175,.12)}
.side h1{font-size:24px}
.pts{display:none}
.form{padding:28px 26px 24px}
}
@media (prefers-reduced-motion:reduce){
.shell::before,.chip i{animation:none}
button,.arr{transition:none}
}
</style>
</head>
<body>
<div class="shell">
  <section class="side">
    <div class="brand">
      <span class="mark"><svg viewBox="0 0 64 64" width="30" height="30" aria-hidden="true"><path fill-rule="evenodd" fill="#E6EFEA" d="M15 11H30A21 21 0 0 1 30 53H15Z M45 32L36.02 44.36L21.48 39.64L21.48 24.36L36.02 19.64Z"/></svg></span>
      <b>5<em>Do</em></b>
      <span class="tag">AISAFE</span>
    </div>
    <div class="kicker">SECURITY ASSESSMENT CONSOLE</div>
    <h1>AI安全<br>综合评估平台</h1>
    <p class="desc">面向大模型应用与基础设施的自动化风险评估，覆盖任务编排、证据留存与报告归档。</p>
    <div class="status">
      <span class="chip"><i></i>系统在线</span>
      <span class="chip">任务 · 存档 · 可复跑</span>
    </div>
    <ul class="pts">
      <li>多账号登录，操作身份贯穿任务与审计</li>
      <li>评估任务默认存档，结果可回看、可复跑</li>
      <li>报告按任务归档，支持随时导出</li>
    </ul>
    <div class="meta"><span>ACCESS RESTRICTED · 授权人员专用</span><span>5Do @ Usst &amp; Zhuque Lab</span></div>
  </section>
  <form class="form" method="post" action="/login" aria-label="账号登录">
    <h2>账号登录</h2>
    <p class="sub">请输入账号与口令后进入控制台</p>
    %s
    <input type="hidden" name="next" value="%s">
    <div class="field">
      <label for="username">账号<span class="k">ACCESS ID</span></label>
      <input id="username" name="username" autocomplete="username" autocapitalize="off" spellcheck="false" value="%s" placeholder="请输入账号" required autofocus>
    </div>
    <div class="field">
      <label for="password">口令<span class="k">PASSPHRASE</span></label>
      <input id="password" name="password" type="password" autocomplete="current-password" placeholder="请输入口令" required>
    </div>
    <button type="submit">登 录<span class="arr">→</span></button>
  </form>
</div>
</body>
</html>`
