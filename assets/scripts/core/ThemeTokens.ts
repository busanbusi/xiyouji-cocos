import { Color, Graphics } from 'cc';

/**
 * 敦煌经卷风格令牌：全项目唯一的视觉真源。
 * 大厅、战斗 HUD、弹窗、物品格子一律引用这里的颜色与样式，禁止在业务代码里硬编码色值。
 * 原型阶段用 Graphics 纯色绘制，接入正式图集时只需替换 StyleSet 的实现，业务代码不动。
 */
export const Hex = {
  ink: '#152C33',        // 墨青 · 全屏底色
  ink2: '#21434C',       // 石青 · 次级面板
  ink3: '#2E5A63',       // 浅石青 · 描边
  paper: '#EADCB8',      // 经卷黄 · 主面板
  paper2: '#D6C39A',     // 绢帛 · 次级文字
  paper3: '#B9A87E',     // 旧绢 · 分隔线
  cinnabar: '#B4472F',   // 朱砂 · 主按钮 / 匾额（填充用，勿作亮底小字）
  cinnabarInk: '#93331F',// 深朱砂 · 经卷亮底上的小字（对比度 6.18，满足 AA）
  cinnabarLight: '#D36A42',
  gold: '#C9A227',       // 泥金 · 强调 / 盖印
  jade: '#5E9A82',       // 石绿 · 选中态
  text: '#2A2620',       // 墨 · 亮底上的正文
  light: '#F6ECD2',      // 亮字
  muted: '#8C8A73',
  // 战斗层专用（仍由本文件统一维护，业务代码禁止硬编码）
  deep: '#0E2026',       // 地图底色
  floor: '#1B353D',      // 房间地面
  floorLine: '#2C4A52',  // 房间描边
  slotFill: '#F3E8CB',   // 格子底
  blood: '#7A2E24',      // 敌人 / 血条底
  boss: '#5A2218',       // 劫主
  // 迷雾 / 暗角（房间未解锁时的视觉层，全部由游戏 dt 驱动）
  // 雾罩特意比地图底色更亮：深色雾叠在深色地图上只会像「变黑」，看不出雾感
  fog: '#34525C',        // 未探索雾罩 · 灰青
  fogEdge: '#78989E',    // 雾罩描边
  fogBlob: '#A8C6CA',    // 漂移雾团
  fogLabel: '#D6E4E2',   // 雾中提示文字
  sealFog: '#56261E',    // 封印雾 · 朱砂暗调
  sealEdge: '#B4472F',   // 封印纹
  vignette: '#06121A'    // 视口暗角
} as const;

export function hexColor(hex: string): Color {
  const h = hex.replace('#', '');
  return new Color(
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
    255
  );
}

/**
 * 大厅专用：暗黑火焰国风色板（新风格定稿）。
 * 与上方敦煌经卷色板并存——战斗 HUD / 弹窗 / 物品格继续用旧 Hex，
 * 只有 LobbyView 引用本组，换风格互不污染。色值取自高保真原型 :root。
 */
export const LobbyHex = {
  bg0: '#120c0b',        // 夜幕底
  bg1: '#241412',        // 暗红棕
  bg2: '#3a1d16',        // 火光晕
  ember: '#c9612e',      // 炭火
  emberL: '#f0a04b',     // 明火
  gold: '#d9b24c',       // 泥金
  goldD: '#8a6a24',      // 暗金
  goldL: '#f5dd93',      // 亮金
  paper: '#f0e2bf',      // 卷轴
  paperD: '#d8c69a',     // 旧卷
  cinnabar: '#8e2f22',   // 朱砂
  cinnabarL: '#b8452f',  // 亮朱
  ink: '#1a100d',        // 墨底
  light: '#f7ead0',      // 亮字
  muted: '#a68a68'       // 暗字
} as const;

/**
 * 唐僧 2D 角色专用色板：仍由本文件统一维护，业务代码禁止硬编码色值。
 * 正式美术接入后只需把 PlayerAvatar 的 Graphics 部件换成同名 SpriteFrame。
 */
