import { Node, UITransform, Sprite, SpriteFrame, Color, Graphics, Vec3 } from 'cc';
import { resources } from 'cc';
import { ART_SLIM_X, charDef, clipRange, framePath } from '../core/Characters';
import { BattleLayout } from '../core/ThemeTokens';
import { Preloader } from '../core/Preload';
import { footPointOf } from './OcclusionSystem';

/**
 * 猴毛分身的序列帧播放器 —— 与孙悟空本体用同一套资源、同一套时序。
 *
 * 为什么不直接 new PlayerAvatar：本体的 tick(dt, BattleState) 读的是主角共享状态
 * （moveAxis / castT / hp / searching / climbDir），分身要有自己的寻敌与攻击节奏，
 * 塞进同一个状态就会「主角一挥棍，两只分身跟着一起挥」。所以这里只复用三项：
 *   · 同一份 Clip 注册表（charDef('wukong')）；
 *   · 同一个 artK 基准与横向收窄系数（ART_SLIM_X）；
 *   · 同一组 fps 与攻击播放窗口（BattleLayout + clipRange）。
 * 体型整体乘 scaleFactor（分身 = 小个），帧未到位时用橙色圆形兜底，不会空白。
 */
export type CloneMode = 'idle' | 'walk' | 'attack';

const ART_TARGET_H = 90;                              // 与 PlayerAvatar 的 ART_TARGET_H 一致
const CAST_SECONDS = BattleLayout.castSeconds;
const IDLE_FPS = BattleLayout.idleFps;
// 悟空 idle 已按 24fps 重抽为 95 帧（原 6fps/23 帧把帧间跳变放大约 3.5 倍），
// 分身必须与本体动作一致，故同样按 24fps 播放；其他角色仍用全局 IDLE_FPS。
const IDLE_FPS_WUKONG = 24;
// walk 与本体一致改为位移驱动（见 tick）—— 分身追敌时脚不能原地踏、身体滑走

export class CloneAvatar {
  readonly node: Node;
  private art: Node;
  private spr: Sprite;
  private fallback: Graphics;
  private frames = new Map<string, (SpriteFrame | null)[]>();
  private mode: CloneMode = 'idle';
  private cursorIdle = 0;
  private cursorWalk = 0;
  /** 位移驱动步态：节点位置由 AutoSkill 每帧写入，读实际位移推进 walk 帧 */
  private lastX = 0;
  private lastY = 0;
  private hasLastPos = false;
  private attackT = 0;
  private facing = 1;
  private artK: number;
  private scaleFactor: number;

  constructor(parent: Node, x: number, y: number, scaleFactor = 0.25) {
    const def = charDef('wukong');
    this.scaleFactor = scaleFactor;
    this.artK = ART_TARGET_H / def.bodyH * scaleFactor;

    const root = new Node('Clone');
    root.setParent(parent);
    root.addComponent(UITransform).setContentSize(84, 100);
    root.setPosition(x, y, 0);
    this.node = root;

    // 帧未到时的兜底：小个橙球，挂在独立子节点上，真图到位后只关它、不影响序列帧
    const fb = new Node('CloneFallback');
    fb.setParent(root);
    fb.addComponent(UITransform).setContentSize(24, 24);
    this.fallback = fb.addComponent(Graphics);
    this.fallback.fillColor = new Color(217, 130, 43, 220);
    this.fallback.circle(0, 0, 9);
    this.fallback.fill();

    this.art = new Node('CloneArt');
    this.art.setParent(root);
    const artUt = this.art.addComponent(UITransform);
    artUt.setContentSize(84, 100);
    artUt.setAnchorPoint(0.5, 0);                     // 脚底贴节点原点，和本体一致
    this.art.setScale(this.artK * ART_SLIM_X, this.artK, 1);
    this.spr = this.art.addComponent(Sprite);
    // 3.8 没有 SizeMode.ORIGINAL（写它会落空成 100×100 默认尺寸），用 CUSTOM + 逐帧 setContentSize
    this.spr.sizeMode = Sprite.SizeMode.CUSTOM;

    const warmed = Preloader.avatarFrames();
    for (const c of [def.idle, def.walk, ...def.attacks]) {
      const arr: (SpriteFrame | null)[] = new Array(c.count).fill(null);
      this.frames.set(c.seq, arr);
      for (let i = 0; i < c.count; i++) {
        const sf = warmed.get(framePath('wukong', c.seq, i));
        if (sf) arr[i] = sf;
      }
      for (let i = 0; i < c.count; i++) {
        if (arr[i]) continue;
        resources.load(`${framePath('wukong', c.seq, i)}/spriteFrame`, SpriteFrame, (err, sf) => {
          if (!err && sf && this.node.isValid) arr[i] = sf;
        });
      }
    }
    this.apply();
  }

