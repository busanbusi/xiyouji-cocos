import { Node, UITransform, Sprite, SpriteFrame, resources, UIOpacity } from 'cc';
import { Hex, StyleSet } from '../core/ThemeTokens';
import { box, text, tap } from './UIKit';
import { ItemDef, ItemDef as Def } from '../core/GameData';
import { Progression } from '../core/Progression';

/**
 * 道具图标：正式美术已接入 resources/art/items/<id>.png，
 * 没有图的物件自动退回「字形 + 纸底」，两条路径共用同一套格子尺寸。
 *
 * 资源加载是异步的：先摆格子，图到了再把 SpriteFrame 塞进去，避免面板等图。
 */

/** 品质 → 底框贴图（灰 / 青 / 红 / 金 四款） */
export const FRAME_OF: Record<Def['quality'], string> = {
  common: 'art/ui/frame-gray',
  spirit: 'art/ui/frame-green',
  treasure: 'art/ui/frame-red',
  buddhist: 'art/ui/frame-gold'
};

const QUALITY_INK: Record<Def['quality'], string> = {
  common: '#7C8B92',
  spirit: '#3F7A5E',
  treasure: '#A8452F',
  buddhist: '#B8862B'
};

/** 异步换上一张 spriteFrame；节点销毁后回调直接丢弃 */
function applySprite(n: Node, path: string, size: number, opacity = 255): void {
  const sp = n.getComponent(Sprite) ?? n.addComponent(Sprite);
  sp.sizeMode = Sprite.SizeMode.CUSTOM;
  sp.type = Sprite.Type.SIMPLE;
  n.getComponent(UITransform)?.setContentSize(size, size);
  const op = n.getComponent(UIOpacity) ?? n.addComponent(UIOpacity);
  op.opacity = 0;                       // 图到之前先不透，避免闪字形
  resources.load(`${path}/spriteFrame`, SpriteFrame, (err, sf) => {
    if (!n.isValid) return;
    if (err || !sf) { op.opacity = opacity; return; }
    sp.spriteFrame = sf;
    op.opacity = opacity;
  });
}

/** 纯图片节点（道具图标 / 边框 / 横幅共用） */
export function pic(parent: Node, name: string, path: string, size: number, x: number, y: number): Node {
  const n = new Node(name);
  n.setParent(parent);
  n.addComponent(UITransform).setContentSize(size, size);
  n.setPosition(x, y, 0);
  applySprite(n, path, size);
  return n;
}

/** 宽高分开的图片节点（横幅 / 进度条这种非正方形素材） */
export function picRect(
  parent: Node, name: string, path: string,
  w: number, h: number, x: number, y: number
): Node {
  const n = new Node(name);
  n.setParent(parent);
  n.addComponent(UITransform).setContentSize(w, h);
  n.setPosition(x, y, 0);
  const sp = n.addComponent(Sprite);
  sp.sizeMode = Sprite.SizeMode.CUSTOM;
  sp.type = Sprite.Type.SIMPLE;
  const op = n.addComponent(UIOpacity);
  op.opacity = 0;
  resources.load(`${path}/spriteFrame`, SpriteFrame, (err, sf) => {
    if (!n.isValid) return;
    if (!err && sf) sp.spriteFrame = sf;
    op.opacity = 255;
  });
  return n;
}

/**
 * 一张道具卡：纸底 + 图标 + 稀有度边框 + 右上角星级。
 * 未拥有时压暗并显示锁；lockText 给了就显示解锁条件（如「道行 3 解锁」）。
 */
export function itemTile(
  parent: Node, name: string, item: ItemDef | undefined,
  size: number, x: number, y: number,
  opt: { owned?: boolean; level?: number; lockText?: string; onClick?: () => void } = {}
): Node {
  const owned = opt.owned !== false;
  const q: Def['quality'] = item?.quality ?? 'common';

  const cell = box(parent, name, size, size, x, y, {
    ...StyleSet.slot,
    fill: owned ? '#141F24' : '#101A1E',
    border: QUALITY_INK[q],
    lineWidth: 1
  });

  if (item?.icon) {
    pic(cell, 'Icon', item.icon, size - 14, 0, owned ? 2 : 0);
  } else {
    text(cell, 'Glyph', item?.glyph ?? '?', Math.round(size * 0.34),
      owned ? Hex.paper : Hex.muted, 0, 0, size - 10, size - 10);
  }

  // 稀有度边框：图没到位时由 slot 的描边色兜底，不会出现空格子
  pic(cell, 'Frame', FRAME_OF[q], size + 6, 0, 0);

  if (item && owned && Progression.maxStar(item) > 1) {
    text(cell, 'Star', Progression.starText(item), 9, '#E8C96A',
      0, size / 2 - 18, size - 8, 14);
  }

  if (!owned) {
    const dim = box(cell, 'Dim', size - 4, size - 4, 0, 0, { fill: '#0B1418', border: '#0B1418', lineWidth: 0, radius: 4 });
    dim.getComponent(UITransform)!.setContentSize(size - 4, size - 4);
    if (opt.lockText) {
      text(dim, 'Lock', opt.lockText, 11, '#C0805F', 0, -size * 0.30, size - 6, 18);
      text(dim, 'Q', item?.glyph ?? '?', Math.round(size * 0.3), '#3E525B', 0, 4, size - 10, size - 10);
    } else {
      text(dim, 'Q', '?', Math.round(size * 0.3), '#3E525B', 0, 0, size - 10, size - 10);
      const lk = text(dim, 'Lock', '未 得', 12, '#7A8F98', 0, -size * 0.28, size - 10, 20);
      lk.node.setPosition(0, -size * 0.28, 0);
    }
  }

  if (opt.onClick) tap(cell, opt.onClick);
  return cell;
}

/** 某件披挂的等级（局外存档里的强化等级，未持有按 1 级算） */
export function levelOfItem(item: ItemDef): number {
  return Progression.levelOf(item.id);
}
