import { Color, Graphics, Node, resources, Sprite, SpriteFrame, UITransform, Vec3 } from 'cc';
import { DEV } from 'cc/env';
import { Avatar, AvatarLayout, BattleLayout, Hex, hexColor } from '../core/ThemeTokens';
import { frameCenterDx } from '../core/FrameRect';
import { BattleState, isBattleFrozen } from '../core/BattleTypes';
import { PRAY_BASE, Preloader } from '../core/Preload';
import {
  ART_SLIM_X, CharDef, CharId, Clip, charDef, clipRange, framePath, HeroSelect
} from '../core/Characters';
import { footPointOf } from './OcclusionSystem';

/**
 * 唐僧 2D 角色（正交剖面侧视，脚底对齐地板线）。
 *
 * 美术版本 v3：6 帧专业绘制的敦煌经卷风序列帧（无头后背光），
 *   `assets/resources/art/frames/tangseng-*.png` 由 .creator/default-meta.json
 *   自动导入为 cc.SpriteFrame。所有帧由生产脚本按「脚底中心」归一化到
 *   348×432 同画布，切帧时不会跳位或忽大忽小。
 *
 * 动作状态机：
 *   idle      → 静立持杖
 *   walk/climb→ 两张迈步帧按步频交替
 *   cast      → 举杖起手 → 挥杖击出 → 收势回静立（由 AutoCombat 攻击触发的 castT 驱动）
 *   search/extract → 合十帧
 *   hurt      → 保持当前帧并染红
 *
 * 兼容策略：原「部件节点 + Graphics」矢量版完整保留为回退层；序列帧缺帧时
 * 退回单张 `art/tangseng/spriteFrame`，再失败才用矢量版，主角绝不消失。
 *
 * ⚠️ 回退层**默认不显示**：以前是矢量版先画着、等 idle-00 的图回来再换，
 * 结果每次进关都先闪一下那个红袍黄圈的占位人（用户反馈「旧的角色 UI」）。
 * 现在一律先藏，等真图接管；只有在 NO_ART_SECONDS 之内一张都没拿到时，
 * 才把矢量版放出来兜底 —— 宁可变占位，也不能让主角凭空消失。
 *
 * ⚠️ 光藏还不够：`resources.load` **即使命中缓存，回调也是异步的**，所以要靠
 * `Preloader` 预热 + 把 SpriteFrame 留在 `Preloader.avatarFrames()` 里，
 * 让 `loadArt()` 在**同一帧内同步接管**。否则「藏起来 → 等回调 → 打开」之间
 * 会空出一两帧，主角是个隐形人，观感和闪旧图一样糟。
 *
 * 所有动画由 BattleScene.update(dt) 的游戏时间驱动，时停时本函数直接早退，
 * 与全局时停机制保持一致（不使用 setTimeout / Tween / CSS animation）。
 */

/**
 * 美术版本 v6：**四角色可切换**。三套 25 帧序列（idle / walk / cast）来自外部生成视频逐帧抠图。
 * 240×240 pal8 PNG。v5 归一化：脚底统一到画布 y=228，并以本体中心为轴把
 * 挥杖横扫从 ±122px 收敛到 ±84px（本体 ±60px 完全不变），消除切动作时的体积跳变。
 * 命名：art/frames/tangseng-<set>-<00..24>.png。
 * 另有单帧 pray（合十，沿用 v3）用于 extract 语义。
 *
 * v6 起帧数 / 画布尺寸 / 攻击模组全部由 `core/Characters.ts` 的注册表提供，
 * 本文件不再出现「25」「tangseng」这类硬编码 —— 加角色只改注册表。
 * 三类来源的差别（唐僧是 trim 帧、三个徒弟是固定画布帧）见注册表文件头。
 */
const PRAY_PATH = `${PRAY_BASE}/spriteFrame`;
/** 单帧兜底：无背光的 idle，供旧包 / 缺帧场景使用 */
const ART_FALLBACK_PATH = 'art/tangseng/spriteFrame';
/**
 * 真图多久没到位就放出矢量版兜底（游戏秒）。
 * 进关前 `Preloader.avatar()` 已经把 idle 首帧预热过，正常情况 1~2 帧内就接管，
 * 这个计时只是「资源彻底坏了」时的保险 —— 时间给太短会误判慢网，太长则人一直不出现。
 */
const NO_ART_SECONDS = 1.0;
/** 施法时序统一从 ThemeTokens.BattleLayout 读取；idle 仍按视频原速呼吸 */
const CAST_SECONDS = BattleLayout.castSeconds;
const IDLE_FPS = BattleLayout.idleFps;

/**
 * 悟空待机（v37）：24fps 全序列帧，关掉程序化 bob/arm。
 *
 * 抖动根因在「切帧环节」，不在素材也不在播放层：
 * 源视频镜头固定、脚底逐帧 0px 漂移，真实有效节奏约 24fps（60fps 时基里
 * 144/240 对是重复帧）。旧帧按 6fps 抽取，把约 4 帧的姿态变化压进相邻两帧，
 * 相邻帧变化被放大约 3.5 倍 → 播放时看起来像上下抖。
 * 已用 24fps 重抽为 95 帧，帧间变化回到原视频水平；播放帧率同步用 IDLE_FPS_WUKONG。
 * 序列帧自带呼吸，程序化 bob/arm 必须归零，否则又会叠加出双重起伏。
 *
 * 历史弯路：v36 用「只播 10~13 四帧 + 3fps」压抖动 → 动画被砍到几乎不动。
 */
const IDLE_FPS_WUKONG = 24;
const IDLE_WUKONG_NO_PROCEDURAL = true;
// walk 不再用固定 fps：序列是「原地踏步」抽帧，固定播放会让身体从脚下滑走
//（用户反馈「飘」）。改为位移驱动，见 tick 中 walk 分支与 walkStridePx 注释。

/**
 * v5.1 序列帧画布 240×240（源文件），Cocos 导入后按 alpha 自动 trim 成角色 bbox
 * （idle 约 115×218）。关键修复：绝不能用 CUSTOM 把 trim 后的 115×218 硬拉成 62×62
 * 正方形——宽高比 0.53→1.0 会让角色横向拉宽近 2 倍（用户反馈「显胖」的真正根因，
 * 与缩放无关）。改用 SizeMode.ORIGINAL 按 trim 原尺寸显示，再用固定 scale 等比缩放，
 * 所有帧共用一个 scale，比例自然、切帧不跳变。
 *
 * 浮空修复：v5 归一化已把脚底放到 trim bbox 底边，故锚点 y=0 让脚底对齐节点原点。
 * （之前写成 228/240=0.95 是错的：Cocos 锚点 y 从底部算，0.95 是头顶，导致整图沉入地下。）
 */
