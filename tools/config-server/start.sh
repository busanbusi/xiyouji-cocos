#!/usr/bin/env bash
# 游戏配置管理平台 · 一键启动
# 用法：bash tools/config-server/start.sh [端口] [令牌]
#   bash tools/config-server/start.sh                 # 127.0.0.1:7460，无令牌
#   bash tools/config-server/start.sh 7460 abc123     # 指定端口与令牌
set -e
cd "$(dirname "$0")/../.."

PORT="${1:-7460}"
TOKEN="${2:-}"

if lsof -tiTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "✗ 端口 $PORT 已被占用。当前进程："
  lsof -iTCP:"$PORT" -sTCP:LISTEN
  echo ""
  echo "处理：bash tools/config-server/stop.sh  然后重新启动"
  exit 1
fi

if [ -n "$TOKEN" ]; then
  echo "启动：0.0.0.0:$PORT（令牌已启用）"
  HOST=0.0.0.0 PORT="$PORT" ADMIN_TOKEN="$TOKEN" node tools/config-server/server.js
else
  echo "启动：127.0.0.1:$PORT"
  PORT="$PORT" node tools/config-server/server.js
fi
