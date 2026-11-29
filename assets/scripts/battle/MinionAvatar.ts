import { Node, UITransform, Sprite, SpriteFrame, Texture2D, Color, Graphics, resources, JsonAsset, Vec3 } from 'cc';
import { hexColor } from '../core/ThemeTokens';
import { EventBus } from '../core/EventBus';
import { footPointOf } from './OcclusionSystem';

/**
 * 通用小兵立绘播放器 —— 把用户切好的 8 张立绘接进战斗，并按 minionAnim.json 的
 * 参数做程序化「行走 / 攻击」动画（位移、起伏、摇摆、倾斜、缩放），不依赖序列帧。
 *
 * 设计取舍：
 *   · 敌人根节点（Enemy.node）仍由 AutoCombat 管理位置（e.x/e.y），本类只作为它的子节点，
 *     负责「立绘本体」这一层的局部变换，这样爬梯 / 走位 / 索敌逻辑一点都不用改。
 *   · 立绘统一高度 300px、脚底对齐（anchor 0.5,0），和主角脚底贴地的约定一致。
 *   · 图未到位时用「圆 + 字标」兜底，断资源也不会开天窗；真图一到就只关兜底子节点。
 *   · 参数表可热配置：改 minionAnim.json 的 period/bob/sway/... 就能调节节奏与幅度，
 *     同一份参数日后也能直接当生成序列帧的时序依据。
 */

export type MinionMode = 'idle' | 'walk' | 'attack';

export interface MinionAnimParam {
  period: number;
  bob?: number;      // 行走：上下起伏（px）
  sway?: number;     // 行走：左右摇摆（px）
  tilt?: number;     // 行走：倾斜角（度）
  pulse?: number;    // 呼吸缩放幅度（比例）
  lunge?: number;    // 攻击：前冲位移（px）
  rotate?: number;   // 攻击：旋转角（度）
  swell?: number;    // 攻击：膨胀（比例）
  squash?: number;   // 攻击：压扁（比例）
  note?: string;
}

/**
 * 步态骨架：
 *  · step  —— 普通踏步（妖兵/阴兵/山贼/兽兵/蛛妖/火精），正弦起伏 + 摇摆；
 *  · crawl —— 双手爬行（水鬼，无腿）：贴地低伏、恒定前倾、双手交替前拖（双倍频）；
 *  · hop   —— 僵尸跳（尸傀）：双脚并拢一跳一停，空中拉伸、落地压扁。
 */
export type MinionGait = 'step' | 'crawl' | 'hop';

export interface MinionAnimDef {
  name: string;
  gait?: MinionGait;
  walk: MinionAnimParam;
  attack: MinionAnimParam;
}

export interface MinionAnimData {
  version: number;
  meta: Record<string, unknown>;
  anims: Record<string, MinionAnimDef>;
}

export const MINION_ANIM_PATH = 'config/minionAnim';

/** 立绘统一目标高度（战斗内像素）：主角（90）的 1/2，突出小兵体量差 */
const ART_TARGET_H = 45;
/** 切图时统一到 300px 高，缩放系数按此归一 */
const SRC_H = 300;

let animCache: MinionAnimData | null = null;

/** 内置兜底参数：配置未加载时保证动作仍有节奏，不至于静止 */
const FALLBACK_PARAM: Record<'walk' | 'attack', MinionAnimParam> = {
  walk: { period: 0.9, bob: 4, sway: 5, tilt: 3, pulse: 0.02 },
  attack: { period: 0.5, lunge: 20, rotate: 8, swell: 0.1, squash: 0.03 }
};

/** 启动时预载一次动作参数表；失败只警告，动作退回内置兜底，不阻断开局 */
export function loadMinionAnims(): Promise<void> {
  return new Promise(resolve => {
    resources.load(MINION_ANIM_PATH, JsonAsset, (err, asset) => {
      if (!err && asset) {
        animCache = asset.json as MinionAnimData;
      } else {
        console.warn('[MinionAvatar] 动作参数表未加载，使用内置兜底节奏', err);
      }
      resolve();
    });
  });
}

