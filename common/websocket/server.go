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

// @title AI-Infra-Guard 任务API
// @version 1.0
// @description API for managing AI security scanning tasks
// @BasePath /
package websocket

import (
	"embed"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/Tencent/AI-Infra-Guard/common/apichecker"
	"github.com/Tencent/AI-Infra-Guard/common/trpc"
	_ "github.com/Tencent/AI-Infra-Guard/docs"
	version "github.com/Tencent/AI-Infra-Guard/internal/options"
	"github.com/Tencent/AI-Infra-Guard/pkg/database"
	"github.com/gin-gonic/gin"
	swaggerFiles "github.com/swaggo/files"
	ginSwagger "github.com/swaggo/gin-swagger"
	"trpc.group/trpc-go/trpc-go/log"
)

//go:embed static/*
var staticFS embed.FS

func RunWebServer(options *version.Options) {
	// 1. 初始化trpc-go
	if err := trpc.InitTrpc("./trpc_go.yaml"); err != nil {
		log.Fatalf("Trpc-go初始化失败: %v", err)
	}
	log.Infof("Trpc-go initialized successfully: trace_id=system_startup")

	r := gin.Default()
	// 5Do: 登录鉴权（口令保护）。必须在任何路由注册之前注册，才能覆盖全部 handler 与 NoRoute。
	authCfg := loadAuthConfig()
	// 安全响应头需要在注册任何路由之前挂载，否则先注册的 /login 等页面不会经过该中间件
	r.Use(securityHeadersMiddleware())
	registerAuthRoutes(r, authCfg)
	// 请求体上限（防止超大 payload 长时间占用连接）
	r.Use(requestBodyLimitMiddleware(8 << 20))
	r.Use(authMiddleware(authCfg))
	registerPasswordRoutes(r, authCfg) // 需在中间件之后：改口令必须已登录

	// 2. 添加中间件
	//r.Use(middleware.TrpcMiddleware())
	//r.Use(middleware.RequestLoggerMiddleware()) // 添加请求参数日志中间件
	// r.Use(middleware.MetricsMiddleware()) // 移除HTTP监控中间件，依赖TRPC自动监控

	// 3. 初始化数据库和Agentmanager
	dbConfig := database.LoadConfigFromEnv() // 从环境变量加载数据库配置
	db, err := database.InitDB(dbConfig)
	if err != nil {
		log.Errorf("数据库初始化失败: trace_id=system_startup, error=%v", err)

	}
	taskStore := database.NewTaskStore(db)
	if err := taskStore.Init(); err != nil {
		log.Errorf("初始化tasks表失败: trace_id=system_startup, error=%v", err)
		log.Fatalf("初始化tasks表失败: %v", err)
	}

	// 账号体系：接入 users 表并确保兜底管理员存在（口令来自 auth.json / 环境变量）
	authCfg.attachStore(taskStore)
	if err := authCfg.bootstrapAdmin(); err != nil {
		log.Errorf("初始化兜底管理员失败: trace_id=system_startup, error=%v", err)
	}
	registerUserRoutes(r, authCfg)
	// 安全设置：登录 IP 白名单（仅管理员）
	registerSecurityRoutes(r, authCfg)
	// 平台操作日志：统一落库 + 管理员查询接口
	InitOpLog(taskStore, authCfg)
	registerOpLogRoutes(r, authCfg)

	// 初始化模型存储
	modelStore := database.NewModelStore(db)
	if err := modelStore.Init(); err != nil {
		log.Errorf("初始化models表失败: trace_id=system_startup, error=%v", err)

	}
	// 自动添加模型
	modelStore.AutoAddModels()
	if options.APICheckerURL != "" {
		apiCheckerProxy, proxyErr := apichecker.NewWithModelStore(options.APICheckerURL, modelStore)
		if proxyErr != nil {
			log.Errorf("API Checker 代理配置无效: trace_id=system_startup, error=%v", proxyErr)
		} else {
			apiCheckerProxy.EnableConfiguredModelResolution(setupIdentityMiddleware())
			apiCheckerProxy.Register(r)
			log.Infof(
				"API Checker proxy initialized: trace_id=system_startup, upstream=%s",
				options.APICheckerURL,
			)
		}
	}

	// 初始化AgentManager
	agentManager := NewAgentManager()

	// 初始化ModelManager
	modelManager := NewModelManager(modelStore)

	// 初始化文件上传配置（支持环境变量）
	fileConfig := LoadFileUploadConfigFromEnv()

	// 验证文件上传配置
	if err := fileConfig.ValidateConfig(); err != nil {
		log.Errorf("文件上传配置验证失败: trace_id=system_startup, error=%v", err)

	}

	// 初始化SSE管理器
	sseManager := NewSSEManager()

	taskManager := NewTaskManager(agentManager, taskStore, modelStore, fileConfig, sseManager)
	err = taskManager.taskStore.ResetRunningTasks()
	if err != nil {
		log.Fatalf("重置运行中的任务失败: %v", err)
	}

	// 将 TaskManager 注入到 AgentManager
	agentManager.SetTaskManager(taskManager)

	// 为历史已完成任务回填风险汇总（一次性，尽力而为，不阻塞启动）
	go taskManager.BackfillRiskSummaries()

	// 报告归档补齐 + 软删任务留存期清理（启动时一次，之后每 6 小时一次）
	go taskManager.RunArchiveAndRetention()

	// API 版本分组
	v1 := r.Group("/api/v1")
	{
		v1.GET("/images/:path", func(context *gin.Context) {
			path := context.Param("path")
			if strings.Contains(path, "..") {
				context.String(403, "Forbidden")
				return
			}
			// 禁止浏览器按内容嗅探；非图片附件强制下载，避免同源执行脚本
			context.Header("X-Content-Type-Options", "nosniff")
			ext := strings.ToLower(filepath.Ext(path))
			switch ext {
			case ".png", ".jpg", ".jpeg", ".gif", ".webp":
				// 图片可内联展示（扫描截图等）
			default:
				context.Header("Content-Disposition", "attachment")
			}
			context.File(filepath.Join("uploads", path))
		})
		// 1. 知识库模块
		knowledge := v1.Group("/knowledge")
		knowledge.Use(setupIdentityMiddleware())
		{
			// AI应用指纹
			fingerprints := knowledge.Group("/fingerprints")
			{
				// 管理功能（写操作仅管理员：共享知识库对所有账号的扫描结论生效）
				fingerprints.GET("", HandleListFingerprints)
				fingerprints.POST("", requireAdmin(), HandleCreateFingerprint)
				fingerprints.PUT("/:name", requireAdmin(), HandleEditFingerprint)
				fingerprints.DELETE("", requireAdmin(), HandleDeleteFingerprint)
			}
			// 漏洞库
			vulnerabilities := knowledge.Group("/vulnerabilities")
			{
				// 管理功能
				vulnerabilities.GET("", HandleListVulnerabilities())
				vulnerabilities.POST("", requireAdmin(), HandleCreateVulnerability())
				vulnerabilities.PUT("/:cve", requireAdmin(), HandleEditVulnerability)
				vulnerabilities.DELETE("", requireAdmin(), HandleBatchDeleteVulnerabilities)
			}
			// 评测集
			evaluations := knowledge.Group("/evaluations")
			{
				// 管理功能
				evaluations.GET("/:name", HandleGetEvaluationDetail)
				evaluations.GET("", HandleListEvaluations)
				evaluations.POST("", requireAdmin(), HandleCreateEvaluation)
				evaluations.PUT("/:name", requireAdmin(), HandleEditEvaluation)
				evaluations.DELETE("", requireAdmin(), HandleDeleteEvaluation)
			}
			// MCP
			mcp := knowledge.Group("/mcp")
			{
				mcp.GET("names", GetMcpPluginList)
				mcp.GET("", HandleList(MCPROOT, McpLoadFile))
				mcp.POST("", requireAdmin(), HandleCreate(mcpReadAndSave))
				mcp.PUT("/:id", requireAdmin(), HandleEdit(mcpUpdateFunc))
				mcp.DELETE("/:id", requireAdmin(), HandleDelete(mcpDeleteFunc))
			}
			// Prompt Collections
			collections := knowledge.Group("/prompt_collections")
			{
				collections.GET("", HandleList(PromptCollectionsRoot, promptCollectionLoadFile))
				collections.POST("", requireAdmin(), HandleCreate(promptCollectionReadAndSave))
				collections.PUT("/:id", requireAdmin(), HandleEdit(promptCollectionUpdateFunc))
				collections.DELETE("", requireAdmin(), HandleDelete(promptCollectionDeleteFunc))
			}
			agentConfigs := knowledge.Group("/agent")
			{
				agentConfigs.GET("/names", HandleListAgentNames)
				agentConfigs.GET("/:name", HandleGetAgentConfig)
				agentConfigs.POST("/:name", HandleSaveAgentConfig)
				agentConfigs.DELETE("/:name", HandleDeleteAgentConfig)
				agentConfigs.POST("/connect", HandleAgentConnect)
				agentConfigs.POST("/prompt_test", HandleAgentPromptTest)
				agentConfigs.GET("/template", HandleAgentTemplate)
			}
			// 算子列表
			knowledge.GET("/jailbreak", GetJailBreak)
		}
		appSecurity := v1.Group("/app")
		{
			appSecurity.Use(setupIdentityMiddleware())
			// 任务管理
			tasks := appSecurity.Group("/tasks")
			{
				// 获取任务列表接口
				tasks.GET("", func(c *gin.Context) {
					HandleGetTaskList(c, taskManager)
				})
				// 获取任务详情接口
				tasks.GET("/:sessionId", func(c *gin.Context) {
					HandleGetTaskDetail(c, taskManager)
				})
				// 分享任务接口
				tasks.POST("/share", func(c *gin.Context) {
					HandleShare(c, taskManager)
				})
				// SSE接口
				tasks.GET("/sse/:sessionId", func(c *gin.Context) {
					HandleTaskSSE(c, taskManager)
				})
				// 新建任务接口
				tasks.POST("", func(c *gin.Context) {
					HandleTaskCreate(c, taskManager)
				})
				// 文件上传接口（完整文件上传）
				tasks.POST("/uploadFile", func(c *gin.Context) {
					HandleUploadFile(c, taskManager)
				})
				// 分片上传接口
				tasks.POST("/uploadChunk", func(c *gin.Context) {
					HandleUploadFileChunk(c, taskManager)
				})
				// 合并分片接口
				tasks.POST("/mergeChunks", func(c *gin.Context) {
					HandleMergeFileChunks(c, taskManager)
				})
				// 文件下载接口
				tasks.POST("/:sessionId/downloadFile", func(c *gin.Context) {
					HandleDownloadFile(c, taskManager)
				})
				// 编辑任务接口
				tasks.PUT("/:sessionId", func(c *gin.Context) {
					HandleUpdateTask(c, taskManager)
				})
				// 删除任务接口
				tasks.DELETE("/:sessionId", func(c *gin.Context) {
					HandleDeleteTask(c, taskManager)
				})
				// 终止任务接口
				tasks.POST("/:sessionId/terminate", func(c *gin.Context) {
					HandleTerminateTask(c, taskManager)
				})
				// 再次评估接口（复制历史任务参数重新下发）
				tasks.POST("/:sessionId/rerun", func(c *gin.Context) {
					HandleRerunTask(c, taskManager)
				})
				// 报告归档快照下载接口
				tasks.GET("/:sessionId/report", func(c *gin.Context) {
					HandleGetTaskReport(c, taskManager)
				})
			}
			// 模型管理
			models := appSecurity.Group("/models")
			{
				// 获取模型列表接口
				models.GET("", func(c *gin.Context) {
					HandleGetModelList(c, modelManager)
				})
				// 获取模型详情接口
				models.GET("/:modelId", func(c *gin.Context) {
					HandleGetModelDetail(c, modelManager)
				})
				// 创建模型接口
				models.POST("", func(c *gin.Context) {
					HandleCreateModel(c, modelManager)
				})
				// 更新模型接口
				models.PUT("/:modelId", func(c *gin.Context) {
					HandleUpdateModel(c, modelManager)
				})
				// 设置默认模型接口（同一用户仅一条默认）
				models.PUT("/:modelId/default", func(c *gin.Context) {
					HandleSetDefaultModel(c, modelManager)
				})
				// 删除模型接口（支持单个和批量）
				models.DELETE("", func(c *gin.Context) {
					HandleDeleteModel(c, modelManager)
				})
			}
		}
		// 4. Agent 管理
		agents := v1.Group("/agents")
		{
			// 只需要WebSocket入口
			agents.GET("/ws", agentManager.HandleAgentWebSocket())
		}
		// 提供给第三方的api
		taskApi := appSecurity.Group("/taskapi")
		{
			// 创建任务
			taskApi.POST("/tasks", func(c *gin.Context) {
				SubmitTask(c, taskManager)
			})
			// 获取任务状态
			taskApi.GET("/status/:id", func(c *gin.Context) {
				GetTaskStatus(c, taskManager)
			})
			// 获取任务结果
			taskApi.GET("/result/:id", func(c *gin.Context) {
				GetTaskResult(c, taskManager)
			})
			taskApi.POST("/upload", func(c *gin.Context) {
				HandleUploadFile(c, taskManager)
			})
			// 分片上传接口
			taskApi.POST("/uploadChunk", func(c *gin.Context) {
				HandleUploadFileChunk(c, taskManager)
			})
			// 合并分片接口
			taskApi.POST("/mergeChunks", func(c *gin.Context) {
				HandleMergeFileChunks(c, taskManager)
			})
		}
		// version
		v1.GET("/version", func(c *gin.Context) {
			filename := "CHANGELOG.md"
			data, err := os.ReadFile(filename)
			if err != nil {
				data = []byte("")
			}
			c.JSON(http.StatusOK, gin.H{
				"version":   version.GetVersion(),
				"changelog": string(data),
			})
		})

		// system — data directory auto-sync & version check
		system := v1.Group("/system")
		system.Use(setupIdentityMiddleware())
		{
			system.POST("/update-data", requireAdmin(), HandleTriggerDataUpdate)
			system.GET("/update-data", HandleGetUpdateStatus)
			system.GET("/version", HandleVersionCheck)
		// 首页「引擎状态」卡片：探测本机 API Checker 的真实健康状态
		system.GET("/api-checker", func(c *gin.Context) { HandleAPICheckerHealth(c, options.APICheckerURL) })
		}
	}

	// Swagger UI - 必须在 NoRoute 之前注册
	r.GET("/docs/*any", func(c *gin.Context) {
		if c.Request.URL.Path == "/docs/" {
			c.Redirect(302, "/docs/index.html")
		} else {
			ginSwagger.WrapHandler(swaggerFiles.Handler)(c)
		}
	})

	// 静态文件处理
	r.NoRoute(serveStaticFallback)

	log.Infof("Starting WebServer: trace_id=system_startup, addr=%s", options.WebServerAddr)
	if err := r.Run(options.WebServerAddr); err != nil {
		log.Errorf("Could not start WebSocket server: trace_id=system_startup, error=%s", err)
	}
}

