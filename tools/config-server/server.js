#!/usr/bin/env node
/**
 * 游戏配置管理平台 · 服务端
 * ===========================================================================
 * 把原先散落在 assets/resources/config/*.json、levels/*.json、以及角色动作
 * 注册表里的配置，统一到一个可服务端部署的管理后台。
 *
 * 设计约束：
 *   · 只用 Node 内置模块（http / fs / path / url），无需 npm install；
 *   · 配置路径走 CATALOG 白名单，杜绝路径穿越；
 *   · 每次写入前自动备份到 tools/config-server/backup/<key>/，保留最近 30 份；
 *   · 原子写（tmp + rename），写一半断电不会留下半个 JSON；
 *   · 可选 ADMIN_TOKEN 鉴权，部署到公网时不裸奔；
 *   · HOST / PORT 环境变量可配，本地默认 127.0.0.1:7460，服务器设 0.0.0.0。
 *
 * 用法：
 *   node tools/config-server/server.js                       # 本地 127.0.0.1:7460
 *   HOST=0.0.0.0 PORT=7460 ADMIN_TOKEN=xxx node tools/config-server/server.js
 *   pm2 start tools/config-server/ecosystem.config.js        # 服务器部署
 *
 * API（见 /api/catalog 自描述）：
 *   GET  /api/health
 *   GET  /api/catalog                     配置清单 + 状态
 *   GET  /api/config/:key                 读取配置
 *   PUT  /api/config/:key                 保存配置（校验 + 备份 + 原子写）
 *   POST /api/config/:key/validate        仅校验不落盘
 *   GET  /api/config/:key/backups         备份列表
 *   GET  /api/config/:key/backups/:stamp  读取某份备份
 *   POST /api/config/:key/restore         恢复备份 {stamp}
 *   GET  /api/config/:key/download        下载原始 JSON
 *   POST /api/generate/:key               生成客户端代码（当前支持 charAnim）
 * ===========================================================================
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');                 // xiyouji-cocos
const CONFIG_DIR = path.join(ROOT, 'assets', 'resources', 'config');
const LEVELS_DIR = path.join(ROOT, 'assets', 'resources', 'levels');
const SCRIPTS_DIR = path.join(ROOT, 'assets', 'scripts', 'core');
const BACKUP_DIR = path.join(__dirname, 'backup');
const ADMIN_HTML = path.join(__dirname, 'admin.html');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 7460);
const TOKEN = process.env.ADMIN_TOKEN || '';
const KEEP_BACKUPS = 30;
const MAX_BODY = 32 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml'
};

/* ---------------------------------------------------------------- 配置清单 */

/**
 * 五类配置 → 具体文件。editor 告诉前端用哪种编辑器：
 *   table  = root 指向数组，表格化增删改行；
 *   record = root 指向对象，每个子项一张卡片；
 *   raw    = 整份 JSON 源码编辑。
 */
