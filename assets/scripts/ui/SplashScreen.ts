import {
  _decorator, Component, Node, UITransform, Graphics, Label, Sprite, SpriteFrame,
  UIOpacity, Color, resources, HorizontalTextAlignment, VerticalTextAlignment
} from 'cc';
import { Hex, StyleSet, Type, hexColor } from '../core/ThemeTokens';
import { LORE_TIPS, LoreTip } from '../core/LoreTips';
import { box, text, progressBar, ProgressHandle } from './UIKit';

const { ccclass } = _decorator;

/** 卡片与配图尺寸（设计像素），改这里就够，别在 build 里散落魔数 */
const CARD_W = 620;
const CARD_H = 700;
const PIC_W = 560;
const PIC_H = 300;
/** 正文每行字数：14 条文案实测都收在 3 行以内（最长 46 字），卡片底部不会顶到则数落款 */
const BODY_PER_LINE = 15;
/**
 * 中文禁则：这些符号不许出现在行首（会被折到上一行能放下的位置）。
 * 不做完整禁则（太复杂、收益低），只挡住最扎眼的几个 —— 尤其别让「。」独霸一行。
 */
const NO_LINE_START = '。，、；：？！）」』】…·—';


/** 过场至少停这么久：素材缓存命中时也别一闪而过，否则「有过渡」会变成「闪一下」 */
const MIN_SECONDS = 1.5;
/** 硬上限：任何一份资源卡住都不许把玩家关在过场里 */
const CAP_SECONDS = 8;
const FADE_SECONDS = 0.32;
/** 无人操作时每隔几秒自己换一条小知识 */
const TIP_SECONDS = 4.5;

/** 过场可调项：启动入口用默认值，进关卡时换副标题、把最短停留缩短 */
export interface SplashOptions {
  /** 匾额下的副标题，默认「一难一印　取经路远」；进关卡时放「第 N 难 · 场景名」 */
  sub?: string;
  /** 最短停留（秒） */
  minSeconds?: number;
  /** 硬上限（秒） */
  capSeconds?: number;
}

/** 进度条上的一格：一句话 + 一件真正在等的事 */
export interface SplashTask {
  /** 说清「在等什么」，不要写「加载中」这种废话 */
  label: string;
  run: () => Promise<unknown>;
  /** 这一项失败时补放的提示；空/缺省 = 静默兜底，不打扰玩家 */
  fail?: string;
}

/**
 * 过场（遮住第一帧，等素材齐了再放人进去）。
 *
 * 两处用它：
 *   · 启动 —— 盖住大厅半成品（`GameApp.onLoad` 里大厅是同步建的，首帧就在画）；
 *   · 进关卡 —— 盖住地形 / 掉落表 / 关卡 JSON 的等待，以及 BattleScene 首帧那几百条
 *     Graphics 指令的一次性构建。玩家点「启程」之后只看到一次翻页，而不是「大厅冻一下、
 *     然后突然变成战场」。
 *
 * 层级固定在 900（大厅 0 / 战斗 1 之下，弹窗 999 之上），所以它天然压住一切、又被 toast 压住。
 *
 * 内容：一叠「西游小知识」，图 + 文，一条条自己翻；轻点也能翻。
 * 配图优先用 `assets/resources/art/splash/` 里的真图（见 LoreTips 的 art 字段），
 * 没有就自绘一幅敦煌剪影 —— 零素材也能上线，不留白框。
 */
@ccclass('SplashScreen')
export class SplashScreen extends Component {
  private opacity!: UIOpacity;
  private bar: ProgressHandle | null = null;
  private stageLabel: Label | null = null;
  private tipTitle: Label | null = null;
  private tipBody: Label | null = null;
  private tipCount: Label | null = null;
  private picRoot: Node | null = null;
  private picGfx: Graphics | null = null;
  private picSprite: Sprite | null = null;

  private idx = 0;
  private elapsed = 0;
  private tipT = 0;
  private fading = false;
  private fadeT = 0;
  private readyToLeave = false;
  private closed = false;
  private built = false;
  private closedCbs: Array<() => void> = [];
  /** 真图能不能读到：null = 还没试过；false = 目录里没图，之后一律自绘，不再发 404 */
  private artOK: boolean | null = null;

