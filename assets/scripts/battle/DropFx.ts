import { Color, Graphics, Node, UIOpacity, UITransform } from 'cc';
import { text } from '../ui/UIKit';
import { hexColor } from '../core/ThemeTokens';
import { GainRecord, ItemDef } from '../core/GameData';

/**
 * 搜刮掉落动画。
 *
 * 用户要求：「角色收起物品和钱币时要有掉落动画——物品掉到地上，钱币直接掉到玩家身上」。
 * 所以分两条轨迹：
 *   · 物件（法宝 / 灵丹 / 材料 / 符箓 / 信物）：从搜索点弹出，抛物线落到本层地面，
 *     轻弹一下躺稳，停留片刻淡出（不长期堆积，否则满屏碎片）；
 *   · 功德钱：同样先弹一下，随后被玩家「吸」过去，命中主角即消失。
 *
 * 坐标系：本层直接挂在 World 下，用世界坐标 —— 与 spotNodes / PlayerAvatar.node 同源，
 * 不受相机平移影响，也自动继承 World 的 camZoom 缩放。
 * 全部由游戏 dt 驱动（tick），BattleScene.update 里跟 loot.tick 同处推进，时停一起冻结。
 */

const GRAVITY = 1250;              // 世界像素 / 秒²
const POP_VY = 330;                // 弹出初速（向上）：约弹起 40 世界像素、滞空 0.45~0.6s
const POP_VX = 46;                 // 横向散开幅度（±）
const ITEM_SIZE = 13;              // 物件令牌边长（世界像素；箱体关卡 ×3.5 镜头后约 45 屏像素 ≈ 主角高度的 1/3）
const COIN_SIZE = 10;              // 铜钱令牌直径
const BOUNCE_KEEP = 0.34;          // 落地回弹保留比例
const HOLD_SECONDS = 0.85;         // 躺稳后停留多久开始淡出
const FADE_SECONDS = 0.42;         // 淡出时长
const COIN_DELAY = 0.10;           // 钱币先做自由落体，再转向玩家
const COIN_SPEED0 = 380;           // 吸附初速
const COIN_ACCEL = 2600;           // 吸附加速度（越飞越快，像被吸走）
const MAX_DROPS = 48;              // 上限，防止极长时间搜刮堆积节点

const QUALITY_INK: Record<ItemDef['quality'], string> = {
  common: '#7C8B92',
  spirit: '#3F7A5E',
  treasure: '#A8452F',
  buddhist: '#B8862B'
};

interface Drop {
  node: Node;
  op: UIOpacity;
  coin: boolean;
  amount: number;
  /** 存活时间 */
  t: number;
  /** 世界坐标 */
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 落地高度（本层地板 y） */
  ground: number;
  landed: boolean;
  /** 落地后计时 */
  restT: number;
  /** 自转角速度 */
  spin: number;
  /** 当前朝向角，用于落地复位 */
  angle: number;
}

export class DropFx {
  private layer: Node;
  private drops: Drop[] = [];

  /**
   * @param parent  世界节点（World），本层挂在其下、用世界坐标
   * @param floors  由高到低的地板 y（terrain.floorLines），用于算「落在哪一层地上」
   * @param player  取主角当前世界坐标（延迟一帧无妨，吸附有加速，视觉上看不出来）
   */
  constructor(
    parent: Node,
    private floors: number[],
    private player: () => { x: number; y: number }
  ) {
    const n = new Node('DropFx');
    n.setParent(parent);
    n.addComponent(UITransform).setContentSize(0, 0);
    n.setPosition(0, 0, 0);
    this.layer = n;
  }

  get activeCount(): number { return this.drops.length; }

  /** 一次解锁的掉落：rec 为结算记录，x/y 为搜索点世界坐标 */
  spawn(rec: GainRecord, x: number, y: number): void {
    const coin = rec.kind === 'coin';
    // 落点抬半个令牌高：令牌底边贴在地板线上，看起来是「躺在地上」，
    // 而不是中心压线（那样有一半陷进地板，和主角脚底对不上）。
    const lift = (coin ? COIN_SIZE : ITEM_SIZE) / 2;
    const ground = this.groundUnder(y) + lift;
    const node = this.build(rec, coin);
    node.setParent(this.layer);

    // 发射方向：钱币略偏内侧（更贴近主角方向），物件左右随机散开
    const side = Math.random() < 0.5 ? -1 : 1;
    const p = this.player();
    const toPlayer = p.x >= x ? 1 : -1;
    const drop: Drop = {
      node,
      op: node.getComponent(UIOpacity)!,
      coin,
      amount: rec.amount,
      t: 0,
      x,
      y: y + 8,
      vx: coin ? POP_VX * 0.45 * toPlayer : POP_VX * (0.5 + Math.random()) * side,
      vy: POP_VY * (coin ? 0.8 : 0.95 + Math.random() * 0.25),
      ground,
      landed: false,
      restT: 0,
      spin: coin ? 0 : side * (140 + Math.random() * 120),
      angle: 0
    };
    this.place(drop);
    this.drops.push(drop);
    // 超量时先清掉最老的，避免节点无限增长
    while (this.drops.length > MAX_DROPS) {
      const old = this.drops.shift();
      if (old && old.node.isValid) old.node.destroy();
    }
  }

