import { Color, Graphics, Node, Sprite, SpriteFrame, UIOpacity, UITransform, resources } from 'cc';
import { EnvPreset, hexRgb } from './EnvPreset';

/**
 * 环境图层（v49）—— 挂在整栋楼**背后**的分层氛围包。
 *
 * 三层 + 两个动画层，全部程序化占位，不需要任何美术图就能跑：
 *   sky    竖向渐变天幕（16 条色带）
 *   far    远景剪影（按 preset.motif 生成多边形）
 *   mid    中景剪影（同形状、不同色，靠视差产生纵深）
 *   glow   呼吸光晕（同心圆 + UIOpacity 正弦）
 *   atmos  氛围粒子（各自漂移的发光点）
 *
 * 出图后怎么换成真图片：
 *   在 preset 里填 skyImg / farImg / midImg（resources 下的路径，例如 'art/env/sky-night'），
 *   useImages() 会把对应层的 Graphics 关掉、挂 Sprite。视差、呼吸、粒子都是**节点级**
 *   动画，与图片还是矢量无关 —— 这就是「图片也能靠光影做出动态」的答案：
 *   ① 多图分层按不同系数平移 = 视差；② UIOpacity 呼吸 = 光照变化；
 *   ③ 光晕层叠加 = 光源；④ 粒子层 = 风沙雨雪；⑤ 需要极复杂运动时才用序列帧。
 *
 * artBase 关卡（第 1 难那张不透明底图）背后看不见东西，用 washOnly 模式：
 * 只保留 glow + atmos，挂在底图**之上**、门/搜索点/敌人之下，做成一层氛围洗色，
 * 这样不改底图也能看到动态光影。
 */

interface Particle {
  node: Node;
  g: Graphics;
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  r: number;
}

const OVERSCAN = 3;          // 画 3 倍大，视差平移时不会露边
const SKY_BANDS = 16;
const PARTICLE_N = 22;

function rgb(hex: string, a = 255): Color {
  const [r, g, b] = hexRgb(hex);
  return new Color(r, g, b, a);
}

function lerpColor(a: string, b: string, t: number): Color {
  const x = hexRgb(a), y = hexRgb(b), k = Math.max(0, Math.min(1, t));
  return new Color(
    Math.round(x[0] + (y[0] - x[0]) * k),
    Math.round(x[1] + (y[1] - x[1]) * k),
    Math.round(x[2] + (y[2] - x[2]) * k),
    255
  );
}

/** 稳定伪随机：同一关每次进都长一样，不会重开一次山就变形 */
function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return ((s >>> 0) % 10000) / 10000;
  };
}

export class EnvironmentBackdrop {
  readonly root: Node;
  private sky: Node;
  private far: Node;
  private mid: Node;
  private glow: Node;
  private glowOp: UIOpacity;
  private atmos: Node;
  private particles: Particle[] = [];
  private t = 0;
  private readonly w: number;
  private readonly h: number;
  private readonly camW: number;
  private readonly camH: number;

  constructor(parent: Node, preset: EnvPreset, cameraW: number, cameraH: number, washOnly = false) {
    this.camW = cameraW;
    this.camH = cameraH;
    this.w = cameraW * OVERSCAN;
    this.h = cameraH * OVERSCAN;
    this.root = new Node('EnvBackdrop');
    this.root.setParent(parent);
    this.root.addComponent(UITransform).setContentSize(this.w, this.h);

    const layer = (name: string): Node => {
      const n = new Node(name);
      n.setParent(this.root);
      n.addComponent(UITransform).setContentSize(this.w, this.h);
      return n;
    };

    this.sky = layer('EnvSky');
    this.far = layer('EnvFar');
    this.mid = layer('EnvMid');
    this.glow = layer('EnvGlow');
    this.atmos = layer('EnvAtmos');
    this.glowOp = this.glow.addComponent(UIOpacity);

    if (!washOnly) {
      this.paintSky(preset);
      this.paintSilhouette(this.far, preset, 0.62);
      this.paintSilhouette(this.mid, preset, 1.0);
    }
    this.paintGlow(preset);
    this.spawnParticles(preset);
  }

