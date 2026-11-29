#!/usr/bin/env bash
# 统一工作台 · 启动指引
# ============================================================
# 三个服务各占一个端口，各自独立启动（不要在同一终端前台连起三个）。
# 打开统一入口：http://localhost:7470/
#
# 终端 1（关卡搭建，含你真实的 81 关）：
#   cd xiyouji-cocos && PORT=7458 node tools/level-server/server.js
# 终端 2（配置管理）：
#   cd xiyouji-cocos && PORT=7460 node tools/config-server/server.js
# 终端 3（统一门户）：
#   cd xiyouji-cocos && PORT=7470 node tools/portal/server.js
#
# 或者用 PM2 一次起三个（推荐服务器部署）：
#   pm2 start tools/portal/ecosystem.config.js && pm2 save
# ============================================================
set -e
cd "$(dirname "$0")/../.."

echo "检查端口占用："
for port in 7458 7460 7470; do
  if lsof -tiTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "  ✓ $port 已在运行"
  else
    echo "  ✗ $port 未启动"
  fi
done
echo ""
echo "统一工作台：http://localhost:7470/"
echo "（若某端口未启动，按本文件顶部说明在单独终端启动，或用 PM2 一键起）"
