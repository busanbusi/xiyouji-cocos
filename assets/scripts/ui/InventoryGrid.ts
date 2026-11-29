import { Node } from 'cc';
import { box, text } from './UIKit';
import { Hex, StyleSet, slotStyle } from '../core/ThemeTokens';
import { LootItem } from '../core/BattleTypes';
import { LootTableStore } from '../core/LootTable';
import { pic } from './ItemIcon';

/**
 * 背包 / 结算 / 重振旗鼓 共用的格子网格。
 * 品质只换边框色与角标（slotStyle），格子形状恒定 —— 81 个道具复用同一底板。
 * 正式图标已接入：名字能对上 catalog 且有 icon 的，直接画图；没有图的退回字形。
 */
export function renderGrid(
  parent: Node, items: LootItem[],
  cols: number, size: number, cx: number, topY: number, capacity: number
): void {
  const gap = 8;
  for (let i = 0; i < capacity; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = cx + (col - (cols - 1) / 2) * (size + gap);
    const y = topY - row * (size + gap);
    const it = items[i];
    const s = box(parent, 'Slot' + i, size, size, x, y,
      it ? slotStyle(it.quality) : StyleSet.slot);
    if (!it) continue;

    const def = LootTableStore.catalog.find(d => d.name === it.name);
    if (def?.icon) pic(s, 'Icon', def.icon, size - 10, 0, 0);
    else text(s, 'Glyph', it.glyph, Math.floor(size * 0.42), Hex.ink2, 0, size * 0.08, size, size * 0.6);

    text(s, 'Corner', it.required ? '牒' : (it.value > 0 ? String(it.value) : ''),
      11, Hex.cinnabar, -size * 0.28, size * 0.32, size * 0.4, 18);
  }
}
