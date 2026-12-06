/**
 * 关卡数据加载与布局计算（纯逻辑，不 import 'cc'）
 * ---------------------------------------------------------------------------
 * 拆成纯逻辑是有意的：这份文件可以直接在 node 里跑（见 tests/level-smoke.mjs），
 * 不需要打开 Cocos 编辑器就能验证「搭建平台导出的 JSON 能不能被正确解析」。
 * 真正从 assets/resources 读文件的部分在 LevelAsset.ts。
 *
 * 校验策略：**不抛异常，只做夹取 + 兜底**。
 * 关卡数据是美术/策划手搭的，一关坏了不应该让整个游戏起不来；
 * 有问题的字段夹到合法区间，同时记一条 warning 方便排查。
 */

import { BOX_RULE, LEVEL_SCHEMA } from './LevelTypes';
import type {
  LevelBox,
  LevelData,
  LevelEntity,
  LevelLayer,
  LevelStair
} from './LevelTypes';

export interface LoadResult {
  data: LevelData;
  warnings: string[];
}

const MAX_LAYERS = 10;
const MAX_ROOMS = 10;

function num(v: unknown, lo: number, hi: number, def: number): number {
  const n = typeof v === 'number' ? v : parseFloat(String(v));
  if (!isFinite(n)) return def;
  return Math.max(lo, Math.min(hi, n));
}

function int(v: unknown, lo: number, hi: number, def: number): number {
  return Math.round(num(v, lo, hi, def));
}

function boolArray(v: unknown, len: number, def: boolean): boolean[] {
  const src = Array.isArray(v) ? v : [];
  const out: boolean[] = [];
  for (let i = 0; i < len; i++) out.push(typeof src[i] === 'boolean' ? src[i] : def);
  return out;
}

/** 缺省箱体口径：与搭建平台默认值一致 */
export function defaultBox(): LevelBox {
  return {
    rule: BOX_RULE,
    roomWidth: 170,
    depth: 44,
    wallThickness: 22,
    plateThickness: 18,
    layerHeight: 150,
    stairWidth: 30,
    stairSteps: 8
  };
}

/**
 * 把任意来源（导出文件 / 存档 / 网络）的对象解析成可靠的 LevelData。
 * 不抛异常；所有越界值都会被夹回合法区间并记 warning。
 */