const ART_TARGET_H = 90;                          // 角色显示高度（ArtLayer 局部，经 root 0.85 后约 76.5 设计像素；v5.2 按用户要求 60×1.5）
/**
 * 缩放基准：**帧内角色本体高**，不是画布高，也不是当前帧的 bbox 高。
 *
 * v5 时这里写死 218，并在首帧用 `ART_TARGET_H / h`（h = 该帧 bbox 高）复算 ——
 * 那是一颗定时炸弹：bbox 含武器，举棍的帧 bbox 高一变，整张图就跟着缩。
 * 换角色后尤其致命（three 徒弟的画布/包络各不相同，实测同一角色 idle 与 atk 差 36%）。
 * v6 起 `artK` 只在构造时按注册表的 `bodyH` 算一次，之后**任何帧都不再改它**。
 */
const ART_BASE_H = 218;                           // 唐僧 idle 的本体高（兼容旧值，实际取注册表）
// 横向收窄系数（只压宽度，不动高度）已提到 `core/Characters.ts` 的 `ART_SLIM_X`，
// 因为大厅 `LobbyHero` 也必须用同一个值 —— 否则同一个角色在大厅比战场横向胖 11%，
// 悟空的「偏胖」就是这么来的。要更瘦改 core 里那一个常量即可，两边同时生效。
const FOOT_ANCHOR = 0;                            // 锚点 y=0 = contentSize 底边；脚底另由 clip.pad 抬上来
// playerYOf 把逻辑坐标抬高 playerRadius=16（战斗逻辑需要），root 整体缩放 k=0.85×bodyScale，
// 故视觉层本地下移 playerRadius/k，经 root 缩放后正好抵消，脚底贴回地板线。
// v38h：旧版写死 -16/0.85，忽略 bodyScale；箱体关卡 bodyScale=0.58 时补偿只到 16×0.85×0.58≈9.3，
// 玩家脚底比地板线高约 6.7px，而小兵贴 groundYOf 地板线 → 两者水平不一致（用户截图反馈）。
// 改为按真实 root 缩放动态计算，大厅(bodyScale=1)与战斗(0.58)都精确贴地。
const footOffsetOf = (bodyScale: number): number =>
  -BattleLayout.playerRadius / (AvatarLayout.scale * bodyScale);

/**
 * 走路步幅的最终取值：DEV 的 `?wstride=` → 角色自己的 `walk.stridePx` → 全局默认。
 *
 * 调参流程（不用改代码）：预览地址后面加 `?wstride=5`、`?wstride=4`、`?wstride=6`…
 * 数值小 = 每前进更少像素就换一帧 = 步频更快、脚更贴地；数值大 = 步频慢、看着更飘。
 * 试出满意的数之后写进 `config/charAnim.json` 的 `walk.stridePx`（管理台保存会保留该字段），
 * 再生成一次 Characters.generated.ts 即可对所有平台生效。
 */
function resolveWalkStride(walk: Clip): number {
  const fromQ = DEV ? devStrideOverride() : 0;
  if (fromQ > 0) return fromQ;
  const own = walk.stridePx ?? 0;
  return own > 0 ? own : BattleLayout.walkStridePx;
}

