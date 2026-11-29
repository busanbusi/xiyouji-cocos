# 统一工作台 · 一个入口整合三个界面

**http://localhost:7470/** —— 顶部三个标签，直接内嵌你现有的完整页面：

| 标签 | 内容 | 后端 |
|---|---|---|
| 🗺 关卡搭建 | 你熟悉的关卡搭建平台原界面，**81 关原样可编辑**（门点位/搜索点/贴图全在） | 7458 |
| 🦶 小兵动作预览 | 序列帧预览 + 程序化动作预览 | 本地静态页 |
| ⚙ 配置管理 | 五类九项统一配置 | 7460 |

## 为什么不重写界面

关卡搭建平台是一个 26 万字节的成熟单文件应用，圆顶门、门点位、搜索点、贴图都已调好。
之前用"简化版重画关卡"是错的（只显示工程里的 4 关，还说瞎造关卡）。
现在门户**原样内嵌**该页面，你的关卡数据和交互一个都不动。

## 81 关数据是怎么找回来的

你在 7458 搭建的关卡存在**浏览器 localStorage**（键 `gengking.levelStudio.v1`，441KB），
共 81 关、3437 个房间；而工程文件 `assets/resources/levels/ch1.json` 之前只有 4 关
（那是我早期导出的旧数据）。

已从浏览器导出 81 关落盘到 `ch1.json`（1.2MB），并留了两份备份：
- `tools/level-server/backup/ch1-before81-*.json`（导出前的旧 4 关）
- `tools/level-server/backup/localStorage-81-levels-*.json`（浏览器原始快照）

## 启动

本地（三个终端分别跑）：

```bash
cd xiyouji-cocos
PORT=7458 node tools/level-server/server.js   # 关卡搭建
PORT=7460 node tools/config-server/server.js  # 配置管理
PORT=7470 node tools/portal/server.js         # 统一门户
```

服务器部署（PM2 一键）：

```bash
pm2 start tools/portal/ecosystem.config.js && pm2 save
```

查看端口状态：`bash tools/portal/start.sh`

## 数据同步说明

- 7458 和 7460 都有**内存缓存**（启动预热页面/配置/图片）。若外部脚本改了 `ch1.json`，
  调 `POST http://127.0.0.1:7458/api/recache` 刷新；配置侧对应 `POST :7460/api/recache`。
- 在门户的关卡搭建里保存关卡 → 走 7458 原有 `/api/level` → 写 `ch1.json`，同时刷新缓存。
- 三个服务都只绑本地端口时，用 Nginx 反代 7470 对外即可；7458/7460 不必暴露公网。

### ⚠ 根 /api/* 必须转发到 7458（不要删）

关卡搭建平台页面里的 `fetch` 全是**相对根路径**（`/api/health`、`/api/chapter`、
`/api/level`、`/api/art`）。iframe 的 src 虽然是 `/studio/`，但页面在浏览器里认为自己的
域名是门户（7470），这些相对路径会打到 **7470 的根 `/api/*`**，而不是 `/studio/api/*`。

门户 server.js 里这段不能删：

```js
if (p.startsWith('/api/')) return proxy(req, res, STUDIO_PORT, '');
```

否则页面探测服务失败 → 退回 7470 这个全新 origin 的空 localStorage → 现场 seed 一套
默认关卡，表现就是「素材/门框全丢、关卡像新生成的」。门户自身存活探针已改到
`/portal/health`，不与 `/api/health` 冲突。

## 第 1 关木门素材被覆盖过，已恢复

导出 81 关时用的是浏览器 localStorage 快照，那份快照的 `artDoors`/`artBase` 是空的，
把之前替换好的第 1 关木门素材引用覆盖丢了（素材文件本身一直在 `art/box/` 没动）。

- 旧工程备份 `tools/level-server/backup/ch1-before81-*.json` 里完整保存着第 1 关的
  底图 + 14 扇木门点位/纹理（含 4 扇圆顶门 arch 0.45~0.6）+ wood 主题配色。
- 用 `node tools/level-server/restore-art.js ch1 1 <备份文件>` 一键并回素材字段
  （只并 `artBase`/`artDoors`/`theme*`，不动几何和其余 80 关），写前自动备份。
- 第 1 关几何同样被覆盖过（320 宽 / 3 层 → 170 宽 / 10 层），与按下 320 标定的底图、
  门框对不上，表现为「房间长度不对」。用 `node tools/level-server/restore-geo.js ch1 1 <备份文件>`
  恢复 `box` 几何值 + `layers`/`stairs`/`entities`（保留素材字段和其余 80 关）。
- 两个脚本写前都自动备份到 `backup/`；恢复后调 `POST /api/recache` 刷新缓存。
- 校验：服务端 `PUT /api/level` 对恢复后的第 1 关返回 200，81 关数不变。
