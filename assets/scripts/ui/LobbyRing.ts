import {
  _decorator, Component, EventTouch, Graphics, Mask, Node, Sprite, SpriteFrame, UITransform,
  Vec3, resources
} from 'cc';
import { LobbyArt } from '../core/ThemeTokens';

const { ccclass } = _decorator;

/**
 * 大厅中央那个**会转的金环**，同时是**切换出战角色的转盘**。
 *
 * ── 素材从哪来 ──
 * 底图里原本烤着一个环，转不了。用户先后给了两样东西：
 *   ① 一张单独生成的正圆环（四角武器对称镶嵌、无飘带）→ 就是这一层；
 *   ② 一段「去掉圆环、其它保持不动」的重制视频 → 24 帧底图已整体换成它。
 * 所以旧环不存在了，**不需要擦除，也不需要遮挡板**：底图是干净的，环是唯一叠上去的东西。
 *
 * ── 交互（v2）──
 * v1 只做了每秒 5.5° 的自转，是纯装饰 —— 玩家点它、拨它都没有任何反应。
 * 现在它是**四档转盘**：环上四件武器间隔 90°，一档一个角色。
 *   · 拨：在环带上横向拖动，环跟着手指转；松手吸附到最近一档，档位变了就换人；
 *   · 点：点左半圈退一档、右半圈进一档（「拨」是隐藏手势，必须有「点」这条路）。
 * 自转已去掉 —— 转盘一旦会自己转，档位就和角色对不上了。改成静止时 ±2.5° 的极缓呼吸，
 * 既不会显得死，也不会把档位漂走。
 *
 * ── 手势只认露在外面的那一圈 ──
 * 环有一半藏在祭坛后面（见下），那半圈看不见，也不该接手势 ——
 * 所以触摸点在本地坐标里要过两道闸：半径落在环带内、且 y 在祭坛后沿以上。
 * 否则玩家点祭坛石面会把人物拨走，而屏幕上什么也没动。
 *
 * ── 底部怎么藏到祭坛后面 ──
 * 环是旋转节点，纹理上的裁剪会跟着转（转到下面就露馅），所以裁剪必须落在**屏幕空间**：
 * 建一个 `RingClip` 节点挂 `Mask`（GRAPHICS_STENCIL），用 Graphics 画一块「祭坛后沿以上」的多边形当模板，
 * 环的精灵作为**子节点**在里面自转。蒙版不动、环在里面转，出来的就是「环从祭坛后面穿过去」。
 * 这个做法还有个好处：蒙版只裁剪自己，完全不碰底图 —— 没有任何「静态补丁盖在动态背景上」的隐患
 * （之前那版遮挡板就栽在这：板子像素取自第 0 帧，背景播到第 13 帧时祭坛表面会裂出一条横缝）。
 *
 * ── 后沿曲线怎么来的 ──
 * 在去环底图上按网格读数：顶面远侧边缘在 x=233 处最高（y≈423），向两侧下沉到 y≈443（x≈85 / 370），
 * 形状是椭圆弧而不是抛物线（抛物线在两端会高估 8px，环带断口就会悬在石面上方露出缝）。
 * 用 `y = 444 − 21·√(1−((x−233)/145)²)` 拟合，逐点误差 ≤3px。
 *
 * ── 环的位置和大小 ──
 * 环心沿用原画里那个环的实测位置（底图 233.25, 288.43），边长 = 裁切框 1056 × 0.425。
 * 0.425 这个缩放是当时为了「新环完整压住旧环」定的（外径多 8px、内径少 2px）；
 * 现在旧环已经不在底图里，这个比例仍然保留 —— 它让环的外径 ≈ 653 设计像素（占屏宽 87%），
 * 和内圈的祭坛比例正好对得上原画构图。
 *
 * 层级（自下而上）：BgArt → RingClip(环) → BgShade → Hero
 */
/**
 * 环带的内外半径（相对 outR）。这两个数不是拍的，是量贴图量出来的：
 * 沿 0/45/90…315° 八个方向扫 `ring-rot.png`（1024²）的 alpha，不透明段落在
 * 半边长比的 0.752~0.977（四个角的武器尖端到 0.98）。换算成 outR：
 *   内 0.752×512 ÷ (0.4659×1024) = 0.807，外 0.977/0.4659/2 ≈ 1.05。
 * 内沿取 0.78 留一点余量（手指压在环内边缘也该算拨到了）。
 *
 * 之前的 0.46 是错的：那等于把**整个环内空洞**都当成环带，于是点在人物身上
 * （人物就站在空洞里）也被判成「按在环上」，人被拨走而手指下面什么都没动。
 */
