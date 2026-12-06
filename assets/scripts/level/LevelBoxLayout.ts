/**
 * 箱体几何内核（纯逻辑 · 不 import 'cc'）
 * ===========================================================================
 * 与《关卡搭建平台.html》的 renderSVG() **逐行同源**，只把 y 轴翻成向上
 * （SVG 里 y 向下，Cocos 里 y 向上），所以画出来跟编辑器里看到的一模一样。
 *
 * ⚠ 门洞规则共 4 条，两边必须同步改（2026-11-23 刚对齐过一次）：
 *     默认宽   min(d−8, max(0.8d, d−WT+6))     —— 旧版 studio 还是 0.62d = 21px
 *     纵深位置 以 STAND_Z(0.5) 为轴左右对称    —— 旧版 studio 是 z2=1 贴墙断面
 *     宽度上限 max(8, d−8)                     —— 旧版 studio 是 d−4 = 30px
 *     门高     min(88, (bh−TP)−24)             —— 旧版 studio 是 min(56, bh−30)
 *   当初游戏侧把门从「21×56 贴墙外沿」改成「26×88 居中」时，studio 没跟着改，
 *   平台上的门于是又矮又贴边，被墙面前脸和楼板吃掉大半，看着像「这里没有门」，
 *   而游戏里是个正经大门洞 —— 用户原话「门都不一样，一个有门，一个没门」。
 *   结论：动门的任何一条，两边一起动；改完跑 tools/check_level_sync.py 之前，
 *   先确认 studio 的 4 条和 LevelBoxPainter 的 4 条数值一致。
 *
 * 投影唯一真源：
 *      P(g, x, y, z) = ( g.off + x − z·d ,  g.baseY + y − z·d )
 *   x  沿后墙向右
 *   y  向上（0 = 本层地面后沿线）
 *   z  向观察者（0 = 后墙平面，1 = 最前沿）
 *
 * 之所以把几何单独抽出来（不直接写在渲染器里）：
 *   1. 玩法侧的 TerrainDef（房间矩形 / 梯子 / 撤离点）必须和画面用**同一套**坐标，
 *      否则角色会走在墙缝里；
 *   2. 这份文件能在 node 里跑，导出多边形直接栅格化就能验收，不用开 Cocos。
 */

import type { LevelBox, LevelData, StairPos } from './LevelTypes';

/**
 * 角色站立线在纵深上的位置。玩法（脚底落点）和绘制（判前后遮挡）必须用同一个值，
 * 所以放在几何内核里，由 LevelTerrain 再导出给玩法侧。
 *
 * 现在的取值：**0.5（房间纵深正中）**。人物要「在房间中间走、不靠墙」，z=0.5 就是
 * 地板菱形的中线，这是用户明确要求的。
 *
 * 但光改这一个数是不够的 —— 上一版取 0.25 时人还沿**墙厚中线 bx** 走，
 * 投到墙面 xF 上就要再加 WT/(2d)，于是「门居中」和「人在房间中间」互斥：
 *   取 0.5 → 人投到墙面的 z = 0.75（靠外沿），门只能贴到断面；
 *   取 0.25 → 门才能画在 0.5 正中，但人就站到了房间后半截（用户说「靠墙走」）。
 *
 * 真正的解是换基准平面：让人物沿**墙面 xF** 走，而不是沿墙厚中线 bx 走。
 *   门洞中心 = pj(xF, z=STAND_Z)；人物 = pj(xF, z=STAND_Z) —— 两者恒等。
 *   屏 x 相同、脚底 y 也相同（都落在 baseY − STAND_Z·d）→ 门居中、人也在房间中间。
 *
 * 落到代码：LevelTerrain.standOff 多补一个 WT/2（从 bx 到 xF），其他全部不变。
 * 代价只是人物脚底 y 相对上一版下移 11px（视觉上的「进房间」），横向完全不动。
 */
export const STAND_Z = 0.5;

