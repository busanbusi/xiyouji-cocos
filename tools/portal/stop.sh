#!/usr/bin/env bash
# 统一工作台 · 一键停止
# ============================================================
#   bash tools/portal/stop.sh
#
# 只杀占用 7470 的那个 node 进程，别的 node 进程一律不碰。
# ============================================================
set -e
cd "$(dirname "$0")/../.."

PORT="${PORT:-7470}"
PIDS="$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"

if [ -z "$PIDS" ]; then
  echo "· $PORT 本来就没在运行"
  exit 0
fi

echo "· 停止 $PORT 上的进程：$PIDS"
kill $PIDS 2>/dev/null || true

for _ in $(seq 1 15); do
  sleep 0.2
  if ! lsof -tiTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "✓ 已停止，$PORT 已释放"
    exit 0
  fi
done

echo "· 15 次轮询后仍在，强制结束"
kill -9 $PIDS 2>/dev/null || true
sleep 0.3
if lsof -tiTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "✗ 仍占用 $PORT：$(lsof -tiTCP:"$PORT" -sTCP:LISTEN)"
  exit 1
fi
echo "✓ 已强制停止"
