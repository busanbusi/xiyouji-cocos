import {
  DropEntry, EquipSlot, GainRecord, ItemDef, ItemStack, MAIN_SLOTS,
  PlayerProfile, SlotNames, StatKey, SAVE_KEYS
} from './GameData';
import { LootTableStore } from './LootTable';
import { SaveStore } from './SaveStore';
import { BattleResult, BattleState } from './BattleTypes';

function emptyProfile(): PlayerProfile {
  return {
    version: 3, coin: 0, bag: [],
    equipment: {
      staff: null, robe: null, vessel: null, ring: null,
      rune1: null, rune2: null, rune3: null
    },
    equipLevels: {},
    sealed: [], storyRead: [1],
    heroId: 'tangseng'
  };
}

function addStack(bag: ItemStack[], id: string, n = 1): void {
  const hit = bag.find(s => s.id === id);
  if (hit) hit.count += n;
  else bag.push({ id, count: n });
}

/**
 * 局外养成总入口：乾坤袋（道具）、披挂（装备）、符箓（符文）三套系统共用一份档案。
 * 单局内的拾取效果在 applyDrop() 里立刻生效；撤离结算后再由 commit() 把可带出物写进档案。
 */
export class Progression {
  private static profile: PlayerProfile = emptyProfile();

  static get data(): PlayerProfile { return this.profile; }

