import { Node, UITransform, Vec3 } from 'cc';
import type { TerrainRoom } from '../core/Terrain';
import { classifyDepthRange, splitDepthRange, STAND_Z } from '../level/LevelBoxLayout';
import type { DepthRelation, DepthSplit } from '../level/LevelBoxLayout';

/**
 * 场景遮挡统一管理器（v39）
 * ===========================================================================
 * 解决的问题：以前「谁在人物前面」这件事散落在三个地方各判一套 ——
 *   1. LevelBoxPainter 用 6 处手写 `if (z < STAND_Z)` 把墙拆成前后两段；
 *   2. WallFrontLayer 自己按 layer + explored 决定哪面墙显示；
 *   3. LevelArtForeground 自己再按 layer + explored 决定哪根柱子显示；
 *   4. 主角 / 小兵 / 分身的脚底坐标口径还各不相同（见 SortableActor 注释）。
 * 任何人想加一种遮挡物（树、家具、机关），都得去 BattleScene 里再加一条 sync 调用，
 * 这就是「不断打补丁」的根源。
 *
 * 现在统一成一个入口：**参与者注册 → 同一帧统一 sync**。
 * ---------------------------------------------------------------------------
 * 两种模式，**互斥**，绝不混在一个公式里：
 *
 *  · FIXED_DEPTH（当前箱体关卡）：人物恒在 z = STAND_Z 这条深度线上水平走，
 *    因此「前后」完全由物件的纵深区间 [z0,z1] 与 STAND_Z 的关系决定，
 *    跨线的物件拆成后段（留底图）+ 前段（画在人物之上）。与脚底 y 无关。
 *
 *  · Y_SORT（将来允许自由纵深行走的场景）：人物可以在地面上前后移动，
 *    此时“越靠下越近”成立，按脚底世界 y 排序：sortKey = -footY + sortBias，
 *    key 小的先画（更靠后）。
 *
 * 注意：箱体关卡**不能**用 Y_SORT。同一层里柱子、墙、人物都在同一条水平带上，
 * 脚底 y 一样，排序无法判断柱子该挡还是该被挡 —— 只有纵深规则能判断。
 */

export type OcclusionMode = 'FIXED_DEPTH' | 'Y_SORT';

/** 当前帧的遮挡上下文；rooms / explored 与 TerrainDef 同下标 */
export interface OcclusionContext {
  /** 人物所在楼层（terrain 层号，与 state.layer 同口径） */
  playerLayer: number;
  /** 人物屏幕 x（世界坐标），墙层用它判断人在墙的哪一侧 */
  playerX: number;
  rooms: readonly TerrainRoom[];
  explored: readonly boolean[];
}

/** 遮挡参与者：注册后每帧收到同一份上下文。 */
export type OcclusionUpdater = (context: OcclusionContext) => void;

/**
 * 可参与纵深排序的角色。
 *
 * ⚠️ 三个角色的 node 口径**不一样**，这就是必须统一 getSortFootPoint 的原因：
 *   · PlayerAvatar：node.y = playerYOf = 地板线 + playerRadius(16)，
 *     视觉脚底靠 footOffsetOf() 往下补 16，所以 **node.position.y 比脚底高 16**；
 *   · MinionAvatar：挂在 Enemy.node 下，节点原点就是脚底（贴 groundYOf 地板线）；
 *   · CloneAvatar ：root 在 groundYOf，art 锚点 (0.5, 0)，原点也是脚底。
 * 如果将来直接读 node.position.y 排序，主角会恒定比小兵“高 16” → 同一条地平线上
 * 主角永远先画（被小兵盖住）。统一走 getSortFootPoint() 才能避免这类错位。
 */
export interface SortableActor {
  readonly node: Node;
  /**
   * 视觉脚底点，坐标系 = 关卡 world 节点（相机平移前的关卡坐标）。
   * 用 world 节点坐标系而不是 Cocos 世界坐标，是为了不受 camZoom / 相机平移影响。
   */
  getSortFootPoint(world: Node, out?: Vec3): Vec3;
  /** 同脚底高度时的偏置：越小越靠后画。默认 0 */
  readonly sortBias?: number;
}

/** 把任意节点的位置换算到关卡 world 节点坐标系 */
function toWorldSpace(world: Node, node: Node, out: Vec3): Vec3 {
  const ut = world.getComponent(UITransform);
  if (ut) ut.convertToNodeSpaceAR(node.worldPosition, out);
  else out.set(node.position);
  return out;
}

export class OcclusionSystem {
  /** 当前模式。箱体关卡保持 FIXED_DEPTH；自由纵深场景切 Y_SORT。 */
  mode: OcclusionMode = 'FIXED_DEPTH';

