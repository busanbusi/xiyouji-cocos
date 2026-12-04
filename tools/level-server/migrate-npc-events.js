/**
 * 把 config/npcSlots.json 的 NPC 站位迁移成 levels/ch1.json 各关的 npc 事件点。
 *
 * 背景：NPC 站位现在是「关卡搭建平台里的一个事件点」，和搜索点一样在 7458 摆。
 * 这份脚本只做一次性迁移，让已有 81 关的 NPC 不丢；迁移后游戏侧优先读关卡事件。
 *
 * 用法：node tools/level-server/migrate-npc-events.js [--dry]
 *   --dry  只打印将要写入的条数，不落盘
 *
 * 换算：npcSlots.room 留空 = 按 u 在整层总宽里落 → 算出具体房间号 + 房内 u。
 *       层号两边同口径（0=底层），直接对应 level.layers[layer]。
 * 落盘前先把 ch1.json 备份到 tools/level-server/backup/。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const LEVEL_FILE = path.join(ROOT, 'assets/resources/levels/ch1.json');
const SLOT_FILE = path.join(ROOT, 'assets/resources/config/npcSlots.json');
const BACKUP_DIR = path.join(__dirname, 'backup');
const DRY = process.argv.includes('--dry');

const pack = JSON.parse(fs.readFileSync(LEVEL_FILE, 'utf8'));
const slots = JSON.parse(fs.readFileSync(SLOT_FILE, 'utf8'));
const levels = pack.levels || [];

/** room 留空 → 按整层总宽找房间 + 房内 u；返回 { room, u } */
function locate(layer, u) {
  const ws = (layer.widths || []).slice();
  const n = ws.length;
  if (!n) return { room: 0, u: 0.5 };
  const total = ws.reduce((a, b) => a + b, 0) || 1;
  const want = Math.max(0, Math.min(1, u)) * total;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    if (want <= acc + ws[i]) {
      const local = (want - acc) / ws[i];
      return { room: i, u: Math.round(Math.max(0, Math.min(1, local)) * 10000) / 10000 };
    }
    acc += ws[i];
  }
  return { room: n - 1, u: 1 };
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
let added = 0, skipped = 0, reused = 0;
const byChapter = new Map(levels.map(l => [Number(l.chapter), l]));

for (const s of slots.slots || []) {
  const lv = byChapter.get(Number(s.trial));
  if (!lv) { skipped++; continue; }
  const layerIdx = Math.max(0, Math.min((lv.layers || []).length - 1, Number(s.layer) || 0));
  const layer = lv.layers[layerIdx];
  if (!layer) { skipped++; continue; }

  const rawRoom = s.room;
  const explicit = rawRoom !== '' && rawRoom != null && Number.isFinite(Number(rawRoom));
  const pos = explicit
    ? { room: Math.max(0, Math.min((layer.widths || []).length - 1, Number(rawRoom))), u: Number(s.u) }
    : locate(layer, Number(s.u));

  const ents = lv.entities || (lv.entities = []);
  const role = String(s.role || '').trim();
  const existing = ents.find(e => e.type === 'npc' && e.role === role);
  if (existing) {
    // 已经迁移过：用站位表刷新一次，保持幂等
    Object.assign(existing, {
      layer: layerIdx, room: pos.room, u: pos.u, v: 0.5,
      role, name: s.name || '', line: s.line || ''
    });
    reused++;
    continue;
  }
  ents.push({
    type: 'npc',
    layer: layerIdx,
    room: pos.room,
    u: pos.u,
    v: 0.5,
    onRoof: false,
    label: '',
    role,
    name: s.name || '',
    line: s.line || ''
  });
  added++;
}

console.log(`迁移完成：新增 ${added} 条 · 刷新 ${reused} 条 · 跳过 ${skipped} 条 · 关卡 ${levels.length} 个`);
if (DRY) {
  console.log('--dry：未写盘');
  process.exit(0);
}

if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
const bak = path.join(BACKUP_DIR, `ch1-before-npc-${stamp}.json`);
fs.copyFileSync(LEVEL_FILE, bak);
console.log('已备份：' + path.relative(ROOT, bak));

const tmp = LEVEL_FILE + '.tmp';
fs.writeFileSync(tmp, JSON.stringify(pack, null, 2) + '\n');
fs.renameSync(tmp, LEVEL_FILE);
console.log('已写入：' + path.relative(ROOT, LEVEL_FILE));
console.log('提示：写入后刷新 7458 缓存 → curl -X POST http://127.0.0.1:7458/api/recache');
