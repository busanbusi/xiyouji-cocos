import { resources, SpriteFrame } from 'cc';
import { LobbyArt } from './ThemeTokens';
import { CharId, charDef, HeroSelect } from './Characters';

/**
 * 启动预热：把「第一眼就要看见」的图先塞进资源缓存，并且**确认它们真的到了**。
 *
 * 两组用途不同：
 *   · `art()`     —— 大厅/面板的 UI 图集与主角立绘全身像。以前这些图是现用现 load，
 *                    玩家会看到「一版没图的界面 → 图回来了再糊上去」。
 *   · `avatar()`  —— 战斗里主角的**序列首帧**。这一组是「进关先闪一下矢量版唐僧」的解药：
 *                    帧图在缓存里，PlayerAvatar 一建出来就能立刻接管，不会先画红袍黄圈。
 *                    只进缓存还不够（`resources.load` 的回调永远是异步的），所以拿到的
 *                    SpriteFrame 另外留一份在 `avatarFrames()` 里，供主角**同帧同步取走**。
 *
 * 三条约束：
 *   · 每张图最多试 ATTEMPTS 轮（网络抖一下不该让玩家卡在过场里），失败的**如实报出来**，
 *     由调用方决定是重试还是带着占位图进入 —— 绝不像以前那样「失败也当成功」；
 *   · 全部到位才置 warmed，重复调用直接返回空报告，切场景不会重复下载；
 *   · 只预热必用图，其余帧留给运行时按需加载，不拖慢启动。
 */
const UI_ART: readonly string[] = [
  'art/ui/banner',
  'art/ui/bar',
  'art/ui/glow',
  'art/ui/frame-gray',
  'art/ui/frame-green',
  'art/ui/frame-red',
  'art/ui/frame-gold'
];

/**
 * 大厅背景：静态兜底图 + 视频序列的**头 3 帧**。
 * 只热前三帧的理由：大厅是启动后第一屏，第一帧不到就是「黑屏 → 画面砸下来」；
 * 3 帧（≈150KB）够撑到进场，剩下 21 帧进场后 1 秒内自然补齐，中途缺帧只是"停在当前帧"，
 * 不会跳帧。整批 24 帧才 1.2MB，全塞进 splash 会让过场白等。
 */
const LOBBY_ART: readonly string[] = [
  LobbyArt.bgAltar,
  `${LobbyArt.bgFrame}-00`,
  `${LobbyArt.bgFrame}-01`,
  `${LobbyArt.bgFrame}-02`,
  // 转动的金环：进大厅第一帧就要在位，否则会看到「先没环、后从天上掉下来」
  LobbyArt.ring
];

/** 主角立绘与它的兜底单图（PlayerAvatar / CharPreview 共用） */
const HERO_ART: readonly string[] = ['art/char/hero', 'art/tangseng'];

/** 合十帧（不带 `/spriteFrame` 后缀的 base 路径）；只有唐僧有这一帧 */
export const PRAY_BASE = 'art/frames/tangseng-pray';

/**
 * 主角序列帧的 base 路径（不含 `/spriteFrame`）。
 * Preload 与 PlayerAvatar / LobbyHero 共用同一组函数，避免两边拼串拼歪了导致「预热了却取不到」。
 */
export function charFramePath(id: CharId, seq: string, idx: number): string {
  return `art/frames/${id}-${seq}-${String(idx).padStart(2, '0')}`;
}

/** 唐僧的旧签名，保留给还没改成角色参数的调用点 */
export function tangsengFramePath(seq: string, idx: number): string {
  return charFramePath('tangseng', seq, idx);
}

/**
 * 出战角色 idle 头三帧 —— 大厅与战斗抢的都是这三张。
 * · 战斗：`PlayerAvatar.activate()` 拿到 idle-00 即接管，不必等整套下完；
 * · 大厅：这是启动后的第一屏，等网络就会「空石台 → 人闪出来」，所以搭 splash 的
 *   顺风车一起预热，`LobbyHero` 建出来当帧就能同步取走。
 * 3 张 ≈50KB，等于把本来就要下的东西提前一步，不额外浪费流量。
 *
 * 现在按**当前出战角色**取：换角色后大厅第一屏是他，预热也该是他。
 * 只覆盖启动那一次（warm 有一次性开关），大厅内滑动换人时由 LobbyHero 自己异步补。
 */
function idleHead(id: CharId): string[] {
  const c = charDef(id).idle;
  const n = Math.min(3, c.count);
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(charFramePath(id, c.seq, i));
  return out;
}

/**
 * 战斗主角的预热清单：当前出战角色的 idle 头三帧，唐僧额外带一张合十帧。
 *
 * ⚠️ 必须是**函数**而不是模块级常量：`HeroSelect.load()` 要到 Framework.onLoad 里才跑，
 * 而模块顶层代码在 import 时就执行了 —— 写成常量会永远按默认的唐僧预热，
 * 玩家选了悟空进关还是先空一帧。
 */
function avatarArt(id: CharId): string[] {
  const head = idleHead(id);
  return id === 'tangseng' ? [...head, PRAY_BASE] : head;
}

/** 一张图的加载结果 */
export interface PreloadReport {
  /** 计划加载的张数 */
  total: number;
  /** 试满所有轮次仍然没拿到的（按原顺序，便于日志定位） */
  failed: string[];
}

