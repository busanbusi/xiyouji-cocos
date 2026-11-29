import { Node } from 'cc';
import { Hex, StyleSet, Type } from '../core/ThemeTokens';
import { box, text, tap, button, clearChildren } from './UIKit';
import { Progression } from '../core/Progression';
import { LootTableStore } from '../core/LootTable';
import { EventBus } from '../core/EventBus';
import { ItemDef, SlotNames, StatKey, StatNames, StatUnits } from '../core/GameData';
import { pic } from './ItemIcon';

const W = 700;
const H = 1240;

/** 3 列 × 3 行；格子尺寸与间距 */
const COLS = 3;
const CELL_W = 206;
const CELL_H = 214;
const GAP_X = 14;
const GAP_Y = 10;
const GRID_TOP = 250;          // 第一行中心
const DETAIL_Y = -406;

const QUALITY_INK: Record<ItemDef['quality'], string> = {
  common: '#7C8B92',
  spirit: '#3F7A5E',
  treasure: '#A8452F',
  buddhist: '#B8862B'
};

/**
 * 法器 · 法宝图鉴
 * ---------------------------------------------------------------------------
 * 按参考图做的三列格子：每格是「图标 + 星级（或解锁条件）+ 名称」。
 *
 * 三档状态：
 *   已得     → 顶行显示星级 ★★☆☆☆，可升星
 *   未得     → 已过解锁条件，但还没打到过，顶行显示「未得」
 *   未解锁   → 条件未达成，顶行显示「道行 N 解锁 / 通关第 N 难解锁」，图标压暗
 *
 * 星级：1~5 星，每升一星按 perLevel 加一次属性，直接进下一局起手数值。
 * 升星消耗 功德 + 玉简，星越高越贵。
 */
export class ArtifactPanel {
  private panel: Node;
  private selId = '';
  private tab: 'all' | 'vessel' = 'all';

  constructor(private root: Node) {
    this.panel = box(root, 'Popup', W, H, 0, 0, StyleSet.panel);
    this.panel.setSiblingIndex(820);
    this.render();
  }

  get node(): Node { return this.panel; }

  /* ------------------------------------------------------------------ */

  private list(): ItemDef[] {
    const all = LootTableStore.catalog.filter(d => d.kind === 'treasure');
    return this.tab === 'vessel' ? all.filter(d => d.slot === 'vessel') : all;
  }

  private owned(item: ItemDef): boolean {
    return Progression.data.bag.some(b => b.id === item.id)
      || Progression.equipped().some(e => e.item.id === item.id);
  }

  private render(): void {
    clearChildren(this.panel);

    const close = box(this.panel, 'Close', 46, 46, W / 2 - 34, H / 2 - 34, StyleSet.buttonPrimary);
    text(close, 'X', '×', 22, Hex.light, 0, 0, 46, 46);
    tap(close, () => EventBus.emit('ui:close'));

    this.renderHeader();
    this.renderTabs();
    this.renderGrid();
    this.renderDetail();
  }

  /** 顶部：资源条 + 标题 + 总增幅 */
  private renderHeader(): void {
    const p = Progression.data;
    const jade = p.bag.find(b => b.id === 'jade')?.count ?? 0;
    const chips: Array<[string, string]> = [
      ['功德', String(p.coin)],
      ['玉简', String(jade)],
      ['道行', String(Progression.playerLevel())]
    ];
    chips.forEach(([k, v], i) => {
      const x = -216 + i * 216;
      box(this.panel, 'Chip' + k, 196, 44, x, H / 2 - 60, StyleSet.buttonGhost);
      text(this.panel, 'ChipT' + k, k, Type.caption, Hex.paper3, x - 52, H / 2 - 60, 60, 24);
      text(this.panel, 'ChipV' + k, v, 15, Hex.light, x + 24, H / 2 - 60, 110, 24);
    });

    text(this.panel, 'Title', '法 器', 34, Hex.text, 0, H / 2 - 122, 300, 48);
    text(this.panel, 'Sub', '法宝 · 升星加属性　｜　未解锁需道行或通关',
      Type.caption, '#756649', 0, H / 2 - 156, 520, 26);

    // 总增幅：把所有已得且已解锁的法宝加成汇总
    const sum: Record<StatKey, number> = { damage: 0, hp: 0, crit: 0, search: 0 };
    LootTableStore.catalog
      .filter(d => d.kind === 'treasure' && this.owned(d) && Progression.itemUnlocked(d))
      .forEach(d => {
        const key: StatKey = d.stat ?? (d.slot === 'robe' ? 'hp' : 'damage');
        sum[key] += Progression.powerOf(d);
      });
    const parts: string[] = [];
    (['damage', 'hp', 'crit', 'search'] as StatKey[]).forEach(k => {
      if (sum[k] > 0) parts.push(`${StatNames[k]} +${sum[k]}${StatUnits[k]}`);
    });
    text(this.panel, 'Total', parts.length ? `总增幅　${parts.join('　·　')}` : '总增幅　尚未披挂法宝',
      13, '#93331F', 0, H / 2 - 188, 620, 26);
  }

