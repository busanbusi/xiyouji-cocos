import { JsonAsset, resources } from 'cc';
import { CharId } from './Characters';
import { QualityKey } from './ThemeTokens';

/**
 * 局内技能升级 + 装备属性 —— 与 SkillDef 解耦的一层「Build 状态」。
 *
 * 为什么单独放一层：
 *   · AutoSkill 读的是静态 SkillDef（bestiary.json），一局内不变；升级是**动态**的，
 *     每种技能各有「数量 / 伤害 / 速度」三条轨道，各自叠加档位值；
 *   · 卡牌掉落是随机三选一，抽卡 / 去重 / 权重都在这里，AutoSkill 只管按结果放大效果；
 *   · 装备属性（攻击 / 防御 / 气血）也落在这里，死亡结算后随战斗节点一起回收，
 *     不写局外存档（局外披挂仍走 Progression）。
 */

export type CardTrack = 'count' | 'damage' | 'speed';

/** 装备可加的局内属性（与 equip() 一致） */
export type EquipStat = 'damage' | 'defense' | 'hp' | 'crit' | 'search';

/** 一件地面装备的完整数据 */
export interface EquipRoll {
  stat: EquipStat;
  amount: number;
  name: string;
  glyph: string;
  quality: QualityKey;
  /** 属性摘要，如「防御力 +6」 */
  summary: string;
}

export interface CardTier {
  tier: number;
  value: number;
  desc: string;
}

export interface SkillCardDef {
  skill: CharId;
  track: CardTrack;
  tier: number;
  value: number;
  desc: string;
  /** 完整卡名，用于三选一界面 */
  title: string;
  glyph: string;
  skillName: string;
  color: string;
}

export interface SkillCardDoc {
  version: number;
  meta: Record<string, unknown>;
  tracks: Record<CardTrack, { label: string; glyph: string; color: string; hint: string }>;
  tiers: Array<{ tier: number; label: string; weight: number }>;
  skills: Record<string, {
    name: string; glyph: string;
    count: CardTier[]; damage: CardTier[]; speed: CardTier[];
  }>;
  equipment: {
    note: string;
    statNames: Record<string, string>;
    byQuality: Record<string, { min: number; max: number; chance: number }>;
  };
}

export const SKILL_CARD_PATH = 'config/skillCards';

let doc: SkillCardDoc | null = null;

/** 三张轨道的底色，配置没加载时也能开出卡 */
const FALLBACK_TRACK: Record<CardTrack, { label: string; glyph: string; color: string }> = {
  count: { label: '数量', glyph: '众', color: '#7AC4D0' },
  damage: { label: '伤害', glyph: '伤', color: '#C95A3E' },
  speed: { label: '速度', glyph: '疾', color: '#E8C96A' }
};
const FALLBACK_SKILLS: Array<{ id: CharId; name: string; glyph: string }> = [
  { id: 'tangseng', name: '话痨', glyph: '言' },
  { id: 'wukong', name: '猴毛分身', glyph: '毛' },
  { id: 'bajie', name: '回旋九齿耙', glyph: '耙' },
  { id: 'shaseng', name: '流沙障', glyph: '沙' }
];

/** 启动预载；失败只警告，抽卡退回内置兜底，不阻断开局 */
export function loadSkillCards(): Promise<void> {
  return new Promise(resolve => {
    resources.load(SKILL_CARD_PATH, JsonAsset, (err, asset) => {
      if (!err && asset) doc = asset.json as SkillCardDoc;
      else console.warn('[SkillProgress] 技能卡配置未加载，使用内置兜底', err);
      resolve();
    });
  });
}

export function skillCardDoc(): SkillCardDoc | null { return doc; }

/** 一条轨道的当前累计值：count=额外个数，damage=额外伤害，speed=冷却缩减秒数 */
interface TrackState { count: number; damage: number; speed: number }

function emptyTrack(): TrackState { return { count: 0, damage: 0, speed: 0 }; }

/** 已选卡记录（HUD 展示 / 防重复档位） */
export interface PickedCard {
  skill: CharId;
  track: CardTrack;
  tier: number;
  title: string;
}

export class SkillProgress {
  /** 四个技能各自的轨道累计值 */
  private tracks = new Map<CharId, TrackState>();
  /** 每个技能每类轨道已经选到第几档（防止高阶卡反复刷同一档） */
  private tierTaken = new Map<string, number>();
  private picked: PickedCard[] = [];