const CATALOG = [
  {
    key: 'terrain', group: '场景配置', label: '地形模板', icon: '⛰',
    file: 'config/terrain.json', root: 'templates', editor: 'table',
    desc: '9 套地形模板、难度→模板映射与主题兜底，决定每层房间布局与梯子位置。'
  },
  {
    key: 'trialSpec', group: '场景配置', label: '关卡规格', icon: '📜',
    file: 'config/trialSpec.json', root: 'samples', editor: 'table',
    desc: '81 难的任务、目标、主题、章节归属与地形池。'
  },
  {
    key: 'level', group: '场景配置', label: '关卡布局', icon: '🗺',
    file: 'levels/ch1.json', root: 'levels', editor: 'table',
    desc: '关卡搭建平台的产物：房间贴图、门点位、搜索点。与 7458 共用同一份文件。'
  },
  {
    key: 'npcSlots', group: '场景配置', label: 'NPC 站位', icon: '🧍',
    file: 'config/npcSlots.json', root: 'slots', editor: 'table',
    desc: '每关每位 NPC 的站位：layer=楼层（0=底层）、room=房间序号（留空=按 u 在整层里落）、u=房内横向 0~1。'
  },
  {
    key: 'minionAnim', group: '人物动作', label: '小兵动作', icon: '🦶',
    file: 'config/minionAnim.json', root: 'anims', editor: 'record',
    desc: '8 类小兵的行走/攻击程序化动作参数，含 crawl（爬行）/ hop（僵尸跳）步态。'
  },
  {
    key: 'charAnim', group: '人物动作', label: '角色动作', icon: '🏃',
    file: 'config/charAnim.json', root: 'characters', editor: 'table',
    generated: 'Characters.generated.ts',
    desc: '四角色序列帧动作表（帧数/画布/播放窗口）。改完点「生成客户端数据」写回 TS。'
  },
  {
    key: 'bestiary', group: '技能特效', label: '图鉴与技能', icon: '⚡',
    file: 'config/bestiary.json', root: 'skills', editor: 'record',
    desc: '81 Boss、8 小兵、4 角色远程技能的数值与特效参数。'
  },
  {
    key: 'skillCards', group: '物品装备', label: '技能卡与装备', icon: '🃏',
    file: 'config/skillCards.json', root: 'skills', editor: 'record',
    desc: '技能升级卡三轨三档、装备掉率与数值区间。'
  },
  {
    key: 'lootTable', group: '物品装备', label: '掉落表', icon: '🎁',
    file: 'config/lootTable.json', root: 'catalog', editor: 'table',
    desc: '道具掉率、槽位映射与按搜索点的覆盖规则。'
  },
  {
    key: 'extractSiege', group: '伤害管理', label: '撤离攻坚', icon: '🛡',
    file: 'config/extractSiege.json', root: 'chapters', editor: 'table',
    desc: '战力门槛、围攻伤害放大、精英怪参数与 9 章坚守配置。'
  }
];
const BY_KEY = new Map(CATALOG.map(c => [c.key, c]));

/* ---------------------------------------------------------------- 工具函数 */

/** 由清单条目解析出唯一磁盘路径；文件名白名单化，目录用 base 固定 */
function configFile(entry) {
  const isLevel = entry.file.startsWith('levels/');
  const base = isLevel ? LEVELS_DIR : CONFIG_DIR;
  const stem = path.basename(entry.file, '.json').replace(/[^a-zA-Z0-9_\-]/g, '');
  if (!stem) throw new Error('配置名不合法');
  const file = path.join(base, stem + '.json');
  if (path.dirname(file) !== base) throw new Error('非法路径');
  return file;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return fallback; }
}

/* ---------------------------------------------------------------- 内存缓存层
 * 为什么需要：某些沙箱/后台运行环境里，长驻进程的 fs 句柄会过期，
 * 之后所有 readFileSync 抛「execution attempt 不存在或已关闭」→ 页面 500。
 * 解法：启动时（句柄还有效）把页面、配置、图片一次性读进内存，
 * 运行时的读请求全部走缓存，不再碰磁盘。写操作仍落盘并同步刷新缓存。
 * 真实 CVM + PM2 环境不受影响，缓存反而让读更快。
 */
const MEM = {
  html: null,                 // admin.html 的 Buffer
  configs: new Map(),         // key → 已解析配置对象
  meta: new Map(),            // key → {size, mtime}
  assets: new Map(),          // url path → Buffer（静态图片）
  backups: new Map(),         // key → 备份列表 + 备份内容
  stat: null                  // 启动时间
};

