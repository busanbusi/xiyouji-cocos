/**
 * 纯数据契约：不 import cc、不 import 任何业务模块，供所有系统单向引用，避免循环依赖。
 *
 * 西游化命名约定（策划 / UI / 存档统一）：
 *   道具系统 = 乾坤袋   装备系统 = 披挂   符文系统 = 符箓
 *   钱币 = 功德钱       法宝 = 披挂法宝   血量 = 灵丹   加成 = 真言
 */

/** 一个搜索点每次解锁能掉什么；管理台「天工阁」就是配这一张表 */
export type DropKind = 'coin' | 'treasure' | 'elixir' | 'charm' | 'rune' | 'relic' | 'material';

export const DropKindNames: Record<DropKind, string> = {
  coin: '功德钱', treasure: '法宝', elixir: '灵丹',
  charm: '真言', rune: '符箓', relic: '信物', material: '材料'
};

export const DropKindHints: Record<DropKind, string> = {
  coin: '钱币 · 直接加功德，撤离后可带走',
  treasure: '法宝 · 进入披挂，可装锡杖 / 袈裟 / 法器 / 饰物位',
  elixir: '灵丹 · 立即回复气血',
  charm: '真言 · 本局永久伤害加成',
  rune: '符箓 · 进入符文系统，可镶天 / 地 / 人三符位',
  relic: '信物 · 剧情必需物，占行囊且不可丢弃',
  material: '材料 · 强化披挂的消耗品'
};

/** 装备属性类别：伤害 / 气血 / 暴击伤害 / 搜索提速 */
export type StatKey = 'damage' | 'hp' | 'crit' | 'search';

export const StatNames: Record<StatKey, string> = {
  damage: '伤害', hp: '气血', crit: '暴击伤害', search: '搜索提速'
};
export const StatUnits: Record<StatKey, string> = {
  damage: '', hp: '', crit: '%', search: '%'
};

export interface DropEntry {
  kind: DropKind;
  /** 具体道具名，与 catalog[].name 对齐；留空则按 kind 取通用道具 */
  itemId?: string;
  amount?: number;
  weight?: number;
}

/** 单个搜索点的规则：可解锁多少次、两次之间的冷却、每次按权重掷一张掉落表 */
export interface SpotRule {
  unlockCount: number;
  respawnSeconds: number;
  drops: DropEntry[];
  /** 前 N 次解锁必掉（按顺序取），之后才按权重掷骰；用于保证剧情必需物一定拿得到 */
  guaranteed?: DropEntry[];
}

/** 解锁条件：无 / 道行达到 N / 通关第 N 难 */
export type UnlockKind = 'none' | 'level' | 'stage';

export interface ItemUnlock {
  kind: UnlockKind;
  at?: number;
}

export interface ItemDef {
  id: string;
  kind: DropKind;
  glyph: string;
  name: string;
  quality: 'common' | 'spirit' | 'treasure' | 'buddhist';
  desc: string;
  amount: number;
  slot?: EquipSlot;
  /** 图标：resources 下的图片路径（不含 /spriteFrame），没有则退回 glyph 文字 */
  icon?: string;
  /** 阶：1~3，决定底框与基础强度 */
  tier?: number;
  /** 星级上限与每星增量（存档里 equipLevels 存的就是星级，1 星起） */
  maxLevel?: number;
  perLevel?: number;
  stat?: StatKey;
  /** 解锁条件；缺省视为无门槛 */
  unlock?: ItemUnlock;
}

/** 披挂 / 符箓槽位 */
export type EquipSlot = 'staff' | 'robe' | 'vessel' | 'ring' | 'rune1' | 'rune2' | 'rune3';

export const SlotNames: Record<EquipSlot, string> = {
  staff: '锡杖', robe: '袈裟', vessel: '法器', ring: '饰物',
  rune1: '天符', rune2: '地符', rune3: '人符'
};

