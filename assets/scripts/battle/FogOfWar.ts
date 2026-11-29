import { Color, Graphics, Label, Node, UITransform } from 'cc';
import { BattleLayout, FogConfig, Hex, hexColor } from '../core/ThemeTokens';
import { BattleState, TrialRuntime } from '../core/BattleTypes';
import { text } from '../ui/UIKit';

/**
 * 房间未解锁时的「迷雾 + 暗角」视觉层（2D 正交剖面侧视 · 大地图版）。
 *
 * 设计要点：
 * 1. 每个房间一层独立雾罩，挂在大世界 FogLayer 上（跟随镜头、位于搜索点/撤离点之上、
 *    主角之下），因此未解锁房间里的搜索点与撤离点会被雾真正遮住，而不是只把底色调暗。
 * 2. 撤离层在功德封门未开时是「封印雾」：朱砂暗调 + 斜纹印，比普通迷雾更浓；
 *    开封门后立刻降级为普通迷雾，走近点亮后同样淡出。
 * 3. 探索点亮 / 开封门时雾不是瞬间消失，而是按游戏时间平滑淡出（fadeSeconds）。
 * 4. 视口四角暗角是固定屏幕层，挂在 Viewport 内（被 Mask 裁剪、不随镜头移动、
 *    位于 HUD 之下）。强度 = 基础 + 未点亮房间比例 + 劫气，随探索推进逐渐变亮。
 * 5. 全部动画只由 tick(dt) 的游戏 dt 驱动；BattleScene 在时停时早退，
 *    因此雾团漂移、淡出、暗角脉动会一起冻结，不依赖任何真实时间定时器。
 *
 * 本类完全自包含：只读 state.explored / unlocked / hazard，不修改任何玩法状态，
 * 也不需要 RoomUnlock / BattleCamera 反过来通知它。
 */
interface FogBlob {
  node: Node;
  g: Graphics;
  bx: number;
  by: number;
  radius: number;
  phase: number;
}

interface FogCell {
  node: Node;
  veil: Graphics;
  seal: Graphics | null;
  label: Label;
  blobs: FogBlob[];
  w: number;
  h: number;
  sealedRoom: boolean;   // 该房间是否属于撤离层
  alpha: number;         // 当前雾罩不透明度 0~1
  target: number;        // 目标 0=散尽 / 1=全雾
  showSeal: boolean;     // 本帧是否用封印配色
  paintedAlpha: number;  // 上次重绘时的 alpha，避免静止房间每帧重画
  paintedSeal: boolean;
}

function rgba(hex: string, alpha: number): Color {
  const c = hexColor(hex);
  return new Color(c.r, c.g, c.b, Math.max(0, Math.min(255, Math.round(alpha))));
}

export class FogOfWar {
  private layer: Node | null = null;
  /** 视口高，暗角按它铺满 */
  private vh: number = BattleLayout.viewH;
  private cells: FogCell[] = [];
  private vignette: Graphics | null = null;
  private t = 0;
  private vig = 0;
  private vigPainted = -1;

  constructor(
    private state: BattleState,
    private trial: TrialRuntime
  ) {}

