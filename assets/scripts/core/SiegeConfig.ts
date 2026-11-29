import { JsonAsset, resources } from 'cc';
import { chapterOf } from './TrialConfig';

/**
 * 撤离攻坚的纯逻辑模型：战力评分 → 达标度 → 围攻伤害。
 *
 * 与 SiegeConfig.ts 配套的运行时是 battle/ExtractSiege.ts。本文件只放**不依赖节点**的
 * 计算：战力打分、缺口换算、DPS、站桩生存时间估算。这样验证脚本 / HUD 提示 / 运行时
 * 三处共用一套公式，改配置即生效，不会出现「提示说达标但实际会死」的漂移。
 *
 * 数据流：
 *   powerScore(装备属性 + 技能等级) → ratio = power/required
 *   → deficit = max(0, 1-ratio)
 *   → rawDps = baseDps * (1 + deficit * deficitGain)
 *   → finalDps = mitigate(rawDps)        // 防御减免
 *   → 站桩生存 = hpPool / finalDps  vs  seconds（撤离倒计时）
 */
export const SIEGE_PATH = 'config/extractSiege';

export interface SiegePowerWeights {
  attack: number; defense: number; hp: number;
  crit: number; search: number; skillLevel: number;
}
export interface SiegeChapter {
  chapter: number;
  seconds: number;
  requiredPower: number;
  baseDps: number;
  mobCount: number;
}
export interface SiegeDoc {
  version: number;
  meta: Record<string, unknown>;
  power: {
    weights: SiegePowerWeights;
    ratioCap: number;
    skillCap: number;
  };
  siege: {
    deficitGain: number;
    eliteCount: number;
    eliteHpMul: number;
    eliteDmgMul: number;
    respawnEvery: number;
    hintBelow: string;
    hintOk: string;
  };
  chapters: SiegeChapter[];
}

let doc: SiegeDoc | null = null;

/** 启动预载；失败退回内置兜底，不阻断开局 */
export function loadSiegeConfig(): Promise<void> {
  return new Promise(resolve => {
    resources.load(SIEGE_PATH, JsonAsset, (err, asset) => {
      if (!err && asset) doc = asset.json as SiegeDoc;
      else console.warn('[Siege] 撤离攻坚配置未加载，使用内置兜底', err);
      resolve();
    });
  });
}

export function siegeDoc(): SiegeDoc { return doc ?? FALLBACK_DOC; }

/** 玩家战力输入（与 SkillProgress 解耦，纯数值，便于脚本验证） */
export interface PowerInput {
  attack: number;
  defense: number;
  maxHpBonus: number;
  crit: number;
  searchBoost: number;
  /** 各技能等级（含起始 1 级），打分时按 level-1 计，超出 skillCap 截断 */
  skillLevels: number[];
}

const DEFAULT_WEIGHTS: SiegePowerWeights = {
  attack: 1.0, defense: 1.2, hp: 0.5, crit: 0.8, search: 0.2, skillLevel: 3.0
};

/** 战力评分：装备四属性 + 技能等级（每级 3 分，最多 12 级） */
export function powerScore(input: PowerInput, d: SiegeDoc = siegeDoc()): number {
  const w = d.power.weights ?? DEFAULT_WEIGHTS;
  let score = input.attack * w.attack + input.defense * w.defense
    + input.maxHpBonus * w.hp + input.crit * w.crit + input.searchBoost * w.search;
  const cap = d.power.skillCap ?? 12;
  for (const lv of input.skillLevels) score += Math.min(cap, Math.max(0, lv - 1)) * w.skillLevel;
  return Math.round(score * 10) / 10;
}

/** 本章配置（未加载 / 越界用兜底曲线） */
export function chapterSiege(id: number, d: SiegeDoc = siegeDoc()): SiegeChapter {
  const ch = chapterOf(id);
  return d.chapters.find(c => c.chapter === ch) ?? {
    chapter: ch, seconds: 20, requiredPower: 14 + (ch - 1) * 12,
    baseDps: 2.6 + (ch - 1) * 0.4, mobCount: 4
  };
}

/** 达标度：封顶 ratioCap（封住无限堆属性的收益） */
export function powerRatio(power: number, required: number, d: SiegeDoc = siegeDoc()): number {
  const cap = d.power.ratioCap ?? 1.6;
  return Math.min(cap, power / Math.max(1, required));
}

/** 战力缺口（0 = 完全达标，1 = 零战力） */
export function deficitOf(ratio: number): number {
  return Math.max(0, 1 - ratio);
}

/** 缺口放大后的原始围攻 DPS（未过防御减免） */
export function rawSiegeDps(cfg: SiegeChapter, deficit: number, d: SiegeDoc = siegeDoc()): number {
  return cfg.baseDps * (1 + deficit * d.siege.deficitGain);
}

/** 防御减免（与 SkillProgress.mitigate 同公式，抽出来供脚本复用） */
export function mitigate(raw: number, defense: number): number {
  return raw * Math.max(0.30, 1 - defense * 0.025);
}

/** 站桩生存时间估算（秒）；用于验证与 HUD 风险提示 */
export function survivalSeconds(
  cfg: SiegeChapter, power: number, hpPool: number, defense: number,
  d: SiegeDoc = siegeDoc()
): number {
  const ratio = powerRatio(power, cfg.requiredPower, d);
  const raw = rawSiegeDps(cfg, deficitOf(ratio), d);
  const final = mitigate(raw, defense);
  return final <= 0 ? Infinity : hpPool / final;
}

/** 内置兜底（配置未加载时的完整默认） */
const FALLBACK_DOC: SiegeDoc = {
  version: 1,
  meta: {},
  power: { weights: DEFAULT_WEIGHTS, ratioCap: 1.6, skillCap: 12 },
  siege: {
    deficitGain: 3.0, eliteCount: 1, eliteHpMul: 1.6, eliteDmgMul: 1.4,
    respawnEvery: 2.4, hintBelow: '战力不足 · 撤离恐难撑过坚守', hintOk: '战力达标 · 站稳即可迎敌'
  },
  chapters: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(ch => ({
    chapter: ch,
    seconds: 20 + Math.max(0, ch - 2) * 2,
    requiredPower: 14 + (ch - 1) * 13,
    baseDps: 2.6 + (ch - 1) * 0.4,
    mobCount: 4 + Math.floor((ch - 1) / 2)
  }))
};
