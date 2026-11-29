import { Node, UITransform, Graphics, Color } from 'cc';
import { hexColor } from '../core/ThemeTokens';
import { EquipSlot, ItemDef } from '../core/GameData';
import { pic, picRect } from './ItemIcon';

/**
 * 披挂面板里的「法身」：正式立绘 + 悬浮披挂件。
 *
 * 立绘用的是大厅同款唐僧全身像（resources/art/char/hero.png，真透明通道），
 * 身上本来就披着九环锡杖与锦襕袈裟，所以锡杖 / 袈裟两件不再另画 ——
 * 只把「法器」「饰物」这类不落在身上的件做成悬浮物，按装备实时换图。
 *
 * 局部坐标：脚底在 y=0，头顶约 y=HERO.h；由调用方 setPosition + setScale 摆放。
 */

export interface CharLoadout {
  robe?: ItemDef;
  staff?: ItemDef;
  vessel?: ItemDef;
  ring?: ItemDef;
}

/** 立绘显示尺寸（源图 695×1394，长宽比 0.4986） */
const HERO = { w: 150, h: 301, path: 'art/char/hero' };
/** 背光贴图边长 */
const GLOW = 340;
/** 悬浮件：统一放在立绘左侧空白处，上下各一件 */
const FLOAT = { x: -66, vesselY: 0.70, ringY: 0.42, size: 64 };

function g_(parent: Node, name: string, draw: (g: Graphics) => void): Node {
  const n = new Node(name);
  n.setParent(parent);
  n.addComponent(UITransform).setContentSize(HERO.w * 2, HERO.h * 2);
  const g = n.addComponent(Graphics);
  draw(g);
  return n;
}

/** 带透明度的颜色（hexColor 固定 alpha=255，光晕要单独压一层） */
function a_(hex: string, a: number): Color {
  const c = hexColor(hex);
  c.a = a;
  return c;
}

/** 选中框：淡金底 + 圆角描边，框住身上对应的那一件 */
function frameBox(g: Graphics, cx: number, cy: number, w: number, h: number): void {
  const x = cx - w / 2, y = cy - h / 2, r = 10;
  g.fillColor = a_('#C9A227', 26);
  g.roundRect(x, y, w, h, r);
  g.fill();
  g.strokeColor = a_('#8A6A18', 215);
  g.lineWidth = 2.2;
  g.roundRect(x, y, w, h, r);
  g.stroke();
}

/** 悬浮件：柔光垫底 + 细环 + 轨道珠 + 图标 */
function floater(parent: Node, name: string, icon: string, x: number, y: number, size: number): Node {
  const n = new Node(name);
  n.setParent(parent);
  n.addComponent(UITransform).setContentSize(size * 2, size * 2);
  n.setPosition(x, y, 0);

  const g = n.addComponent(Graphics);
  const r = size * 0.56;
  // 三层低透明度同心圆叠出柔和光晕
  const glow: Array<[number, number]> = [[r * 1.18, 16], [r * 1.06, 14], [r, 12]];
  for (const [rr, alpha] of glow) {
    g.fillColor = a_('#C9A227', alpha);
    g.circle(0, 0, rr);
    g.fill();
  }
  // 细环
  g.strokeColor = a_('#C9A227', 140);
  g.lineWidth = 1.5;
  g.circle(0, 0, r);
  g.stroke();
  // 六颗轨道珠
  for (let i = 0; i < 6; i++) {
    const ang = Math.PI / 2 + (i * Math.PI) / 3;
    g.fillColor = a_('#E8C96A', 170);
    g.circle(Math.cos(ang) * r, Math.sin(ang) * r, 2.2);
    g.fill();
  }

  pic(n, 'Icon', icon, size, 0, 0);
  return n;
}

export function charPreview(
  parent: Node, load: CharLoadout, x: number, y: number,
  scale = 1, sel?: EquipSlot | null
): Node {
  const root = new Node('CharPreview');
  root.setParent(parent);
  root.addComponent(UITransform).setContentSize(HERO.w * 2, HERO.h * 2);
  root.setPosition(x, y, 0);
  root.setScale(scale, scale, 1);

  // ── 地台 + 背光 ─────────────────────────────────────────────
  g_(root, 'Stage', g => {
    g.fillColor = a_('#8A6A18', 26);
    g.ellipse(0, -2, HERO.w * 0.52, 13);
    g.fill();
    g.strokeColor = a_('#C9A227', 150);
    g.lineWidth = 1.6;
    g.ellipse(0, -2, HERO.w * 0.52, 13);
    g.stroke();
  });
  // 径向渐变贴图当背光，比叠椭圆柔和（art/ui/glow.png）
  pic(root, 'Glow', 'art/ui/glow', GLOW, 0, HERO.h * 0.44);

  // ── 立绘本体 ────────────────────────────────────────────────
  picRect(root, 'Hero', HERO.path, HERO.w, HERO.h, 0, HERO.h / 2);

  // ── 悬浮披挂件 ──────────────────────────────────────────────
  if (load.vessel) {
    floater(root, 'Vessel', load.vessel.icon ?? '', FLOAT.x, HERO.h * FLOAT.vesselY, FLOAT.size);
  }
  if (load.ring) {
    floater(root, 'Ring', load.ring.icon ?? '', FLOAT.x, HERO.h * FLOAT.ringY, FLOAT.size * 0.82);
  }

  // ── 选中高亮：框住身上对应的那一件 ──────────────────────────
  if (sel) {
    const sx = HERO.w / 150, sy = HERO.h / 301;
    const frame: Record<string, [number, number, number, number]> = {
      staff: [52 * sx, 152 * sy, 62, 268],
      robe: [-2 * sx, 136 * sy, 112, 232],
      vessel: [FLOAT.x, HERO.h * FLOAT.vesselY, FLOAT.size + 26, FLOAT.size + 26],
      ring: [FLOAT.x, HERO.h * FLOAT.ringY, FLOAT.size * 0.82 + 24, FLOAT.size * 0.82 + 24]
    };
    const f = frame[sel];
    if (f) g_(root, 'Sel', g => frameBox(g, f[0], f[1], f[2], f[3]));
  }

  return root;
}
