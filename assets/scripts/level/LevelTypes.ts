/**
 * 关卡数据契约（gengking.level/v1）
 * ---------------------------------------------------------------------------
 * 这份接口与「关卡搭建平台.html v6.0」导出的 JSON **逐字段对应**。
 * 唯一真源在搭建平台：编辑器里看到什么，这里就是什么。
 *
 * 设计原则：
 *   1. 只用数字和字符串，不存对象引用 —— 才能直接 JSON.stringify / 存档 / 走流程；
 *   2. 几何口径集中在 box，所有层共用；层只描述「这一层怎么摆」，不重复几何；
 *   3. widths 导出的是**已解析的实际宽度**（跟随默认宽的房间也写死成数字），
 *      Cocos 侧不需要再实现一遍「跟随默认宽」的逻辑，直接读就行；
 *   4. theme 存的是完整色板 + 材质 key：换美术资源只改 key，关卡数据一个字不动。
 */

/** 单个事件点类型 */
export type LevelEntityType = 'spawn' | 'exit' | 'chest' | 'enemy' | 'ad' | 'portal' | 'spot' | 'npc';

/** 旧字段，仅为兼容老存档保留；现在朝向由 pos 决定 */
export type StairDir = 'auto' | 'L' | 'R';

/**
 * 楼梯靠哪面墙 —— 这是 v6.3 之后唯一的楼梯位置控制。
 *   left  贴左墙，向右爬（梯子左face 与内墙面齐平）
 *   right 贴右墙，向左爬
 *   mid   水平居中，但整体贴住后墙（也就是从正面看「里面那道墙」）
 * 三种位置都贴后墙，梯顶从上层楼板的洞口穿出。
 */
export type StairPos = 'left' | 'mid' | 'right';

/**
 * 门洞顶部样式（每道门可以单独设）。
 *   flat 平顶：洞口矩形 + 一道水平的门楣线（历史默认，绝大多数墙都是这个）
 *   arch 圆弧顶：顶部是半圆拱，起拱线 = 门楣净高 − 半个洞宽
 * 只影响渲染，不影响通行判定（通行只用到洞宽和洞高）。
 */
export type DoorStyle = 'flat' | 'arch';

/** 箱体几何口径：四层楼共用一套，改这里等于改整个箱体的比例 */
export interface LevelBox {
  /** 口径版本，用来判断旧存档需不需要迁移（当前 'gengking.box/v6.8'） */
  rule: string;
  /** 基准房间宽（px），被 widthPinned=true 的房间覆盖 */
  roomWidth: number;
  /** 纵深 = 45° 斜边长度 = 墙面在屏幕上的视觉宽度 */
  depth: number;
  /** 墙体沿 x 的真实厚度；只在 z=1 前端面露出一道端面 */
  wallThickness: number;
  /** 楼板厚度 = 楼层之间那条板 */
  plateThickness: number;
  /** 单层基准层高；每层还能再乘 stretch */
  layerHeight: number;
  /** 楼梯默认宽度（px）；stairs[].width 为空时用它 */
  stairWidth: number;
  /** 楼梯默认级数 */
  stairSteps: number;
}

