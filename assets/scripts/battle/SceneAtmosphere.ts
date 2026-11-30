import { Color, Graphics, Node, UITransform, Vec2, ParticleSystem2D, resources, SpriteFrame } from 'cc';
import { TerrainDef } from '../core/Terrain';

/**
 * 场景氛围（v52）—— 灯光 / 雾气 / 风，全部走 Cocos 自带能力，不用自定义 shader。
 *
 * 三层都是程序化 + 引擎粒子：
 *   ① 灯光：每个房间中心一盏暖光（Graphics 同心圆 + UIOpacity 呼吸），
 *     搜索点 / 门 / 撤离点另有冷热点光。数量按房间数，最多 18 盏。
 *   ② 雾气：4 条横向雾带（Graphics 椭圆 + 正弦漂移），压在楼体与角色之间，
 *     透明度低（12~26），不遮可读性。
 *   ③ 风：ParticleSystem2D 横向发射的尘埃 / 落叶，速度慢、寿命长，
 *     复用 SpotFx 那张 spot_glow.png；粒子模块被裁剪时自动降级为纯雾带，不崩。
 *
 * 时停：tick 不推进，粒子 stopSystem；解冻 resetSystem（与 SpotFx 同口径）。
 */

const TEX_PATH = 'art/fx/spot_glow';
const MAX_LAMPS = 18;
const FOG_BANDS = 4;

interface Lamp {
  node: Node;
  g: Graphics;
  phase: number;
  warm: boolean;
}

interface FogBand {
  node: Node;
  g: Graphics;
  baseY: number;
  phase: number;
  amp: number;
  w: number;
  h: number;
}

export class SceneAtmosphere {
  private root: Node;
  private lamps: Lamp[] = [];
  private fogs: FogBand[] = [];
  private windPs: ParticleSystem2D | null = null;
  private sf: SpriteFrame | null = null;
  private t = 0;
  private frozen = false;

  constructor(world: Node, terrain: TerrainDef, warmColor: string, coolColor: string) {
    this.root = new Node('SceneAtmosphere');
    this.root.setParent(world);
    this.root.addComponent(UITransform)
      .setContentSize(terrain.worldW, terrain.worldH);

    this.buildLamps(terrain, warmColor, coolColor);
    this.buildFog(terrain, coolColor);
    this.buildWind(world);
  }

  /** 房间中心暖灯 + 门 / 撤离点冷光 */
  private buildLamps(t: TerrainDef, warm: string, cool: string): void {
    const rooms = (t.rooms || []).slice(0, MAX_LAMPS);
    rooms.forEach((r, i) => {
      this.addLamp(r.x, r.y + 42, warm, i * 0.83, true, 52);
    });
    if (t.gate) this.addLamp(t.gate.x, t.gate.y + 20, cool, 1.7, false, 42);
    if (t.extract) this.addLamp(t.extract.x, t.extract.y + 44, cool, 0.4, false, 58);
  }

  private addLamp(x: number, y: number, hex: string, phase: number, warm: boolean, R: number): void {
    const n = new Node('AtmoLamp');
    n.setParent(this.root);
    n.addComponent(UITransform).setContentSize(R * 2, R * 2);
    n.setPosition(x, y, 0);
    const g = n.addComponent(Graphics);
    const c = this.colorOf(hex);
    // 三层同心圆：软晕 → 中晕 → 亮芯，靠 alpha 叠加出「灯」而不是一个实心圆
    g.fillColor = new Color(c.r, c.g, c.b, 12);
    g.circle(0, 0, R); g.fill();
    g.fillColor = new Color(c.r, c.g, c.b, 22);
    g.circle(0, 0, R * 0.58); g.fill();
    g.fillColor = new Color(c.r, c.g, c.b, 42);
    g.circle(0, 0, R * 0.26); g.fill();
    this.lamps.push({ node: n, g, phase, warm });
  }