/** 读一次预览页 URL 上的 wstride；读不到 / 非法值返回 0 */
function devStrideOverride(): number {
  try {
    const q = (globalThis as { location?: { search?: string } }).location?.search ?? '';
    if (!q) return 0;
    const v = Number(new URLSearchParams(q).get('wstride'));
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

export type AvatarMode = 'idle' | 'walk' | 'climb' | 'cast' | 'search' | 'extract' | 'hurt';

function part(parent: Node, name: string, paint: (g: Graphics) => void): Node {
  const n = new Node(name);
  n.setParent(parent);
  const t = n.addComponent(UITransform);
  t.setContentSize(AvatarLayout.width, AvatarLayout.height);
  t.setAnchorPoint(0.5, 0.5);
  paint(n.addComponent(Graphics));
  return n;
}

function disc(g: Graphics, cx: number, cy: number, r: number, fill: string, stroke?: string, lw = 1): void {
  g.circle(cx, cy, r);
  g.fillColor = hexColor(fill);
  g.fill();
  if (stroke) {
    g.strokeColor = hexColor(stroke);
    g.lineWidth = lw;
    g.stroke();
  }
}

function ring(g: Graphics, cx: number, cy: number, r: number, stroke: string, lw: number): void {
  g.circle(cx, cy, r);
  g.strokeColor = hexColor(stroke);
  g.lineWidth = lw;
  g.stroke();
}

function quad(g: Graphics, pts: number[][], fill: string, stroke?: string, lw = 1): void {
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.close();
  g.fillColor = hexColor(fill);
  g.fill();
  if (stroke) {
    g.strokeColor = hexColor(stroke);
    g.lineWidth = lw;
    g.stroke();
  }
}

function round(g: Graphics, x: number, y: number, w: number, h: number, r: number,
  fill: string, stroke?: string, lw = 1): void {
  g.roundRect(x, y, w, h, r);
  g.fillColor = hexColor(fill);
  g.fill();
  if (stroke) {
    g.strokeColor = hexColor(stroke);
    g.lineWidth = lw;
    g.stroke();
  }
}

function segment(g: Graphics, x1: number, y1: number, x2: number, y2: number,
  stroke: string, lw: number): void {
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.strokeColor = hexColor(stroke);
  g.lineWidth = lw;
  g.stroke();
}

export class PlayerAvatar {
  readonly node: Node;
  private body: Node;
  private armPivot: Node;
  private staffPivot: Node;
  private footL: Node;
  private footR: Node;
  private hurtVeil: Node;
  /** v2 立绘层（透明 PNG SpriteFrame），加载成功后取代矢量层 */
  private artLayer: Node;
  private artSprite: Sprite;
  /** 所有 Graphics 部件节点；立绘就绪后统一隐藏 */
  private vectorNodes: Node[] = [];
  /** root 下除 ArtLayer 外的顶层矢量节点（含无 Graphics 的容器），整层隐藏用 */
  private vectorRoots: Node[] = [];
  private artReady = false;
  private artFailed = false;
  /** 矢量回退层是否已经被放出来（真图超时或彻底失败才会置真） */
  private vectorRevealed = false;
  /** 建出来之后等了多久还没拿到第一张真图（游戏秒） */
  private noArtT = 0;
  /** 角色定义（注册表），决定帧数 / 画布 / 攻击模组 / 缩放基准 */
  readonly def: CharDef;
  /**
   * 当前立绘的等比缩放系数 = ART_TARGET_H / def.bodyH。
   * **只在构造时算一次**，之后任何帧都不再改 —— 这是「攻击帧角色突然缩小」的根治。
   */
  private artK = ART_TARGET_H / ART_BASE_H;
  /**
   * 当前帧用于缩放的系数：默认 = artK；clip 配了 contentH（人物实际像素高）时
   * = ART_TARGET_H / contentH，避免宽画布动作（atk4 画布 225 高、内容仅约 181）
   * 用画布高把人整体放大，导致动作间人物忽大忽小。
   */
  private frameArtK = this.artK;
  /**
   * 当前帧的画布锚定补偿（像素，尚未乘 artK）：只有 X。
   * · frameDxPx = bbox 中心相对画布中心的右偏量（只有唐僧的 trim 帧需要）；
   * · frameDyPx 恒为 0 —— Y 交给锚点与 clip.pad，见 useFrame 注释。
   * 由 useFrame 写入，tick 的呼吸 squash 也用它，保证两边算的是同一套补偿。
   */
  private frameDxPx = 0;
  private frameDyPx = 0;
  /** v37c 自检日志：上次打印的片段名，避免每帧刷屏 */
  private lastLogSeq = '';
  /** v38：SpriteFrame 若仍被 Cocos 自动裁边，按「片段+裁后尺寸」只告警一次 */
  private trimWarned = new Set<string>();
  /** 当前片段脚底到画布底边的像素（打包帧 8，唐僧 trim 帧 0），由 useFrame 写入 */
  private footPadPx = 0;
  /** 本角色全部片段，按 seq 索引；帧数组按需分配成 clip.count 长 */
  private readonly clips = new Map<string, Clip>();
  private readonly frames = new Map<string, (SpriteFrame | null)[]>();
  private prayFrame: SpriteFrame | null = null;
  private fallbackFrame: SpriteFrame | null = null;
  private loadedFrames = 0;
  private frameIndex = 0;
  private frameName = 'idle-00';
  /** idle 播放游标（游戏时间累加，不受 JS 帧率影响）；攻击走进度映射，不需要游标 */
  private cursorIdle = 0;
  /**
   * walk 播放游标：位移驱动，不再按固定时间空转。
   * 每前进 walkStridePx 世界像素推进 1 帧 —— 速度越快步频越高，停下脚也停。
   * 身体 bob/sway/swing 与切帧共用同一 gaitPhase，避免「脚在踏、身体按另一个节拍晃」。
   */
  private cursorWalk = 0;
  private gaitPhase = 0;
  /**
   * 本角色的步幅（世界像素 / 动画帧）。取值优先级：
   *   DEV 的 URL 参数 `?wstride=4.2` → 该角色 `walk.stridePx` → 全局 `BattleLayout.walkStridePx`。
   * 数值越小步频越快、脚越“贴地”；越大越慢越飘。调定后写进 config/charAnim.json。
   */
  private readonly stridePx: number;
  /** 上一帧世界坐标，用于算本帧实际位移（首次 tick 只记不算，避免闪帧） */
  private lastPlayerX = 0;
  private lastPlayerY = 0;
  private hasLastPos = false;
  /** 本击选中的攻击模组下标；每次 castT 上升沿轮换一套（多套攻击才有区别） */
  private atkCycle = 0;
  private atkIdx = 0;
  /** 上一帧 castT 是否在生效，用于识别「新的一击」 */
  private castWasOn = false;
  private t = 0;
  private facing = 1;
  /** 已消费到第几次命中；上升沿才翻面，换局 seq 归零时不当成新命中 */
  private lastAttackSeq = 0;
  private lastHp = 100;
  private hurtT = 0;
  /** 持续掉血是每帧几分之一，不能每帧都把染红时间重置成满值（那就会一直红） */
  private hurtAccum = 0;
  private hurtFlashCd = 0;
  private mode: AvatarMode = 'idle';
  /**
   * 整体身体缩放（在 AvatarLayout.scale 之上再乘一次）。
   * 箱体关卡「一间房 = 一屏」时镜头会拉到 3.5 倍，角色按原尺寸会占满半间屋，
   * 由 BattleScene 调小到与房间高度相称的比例。
   */
  bodyScale = 1;

  /**
   * @param charId 出战角色；缺省取大厅里选中的那一位（`HeroSelect`）
   */
  constructor(parent: Node, x: number, y: number, charId: CharId = HeroSelect.id) {
    this.def = charDef(charId);
    this.artK = ART_TARGET_H / this.def.bodyH;
    this.stridePx = resolveWalkStride(this.def.walk);
    // 片段登记：idle / walk / 攻击若干套，按 seq 建索引
    for (const c of [this.def.idle, this.def.walk, ...this.def.attacks]) {
      this.clips.set(c.seq, c);
      this.frames.set(c.seq, new Array(c.count).fill(null));
    }

    const root = new Node('Player');
    root.setParent(parent);
    root.addComponent(UITransform).setContentSize(AvatarLayout.width, AvatarLayout.height);
    root.setPosition(x, y, 0);
    this.node = root;

    // 背光：半透明淡金光晕（不洗白帽子与脸）+ 静态双环，放在最底层
    part(root, 'HaloFill', g => {
      g.circle(0, 76, 30);
      g.fillColor = new Color(201, 162, 39, 48);
      g.fill();
    });
    part(root, 'HaloOuter', g => ring(g, 0, 76, 30, Avatar.gold, 3));
    part(root, 'HaloInner', g => ring(g, 0, 76, 26, Avatar.goldSoft, 1.5));

    // 身体容器：呼吸、前倾都作用在这里，脚与锡杖独立
    const body = new Node('AvatarBody');
    body.setParent(root);
    body.addComponent(UITransform).setContentSize(AvatarLayout.width, AvatarLayout.height);
    this.body = body;

    part(body, 'InnerRobe', g => round(g, -13, 8, 26, 62, 4, Avatar.inner, Avatar.gold, 1.5));
    part(body, 'Robe', g => quad(g, [
      [-17, 70], [17, 70], [24, 8], [-24, 8]
    ], Avatar.robe, Avatar.gold, 2));
    part(body, 'RobeLines', g => {
      segment(g, -17, 52, 21, 52, Avatar.robeLight, 2);
      segment(g, -21, 28, 22, 28, Avatar.robeLight, 2);
      segment(g, 0, 70, 0, 8, Avatar.gold, 1);
    });
    part(body, 'Beads', g => {
      disc(g, 2, 62, 1.8, Avatar.gold);
      disc(g, 6, 58, 1.8, Avatar.gold);
      disc(g, 10, 54, 1.8, Avatar.gold);
      disc(g, 14, 50, 1.8, Avatar.gold);
    });

    // 头面：侧视单眼 / 鼻尖 / 唇线
    part(body, 'HeadFace', g => disc(g, 0, 86, 13, Avatar.skin, Avatar.ink, 1.5));
    part(body, 'HeadNose', g => quad(g, [[12, 88], [18, 85], [12, 82]], Avatar.skin, Avatar.ink, 1));
    part(body, 'HeadEye', g => disc(g, 7, 89, 1.6, Avatar.ink));
    part(body, 'HeadMouth', g => segment(g, 5, 81, 11, 80, Hex.cinnabarInk, 1.2));

    // 毗卢帽：墨青帽身 + 泥金帽箍 + 顶珠
    part(body, 'HatBody', g => quad(g, [
      [-14, 98], [14, 98], [11, 110], [-11, 110]
    ], Avatar.ink2, Avatar.gold, 2.5));
    part(body, 'HatBand', g => round(g, -15, 96, 30, 4, 1, Avatar.gold));
    part(body, 'HatPearl', g => disc(g, 0, 113, 3, Avatar.gold));

    // 手臂：以肩为轴旋转，搜索 / 攀梯 / 合十都靠这个 pivot
    const arm = new Node('ArmPivot');
    arm.setParent(body);
    arm.addComponent(UITransform).setContentSize(AvatarLayout.width, AvatarLayout.height);
    arm.setPosition(12, 64, 0);
    this.armPivot = arm;
    part(arm, 'ArmSleeve', g => segment(g, 0, 0, 10, -20, Avatar.robe, 7));
    part(arm, 'ArmHand', g => disc(g, 11, -22, 4, Avatar.skin, Avatar.ink, 1));

    // 九环锡杖：独立 pivot，行走轻晃
    const staff = new Node('StaffPivot');
    staff.setParent(root);
    staff.addComponent(UITransform).setContentSize(AvatarLayout.width, AvatarLayout.height);
    this.staffPivot = staff;
    part(staff, 'StaffPole', g => segment(g, 24, 2, 24, 104, Avatar.gold, 3.5));
    part(staff, 'StaffRings', g => {
      ring(g, 24, 106, 5, Avatar.gold, 2);
      ring(g, 18, 110, 4, Avatar.gold, 2);
      ring(g, 30, 110, 4, Avatar.gold, 2);
    });

    this.footL = part(root, 'FootL', g => round(g, -14, 0, 13, 9, 4, Avatar.ink2, Avatar.gold, 1));
    this.footR = part(root, 'FootR', g => round(g, 1, 0, 13, 9, 4, Avatar.ink2, Avatar.gold, 1));

    // 受击闪红：半透明罩，默认关闭
    this.hurtVeil = part(root, 'HurtVeil', g => {
      g.circle(0, 54, 34);
      g.fillColor = new Color(226, 75, 74, 110);
      g.fill();
    });
    this.hurtVeil.active = false;

    // ── v5.1 序列帧立绘层 ────────────────────────────────────────────
    // 尺寸走 CUSTOM + 每帧显式 setContentSize：
    // 3.8 的 Sprite.SizeMode 只有 CUSTOM / TRIMMED / RAW，此前写的 ORIGINAL 是 undefined，
    // 赋值后 sizeMode 落空，节点一直保持 100×100 的默认尺寸 → 115×218 的立绘被横向拉宽，
    // 这才是「人物显胖」的真正根因。现在尺寸由注册表（打包帧）或 spriteFrame（trim 帧）决定。
    // 锚点 (0.5, 0)：钉在 contentSize 底边；脚底到画布底边还有 clip.pad 像素，由 useFrame 抬上来。
    const artLayer = new Node('ArtLayer');
    artLayer.setParent(root);
    const artUt = artLayer.addComponent(UITransform);
    artUt.setAnchorPoint(0.5, FOOT_ANCHOR);
    // 脚底贴地补偿：抵消 playerYOf 的 playerRadius 抬高（经 root 缩放后，按真实 bodyScale）
    artLayer.setPosition(0, footOffsetOf(this.bodyScale), 0);
    // 等比缩放到目标高度（所有帧统一，不会切帧跳变 / 拉宽），横向再收 10% 显瘦
    artLayer.setScale(this.artK * ART_SLIM_X, this.artK, 1);
    const artSprite = artLayer.addComponent(Sprite);
    artSprite.sizeMode = Sprite.SizeMode.CUSTOM;
    artSprite.type = Sprite.Type.SIMPLE;
    artLayer.active = false;
    this.artLayer = artLayer;
    this.artSprite = artSprite;

    // 收集矢量回退层（所有含 Graphics 的后代，含 HurtVeil）
    const collect = (n: Node): void => {
      if (n !== artLayer && n.getComponent(Graphics)) this.vectorNodes.push(n);
      for (const c of n.children) collect(c);
    };
    collect(root);
    // 顶层容器（AvatarBody / StaffPivot）自身没有 Graphics，但必须一并隐藏，
    // 否则虽无可见绘制，仍会参与 UI 遍历与合批判断。
    this.vectorRoots = root.children.filter(c => c !== artLayer);

    // 先藏起来：这一帧矢量版**不许露面**，等真图接管（见文件头的兼容策略）。
    // 以前不藏，玩家进关第一眼就是那个红袍黄圈的占位人，图一到再「变脸」。
    this.hideVector();

    // 异步换装：6 帧逐个载入，idle 一到就立刻接管；全部失败才退回矢量版
    this.loadArt();

    this.apply(0, 0, -8, 0, 0);
  }

  get currentMode(): AvatarMode { return this.mode; }
  get gameTime(): number { return this.t; }
  get faceDir(): number { return this.facing; }
  /** v3：立绘是否已接管主视觉（CDP 验证与后续资源热更用） */
  get isArtReady(): boolean { return this.artReady; }
  get isArtFailed(): boolean { return this.artFailed; }
  get artNode(): Node { return this.artLayer; }
  get artFrame(): SpriteFrame | null { return this.artSprite.spriteFrame; }
  get vectorPartCount(): number { return this.vectorNodes.length; }
  /** 当前帧名（idle-00..24 / walk-00..24 / cast-00..24 / pray） */
  get currentFrame(): string { return this.frameName; }
  get currentFrameIndex(): number { return this.frameIndex; }
  get frameCount(): number { return this.loadedFrames; }

  /** 整套序列异步载入：idle 首帧到位即接管；全缺时退回单帧，最后才是矢量版 */
  private loadArt(): void {
    const id = this.def.id;
    // ① 先同步吃下预热过的帧。这些图已经在内存里，但 `resources.load` 的回调仍然是
    //    异步的 —— 少这一步，`activate()` 至少要晚一帧，那一帧主角是个隐形人。
    //    （进关过场里已经跑过 `Preloader.avatar()`，正常流程这里必然命中。）
    const warmed = Preloader.avatarFrames();
    if (warmed.size) {
      this.clips.forEach(clip => {
        const arr = this.frames.get(clip.seq)!;
        for (let i = 0; i < clip.count; i++) {
          const sf = warmed.get(framePath(id, clip.seq, i));
          if (!sf) continue;
          arr[i] = sf;
          this.loadedFrames++;
        }
      });
      const pray = warmed.get(PRAY_BASE);
      if (pray) this.prayFrame = pray;
      this.activate();      // 同帧接管：这一帧画出来的就是真图
    }

    // ② 剩下没预热到的（冷缓存首进 / 预热失败 / 其余几百帧）照旧异步补
    let pending = this.def.pray ? 1 : 0;   // 合十帧那一发（只有唐僧有）
    this.clips.forEach(clip => {
      const arr = this.frames.get(clip.seq)!;
      for (let i = 0; i < clip.count; i++) if (!arr[i]) pending++;
    });
    let done = 0;
    const finish = (): void => {
      // 组件已经没了就别再往上兜底：兜底会再发一轮 resources.load，
      // 而每一个回调又都要判一次存活，纯粹是给销毁后的自己找麻烦。
      if (!this.node || !this.node.isValid) return;
      done++;
      if (done === pending && this.loadedFrames === 0) this.loadFallback();
    };
    if (!pending) { this.loadFallback(); return; }

    this.clips.forEach(clip => {
      const arr = this.frames.get(clip.seq)!;
      for (let i = 0; i < clip.count; i++) {
        const idx = i;
        if (arr[idx]) continue;   // 预热已填，不必再发一次
        resources.load(`${framePath(id, clip.seq, idx)}/spriteFrame`,
          SpriteFrame, (err, sf) => {
            // 存活判断写 `!this.node` 而不是 `!this.node.isValid`：节点销毁后
            // 组件里的 node 引用可能已被置 null，读 `.isValid` 直接抛 TypeError（大厅换人时踩过）。
            if (!err && sf && this.node && this.node.isValid) {
              arr[idx] = sf;
              this.loadedFrames++;
              if (clip.seq === this.def.idle.seq && idx === 0) this.activate();
            }
            finish();
          });
      }
    });
    if (!this.def.pray) return;
    resources.load(PRAY_PATH, SpriteFrame, (err, sf) => {
      if (!err && sf && this.node) this.prayFrame = sf;
      finish();
    });
  }

  private loadFallback(): void {
    resources.load(ART_FALLBACK_PATH, SpriteFrame, (err, sf) => {
      // 同上：先判 `!this.node`，再问 `isValid`
      if (err || !sf || !this.node || !this.node.isValid) {
        // 连单图兜底都没有：这时候必须把矢量版放出来，否则主角是个隐形人
        this.artFailed = true;
        this.revealVector();
        return;
      }
      this.fallbackFrame = sf;
      this.activate(sf);
    });
  }

  /** 藏起矢量回退层（真图接管后调用；建出来时也先藏一次） */
  private hideVector(): void {
    for (const n of this.vectorRoots) if (n && n.isValid) n.active = false;
  }

  /**
   * 放出矢量回退层：只在「真图超时」或「单图兜底也失败」时调用。
   * 受击罩单独复原 —— 它跟着 hurtT 走，不能跟其他部件一起无条件打开。
   */
  private revealVector(): void {
    if (this.vectorRevealed || this.artReady) return;
    this.vectorRevealed = true;
    for (const n of this.vectorRoots) if (n && n.isValid) n.active = true;
    if (this.hurtVeil && this.hurtVeil.isValid) this.hurtVeil.active = this.hurtT > 0;
  }

  private activate(first?: SpriteFrame): void {
    if (this.artReady) return;
    const idle = this.def.idle;
    const idleArr = this.frames.get(idle.seq)!;
    const sf = first || idleArr[0] || this.anyFrame();
    if (!sf) return;
    this.useFrame(sf, idle, 0);
    this.artReady = true;
    this.artLayer.active = true;
    // v37c 自检：真图接管时打印本角色实际缩放基准，便于确认运行时是否加载了最新配置。
    // 若 Console 看不到这条 [PlayerAvatar][v37c]，说明跑的是旧构建 / 未重新导入脚本。
    console.log(`[PlayerAvatar][v37c] ${this.def.id} 真图接管：artK=${this.artK.toFixed(4)} ` +
      `bodyH=${this.def.bodyH} contentH=${idle.contentH ?? '无'} ` +
      `canvas=${idle.w}x${idle.h} bodyScale=${this.bodyScale.toFixed(3)}`);
    this.hideVector();
  }

  /** 任取一张已到手的帧（用于「idle 没到但别的到了」时先出个人形） */
  private anyFrame(): SpriteFrame | null {
    for (const arr of this.frames.values()) {
      for (const sf of arr) if (sf) return sf;
    }
    return this.fallbackFrame;
  }

  /**
   * 换一帧立绘：设节点尺寸、等比缩放、并按片段类型补脚底留白与横向偏心。
   *
   * ⚠️ 尺寸不能问 `sf.rect`：帧一旦被自动打进图集，`rect` 就变成**图集内绝对坐标**
   * （几百上千），拿它算尺寸/补偿会把人物甩出屏幕（大厅已经踩过一次）。
   * 打包帧的尺寸直接来自注册表（写死的画布宽高），只有唐僧那些 trim 帧才被迫问 rect。
   *
   * ⚠️ 为什么唐僧要补 X（用户反馈「帧之间错位、一直在漂移」）：
   * 他是 trimType=auto 导入的，**每帧的 rect 是按各自轮廓裁出来的 bbox**，锚点钉在
   * bbox 底边中心，袍摆一摆、锡杖一挥，bbox 就左右平移（实测 bbox 中心：idle 2px、
   * walk 4px、cast **14px**），人物跟着帧滑。偏心量取 `FrameRect` 的实测表。
   * 三个徒弟的帧是固定画布，实测九个片段水平居中偏差 < 0.5px，`dxTable` 不设即 0。
   *
   * ⚠️ Y 一律不逐帧补：锚点 (0.5, 0) 钉在 contentSize 底边，脚底靠 `clip.pad` 一次性抬起。
   * 逐帧补 Y 会把 1px 的真实位移放大成上下猛跳。
   */
  private useFrame(sf: SpriteFrame, clip: Clip, idx: number): void {
    this.artSprite.spriteFrame = sf;
    const ut = this.artLayer.getComponent(UITransform);
    if (!ut) return;
    const w = clip.w > 0 ? clip.w
      : ((sf.rect && sf.rect.width) || (sf.originalSize && sf.originalSize.width) || 240);
    const h = clip.h > 0 ? clip.h
      : ((sf.rect && sf.rect.height) || (sf.originalSize && sf.originalSize.height) || 240);
    // v38 自检：固定画布帧一旦被 Cocos 自动裁边，CUSTOM 尺寸会把裁后图再拉伸一次，
    // 同一动作里就会出现「大小帧切换」。meta 已统一改 trimType=none；这里运行时兜底告警，
    // 只要 Console 出现这条，就说明编辑器还在用旧导入缓存，需要刷新资源 / 重开编辑器。
    if (this.def.id === 'wukong' && clip.w > 0) {
      const rw = (sf.rect && sf.rect.width) || w;
      const rh = (sf.rect && sf.rect.height) || h;
      if (Math.abs(rw - w) > 0.5 || Math.abs(rh - h) > 0.5) {
        const key = `${clip.seq}:${rw}x${rh}`;
        if (!this.trimWarned.has(key)) {
          this.trimWarned.add(key);
          console.warn(`[PlayerAvatar][v38] ${clip.seq} 帧仍被裁边：rect=${rw}x${rh}，` +
            `期望=${w}x${h}。请在 Cocos 刷新 assets/resources/art/frames/wukong-*.png.meta`);
        }
      }
    }
    ut.setContentSize(w, h);
    // v37c 自检：悟空每次换帧打印画布/缩放，确认运行时是否稳定（每秒最多几条）。
    if (this.def.id === 'wukong' && clip.seq !== this.lastLogSeq) {
      this.lastLogSeq = clip.seq;
      console.log(`[PlayerAvatar][v37c] wukong 切片段 ${clip.seq}：canvas=${w}x${h} ` +
        `pad=${clip.pad} contentH=${clip.contentH ?? '无'} frameArtK=${this.artK.toFixed(4)}`);
    }
    this.footPadPx = clip.pad;
    // 人物显示高度按「内容高」归一：contentH 存在时用它，否则沿用固定 artK。
    // 这样 atk4 那种为横向挥棒撑大的宽画布不会把人整体放大（v37 大小不一致修复）。
    this.frameArtK = clip.contentH && clip.contentH > 0
      ? ART_TARGET_H / clip.contentH
      : this.artK;
    // 只记像素量，真正写 position 交给 placeArt —— tick 的呼吸 squash 会改 sy，
    // 若这里直接写死位置，下一帧就会被覆盖回 0。
    this.frameDxPx = clip.dxTable ? frameCenterDx(clip.seq, idx) : 0;
    this.frameDyPx = 0;
    this.placeArt(0);
  }

  /**
   * 立绘层位置的唯一出口：横向偏心 + 脚底留白 + 呼吸起伏，全部按当前 scale 换算。
   * 以前 useFrame 与 apply 里各写一遍，squash 改了 sy 就把位置覆盖回去，这次收成一处。
   */
  private placeArt(bob: number): void {
    // v37c：悟空缩放恒定为单一值，彻底杜绝「本体动作中忽大忽小」。
    // 之前 walk 的 squash(±1.2%) 与 frameArtK 按 clip 变化叠加，
    // 在不同动作/帧切换时会产生可见的大小跳变。人物比例由序列帧本身表达，
    // 播放层只做统一缩放。其他角色保留原有 squash 行为。
    const isWukong = this.def.id === 'wukong';
    const squash = (!isWukong && this.mode === 'walk')
      ? 1 + Math.sin(this.gaitPhase / this.def.walk.count * Math.PI * 2) * 0.012 : 1;
    const baseK = isWukong ? this.artK : this.frameArtK;
    const sx = baseK * ART_SLIM_X;
    const sy = baseK * squash;
    this.artLayer.setScale(sx, sy, 1);
    this.artLayer.setPosition(
      this.frameDxPx * sx,
      footOffsetOf(this.bodyScale) - this.footPadPx * sy + bob * 0.85 + this.frameDyPx * sy,
      0);
  }

  /** 只在帧真的变化时写 spriteFrame，避免每帧触发 UI 重绘 */
  private setFrame(clip: Clip, idx: number): void {
    if (!this.artReady) return;
    const i = this.frameAt(clip, idx);
    // 布局必须和「实际拿到的这张图」配套：本片段这一帧没到时会退到 idle 首帧，
    // 如果仍按攻击片段的 416×225 画布去套一张 161×180 的待机图，人会被横向拉扁。
    let lay = clip;
    let j = i;
    let sf = this.frames.get(clip.seq)![i];
    if (!sf) {
      lay = this.def.idle;
      j = 0;
      sf = this.frames.get(lay.seq)![0] || this.anyFrame();
    }
    if (!sf) return;
    this.frameIndex = i;
    this.frameName = `${clip.seq}-${String(i).padStart(2, '0')}`;
    if (this.artSprite.spriteFrame !== sf) this.useFrame(sf, lay, j);
  }

  /**
   * 把 i 夹到 [from, to] 播放窗口内，再在片段里找最近的有效帧（先向后、再向前），
   * 保证部分资源加载失败时仍能连续播放而不卡死在某帧。
   */
  private frameAt(clip: Clip, i: number): number {
    const { from, to } = clipRange(clip);
    const n = to - from + 1;
    const k = from + ((i - from) % n + n) % n;
    const arr = this.frames.get(clip.seq)!;
    if (arr[k]) return k;
    for (let d = 1; d < n; d++) {
      if (arr[from + ((k - from + d) % n)]) return from + ((k - from + d) % n);
      if (arr[from + ((k - from - d + n * 2) % n)]) return from + ((k - from - d + n * 2) % n);
    }
    return k;
  }

  /**
   * idle 播放计划：所有角色都播完整序列帧。
   * 悟空关掉程序化 bob/arm——序列帧自带呼吸，再叠正弦就是抖动的来源（见常量处 v37 注释）。
   */
  private idlePlan(): { from: number; count: number; fps: number; bob: number; arm: number } {
    // 播放帧率按片段读：密集素材（72/95/96 帧）用全局 6fps 播会变成十几秒慢放。
    const own = this.def.idle.fps && this.def.idle.fps > 0 ? this.def.idle.fps : 0;
    const fps = own > 0
      ? own
      : (this.def.id === 'wukong' ? IDLE_FPS_WUKONG : IDLE_FPS);
    const full: { from: number; count: number; fps: number; bob: number; arm: number } =
      { from: 0, count: this.def.idle.count, fps, bob: 1.2, arm: 3 };
    /**
     * 素材自带呼吸时**必须**关掉程序化正弦，否则两条不同周期的上下运动叠加，
     * 会周期性互相抵消/放大 —— 看起来就是「一阵一阵地抖」，而大厅（只播帧、
     * 没有这一层）反而是平稳的，同一个角色两处表现不一致。
     *
     * 判据用「配置里有没有写 fps」而不是「fps ≥ 24」：八戒这版素材按 18fps 抽，
     * 帧密度和 24fps 版一样够，用帧率当判据会在换采样率时重新打开起伏。
     */
    if (own > 0 && IDLE_WUKONG_NO_PROCEDURAL) {
      full.bob = 0;
      full.arm = 0;
    }
    return full;
  }

  /** 状态 → 帧序列。所有游标由 tick 的游戏时间驱动，时停时 tick 早退，天然冻结。 */
  private pickFrame(mode: AvatarMode, s: BattleState): void {
    const idle = this.def.idle;
    const walk = this.def.walk;
    switch (mode) {
      case 'walk':
      case 'climb':
        // 游标在 tick 中按 dt 累加，这里仅取用
        this.setFrame(walk, Math.floor(this.cursorWalk));
        break;
      case 'cast': {
        const atk = this.def.attacks[this.atkIdx];
        if (atk) {
          // castT 从 CAST_SECONDS 递减到 0；p=0 起手 → p=1 收势，
          // 映射到该攻击模组的**播放窗口**（不是整个 32 帧片段，见 Clip.from/to 注释）
          const p = 1 - Math.min(1, Math.max(0, (s.castT || 0) / CAST_SECONDS));
          const { from, to } = clipRange(atk);
          this.setFrame(atk, from + Math.round(p * (to - from)));
        } else {
          // 没有攻击素材的角色：待机帧 + 前倾顶肩，姿态由 tick 里 cast 分支的 lean 给。
          // 这是**兜底**，不是正式表现 —— 素材到位后在注册表 attacks 里加一条即可
          // （沙僧就是这么补上的：原来是这条兜底，加了 shaseng-atk1 之后自动走真动作）。
          this.setFrame(idle, 0);
        }
        break;
      }
      case 'extract': {
        // 合十：只有唐僧有 pray 帧，其余角色停在 idle 首帧（撤离动作交给 UI 表现）
        if (this.def.pray && this.prayFrame && this.node.isValid) {
          if (this.artSprite.spriteFrame !== this.prayFrame) {
            this.useFrame(this.prayFrame, { ...idle, seq: 'pray', w: 0, h: 0, pad: 0, dxTable: false }, 0);
          }
          this.frameIndex = 0;
          this.frameName = 'pray';
        } else {
          this.setFrame(idle, 0);
        }
        break;
      }
      case 'search':
        // 停留搜刮：定妆图姿态，用 idle 序列第 0 帧（视频基准姿态即定妆图）
        this.setFrame(idle, 0);
        break;
      default: {
        const plan = this.idlePlan();
        this.setFrame(idle, plan.from + Math.floor(this.cursorIdle) % plan.count);
        break;
      }
    }
  }

  /** 由 BattleScene.update(dt) 调用，dt 已是游戏时间（含倍速、时停前置早退） */
  tick(dt: number, s: BattleState): void {
    if (isBattleFrozen(s)) return;
    this.t += dt;
    // 真图还没到位：计时兜底。走游戏时间，时停时不推进，和全局时停语义一致
    if (!this.artReady && !this.vectorRevealed) {
      this.noArtT += dt;
      if (this.noArtT >= NO_ART_SECONDS) this.revealVector();
    }
    // idle 按原视频帧率（6fps）播完整序列；悟空已关掉程序化 bob/arm，只靠帧内呼吸。
    // walk 改为位移驱动。时停时本函数早退，所有游标都冻结。
    const idlePlan = this.idlePlan();
    this.cursorIdle = (this.cursorIdle + dt * idlePlan.fps) % idlePlan.count;

    // ── 位移驱动步态 ────────────────────────────────────────────────
    // walk 是「原地踏步」视频抽帧：固定 6fps 时，一个 23 帧循环（3.83s）身体
    // 会平移 210*3.83≈805px（近 9 个身位），脚原地踏、人滑走 —— 用户反馈的「飘」。
    // 改成每前进 walkStridePx 世界像素才推进 1 帧：步频 = 速度 / 步幅，
    // 于是「移动速度提高 → 动作帧自动变快」，停下时位移为 0、脚自然停住。
    //
    // v39：步幅从「全局常数」改为「片段可覆盖」。四套走路素材的步频不同
    // （一个循环 23~25 帧、脚下行程 18~28px），共用 7px 时后出的角色会重新变飘。
    // 取值优先级：DEV 的 ?wstride= → 该角色 walk.stridePx → 全局 walkStridePx。
    const px = s.player.x, py = s.player.y;
    if (this.hasLastPos) {
      const dx = px - this.lastPlayerX;
      const dy = py - this.lastPlayerY;
      // 水平为主；垂直（爬梯）折算 0.35，斜向移动不会让步频翻倍
      const traveled = Math.abs(dx) + Math.abs(dy) * 0.35;
      // 单帧推进上限：防止复活 / 场景切换 / 极端倍速造成瞬移把动画转飞
      const step = Math.min(traveled / this.stridePx,
        BattleLayout.walkFpsMax * dt);
      this.gaitPhase = (this.gaitPhase + step) % this.def.walk.count;
      this.cursorWalk = this.gaitPhase;
    }
    this.lastPlayerX = px;
    this.lastPlayerY = py;
    this.hasLastPos = true;
    if (this.hurtT > 0) this.hurtT = Math.max(0, this.hurtT - dt);
    if (this.hurtFlashCd > 0) this.hurtFlashCd = Math.max(0, this.hurtFlashCd - dt);
    // 小兵伤害是按 dt 连续扣的，hp 每帧都在掉。累计到一次「像样的命中」才闪一次，
    // 并且两次闪之间留冷却 —— 受到攻击时才变红，但不会长红 / 高频闪。
    if (s.hp < this.lastHp) this.hurtAccum += this.lastHp - s.hp;
    this.lastHp = s.hp;
    if (this.hurtAccum >= 5 && this.hurtFlashCd <= 0) {
      this.hurtAccum = 0;
      this.hurtFlashCd = 0.9;
      this.hurtT = AvatarLayout.hurtSeconds;
    }

    const moving = Math.abs(s.moveAxis.x) > AvatarLayout.moveDead;
    if (moving) this.facing = s.moveAxis.x > 0 ? 1 : -1;
    // 人在梯上时朝向按梯段走向，不按摇杆/攻击目标 —— 否则斜梯上会变成「倒着走」
    if ((s.ladderId !== null || s.climbDir !== 0) && s.faceHint) this.facing = s.faceHint > 0 ? 1 : -1;
    /**
     * 攻击时朝向目标，不跟摇杆走。站桩时 moveAxis=0 不会自己翻面；边走边打时
     * 如果按摇杆朝向，人往右走、怪在左边还是要朝右边挥。整个 cast 窗口都锁在目标侧，
     * 挥完再交回摇杆（否则同一击里每帧来回翻）。根节点 x 缩放会连带翻转挥杖帧里的斩击。
     */
    const onLadder = s.ladderId !== null || s.climbDir !== 0;
    const newHit = s.attackSeq > this.lastAttackSeq;
    this.lastAttackSeq = s.attackSeq;
    /**
     * 攻击转身只在**地面**生效，且目标必须贴到 faceFollowRange 内。
     * 左右都有小怪时，远处那只（技能命中/另一侧的近战）也会改 attackFace，
     * 原来每 0.45s 轮换目标，人就左右来回翻面 —— 梯上还会覆盖 faceHint 变成倒着走。
     */
    const nearHit = Number.isFinite(s.attackFaceX)
      && Math.abs((s.attackFaceX as number) - s.player.x) <= BattleLayout.faceFollowRange;
    if (!onLadder && nearHit && s.attackFace && ((s.castT || 0) > 0 || (!moving && newHit))) {
      this.facing = s.attackFace > 0 ? 1 : -1;
    }

    // 新的一击：换下一套攻击模组（只有一套时恒为 0，多套时轮播，肉眼看得出差别）
    const casting = (s.castT || 0) > 0;
    if (casting && !this.castWasOn) {
      const n = this.def.attacks.length;
      this.atkIdx = n ? this.atkCycle % n : 0;
      this.atkCycle++;
    }
    this.castWasOn = casting;

    let mode: AvatarMode = 'idle';
    if (s.climbDir !== 0) mode = 'climb';
    else if (s.searching) mode = 'search';
    else if (s.phase === 'extracting') mode = 'extract';
    else if (moving) mode = 'walk';
    // v5.2：受击只染红、不打断动作；攻击动作压过受击，玩家边挨打边挥杖
    if (this.hurtT > 0) mode = 'hurt';
    if ((s.castT || 0) > 0) mode = 'cast';
    this.mode = mode;

    let bob = 0, lean = 0, arm = -8, sway = 0, swing = 0;
    switch (mode) {
      case 'walk': {
        // 相位与切帧同源：一整个 walk 循环 = def.walk.count 帧 = 2π。
        // 身体起伏严格跟着脚步走，停下时 gaitPhase 不动，身体也不再空晃。
        const w = this.gaitPhase / this.def.walk.count * Math.PI * 2;
        // 已有真实迈步帧，整体浮动减半，避免双重动画显得发飘
        bob = Math.sin(w * 2) * 0.8;
        swing = Math.sin(w) * 7;
        sway = Math.sin(w) * 1.5;
        arm = -8 - Math.sin(w) * 8;
        break;
      }
      case 'cast':
        // 序列帧自带举械/挥械，整体只给极少前倾，让帧自己说话。
        // 没有攻击素材的角色多给一档：顶肩靠这个前倾读出来。
        lean = this.def.attacks.length ? -2 : -7;
        arm = -30;
        break;
      case 'climb': {
        // 爬梯同样复用 walk 帧序列，相位也走 gaitPhase（垂直位移已按 0.35 折算进 traveled）
        const c = this.gaitPhase / this.def.walk.count * Math.PI * 2;
        bob = Math.sin(c) * 1.2;
        swing = Math.sin(c) * 5;
        arm = -38 + Math.sin(c) * 20;
        break;
      }
      case 'search':
        lean = -9; arm = -52; bob = Math.sin(this.t * 3) * 0.5;
        break;
      case 'extract':
        arm = -72; bob = Math.sin(this.t * 1.5) * 0.8;
        break;
      case 'hurt':
        bob = Math.sin(this.t * 60) * 2;
        break;
      default: {
        const plan = this.idlePlan();
        bob = Math.sin(this.t * AvatarLayout.idleCycle) * plan.bob;
        arm = -8 + Math.sin(this.t * AvatarLayout.idleCycle) * plan.arm;
        break;
      }
    }
    this.apply(bob, lean, arm, sway, swing);
    this.pickFrame(mode, s);   // 序列帧切帧：全部走游戏 dt，时停已早退
    if (this.artReady) {
      // 立绘版受击用 Sprite.color 染红，不再用矢量圆盘罩（避免盖住人物）
      this.artSprite.color = this.hurtT > 0
        ? new Color(255, 148, 138, 255)
        : new Color(255, 255, 255, 255);
    }
    // 受击罩只在「矢量版真的在显示」时才开：真图接管后帧内自带染红，
    // 而回退层被藏着的时候单独开它，会在半空里飘一团红。
    this.hurtVeil.active = this.vectorRevealed && !this.artReady && this.hurtT > 0;
  }

  private apply(bob: number, lean: number, arm: number, sway: number, swing: number): void {
    const k = AvatarLayout.scale * this.bodyScale;
    this.node.setScale(this.facing * k, k, 1);
    this.body.setPosition(0, bob, 0);
    this.body.angle = lean;
    this.armPivot.angle = arm;
    this.staffPivot.angle = sway;
    this.footL.setPosition(swing, Math.max(0, swing) * 0.25, 0);
    this.footR.setPosition(-swing, Math.max(0, -swing) * 0.25, 0);

    if (this.artReady) {
      // 位置与缩放的写入收口到 placeArt：以前这里和 useFrame 各写一遍，
      // 呼吸 squash 改了 sy 又把位置覆盖回去，是「人物沉到地下 / 跟着帧漂」的来回拉锯点。
      // 现在只在 placeArt 一处算，scale 与 position 永远同源。
      // 朝向翻转由 root 的 x 缩放统一作用到子节点，无需额外处理。
      this.placeArt(bob);
      this.artLayer.angle = lean * 0.35 + sway * 0.32;
    }
  }

  /**
   * 遮挡系统（v39）：视觉脚底点在关卡 world 节点坐标系里的位置。
   *
   * ⚠️ 主角**不能**直接用 node.position.y 当脚底：
   *   playerYOf() 的语义是「逻辑碰撞中心」= 地板线 + playerRadius(16)，
   *   root 又是 0.85×bodyScale 缩放，所以视觉脚底靠 artLayer 的局部位移
   *   footOffsetOf(bodyScale) 往下拉回来。二者相乘恰好等于 -playerRadius：
   *       footOffsetOf(k) × (AvatarLayout.scale × bodyScale) = -playerRadius
   *   因此世界空间里的脚底 = node 原点 - playerRadius，与 bodyScale 无关（大厅/战斗通用）。
   *
   * bob（呼吸起伏）与 lean（前倾）属于动作表现，不参与排序 —— 否则主角每帧
   * 呼吸都会让遮挡顺序抖动。
   */
  getSortFootPoint(world: Node, out?: Vec3): Vec3 {
    return footPointOf(world, this.node, BattleLayout.playerRadius, out);
  }
}