/** 启动预热：必须在 fs 句柄有效时执行（进程刚起来就调） */
function warmCache() {
  try { MEM.html = fs.readFileSync(ADMIN_HTML); } catch (e) { console.warn('[cache] 页面预热失败', e.message); }
  for (const c of CATALOG) {
    try {
      const file = configFile(c);
      if (fs.existsSync(file)) {
        MEM.configs.set(c.key, JSON.parse(fs.readFileSync(file, 'utf8')));
        const st = fs.statSync(file);
        MEM.meta.set(c.key, { size: st.size, mtime: st.mtime.toISOString() });
      }
    } catch (e) { console.warn('[cache] 配置预热失败 ' + c.key, e.message); }
  }
  // 递归扫 assets/resources 下的图片，全部读进内存（总量约几十 MB，可接受）
  const walk = dir => {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        if (fs.statSync(full).isDirectory()) walk(full);
        else if (/\.(png|jpe?g|svg|webp)$/i.test(name)) {
          MEM.assets.set('/assets/resources/' + path.relative(RES_ROOT, full).split(path.sep).join('/'),
            fs.readFileSync(full));
        }
      } catch (e) { /* 单张失败跳过 */ }
    }
  };
  walk(RES_ROOT);
  // 备份目录也预热（低频，但句柄过期后仍要能回滚）
  for (const c of CATALOG) {
    try {
      const dir = path.join(BACKUP_DIR, c.key);
      const map = new Map();
      for (const f of fs.readdirSync(dir).filter(x => /^\d+\.json$/.test(x))) {
        map.set(f.replace(/\.json$/, ''), fs.readFileSync(path.join(dir, f), 'utf8'));
      }
      MEM.backups.set(c.key, map);
    } catch (e) { MEM.backups.set(c.key, new Map()); }
  }
  MEM.stat = new Date().toISOString();
  console.log(`[cache] 预热完成：配置 ${MEM.configs.size} 项 · 图片 ${MEM.assets.size} 张 · 页面 ${MEM.html ? MEM.html.length : 0}B`);
}

const RES_ROOT = path.join(ROOT, 'assets', 'resources');

/** 原子写 + 写前备份；备份放工程外，避免 Cocos 把 .json 当资源导入 */
function writeJson(file, key, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    try {
      const dir = path.join(BACKUP_DIR, key);
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15).replace(/\..*$/, '');
      const dest = path.join(dir, stamp + '.json');
      if (!fs.existsSync(dest)) fs.copyFileSync(file, dest);
      const olds = fs.readdirSync(dir).filter(f => /^\d+\.json$/.test(f)).sort();
      while (olds.length > KEEP_BACKUPS) fs.unlinkSync(path.join(dir, olds.shift()));
      // 刷新备份内存缓存
      const map = MEM.backups.get(key) || new Map();
      map.set(stamp, fs.readFileSync(dest, 'utf8'));
      while (map.size > KEEP_BACKUPS) map.delete(map.keys().next().value);
      MEM.backups.set(key, map);
    } catch (e) { /* 备份失败不阻塞写入 */ }
  }
  const tmp = file + '.tmp-config';
  const text = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
  // 同步刷新内存缓存（句柄过期时写盘可能失败，此时至少内存一致）
  MEM.configs.set(key, JSON.parse(JSON.stringify(data)));
  MEM.meta.set(key, { size: Buffer.byteLength(text), mtime: new Date().toISOString() });
  return Buffer.byteLength(text);
}

function backupList(key) {
  const dir = path.join(BACKUP_DIR, key);
  try {
    return fs.readdirSync(dir).filter(f => /^\d+\.json$/.test(f)).sort().reverse().map(stamp => {
      const st = fs.statSync(path.join(dir, stamp));
      return { stamp: stamp.replace(/\.json$/, ''), size: st.size, mtime: st.mtime.toISOString() };
    });
  } catch (e) { return []; }
}

function backupFile(key, stamp) {
  const safe = String(stamp || '').replace(/[^0-9]/g, '');
  const file = path.join(BACKUP_DIR, key, safe + '.json');
  if (!safe || !file.startsWith(path.join(BACKUP_DIR, key))) throw new Error('备份名不合法');
  return file;
}

function send(res, code, body, type, headers) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  res.writeHead(code, Object.assign({
    'Content-Type': type || 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store'
  }, headers || {}));
  res.end(buf);
}
function json(res, code, obj) { send(res, code, JSON.stringify(obj)); }

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('请求体过大（>32MB）')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve(null);
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('JSON 解析失败：' + e.message)); }
    });
    req.on('error', reject);
  });
}

function authorized(req) {
  if (!TOKEN) return true;
  return (req.headers['x-admin-token'] || '') === TOKEN;
}

/* ---------------------------------------------------------------- 配置校验 */

const ok = (cond, msg, bad) => { if (!cond) bad.push(msg); };
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const arr = (v, n) => Array.isArray(v) && (!n || v.length === n);