export const Avatar = {
  skin: '#E8C9A0',       // 面色
  robe: '#B4472F',       // 朱砂袈裟
  robeLight: '#D36A42',  // 袈裟衣纹
  inner: '#EADCB8',      // 内袍 · 经卷黄
  ink: '#152C33',        // 毗卢帽 / 僧鞋
  ink2: '#21434C',
  gold: '#C9A227',       // 泥金 · 描边 / 念珠 / 锡环
  goldSoft: '#D9B84A',   // 背光内环
  staff: '#8A6A1E',      // 锡杖杆
  halo: '#EFE2BC',       // 背光底
  jade: '#5E9A82',       // 石绿 · 撤离态
  hurt: '#E24B4A'        // 受击闪色
} as const;

/** 唐僧角色尺寸与动画节拍（设计像素 / 游戏秒，全部由 update(dt) 驱动） */
export const AvatarLayout = {
  width: 56,
  height: 108,
  scale: 0.85,
  idleCycle: 2.2,
  walkCycle: 11,
  climbCycle: 8,
  hurtSeconds: 0.35,
  moveDead: 0.15
} as const;

export const Type = {
  plaqueTitle: 26,
  title: 20,
  body: 14,
  caption: 11,
  button: 20
} as const;

export const Space = {
  unit: 8,
  radius: 8,
  border: 2,
  phoneWidth: 750,
  phoneHeight: 1334,
  touchMin: 88
} as const;

/** 品质分级只换边框颜色与角标，不换格子形状 —— 81 个道具图标复用同一底板 */
export const Quality = {
  common: { border: Hex.paper3, corner: '凡' },
  spirit: { border: Hex.jade, corner: '灵' },
  treasure: { border: Hex.gold, corner: '宝' },
  buddhist: { border: Hex.cinnabar, corner: '佛' }
} as const;
export type QualityKey = keyof typeof Quality;

export interface PanelStyle {
  fill: string;
  border: string;
  lineWidth: number;
  radius: number;
}

