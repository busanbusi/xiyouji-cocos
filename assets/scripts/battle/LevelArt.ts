import { Node, UITransform, Sprite, SpriteFrame, Color, Graphics, Mask, UIOpacity, resources } from 'cc';
import type { LevelData, LevelArtDoor } from '../level/LevelTypes';
import type { WallFront } from '../level/LevelBoxPainter';
import { hexColor } from '../core/ThemeTokens';
import { text } from '../ui/UIKit';

/**
 * 关卡美术素材接入（搭建平台 → Cocos 运行时）
 * ===========================================================================
 * v34 关键修正：门位 pts 是「底图源图归一化坐标」，不是 Cocos world 坐标。
 * 搭建平台出图用 M=38 留白，Cocos Terrain 又在几何外接框外只留 20px；
 * 两套坐标直接相乘会把门整体推偏，所以这里显式做 studio canvas → world 的逆映射。
 *
 * 另外门板不再是「普通矩形 + angle」：搭建平台用四角点画斜四边形，普通 Sprite
 * 旋转只能让顶边贴合、左右边会歪成 60°。这里用两级 Node 的旋转 + 缩放做 SVD 分解，
 * 组合出任意仿射矩阵，把一张门纹理精确贴到 p0/p1/p2/p3 四点上。
 *
 * 贴图走 resources.load，双路径兜底（xxx/spriteFrame 与 xxx），
 * 任何加载失败都只让对应图层缺席，不打断场景装配。
 */

/** 资源路径 → 已加载 SpriteFrame（跨关复用，避免重复 load） */
const frameCache = new Map<string, SpriteFrame | null>();

/** 搭建平台画布四周留白（关卡搭建平台.html 里的 M） */
const STUDIO_M = 38;
/** Cocos TerrainDef 在几何外接框外每边多留的余量 */
const WORLD_PAD = 20;
/** studio 画布坐标 → world 本地坐标时，M 与 WORLD_PAD 相互抵消后剩下的偏移 */
const STUDIO_SHIFT = STUDIO_M - WORLD_PAD;

interface Pt { x: number; y: number }

/** 运行时门状态：开关动画 + 门血条 + 小兵破坏都走这一份 */
export interface LevelArtDoorHandle {
  index: number;
  /** 门中心 / 门口地板世界坐标（供同层判定与小兵索门） */
  x: number;
  y: number;
  /** 由 BattleScene 用 layerOfY 填入 */
  layer: number;
  /** 1 = 完全关闭，0.08 = 完全打开 */
  openFactor: number;
  targetFactor: number;
  /** +1 左侧铰链，-1 右侧铰链（搭建平台 swing） */
  swing: number;
  leaf: Node;
  bar: Graphics;
  /** v53：门板装饰层（门钉 / 门环 / 包角，程序化，不依赖新贴图） */
  decor: Graphics;
  /** v53：门板破损层（挂在 leaf 下的 1×1 局部坐标，随门扇仿射一起变形） */
  crack: Graphics;
  hp: number;
  maxHp: number;
  broken: boolean;
  /**
   * v54 修复停留：玩家站在门边不动时累计秒数；离开 / 移动清零。
   * 破损门修满后恢复满血并清除裂纹，完好门只做小额回血。
   */
  repairT: number;
  /** 修复进度环（挂在 bar 节点下，世界坐标） */
  repairBar: Graphics;
}

export interface LevelArtResult {
  nodes: Node[];
  doors: LevelArtDoorHandle[];
}