const BAND_IN = 0.78;
const BAND_OUT = 1.04;

export interface RingOptions {
  /** 档位数（= 角色数） */
  count?: number;
  /** 初始档位 */
  index?: number;
  /** 档位变化回调（吸附落定后才回调，拖动途中不回调，免得中途反复重建立绘） */
  onChange?: (index: number) => void;
}

@ccclass('LobbyRing')
export class LobbyRing extends Component {
  /** 一格多少度 = 360 / 档位数。环上四件武器正好间隔 90°，一档一个人；
   *  以后加到五个人就是 72°，不要把 90 写死。 */
  private get slot(): number { return 360 / this.count; }
  /** 拖动增益（度/设计像素）：180px ≈ 一档，手感偏轻快 */
  private static readonly DRAG_GAIN = 0.5;
  /** 位移小于它算「点击」而不是「拨动」 */
  private static readonly TAP_SLOP = 12;
  /** 吸附收敛速度（越大越快收） */
  private static readonly SNAP_RATE = 13;
  /** 静止呼吸：幅度（度）与频率（Hz） */
  private static readonly BREATH_AMP = 2.5;
  private static readonly BREATH_HZ = 0.22;

  private body: Node | null = null;
  private sprite: Sprite | null = null;

  private count = 4;
  private index = 0;
  /** 当前角度（度，向右手边拖为正）；档位 k 对应 -k·SLOT */
  private total = 0;
  /** 吸附目标角 */
  private target = 0;
  /** 松手后要落到的档位；与 index 不同则动画结束时报出去 */
  private pending = 0;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private moved = 0;
  private breathT = 0;
  private onChange: ((i: number) => void) | null = null;

  static create(parent: Node, opts: RingOptions = {}): LobbyRing {
    const g = geom();
    const n = new Node('RingClip');
    n.setParent(parent);
    n.addComponent(UITransform).setContentSize(g.size, g.size);
    n.setPosition(g.x, g.y, 0);
    const ring = n.addComponent(LobbyRing);
    ring.count = Math.max(1, opts.count ?? 4);
    ring.index = ((opts.index ?? 0) % ring.count + ring.count) % ring.count;
    ring.pending = ring.index;
    ring.total = ring.target = -ring.index * ring.slot;
    ring.onChange = opts.onChange ?? null;
    ring.build();
    ring.bindTouches();
    return ring;
  }

  /**
   * 这个触摸点算不算「按在环带上」—— 给大厅的立绘热区做互斥判断用。
   *
   * 为什么需要这个方法：立绘的透明热区（320×450）和环带在屏幕中段是重叠的，
   * 而 Cocos 的触摸事件会**穿透**到下层节点（除非 stopPropagation），
   * 于是「按在环上拖一下」会同时被立绘的点击逻辑认成一次点击 → 一口气跳两档。
   * 与其依赖两个节点谁先收到事件，不如让立绘那边先问一句「这点归不归你」。
   */
  claims(e: EventTouch): boolean {
    return this.hitRing(this.localOf(e));
  }

  /** 外部同步档位（师徒面板里点选后调用）；不会反向触发 onChange，避免来回打乒乓 */
  setIndex(i: number): void {
    const k = ((i % this.count) + this.count) % this.count;
    this.index = k;
    this.pending = k;
    this.target = -k * this.slot;
  }

  get currentIndex(): number { return this.index; }

  // ── 触摸 ────────────────────────────────────────────────────────

