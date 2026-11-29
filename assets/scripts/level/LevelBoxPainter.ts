/**
 * 箱体关卡绘制指令生成（纯逻辑 · 不 import 'cc'）
 * ===========================================================================
 * 输出的是一串指令，谁都能画：
 *   · Cocos 侧 BoxLevelRenderer 把指令灌进 Graphics（clip 组用 Mask 实现）；
 *   · node 侧 toSvg() 直接出 SVG 栅格化验收。
 * 这样「所见即所得」在引擎外面就能校验，不用每次打开 Cocos。
 *
 * 绘制顺序与搭建平台 v6.8 完全一致：
 *   板右端面(底色层)
 *   → 逐层[楼板 → 后墙 → 墙(按 x 排序) → 本层向上爬的梯段]
 *   → 屋顶板
 *   → 洞口裁剪组[洞口剖面 + 梯段重绘]   ← 楼板挡住梯子下半截，只有洞里那段露出来
 *   → 前端剖面(z=1 的墙端面)
 */

import type { DoorStyle, LevelData } from './LevelTypes';
import { buildGeometry, pj, holesOf, STAND_Z, splitDepthRange, classifyDepthRange } from './LevelBoxLayout';
import type { LayerGeo, LevelGeometry, Pt, StairGeo } from './LevelBoxLayout';

export type PaintCmd =
  | { k: 'poly'; pts: Pt[]; fill?: string; stroke?: string; w?: number }
  | { k: 'line'; a: Pt; b: Pt; stroke: string; w: number; alpha?: number }
  /** 裁剪组：先按 clip 多边形开窗，再画 cmds（Cocos 用 Mask.GRAPHICS_STENCIL 实现） */
  | { k: 'group'; clip: Pt[]; cmds: PaintCmd[] };

export interface PaintOptions {
  /** 不画板缝 / 木纹等细节线（低画质、迷雾态用） */
  plain?: boolean;
}

const FALLBACK: Record<string, string> = {
  back: '#c9a878', backLine: '#a9895c', backEdge: '#8a6238',
  ceil: '#d2a465', ceilEdge: '#6e4a22',
  slab: '#b9814a', seam: '#a8763c',
  wall: '#6b4a28', wallL: '#5e3f21', wallEnd: '#7d5a34', wallEdge: '#3a2818',
  /* 门洞改用 wallEdge 描棱线之后，下面这几个金色门框色已经没有代码引用了；
     关卡 json 的调色板里还留着同名键，两边保持对称，等美术定稿再一起清 */
  door: '#231708', doorEdge: '#c9a23c', lintel: '#c9a23c', lintelEdge: '#8a6a1e', sill: '#e0bf63',
  step: '#dcb377', stepEdge: '#8a6238', stairSide: '#b4844a', stairRise: '#c79b63',
  holeFar: '#b0813f', holeLeft: '#96682f'
};

interface Rect { x0: number; x1: number; z0: number; z1: number }

/** 把一个 (x,z) 矩形挖掉若干洞，切成若干整块小矩形（Graphics 没有 evenodd 填充规则） */
function cutRect(r: Rect, holes: Rect[]): Rect[] {
  for (let i = 0; i < holes.length; i++) {
    const h = holes[i];
    const ax = Math.max(r.x0, h.x0), bx = Math.min(r.x1, h.x1);
    const az = Math.max(r.z0, h.z0), bz = Math.min(r.z1, h.z1);
    if (bx <= ax || bz <= az) continue;
    const out: Rect[] = [];
    if (r.x0 < ax) out.push({ x0: r.x0, x1: ax, z0: r.z0, z1: r.z1 });
    if (bx < r.x1) out.push({ x0: bx, x1: r.x1, z0: r.z0, z1: r.z1 });
    if (r.z0 < az) out.push({ x0: ax, x1: bx, z0: r.z0, z1: az });
    if (bz < r.z1) out.push({ x0: ax, x1: bx, z0: bz, z1: r.z1 });
    return out.flatMap(o => cutRect(o, holes.slice(i + 1)));
  }
  return [r];
}

/**
 * 一面墙的「贴人层」条目。
 *
 * 墙身在 z = STAND_Z 处分成两段：后半段留在底图，前半段放在 cmds、画在人物之上。
 * 两段共用同一个门洞，因此人物穿门时是「前门框压人、人物压后门框」。
 * x0/x1/layer/standX/doorX0/doorX1 同时作为门与墙的几何真值供校验使用。
 */
export interface WallFront {
  /** 这面墙在屏幕上的 x 区间（世界坐标，与 s.player.x 同一套，可直接比较） */
  x0: number;
  x1: number;
  /**
   * 楼层下标。**用的是地形层编号（与 s.layer 同一套），不是 geo.layers 的下标**。
   *
   * 两者是反序映射：地形层 t = 1 + (nLev − 1 − j)。一开始这里直接写了 geo 下标 j，
   * 结果只有恰好相等的那一层能触发透视，别的楼层人走到墙边墙纹丝不动 ——
   * 看着就像「墙透明没生效」。
   */
  layer: number;
  /** 墙面 xF 与人物站立线 z=STAND_Z 的交点（world x），用于门洞校验 */
  standX: number;
  /**
   * 墙厚中线 bx 在人物站立线上的投影（world x）。
   * 内墙的 xF = bx + WT/2，所以 standX 比房间边界多半个墙厚；
   * 运行时必须用 boundaryX 才能和 terrain.rooms 的左右边界对上。
   */
  boundaryX: number;
  /** 可见门洞在屏幕上的 x 区间（world x）；没有门时两者都是 0 */
  doorX0: number;
  doorX1: number;
  /** z > STAND_Z 的前段墙/前门框，以及 z=1 的实心近端门框 */
  cmds: PaintCmd[];
}

/**
 * 分层结果：
 *   · back  —— 角色身后的一切（后段墙、门洞、墙端面、楼板、梯子……）；
 *   · front —— 每面墙 z > STAND_Z 的前段墙，运行时仅启用人物当前楼层已探明房间。
 */
