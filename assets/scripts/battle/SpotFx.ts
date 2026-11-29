import {
  Color, Graphics, Node, ParticleSystem2D, SpriteFrame, Vec2, resources
} from 'cc';
import type { TrialRuntime } from '../core/BattleTypes';
import { SPOT_GRADES, gradeOfQuality, rainbowAt, SpotGrade } from '../core/SpotGrade';

/**
 * 搜索点光晕 + 上升光点（方案 A：2D 粒子 + 程序化光晕）。
 *
 * 设计要点：
 *   · 一个实例管全关所有搜索点，plist / 贴图只加载一次，所有点共用 —— 可复用。
 *   · 光晕用 Graphics 程序化画双层环 + 透明度呼吸（不占贴图、随半径缩放）。
 *   · 光点用 Cocos 原生 ParticleSystem2D（custom=true 代码配置，不依赖 plist 导入），
 *     贴图走 resources.load 与项目现有 sprite 加载同一套双路径兜底。
 *   · 三态：未搜 / 冷却 / 已搜 —— 靠 startColor 染色 + 发射器 active 开关区分，
 *     LootSystem 的 repaintSpot 完全不用改。
 *   · 时停：本类是普通类，tick(dt) 由 BattleScene.update 驱动；
 *     冻结时 update 早退不再调 tick，但 ParticleSystem2D 由引擎自己跑，
 *     所以额外提供 setFrozen() 在冻结那帧 stopSystem，解冻时 resetSystem。
 */
const TEX_PATH = 'art/fx/spot_glow/spriteFrame';
const TEX_PATH_ALT = 'art/fx/spot_glow';

/** 粒子颜色（沿用 ThemeTokens 色板，不硬编码新色） */
const C_GOLD = new Color(201, 162, 39, 255);   // Hex.gold  #C9A227
const C_JADE = new Color(94, 154, 130, 255);   // Hex.jade  #5E9A82

interface OneSpot {
  root: Node;
  halo: Graphics;
  ps: ParticleSystem2D | null;
  baseColor: Color;
  /** 该点等级（null = 还没搜过，用 type 基色）；按掉落品质动态决定 */
  grade: SpotGrade | null;
  /** 该点当前状态：0 未搜 1 冷却 2 已搜 */
  state: number;
  /** 呼吸相位，按点序号错开，避免整屏同步闪 */
  phase: number;
}

const C_DONE = new Color(140, 138, 115, 255);  // 已搜 / 冷却置灰

/** 某点当前应显示的颜色：有等级按等级（幻色走流光），否则用 type 基色 */
function colorOf(sp: OneSpot, t: number): Color {
  if (!sp.grade) return sp.baseColor;
  const style = SPOT_GRADES[sp.grade];
  return style.rainbow ? rainbowAt(style, t) : style.color;
}

export class SpotFx {
  private spots: OneSpot[] = [];
  private sf: SpriteFrame | null = null;
  private t = 0;
  private frozen = false;

  /**
   * @param world    搜索点所在的同一父节点（世界坐标，与 spotNodes 同源）
   * @param nodes    BattleScene 已建好的 spotNodes（本类只在其中加子节点，不改它们）
   * @param trial    关卡运行时（用 spots[i].type 区分金/青）
   * @param radius   搜索点半径（光晕按它缩放）
   */
  constructor(world: Node, nodes: Node[], trial: TrialRuntime, radius: number) {
    // 贴图异步加载：回调到达时可能已销毁节点，统一先存 sf、再逐点补挂
    const applyTex = (frame: SpriteFrame): void => {
      if (this.sf) return;
      this.sf = frame;
      for (const sp of this.spots) this.attachParticles(sp, frame);
    };
    resources.load(TEX_PATH, SpriteFrame, (err, frame) => {
      if (!err && frame) { applyTex(frame); return; }
      resources.load(TEX_PATH_ALT, SpriteFrame, (e2, f2) => {
        if (!e2 && f2) applyTex(f2);
      });
    });

    nodes.forEach((n, i) => {
      const isAction = trial.spots[i] && trial.spots[i].type === 'action';
      const base = isAction ? C_JADE : C_GOLD;
      // 光晕层挂在搜索点节点下，半径比原圈略大，不遮挡「搜」字（字在 G 子节点）
      const fx = new Node('SpotFx' + i);
      fx.setParent(n);
      const ut = fx.addComponent(Graphics);
      this.spots.push({
        root: fx, halo: ut, ps: null, baseColor: base, grade: null,
        state: 0, phase: (i * 0.73) % (Math.PI * 2)
      });
      // 先画一帧静态光晕，避免贴图未到时完全看不见
      this.paint(this.spots[i], radius, 1);
    });
  }

