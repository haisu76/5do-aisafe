#!/bin/bash
# 一键重建并部署 5Do 大模型安全评估平台（AI-Infra-Guard）
#
# 用法：
#   ./dev-rebuild.sh                  # 前端 + 后端全量重建，然后重启服务
#   ./dev-rebuild.sh --go-only        # 只改了 Go 代码，跳过前端构建（更快）
#   SKIP_RESTART=1 ./dev-rebuild.sh   # 只构建不重启
#
# 说明：
#   - 前端构建产物会被拷贝到 common/websocket/static/，再被 go:embed 打进二进制
#   - 所以「改前端」也必须重新编译 Go 二进制，否则页面不会更新
set -euo pipefail

cd /opt/AI-Infra-Guard

export PATH=/usr/local/node/bin:/usr/local/go/bin:$PATH
export GOPROXY=https://goproxy.cn,direct
export GOSUMDB=sum.golang.google.cn
export GOTOOLCHAIN=local
export GOFLAGS=-mod=mod

GO_ONLY=0
[ "${1:-}" = "--go-only" ] && GO_ONLY=1

if [ "$GO_ONLY" = "0" ]; then
  echo "[1/4] 构建前端 (tsc + vite) ..."
  ( cd frontend && pnpm exec tsc -b && pnpm exec vite build --mode openSource )

  echo "[2/4] 拷贝静态资源到 common/websocket/static ..."
  rm -rf common/websocket/static
  mkdir -p common/websocket/static
  cp -a frontend/dist/. common/websocket/static/
else
  echo "[1-2/4] 跳过前端构建（--go-only）"
fi

echo "[3/4] 编译 Go 二进制 ..."
CGO_ENABLED=0 GOOS=linux go build \
  -ldflags="-s -w" -trimpath -buildvcs=false \
  -o ai-infra-guard.new ./cmd/cli/main.go
mv -f ai-infra-guard.new ai-infra-guard
chmod 755 ai-infra-guard
echo "      -> $(ls -lh ai-infra-guard | awk '{print $5}') $(date '+%F %T')"

if [ "${SKIP_RESTART:-0}" = "1" ]; then
  echo "[4/4] SKIP_RESTART=1，未重启服务"
  exit 0
fi

echo "[4/4] 重启服务 ..."
sudo systemctl restart ai-infra-guard
sleep 5
systemctl is-active ai-infra-guard
curl -s -o /dev/null -w "本地 http=%{http_code}\n" --max-time 8 http://127.0.0.1:8088/
echo "完成。日志：tail -f /opt/AI-Infra-Guard/logs/stdout.log"
