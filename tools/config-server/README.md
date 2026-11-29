# 游戏配置管理平台

把《西游记 81 难》原先散落的配置统一到一个可服务端部署的后台，覆盖五类：

| 分类 | 配置项 | 文件 |
|---|---|---|
| 场景配置 | 地形模板 / 关卡规格 / 关卡布局 | `terrain.json` · `trialSpec.json` · `levels/ch1.json` |
| 人物动作 | 小兵动作 / 角色动作 | `minionAnim.json` · `charAnim.json` |
| 技能特效 | 图鉴与技能 | `bestiary.json`（81 Boss + 8 小兵 + 4 技能） |
| 物品装备 | 技能卡与装备 / 掉落表 | `skillCards.json` · `lootTable.json` |
| 伤害管理 | 撤离攻坚 | `extractSiege.json` |

**不改动 7458 关卡搭建服务**：本平台是独立服务（默认 7460），两者共用 `levels/ch1.json`，改哪边都立即对另一边可见。

## 一、本地启动（零依赖，只要 Node.js）

```bash
cd xiyouji-cocos
bash tools/config-server/start.sh          # 推荐：先查端口再启动
# 打开 http://localhost:7460/
```

换端口 / 带令牌：`bash tools/config-server/start.sh 7461 abc123`

停止：`bash tools/config-server/stop.sh`

**一键自检**：`bash tools/config-server/check.sh` —— 逐项验证页面 / 健康检查 / 清单 / 配置读取 / 图片，全 200 才正常。

> **页面打不开但 health 正常（500 `execution attempt 不存在或已关闭`）**：
> 某些沙箱 / 后台运行环境里，长驻进程的磁盘文件句柄会过期，之后所有 `readFileSync` 返回 500。
> 本服务已在**启动时把页面、9 份配置、1040 张图片、备份全部预热进内存**，运行期读操作不碰磁盘，
> 因此不会再触发该错误；写操作仍落盘并同步刷新缓存。真实 CVM + PM2 环境不受影响。
> 遇到异常先跑 `bash tools/config-server/check.sh` 定位。

> **报「启动失败 EADDRINUSE」怎么办**：说明 7460 上已经有服务在跑了（可能是另一处启动的实例）。
> 直接打开 http://localhost:7460/ 复用即可，不必再启动；要重启就先 `bash tools/config-server/stop.sh`。
> 服务端已对端口占用给了友好提示，不再甩一屏 Node 堆栈。
>
> 也可以完全绕过脚本：`node tools/config-server/server.js`（默认 127.0.0.1:7460）、
> `PORT=8080 node tools/config-server/server.js`（换端口）。

## 二、服务器部署（CVM + PM2 + Nginx）

```bash
# 1) 上传工程到 CVM 后，先用环境变量设好令牌（重要：别裸奔公网）
export ADMIN_TOKEN="$(openssl rand -hex 16)"
echo "记住这个 token：$ADMIN_TOKEN"

# 2) PM2 启动（ecosystem 里已设 HOST=0.0.0.0 PORT=7460）
cd /data/xiyouji-cocos
mkdir -p logs
pm2 start tools/config-server/ecosystem.config.js
pm2 save && pm2 startup   # 开机自启

# 3) 若 ecosystem 里没写 ADMIN_TOKEN，用环境变量覆盖重启：
ADMIN_TOKEN="$ADMIN_TOKEN" pm2 restart xiyouji-config --update-env

# 4) Nginx 反代（可选但推荐）
sudo cp tools/config-server/nginx.conf.example /etc/nginx/conf.d/config.conf
sudo sed -i 's/config.example.com/你的域名或IP/' /etc/nginx/conf.d/config.conf
sudo nginx -t && sudo systemctl reload nginx
```

页面右上角输入令牌即可（存浏览器 localStorage）。

### 常用运维命令

```bash
pm2 status xiyouji-config          # 状态
pm2 logs xiyouji-config --lines 50 # 日志
pm2 restart xiyouji-config         # 重启
curl http://127.0.0.1:7460/api/health   # 健康检查
```

## 三、API 一览

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/health` | 健康检查（无需令牌） |
| GET | `/api/catalog` | 配置清单 + 每条状态 |
| GET | `/api/config/:key` | 读取配置 |
| PUT | `/api/config/:key` | 保存（校验 → 备份 → 原子写） |
| POST | `/api/config/:key/validate` | 仅校验 |
| GET | `/api/config/:key/backups` | 备份列表 |
| GET | `/api/config/:key/backups/:stamp` | 读某份备份 |
| POST | `/api/config/:key/restore` | 恢复 `{stamp}` |
| GET | `/api/config/:key/download` | 下载原始 JSON |
| POST | `/api/generate/:key` | 生成客户端代码（当前支持 `charAnim`） |

`key` 走白名单，见 `server.js` 的 `CATALOG`。

## 四、安全与数据安全

- **路径白名单**：只能读写 `CATALOG` 里登记的文件，杜绝路径穿越。
- **令牌鉴权**：设了 `ADMIN_TOKEN` 后所有 API 需带 `X-Admin-Token` 头；不设则仅限本机使用。
- **写入前校验**：每条配置有校验器（如 Boss 必须 81 条、章节 requiredPower 必须是数字），不合法直接 422 拒绝，旧文件不动。
- **自动备份**：每次保存前复制到 `backup/<key>/`，保留最近 30 份，可一键回滚。备份放工程外，不会被 Cocos 当资源导入。
- **原子写**：先写 `.tmp-config` 再 rename，断电不会留下半个 JSON。

## 五、角色动作配置的两步流程

角色动作以前硬编码在 `Characters.ts`，现在改由 `charAnim.json` 统一维护：

1. 平台 → 人物动作 → 角色动作 → 改帧数 / 画布 / 攻击窗口 → **保存到工程**
2. 点工具栏 **生成客户端数据** → 写回 `assets/scripts/core/Characters.generated.ts`

`Characters.ts` 只做类型标注与转发（`CHARACTERS = CHARACTERS_DATA`），客户端仍是同步常量，加载时机不变。改完重新构建即可。

> 唐僧是 trim 帧（`w/h=0`、`dxTable=true`），三个徒弟是固定画布帧（`pad=8`、`from/to` 是攻击播放窗口）——不懂就别动这些字段，先备份。

## 六、目录结构

```
tools/config-server/
├── server.js                 服务端（零依赖）
├── admin.html                管理后台（单文件）
├── ecosystem.config.js       PM2 配置
├── nginx.conf.example        Nginx 反代示例
├── README.md                 本文档
└── backup/<key>/*.json       自动备份（运行时生成）
```