export function parseLevel(raw: unknown): LoadResult {
  const warnings: string[] = [];
  const src = (raw && typeof raw === 'object' ? raw : {}) as any;

  if (src.schema && src.schema !== LEVEL_SCHEMA) {
    warnings.push(`schema 不是 ${LEVEL_SCHEMA}（实际 ${src.schema}），按同级结构尽力解析`);
  }

  const b = (src.box || {}) as any;
  if (b.rule && b.rule !== BOX_RULE) {
    warnings.push(`箱体口径 ${b.rule} 与当前渲染器 ${BOX_RULE} 不一致，几何可能需要重录`);
  }
  const box: LevelBox = {
    rule: BOX_RULE,
    roomWidth: num(b.roomWidth, 100, 320, 170),
    depth: num(b.depth, 18, 96, 44),
    wallThickness: num(b.wallThickness, 0, 48, 22),
    plateThickness: num(b.plateThickness, 6, 44, 18),
    layerHeight: num(b.layerHeight, 90, 240, 150),
    stairWidth: num(b.stairWidth, 20, 64, 30),
    stairSteps: int(b.stairSteps, 4, 16, 8)
  };

  const srcLayers = Array.isArray(src.layers) ? src.layers : [];
  const layers: LevelLayer[] = [];
  for (let r = 0; r < srcLayers.length && r < MAX_LAYERS; r++) {
    const sl = (srcLayers[r] || {}) as any;
    const count = int(sl.count, 0, MAX_ROOMS, 0);

    // widths 优先用导出里的实际值；缺了就用默认宽补齐（老数据兜底）
    const rawW = Array.isArray(sl.widths) ? sl.widths : [];
    const widths: number[] = [];
    for (let i = 0; i < count; i++) widths.push(num(rawW[i], 60, 400, box.roomWidth));

    // 门洞宽度：长度和 doors 一样的数组，0 / 缺失 = 跟随默认（公式在 LevelBoxPainter 里）
    const rawDW = Array.isArray(sl.doorWidths) ? sl.doorWidths : [];
    const doorWidths: number[] = [];
    for (let c = 0; c <= count; c++) doorWidths.push(num(rawDW[c], 0, 160, 0));

    layers.push({
      index: r,
      count,
      stretch: num(sl.stretch, 0.5, 2, 1),
      offset: num(sl.offset, -800, 800, 0),
      widths,
      widthPinned: boolArray(sl.widthPinned, count, false),
      // 内墙默认开门、最外两道墙默认不开：与搭建平台的默认口径一致
      doors: boolArray(sl.doors, count + 1, false).map((v, c) => {
        const hasExplicit = Array.isArray(sl.doors) && typeof sl.doors[c] === 'boolean';
        return hasExplicit ? v : (c > 0 && c < count);
      }),
      doorWidths,
      totalWidth: widths.reduce((a, w) => a + w, 0)
    });
  }
  if (!layers.length) warnings.push('layers 为空，关卡没有可渲染的楼层');

  const srcStairs = Array.isArray(src.stairs) ? src.stairs : [];
  const stairs: LevelStair[] = [];
  for (const s0 of srcStairs) {
    const s = (s0 || {}) as any;
    // 顶层也能有楼梯（上屋顶），所以上界是 MAX_LAYERS - 1 而不是 -2
    const fromLayer = int(s.fromLayer, 0, MAX_LAYERS - 1, 0);
    const toRoof = s.toRoof === true;
    const st: LevelStair = {
      fromLayer,
      fromRoom: int(s.fromRoom, 0, MAX_ROOMS - 1, 0),
      toLayer: toRoof ? -1 : fromLayer + 1,
      toRoom: toRoof ? -1 : int(s.toRoom, 0, MAX_ROOMS - 1, 0),
      toRoof,
      dir: s.dir === 'L' || s.dir === 'R' ? s.dir : 'auto',
      // 老存档的 in/out 表示纵深，已废弃；统一归到「贴左墙」
      pos: (s.pos === 'mid' || s.pos === 'right') ? s.pos : 'left',
      width: num(s.width, 22, 64, box.stairWidth),
      steps: int(s.steps, 4, 16, box.stairSteps),
      // v47/v63：这两个字段是「把几何梯对准 AI 底图梯」的旋钮。
      // 以前漏了 dx，台面上调完导出，游戏里根本没生效 —— 人物自然对不上素材楼梯。
      dx: Number.isFinite(Number(s.dx)) ? Number(s.dx) : undefined,
      artPath: Array.isArray(s.artPath)
        ? s.artPath
            .filter((q: unknown) => Array.isArray(q) && q.length >= 2 && q.slice(0, 2).every((n: unknown) => Number.isFinite(Number(n))))
            .map((q: number[]) => [Number(q[0]), Number(q[1])])
        : undefined
    };
    const lo = layers[st.fromLayer];
    const up = layers[st.toLayer];
    if (!lo || lo.count === 0) {
      warnings.push(`楼梯 ${st.fromLayer} 这一层没有房间，已忽略`);
      continue;
    }
    if (!toRoof && (!up || up.count === 0)) {
      warnings.push(`楼梯 ${st.fromLayer}→${st.toLayer} 的上层没有房间，已忽略`);
      continue;
    }
    st.fromRoom = Math.min(st.fromRoom, lo.count - 1);
    if (!toRoof && up) st.toRoom = Math.min(st.toRoom, up.count - 1);
    stairs.push(st);
  }

  const srcEnts = Array.isArray(src.entities) ? src.entities : [];
  const entities: LevelEntity[] = [];
  for (const e0 of srcEnts) {
    const e = (e0 || {}) as any;
    const layer = int(e.layer, 0, MAX_LAYERS - 1, 0);
    const L = layers[layer];
    if (!L || L.count === 0) {
      warnings.push(`事件点落在空层 ${layer}，已忽略`);
      continue;
    }
    entities.push({
      type: ['spawn', 'exit', 'chest', 'enemy', 'ad', 'portal', 'spot', 'npc'].includes(e.type) ? e.type : 'chest',
      layer,
      room: Math.min(int(e.room, 0, MAX_ROOMS - 1, 0), L.count - 1),
      u: num(e.u, 0, 1, 0.5),
      v: num(e.v, 0, 1, 0.5),
      onRoof: e.onRoof === true,
      ...(e.type === 'spot' ? { action: e.action === true } : {}),
      ...(e.type === 'npc' ? {
        role: typeof e.role === 'string' ? e.role : 'bystander',
        name: typeof e.name === 'string' ? e.name : '',
        line: typeof e.line === 'string' ? e.line : ''
      } : {}),
      label: typeof e.label === 'string' ? e.label : ''
    });
  }

  const th = (src.theme || {}) as any;
  const data: LevelData = {
    schema: LEVEL_SCHEMA,
    schemaVersion: 1,
    id: typeof src.id === 'string' ? src.id : 'level',
    name: typeof src.name === 'string' ? src.name : '未命名关卡',
    chapter: int(src.chapter, 1, 81, 1),
    index: int(src.index, 1, 99, 1),
    book: {
      no: int(src.book && src.book.no, 1, 10, 1),
      name: typeof (src.book && src.book.name) === 'string' ? src.book.name : ''
    },
    note: typeof src.note === 'string' ? src.note : '',
    box,
    layers,
    stairs,
    entities,
    theme: {
      id: typeof th.id === 'string' ? th.id : 'wood',
      colors: (th.colors && typeof th.colors === 'object') ? th.colors : {},
      materials: (th.materials && typeof th.materials === 'object') ? th.materials : {}
    },
    // 美术素材：搭建平台替换的底图 / 贴图门 / 房间贴图，原样带到运行时。
    // 兼容两种命名：artBase（新）与 theme 里可能残留的同名键。
    artBase: typeof src.artBase === 'string' ? src.artBase : '',
    // 底图落位旋钮：老关卡没有就按搭建平台默认值 1/0/0 处理
    artFit: (src.artFit && typeof src.artFit === 'object')
      ? {
          scale: num(src.artFit.scale, 0.5, 3, 1),
          x: num(src.artFit.x, -600, 600, 0),
          y: num(src.artFit.y, -600, 600, 0)
        }
      : undefined,
    artDoors: Array.isArray(src.artDoors)
      ? src.artDoors.filter((d: any) => d && Array.isArray(d.pts) && typeof d.tex === 'string')
        .map((d: any) => ({
          pts: d.pts.map((q: any) => [num(q?.[0], 0, 1, 0), num(q?.[1], 0, 1, 0)]),
          tex: d.tex,
          arch: num(d.arch, 0, 0.6, 0),
          wv: int(d.wv, -2, 2, 0),
          swing: d.swing === -1 ? -1 : 1
        }))
      : [],
    roomArt: (src.roomArt && typeof src.roomArt === 'object' && !Array.isArray(src.roomArt))
      ? Object.assign({}, src.roomArt) : {},
    /*
     * 前景遮挡矩形（搭建平台「遮挡」页签里手标的 artFg）。
     *
     * v41 补：这个字段此前**根本没有被解析**——LevelTypes 里声明了、LevelArt 里
     * 也读了，但组装 LevelData 时漏了一行，于是运行时 level.artFg 恒为 undefined，
     * attachLevelForeground() 第一句就 return null。表现就是「管理台里遮挡标得
     * 好好的，进游戏完全按几何前墙走、柱子旁边整片错位」。
     *
     * 格式：[u0, v0, u1, v1, layer]，u/v 是**底图归一化坐标**（跟着底图走，不随 artFit 变），
     * layer 是楼层下标。夹取策略与其它字段一致：坏行直接丢，好行夹到合法区间。
     */
    artFg: Array.isArray(src.artFg)
      ? (src.artFg as any[])
        .filter((r: any) => Array.isArray(r) && r.length >= 4)
        .map((r: any) => {
          const a = num(r[0], 0, 1, 0), b = num(r[1], 0, 1, 0);
          const c = num(r[2], 0, 1, 0), e = num(r[3], 0, 1, 0);
          return [
            Math.min(a, c), Math.min(b, e), Math.max(a, c), Math.max(b, e),
            int(r[4], 0, MAX_LAYERS - 1, 0)
          ];
        })
        // 退化矩形（宽或高为 0）会让 GRAPHICS_STENCIL 变成空模板，直接剔掉
        .filter((r: number[]) => r[2] - r[0] > 1e-4 && r[3] - r[1] > 1e-4)
      : []
  };

  return { data, warnings };
}

