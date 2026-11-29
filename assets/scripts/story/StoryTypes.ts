/**
 * 故事系统的数据结构（纯类型 · 不 import 'cc'）
 * ===========================================================================
 * 三层叙事，由表及里：
 *   1) 本事（deed）—— 原著里发生了什么，一句说完；
 *   2) 内里（inner）—— 这一难真正在讲什么（心性 / 权力 / 秩序）；
 *   3) 世相（now）  —— 换成今天的话，它在哪一幕里重演。
 *
 * 一「幕」= 一次完整的观看体验：
 *   pages     4~6 页动态漫画，10~14 秒播完，进关前放；
 *   fragments 2~4 片故事碎片，散在本关的搜索点里，由玩家自己拼回来；
 *   tips      过关要点，播完落成「行者手记」，同时也是局内的破局提示。
 *
 * 序章（kind='prologue'）不占八十一难，只能在局中拾得碎片后逐页解锁。
 */

/** 漫画一页 */
export interface StoryPage {
  /** 页 id，同时是底图资源名：resources/story/art/<id> */
  id: string;
  /** 画面提示（美术需求原文；没有图时占位图直接拿它排版） */
  art: string;
  /** 主文案：一句短句，逐字打出 */
  line: string;
  /** 小字注解：原文出处 / 史实补充 */
  note?: string;
  /** 镜头：推近 / 拉远 / 左摇 / 右摇 */
  shot?: 'in' | 'out' | 'panL' | 'panR';
  /** 停留秒数，缺省 2.6 */
  hold?: number;
}

/** 一片故事碎片 = 手册里一张撕纸卡片 */
export interface StoryFragment {
  id: string;
  /** 卡片名（信物 / 文书 / 物件） */
  title: string;
  /** 收集后看到的正文 */
  body: string;
  /** 现代对照：这一片在今天对应什么 */
  now: string;
  /** 拼合长卷时补的一笔，可选 */
  extra?: string;
}

/** 一幕 */
export interface StoryAct {
  id: string;
  kind: 'prologue' | 'trial';
  /** 序章为 0，关卡为难号 1..81 */
  no: number;
  title: string;
  subtitle: string;
  /** 一句话内核 */
  core: string;
  /** 内在映射（长文） */
  inner: string;
  /** 当下对照（长文） */
  now: string;
  pages: StoryPage[];
  fragments: StoryFragment[];
  tips: string[];
}

export interface StoryVolume {
  no: number;
  name: string;
  note: string;
  acts: StoryAct[];
}

/** 八十一难总表：只做索引与「一句话映射」，正文在幕里 */
export interface StoryIndexEntry {
  id: number;
  title: string;
  deed: string;
  inner: string;
  now: string;
}

export interface StoryBookDoc {
  schema: string;
  schemaVersion: number;
  title: string;
  volumes: StoryVolume[];
  index: StoryIndexEntry[];
}
