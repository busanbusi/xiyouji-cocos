/**
 * 环境预设（v49）—— 81 关共用的「楼体背后」氛围包。
 *
 * 为什么是预设而不是每关一张图：
 *   · 81 关的剧情场景虽然有 81 个名字，但归纳下来只有十来类环境（寺夜 / 江流 /
 *     山林 / 洞窟 / 火焰 / 天庭 / 冰寒 / 市井 / 幻境 / 龙窟 / 荒野）；
 *   · 同一个预设的三层素材（天幕 / 远景剪影 / 中景物件）可以跨关复用，
 *     只换色调变体，素材量从 81×3 张压到 ~11×3 张；
 *   · 运行时按「关号 + 标题 + foe」关键词自动映射，搭建平台可手动覆写。
 *
 * 素材约定（后续由美术 / ImageGen 出图时按这个规格）：
 *   sky   750×1334，竖向渐变，**无前景**，允许纯色；
 *   far   750×700，透明 PNG，山脊 / 殿宇 / 沙丘剪影，视觉上压在天空前；
 *   mid   750×500，透明 PNG，近景物件（芦苇 / 经幡 / 树冠 / 云气）；
 *   三层分别挂在 EnvironmentBackdrop 的三个节点上，走各自的视差系数。
 * 当前没有美术图时用程序化 Graphics 占位（渐变条 + 剪影多边形），
 * 所以**现在就能看到效果**，出图后只要填 sprite 路径即可无缝替换。
 */

export interface EnvPreset {
  id: string;
  name: string;
  /** 天幕上 / 下色（程序化渐变；填了 sky 图则忽略） */
  skyTop: string;
  skyBottom: string;
  /** 远 / 中景剪影色 */
  far: string;
  mid: string;
  /** 光晕色（呼吸动画） */
  light: string;
  /** 氛围粒子种类 */
  atmosphere: 'dust' | 'ember' | 'snow' | 'firefly' | 'rain' | 'petal' | 'bubble' | 'none';
  /** 远景观感：决定程序化剪影的形状 */
  motif: 'ridge' | 'temple' | 'reed' | 'roof' | 'stalactite' | 'volcano' | 'cloud' | 'peak' | 'dune';
  /** 视差系数：0 = 完全跟随镜头（贴在世界上），1 = 完全不跟随（贴在屏幕上） */
  parallax: number;
  /** 光晕呼吸速度（弧度/秒） */
  pulse: number;
  /** 可选贴图路径（resources 下，留空则用程序化占位） */
  skyImg?: string;
  farImg?: string;
  midImg?: string;
}

export const ENV_PRESETS: Record<string, EnvPreset> = {
  temple_night: {
    id: 'temple_night', name: '金山寺 · 贬谪夜',
    skyTop: '#0B1626', skyBottom: '#243A4A', far: '#1B2C38', mid: '#12212B',
    light: '#E8C96A', atmosphere: 'firefly', motif: 'temple', parallax: 0.72, pulse: 0.9
  },
  reed_water: {
    id: 'reed_water', name: '江流苇荡 · 月夜',
    skyTop: '#12303C', skyBottom: '#4B6F70', far: '#2C4E52', mid: '#1C3739',
    light: '#BFE3D8', atmosphere: 'bubble', motif: 'reed', parallax: 0.78, pulse: 0.6
  },
  town_night: {
    id: 'town_night', name: '府衙市井 · 灯影',
    skyTop: '#2A1C22', skyBottom: '#6B4436', far: '#51332B', mid: '#33211F',
    light: '#F2B45C', atmosphere: 'dust', motif: 'roof', parallax: 0.7, pulse: 1.1
  },
  forest_mountain: {
    id: 'forest_mountain', name: '山林险岭 · 苍雾',
    skyTop: '#1B3330', skyBottom: '#55705C', far: '#365246', mid: '#22382F',
    light: '#D8E7B0', atmosphere: 'petal', motif: 'ridge', parallax: 0.82, pulse: 0.5
  },
  cave_dark: {
    id: 'cave_dark', name: '妖洞魔窟 · 幽磷',
    skyTop: '#0D1418', skyBottom: '#1E2C2A', far: '#162523', mid: '#0C1717',
    light: '#6FE0B0', atmosphere: 'firefly', motif: 'stalactite', parallax: 0.65, pulse: 1.4
  },
  fire_wind: {
    id: 'fire_wind', name: '火焰黄风 · 赤砂',
    skyTop: '#3A1A16', skyBottom: '#B55B2E', far: '#7A3826', mid: '#4A241C',
    light: '#FFB15C', atmosphere: 'ember', motif: 'volcano', parallax: 0.74, pulse: 1.8
  },
  palace_celestial: {
    id: 'palace_celestial', name: '天庭灵山 · 祥云',
    skyTop: '#2B2352', skyBottom: '#A98CC4', far: '#6E5A9A', mid: '#493B75',
    light: '#FFE2A0', atmosphere: 'petal', motif: 'cloud', parallax: 0.85, pulse: 0.7
  },
  ice_snow: {
    id: 'ice_snow', name: '玄英冰寒 · 雪岭',
    skyTop: '#1B2F42', skyBottom: '#8DA9B8', far: '#5D7A8D', mid: '#3A5568',
    light: '#EAF6FF', atmosphere: 'snow', motif: 'peak', parallax: 0.8, pulse: 0.4
  },
  dragon_grotto: {
    id: 'dragon_grotto', name: '龙窟水府 · 幽蓝',
    skyTop: '#08202E', skyBottom: '#1B5866', far: '#154552', mid: '#0C2C38',
    light: '#8FE6E0', atmosphere: 'bubble', motif: 'reed', parallax: 0.76, pulse: 0.8
  },
  illusion: {
    id: 'illusion', name: '四圣幻境 · 莲影',
    skyTop: '#33203A', skyBottom: '#B07B9E', far: '#7D5477', mid: '#523554',
    light: '#FFD3E8', atmosphere: 'petal', motif: 'cloud', parallax: 0.86, pulse: 0.9
  },
  wander_road: {
    id: 'wander_road', name: '荒野长路 · 暮尘',
    skyTop: '#2C241C', skyBottom: '#9A7A50', far: '#6D5538', mid: '#453522',
    light: '#F5D28A', atmosphere: 'dust', motif: 'dune', parallax: 0.75, pulse: 0.6
  }
};