interface CanvasFit {
  /** 底图在 studio 画布里的矩形（已含 scale / x / y 旋钮） */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 底图在 Cocos world 里的中心 + 尺寸（墙体遮挡层复用） */
export interface LevelArtBasePlacement {
  x: number;
  y: number;
  w: number;
  h: number;
}

function loadFrame(base: string, cb: (sf: SpriteFrame | null) => void): void {
  if (!base) { cb(null); return; }
  // 搭建平台存的是带 .png 的路径（art/box/xxx.png），Cocos resources.load 不吃扩展名
  const clean = base.replace(/\.(png|jpe?g|webp)$/i, '');
  if (frameCache.has(clean)) { cb(frameCache.get(clean) || null); return; }
  const finish = (sf: SpriteFrame | null): void => {
    frameCache.set(clean, sf);
    cb(sf);
  };
  resources.load(`${clean}/spriteFrame`, SpriteFrame, (err, sf) => {
    if (!err && sf) { finish(sf); return; }
    resources.load(clean, SpriteFrame, (e2, sf2) => finish(!e2 && sf2 ? sf2 : null));
  });
}

/** 关卡是否带整关底图（有底图就该跳过程序化墙） */
export function hasLevelArt(level: LevelData | null): boolean {
  return !!(level && typeof level.artBase === 'string' && level.artBase.length > 0);
}

/** 供墙体遮挡层复用：同一个底图资源走同一个缓存 */
export function loadArtFrame(base: string, cb: (sf: SpriteFrame | null) => void): void {
  loadFrame(base, cb);
}

/** 底图在 world 里的落位；墙体遮挡层用它把同一张图裁到前墙多边形里 */
export function levelArtBasePlacement(
  level: LevelData, worldW: number, worldH: number
): LevelArtBasePlacement {
  const fit = canvasFit(level, worldW, worldH);
  const mid = studioToWorld(fit.x + fit.w / 2, fit.y + fit.h / 2, worldW, worldH);
  return { x: mid.x, y: mid.y, w: fit.w, h: fit.h };
}

/**
 * 反算底图在搭建平台画布中的落位。
 *
 * studio 的 totalW = geo.worldW + 2M，totalH = geo.worldH + plateThickness + 2M；
 * Cocos 的 worldW/H = geo.worldW/H + 2×WORLD_PAD，所以能从 worldW/H 直接推回画布尺寸。
 */
function canvasFit(level: LevelData, worldW: number, worldH: number): CanvasFit {
  const f = level.artFit;
  const scale = Math.max(0.5, Math.min(3, f && Number.isFinite(f.scale) ? f.scale : 1));
  const dx = f && Number.isFinite(f.x) ? Math.max(-600, Math.min(600, f.x)) : 0;
  const dy = f && Number.isFinite(f.y) ? Math.max(-600, Math.min(600, f.y)) : 0;
  const cw = (worldW - 2 * WORLD_PAD) + 2 * STUDIO_M;
  const plate = Math.max(6, level.box.plateThickness || 18);
  const ch = (worldH - 2 * WORLD_PAD) + plate + 2 * STUDIO_M;
  const w = cw * scale;
  const h = ch * scale;
  return {
    x: (cw - w) / 2 + dx,
    y: (ch - h) / 2 + dy,
    w,
    h
  };
}

/** studio 画布点（y 向下）→ Cocos world 本地点（y 向上） */
function studioToWorld(sx: number, sy: number, worldW: number, worldH: number): Pt {
  return {
    x: sx - STUDIO_SHIFT - worldW / 2,
    y: worldH / 2 + STUDIO_SHIFT - sy
  };
}

/** 底图归一化点 → world 点 */
function artPoint(
  u: number, v: number, fit: CanvasFit, worldW: number, worldH: number
): Pt {
  return studioToWorld(fit.x + u * fit.w, fit.y + v * fit.h, worldW, worldH);
}

/**
 * 将 2×2 线性变换 A = [[a00,a01],[a10,a11]] 分解成
 * R(phi) · diag(s1,s2) · R(-theta)。
 * 两级 Cocos Node 的 angle/setScale 相乘正好是这个形式，可贴图到任意斜四边形。
 */
function affineToNodeTransform(a00: number, a01: number, a10: number, a11: number) {
  const e = a00 * a00 + a10 * a10;
  const f = a00 * a01 + a10 * a11;
  const g = a01 * a01 + a11 * a11;
  const theta = 0.5 * Math.atan2(2 * f, e - g);
  const tr = e + g;
  const rad = Math.sqrt(Math.max(0, (e - g) * (e - g) + 4 * f * f));
  const l1 = Math.max(0, (tr + rad) / 2);
  const l2 = Math.max(0, (tr - rad) / 2);
  const s1 = Math.sqrt(l1);
  const s2 = Math.sqrt(l2);
  const c = Math.cos(theta), sn = Math.sin(theta);
  const u1x = s1 > 1e-6 ? (a00 * c + a01 * sn) / s1 : c;
  const u1y = s1 > 1e-6 ? (a10 * c + a11 * sn) / s1 : sn;
  const phi = Math.atan2(u1y, u1x);
  return { phi, theta, s1, s2 };
}

/**
 * 把关卡素材铺进 world。
 * @param world  战斗世界节点（世界中心坐标，contentSize = worldW × worldH）
 * @param level  当前关卡（含 artBase / artFit / artDoors）
 * @param worldW 世界宽
 * @param worldH 世界高
 * @returns 创建的节点数组（供销毁/剔除管理）
 */
/**
 * v53 程序化门饰：在纯木纹贴图上补国风构件（1×1 局部坐标）。
 * 铜色用两套明度做「受光/背光」，避免一整块平色显得像贴纸。
 *
 * 这是**过渡方案**：真要「石门 / 兽首铜门 / 雕花木门」那种精度，
 * 仍建议用 ImageGen 出整张门贴图直接替换 art/box/door_wood_v*.png；
 * 到时把 DOOR_DECOR_ON 关掉即可，不用改其它代码。
 */
const DOOR_DECOR_ON = true;

function paintDoorDecor(g: Graphics, d: LevelArtDoor): void {
  if (!DOOR_DECOR_ON) return;
  const brass = new Color(198, 152, 66, 235);
  const brassHi = new Color(246, 214, 130, 220);
  const dark = new Color(38, 24, 14, 210);

  // 上下横枋：把一整块木纹分成「门框 + 门心」，视觉上立刻不像纯色板
  g.fillColor = dark;
  g.rect(0, 0.90, 1, 0.10); g.fill();
  g.rect(0, 0, 1, 0.07); g.fill();
  g.fillColor = brass;
  g.rect(0, 0.88, 1, 0.022); g.fill();
  g.rect(0, 0.07, 1, 0.018); g.fill();

  // 门钉：3 列 × 5 行，暗底 + 高光两笔做出铜泡的立体感
  const cols = [0.17, 0.5, 0.83];
  const rows = [0.16, 0.30, 0.44, 0.58, 0.72];
  for (const x of cols) {
    for (const y of rows) {
      g.fillColor = dark;
      g.circle(x, y, 0.031); g.fill();
      g.fillColor = brass;
      g.circle(x, y, 0.023); g.fill();
      g.fillColor = brassHi;
      g.circle(x - 0.006, y + 0.006, 0.009); g.fill();
    }
  }

  // 铺首门环：中间偏下，暗盘 + 铜环 + 高光弧
  const cx = 0.5, cy = 0.36;
  g.fillColor = dark;
  g.circle(cx, cy, 0.10); g.fill();
  g.fillColor = brass;
  g.circle(cx, cy, 0.083); g.fill();
  g.fillColor = dark;
  g.circle(cx, cy, 0.064); g.fill();
  g.lineWidth = 0.018;
  g.strokeColor = brassHi;
  g.arc(cx, cy - 0.035, 0.048, 0.15 * Math.PI, 0.85 * Math.PI, false);
  g.stroke();

  // 四角包铁（只画左右下角，上角被横枋盖住）
  g.fillColor = brass;
  [[0.015, 0.075], [0.955, 0.075]].forEach(([x, y]) => {
    g.moveTo(x, y); g.lineTo(x + 0.09, y);
    g.lineTo(x + 0.045, y + 0.075); g.lineTo(x, y);
    g.fill();
  });
}

export function attachLevelArt(
  world: Node, level: LevelData, worldW: number, worldH: number
): LevelArtResult {
  const made: Node[] = [];
  const doors: LevelArtDoorHandle[] = [];
  if (!level) return { nodes: made, doors };

  const fit = canvasFit(level, worldW, worldH);
  const place0 = levelArtBasePlacement(level, worldW, worldH);

  /**
   * v41 落位自检（一行）：把「底图在 world 里的矩形」和它在画布上的尺寸一起打出来。
   * 实机出现「门 / 遮挡整体偏移」时，拿这行和搭建平台的画布尺寸对比即可定位：
   *   · 画布 cw×ch 应与搭建平台 svg 的 width/height 完全一致；
   *   · scale=1 时底图世界矩形应铺满画布，即左下角 = (-worldW/2-18, -worldH/2-18)。
   * 对不上就说明关卡 JSON 里的 artFit 与搭建平台当前显示的不是同一份
   * （改了没存 / 只存了 localStorage 没推工程 / 构建产物早于 JSON）。
   */
  console.log(`[Battle][v41-PLACE] ${level.id} · artFit=${JSON.stringify(level.artFit || null)} · ` +
    `画布 ${fit.w.toFixed(1)}×${fit.h.toFixed(1)} @(${fit.x.toFixed(1)},${fit.y.toFixed(1)}) · ` +
    `底图世界矩形 ${place0.w.toFixed(1)}×${place0.h.toFixed(1)} @(${place0.x.toFixed(1)},${place0.y.toFixed(1)}) · ` +
    `world ${worldW.toFixed(1)}×${worldH.toFixed(1)} · artFg ${(level.artFg || []).length} · ` +
    `artDoors ${(level.artDoors || []).length}`);

  // —— 1) 整关底图：按 studio 的 BASEMAP 落位铺，不再直接拉伸到 world ——
  if (level.artBase) {
    const base = new Node('LevelArtBase');
    base.setParent(world);
    const ut = base.addComponent(UITransform);
    ut.setContentSize(fit.w, fit.h);
    ut.setAnchorPoint(0.5, 0.5);
    const place = levelArtBasePlacement(level, worldW, worldH);
    base.setPosition(place.x, place.y, 0);
    const spr = base.addComponent(Sprite);
    spr.sizeMode = Sprite.SizeMode.CUSTOM;
    spr.color = new Color(255, 255, 255, 255);
    made.push(base);
    loadFrame(level.artBase, sf => {
      if (sf && base.isValid) spr.spriteFrame = sf;
    });
  }

  // —— 2) 贴图门：按用户标定的四角点做仿射贴图，不再用矩形 + angle ——
  if (level.artBase && Array.isArray(level.artDoors)) {
    level.artDoors.forEach((d: LevelArtDoor, i: number) => {
      if (!d || !Array.isArray(d.pts) || d.pts.length < 4 || !d.tex) return;
      const p0 = artPoint(d.pts[0][0], d.pts[0][1], fit, worldW, worldH);
      const p1 = artPoint(d.pts[1][0], d.pts[1][1], fit, worldW, worldH);
      const p2 = artPoint(d.pts[2][0], d.pts[2][1], fit, worldW, worldH);
      const p3 = artPoint(d.pts[3][0], d.pts[3][1], fit, worldW, worldH);
      // 以左下角 p3 为局部原点：x 轴 = 下沿 p3→p2，y 轴 = 左边 p3→p0（y 向上）
      const ax = p2.x - p3.x, ay = p2.y - p3.y;
      const bx = p0.x - p3.x, by = p0.y - p3.y;
      const det = ax * by - ay * bx;
      if (Math.abs(det) < 1) return;
      // 点位顺序反了（左手系）就跳过，别画成翻面的门
      if (det < 0) {
        console.warn(`[LevelArt] 第 ${i + 1} 扇门点位顺序不是左上→右上→右下→左下，已跳过`);
        return;
      }
      const tr = affineToNodeTransform(ax, bx, ay, by);
      const deg = 180 / Math.PI;

      // SVD 分解 A = R(phi) · Σ · R(-theta) 的节点实现：
      // Cocos 单个节点的线性变换是 R·S（先 scale 后 rotate），所以必须
      //   outer: R(phi) · Σ   （angle=phi + scale=(s1,s2)）
      //   inner: R(-theta)    （angle=-theta，不缩放）
      // 合成 = R(phi)·Σ·R(-theta) = A。
      // v34 曾把 scale 与 -theta 放同一节点，得到 R(phi)·R(-theta)·Σ，
      // 顺序错误 → 门被拉成斜长条、与搭建平台对不上（用户 v37 反馈）。
      const outer = new Node('LevelArtDoor' + i);
      outer.setParent(world);
      const ot = outer.addComponent(UITransform);
      ot.setContentSize(1, 1);
      ot.setAnchorPoint(0, 0);
      outer.setPosition(p3.x, p3.y, 0);
      outer.angle = tr.phi * deg;
      outer.setScale(tr.s1, tr.s2, 1);     // Σ 归 outer（R·Σ）
      made.push(outer);

      // v38g：搭建平台的 arch 之前完全没被读取，圆顶门进 Cocos 仍是平顶四边形。
      // 这里在门纹理外加一层按「底矩形 + 顶部半椭圆弧」裁切的 mask。
      const swing = d.swing === -1 ? -1 : 1;
      const arch = Math.max(0, Math.min(0.6, Number(d.arch) || 0));
      const maskNode = new Node('DoorMask' + i);
      maskNode.setParent(outer);
      const mt = maskNode.addComponent(UITransform);
      mt.setContentSize(1, 1);
      mt.setAnchorPoint(0, 0);
      maskNode.setPosition(0, 0, 0);
      maskNode.angle = -tr.theta * deg;
      maskNode.setScale(1, 1, 1);
      if (arch > 0) {
        const wpx = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const hpx = Math.hypot(p3.x - p0.x, p3.y - p0.y);
        const archY = Math.min(0.85, arch * wpx / Math.max(1, hpx));
        const spring = 1 - archY;
        const g = maskNode.addComponent(Graphics);
        g.fillColor = new Color(255, 255, 255, 255);
        g.moveTo(0, 0);
        g.lineTo(1, 0);
        g.lineTo(1, spring);
        for (let k = 1; k <= 12; k++) {
          const u = k / 12;
          g.lineTo(1 - u, spring + archY * Math.sin(Math.PI * u));
        }
        g.lineTo(0, 0);
        g.close();
        g.fill();
        const mask = maskNode.addComponent(Mask);
        mask.type = Mask.Type.GRAPHICS_STENCIL;
      }

      const inner = new Node('Quad');
      inner.setParent(maskNode);
      const it = inner.addComponent(UITransform);
      it.setContentSize(1, 1);
      it.setAnchorPoint(0, 0);
      inner.setPosition(swing < 0 ? 1 : 0, 0, 0);
      inner.setScale(1, 1, 1);
      const spr = inner.addComponent(Sprite);
      spr.sizeMode = Sprite.SizeMode.CUSTOM;
      loadFrame(d.tex, sf => {
        if (sf && inner.isValid) spr.spriteFrame = sf;
      });

      /**
       * v53 装饰层：在纯木纹贴图上叠国风门构件 —— 上下横枋、门钉、铺首门环、四角包铁。
       * 1×1 局部坐标随门扇仿射一起变形，所以斜门 / 圆顶门上的门钉也不会飘。
       * 这样不必等新贴图就能把「简陋木板」变成能看的门；后续换成精细贴图时，
       * 这层可以直接关掉（见 DOOR_DECOR_ON）。
       */
      const decorNode = new Node('DoorDecor' + i);
      decorNode.setParent(inner);
      const dt2 = decorNode.addComponent(UITransform);
      dt2.setContentSize(1, 1);
      dt2.setAnchorPoint(0, 0);
      decorNode.setPosition(0, 0, 0);
      const decor = decorNode.addComponent(Graphics);
      paintDoorDecor(decor, d);

      /**
       * v53 破损层：门板贴图之上的 1×1 Graphics，坐标与 inner 完全一致，
       * 所以画出来的裂纹 / 破洞会跟着门的仿射（斜门、圆顶门）一起变形。
       * 只在受击 / 破损时绘制，完好门一层都不画，性能开销为零。
       */
      const crackNode = new Node('DoorCrack' + i);
      crackNode.setParent(inner);
      const ct = crackNode.addComponent(UITransform);
      ct.setContentSize(1, 1);
      ct.setAnchorPoint(0, 0);
      crackNode.setPosition(0, 0, 0);
      const crack = crackNode.addComponent(Graphics);

      // 门血条：被小兵攻击掉血后才显示，挂在 world 上用世界坐标。
      const barNode = new Node('DoorBar' + i);
      barNode.setParent(world);
      barNode.addComponent(UITransform).setContentSize(38, 7);
      barNode.setPosition((p0.x + p1.x + p2.x + p3.x) / 4,
        (p0.y + p1.y + p2.y + p3.y) / 4 + 18, 0);
      const bar = barNode.addComponent(Graphics);
      barNode.active = false;
      made.push(barNode);

      // v54 修复进度环：与血条同位置，略高一点；只在停留修复时显示
      const repairNode = new Node('DoorRepair' + i);
      repairNode.setParent(world);
      repairNode.addComponent(UITransform).setContentSize(54, 54);
      repairNode.setPosition((p0.x + p1.x + p2.x + p3.x) / 4,
        (p0.y + p1.y + p2.y + p3.y) / 4 + 34, 0);
      const repairBar = repairNode.addComponent(Graphics);
      repairNode.active = false;
      made.push(repairNode);
      doors.push({
        index: i,
        x: (p0.x + p1.x + p2.x + p3.x) / 4,
        y: (p3.y + p2.y) / 2,
        layer: 0,
        openFactor: 1,
        targetFactor: 1,
        swing,
        leaf: inner,
        bar,
        decor,
        crack,
        hp: 60,
        maxHp: 60,
        broken: false,
        repairT: 0,
        repairBar
      });

      if (i === 0) {
        console.log('[Battle][v34-ART] 门#1 四角 world=' +
          p0.x.toFixed(1) + ',' + p0.y.toFixed(1) + ' / ' +
          p1.x.toFixed(1) + ',' + p1.y.toFixed(1) + ' / ' +
          p2.x.toFixed(1) + ',' + p2.y.toFixed(1) + ' / ' +
          p3.x.toFixed(1) + ',' + p3.y.toFixed(1) +
          ' · studioShift=' + STUDIO_SHIFT.toFixed(1));
      }
    });
  }

  return { nodes: made, doors };
}

/** 前景柱层句柄：换层只切 active；探明范围变化才重画一次 stencil */
export interface LevelArtForeground {
  node: Node;
  /**
   * @param playerLayer 人物所在楼层
   * @param rooms       地形房间（取 layer / x / w）
   * @param explored    已探明标记，与 rooms 同下标
   */
  sync(
    playerLayer: number,
    rooms: ReadonlyArray<{ x: number; w: number; layer: number }>,
    explored: ReadonlyArray<boolean>
  ): void;
}

/** 背景柱矩形在世界坐标里的落位 */
interface FgRect { x0: number; x1: number; y0: number; y1: number }

/**
 * 搭建平台行号 → 地形层的换算表（两个消费方共用同一个口径）。
 *
 * 搭建平台写进 artFg 的层号是「行号」：0 = 底层。
 * 运行时的 s.layer / rooms[].layer 是「地形层」：0 = 屋顶、1 = 顶层 …… nLev = 底层。
 * 两者必须换算，否则底层的矩形永远等不到「人物在底层」那一刻（v41 就是这么全关的）。
 */
interface RowMap { rows: number[]; nLev: number; toT: (row: number) => number }

function rowMapOf(level: LevelData): RowMap {
  const rows: number[] = [];
  (level.layers || []).forEach((l, i) => { if (l && (l.count | 0) > 0) rows.push(i); });
  const nLev = Math.max(1, rows.length);
  const toT = (row: number): number => {
    let idx = rows.indexOf(row);
    // 行号不在非空行里（数据被改过 / 空行被合并）：按序号就近夹取，别整条丢掉
    if (idx < 0) idx = Math.max(0, Math.min(rows.length - 1, row));
    return 1 + (nLev - 1 - idx);
  };
  return { rows, nLev, toT };
}

/**
 * artFg 条目属于哪一层 —— **按世界纵向位置判定，不信行号**（v44）
 * ===========================================================================
 * 为什么不再信行号：
 *   `toT()` 是按「行号 = 从底层往上数」推的，但搭建平台把行号写在最上面一行 = 0
 *   （它按画布从上往下排行），两者的假设正好相反。结果是 ch1 第 1 难那 20 条
 *   整体挂反 —— 顶层的柱子被算成底层，人物站到最上层时那一组永远不点亮，
 *   看着就是「这几根柱子根本没挡人」。
 *   编辑器里其实早就写了同一条自检（renderFg 里「有 N 条矩形挂在了别的楼层」），
 *   只不过要人手动点一次修复，而且改完还得记得保存。
 *
 * 做法：底图是按 v 线性铺满整关的，所以矩形的世界 y 范围就是它画在楼里的位置。
 *   取矩形中心，看它落在哪一层的室内带 [floorLines[t], floorLines[t-1]] 里，
 *   那它就是第 t 层。楼层高度约 198，柱子高约 236、中心在中段，不会串层。
 *
 * 拿不到 floorLines 时退回行号换算（老行为），保证不影响其它调用方。
 */
export function resolveFgLayer(
  level: LevelData,
  floorLines: ReadonlyArray<number> | undefined,
  y0: number, y1: number, row: number
): { layer: number; byGeometry: boolean } {
  const { toT } = rowMapOf(level);
  const label = toT(Math.max(0, Math.round(row)));
  if (!floorLines || floorLines.length < 2) return { layer: label, byGeometry: false };
  const c = (y0 + y1) / 2;
  if (!Number.isFinite(c)) return { layer: label, byGeometry: false };
  // 层 t 的室内带 = 地板 floorLines[t] 之上、上一层地板 floorLines[t-1] 之下
  for (let t = 1; t < floorLines.length; t++) {
    const top = floorLines[t - 1], bot = floorLines[t];
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    if (c <= top + 1 && c >= bot - 1) return { layer: t, byGeometry: true };
  }
  // 落在所有楼层带之外（柱脚探出楼体、屋顶挑檐）：就近归层，别丢
  let best = 0, bestD = Infinity;
  for (let t = 1; t < floorLines.length; t++) {
    const d = Math.min(Math.abs(c - floorLines[t - 1]), Math.abs(c - floorLines[t]));
    if (d < bestD) { bestD = d; best = t; }
  }
  return { layer: best || label, byGeometry: best > 0 };
}

/**
 * 前景柱层（Foreground Layer）—— v38k
 * ===========================================================================
 * 之前人物站在柱子旁不被遮挡，根因不在「遮挡层没开」，而在**遮挡形状是错的**：
 * 程序化前墙（WallFrontLayer）只把墙厚的前 1/2（约 17px）当遮罩，而底图里整根
 * 柱子有 35px；更要命的是底图是 AI 按几何渲染图重画的，柱子的实际位置与几何
 * 系统性错位几十像素。于是几何遮挡条永远落在柱子旁边，人就被「漏」出来。
 *
 * 业界 2D 横版的做法不是修几何，而是做**前景图层**：美术里哪些是挡在角色前面的
 * （柱子、横梁、栏杆），就单独切一层盖在角色之上，遮挡区域 = 美术实际区域。
 * 这里用同一张底图 + 按柱子矩形生成的 stencil 复刻这件事：
 *   - 遮罩形状来自搭建平台里量出来的 artFg 矩形（不是几何推算）；
 *   - 纹理就是底图本身，所以前景柱与底图的颜色/光影/透视天然完全一致；
 *   - 同层柱子合并进一个 Graphics 当 stencil，一个 Mask + 一张图，
 *     只有 3 个节点、同时最多 1 个可见，不随柱子数量线性增长。
 *
 * 注意（v38h 血的教训）：stencil 多边形一旦退化/自交，GRAPHICS_STENCIL 会把错误
 * 区域当模板，整层角色会被底图盖住而「消失」。所以这里只用完整矩形，绝不压扁顶点。
 */
export function attachLevelForeground(
  world: Node, level: LevelData, worldW: number, worldH: number,
  /** v44：各层地面线的世界 y（floorLines[t] = 地形层 t 的地板）。有它就不再信行号 */
  floorLines?: ReadonlyArray<number>
): LevelArtForeground | null {
  const rects = level && Array.isArray(level.artFg) ? level.artFg : null;
  if (!level || !level.artBase || !rects || !rects.length) return null;

  const fit = canvasFit(level, worldW, worldH);
  const place = levelArtBasePlacement(level, worldW, worldH);

  /*
   * artFg 的层号是「搭建平台行号」（0 = 底层），sync() 收到的 playerLayer 是「地形层」
   * （0 = 屋顶、1 = 顶层 …… nLev = 底层）。必须先换算再分组，否则一条都不会亮。
   * 口径见 rowMapOf；LevelBoxPainter 里 fronts[].layer 用的是同一个式子。
   */
  const { rows, toT: toTerrainLayer } = rowMapOf(level);

  const root = new Node('LevelArtForeground');
  root.setParent(world);
  root.addComponent(UITransform).setContentSize(worldW, worldH);
  root.setPosition(0, 0, 0);

  // 按楼层分组：每层一个 Mask 节点，只显示人物所在那层
  const grouped = new Map<number, FgRect[]>();
  const flip: string[] = [];              // 行号与纵向位置不一致的条目（诊断用）
  for (const r of rects) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const a = artPoint(r[0], r[1], fit, worldW, worldH);
    const b = artPoint(r[2], r[3], fit, worldW, worldH);
    const yLo = Math.min(a.y, b.y), yHi = Math.max(a.y, b.y);
    // v44：按世界纵向位置归层（行号可能是反的，见 resolveFgLayer 注释）
    const res = resolveFgLayer(level, floorLines, yLo, yHi, r[4]);
    if (res.byGeometry && res.layer !== toTerrainLayer(Math.max(0, Math.round(r[4])))) {
      flip.push(`行${Math.round(r[4])}→层${res.layer}`);
    }
    const l = res.layer;
    if (!grouped.has(l)) grouped.set(l, []);
    grouped.get(l)!.push({
      x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: yLo, y1: yHi
    });
  }
  if (flip.length) {
    console.log(`[Battle][v44-FG] ${flip.length} 条 artFg 的行号与纵向位置不一致，已按纵向位置归层：`
      + flip.slice(0, 10).join(' ') + (flip.length > 10 ? ' …' : '')
      + `　（编辑器「遮挡」页签里的「按纵向归层」是同一套判定，改完记得保存到工程）`);
  }