  /** 外部命中时调用：播放一次与本体相同的攻击窗口 */
  attack(): void { this.attackT = CAST_SECONDS; }

  /** 体型系数（相对悟空本体）：初始 1/4，随技能等级长到最大 1/2 */
  setScaleFactor(f: number): void {
    if (f === this.scaleFactor) return;
    this.scaleFactor = f;
    this.artK = ART_TARGET_H / charDef('wukong').bodyH * f;
    this.art.setScale(this.artK * ART_SLIM_X * this.facing, this.artK, 1);
  }

  tick(dt: number, mode: CloneMode, vx: number): void {
    if (vx !== 0) this.facing = vx > 0 ? 1 : -1;
    this.art.setScale(this.artK * ART_SLIM_X * this.facing, this.artK, 1);
    if (this.attackT > 0) {
      this.attackT = Math.max(0, this.attackT - dt);
      this.mode = 'attack';
    } else {
      this.mode = mode;
    }
    const def = charDef('wukong');
    this.cursorIdle = (this.cursorIdle + dt * IDLE_FPS_WUKONG) % def.idle.count;
    // 位移驱动：AutoSkill 在本函数之前已把 c.x/c.y 写进 node.position，
    // 故这里读到的就是本帧真实位移。与本体共用 walkStridePx —— d.speed 一改，
    // 步频自动跟着变；站定不追敌（位移 0）时脚也停，不再原地空踏。
    const pos = this.node.position;
    if (this.hasLastPos) {
      const dx = pos.x - this.lastX;
      const dy = pos.y - this.lastY;
      const traveled = Math.abs(dx) + Math.abs(dy) * 0.35;
      const step = Math.min(traveled / BattleLayout.walkStridePx,
        BattleLayout.walkFpsMax * dt);
      this.cursorWalk = (this.cursorWalk + step) % def.walk.count;
    }
    this.lastX = pos.x;
    this.lastY = pos.y;
    this.hasLastPos = true;
    this.apply();
  }

  private apply(): void {
    const def = charDef('wukong');
    let clip = def.idle, idx = 0;
    if (this.attackT > 0 && def.attacks.length) {
      clip = def.attacks[0];
      const { from, to } = clipRange(clip);
      const p = 1 - Math.min(1, Math.max(0, this.attackT / CAST_SECONDS));
      idx = Math.min(clip.count - 1, from + Math.round(p * (to - from)));
    } else if (this.mode === 'walk') {
      clip = def.walk;
      idx = Math.floor(this.cursorWalk) % def.walk.count;
    } else {
      idx = Math.floor(this.cursorIdle) % def.idle.count;
    }
    const sf = this.frames.get(clip.seq)?.[idx];
    if (!sf) return;                                   // 真图还没到，保持兜底圆
    this.spr.spriteFrame = sf;
    const ut = this.art.getComponent(UITransform);
    if (ut) {
      const w = clip.w > 0 ? clip.w
        : ((sf.rect && sf.rect.width) || (sf.originalSize && sf.originalSize.width) || 240);
      const h = clip.h > 0 ? clip.h
        : ((sf.rect && sf.rect.height) || (sf.originalSize && sf.originalSize.height) || 240);
      ut.setContentSize(w, h);
    }
    this.fallback.node.active = false;                 // 真图接管后隐藏兜底
  }

  /**
   * 遮挡系统（v39）：视觉脚底点在关卡 world 节点坐标系里的位置。
   *
   * 分身 root 由 AutoSkill 直接摆在 groundYOf 地板线上，art 层锚点 (0.5,0)，
   * 所以**节点原点就是脚底**，无需补偿。注意分身挂在 fxLayer 下、和主角/小兵不同父，
   * 目前箱体关卡走 FIXED_DEPTH（与父节点无关），将来切 Y_SORT 时必须先统一父节点。
   */
  getSortFootPoint(world: Node, out?: Vec3): Vec3 {
    return footPointOf(world, this.node, 0, out);
  }

  destroy(): void {
    if (this.node.isValid) this.node.destroy();
  }
}
