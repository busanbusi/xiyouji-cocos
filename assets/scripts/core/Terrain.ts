import { JsonAsset, resources } from 'cc';
import { BattleLayout } from './ThemeTokens';
import { TrialSpec } from './TrialConfig';

/**
 * 地形真源：assets/resources/config/terrain.json（与根目录 地形模板.json 同步）。
 *
 * 模板坐标是「左上原点 / y 向下 / 房间左上角」，便于策划直接读表；
 * 运行时统一转成 Cocos 的「世界中心原点 / y 向上 / 房间中心」坐标，
 * 因此移动、搜索、战斗子系统全部只认世界坐标，不关心镜头在哪。
 *
 * 视角仍是 2D 正交剖面侧视，但世界尺寸远大于视口：
 * 相机跟随主角并按世界边界钳制，房间随探索逐一点亮。
 */

export const TERRAIN_PATH = 'config/terrain';

export interface RawRoom { x: number; y: number; w: number; h: number; layer: number; name: string }
export interface RawLadder { x: number; from: number; to: number; top: number; bottom: number; gate: boolean }
export interface RawPoint { x: number; layer: number }
export interface RawRect { x: number; y: number; w: number; h: number }

export interface TemplateRaw {
  id: string;
  name: string;
  theme: string;
  desc: string;
  world: { w: number; h: number };
  floors: number[];
  rooms: RawRoom[];
  ladders: RawLadder[];
  gate: { x: number; y: number; w: number; h: number; ladder: number };
  extract: { x: number; y: number; r: number; layer: number };
  start: RawPoint;
  spots: RawPoint[];
  cliffs: RawRect[];
}

export interface TerrainDoc {
  viewport: { w: number; h: number };
  roomHeight: number;
  templates: TemplateRaw[];
  trialTerrain: Record<string, string>;
  themeFallback: Record<string, string>;
}

export interface TerrainRoom {
  id: string;
  name: string;
  x: number;      // 世界中心坐标
  y: number;
  w: number;
  h: number;
  layer: number;
}

export interface TerrainLadder {
  id: number;
  /** 梯段中点的屏幕投影 x（寻梯 / 站立锚点用，不要拿它当爬升终点） */
  x: number;
  from: number;
  to: number;
  yTop: number;
  yBottom: number;
  gate: boolean;
  /**
   * v51：梯段两端的投影 x，供人物沿**可视斜梯**爬升。
   * xBottom = 下层梯脚，xTop = 上层落点。没有这两个字段时退回 x。
   */
  xBottom?: number;
  xTop?: number;
  /**
   * 贴素材的爬升折线（脚底口径，按 y 升序）。没有就用 xBottom→xTop 的直线。
   * AI 重绘的底图里楼梯斜率和箱体几何常常对不上，折线让整个人贴着画出来的踏面走。
   */
  path?: Array<{ x: number; y: number }>;
}

export interface TerrainGate { x: number; y: number; w: number; h: number; ladder: number }

export interface TerrainSpotSlot { x: number; y: number; layer: number }

/** 同层「连通可走区间」：门开着的相邻房间连成一段，关着的各自独立 */
export interface WalkBand {
  layer: number;
  /** 角色站立线口径的世界 x（已含 −STAND_Z·depth 的投影位移） */
  x0: number;
  x1: number;
}

/**
 * 单层「楼体外沿」硬边界（世界 x）。
 *
 * 和 walkBands 的区别：walkBands 表达「哪些房间之间通着」，一道关着的门就是一堵墙；
 * walkLimits 表达「这一层的楼体左右两端到底在哪」。前者可能因为数据缺层 / 层级错位
 * 一段都没有，后者是逐层从箱体几何直接算出来的，任何情况下都在，用来兜底：
 * 只要人在这一层，就绝不可能走到楼体左右外沿之外。
 */
export interface WalkLimit {
  layer: number;
  x0: number;
  x1: number;
}

