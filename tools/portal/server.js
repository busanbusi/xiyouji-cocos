#!/usr/bin/env node
/**
 * 统一工作台 · 单端口单进程入口
 * ===========================================================================
 * http://localhost:7470/          统一首页
 *   · /studio/…   → 关卡搭建平台（7458 的路由处理器，进程内直接调用）
 *   · /config/…   → 游戏配置管理（7460 的路由处理器，进程内直接调用）
 *   · /minion     → 小兵预览静态页
 *   · /api/chapter|level|art|recache → 关卡服务接口
 *   · /api/config|catalog|generate   → 配置服务接口
 *
 * 历史版本是 7470 门户 + 7458 / 7460 两个后端 + 本地 HTTP 反向代理。
 * 现在三个服务的**路由处理器**都挂进同一个 Node 进程，不再有 7458 / 7460 监听端口，
 * 也不再有进程间代理：页面路径照旧，接口路径照旧，少两个进程要保活。
 *
 * 为什么接口要按前缀分流：搭建页和配置页都把接口写成根路径 /api/*，
 * 但两者的接口不重叠（关卡用 chapter/level/art/recache，配置用 config/catalog/generate）。
 * /api/health 两边都会调，统一返回合并后的健康信息。
 *
 * 启动：node tools/portal/server.js
 *       PORT=8080 node tools/portal/server.js
 * 只用 Node 内置模块，无需 npm install。
 * ===========================================================================
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const PORTAL_HTML = path.join(__dirname, 'index.html');
const PORT = Number(process.env.PORT || 7470);

const level = require('../level-server/server.js');
const config = require('../config-server/server.js');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};

const MEM = { home: null };
function warm() {
  try { MEM.home = fs.readFileSync(PORTAL_HTML); }
  catch (e) { console.warn('[portal] 首页预热失败', e.message); }
}
function send(res, code, body, type) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  res.writeHead(code, {
    'Content-Type': type || 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    // 编辑器预览在 7456，读这里的 /studio/api/chapter 是跨域，必须放行
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(buf);
}
function json(res, code, obj) { send(res, code, JSON.stringify(obj)); }

/**
 * 进程内调用子服务的路由处理器。
 * 直接改 req.url 再交给它 —— 每个请求对象独立，处理器只读一次 url，
 * 之后的 body 读取仍走同一个 IncomingMessage，stream 语义不变。
 */
function dispatch(handler, req, res, prefix) {
  if (prefix) req.url = req.url.slice(prefix.length) || '/';
  // 子服务的 json() 自己写响应头，这里先 setHeader；writeHead 会保留未覆盖的 header
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  return handler(req, res);
}

/** 关卡 / 配置的接口前缀（互不重叠） */
const LEVEL_API = new Set(['/api/chapter', '/api/level', '/api/art', '/api/recache']);
const CONFIG_API = new Set(['/api/config', '/api/catalog', '/api/generate']);

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = decodeURIComponent(u.pathname);
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    // 门户存活探针
    if (p === '/portal/health') {
      return json(res, 200, {
        ok: true, port: PORT, mode: 'unified',
        studio: 'in-process', config: 'in-process',
        chapter: 'ch1', levels: 81
      });
    }

    // 两边都会调 /api/health：返回合并信息，页面各取所需字段
    if (p === '/api/health') {
      return json(res, 200, {
        ok: true, root: ROOT, chapter: 'ch1', levels: 81,
        studio: true, cached: true,
        authRequired: false, keys: 0
      });
    }

    // 根 /api/* 分流到两个子服务的处理器
    if (p.startsWith('/api/')) {
      if (LEVEL_API.has(p) || p.startsWith('/api/art/') || p.startsWith('/api/level/') || p.startsWith('/api/chapter/')) {
        if (p === '/api/recache') config.warmCache();   // 两边缓存一起刷
        return dispatch(level.handler, req, res, '');
      }
      for (const k of CONFIG_API) {
        if (p === k || p.startsWith(k + '/')) return dispatch(config.handler, req, res, '');
      }
      return json(res, 404, { error: '未知接口：' + p });
    }

    // 统一首页
    if (p === '/' || p === '/index.html') {
      if (!MEM.home) return send(res, 404, '找不到 index.html', 'text/plain; charset=utf-8');
      return send(res, 200, MEM.home, MIME['.html']);
    }

    // 关卡搭建（7458 的处理器，去掉 /studio 前缀）
    if (p === '/studio' || p.startsWith('/studio/')) {
      return dispatch(level.handler, req, res, '/studio');
    }

    // 配置管理（7460 的处理器，去掉 /config 前缀）
    if (p === '/config' || p.startsWith('/config/')) {
      return dispatch(config.handler, req, res, '/config');
    }

    // 小兵预览：本服务直接托管工程根目录的静态页
    if (p === '/minion-seq' || p === '/minion-seq.html') {
      const f = path.join(ROOT, '小兵序列帧-预览.html');
      if (fs.existsSync(f)) return send(res, 200, fs.readFileSync(f), MIME['.html']);
    }
    if (p === '/minion' || p === '/minion.html') {
      const f = path.join(ROOT, '小兵动作-预览.html');
      if (fs.existsSync(f)) return send(res, 200, fs.readFileSync(f), MIME['.html']);
    }

    // 美术资源
    if (p.startsWith('/assets/resources/')) {
      const f = path.resolve(ROOT, '.' + p);
      if (f.startsWith(path.join(ROOT, 'assets', 'resources')) && fs.existsSync(f) && fs.statSync(f).isFile()) {
        return send(res, 200, fs.readFileSync(f), MIME[path.extname(f)] || 'application/octet-stream');
      }
    }

    return send(res, 404, 'Not Found: ' + p, 'text/plain; charset=utf-8');
  } catch (e) {
    console.error('[portal] 处理失败', e && e.message);
    return json(res, 500, { error: e && e.message });
  }
});

warm();
level.warmCache();
config.warmCache();

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  ✗ 启动失败：端口 ${PORT} 已被占用。\n    先停旧进程，或换个端口：PORT=8080 node tools/portal/server.js\n`);
  } else console.error('  ✗ 启动失败：', err.message);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('');
  console.log('  统一工作台已启动（单进程 / 单端口）');
  console.log('  ────────────────────────────────────────────');
  console.log(`  打开：  http://localhost:${PORT}/`);
  console.log(`  关卡：  /studio/  → 进程内关卡服务（81 关）`);
  console.log(`  配置：  /config/  → 进程内配置服务`);
  console.log(`  预览：  /minion`);
  console.log(`  工程：  ${ROOT}`);
  console.log('  停止：  Ctrl + C');
  console.log('');
});
