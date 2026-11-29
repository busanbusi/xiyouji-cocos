/**
 * 关卡选择与运行时缓存（import 'cc' —— 只有读文件的部分在这里）
 * ---------------------------------------------------------------------------
 * SceneRouter 进战斗前 ensure() 一次，之后 buildBattleTrial 直接读 terrain。
 * 没有可用关卡数据时整条链路自动退回旧的 terrain.json 地形，互不阻塞。
 */

import type { LevelData } from './LevelTypes';
import type { LevelGeometry } from './LevelBoxLayout';
import type { TerrainDef } from '../core/Terrain';
import { LevelAsset } from './LevelAsset';
import { terrainFromLevel } from './LevelTerrain';

export const CHAPTER_PATH = 'levels/ch1';

export class LevelStore {
  static levels: LevelData[] = [];
  /** 当前这一局用的关卡 */
  static current: LevelData | null = null;
  static terrain: TerrainDef | null = null;
  static geo: LevelGeometry | null = null;

  private static loading: Promise<void> | null = null;
  private static failed = false;
  /**
   * 上一次「没用上关卡数据」的原因，供战斗场景显式提示。
   * 之前只有 console.warn：构建产物没带上 levels/*.json 时，实机就静默退回旧模板地形，
   * 现场看起来像「关卡搭建平台配好的场景丢了」，排查成本很高。
   */
  static reason = '';

  /** 载入章包（只载一次）；失败不抛，当作「没有关卡数据」 */
  static ensure(path: string = CHAPTER_PATH): Promise<void> {
    if (this.levels.length || this.failed) return Promise.resolve();
    if (this.loading) return this.loading;
    this.loading = LevelAsset.loadChapter(path)
      .then(list => {
        this.levels = list;
        this.reason = list.length ? '' : `${path} 里没有关卡`;
        console.log(`[LevelStore] 载入 ${path}：${list.length} 关（${list.map(l => l.chapter).join(',')}）`);
      })
      .catch(err => {
        this.failed = true;
        this.reason = `${path} 载入失败（构建产物里没有关卡资源？）`;
        console.warn('[LevelStore] 关卡数据不可用，退回 terrain.json：', err && err.message);
      })
      .then(() => { this.loading = null; });
    return this.loading;
  }

  /**
   * 选一关作为本局地图。
   * 优先 chapter 精确匹配；本卷之外的「难」暂时循环借用已有场景（并打一条日志），
   * 这样第 5 难以后也不会突然变成旧模板地形。
   */
  static use(trialId: number): boolean {
    if (!this.levels.length) {
      if (!this.reason) this.reason = '关卡数据尚未载入';
      return false;
    }
    const exact = this.levels.find(l => l.chapter === trialId);
    const lv = exact || this.levels[(Math.max(1, trialId) - 1) % this.levels.length];
    if (!exact) {
      console.warn(`[LevelStore] 第 ${trialId} 难还没有独立关卡，暂用第 ${lv.chapter} 难「${lv.name}」`);
    }
    this.current = lv;
    const r = terrainFromLevel(lv);
    // 兜底体检：几何不成立（没房间 / 没梯子 / 层数太少）就当没有关卡数据，
    // 宁可回旧地图，也不要把一局玩不了的地图交给玩家
    const ok = r.terrain.rooms.length >= 2
      && r.terrain.ladders.length >= 1
      && r.terrain.floorLines.length >= 3
      && r.geo.layers.length >= 1;
    if (!ok) {
      this.reason = `关卡「${lv.name}」几何不完整（房间 ${r.terrain.rooms.length} / 梯 ${r.terrain.ladders.length} / 层 ${r.terrain.floorLines.length}）`;
      console.warn(`[LevelStore] 关卡「${lv.name}」几何不完整，退回 terrain.json`);
      this.clear();
      return false;
    }
    this.reason = '';
    this.terrain = r.terrain;
    this.geo = r.geo;
    return true;
  }

  static clear(): void {
    this.current = null;
    this.terrain = null;
    this.geo = null;
  }
}