  /**
   * 该 y 所在层的地板高度（取「不高于点位」的最高一条地板线）。
   * 容差 +4：搜索点常常就贴在地板线上，严格小于会把落点算到下一层去。
   */
  private groundUnder(y: number): number {
    let best = -Infinity;
    for (const fy of this.floors) if (fy <= y + 4 && fy > best) best = fy;
    return best === -Infinity ? y - 26 : best;
  }

  /**
   * 掉落令牌：稀有度描边的圆角小方块 / 铜钱 + 字形。
   * 同一条 Graphics 里先铺一层淡光晕、再压本体，光不会盖住令牌本体
   * （子节点永远画在父节点 Graphics 之上，所以光晕不能做成子节点）。
   */
  private build(rec: GainRecord, coin: boolean): Node {
    const size = coin ? COIN_SIZE : ITEM_SIZE;
    const ink = coin ? '#E8C96A' : (QUALITY_INK[rec.quality] ?? QUALITY_INK.common);
    const n = new Node(coin ? 'DropCoin' : 'DropItem');
    const ut = n.addComponent(UITransform);
    ut.setContentSize(size, size);
    ut.setAnchorPoint(0.5, 0.5);
    n.addComponent(UIOpacity);

    const g = n.addComponent(Graphics);
    const h = size / 2;

    // 1) 光晕：暗色箱体背景里也能一眼看到
    const c = hexColor(ink);
    g.circle(0, 0, size * 0.95);
    g.fillColor = new Color(c.r, c.g, c.b, 46);
    g.fill();

    // 2) 本体
    if (coin) {
      g.circle(0, 0, h);
    } else {
      g.roundRect(-h, -h, size, size, 4);
    }
    g.fillColor = hexColor(coin ? '#2E2612' : '#151E22');
    g.fill();
    g.strokeColor = hexColor(ink);
    g.lineWidth = coin ? 1.4 : 1.6;
    g.stroke();

    text(n, 'Glyph', rec.glyph || '?', coin ? 7 : 8,
      coin ? '#F3DE9E' : '#EFE6CE', 0, 0, size + 4, size + 4);

    // 成堆的材料 / 灵丹标一下数量，钱币不标（飘字里已有 +N）
    if (!coin && rec.amount > 1) {
      text(n, 'Amount', `×${rec.amount}`, 6, '#D8CFB4', h, -h + 1, 18, 9);
    }
    return n;
  }

  /** 把当前状态写到节点上（位置 / 角度 / 淡出） */
  private place(d: Drop): void {
    d.node.setPosition(d.x, d.y, 0);
    d.node.angle = d.angle;
  }

  /** 由 BattleScene.update 驱动，dt 已是游戏时间（含倍速、时停前置早退） */
  tick(dt: number): void {
    if (!this.drops.length) return;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      if (!d.node.isValid) { this.drops.splice(i, 1); continue; }
      d.t += dt;
      const alive = d.coin ? this.stepCoin(d, dt) : this.stepItem(d, dt);
      if (!alive) {
        d.node.destroy();
        this.drops.splice(i, 1);
        continue;
      }
      this.place(d);
    }
  }

  /** 物件：抛物线 → 落地回弹 → 躺稳 → 淡出。返回 false 表示本帧结束生命周期 */
  private stepItem(d: Drop, dt: number): boolean {
    if (!d.landed) {
      d.vy -= GRAVITY * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.angle += d.spin * dt;
      if (d.y <= d.ground) {
        d.y = d.ground;
        if (d.vy < -150) {
          // 还有速度：回弹一小下，横向速度衰减，落点收敛
          d.vy = -d.vy * BOUNCE_KEEP;
          d.vx *= 0.45;
          d.spin *= 0.4;
        } else {
          // 躺稳：停在原地，角度归零（略微前倾，像随手丢在地上）
          d.vy = 0;
          d.vx = 0;
          d.landed = true;
          d.restT = 0;
          d.angle = 0;
          d.node.setScale(1.06, 0.92, 1);
        }
      }
      return true;
    }

    d.restT += dt;
    if (d.restT <= HOLD_SECONDS) return true;
    const k = 1 - (d.restT - HOLD_SECONDS) / FADE_SECONDS;
    if (k <= 0) return false;
    d.op.opacity = Math.max(0, Math.round(255 * k));
    // 淡出时微微上浮，像被收进袖里
    d.y += dt * 10 * (1 - k);
    return true;
  }

  /** 钱币：先弹一下，随后加速吸向主角，贴上即消失。返回 false 表示已被收走 */
  private stepCoin(d: Drop, dt: number): boolean {
    if (d.t < COIN_DELAY) {
      d.vy -= GRAVITY * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      return true;
    }
    const p = this.player();
    // 目标是胸口高度，贴到人身上而不是脚下
    const tx = p.x;
    const ty = p.y + 26;
    const dx = tx - d.x;
    const dy = ty - d.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 10) return false;
    const speed = COIN_SPEED0 + (d.t - COIN_DELAY) * COIN_ACCEL;
    const stepLen = Math.min(dist, speed * dt);
    d.x += (dx / dist) * stepLen;
    d.y += (dy / dist) * stepLen;
    // 越近越小，收束感更明显
    const k = Math.max(0.45, Math.min(1, dist / 70));
    d.node.setScale(k, k, 1);
    d.angle += 260 * dt;
    return true;
  }

  /** 换关 / 结算时清空，避免残留节点跟着镜头走 */
  clear(): void {
    for (const d of this.drops) if (d.node.isValid) d.node.destroy();
    this.drops.length = 0;
  }
}