  /** 局内装备加成：走过来自动装备后即时生效 */
  attack = 0;
  defense = 0;
  maxHpBonus = 0;
  /** 暴击率（百分比）与搜索提速（百分比），同样来自装备 */
  crit = 0;
  searchBoost = 0;

  constructor(private hero: CharId) {
    FALLBACK_SKILLS.forEach(s => this.tracks.set(s.id, emptyTrack()));
  }

  /** 玩家本技能的某轨道累计值 */
  valueOf(skill: CharId, track: CardTrack): number {
    return this.tracks.get(skill)?.[track] ?? 0;
  }

  /**
   * 出战技能的「有效」轨道加成。
   *
   * v38f：卡池已按出战角色过滤，只会出现本角色的 count/damage/speed 三轨。
   * effective() 保留汇总口径仅为兼容旧档；由于其他技能不会再被 pick，实际等于
   * 直接取本角色轨道值。HUD 的 levelOf() 也只会被本角色推进。
   *
   * 数值带上限：count 最多 +6、damage 最多 +90、speed 最多 -4.5s，
   * 防止连抽同一轨道把技能堆到破坏平衡（CD 还有 effectiveCd 的下限兜底）。
   */
  effective(track: CardTrack): number {
    let sum = 0;
    this.tracks.forEach(st => { sum += st[track]; });
    const cap = track === 'count' ? 6 : track === 'damage' ? 90 : 4.5;
    return Math.min(cap, sum);
  }

  /** 本局已选卡（HUD 展示用） */
  history(): PickedCard[] { return this.picked.slice(); }

  /** 当前技能的整体等级（三轨道档位之和，用于 HUD 显示 Lv） */
  levelOf(skill: CharId): number {
    const key = `${skill}`;
    let lv = 1;
    (['count', 'damage', 'speed'] as CardTrack[]).forEach(t => {
      lv += this.tierTaken.get(`${key}:${t}`) ?? 0;
    });
    return lv;
  }

  private weightTier(tier: number): number {
    const row = doc?.tiers.find(t => t.tier === tier);
    return row?.weight ?? (tier === 1 ? 6 : tier === 2 ? 3 : 1);
  }

  /** 按权重抽一个档位（1~3），已拿满的高阶不再抽到 */
  private rollTier(skill: CharId, track: CardTrack): number | null {
    const tiers = doc?.skills[skill]?.[track] ?? null;
    const maxTier = tiers?.length ?? 3;
    const taken = this.tierTaken.get(`${skill}:${track}`) ?? 0;
    if (taken >= maxTier) return null;
    // 每升一档才能抽下一档：taken=0 只能抽 tier1，taken=1 抽 tier2...
    return taken + 1;
  }

  /**
   * 抽三张互不相同的卡（不同 track / tier 组合），供三选一界面。
   * v38f：只从当前出战角色的技能抽——悟空局不再刷唐僧「话痨」/沙僧「流沙障」。
   */
  draw(rnd: () => number, count = 3): SkillCardDef[] {
    const pool: SkillCardDef[] = [];
    FALLBACK_SKILLS.filter(s => s.id === this.hero).forEach(s => {
      (['count', 'damage', 'speed'] as CardTrack[]).forEach(track => {
        const tier = this.rollTier(s.id, track);
        if (tier === null) return;
        const cfg = doc?.skills[s.id]?.[track]?.find(t => t.tier === tier);
        const value = cfg?.value ?? this.fallbackValue(track, tier);
        const tr = doc?.tracks[track] ?? FALLBACK_TRACK[track];
        pool.push({
          skill: s.id, track, tier, value,
          desc: cfg?.desc ?? this.fallbackDesc(track, value),
          title: `${s.name}·${tr.label}`,
          glyph: tr.glyph,
          skillName: s.name,
          color: tr.color
        });
      });
    });
    // 按 tier 权重做加权随机，抽完不放回
    const out: SkillCardDef[] = [];
    while (out.length < Math.min(count, pool.length)) {
      const total = pool.reduce((a, c) => a + this.weightTier(c.tier), 0);
      let r = rnd() * total;
      let idx = pool.length - 1;
      for (let i = 0; i < pool.length; i++) {
        r -= this.weightTier(pool[i].tier);
        if (r <= 0) { idx = i; break; }
      }
      out.push(pool.splice(idx, 1)[0]);
    }
    return out;
  }

