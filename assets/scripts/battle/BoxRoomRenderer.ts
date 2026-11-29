import { Graphics, Node, UITransform } from 'cc';
import { hexColor, PanelStyle } from '../core/ThemeTokens';

/**
 * 箱体房间 · Cocos 原生绘制
 *
 * 目的：不再在 HTML 画完后想办法搬进工程，而是直接在 Cocos 里用 Graphics 画。
 *
 * 视角口径 v4.2（单房拼接 · 整块楼板）：
 *   · 一间房 = 后墙（矩形）+ 顶板 + 本层楼板 + 右侧一道 45° 斜侧墙；
 *   · 房间按「步进 = 后墙宽」紧挨着排，相邻两间共用同一道侧墙，中间不留缝；
 *   · 门只开在相邻两间的共用墙上，最左 / 最右外墙一律不开门；
 *   · 顶板与楼板都是「上下等宽」的整块板：本层楼板就是下层的顶板，
 *     所以每个房间都自带顶层，层与层之间边对边完全对齐，不会出现台阶或补角三角；
 *   · 侧墙虽然 45° 斜切，但整块落在房间矩形内，外轮廓始终是直角；
 *   · 门高门宽固定，不随层高拉伸。
 *
 * 逐层可配置：每层房间数、每层纵向拉伸、每层左右偏移，由关卡地形数据决定
 * （BattleScene 按层算 y 坐标，本渲染器只负责单间几何）。
 *
 * 用法：
 *   const opts = BoxRoomRenderer.optionsFor(rooms, i, { wallThickness: 34, floorDepth: 54 });
 *   const node = BoxRoomRenderer.create(parent, 'Room' + i, w, h, x, y, opts);
 *   BoxRoomRenderer.paint(node.getComponent(Graphics)!, w, h, opts, style);
 */
export interface BoxRoomOptions {
  /** 是否每层最左一间（是则额外画一段外墙，不开门） */
  leftWall: boolean;
  /** 右侧是否为「与右邻共用的内墙」；true 才开门，false 表示这是最右外墙 */
  doorRight: boolean;
  /** 是否顶层房间；true 时在房间上方画天台 */
  topPlatform: boolean;
  /** 后墙宽（横向拉伸后的实际宽度） */
  roomWidth: number;
  /** 墙厚 = 墙面在屏幕上的可见宽度（45° 斜切） */
  wallThickness: number;
  /** 地板纵深；必须 ≥ 墙厚，否则墙脚会落在地板外 */
  floorDepth: number;
  /** 迷雾 / 锁定态不画木纹细节，只保留色块 */
  plain: boolean;
}

const DEFAULT_WALL = 34;
const DEFAULT_FLOOR = 54;

export class BoxRoomRenderer {
  /**
   * @param rooms  同一层的房间数组（需要 x / y / w / h / layer）
   * @param index  当前房间下标
   * @param size   墙厚与地板深；缺省用 42 / 54，地板深会自动夹到 ≥ 墙厚 + 8
   */
  static optionsFor(
    rooms: Array<{ x: number; y: number; w: number; h: number; layer: number }>,
    index: number,
    size?: { wallThickness?: number; floorDepth?: number }
  ): BoxRoomOptions {
    const r = rooms[index];
    // 右邻：左沿正好接在我右沿上
    const hasRight = rooms.some((o, i) =>
      i !== index && o.layer === r.layer && Math.abs(o.x - (r.x + r.w)) < 4
    );
    // 左邻：右沿正好接在我左沿上；有左邻说明我不是每层最左那间
    const hasLeft = rooms.some((o, i) =>
      i !== index && o.layer === r.layer && Math.abs(o.x + o.w - r.x) < 4
    );
    const topLayer = rooms.reduce((m, o) => Math.min(m, o.y), Infinity);

    const wt = Math.max(16, Math.min(64, size?.wallThickness ?? DEFAULT_WALL));
    const fd = Math.max(wt + 8, Math.min(120, size?.floorDepth ?? DEFAULT_FLOOR));

    return {
      leftWall: !hasLeft,
      doorRight: hasRight,
      topPlatform: Math.abs(r.y - topLayer) < 2,
      roomWidth: r.w,
      wallThickness: wt,
      floorDepth: fd,
      plain: false
    };
  }

  static create(
    parent: Node, name: string, w: number, h: number,
    x: number, y: number, opts: BoxRoomOptions
  ): Node {
    const n = new Node(name);
    n.setParent(parent);
    const t = n.addComponent(UITransform);
    // 内容范围：后墙本体 + 地板向左下、天台向右上各一个纵深
    t.setContentSize(w + opts.floorDepth * 2, h + opts.floorDepth * 2);
    t.setAnchorPoint(0.5, 0.5);
    n.setPosition(x, y, 0);
    n.addComponent(Graphics);
    return n;
  }