/** 按钮与面板共用一套 9-slice 语义：换皮时只改这里 */
export const StyleSet: Record<string, PanelStyle> = {
  plaque: { fill: Hex.paper, border: Hex.cinnabar, lineWidth: 2, radius: 4 },
  buttonPrimary: { fill: Hex.cinnabar, border: Hex.gold, lineWidth: 2, radius: 8 },
  buttonSecondary: { fill: Hex.paper, border: Hex.ink3, lineWidth: 2, radius: 8 },
  buttonGhost: { fill: Hex.ink, border: Hex.paper3, lineWidth: 1, radius: 8 },
  panel: { fill: Hex.paper, border: Hex.cinnabar, lineWidth: 2, radius: 6 },
  slot: { fill: '#F3E8CB', border: Hex.paper3, lineWidth: 1, radius: 4 },
  slotEmpty: { fill: '#E4D6B2', border: Hex.paper3, lineWidth: 1, radius: 4 },
  tab: { fill: Hex.ink2, border: Hex.gold, lineWidth: 2, radius: 6 },
  condition: { fill: Hex.ink2, border: Hex.paper3, lineWidth: 1, radius: 6 },
  // 章回正文：浅经卷底 + 墨字，与大厅原型一致；勿用深底 condition 配 Hex.text
  storyPlate: { fill: '#F1E6C8', border: Hex.gold, lineWidth: 1, radius: 6 },
  miniMap: { fill: '#08161B', border: Hex.gold, lineWidth: 1, radius: 6 },
  // ——— 战斗内 HUD ———
  modalMask: { fill: '#081014', border: '#081014', lineWidth: 0, radius: 0 },
  hudTop: { fill: Hex.ink, border: Hex.ink3, lineWidth: 1, radius: 0 },
  hudBottom: { fill: Hex.ink, border: Hex.ink3, lineWidth: 1, radius: 0 },
  iconButton: { fill: Hex.ink2, border: Hex.paper3, lineWidth: 1, radius: 5 },
  // 撤出战场：和暂停/地图那一排深色小按钮区分开（朱砂描边），迷路时一眼能找到出口
  iconQuit: { fill: '#2A1512', border: Hex.cinnabar, lineWidth: 1, radius: 5 },
  holdPill: { fill: Hex.jade, border: Hex.light, lineWidth: 1, radius: 16 },
  hazard: { fill: Hex.boss, border: Hex.cinnabar, lineWidth: 2, radius: 26 },
  hazardHot: { fill: Hex.cinnabar, border: Hex.gold, lineWidth: 2, radius: 26 },
  hpBack: { fill: Hex.blood, border: Hex.paper3, lineWidth: 1, radius: 7 },
  objective: { fill: Hex.ink2, border: Hex.paper3, lineWidth: 1, radius: 5 },
  objectiveDone: { fill: Hex.ink2, border: Hex.gold, lineWidth: 2, radius: 5 },
  // ——— 战斗内地图（剖面侧视）———
  parallax: { fill: '#0B1A20', border: '#0B1A20', lineWidth: 0, radius: 0 },
  floorLine: { fill: Hex.paper3, border: Hex.floorLine, lineWidth: 1, radius: 1 },
  foreground: { fill: '#0A1418', border: '#0A1418', lineWidth: 0, radius: 0 },
  floor: { fill: Hex.floor, border: Hex.floorLine, lineWidth: 2, radius: 3 },
  floorFog: { fill: '#101F24', border: '#1C333A', lineWidth: 1, radius: 3 },  // 未探索房间迷雾
  floorLocked: { fill: Hex.deep, border: Hex.ink3, lineWidth: 2, radius: 3 },
  door: { fill: Hex.paper3, border: Hex.gold, lineWidth: 1, radius: 3 },
  doorOpen: { fill: Hex.jade, border: Hex.light, lineWidth: 1, radius: 3 },
  spot: { fill: '#3A3218', border: Hex.gold, lineWidth: 2, radius: 18 },
  spotAction: { fill: '#17342C', border: Hex.jade, lineWidth: 2, radius: 18 },
  spotDone: { fill: '#20282A', border: Hex.paper3, lineWidth: 1, radius: 18 },
  extract: { fill: '#17342C', border: Hex.jade, lineWidth: 2, radius: 44 },
  player: { fill: Hex.paper, border: Hex.cinnabar, lineWidth: 2, radius: 16 },
  enemy: { fill: '#3A2320', border: Hex.cinnabar, lineWidth: 1, radius: 13 },
  boss: { fill: Hex.boss, border: Hex.cinnabarLight, lineWidth: 2, radius: 22 },
  artifactSlot: { fill: Hex.ink, border: Hex.ink3, lineWidth: 2, radius: 24 },
  artifactOn: { fill: Hex.ink, border: Hex.gold, lineWidth: 2, radius: 24 }
};

/** 以节点中心为原点绘制圆角面板；所有 UI 节点统一 anchor(0.5, 0.5) */
export function drawPanel(g: Graphics, w: number, h: number, style: PanelStyle): void {
  g.clear();
  g.fillColor = hexColor(style.fill);
  g.strokeColor = hexColor(style.border);
  g.lineWidth = style.lineWidth;
  g.roundRect(-w / 2, -h / 2, w, h, style.radius);
  g.fill();
  g.stroke();
}

/** 圆形节点（搜索点 / 撤离点 / 角色 / 敌人 / 头像）统一绘制入口 */
export function drawCircle(g: Graphics, radius: number, style: PanelStyle): void {
  g.clear();
  g.fillColor = hexColor(style.fill);
  g.strokeColor = hexColor(style.border);
  g.lineWidth = style.lineWidth;
  g.circle(0, 0, radius);
  g.fill();
  g.stroke();
}

