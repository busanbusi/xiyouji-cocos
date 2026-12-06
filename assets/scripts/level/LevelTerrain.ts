/**
 * 关卡数据 → 地形运行时数据（纯逻辑 · 不 import 'cc'）
 * ===========================================================================
 * 玩案子系统（移动 / 搜索 / 战斗 / 撤离 / 迷雾 / 相机）只认 TerrainDef，
 * 这里把「箱体关卡」翻译成同一套结构，好处是**玩法一行都不用改**，
 * 换掉的只是「地图从哪来」和「画面怎么画」。
 *
 * 坐标沿用箱体投影：P(g,x,y,z) = (g.off + x − z·d + ox,  g.baseY + y − z·d + oy)
 * 角色沿 z = STAND_Z（= 0.5，房间纵深正中）这条线走 —— 用户要求「在房间中间走」。
 *
 * 基准平面是**墙面 xF**，不是墙厚中线 bx：standOff 里补的那个 WT/2 就是从 bx 到 xF。
 * 这样「门洞中心 = pj(xF, z=STAND_Z)」和「人物 = pj(xF, z=STAND_Z)」是同一个点，
 * 门居中与人居中可以同时成立（上一版沿 bx 走，两者互斥，只能顾一头）。
 * 完整推导见 LevelBoxLayout.STAND_Z 的注释。
 *
 * 楼层编号约定（沿用旧地形）：**下标 0 = 最上面**，越往下越大。
 *   0        屋顶（虚拟层，只在屋顶有一段梯子上来，撤离点在这层）
 *   1..n     真实楼层，1 = 关卡最顶层
 * 这样 ladderFor(from, -1) 天然就能把人送上屋顶，不用给玩法加特例。
 */

import type { LevelData } from './LevelTypes';
import { buildGeometry, STAND_Z } from './LevelBoxLayout';
import type { LayerGeo, LevelGeometry } from './LevelBoxLayout';
import type { TerrainDef, TerrainRoom, TerrainLadder, WalkBand, WalkLimit } from '../core/Terrain';
import { BattleLayout } from '../core/ThemeTokens';

/** 角色站立线纵深：与绘制侧判前后遮挡用的是同一个常量，从几何内核转出 */
export { STAND_Z };

export interface LevelTerrainResult {
  terrain: TerrainDef;
  geo: LevelGeometry;
  /** 关卡层下标（geo.layers 下标）→ 地形层下标 */
  layerToTerrain: number[];
  /** 地形层下标 → 关卡层下标；屋顶为 -1 */
  terrainToLayer: number[];
}

const ROOM_NAMES = ['前厅', '厢房', '偏殿', '后堂', '耳室', '廊道', '阁楼', '斋房', '库房', '经堂'];