/* ===========================================================================
 * 纵深规则（唯一入口）
 * ---------------------------------------------------------------------------
 * 2.5D 箱体关卡里「谁在人物前面」只有一个判断依据：物件占的纵深区间
 * [z0, z1] 与人物行走线 STAND_Z 的关系。跨越行走线的物件必须拆成两段，
 * 后段留在底图、前段画在人物之上。
 *
 * v39：以前这条规则散落在 LevelBoxPainter 的 6 处手写比较里
 * （faceX / vEdge / drawZEdge / cut / band / soffit 各一份 if (z < STAND_Z) ...），
 * 改一次 STAND_Z 的语义就要同步改 6 处，且容易出现「一处拆了、另一处没拆」的
 * 半透明缝。现在收敛到这里，painter 只调用、不再自己写比较。
 * =========================================================================== */

/** 物件相对人物行走深度的关系 */
export type DepthRelation = 'back' | 'front' | 'split';

export type DepthRange = readonly [number, number];

export interface DepthSplit {
  /** 需要画在人物下面的纵深区间；没有则为 null */
  back: DepthRange | null;
  /** 需要画在人物上面的纵深区间；没有则为 null */
  front: DepthRange | null;
}

/**
 * 把物件的纵深区间按人物行走线切开。端点反向传入也能正确归一化。
 *
 * 与旧手写写法等价（a<b 时逐项相同），但对反向区间和零厚度物件更稳：
 * z0 === z1 === actorDepth 时两段都为 null，调用方自然什么都不画。
 */
export function splitDepthRange(
  z0: number, z1: number, actorDepth = STAND_Z
): DepthSplit {
  if (!Number.isFinite(z0) || !Number.isFinite(z1) || !Number.isFinite(actorDepth)) {
    throw new RangeError('splitDepthRange 需要有限的纵深值');
  }
  const minZ = Math.min(z0, z1);
  const maxZ = Math.max(z0, z1);
  return {
    back: minZ < actorDepth ? [minZ, Math.min(maxZ, actorDepth)] : null,
    front: maxZ > actorDepth ? [Math.max(minZ, actorDepth), maxZ] : null
  };
}

/**
 * 只判断归属、不生成几何：整件在人物后面 / 前面 / 需要拆。
 * 零厚度且正好落在行走线上的物件返回 'split'，由调用方显式决定归属，
 * 避免「恰好等于 STAND_Z」这种边界值在各个渲染器里各判一套。
 */
export function classifyDepthRange(
  z0: number, z1: number, actorDepth = STAND_Z
): DepthRelation {
  const split = splitDepthRange(z0, z1, actorDepth);
  if (split.back && split.front) return 'split';
  if (split.back) return 'back';
  if (split.front) return 'front';
  return 'split';
}

/** 一层楼解算后的几何 */
export interface LayerGeo {
  /** 在 data.layers 里的下标；屋顶合成层的 userR 为 `顶层下标:roof` 的数字部分 */
  userR: number;
  n: number;
  ws: number[];
  /** 本层净高 */
  bh: number;
  total: number;
  /** 本层左右平移 */
  off: number;
  /** 本层地面后沿线的世界 y（y 向上，底层 = 0） */
  baseY: number;
  /** 楼板跨度（本层 ∪ 下层），绝对 x */
  p0: number;
  p1: number;
  doors: boolean[];
  /** true = 合成出来的屋顶层（不参与房间遍历，只用来挂洞口） */
  roof: boolean;
}

/** 一段楼梯解算后的几何 */
export interface StairGeo {
  /** 在 LevelGeometry.layers 里的下标 */
  layer: number;
  room: number;
  /** true = 上屋顶那段 */
  roof: boolean;
  gL: LayerGeo;
  gU: LayerGeo;
  pos: StairPos;
  N: number;
  sw: number;
  sh: number;
  bh: number;
  run: number;
  /** 爬升方向：left 靠左墙 → +1；right 靠右墙 → −1 */
  du: number;
  /** 梯身低端在房间内的相对 x（相对 gL.off） */
  ux0: number;
  uz0: number;
  wid: number;
  zTop: number;
  zBase: number;
  /** 压到了楼下那段梯子的洞口（真堵路）；渲染器只用来标红 */
  blocked: boolean;
  /** 贴素材的爬升折线（相对梯脚的 [dx,dy]），由 LevelTerrain 转成 ladder.path */
  artPath?: number[][];
  /** 梯身左沿，绝对 x */
  xa: number;
  /** 参与本层墙体排序用的 x */
  sortX: number;
  /** 楼板上开的洞：绝对 x 区间 + z 区间 */
  hole: { a: number; b: number; z0: number; z1: number } | null;
}

