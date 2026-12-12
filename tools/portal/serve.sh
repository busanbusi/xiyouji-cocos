#!/usr/bin/env bash
# 统一工作台 · 可见式前台启动
# ============================================================
# 双击或在终端里跑：
#   bash tools/portal/serve.sh
#
# 效果：占用当前终端窗口跑 node，日志直接打在屏上。
# 停止：Ctrl + C，或直接关掉这个终端窗口。
# 不会再有后台隐形进程。
# ============================================================
cd "$(dirname "$0")/../.." || exit 1

PORT="${PORT:-7470}"

if lsof -tiTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "· $PORT 已有进程在跑（pid $(lsof -tiTCP:"$PORT" -sTCP:LISTEN | tr '\n' ' ')），先执行："
  echo "  bash tools/portal/stop.sh"
  echo
  read -r -p "按回车关闭此窗口…" _
  exit 1
fi

echo "════════════════════════════════════════════════════"
echo " 统一工作台 · 端口 $PORT"
echo " 关闭本窗口 或 Ctrl+C 即停止（无后台残留）"
echo "════════════════════════════════════════════════════"
echo

exec node tools/portal/server.js