  // 可调项：由 create() 在 onLoad 之前写进来（所以它们必须是普通字段，不能是常量）
  private subText = '一难一印　取经路远';
  private minSeconds = MIN_SECONDS;
  private capSeconds = CAP_SECONDS;

  /**
   * 建一张过场。
   *
   * 注意这里先把节点 active 关掉再挂组件：`addComponent` 会同步触发 onLoad，
   * 而 onLoad 里就要用 subText / minSeconds 建界面。先关后开，配置才来得及落到字段上。
   */
  static create(parent: Node, opts: SplashOptions = {}): SplashScreen {
    const n = new Node('Splash');
    n.active = false;
    n.setParent(parent);
    n.addComponent(UITransform).setContentSize(750, 1334);
    n.setSiblingIndex(900);          // 压住大厅(0)/战斗(1)，但让弹窗(999)与提示还能盖上来
    const sp = n.addComponent(SplashScreen);
    if (opts.sub) sp.subText = opts.sub;
    if (opts.minSeconds !== undefined) sp.minSeconds = opts.minSeconds;
    if (opts.capSeconds !== undefined) sp.capSeconds = opts.capSeconds;
    n.active = true;                 // 到这里才 onLoad → boot
    if (!sp.built) sp.boot();        // 兜底：万一宿主此时不在激活层级里，onLoad 会迟到
    return sp;
  }

  onLoad(): void {
    this.boot();
  }

  /** 建界面 + 首帧内容；幂等，onLoad 与 create() 谁先到都行 */
  private boot(): void {
    if (this.built) return;
    this.built = true;
    this.build();
    this.renderTip(0);
    this.setProgress(0, 0, '正在展开经卷…');
    // 轻点任意处换一则：等待时间归玩家自己支配
    this.node.on(Node.EventType.TOUCH_END, () => this.bump(), this);
  }

  onDestroy(): void {
    this.node.off(Node.EventType.TOUCH_END);
  }

  /* ——— 对外三个口子：报进度 / 可以走了 / 关掉之后干什么 ——— */

  /** 启动流程每完成一件事就报一次；total = 0 时不显示分数 */
  setProgress(done: number, total: number, label: string): void {
    if (this.bar) this.bar.set(total > 0 ? done / total : 0);
    if (this.stageLabel) {
      const dots = '·'.repeat(1 + (done % 3));
      this.stageLabel.string = total > 0 ? `${label}${dots}　${done}/${total}` : `${label}${dots}`;
    }
  }

  /**
   * 只改进度条下面那句话，不动比例。
   * 给「同一件事内部还要重试」用：比如素材第 2 轮重试、还差 3 张，
   * 这时候格子没走完，不该假装进度涨了。
   */
  setStage(text: string): void {
    if (this.stageLabel) this.stageLabel.string = text;
  }

  /** 启动流程跑完，允许离场（不会早于 MIN_SECONDS，也不会晚于 CAP_SECONDS） */
  finish(): void {
    this.readyToLeave = true;
  }

  /** 还活着吗：节点已销毁但组件引用还攥在启动流程手里时，别再去写 Label */
  get alive(): boolean {
    return !this.closed && !!this.node && this.node.isValid;
  }

  /** 淡出结束、节点销毁前回调（GameApp 用它把启动期间的兜底提示补放出来） */
  onClosed(fn: () => void): void {
    this.closedCbs.push(fn);
  }

  /**
   * 把一串任务跑完并推进进度条，全部落地后自动 `finish()`。
   * 返回失败项对应的提示文案（不会 reject —— 缺一份配置不该让进游戏这件事失败）。
   *
   * 注意它**不负责**「什么时候放人」：最短停留与硬上限由过场自己按 update(dt) 判，
   * 所以哪怕某个 Promise 永远不 resolve，玩家也关不死在过场里。
   */
  async runAll(tasks: SplashTask[]): Promise<string[]> {
    const fails: string[] = [];
    for (let i = 0; i < tasks.length; i++) {
      if (!this.alive) return fails;       // 已被硬上限撤掉，别再写已销毁的 Label
      const t = tasks[i];
      this.setProgress(i, tasks.length, t.label);
      try {
        await t.run();
      } catch (e) {
        if (t.fail) fails.push(t.fail);
      }
    }
    if (this.alive) {
      this.setProgress(tasks.length, tasks.length, '准备就绪');
      this.finish();
    }
    return fails;
  }