export function minionAnimOf(id: string): MinionAnimDef | null {
  return animCache ? (animCache.anims[id] ?? null) : null;
}

/* ---------- 视频导出的真序列帧（按需加载 + 全局缓存，加载失败回退程序化） ---------- */

const FRAME_ROOT = 'art/minions/anim';
/** 导出帧里角色本体高度（TARGET_H），脚底下方留 FOOT_PAD 透明边 */
const FRAME_BODY_H = 260;
const FRAME_FOOT_PAD = 12;
/** 源视频真实帧率≈24fps（97 真帧 / 4s），按原速播放最自然 */
const SEQ_FPS = 24;

interface SeqFrames {
  walk: SpriteFrame[];
  attack: SpriteFrame[];
  frameH: number;         // 帧画布总高（含脚底留白）
  state: 'loading' | 'ready' | 'failed';
  listeners: Array<() => void>;
}
const seqCache = new Map<string, SeqFrames>();

function frameIndex(name: string): number {
  const m = name.match(/_(\d+)$/);
  return m ? parseInt(m[1], 10) : 0;
}

/**
 * 取小兵的**静态立绘**（art/minions/<id>.png）。
 *
 * 三级兜底，因为「同一张图」在不同导入设置下会被打包成不同的子资源：
 *   ① art/minions/<id>/spriteFrame —— sprite-frame 类型图片的标准路径；
 *   ② art/minions/<id>（按 SpriteFrame 取）—— 让资源系统自己挑子资源；
 *   ③ art/minions/<id>（按 Texture2D 取）后手工包一个 SpriteFrame ——
 *      图片被当成纯贴图导入（没有 spriteFrame 子资源）时唯一能走通的路。
 * 三级全灭才返回 null，由调用方画剪影占位并打一条诊断。
 *
 * v42：以前只试了 ①②，且失败时是**静默**的 —— 实机上就表现为「怪物全变成妖字占位」，
 * 而控制台一句提示都没有，很难定位。现在每条路径都留痕。
 */
function loadStaticFrame(id: string, done: (sf: SpriteFrame | null) => void): void {
  const base = `art/minions/${id}`;
  resources.load(`${base}/spriteFrame`, SpriteFrame, (e1, sf1) => {
    if (!e1 && sf1 instanceof SpriteFrame) { done(sf1); return; }
    resources.load(base, SpriteFrame, (e2, sf2) => {
      if (!e2 && sf2 instanceof SpriteFrame) { done(sf2); return; }
      resources.load(base, Texture2D, (e3, tex) => {
        if (e3 || !tex) { done(null); return; }
        const sf = new SpriteFrame();
        sf.texture = tex;
        done(sf);
      });
    });
  });
}

/** 同一类小兵只报一次「没图」，避免一屏 20 个怪刷 20 条同样的日志 */
const warnedNoArt = new Set<string>();
/** 断素材的提示 toast 一局只弹一次 */
let toastShown = false;

/**
 * 取某类小兵的序列帧；首次调用异步加载整目录（一次 loadDir），加载完回调所有等待者。
 * walk / attack 按文件名数字排序，保证与导出顺序一致。
 */