export function terrainFromLevel(data: LevelData): LevelTerrainResult {
  const geo = buildGeometry(data);
  const nLev = geo.layers.length;
  const d = geo.box.depth;

  /* ---------- 楼层映射 ---------- */
  const layerToTerrain: number[] = [];      // geo.layers 下标 → 地形层
  for (let j = 0; j < nLev; j++) layerToTerrain.push(1 + (nLev - 1 - j));
  const terrainToLayer: number[] = [-1];    // 0 是屋顶
  for (let j = nLev - 1; j >= 0; j--) terrainToLayer.push(j);

  /** 某地形层的地板线（角色脚底 y） */
  const floorOf = (t: number): number => {
    if (t === 0) {
      const top = geo.top;
      // 屋顶地板线必须和普通层用同一个纵深口径：屋顶梯的踏面前沿也在 z=STAND_Z。
      // 旧版这里写死 0.35，比梯顶前沿(zBase=0.49)靠后 → 玩家爬到屋顶梯顶端时
      // 脚底比踏面高 (0.49−0.35)·d ≈ 6px，实机看着就是「悬在楼梯上空」。
      return top.baseY + top.bh + geo.oy - STAND_Z * d;
    }
    const g = geo.layers[terrainToLayer[t]];
    return g.baseY + geo.oy - STAND_Z * d;
  };

  const floorLines: number[] = [];
  for (let t = 0; t <= nLev; t++) floorLines.push(floorOf(t));

  /* ---------- 房间 ---------- */
  const rooms: TerrainRoom[] = [];
  for (let t = 1; t <= nLev; t++) {
    const j = terrainToLayer[t];
    const g = geo.layers[j];
    let ax = 0;
    for (let i = 0; i < g.n; i++) {
      const w = g.ws[i];
      rooms.push({
        id: 'L' + t + 'R' + i,
        name: (nLev - t + 1) + '层 · ' + (ROOM_NAMES[i % ROOM_NAMES.length]),
        x: g.off + ax + w / 2 + geo.ox - STAND_Z * d,
        y: g.baseY + geo.oy - STAND_Z * d + g.bh / 2,
        w,
        h: g.bh,
        layer: t
      });
      ax += w;
    }
  }

  /* ---------- 梯子（关卡里的楼梯 → 玩法里的换层通道） ---------- */
  const ladders: TerrainLadder[] = [];
  let lid = 0;
  for (const sg of geo.stairs) {
    const fromLevel = sg.layer;
    const fromT = layerToTerrain[fromLevel];
    const toT = sg.roof ? 0 : layerToTerrain[fromLevel + 1];
    if (toT === undefined || toT < 0) continue;
    /**
     * v62.2：人物脚踩的纵深 + 爬升轨迹的两个端点。
     *
     * 斜梯（left/right）占 z∈[uz0, uz0+wid]，而人物走 z=STAND_Z 这条线，脚必须踩在
     * **踏面前沿**（zBase）上。旧版顶端用了 zTop（贴墙那一侧），落点比真实踏面偏右
     * (zBase − zTop)·d ≈ 20px —— 实机表现就是「人悬在楼梯外面」，爬到顶还会拐进墙里。
     * 现在两端一律用 zBase，轨迹正好压在侧板剖面那条线上。
     *
     * 直梯（mid）两端 z 相同（v62.2 起），取**梯身中线**，两端同 x ——
     * 旧版 xBottom→xTop 横跨整架梯子的宽度，人是斜着穿过梯子的，不是直上直下。
     */
    const isMid = sg.pos === 'mid';
    const zFoot = isMid ? sg.zTop : sg.zBase;
    const px = sg.gL.off + sg.ux0 + sg.du * sg.run * 0.5 - zFoot * d + geo.ox;
    const xBottom = isMid ? px : sg.gL.off + sg.ux0 - zFoot * d + geo.ox;
    const xTop = isMid ? px : sg.gL.off + sg.ux0 + sg.du * sg.run - zFoot * d + geo.ox;
    const yBottom = floorLines[Math.max(fromT, toT)];
    const yTop = floorLines[Math.min(fromT, toT)];
    // artPath：相对梯脚 (xBottom,yBottom) 的偏移点，用来让爬升折线贴住底图里画出来的楼梯。
    // 老关卡没有这个字段就走原来的直线，行为完全不变。
    const rawPath = (sg as unknown as { artPath?: unknown }).artPath;
    let path: TerrainLadder['path'] | undefined;
    if (Array.isArray(rawPath) && rawPath.length >= 2) {
      const pts = rawPath
        .filter(q => Array.isArray(q) && q.length >= 2 && q.slice(0, 2).every(Number.isFinite))
        .map(q => ({ x: xBottom + Number(q[0]), y: yBottom + Number(q[1]) }))
        .sort((a, b) => a.y - b.y);
      if (pts.length >= 2) path = pts;
    }
    ladders.push({
      id: lid++,
      x: px,
      xBottom, xTop,
      from: fromT,
      to: toT,
      yTop, yBottom,
      gate: false,
      ...(path ? { path } : {})
    });
  }

  /* ---------- 封门：卡在「上屋顶」那道梯子脚下 ---------- */
  const extractLayer = 0;                 // 撤离层 = 屋顶（虚拟层 0）
  const entryStair = geo.stairs.find(s => s.roof) || geo.stairs.find(s => !s.roof && s.layer === nLev - 2);
  const gateBaseLayer = entryStair ? layerToTerrain[entryStair.layer] : nLev;
  /*
   * v50b：门牌移到「楼梯口」（梯段下端）而不是梯段半腰。
   * LevelBoxLayout 的口径：ux0 = 脚下那一端，ux0 + du*run = 靠墙的上端；
   * 深度投影在脚下取 zBase（上端才是 zTop）。旧版取中点和中间深度，
   * 门牌就悬在楼梯中间，玩家看着像「门在半空、楼梯上不去」。
   */
  const gateX = entryStair
    ? entryStair.gL.off + entryStair.ux0 - entryStair.zBase * d + geo.ox
    : 0;
  const gate: TerrainDef['gate'] = {
    x: gateX,
    y: floorLines[gateBaseLayer] + 28,
    w: 48,
    h: 56,
    ladder: entryStair ? (ladders.find(l => l.from === layerToTerrain[entryStair.layer])?.id ?? 0) : 0
  };

  /* ---------- 出生 / 撤离 ---------- */
  const spawnEnt = data.entities.find(e => e.type === 'spawn');
  const exitEnt = data.entities.find(e => e.type === 'exit');

  const startT = spawnEnt ? layerToTerrain[Math.min(spawnEnt.layer, nLev - 1)] : nLev;
  const startRoom = spawnEnt ? Math.min(spawnEnt.room, (geo.layers[terrainToLayer[startT]] || geo.layers[0]).n - 1) : 0;
  const startRoomRect = rooms.find(r => r.layer === startT && r.id === 'L' + startT + 'R' + startRoom) || rooms[rooms.length - 1];
  const start = {
    x: startRoomRect.x + (spawnEnt ? (spawnEnt.u - 0.5) * startRoomRect.w : 0),
    y: floorLines[startT],
    layer: startT
  };

  // 撤离点：屋顶（onRoof）优先按出口实体的 u/v 定位，否则落在屋顶梯子旁
  const roofStair = geo.stairs.find(s => s.roof);
  const topG = geo.layers[nLev - 1];
  let exitX = roofStair
    ? roofStair.gL.off + roofStair.ux0 + roofStair.run * 0.5
      - (roofStair.zTop + roofStair.zBase) * 0.5 * d + geo.ox
    : topG.off + topG.total * 0.7 + geo.ox;
  if (exitEnt) {
    const lvl = Math.min(exitEnt.layer, nLev - 1);
    const gl = geo.layers[lvl];
    let ax = 0;
    for (let k = 0; k < Math.min(exitEnt.room, gl.n); k++) ax += gl.ws[k];
    const w = gl.ws[Math.min(exitEnt.room, gl.n - 1)];
    exitX = gl.off + ax + exitEnt.u * w + geo.ox - exitEnt.v * d;
  }
  const exitY = exitEnt && exitEnt.onRoof ? floorLines[0] : floorLines[Math.min(1, floorLines.length - 1)];
  const extract = {
    x: exitX,
    y: exitY,
    radius: 26,
    layer: extractLayer
  };

  /* ---------- 搜索点槽位 ----------
     优先用关卡里手放 / 自动布好的 spot 实体（搭建平台「事件点 → 搜索点」）；
     没有就退回按层均匀自动铺 8 个。
     视觉位置：房间正中 + 人物头顶高度（人站到下面，脑袋刚好碰到它）。 */
  const SPOT_HEAD = BattleLayout.spotHeight; // =52：角色显示高约 44，圈底落在头顶正上方
  const spotSlots: TerrainDef['spotSlots'] = [];
  const roomOf = (t: number, i: number) => rooms.find(r => r.layer === t && r.id === 'L' + t + 'R' + i);

  const spotEnts = data.entities.filter(e => e.type === 'spot');
  /* 屋顶（地形层 0）：实体用 onRoof 标记，挂在某一层的某一间「正上方那块板」上。
     u/v 仍按该层的房间算（和撤离点同一口径）—— 同一个 u 在层内和屋顶指的是同一根柱子附近，
     换层不会挪一整间。屋顶只有顶层的footprint，所以一律按顶层几何取 x。 */
  const topLayerGeo = geo.layers[nLev - 1];
  const roofX = (room: number, u: number, v: number): number => {
    let ax = 0;
    for (let k = 0; k < Math.min(room, topLayerGeo.n); k++) ax += topLayerGeo.ws[k];
    const w = topLayerGeo.ws[Math.min(room, topLayerGeo.n - 1)] || topLayerGeo.total;
    return topLayerGeo.off + ax + u * w + geo.ox - v * d;
  };
  if (spotEnts.length) {
    for (const e of spotEnts) {
      if (e.onRoof) {
        spotSlots.push({ x: roofX(e.room, e.u, e.v), y: floorOf(0) + SPOT_HEAD, layer: 0 });
        continue;
      }
      const t = layerToTerrain[Math.min(e.layer, nLev - 1)];
      const r = roomOf(t, e.room);
      if (!r) continue;
      spotSlots.push({
        x: r.x + (e.u - 0.5) * r.w,
        // v 与搭建平台同一口径：0.5 = 正对站立线（头顶高度），往 0/1 各偏 ±d/2
        y: floorOf(t) + SPOT_HEAD - (e.v - 0.5) * d,
        layer: t
      });
    }
  }
  if (!spotSlots.length) {
    const low = rooms.filter(r => r.layer >= 2).sort((a, b) => b.layer - a.layer || a.x - b.x);
    const high = rooms.filter(r => r.layer === 1).sort((a, b) => a.x - b.x);
    const pickFrom = (arr: TerrainRoom[], k: number, total: number): TerrainRoom | null => {
      if (!arr.length) return null;
      return arr[Math.min(arr.length - 1, Math.round((k / Math.max(1, total - 1)) * (arr.length - 1)))];
    };
    for (let k = 0; k < 8; k++) {
      const useHigh = k >= 6 || !low.length;
      const arr = useHigh ? (high.length ? high : low) : low;
      const r = pickFrom(arr, useHigh ? k - 6 : k, useHigh ? 2 : 6);
      if (!r) continue;
      spotSlots.push({ x: r.x, y: floorOf(r.layer) + SPOT_HEAD, layer: r.layer });
    }
  }

  /* ---------- 敌人出生点（搭建平台「事件点 → 敌人」） ----------
     只做锚点，不改刷怪节奏：AutoCombat 在有锚点的层优先按它们落位，
     没有锚点的层保持「玩家两侧随机」。没配就是空数组，行为与旧版一致。
     y 一律取本层站立线（怪站在地板上，不像搜索点那样挂头顶）。 */
  const enemySlots: NonNullable<TerrainDef['enemySlots']> = [];
  for (const e of data.entities) {
    if (e.type !== 'enemy') continue;
    if (e.onRoof) {
      enemySlots.push({ x: roofX(e.room, e.u, e.v), y: floorOf(0), layer: 0 });
      continue;
    }
    const t = layerToTerrain[Math.min(e.layer, nLev - 1)];
    const r = roomOf(t, e.room);
    if (!r) continue;
    enemySlots.push({ x: r.x + (e.u - 0.5) * r.w, y: floorOf(t), layer: t });
  }

  /* ---------- 可走区间（横向边界） ----------
     一间房 = 一屏后，房间两侧就是楼体外墙：不按房间卡边，人会直接走进楼外。
     相邻两间之间**门开着**（doors[i] === true）才把两间连成一段，
     关门的那道墙就是硬边界，人走到墙根就停。

     v45：内缩量只留**半身宽 BODY_HALF**。
     standOff 返回的已经是墙面 xF（不是墙厚中线 bx，它自己补过 WT/2），
     所以「身体外沿贴住墙面」只需再退半身宽；旧版在这里又加了一次 WT / WT/2，
     等于把墙厚算了第二遍，人离墙永远差半个墙厚。
     逐层外沿（walkLimits）左右还要再分开算 —— 见下面 pushLimit 的注释。 */
  const walkBands: WalkBand[] = [];
  const WT = geo.box.wallThickness;
  const BODY_HALF = 16;                 // 角色半身宽（世界像素）
  /** 站在某个房间边界 x 处时，身体外沿到该边界要留的距离（边界已是墙面） */
  const insetAt = (_g: LayerGeo, _x: number): number => BODY_HALF;
  /**
   * 把「房间边界 bx」换成角色的屏幕 x。
   *
   * 这里补的 WT/2 = 从墙厚中线到墙面 xF。因为门洞画在 xF 上、人物 z = STAND_Z，
   * 两者取同一个平面之后，门洞中心与人物屏幕 x 才严格相等（不再差那 WT/2 的偏移）。
   * 屏 x 与上一版（沿 bx 走、STAND_Z=0.25）完全相同，只有脚底 y 下移了 11px。
   */
  const standOff = (g: LayerGeo, x: number): number => g.off + x + geo.ox + WT / 2 - STAND_Z * d;
  for (let t = 1; t <= nLev; t++) {
    const g = geo.layers[terrainToLayer[t]];
    let ax = 0;
    let bandStart = 0;                  // 本段区间左沿的「层内」x
    for (let i = 0; i < g.n; i++) {
      const right = ax + g.ws[i];
      const openToNext = i < g.n - 1 && g.doors[i + 1] === true;
      if (!openToNext) {
        const x0 = standOff(g, bandStart) + insetAt(g, bandStart);
        const x1 = standOff(g, right) - insetAt(g, right);
        walkBands.push(x1 > x0 ? { layer: t, x0, x1 } : { layer: t, x0: (x0 + x1) / 2, x1: (x0 + x1) / 2 });
        bandStart = right;
      }
      ax = right;
    }
  }
  // 屋顶（虚拟层 0）：按顶层 footprint 走，不然上去就只剩 worldW 兜底
  const roofG = geo.layers[nLev - 1];
  walkBands.push({
    layer: 0,
    x0: standOff(roofG, 0) + insetAt(roofG, 0),
    x1: standOff(roofG, roofG.total) - insetAt(roofG, roofG.total)
  });

  /* ---------- 每层楼体左右外沿（硬边界） ----------
     上面那套 walkBands 解决的是「房间之间通不通」，但它在两种情况下会把边界让开：
       · 某层一段区间都不存在（数据缺层 / 层级错位）→ clampWalkX 退回整幅 worldW；
       · 底图是照几何重绘的，画出来的外墙常常和几何墙对不上。
     所以这里再单独算一份逐层外沿。

     ⚠ 左右不是对称的（v45 按底图实测分开）：
       左 —— 底图左边那根立柱的**内表面**几乎就压在几何墙面 xF 上（三层实测差 6~8px），
              所以只退半身宽，身体外沿贴着立柱停。旧版左右共用
              「墙厚22 + 半身16 + 余量40」，左侧凭空多出 62px 空气墙，
              玩家在第 2/3 层走到左端会停在离立柱一小段的地方（红线标的就是这里）。
       右 —— 底图右墙比几何墙靠里 66~81px（v42 实测，三层一致），
              余量 EDGE_PAD 必须留着，否则人物会走进画出来的墙里。
     以后换底图/换关卡要对微调，直接改这两个常量，别再把它们合回一个。 */
  const EDGE_PAD = 40;
  const LEFT_INSET = BODY_HALF;                 // 左：贴着立柱内表面
  const RIGHT_INSET = WT + BODY_HALF + EDGE_PAD; // 右：留底图重绘误差
  const walkLimits: WalkLimit[] = [];
  const pushLimit = (layer: number, g: LayerGeo): void => {
    // 先按上面两档收；万一这一层窄到收完没地方站（< 140px），
    // 就把右余量去掉，绝不把人挤成一条线
    let x0 = standOff(g, 0) + LEFT_INSET;
    let x1 = standOff(g, g.total) - RIGHT_INSET;
    if (x1 - x0 < 140) {
      x0 = standOff(g, 0) + LEFT_INSET;
      x1 = standOff(g, g.total) - WT - BODY_HALF;
    }
    walkLimits.push(x1 > x0 ? { layer, x0, x1 } : { layer, x0: (x0 + x1) / 2, x1: (x0 + x1) / 2 });
  };
  for (let t = 1; t <= nLev; t++) pushLimit(t, geo.layers[terrainToLayer[t]]);
  pushLimit(0, roofG);

  /* 安全检查：这一层如果有搜索点 / 撤离点 / 出生点正好压在外沿外面，就把外沿放宽到
     刚好能站到它 —— 宁可那一段余量少一点，也绝不能让目标点变成走不到的死角。 */
  const widenTo = (layer: number, x: number): void => {
    const l = walkLimits.find(w => w.layer === layer);
    if (!l || !Number.isFinite(x)) return;
    if (x < l.x0) l.x0 = x;
    if (x > l.x1) l.x1 = x;
  };
  for (const s of spotSlots) widenTo(s.layer, s.x);
  widenTo(extract.layer, extract.x);
  widenTo(start.layer, start.x);

  /**
   * 梯段两端也一样要放宽 —— 这是「爬到梯顶瞬移到别处」的真凶。
   *
   * 第 1 关屋顶梯顶端 xTop=899，而屋顶层外沿按「墙厚+半身+余量」只算到 860：
   * 人沿梯段爬到 899 的那一帧被 clampWalkX 硬夹回 860，横着跳 39px，
   * 再往下爬又要先走回 899 —— 看着就是「从梯口 1 瞬移到隔壁 2」，
   * 也正好解释「人没踩在画出来的梯子上」。搜索点 / 撤离点早就有这层保护，梯子漏了。
   * band 一起收：clampWalkX 是先 band 再 limit，只放宽后者仍会被前者抢先夹住。
   */
  const widenBandTo = (layer: number, x: number): void => {
    const b = walkBands.find(w => w.layer === layer);
    if (!b || !Number.isFinite(x)) return;
    if (x < b.x0) b.x0 = x;
    if (x > b.x1) b.x1 = x;
  };
  for (const l of ladders) {
    const xb = l.xBottom ?? l.x;
    const xt = l.xTop ?? l.x;
    widenTo(l.from, xb);
    widenTo(l.to, xt);
    widenBandTo(l.from, xb);
    widenBandTo(l.to, xt);
  }

  /* ---------- 人工边界覆盖（v45，搭建平台「楼体左右边界」拖出来的） ----------
     放在最后一步：人工值必须压过上面所有自动计算（含 widenTo），
     否则玩家拖到哪都会被安全放宽再改回去，白调。
     数据是 [地形层, x0世界, x1世界]；只认一个合理的层号和正宽度，其余忽略。
     walkBands 同步收一下 —— clampWalkX 是先按 band 夹、再按 limit 夹，
     band 比 limit 宽的话 limit 仍然生效，但 band 更窄就会抢先，所以必须一起改。 */
  const edges = Array.isArray(data.walkEdge) ? data.walkEdge : [];
  let edgeUsed = 0;
  for (const e of edges) {
    if (!Array.isArray(e) || e.length < 3) continue;
    const layer = Math.round(Number(e[0]));
    const x0 = Number(e[1]), x1 = Number(e[2]);
    if (!Number.isFinite(layer) || !Number.isFinite(x0) || !Number.isFinite(x1)) continue;
    if (layer < 0 || layer > nLev || x1 - x0 < 40) continue;
    const lim = walkLimits.find(w => w.layer === layer);
    if (lim) { lim.x0 = x0; lim.x1 = x1; }
    for (const b of walkBands) {
      if (b.layer !== layer) continue;
      const a = Math.max(b.x0, x0), z = Math.min(b.x1, x1);
      if (z - a < 1) { b.x0 = (x0 + x1) / 2; b.x1 = (x0 + x1) / 2; }
      else { b.x0 = a; b.x1 = z; }
    }
    edgeUsed++;
  }

  console.log(`[Terrain][v45] ${data.id} 楼体外沿（角色中心可到的最外侧 x）：`
    + walkLimits.map(l => `层${l.layer}[${l.x0.toFixed(0)},${l.x1.toFixed(0)}]`).join(' · ')
    + `　左内缩 = 半身${LEFT_INSET}（贴立柱）· 右内缩 = 墙厚${WT} + 半身${BODY_HALF} + 余量${EDGE_PAD}`
    + (edgeUsed ? `　（其中 ${edgeUsed} 层用人工值 walkEdge）` : ''));

  const terrain: TerrainDef = {
    id: data.id,
    name: data.name,
    desc: data.note,
    theme: data.theme.id,
    // worldW/H 同时是角色的活动边界（clampWorldX 用它），所以只放一点点余量
    worldW: geo.worldW + 40,
    worldH: geo.worldH + 40,
    // 相机另给一块更宽的留白：一间房 = 一屏时，最底/最顶层也要能按 7:3 取景
    // （横向不用加：一间房 214 宽 ×3.5 倍 ≈ 750，正好铺满，最外侧房间也够）
    cameraW: geo.worldW + 40,
    cameraH: geo.worldH + 40 + 800,
    floorLines,
    depth: d,
    rooms,
    ladders,
    gate,
    extract,
    start,
    spotSlots,
    enemySlots,
    cliffs: [],
    walkBands,
    walkLimits
  };

  return { terrain, geo, layerToTerrain, terrainToLayer };
}