  /** 两个筛选签：全部法宝 / 法器位 */
  private renderTabs(): void {
    const tabs: Array<['all' | 'vessel', string]> = [['all', '全部法宝'], ['vessel', '法器位']];
    tabs.forEach(([k, label], i) => {
      const on = this.tab === k;
      const b = box(this.panel, 'Tab' + k, 168, 40, -92 + i * 184, H / 2 - 228,
        on ? StyleSet.buttonPrimary : StyleSet.buttonGhost);
      text(b, 'L', label, 14, on ? Hex.light : Hex.paper2, 0, 0, 160, 40);
      tap(b, () => { this.tab = k; this.selId = ''; this.render(); });
    });
  }

  private renderGrid(): void {
    const list = this.list();
    const x0 = -((COLS - 1) * (CELL_W + GAP_X)) / 2;

    list.forEach((item, i) => {
      const x = x0 + (i % COLS) * (CELL_W + GAP_X);
      const y = GRID_TOP - Math.floor(i / COLS) * (CELL_H + GAP_Y);
      this.cell(item, x, y);
    });
  }

  /** 一格：图标 + 状态行 + 名称 */
  private cell(item: ItemDef, x: number, y: number): void {
    const on = this.selId === item.id;
    const locked = !Progression.itemUnlocked(item);
    const has = this.owned(item);

    const c = box(this.panel, 'Cell' + item.id, CELL_W, CELL_H, x, y,
      on ? { fill: '#1D2E35', border: Hex.gold, lineWidth: 2, radius: 8 }
         : { fill: '#141F24', border: QUALITY_INK[item.quality], lineWidth: 1, radius: 8 });

    // 图标（无图走字形）
    if (item.icon) {
      pic(c, 'Icon', item.icon, 106, 0, 34);
    } else {
      text(c, 'Glyph', item.glyph, 46, locked ? '#3E525B' : Hex.paper, 0, 30, 190, 100);
    }

    // 锁定：压一层暗罩 + 「锁」章
    if (locked) {
      const dim = box(c, 'Dim', CELL_W - 6, CELL_H - 6, 0, 0,
        { fill: '#0B1418', border: '#0B1418', lineWidth: 0, radius: 6 });
      text(dim, 'LockPlate', '锁', 17, '#7A8F98', 0, 30, 34, 34);
      text(dim, 'LockT', Progression.unlockText(item), 11, '#C0805F', 0, -34, CELL_W - 20, 20);
      text(dim, 'LockName', item.name, 13, '#7A8F98', 0, -70, CELL_W - 20, 22);
      tap(c, () => {
        this.selId = item.id;
        EventBus.emit('ui:toast', `「${item.name}」${Progression.unlockText(item)}`);
        this.render();
      });
      return;
    }

    // 状态行：星级 / 未得
    if (has) {
      text(c, 'Star', Progression.starText(item), 11, Hex.gold, 0, -32, CELL_W - 16, 18);
    } else {
      text(c, 'Star', '未 得', 12, '#8C8A73', 0, -34, CELL_W - 16, 20);
    }
    text(c, 'Name', item.name, 13, has ? Hex.light : Hex.paper3, 0, -72, CELL_W - 16, 22);

    tap(c, () => { this.selId = item.id; this.render(); });
  }