  const byLayer = new Map<number, { node: Node; g: Graphics; rects: FgRect[] }>();
  grouped.forEach((list, layer) => {
    const n = new Node('FgPosts' + layer);
    n.setParent(root);
    n.addComponent(UITransform).setContentSize(worldW, worldH);
    n.setPosition(0, 0, 0);
    n.active = false;          // 等 sync() 按人物楼层点亮

    const g = n.addComponent(Graphics);
    const mask = n.addComponent(Mask);
    mask.type = Mask.Type.GRAPHICS_STENCIL;

    // 用同一张底图铺满 world：遮罩只留柱子，于是「柱子 = 底图上那几根柱子本身」
    const art = new Node('FgArt' + layer);
    art.setParent(n);
    const ut = art.addComponent(UITransform);
    ut.setContentSize(place.w, place.h);
    ut.setAnchorPoint(0.5, 0.5);
    art.setPosition(place.x, place.y, 0);
    const spr = art.addComponent(Sprite);
    spr.sizeMode = Sprite.SizeMode.CUSTOM;
    spr.color = new Color(255, 255, 255, 255);
    loadFrame(level.artBase, sf => {
      if (sf && art.isValid) spr.spriteFrame = sf;
    });

    byLayer.set(layer, { node: n, g, rects: list });
  });