const VALIDATORS = {
  terrain(d) {
    const bad = [];
    ok(isObj(d), '配置不是对象', bad);
    if (!isObj(d)) return bad;
    ok(arr(d.templates) && d.templates.length > 0, 'templates 为空', bad);
    (d.templates || []).forEach((t, i) => {
      ok(isObj(t) && !!t.id, `templates[${i}].id 缺失`, bad);
      ok(isObj(t) && Array.isArray(t.floors), `templates[${i}].floors 不是数组`, bad);
      ok(isObj(t) && Array.isArray(t.rooms), `templates[${i}].rooms 不是数组`, bad);
    });
    ok(isObj(d.trialTerrain), 'trialTerrain 不是对象', bad);
    return bad;
  },
  trialSpec(d) {
    const bad = [];
    ok(isObj(d) && arr(d.chapters), 'chapters 不是数组', bad);
    ok(isObj(d) && arr(d.samples), 'samples 不是数组', bad);
    (d.samples || []).forEach((s, i) => ok(isObj(s) && s.id != null && !!s.name,
      `samples[${i}] 缺 id/name`, bad));
    return bad;
  },
  level(d) {
    const bad = [];
    ok(isObj(d) && Array.isArray(d.levels), 'levels 不是数组', bad);
    (d.levels || []).forEach((l, i) => {
      ok(isObj(l) && !!l.id, `levels[${i}].id 缺失`, bad);
      ok(isObj(l) && Array.isArray(l.layers), `levels[${i}].layers 不是数组`, bad);
    });
    return bad;
  },
  minionAnim(d) {
    const bad = [];
    ok(isObj(d) && isObj(d.anims), 'anims 不是对象', bad);
    Object.entries(d.anims || {}).forEach(([k, v]) => {
      ok(isObj(v), `anims.${k} 不是对象`, bad);
      if (isObj(v)) {
        ok(isObj(v.walk), `anims.${k}.walk 不是对象`, bad);
        ok(isObj(v.attack), `anims.${k}.attack 不是对象`, bad);
      }
    });
    return bad;
  },
  charAnim(d) {
    const bad = [];
    ok(isObj(d) && arr(d.characters), 'characters 不是数组', bad);
    (d.characters || []).forEach((c, i) => {
      ok(isObj(c) && !!c.id, `characters[${i}].id 缺失`, bad);
      ok(isObj(c) && isObj(c.idle) && isObj(c.walk), `characters[${i}] 缺 idle/walk`, bad);
      ok(isObj(c) && Array.isArray(c.attacks), `characters[${i}].attacks 不是数组`, bad);
    });
    return bad;
  },
  bestiary(d) {
    const bad = [];
    ok(isObj(d), '配置不是对象', bad);
    if (!isObj(d)) return bad;
    ok(arr(d.minions) && d.minions.length > 0, 'minions 为空', bad);
    ok(arr(d.bosses) && d.bosses.length === 81, `bosses 应为 81 条，实为 ${(d.bosses || []).length}`, bad);
    ok(isObj(d.skills) && Object.keys(d.skills).length === 4, 'skills 应为 4 个角色', bad);
    (d.bosses || []).forEach((b, i) => ok(isObj(b) && b.id != null && !!b.name,
      `bosses[${i}] 缺 id/name`, bad));
    return bad;
  },
  skillCards(d) {
    const bad = [];
    ok(isObj(d) && isObj(d.tracks), 'tracks 不是对象', bad);
    ok(isObj(d) && arr(d.tiers), 'tiers 不是数组', bad);
    ok(isObj(d) && isObj(d.skills), 'skills 不是对象', bad);
    ok(isObj(d) && isObj(d.equipment), 'equipment 不是对象', bad);
    return bad;
  },
  lootTable(d) {
    const bad = [];
    ok(isObj(d) && Array.isArray(d.catalog), 'catalog 不是数组', bad);
    ok(isObj(d) && Array.isArray(d.slots), 'slots 不是数组', bad);
    (d.catalog || []).forEach((c, i) => ok(isObj(c) && !!c.id, `catalog[${i}].id 缺失`, bad));
    return bad;
  },
  npcSlots(d) {
    const bad = [];
    ok(isObj(d) && arr(d.slots), 'slots 不是数组', bad);
    const seen = new Set();
    (d.slots || []).forEach((s, i) => {
      const at = `slots[${i}]`;
      ok(isObj(s), `${at} 不是对象`, bad);
      if (!isObj(s)) return;
      const trial = Number(s.trial);
      ok(Number.isInteger(trial) && trial >= 1 && trial <= 81,
        `${at}.trial 必须是 1~81 的整数（当前 ${s.trial}）`, bad);
      ok(!!s.role, `${at}.role 缺失`, bad);
      const layer = Number(s.layer);
      ok(Number.isInteger(layer) && layer >= 0 && layer <= 9,
        `${at}.layer 必须是 0~9 的整数（0=底层，当前 ${s.layer}）`, bad);
      const u = Number(s.u);
      ok(Number.isFinite(u) && u >= 0 && u <= 1,
        `${at}.u 必须在 0~1 之间（当前 ${s.u}）`, bad);
      if (s.room !== '' && s.room != null) {
        const room = Number(s.room);
        ok(Number.isInteger(room) && room >= 0 && room <= 9,
          `${at}.room 留空或填 0~9 的整数（当前 ${s.room}）`, bad);
      }
      // 同一关同一身份只能有一条，否则游戏里会出现两个同名 NPC
      const key = trial + '/' + s.role;
      ok(!seen.has(key), `${at} 与前面的条目重复（关 ${trial} · ${s.role}）`, bad);
      seen.add(key);
    });
    return bad;
  },
  extractSiege(d) {
    const bad = [];
    ok(isObj(d) && arr(d.chapters), 'chapters 不是数组', bad);
    ok(isObj(d) && isObj(d.power) && isObj(d.power.weights), 'power.weights 不是对象', bad);
    ok(isObj(d) && isObj(d.siege), 'siege 不是对象', bad);
    (d.chapters || []).forEach((c, i) => {
      ok(isObj(c) && c.chapter != null, `chapters[${i}].chapter 缺失`, bad);
      ok(isObj(c) && typeof c.requiredPower === 'number', `chapters[${i}].requiredPower 非法`, bad);
    });
    return bad;
  }
};