  private bindTouches(): void {
    this.node.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
      const local = this.localOf(e);
      if (!this.hitRing(local)) return;
      // 按在环带上了 → 这一下归转盘，别再往下层（立绘热区）传。
      // 上层先收到事件时这道闸先关上；上层先收到的话，立绘那边会用 claims() 自行退让。
      e.propagationStopped = true;
      this.dragging = true;
      this.moved = 0;
      this.lastX = e.getUILocation().x;
      this.lastY = e.getUILocation().y;
    });
    this.node.on(Node.EventType.TOUCH_MOVE, (e: EventTouch) => {
      if (!this.dragging) return;
      const loc = e.getUILocation();
      const dx = loc.x - this.lastX;
      // 走过的**路程**（含竖向）：竖向乱划不算拨动，但也绝不能被误判成点击
      this.moved += Math.hypot(dx, loc.y - this.lastY);
      this.lastX = loc.x;
      this.lastY = loc.y;
      this.total += dx * LobbyRing.DRAG_GAIN;
    });
    const end = (e: EventTouch, cancelled: boolean): void => {
      if (!this.dragging) return;
      this.dragging = false;
      // 先把拖出来的角度归一化到一圈以内：连续拨十几次 total 会累到 -1000°，
      // 松手时若直接缓动回 0 档，环会反着狂转三圈，像失控的风扇。
      this.total = this.wrap(this.total);
      if (!cancelled && this.moved < LobbyRing.TAP_SLOP) {
        // 点击：右半圈进一档、左半圈退一档
        const local = this.localOf(e);
        const dir = local.x >= 0 ? 1 : -1;
        this.pending = ((this.index + dir) % this.count + this.count) % this.count;
      } else {
        // 拨动：吸附到最近一档
        this.pending = this.indexAt(this.total);
      }
      this.target = this.nearestTarget(this.pending);
    };
    this.node.on(Node.EventType.TOUCH_END, (e: EventTouch) => end(e, false));
    this.node.on(Node.EventType.TOUCH_CANCEL, (e: EventTouch) => end(e, true));
  }

  /** 把角度归一到 [-一圈, 0)，避免拖久了 total 无上限地长 */
  private wrap(angle: number): number {
    const full = this.slot * this.count;
    let a = angle % full;
    if (a > 0) a -= full;
    return a;
  }

  /**
   * 与「pending 档的标准角」同余（差整数圈）、但离当前 total 最近的那个角。
   * 关键：目标角必须就近取，否则从 -350° 缓动回 0° 会多转一整圈。
   * 差整数圈在画面上是完全一样的（环纹每 360° 重复），所以取哪个都看不出区别。
   */
  private nearestTarget(pending: number): number {
    const full = this.slot * this.count;
    let t = -pending * this.slot;
    while (t - this.total > full / 2) t -= full;
    while (this.total - t > full / 2) t += full;
    return t;
  }

  /** UI 坐标 → 环节点本地坐标 */
  private localOf(e: EventTouch): Vec3 {
    const ut = this.node.getComponent(UITransform);
    const p = e.getUILocation();
    const v = new Vec3(p.x, p.y, 0);
    return ut ? ut.convertToNodeSpaceAR(v) : v;
  }

  /**
   * 这个点算不算「按在环上」。
   * ① 半径要落在**环带**内（内洞与四角空地都不接手势，见 BAND_IN / BAND_OUT）；
   * ② 要在祭坛后沿以上 —— 藏在石头后面那半圈不接手势。
   */
  private hitRing(local: Vec3): boolean {
    const g = geom();
    const r = Math.hypot(local.x, local.y);
    if (r < g.outR * BAND_IN || r > g.outR * BAND_OUT) return false;
    return local.y >= clipBottomAt(local.x);
  }

  /** 角度 → 档位 */
  private indexAt(angle: number): number {
    const k = Math.round(-angle / this.slot);
    return ((k % this.count) + this.count) % this.count;
  }

  // ── 渲染 ────────────────────────────────────────────────────────

  private build(): void {
    const g = geom();

    // ① 蒙版：GRAPHICS_STENCIL 用同节点上的 Graphics 当模板，所以先挂 Mask 再画。
    //    Mask 会自己补一个 Graphics（填充色 alpha=0，不参与上色），我们只往里面加路径。
    const mask = this.node.addComponent(Mask);
    mask.type = Mask.Type.GRAPHICS_STENCIL;
    const gfx = this.node.getComponent(Graphics) || this.node.addComponent(Graphics);
    drawClip(gfx, g.size);

    // ② 环本体：子节点，转的是它
    const body = new Node('RingBody');
    body.setParent(this.node);
    body.addComponent(UITransform).setContentSize(g.size, g.size);
    body.setPosition(0, 0, 0);
    this.body = body;
    body.angle = this.total;

    const sp = body.addComponent(Sprite);
    sp.sizeMode = Sprite.SizeMode.CUSTOM;
    sp.type = Sprite.Type.SIMPLE;
    sp.enabled = false;                 // 图没到手前不显示，避免一帧白方块
    this.sprite = sp;
    const put = (sf: SpriteFrame): void => {
      if (!body.isValid || !this.sprite) return;
      // 换帧时引擎会按帧的原始尺寸重算节点尺寸，必须再写一次，
      // 否则会被顶成 1024×1024、糊满整个屏幕。
      const ut = body.getComponent(UITransform);
      if (ut) ut.setContentSize(g.size, g.size);
      this.sprite.spriteFrame = sf;
      this.sprite.enabled = true;
    };
    resources.load(`${LobbyArt.ring}/spriteFrame`, SpriteFrame, (err, sf) => {
      if (!err && sf) { put(sf); return; }
      resources.load(LobbyArt.ring, SpriteFrame, (e2, sf2) => { if (!e2 && sf2) put(sf2); });
    });
  }

  update(dt: number): void {
    if (!this.body) return;
    // 吸附：指数收敛到目标角，落定后把 pending 提为正式档位
    if (!this.dragging) {
      const d = this.target - this.total;
      if (Math.abs(d) > 0.05) this.total += d * Math.min(1, dt * LobbyRing.SNAP_RATE);
      else this.total = this.target;

      if (this.pending !== this.index && Math.abs(this.target - this.total) < 0.05) {
        this.index = this.pending;
        // 落定的瞬间把角挪回「标准角」：与刚才的差值一定是整数圈，画面上看不出跳变，
        // 但这样 total 不会越滚越偏，setIndex 也不会突然要求转一整圈。
        this.total = this.target = -this.index * this.slot;
        this.onChange?.(this.index);
      }
    }
    // 静止时给一点极缓的呼吸，免得像个死图；幅度 2.5° 不会让档位看起来漂了
    this.breathT += dt;
    const breath = this.dragging || Math.abs(this.target - this.total) > 0.5
      ? 0
      : Math.sin(this.breathT * Math.PI * 2 * LobbyRing.BREATH_HZ) * LobbyRing.BREATH_AMP;
    this.body.angle = this.total + breath;
  }
}