  // 自检：把第 1 条遮挡矩形的 world 落位打出来，方便和底图/柱子实际位置对照
  const first = rects.find((r: number[]) => Array.isArray(r) && r.length >= 5);
  if (first) {
    const a = artPoint(first[0], first[1], fit, worldW, worldH);
    const b = artPoint(first[2], first[3], fit, worldW, worldH);
    const mapTxt = rows.map(r => `${r}→${toTerrainLayer(r)}`).join(' ');
    console.log(`[Battle][v41-FG] 前景遮挡 ${rects.length} 条 / ${byLayer.size} 个地形层 · ` +
      `行号→地形层 ${mapTxt} · 首条 uv=[${first[0]},${first[1]} → ${first[2]},${first[3]}] ` +
      `行${first[4]}→层${toTerrainLayer(Math.round(first[4]))} → ` +
      `world x ${Math.min(a.x, b.x).toFixed(1)}…${Math.max(a.x, b.x).toFixed(1)} ` +
      `y ${Math.min(a.y, b.y).toFixed(1)}…${Math.max(a.y, b.y).toFixed(1)}`);
  }

  /** 重画某一层的 stencil：只保留已探明房间范围内的柱子 */
  const paint = (slot: { g: Graphics; rects: FgRect[] }, open: (r: FgRect) => boolean): void => {
    const g = slot.g;
    if (g) {
      g.clear();
      g.fillColor = new Color(255, 255, 255, 255);
    }
    for (const r of slot.rects) {
      if (!open(r)) continue;
      // 至少 2px，避免 0 宽/0 高的退化矩形把 stencil 弄坏
      g.rect(r.x0, r.y0, Math.max(2, r.x1 - r.x0), Math.max(2, r.y1 - r.y0));
      g.fill();
    }
  };