/** 标题 / 敌人关键词 → 预设。顺序即优先级：越特殊的越靠前。 */
const RULES: Array<[string, RegExp]> = [
  ['illusion', /幻|四圣|心猿遭害|难辨猕猴|无底洞|假唐僧|变虎|化身|术|镜/],
  ['dragon_grotto', /龙窟|龙宫|海|鼋|水帘|井龙|黑河|天河|通天河/],
  ['ice_snow', /玄英|犀|雪|冰|寒|辟寒|辟暑/],
  ['fire_wind', /火焰|芭蕉|风|黄风|焰|炉|扇|冶炼|火厄/],
  ['palace_celestial', /天竺|灵山|佛|玉兔|天庭|凌云|雷音|如来|仙|阙|星|月|兜率|弥勒|金銮/],
  // 先认「场所」（国/城/山/水），再认「妖怪」——否则 31 关都会因为敌人是妖而变成洞窟
  ['town_night', /国|城|府|街|店|朝|殿|官|牢|狱|婚|王|驸马|皇帝|宅|宴/],
  ['reed_water', /江|河|水|流沙|涧|渡|舟|鱼|泉|苇/],
  ['forest_mountain', /山|岭|林|松|崖|峰|谷|坡|樵|树/],
  ['cave_dark', /洞|窟|穴|坑|阱|妖|魔|怪|精|狮|象|鹏|豹|虎|熊|狼|蛇|蜈蚣|蝎/],
  ['temple_night', /寺|禅|经|僧|袈裟|佛殿|灯|剃|钵|锡杖/]
];

/** 少数场景用关键词会误判，按关号直接钉死 */
const OVERRIDE: Record<number, string> = {
  1: 'temple_night', 2: 'reed_water', 3: 'reed_water', 4: 'town_night',
  8: 'forest_mountain', 9: 'dragon_grotto',
  13: 'fire_wind', 14: 'fire_wind',
  17: 'illusion', 18: 'illusion', 19: 'illusion',
  32: 'dragon_grotto', 37: 'reed_water', 38: 'reed_water',
  47: 'fire_wind', 48: 'fire_wind', 49: 'fire_wind',
  53: 'illusion', 60: 'dragon_grotto',
  72: 'wander_road', 76: 'ice_snow', 77: 'ice_snow',
  80: 'palace_celestial', 81: 'reed_water'
};

/** 按关号 / 标题 / 敌人挑预设。找不到就走荒野长路，绝不返回 null。 */
export function envForTrial(id: number, title = '', foe = ''): EnvPreset {
  const forced = OVERRIDE[id];
  if (forced && ENV_PRESETS[forced]) return ENV_PRESETS[forced];
  const text = `${title} ${foe}`;
  for (const [key, re] of RULES) {
    if (re.test(text) && ENV_PRESETS[key]) return ENV_PRESETS[key];
  }
  return ENV_PRESETS.wander_road;
}

/** hex → rgb，程序化渐变用 */
export function hexRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** 两端色插值 */
export function mixHex(a: string, b: string, t: number): string {
  const x = hexRgb(a), y = hexRgb(b);
  const c = x.map((v, i) => Math.round(v + (y[i] - v) * Math.max(0, Math.min(1, t))));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