  /** 填了图片路径就切到真图（Graphics 关掉）；没填就继续用程序化占位 */
  useImages(preset: EnvPreset): void {
    const swap = (node: Node, path: string | undefined): void => {
      if (!path) return;
      resources.load(path, SpriteFrame, (err, sf) => {
        if (err || !sf || !node.isValid) return;
        const g = node.getComponent(Graphics);
        if (g) g.clear();
        const spr = node.getComponent(Sprite) ?? node.addComponent(Sprite);
        spr.sizeMode = Sprite.SizeMode.CUSTOM;
        spr.spriteFrame = sf;
        node.getComponent(UITransform)!.setContentSize(this.w, this.h);
      });
    };
    swap(this.sky, preset.skyImg);
    swap(this.far, preset.farImg);
    swap(this.mid, preset.midImg);
  }

  /** 渐变天幕：16 条横带从 skyTop 插到 skyBottom */
  private paintSky(p: EnvPreset): void {
    const g = this.sky.addComponent(Graphics);
    const band = this.h / SKY_BANDS;
    for (let i = 0; i < SKY_BANDS; i++) {
      g.fillColor = lerpColor(p.skyTop, p.skyBottom, i / (SKY_BANDS - 1));
      g.rect(-this.w / 2, -this.h / 2 + i * band, this.w, band + 1);
      g.fill();
    }
  }

  /**
   * 远景 / 中景剪影。motif 决定轮廓，seed 固定，深浅靠 alpha 区分：
   * 同一形状画两遍、中景比远景更暗更低，配合不同视差就产生纵深。
   */
  private paintSilhouette(node: Node, p: EnvPreset, shade: number): void {
    const g = node.addComponent(Graphics);
    const rnd = seeded(p.id.length * 7919 + (shade < 1 ? 13 : 97));
    const w = this.w, h = this.h;
    const baseY = -h * 0.22 * shade;
    const c = rgb(shade < 1 ? p.far : p.mid, shade < 1 ? 150 : 220);
    g.fillColor = c;

    const poly = (pts: number[][]): void => {
      g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
      g.lineTo(pts[0][0], pts[0][1]);   // Cocos Graphics 没有 closePath，显式回到起点
      g.fill();
    };

    switch (p.motif) {
      case 'temple': {
        const y = baseY;
        for (let i = 0; i < 5; i++) {
          const cx = -w / 2 + (i + 0.5) * w / 5 + (rnd() - 0.5) * 60;
          const bw = w / 11 * (0.7 + rnd() * 0.5), bh = h * (0.1 + rnd() * 0.07);
          poly([[cx - bw / 2, y], [cx - bw / 2, y + bh], [cx + bw / 2, y + bh], [cx + bw / 2, y]]);
          // 飞檐
          poly([[cx - bw * 0.8, y + bh], [cx + bw * 0.8, y + bh],
                [cx + bw * 0.55, y + bh + 26], [cx - bw * 0.55, y + bh + 26]]);
        }
        break;
      }
      case 'reed': {
        for (let i = 0; i < 90; i++) {
          const x = (rnd() - 0.5) * w, ht = h * (0.06 + rnd() * 0.12);
          g.moveTo(x, baseY); g.lineTo(x + (rnd() - 0.5) * 30, baseY + ht);
        }
        g.lineWidth = 3; g.strokeColor = c; g.stroke();
        break;
      }
      case 'stalactite': {
        for (let i = 0; i < 18; i++) {
          const x = (rnd() - 0.5) * w, drop = h * (0.12 + rnd() * 0.22);
          poly([[x - 34, h / 2], [x + 34, h / 2], [x, h / 2 - drop]]);
        }
        break;
      }
      case 'volcano': {
        poly([[-w / 2, h / 2], [-w * 0.12, baseY], [w * 0.02, baseY + 30],
              [w * 0.16, baseY - h * 0.1], [w / 2, h / 2]]);
        break;
      }
      case 'cloud': {
        for (let i = 0; i < 7; i++) {
          const x = (rnd() - 0.5) * w, y = (rnd() - 0.5) * h * 0.5;
          const rw = w * (0.1 + rnd() * 0.12), rh = h * (0.025 + rnd() * 0.03);
          g.ellipse(x, y, rw, rh); g.fill();
        }
        break;
      }
      case 'peak': {
        const pts: number[][] = [[-w / 2, h / 2]];
        for (let i = 0; i <= 14; i++) {
          pts.push([-w / 2 + i * w / 14, baseY - rnd() * h * 0.22]);
        }
        pts.push([w / 2, h / 2]);
        poly(pts);
        break;
      }
      case 'dune': {
        const pts: number[][] = [[-w / 2, h / 2]];
        for (let i = 0; i <= 20; i++) {
          pts.push([-w / 2 + i * w / 20, baseY + Math.sin(i * 0.9 + shade) * h * 0.04]);
        }
        pts.push([w / 2, h / 2]);
        poly(pts);
        break;
      }
      case 'roof': {
        for (let i = 0; i < 6; i++) {
          const cx = -w / 2 + (i + 0.5) * w / 6;
          const bh = h * (0.08 + rnd() * 0.06);
          poly([[cx - w / 12, baseY], [cx - w / 12, baseY + bh],
                [cx + w / 12, baseY + bh], [cx + w / 12, baseY]]);
        }
        break;
      }
      default: { // ridge
        const pts: number[][] = [[-w / 2, h / 2]];
        for (let i = 0; i <= 16; i++) {
          pts.push([-w / 2 + i * w / 16, baseY - rnd() * h * 0.14]);
        }
        pts.push([w / 2, h / 2]);
        poly(pts);
      }
    }
  }