  let lastKey = '';
  return {
    node: root,
    sync(
      playerLayer: number,
      rooms: ReadonlyArray<{ x: number; w: number; layer: number }>,
      explored: ReadonlyArray<boolean>
    ): void {
      // 探明状态很少变，只在变化时重画一次 stencil，避免每帧重建 Graphics
      let key = String(playerLayer);
      for (let i = 0; i < rooms.length; i++) key += explored[i] ? '1' : '0';
      if (key !== lastKey) {
        lastKey = key;
        byLayer.forEach((slot, layer) => {
          if (!slot.g || !slot.g.isValid) return;
          paint(slot, (r) => {
            const cx = (r.x0 + r.x1) * 0.5;
            let touched = false;
            for (let i = 0; i < rooms.length; i++) {
              const rm = rooms[i];
              if (rm.layer !== layer) continue;
              if (cx < rm.x - rm.w / 2 - 30 || cx > rm.x + rm.w / 2 + 30) continue;
              if (explored[i]) return true;
              touched = true;
            }
            // 落在所有房间之外（楼体最外侧角柱）时照常显示，宁可多挡也别让柱子消失
            return !touched;
          });
        });
      }
      byLayer.forEach((slot, l) => {
        if (slot.node.isValid) slot.node.active = l === playerLayer;
      });
    }
  };
}

