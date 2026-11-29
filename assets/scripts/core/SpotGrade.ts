import { Color } from 'cc';
import type { ItemDef } from './GameData';

/**
 * 搜索点等级（按本次掉落品质动态决定，用户 2026-11-25 拍板）。
 *   幻色（彩虹流光）→ 1.5s   common / spirit
 *   红色（朱砂）    → 2.5s   treasure
 *   金色（泥金）    → 5s     buddhist
 *
 * 时长/色板只在这里定义一处，LootSystem（圆环进度）与 SpotFx（光晕/粒子）
 * 都从这里取，避免两处写死数字对不上。
 */
export type SpotGrade = 'iridescent' | 'red' | 'gold';

export interface GradeStyle {
  key: SpotGrade;
  label: string;
  seconds: number;
  /** 主色（进度环 / 粒子 / 光晕） */
  color: Color;
  /** 幻色专用：彩虹流光的色序列，按时间在色之间循环 */
  rainbow?: Color[];
}

const rgb = (r: number, g: number, b: number, a = 255): Color => new Color(r, g, b, a);

export const SPOT_GRADES: Record<SpotGrade, GradeStyle> = {
  iridescent: {
    key: 'iridescent', label: '幻', seconds: 1.5,
    color: rgb(122, 196, 208),                       // 青 as 基色
    rainbow: [rgb(122, 196, 208), rgb(196, 138, 214), rgb(232, 190, 92), rgb(126, 206, 160)]
  },
  red:   { key: 'red',   label: '赤', seconds: 2.5, color: rgb(201, 90, 62) },   // 朱砂
  gold:  { key: 'gold',  label: '金', seconds: 5,   color: rgb(232, 201, 106) }  // 泥金亮调
};

/** 掉落品质 → 搜索点等级；未知品质按最低档处理 */
export function gradeOfQuality(q: ItemDef['quality'] | undefined): SpotGrade {
  if (q === 'buddhist') return 'gold';
  if (q === 'treasure') return 'red';
  return 'iridescent';
}

/** 彩虹流光：按时间 t（秒）在 rainbow 色序列里取当前色 + 下一色插值 */
export function rainbowAt(style: GradeStyle, t: number): Color {
  const seq = style.rainbow;
  if (!seq || !seq.length) return style.color;
  if (seq.length === 1) return seq[0];
  const speed = 0.9;                                  // 每秒走过约 0.9 个色段
  const x = ((t * speed) % seq.length + seq.length) % seq.length;
  const i = Math.floor(x), f = x - i;
  const a = seq[i], b = seq[(i + 1) % seq.length];
  return new Color(
    Math.round(a.r + (b.r - a.r) * f),
    Math.round(a.g + (b.g - a.g) * f),
    Math.round(a.b + (b.b - a.b) * f),
    255
  );
}
