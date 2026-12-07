import { Node } from 'cc';
import { QualityKey } from './ThemeTokens';
import { TerrainDef, TerrainRoom } from './Terrain';
import { GainRecord, SpotRule } from './GameData';

/** 战斗内阶段：探索 → 撤离坚守 → 失败 / 结算 */
export type BattlePhase = 'explore' | 'extracting' | 'failed' | 'settle';
/** supply = 撤离层补给点；每个点的解锁次数与掉落表由「天工阁」配置 */
export type SpotType = 'objective' | 'action' | 'coin' | 'artifact' | 'supply';

export interface Point { x: number; y: number }

/** 房间几何完全由地形模板给出（世界中心坐标），不再有固定左右列 */
export type RoomDef = TerrainRoom;

export interface SpotDef {
  id: string;
  label: string;
  glyph: string;
  x: number;
  y: number;
  layer: number;   // 搜索点所在楼层，只有同层角色能搜
  type: SpotType;
  item?: string;
  value?: number;
  quality?: QualityKey;
  /** 掉落表规则：可解锁次数 / 冷却 / 掉落种类，来自 LootTableStore（可在大厅配置） */
  rule: SpotRule;
}

/**
 * 一难 = 地形模板 + 主题预制件 + layoutSeed + 任务清单 + 掉落表 + 敌人节奏 + 撤离条件。
 * 81 难只换这份配置，不新建地图美术。
 */
export interface TrialRuntime {
  id: number;
  name: string;
  scene: string;
  theme: string;
  seed: number;
  terrain: TerrainDef;     // 本难的非对称大地图
  rooms: RoomDef[];
  spots: SpotDef[];
  required: string[];
  actionName: string;
  extract: Point;
  extractRadius: number;
  extractLayer: number;
  holdSeconds: number;
  doorCost: number;
  hazardEnabled: boolean;
  hazardRate: number;
  waveInterval: number;
  bossName: string;
}

export interface LootItem {
  glyph: string;
  name: string;
  quality: QualityKey;
  value: number;
  required: boolean;
}

export interface Artifact {
  glyph: string;
  name: string;
  level: number;
  damageBonus: number;
}

export interface Enemy {
  id: number;
  x: number;
  y: number;
  layer: number;   // 所在楼层；换层需走到梯子
  hp: number;
  maxHp: number;
  boss: boolean;
  speed: number;
  damage: number;
  node: Node;
  ladderId: number | null;   // 正在使用的梯子，避免跨层途中换梯
  ladderFrom: number;        // 开始爬梯时所在层
  /** 撤离攻坚刷出的围攻怪：伤害由 ExtractSiege 统一结算，死亡不给 Boss 大奖 */
  siege?: boolean;
  /** 围攻精英怪（字标更大更醒目） */
  elite?: boolean;
}

