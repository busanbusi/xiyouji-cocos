#!/usr/bin/env bash
# 统一工作台 · 单进程启动指引
# ============================================================
# 现在只有一个端口，一条命令：
#   cd xiyouji-cocos && node tools/portal/server.js
#
# 页面入口（都在 7470 下）：
#   http://localhost:7470/          统一首页
#   http://localhost:7470/studio/   关卡搭建（81 关）
#   http://localhost:7470/config/   配置管理
#   http://localhost:7470/minion    小兵预览
#
# 常驻部署（推荐）：
#   pm2 start tools/portal/ecosystem.config.js && pm2 save
#
# 原 7458 / 7460 两个服务已并入本进程，不再监听端口。
# ============================================================
set -e
cd "$(dirname "$0")/../.."

PORT="${PORT:-7470}"
if lsof -tiTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "✓ $PORT 已在运行：http://localhost:$PORT/"
else
  echo "✗ $PORT 未启动。执行：node tools/portal/server.js"
fi
echo "统一工作台：http://localhost:$PORT/"