function validate(key, data) {
  const fn = VALIDATORS[key];
  if (!fn) return isObj(data) ? [] : ['配置必须是 JSON 对象'];
  try { return fn(data); } catch (e) { return ['校验器异常：' + e.message]; }
}

/* ---------------------------------------------------------------- 客户端代码生成 */

/** charAnim.json → Characters.generated.ts（数据由平台统一维护，客户端仍同步加载） */
function generateCharacters(data) {
  const chars = data.characters || [];
  const clean = chars.map(c => ({
    id: c.id, name: c.name, title: c.title, glyph: c.glyph, color: c.color,
    bodyH: c.bodyH, idle: c.idle, walk: c.walk, attacks: c.attacks, pray: c.pray
  }));
  return [
    '/**',
    ' * ⚠️ 本文件由「游戏配置管理平台」从 config/charAnim.json 生成，请勿手改。',
    ' * 改配置：http://localhost:7470/config/ → 人物动作 → 角色动作 → 保存 → 生成客户端数据。',
    ' */',
    "import type { CharDef } from './Characters';",
    '',
    'export const CHARACTERS_DATA: readonly CharDef[] = ' + JSON.stringify(clean, null, 2) + ';',
    ''
  ].join('\n');
}

/* ---------------------------------------------------------------- 路由 */