function ensureFrames(id: string, onReady: () => void): SeqFrames {
  let s = seqCache.get(id);
  if (!s) {
    s = { walk: [], attack: [], frameH: FRAME_BODY_H + FRAME_FOOT_PAD * 2,
          state: 'loading', listeners: [] };
    seqCache.set(id, s);
    resources.loadDir(`${FRAME_ROOT}/${id}`, SpriteFrame, (err, assets) => {
      if (!err && assets && assets.length) {
        const byName = (a: SpriteFrame, b: SpriteFrame) => frameIndex(a.name) - frameIndex(b.name);
        s!.walk = assets.filter(a => a.name.indexOf('walk_') === 0).sort(byName);
        s!.attack = assets.filter(a => a.name.indexOf('attack_') === 0).sort(byName);
        const first = assets[0];
        if (first && first.rect && first.rect.height > 0) s!.frameH = first.rect.height;
        s!.state = 'ready';
        if (s!.walk.length || s!.attack.length) {
          console.log(`[MinionAvatar] ${id} 序列帧就绪：walk ${s!.walk.length} 帧 / attack ${s!.attack.length} 帧`);
        } else {
          // 目录在、但帧名对不上（不是 walk_XX / attack_XX）——兜底圆会一直在，必须说出来
          console.warn(`[MinionAvatar] ${id} 序列帧目录里没找到 walk_* / attack_* 命名的帧，共 ${assets.length} 张`);
        }
      } else {
        s!.state = 'failed';   // 断资源：调用方继续用程序化动画
        console.warn(`[MinionAvatar] 序列帧未加载（${FRAME_ROOT}/${id}），回退程序化动作`, err);
      }
      const ls = s!.listeners.slice(); s!.listeners.length = 0;
      ls.forEach(fn => fn());
    });
  }
  if (s.state === 'ready') onReady();
  else if (s.state === 'loading') s.listeners.push(onReady);
  return s;
}

export class MinionAvatar {
  readonly node: Node;             // 挂到 Enemy.node 下的「立绘本体」层，做局部变换
  private art: Node;               // 承载 Sprite，脚底对齐
  private spr: Sprite;
  private fallback: Node;          // 图未到时的圆 + 字标（独立子节点，真图到位只关它）
  private frame: SpriteFrame | null = null;
  private def: MinionAnimDef;
  private gait: MinionGait;
  private mode: MinionMode = 'idle';
  private moving = false;
  private facing = 1;
  private walkT = 0;               // 行走相位累加（秒）
  private attackT = 0;             // 攻击剩余时间（秒）
  private artK: number;
  // 真序列帧：加载成功后接管 spr，未加载期间继续用程序化变换
  private seq: SeqFrames | null = null;
  private seqCursor = 0;           // 当前帧游标（浮点，按 fps 推进）
  private seqKind: 'walk' | 'attack' = 'walk';

  constructor(parent: Node, minionId: string, glyph: string, color: string) {
    this.def = minionAnimOf(minionId) ?? {
      name: minionId,
      walk: FALLBACK_PARAM.walk,
      attack: FALLBACK_PARAM.attack
    };
    this.gait = this.def.gait ?? 'step';
    this.artK = ART_TARGET_H / SRC_H;

    const root = new Node('MinionArt');
    root.setParent(parent);
    root.addComponent(UITransform).setContentSize(SRC_H, SRC_H);
    this.node = root;

    // 兜底：深色剪影（腿 + 身体 + 头 + 主题色描边）。挂在独立子节点，真图到位后只隐藏它。
    //
    // v42：以前这里画的是「深色圆 + 一个妖字」，实机上一旦图没到，满屏都是「妖」，
    // 玩家会以为这是玩法元素而不是占位。改成剪影后即使断图也只像「背光的怪」，
    // 而且不会再被误认成文字。真正的诊断交给 console（见 warnNoArt）。
    const fb = new Node('MinionFallback');
    fb.setParent(root);
    const fbUt = fb.addComponent(UITransform);
    fbUt.setContentSize(SRC_H, SRC_H);
    fbUt.setAnchorPoint(0.5, 0);
    fb.setScale(this.artK, this.artK, 1);   // 和立绘层同一缩放，兜底一直保持小兵最终尺寸
    const g = fb.addComponent(Graphics);
    const SILHOUETTE = new Color(26, 20, 19, 236);
    const rim = hexColor(color);
    rim.a = 210;
    g.fillColor = SILHOUETTE;
    g.strokeColor = rim;
    g.lineWidth = 7;
    // 腿
    g.rect(-46, 8, 28, 62);
    g.rect(18, 8, 28, 62);
    // 身体
    g.ellipse(0, 108, 62, 58);
    // 头
    g.circle(2, 205, 46);
    g.fill();
    g.stroke();
    this.fallback = fb;

    // 立绘层：脚底对齐，CUSTOM + 逐帧 setContentSize（3.8 没有 SizeMode.ORIGINAL）
    this.art = new Node('Art');
    this.art.setParent(root);
    const artUt = this.art.addComponent(UITransform);
    artUt.setContentSize(SRC_H, SRC_H);
    artUt.setAnchorPoint(0.5, 0);
    this.spr = this.art.addComponent(Sprite);
    this.spr.sizeMode = Sprite.SizeMode.CUSTOM;
    this.spr.color = new Color(255, 255, 255, 255);

    loadStaticFrame(minionId, sf => {
      if (sf) { this.useFrame(sf); return; }
      this.warnNoArt(minionId, glyph);
    });

    // 视频导出的真序列帧：一旦到位就接管立绘（walk/attack 各有帧），失败则保留程序化动画
    ensureFrames(minionId, () => {
      if (!this.node.isValid) return;
      const s = seqCache.get(minionId) ?? null;
      if (s && s.state === 'ready' && (s.walk.length || s.attack.length)) {
        this.seq = s;
        this.seqKind = 'walk';
        this.seqCursor = 0;
        this.fallback.active = false;   // 序列帧接管，隐藏兜底圆
        this.applySeq();
      }
    });

    this.apply();
  }