export interface LevelGeometry {
  box: LevelBox;
  layers: LayerGeo[];
  stairs: StairGeo[];
  /** 平移到「世界中心原点」用的位移（Cocos 坐标） */
  ox: number;
  oy: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  worldW: number;
  worldH: number;
  /** 最上面那层（画屋顶板用） */
  top: LayerGeo;
}

export interface Pt { x: number; y: number }

/** 投影（唯一真源）。geo 里的位移已经含在 ox / oy 里。 */
export function pj(geo: LevelGeometry, g: LayerGeo, x: number, y: number, z: number): Pt {
  const d = geo.box.depth;
  return { x: g.off + x - z * d + geo.ox, y: g.baseY + y - z * d + geo.oy };
}

/** 投影到「未居中」的局部坐标（算锚点、算距离时用） */
export function pjLocal(geo: LevelGeometry, g: LayerGeo, x: number, y: number, z: number): Pt {
  const d = geo.box.depth;
  return { x: g.off + x - z * d, y: g.baseY + y - z * d };
}

const CLEAR = 6;
/** 洞口只挖梯段顶部这一截（平台段），比例按梯长算 */
const HOLE_K = 0.42;
/** 压完还剩不到一个身位（22px）才算堵死 */
const FREE_MIN = 22;
/** 实体梯段短于这个就别硬塞了，改梯子 */
const SIDE_MIN = 40;

