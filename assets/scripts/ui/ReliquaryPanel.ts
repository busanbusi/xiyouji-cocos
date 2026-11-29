import { Node, UITransform } from 'cc';
import { Hex, StyleSet, Type } from '../core/ThemeTokens';
import { box, circle, text, tap, button, clearChildren, wrapCn } from './UIKit';
import { Progression } from '../core/Progression';
import { LootTableStore } from '../core/LootTable';
import { EventBus } from '../core/EventBus';
import {
  EquipSlot, ItemDef, MAIN_SLOTS, SlotNames, StatKey, StatNames
} from '../core/GameData';
import { itemTile, picRect } from './ItemIcon';
import { charPreview } from './CharPreview';

type Tab = 'equip' | 'rune' | 'mat';
const W = 700;
const H = 1240;

/** 每页格子：4 列 × 3 行 */
const COLS = 4;
const PER_PAGE = 8;

/**
 * 藏经阁 · 披挂
 * ---------------------------------------------------------------------------
 * 上半：法身（战力）+ 四个披挂位（锡杖 / 袈裟 / 法器 / 饰物）+ 属性总览。
 * 下半：分页格子 —— 披挂（可装法宝）/ 符箓 / 材料与信物。
 *
 * 交互沿用原型的「点一下装、再点一下卸」；选中槽位后底部出现强化条，
 * 消耗 功德 + 玉简 提升该件等级，等级直接进下一局的起手数值。
 */
export class ReliquaryPanel {
  private panel: Node;
  private content: Node;
  private tab: Tab = 'equip';
  private page = 0;
  private selSlot: EquipSlot | null = null;
  private tip = '';

  constructor(private root: Node) {
    this.panel = box(root, 'Popup', W, H, 0, 0, StyleSet.panel);
    this.panel.setSiblingIndex(820);

    // 顶部卷轴横幅：素材直接接进来，没有图时横幅位置留空也不影响按钮
    picRect(this.panel, 'Banner', 'art/ui/banner', 600, 120, 0, H / 2 - 70);
    text(this.panel, 'Title', '藏 经 阁', Type.title + 6, Hex.text, 0, H / 2 - 46, 520, 44);
    text(this.panel, 'Sub', '披挂 · 符箓 · 材料　｜　局外养成，跨难保留',
      Type.caption, '#756649', 0, H / 2 - 80, 520, 26);

    const close = box(this.panel, 'Close', 46, 46, W / 2 - 34, H / 2 - 34, StyleSet.buttonPrimary);
    text(close, 'X', '×', 22, Hex.light, 0, 0, 46, 46);
    tap(close, () => EventBus.emit('ui:close'));

    this.content = new Node('Body');
    this.content.setParent(this.panel);
    this.content.addComponent(UITransform).setContentSize(W - 40, H - 210);
    this.content.setPosition(0, -26, 0);

    this.render();
  }

  get node(): Node { return this.panel; }

  /* ------------------------------------------------------------------ */

  private render(): void {
    const c = this.content;
    clearChildren(c);
    this.renderHero(c);
    this.renderStats(c);
    this.renderTabs(c);
    this.renderGrid(c);
    this.renderFoot(c);
  }

  /** 法身立绘 + 四个披挂位 */
  private renderHero(c: Node): void {
    // 法身：正式立绘（锡杖 / 袈裟在身上），法器与饰物做成悬浮件
    const sel = this.selSlot;
    charPreview(c, {
      robe: this.equippedOn('robe'),
      staff: this.equippedOn('staff'),
      vessel: this.equippedOn('vessel'),
      ring: this.equippedOn('ring')
    }, -160, 132, 0.94, sel);

    const l = Progression.loadout();
    text(c, 'PwLabel', '战 力', Type.caption, '#6B5C3E', -160, 112, 160, 22);
    text(c, 'Power', String(this.power()), 30, Hex.text, -160, 84, 160, 40);
    text(c, 'Boost', `暴击伤害 +${l.crit}%`, 11, '#93331F', -160, 60, 180, 22);

    // 2×2 四槽：整块右侧对齐格子网的外沿，左侧给立绘留出空隙
    const tile = 118, gap = 12;
    MAIN_SLOTS.forEach((slot, i) => {
      const x = 82 + (i % 2) * (tile + 14);
      const y = 340 - Math.floor(i / 2) * (tile + 36);
      const item = this.equippedOn(slot);
      const on = this.selSlot === slot;

      const cell = box(c, 'Slot' + slot, tile + 14, tile + 34, x, y,
        on ? { fill: '#1D2E35', border: Hex.gold, lineWidth: 2, radius: 8 }
           : { fill: '#152229', border: '#33474F', lineWidth: 1, radius: 8 });

      if (item) {
        itemTile(cell, 'Tile', item, tile, 0, 10, { owned: true, level: Progression.levelOf(item.id) });
      } else {
        text(cell, 'Empty', '空', 28, '#9CA69F', 0, 10, tile, 60);
      }
      text(cell, 'Name', `【${SlotNames[slot]}】`, 11, '#6B5C3E', 0, -(tile + 34) / 2 + 18, tile + 8, 20);
      tap(cell, () => {
        this.selSlot = this.selSlot === slot ? null : slot;
        this.render();
      });
    });
  }