func serveStaticFallback(c *gin.Context) {
	path := c.Request.URL.Path
	if strings.HasPrefix(path, "/api/") ||
		path == apichecker.ServicePrefix ||
		strings.HasPrefix(path, apichecker.ServicePrefix+"/") {
		c.JSON(http.StatusNotFound, gin.H{"detail": "API endpoint not found"})
		return
	}

	assetPath := "static" + path
	if path == "/" {
		assetPath = "static/index.html"
	}

	assetData, err := staticFS.ReadFile(assetPath)
	if err != nil {
		assetData, err = staticFS.ReadFile("static/index.html")
		if err != nil {
			c.String(http.StatusInternalServerError, "Internal Server Error")
			return
		}
		c.Header("Content-Type", "text/html")
		c.Data(http.StatusOK, "text/html", assetData)
		return
	}

	mimeType := mime.TypeByExtension(filepath.Ext(assetPath))
	if mimeType == "" {
		mimeType = "text/plain"
	}
	c.Header("Content-Type", mimeType)
	c.Data(http.StatusOK, mimeType, assetData)
}

// securityHeadersMiddleware 统一补齐基础安全响应头，降低点击劫持与 MIME 嗅探风险。
func securityHeadersMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		h := c.Writer.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "SAMEORIGIN")
		h.Set("Referrer-Policy", "same-origin")
		h.Set("Content-Security-Policy", "frame-ancestors 'self'")
		if c.Request.TLS != nil {
			h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}
		c.Next()
	}
}