export interface PaintSplit { back: PaintCmd[]; front: WallFront[] }

/**
 * 一整张平的图：墙全部画在底图里，门框也直接压上去（不需要「墙挡人」时用）。
 * 需要遮挡关系时用 paintLevelSplit()。
 */
export function paintLevel(data: LevelData, opts: PaintOptions = {}): PaintCmd[] {
  return flatten(paintLevelSplit(data, opts));
}

export function paintLevelSplit(data: LevelData, opts: PaintOptions = {}): PaintSplit {
  return paintGeometrySplit(buildGeometry(data), data, opts);
}

export function paintGeometry(geo: LevelGeometry, data: LevelData, opts: PaintOptions = {}): PaintCmd[] {
  return flatten(paintGeometrySplit(geo, data, opts));
}

/** 平铺成一整张图：底图 + 所有墙的前段（编辑器/静态验收用，不做运行时楼层过滤） */
function flatten(sp: PaintSplit): PaintCmd[] {
  const out = sp.back.slice();
  for (const f of sp.front) out.push(...f.cmds);
  return out;
}

/**
 * 取某层某道墙的门洞宽度（屏幕 px）。
 *
 * 数据在 `layer.doorWidths[墙序号]`，长度 = count + 1，从左外墙到右外墙，
 * 由搭建平台「门」面板里每道门后面那个数字写入。
 * 返回 0 表示「没单独设过」，由调用方用默认值（跟着 box.depth / wallThickness 现算）。
 */
function doorWidthOf(data: LevelData, layerIdx: number, wallIdx: number): number {
  const L = data.layers && data.layers[layerIdx];
  const arr = L && L.doorWidths;
  if (!arr || wallIdx < 0 || wallIdx >= arr.length) return 0;
  const v = Number(arr[wallIdx]);
  return isFinite(v) && v > 0 ? v : 0;
}

/** 同一道墙的门洞净高（屏幕 px）。0 = 没单独设过，调用方用默认值。 */
function doorHeightOf(data: LevelData, layerIdx: number, wallIdx: number): number {
  const L = data.layers && data.layers[layerIdx];
  const arr = L && L.doorHeights;
  if (!arr || wallIdx < 0 || wallIdx >= arr.length) return 0;
  const v = Number(arr[wallIdx]);
  return isFinite(v) && v > 0 ? v : 0;
}

/** 同一道墙的门洞样式。缺失/非法一律按平顶处理。 */
function doorStyleOf(data: LevelData, layerIdx: number, wallIdx: number): DoorStyle {
  const L = data.layers && data.layers[layerIdx];
  const arr = L && L.doorStyles;
  if (!arr || wallIdx < 0 || wallIdx >= arr.length) return 'flat';
  return arr[wallIdx] === 'arch' ? 'arch' : 'flat';
}