  /** 老档 / 网络档 / 损坏档统一收敛到当前 schema */
  private static normalize(p: PlayerProfile): PlayerProfile {
    const base = emptyProfile();
    const levels: Record<string, number> = {};
    const raw = (p as unknown as { equipLevels?: Record<string, number> }).equipLevels;
    if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach(k => {
        const v = Math.round(Number(raw[k]));
        if (v >= 1) levels[k] = Math.min(9, v);
      });
    }
    return {
      version: 3,
      coin: Number(p.coin) || 0,
      bag: Array.isArray(p.bag) ? p.bag : [],
      equipment: { ...base.equipment, ...(p.equipment ?? {}) },
      equipLevels: levels,
      sealed: Array.isArray(p.sealed) ? p.sealed : [],
      storyRead: Array.isArray(p.storyRead) && p.storyRead.length ? p.storyRead : [1],
      heroId: typeof p.heroId === 'string' && p.heroId.length > 0 ? p.heroId : 'tangseng'
    };
  }

  static load(): PlayerProfile {
    const raw = SaveStore.load<PlayerProfile | null>(SAVE_KEYS.profile, null);
    this.profile = raw ? this.normalize(raw) : emptyProfile();
    return this.profile;
  }

  /** 服务端权威档覆盖本地镜像（SaveStore.sync 成功后调用，接数据库时启用） */
  static adopt(p: PlayerProfile): void {
    this.profile = this.normalize(p);
    this.save();
  }

  static save(): void {
    SaveStore.save(SAVE_KEYS.profile, this.profile);
  }

  /** 出战角色写入玩家档案（H5 本地镜像 / 后续云端玩家库共用同一字段） */
  static setHero(id: string): void {
    this.profile.heroId = id;
    this.save();
  }

  static reset(): void { this.profile = emptyProfile(); this.save(); }

  static itemByName(name: string): ItemDef | undefined {
    return LootTableStore.catalog.find(i => i.name === name || i.id === name);
  }

  /** Toast 里的效果摘要，按掉落种类换说法 */
  static dropSummary(g: GainRecord): string {
    switch (g.kind) {
      case 'coin': return `功德 +${g.amount}`;
      case 'elixir': return `回气 +${g.amount}`;
      case 'charm': return `伤害 +${g.amount}`;
      case 'treasure': return '入披挂';
      case 'rune': return '入符箓';
      case 'material': return '入材料 · 可锻造';
      default: return '信物入袋';
    }
  }

  /** 单局内一次解锁：把掉落立刻作用到战斗状态，并返回一条带出记录 */
  static applyDrop(
    s: BattleState, entry: DropEntry, spotId: string, unlockIndex: number
  ): GainRecord {
    const item = LootTableStore.itemOf(entry);
    const amount = Number(entry.amount ?? item.amount) || 1;
    const rec: GainRecord = {
      kind: item.kind, name: item.name, glyph: item.glyph,
      amount, quality: item.quality, spotId, unlockIndex
    };

    switch (item.kind) {
      case 'coin':
        s.coin += amount;
        s.bag.push({ glyph: item.glyph, name: '功德', quality: 'common', value: amount, required: false });
        break;
      case 'elixir':
        s.hp = Math.min(s.maxHp, s.hp + amount);
        break;
      case 'charm':
        s.damageBonus += amount;
        s.artifacts.push({ glyph: item.glyph, name: item.name, level: 1, damageBonus: amount });
        break;
      case 'treasure': {
        const hpBonus = item.slot === 'robe';
        if (hpBonus) { s.maxHp += amount; s.hp += amount; }
        else s.damageBonus += amount;
        s.bag.push({ glyph: item.glyph, name: item.name, quality: item.quality, value: amount, required: false });
        break;
      }
      case 'rune': {
        const hpBonus = item.name.indexOf('避水') >= 0;
        if (hpBonus) { s.maxHp += amount; s.hp += amount; }
        else s.damageBonus += amount;
        s.bag.push({ glyph: item.glyph, name: item.name, quality: item.quality, value: amount, required: false });
        break;
      }
      case 'relic':
        if (!s.objectives.includes(item.name)) {
          s.objectives.push(item.name);
          s.bag.push({ glyph: item.glyph, name: item.name, quality: item.quality, value: 0, required: true });
        } else {
          s.coin += 40;
          s.bag.push({ glyph: '钱', name: '功德', quality: 'common', value: 40, required: false });
        }
        break;
      case 'material':
        s.bag.push({ glyph: item.glyph, name: item.name, quality: item.quality, value: 1, required: false });
        break;
    }
    s.gains.push(rec);
    return rec;
  }

  /** 撤离结算：把本局带出物转成局外养成 */
  static commit(result: BattleResult): void {
    const p = this.profile;
    p.coin += Math.floor(result.coin);
    (result.gains ?? []).forEach(g => {
      if (g.kind === 'coin' || g.kind === 'elixir' || g.kind === 'charm') return;
      const item = this.itemByName(g.name);
      if (!item) return;
      addStack(p.bag, item.id, 1);
      if (!this.itemUnlocked(item)) return;      // 未到解锁条件的先入袋，等达标再披挂
      if (item.kind === 'treasure' && item.slot && !p.equipment[item.slot]) {
        p.equipment[item.slot] = item.name;
      }
      if (item.kind === 'rune') {
        const free = (['rune1', 'rune2', 'rune3'] as EquipSlot[]).find(k => !p.equipment[k]);
        if (free) p.equipment[free] = item.name;
      }
    });
    if (result.ok && !p.sealed.includes(result.id)) p.sealed.push(result.id);
    this.save();
  }

  /** 披挂 / 镶符：从乾坤袋里选一件装到指定槽位 */
  static equip(slot: EquipSlot, itemName: string): boolean {
    const item = this.itemByName(itemName);
    if (!item) return false;
    if (!this.itemUnlocked(item)) return false;
    const isRuneSlot = slot === 'rune1' || slot === 'rune2' || slot === 'rune3';
    if (isRuneSlot && item.kind !== 'rune') return false;
    if (!isRuneSlot && (item.kind !== 'treasure' || item.slot !== slot)) return false;
    if (!this.profile.bag.some(b => b.id === item.id)) return false;
    this.profile.equipment[slot] = itemName;
    this.save();
    return true;
  }

  static unequip(slot: EquipSlot): void {
    this.profile.equipment[slot] = null;
    this.save();
  }

  static slotLabel(slot: EquipSlot): string { return SlotNames[slot]; }

  /** 局外加成汇总（大厅展示用；局内起手加成可在此接） */
  static totals(): { damage: number; maxHp: number } {
    const l = this.loadout();
    return { damage: l.damage, maxHp: l.maxHp };
  }

  /* ------------------------------------------------------------------ */
  /* 披挂：星级 / 解锁 / 强化 / 战力                                      */
  /* ------------------------------------------------------------------ */

  /** 道行：1 + 已盖印数。法器页的「道行 N 解锁」按这个算 */
  static playerLevel(): number {
    return 1 + this.profile.sealed.length;
  }

  /** 解锁条件是否已满足（缺省 unlock 视为无门槛） */
  static itemUnlocked(item: ItemDef): boolean {
    const u = item.unlock;
    if (!u || u.kind === 'none' || !u.at) return true;
    if (u.kind === 'level') return this.playerLevel() >= u.at;
    if (u.kind === 'stage') return this.profile.sealed.includes(u.at);
    return true;
  }

  /** 锁定时的说明；已解锁返回空串 */
  static unlockText(item: ItemDef): string {
    if (this.itemUnlocked(item)) return '';
    const u = item.unlock;
    if (!u || !u.at) return '';
    if (u.kind === 'level') return `道行 ${u.at} 解锁`;
    if (u.kind === 'stage') return `通关第 ${u.at} 难解锁`;
    return '未解锁';
  }

  /** 星级上限（沿用 maxLevel / perLevel 两个字段，语义改叫星） */
  static maxStar(item: ItemDef): number {
    return Math.max(1, Number(item.maxLevel ?? 5));
  }

  /** 当前星级（1 星起） */
  static starOf(item: ItemDef): number {
    return Math.min(this.maxStar(item), this.levelOf(item.id));
  }

  /** 每升一星加多少（展示用） */
  static starStep(item: ItemDef): number {
    return Number(item.perLevel ?? 0);
  }

  /** 某件披挂当前的强化等级（1 起） */
  static levelOf(itemId: string): number {
    return Math.max(1, Math.min(9, this.profile.equipLevels[itemId] ?? 1));
  }

  /** 计入强化等级后的实际数值 */
  static powerOf(item: ItemDef): number {
    const lv = this.levelOf(item.id);
    const per = Number(item.perLevel ?? 0);
    return Math.round((Number(item.amount) || 0) + per * (lv - 1));
  }

  /** 升一星的开销：功德 + 玉简；星越高越贵 */
  static upgradeCost(item: ItemDef): { coin: number; jade: number } {
    const star = this.starOf(item);
    return { coin: 60 * star * Math.max(1, item.tier ?? 1), jade: Math.ceil(star / 2) };
  }

  static canUpgrade(item: ItemDef): boolean {
    if (!this.itemUnlocked(item)) return false;
    if (this.starOf(item) >= this.maxStar(item)) return false;
    const cost = this.upgradeCost(item);
    const jade = this.profile.bag.find(b => b.id === 'jade');
    return this.profile.coin >= cost.coin && (jade?.count ?? 0) >= cost.jade;
  }

  /** 升星：扣功德与玉简，星级 +1 */
  static upgrade(item: ItemDef): boolean {
    if (!this.canUpgrade(item)) return false;
    const cost = this.upgradeCost(item);
    this.profile.coin -= cost.coin;
    const jade = this.profile.bag.find(b => b.id === 'jade');
    if (jade) {
      jade.count -= cost.jade;
      if (jade.count <= 0) this.profile.bag = this.profile.bag.filter(b => b.id !== 'jade');
    }
    this.profile.equipLevels[item.id] = this.starOf(item) + 1;
    this.save();
    return true;
  }

  /** 四主槽 + 三符位已装之物 */
  static equipped(): Array<{ slot: EquipSlot; item: ItemDef }> {
    const out: Array<{ slot: EquipSlot; item: ItemDef }> = [];
    (Object.keys(this.profile.equipment) as EquipSlot[]).forEach(slot => {
      const name = this.profile.equipment[slot];
      if (!name) return;
      const item = this.itemByName(name);
      if (item) out.push({ slot, item });
    });
    return out;
  }

  /** 局内起手载荷：把披挂 / 符箓的加成算成战斗要用的四个数。
   *  暴击只放大伤害，不进状态机，避免战斗逻辑多一条分支。
   */
  static loadout(): {
    damage: number; maxHp: number; crit: number; search: number;
    byStat: Record<StatKey, number>;
  } {
    const byStat: Record<StatKey, number> = { damage: 0, hp: 0, crit: 0, search: 0 };
    this.equipped().forEach(({ slot, item }) => {
      const key: StatKey = item.stat
        ?? (slot === 'robe' ? 'hp' : 'damage');
      byStat[key] += this.powerOf(item);
    });
    return {
      damage: Math.round(byStat.damage * (1 + byStat.crit / 100)),
      maxHp: byStat.hp,
      crit: byStat.crit,
      search: byStat.search,
      byStat
    };
  }

  /** 星级的文字条：实心 ★ 到当前星级 */
  static starText(item: ItemDef): string {
    const star = this.starOf(item);
    const max = this.maxStar(item);
    return '★'.repeat(star) + '☆'.repeat(Math.max(0, max - star));
  }

  /** 一件披挂的说明（面板里显示「伤害 +15 · ★2」这种） */
  static powerText(item: ItemDef): string {
    const key: StatKey = item.stat ?? (item.slot === 'robe' ? 'hp' : 'damage');
    const units = key === 'crit' || key === 'search' ? '%' : '';
    const label = key === 'hp' ? '气血' : key === 'damage' ? '伤害' : key === 'crit' ? '暴击伤害' : '搜索提速';
    const step = this.starStep(item);
    return `${label} +${this.powerOf(item)}${units}` + (this.starOf(item) < this.maxStar(item) ? `（每星 +${step}${units}）` : '');
  }

  static markStoryRead(id: number): void {
    if (!this.profile.storyRead.includes(id)) {
      this.profile.storyRead.push(id);
      this.save();
    }
  }
}