/**
 * 2D 正交剖面侧视视口 + 玩法常量（**不含地形几何**）。
 * 地形由 Terrain.ts 从 terrain.json 生成：世界尺寸远大于这里的 viewW/viewH，
 * 镜头跟随主角并按世界边界钳制；房间、梯子、封门、撤离点全部按关卡模板非对称排布。
 * 无透视、无消失线：前后关系只由 L1~L4 图层顺序决定。
 */
export const BattleLayout = {
  canvasW: 750,           // 设计画布宽（= 竖屏物理宽）
  canvasH: 1334,          // 设计画布高（= 竖屏物理高）
  viewW: 750,             // 视口宽（设计像素）
  viewH: 1000,            // 视口高（设计像素）；箱体关卡铺满整屏时改用 canvasH
  cameraZoom: 1.35,       // 镜头拉近系数：一屏只看 viewW/zoom ≈ 556 世界像素，约 1~2 个房间
  /**
   * 箱体关卡取景：一屏横向看到多少「间房」宽（roomWidth + depth 算一间）。
   *
   * 这是调「镜头视角大小」的唯一旋钮 —— 想看得更近就调小，想看得更远就调大：
   *   1.6  = 旧值，一屏约 1.6 间房，三层楼全在画面里、人物偏小；
   *   1.0  = 一间房占满整屏，人物最大，但过门时画面位移最明显；
   *   1.15 = 当前值，按用户框选的取景（横向收窄、纵向仍容得下整栋三层）。
   * 注意纵向是同一个系数：世界整体等比放大，所以视角收窄时上下也会一起收。
   */
  levelViewRooms: 1.15,
  /** 镜头上限（再近就会把一层楼裁掉，且人物像素化明显） */
  levelMaxZoom: 2.1,
  mapCenterY: 60,         // 视口中心在 750×1334 画布中的 y
  playerRadius: 16,
  spotRadius: 22,         // 老地图兜底半径；箱体关卡由 BattleScene 传更小值
  spotHeight: 52,         // 搜索点浮在人物头顶上方（角色显示高约 44）
  searchRange: 12,        // 同层水平可搜距离：必须站在搜索点正下方（v38b 撤回加宽）
  // v38b：靠近可用搜索点时只降低水平速度，帮玩家停稳；
  // 绝不吸附 / 钉位 / 改 player.x 目标值，玩家可以正常走过搜索点。
  spotBrakeRange: 36,     // 距离搜索点 36px 内开始减速
  spotBrakeStrength: 0.55,// 到中心最低降到 45% 速度，不采用 v37b 的 25% + 吸附
  searchVerticalRange: 70,// 搜索点相对玩家脚下的最大高度，防止隔层误触
  // v37e：已移除搜索点磁吸辅助（会把玩家钉死在点上、导致走不动 + 搜索反复启停）
  playerAttackRange: 64,  // 玩家自动攻击触发范围；只有小兵进圈才挥杖
  enemyAttackRange: 50,   // 小兵攻击触发范围；同时也是贴身停步距离（36 时两人身体会叠在一起）
  // 自动攻击目标锁定：新目标要比当前目标近这么多才换。
  // 两侧怪都停在 50px 贴身距离时，微小抖动会让「每帧重选最近」左右横跳，
  // 角色朝向跟着 attackFace 左右翻 —— 梯口和窄道里最明显。
  targetLockHysteresis: 40,
  autoClimbReach: 96,     // 按上下时允许自动走到梯脚的最大距离，超出就提示玩家自己走过去
  // 只有目标贴到这个距离内，攻击才让角色转身；远处的技能命中 / 攻击圈边缘的怪不改朝向。
  // 必须略大于 enemyAttackRange(50)：小怪走到 50px 就停下开打，40 会让贴身怪也永远转不了身。
  faceFollowRange: 56,
  dwellSeconds: 0.6,      // 走到道具下、静止停留多久自动开始解锁（无需点击）
  dwellMoveTol: 2,        // 单帧位移超过该设计像素视为「还在走」，停留计时归零
  playerSpeed: 210,       // 设计像素 / 秒
  climbSpeed: 300,        // 敌人跨层追击速度（保持原有战斗节奏）
  playerClimbSpeed: 200,  // 玩家摇杆爬梯：一层约 620px，约 3 秒走完（放慢，贴近参考图节奏）
  extractRadius: 44,
  doorCost: 60,
  backpackSlots: 15,
  artifactChoices: 2,
  cameraLerp: 6,          // 相机平滑系数，越大越跟手
  miniMapW: 190,
  miniMapH: 138,
  // ——— 浮动虚拟摇杆（设计像素）———
  // 不固定位置：玩家在视口内任意位置按下，底盘就以该点为原点出现；松手收起，
  // 下次在别处按下自动换位置，适配左右手 / 不同握持习惯与屏幕尺寸。
  joystickRadius: 78,     // 可视底盘半径，也是满行程
  joystickKnob: 32,       // 手柄半径
  joystickDead: 0.15,     // 水平死区，防手抖漂移
  joystickClimb: 0.45,    // 垂直分量超过该值才触发自动寻梯换层
  joystickTapSlop: 18,    // 位移超过该值才算「拖动」，否则视为点击交互（搜索/封门/撤离）
  // ——— 角色动作时序 ———
  // walk 序列是「原地踏步」视频抽帧，必须与真实位移绑定，否则脚在原地踏、人却滑走（用户反馈「飘」）。
  // 位移驱动步态：每前进 walkStridePx 世界像素推进 1 帧，实际步频 = 速度 / walkStridePx。
  //   210px/s ÷ 7px/帧 ≈ 30 帧/秒 —— 一个 23 帧循环走 161px，脚跟得上身体，不再滑步。
  //   调小 → 步频更快、步幅更小（小碎步/急行）；调大 → 步频更慢、步幅更大（大步/稳重）。
  // 这也是「提高行走速度 → 动作帧自动变快」的实现：速度翻倍，步频自然翻倍。
  walkStridePx: 7,
  // 步频上限保护：常规提速区间（210→420px/s 对应 30→60 帧/秒）内不截断，
  // 保证「速度翻倍、动作帧也翻倍」；只在极端倍速 / 复活瞬移时兜底防转飞。
  walkFpsMax: 60,
  walkFps: 6,             // 旧固定步频，保留兼容兜底；正常行走已改用位移驱动
  idleFps: 6,             // 待机呼吸序列帧率（与视频原速一致）
  castSeconds: 0.42       // 施法挥杖动作时长（与 AutoCombat 攻击间隔对齐）
} as const;