/** 披挂的四个主槽（与角色装备面板的四格一一对应） */
export const MAIN_SLOTS: EquipSlot[] = ['staff', 'robe', 'vessel', 'ring'];

export interface ItemStack { id: string; count: number }

export interface PlayerProfile {
  version: number;
  coin: number;
  /** 乾坤袋：局外持久道具 */
  bag: ItemStack[];
  /** 披挂：四个装备位 + 三个符位，值为 catalog 里的道具名 */
  equipment: Record<EquipSlot, string | null>;
  /** 每件披挂的强化等级：key 为道具 id，缺省按 1 级 */
  equipLevels: Record<string, number>;
  /** 已盖印的难号，决定章回故事是否解锁 */
  sealed: number[];
  /** 已读过的章回 */
  storyRead: number[];
  /** 上次使用的出战角色 id（tangseng / wukong / bajie / shaseng） */
  heroId?: string;
}

/** 局内一次解锁的产出记录，结算时带出并写进档案 */
export interface GainRecord {
  kind: DropKind;
  name: string;
  glyph: string;
  amount: number;
  quality: ItemDef['quality'];
  spotId: string;
  unlockIndex: number;
}

export interface LootTableDoc {
  version: number;
  meta: Record<string, unknown>;
  defaults: Record<string, SpotRule>;
  overrides: Record<string, SpotRule>;
  catalog: ItemDef[];
  slots: Array<{ id: string; name: string; glyph: string; note: string }>;
}

export interface StoryTrial {
  id: number;
  title: string;
  scene: string;
  quote: string;
  foe: string;
  body: string;
  relics: string;
  tip: string;
  read: boolean;
}

export interface StoryChapter {
  chapter: number;
  title: string;
  intro: string;
  trials: StoryTrial[];
}

export interface StoryDoc {
  version: number;
  meta: Record<string, unknown>;
  chapters: StoryChapter[];
}

/** 内置兜底：配置文件没加载成功时也能开一局，避免白屏 */
export const FALLBACK_CATALOG: ItemDef[] = [
  { id: 'coin', kind: 'coin', glyph: '钱', name: '功德钱', quality: 'common', desc: '积功德可开山门', amount: 60 },
  { id: 'pill', kind: 'elixir', glyph: '丹', name: '金疮丹', quality: 'common', desc: '回复 35 气血', amount: 35 },
  { id: 'charm', kind: 'charm', glyph: '言', name: '金刚真言', quality: 'spirit', desc: '伤害 +6', amount: 6 },
  { id: 'staff', kind: 'treasure', glyph: '杖', name: '九环锡杖', quality: 'treasure', desc: '锡杖位 · 伤害 +12', amount: 12, slot: 'staff' },
  { id: 'fu', kind: 'rune', glyph: '符', name: '伏魔符', quality: 'spirit', desc: '符位 · 伤害 +5', amount: 5, slot: 'rune1' },
  { id: 'relic', kind: 'relic', glyph: '信', name: '随身信物', quality: 'treasure', desc: '剧情必需物', amount: 1 }
];

export const FALLBACK_RULE: SpotRule = {
  unlockCount: 3,
  respawnSeconds: 1.0,
  drops: [
    { kind: 'coin', itemId: '功德钱', amount: 60, weight: 2 },
    { kind: 'elixir', itemId: '金疮丹', amount: 35, weight: 1 },
    { kind: 'rune', itemId: '伏魔符', amount: 5, weight: 1 }
  ]
};

/**
 * 存档键：统一经 core/SaveStore.ts 读写，禁止业务代码直接碰 sys.localStorage。
 * 浏览器原型共用 profile / lootOverrides 两个键与同样的裸 JSON 格式，方便联动验证。
 */
export const SAVE_KEYS = {
  profile: 'xiyouji:profile:v2',
  lootOverrides: 'xiyouji:loot-overrides:v2',
  meta: 'xiyouji:save-meta:v2',
  pendingResults: 'xiyouji:pending-results:v2'
} as const;
