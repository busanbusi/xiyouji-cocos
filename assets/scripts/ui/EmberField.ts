import {
  _decorator, Color, Component, Node, Sprite, SpriteFrame,
  UIOpacity, UITransform, resources
} from 'cc';

const { ccclass } = _decorator;

/** gfx.BlendFactor 里的两个值（这个枚举没有从 'cc' 顶层导出，直接写数值 + 注释） */
const BLEND_SRC_ALPHA = 2;
const BLEND_ONE = 1;

/**
 * 3.8 的 `cc.d.ts` 把 `UIRenderer.srcBlendFactor / dstBlendFactor` 标成 engineInternal
 * 没有导出（引擎源码 `ui-renderer.ts` 里是公开 getter/setter，`tiled-object-group.ts`
 * 也在直接用），所以这里按结构类型断言一次，别处只调 `additive()`。
 */
type Blendable = {
  srcBlendFactor: number;
  dstBlendFactor: number;
  material: unknown;
  _updateBlendFunc(): void;
};

/**
 * 加法混合：光叠光会更亮，这是「火光」和「白点」的分界。
 *
 * 注意：改完两个字段必须再调一次 `_updateBlendFunc()` 才会写进材质 ——
 * 它是从字段往 pass 上同步的那一步，只设字段等于什么都没发生（第一版就是这么白跑的）。
 * 材质是延迟建的，所以外面还会在开头两秒里反复补调。
 */
function additive(sp: Sprite): void {
  const s = sp as unknown as Blendable;
  s.srcBlendFactor = BLEND_SRC_ALPHA;
  s.dstBlendFactor = BLEND_ONE;
  try { s._updateBlendFunc(); } catch { /* 材质还没建好，等下一帧再补 */ }
}
/**
 * 火星浮光：面板上方漂浮的一层暖色光点（「出发」横幅那圈火光）。
 *
 * 为什么不用 `ParticleSystem2D`：
 *   · 它必须拖一个 `.plist` 才能跑，配置项散在几十个字段里，改一个"往上飘、左右摆、
 *     到顶淡出"要在编辑器里点半天；这里每个粒子的轨迹都是一行公式，改起来更直观。
 *   · 更重要的是**混合模式**：火光要加法混合（叠在一起更亮）才像光，普通 alpha 混合
 *     叠两下就发灰。`ParticleSystem2D` 的混合因子要靠材质/纹理参数绕一圈，
 *     而 `UIRenderer.srcBlendFactor/dstBlendFactor` 是现成的，直接设成
 *     SRC_ALPHA + ONE 就是加法。
 *
 * 视觉构成两层：
 *   ① 细火星（ember）：6–16px，速度 16–46px/s，边飘边左右正弦摆，生命周期淡入→淡出；
 *   ② 大光斑（bloom）：36–86px，几乎不移动，只做缓慢的呼吸（alpha + 缩放），
 *      负责"光影浮动"里"影"的那一半 —— 只有细火星会显得像下雪。
 *
 * 所有粒子常驻、循环复用，不 new/destroy 节点，跑一小时也不产生 GC 抖动。
 */

export interface EmberRect {
  /** 区域中心（父节点局部坐标） */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface EmberCfg {
  /** 粒子活动区域：火星在这个矩形内随机出生、向上飘出上边界后回收 */
  rect: EmberRect;
  /** 细火星数量 */
  count?: number;
  /** 大光斑数量 */
  blooms?: number;
  /** 火星基础色（默认暖橙） */
  tint?: [number, number, number];
  /** 整体不透明度 0–255 */
  opacity?: number;
  /** 火星向上飘的平均速度 px/s */
  speed?: number;
}

interface Ember {
  node: Node;
  /** 出生点 */
  x0: number;
  y0: number;
  /** 竖直流速 */
  vy: number;
  /** 横向摆动振幅 / 频率 / 相位 */
  amp: number;
  freq: number;
  phase: number;
  /** 已存活秒数 / 总寿命 */
  t: number;
  life: number;
  /** 基础尺寸 */
  size: number;
  /** 呼吸缩放相位 */
  breath: number;
  op: UIOpacity;
}

interface Bloom {
  node: Node;
  t: number;
  period: number;
  base: number;
  amp: number;
  baseScale: number;
  op: UIOpacity;
}

@ccclass('EmberField')
export class EmberField extends Component {
  private embers: Ember[] = [];
  private blooms: Bloom[] = [];
  private rect: EmberRect = { x: 0, y: 0, w: 100, h: 100 };
  private speed = 28;
  private baseOpacity = 210;
  private tint: Color = new Color(255, 206, 150, 255);
  private loaded = false;
  /** 全部 Sprite，用于头几帧补一次混合因子（材质是延迟建的） */
  private sprites: Sprite[] = [];
  private blendPass = 0;

  /**
   * 在大厅里挂一层火星。`cfg.rect` 用 Cocos 局部坐标（相对 parent）。
   */
  static create(parent: Node, cfg: EmberCfg): EmberField {
    const n = new Node('Embers');
    n.setParent(parent);
    n.addComponent(UITransform).setContentSize(750, 1334);
    const c = n.addComponent(EmberField);
    c.init(cfg);
    return c;
  }

  private init(cfg: EmberCfg): void {
    this.rect = cfg.rect;
    this.speed = cfg.speed ?? 28;
    this.baseOpacity = cfg.opacity ?? 230;
    if (cfg.tint) this.tint = new Color(cfg.tint[0], cfg.tint[1], cfg.tint[2], 255);

    resources.load('art/lobby/ui/ember_dot/spriteFrame', SpriteFrame, (err, sf) => {
      if (err || !sf || !this.node?.isValid) return;
      this.loaded = true;
      this.spawnEmbers(cfg.count ?? 26, sf);
      this.spawnBlooms(cfg.blooms ?? 3, sf);
    });
  }