  /* ——— 时间：全部走游戏 dt，切后台自动停住 ——— */

  update(dt: number): void {
    if (this.closed || !this.node || !this.node.isValid) return;
    this.elapsed += dt;

    if (this.fading) {
      this.fadeT += dt;
      const k = Math.min(1, this.fadeT / FADE_SECONDS);
      if (this.opacity) this.opacity.opacity = Math.round(255 * (1 - k));
      if (k >= 1) this.teardown();
      return;
    }

    this.tipT += dt;
    if (this.tipT >= TIP_SECONDS) this.bump();

    const loaded = this.readyToLeave && this.elapsed >= this.minSeconds;
    if (loaded || this.elapsed >= this.capSeconds) this.beginFade();
  }

  private beginFade(): void {
    if (this.fading) return;
    this.fading = true;
    this.fadeT = 0;
  }

  private teardown(): void {
    if (this.closed) return;
    this.closed = true;
    const cbs = this.closedCbs.slice();
    this.closedCbs.length = 0;
    if (this.node && this.node.isValid) this.node.destroy();
    for (const fn of cbs) { try { fn(); } catch (e) { /* 补放提示失败不影响进游戏 */ } }
  }

  private bump(): void {
    if (this.fading) return;
    this.tipT = 0;
    this.idx = (this.idx + 1) % LORE_TIPS.length;
    this.renderTip(this.idx);
  }

  /* ——— 画面 ——— */

  private build(): void {
    const root = this.node;
    this.opacity = root.addComponent(UIOpacity);

    // 满屏墨青：这是唯一必须覆盖全部像素的一层，底下大厅露一丝都算失败
    const bg = new Node('Bg');
    bg.setParent(root);
    bg.addComponent(UITransform).setContentSize(750, 1334);
    const bgG = bg.addComponent(Graphics);
    bgG.fillColor = hexColor(Hex.ink);
    bgG.rect(-375, -667, 750, 1334);
    bgG.fill();

    // 泥金日轮：两道同心圆环，很淡，只用来把视线收到匾额与经卷之间。
    // 圆心上移到 520：太低会被经卷整块盖住，只剩左右两段弧漏出来，像一对括号。
    const halo = new Node('Halo');
    halo.setParent(root);
    halo.addComponent(UITransform).setContentSize(750, 1334);
    const hg = halo.addComponent(Graphics);
    hg.strokeColor = new Color(201, 162, 39, 52);
    hg.lineWidth = 2;
    hg.circle(0, 520, 300);
    hg.stroke();
    hg.strokeColor = new Color(201, 162, 39, 28);
    hg.circle(0, 520, 328);
    hg.stroke();

    // 顶部匾额
    const plaque = box(root, 'Plaque', 500, 96, 0, 556, StyleSet.plaque);
    text(plaque, 'Title', '西 游 记 · 八 十 一 难', Type.plaqueTitle, Hex.text, 0, 8, 470, 40);
    text(plaque, 'Sub', this.subText, Type.caption, '#756649', 0, -26, 470, 20);

    // 经卷卡片
    const card = box(root, 'Scroll', CARD_W, CARD_H, 0, 130, StyleSet.panel);

    const pic = new Node('Picture');
    pic.setParent(card);
    pic.addComponent(UITransform).setContentSize(PIC_W, PIC_H);
    pic.setPosition(0, 170, 0);
    this.picRoot = pic;
    this.picGfx = pic.addComponent(Graphics);

    const t = text(card, 'TipTitle', '', 20, Hex.cinnabarInk, 0, -30, 520, 28);
    t.horizontalAlign = HorizontalTextAlignment.CENTER;
    this.tipTitle = t;

    // 泥金短线：标题与正文之间的分隔
    const rule = new Node('Rule');
    rule.setParent(card);
    rule.addComponent(UITransform).setContentSize(160, 2);
    rule.setPosition(0, -54, 0);
    const rg = rule.addComponent(Graphics);
    rg.fillColor = hexColor(Hex.gold);
    rg.rect(-80, -1, 160, 2);
    rg.fill();

    // 正文块中心 -155、则数落款 -270：文案 2~4 行都不至于在卡片底部留下一大片空
    const b = this.bodyLabel(card, -155);
    this.tipBody = b;

    this.tipCount = text(card, 'TipCount', '', Type.caption, '#756649', 0, -270, 520, 22);

    // 进度：槽用旧绢色，填充用泥金（朱砂太跳，过场要安静）
    this.bar = progressBar(
      root, 'Loading', 520, 12, 0, -400,
      { fill: '#22383D', border: Hex.paper3, lineWidth: 1, radius: 6 },
      Hex.gold
    );
    this.bar.set(0);
    this.stageLabel = text(root, 'Stage', '', Type.caption, Hex.paper2, 0, -444, 620, 22);

    text(root, 'Foot', '八十一难 · 取经路上', Type.caption, Hex.paper3, 0, -560, 620, 20);
  }

