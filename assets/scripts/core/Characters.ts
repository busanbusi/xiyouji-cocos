/**
 * 角色动作注册表 —— 四个取经人的全部序列帧在这里登记，是**唯一**的帧数 / 画布 / 播放时序来源。
 *
 * 为什么要有这张表：以前 `PlayerAvatar` 与 `LobbyHero` 各自硬编码「3 套 × 25 帧 ×
 * tangsengFramePath()」，加第二个角色就得改两处、还得记住 25 这个魔数。现在角色、动作、
 * 帧数、画布尺寸、脚底留白、攻击模组全在一处声明，接入新角色只加一条记录 + 一组 PNG。
 *
 * ── 两代帧的差别（别混着算）────────────────────────────────────────────
 *   唐僧（v5，trimType=auto）：导入时被 Cocos 按 alpha 裁掉了透明的边，
 *     所以 spriteFrame 的尺寸**每帧都不一样**（115×218 上下浮动），bbox 底边就是脚底。
 *     → 这类片段的 `w/h = 0`（尺寸从 spriteFrame 读）、`pad = 0`、且必须查 FrameRect 的实测表补 X。
 *
 *   悟空 / 八戒 / 沙僧（v6，trimType=none）：`tools/pack_frames.py` 产出的固定画布，
 *     同一动作所有帧共用一块画布，底边留 7~9px 透明。实测九个片段**全部水平居中**
 *     （脚部重心与画布中线偏差 < 0.5px）、帧间脚部重心漂移 < 1.6px（含沙僧行走，
 *     说明生成的是标准原地走，不是真位移）。
 *     → 这类片段 `w/h` 写死、`pad = 8`、`dx` 恒为 0，不需要任何逐帧补偿。
 *
 * ── 缩放基准为什么是「本体高」而不是画布高 ─────────────────────────────
 *   画布高含武器，同一角色待机 568px、挥棍 314px（攻击时人物在画面里本来就小），
 *   拿它当基准会让同一个角色在 idle 与 atk 之间差 36%。本体高是腐蚀掉细长武器后
 *   头顶到脚底的距离，同一角色各动作稳定在 ±3% 内。打包时已把三人本体统一到 160，
 *   所以这里 `bodyH = 158`（实测中位数；160 是理论值，差值来自腐蚀补偿的 5px 经验值）。
 */
import { sys } from 'cc';
import { Progression } from './Progression';
// 角色动作数据由配置管理平台从 config/charAnim.json 生成，不再是本文件的硬编码常量。
// 要改帧数 / 画布 / 攻击窗口：平台 → 人物动作 → 角色动作 → 保存 → 生成客户端数据。
import { CHARACTERS_DATA } from './Characters.generated';

export type CharId = 'tangseng' | 'wukong' | 'bajie' | 'shaseng';

/**
 * 一段动作 = 一组序列帧。
 *
 * `from/to` 是**播放窗口**：只在 [from, to] 区间取帧，其余帧留在磁盘上不用。
 * 攻击动作必须截窗口 —— 生成的视频全长 4.02s（97 帧），整段压进 0.45s 的攻击间隔里
 * 等于 70fps，画面糊成一片；截出真正出招的 7~9 帧才是「一击」。
 */
export interface Clip {
  /** 序列名，同时是文件名中段：`art/frames/<charId>-<seq>-NN.png` */
  seq: string;
  /** 帧数（文件从 00 编到 count-1） */
  count: number;
  /** 画布宽；**0 = 尺寸从 spriteFrame 读**（只有唐僧的 trim 帧是这种） */
  w: number;
  h: number;
  /** 脚底到画布底边的像素距离；唐僧 trim 过所以是 0 */
  pad: number;
  /**
   * 人物实际像素高（不含画布留白）。存在时用它而非画布高来算缩放，
   * 避免「宽画布动作（如横向挥棒 atk4 画布 225 高）」把人物整体放大。
   * 缺省时沿用 artK = ART_TARGET_H / bodyH 的旧逻辑。
   */
  contentH?: number;
  /** 播放窗口起点（含）；undefined = 从 0 开始 */
  from?: number;
  /** 播放窗口终点（含）；undefined = 到 count-1 */
  to?: number;
  /** 是否用 FrameRect 的实测表补横向偏移（只对唐僧成立：trim 帧的 bbox 会随袍摆摆动） */
  dxTable?: boolean;
  /**
   * 本片段的播放帧率（目前只对 idle 有意义）。
   *
   * 为什么要有：不同角色的待机素材采样密度差了 4 倍 —— 悟空的 95 帧、八戒的 96 帧
   * 是 24fps 抽的，唐僧/沙僧的 23~25 帧是 6fps 抽的。用统一 IDLE_FPS=6 播 96 帧，
   * 一个呼吸循环要 16 秒；用 24fps 播 23 帧，3.8 秒的呼吸会被压成 1 秒的抽搐。
   * 缺省时回落到 `BattleLayout.idleFps`（悟空历史上单独写死 24fps，这里保留兼容）。
   */
  fps?: number;
  /**
   * 本片段的步幅（世界像素 / 动画帧），目前只对 walk 有意义。
   * 缺省时用全局 `BattleLayout.walkStridePx`（7）。四套走路素材的脚下行程不同
   * （一个循环 18~28px），共用同一个步幅时后出的角色会重新显得「脚在原地滑、人在飘」。
   * 调参：预览地址加 `?wstride=4.2` 现场试，满意后把数写进 config/charAnim.json。
   */
  stridePx?: number;
}

