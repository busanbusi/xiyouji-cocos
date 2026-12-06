#!/usr/bin/env node
/**
 * 关卡工作台 · 本地服务
 * ===========================================================================
 * 解决的问题：「关卡搭建平台.html」直接双击打开时，只能把改动写进浏览器
 * localStorage，Cocos 读的是 assets/resources/levels/ch1.json —— 两边根本不是
 * 同一份数据，所以「改了房间宽度、保存了，游戏里没变」。
 *
 * 这个服务把搭建平台变成一个真正的本地系统：
 *   · 浏览器打开 http://localhost:7458 → 加载搭建平台页面；
 *   · 页面的「保存到工程」直接 PUT 到本服务，落盘到
 *     assets/resources/levels/ch1.json（写前自动留 .bak）；
 *   · Cocos 里重新预览 / 重新构建即可看到改动，不需要手工导出、拷贝文件。
 *
 * 依赖：只用 Node 内置模块（http / fs / path / url），无需 npm install。
 * 用法：
 *   node tools/level-server/server.js            # 默认 7458
 *   PORT=8080 node tools/level-server/server.js  # 换端口
 * ===========================================================================
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');            // xiyouji-cocos
const LEVELS_DIR = path.join(ROOT, 'assets', 'resources', 'levels');
/** 房间背景贴图落盘处：Cocos 侧按 assets/resources/art/box/xxx.png 用 resources.load 读 */
const ART_DIR = path.join(ROOT, 'assets', 'resources', 'art', 'box');
const STUDIO = path.join(ROOT, '关卡搭建平台.html');
/** 备份放工程外：assets 目录里出现 .bak 会被 Cocos 当资源导入（生成 .meta、打进包） */
const BACKUP_DIR = path.join(__dirname, 'backup');
const PORT = Number(process.env.PORT || 7458);
const DEFAULT_CHAPTER = 'ch1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

/** 只允许读写 levels 目录下的 .json，杜绝路径穿越 */
function chapterFile(name) {
  const safe = String(name || DEFAULT_CHAPTER).replace(/[^a-zA-Z0-9_\-]/g, '');
  const file = path.join(LEVELS_DIR, safe + '.json');
  if (!file.startsWith(LEVELS_DIR)) throw new Error('非法路径');
  return file;
}

/**
 * 贴图文件路径。只留字母数字、下划线、连字符，扩展名由内容决定 ——
 * 页面传什么名字都进不了 art/box 之外。
 */
function artFile(name, ext) {
  const safe = String(name || '').replace(/[^a-zA-Z0-9_\-]/g, '');
  if (!safe) throw new Error('图片名不合法');
  const file = path.join(ART_DIR, safe + (ext === '.jpg' ? '.jpg' : '.png'));
  if (!file.startsWith(ART_DIR)) throw new Error('非法路径');
  return file;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

/* ── 内存缓存层 ──────────────────────────────────────────────────────
 * 沙箱长驻进程运行一段时间后 fs 句柄会过期，readFileSync 抛
 * 「execution attempt 不存在或已关闭」→ 页面/章节 500（用户报「没启动」）。
 * 启动时把页面 / 章包 / 贴图一次性读进内存，运行期读全走缓存。
 * 真实 CVM + PM2 无此问题，缓存只让读更快；写仍落盘并同步缓存。
 */
const MEM = {
  studio: null,               // 关卡搭建平台.html 的 Buffer
  chapter: null,              // 章包对象
  chapterBytes: 0,
  art: new Map(),             // 'art/box/xxx.png' → Buffer
  stat: null
};

/** 启动预热：趁 fs 句柄有效把页面 / 章包 / 贴图读进内存 */
function warmCache() {
  try {
    MEM.studio = fs.readFileSync(STUDIO);
    STUDIO_MTIME = fs.statSync(STUDIO).mtimeMs;   // 记下来，后续按 mtime 判失效
  } catch (e) { console.warn('[cache] 页面预热失败', e.message); }
  const file = chapterFile(DEFAULT_CHAPTER);
  try {
    if (fs.existsSync(file)) {
      const buf = fs.readFileSync(file);
      MEM.chapterBytes = buf.length;
      MEM.chapter = JSON.parse(buf.toString('utf8'));
    }
  } catch (e) { console.warn('[cache] 章包预热失败', e.message); }
  try {
    for (const f of fs.readdirSync(ART_DIR)) {
      if (/\.(png|jpe?g)$/i.test(f)) {
        try { MEM.art.set('art/box/' + f, fs.readFileSync(path.join(ART_DIR, f))); } catch (e) {}
      }
    }
  } catch (e) {}
  MEM.stat = new Date().toISOString();
  const n = MEM.chapter && Array.isArray(MEM.chapter.levels) ? MEM.chapter.levels.length : 0;
  console.log(`[cache] 预热完成：页面 ${MEM.studio ? MEM.studio.length : 0}B · 关卡 ${n} 关 · 贴图 ${MEM.art.size} 张`);
}

/**
 * 页面按 mtime 失效：改完 关卡搭建平台.html 直接刷新浏览器即可，
 * 不用重启服务（重启会丢掉章包缓存，还要重新预热）。
 */
let STUDIO_MTIME = 0;
function refreshStudio() {
  try {
    const mt = fs.statSync(STUDIO).mtimeMs;
    if (mt === STUDIO_MTIME && MEM.studio) return;
    MEM.studio = fs.readFileSync(STUDIO);
    STUDIO_MTIME = mt;
    console.log(`[cache] 页面已更新：${MEM.studio.length}B`);
  } catch (e) {
    console.warn('[cache] 页面重读失败，继续用旧缓存', e.message);
  }
}

/**
 * 原子写：先写临时文件，再 rename。
 * 覆盖前把旧文件复制到 tools/level-server/backup/（带时间戳、只留最近 30 份），
 * **不要**留在 assets 里 —— 那边的 .bak 会被 Cocos 当 JSON 资源导入。
 */
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    try {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const bak = path.join(BACKUP_DIR, path.basename(file, '.json') + '-' + stamp + '.json');
      if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
      const olds = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.json')).sort();
      while (olds.length > 30) fs.unlinkSync(path.join(BACKUP_DIR, olds.shift()));
    } catch (e) { /* 备份失败不阻塞写入 */ }
  }
  const tmp = file + '.tmp';
  const text = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
  // 同步刷新章包缓存（写的是默认章时）
  if (file === chapterFile(DEFAULT_CHAPTER)) {
    MEM.chapter = JSON.parse(JSON.stringify(data));
    MEM.chapterBytes = Buffer.byteLength(text);
  }
  return Buffer.byteLength(text);
}