  /** 底部：选中项详情 + 披挂 / 升星 */
  private renderDetail(): void {
    const y = DETAIL_Y;
    const item = this.list().find(d => d.id === this.selId) ?? this.currentEquipped();

    box(this.panel, 'Detail', 640, 180, 0, y,
      { fill: '#F1E6C8', border: Hex.gold, lineWidth: 1, radius: 6 });

    if (!item) {
      text(this.panel, 'Hint', '点上面任一格查看星级与解锁条件', 13, '#6B5C3E', 0, y, 600, 30);
      return;
    }

    const has = this.owned(item);
    const star = has ? Progression.starOf(item) : 0;
    const max = Progression.maxStar(item);
    const locked = !Progression.itemUnlocked(item);
    const slot = item.slot;

    text(this.panel, 'DName', item.name, 18, Hex.text, -232, y + 56, 200, 28);
    text(this.panel, 'DStar',
      has ? `${Progression.starText(item)}　${star}/${max}` : '未 得',
      13, has ? Hex.gold : '#8C8A73', 46, y + 56, 240, 26);
    text(this.panel, 'DSlot', `${SlotNames[slot ?? 'vessel']}位`, Type.caption, '#756649',
      262, y + 56, 90, 24);

    text(this.panel, 'DPower', Progression.powerText(item), 14, '#93331F', -232, y + 20, 420, 24);

    if (locked) {
      text(this.panel, 'DLock', Progression.unlockText(item), 12, '#93331F', -232, y - 16, 420, 22);
    } else if (!has) {
      text(this.panel, 'DMiss', '还没打到过 —— 进关在搜索点里翻', 12, '#6B5C3E', -232, y - 16, 420, 22);
    } else if (star >= max) {
      text(this.panel, 'DTop', '已至顶星', 12, '#8C8A73', -232, y - 16, 420, 22);
    } else {
      const cost = Progression.upgradeCost(item);
      const jade = Progression.data.bag.find(b => b.id === 'jade')?.count ?? 0;
      text(this.panel, 'DCost',
        `升星需 功德 ${cost.coin} · 玉简 ${cost.jade}（现有 ${Progression.data.coin} / ${jade}）`,
        12, '#6B5C3E', -232, y - 16, 440, 22);
    }

    // 升星
    const canUp = has && !locked && star < max;
    button(this.panel, 'Up', star >= max ? '已 满' : '升 星', 196, y - 50, 170, 48,
      canUp ? StyleSet.buttonPrimary : StyleSet.buttonGhost,
      canUp ? Hex.light : Hex.paper3,
      () => {
        if (!canUp) return;
        if (Progression.upgrade(item)) {
          EventBus.emit('ui:toast', `${item.name} 升至 ★${Progression.starOf(item)}`);
        } else {
          EventBus.emit('ui:toast', '功德或玉简不足');
        }
        this.render();
      });

    // 披挂 / 卸下
    const equippedNow = Progression.equipped().some(e => e.item.id === item.id);
    const canWear = !!slot && has && !locked;
    button(this.panel, 'Wear', equippedNow ? '卸 下' : '披 挂', -66, y - 50, 150, 48,
      canWear ? StyleSet.buttonSecondary : StyleSet.buttonGhost,
      canWear ? Hex.text : Hex.paper3,
      () => {
        if (!canWear || !slot) return;
        if (equippedNow) {
          Progression.unequip(slot);
        } else if (!Progression.equip(slot, item.name)) {
          EventBus.emit('ui:toast', `${SlotNames[slot]}位已有它在身`);
          return;
        }
        this.render();
      });

    text(this.panel, 'Foot', '升星后，下一局起手就按新数值结算',
      Type.caption, '#756649', 0, y - 118, 560, 24);
  }

  /** 没选中时，默认指向当前披挂的法宝，否则第一件 */
  private currentEquipped(): ItemDef | undefined {
    const eq = Progression.equipped().find(e => e.item.kind === 'treasure');
    return eq ? eq.item : this.list()[0];
  }
}
