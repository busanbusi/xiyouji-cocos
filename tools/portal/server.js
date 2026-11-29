#!/usr/bin/env node
/**
 * 统一工作台门户 · 一个入口整合三个界面
 * ===========================================================================
 * http://localhost:7470/
 *   · 关卡搭建  → 代理 7458「关卡搭建平台.html」（你在 7458 搭的 81 关原样可编辑）
 *   · 小兵预览  → 本服务直接托管「小兵动作-预览.html / 小兵序列帧-预览.html」
 *   · 配置管理  → 代理 7460「游戏配置管理平台」
 *
 * 为什么不改原页面：关卡搭建平台是一个 26 万字节的成熟单文件应用，门点位、
 * 搜索点、圆顶门、贴图都已调好。原样内嵌，你的关卡和交互一个都不动。
 *
 * 只用 Node 内置模块。启动：
 *   node tools/portal/server.js
 *   PORT=8080 node tools/portal/server.js
 * ===========================================================================
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const PORTAL_HTML = path.join(__dirname, 'index.html');
const PORT = Number(process.env.PORT || 7470);
const STUDIO_PORT = Number(process.env.STUDIO_PORT || 7458);   // 关卡搭建
const CONFIG_PORT = Number(process.env.CONFIG_PORT || 7460);   // 配置管理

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
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8',
    'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
}
function json(res, code, obj) { send(res, code, JSON.stringify(obj)); }

/**
 * 反向代理到本地端口。iframe 里页面的相对路径 /api/... 会打到本服务，
 * 这里按前缀转发到对应后端，并把响应原样回传。
 */
function proxy(req, res, targetPort, pathPrefix) {
  const target = pathPrefix ? req.url.slice(pathPrefix.length) || '/' : req.url;
  const opts = {
    host: '127.0.0.1', port: targetPort, path: target,
    method: req.method, headers: Object.assign({}, req.headers, { host: '127.0.0.1:' + targetPort })
  };
  const upstream = http.request(opts, up => {
    res.writeHead(up.statusCode || 502, up.headers);
    up.pipe(res);
  });
  upstream.on('error', e => {
    console.warn('[portal] 代理失败 :' + targetPort + target, e.message);
    if (!res.headersSent) json(res, 502, { error: '后端服务未启动（端口 ' + targetPort + '）', detail: e.message });
    else res.end();
  });
  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') req.pipe(upstream);
  else upstream.end();
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = decodeURIComponent(u.pathname);
  try {
    // 门户自身的存活探针（带 portal 前缀，不跟搭建平台的 /api/* 冲突）
    if (p === '/portal/health') return json(res, 200, { ok: true, port: PORT, studio: STUDIO_PORT, config: CONFIG_PORT });

    // ⚠ 关卡搭建平台页面里的 fetch 全是「相对根路径」：/api/health、/api/chapter、
    //   /api/level、/api/art 等。iframe 的 src 是 /studio/，但浏览器地址栏是门户域名，
    //   这些相对路径会打到 7470 的根 /api/*，而不是 /studio/api/*。
    //   若不转发：页面探测服务失败 → 退回 7470 这个全新 origin 的空 localStorage →
    //   现场 seed 一套默认关卡，看起来就是「素材/门框全丢、关卡像新生成的」。
    //   所以根 /api/* 必须原样转发到 7458，让搭建页读到真实工程 ch1.json。
    if (p.startsWith('/api/')) return proxy(req, res, STUDIO_PORT, '');

    // 统一首页
    if (p === '/' || p === '/index.html') {
      if (!MEM.home) return send(res, 404, '找不到 index.html', 'text/plain; charset=utf-8');
      return send(res, 200, MEM.home, MIME['.html']);
    }

    // 关卡搭建（7458）：/studio/... → 7458/...
    if (p === '/studio' || p.startsWith('/studio/')) return proxy(req, res, STUDIO_PORT, '/studio');

    // 配置管理（7460）：/config/... → 7460/...
    if (p === '/config' || p.startsWith('/config/')) return proxy(req, res, CONFIG_PORT, '/config');

    // 小兵预览：本服务直接托管工程根目录的静态页
    if (p === '/minion-seq' || p === '/minion-seq.html') {
      const f = path.join(ROOT, '小兵序列帧-预览.html');
      if (fs.existsSync(f)) return send(res, 200, fs.readFileSync(f), MIME['.html']);
    }
    if (p === '/minion' || p === '/minion.html') {
      const f = path.join(ROOT, '小兵动作-预览.html');
      if (fs.existsSync(f)) return send(res, 200, fs.readFileSync(f), MIME['.html']);
    }

    // 美术资源：小兵预览页会请求 assets/resources/...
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
server.on('error', err => {
  if (err.code === 'EADDRINUSE') console.error(`\n  ✗ 端口 ${PORT} 已占用。打开 http://localhost:${PORT}/ 复用，或先停掉旧进程。\n`);
  else console.error('  ✗ 启动失败：', err.message);
  process.exit(1);
});
server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  统一工作台已启动');
  console.log('  ────────────────────────────────────────────');
  console.log(`  打开：  http://localhost:${PORT}/`);
  console.log(`  关卡搭建 → ${STUDIO_PORT} · 配置管理 → ${CONFIG_PORT} · 小兵预览 → 本地静态页`);
  console.log('');
});