  private readonly updaters = new Map<string, OcclusionUpdater>();
  private readonly sortables = new Set<SortableActor>();
  private world: Node | null = null;
  /** 上一次 Y 排序的结果签名，顺序没变就不动 siblingIndex */
  private lastOrderKey = '';
  private warnedParent = false;

  /** 绑定关卡 world 节点；Y_SORT 需要它做坐标换算，FIXED_DEPTH 可以不给。 */
  bindWorld(world: Node | null): void {
    this.world = world;
  }

  /**
   * 注册一个遮挡层更新器，返回注销函数（场景重建/换层销毁时调用）。
   * id 重复会覆盖，便于热重载时同一层重复注册不炸。
   */
  register(id: string, updater: OcclusionUpdater): () => void {
    if (!id || !id.trim()) throw new Error('遮挡参与者 id 不能为空');
    if (typeof updater !== 'function') throw new TypeError('遮挡更新器必须是函数');
    this.updaters.set(id, updater);
    return () => {
      if (this.updaters.get(id) === updater) this.updaters.delete(id);
    };
  }

  /** 注册一个可排序角色（仅 Y_SORT 生效），返回注销函数 */
  registerSortable(actor: SortableActor): () => void {
    this.sortables.add(actor);
    this.lastOrderKey = '';
    return () => { this.sortables.delete(actor); };
  }

  get participantCount(): number {
    return this.updaters.size;
  }

  get sortableCount(): number {
    return this.sortables.size;
  }

  /** 同一帧用同一份角色楼层 / 位置 / 探索状态更新全部遮挡层。 */
  sync(context: OcclusionContext): void {
    for (const updater of this.updaters.values()) updater(context);
    if (this.mode === 'Y_SORT') this.applyYSort();
  }

  /** 物件相对人物行走线的前后关系。默认 STAND_Z=0.5。 */
  classify(minZ: number, maxZ: number, actorDepth = STAND_Z): DepthRelation {
    return classifyDepthRange(minZ, maxZ, actorDepth);
  }

  /** 取需要放在人物后面 / 前面的两个纵深片段。 */
  split(minZ: number, maxZ: number, actorDepth = STAND_Z): DepthSplit {
    return splitDepthRange(minZ, maxZ, actorDepth);
  }

  /**
   * 2D Y-sort 排序键。Cocos 世界 Y 向上 → 脚底越靠下（y 越小）越靠近镜头，
   * 应越晚绘制。返回升序即绘制顺序。
   */
  static ySortKey(footWorldY: number, sortBias = 0): number {
    if (!Number.isFinite(footWorldY) || !Number.isFinite(sortBias)) {
      throw new RangeError('ySortKey 需要有限的脚底 y 与偏置');
    }
    return -footWorldY + sortBias;
  }

  /**
   * 按脚底 Y 重排渲染顺序（Y_SORT 专用）。
   *
   * 只在顺序真的变化时调用 setSiblingIndex，不每帧重建节点、不碰 Graphics。
   * 要求所有角色**同一个父节点** —— siblingIndex 只在同父之间有比较意义；
   * 不同父就跳过并告警，避免出现「排序了但没效果」的静默失败。
   */
  applyYSort(): void {
    const world = this.world;
    if (!world || !world.isValid) return;
    const actors = Array.from(this.sortables).filter(a => a && a.node && a.node.isValid);
    if (actors.length < 2) return;

    const parent = actors[0].node.parent;
    for (const a of actors) {
      if (a.node.parent !== parent) {
        if (!this.warnedParent) {
          console.warn('[Occlusion] Y_SORT 要求所有可排序角色同父节点，已跳过本次排序');
          this.warnedParent = true;
        }
        return;
      }
    }

    const ordered = actors
      .map(a => ({
        a,
        key: OcclusionSystem.ySortKey(a.getSortFootPoint(world).y, a.sortBias ?? 0)
      }))
      .sort((p, q) => p.key - q.key);

    const key = ordered.map(o => o.a.node.uuid).join('|');
    if (key === this.lastOrderKey) return;
    this.lastOrderKey = key;

    // 从一个统一基准位开始依次占位，避免和兄弟里的非角色节点（特效、UI 层）打架
    let base = Number.MAX_SAFE_INTEGER;
    for (const o of ordered) base = Math.min(base, o.a.node.getSiblingIndex());
    ordered.forEach((o, i) => o.a.node.setSiblingIndex(base + i));
  }
}

/** 角色脚底点的通用实现：换算到 world 坐标系后再减去各自的抬升量。 */
export function footPointOf(world: Node, node: Node, liftY = 0, out?: Vec3): Vec3 {
  const p = toWorldSpace(world, node, out ?? new Vec3());
  if (liftY) p.y -= liftY;
  return p;
}