// ─────────────────────────── 几何换算 ───────────────────────────

/** 底图坐标系（24 帧 jpg 的实际像素尺寸） */
const BG_W = 480;
const BG_H = 854;
/** 设计坐标系（LobbyView 的 750×1334） */
const DES_W = 750;
const DES_H = 1334;

/** 环心（底图坐标）：沿用原画那个环的实测位置，322 列环带中线圆拟合，残差 <1px */
const RING_CX = 233.25;
const RING_CY = 288.43;
/** 环纹理在底图上占的正方形边长 = 裁切框 1056 × 缩放比 0.425 */
const RING_SIDE_BG = 1056 * 0.425;

/** 祭坛顶面远侧边缘拟合（底图坐标）：椭圆弧，见类头注释 */
const RIM_CX = 233.0;
const RIM_CY = 444.0;
const RIM_A = 145.0;
const RIM_B = 21.0;

/** 底图 → 设计的横向比例。环是正方形，纵向也用这一个（两个比例只差 0.03%） */
const K = DES_W / BG_W;

export interface RingGeom {
  /** 环节点内容尺寸（设计px，正方形） */
  size: number;
  /** 环心（设计px） */
  x: number;
  y: number;
  /** 环带外半径（设计px），给验收脚本比对用 */
  outR: number;
}

let cached: RingGeom | null = null;

export function geom(): RingGeom {
  if (cached) return cached;
  const size = RING_SIDE_BG * K;
  cached = {
    size,
    x: (RING_CX / BG_W - 0.5) * DES_W,
    y: (DES_H / 2) - RING_CY * (DES_H / BG_H),
    // 纹理里环带外沿 492/1056 → 换算到节点尺寸
    outR: (492 / 1056) * size
  };
  return cached;
}

/**
 * 裁剪边界（环节点本地坐标，y 向上）：返回给定本地 x 处「环还能显示到多低」。
 * 低于这条线的部分被祭坛挡住。
 */
export function clipBottomAt(localX: number): number {
  const half = geom().size / 2;
  const x = Math.min(half, Math.max(-half, localX));
  const xBg = RING_CX + x / K;                      // 本地设计 x → 底图 x
  const u = (xBg - RIM_CX) / RIM_A;
  const s = Math.sqrt(Math.max(0, 1 - u * u));
  const rimY = RIM_CY - RIM_B * s;                  // 后沿（底图 y，向下为正）
  return (RING_CY - rimY) * K;                      // 转成本地设计坐标（y 向上）
}

/**
 * 把「后沿以上」的多边形画进 Graphics。顺时针：从右下沿后沿走到左下，再沿左边上去、顶边回来。
 * 采样 24 段就够：整条曲线只有 20px 起伏，段间误差 <0.2px。
 */
export function drawClip(gfx: Graphics, size: number): void {
  const half = size / 2;
  const seg = 24;
  gfx.clear();
  for (let i = 0; i <= seg; i++) {
    const x = half - (2 * half) * (i / seg);        // 从 +half 走到 -half
    const y = clipBottomAt(x);
    if (i === 0) gfx.moveTo(x, y); else gfx.lineTo(x, y);
  }
  gfx.lineTo(-half, half);                          // 左边上去
  gfx.lineTo(half, half);                           // 顶边回来
  gfx.close();
  gfx.fill();
}