const handler = async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = decodeURIComponent(u.pathname);

  try {
    // 健康检查无需鉴权：前端靠它判断是否要弹登录框
    if (p === '/api/health') {
      return json(res, 200, { ok: true, root: ROOT, authRequired: !!TOKEN, keys: CATALOG.length });
    }

    // 刷新缓存：搭建平台写关或脚本导出后调用，避免读到旧数据
    if (p === '/api/recache' && req.method === 'POST') {
      warmCache();
      return json(res, 200, { ok: true, configs: MEM.configs.size, assets: MEM.assets.size });
    }
    if (p.startsWith('/api/') && !authorized(req)) {
      return json(res, 401, { error: '需要管理员令牌（X-Admin-Token）' });
    }

    // 配置清单：附带每条配置的存在状态、大小、修改时间、条目数（全部读内存缓存）
    if (p === '/api/catalog' && req.method === 'GET') {
      const items = CATALOG.map(c => {
        const meta = MEM.meta.get(c.key);
        const doc = MEM.configs.get(c.key);
        let count = 0;
        if (doc && c.root) {
          const node = doc[c.root];
          count = Array.isArray(node) ? node.length : (node && typeof node === 'object' ? Object.keys(node).length : 0);
        }
        return Object.assign({}, c, {
          exists: !!doc,
          size: meta ? meta.size : 0,
          mtime: meta ? meta.mtime : null,
          count,
          backups: backupList(c.key).length
        });
      });
      return json(res, 200, {
        groups: Array.from(new Set(CATALOG.map(c => c.group))),
        items,
        backupDir: path.relative(ROOT, BACKUP_DIR)
      });
    }

    // /api/config/:key[/validate|/backups|/backups/:stamp|/restore|/download]
    const m = /^\/api\/config\/([a-zA-Z0-9_\-]+)(\/.*)?$/.exec(p);
    if (m) {
      const entry = BY_KEY.get(m[1]);
      if (!entry) return json(res, 404, { error: '未知配置项：' + m[1] });
      const sub = m[2] || '';
      const file = configFile(entry);

      if (!sub && req.method === 'GET') {
        const doc = MEM.configs.get(entry.key);
        return json(res, doc ? 200 : 404, doc || { error: '配置文件不存在：' + path.relative(ROOT, file) });
      }

      if (!sub && req.method === 'PUT') {
        const body = await readBody(req);
        if (!isObj(body)) return json(res, 400, { error: '请求体必须是 JSON 对象' });
        const problems = validate(entry.key, body);
        if (problems.length) {
          console.warn('[config] 写入被拒（' + entry.key + '）：', problems.slice(0, 3).join(' | '));
          return json(res, 422, { error: problems[0], problems });
        }
        const size = writeJson(file, entry.key, body);
        console.log(`[config] 保存 ${entry.label} → ${path.relative(ROOT, file)} · ${size}B`);
        return json(res, 200, { ok: true, file: path.relative(ROOT, file), size, problems: [] });
      }

      if (sub === '/validate' && req.method === 'POST') {
        const body = await readBody(req);
        if (!isObj(body)) return json(res, 400, { error: '请求体必须是 JSON 对象' });
        const problems = validate(entry.key, body);
        return json(res, 200, { ok: problems.length === 0, problems });
      }

      if (sub === '/backups' && req.method === 'GET') {
        const map = MEM.backups.get(entry.key) || new Map();
        const items = Array.from(map.keys()).sort().reverse().map(stamp =>
          ({ stamp, size: Buffer.byteLength(map.get(stamp)), mtime: null }));
        return json(res, 200, { key: entry.key, items });
      }

      const bm = /^\/backups\/(\d+)$/.exec(sub);
      if (bm && req.method === 'GET') {
        const raw = (MEM.backups.get(entry.key) || new Map()).get(bm[1]);
        let doc = null;
        try { doc = raw ? JSON.parse(raw) : readJson(backupFile(entry.key, bm[1]), null); } catch (e) {}
        return json(res, doc ? 200 : 404, doc || { error: '备份不存在' });
      }

      if (sub === '/restore' && req.method === 'POST') {
        const body = await readBody(req);
        const stamp = String(body && body.stamp || '').replace(/[^0-9]/g, '');
        const raw = (MEM.backups.get(entry.key) || new Map()).get(stamp);
        let doc = null;
        try { doc = raw ? JSON.parse(raw) : readJson(backupFile(entry.key, stamp), null); } catch (e) {}
        if (!doc) return json(res, 404, { error: '备份不存在' });
        const problems = validate(entry.key, doc);
        if (problems.length) return json(res, 422, { error: '备份数据不合法：' + problems[0], problems });
        writeJson(file, entry.key, doc);   // 恢复前也会备份当前版本，可逆
        console.log(`[config] 恢复 ${entry.label} ← 备份 ${body.stamp}`);
        return json(res, 200, { ok: true, stamp: body.stamp });
      }

      if (sub === '/download' && req.method === 'GET') {
        const doc = MEM.configs.get(entry.key);
        if (!doc) return json(res, 404, { error: '配置文件不存在' });
        return send(res, 200, JSON.stringify(doc, null, 2) + '\n', 'application/json; charset=utf-8',
          { 'Content-Disposition': `attachment; filename="${entry.key}.json"` });
      }
    }

    // 生成客户端代码
    const gm = /^\/api\/generate\/([a-zA-Z0-9_\-]+)$/.exec(p);
    if (gm && req.method === 'POST') {
      const entry = BY_KEY.get(gm[1]);
      if (!entry || !entry.generated) return json(res, 404, { error: '该项不支持生成客户端代码' });
      const doc = MEM.configs.get(entry.key) || readJson(configFile(entry), null);
      const problems = validate(entry.key, doc);
      if (problems.length) return json(res, 422, { error: '配置不合法：' + problems[0], problems });
      const out = path.join(SCRIPTS_DIR, entry.generated);
      const tmp = out + '.tmp-config';
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(tmp, generateCharacters(doc), 'utf8');
      fs.renameSync(tmp, out);
      console.log(`[config] 生成客户端数据 → ${path.relative(ROOT, out)}`);
      return json(res, 200, { ok: true, file: path.relative(ROOT, out) });
    }

    // 管理后台页面（读内存缓存，不碰磁盘）
    if (p === '/' || p === '/index.html' || p === '/admin.html') {
      if (!MEM.html) return send(res, 404, '找不到 admin.html', 'text/plain; charset=utf-8');
      return send(res, 200, MEM.html, MIME['.html']);
    }

    // 美术资源只读（读内存缓存）：让配置界面显示真实序列帧 / 道具图标 / 关卡贴图。
    if (p.startsWith('/assets/resources/') && req.method === 'GET') {
      const hit = MEM.assets.get(p);
      if (hit) return send(res, 200, hit, MIME[path.extname(p)] || 'application/octet-stream',
        { 'Cache-Control': 'public, max-age=3600' });
    }

    return send(res, 404, 'Not Found: ' + p, 'text/plain; charset=utf-8');
  } catch (e) {
    console.error('[config] 处理失败：', e && e.message);
    return json(res, 500, { error: e && e.message });
  }
};