  /** 横向雾带：椭圆柔边，缓慢左右漂，透明度过 26 就看不清角色了 */
  private buildFog(t: TerrainDef, hex: string): void {
    const c = this.colorOf(hex);
    for (let i = 0; i < FOG_BANDS; i++) {
      const n = new Node('AtmoFog' + i);
      n.setParent(this.root);
      n.addComponent(UITransform).setContentSize(t.worldW, 200);
      const g = n.addComponent(Graphics);
      const w = t.worldW * (0.42 + (i % 2) * 0.13);
      const h = 54 + i * 13;
      // 三片错开叠出软边，Cocos Graphics 没有渐变填充
      for (let k = 0; k < 3; k++) {
        g.fillColor = new Color(c.r, c.g, c.b, 9 + k * 4);
        g.ellipse((k - 1) * w * 0.18, k * 6, w * (1 - k * 0.14), h * (1 + k * 0.16));
        g.fill();
      }
      const baseY = -t.worldH * 0.32 + i * (t.worldH * 0.22);
      n.setPosition(0, baseY, 0);
      this.fogs.push({ node: n, g, baseY, phase: i * 1.9, amp: 40 + i * 18, w, h });
    }
  }

  /** 横向风：粒子沿 X 缓慢飘过，贴图缺失 / 粒子模块裁剪就只用雾带 */
  private buildWind(world: Node): void {
    resources.load(TEX_PATH, SpriteFrame, (err, sf) => {
      if (err || !sf || !this.root.isValid) return;
      this.sf = sf;
      if (this.windPs) return;
      if (typeof ParticleSystem2D === 'undefined') return;
      try {
        const n = new Node('AtmoWind');
        n.setParent(this.root);
        n.addComponent(UITransform).setContentSize(400, 200);
        const ps = n.addComponent(ParticleSystem2D);
        ps.custom = true;
        ps.spriteFrame = sf;
        ps.playOnLoad = false;
        ps.autoRemoveOnFinish = false;
        ps.duration = -1;
        ps.emissionRate = 5;
        ps.totalParticles = 34;
        ps.life = 6;
        ps.lifeVar = 1.5;
        ps.startSize = 5;
        ps.startSizeVar = 3;
        ps.endSize = 1;
        ps.startColor = new Color(236, 244, 230, 46);
        ps.endColor = new Color(236, 244, 230, 0);
        ps.angle = 178; ps.angleVar = 22;      // 向左，略散开
        ps.speed = 34; ps.speedVar = 12;
        ps.gravity = new Vec2(0, 0);
        ps.posVar = new Vec2(0, 150);
        ps.positionType = ParticleSystem2D.PositionType.RELATIVE;
        ps.emitterMode = ParticleSystem2D.EmitterMode.GRAVITY;
        ps.stopSystem();
        this.windPs = ps;
        if (!this.frozen) ps.resetSystem();
      } catch (e) {
        console.warn('[Atmosphere] 粒子不可用，降级为雾带：', e);
      }
    });
  }

  private colorOf(hex: string): Color {
    const h = hex.replace('#', '');
    return new Color(
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16)
    );
  }

  tick(dt: number): void {
    if (this.frozen) return;
    this.t += dt;
    for (const l of this.lamps) {
      const wave = 0.5 + 0.5 * Math.sin(this.t * (l.warm ? 1.6 : 2.4) + l.phase);
      l.node.setScale(0.92 + wave * 0.16, 0.92 + wave * 0.16, 1);
    }
    for (const f of this.fogs) {
      const x = Math.sin(this.t * 0.28 + f.phase) * f.amp;
      const y = f.baseY + Math.cos(this.t * 0.19 + f.phase) * 12;
      f.node.setPosition(x, y, 0);
      f.node.setScale(1 + Math.sin(this.t * 0.14 + f.phase) * 0.06, 1, 1);
    }
  }

  setFrozen(on: boolean): void {
    if (this.frozen === on) return;
    this.frozen = on;
    if (!this.windPs) return;
    if (on) this.windPs.stopSystem();
    else this.windPs.resetSystem();
  }

  destroy(): void {
    if (this.windPs && this.windPs.isValid) this.windPs.stopSystem();
    if (this.root.isValid) this.root.destroy();
    this.lamps.length = 0;
    this.fogs.length = 0;
    this.windPs = null;
    this.sf = null;
  }
}
