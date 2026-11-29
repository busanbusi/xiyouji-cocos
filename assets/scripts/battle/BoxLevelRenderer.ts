import { Color, Graphics, Mask, Node, UITransform } from 'cc';
import { hexColor } from '../core/ThemeTokens';
import type { PaintCmd } from '../level/LevelBoxPainter';
import type { Pt } from '../level/LevelBoxLayout';

/**
 * 箱体关卡 · Cocos 原生绘制
 * ---------------------------------------------------------------------------
 * 几何全部来自 LevelBoxPainter（纯逻辑，与搭建平台 v6.8 同源），
 * 这里只做一件事：把多边形/线段指令灌进 Graphics。
 *
 * 「洞口裁剪组」用 Mask.GRAPHICS_STENCIL 实现：楼板挡住梯子下半截，
 * 只有洞口那一块窗口里能看见梯子 —— 这样梯子才像「从洞里钻出来」，
 * 而不是贴在建筑外墙上。
 */
export class BoxLevelRenderer {
  /**
   * 建一整张关卡的绘制节点（每个裁剪组一个子节点）。
   * 调用两次即可做出「角色夹在墙中间」的层次：
   *   build(world, split.back) → 楼板 / 后墙 / 门 / 梯子（在角色之下）
   *   build(world, split.front, …, 'LevelBoxFront') → 近侧墙面（在角色之上）
   */
  static build(parent: Node, cmds: PaintCmd[], worldW: number, worldH: number, name = 'LevelBox'): Node {
    const root = new Node(name);
    root.setParent(parent);
    const ut = root.addComponent(UITransform);
    ut.setContentSize(worldW, worldH);
    ut.setAnchorPoint(0.5, 0.5);
    root.setPosition(0, 0, 0);

    // 平铺指令（板 / 墙 / 门 / 屋顶 …）都进这一张 Graphics
    const flat: PaintCmd[] = [];
    const groups: Array<{ clip: Pt[]; cmds: PaintCmd[] }> = [];
    for (const c of cmds) {
      if (c.k === 'group') groups.push({ clip: c.clip, cmds: c.cmds });
      else flat.push(c);
    }

    const g = root.addComponent(Graphics);
    BoxLevelRenderer.paint(g, flat);

    // 裁剪组：各自一个 Mask 节点，保证绘制顺序与指令顺序一致
    for (let i = 0; i < groups.length; i++) {
      const grp = groups[i];
      const n = new Node('HoleClip' + i);
      n.setParent(root);
      n.addComponent(UITransform).setContentSize(worldW, worldH);
      n.setPosition(0, 0, 0);

      const mg = n.addComponent(Graphics);
      mg.fillColor = Color.WHITE;
      const p = grp.clip;
      mg.moveTo(p[0].x, p[0].y);
      for (let k = 1; k < p.length; k++) mg.lineTo(p[k].x, p[k].y);
      mg.close();
      mg.fill();

      const mask = n.addComponent(Mask);
      mask.type = Mask.Type.GRAPHICS_STENCIL;

      const cn = new Node('ClipContent');
      cn.setParent(n);
      cn.addComponent(UITransform).setContentSize(worldW, worldH);
      BoxLevelRenderer.paint(cn.addComponent(Graphics), grp.cmds);
    }
    return root;
  }

  /** 把指令灌进一张 Graphics */
  static paint(g: Graphics, cmds: PaintCmd[]): void {
    for (const c of cmds) {
      if (c.k === 'poly') {
        if (c.pts.length < 3) continue;
        g.lineWidth = c.w ?? 1;
        if (c.fill) g.fillColor = hexColor(c.fill);
        if (c.stroke) g.strokeColor = hexColor(c.stroke);
        g.moveTo(c.pts[0].x, c.pts[0].y);
        for (let i = 1; i < c.pts.length; i++) g.lineTo(c.pts[i].x, c.pts[i].y);
        g.close();
        if (c.fill) g.fill();
        if (c.stroke) g.stroke();
      } else if (c.k === 'line') {
        g.lineWidth = c.w;
        const col = hexColor(c.stroke);
        if (c.alpha != null && c.alpha < 1) col.a = Math.round(c.alpha * 255);
        g.strokeColor = col;
        g.moveTo(c.a.x, c.a.y);
        g.lineTo(c.b.x, c.b.y);
        g.stroke();
      }
    }
  }
}
