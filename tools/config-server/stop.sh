#!/usr/bin/env bash
# 游戏配置管理平台 · 一键停止
# 用法：bash tools/config-server/stop.sh [端口]
PORT="${1:-7460}"
PIDS=$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)

if [ -z "$PIDS" ]; then
  echo "端口 $PORT 上没有配置管理服务在跑"
  exit 0
fi

echo "停止端口 $PORT 上的进程：$PIDS"
kill $PIDS
sleep 1
if lsof -tiTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "进程未退出，强制结束"
  kill -9 $PIDS
fi
echo "✓ 已停止"