/**
 * 迷雾 / 暗角参数。
 * 约束：雾团漂移、雾罩淡出、暗角强度全部由战斗 update(dt) 的游戏时间推进，
 * 时停（弹窗 / 手动暂停 / 切后台）时一律静止；禁止 CSS animation / setTimeout。
 */
export const FogConfig = {
  fadeSeconds: 0.5,         // 探索点亮 / 开封门后雾散尽用时
  /**
   * 雾罩不透明度。原值 168 会把整个房间糊成一块深色块，玩家反馈「已解锁的下面
   * 那间房是黑的、什么都看不见」。降到 96：房间结构、门洞、地板都透得出来，
   * 只留一层灰青薄纱表示「还没进去」，搜索点仍然糊得看不清。
   */
  veilAlpha: 96,
  /** 封印雾（撤离层未开封门）同理：原 200 几乎全黑，降到 118 保留朱砂暗示 */
  sealVeilAlpha: 118,
  blobAlpha: 26,            // 单个雾团不透明度
  blobCount: 3,
  driftAmp: 24,             // 雾团漂移幅度（世界像素）
  driftSpeed: 0.45,         // 漂移角速度
  vignetteBase: 0.20,       // 基础暗角
  vignetteUnexplored: 0.22, // 未点亮房间比例贡献（原 0.32，边角会把亮房间也压黑）
  vignetteHazard: 0.18,     // 劫气贡献（0~100）
  vignetteMax: 0.76,
  vignetteRings: 36,        // 同心矩形环层数（填充带互不重叠，层数多才平滑；层数=step 的倒数，别太小）
  vignetteLerp: 3           // 暗角强度平滑系数
} as const;