export interface CharDef {
  id: CharId;
  /** 显示名 */
  name: string;
  /** 一句话身份（大厅/结算用） */
  title: string;
  /** 头像单字 */
  glyph: string;
  /** 主题色（大厅名册高亮） */
  color: string;
  /** 缩放基准：帧内角色**本体**（腐蚀掉武器后）的像素高 */
  bodyH: number;
  idle: Clip;
  walk: Clip;
  /** 攻击模组，可多套；空数组 = 该角色还没有攻击素材（会退化成「肩顶」占位动作） */
  attacks: Clip[];
  /** 合十单帧的 base 路径（只有唐僧有，撤离/剧情动作在用） */
  pray?: string;
}

/** 打包帧的关键实测常量已随数据迁入 config/charAnim.json（bodyH=158 / pad=8）。
 *  逐帧实测与出招窗口的来龙去脉见 `小兵动作规格与提示词.md` 与生成脚本提交记录。 */

/**
 * 立绘的横向收窄系数 —— **大厅和战场必须共用这一个值**。
 *
 * 为什么要有：这批立绘是按「三头身 Q 版」生成的，按等比放大到统一身高之后，
 * 横向普遍偏壮（画师给的基准图本身就是略宽的比例），乘 0.90 之后才是设定上的体型。
 *
 * 为什么提到 core 来：v6 之前这个系数只写在 `PlayerAvatar` 里（战场收窄、大厅等比），
 * 结果**同一个角色在大厅比战场横向胖 11%**。唐僧瘦、八戒本来该胖、沙僧有扁担撑宽，
 * 前三位都不明显；悟空是大头短身的 Q 版，再胖 11% 就直接被看成「偏胖」了 ——
 * 用户报的「悟空偏胖，看看哪里出了问题」，根因就是这 11% 的缺席，不是缩放基准算错
 * （四人屏上高度 434~445 差 2.5%，本来就对）。
 */
export const ART_SLIM_X = 0.90;

/**
 * 四角色动作定义。数据源：config/charAnim.json（由配置管理平台生成到 Characters.generated.ts）。
 * 这里只做类型标注与转发，CHARACTERS_DATA 里的数值改了，战场与大厅会同时生效。
 */
export const CHARACTERS: readonly CharDef[] = CHARACTERS_DATA;

const BY_ID: Record<CharId, CharDef> = CHARACTERS.reduce(
  (m, c) => { m[c.id] = c; return m; },
  {} as Record<CharId, CharDef>
);

/** 取角色定义；未知 id 退回唐僧，主角绝不消失 */
export function charDef(id: string | null | undefined): CharDef {
  return BY_ID[(id as CharId)] ?? BY_ID.tangseng;
}

/** 序列帧的 base 路径（不含 `/spriteFrame`） */
export function framePath(id: CharId, seq: string, idx: number): string {
  return `art/frames/${id}-${seq}-${String(idx).padStart(2, '0')}`;
}

/** 该片段的播放窗口，缺省值为全片段 */
export function clipRange(c: Clip): { from: number; to: number } {
  const from = Math.max(0, c.from ?? 0);
  const to = Math.min(c.count - 1, c.to ?? c.count - 1);
  return to >= from ? { from, to } : { from: 0, to: c.count - 1 };
}

/**
 * 当前出战角色（大厅滑动切换、战斗读取）。
 *
 * v38f：权威来源改为玩家档案 `PlayerProfile.heroId`（SaveStore / 玩家信息库同一份字段）。
 * 旧的 `xiyouji:hero:v1` 只作一次性迁移来源：老档没 heroId 时读它并回写档案，
 * 之后大厅与战斗都只读档案，避免「大厅显示唐僧、进关却用悟空」的口径分裂。
 */
const HERO_KEY = 'xiyouji:hero:v1';

export class HeroSelect {
  private static cur: CharId = 'tangseng';

  /** 启动时调一次：档案优先，旧 key 兜底迁移 */
  static load(): CharId {
    const saved = Progression.data.heroId;
    if (saved && BY_ID[saved as CharId]) {
      this.cur = saved as CharId;
    } else {
      try {
        const raw = sys.localStorage.getItem(HERO_KEY);
        if (raw) {
          const legacy = charDef(JSON.parse(raw)).id;
          if (BY_ID[legacy]) {
            this.cur = legacy;
            Progression.setHero(legacy);   // 迁移到玩家档案，之后不再分叉
          }
        }
      } catch { /* 隐私模式 / 无写盘权限，保持默认 */ }
      if (!Progression.data.heroId) Progression.setHero(this.cur);
    }
    return this.cur;
  }

  /** 云端 / 服务端玩家库覆盖本地档案后调用，保证战斗读到的仍是权威角色 */
  static syncFromProfile(): CharId {
    const saved = Progression.data.heroId;
    if (saved && BY_ID[saved as CharId] && saved !== this.cur) {
      this.cur = saved as CharId;
    }
    return this.cur;
  }

  static get id(): CharId { return this.cur; }

  static get def(): CharDef { return charDef(this.cur); }

  static set(id: CharId): void {
    if (!BY_ID[id]) return;
    this.cur = id;
    Progression.setHero(id);               // 玩家信息库 / 本地镜像同步落盘
    try { sys.localStorage.setItem(HERO_KEY, JSON.stringify(id)); } catch { /* ignore */ }
  }
}