function send(res, code, body, type) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  res.writeHead(code, {
    'Content-Type': type || 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store'
  });
  res.end(buf);
}

function json(res, code, obj) {
  send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > 32 * 1024 * 1024) { reject(new Error('请求体过大（>32MB）')); req.destroy(); return; }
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

/* ---------------------------------------------------------------- 业务 */

/**
 * 写入前体检。
 * 教训：搭建平台早期版本读工程时字段名对不上，把楼梯全塌成「第 0 层第 0 间」，
 * 一次编辑触发的自动保存就把整关写烂了 —— 游戏侧 paintLevel 抛异常、静默退回
 * 旧模板地形，实机看起来就是「背景全黑、房间都没了」。
 * 所以在落盘这一层做最后一道拦截：明显画不出来的数据，直接 422 拒绝，旧文件不动。
 */
const BOX_NUM_KEYS = ['roomWidth', 'depth', 'wallThickness', 'plateThickness', 'layerHeight'];

/** 楼梯两端的兼容读法：工程格式 fromLayer/fromRoom/toLayer/toRoom/toRoof ↔ 编辑器格式 r/i/j/roof */
function stairEnds(st) {
  const fromLayer = st.fromLayer != null ? st.fromLayer : st.r;
  const fromRoom = st.fromRoom != null ? st.fromRoom : st.i;
  const roof = st.toRoof === true || st.roof === true;
  const toLayer = roof
    ? fromLayer + 1
    : (st.toLayer != null ? st.toLayer : fromLayer + 1);
  const toRoom = st.toRoom != null ? st.toRoom : st.j;
  return { fromLayer, fromRoom, toLayer, toRoom, roof };
}

function sanityOf(level) {
  const bad = [];
  if (!level || typeof level !== 'object') return ['关卡不是对象'];

  const box = level.box || {};
  for (const k of BOX_NUM_KEYS) {
    if (typeof box[k] !== 'number' || !isFinite(box[k]) || box[k] <= 0) {
      bad.push(`box.${k} 非法（${box[k]}）`);
    }
  }

  const layers = Array.isArray(level.layers) ? level.layers : [];
  if (!layers.length) bad.push('layers 为空');
  layers.forEach((L, i) => {
    if (!L || typeof L.count !== 'number' || L.count < 1) bad.push(`layers[${i}].count 非法（${L && L.count}）`);
    if (L && L.widths && !Array.isArray(L.widths)) bad.push(`layers[${i}].widths 不是数组`);
  });

  const isIdx = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
  const roomOk = (layer, room) => isIdx(layer) && layer < layers.length
    && isIdx(room) && room < ((layers[layer] && layers[layer].count) || 0);

  const stairs = Array.isArray(level.stairs) ? level.stairs : [];
  stairs.forEach((st, i) => {
    if (!st || typeof st !== 'object') { bad.push(`stairs[${i}] 不是对象`); return; }
    const e = stairEnds(st);
    if (!roomOk(e.fromLayer, e.fromRoom)) {
      bad.push(`stairs[${i}] 起点越界（层 ${e.fromLayer} 间 ${e.fromRoom}）`);
    }
    if (!e.roof && !roomOk(e.toLayer, e.toRoom)) {
      bad.push(`stairs[${i}] 终点越界（层 ${e.toLayer} 间 ${e.toRoom}）`);
    }
  });

  return bad;
}

