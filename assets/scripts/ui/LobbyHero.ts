import { Component, Node, Sprite, SpriteFrame, UITransform, _decorator, resources } from 'cc';
import { BattleLayout } from '../core/ThemeTokens';
import { charFramePath, Preloader } from '../core/Preload';
import { frameCenterDx } from '../core/FrameRect';
import { ART_SLIM_X, CharDef, CharId, charDef, HeroSelect } from '../core/Characters';

const { ccclass } = _decorator;

/**
 * 大厅主角：**直接用战斗场景那套 Q 版序列帧的 idle**，原地循环播放。
 *
 * 为什么不再用 `art/lobby/icons/A-01-tangseng-chibi`（那张毗卢帽立绘）：
 * 大厅和战场是同一个角色，玩家一眼就该是「我刚操作的那个人」。图标立绘是红金
 * 毗卢帽的另一个造型，和战场里棕红僧袍、手持锡杖的 Q 版不是一个人 —— 用户反馈
 * 「人物不对，是游戏场景中的 q 版唐僧」就是这个。
 *
 * 为什么不直接复用 `PlayerAvatar`：那套组件带着战斗语义——锡杖枢轴、双脚节点、
 * 受击红罩、矢量回退层、`tick(dt, BattleState)`、按 `playerRadius` 补偿脚底偏移，
 * 还硬编码了 90px 的显示高度。搬进大厅等于把战斗状态机拖过来，还会因为拿不到
 * BattleState 而一直停在矢量兜底层。大厅只需要「给定高度、脚踩某条线、播放 idle」
 * 这一件事，因此单独做一个轻组件，与战场共享同一套帧图与 fps 常量。
 *
 * v6：**角色可切**。帧数 / 画布 / 脚底留白全部走 `core/Characters.ts` 注册表，
 * 换人时由 LobbyView 直接重建节点（而不是在组件里热切，免得半旧半新的状态互相打架）。
 *
 * 三个与战场对齐的关键点（踩过的坑，别改回去）：
 *   ① 尺寸走 `Sprite.SizeMode.CUSTOM` + 显式 setContentSize。
 *      3.8 的 SizeMode 没有 ORIGINAL，写它会落空成默认 100×100，115×218 的立绘
 *      被横向拉宽近一倍（「显胖」的真正根因）；
 *   ② 锚点 (0.5, 0)：钉在 contentSize 底边。唐僧是 trim 帧（底边就是脚底），
 *      三个徒弟是固定画布（底边之下还有 pad≈8px 透明），所以脚底统一写成
 *      `footY - pad*k`，四种角色一套公式；
 *   ③ 缩放 `k = 目标高 / (本体高 + 底留白)`，**只算一次**，后续帧只改 contentSize
 *      不改 k —— 否则逐帧重算会出现呼吸式忽大忽小。
 *   ④ **Y 轴不做逐帧补偿**，只补 X。补 Y 会把细微位移放大成上下猛跳，
 *      详见 apply() 里那段注释。这一条是「人物疯狂漂移」的教训，别改。
 *   ⑤ X 的补偿量：唐僧**查表**（`core/FrameRect.ts` 里 25×3 帧的实测 bbox），不问 `rect`。
 *      帧被打进图集后 rect.x 会变成图集内绝对坐标，用它算补偿会把人物甩出屏幕。
 *      三个徒弟的帧是固定画布、实测水平居中偏差 < 0.5px，不补。
 */
@ccclass('LobbyHero')
export class LobbyHero extends Component {
  /** 当前播放的 idle 片段帧数（来自注册表） */
  private frameCount = 25;
  /**
   * 本片段播放帧率（来自注册表 `clip.fps`，缺省回落到全局 `BattleLayout.idleFps`）。
   * 必须按片段读：96 帧 @6fps 要 16 秒才循环完，而 23 帧 @24fps 会变抽搐。
   * 大厅与战场共用同一份 idle 素材，两边帧率也必须同源，否则同一个角色在两处速度不一致。
   */
  private clipFps = BattleLayout.idleFps;