/* ===========================================================================
 * 遮挡调试层（v41c）—— 只画线，不参与任何遮挡
 * ---------------------------------------------------------------------------
 * 为什么要有：遮挡是「两套来源 + 两套层号 + 一次行号换算」叠在一起的，
 * 出错时肉眼只能看到「有没有被挡住」，看不出「矩形到底落在哪、被算成哪一层」。
 * 这一层把两套来源直接描出来：
 *   · 彩色框 = artFg 矩形，颜色按地形层分，框上标「行→层」；
 *   · 淡蓝线 = 几何前墙多边形（几何兜底层）。
 * 默认开。手机上没法按键盘，所以关掉的方式是 localStorage 里置 gk.occlDebug=0。
 * ======================================================================== */

/** 前景层配色：与搭建平台「遮挡」页签同一套色，截图可以直接和平台对照 */
const OCCL_COLORS = ['#ff4d4f', '#2ee6d6', '#ffd23f', '#a06bff', '#4da6ff'];

/** 调试层开关：默认开；localStorage 里 gk.occlDebug=0 关掉 */
function occlusionDebugEnabled(): boolean {
  try {
    const ls = (globalThis as any).localStorage;
    if (ls && typeof ls.getItem === 'function' && ls.getItem('gk.occlDebug') === '0') return false;
  } catch (e) { /* 部分平台没有 localStorage，按开处理 */ }
  return true;
}