  /** 贴图到位后给单个点挂 ParticleSystem2D，全部属性代码配置（custom=true） */
  private attachParticles(sp: OneSpot, frame: SpriteFrame): void {
    if (sp.ps || !sp.root.isValid) return;
    // 引擎裁剪粒子模块时 _cc.ParticleSystem2D 是 undefined，addComponent(undefined)
    // 会抛「getComponent: Type must be non-nil」直接打断整场景装配（素材/关卡全显示不出来）。
    // 这里做能力检测：没有粒子模块就只保留 Graphics 光晕，绝不因特效让主流程崩溃。
    if (typeof ParticleSystem2D === 'undefined') return;
    let ps: ParticleSystem2D;
    try {
      ps = sp.root.addComponent(ParticleSystem2D);
    } catch (e) {
      console.warn('[SpotFx] 粒子组件挂载失败，降级为纯光晕：', e);
      return;
    }
    ps.custom = true;                    // 不用 plist 文件，全部走下方代码属性
    ps.spriteFrame = frame;
    ps.playOnLoad = false;
    ps.autoRemoveOnFinish = false;
    ps.duration = -1;                    // 持续发射
    ps.emissionRate = 8;                 // 每秒 8 粒 —— 一个点同屏约 10 粒，全场 ≤200
    ps.totalParticles = 24;
    ps.life = 1.2;
    ps.lifeVar = 0.3;
    ps.startSize = 7;
    ps.startSizeVar = 3;
    ps.endSize = 0;
    ps.startColor = sp.baseColor.clone();
    ps.startColorVar = new Color(0, 0, 0, 24);
    ps.endColor = new Color(sp.baseColor.r, sp.baseColor.g, sp.baseColor.b, 0);
    ps.endColorVar = new Color(0, 0, 0, 0);
    ps.angle = 90;                       // 向上
    ps.angleVar = 28;
    ps.speed = 24;
    ps.speedVar = 10;
    ps.gravity = new Vec2(0, 0);
    ps.posVar = new Vec2(11, 3);         // 发射口沿搜索点宽度散开
    ps.positionType = ParticleSystem2D.PositionType.RELATIVE;
    ps.emitterMode = ParticleSystem2D.EmitterMode.GRAVITY;
    ps.startSpin = 0;
    ps.endSpin = 0;
    ps.stopSystem();
    sp.ps = ps;
    if (!this.frozen && sp.state !== 2) ps.resetSystem();
  }

  /** 程序化光晕：外圈柔光 + 内圈实线，透明度随呼吸；已搜态收暗 */
  private paint(sp: OneSpot, radius: number, breath: number): void {
    const g = sp.halo;
    g.clear();
    const c = sp.state >= 1 ? C_DONE : colorOf(sp, this.t);  // 幻色随时间流光
    const dim = sp.state === 2 ? 0.28 : (sp.state === 1 ? 0.5 : 1);
    const R = radius + 3;
    // 外圈柔光（半透明填充）—— 3.8 的 Graphics.circle() 返回 void，不能链式 .fill()
    g.fillColor = new Color(c.r, c.g, c.b, Math.round(26 * breath * dim));
    g.circle(0, 0, R + 4);
    g.fill();
    // 内圈细环
    g.lineWidth = 1.4;
    g.strokeColor = new Color(c.r, c.g, c.b, Math.round(150 * breath * dim));
    g.circle(0, 0, R);
    g.stroke();
  }

  /**
   * 每帧推进（由 BattleScene.update 的未冻结分支调用）。
   * @param dt      游戏步长（已乘 speed、已 clamp）
   * @param radius  当前搜索点半径（箱体关卡会用 spotR 覆盖）
   */
  tick(dt: number, radius: number): void {
    if (this.frozen) return;
    this.t += dt;
    for (const sp of this.spots) {
      const b = 0.72 + 0.28 * Math.sin(this.t * 2.6 + sp.phase);
      this.paint(sp, radius, b);
    }
  }

  /**
   * 状态同步：只在三态变化时 stop/reset 发射器，不每帧改属性。
   * 由 BattleScene 在 loot.tick() 后调用（那里三态已经算完）。
   * @param remaining 剩余次数数组
   * @param cooldown  冷却秒数数组
   * @param grades    每点最新等级（来自 LootSystem.gradeOf，null=未搜过）
   */
  sync(remaining: number[], cooldown: number[], radius: number, grades?: (SpotGrade | null)[]): void {
    for (let i = 0; i < this.spots.length; i++) {
      const sp = this.spots[i];
      const g = grades ? grades[i] : null;
      const gradeChanged = !!g && g !== sp.grade;
      if (gradeChanged) sp.grade = g;
      const st = (remaining[i] || 0) <= 0 ? 2 : ((cooldown[i] || 0) > 0 ? 1 : 0);
      const stateChanged = st !== sp.state;
      if (stateChanged) sp.state = st;
      if (!gradeChanged && !stateChanged) continue;
      this.paint(sp, radius, 1);
      if (!sp.ps || this.frozen) continue;
      if (st === 2) sp.ps.stopSystem();
      else {
        const c = st === 1 ? C_DONE : colorOf(sp, this.t);
        sp.ps.startColor = c.clone();
        sp.ps.endColor = new Color(c.r, c.g, c.b, 0);
        if (gradeChanged || !sp.ps.active) sp.ps.resetSystem();
      }
    }
  }

  /** 时停：冻结那帧停掉引擎自跑的粒子，解冻时恢复未搜/冷却点 */
  setFrozen(on: boolean): void {
    if (this.frozen === on) return;
    this.frozen = on;
    for (const sp of this.spots) {
      if (!sp.ps) continue;
      if (on) sp.ps.stopSystem();
      else if (sp.state !== 2) sp.ps.resetSystem();
    }
  }

  destroy(): void {
    for (const sp of this.spots) {
      if (sp.ps && sp.ps.isValid) sp.ps.stopSystem();
      if (sp.root && sp.root.isValid) sp.root.destroy();
    }
    this.spots.length = 0;
    this.sf = null;
  }
}