  /** 四项属性 + 分段进度条素材当分隔 */
  private renderStats(c: Node): void {
    const l = Progression.loadout();
    const rows: Array<[StatKey, number]> = [
      ['damage', l.byStat.damage],
      ['hp', l.maxHp],
      ['crit', l.crit],
      ['search', l.search]
    ];
    const x0 = -250;
    rows.forEach(([k, v], i) => {
      const x = x0 + (i % 2) * 250;
      const y = 30 - Math.floor(i / 2) * 36;
      text(c, 'S' + k, StatNames[k], 12, '#6B5C3E', x - 90, y, 90, 22);
      text(c, 'V' + k, `+${v}${k === 'crit' || k === 'search' ? '%' : ''}`,
        14, v > 0 ? '#93331F' : '#9CA69F', x + 10, y, 110, 24);
    });
    picRect(c, 'Bar', 'art/ui/bar', 520, 24, 0, -18);
  }

  private renderTabs(c: Node): void {
    const tabs: Array<[Tab, string]> = [['equip', '披 挂'], ['rune', '符 箓'], ['mat', '材 料']];
    tabs.forEach(([k, label], i) => {
      const on = this.tab === k;
      const b = box(c, 'Tab' + k, 168, 48, -198 + i * 198, -74,
        on ? StyleSet.buttonPrimary : StyleSet.buttonGhost);
      text(b, 'L', label, 15, on ? Hex.light : Hex.paper2, 0, 0, 160, 48);
      tap(b, () => { this.tab = k; this.page = 0; this.selSlot = null; this.render(); });
    });
  }

  private listOf(): ItemDef[] {
    const cat = LootTableStore.catalog;
    if (this.tab === 'equip') return cat.filter(d => d.kind === 'treasure');
    if (this.tab === 'rune') return cat.filter(d => d.kind === 'rune');
    return cat.filter(d => d.kind === 'material' || d.kind === 'relic' || d.kind === 'elixir');
  }

  private renderGrid(c: Node): void {
    const list = this.listOf();
    const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
    this.page = Math.max(0, Math.min(pages - 1, this.page));
    const slice = list.slice(this.page * PER_PAGE, this.page * PER_PAGE + PER_PAGE);

    if (!slice.length) {
      text(c, 'Empty', '此处暂无物件', 14, '#9CA69F', 0, -260, 400, 30);
      return;
    }

    const tile = 128, gapX = 14, gapY = 34;
    const x0 = -(COLS - 1) * (tile + gapX) / 2;
    slice.forEach((d, i) => {
      const x = x0 + (i % COLS) * (tile + gapX);
      const y = -172 - Math.floor(i / COLS) * (tile + gapY);
      const unlocked = Progression.itemUnlocked(d);
      const owned = (Progression.data.bag.some(b => b.id === d.id) || this.isEquipped(d)) && unlocked;
      const cell = itemTile(c, 'It' + i, d, tile, x, y, {
        owned,
        lockText: unlocked ? '' : Progression.unlockText(d),
        onClick: () => this.onPick(d)
      });
      const tag = owned && Progression.maxStar(d) > 1 ? `★${Progression.starOf(d)} · ` : '';
      text(cell, 'Name', `${tag}${d.name}`, 11, owned ? Hex.text : '#8C8A73',
        0, -tile / 2 - 18, tile + 40, 20);
    });

    if (pages > 1) {
      const py = -424;
      button(c, 'Prev', '‹', -300, py, 56, 44, StyleSet.buttonGhost, Hex.paper2, () => {
        this.page--; this.render();
      });
      text(c, 'Page', `${this.page + 1} / ${pages}`, 12, '#6B5C3E', 0, py, 200, 24);
      button(c, 'Next', '›', 300, py, 56, 44, StyleSet.buttonGhost, Hex.paper2, () => {
        this.page++; this.render();
      });
    }
  }

