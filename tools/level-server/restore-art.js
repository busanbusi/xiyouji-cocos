#!/usr/bin/env node
/**
 * 恢复第 N 关的美术素材（从旧工程备份 → 当前 81 关章包）
 * ===========================================================================
 * 背景：导出 81 关时用的是 localStorage 快照，那份快照的 artDoors / artBase
 * 是空的，把用户替换好的木门素材引用覆盖丢了。素材文件本身一直在
 * assets/resources/art/box/ 下没动，只是关卡 JSON 不再引用它们。
 *
 * 用法：
 *   node tools/level-server/restore-art.js                         # 默认 ch1 第1关
 *   node tools/level-server/restore-art.js ch1 1 <备份文件>          # 指定
 *
 * 只并「素材字段」，不动几何（box / layers / stairs / entities）和关卡 id：
 *   artBase / artDoors / leafArt / roomArt / theme*
 * 写前自动备份当前章包到 backup/。写完调 7458 /api/recache 刷新缓存。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const CHAPTER = process.argv[2] || 'ch1';
const LEVEL_INDEX = Number(process.argv[3] || 1);          // 1-based
const BACKUP_DIR = path.join(__dirname, 'backup');
const TARGET = path.join(ROOT, 'assets', 'resources', 'levels', CHAPTER + '.json');
const SOURCE = process.argv[4]
  ? path.resolve(process.argv[4])
  : path.join(BACKUP_DIR, 'ch1-before81-20261127130858.json');

const ART_FIELDS = ['artBase', 'artDoors', 'leafArt', 'roomArt',
  'theme', 'themeId', 'themeColors', 'themeMaterials', 'geoLock'];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function findLevel(doc, chapter, index) {
  const list = Array.isArray(doc.levels) ? doc.levels : [];
  // 先按 chapter+index 精确匹配；找不到再按 chapter 匹配
  return list.find(l => Number(l.chapter) === chapter && Number(l.index) === index)
      || list.find(l => Number(l.chapter) === chapter)
      || null;
}

if (!fs.existsSync(SOURCE)) { console.error('源备份不存在：' + SOURCE); process.exit(1); }
if (!fs.existsSync(TARGET)) { console.error('目标章包不存在：' + TARGET); process.exit(1); }

const srcDoc = readJson(SOURCE);
const dstDoc = readJson(TARGET);
const src = findLevel(srcDoc, 1, LEVEL_INDEX);
const dst = findLevel(dstDoc, CHAPTER === 'ch1' ? LEVEL_INDEX : 1, LEVEL_INDEX);
if (!src) { console.error('源备份里找不到第 ' + LEVEL_INDEX + ' 关'); process.exit(1); }
if (!dst) { console.error('目标章包里找不到第 ' + LEVEL_INDEX + ' 关'); process.exit(1); }

// 检查素材文件是否齐全，缺一个就中止（避免写进坏引用）
const refs = [];
if (src.artBase) refs.push(src.artBase);
(src.artDoors || []).forEach(d => { if (d && d.tex) refs.push(d.tex); });
const missing = refs.filter(r => !fs.existsSync(path.join(ROOT, 'assets', 'resources', r)));
if (missing.length) {
  console.error('以下素材文件缺失，已中止：\n  ' + missing.join('\n  '));
  process.exit(1);
}

// 写前备份
fs.mkdirSync(BACKUP_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const bak = path.join(BACKUP_DIR, path.basename(TARGET, '.json') + '-before-restore-art-' + stamp + '.json');
fs.copyFileSync(TARGET, bak);

// 只覆盖素材字段
const before = {};
ART_FIELDS.forEach(k => { before[k] = dst[k]; });
ART_FIELDS.forEach(k => {
  if (src[k] !== undefined) dst[k] = src[k];
});

const tmp = TARGET + '.tmp';
fs.writeFileSync(tmp, JSON.stringify(dstDoc, null, 2) + '\n', 'utf8');
fs.renameSync(tmp, TARGET);

console.log('恢复完成：' + path.relative(ROOT, TARGET));
console.log('  备份：' + path.relative(ROOT, bak));
console.log('  第 ' + LEVEL_INDEX + ' 关 ' + dst.name);
console.log('  artBase  : ' + (dst.artBase || '(空)'));
console.log('  artDoors : ' + (dst.artDoors || []).length + ' 扇');
console.log('  theme    : ' + (dst.themeId || dst.theme?.id || '(空)'));
console.log('  素材文件 : ' + refs.length + ' 个全部存在');
console.log('\n接下来刷新 7458 缓存：curl -X POST http://localhost:7458/api/recache');