// requestBodyLimitMiddleware 限制请求体大小，避免超大 JSON 长时间占用连接与内存。
// 上传类接口单独放宽到 64MB（单文件另有 32MB 上限），其余接口 8MB。
func requestBodyLimitMiddleware(maxBytes int64) gin.HandlerFunc {
	return func(c *gin.Context) {
		limit := maxBytes
		if strings.Contains(c.Request.URL.Path, "uploadFile") || strings.Contains(c.Request.URL.Path, "Chunks") {
			limit = 64 << 20
		}
		if c.Request.Body != nil {
			c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, limit)
		}
		c.Next()
	}
}

// requireAdmin 仅允许管理员执行（用于共享知识库、系统数据同步等会影响到全体账号的写操作）。
func requireAdmin() gin.HandlerFunc {
	return func(c *gin.Context) {
		if _, role := currentUser(c); role != authRoleAdmin {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
				"status":  1,
				"message": "需要管理员权限",
				"data":    nil,
			})
			return
		}
		c.Next()
	}
}

// 配置身份认证中间件
func setupIdentityMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		// 1. 优先使用登录会话中的身份（由 authMiddleware 写入）
		username := c.GetString(authUserKey)
		role := c.GetString(authRoleKey)
		// 2. 本机回环内部调用（agent / 扫描器 / 第三方 taskapi）允许通过请求头透传身份
		if username == "" && isLoopback(realRemoteIP(c.Request)) {
			username = strings.TrimSpace(c.GetHeader("username"))
		}
		// 3. 都没有时使用默认的公共用户（仅未启用鉴权或内部调用场景）
		if username == "" {
			username = "public_user"
			role = "public"
		}
		if role == "" {
			role = "user"
		}
		c.Set("username", username)
		c.Set("role", role)
		c.Next()
	}
}