  /** 底部：选中槽位的强化条，或一句提示 */
  private renderFoot(c: Node): void {
    const y = -500;
    if (this.selSlot) {
      const item = this.equippedOn(this.selSlot);
      if (!item) {
        text(c, 'Hint', `${SlotNames[this.selSlot]}位还空着 —— 在下面点一件装上`, 13, '#6B5C3E', 0, y, 560, 30);
        return;
      }
      const star = Progression.starOf(item);
      const max = Progression.maxStar(item);
      const cost = Progression.upgradeCost(item);
      const jade = Progression.data.bag.find(b => b.id === 'jade')?.count ?? 0;

      box(c, 'Panel', 620, 110, 0, y, StyleSet.slot);
      text(c, 'T', `${item.name}　★${star}/${max}`, 16, Hex.text, -140, y + 44, 320, 26);
      text(c, 'P', Progression.powerText(item), 12, Hex.cinnabarInk, 170, y + 44, 260, 24);
      const full = star >= max;
      text(c, 'C', full ? '已至顶星' : `升星需 功德 ${cost.coin} · 玉简 ${cost.jade}（现有 ${Progression.data.coin} / ${jade}）`,
        11, full ? '#8C8A73' : '#6B5C3E', -80, y + 14, 420, 20);

      button(this.content, 'Up', full ? '已 满' : '升 星', 214, y - 28, 150, 44,
        full ? StyleSet.buttonGhost : StyleSet.buttonPrimary,
        full ? Hex.paper3 : Hex.light,
        () => {
          if (full) return;
          if (Progression.upgrade(item)) {
            this.tip = `${item.name} 升至 ★${Progression.starOf(item)}`;
            EventBus.emit('ui:toast', this.tip);
          } else {
            EventBus.emit('ui:toast', '功德或玉简不足');
          }
          this.render();
        });
      button(this.content, 'Off', '卸 下', 48, y - 28, 140, 44,
        StyleSet.buttonSecondary, Hex.text, () => {
          Progression.unequip(this.selSlot!);
          this.selSlot = null;
          this.render();
        });
      return;
    }

    const hint = this.tip
      || '点上方槽位可升星 / 卸下；点下方格子可装上或替换';
    text(c, 'Hint', wrapCn(hint, 30), 12, '#6B5C3E', 0, y, 600, 40);
  }

  /* ------------------------------------------------------------------ */

  private equippedOn(slot: EquipSlot): ItemDef | undefined {
    const name = Progression.data.equipment[slot];
    return name ? Progression.itemByName(name) : undefined;
  }

  private isEquipped(d: ItemDef): boolean {
    return (Object.keys(Progression.data.equipment) as EquipSlot[])
      .some(k => Progression.data.equipment[k] === d.name);
  }

  /** 点格子：按当前 tab 装到对应槽位；重复点同一件则卸下 */
  private onPick(d: ItemDef): void {
    if (!Progression.itemUnlocked(d)) {
      EventBus.emit('ui:toast', `「${d.name}」${Progression.unlockText(d)}`);
      return;
    }
    const owned = Progression.data.bag.some(b => b.id === d.id);
    if (!owned) {
      EventBus.emit('ui:toast', `尚未得「${d.name}」· 入局搜刮后可带出`);
      return;
    }
    const slot: EquipSlot | undefined = d.slot
      ?? (d.kind === 'rune' ? this.freeRuneSlot() : undefined);
    if (!slot) {
      EventBus.emit('ui:toast', `${d.name} 不是可装配之物`);
      return;
    }
    if (Progression.data.equipment[slot] === d.name) {
      Progression.unequip(slot);
      EventBus.emit('ui:toast', `${SlotNames[slot]}：已卸下`);
    } else if (Progression.equip(slot, d.name)) {
      EventBus.emit('ui:toast', `${SlotNames[slot]}：装上「${d.name}」`);
      this.selSlot = slot;
    } else {
      EventBus.emit('ui:toast', '装配失败');
      return;
    }
    this.render();
  }

  private freeRuneSlot(): EquipSlot {
    const slots: EquipSlot[] = ['rune1', 'rune2', 'rune3'];
    return slots.find(s => !Progression.data.equipment[s]) ?? 'rune1';
  }

  /** 战力：伤害 + 气血/4 + 暴击加权，纯展示用 */
  private power(): number {
    const l = Progression.loadout();
    return Math.round(l.damage * 8 + l.maxHp + l.crit * 4);
  }
}