export function paintGeometrySplit(geo: LevelGeometry, data: LevelData, opts: PaintOptions = {}): PaintSplit {
  const C: Record<string, string> = { ...FALLBACK };
  const tc = data.theme && data.theme.colors ? data.theme.colors : {};
  for (const k of Object.keys(tc)) if (typeof tc[k] === 'string') C[k] = tc[k];

  const box = geo.box;
  const d = box.depth;
  const WT = box.wallThickness;
  const TP = box.plateThickness;

  const pre: PaintCmd[] = [];
  const body: PaintCmd[] = [];
  const plug: PaintCmd[] = [];
  /** 每面墙「比角色更近」的那层墙面，单独交给渲染层叠在角色之上 */
  const fronts: WallFront[] = [];

  /* ---------------- 楼板 ---------------- */
  const plate = (
    g: LayerGeo, yTop: number, holes: Rect[],
    out: PaintCmd[], preOut: PaintCmd[]
  ) => {
    const pl: LayerGeo = { ...g, off: g.p0, total: g.p1 - g.p0 };
    const P = (x: number, y: number, z: number) => pj(geo, pl, x - pl.off, y, z);
    const span: Rect = { x0: g.p0, x1: g.p1, z0: 0, z1: 1 };
    const hs = holes
      .map(h => ({
        x0: Math.max(h.x0, span.x0), x1: Math.min(h.x1, span.x1),
        z0: h.z0, z1: h.z1
      }))
      .filter(h => h.x1 > h.x0);

    for (const r of cutRect(span, hs)) {
      if (r.x1 - r.x0 < 0.5 || r.z1 - r.z0 < 0.005) continue;
      out.push({
        k: 'poly',
        pts: [P(r.x0, yTop, r.z0), P(r.x1, yTop, r.z0), P(r.x1, yTop, r.z1), P(r.x0, yTop, r.z1)],
        fill: C.ceil, stroke: C.ceilEdge, w: 1.4
      });
    }
    // 板缝：沿纵深方向，遇到洞口就断开
    if (!opts.plain) {
      const step = Math.max(18, Math.round(d * 0.85));
      for (let sx = step; sx < pl.total; sx += step) {
        const absX = pl.off + sx;
        const hit = hs.filter(h => absX > h.x0 && absX < h.x1).sort((a, b) => a.z0 - b.z0);
        let zA = 0;
        for (const h of hit) {
          if (h.z0 > zA) out.push({ k: 'line', a: P(absX, yTop, zA), b: P(absX, yTop, h.z0), stroke: C.seam, w: 1, alpha: 0.42 });
          zA = Math.max(zA, h.z1);
        }
        if (zA < 1) out.push({ k: 'line', a: P(absX, yTop, zA), b: P(absX, yTop, 1), stroke: C.seam, w: 1, alpha: 0.42 });
      }
    }
    // 前沿厚度（z=1 剖面）
    out.push({
      k: 'poly',
      pts: [P(g.p0, yTop - TP, 1), P(g.p1, yTop - TP, 1), P(g.p1, yTop, 1), P(g.p0, yTop, 1)],
      fill: C.slab, stroke: C.ceilEdge, w: 1.4
    });
    // 右端厚度（底色层，画在所有墙之前）
    preOut.push({
      k: 'poly',
      pts: [P(g.p1, yTop - TP, 0), P(g.p1, yTop, 0), P(g.p1, yTop, 1), P(g.p1, yTop - TP, 1)],
      fill: C.slab, stroke: C.wallEdge, w: 1.2
    });
  };

  /* ---------------- 楼梯 ---------------- */
  const P3Of = (sg: StairGeo) => (u: number, w: number, y: number) =>
    pj(geo, sg.gL, sg.ux0 + sg.du * u, y, sg.uz0 + w);

  /**
   * 梯子整段只画在楼板**下面**，探出板面的部分一概不画。
   *
   * 遮挡关系靠绘制顺序就成立，不用把梯子劈成两段：
   *   · 梯子属于本层 —— 底端踩本层地面，顶端顶到本层天花（= 上一层楼板）的洞口；
   *   · 本层天花是**下一轮循环**才画的楼板，天然排在梯子之后，也就天然盖住梯子。
   * 于是梯子的下半段留在房间里、上端被楼板压住，正是「地板遮住梯子」该有的样子。
   *
   * 曾经为了让梯子「架进洞里」，让立杆伸过楼板 TP+10 露在板面上；那样在俯视投影里
   * 整段梯子会压在楼板之上，看着像贴在地板上（透视直接错掉）。现在直接砍掉。
   */
  const drawLadder = (sg: StairGeo, out: PaintCmd[]) => {
    const { N, sh, bh, run, zTop, zBase, uz0 } = sg;
    const P3 = P3Of(sg);
    const rw = Math.max(5, Math.round(run * 0.15));
    const uA = 0, uB = run - rw;
    /**
     * 立杆顶端高度：伸进上一层楼板的洞口里，让梯子在洞口露出小半截。
     *
     * 旧版截在 bh − creep（楼板下沿以下），看着梯子够不到洞口。那时不敢往上伸，
     * 是因为楼板靠 Mask 裁剪、实机没生效，伸上去的梯子会整段压在板面上「贴在地板上」。
     * 现在楼板用 cutRect **真挖洞**了：梯段在本层循环末尾画，上一层带洞的楼板在下一轮
     * 循环才画、盖在梯子之后 —— 于是洞外那段被楼板盖住，洞口里那段自然露出来。
     *
     * 顶端的投影要落在洞口四边形内：洞口 z∈[z0,z1]，投影带高 (z1−z0)·d；
     * 梯顶 z=zTop 在带中央，往上伸 reach 后沿屏幕正上方移动。取 reach 不超过
     * 洞口带半宽，梯顶就不会冒到板面上。zAt(y>bh) 会把 z 钉在 zTop，正合用。
     */
    const holeSpan = sg.hole ? (sg.hole.z1 - sg.hole.z0) * d : 0;
    const reach = sg.hole ? Math.min(TP / 3, holeSpan * 0.4) : 0;
    const topY = bh + reach;
    const zAt = (y: number) => zTop + (zBase - zTop) * Math.max(0, 1 - y / bh);
    const poly = (u: number, y0: number, y1: number) => {
      const z0 = zAt(y0) - uz0, z1 = zAt(y1) - uz0;
      out.push({
        k: 'poly',
        pts: [P3(u, z0, y0), P3(u + rw, z0, y0), P3(u + rw, z1, y1), P3(u, z1, y1)],
        fill: C.stairSide, stroke: C.wallEdge, w: 1.4
      });
    };

    const RH = 4;
    for (let k = 1; k < N; k++) {
      const y = k * sh;
      if (y >= topY) break;
      const zk = zAt(y) - uz0;
      out.push({
        k: 'poly',
        pts: [P3(uA, zk, y), P3(uB + rw, zk, y), P3(uB + rw, zk, y + RH), P3(uA, zk, y + RH)],
        fill: C.step, stroke: C.stepEdge, w: 1
      });
    }
    poly(uA, 0, topY); poly(uB, 0, topY);
  };

  const drawStair = (sg: StairGeo, out: PaintCmd[]) => {
    if (sg.pos === 'mid') { drawLadder(sg, out); return; }
    const { N, sw, sh, wid, run } = sg;
    const P3 = P3Of(sg);
    for (let k = 0; k < N; k++) {           // 踏面
      out.push({
        k: 'poly',
        pts: [
          P3(k * sw, 0, (k + 1) * sh), P3((k + 1) * sw, 0, (k + 1) * sh),
          P3((k + 1) * sw, wid, (k + 1) * sh), P3(k * sw, wid, (k + 1) * sh)
        ],
        fill: C.step, stroke: C.stepEdge, w: 1
      });
    }
    for (let k = 0; k < N; k++) {           // 立面
      out.push({
        k: 'poly',
        pts: [
          P3(k * sw, 0, k * sh), P3(k * sw, wid, k * sh),
          P3(k * sw, wid, (k + 1) * sh), P3(k * sw, 0, (k + 1) * sh)
        ],
        fill: C.stairRise, stroke: C.stepEdge, w: 1
      });
    }
    const prof: Pt[] = [P3(0, wid, 0)];     // 侧板剖面
    for (let k = 0; k < N; k++) {
      prof.push(P3(k * sw, wid, (k + 1) * sh));
      prof.push(P3((k + 1) * sw, wid, (k + 1) * sh));
    }
    prof.push(P3(run, wid, 0));
    out.push({ k: 'poly', pts: prof, fill: C.stairSide, stroke: C.wallEdge, w: 1.6 });
  };

  /**
   * 洞口切口面：板被挖穿后露出的两条厚度面（远侧 + 左侧）。
   *
   * 画在**下层楼板之后、梯段之前**：这两面属于洞口内壁，纵深上比梯子更靠后，
   * 排在梯子之后会把从洞里露出来的梯子糊住。
   * （原来塞在最后的 plug 里 + 用 Mask 裁梯子重画，实机 Mask 没生效，
   *   整段梯子被画到楼板之上，看着像贴着板外皮还捅出地面。）
   */
  const holeFaces: Record<number, PaintCmd[]> = {};
  for (const sg of geo.stairs) {
    const h = sg.hole;
    if (!h) continue;
    const base = sg.gU;              // 屋顶段的 gU 是合成层，baseY 正好落在屋面上
    const P = (x: number, y: number, z: number) => pj(geo, base, x - base.off, y, z);
    const li = geo.layers.indexOf(sg.gL);
    const out = (holeFaces[li] = holeFaces[li] || []);
    out.push({
      k: 'poly',
      pts: [P(h.a, 0, h.z0), P(h.b, 0, h.z0), P(h.b, -TP, h.z0), P(h.a, -TP, h.z0)],
      fill: C.holeFar, stroke: C.wallEdge, w: 1
    });
    out.push({
      k: 'poly',
      pts: [P(h.a, 0, h.z1), P(h.a, 0, h.z0), P(h.a, -TP, h.z0), P(h.a, -TP, h.z1)],
      fill: C.holeLeft, stroke: C.wallEdge, w: 1
    });
  }

  /* ---------------- 逐层 ---------------- */
  for (let r = 0; r < geo.layers.length; r++) {
    const g = geo.layers[r];
    const bh = g.bh;

    // ① 本层地面
    plate(g, 0, holesOf(geo, g.userR, false), body, pre);
    // ①′ 本层洞口的内壁（属于上一层楼板，但纵深比梯子更靠后，必须排在梯段之前）
    const hf = holeFaces[r];
    if (hf) body.push(...hf);

    // ② 后墙
    let px = 0;
    for (let c = 0; c < g.n; c++) {
      const w = g.ws[c];
      const tl = pj(geo, g, px, bh, 0);
      const br = pj(geo, g, px + w, 0, 0);
      body.push({
        k: 'poly',
        pts: [{ x: tl.x, y: tl.y }, { x: br.x, y: tl.y }, { x: br.x, y: br.y }, { x: tl.x, y: br.y }],
        fill: C.back, stroke: C.backEdge, w: 1.1
      });
      if (!opts.plain) {
        const cols = Math.max(2, Math.round(w / 64));
        for (let k = 1; k < cols; k++) {
          const lx = tl.x + (k * w) / cols;
          body.push({ k: 'line', a: { x: lx, y: tl.y - 8 }, b: { x: lx, y: br.y + 2 }, stroke: C.backLine, w: 1, alpha: 0.42 });
        }
      }
      px += w;
    }

    // ③ 侧墙 + 门
    /**
     * 本层所有墙的前段汇总。原本前段只交给运行时的「前段墙层」叠在人物之上，
     * 但那一层只服务人物所在楼层：别的楼层的墙就只剩底图里的后段，看起来
     * 「墙只画了一半」。所以底图也补全前段——底图在雾层之下，补全的墙会被
     * 雾正确盖住变暗；人物所在楼层再由前段墙层叠一遍前段，遮挡关系不变。
     * 同层内后段先画、前段后画（前段 z 更大、更靠近观察者，应盖住后段）。
     */
    const layerFronts: PaintCmd[] = [];
    const drawWall = (bx: number, withDoor: boolean, wallIdx: number) => {
      const isL = bx <= 0.001;
      const isR = bx >= g.total - 0.001;
      const xF = isL ? WT : (isR ? bx : bx + WT / 2);
      const xB = isL ? 0 : (isR ? bx - WT : bx - WT / 2);

      /**
       * 墙的可见高度要往下压一层楼板厚度 TP。
       *
       * 楼板是挂在「本层地面线」**下方**的（占 baseY−TP .. baseY），而上层墙体的
       * 起点正好是本层地面线 —— 也就是说墙顶端有 TP 那么高一截是插在上层楼板里的。
       * 底图里这截被楼板盖住，看不出来；但近端墙面画在楼板之上，这截就会从楼板
       * 顶面「凸出来一块」。所以两侧统一画到 bh − TP。
       */
      const bhT = Math.max(16, Math.round(bh - TP));
      /**
       * 墙的顶边还要沿纵深往下收：y = bhT − d·(1−z)。
       *
       * 因为投影是 y_screen = Y − z·d，这个斜边投出来正好是**一条水平线**
       * （bhT − d·(1−z) − z·d ≡ bhT − d），和「楼板前立面（z=1）的下沿」严丝合缝。
       * 反过来，若顶边按 bhT 拉平，墙顶投出来就是斜的：z 越小的墙顶越高，在楼板
       * 盖不到的地方（本关右侧挑出去那截平台）会从楼板前立面上方露出一条斜墙皮。
       *
       * 实测：把 yTopAt 改成常数 bhT，第 1 关画面有 2200+ 像素变化，全在墙顶那一带。
       *
       * ⚠ 别想靠「把顶边抬到 bh + d·z」来消掉墙角那条后墙浅色带（2026-11-23 试过）：
       * 配置台里结果是对的，但游戏这边墙分 back / front 两组分别合成，front 组的 baseY
       * 有偏移，同一份 yTopAt 会让墙顶整条穿出屋面。要动必须两边一起改分组逻辑。
       */
      const yTopAt = (z: number): number => Math.max(8, bhT - d * (1 - z));
      /**
       * 墙顶补条的顶边：**一律压在天花板底面 bh 上**（见下方 ⑤）。
       *
       * 补条存在的唯一理由是：它自己绝不能再露出来。所以顶边必须落在「一定有人盖住」
       * 的那条线上 —— 天花板底面 y=bh 就是这条线（本层天花板 = 下一层循环的 plate，
       * 顶层 = ⑦ 屋面板，都是后画的）。
       *
       * ⚠ 别写成 bh + d·z（2026-11-23 试过）：那个值投影后正好落在后墙顶边（水平线
       * Y−bh），层内看着也对、浅带照样能消，但箱体**最外端**那一侧没有屋面板延出来，
       * 顶端会从屋面左上/右上角戳出一个 7×10px 的深色小三角（`nub_cap.png`）。
       * 改成常数 bh：浅带消除的像素数与 bh + d·z 完！全！相！同（都是 2144px），
       * 但那 110px 的戳出量没有了（`nub_flat.png` / 轮廓比对 0 rows differing）。
       */
      const capTop = (_z: number): number => bh;

      /**
       * 门洞的横向区间（画在墙面 xF 上，z 越大越靠墙断面 = 越靠外）。
       *
       * 旧版把 z2 钉死在 1：洞口**一路开到墙断面**，外侧一寸门垛都不留。屏幕上
       * 就是「门挂在墙的外沿、靠房间那头留一大块实墙」——用户的原话是
       * 「门感觉不是居中的，很靠外」。实测 d=44 / WT=22 / wv=28：
       *   洞口 z=[0.36, 1] → 外侧门垛 0px、内侧实墙 16px。
       *
       * 现在洞口以墙面正中 z = 0.5 为轴左右对称，内外门垛一样宽。能这么做的前提是
       * **人物站立线也挪到了墙面正中**（见 LevelBoxLayout.STAND_Z 的注释）：
       *   人站在墙面 xF 的 z = STAND_Z，与门洞中心使用同一个常量。
       * 所以「门居中」和「人从门正中走」这次是同一件事，不再二选一。
       *
       * 公式里对 0.62d 取 max，是给墙特别厚的小 d 关卡兜个底（第 0 关 d=34）。
       *
       * ⚠ 宽度**每道门可以单独调**：关卡数据的 layer.doorWidths[墙序号]（屏幕 px，
       * 0/缺失 = 用默认值）。上限 d − 8：留足两头各 4px 门垛，洞口不会啃到断面。
       */
      const DOOR_CENTER_Z = STAND_Z;
      /**
       * 默认门宽取 0.8d（本作 35px），不再取 `d − WT + 6`（28px）。
       *
       * 角色可见宽度约 21px，28px 的洞口只比他宽 3.5px —— 一走动、一挥锡杖就压到墙上。
       * 35px 之后两侧各留 7px 余量，人从洞里走过时不会再蹭到实墙。
       * 门垛由 (d − wv)/2 给出，仍有 4~5px，不会糊成「墙上一个大缺口」。
       */
      const wvDefault = Math.min(d - 8, Math.max(0.8 * d, d - WT + 6));
      const wvRaw = doorWidthOf(data, g.userR, wallIdx);
      const wvMax = Math.max(8, d - 8);
      const wv = Math.max(8, Math.min(wvRaw > 0 ? wvRaw : wvDefault, wvMax));
      const z2 = DOOR_CENTER_Z + wv / (2 * d);
      const z1 = DOOR_CENTER_Z - wv / (2 * d);
      /**
       * 门高。
       *
       * 旧写法是硬编码上限 56 —— 那还是角色显示高度 60 的时候定的。角色改成
       * ART_TARGET_H = 90（经 root 0.85 后约 76.5 世界单位）之后，门就比人矮了，
       * 人走到门洞里，脑袋正好被过梁切掉一截，看着像「卡在墙缝里钻过去」，
       * 而不是从门里走出来。门高必须跟着角色身高走，并留一点头顶余量。
       */
      const DOOR_MAX_H = 88;                 // ≈ 角色 76.5 + 头顶余量
      /**
       * 门净高：默认跟角色身高走，但**每道门可以单独调**（layer.doorHeights[墙序号]，0 = 跟随）。
       * 上限夹到墙可见高 bhT —— 平台上把门高调过头只会被墙夹住，不会把墙挖穿。
       */
      const dhDefault = Math.min(DOOR_MAX_H, Math.max(20, Math.round(bhT - 24)));
      const dhRaw = doorHeightOf(data, g.userR, wallIdx);
      const dh = Math.max(20, Math.min(dhRaw > 0 ? dhRaw : dhDefault, Math.round(bhT)));
      const hasDoor = withDoor && dh > 4;
      /** 门洞顶部样式：'flat' 平顶（默认）/ 'arch' 圆弧顶 */
      const style = doorStyleOf(data, g.userR, wallIdx);

      const backWall: PaintCmd[] = [];
      const frontWall: PaintCmd[] = [];

      /**
       * 带洞长方体一次性建模
       * ===================================================================
       * 墙是 xB..xF（厚 WT）、z 0..1（深 d）、y 0..yTopAt(z) 的实体；
       * 门洞贯穿整个墙厚 xB..xF，在 z1..z2、y 0..topAt(z) 处挖掉。
       *
       * 这里不再逐块补 cap/reveal/soffit，而是按面生成：
       *   · 近侧面 xF：带洞；
       *   · 顶面 y=yTopAt(z)：长方体上表面；
       *   · 前后端面 z=0/1：完整墙厚的端面；
       *   · 洞口两侧 z=z1/z2：门洞内壁；
       *   · 洞口顶面 y=topAt(z)：门洞上内壁（平顶是一块，拱顶是一串窄条）。
       * 每个跨 z 的面都按 STAND_Z 拆进 back/front 两层，保持人物前后关系。
       */
      const HOLE_TOP = dh + 5;
      const NEAR = isL ? C.wallL : C.wall;
      const END = C.wallEnd;

      /**
       * 洞口上沿的剖面：z 固定，返回洞口顶的高度。
       *
       * 平顶就是常数 HOLE_TOP；圆弧顶是以洞口中心 zc 为圆心、半径 = 半个洞宽（换算成 y）
       * 的半圆，起拱线 HS = HOLE_TOP − R。注意这套投影下 z 方向在屏幕上斜 45°，
       * 所以半圆投出来是个斜放的椭圆弧 —— 读起来仍然是「拱门」，不是正圆。
       * 洞太窄（半宽 < 8px）时直接退回平顶，否则画出来只是个看不出弧度的小疙瘩。
       */
      const zc = (z1 + z2) / 2;
      const HOLE_R = ((z2 - z1) * d) / 2;
      const isArch = style === 'arch' && HOLE_R >= 8;
      const HS = isArch ? HOLE_TOP - HOLE_R : HOLE_TOP;
      const topAt = (z: number): number => {
        if (!isArch) return HOLE_TOP;
        const t = (z - zc) * d;
        const k = 1 - (t * t) / (HOLE_R * HOLE_R);
        return HS + HOLE_R * Math.sqrt(k > 0 ? k : 0);
      };
      /** 洞口横向采样点：平顶只有 z1/z2 两点，拱顶按 ARC_N 等分弧 */
      const ARC_N = 10;
      const zSamples: number[] = [];
      const zStep = isArch ? ARC_N : 1;
      for (let i = 0; i <= zStep; i++) zSamples.push(z1 + (z2 - z1) * (i / zStep));

      /* x 固定面：墙的主侧面（只填色；柱子轮廓在最后用独立 line 画，避免被端面盖住） */
      const faceX = (x: number, za: number, zb: number, y0: number, fill: string, into: PaintCmd[]) => {
        if (zb - za < 0.004) return;
        into.push({
          k: 'poly',
          pts: [
            pj(geo, g, x, y0, za), pj(geo, g, x, yTopAt(za), za),
            pj(geo, g, x, yTopAt(zb), zb), pj(geo, g, x, y0, zb)
          ],
          fill
        });
      };
      /* z 固定面：端面 / 洞口内壁（只填色，边线统一在最后画一次） */
      const faceZ = (z: number, y1: number, fill: string, into: PaintCmd[]) => {
        into.push({
          k: 'poly',
          pts: [
            pj(geo, g, xB, 0, z), pj(geo, g, xF, 0, z),
            pj(geo, g, xF, y1, z), pj(geo, g, xB, y1, z)
          ],
          fill
        });
      };
      /* y 固定面：顶面 / 洞口上内壁 */
      const faceY = (y: number, za: number, zb: number, fill: string, into: PaintCmd[]) => {
        if (zb - za < 0.004) return;
        into.push({
          k: 'poly',
          pts: [
            pj(geo, g, xB, y, za), pj(geo, g, xF, y, za),
            pj(geo, g, xF, y, zb), pj(geo, g, xB, y, zb)
          ],
          fill
        });
      };
      /* 跨 z 的近侧面按 STAND_Z 分层（纵深规则统一走 splitDepthRange） */
      const addNearFace = (za: number, zb: number, y0: number) => {
        const a = Math.max(0, za), b = Math.min(1, zb);
        const depth = splitDepthRange(a, b);
        if (depth.back) faceX(xF, depth.back[0], depth.back[1], y0, NEAR, backWall);
        if (depth.front) faceX(xF, depth.front[0], depth.front[1], y0, NEAR, frontWall);
      };

      /**
       * 门框竖线（独立 line，最后画，避免被后画的 faceZ 端面盖掉）。
       *
       * 一扇门共有 4 条竖线（两根门柱各一条内沿 + 一条外沿），在近侧面 x=xF 上：
       *   · 外沿 = 墙体的前后端面角 z=0 / z=1 → 竖线完整，从地面 y=0 到墙顶 yTopAt(z)；
       *   · 内沿 = 门洞左右两沿 z=z1 / z=z2 → 竖线只到门洞顶 HOLE_TOP（上半段是过梁，无竖缝）。
       * 4 条端点全部由门洞参数 z1/z2/topAt(z)/yTopAt(z) 实时算出，门宽门高怎么调都跟着走，不会错位。
       *
       * v32：修正 v31「4 条全截半」的错 —— 外沿恢复完整，只截中间两条内沿。
       * v34：内沿顶端从常数 HOLE_TOP 改成 topAt(z) —— 拱门的门柱只到起拱线，
       *      再沿着弧往上描，否则两根柱子会戳出拱顶。
       */
      const seg = (a: Pt, b: Pt, into: PaintCmd[]) =>
        into.push({ k: 'line', a, b, stroke: C.wallEdge, w: 1.3 });
      /** 画一根竖线：x=xF、z 固定，从地面到 yTop。z 落在行走线上就整根归前/后层。 */
      const vEdge = (z: number, yTop: number) => {
        const side = classifyDepthRange(z, z);
        if (side === 'back') seg(pj(geo, g, xF, 0, z), pj(geo, g, xF, yTop, z), backWall);
        if (side === 'front') seg(pj(geo, g, xF, 0, z), pj(geo, g, xF, yTop, z), frontWall);
      };
      /** 跨 z 的横线（贴地斜边 / 门楣横线），按纵深规则拆层。 */
      const drawZEdge = (y: number, z0: number, z1: number) => {
        const depth = splitDepthRange(z0, z1);
        if (depth.back) seg(pj(geo, g, xF, y, depth.back[0]), pj(geo, g, xF, y, depth.back[1]), backWall);
        if (depth.front) seg(pj(geo, g, xF, y, depth.front[0]), pj(geo, g, xF, y, depth.front[1]), frontWall);
      };
      /**
       * 墙顶棱线 **已删除**（v34）。
       *
       * 以前沿 z 两端各取 yTopAt 描一条水平线，压在墙顶面上。现在墙顶往上有「墙顶补条」
       * （见 drawWall 末尾的 capTop），那条线不再是墙的边界，留着会在墙面上留一道横缝；
       * 而且补条的顶边已由楼板前立面接住，不需要再描。
       * 配置台 `关卡搭建平台.html` 的 drawWall 里同名同义的 zTopEdge 已一并删掉。
       */
      /** 洞口上沿的轮廓线：平顶一道横线，拱顶沿 topAt 描一串短线段 */
      const drawHoleTopEdge = () => {
        const cut = (za: number, zb: number, into: PaintCmd[]) => {
          if (zb - za < 0.002) return;
          into.push({
            k: 'line',
            a: pj(geo, g, xF, topAt(za), za),
            b: pj(geo, g, xF, topAt(zb), zb),
            stroke: C.wallEdge, w: 1.3
          });
        };
        for (let i = 0; i < zSamples.length - 1; i++) {
          const za = zSamples[i], zb = zSamples[i + 1];
          const depth = splitDepthRange(za, zb);
          if (depth.back) cut(depth.back[0], depth.back[1], backWall);
          if (depth.front) cut(depth.front[0], depth.front[1], frontWall);
        }
      };
      const outlinePost = (za: number, zb: number, withHole: boolean) => {
        const a = Math.max(0, za), b = Math.min(1, zb);
        // 端点贴着 z=0/z=1 的是墙端面外沿 → 完整；贴着门洞 z1/z2 的是内沿 → 只到洞口上沿。
        const outerA = a <= 0.001 || a >= 0.999;
        const outerB = b <= 0.001 || b >= 0.999;
        // 前段（z>STAND_Z）的竖线走 frontWall，是最后画的，拉到 capTop 会从楼板里戳出来
        // → 前段仍旧收到 yTopAt，只有后段跟着补条一起抬到 capTop（后段会被楼板盖住）
        vEdge(a, withHole && !outerA ? topAt(a) : (a <= STAND_Z ? capTop(a) : yTopAt(a)));
        vEdge(b, withHole && !outerB ? topAt(b) : (b <= STAND_Z ? capTop(b) : yTopAt(b)));
        drawZEdge(0, a, b);   // 贴地斜边（门垛底边），有门/无门都保留
      };

      /* ① 墙体顶面和上近侧面 */
      faceY(yTopAt(0), 0, 1, END, backWall);
      if (hasDoor) {
        addNearFace(0, z1, 0);
        addNearFace(z2, 1, 0);
        /* 洞口上方那道墙带：平顶是一整条矩形，拱顶是一条条跟着弧走的窄带 */
        for (let i = 0; i < zSamples.length - 1; i++) {
          const za = zSamples[i], zb = zSamples[i + 1];
          const band = (a0: number, b0: number, into: PaintCmd[]) => {
            if (b0 - a0 < 0.002) return;
            into.push({
              k: 'poly',
              pts: [
                pj(geo, g, xF, topAt(a0), a0), pj(geo, g, xF, yTopAt(a0), a0),
                pj(geo, g, xF, yTopAt(b0), b0), pj(geo, g, xF, topAt(b0), b0)
              ],
              fill: NEAR
            });
          };
          const depth = splitDepthRange(za, zb);
          if (depth.back) band(depth.back[0], depth.back[1], backWall);
          if (depth.front) band(depth.front[0], depth.front[1], frontWall);
        }
      } else {
        addNearFace(0, 1, 0);
      }

      /*
       * ② 洞口侧壁 + ③ 前后端面：z 固定面（投影后是横平竖直的矩形）。
       *
       * 这些面统一用主墙色 NEAR，不再用 wallEnd 的对比色 —— 否则在这套投影下，
       * z 固定面必然和门洞的 45° 斜边不平行，深浅一差就读成「贴在门楣上的方板」。
       * 同色之后厚度还在（面本身仍生成），但视觉上读作一整块挖了洞的墙。
       * 门洞顶面（过梁底）仍用 END，保留明暗层次。
       */
      if (hasDoor) {
        /* 内侧壁只到洞口上沿：平顶 = HOLE_TOP，拱顶 = 起拱线 HS */
        faceZ(z1, topAt(z1), NEAR, backWall);
        faceZ(z2, topAt(z2), NEAR, frontWall);
        /* 洞口上内壁：平顶一整块，拱顶沿弧一刀一刀切 */
        for (let i = 0; i < zSamples.length - 1; i++) {
          const za = zSamples[i], zb = zSamples[i + 1];
          const soffit = (a0: number, b0: number, into: PaintCmd[]) => {
            if (b0 - a0 < 0.002) return;
            into.push({
              k: 'poly',
              pts: [
                pj(geo, g, xB, topAt(a0), a0), pj(geo, g, xF, topAt(a0), a0),
                pj(geo, g, xF, topAt(b0), b0), pj(geo, g, xB, topAt(b0), b0)
              ],
              fill: END
            });
          };
          const depth = splitDepthRange(za, zb);
          if (depth.back) soffit(depth.back[0], depth.back[1], backWall);
          if (depth.front) soffit(depth.front[0], depth.front[1], frontWall);
        }
      }

      /* 前后端面：完整墙厚，不挖洞（同主墙色） */
      faceZ(0, yTopAt(0), NEAR, backWall);
      faceZ(1, yTopAt(1), NEAR, frontWall);

      /*
       * ⑤ 墙顶补条（修「一面墙两个颜色」，v34）
       *
       * 后墙是 z=0 的整块矩形、高 bh；侧墙顶 yTopAt 投在 bhT−d，比后墙顶边低 TP+d
       * （bh=180/TP=18/d=34 时正好 52px）。于是每道墙上方都露出一条后墙的 #c9a878
       * 浅色横带，箱体两端最扎眼 —— 用户两次圈出来的都是这条带。
       *
       * 补到**天花板底面 bh**（不是 bh + d·z，理由见 capTop 的注释）：
       * 上沿与天花板底面严格重合，天花板一定盖得住它；本层天花板 = 下一层循环的
       * plate，顶层 = ⑦ 屋面板，都是后画的。
       * 只进 backWall：frontWall 是运行时压在最上层的分组，进去会把楼板前立面糊掉。
       */
      backWall.push({
        k: 'poly',
        pts: [
          pj(geo, g, xF, yTopAt(0), 0), pj(geo, g, xF, yTopAt(1), 1),
          pj(geo, g, xF, capTop(1), 1), pj(geo, g, xF, capTop(0), 0)
        ],
        fill: NEAR
      });

      /* 最后画门框轮廓（独立 line，压在所有填色之上） */
      if (hasDoor) {
        outlinePost(0, z1, true);
        outlinePost(z2, 1, true);
        /* 门洞上沿轮廓：平顶一道横线，拱顶沿弧描一串短线段。
           它正好接上左右两根门柱内侧竖线的顶端，构成完整的门框 ∩ 形（拱门则是 ⌒ 形）。 */
        drawHoleTopEdge();
      } else {
        outlinePost(0, 1, false);
      }

      body.push(...backWall);
      layerFronts.push(...frontWall);   // 底图补全前段，供非人物楼层也能看到完整墙

      /**
       * 每面墙都登记一行 —— 不只是有门的。
       *
       * 没门的墙也登记：人物贴到实墙时，前段墙同样应该遮住人物近侧。
       * 门墙与实墙只差 seg() 是否挖洞，前后层规则完全一致。
       *
       * doorX0/doorX1 是这个门洞在屏幕上的**横向区间**（左沿 / 右沿），
       * 取 z2 与 z1 —— 洞口只到 z2，用 z=1 算会把左沿多算。
       * 调试脚本正是拿它和人物屏幕 x 比对。
       */
      fronts.push({
        x0: pj(geo, g, xB, 0, 1).x,
        x1: pj(geo, g, xF, 0, 0).x,
        layer: 1 + (geo.layers.length - 1 - r),   // geo 下标 → 地形层（与 s.layer 同一套）
        standX: pj(geo, g, xF, 0, STAND_Z).x,
        boundaryX: pj(geo, g, bx, 0, STAND_Z).x,
        doorX0: hasDoor ? pj(geo, g, xF, 0, z2).x : 0,
        doorX1: hasDoor ? pj(geo, g, xF, 0, z1).x : 0,
        cmds: frontWall
      });
    };

    // ④ 墙按 x 排序；本层向上爬的梯段排在本层墙体之后
    const jobs: Array<{ x: number; fn: () => void }> = [];
    jobs.push({ x: 0, fn: () => drawWall(0, g.doors[0] === true, 0) });
    let wx = 0;
    for (let c = 0; c < g.n; c++) {
      wx += g.ws[c];
      const bxv = wx;
      const wi = c + 1;
      jobs.push({ x: bxv, fn: () => drawWall(bxv, g.doors[wi] === true, wi) });
    }
    jobs.sort((a, b) => a.x - b.x);
    for (const j of jobs) j.fn();
    // 本层所有墙画完后，再统一叠本层前段：后段(远)在前、前段(近)在后，遮挡顺序正确。
    // 这样底图里的墙是完整的一整块，非人物楼层不会再「只剩一半」。
    body.push(...layerFronts);

    /**
     * 梯子整段排在本层，不延后。
     *
     * 洞口开在**上一层**的楼板上，而那块楼板是下一轮循环才画的 —— 也就是说楼板天然
     * 排在梯子之后，会把梯子压住，只从洞口里露出一小段。这就是「地板遮住梯子」。
     *
     * 曾经试过把梯子推迟到上一层画完再画（好让它露在板面上），结果是整段梯子压在
     * 楼板之上，看着像贴在地板上、透视全错。也不再需要把洞口开成贯穿纵深的长槽 ——
     * 洞口做小、梯子截在板顶就够了。
     */
    /**
     * 屋顶段的洞口内壁（切口面）。
     *
     * 内壁在洞口**远侧**（z 更小），必须排在梯子之前 —— 反过来，内壁那条 TP 高的带子
     * 会正好盖住梯子顶端（梯顶距洞口远沿只有 (zTop−z0)·d 的投影量，比 TP 还小）。
     * 屋顶板本身在循环之后才画，靠真挖洞把这些面露出来。
     */
    if (r === geo.layers.length - 1) {
      const rh = holeFaces[r];
      if (rh) body.push(...rh);
    }

    for (const sg of geo.stairs) if (sg.layer === r) drawStair(sg, body);
  }

  /* ---------------- 屋顶板（只盖顶层自己的宽度，不外扩） ---------------- */
  const top = geo.top;
  const topSpan: LayerGeo = { ...top, p0: top.off, p1: top.off + top.total };
  /* 屋顶段洞口的内壁已经在最后一层循环里、梯子之前画过了（见上），这里只画屋面板本身 */
  plate(topSpan, top.bh, holesOf(geo, top.userR, true), body, pre);

  /* 洞口本身由 plate() 真挖出来（cutRect），穿过洞口的梯子画在楼板之前、
     天然从洞里露出来 —— 不再重画整段梯子，也就不再依赖 Mask 裁剪。
     （旧的裁剪组实机没生效：整段梯子被画到楼板之上，看着像贴着板外皮还捅出地面。） */

  return { back: [...pre, ...body, ...plug], front: fronts };
}