/** 章包解析：接受 chapter 包或单个 level，统一返回关卡数组 */
export function parseChapter(raw: unknown): { levels: LevelData[]; warnings: string[] } {
  const src = (raw && typeof raw === 'object' ? raw : {}) as any;
  const out: LevelData[] = [];
  const warnings: string[] = [];

  if (Array.isArray(src.levels)) {
    for (const lv of src.levels) {
      const r = parseLevel(lv);
      out.push(r.data);
      warnings.push(...r.warnings.map(w => `[${r.data.id}] ${w}`));
    }
  } else {
    const r = parseLevel(src);
    out.push(r.data);
    warnings.push(...r.warnings);
  }
  return { levels: out, warnings };
}

/* ===========================================================================
   布局计算：把「层 × 房间」摊成可以直接喂给渲染器的矩形列表
   ---------------------------------------------------------------------------
   坐标系与箱体一致：x 向右、y 向上（**不是** Cocos 的 y 向下）。
   调用方按自己的需要再翻转；这里只管几何本身。
   =========================================================================== */

export interface RoomRect {
  layer: number;
  room: number;
  /** 房间左沿在箱体局部坐标里的 x（已含该层 offset） */
  x: number;
  /** 房间宽 */
  w: number;
  /** 房间高 = layerHeight × stretch */
  h: number;
  /** 房间底沿的 y（0 = 地基，往上累加） */
  y: number;
  /** 这一层总共多宽，用来判断左右外墙 */
  layerTotalWidth: number;
  /** 是否本层最左 / 最右一间（外墙不开门、要额外画厚度） */
  atLeftEdge: boolean;
  atRightEdge: boolean;
}

