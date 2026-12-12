/**
 * 从 assets/resources 读取关卡 JSON（唯一 import 'cc' 的地方）
 * ---------------------------------------------------------------------------
 * 用法：
 *   const level = await LevelAsset.load('levels/ch1-01');        // 单关
 *   const all   = await LevelAsset.loadChapter('levels/ch1');    // 章包
 *
 * 约定目录：
 *   assets/resources/levels/ch1-01.json          单关
 *   assets/resources/levels/ch1.json             章包（含 levels 数组）
 */

import { JsonAsset, resources } from 'cc';
import { DEV } from 'cc/env';
import type { LevelData } from './LevelTypes';
import { parseChapter, parseLevel } from './LevelLoader';

const cache = new Map<string, LevelData>();

export class LevelAsset {
  /** 读单个关卡；同一路径重复调用走缓存 */
  static load(path: string): Promise<LevelData> {
    const hit = cache.get(path);
    if (hit) return Promise.resolve(hit);

    return new Promise((resolve, reject) => {
      resources.load(path, JsonAsset, (err, asset) => {
        if (err || !asset) {
          reject(new Error(`读不到关卡 ${path}：${err ? err.message : '资源为空'}`));
          return;
        }
        const { data, warnings } = parseLevel(asset.json);
        if (warnings.length) console.warn(`[LevelAsset] ${path}\n  ` + warnings.join('\n  '));
        cache.set(path, data);
        resolve(data);
      });
    });
  }

  /**
   * 读整章；返回按 chapter/index 排好序的关卡数组。
   *
   * 预览态（DEV）优先从统一工作台的 /studio/api/chapter 读磁盘上的最新 ch1.json ——
   * Cocos 的 resources.load 会把 JSON 当资源缓存，管理台改完楼梯折线写盘后，
   * 只刷新预览页仍拿到旧资源，必须让 Creator 重新导入才生效（反复踩坑）。
   * 服务没开 / 读失败时原样回退到 resources.load，打包后的构建行为完全不变。
   */
  static loadChapter(path: string): Promise<LevelData[]> {
    const accept = (json: unknown, source: string): LevelData[] => {
      const { levels, warnings } = parseChapter(json);
      if (warnings.length) console.warn(`[LevelAsset] ${source}\n  ` + warnings.join('\n  '));
      cache.clear();
      levels.forEach(lv => cache.set(`levels/${lv.id}`, lv));
      levels.sort((a, b) => (a.chapter - b.chapter) || (a.index - b.index));
      return levels;
    };
    const fromBundle = (resolve: (v: LevelData[]) => void, reject: (e: Error) => void): void => {
      resources.load(path, JsonAsset, (err, asset) => {
        if (err || !asset) {
          reject(new Error(`读不到章包 ${path}：${err ? err.message : '资源为空'}`));
          return;
        }
        resolve(accept(asset.json, path));
      });
    };

    // 仅编辑器预览；构建里 DEV 会被裁剪掉，这段 fetch 不会进包
    if (DEV) {
      return fetch('http://127.0.0.1:7470/studio/api/chapter', { cache: 'no-store' })
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(json => accept(json, 'studio/api/chapter'))
        .catch(() => new Promise<LevelData[]>((resolve, reject) => fromBundle(resolve, reject)));
    }
    return new Promise<LevelData[]>((resolve, reject) => fromBundle(resolve, reject));
  }

  /** 清缓存：热重载或换关卡包时调用 */
  static clear(): void { cache.clear(); }
}