  private useFrame(sf: SpriteFrame): void {
    if (!this.node.isValid) return;
    this.frame = sf;
    this.spr.spriteFrame = sf;
    const ut = this.art.getComponent(UITransform);
    if (ut) {
      const w = (sf.rect && sf.rect.width) || (sf.originalSize && sf.originalSize.width) || SRC_H;
      const h = (sf.rect && sf.rect.height) || (sf.originalSize && sf.originalSize.height) || SRC_H;
      ut.setContentSize(w, h);
    }
    this.fallback.active = false;   // 真图接管，兜底圆退场
  }

  /**
   * 立绘 / 序列帧都没到时的诊断。只报一次，且把「怎么办」写清楚 ——
   * 实机截图里看到剪影时，把这条日志发出来就能直接定位是资源没打进包、
   * 还是 id 对不上、还是导入类型不对。
   */
  private warnNoArt(minionId: string, glyph: string): void {
    if (warnedNoArt.has(minionId)) return;
    warnedNoArt.add(minionId);
    console.warn(`[MinionAvatar] ${minionId}（字标「${glyph || '妖'}」）没有可用立绘：`
      + `resources 里找不到 art/minions/${minionId}（静态图）与 art/minions/anim/${minionId}（序列帧）。`
      + '先用剪影占位。常见原因：① 构建产物没把 resources/art/minions 打进去；'
      + '② 图鉴 id 与素材目录名不一致；③ 图片导入类型不是 sprite-frame。');
    // 一局只弹一次：断素材不该安安静静 —— 实机截图里全是剪影却没人知道为什么
    if (!toastShown) {
      toastShown = true;
      EventBus.emit('ui:toast', `小兵立绘没加载到（${minionId}），先用剪影占位 · 原因见控制台`);
    }
  }

  /** 贴身攻击持续调用；窗口未结束时忽略，避免每帧重置导致动画卡在起手 */
  attack(): void {
    if (this.attackT > 0) return;
    // 有真序列帧时，窗口按完整帧数播完（24fps），否则用配置周期
    this.attackT = this.seq && this.seq.attack.length
      ? this.seq.attack.length / SEQ_FPS
      : (this.def.attack.period || 0.5);
  }