export function buildGeometry(data: LevelData): LevelGeometry {
  const box = data.box;
  const d = box.depth;
  const WT = box.wallThickness;
  const rowsIn = Math.max(1, Math.min(10, data.layers.length));

  /* ---------- 1. 收集非空层 ---------- */
  const L: LayerGeo[] = [];
  let sumH = 0;
  for (let r = 0; r < rowsIn; r++) {
    const src = data.layers[r];
    if (!src) continue;
    const n = Math.max(0, Math.min(10, src.count | 0));
    if (n <= 0) continue;
    const ws = (src.widths || []).slice(0, n);
    while (ws.length < n) ws.push(box.roomWidth);
    const bh = Math.round(box.layerHeight * (src.stretch || 1));
    const total = ws.reduce((a, b) => a + b, 0);
    const doors = (src.doors || []).slice();
    while (doors.length < n + 1) doors.push(doors.length > 0 && doors.length < n);
    L.push({
      userR: r, n, ws, bh, total,
      off: src.offset, baseY: 0,
      p0: 0, p1: 0,
      doors, roof: false
    });
    sumH += bh;
  }
  const nL = L.length;

  const empty = (): LevelGeometry => ({
    box, layers: [], stairs: [], ox: 0, oy: 0,
    minX: 0, maxX: box.roomWidth, minY: -d, maxY: box.layerHeight,
    worldW: box.roomWidth + d * 2, worldH: box.layerHeight + d,
    top: { userR: 0, n: 0, ws: [], bh: 0, total: 0, off: 0, baseY: 0, p0: 0, p1: 0, doors: [], roof: true }
  });
  if (!nL) return empty();

  /* ---------- 2. 自底向上定每层地面后沿（y 向上，底层 = 0） ---------- */
  let acc = 0;
  for (let r = 0; r < nL; r++) {
    L[r].baseY = acc;
    acc += L[r].bh;
  }
  const totalH = acc;

  /* ---------- 3. 层间只画一块板：跨度取本层 ∪ 下层 ---------- */
  for (let r = 0; r < nL; r++) {
    const g = L[r];
    const lo = r > 0 ? L[r - 1] : null;
    g.p0 = lo ? Math.min(g.off, lo.off) : g.off;
    g.p1 = lo ? Math.max(g.off + g.total, lo.off + lo.total) : g.off + g.total;
  }

  /* ---------- 3.5 楼梯几何（早于画板，板要按它挖洞） ---------- */
  const byUser: Record<number, LayerGeo> = {};
  for (const g of L) byUser[g.userR] = g;

  /** 上层「能开洞」的区间（绝对 x）：房间内部，且避开所有墙体 */
  const openOf: Record<number, Array<[number, number]>> = {};
  for (const g of L) {
    const arr: Array<[number, number]> = [];
    let ax = 0;
    for (let c = 0; c < g.n; c++) {
      const w = g.ws[c];
      const a = g.off + ax + (c === 0 ? WT : WT / 2) + CLEAR;
      const b = g.off + ax + w - (c === g.n - 1 ? WT : WT / 2) - CLEAR;
      if (b > a) arr.push([a, b]);
      ax += w;
    }
    openOf[g.userR] = arr;
  }

  const hitAny = (a: number, b: number, blockers: Array<[number, number]>): boolean =>
    blockers.some(k => {
      const lock = Math.min(b, k[1]) - Math.max(a, k[0]);
      return lock > 0 && (k[1] - k[0]) - lock < FREE_MIN;
    });

  const freeAt = (x: number, A0: number, A1: number, blockers: Array<[number, number]>): [number, number] | null => {
    let a = A0, b = A1;
    for (const k of blockers) {
      if (x > k[0] + 0.001 && x < k[1] - 0.001) return null;
      if (k[1] <= x) a = Math.max(a, k[1]);
      else b = Math.min(b, k[0]);
    }
    return b - a > 0 ? [a, b] : null;
  };

  const fitLeft = (run0: number, A0: number, A1: number, opens: Array<[number, number]>, blockers: Array<[number, number]>) => {
    let best: { x: number; run: number } | null = null;
    for (const o of opens) {
      const x = Math.max(A0, o[0]);
      const fr = freeAt(x, A0, A1, blockers);
      if (!fr) continue;
      const run = Math.min(run0, fr[1] - x, (o[1] - x) / HOLE_K);
      if (run < SIDE_MIN) continue;
      if (!best || run > best.run + 0.5) best = { x, run };
    }
    return best;
  };

  const fitRight = (run0: number, A0: number, A1: number, opens: Array<[number, number]>, blockers: Array<[number, number]>) => {
    let best: { x: number; run: number } | null = null;
    for (const o of opens) {
      const x = Math.min(A1, o[1]);
      const fr = freeAt(x, A0, A1, blockers);
      if (!fr) continue;
      const run = Math.min(run0, x - fr[0], (x - o[0]) / HOLE_K);
      if (run < SIDE_MIN) continue;
      if (!best || run > best.run + 0.5) best = { x, run };
    }
    return best;
  };

  const clampToOpen = (x0: number, x1: number, opens: Array<[number, number]>): [number, number] | null => {
    let best: [number, number] | null = null;
    let bestLen = 0;
    for (const o of opens) {
      const a = Math.max(x0, o[0]), b = Math.min(x1, o[1]);
      if (b - a > bestLen) { bestLen = b - a; best = [a, b]; }
    }
    return best && bestLen >= 8 ? best : null;
  };

  const SG: StairGeo[] = [];
  const holes: Record<string, Array<{ x0: number; x1: number; z0: number; z1: number }>> = {};

  /* 从下往上算：先把低层那段梯子的洞口定下来，高层楼梯才好避开它 */
  const order = data.stairs.slice().sort((a, b) => (a.fromLayer | 0) - (b.fromLayer | 0));
  const geoOf: Record<number, LayerGeo> = {};
  for (const g of L) geoOf[g.userR] = g;

  for (const st of order) {
    const gL = byUser[st.fromLayer | 0];
    if (!gL) continue;
    const gU0 = st.toRoof ? null : byUser[(st.fromLayer | 0) + 1];
    /* 没有上一层（或显式 toRoof）= 这段是「上屋顶」：屋顶按一整块板处理，
       洞开在屋面板上，只要避开这层自己的墙就行，所以开口直接取本层的。 */
    const roof = !gU0;
    const gU: LayerGeo = gU0 || {
      userR: gL.userR, n: gL.n, ws: gL.ws, bh: 0,
      total: gL.total, off: gL.off, baseY: gL.baseY + gL.bh,
      p0: gL.p0, p1: gL.p1, doors: gL.doors, roof: true
    };

    const i = Math.max(0, Math.min(st.fromRoom | 0, gL.n - 1));
    const wRoom = gL.ws[i];
    if (!(wRoom > 0)) continue;
    let x0 = 0;
    for (let k = 0; k < i; k++) x0 += gL.ws[k];
    const bh = gL.bh;

    const STAIR_W = st.width == null ? box.stairWidth : st.width;
    const STAIR_N = st.steps == null ? box.stairSteps : st.steps;

    const isLEdge = x0 < 0.001;
    const isREdge = Math.abs(x0 + wRoom - gL.total) < 0.001;
    const lPad = (isLEdge ? WT : WT / 2) + 3;
    const rPad = (isREdge ? WT : WT / 2) + 3;
    const inner0 = lPad;
    const inner1 = Math.max(lPad + 40, wRoom - rPad);
    const avail = inner1 - inner0;
    const N = STAIR_N;
    const sh = bh / N;
    const pos: StairPos = (st.pos === 'left' || st.pos === 'right') ? st.pos : 'mid';

    const a0 = x0 + inner0, a1 = x0 + inner1;
    const A0 = gL.off + a0, A1 = gL.off + a1;
    const opens = roof ? (openOf[gL.userR] || []) : (openOf[gU.userR] || []);
    /* 楼下那段梯子在本层地面开的口：本层梯子不能压上去，否则上楼的路被堵死 */
    const blockers: Array<[number, number]> = (holes[String(gL.userR)] || []).map(h => [h.x0, h.x1] as [number, number]);

    let run = 0, ux0 = 0, du = 1, wid = 0, uz0 = 0, zTop = 0, zBase = 0;
    let holeA = 0, holeB = 0, blocked = false;
    let posUse: StairPos = pos;

    const layoutMid = () => {
      posUse = 'mid';
      /**
       * 梯子立在**地板中间**，洞口就是它头顶那块方形开口。
       *
       * 以前是 zTop=0.05 / zBase=0.30：梯子贴死里墙，洞口又开成贯穿整个深度的槽
       * （hz0=0 → hz1=1）。投影后槽的屏幕宽度 = 洞口 x 宽 + 整个纵深 d ≈ 100 单位，
       * 在 170 宽的房间里占掉六成，看着像地板上被犁了一道沟，而不是一个出口。
       *
       * v62.2：zBase 从 0.62 改回和 zTop 相同。
       * 投影 P = (off + x − z·d, baseY + y − z·d)：两端 z 不一样，梯脚就比梯顶多往左下
       * 偏 (zBase − zTop)·d ≈ 8px，整架梯子在屏幕上就是斜的。用户要求「直上直下」，
       * 所以两端取同一个纵深 —— 画出来是一条竖直的梯子，洞口仍然框住它穿过楼板那一段。
       */
      // 梯身两端都压在**人物站立线**上：投影 y 与 floorLines 同一个 z 口径，
      // 否则脚底会相对梯身整体抬高/下沉 (STAND_Z−z)·d（0.44 → 差 2.64px，人陷进梯子里）。
      // 两端同 z 保证直梯仍竖直。
      zTop = STAND_Z;
      zBase = STAND_Z;
      const ladLo = gL.off + x0 + WT / 2 + 4 + zBase * d;
      const ladHi = gL.off + x0 + wRoom + WT / 2 - 4 - d + zTop * d;
      const run0 = Math.round(Math.max(34, Math.min(56, wRoom * 0.22)));
      const cxL = (ladLo + ladHi) / 2;
      let px: number | null = null;
      let useW = run0;
      const cand: Array<[number, number]> = [];
      const cand2: Array<[number, number]> = [];
      const cut = (a: number, b: number, k: [number, number]): Array<[number, number]> => {
        if (k[1] <= a || k[0] >= b) return [[a, b]];
        const out: Array<[number, number]> = [];
        if (a < k[0]) out.push([a, Math.min(b, k[0])]);
        if (b > k[1]) out.push([Math.max(a, k[1]), b]);
        return out;
      };
      for (const o of opens) {
        let sw2: Array<[number, number]> = [[Math.max(o[0], A0, ladLo), Math.min(o[1], A1, ladHi)]];
        let sa2: Array<[number, number]> = [[Math.max(o[0], A0), Math.min(o[1], A1)]];
        for (const k of blockers) {
          const n1: Array<[number, number]> = [], n2: Array<[number, number]> = [];
          for (const sg of sw2) for (const nx of cut(sg[0], sg[1], k)) n1.push(nx);
          for (const sg of sa2) for (const nx of cut(sg[0], sg[1], k)) n2.push(nx);
          sw2 = n1; sa2 = n2;
        }
        for (const sg of sw2) if (sg[1] - sg[0] >= 18) cand.push(sg);
        for (const sg of sa2) if (sg[1] - sg[0] >= 14) cand2.push(sg);
      }
      cand.sort((p1, p2) => (p2[1] - p2[0]) - (p1[1] - p1[0]));
      cand2.sort((p1, p2) => (p2[1] - p2[0]) - (p1[1] - p1[0]));
      const use = cand.length ? cand : cand2;
      if (use.length) {
        const [a, b] = use[0];
        useW = Math.max(14, Math.min(run0, Math.round(b - a)));
        px = Math.min(Math.max(cxL - useW / 2, a), b - useW);
      }
      if (px == null) {
        useW = run0;
        px = Math.min(Math.max(cxL - useW / 2, A0), Math.max(A0, A1 - useW));
      }
      run = useW;
      ux0 = px - gL.off;
      du = 1;
      uz0 = 0;
      wid = 0;
      holeA = ux0 - 3;
      holeB = ux0 + run + 3;
      blocked = hitAny(px, px + run, blockers);
    };

    const layoutSide = (want: 'left' | 'right') => {
      const run0 = Math.min(avail, Math.max(48, Math.round(wRoom * 0.5)));
      const trySide = (sd: 'left' | 'right', bl: Array<[number, number]>, r0: number) =>
        sd === 'left' ? fitLeft(r0, A0, A1, opens, bl) : fitRight(r0, A0, A1, opens, bl);
      const bestOn = (sd: 'left' | 'right') => {
        let f: { x: number; run: number } | null = null;
        const ks = [1, 0.85, 0.7, 0.55];
        for (const k of ks) {
          const g2 = trySide(sd, blockers, run0 * k);
          if (g2 && (!f || g2.run > f.run)) f = g2;
        }
        return f;
      };
      const other: 'left' | 'right' = want === 'left' ? 'right' : 'left';
      const pool: Array<{ f: { x: number; run: number }; sd: 'left' | 'right'; hug: number; run: number }> = [];
      for (const sd of [want, other]) {
        const f = bestOn(sd);
        if (!f) continue;
        const hug = sd === 'right' ? A1 - f.x : f.x - A0;
        pool.push({ f, sd, hug, run: f.run });
      }
      const tight = pool.filter(c => c.hug <= 12);
      tight.sort((a, b) => b.run - a.run);
      const pickC = tight[0] || null;
      if (!pickC) { layoutMid(); return; }              // 两侧都贴不上墙 → 这段用梯子
      const fit = pickC.f;
      const side = pickC.sd;
      if (fit.run < run0 * 0.45 && fit.run < SIDE_MIN * 1.2) { layoutMid(); return; }
      const top = fit.x;
      run = Math.round(fit.run);
      // 洞口长度一律按 HOLE_K（梯长 42% 的平台段）。屋顶以前单独放大到 0.62，
      // 结果那块屋面洞比梯子顶端实际占地大一半，俯视就是一大块方口。
      const L1 = Math.max(20, Math.round(run * HOLE_K));
      const fL = side === 'left' ? top : top - run;
      const fR = side === 'left' ? top + run : top;
      blocked = hitAny(fL, fR, blockers);
      posUse = side;
      du = posUse === 'left' ? -1 : 1;                  // 朝墙那侧爬，背面贴墙
      ux0 = (top - gL.off) - du * run;
      uz0 = 0.04;
      // 踏面前沿必须落在人物站立线 z=STAND_Z 上：脚底 y 才和踏面投影 y 同口径。
      // 原来 wid 上限写死 0.45 → zBase=0.49，与 STAND_Z=0.5 差 0.01·d=0.44px（小），
      // 真正的大偏差在屋顶：屋顶地板线当年用 z=0.35，和梯顶前沿差 (0.49−0.35)·d≈6px，
      // 看起来就是「爬到梯顶人悬在踏面上方」。两处统一到 STAND_Z 后偏差归零。
      wid = Math.min(STAND_Z - uz0, STAIR_W / d);
      zTop = uz0;
      zBase = uz0 + wid;
      holeA = (posUse === 'left' ? top : top - L1) - gL.off;
      holeB = (posUse === 'left' ? top + L1 : top) - gL.off;
    };

    if (pos === 'mid') layoutMid();
    else {
      layoutSide(pos);
      // 实体梯段实在塞不进去（段太窄 / 怎么摆都压住楼下的口）→ 就地改成梯子，绝不把路堵死
      if (blocked || run < SIDE_MIN) layoutMid();
    }

    const mkHole = () => {
      const c = clampToOpen(holeA + gL.off, holeB + gL.off, opens);
      if (!c) return null;
      const a = Math.max(c[0], gU.p0), b = Math.min(c[1], gU.p1);
      return b - a > 8 ? { c, a, b } : null;
    };
    let hres = mkHole();
    if (!hres && posUse !== 'mid') { layoutMid(); hres = mkHole(); }

    /* v47：人工横向微调（stair.dx，世界像素）。
       公式只能保证「不挡墙 / 不压楼下洞口」，但底图是 AI 重绘的，梯子画在哪根柱子旁边
       逐关都不一样 —— 实机就是「我画的梯子和贴图里的梯子差半个身位」。
       dx 一起推 ux0 和洞口，保证梯子和洞一起走，不会一个动一个不动。 */
    const sdx = Number((st as any).dx) || 0;
    if (sdx) { ux0 += sdx; holeA += sdx; holeB += sdx; }

    let hz0: number, hz1: number;
    if (posUse === 'mid') {
      /**
       * 梯子（pos=mid）的洞口 = 楼板中间一块**方形开口**，正好框住梯子穿过楼板那一段。
       *
       * 必须盖住的纵深区间是 [zTop, zAt(bh−d)]：楼板顶面在 y=bh，板厚那圈会投影到它
       * 下面 d 高的那一带，梯子只要落进这一带、又没被洞口框住，就会「画在楼板上面」。
       * （旧版只开梯顶那条缝，就是被这一点坑到，最后干脆开成贯穿整个深度的槽 ——
       *   槽的屏幕宽度 = x 宽 + 整个 d ≈ 100 单位，在 170 宽的房间里占六成，
       *   看上去像地板被犁了一道沟。这里按梯子的真实倾角算出区间，再各留 0.10 余量。）
       */
      const lean = Math.min(1, d / bh);
      hz0 = Math.max(0.02, zTop - 0.12);
      hz1 = Math.min(0.92, zTop + (zBase - zTop) * lean + 0.12);
      /* 洞口比梯子两侧各宽 9：留出一圈「洞沿」，否则两根立杆正好压在洞边上，看不出挖过 */
      holeA = ux0 - 9;
      holeB = ux0 + run + 9;
    } else { hz0 = uz0; hz1 = uz0 + wid; }
    /* 屋顶洞口稍微放大一点：屋面只有一块板，开口太小会看不出被切穿 */
    if (roof) {
      hz0 = Math.max(0.02, hz0 - 0.05);
      hz1 = Math.min(0.92, hz1 + 0.05);
      holeA -= 4;
      holeB += 4;
    }

    const sw = run / N;
    const xaL = gL.off + Math.min(ux0, ux0 + du * run);
    // 靠右墙时梯顶正好压在右墙上，必须排在右墙之后画，否则梯顶被墙柱切掉
    const sortX = posUse === 'right' ? gL.off + x0 + wRoom + 0.5 : xaL;

    SG.push({
      layer: L.indexOf(gL), room: i, roof,
      gL, gU, pos: posUse, N, sw, sh, bh,
      run, du, ux0, uz0, wid, zTop, zBase,
      blocked, xa: xaL, sortX,
      artPath: Array.isArray((st as unknown as { artPath?: unknown }).artPath)
        ? (st as unknown as { artPath: number[][] }).artPath : undefined,
      hole: hres ? { a: hres.a, b: hres.b, z0: hz0, z1: hz1 } : null
    });
    if (hres) {
      const key = roof ? String(gL.userR) + ':roof' : String(gU.userR);
      (holes[key] = holes[key] || []).push({ x0: hres.c[0], x1: hres.c[1], z0: hz0, z1: hz1 });
    }
  }

  /* ---------- 4. 包围盒 ---------- */
  const top = L[nL - 1];
  let minX = Infinity, maxX = -Infinity;
  for (const g of L) {
    minX = Math.min(minX, g.p0 - d);
    maxX = Math.max(maxX, g.p1);
  }
  minX = Math.min(minX, top.off - d);
  maxX = Math.max(maxX, top.off + top.total);
  const minY = -d;
  const maxY = totalH;

  const geo: LevelGeometry = {
    box, layers: L, stairs: SG,
    ox: -(minX + maxX) / 2,
    oy: -(minY + maxY) / 2,
    minX, maxX, minY, maxY,
    worldW: maxX - minX,
    worldH: maxY - minY,
    top
  };
  /* 洞口表挂到 geo 上，渲染器要用 */
  (geo as any).holeTable = holes;
  return geo;
}

