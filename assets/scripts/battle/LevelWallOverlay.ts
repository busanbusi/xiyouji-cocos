import { Color, Graphics, Mask, Node, Sprite, SpriteFrame, UITransform } from 'cc';
import { hexColor } from '../core/ThemeTokens';
import type { TerrainRoom } from '../core/Terrain';
import type { PaintCmd, WallFront } from '../level/LevelBoxPainter';
import { levelArtBasePlacement, loadArtFrame } from './LevelArt';

/**
 * 前段墙层：位于人物之上，只装 z > STAND_Z 的墙面与门框。
 *
 * v35：有整关底图时不再画程序化褐色墙，而是用同一张底图做「按前墙多边形裁剪」的遮挡层。
 * 这样墙的纹理、透视、颜色跟底图完全一致，人物走到墙后仍然被墙挡住；
 * 没有底图时才退回原来的 Graphics 程序化墙。
 *
 * 本层在 FogLayer 之后，因此必须按房间启用：只显示人物当前楼层、人物所在
 * 那一侧已探明的墙。否则其他楼层或未探索房间的前段墙会越过迷雾显示出来。
 */

export interface WallFrontTexture {
  /** resources 路径（art/box/xxx.png） */
  base: string;
  /** 底图缩放/偏移旋钮，用于和主底图严格同位 */
  levelBox?: {
    plateThickness: number;
    artFit?: { scale: number; x: number; y: number };
  };
  worldW: number;
  worldH: number;
}

export class WallFrontLayer {
  private items: Array<{ node: Node; wall: WallFront }> = [];
  private warnedMissingRoom = false;

  constructor(
    parent: Node,
    fronts: WallFront[],
    worldW: number,
    worldH: number,
    texture?: WallFrontTexture | null
  ) {
    const root = new Node('LevelWallFront');
    root.setParent(parent);
    root.addComponent(UITransform).setContentSize(worldW, worldH);
    root.setPosition(0, 0, 0);

    const place = texture && texture.levelBox
      ? levelArtBasePlacement(
          {
            artBase: texture.base,
            artFit: texture.levelBox.artFit,
            box: { plateThickness: texture.levelBox.plateThickness }
          } as any,
          texture.worldW,
          texture.worldH
        )
      : null;

    for (let i = 0; i < fronts.length; i++) {
      const f = fronts[i];
      if (!f.cmds.length) continue;
      const n = new Node('WallFront' + i);
      n.setParent(root);
      n.addComponent(UITransform).setContentSize(worldW, worldH);
      n.setPosition(0, 0, 0);
      n.active = false; // 等 BattleScene 用当前楼层与探索状态同步

      if (texture && place) {
        // 用同一张底图裁到前墙多边形里：颜色/透视天然一致，且能挡住人物
        const g = n.addComponent(Graphics);
        g.fillColor = new Color(255, 255, 255, 255);
        // 注意：遮罩多边形必须保持原始完整拓扑。曾试过用 Math.min(y, capY) 压扁墙高，
        // 结果多边形退化/自交，GRAPHICS_STENCIL 把整张底图当模板盖住整层角色（人消失），
        // 已回退（v38h）。若要减小遮挡请改墙几何本身，不要压扁 stencil 顶点。
        for (const c of f.cmds) {
          if (c.k === 'poly' && c.pts.length >= 3) {
            g.moveTo(c.pts[0].x, c.pts[0].y);
            for (let k = 1; k < c.pts.length; k++) g.lineTo(c.pts[k].x, c.pts[k].y);
            g.close();
            g.fill();
          }
        }
        const mask = n.addComponent(Mask);
        mask.type = Mask.Type.GRAPHICS_STENCIL;

        const art = new Node('WallBaseArt');
        art.setParent(n);
        const ut = art.addComponent(UITransform);
        ut.setContentSize(place.w, place.h);
        ut.setAnchorPoint(0.5, 0.5);
        art.setPosition(place.x, place.y, 0);
        const spr = art.addComponent(Sprite);
        spr.sizeMode = Sprite.SizeMode.CUSTOM;
        spr.color = new Color(255, 255, 255, 255);
        loadArtFrame(texture.base, sf => {
          if (sf && art.isValid) spr.spriteFrame = sf;
        });
      } else {
        const g = n.addComponent(Graphics);
        for (const c of f.cmds) this.cmd(g, c);
      }
      this.items.push({ node: n, wall: f });
    }
  }

  /**
   * 每帧同步一次；仅切换 active，不重建 Graphics、不改透明度。
   * rooms / explored 只读 —— 用 ReadonlyArray 是为了能和 OcclusionSystem 的上下文同源直传，
   * 避免每帧为了类型兼容再复制一份数组。
   */
  sync(
    playerLayer: number,
    playerX: number,
    rooms: ReadonlyArray<TerrainRoom>,
    explored: ReadonlyArray<boolean>
  ): void {
    for (const it of this.items) {
      const f = it.wall;
      let visible = false;
      if (f.layer === playerLayer) {
        /*
         * boundaryX 是墙厚中线的投影，和 terrain.rooms 的房间边界同一口径。
         * 早期这里误用 standX（墙面 xF）：内墙会多出 WT/2=11px，匹配不到任何房间，
         * 于是所有前段墙被静默关闭，看起来就是「人物永远压在墙上」。
         */
        let left = -1, right = -1;
        for (let i = 0; i < rooms.length; i++) {
          const r = rooms[i];
          if (r.layer !== playerLayer) continue;
          if (Math.abs(r.x - r.w / 2 - f.boundaryX) <= 1.5) right = i;
          if (Math.abs(r.x + r.w / 2 - f.boundaryX) <= 1.5) left = i;
        }
        if (left < 0 && right < 0) {
          if (!this.warnedMissingRoom) {
            console.warn('[WallFront] 墙边界未匹配到房间：', f.boundaryX.toFixed(1), '层', f.layer);
            this.warnedMissingRoom = true;
          }
        } else {
          // 前段墙位于墙厚中线的屏幕左侧，归左边房间；后段归右边房间。
          // 只按人物当前所在那侧决定是否启用，避免未探索房间的墙越过迷雾。
          const side = playerX < f.boundaryX ? left : right;
          const fallback = side >= 0 ? side : (left >= 0 ? left : right);
          visible = !!explored[fallback];
        }
      }
      it.node.active = visible;
    }
  }

  private cmd(g: Graphics, c: PaintCmd): void {
    if (c.k === 'poly') {
      if (c.pts.length < 3) return;
      g.lineWidth = c.w ?? 1;
      if (c.fill) g.fillColor = hexColor(c.fill);
      if (c.stroke) g.strokeColor = hexColor(c.stroke);
      g.moveTo(c.pts[0].x, c.pts[0].y);
      for (let k = 1; k < c.pts.length; k++) g.lineTo(c.pts[k].x, c.pts[k].y);
      g.close();
      if (c.fill) g.fill();
      if (c.stroke) g.stroke();
    } else if (c.k === 'line') {
      g.lineWidth = c.w;
      const col = hexColor(c.stroke);
      col.a = Math.round((c.alpha ?? 1) * 255);
      g.strokeColor = col;
      g.moveTo(c.a.x, c.a.y);
      g.lineTo(c.b.x, c.b.y);
      g.stroke();
    }
  }
}

/** 旧名字，保留导出以免别的脚本引用时断掉 */
export { WallFrontLayer as DoorFrameLayer };