/**
 * 大厅专用样式集（暗黑火焰国风）。与 StyleSet 并存，仅 LobbyView 引用。
 * 卷轴 / 条件卡用纸底深字，按钮用朱砂金边，底栏用暗棕金边。
 */
export const LobbyStyle: Record<string, PanelStyle> = {
  avatar: { fill: '#f3e6c6', border: LobbyHex.goldD, lineWidth: 3, radius: 6 },
  forge: { fill: '#241412', border: LobbyHex.goldD, lineWidth: 1, radius: 14 },
  scroll: { fill: '#f4e7c6', border: '#9a7434', lineWidth: 2, radius: 3 },
  chapter: { fill: '#9c3826', border: LobbyHex.gold, lineWidth: 1, radius: 2 },
  cond: { fill: '#f0e2bf', border: '#9a7434', lineWidth: 2, radius: 4 },
  depart: { fill: '#a83a28', border: LobbyHex.gold, lineWidth: 2, radius: 8 },
  modeOn: { fill: '#2f6b4f', border: '#5aa37c', lineWidth: 1, radius: 12 },
  modeOff: { fill: '#1e1410', border: '#6b5638', lineWidth: 1, radius: 12 },
  tab: { fill: '#3a1d16', border: '#8a6a24', lineWidth: 1, radius: 6 },
  tabOn: { fill: '#9c3826', border: LobbyHex.goldL, lineWidth: 2, radius: 6 },
  tabBar: { fill: '#140d0a', border: LobbyHex.goldD, lineWidth: 1, radius: 8 },
  dot: { fill: LobbyHex.goldL, border: '#00000000', lineWidth: 0, radius: 99 },
  dotOff: { fill: '#5a4a38', border: '#00000000', lineWidth: 0, radius: 99 }
};