export class Preloader {
  private static artWarmed = false;
  /**
   * 已预热过首帧的角色集合（按角色记，不是一个全局开关）。
   *
   * 为什么不能只用一个布尔：大厅里可以滑动换人，换完那位需要重新预热；
   * 写成一次性开关的话，「预热过一次」会把后来的角色挡在门外，进关仍然空一帧。
   */
  private static readonly avatarWarmedIds = new Set<CharId>();
  /** 已经整段预热过 idle 的角色（大厅换人用，和上面那个「头三帧」分开记） */
  private static readonly idleWarmed = new Set<CharId>();
  /**
   * 已经拿到的 SpriteFrame，按 base 路径存。
   *
   * 为什么不能只依赖引擎的缓存：`resources.load` 即便命中缓存，**回调依然是异步的**，
   * 主角要等下一帧才换得上。有这张表，`PlayerAvatar` 建出来当帧就能同步取走，
   * 一帧都不空 —— 这是「进关先闪一下旧角色」最后那一帧的补丁。
   */
  private static got = new Map<string, SpriteFrame>();
  /** 每张图最多试几轮：1 轮太脆，3 轮足够扛过一次抖网 */
  private static readonly ATTEMPTS = 3;

  static get ready(): boolean {
    return this.artWarmed;
  }

  /**
   * 预热过的帧（只读视图，不清空 —— 每次进关都会重新建 PlayerAvatar）。
   * 取不到的 key 就当没预热，调用方自己退回异步加载。
   */
  static avatarFrames(): ReadonlyMap<string, SpriteFrame> {
    return this.got;
  }

  /**
   * UI 图集 + 主角立绘全身像 + 大厅底图与三层动态贴图。
   * @param onTick  每张图落地回调一次（done 从 1 开始）
   * @param onRetry 某一轮有失败、准备重试时回调（round 从 2 开始，left = 还差几张）
   */
  static art(
    onTick?: (done: number, total: number) => void,
    onRetry?: (round: number, left: number) => void
  ): Promise<PreloadReport> {
    if (this.artWarmed) return Promise.resolve({ total: 0, failed: [] });
    return this.warm([...UI_ART, ...HERO_ART, ...LOBBY_ART, ...idleHead(HeroSelect.id)],
      onTick, onRetry)
      .then(r => { if (!r.failed.length) this.artWarmed = true; return r; });
  }

  /**
   * 战斗主角的序列首帧；进关卡过场里跑，跑完 PlayerAvatar 才不会先画矢量版。
   * 按角色幂等：同一个角色只预热一次，换人后再调会补热新的那位。
   * 大厅滑动换人时也会 fire-and-forget 调一次（见 LobbyView.bindSwipe）。
   */
  static avatar(
    id: CharId = HeroSelect.id,
    onTick?: (done: number, total: number) => void
  ): Promise<PreloadReport> {
    if (this.avatarWarmedIds.has(id)) return Promise.resolve({ total: 0, failed: [] });
    return this.warm(avatarArt(id), onTick)
      .then(r => { if (!r.failed.length) this.avatarWarmedIds.add(id); return r; });
  }

  /**
   * 大厅滑动换人用的**整段 idle** 预热。
   *
   * 为什么需要单独一个方法：`avatar()` 只热头三帧，够战斗「一出场就不空」，
   * 但大厅换人是**把整个 LobbyHero 拆了重建**，新组件要 23 帧才能正常循环；
   * 只有三帧在缓存里时，头几帧走 `avatarFrames()` 同步取，其余 20 帧还得现场加载，
   * 表现就是「划一下就等好几秒」。
   *
   * 预热到位之后，`LobbyHero.loadFrames()` 能在构造当帧把 23 帧全部同步填进 `frames[]`，
   * 换人就是瞬切（`apply(0)` 在构造函数里就跑完了）。
   * 按角色幂等：同一个角色只热一次。
   */
  static idle(id: CharId): Promise<PreloadReport> {
    if (this.idleWarmed.has(id)) return Promise.resolve({ total: 0, failed: [] });
    const c = charDef(id).idle;
    const list: string[] = [];
    for (let i = 0; i < c.count; i++) list.push(charFramePath(id, c.seq, i));
    return this.warm(list)
      .then(r => { if (!r.failed.length) this.idleWarmed.add(id); return r; });
  }

  /** 通用流程：整组并行、失败的进下一轮、轮间退避，最后把漏网的如实报出来 */
  private static async warm(
    list: readonly string[],
    onTick?: (done: number, total: number) => void,
    onRetry?: (round: number, left: number) => void
  ): Promise<PreloadReport> {
    const total = list.length;
    let done = 0;
    let pending = list.slice();

    for (let round = 1; round <= this.ATTEMPTS && pending.length; round++) {
      if (round > 1) {
        onRetry?.(round, pending.length);
        await delay(200 * (round - 1));
      }
      const settled = await Promise.all(pending.map(p => this.loadOne(p).then(ok => ({ p, ok }))));
      const next: string[] = [];
      for (const r of settled) {
        if (r.ok) { done++; onTick?.(done, total); } else next.push(r.p);
      }
      pending = next;
    }
    return { total, failed: pending };
  }

  /** 先按图集子资源取，再按整张图取；两级都失败才算这张没拿到 */
  private static loadOne(path: string): Promise<boolean> {
    return new Promise<boolean>(resolve => {
      resources.load(`${path}/spriteFrame`, SpriteFrame, (err, sf) => {
        if (!err && sf) { this.got.set(path, sf); resolve(true); return; }
        resources.load(path, SpriteFrame, (e2, sf2) => {
          if (!e2 && sf2) this.got.set(path, sf2);
          resolve(!e2 && !!sf2);
        });
      });
    });
  }
}

/** 启动期的短等待（只在预热重试里用，不参与任何游戏内计时） */
function delay(ms: number): Promise<void> {
  return new Promise<void>(resolve => { setTimeout(resolve, ms); });
}
