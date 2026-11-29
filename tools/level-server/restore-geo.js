#!/usr/bin/env node
/**
 * 恢复第 N 关的几何（从旧工程备份 → 当前 81 关章包）
 * ===========================================================================
 * 背景：导出 81 关时用的是 localStorage 快照，第 1 关几何被写成 170 宽 / 10 层，
 * 而用户替换底图/门框时是按 320 宽 / 3 层标定的，导致房间长度不对、门墙错位。
 *
 * 用法：
 *   node tools/level-server/restore-geo.js                       # 默认 ch1 第1关
 *   node tools/level-server/restore-geo.js ch1 1 <备份文件>        # 指定
 *
 * 只覆盖「几何字段」：box 的几何值 + layers + stairs + entities；
 * 保留当前关卡的 id / name / chapter / index / 素材字段（artBase/artDoors/theme*），
 * 其余 80 关不动。box 里新格式的 stairWidth/stairSteps 不会丢（旧版没有就保留现值）。
 * 写前自动备份当前章包到 backup/。写完需调 7458 /api/recache。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const CHAPTER = process.argv[2] || 'ch1';
const LEVEL_INDEX = Number(process.argv[3] || 1);
const BACKUP_DIR = path.join(__dirname, 'backup');
const TARGET = path.join(ROOT, 'assets', 'resources', 'levels', CHAPTER + '.json');
const SOURCE = process.argv[4]
  ? path.resolve(process.argv[4])
  : path.join(BACKUP_DIR, 'ch1-before81-20261127130858.json');

const BOX_GEO = ['roomWidth', 'depth', 'wallThickness', 'plateThickness', 'layerHeight'];
const GEO_FIELDS = ['layers', 'stairs', 'entities'];

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function findLevel(doc, chapter, index) {
  const list = Array.isArray(doc.levels) ? doc.levels : [];
  return list.find(l => Number(l.chapter) === chapter && Number(l.index) === index)
      || list.find(l => Number(l.chapter) === chapter) || null;
}

if (!fs.existsSync(SOURCE)) { console.error('源备份不存在：' + SOURCE); process.exit(1); }
if (!fs.existsSync(TARGET)) { console.error('目标章包不存在：' + TARGET); process.exit(1); }

const srcDoc = readJson(SOURCE), dstDoc = readJson(TARGET);
const src = findLevel(srcDoc, 1, LEVEL_INDEX);
const dst = findLevel(dstDoc, CHAPTER === 'ch1' ? LEVEL_INDEX : 1, LEVEL_INDEX);
if (!src || !dst) { console.error('找不到第 ' + LEVEL_INDEX + ' 关（源或目标）'); process.exit(1); }

// 服务端 sanityOf 校验：box 五字段必须 >0，layers.count >=1
for (const k of BOX_GEO) {
  const v = src.box && src.box[k];
  if (typeof v !== 'number' || !isFinite(v) || v <= 0) { console.error('源几何非法 box.' + k + '=' + v); process.exit(1); }
}
if (!Array.isArray(src.layers) || !src.layers.length || !src.layers.every(L => L && L.count >= 1)) {
  console.error('源 layers 非法'); process.exit(1);
}

fs.mkdirSync(BACKUP_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const bak = path.join(BACKUP_DIR, path.basename(TARGET, '.json') + '-before-restore-geo-' + stamp + '.json');
fs.copyFileSync(TARGET, bak);

const before = {
  box: Object.assign({}, dst.box),
  layersCount: (dst.layers || []).length,
  layers: (dst.layers || []).map(L => L && L.count).join('/')
};

// box：只覆盖几何值，保留新格式字段（stairWidth/stairSteps/rule 等按需）
dst.box = dst.box || {};
for (const k of BOX_GEO) dst.box[k] = src.box[k];
if (src.box.rule) dst.box.rule = src.box.rule;
// layers/stairs/entities 整体替换
for (const k of GEO_FIELDS) if (src[k] !== undefined) dst[k] = JSON.parse(JSON.stringify(src[k]));
// layerCount 与 layers 对齐
dst.layerCount = src.layers.length;

const tmp = TARGET + '.tmp';
fs.writeFileSync(tmp, JSON.stringify(dstDoc, null, 2) + '\n', 'utf8');
fs.renameSync(tmp, TARGET);

console.log('几何恢复完成：' + path.relative(ROOT, TARGET));
console.log('  备份：' + path.relative(ROOT, bak));
console.log('  第 ' + LEVEL_INDEX + ' 关 ' + dst.name);
console.log('  box.roomWidth : ' + before.box.roomWidth + ' → ' + dst.box.roomWidth);
console.log('  box.depth     : ' + before.box.depth + ' → ' + dst.box.depth);
console.log('  box.layerHeight: ' + before.box.layerHeight + ' → ' + dst.box.layerHeight);
console.log('  层数          : ' + before.layersCount + ' (' + before.layers + ') → ' + (dst.layers || []).length + ' (' + (dst.layers || []).map(L => L.count).join('/') + ')');
console.log('  实体          : ' + (dst.entities || []).length);
console.log('  素材仍在      : artBase=' + (dst.artBase || '(空)') + ' artDoors=' + (dst.artDoors || []).length);
console.log('\n接下来刷新 7458 缓存：POST http://localhost:7458/api/recache');