  /** 细火星：位置/寿命/速度全随机，但同一帧里相位错开，避免"整层一起闪" */
  private spawnEmbers(n: number, sf: SpriteFrame): void {
    for (let i = 0; i < n; i++) {
      const node = new Node('Ember' + i);
      node.setParent(this.node);
      node.addComponent(UITransform).setContentSize(1, 1);
      const sp = node.addComponent(Sprite);
      sp.sizeMode = Sprite.SizeMode.CUSTOM;
      sp.type = Sprite.Type.SIMPLE;
      sp.spriteFrame = sf;
      this.sprites.push(sp);
      additive(sp);
      const k = 0.72 + Math.random() * 0.3;
      sp.color = new Color(
        Math.min(255, Math.round(this.tint.r * k)),
        Math.min(255, Math.round(this.tint.g * k)),
        Math.min(255, Math.round(this.tint.b * k)), 255
      );
      const op = node.addComponent(UIOpacity);
      op.opacity = 0;

      const size = 9 + Math.random() * 13;
      const e: Ember = {
        node, op,
        x0: 0, y0: 0,
        vy: this.speed * (0.55 + Math.random() * 1.1),
        amp: 4 + Math.random() * 14,
        freq: 0.5 + Math.random() * 1.1,
        phase: Math.random() * Math.PI * 2,
        t: 0,
        life: 2.4 + Math.random() * 2.6,
        size,
        breath: Math.random() * Math.PI * 2
      };
      // 首帧就把它们撒在整条生命周期的不同位置：开场不是"一片漆黑再慢慢浮起来"
      this.reset(e, Math.random());
      this.embers.push(e);
    }
  }

  /** 把一颗火星放回起点。`progress` 给 0–1 时表示"已经飘到半路"（开场预热用） */
  private reset(e: Ember, progress = 0): void {
    const r = this.rect;
    e.x0 = r.x + (Math.random() - 0.5) * r.w;
    e.y0 = r.y - r.h * 0.5 + Math.random() * r.h * 0.25;
    e.t = progress * e.life;
    const y = e.y0 + e.vy * e.t;
    e.node.setPosition(e.x0 + Math.sin(e.phase) * e.amp, y, 0);
    e.node.setScale(e.size, e.size, 1);
    const lf = e.t / e.life;
    e.op.opacity = Math.round(this.fade(lf) * this.baseOpacity);
  }

  /** 生命周期透明度：0.18 淡入、0.6 之后淡出 */
  private fade(p: number): number {
    if (p < 0.18) return p / 0.18;
    if (p > 0.6) return Math.max(0, 1 - (p - 0.6) / 0.4);
    return 1;
  }

  /** 大光斑：几乎不动，只呼吸 —— 提供"光影浮动"的底色 */
  private spawnBlooms(n: number, sf: SpriteFrame): void {
    for (let i = 0; i < n; i++) {
      const node = new Node('Bloom' + i);
      node.setParent(this.node);
      node.addComponent(UITransform).setContentSize(1, 1);
      const sp = node.addComponent(Sprite);
      sp.sizeMode = Sprite.SizeMode.CUSTOM;
      sp.type = Sprite.Type.SIMPLE;
      sp.spriteFrame = sf;
      this.sprites.push(sp);
      additive(sp);
      sp.color = new Color(this.tint.r, Math.round(this.tint.g * 0.82), Math.round(this.tint.b * 0.5), 255);
      const op = node.addComponent(UIOpacity);
      op.opacity = 0;

      const r = this.rect;
      const size = 40 + Math.random() * 52;
      node.setPosition(
        r.x + (Math.random() - 0.5) * r.w * 0.92,
        r.y + (Math.random() - 0.5) * r.h * 0.8,
        0
      );
      this.blooms.push({
        node, op,
        t: Math.random() * 10,
        period: 2.6 + Math.random() * 2.4,
        base: 34 + Math.random() * 26,
        amp: 16 + Math.random() * 14,
        baseScale: size
      });
    }
  }

  update(dt: number): void {
    if (!this.loaded) return;
    // 混合因子要在材质建好之后才算生效：头 2 秒内持续补写，之后就不必了
    if (this.blendPass < 120) {
      this.blendPass++;
      for (const sp of this.sprites) additive(sp);
    }
    const half = this.rect.h * 0.5;
    for (const e of this.embers) {
      e.t += dt;
      if (e.t >= e.life) { this.reset(e); continue; }
      const y = e.y0 + e.vy * e.t;
      const x = e.x0 + Math.sin(e.t * e.freq + e.phase) * e.amp;
      e.node.setPosition(x, y, 0);
      const lf = e.t / e.life;
      // 上浮过程中略微收缩（热气流里的火星离得越远越小），同时留一点闪烁
      const flick = 0.86 + Math.sin(e.t * 6 + e.breath) * 0.14;
      const sc = e.size * (1 - lf * 0.22);
      e.node.setScale(sc, sc, 1);
      e.op.opacity = Math.round(this.fade(lf) * this.baseOpacity * flick);
      // 飘出上边界就回收（fade 已把它压到 0，这里只是提前重开，免得浪费上半秒）
      if (y > this.rect.y + half) this.reset(e);
    }
    for (const b of this.blooms) {
      b.t += dt;
      const k = (Math.sin((b.t / b.period) * Math.PI * 2) + 1) * 0.5;
      b.op.opacity = Math.round(b.base + b.amp * k);
      const s = b.baseScale * (0.94 + 0.06 * k);
      b.node.setScale(s, s, 1);
    }
  }
}