/** 单局地形运行时数据（Cocos 坐标）；TrialRuntime.terrain 持有它 */
export interface TerrainDef {
  id: string;
  name: string;
  desc: string;
  theme: string;
  worldW: number;
  worldH: number;
  /**
   * 相机可移动范围（含留白）。缺省等于 worldW / worldH。
   * 箱体关卡「一间房 = 一屏」时，为了让最底层 / 最顶层也能按 7:3 取景，
   * 相机会允许走到楼体轮廓之外，看到背景；但角色仍受 worldW 约束，不会走出墙。
   */
  cameraW?: number;
  cameraH?: number;
  floorLines: number[];        // 由高到低，角色脚底 y
  /**
   * 箱体纵深 d（一间房从后墙到最前沿的投影像素）。搭建平台的 v 就是纵深比例，
   * 换算成屏幕偏移要乘它：Δ = (STAND_Z − v)·d。缺省 44（LevelBoxLayout 的默认深度）。
   */
  depth?: number;
  rooms: TerrainRoom[];
  ladders: TerrainLadder[];
  gate: TerrainGate;
  extract: { x: number; y: number; radius: number; layer: number };
  start: { x: number; y: number; layer: number };
  spotSlots: TerrainSpotSlot[];
  /**
   * 敌人出生点（搭建平台「事件点 → 敌人」）。
   * v47 引入：关卡里配了就用它们当刷怪锚点（只取玩家当前所在层的，
   * 没有锚点的那层继续用「玩家两侧随机」的老逻辑，避免整波怪全挤在别层）。
   */
  enemySlots?: TerrainSpotSlot[];
  cliffs: Array<{ x: number; y: number; w: number; h: number }>;
  /**
   * 每层可走区间。箱体关卡「一间房 = 一屏」时，角色必须先被房间卡住 ——
   * 只按 worldW 卡会把「外墙」当空气，人能直接走进楼外的黑背景里。
   */
  walkBands?: WalkBand[];
  /** 每层楼体左右外沿（硬边界，比 walkBands 更不容易失效，见 WalkLimit 注释） */
  walkLimits?: WalkLimit[];
}

/** 配置加载后的全局缓存；GameApp 载入后写入，SceneRouter 进入战斗时读取 */
export const TerrainStore: { doc: TerrainDoc | null } = { doc: null };

export function loadTerrainDoc(): Promise<TerrainDoc> {
  return new Promise((resolve, reject) => {
    resources.load(TERRAIN_PATH, JsonAsset, (err, asset) => {
      if (err || !asset) { reject(err ?? new Error('terrain.json 未找到')); return; }
      const doc = asset.json as TerrainDoc;
      TerrainStore.doc = doc;
      resolve(doc);
    });
  });
}

/** 配置未就绪时的兜底：仍是一张非对称三层大地图，不退回对称全景 */
function fallbackTemplate(): TemplateRaw {
  const W = 1700, H = 2100, floors = [500, 1120, 1740], rh = 250;
  const mk = (x: number, w: number, layer: number, name: string): RawRoom =>
    ({ x, y: floors[layer] - rh, w, h: rh, layer, name });
  return {
    id: 'fallback', name: '兜底 · 寺塔收窄', theme: 'temple', desc: '配置未加载时的兜底大地图',
    world: { w: W, h: H }, floors,
    rooms: [mk(40, 420, 0, '山门'), mk(500, 300, 0, '佛殿'), mk(860, 380, 0, '藏经阁'),
            mk(240, 520, 1, '禅房'), mk(860, 460, 1, '后廊'),
            mk(100, 400, 2, '地宫'), mk(1080, 520, 2, '后山门')],
    ladders: [{ x: 430, from: 0, to: 1, top: floors[0], bottom: floors[1], gate: false },
              { x: 900, from: 1, to: 2, top: floors[1], bottom: floors[2], gate: true }],
    gate: { x: 900, y: (floors[1] + floors[2]) / 2, w: 44, h: 60, ladder: 1 },
    extract: { x: 1320, y: floors[2] - 36, r: 44, layer: 2 },
    start: { x: 160, layer: 0 },
    spots: [{ x: 160, layer: 0 }, { x: 640, layer: 0 }, { x: 420, layer: 1 },
            { x: 1080, layer: 1 }, { x: 320, layer: 0 }, { x: 1080, layer: 1 },
            { x: 280, layer: 2 }, { x: 1240, layer: 2 }],
    cliffs: [{ x: 60, y: 40, w: 220, h: 460 }, { x: 700, y: 20, w: 290, h: 420 }]
  };
}

