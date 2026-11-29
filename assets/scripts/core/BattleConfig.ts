import {
  TrialSpec, TrialConfig, findTrial, buildTrialStub, holdSecondsOf, chapterOf
} from './TrialConfig';
import { TrialRuntime, SpotDef, SpotType } from './BattleTypes';
import { BattleLayout, QualityKey } from './ThemeTokens';
import { buildTerrain, TerrainStore } from './Terrain';
import { LootTableStore } from './LootTable';
import { LevelStore } from '../level/LevelStore';
import { bossNameOf } from './Bestiary';

/**
 * 由「搜打撤关卡规格 + 地形模板」生成单局运行时配置。
 *
 * 地形不再是固定的 3 层 × 2 房间对称全景：每难按 terrain.json 选一张非对称大地图，
 * 世界尺寸远大于视口，镜头跟随主角逐段探索；房间名、梯子位置、封门、撤离点都来自模板。
 * 搜索点按地形给出的槽位落位，奖励种类顺序固定为：
 *   必需物 ×3 → 剧情动作 → 开门功德 → 法器 → 撤离层功德 ×2（超出 8 个的按这 8 条循环）。
 * v47 起槽位数量由关卡数据决定（平台上放几个就是几个），并先按「离出生层近」排序，
 * 保证前几个不需要开封门就能走到，避免解锁死锁。
 */

/** 12 个任务动词 → 战斗内那一条「剧情动作」 */
const ACTION_BY_VERB: Record<string, string> = {
  取回: '取回并验明信物',
  救出: '解开束缚，救出人质',
  护送: '护送至撤离点',
  识破: '识破幻象',
  点亮: '点亮引路灯火',
  净化: '净化劫气',
  封印: '贴符封印',
  封印解除: '揭去山顶符纸',
  送还: '送还失物',
  献祭: '献上供物',
  不杀: '不伤生灵',
  限时: '在时限内完成',
  真假辨: '辨出真路'
};

const FALLBACK_SPOT_LABELS = ['灯台', '经匣', '木箱', '石龛', '漂木', '暗格', '瓦罐', '残卷'];

/** 大厅 → 战斗的传参通道；避免依赖 addComponent 后 onLoad 的调用时序 */
export const BattleContext: { trialId: number; spec: TrialSpec | null } = {
  trialId: 1,
  spec: null
};

function firstGlyph(s: string, fallback: string): string {
  return s && s.length ? s[0] : fallback;
}

export function buildBattleTrial(id: number, spec: TrialSpec | null): TrialRuntime {
  const t: TrialConfig = findTrial(id, spec) ?? buildTrialStub(id);
  const chapter = chapterOf(id);
  // 有箱体关卡数据就用关卡（v6.8 分层箱体），没有就退回旧的 terrain.json 模板地图
  const terrain = LevelStore.terrain ?? buildTerrain(id, spec, TerrainStore.doc);

  const required = t.objectives.length
    ? t.objectives.slice(0, 3)
    : ['信物 · 一', '信物 · 二', '信物 · 三'];
  const actionName = ACTION_BY_VERB[String(t.verb)] ?? '完成剧情动作';

  const labels = t.searchPoints.length ? t.searchPoints : FALLBACK_SPOT_LABELS;
  // 槽位顺序与地形模板约定一致；模板不足时用最后一个槽位兜底
  const kinds: Array<{ type: SpotType; item?: string; value?: number; quality?: QualityKey; glyph: string }> = [
    { type: 'objective', item: required[0], quality: 'treasure', glyph: '' },
    { type: 'objective', item: required[1], quality: 'treasure', glyph: '' },
    { type: 'objective', item: required[2], quality: 'treasure', glyph: '' },
    { type: 'action', item: actionName, quality: 'spirit', glyph: '行' },
    { type: 'coin', value: 120, quality: 'common', glyph: '钱' },
    { type: 'artifact', quality: 'spirit', glyph: '符' },
    { type: 'supply', value: 90, quality: 'common', glyph: '药' },
    { type: 'supply', value: 90, quality: 'common', glyph: '药' }
  ];

  /**
   * 搜索点数量由**关卡数据**决定（搭建平台里放了几个 spot 就生成几个），
   * 奖励种类按上面 8 条一轮循环。
   *
   * v47：旧版把 kinds 的长度（固定 8）当成搜索点数量，`terrain.spotSlots[i]` 只取前 8 条 ——
   * 而槽位顺序就是实体顺序，玩家在第 2/3 层摆的点经常一条都排不进前 8，
   * 实机看着就是「另一层一个搜索点都没有」。
   *
   * 排序（重要）：先「不需要开封门就能走到」的层，再按离出生点近的。
   * 前 3 个是必需物、第 5 个是开门用的功德 —— 它们要是落在封门（上屋顶那道梯子）
   * 的另一侧，这局就死锁了。屋顶（层 0）排在最后：那是开封门之后才去的地方。
   */
  const startL = terrain.start.layer;
  const reachRank = (s: { layer: number; x: number }): number =>
    (s.layer === 0 ? 1000 : 0) + Math.abs(s.layer - startL) * 100;
  const slots = terrain.spotSlots.slice().sort((a, b) =>
    reachRank(a) - reachRank(b) || Math.abs(a.x - terrain.start.x) - Math.abs(b.x - terrain.start.x));

  const spots: SpotDef[] = slots.map((slot, i) => {
    const k = kinds[i % kinds.length];
    const label = k.type === 'objective'
      ? (labels[i % labels.length] || `信物 ${i + 1}`)
      : k.type === 'action' ? actionName : k.type === 'artifact' ? '法器'
        : k.type === 'supply' ? '补给龛' : '功德';
    const spotId = `spot-${i}`;
    return {
      id: spotId,
      label,
      glyph: k.glyph || firstGlyph(label, '信'),
      x: slot.x,
      y: slot.y,
      layer: slot.layer,
      type: k.type,
      // 掉落表在大厅「天工阁」可改；改完下一局这里就会读到新规则
      rule: LootTableStore.ruleFor(id, spotId, k.type),
      ...(k.item !== undefined ? { item: k.item } : {}),
      ...(k.value !== undefined ? { value: k.value } : {}),
      ...(k.quality !== undefined ? { quality: k.quality } : {})
    };
  });

  const match = /(\d+)\s*秒/.exec(t.extract);
  const holdSeconds = match ? Number(match[1]) : holdSecondsOf(id, spec);
  const hazardEnabled = !t.tutorial && t.risk !== 'none';

  return {
    id,
    name: t.name,
    scene: t.scene,
    theme: t.theme,
    seed: id * 7919 + 13,
    terrain,
    rooms: terrain.rooms,
    spots,
    required,
    actionName,
    extract: { x: terrain.extract.x, y: terrain.extract.y },
    extractRadius: terrain.extract.radius,
    extractLayer: terrain.extract.layer,
    holdSeconds,
    doorCost: BattleLayout.doorCost,
    hazardEnabled,
    hazardRate: 0.4 + (chapter - 1) * 0.15,
    waveInterval: Math.max(4.5, 9 - (chapter - 1) * 0.4),
    // 81 关的 Boss 名优先取敌人图鉴（bestiary.json），未加载时退回 trialSpec 的文本
    bossName: bossNameOf(id) || t.boss || '劫主'
  };
}
