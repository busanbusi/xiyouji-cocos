import { JsonAsset, resources } from 'cc';
import {
  DropEntry, ItemDef, LootTableDoc, SpotRule,
  FALLBACK_CATALOG, FALLBACK_RULE, SAVE_KEYS
} from './GameData';
import { SaveStore } from './SaveStore';

export const LOOT_TABLE_PATH = 'config/lootTable';

function cloneRule(r: SpotRule): SpotRule {
  return {
    unlockCount: Math.max(1, Math.min(9, Math.round(r.unlockCount))),
    respawnSeconds: Math.max(0, Math.min(9, Number(r.respawnSeconds) || 0)),
    drops: (r.drops ?? []).map(d => ({ ...d })),
    ...(r.guaranteed ? { guaranteed: r.guaranteed.map(d => ({ ...d })) } : {})
  };
}

/** 确定性 LCG：同一 seed 永远掷出同一件道具，便于服务端校验与复现 */
function seededRandom(seed: number): number {
  let x = (seed | 0) || 1;
  x = (Math.imul(x, 1664525) + 1013904223) | 0;
  return (x >>> 0) / 4294967296;
}

/**
 * 掉落表仓库：内置默认（resources/config/lootTable.json）+ 大厅「天工阁」运行时覆盖。
 *
 * 覆盖经 SaveStore 落本地镜像；大厅改完下一局 buildBattleTrial() 就会读到新规则。
 * 注意：这是「策划配置」，正式上线应由服务端下发并做版本校验，不能让玩家本地改。
 * 清空覆盖即「复归天条」。
 */
export class LootTableStore {
  private static doc: LootTableDoc | null = null;
  private static overrides: Record<string, SpotRule> = {};

  static get ready(): boolean { return this.doc !== null; }
  static get meta(): Record<string, unknown> { return this.doc?.meta ?? {}; }
  static get catalog(): ItemDef[] {
    return this.doc?.catalog?.length ? this.doc.catalog : FALLBACK_CATALOG;
  }
  static get slots(): LootTableDoc['slots'] {
    return this.doc?.slots ?? [
      { id: 'staff', name: '锡杖', glyph: '杖', note: '主兵器' },
      { id: 'robe', name: '袈裟', glyph: '裟', note: '护体' },
      { id: 'vessel', name: '法器', glyph: '器', note: '神通' },
      { id: 'rune1', name: '天符', glyph: '天', note: '符位' },
      { id: 'rune2', name: '地符', glyph: '地', note: '符位' },
      { id: 'rune3', name: '人符', glyph: '人', note: '符位' }
    ];
  }
  static get overrideKeys(): string[] { return Object.keys(this.overrides); }

  static load(): Promise<LootTableDoc> {
    this.restore();
    return new Promise((resolve, reject) => {
      resources.load(LOOT_TABLE_PATH, JsonAsset, (err, asset) => {
        if (err || !asset) { reject(err ?? new Error('lootTable 未找到')); return; }
        this.doc = asset.json as LootTableDoc;
        resolve(this.doc);
      });
    });
  }

  /** 供不带 resources 的环境（原型 / 单测）直接注入 */
  static inject(doc: LootTableDoc): void { this.doc = doc; }

  /** 规则优先级：大厅覆盖 > 配置文件的按点覆盖 > 配置文件的按类型默认 > 内置兜底 */
  static ruleFor(trialId: number, spotId: string, type: string): SpotRule {
    const fromFile = this.doc;
    const base = fromFile?.defaults?.[type];
    const fileOverride = fromFile?.overrides?.[`${trialId}:${spotId}`];
    const liveOverride = this.overrides[`${trialId}:${spotId}`];
    return cloneRule(liveOverride ?? fileOverride ?? base ?? FALLBACK_RULE);
  }

  static ruleOfKey(key: string, type: string, trialId: number): SpotRule {
    const [tid, spotId] = key.split(':');
    return this.ruleFor(trialId || Number(tid), spotId, type);
  }

  static setOverride(key: string, rule: SpotRule): void {
    this.overrides[key] = cloneRule(rule);
    this.save();
  }

  static patchOverride(key: string, patch: Partial<SpotRule>): SpotRule {
    const cur = this.overrides[key];
    const next = cloneRule({ ...(cur ?? FALLBACK_RULE), ...patch });
    this.overrides[key] = next;
    this.save();
    return next;
  }

  static clearOverrides(): void {
    this.overrides = {};
    this.save();
  }

  private static save(): void {
    SaveStore.save(SAVE_KEYS.lootOverrides, this.overrides);
  }

  private static restore(): void {
    const obj = SaveStore.load<Record<string, SpotRule>>(SAVE_KEYS.lootOverrides, {});
    if (!obj || typeof obj !== 'object') return;
    Object.keys(obj).forEach(k => { this.overrides[k] = cloneRule(obj[k]); });
  }

  /** 前几次必掉（剧情信物一定拿得到），之后按权重掷骰 */
  static roll(rule: SpotRule, trialId: number, spotIndex: number, unlockIndex: number): DropEntry {
    if (rule.guaranteed && unlockIndex < rule.guaranteed.length) {
      return { ...rule.guaranteed[unlockIndex] };
    }
    const list = rule.drops.length ? rule.drops : FALLBACK_RULE.drops;
    const seed = trialId * 7919 + spotIndex * 131 + unlockIndex * 17 + 13;
    const total = list.reduce((s, d) => s + Math.max(1, d.weight ?? 1), 0);
    let r = seededRandom(seed) * total;
    for (const d of list) {
      r -= Math.max(1, d.weight ?? 1);
      if (r <= 0) return { ...d };
    }
    return { ...list[list.length - 1] };
  }

  /** 掉落条目 → 具体道具定义；itemId 按 name 匹配，找不到就按 kind 兜底 */
  static itemOf(entry: DropEntry): ItemDef {
    const cat = this.catalog;
    const byName = entry.itemId ? cat.find(i => i.name === entry.itemId || i.id === entry.itemId) : undefined;
    if (byName) return byName;
    // 剧情信物的名字是逐关配置的（如「佛前灯芯」），不在通用目录里，按名字现场合成一条
    if (entry.kind === 'relic' && entry.itemId) {
      return {
        id: 'relic', kind: 'relic', glyph: entry.itemId.slice(0, 1),
        name: entry.itemId, quality: 'treasure', desc: '剧情必需物', amount: 1
      };
    }
    const byKind = cat.find(i => i.kind === entry.kind);
    return byKind ?? FALLBACK_CATALOG[0];
  }
}