/** 一层楼的摆法 */
export interface LevelLayer {
  /** 从 0 开始，等于数组下标，冗余存一份方便日志排查 */
  index: number;
  /** 这一层有几个房间（0 表示这层空着，不参与渲染） */
  count: number;
  /** 纵向拉伸，1 = 标准层高 */
  stretch: number;
  /** 整层左右平移（px），可为负 */
  offset: number;
  /** 每间房的实际宽度（已解析，长度 = count） */
  widths: number[];
  /** 哪几间是「单独指定宽度」，只用于编辑器回显，运行时不关心 */
  widthPinned: boolean[];
  /** 每道墙是否开门，长度 = count + 1，从左（外墙）到右；内墙默认 true */
  doors: boolean[];
  /**
   * 每道墙门洞的**可见宽度**（屏幕 px），长度 = count + 1，与 doors 一一对应。
   * 0 / 缺失 = 用默认宽度（跟着 box 口径现算：min(depth − 8, max(0.8·depth, depth − wallThickness + 6))）。
   *
   * 为什么不写死默认值：默认宽度依赖 depth 和 wallThickness，换箱体口径就得跟着变；
   * 存 0 当「跟随」，编辑器里也是这个约定（输入框留空 = 跟随默认）。
   *
   * 注意宽度和「居中度」是互换的：门洞画在 xF 面上，可见宽度比 (depth − wallThickness)
   * 每多 2px，洞口中心就比人物中线偏 1px。要让门更宽，人就会稍微偏一点，反之亦然。
   */
  doorWidths?: number[];
  /**
   * 每道墙门洞的**净高**（屏幕 px，从地面到门楣下沿），长度 = count + 1。
   * 0 / 缺失 = 跟随默认值 `min(88, 墙可见高 − 24)`，也就是「跟角色身高走」。
   *
   * 上限由墙本身决定（不能高过墙顶），超出会被夹住而不是报错 ——
   * 平台上调大了也不会把墙挖穿。
   */
  doorHeights?: number[];
  /**
   * 每道墙门的**样式**，长度 = count + 1。
   *   'flat'（缺省）= 平顶：洞口是矩形，门楣一道横线；
   *   'arch'        = 圆弧顶：洞口顶部是半圆拱，起拱线 = 门楣高 − 半个洞宽。
   * 拱太窄（洞宽 < 16px）时自动退回平顶，免得画成一个看不出弧的小疙瘩。
   */
  doorStyles?: DoorStyle[];
  /** 本层总宽 = widths 之和 */
  totalWidth: number;
}

/** 一段楼梯：从下层某间爬到上层某间 */
export interface LevelStair {
  fromLayer: number;
  fromRoom: number;
  /** 上屋顶段为 -1（屋顶不是真实楼层） */
  toLayer: number;
  /** 上屋顶段为 -1 */
  toRoom: number;
  /** true = 这段爬到屋顶（v6.8 起每关固定一段，撤离点就在屋顶） */
  toRoof: boolean;
  dir: StairDir;
  pos: StairPos;
  /** 梯宽（屏幕 px），约等于一个人；缺省用 30 */
  width: number;
  /** 级数：层高 ÷ 级数 = 踏面高 */
  steps: number;
  /**
   * 横向微调（世界像素，正 = 往右）。v47 引入。
   *
   * 公式能保证梯子不挡墙、不压楼下的洞口，但**底图是 AI 重绘的**，
   * 梯子画在房间里的哪个位置逐关都不一样，实机就会看到「画出来的梯子和贴图里的梯子错位」。
   * 这里推几像素让两者重合；梯子和楼板洞口一起位移。
   */
  dx?: number;
  /**
   * 贴素材爬升折线：相对梯脚 (xBottom,yBottom) 的 [dx,dy] 偏移点。
   * 底图里 AI 画的楼梯和箱体几何常常不是一条斜率，折线让角色贴着画出来的踏面走。
   */
  artPath?: number[][];
}

/** 事件点：在某个房间的地面某个位置放一个东西 */
export interface LevelEntity {
  type: LevelEntityType;
  layer: number;
  room: number;
  /** 沿房间宽 0→1（房内左沿到右沿） */
  u: number;
  /** 沿纵深 0→1（后墙到前沿） */
  v: number;
  /** true = 站在屋面板上（y 取本层净高），撤离点用 */
  onRoof: boolean;
  /** spot 专用：true = 动作点（打坐 / 诵经，需要读条），false = 普通搜索点 */
  action?: boolean;
  /** npc 专用：身份（seeker/witness/target/bystander）、名字、走近时显示的台词 */
  role?: string;
  name?: string;
  line?: string;
  label: string;
}

