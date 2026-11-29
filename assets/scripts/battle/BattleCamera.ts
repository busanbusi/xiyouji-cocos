import { Node, UITransform } from 'cc';
import { BattleLayout } from '../core/ThemeTokens';
import { TerrainDef, TerrainRoom } from '../core/Terrain';
import { BattleState, Point } from '../core/BattleTypes';

/** 取景参数：跟随（默认）或「一间房 = 一屏」的定点取景 */
export interface CameraOptions {
  /** 镜头倍率，缺省 BattleLayout.cameraZoom */
  zoom?: number;
  /**
   * 主角相对视口中心的竖直偏移（视口像素，y 向上）。
   * +0.2×viewH 把主角压到「上 7 : 下 3」的位置。
   */
  offsetY?: number;
  /**
   * true = 横向吸附到主角所在房间的中心，不再跟随主角左右微调。
   * 一间房正好铺满一屏时用它，否则跟随会把房间切掉一半。
   */
  snapRoom?: boolean;
  /** 视口宽，缺省 BattleLayout.viewW */
  viewW?: number;
  /** 视口高，缺省 BattleLayout.viewH；箱体关卡铺满整屏时传 canvasH */
  viewH?: number;
}

/**
 * 2D 正交剖面下的镜头。
 *
 * 做法：整张地图挂在 World 容器里，容器按相机中心取反位移；
 * World 另按 zoom 放大，等效「镜头拉近」，配合 Viewport 上的 cc.Mask 真裁剪。
 * 因此移动 / 搜索 / 战斗子系统始终只认世界坐标，完全不感知镜头。
 *
 * 两种取景：
 *   follow   老地图用，一屏 1~2 个房间，跟着主角平滑平移；
 *   snapRoom 箱体关卡用，一间房正好铺满屏宽，横向吸附到房间中心、纵向照主角走。
 */
export class BattleCamera {
  private cx = 0;
  private cy = 0;
  private readonly z: number;
  private readonly offsetY: number;
  private readonly snapRoom: boolean;
  private readonly vw: number;
  private readonly vh: number;

  constructor(
    private world: Node,
    private terrain: TerrainDef,
    private cullNodes: Node[],
    private onExplore: (index: number) => void,
    opts: CameraOptions = {}
  ) {
    this.z = opts.zoom && opts.zoom > 0 ? opts.zoom : BattleLayout.cameraZoom;
    this.offsetY = opts.offsetY ?? 0;
    this.snapRoom = !!opts.snapRoom;
    this.vw = opts.viewW ?? BattleLayout.viewW;
    this.vh = opts.viewH ?? BattleLayout.viewH;
  }

  get zoom(): number { return this.z; }

  /** 相机中心，返回世界坐标（供小地图使用） */
  get center(): Point { return { x: this.cx / this.z, y: this.cy / this.z }; }

  /** 视口内的点（map 局部坐标）→ 世界坐标，供触摸命中反算 */
  toWorld(p: Point): Point {
    return { x: (p.x + this.cx) / this.z, y: (p.y + this.cy) / this.z };
  }

  /** 主角所在的那间房；落在门缝 / 梯子上时取最近的同层房间 */
  private roomOf(s: BattleState): TerrainRoom | null {
    let near: TerrainRoom | null = null;
    let nearD = Number.POSITIVE_INFINITY;
    let hit: TerrainRoom | null = null;
    let hitD = Number.POSITIVE_INFINITY;
    for (const r of this.terrain.rooms) {
      if (r.layer !== s.layer) continue;
      const d = Math.abs(s.player.x - r.x);
      if (d < nearD) { nearD = d; near = r; }
      if (d <= r.w / 2 + 10 && d < hitD) { hitD = d; hit = r; }
    }
    return hit || near;
  }

  private target(s: BattleState): Point {
    const cw = this.terrain.cameraW ?? this.terrain.worldW;
    const ch = this.terrain.cameraH ?? this.terrain.worldH;
    const halfW = Math.max(0, (cw * this.z - this.vw) / 2);
    const halfH = Math.max(0, (ch * this.z - this.vh) / 2);
    const clamp = (v: number, half: number): number => Math.max(-half, Math.min(half, v));

    const rx = this.snapRoom ? (this.roomOf(s)?.x ?? s.player.x) : s.player.x;
    return {
      x: clamp(rx * this.z, halfW),
      y: clamp(s.player.y * this.z + this.offsetY, halfH)
    };
  }

  private apply(): void {
    this.world.setPosition(-this.cx, -this.cy, 0);
  }

  snap(s: BattleState): void {
    const t = this.target(s);
    this.cx = t.x;
    this.cy = t.y;
    this.apply();
    this.updateExplore(s);
    this.cull();
  }

  tick(dt: number, s: BattleState): void {
    const t = this.target(s);
    const k = 1 - Math.exp(-BattleLayout.cameraLerp * dt);
    this.cx += (t.x - this.cx) * k;
    this.cy += (t.y - this.cy) * k;
    this.apply();
    this.updateExplore(s);
    this.cull();
  }

  /** 主角进入同层房间水平区间即点亮；迷雾状态存在 s.explored，便于结算摘要复现 */
  private updateExplore(s: BattleState): void {
    this.terrain.rooms.forEach((r, i) => {
      if (s.explored[i]) return;
      if (s.layer === r.layer && Math.abs(s.player.x - r.x) <= r.w / 2 + 30) {
        s.explored[i] = true;
        this.onExplore(i);
      }
    });
  }

  /** 视锥剔除：视口外的房间 / 山崖不绘制。视口已有 Mask 兜底，这里只做性能优化 */
  private cull(): void {
    const halfW = this.vw / (2 * this.z);
    const halfH = this.vh / (2 * this.z);
    const wx = this.cx / this.z;
    const wy = this.cy / this.z;
    const l = wx - halfW - 140;
    const r = wx + halfW + 140;
    const b = wy - halfH - 140;
    const t = wy + halfH + 140;
    this.cullNodes.forEach(n => {
      if (!n || !n.isValid) return;
      const p = n.position;
      /**
       * 用节点自身的尺寸做 AABB 判可见，而不是「按位置 ±220」。
       * 旧写法是拿节点中心比视锥，再补 220/180 的固定余量 —— 对单间房够用，
       * 但箱体关卡是**整张图一个节点**（中心在 0,0、宽达 2000+）：
       * 镜头一往右走，`p.x >= l - 220` 立刻不成立，整层楼会被一次性 cull 掉，
       * 实机表现就是「背景全黑、房间都没了，只剩搜索点和主角」。
       */
      const ut = n.getComponent(UITransform);
      const hw = ut ? Math.abs(ut.contentSize.width * ut.anchorX) : 220;
      const hh = ut ? Math.abs(ut.contentSize.height * ut.anchorY) : 180;
      n.active = p.x + hw >= l && p.x - hw <= r && p.y + hh >= b && p.y - hh <= t;
    });
  }
}