  /**
   * 每帧推进：moving 决定 walk/idle，vx 决定朝向；攻击窗口内强制 attack 覆盖。
   * 注意 e.node.setPosition 由 AutoCombat 负责，本类只做 art 层局部变换。
   */
  tick(dt: number, moving: boolean, vx: number): void {
    if (vx !== 0) this.facing = vx > 0 ? 1 : -1;
    this.moving = moving;
    if (this.attackT > 0) {
      this.attackT = Math.max(0, this.attackT - dt);
      this.mode = 'attack';
    } else {
      this.mode = moving ? 'walk' : 'idle';
    }
    const wp = this.def.walk.period || 0.9;
    this.walkT = (this.walkT + dt / wp) % 1;   // 归一化相位 0..1

    if (this.seq) {
      // 真序列帧：按源视频 24fps 原速推进，攻击窗口结束自动切回行走
      const wantKind: 'walk' | 'attack' = this.mode === 'attack' ? 'attack' : 'walk';
      if (wantKind !== this.seqKind) {
        this.seqKind = wantKind;
        this.seqCursor = 0;
      }
      const arr = wantKind === 'attack' ? this.seq.attack : this.seq.walk;
      if (arr.length) this.seqCursor = (this.seqCursor + dt * SEQ_FPS) % arr.length;
      this.applySeq();
      return;
    }
    this.apply();
  }

  /** 用真序列帧渲染：帧图片自带脚底留白，按 FOOT_PAD 归位，保持朝向翻转 */
  private applySeq(): void {
    if (!this.seq) return;
    const arr = this.seqKind === 'attack' ? this.seq.attack : this.seq.walk;
    const source = arr.length ? arr : this.seq.walk;
    if (!source.length) return;
    const sf = source[Math.floor(this.seqCursor) % source.length];
    if (!sf || !sf.isValid) return;
    if (this.spr.spriteFrame !== sf) this.spr.spriteFrame = sf;
    const w = (sf.rect && sf.rect.width) || (sf.originalSize && sf.originalSize.width) || FRAME_BODY_H;
    const h = (sf.rect && sf.rect.height) || (sf.originalSize && sf.originalSize.height) || this.seq.frameH;
    const ut = this.art.getComponent(UITransform);
    if (ut) {
      ut.setContentSize(w, h);
      // 画布顶端对齐脚底上方：图片里脚底在 h-FOOT_PAD，anchor 让脚底落在节点原点
      ut.setAnchorPoint(0.5, FRAME_FOOT_PAD / h);
    }
    this.art.setPosition(0, 0, 0);
    this.art.angle = 0;
    // 帧画布整体缩放到战斗体量：h 为当前帧实际画布高（120px），显示≈62px
    const k = ART_TARGET_H / h;
    this.art.setScale(k * this.facing, k, 1);
  }

