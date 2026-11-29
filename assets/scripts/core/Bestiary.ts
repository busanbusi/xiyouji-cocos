import { JsonAsset, resources } from 'cc';

/**
 * 八十一难敌人图鉴 + 角色远程技能（数据源：assets/resources/config/bestiary.json）。
 *
 * 为什么单独放一层：81 关的 Boss 只在 trialSpec 里有一句文本描述，既没有属性也没有
 * 行为差异，AutoCombat 只能画同一个「劫」字圆。这里把「逐关对手 + 通用小兵 + 远程技能」
 * 收成一份可配置数据，改数值不用动代码；加载失败时全部查询返回兜底值，战斗不会开天窗。
 */
export const BESTIARY_PATH = 'config/bestiary';

export type Archetype =
  | 'brute' | 'tank' | 'ranged' | 'summoner' | 'illusion'
  | 'controller' | 'trickster' | 'swarm' | 'environmental' | 'guard';

export interface ArchetypeDef { label: string; color: string }

export interface BossDef {
  id: number;
  trial: string;
  name: string;
  glyph: string;
  archetype: Archetype;
  hp: number;
  damage: number;
  speed: number;
  skill: string;
  color: string;
  desc: string;
}

export interface MinionDef {
  id: string;
  name: string;
  glyph: string;
  color: string;
  hp: number;
  damage: number;
  speed: number;
  ai: 'melee' | 'charge' | 'ranged' | 'slow';
  themes: string[];
}

export interface DebuffDef {
  id: string;
  seconds: number;
  slow?: number;
  damageTaken?: number;
}

export type SkillKind = 'textProjectile' | 'clone' | 'boomerang' | 'field';

export interface SkillDef {
  id: string;
  name: string;
  kind: SkillKind;
  cd: number;
  range: number;
  damage?: number;
  speed?: number;
  glyph?: string;
  color: string;
  debuff?: DebuffDef;
  count?: number;
  /** 分身专用：低血量、体型系数、攻击间隔；life=0 表示不回收，战死才消失 */
  hp?: number;
  scale?: number;
  atkCd?: number;
  life?: number;
  hits?: number;
  pierce?: number;
  radius?: number;
  dps?: number;
  slow?: number;
  /**
   * 唐僧「碎碎念」的台词池：一次一个字，按顺序循环取（管理台可改）。
   * 只对 kind = textProjectile 有意义；不配就用内置的《大话西游》语录兜底。
   */
  chars?: string[];
  desc: string;
}

export interface BestiaryData {
  version: number;
  meta: Record<string, unknown>;
  archetypes: Record<Archetype, ArchetypeDef>;
  minions: MinionDef[];
  bosses: BossDef[];
  skills: Record<string, SkillDef>;
}

let cache: BestiaryData | null = null;

/** 启动时预载一次；失败只警告，不 reject —— 关卡依旧能用 trialSpec 的文本 boss 跑通 */
export function loadBestiary(): Promise<void> {
  return new Promise(resolve => {
    resources.load(BESTIARY_PATH, JsonAsset, (err, asset) => {
      if (!err && asset) {
        cache = asset.json as BestiaryData;
      } else {
        console.warn('[Bestiary] 图鉴未加载，敌人退化为通用形态', err);
      }
      resolve();
    });
  });
}

export function bestiary(): BestiaryData | null { return cache; }

/** 第 N 难的 Boss；未加载 / 越界返回 null */
export function bossOf(trialId: number): BossDef | null {
  if (!cache) return null;
  return cache.bosses.find(b => b.id === trialId) ?? null;
}

/** 优先用图鉴名字；未加载时交给调用方回退到 trialSpec.boss */
export function bossNameOf(trialId: number): string {
  return bossOf(trialId)?.name ?? '';
}

export function minionOf(id: string): MinionDef | null {
  if (!cache) return null;
  return cache.minions.find(m => m.id === id) ?? null;
}

/** 按关卡主题挑小兵：命中主题优先，否则通用妖兵 */
export function minionForTheme(theme: string): MinionDef | null {
  if (!cache) return null;
  const hit = cache.minions.find(m => m.themes.indexOf(theme) >= 0);
  return hit ?? minionOf('yaobing');
}

/** 角色远程专属技能；key 用 CharId（tangseng / wukong / bajie / shaseng） */
export function skillOf(charId: string): SkillDef | null {
  return cache ? (cache.skills[charId] ?? null) : null;
}

/** 全部 Boss，供手册 / 图鉴页展示 */
export function allBosses(): BossDef[] { return cache ? cache.bosses : []; }