/** 把单关合并进章包：同 chapter + index 视为同一关，覆盖；否则追加 */
function mergeLevel(chapterDoc, level) {
  const doc = chapterDoc && typeof chapterDoc === 'object' ? chapterDoc : {};
  if (!Array.isArray(doc.levels)) doc.levels = [];
  doc.schema = doc.schema || 'gengking.chapter/v1';
  doc.schemaVersion = doc.schemaVersion || 1;

  const idx = doc.levels.findIndex(l =>
    l && (l.id === level.id
      || (Number(l.chapter) === Number(level.chapter) && Number(l.index) === Number(level.index))));
  if (idx >= 0) doc.levels[idx] = level;
  else doc.levels.push(level);

  doc.levels.sort((a, b) => (Number(a.chapter) - Number(b.chapter)) || (Number(a.index) - Number(b.index)));
  doc.exportedAt = new Date().toISOString();
  return doc;
}

/* ---------------------------------------------------------------- 路由 */

const handler = async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = decodeURIComponent(url.pathname);

  try {
    // —— 健康检查：页面靠它判断「是不是跑在本地服务里」 ——
    if (p === '/api/health') {
      return json(res, 200, {
        ok: true, root: ROOT, chapter: DEFAULT_CHAPTER,
        studio: !!MEM.studio, cached: true,
        levels: MEM.chapter && Array.isArray(MEM.chapter.levels) ? MEM.chapter.levels.length : 0
      });
    }

    // —— 刷新缓存：外部（配置平台 / 导出脚本）改了文件后调用，避免读到旧的 4 关 ——
    if (p === '/api/recache' && req.method === 'POST') {
      warmCache();
      const n = MEM.chapter && Array.isArray(MEM.chapter.levels) ? MEM.chapter.levels.length : 0;
      return json(res, 200, { ok: true, levels: n });
    }

    // —— 读章包（默认章走内存缓存；其它章才读盘） ——
    if (p === '/api/chapter' && req.method === 'GET') {
      const wanted = url.searchParams.get('path');
      const file = chapterFile(wanted);
      let doc;
      if (!wanted || wanted === DEFAULT_CHAPTER) doc = MEM.chapter;
      else doc = readJson(file, null);
      if (!doc) return json(res, 200, { levels: [], empty: true });
      return json(res, 200, doc);
    }

    // —— 写整章 ——
    if (p === '/api/chapter' && req.method === 'PUT') {
      const body = await readBody(req);
      if (!body || !Array.isArray(body.levels)) return json(res, 400, { error: '需要 {levels:[...]}' });
      const problems = [];
      body.levels.forEach((lv, i) => {
        const bad = sanityOf(lv);
        if (bad.length) problems.push(`#${i + 1} ${lv && lv.id}：${bad.slice(0, 3).join('，')}`);
      });
      if (problems.length) {
        console.warn('[studio] 整章写入被拒：', problems.join(' | '));
        return json(res, 422, { error: '关卡数据不合法，已拒绝写入：' + problems[0], problems });
      }
      const file = chapterFile(url.searchParams.get('path'));
      const size = writeJson(file, body);
      console.log(`[studio] 整章写入 ${path.relative(ROOT, file)} · ${body.levels.length} 关 · ${size}B`);
      return json(res, 200, { ok: true, file: path.relative(ROOT, file), levels: body.levels.length, size });
    }

    // —— 写单关（合并进章包） ——
    if (p === '/api/level' && (req.method === 'PUT' || req.method === 'POST')) {
      const body = await readBody(req);
      if (!body || !body.id) return json(res, 400, { error: '需要单关 level JSON（含 id）' });
      const problems = sanityOf(body);
      if (problems.length) {
        console.warn(`[studio] 写入被拒（${body.id}）：`, problems.join(' | '));
        return json(res, 422, {
          error: '关卡数据不合法，已拒绝写入：' + problems.slice(0, 3).join('，'),
          problems
        });
      }
      const file = chapterFile(url.searchParams.get('path'));
      const doc = mergeLevel(readJson(file, null), body);
      const size = writeJson(file, doc);
      console.log(`[studio] 写入 ${path.relative(ROOT, file)} · ${body.id}（第 ${body.chapter} 难）· ${size}B`);
      return json(res, 200, {
        ok: true, file: path.relative(ROOT, file),
        levels: doc.levels.length, id: body.id, size
      });
    }

    // —— 只读预览：页面「查看工程里的 JSON」 ——
    if (p === '/api/level' && req.method === 'GET') {
      const wanted = url.searchParams.get('path');
      const doc = (!wanted || wanted === DEFAULT_CHAPTER)
        ? (MEM.chapter || { levels: [] })
        : readJson(chapterFile(wanted), { levels: [] });
      const id = url.searchParams.get('id');
      if (id) {
        const hit = (doc.levels || []).find(l => l.id === id);
        return json(res, hit ? 200 : 404, hit || { error: '没有这一关' });
      }
      return json(res, 200, doc);
    }

    // —— 上传房间背景贴图（页面「导入图」用） ——
    //   页面把 AI 出好的整间房图（354×214）贴进来，这里落盘成
    //   assets/resources/art/box/<名>.png，关卡 json 里只存相对路径。
    if (p === '/api/art' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body || !body.name || !body.data) return json(res, 400, { error: '需要 {name, data:base64}' });
      const m = /^data:image\/(png|jpeg);base64,([\s\S]+)$/.exec(String(body.data));
      if (!m) return json(res, 400, { error: 'data 必须是 data:image/png;base64,… 格式' });
      const buf = Buffer.from(m[2], 'base64');
      if (!buf.length) return json(res, 400, { error: '图片内容为空' });
      if (buf.length > 8 * 1024 * 1024) return json(res, 413, { error: '图片超过 8MB，请先压缩' });
      const file = artFile(body.name, m[1] === 'jpeg' ? '.jpg' : '.png');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf);
      const rel = 'art/box/' + path.basename(file);
      MEM.art.set(rel, buf);   // 同步刷新贴图缓存
      console.log(`[studio] 贴图入库 ${rel} · ${buf.length}B`);
      return json(res, 200, { ok: true, path: rel, size: buf.length, url: '/assets/resources/' + rel });
    }

    // —— 列出已有贴图（走缓存） ——
    if (p === '/api/art' && req.method === 'GET') {
      const files = Array.from(MEM.art.keys()).sort();
      return json(res, 200, { dir: path.relative(ROOT, ART_DIR), files });
    }

    // —— 页面（缓存 + mtime 失效） ——
    // 以前只在启动时读一次：改完页面必须重启服务，否则浏览器拿到的还是旧版，
    // 看起来像「改了没生效」。现在比一下 mtime，文件变了就重读，其余情况走内存。
    if (p === '/' || p === '/index.html' || p === '/关卡搭建平台.html') {
      refreshStudio();
      if (!MEM.studio) return send(res, 404, '找不到 关卡搭建平台.html', 'text/plain; charset=utf-8');
      return send(res, 200, MEM.studio, MIME['.html']);
    }

    // —— 贴图 / 静态图片（走缓存） ——
    if (p.startsWith('/assets/resources/art/box/') && req.method === 'GET') {
      const hit = MEM.art.get(p.replace('/assets/resources/', ''));
      if (hit) return send(res, 200, hit, MIME[path.extname(p)] || 'application/octet-stream',
        { 'Cache-Control': 'public, max-age=3600' });
    }
    const file = path.join(ROOT, p);
    if (file.startsWith(ROOT) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    }

    return send(res, 404, 'Not Found: ' + p, 'text/plain; charset=utf-8');
  } catch (e) {
    console.error('[studio] 处理失败：', e && e.message);
    return json(res, 500, { error: e && e.message });
  }
};

const server = http.createServer(handler);

// 启动即预热（趁 fs 句柄有效）
warmCache();

if (require.main === module) {
server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  ✗ 启动失败：端口 127.0.0.1:${PORT} 已被占用。`);
    console.error(`    直接打开 http://localhost:${PORT}/ 复用，或先停掉旧进程。\n`);
  } else console.error('  ✗ 启动失败：', err.message);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('');
  console.log('  关卡工作台已启动');
  console.log('  ────────────────────────────────────────────');
  console.log(`  打开：  http://localhost:${PORT}/`);
  console.log(`  工程：  ${ROOT}`);
  console.log(`  关卡：  assets/resources/levels/${DEFAULT_CHAPTER}.json`);
  console.log('  保存：  页面右上「保存到工程」直接写盘（自动留 .bak）');
  console.log('  停止：  Ctrl + C');
  console.log('');
});
}

/** 统一服务：作为模块引入时只拿 handler，不监听端口 */
module.exports = { handler, warmCache };