/** 单局全部可变状态；结算只从此处取摘要，服务端可只校验该摘要 */
export interface BattleState {
  phase: BattlePhase;
  paused: boolean;          // UI 暂停：法器 / 行囊 / 结算弹窗打开时由 BattlePopup 置位
  manualPaused: boolean;    // 玩家手动点「暂停」；与 UI 暂停分离，避免关弹窗时误恢复
  suspended: boolean;       // 系统时停：页面隐藏 / 切后台 / 失焦，回复后继续
  hp: number;
  maxHp: number;
  coin: number;
  hazard: number;
  elapsed: number;
  wave: number;
  holdLeft: number;
  unlocked: boolean;
  searching: boolean;
  actionDone: boolean;
  player: Point;
  /** 已弃用：点击寻路的目标点；移动改由虚拟摇杆驱动，保留字段仅为兼容旧引用 */
  target: Point | null;
  /** 摇杆方向，分量范围 [-1,1]，y 向上为正；松杆归零 */
  moveAxis: Point;
  /** 爬梯时给角色朝向的提示（MoveController 按梯段走向写入，PlayerAvatar 优先采用） */
  faceHint?: number;
  climbDir: number;         // 0=未在攀爬（可能停在梯子上）；-1=去更高层；+1=去更低层
  climbCooldown: number;    // 换层完成后的短暂垂直输入冷却（游戏时间秒）
  climbArmed: boolean;      // 垂直输入需「松开再推」才发起下一次换层，防止一直推着连爬/刷提示
  layer: number;            // 角色当前楼层；停在梯子上时 y 保持在梯段中，并非 playerYOf(layer)
  ladderId: number | null;  // 当前正在爬或停留其上的梯子；null 表示站在地板上
  ladderFrom: number;       // 爬梯起始层
  explored: boolean[];      // 房间探索迷雾，随镜头推进逐一点亮
  objectives: string[];
  bag: LootItem[];
  artifacts: Artifact[];
  gains: GainRecord[];          // 每一次解锁的产出，结算带出到乾坤袋 / 披挂 / 符箓
  spotRemaining: number[];      // 每个搜索点还剩几次可解锁（不再是一次性 done）
  spotCooldown: number[];       // 两次解锁之间的冷却（游戏时间秒）
  spotUnlocked: number[];       // 已解锁次数，用来做确定性掷骰 seed
  damageBonus: number;
  enemies: Enemy[];
  atkCd: number;
  /** 施法动作剩余时间（游戏时间秒）：AutoCombat 命中时置起，驱动唐僧挥杖序列帧；
   *  由 BattleScene.update(dt) 递减，全局时停时随 update 早退一起冻结 */
  castT: number;
  /**
   * 最近一次命中的目标在角色哪一侧（+1 右 / −1 左），attackSeq 每次命中 +1。
   * 站桩自动攻击时 moveAxis=0，光靠摇杆翻不了面 —— 后面来怪还会朝前面挥杖。
   * PlayerAvatar 靠 attackSeq 的上升沿把朝向切到目标一侧（见 tick）。
   */
  attackFace: number;
  /** 最近一次命中的目标 x；只有贴近到 faceFollowRange 内才让角色转头 */
  attackFaceX?: number;
  attackSeq: number;
  nextWaveIn: number;
  bossSpawned: boolean;
  lastShown: number;
  reviveCount: number;
  speed: number;
}

export interface BattleResult {
  id: number;
  /** 一局一个幂等键：服务端结算按 runId 去重，断网重传不会重复发放带出物 */
  runId?: string;
  ok: boolean;
  coin: number;
  objectives: string[];
  required: string[];
  actionDone: boolean;
  wave: number;
  elapsed: number;
  items: LootItem[];
  gains: GainRecord[];  // 带出物 → 局外乾坤袋 / 披挂 / 符箓
  terrain: string;      // 本难地形模板名，结算与埋点用
  explored: number;     // 已点亮房间数
  roomCount: number;
}

/**
 * 全局「时停」判定：任一来源暂停，整个战斗世界都必须冻结。
 * 所有 tick、触摸命中、弹窗动作、HUD 计时都走这里，避免各子系统判断不一致。
 */
export function isBattleFrozen(s: BattleState): boolean {
  return s.paused || s.manualPaused || s.suspended
    || s.phase === 'failed' || s.phase === 'settle';
}

export const BattleEvents = {
  START: 'battle:start',
  READY: 'battle:ready',
  RESULT: 'battle:result',
  RETURN: 'battle:return'
} as const;

export function createBattleState(trial: TrialRuntime): BattleState {
  return {
    phase: 'explore',
    paused: false,
    manualPaused: false,
    suspended: false,
    hp: 100,
    maxHp: 100,
    coin: 0,
    hazard: 0,
    elapsed: 0,
    wave: 0,
    holdLeft: trial.holdSeconds,
    unlocked: false,
    searching: false,
    actionDone: false,
    player: { x: trial.terrain.start.x, y: trial.terrain.start.y },
    target: null,
    moveAxis: { x: 0, y: 0 },
    climbDir: 0,
    climbCooldown: 0,
    climbArmed: true,
    layer: trial.terrain.start.layer,
    ladderId: null,
    ladderFrom: trial.terrain.start.layer,
    explored: trial.terrain.rooms.map(() => false),
    objectives: [],
    bag: [],
    artifacts: [],
    gains: [],
    spotRemaining: trial.spots.map(sp => sp.rule.unlockCount),
    spotCooldown: trial.spots.map(() => 0),
    spotUnlocked: trial.spots.map(() => 0),
    damageBonus: 0,
    enemies: [],
    atkCd: 0,
    castT: 0,
    attackFace: 1,
    attackSeq: 0,
    nextWaveIn: 6,
    bossSpawned: false,
    lastShown: 0,
    reviveCount: 0,
    speed: 1
  };
}