  private fallbackValue(track: CardTrack, tier: number): number {
    if (track === 'count') return tier;
    if (track === 'damage') return [0, 5, 10, 18][tier] ?? tier * 6;
    return [0, 0.4, 0.8, 1.4][tier] ?? tier * 0.6;
  }

  private fallbackDesc(track: CardTrack, v: number): string {
    if (track === 'count') return `多发 ${v} 个`;
    if (track === 'damage') return `伤害 +${v}`;
    return `冷却 -${v.toFixed(1)} 秒`;
  }

  /** 玩家选定一张卡：累加到对应轨道，档位 +1 */
  pick(card: SkillCardDef): void {
    const st = this.tracks.get(card.skill) ?? emptyTrack();
    st[card.track] += card.value;
    this.tracks.set(card.skill, st);
    this.tierTaken.set(`${card.skill}:${card.track}`, card.tier);
    this.picked.push({
      skill: card.skill, track: card.track, tier: card.tier, title: card.title
    });
  }

  /** 装备一件道具：属性即时加到局内 Build，返回属性摘要 */
  equip(stat: EquipStat, amount: number, name: string): string {
    if (stat === 'damage') this.attack += amount;
    else if (stat === 'defense') this.defense += amount;
    else if (stat === 'hp') this.maxHpBonus += amount;
    else if (stat === 'crit') this.crit += amount;
    else if (stat === 'search') this.searchBoost += amount;
    return `${name} · ${doc?.equipment.statNames[stat] ?? stat} +${amount}`;
  }

  /** 怪物贴身伤害经过防御减免（每点 2.5%、下限保留 30%，避免高级装两件就触底） */
  mitigate(raw: number): number {
    const k = Math.max(0.30, 1 - this.defense * 0.025);
    return raw * k;
  }

  /** 搜索提速比例（0~0.6），用于缩短搜索进度时长 */
  searchFactor(): number {
    return Math.max(0.4, 1 - this.searchBoost * 0.02);
  }
}

/** 装备名字库：按属性分组，掷装备时随机 pick 一个 + 品质前缀 */
const EQUIP_NAMES: Record<EquipStat, string[]> = {
  damage: ['破妖锡杖', '降魔杵', '斩妖剑', '火尖枪'],
  defense: ['锁子黄金甲', '避邪袈裟', '护心镜', '玄铁斗篷'],
  hp: ['蟠桃', '人参果', '玉露丹', '还魂香'],
  crit: ['火眼金睛', '照妖镜', '慧眼符', '灵心珠'],
  search: ['寻龙符', '探路铃', '风火轮', '夜明珠']
};
const QUALITY_PREFIX: Record<QualityKey, string> = {
  common: '凡品', spirit: '灵品', treasure: '宝器', buddhist: '佛器'
};
const STAT_GLYPH: Record<EquipStat, string> = {
  damage: '攻', defense: '御', hp: '血', crit: '暴', search: '疾'
};

/**
 * 搜索点掉落装备：按品质概率掷一件。
 * 品质由调用方按搜索点预掷结果给出（幻色/赤/金 → common/spirit/treasure/buddhist），
 * 概率与数值区间都读 skillCards.json 的 equipment.byQuality，配置没加载时退回默认。
 */
export function rollEquip(rnd: () => number, quality: QualityKey): EquipRoll | null {
  const cfg = doc?.equipment.byQuality[quality];
  const chance = cfg?.chance ?? 0.14;
  if (rnd() >= chance) return null;
  const stats: EquipStat[] = ['damage', 'defense', 'hp', 'crit', 'search'];
  const stat = stats[Math.floor(rnd() * stats.length)];
  const min = cfg?.min ?? 3;
  const max = cfg?.max ?? 10;
  const amount = min + Math.floor(rnd() * (max - min + 1));
  const pool = EQUIP_NAMES[stat];
  const base = pool[Math.floor(rnd() * pool.length)];
  const prefix = QUALITY_PREFIX[quality] ?? '凡品';
  const statName = doc?.equipment.statNames[stat] ?? stat;
  return {
    stat, amount, quality,
    name: `${prefix}·${base}`,
    glyph: STAT_GLYPH[stat],
    summary: `${statName} +${amount}`
  };
}