  private sprite: Sprite | null = null;
  private frames: Array<SpriteFrame | null> = [];
  /** 帧游标：按 dt × idleFps 累加取模，与战场 idle 速度一致 */
  private cursor = 0;
  /** 当前显示帧号，避免每帧重复写 spriteFrame 触发重绘 */
  private shown = -1;
  /** 等比缩放系数，首帧到手时按注册表定死 */
  private k = 1;
  /** 目标显示高度（设计像素，脚底到头顶） */
  private targetH = 434;
  /** 画布底边中心的 x（节点最终位置基准，不是 bbox 中心） */
  private baseX = 0;
  /** 脚底应落在的 y */
  private footY = 0;
  /** 当前帧的画布锚定补偿（只补 X，已乘 k） */
  private frameDx = 0;
  /** 手势甩动的临时横移（指数衰减回 0） */
  private extraX = 0;
  /** 首帧落地时回调一次（换人时用来把旧立绘拆掉） */
  private onFirstFrame: (() => void) | null = null;
  /** 首帧是否已经落地过，保证回调只触发一次 */
  private firstDone = false;

  /** 当前角色定义 */
  private def: CharDef = charDef('tangseng');
  /** idle 片段（含 pad / dxTable / 尺寸） */
  private clip = charDef('tangseng').idle;

  /**
   * 建节点并立刻开播。
   * @param parent    挂载父节点
   * @param footY     脚底所在的 y（节点原点 = 脚底中心）
   * @param targetH   角色显示高度（设计像素）
   * @param charId    出战角色；缺省取大厅当前选中
   */
  static create(
    parent: Node, name: string, x: number, footY: number, targetH: number,
    charId: CharId = HeroSelect.id,
    onFirstFrame?: () => void
  ): LobbyHero {
    const n = new Node(name);
    n.setParent(parent);
    const ut = n.addComponent(UITransform);
    ut.setAnchorPoint(0.5, 0);
    n.setPosition(x, footY, 0);

    const sp = n.addComponent(Sprite);
    sp.sizeMode = Sprite.SizeMode.CUSTOM;
    sp.type = Sprite.Type.SIMPLE;
    // 拿到第一帧之前不显示：宁可晚一两帧出现，也不要先闪一个错的造型
    sp.enabled = false;

    const hero = n.addComponent(LobbyHero);
    const def = charDef(charId);
    hero.sprite = sp;
    hero.def = def;
    hero.clip = def.idle;
    hero.frameCount = def.idle.count;
    hero.clipFps = def.idle.fps && def.idle.fps > 0 ? def.idle.fps : BattleLayout.idleFps;
    hero.frames = new Array(hero.frameCount).fill(null);
    hero.targetH = targetH;
    // 缩放基准：**本体高**（不含武器、不含画布留白）。四个角色的本体高都在注册表里实测过，
    // 除以它就能让「唐僧 218px 的本体」和「徒弟 158px 的本体」在大厅显示成同一高度，
    // 也不会因为某个动作里武器举得高就整体缩小（那是按 bbox 缩放的经典事故）。
    hero.k = targetH / def.bodyH;
    hero.baseX = x;
    hero.footY = footY;
    hero.onFirstFrame = onFirstFrame ?? null;
    hero.loadFrames();
    return hero;
  }

  /** 是否已经出图（首帧到手）。换人时用它决定「旧立绘能不能立刻拆掉」 */
  get ready(): boolean {
    return this.shown >= 0;
  }

  /** 当前显示帧号（-1 = 还没有任何帧到位），给验收脚本用 */
  get frameIndex(): number {
    return this.shown;
  }

  /** 已到手的帧数 */
  get loadedCount(): number {
    return this.frames.reduce((n, f) => n + (f ? 1 : 0), 0);
  }

  /** 当前角色 id（验收脚本 / 大厅名册对账用） */
  get charId(): CharId {
    return this.def.id;
  }