export interface LevelArtOcclusionDebug {
  node: Node;
  /** 按人物当前所在地形层调亮度：亮的那组 = 这一刻真正生效的遮挡 */
  sync(playerLayer: number): void;
}

export function attachOcclusionDebug(
  world: Node, level: LevelData, worldW: number, worldH: number,
  fronts: ReadonlyArray<WallFront> = [],
  showWallFront = true,
  /** v42：把每层的「楼体外沿」也画出来，方便一眼确认人到底能走到哪 */
  bounds?: { limits: ReadonlyArray<{ layer: number; x0: number; x1: number }>; floorLines: ReadonlyArray<number> }
): LevelArtOcclusionDebug | null {
  if (!level || !level.artBase) return null;
  if (!occlusionDebugEnabled()) return null;

  const node = new Node('OcclDebug');
  node.setParent(world);
  node.addComponent(UITransform).setContentSize(worldW, worldH);
  node.setPosition(0, 0, 0);

  const fit = canvasFit(level, worldW, worldH);
  const { toT } = rowMapOf(level);

  /**
   * 每一层单独一个节点（各自一个 Graphics + UIOpacity）。
   * 这样能按「人物当前所在地形层」把该层调亮、其余压暗 —— 遮挡就是按层点亮的，
   * 亮的是哪一层，就是那一刻真正生效的那组。
   */
  const perLayer = new Map<number, { node: Node; g: Graphics; op: UIOpacity }>();
  const layerNodeOf = (t: number): { node: Node; g: Graphics; op: UIOpacity } => {
    const hit = perLayer.get(t);
    if (hit) return hit;
    const n = new Node('DbgLayer' + t);
    n.setParent(node);
    n.addComponent(UITransform).setContentSize(worldW, worldH);
    n.setPosition(0, 0, 0);
    const g = n.addComponent(Graphics);
    const op = n.addComponent(UIOpacity);
    const slot = { node: n, g, op };
    perLayer.set(t, slot);
    return slot;
  };

  // —— 1) artFg 矩形：填充 18% + 实线描边，颜色 = 地形层 ——
  const rects = Array.isArray(level.artFg) ? level.artFg : [];
  for (const r of rects) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const a = artPoint(r[0], r[1], fit, worldW, worldH);
    const b = artPoint(r[2], r[3], fit, worldW, worldH);
    const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x);
    const y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
    const row = Math.max(0, Math.round(r[4]));
    // 与前景层同一套判定（按纵向位置），否则调试框画的层和真正生效的层会不一致
    const res = resolveFgLayer(level, bounds && bounds.floorLines, y0, y1, row);
    const t = res.layer;
    const hex = OCCL_COLORS[(t - 1 + OCCL_COLORS.length) % OCCL_COLORS.length];
    const slot = layerNodeOf(t);
    const g = slot.g;

    const base = hexColor(hex);
    g.fillColor = new Color(base.r, base.g, base.b, 46);
    g.rect(x0, y0, x1 - x0, y1 - y0);
    g.fill();
    g.strokeColor = base;
    g.lineWidth = 1.2;
    g.rect(x0, y0, x1 - x0, y1 - y0);
    g.stroke();

    // 标记：行号→实际生效层（遮挡只在「人物所在地形层」点亮）。带 ! = 行号是错的，已按纵向纠正
    const tag = `${row}→${t}${res.byGeometry && t !== toT(row) ? '!' : ''}`;
    text(slot.node, 'FgTag', tag, 9, hex, (x0 + x1) / 2, y1 + 8, 60, 12);
  }

  // —— 1.5) 每层「楼体外沿」：橙色竖线 = 角色中心能走到的最外侧 x ——
  //     这不是装饰：玩家反馈「能走出墙外」时，看这两条线就知道边界到底在哪、
  //     和画出来的墙差多少（差值就是底图重绘误差，靠 Terrain 的 EDGE_PAD 补）。
  let boundCount = 0;
  if (bounds && bounds.limits && bounds.limits.length) {
    const BOUND_LINE = new Color(255, 159, 28, 235);
    for (const l of bounds.limits) {
      const y = bounds.floorLines[l.layer];
      if (!Number.isFinite(y)) continue;
      const slot = layerNodeOf(l.layer);
      const g = slot.g;
      g.strokeColor = BOUND_LINE;
      g.lineWidth = 2;
      for (const bx of [l.x0, l.x1]) {
        g.moveTo(bx, y - 6);
        g.lineTo(bx, y + 138);
        // 顶部小横杠，方向感更清楚（靠墙的一侧）
        g.moveTo(bx + (bx === l.x0 ? 0 : -14), y + 138);
        g.lineTo(bx + (bx === l.x0 ? 14 : 0), y + 138);
      }
      g.stroke();
      text(slot.node, 'BndTag' + l.layer, `层${l.layer} 界`, 8, '#ff9f1c',
        l.x1, y + 148, 60, 11);
      boundCount++;
    }
  }

  // —— 2) 几何前墙多边形：只描边，看得见「兜底层」铺到哪了 ——
  //     只在本关真的还在用几何层时才画（有 artFg 时会关掉它，画出来只会误导）
  let polyCount = 0;
  if (showWallFront) {
    const wallG = new Node('DbgWallFront');
    wallG.setParent(node);
    wallG.addComponent(UITransform).setContentSize(worldW, worldH);
    wallG.setPosition(0, 0, 0);
    const wg = wallG.addComponent(Graphics);
    for (const f of fronts || []) {
      for (const c of (f.cmds || [])) {
        if (c.k !== 'poly' || !c.pts || c.pts.length < 3) continue;
        wg.strokeColor = new Color(150, 220, 255, 210);
        wg.lineWidth = 0.9;
        wg.moveTo(c.pts[0].x, c.pts[0].y);
        for (let i = 1; i < c.pts.length; i++) wg.lineTo(c.pts[i].x, c.pts[i].y);
        wg.close();
        wg.stroke();
        polyCount++;
      }
    }
  }

  // —— 3) 图例（钉在世界左上角，跟着镜头走）——
  const layerList = [...perLayer.keys()].sort((a, b) => a - b);
  const legend = `遮挡调试：彩色框=artFg ${rects.length} 条（标「行→实际层」，带 ! = 行号反了已按纵向纠正）` +
    (showWallFront ? ` · 淡蓝线=几何前墙 ${polyCount} 面` : ' · 几何前墙本关已停用') +
    (boundCount ? ` · 橙线=楼体外沿 ${boundCount} 层` : '');
  text(node, 'OcclLegend', legend, 10, '#ffffff', 0, worldH / 2 - 14, 560, 16);
  const legend2 = text(node, 'OcclLegend2', '', 9, '#dfe7ef', 0, worldH / 2 - 30, 560, 14);

  console.log(`[Battle][v41c-OCCL-DEBUG] 调试层已画出：artFg ${rects.length} 条 / ` +
    `几何前墙 ${polyCount} 面 / 楼体外沿 ${boundCount} 层 · ` +
    `行号→地形层 ${rowMapOf(level).rows.map(r => r + '→' + toT(r)).join(' ')} · ` +
    `涉及地形层 ${layerList.join('/')} · 关掉：localStorage.gk.occlDebug = 0`);

  /** 按人物所在地形层调亮度：亮的 = 这一刻真正生效的那组遮挡 */
  let lastActive = -999;
  const sync = (playerLayer: number): void => {
    if (playerLayer === lastActive) return;
    lastActive = playerLayer;
    perLayer.forEach((slot, t) => {
      if (slot.op && slot.op.isValid) slot.op.opacity = t === playerLayer ? 255 : 60;
    });
    if (legend2 && legend2.isValid && legend2.node && legend2.node.isValid) {
      legend2.string = `人物在层 ${playerLayer} → 亮的是层 ${playerLayer} 的框` +
        (perLayer.has(playerLayer) ? '' : '（⚠ 本关这一层没有 artFg 矩形，实际只有几何前墙在挡）');
    }
  };

  return { node, sync };
}