  static paint(g: Graphics, w: number, h: number, opts: BoxRoomOptions, style: PanelStyle): void {
    g.clear();
    const x0 = -w / 2;
    const y0 = -h / 2;
    const wt = opts.wallThickness;
    const fd = opts.floorDepth;

    if (opts.plain) {
      g.fillColor = hexColor(style.fill);
      g.strokeColor = hexColor(style.border);
      g.lineWidth = style.lineWidth;
      g.rect(x0, y0, w, h);
      g.fill();
      g.stroke();
      return;
    }

    // 1) 后墙 + 竖纹
    g.fillColor = hexColor('#c9a878');
    g.strokeColor = hexColor('#8a6238');
    g.lineWidth = 1.5;
    g.rect(x0, y0, w, h);
    g.fill();
    g.stroke();

    g.strokeColor = hexColor('#a9895c');
    g.lineWidth = 1;
    for (let k = 1; k < 4; k++) {
      const lx = x0 + (w * k) / 4;
      g.moveTo(lx, y0 + h - 8);
      g.lineTo(lx, y0 + 2);
    }
    g.stroke();

    // 2) 侧墙：45° 斜切平行四边形，整块落在房间矩形内，外轮廓始终是直角
    //    先画墙、后面用楼板把墙脚盖住，墙脚就不会插进楼板里
    if (opts.leftWall) {
      g.fillColor = hexColor('#5e3f21');
      g.strokeColor = hexColor('#3a2818');
      g.lineWidth = 2.2;
      g.moveTo(x0, y0 + h);
      g.lineTo(x0, y0);
      g.lineTo(x0 + wt, y0 - wt);
      g.lineTo(x0 + wt, y0 + h - wt);
      g.close();
      g.fill();
      g.stroke();
    }
    g.fillColor = hexColor('#6b4a28');
    g.strokeColor = hexColor('#3a2818');
    g.lineWidth = 2.2;
    g.moveTo(x0 + w, y0 + h);
    g.lineTo(x0 + w, y0);
    g.lineTo(x0 + w - wt, y0 - wt);
    g.lineTo(x0 + w - wt, y0 + h - wt);
    g.close();
    g.fill();
    g.stroke();

    // 3) 顶板 + 本层楼板：两块都是上下等宽的整块板。
    //    每间房都自带顶板；本层楼板就是下层的顶板，层与层之间边对边完全对齐
    const slabY = y0 + h;          // 顶板的下沿 = 后墙顶
    const floorY = y0;             // 楼板的上沿 = 后墙底
    // 顶板
    g.fillColor = hexColor('#d2a465');
    g.strokeColor = hexColor('#6e4a22');
    g.lineWidth = 2;
    g.rect(x0, slabY, w, fd);
    g.fill();
    g.stroke();
    // 楼板
    g.fillColor = hexColor('#c29152');
    g.strokeColor = hexColor('#6e4a22');
    g.lineWidth = 2;
    g.rect(x0, floorY - fd, w, fd);
    g.fill();
    g.stroke();
    // 板缝：沿纵深方向（左下），落在板内
    g.strokeColor = hexColor('#8a5e2c');
    g.lineWidth = 1;
    for (let k = 1; k < 4; k++) {
      const lx = x0 + (w * k) / 4;
      g.moveTo(lx, slabY); g.lineTo(lx - fd * 0.85, slabY + fd * 0.85);
      g.moveTo(lx, floorY); g.lineTo(lx - fd * 0.85, floorY - fd * 0.85);
    }
    g.stroke();
    // 楼板前沿厚度
    g.fillColor = hexColor('#8a5e2c');
    g.rect(x0, floorY - fd, w, 4);
    g.fill();

    // 4) 门：只画在共用内墙上；门高/门宽固定，不随层高拉伸
    if (opts.doorRight) {
      const dh = Math.min(58, Math.max(18, Math.round(h - 16)));
      const wd = Math.min(30, Math.max(14, Math.round(wt * 0.85)));
      const mx = x0 + w - wt / 2;
      g.fillColor = hexColor('#231708');
      g.strokeColor = hexColor('#c9a23c');
      g.lineWidth = 1.8;
      g.rect(mx - wd / 2, y0, wd, dh);
      g.fill();
      g.stroke();
      // 门楣压条
      g.fillColor = hexColor('#c9a23c');
      g.strokeColor = hexColor('#8a6a1e');
      g.lineWidth = 0.8;
      g.rect(mx - wd / 2 - 3, y0 + dh, wd + 6, 5);
      g.fill();
      g.stroke();
      // 双扇中缝
      g.strokeColor = hexColor('#c9a23c');
      g.lineWidth = 1;
      g.moveTo(mx, y0);
      g.lineTo(mx, y0 + dh);
      g.stroke();
    }
  }
}