  /**
   * idle 全序列异步拉取，但**按 0、1、2…的顺序发**：
   * 第 0 帧一到就出场（单张 ~20KB），不必等整套齐全才看见人。
   * 大厅进得比战斗早，`Preloader.avatar()` 可能还没跑过，所以这里不依赖预热；
   * 但 splash 已经把当前角色的 idle 头三帧预热进缓存，先同步吃掉它们，出场就一帧都不空
   * （`resources.load` 即使命中缓存回调仍是异步的，只靠它会晚一帧）。
   */
  private loadFrames(): void {
    const id = this.def.id;
    const seq = this.clip.seq;
    const warmed = Preloader.avatarFrames();
    if (warmed.size) {
      for (let i = 0; i < this.frameCount; i++) {
        const sf = warmed.get(charFramePath(id, seq, i));
        if (sf) this.frames[i] = sf;
      }
      if (this.shown < 0 && this.frames[0]) this.apply(0);
    }
    for (let i = 0; i < this.frameCount; i++) if (!this.frames[i]) this.loadOne(i);
  }

  /**
   * 组件是否还活着。异步回调里一律问它，别直接写 `this.node.isValid`。
   *
   * 为什么不能直接写：`selectHero()` 换人时会把整块 stage（连带这个组件）destroy 掉，
   * 而引擎在组件 destroy 的实现里会把 `_node` **置 null** —— 于是回调里拿到的是 null，
   * 读 `.isValid` 直接 `TypeError: Cannot read properties of null (reading 'isValid')`。
   * 帧图还在 `resources.load` 队列里，回调晚一步到，正好撞上。
   *
   * 为什么不用 `isValid(this.node)`：cc 的 `isValid()` 只判 `instanceof CCObject`，
   * 对 null 返回 **true**，包一层等于没包。必须显式判 `!this.node`。
   */
  private get nodeAlive(): boolean {
    return !!this.node && this.node.isValid;
  }

  private loadOne(i: number): void {
    const path = charFramePath(this.def.id, this.clip.seq, i);
    const put = (sf: SpriteFrame): void => {
      if (!this.nodeAlive) return;
      this.frames[i] = sf;
      // 首帧到位即出场；若当前没帧显示也立刻补上
      if (this.shown < 0) this.apply(this.nearest(0));
    };
    // 与 UIKit.sprite 一致的双路径兼容：图集子资源 `xx/spriteFrame` 或整张 png `xx`
    resources.load(`${path}/spriteFrame`, SpriteFrame, (err, sf) => {
      if (!err && sf) { put(sf); return; }
      resources.load(path, SpriteFrame, (err2, sf2) => { if (!err2 && sf2) put(sf2); });
    });
  }

  /** 从第 i 帧出发找最近的有效帧（先向后、再向前），缺帧时不会卡死在空白上 */
  private nearest(i: number): number {
    const n = this.frameCount;
    const k = ((i % n) + n) % n;
    if (this.frames[k]) return k;
    for (let d = 1; d < n; d++) {
      if (this.frames[(k + d) % n]) return (k + d) % n;
      if (this.frames[(k - d + n) % n]) return (k - d + n) % n;
    }
    return k;
  }