const server = http.createServer(handler);

// 启动即预热：趁 fs 句柄有效，把页面 / 配置 / 图片 / 备份全读进内存
warmCache();

/** 端口被占用时给一句人话，而不是甩一屏 Node 堆栈（用户报「启动失败」的根因） */
if (require.main === module) {
server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error('');
    console.error(`  ✗ 启动失败：端口 ${HOST}:${PORT} 已被占用。`);
    console.error('  多半是上一次启动的服务还在跑。任选一种处理：');
    console.error(`    1) 直接复用：打开 http://localhost:${PORT}/ ，不用再启动`);
    console.error('    2) 停掉旧进程：bash tools/config-server/stop.sh');
    console.error(`    3) 换个端口：PORT=7461 node tools/config-server/server.js`);
    console.error('');
  } else {
    console.error('  ✗ 启动失败：', err.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  游戏配置管理平台已启动');
  console.log('  ────────────────────────────────────────────');
  console.log(`  打开：  http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}/`);
  console.log(`  工程：  ${ROOT}`);
  console.log(`  配置：  ${CATALOG.length} 项 / 5 类（白名单读写）`);
  console.log(`  备份：  ${path.relative(ROOT, BACKUP_DIR)}/`);
  console.log(`  鉴权：  ${TOKEN ? '已启用 ADMIN_TOKEN' : '未启用（仅本机使用）'}`);
  console.log('  停止：  Ctrl + C  或  bash tools/config-server/stop.sh');
  console.log('');
});
}

/** 统一服务：作为模块引入时只拿 handler，不监听端口 */
module.exports = { handler, warmCache };
