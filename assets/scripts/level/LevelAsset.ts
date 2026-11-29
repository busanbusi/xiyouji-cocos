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

  /** 读整章；返回按 chapter/index 排好序的关卡数组 */
  static loadChapter(path: string): Promise<LevelData[]> {
    return new Promise((resolve, reject) => {
      resources.load(path, JsonAsset, (err, asset) => {
        if (err || !asset) {
          reject(new Error(`读不到章包 ${path}：${err ? err.message : '资源为空'}`));
          return;
        }
        const { levels, warnings } = parseChapter(asset.json);
        if (warnings.length) console.warn(`[LevelAsset] ${path}\n  ` + warnings.join('\n  '));
        levels.forEach(lv => cache.set(`levels/${lv.id}`, lv));
        levels.sort((a, b) => (a.chapter - b.chapter) || (a.index - b.index));
        resolve(levels);
      });
    });
  }

  /** 清缓存：热重载或换关卡包时调用 */
  static clear(): void { cache.clear(); }
}