  /**
   * 正文左对齐：经卷是竖排字的感觉，居中反而散。
   *
   * 锚点定成 (0, 0.5) 放在 x = -260，是为了把落点钉死：
   * Label 在 overflow=NONE 下，不同引擎版本可能「按文字实际宽度收缩」也可能「按 520×190 的框排版」，
   * 前者会把字块整体居中、后者从框左侧起排，两者能差半个字块。
   * 左沿锚定之后两种语义给出同一个结果，版式不会在真机上忽然挪位。
   */
  private bodyLabel(parent: Node, y: number): Label {
    const n = new Node('TipBody');
    n.setParent(parent);
    const box = n.addComponent(UITransform);
    box.setContentSize(520, 190);
    box.setAnchorPoint(0, 0.5);
    n.setPosition(-260, y, 0);
    const l = n.addComponent(Label);
    l.string = '';
    l.fontSize = 17;
    l.lineHeight = 32;
    l.color = hexColor(Hex.text);
    l.horizontalAlign = HorizontalTextAlignment.LEFT;
    l.verticalAlign = VerticalTextAlignment.CENTER;
    return l;
  }

  private renderTip(i: number): void {
    const tip: LoreTip = LORE_TIPS[i % LORE_TIPS.length];
    if (this.tipTitle) this.tipTitle.string = tip.title;
    if (this.tipBody) this.tipBody.string = this.fitBody(tip.body);
    if (this.tipCount) {
      this.tipCount.string = `第 ${i + 1} / ${LORE_TIPS.length} 则　·　轻点换一则`;
    }
    this.paintPicture(tip, i);
  }

  /**
   * 折行：一遍贪心，行首行尾同时做禁则，末行不留孤字。
   *
   * 为什么不直接用 UIKit.wrapCn 的硬折：15 字一刀切下去，标点经常被切到行首
   * （「」心」字。」这种），60 字里第 4 行只剩一个「。」就格外扎眼。
   * 这里三条规则，写死在下面，不再叠补丁：
   *   ① 每行不超过 BODY_PER_LINE 字；
   *   ② 行尾不收开引号/开括号（「『（【《 不能悬在行末）；
   *   ③ 行首不收标点（。，、；：？！）」… 一律吞进本行）；
   *   ④ 末行只剩 1~2 个字符就整行并回上一行 —— Label 宽 520 ≈ 30 字，多两个字不会溢出。
   */
  private fitBody(body: string): string {
    const OPEN = '「『（【《“‘';
    const lines: string[] = [];
    let i = 0;
    while (i < body.length) {
      let end = Math.min(body.length, i + BODY_PER_LINE);
      while (end < body.length && OPEN.indexOf(body.charAt(end - 1)) >= 0) end++;
      while (end < body.length && NO_LINE_START.indexOf(body.charAt(end)) >= 0) end++;
      lines.push(body.slice(i, end));
      i = end;
    }
    while (lines.length > 1 && lines[lines.length - 1].length <= 2) {
      lines[lines.length - 2] += lines.pop() as string;
    }
    return lines.join('\n');
  }


  /* ——— 配图：有真图用真图，没真图自绘敦煌剪影 ——— */

