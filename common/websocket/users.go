// 5Do 账号管理：管理员引导、用户列表/新增/停用启用/重置口令/角色调整。
//
// 兜底策略：
//   - 启动时若 users 表里没有 AIG_AUTH_USER（默认 admin）这个账号，就用
//     db/auth.json / 环境变量里的口令摘要创建一个启用状态的管理员；
//   - users 表被清空或库损坏时，重新启动即可恢复该管理员账号，
//     期间老的单口令登录仍可直接进入（见 auth.go 的兼容路径）。
package websocket

import (
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/Tencent/AI-Infra-Guard/pkg/database"
	"github.com/gin-gonic/gin"
)

var usernamePattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{3,32}$`)

func newUserID() string {
	return fmt.Sprintf("u_%d", time.Now().UnixNano())
}

// bootstrapAdmin 确保兜底管理员账号存在且可用。
func (c *authConfig) bootstrapAdmin() error {
	store := c.userStore()
	if store == nil || !c.Enabled || strings.TrimSpace(c.PassSHA) == "" {
		return nil
	}
	username := strings.TrimSpace(c.User)
	now := time.Now().UnixMilli()
	u, err := store.GetUser(username)
	if err != nil || u == nil {
		return store.CreateUser(&database.User{
			UserID:      newUserID(),
			Username:    username,
			Email:       username + "@5do.local",
			PasswordSHA: c.PassSHA,
			Role:        authRoleAdmin,
			IsActive:    true,
			FirstLogin:  false,
			CreatedAt:   now,
			UpdatedAt:   now,
		})
	}
	updates := map[string]interface{}{}
	if strings.TrimSpace(u.PasswordSHA) == "" {
		updates["password_sha"] = c.PassSHA
	}
	if u.Role != authRoleAdmin {
		updates["role"] = authRoleAdmin
	}
	if !u.IsActive {
		updates["is_active"] = true
	}
	if len(updates) == 0 {
		return nil
	}
	return store.UpdateUser(username, updates)
}

func userJSON(u *database.User) gin.H {
	return gin.H{
		"username":    u.Username,
		"email":       u.Email,
		"role":        u.Role,
		"isActive":    u.IsActive,
		"firstLogin":  u.FirstLogin,
		"lastLoginAt": u.LastLoginAt,
		"createdAt":   u.CreatedAt,
		"updatedAt":   u.UpdatedAt,
	}
}

func needAdmin(c *gin.Context, cfg *authConfig) bool {
	user, role := currentUser(c)
	if user == "" {
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
			"status": 1, "message": "未登录或登录已失效，请重新登录", "data": nil,
		})
		return false
	}
	if role != authRoleAdmin {
		cfg.audit(user, "user_admin", "", "forbidden "+c.Request.URL.Path, realRemoteIP(c.Request))
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
			"status": 1, "message": "需要管理员权限", "data": nil,
		})
		return false
	}
	return true
}

func normalizeRole(role string) string {
	switch strings.ToLower(strings.TrimSpace(role)) {
	case authRoleAdmin:
		return authRoleAdmin
	case authRoleUser, "":
		return authRoleUser
	}
	return ""
}

func validNewPassword(pass string) string {
	if len(pass) < authMinPassLen {
		return fmt.Sprintf("口令至少 %d 位", authMinPassLen)
	}
	return ""
}

// registerUserRoutes 需在鉴权中间件之后注册；所有接口仅管理员可调用。
func registerUserRoutes(r *gin.Engine, cfg *authConfig) {
	r.GET("/api/v1/users", func(c *gin.Context) {
		if !needAdmin(c, cfg) {
			return
		}
		store := cfg.userStore()
		if store == nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "用户存储未就绪", "data": nil})
			return
		}
		users, err := store.ListUsers()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "读取用户列表失败: " + err.Error(), "data": nil})
			return
		}
		items := make([]gin.H, 0, len(users))
		for _, u := range users {
			items = append(items, userJSON(u))
		}
		c.JSON(http.StatusOK, gin.H{"status": 0, "message": "ok", "data": gin.H{
			"items": items, "total": len(items),
		}})
	})

	r.POST("/api/v1/users", func(c *gin.Context) {
		if !needAdmin(c, cfg) {
			return
		}
		var body struct {
			Username string `json:"username"`
			Password string `json:"password"`
			Role     string `json:"role"`
			Email    string `json:"email"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "请求格式错误", "data": nil})
			return
		}
		body.Username = strings.TrimSpace(body.Username)
		if !usernamePattern.MatchString(body.Username) {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "账号需为 3-32 位字母、数字或 _ . -", "data": nil})
			return
		}
		if msg := validNewPassword(body.Password); msg != "" {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": msg, "data": nil})
			return
		}
		role := normalizeRole(body.Role)
		if role == "" {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "角色只能是 admin 或 user", "data": nil})
			return
		}
		store := cfg.userStore()
		if store == nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "用户存储未就绪", "data": nil})
			return
		}
		if existing, err := store.GetUser(body.Username); err == nil && existing != nil {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "账号已存在", "data": nil})
			return
		}
		email := strings.TrimSpace(body.Email)
		if email == "" {
			email = body.Username + "@5do.local"
		}
		if !strings.Contains(email, "@") {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "邮箱格式不正确", "data": nil})
			return
		}
		now := time.Now().UnixMilli()
		u := &database.User{
			UserID:      newUserID(),
			Username:    body.Username,
			Email:       email,
			PasswordSHA: sha256Hex(body.Password),
			Role:        role,
			IsActive:    true,
			FirstLogin:  true,
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		if err := store.CreateUser(u); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "创建账号失败: " + err.Error(), "data": nil})
			return
		}
		actor, _ := currentUser(c)
		cfg.audit(actor, "user_create", u.Username, "role="+role, realRemoteIP(c.Request))
		c.JSON(http.StatusOK, gin.H{"status": 0, "message": "账号已创建", "data": userJSON(u)})
	})

	r.PUT("/api/v1/users/:username", func(c *gin.Context) {
		if !needAdmin(c, cfg) {
			return
		}
		target := strings.TrimSpace(c.Param("username"))
		var body struct {
			IsActive *bool  `json:"isActive"`
			Role     string `json:"role"`
			Password string `json:"password"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "请求格式错误", "data": nil})
			return
		}
		store := cfg.userStore()
		if store == nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "用户存储未就绪", "data": nil})
			return
		}
		u, err := store.GetUser(target)
		if err != nil || u == nil {
			c.JSON(http.StatusNotFound, gin.H{"status": 1, "message": "账号不存在", "data": nil})
			return
		}

		actor, _ := currentUser(c)
		updates := map[string]interface{}{}
		detail := []string{}

		if body.Role != "" {
			role := normalizeRole(body.Role)
			if role == "" {
				c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "角色只能是 admin 或 user", "data": nil})
				return
			}
			if role != u.Role {
				updates["role"] = role
				detail = append(detail, "role="+role)
			}
		}

		if body.IsActive != nil && *body.IsActive != u.IsActive {
			if !*body.IsActive {
				if target == actor {
					c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "不能停用当前登录账号", "data": nil})
					return
				}
				if u.Role == authRoleAdmin && u.IsActive {
					count, err := store.CountActiveAdmins()
					if err != nil {
						c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "校验管理员数量失败: " + err.Error(), "data": nil})
						return
					}
					if count <= 1 {
						c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "至少保留一个启用状态的管理员", "data": nil})
						return
					}
				}
			}
			updates["is_active"] = *body.IsActive
			detail = append(detail, fmt.Sprintf("is_active=%t", *body.IsActive))
		}

		// 角色降级也需保证仍有可用管理员
		if newRole, ok := updates["role"].(string); ok && u.Role == authRoleAdmin && newRole != authRoleAdmin {
			if target == actor {
				c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "不能降级当前登录账号", "data": nil})
				return
			}
			count, err := store.CountActiveAdmins()
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "校验管理员数量失败: " + err.Error(), "data": nil})
				return
			}
			if count <= 1 {
				c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": "至少保留一个启用状态的管理员", "data": nil})
				return
			}
		}

		if body.Password != "" {
			if msg := validNewPassword(body.Password); msg != "" {
				c.JSON(http.StatusBadRequest, gin.H{"status": 1, "message": msg, "data": nil})
				return
			}
			updates["password_sha"] = sha256Hex(body.Password)
			updates["first_login"] = false
			detail = append(detail, "password_reset")
		}

		if len(updates) == 0 {
			c.JSON(http.StatusOK, gin.H{"status": 0, "message": "无变更", "data": userJSON(u)})
			return
		}
		if err := store.UpdateUser(target, updates); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"status": 1, "message": "更新账号失败: " + err.Error(), "data": nil})
			return
		}
		cfg.audit(actor, "user_update", target, strings.Join(detail, ","), realRemoteIP(c.Request))

		updated, err := store.GetUser(target)
		if err != nil || updated == nil {
			c.JSON(http.StatusOK, gin.H{"status": 0, "message": "账号已更新", "data": nil})
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": 0, "message": "账号已更新", "data": userJSON(updated)})
	})
}