/** 皮肤：换美术资源只动这里 */
export interface LevelTheme {
  /** 预设 id：wood / stone / snow / night */
  id: string;
  /** 完整色板，键名与搭建平台一致（back / ceil / slab / wall / door / step …） */
  colors: Record<string, string>;
  /** 材质 key，Cocos 侧按 key 查贴图；查不到就退回 colors */
  materials: Record<string, string>;
}

/** 一个关卡 = 箱体口径 + 若干层 + 楼梯 + 事件点 + 皮肤 */
export interface LevelData {
  schema: string;
  schemaVersion: number;
  id: string;
  name: string;
  /** 第几难（1~81） */
  chapter: number;
  /** 章内序号 */
  index: number;
  /** 所属分册（1~10），按剧情弧线切分，见平台里的 BOOKS 表 */
  book: { no: number; name: string };
  note: string;
  box: LevelBox;
  layers: LevelLayer[];
  stairs: LevelStair[];
  entities: LevelEntity[];
  theme: LevelTheme;
  /** 整关背景贴图（相对 resources 路径，如 art/box/ch1-01_base.png）；空串=程序化绘制 */
  artBase: string;
  /** 底图在搭建平台画布里的缩放/偏移，用于把门点换算回 Cocos 世界坐标 */
  artFit?: LevelArtFit;
  /** 用户逐扇标定的贴图门：pts 为相对底图的归一化四角点，tex 为门纹理路径 */
  artDoors: LevelArtDoor[];
  /** 逐房间贴图：key 为 '层:间'，value 为 resources 路径 */
  roomArt: Record<string, string>;
  /**
   * 前景遮挡矩形：底图上「画在角色前面」的柱子区域，每项 [u0, v0, u1, v1, layer]。
   *
   * v38k 引入。业界 2D 横版的标准做法叫「前景图层（Foreground Layer）」：
   * 把挡在角色前面的美术单独成一层盖在角色上，遮挡区域等于美术实际区域，
   * 而不是拿几何墙深去猜。这里 uv 是相对底图（0..1，v 向下）的矩形，
   * layer 是楼层索引（与 Terrain.floorLines 同序，0 = 最上层）。
   */
  artFg?: number[][];
  /**
   * 楼体左右边界覆盖：每项 [地形层, x0, x1]，x 是世界坐标（不是 uv）。
   *
   * v45 引入。默认边界由几何墙算（见 LevelTerrain 的 LEFT_INSET / RIGHT_INSET），
   * 但底图是 AI 重绘的，柱子/外墙逐关、逐层都会飘几十像素，公式对不齐。
   * 这里只列「人工改过」的层，没列的层继续走公式 —— 所以老关卡不用迁移。
   * 地形层 1 = 顶层（与 TerrainDef.layer 同口径）。
   */
  walkEdge?: number[][];
}

/**
 * 底图在搭建平台画布里的落位旋钮。
 *
 * 门位 pts 是「相对底图源图 0..1」，而人物走的是 Cocos 世界坐标；中间隔着搭建平台的
 * M=38 留白、±20 世界余量和底图缩放/偏移。老关卡没有这个字段时按 1/0/0 处理。
 */
export interface LevelArtFit {
  scale: number;
  x: number;
  y: number;
}

/** 贴图门（与搭建平台 artDoors 结构一致） */
export interface LevelArtDoor {
  /** 左上→右上→右下→左下，相对底图 0..1 */
  pts: number[][];
  /** 门板纹理 resources 路径 */
  tex: string;
  /** 圆顶拱高占门宽比例（0=平顶） */
  arch?: number;
  /** 开门方向 1/-1（预留，运行时默认关着贴底图） */
  wv?: number;
  swing?: number;
}

/** 整章打包导出（多关卡一个文件） */
export interface ChapterData {
  schema: string;
  schemaVersion: number;
  exportedAt: string;
  levels: LevelData[];
}

export const LEVEL_SCHEMA = 'gengking.level/v1';
export const CHAPTER_SCHEMA = 'gengking.chapter/v1';
export const BOX_RULE = 'gengking.box/v6.8';