  private paintPicture(tip: LoreTip, i: number): void {
    if (this.picSprite && this.picSprite.isValid) {
      this.picSprite.node.destroy();
      this.picSprite = null;
    }
    if (!tip.art || this.artOK === false) { this.drawInk(this.picGfx, i); return; }
    // 先留白，图到了再盖上去；读不到就自绘，绝不留空框
    this.picGfx?.clear();
    this.loadArt(tip.art, sf => {
      if (!this.node || !this.node.isValid || !this.picRoot) return;
      this.artOK = true;
      this.picGfx?.clear();
      this.picSprite = this.makeSprite(this.picRoot, sf);
    }, () => {
      this.artOK = false;
      this.drawInk(this.picGfx, i);
    });
  }

  /** 兼容两种导出路径：`xx/spriteFrame`（图集子资源）与 `xx`（整张 png） */
  private loadArt(path: string, ok: (sf: SpriteFrame) => void, fail: () => void): void {
    resources.load(`${path}/spriteFrame`, SpriteFrame, (err, sf) => {
      if (!err && sf) { ok(sf); return; }
      resources.load(path, SpriteFrame, (e2, sf2) => {
        if (!e2 && sf2) ok(sf2); else fail();
      });
    });
  }

  /** 等比缩放塞进 PIC_W × PIC_H，不裁不拉伸 */
  private makeSprite(parent: Node, sf: SpriteFrame): Sprite {
    const n = new Node('Art');
    n.setParent(parent);
    const k = Math.min(PIC_W / Math.max(1, sf.width), PIC_H / Math.max(1, sf.height));
    n.addComponent(UITransform).setContentSize(sf.width * k, sf.height * k);
    n.setPosition(0, 0, 0);
    const s = n.addComponent(Sprite);
    s.sizeMode = Sprite.SizeMode.CUSTOM;
    s.spriteFrame = sf;
    return s;
  }

  /**
   * 自绘配图：石青底 + 泥金日轮 + 两重山影 + 三缕云纹。
   * `i` 只用来挪日轮与云的位置，让 14 则卡片彼此看得出差别，且同一条永远是同一幅。
   */
  private drawInk(g: Graphics | null, i: number): void {
    if (!g) return;
    const w = PIC_W, h = PIC_H, L = -w / 2, B = -h / 2;
    g.clear();

    g.fillColor = hexColor(Hex.ink2);
    g.rect(L, B, w, h);
    g.fill();

    const sx = L + 140 + (i % 3) * 76;
    const cy = B + 196 - (i % 2) * 22;
    g.fillColor = new Color(201, 162, 39, 52);
    g.circle(sx, cy, 76);
    g.fill();
    g.strokeColor = new Color(201, 162, 39, 130);
    g.lineWidth = 1.5;
    g.circle(sx, cy, 76);
    g.stroke();

    // 远山（石青）
    g.fillColor = hexColor(Hex.ink3);
    g.moveTo(L, B);
    g.lineTo(L, B + 96);
    g.bezierCurveTo(L + 120, B + 172, L + 210, B + 54, L + 300, B + 122);
    g.bezierCurveTo(L + 380, B + 186, L + 470, B + 76, L + w, B + 134);
    g.lineTo(L + w, B);
    g.close();
    g.fill();

    // 近山（墨）
    g.fillColor = hexColor(Hex.deep);
    g.moveTo(L, B);
    g.lineTo(L, B + 34);
    g.bezierCurveTo(L + 110, B + 122, L + 200, B + 18, L + 310, B + 72);
    g.bezierCurveTo(L + 400, B + 116, L + 480, B + 22, L + w, B + 48);
    g.lineTo(L + w, B);
    g.close();
    g.fill();

    // 云纹：三缕，越往上越淡
    for (let k = 0; k < 3; k++) {
      g.strokeColor = new Color(185, 168, 126, 104 - k * 26);
      g.lineWidth = 2;
      const y = B + 176 + k * 30;
      const x0 = L + 44 + k * 30;
      g.moveTo(x0, y);
      g.bezierCurveTo(x0 + 66, y + 20, x0 + 142, y - 16, x0 + 204, y + 6);
      g.stroke();
    }

    g.strokeColor = hexColor(Hex.gold);
    g.lineWidth = 2;
    g.rect(L + 1, B + 1, w - 2, h - 2);
    g.stroke();
  }
}