/** 按难号 / 主题选模板；同一难号永远拿到同一张地形 */
export function pickTemplate(id: number, spec: TrialSpec | null, doc: TerrainDoc | null): TemplateRaw {
  const fallback = fallbackTemplate();
  if (!doc || !doc.templates?.length) return fallback;
  const sample = spec?.samples.find(t => t.id === id);
  const wanted = (sample as unknown as { terrain?: string } | undefined)?.terrain
    ?? doc.trialTerrain?.[String(id)];
  let tpl = doc.templates.find(t => t.id === wanted);
  if (!tpl) {
    const theme = sample?.theme ?? 'temple';
    tpl = doc.templates.find(t => t.id === doc.themeFallback?.[theme]);
  }
  return tpl ?? doc.templates[0] ?? fallback;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 模板坐标 → Cocos 世界坐标；layoutSeed 只微调搜索点，地形骨架保持稳定可复现 */
export function buildTerrain(id: number, spec: TrialSpec | null, doc: TerrainDoc | null): TerrainDef {
  const t = pickTemplate(id, spec, doc);
  const W = t.world.w, H = t.world.h;
  const cx = (x: number): number => x - W / 2;
  const cy = (y: number): number => H / 2 - y;
  const floorLines = t.floors.map(cy);
  const rnd = mulberry32(id * 7919 + 13);

  const rooms: TerrainRoom[] = t.rooms.map((r, i) => ({
    id: `room-${i}`, name: r.name,
    x: cx(r.x + r.w / 2), y: cy(r.y + r.h / 2),
    w: r.w, h: r.h, layer: r.layer
  }));

  const ladders: TerrainLadder[] = t.ladders.map((l, i) => ({
    id: i, x: cx(l.x), from: l.from, to: l.to,
    yTop: cy(l.top), yBottom: cy(l.bottom), gate: l.gate
  }));

  const spotSlots: TerrainSpotSlot[] = t.spots.map(s => ({
    x: cx(s.x) + Math.round((rnd() - 0.5) * 24),
    y: floorLines[s.layer] + BattleLayout.spotHeight,
    layer: s.layer
  }));

  return {
    id: t.id, name: t.name, desc: t.desc, theme: t.theme,
    worldW: W, worldH: H, floorLines,
    rooms, ladders,
    gate: { x: cx(t.gate.x), y: cy(t.gate.y), w: t.gate.w, h: t.gate.h, ladder: t.gate.ladder },
    extract: { x: cx(t.extract.x), y: cy(t.extract.y), radius: t.extract.r, layer: t.extract.layer },
    start: { x: cx(t.start.x), y: floorLines[t.start.layer] + BattleLayout.playerRadius, layer: t.start.layer },
    spotSlots,
    cliffs: t.cliffs.map(c => ({ x: cx(c.x + c.w / 2), y: cy(c.y + c.h / 2), w: c.w, h: c.h }))
  };
}

/** 由点击世界 y 反推楼层：floorLines 由高到低，按地板线区间划分 */
export function layerOfY(t: TerrainDef, y: number): number {
  const f = t.floorLines;
  for (let i = 0; i < f.length - 1; i++) {
    if (y >= f[i]) return i;
  }
  return f.length - 1;
}

/** 玩家碰撞中心 y（脚底再加半个身位），只给玩家自己用 */
export function playerYOf(t: TerrainDef, layer: number): number {
  return t.floorLines[layer] + BattleLayout.playerRadius;
}

/**
 * 小兵 / 分身的贴地 y：直接落在地板线上。
 *
 * 玩家根节点带 playerRadius(16) 的碰撞中心，PlayerAvatar 内部用 ART_FOOT_OFFSET 把这
 * 16px 抵消掉，脚底才贴地；MinionAvatar / CloneAvatar 没有这层抵消，若继续用 playerYOf
 * 会整体悬空 16px。两者与玩家同层同行时，必须用这个地板线口径。
 */
export function groundYOf(t: TerrainDef, layer: number): number {
  const i = Math.max(0, Math.min(t.floorLines.length - 1, layer | 0));
  return t.floorLines[i];
}

/**
 * 找从 fromLayer 朝 dir 方向、离 x 最近的梯子；同层多条梯子时优先近的。
 *
 * 关键：必须比「玩家所在那一层的入口端」，不能比梯段中点 l.x。
 * 斜梯的 xBottom/xTop 相差一整段梯长（几十像素），中点可能离玩家很远，
 * 反而比隔壁房间另一条梯的中点更近 —— 于是下梯时选中了错误的梯子，
 * 人直接瞬移到别的房间（实测 81 关 696 个同层多梯场景里错选 151 个）。
 */
export function ladderFor(t: TerrainDef, from: number, dir: number, x: number): TerrainLadder | null {
  const dest = from + dir;
  let best: TerrainLadder | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  t.ladders.forEach(l => {
    if (!((l.from === from && l.to === dest) || (l.to === from && l.from === dest))) return;
    // 地形层号小 = 高处：l.from 是下层（xBottom），l.to 是上层（xTop）
    const entryX = l.from === from ? (l.xBottom ?? l.x) : (l.xTop ?? l.x);
    const d = Math.abs(entryX - x);
    if (d < bestD) { bestD = d; best = l; }
  });
  return best;
}

/**
 * 梯子（楼梯）在高度 y 处的投影 x。
 *
 * 斜梯（pos=left/right）两端 x 不同，按高度线性插值；直梯（pos=mid）两端相同，
 * 插值结果就是常数。y 用**脚底口径**（floorLines），不要传带 playerRadius 的碰撞中心。
 *
 * 用途：玩家 / 小兵停在梯子中途时，按自己当前高度取 x，
 * 否则斜梯上的人会被拉回梯段中点，看着像贴在半空。
 */
export function ladderXAt(l: TerrainLadder, y: number): number {
  if (l.path && l.path.length >= 2) {
    const p = l.path;
    if (y <= p[0].y) return p[0].x;
    if (y >= p[p.length - 1].y) return p[p.length - 1].x;
    for (let i = 1; i < p.length; i++) {
      if (y > p[i].y) continue;
      const a = p[i - 1], b = p[i];
      const f = (y - a.y) / Math.max(1e-3, b.y - a.y);
      return a.x + (b.x - a.x) * f;
    }
  }
  const xb = l.xBottom ?? l.x;
  const xt = l.xTop ?? l.x;
  const span = l.yTop - l.yBottom;
  if (!Number.isFinite(span) || Math.abs(span) < 1e-3) return xb;
  const f = Math.max(0, Math.min(1, (y - l.yBottom) / span));
  return xb + (xt - xb) * f;
}

export function clampWorldX(t: TerrainDef, x: number): number {
  return Math.max(-t.worldW / 2 + 24, Math.min(t.worldW / 2 - 24, x));
}

/**
 * 角色横向边界：优先按「本层连通可走区间」卡，没有区间才退回整幅世界边界。
 *
 * 这是箱体关卡的必须项：一间房 = 一屏后，房间两侧就是楼体外墙，
 * 只按 worldW 卡等于让人穿过外墙走到楼外。
 * 区间（walkBands）已经内缩过一个墙厚，所以这里 margin 默认 0。
 *
 * v42：再加一道「楼体外沿」（walkLimits）硬钳制，理由有两条：
 *   ① 底图是照几何重绘的，画出来的外墙常常比几何墙偏里几十像素，
 *      只按几何内缩 16px（半身宽）会让人物压到画出来的墙上、看起来像走出去了；
 *   ② 旧逻辑在「本层一段区间都没有」时会直接退回 clampWorldX（±worldW/2），
 *      那是一整幅地图的边，等于把楼体外墙当空气放行 —— 层级错位时就会出现「能走出楼」。
 * 现在先用外沿钳一次，任何分支都不可能越过楼体左右两端。
 */
export function clampWalkX(t: TerrainDef, layer: number, x: number, margin = 0): number {
  const lim = limitOf(t, layer);
  const bands = t.walkBands;

  /** 最后一道闸：先按本层外沿收，再（如果拿到了）按区间收 */
  const hard = (v: number): number => {
    if (lim) v = Math.max(lim.x0, Math.min(lim.x1, v));
    return lim ? v : clampWorldX(t, v);
  };

  if (!bands || !bands.length) return hard(x);

  // 本层没有区间数据（层级错位 / 老模板地形）时，退回「全部层的区间」一起算，
  // 而不是退回整幅世界边界 —— 宁可卡得偏紧，也不要把人放到楼外
  const same = bands.filter(b => b.layer === layer);
  const pool = same.length ? same : bands;

  let band = pool.find(b => x >= b.x0 - 0.5 && x <= b.x1 + 0.5);
  if (!band) {
    // 落点不在任何区间内（换层瞬间 / 出生点偏移）→ 取最近的一段，别把人卡死在原地
    band = pool.reduce((a, b) =>
      Math.abs((a.x0 + a.x1) / 2 - x) <= Math.abs((b.x0 + b.x1) / 2 - x) ? a : b);
  }
  const lo = band.x0 + margin;
  const hi = band.x1 - margin;
  if (hi <= lo) return hard((band.x0 + band.x1) / 2);
  return hard(Math.max(lo, Math.min(hi, x)));
}

/** 取某一层的外沿；精确层没有就按「离得最近的层」兜底 */
function limitOf(t: TerrainDef, layer: number): WalkLimit | null {
  const ls = t.walkLimits;
  if (!ls || !ls.length) return null;
  const hit = ls.find(l => l.layer === layer);
  if (hit) return hit;
  let best = ls[0];
  for (const l of ls) if (Math.abs(l.layer - layer) < Math.abs(best.layer - layer)) best = l;
  return best;
}