  /**
   * 建雾层与暗角层。
   * 调用时机必须在 buildWorld() 里、创建 Player 节点之前：
   * 这样 FogLayer 会盖住 Spot / Extract / Enemies，但主角始终在雾之上可见。
   */
  /** 视口高（暗角按它铺满）；箱体关卡铺满整屏时传 canvasH */
  build(world: Node, viewport: Node, viewH: number = BattleLayout.viewH): void {
    this.vh = viewH;
    const t = this.trial.terrain;

    const layer = new Node('FogLayer');
    layer.setParent(world);
    layer.addComponent(UITransform).setContentSize(t.worldW, t.worldH);
    this.layer = layer;

    t.rooms.forEach((r, i) => {
      const node = new Node('FogCell' + i);
      node.setParent(layer);
      node.addComponent(UITransform).setContentSize(r.w, r.h);
      node.setPosition(r.x, r.y, 0);

      const veil = node.addComponent(Graphics);
      const sealedRoom = r.layer === this.trial.extractLayer;

      let seal: Graphics | null = null;
      if (sealedRoom) {
        const sn = new Node('Seal');
        sn.setParent(node);
        sn.addComponent(UITransform).setContentSize(r.w, r.h);
        seal = sn.addComponent(Graphics);
      }

      const blobs: FogBlob[] = [];
      for (let b = 0; b < FogConfig.blobCount; b++) {
        const radius = Math.min(r.w, r.h) * (0.34 + 0.12 * b);
        const bn = new Node('Blob' + b);
        bn.setParent(node);
        bn.addComponent(UITransform).setContentSize(radius * 2, radius * 2);
        const bx = (b - 1) * r.w * 0.26;
        const by = (b % 2 === 0 ? -1 : 1) * r.h * 0.14;
        bn.setPosition(bx, by, 0);
        blobs.push({ node: bn, g: bn.addComponent(Graphics), bx, by, radius, phase: i * 1.7 + b * 2.1 });
      }

      // 雾中提示放在最后创建，压在雾团之上不被盖住；明确告诉玩家「这里没解锁」
      const label = text(node, 'FogLabel',
        sealedRoom ? '封 印 未 开' : '迷 雾 未 散',
        15, Hex.fogLabel, 0, r.h / 2 - 30, r.w, 30);

      const cell: FogCell = {
        node, veil, seal, label, blobs, w: r.w, h: r.h, sealedRoom,
        alpha: 1, target: 1, showSeal: sealedRoom,
        paintedAlpha: -1, paintedSeal: false
      };
      this.cells.push(cell);
      this.paintCell(cell);
    });

    const vg = new Node('Vignette');
    vg.setParent(viewport);
    vg.addComponent(UITransform).setContentSize(BattleLayout.viewW, this.vh);
    this.vignette = vg.addComponent(Graphics);
    this.vig = 0;
    this.vigPainted = -1;
    this.paintVignette();
  }

  /** 由 BattleScene.update() 在非冻结帧调用；dt 已是钳制并乘过倍速的游戏时间 */
  tick(dt: number): void {
    if (!this.layer || !this.vignette) return;
    this.t += dt;
    const s = this.state;
    const k = 1 - Math.exp(-dt / (FogConfig.fadeSeconds / 3));

    let hidden = 0;
    for (let i = 0; i < this.cells.length; i++) {
      const c = this.cells[i];
      const explored = !!s.explored[i];
      const lockedBySeal = c.sealedRoom && !s.unlocked;
      c.target = explored && !lockedBySeal ? 0 : 1;
      c.showSeal = c.sealedRoom && !s.unlocked;
      if (c.target > 0) hidden++;

      c.alpha += (c.target - c.alpha) * k;
      if (Math.abs(c.alpha - c.target) < 0.008) c.alpha = c.target;
      c.node.active = c.alpha > 0.008;

      // 只有正在淡入淡出、或封印状态切换时才重绘；静止的浓雾不产生绘制开销
      if (Math.abs(c.alpha - c.paintedAlpha) > 0.008 || c.showSeal !== c.paintedSeal) {
        this.paintCell(c);
      }
      // 雾团漂移只改节点位置，不重绘内容
      if (c.node.active) {
        for (const b of c.blobs) {
          const a = this.t * FogConfig.driftSpeed + b.phase;
          b.node.setPosition(
            b.bx + Math.sin(a) * FogConfig.driftAmp,
            b.by + Math.cos(a * 0.7) * FogConfig.driftAmp * 0.5,
            0
          );
        }
      }
    }

    const ratio = this.cells.length ? hidden / this.cells.length : 0;
    const target = Math.min(FogConfig.vignetteMax,
      FogConfig.vignetteBase + ratio * FogConfig.vignetteUnexplored
      + (s.hazard / 100) * FogConfig.vignetteHazard);
    this.vig += (target - this.vig) * (1 - Math.exp(-FogConfig.vignetteLerp * dt));
    if (Math.abs(this.vig - this.vigPainted) > 0.006) this.paintVignette();
  }