/** 取某一层楼板上的洞（key 见 buildGeometry 里的 holes） */
export function holesOf(geo: LevelGeometry, layerUserR: number, roof: boolean): Array<{ x0: number; x1: number; z0: number; z1: number }> {
  const tbl = (geo as any).holeTable as Record<string, Array<{ x0: number; x1: number; z0: number; z1: number }>> | undefined;
  if (!tbl) return [];
  const key = roof ? String(layerUserR) + ':roof' : String(layerUserR);
  return tbl[key] || [];
}

/** 某层某间房的世界坐标矩形（含纵深），玩法侧用 */
export function roomBounds(geo: LevelGeometry, layerIdx: number, room: number) {
  const g = geo.layers[layerIdx];
  if (!g || room < 0 || room >= g.n) return null;
  let x = 0;
  for (let k = 0; k < room; k++) x += g.ws[k];
  const left = g.off + x - geo.box.depth + geo.ox;   // 前沿左角
  return {
    /** 后墙上沿中心 */
    cx: g.off + x + g.ws[room] / 2 + geo.ox,
    left,
    right: left + g.ws[room],
    /** 房间后墙底（= 地板后沿线） */
    backBottom: g.baseY + geo.oy,
    /** 房间后墙上沿 */
    backTop: g.baseY + g.bh + geo.oy,
    /** 地板前沿（角色站立线附近） */
    frontY: g.baseY - geo.box.depth + geo.oy,
    w: g.ws[room],
    h: g.bh
  };
}