/* ===========================================================================
   调试验收：指令 → SVG（只在 node 里用，不进包）
   =========================================================================== */
export function toSvg(cmds: PaintCmd[], w: number, h: number, bg: string): string {
  const r1 = (v: number) => Math.round(v * 10) / 10;
  let defs = '';
  let n = 0;
  const walk = (list: PaintCmd[]): string => {
    let s = '';
    for (const c of list) {
      if (c.k === 'poly') {
        const pts = c.pts.map(p => r1(p.x) + ',' + r1(p.y)).join(' ');
        s += `<polygon points="${pts}" fill="${c.fill || 'none'}" stroke="${c.stroke || 'none'}"`
          + ` stroke-width="${c.w ?? 1}" stroke-linejoin="round"/>`;
      } else if (c.k === 'line') {
        s += `<line x1="${r1(c.a.x)}" y1="${r1(c.a.y)}" x2="${r1(c.b.x)}" y2="${r1(c.b.y)}"`
          + ` stroke="${c.stroke}" stroke-width="${c.w}" opacity="${c.alpha ?? 1}"/>`;
      } else {
        const id = 'clip' + (n++);
        const pts = c.clip.map(p => r1(p.x) + ',' + r1(p.y)).join(' ');
        defs += `<clipPath id="${id}"><polygon points="${pts}"/></clipPath>`;
        s += `<g clip-path="url(#${id})">` + walk(c.cmds) + '</g>';
      }
    }
    return s;
  };
  const inner = walk(cmds);
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w)}" height="${Math.round(h)}"`
    + ` viewBox="0 0 ${Math.round(w)} ${Math.round(h)}">`;
  s += `<rect x="0" y="0" width="${Math.round(w)}" height="${Math.round(h)}" fill="${bg}"/>`;
  s += `<defs>${defs}</defs>`;
  // 指令用的是 Cocos 口径（y 向上），SVG 是 y 向下 → 整体翻一次
  s += `<g transform="translate(${r1(w / 2)},${r1(h / 2)}) scale(1,-1)">` + inner + '</g>';
  s += '</svg>';
  return s;
}