  /** 换帧：只在帧真的变化时写 spriteFrame（k 已定死，只更新 contentSize） */
  private apply(idx: number): void {
    const sf = this.frames[idx];
    if (!sf || !this.sprite) return;
    this.shown = idx;
    this.sprite.spriteFrame = sf;
    if (!this.sprite.enabled) this.sprite.enabled = true;

    // 首帧真的画上去了 → 通知外面「可以拆旧立绘了」。
    // 换人时旧的那位会在这一步之后才被销毁：中间那一小段（帧还没到）屏幕上仍是旧角色，
    // 而不是「石台上空一会儿」。
    if (!this.firstDone) {
      this.firstDone = true;
      const cb = this.onFirstFrame;
      this.onFirstFrame = null;
      cb?.();
    }

    const ut = this.node.getComponent(UITransform);
    if (!ut) return;
    // 尺寸：打包帧用注册表写死的画布宽高（rect 一旦进图集就变成图集坐标，不能信）；
    // 唐僧那种 trim 帧才被迫问 spriteFrame —— 他每帧的 bbox 尺寸都不一样。
    const c = this.clip;
    const w = c.w > 0 ? c.w : ((sf.rect && sf.rect.width) || 240);
    const h = c.h > 0 ? c.h : ((sf.rect && sf.rect.height) || 240);
    if (!(w > 1) || !(h > 1)) return;
    ut.setContentSize(w, h);

    // ── 消漂：位置补偿的量来自**实测表**，一个像素都不问 rect ──
    //
    // 原因（连踩两版）：唐僧的帧 trimType=auto，每帧 bbox 是按各自轮廓裁的，袍摆/锡杖一动
    // bbox 就左右摆（实测 bbox 中心：idle 差 2px、walk 4px、cast **14px**）。
    // 而人物本体在 240 画布里的质量中心全程只差 0.54px —— 说明**画没动，是 bbox 在动**。
    // 锚点钉在 bbox 底边中心，bbox 一摆，人就跟着摆，看着就是「一直在漂」。
    //
    // 想用 rect.x 反推偏心？不行：帧一旦被自动打进图集，rect.x/y 就变成**图集内绝对坐标**
    // （几百上千），拿它算出来的补偿会把人物甩出屏幕、每帧横跳（现场表现：人物不见了）。
    // 所以基准必须来自不依赖导入设置的实测表；三个徒弟的固定画布帧不需要这张表。
    // 逐帧补偿也要跟着横向收窄走：frameCenterDx 是画布内的像素偏移，
    // 画面被压窄 0.90 之后，同样的画布偏移落到屏幕上也要乘 0.90，否则补偿量会偏大 11%，
    // 唐僧这种 dxTable 差 14px 的序列会出现「对齐过头」的轻微右飘。
    this.frameDx = (c.dxTable ? frameCenterDx(c.seq, idx) : 0) * this.k * ART_SLIM_X;
    // x 用 ART_SLIM_X 收窄、y 保持等比 —— 和战场 `PlayerAvatar` 完全同一套比例。
    // 早先这里写的是 setScale(this.k, this.k)，大厅等比、战场收窄，同一个角色在大厅
    // 横向胖 11%，悟空的「偏胖」就是这 11% 造成的（他大头短身，一胖就显圆）。
    this.node.setScale(this.k * ART_SLIM_X, this.k, 1);
    this.place();
  }

  /**
   * 统一出口：帧补偿 + 手势偏移 + 脚底留白一起写，避免几处各写一遍。
   *
   * Y 一律只按 `clip.pad` 一次性抬起，**不做逐帧补偿**：唐僧 anchor 底边就是脚底
   * （pad=0）；三个徒弟的画布底边之下还有 8px 透明，抬 8k 之后脚底才回到 footY。
   * 补逐帧 Y 只会把 1px 的真实位移放大成肉眼可见的上下跳。
   */
  private place(): void {
    this.node.setPosition(
      this.baseX + this.frameDx + this.extraX,
      this.footY - this.clip.pad * this.k,
      0);
  }

  /**
   * 左右滑动手势的即时反馈：往滑动方向甩一下再回弹。
   * 手势本身由 LobbyView 判定（阈值 + 主方向），这里只负责手感。
   */
  nudge(px: number): void {
    this.extraX = px;
    this.place();
  }

  update(dt: number): void {
    // 手势偏移按指数衰减回 0（近似 0.22s 回位）
    if (this.extraX !== 0) {
      this.extraX *= Math.pow(0.0001, dt);
      if (Math.abs(this.extraX) < 0.4) this.extraX = 0;
      this.place();
    }
    if (!this.sprite || !this.sprite.enabled) return;
    // 只有一帧（其余还在路上）就不播，省掉无意义的取模与重绘
    if (this.loadedCount < 2) return;
    this.cursor = (this.cursor + dt * this.clipFps) % this.frameCount;
    const idx = this.nearest(Math.floor(this.cursor));
    if (idx !== this.shown) this.apply(idx);
  }
}