  /** 重画单个房间的雾罩、封印纹与雾团（alpha 参与所有颜色通道） */
  private paintCell(c: FogCell): void {
    const a = c.alpha;
    const v = c.veil;
    v.clear();
    v.fillColor = rgba(c.showSeal ? Hex.sealFog : Hex.fog,
      (c.showSeal ? FogConfig.sealVeilAlpha : FogConfig.veilAlpha) * a);
    v.rect(-c.w / 2, -c.h / 2, c.w, c.h);
    v.fill();
    /*
     * 普通迷雾格不再描边：原来那圈 fogEdge 边框是一条竖直的房间分界线，
     * 正好从斜投影的墙体中间穿过去，把同一堵墙切成「一半亮一半闷在雾里」，
     * 看着像墙只画了一半。去掉描边后雾靠半透明色块本身表达，边界自然过渡。
     * 封印房间（撤离层）保留 sealEdge 边框 + 朱砂纹，仍能和普通迷雾区分。
     */
    if (c.showSeal) {
      v.strokeColor = rgba(Hex.sealEdge, 150 * a);
      v.lineWidth = 2;
      v.stroke();
    }
    // 开封门后撤离层要真正「降级」为普通迷雾：提示文案与封印纹都必须撤掉，不能只换底色
    const caption = c.showSeal ? '封 印 未 开' : '迷 雾 未 散';
    if (c.label.string !== caption) c.label.string = caption;
    c.label.color = rgba(c.showSeal ? Hex.sealEdge : Hex.fogLabel, 210 * a);

    if (c.seal) {
      // 封印节点只在未开封门时可见；否则朱砂斜纹/菱纹会残留在灰青雾上
      c.seal.node.active = c.showSeal;
      if (c.showSeal) {
        const g = c.seal;
        g.clear();
        g.strokeColor = rgba(Hex.sealEdge, 78 * a);
        g.lineWidth = 3;
        for (let x = -c.w / 2; x < c.w / 2 + c.h; x += 48) {
          g.moveTo(x, -c.h / 2);
          g.lineTo(x - c.h, c.h / 2);
        }
        g.stroke();
        // 中央封印菱纹
        g.strokeColor = rgba(Hex.sealEdge, 170 * a);
        g.lineWidth = 4;
        const q = 34;
        g.moveTo(0, q); g.lineTo(q, 0); g.lineTo(0, -q); g.lineTo(-q, 0); g.lineTo(0, q);
        g.stroke();
      }
    }

    for (const b of c.blobs) {
      const g = b.g;
      g.clear();
      g.fillColor = rgba(c.showSeal ? Hex.sealEdge : Hex.fogBlob, FogConfig.blobAlpha * a);
      g.circle(0, 0, b.radius);
      g.fill();
    }

    c.paintedAlpha = a;
    c.paintedSeal = c.showSeal;
  }

  /**
   * 同心矩形环模拟径向渐暗：外缘最浓、向中心线性衰减，四角自然叠加更暗。
   *
   * 每个环必须画成**互不重叠的四条填充带**（上/下/左/右）。
   * 早先是用 `rect()` + `stroke(lineWidth = step + 2)` 画环 —— 描边是以矩形边
   * 为中心向内外各扩一半的，相邻两环的描边必然互相压掉 1~2px，压到的地方 alpha
   * 翻倍，于是整屏浮出一张间距 = step 的方格网（玩家反馈「游戏里怎么有好多网格」）。
   * 改成填充带后每个像素只被涂一次，网格消失，只剩连续衰减。
   */
  private paintVignette(): void {
    const g = this.vignette;
    if (!g) return;
    g.clear();
    const W = BattleLayout.viewW;
    const H = this.vh;
    const rings = FogConfig.vignetteRings;
    const step = Math.min(W, H) / 2 / rings;
    for (let i = 0; i < rings; i++) {
      const o = i * step;
      const w = W - o * 2;
      const h = H - o * 2;
      if (w <= 0.5 || h <= 0.5) break;
      const falloff = Math.pow(1 - i / rings, 1.6);
      g.fillColor = rgba(Hex.vignette, this.vig * falloff * 255);
      const x0 = -W / 2 + o;
      const y0 = -H / 2 + o;
      if (h <= step * 2) {
        // 只剩一条：整块填掉，避免上下两条带叠在一起
        g.rect(x0, y0, w, h);
      } else {
        g.rect(x0, y0, w, step);
        g.rect(x0, y0 + h - step, w, step);
        g.rect(x0, y0 + step, step, h - step * 2);
        g.rect(x0 + w - step, y0 + step, step, h - step * 2);
      }
      g.fill();
    }
    this.vigPainted = this.vig;
  }
}
