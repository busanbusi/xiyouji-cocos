/**
 * 大厅素材导入自检 —— 遇到「大厅图片全空白」时先跑这个，秒判是不是没导入。
 *
 * 用法：node tools/check-lobby-assets.js
 *
 * 判据：
 *   1) 每张 png 的 .meta 是否生成（Cocos 编辑器扫描到才会建）
 *   2) library 里是否有该 uuid 的 @f9941.json（spriteFrame 导入产物）
 *   3) 各构建包的 config.json paths 里是否有 art/lobby 条目
 * 只有三者齐全，运行时 resources.load('art/lobby/.../spriteFrame') 才拿得到帧。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const metaFiles = walk(path.join(ROOT, 'assets/resources/art/lobby'))
  .filter(p => p.endsWith('.png.meta') || p.endsWith('.jpg.meta'));

let ok = 0;
const notImported = [];
for (const m of metaFiles) {
  const { uuid } = JSON.parse(fs.readFileSync(m, 'utf8'));
  const cache = path.join(ROOT, 'library', uuid.slice(0, 2), uuid + '@f9941.json');
  if (fs.existsSync(cache)) ok++;
  else notImported.push(path.basename(m));
}

console.log(`大厅素材 .meta  : ${metaFiles.length} 张`);
console.log(`library 导入缓存: ${ok} 张`);
if (notImported.length) {
  console.log(`⚠ 尚未导入 ${notImported.length} 张:`, notImported.slice(0, 10).join(', '));
  console.log('  → 打开 Cocos 编辑器，等资源导入进度条走完再预览/构建');
} else {
  console.log('✅ 源素材已全部导入');
}

for (const b of ['web-mobile', 'web-desktop', 'wechatgame']) {
  const cfg = path.join(ROOT, 'build', b, 'assets/resources/config.json');
  if (!fs.existsSync(cfg)) {
    console.log(`${b.padEnd(12)}: 未构建`);
    continue;
  }
  const paths = JSON.parse(fs.readFileSync(cfg, 'utf8')).paths || {};
  const n = Object.values(paths).filter(
    v => Array.isArray(v) && typeof v[0] === 'string' && v[0].includes('art/lobby')
  ).length;
  console.log(`${b.padEnd(12)}: ${n} 条 art/lobby 资源  ${n >= metaFiles.length ? '✅ 已进包' : '⚠ 需重新构建'}`);
}