/** 大厅切图素材路径（resources 目录，从 assets/resources 起） */
export const LobbyArt = {
  icons: 'art/lobby/icons/',
  bg: 'art/lobby/bg-fire-mountain',
  /**
   * 大厅动态底图：**直接播用户给的那段 AI 视频抽出来的 24 帧**（480×854、6fps、4 秒无缝循环）。
   * 视频本身就是为大厅做的（静态机位 + 光影/雾/火星/远山四件事在动），抽帧播放 = 像素级还原，
   * 比程序化叠加雾层靠谱得多。24 帧 JPEG 合计约 1.2MB（比原视频 2.8MB 还小），
   * 代价是显存 24×480×854×4 ≈ 39MB —— 觉得重就把帧数减半或降分辨率，见 LobbyBackdrop。
   */
  bgFrame: 'art/lobby/bg-frames/bg',
  /** 动态底图的静态兜底（序列一帧都没到时先铺这张，避免黑屏） */
  bgAltar: 'art/lobby/bg-altar-fire',
  /**
   * 会转的金环（1024×1024，环心在正中，四角武器对称镶嵌）。
   * 底图里那个环是烤进像素的、转不了，所以用户单独生成了一张盖上去；
   * 底图本身也已换成「去掉圆环」的重制视频，旧环不存在，不需要擦除。
   * 位置/裁剪见 LobbyRing.geom()。导入设置必须是 `trimType: none`：
   * 一旦被裁掉透明边，环心就不在节点中心了，转起来会摆。
   */
  ring: 'art/lobby/ring-rot',
  // 大厅主角不再用这张静态立绘：LobbyHero 直接播 art/frames/tangseng-idle-00..24（与战场同一套）。
  // 这张留作图鉴/面板的备用头像，别拿它当大厅主角 —— 造型和场景里的 Q 版不是一个人。
  hero: 'art/lobby/icons/A-01-tangseng-chibi',
  mountain: 'art/lobby/icons/A-08-mountain',
  temple: 'art/lobby/icons/A-07-temple',
  fire: 'art/lobby/icons/A-09-fire',
  array: 'art/lobby/icons/A-14-ritual-array',
  coin: 'art/lobby/icons/A-04-coin-dragon',
  book: 'art/lobby/icons/A-05-scroll-book',
  portal: 'art/lobby/icons/B-08-portal',
  sword: 'art/lobby/icons/B-05-sword-wheel',
  pair: 'art/lobby/icons/B-06-pair',
  incense: 'art/lobby/icons/A-06-incense',
  frame: 'art/lobby/icons/B-12-frame-wood',
  depart: 'art/lobby/icons/B-13-btn-depart',
  /**
   * v56 国风 UI 素材（用户提供的整套截图同款按钮 / 图标）。
   * 背景保持不变，只用这些替换按钮与图标；所有文案按截图 1:1。
   */
  ui: 'art/lobby/ui/',
  uiIcons: {
    fabao: 'art/lobby/ui/ic_fabao',
    shitu: 'art/lobby/ui/ic_shitu',
    cangjing: 'art/lobby/ui/ic_cangjing',
    jiebu: 'art/lobby/ui/ic_jiebu',
    xingnang: 'art/lobby/ui/ic_xingnang',
    zaohua: 'art/lobby/ui/ic_zaohua',
    shilian: 'art/lobby/ui/ic_shilian',
    tongdao: 'art/lobby/ui/ic_tongdao',
    huodong: 'art/lobby/ui/ic_huodong',
    shangcheng: 'art/lobby/ui/ic_shangcheng',
    haoyou: 'art/lobby/ui/ic_haoyou'
  },
  uiBtn: {
    /** v56c：三张原始羊皮纸（保留缺口/卷边/污渍/投影，白底已透明，比例未改） */
    paper0: 'art/lobby/ui/paper0',
    paper1: 'art/lobby/ui/paper1',
    paper2: 'art/lobby/ui/paper2',
    /** v59：五张纸条已按参考图预烘焙成扭曲/卷边/带投影的立体纸片（文字在贴图里） */
    noteWest: 'art/lobby/ui/note_west',
    notePath: 'art/lobby/ui/note_path',
    noteTruth: 'art/lobby/ui/note_truth',
    noteThis: 'art/lobby/ui/note_this',
    noteBreak: 'art/lobby/ui/note_break',
    roundRed: 'art/lobby/ui/round_red',
    bannerRed: 'art/lobby/ui/banner_red',
    /** 章节卷轴：用户给定素材，已去白底与水印 */
    chapterBanner: 'art/lobby/ui/chapter_banner',
    arrowLeft: 'art/lobby/ui/arrow_left',
    arrowRight: 'art/lobby/ui/arrow_right',
    modeNormal: 'art/lobby/ui/mode_normal',
    modeElite: 'art/lobby/ui/mode_elite',
    depart: 'art/lobby/ui/btn_depart',
    start: 'art/lobby/ui/btn_start',
    cardGate: 'art/lobby/ui/card_gate',
    cardCompanion: 'art/lobby/ui/icon_companion',
    cardRelic: 'art/lobby/ui/icon_relic',
    /**
     * v62：三张条件卡**合成一张**素材（用户给定图，已去白底、去水印）。
     * 三片纸各自的倾斜、缺口、叠压关系都烘焙在图里，运行时只贴一次图、不再拼三块 ——
     * 拆开反而要逐个调角度，还调不回原图那张"手摆"的味道。
     */
    cardsTriple: 'art/lobby/ui/cards_triple',
    /** 火星光点（64×64 径向暖光），粒子用；程序生成，无版权顾虑 */
    emberDot: 'art/lobby/ui/ember_dot'
  }
} as const;

export function slotStyle(quality: QualityKey): PanelStyle {
  return { ...StyleSet.slot, border: Quality[quality].border, lineWidth: 2 };
}