export interface LevelLayout {
  rooms: RoomRect[];
  /** 整个关卡的总高（所有层高之和） */
  totalHeight: number;
  /** x 的最小 / 最大值（含每层 offset），用于算相机边界 */
  minX: number;
  maxX: number;
}

/** 把 level 摊平成房间矩形列表。空层会被跳过，但高度仍计入（台阶感）。 */
export function computeLayout(data: LevelData): LevelLayout {
  const rooms: RoomRect[] = [];
  let y = 0;
  let minX = Infinity;
  let maxX = -Infinity;

  for (const L of data.layers) {
    const h = data.box.layerHeight * L.stretch;
    if (L.count > 0) {
      let x = L.offset;
      for (let i = 0; i < L.count; i++) {
        const w = L.widths[i];
        rooms.push({
          layer: L.index,
          room: i,
          x,
          w,
          h,
          y,
          layerTotalWidth: L.totalWidth,
          atLeftEdge: i === 0,
          atRightEdge: i === L.count - 1
        });
        x += w;
      }
      minX = Math.min(minX, L.offset);
      maxX = Math.max(maxX, L.offset + L.totalWidth);
    }
    y += h;
  }

  if (!isFinite(minX)) { minX = 0; maxX = data.box.roomWidth; }

  return { rooms, totalHeight: y, minX, maxX };
}

/** 取某个房间的矩形；层为空或下标越界返回 null */
export function roomRect(layout: LevelLayout, layer: number, room: number): RoomRect | null {
  return layout.rooms.find(r => r.layer === layer && r.room === room) || null;
}

/** 事件点在箱体局部坐标里的位置（x, y）—— u/v 是房内归一化比例 */
export function entityPosition(data: LevelData, layout: LevelLayout, e: LevelEntity): { x: number; y: number } | null {
  const r = roomRect(layout, e.layer, e.room);
  if (!r) return null;
  return { x: r.x + e.u * r.w, y: r.y + r.h * 0.5 };
}

/** 楼梯两端的地面坐标（不含垂直高度，交给渲染器算阶梯） */
export function stairSpan(data: LevelData, layout: LevelLayout, st: LevelStair): {
  fromX: number; fromY: number; toX: number; toY: number; run: number;
} | null {
  const lo = roomRect(layout, st.fromLayer, st.fromRoom);
  const up = roomRect(layout, st.toLayer, st.toRoom);
  if (!lo || !up) return null;
  // 梯子的爬升长度受房间宽限制（房间纵深只有几十像素，沿纵深爬等于竖梯子）
  const pad = (lo.atLeftEdge || lo.atRightEdge ? data.box.wallThickness : data.box.wallThickness / 2) + 3;
  const axisMax = Math.max(40, lo.w - pad * 2);
  const run = Math.min(axisMax, Math.max(48, Math.round(lo.h * 0.78)));
  return {
    fromX: lo.x + lo.w * 0.5,
    fromY: lo.y,
    toX: up.x + up.w * 0.5,
    toY: up.y,
    run
  };
}