  /** 光晕：同心圆叠出软边，靠 UIOpacity 呼吸，不用 shader */
  private paintGlow(p: EnvPreset): void {
    const g = this.glow.addComponent(Graphics);
    const c = rgb(p.light);
    // 画在节点原点，tick 里再挪到镜头上半部（否则 3 倍 overscan 会把它顶出屏幕）
    for (let i = 8; i >= 1; i--) {
      g.fillColor = new Color(c.r, c.g, c.b, Math.round(6 + (8 - i) * 3));
      g.circle(0, 0, i * this.camH * 0.028);
      g.fill();
    }
  }

  private spawnParticles(p: EnvPreset): void {
    if (p.atmosphere === 'none') return;
    const c = rgb(p.light);
    for (let i = 0; i < PARTICLE_N; i++) {
      const n = new Node('EnvParticle' + i);
      n.setParent(this.atmos);
      n.addComponent(UITransform).setContentSize(10, 10);
      const g = n.addComponent(Graphics);
      const r = 1.5 + (i % 4) * 0.8;
      g.fillColor = new Color(c.r, c.g, c.b, 190);
      g.circle(0, 0, r); g.fill();
      const drift = p.atmosphere === 'snow' || p.atmosphere === 'rain' ? -1 : 1;
      this.particles.push({
        node: n, g,
        // 粒子按「一屏」范围撒，不按 3 倍 overscan —— 否则屏上只剩两三点
        x: ((i * 7919) % 1000) / 1000 * this.camW * 1.4 - this.camW * 0.7,
        y: ((i * 3571) % 1000) / 1000 * this.camH * 1.4 - this.camH * 0.7,
        vx: (i % 2 ? 1 : -1) * (6 + i % 7),
        vy: drift * (8 + i % 11),
        phase: i * 0.7, r
      });
    }
  }

  /**
   * @param cx/cy 镜头中心（世界坐标）。World 本身已被相机平移 -center，
   *   所以把层节点反向挪 center*k，就得到「只走 (1-k) 倍」的视差。
   */
  tick(dt: number, cx: number, cy: number, preset: EnvPreset): void {
    this.t += dt;
    const k = preset.parallax;
    this.sky.setPosition(cx * k * 0.35, cy * k * 0.35, 0);
    this.far.setPosition(cx * k * 0.6, cy * k * 0.6, 0);
    this.mid.setPosition(cx * k * 0.85, cy * k * 0.85, 0);

    // 呼吸光：正弦改透明度 + 轻微缩放，像云影掠过 / 灯火明灭
    const wave = 0.5 + 0.5 * Math.sin(this.t * preset.pulse);
    this.glowOp.opacity = Math.round(90 + wave * 120);
    this.glow.setScale(0.96 + wave * 0.08, 0.96 + wave * 0.08, 1);
    // 光源跟着镜头走、略偏上：画面里始终有一片会明灭的光
    this.glow.setPosition(cx * 0.92, cy * 0.92 + this.camH * 0.16, 0);

    const bx = this.camW * 0.7, by = this.camH * 0.7;
    for (const p of this.particles) {
      p.phase += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.x > bx) p.x = -bx;
      if (p.x < -bx) p.x = bx;
      if (p.y > by) p.y = -by;
      if (p.y < -by) p.y = by;
      // 粒子层也跟镜头（系数比远景高），否则镜头一动粒子全留在原地
      p.node.setPosition(cx * k + p.x + Math.sin(p.phase) * 12, cy * k + p.y, 0);
    }
  }

  destroy(): void {
    if (this.root.isValid) this.root.destroy();
    this.particles.length = 0;
  }
}