  private apply(): void {
    let ox = 0, oy = 0, angle = 0;
    let kx = 1, ky = 1;   // X/Y 独立缩放系数（不含 artK 与 facing），供拉伸/压扁使用

    if (this.mode === 'attack') {
      const a = this.def.attack;
      const period = a.period || 0.5;
      const p = 1 - Math.min(1, Math.max(0, this.attackT / period)); // 0→1
      const env = Math.sin(Math.PI * p);                             // 去程冲、回程收
      if (this.gait === 'crawl') {
        // 双手前扑：探身前扑、前倾加深、扑出瞬间身体摊平贴地
        ox = this.facing * (a.lunge ?? 0) * env;
        oy = -(a.lunge ?? 0) * 0.08 * env;
        angle = -this.facing * ((this.def.walk.tilt ?? 0) * 0.6 + (a.rotate ?? 0) * env);
        ky = 1 - (a.squash ?? 0) * env * 0.5;
        kx = 1 + (a.swell ?? 0) * env * 0.5;
      } else if (this.gait === 'hop') {
        // 跳扑前推：一个前冲弧线 + 落地压扁
        const arc = Math.sin(Math.PI * p);
        ox = this.facing * (a.lunge ?? 0) * arc;
        oy = (this.def.walk.bob ?? 0) * 0.6 * arc;
        angle = -this.facing * (a.rotate ?? 0) * env;
        if (p > 0.72) {
          const land = (p - 0.72) / 0.28;
          ky = 1 - (a.squash ?? 0) * land;
          kx = 1 + (a.squash ?? 0) * land * 0.8;
        } else {
          ky = 1 + (a.swell ?? 0) * arc;
          kx = 1 - (a.swell ?? 0) * arc * 0.6;
        }
      } else {
        ox = this.facing * (a.lunge ?? 0) * env;
        angle = -this.facing * (a.rotate ?? 0) * env;
        const pl = (a.swell ?? 0) * env - (a.squash ?? 0) * env;
        kx = 1 + pl; ky = 1 + pl;
      }
    } else if (this.mode === 'walk') {
      const w = this.def.walk;
      const ph = this.walkT * Math.PI * 2;
      if (this.gait === 'crawl') {
        // 双手交替扒地：低伏前倾 + 前探后缩 + 双倍频贴地起伏（两只手交替）
        const alt = Math.sin(ph);
        ox = alt * (w.sway ?? 0) * 0.35;
        oy = Math.sin(ph * 2) * (w.bob ?? 0) * 0.45;
        angle = -this.facing * (w.tilt ?? 0) * 0.8;   // 恒定低伏前倾
        ky = 0.92 + (w.pulse ?? 0) * alt;             // 压低身体
        kx = 1.05 - (w.pulse ?? 0) * alt;
      } else if (this.gait === 'hop') {
        // 僵尸跳：前 55% 一个跳跃弧线，后 45% 落地停顿（一跳一停）
        const HOP = 0.55;
        if (this.walkT < HOP) {
          const arc = Math.sin(Math.PI * this.walkT / HOP);
          oy = arc * (w.bob ?? 0);
          ox = arc * (w.sway ?? 0) * 0.25;
          angle = Math.sin(ph) * (w.tilt ?? 0) * 0.3 * this.facing;
          ky = 1 + arc * 0.10;                        // 空中拉伸
          kx = 1 - arc * 0.06;
        } else {
          // 落地停顿：起跳瞬间轻微压扁回弹
          const land = 1 - (this.walkT - HOP) / (1 - HOP); // 1→0
          ky = 1 - 0.10 * land;                        // 落地压扁
          kx = 1 + 0.08 * land;
        }
      } else {
        oy = Math.sin(ph) * (w.bob ?? 0);
        ox = Math.sin(ph) * (w.sway ?? 0) * 0.35;
        angle = Math.sin(ph) * (w.tilt ?? 0) * this.facing;
        const pl = (w.pulse ?? 0) * Math.sin(ph * 2);
        kx = 1 + pl; ky = 1 + pl;
      }
    } else {
      // idle：保持步态静态特征，避免完全静止像贴图
      if (this.gait === 'crawl') {
        angle = -this.facing * (this.def.walk.tilt ?? 0) * 0.8;
        ky = 0.92; kx = 1.05;
      } else if (this.gait === 'hop') {
        const pl = (this.def.walk.pulse ?? 0) * 0.3 * Math.sin(this.walkT * Math.PI * 2);
        kx = 1 - pl * 0.5; ky = 1 + pl;
      } else {
        const pl = (this.def.walk.pulse ?? 0) * 0.5 * Math.sin(this.walkT * Math.PI * 2);
        kx = 1 + pl; ky = 1 + pl;
      }
    }

    this.art.setPosition(ox, oy, 0);
    this.art.angle = angle;
    this.art.setScale(this.artK * this.facing * kx, this.artK * ky, 1);
  }

  /**
   * 遮挡系统（v39）：视觉脚底点在关卡 world 节点坐标系里的位置。
   *
   * 小兵的 MinionArt 根节点挂在 Enemy.node 下、局部 (0,0)，而立绘 art 层锚点 (0.5,0)
   * 且位移只做起伏/前冲，所以**节点原点就是脚底**，不需要减任何抬升量。
   * 起伏（bob）/ 前冲（lunge）属于动作，不参与排序，否则小兵一步一抖会让遮挡跟着跳。
   */
  getSortFootPoint(world: Node, out?: Vec3): Vec3 {
    return footPointOf(world, this.node, 0, out);
  }

  destroy(): void {
    if (this.node.isValid) this.node.destroy();
  }
}
