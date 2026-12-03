import { _decorator, Component, EventTouch, Node, UITransform, Label, UIOpacity, Graphics, Color,
  Prefab, instantiate, resources } from 'cc';
import {
  Hex, StyleSet, Type, QualityKey, PanelStyle,
  slotStyle, LobbyHex, LobbyStyle, LobbyArt, hexColor
} from '../core/ThemeTokens';
import { box, text, tap, button, sprite, repaint, makePanel as makePanelUI } from './UIKit';
import { LobbyHero } from './LobbyHero';
import { LobbyBackdrop } from './LobbyBackdrop';
import { EmberField } from './EmberField';
import { LobbyRing } from './LobbyRing';
import { EventBus } from '../core/EventBus';
import {
  TrialSpec, findTrial, trialName, trialScene, holdSecondsOf
} from '../core/TrialConfig';
import { BattleEvents, BattleResult } from '../core/BattleTypes';
import { Progression } from '../core/Progression';
import { StoryBookStore } from '../story/StoryBookStore';
import { StoryBook } from './StoryBook';
import { AtelierPanel } from './AtelierPanel';
import { ReliquaryPanel } from './ReliquaryPanel';
import { ArtifactPanel } from './ArtifactPanel';
import { CHARACTERS, CharId, HeroSelect, charDef } from '../core/Characters';
import { Preloader } from '../core/Preload';

const { ccclass } = _decorator;

/**
 * 主角站位：脚底踩在底图祭坛台面中心（占屏 54%），显示高度 390（≈占屏 29.2%）。
 * 换算：y = 667 − 0.54 × 1334 ≈ −53；高度上限由圆点行 23.3% 反推，别再往上顶。
 */
const HERO_FOOT_Y = -40;
const HERO_HEIGHT = 383;
/** 滑动手势判定阈值（UI 像素） */
const SWIPE_MIN = 60;

/**
 * v57：大厅 UI 精确布局表 —— **设计坐标（750×1334，原点左上，取元素中心点）**。
 *
 * 量取方法（换参考图后重做，别再用旧数）：
 *   ① 参考图是 1050×1762，等比缩到 750 宽后画布高 1258（比本工程的 1334 矮 76）；
 *   ② 逐元素在 10px 网格上读 x1,y1,x2,y2；
 *   ③ y 一律按 1258→1334 的比例换算（y×1.0604），x 与宽度直接用 —— 因为参考图的
 *      横向比例和本工程一致（同一套素材、同宽画布），纵向只是可视高度不同；
 *   ④ 本表存设计坐标，`P()` 统一转 Cocos 中心坐标（x−375, 667−y），
 *      免得代码里到处出现 −285 / 590 这种看不出来源的数字。
 *
 * angle：正数 = 逆时针（与 `node.angle` 同向）。
 */
const L = {
  // ── 顶栏 ──
  seal:      { x:  99.0, y:  46.5, w:  89, h:  94 },
  title:     { x: 293.5, y:  15.5, w: 200, h:  30 },   // 19 号（参考图墨高 18/宽122）
  stats:     { x: 297,   y:  57.5, w: 240, h:  20 },   // 12 号（墨高 11/宽178）
  dotsTop:   { x: 666,   y:   8.0, w:  60, h:  22 },   // •••
  ringDot:   { x: 695,   y:   8.5, w:  22, h:  22 },   // ◎
  workshop:  { x: 509.5, y:  66.8, w: 207, h:  40, textX: -11.5 },
  // ── 章节 / 模式 ──
  chapter:   { x: 322.5, y: 122.5, w: 300, h:  88 },
  modeN:     { x: 241.5, y: 177.5, w: 116, h:  45, angle:  2 },
  modeE:     { x: 404,   y: 177.5, w: 116, h:  43, angle: -2 },
  dots:      { x0: 208,  y: 207.3, step: 30.7, d: 9 },
  // ── 左右翻页轮 + 侧栏（轮心/直径逐侧量，参考图两侧本就不对称：环带是斜的）──
  arrowL:    { x:  56.5, y: 360, w: 82, h: 82 },
  arrowR:    { x: 589,   y: 352, w: 82, h: 82 },
  leftTab:   { x:  56.5, y0: 450, step: 82, icon: 46, font: 15 },
  rightTab:  { x: 715,   y0: 452, step: 82, icon: 46, font: 15 },
  // ── 纸条（w/h 是目标纸片的视觉外框，纸片按原比例 contain 进框内）──
  // 「这一路」「踏破凌霄」原来落在 y740~810，正好被放大的条件卡整块盖住（一点都看不见）。
  // 上提到卡片顶边（698）之上，回到参考图里卡片正上方的位置。
  noteWest:  { x: 546,   y: 224.5, w: 108, h: 116, angle: -7 },
  notePath:  { x: 511,   y: 558.5, w:  78, h:  76, angle:  3 },
  noteTruth: { x: 618,   y: 564.5, w:  95, h:  88, angle:  4 },
  noteThis:  { x: 288,   y: 655,   w: 132, h:  77, angle:  2 },
  noteBreak: { x: 395,   y: 640,   w: 125, h: 100, angle: -4 },
  // ── 三张条件卡 ──
  // v62：三片纸改成**一张合成素材**（cardsTriple），整组只是一个 Sprite；
  // 下面三条不是卡片框，而是**每张卡上的文字块中心**，用来把标题/说明/进度贴到对应的纸面上。
  // 数值来源：在合成原图（1064×532）里量出每片纸的中心，减去画布中心后乘显示缩放
  // （438/1064=0.41165），y 取反 —— 所以纸动一下，这三条也得跟着改；
  // 真要频繁调，就在编辑器里拖 Group_Cards（卡片是整组一起动的，不会散）。
  // v62.1：整组与横幅一起右移 50 —— 原先压在屏幕中线左边（横幅中心 323.5，中线 375），
  // 参考图里横幅正对底部「启程」圆钮。这 50 是从参考图用同一套颜色阈值量出来的。
  cards:     { x: 376,   y: 820,   w: 450, h: 225 },
  card0:     { x: 228.0, y: 809.4, w: 144, h: 199, angle:  4.8 },
  card1:     { x: 374.7, y: 812.8, w: 144, h: 199, angle: -3.2 },
  card2:     { x: 521.5, y: 813.2, w: 144, h: 197, angle: -6.6 },
  // ── 出发与底栏 ──
  depart:    { x: 373.5, y: 1000,  w: 446, h: 150 },
  tabBar:    { x: 375,   y: 1200.5, w: 750, h: 267 },
  tabItem:   { x0: 72.5, step: 101.7, iconY: 1190, icon: 56, labelY: 1255, font: 18 }
};

/** 设计坐标（中心点，原点左上）→ Cocos 坐标（原点屏幕中心，y 向上） */
const PX = (x: number): number => x - 375;
const PY = (y: number): number => 667 - y;

/** 素材原始像素尺寸：图标/纸片一律按原比例 contain 进目标框，绝不拉伸 */
const NAT: Record<string, [number, number]> = {
  paper0: [348, 510], paper1: [356, 500], paper2: [351, 516],
  ic_fabao: [178, 154], ic_shitu: [175, 137], ic_cangjing: [182, 143],
  ic_jiebu: [186, 140], ic_tongdao: [191, 164], ic_shilian: [199, 173],
  ic_huodong: [150, 147], ic_xingnang: [205, 164], ic_shangcheng: [197, 145],
  ic_haoyou: [165, 142], ic_zaohua: [252, 175],
  card_gate: [800, 663], icon_relic: [880, 998], icon_companion: [558, 365],
  arrow_left: [730, 720], arrow_right: [721, 718],
  mode_normal: [1100, 406], mode_elite: [1106, 431],
  btn_depart: [1943, 781], btn_start: [1475, 1636],
  /** v62：三张卡合成图 / 火星光点 */
  cards_triple: [1064, 532], ember_dot: [64, 64]
};

/** 按原比例塞进 (boxW × boxH)：返回等比后的尺寸 */
function fit(path: string, boxW: number, boxH: number): [number, number] {
  const key = (path.split('/').pop() || '');
  const n = NAT[key];
  if (!n) return [boxW, boxH];
  const s = Math.min(boxW / n[0], boxH / n[1]);
  return [n[0] * s, n[1] * s];
}

/**
 * 角色名册 —— 直接引用 `core/Characters.ts` 的注册表。
 *
 * 以前这里手写一份 `[{key:'tangseng', name:'唐僧'}]`，注释写着「加悟空/八戒只需
 * 往这里追一条记录」；v6 起真加进来了，就不再维护第二份名单：帧数、画布、攻击模组、
 * 缩放基准全在注册表，大厅只负责「显示谁、选谁」。
 */
const ROSTER = CHARACTERS;

/**
 * 劫簿大厅：七区布局，纯代码构建，零美术资源依赖。
 * 所有面板/按钮/物品格子均取自 ThemeTokens，换皮时只改 StyleSet。
 */
@ccclass('LobbyView')
export class LobbyView extends Component {
  private spec: TrialSpec | null = null;
  private current = 1;
  private mode = '普通模式';
  private nameLabel!: Label;
  private chapterLabel!: Label;
  private currencyLabel!: Label;
  private dots: Node[] = [];
  private modeNormal!: Node;
  private modeElite!: Node;
  /** 当前选中的角色（ROSTER 下标）；真正初值在 onLoad 里按玩家档案同步 */
  private rosterIdx = 0;
  /** 大厅中央的主角舞台（换人时整棵重建） */
  private stage: Node | null = null;
  private hero: LobbyHero | null = null;
  /** 切换出战角色的转盘（大厅中央的金环） */
  private ring: LobbyRing | null = null;
  /** 舞台在 root 下的层级下标：换人重建时必须放回原位，否则会盖住章节牌与圆点 */
  private stageSibling = -1;
  /** 拨环提示只在本次会话弹一次，不要每次回大厅都糊一句 */
  private static ringHinted = false;
  private avatarGlyph: Label | null = null;
  private playerName: Label | null = null;
  private specHandler = (...args: unknown[]) => {
    this.spec = args[0] as TrialSpec;
    this.refresh();
  };

  /** 战斗结算回大厅：盖印成功自动翻到下一难 */
  private resultHandler = (...args: unknown[]) => {
    const r = args[0] as BattleResult;
    if (r && r.ok && this.current === r.id && this.current < 81) this.current++;
    this.refresh();
  };

  onLoad(): void {
    // v38f：以玩家档案里的出战角色为准，避免大厅与战斗读不同来源。
    this.rosterIdx = Math.max(0, ROSTER.findIndex(c => c.id === HeroSelect.id));
    EventBus.on('trial-spec-ready', this.specHandler);
    EventBus.on(BattleEvents.RESULT, this.resultHandler);
    this.build();
    this.refresh();
    this.applyPrefabLayout();

    // 把四位取经人的整段 idle 在后台排队预热。
    // 不做这一步的话，第一次划到某个还没下载过的角色，要现场拉 23 帧，
    // 就是用户说的「要等好几秒」。当前这位先热，其余按名册顺序错开 320ms 发，
    // 避免和大厅底图那 24 帧抢带宽。
    ROSTER.forEach((c, i) => {
      const delay = ((i - this.rosterIdx) + ROSTER.length) % ROSTER.length * 0.32;
      this.scheduleOnce(() => {
        Preloader.idle(c.id).catch(() => { /* 预热失败不致命，换人时还会再拉 */ });
      }, delay);
    });
    // 「拨环换人」是隐藏手势，得说一次。只在本次会话弹一次：
    // 每次回大厅都糊一句的话，玩家很快就当噪声无视了。
    if (!LobbyView.ringHinted) {
      LobbyView.ringHinted = true;
      this.scheduleOnce(() => this.toast('左右拨动金环 · 点击立绘 / 环两侧，也能换师徒'), 1.6);
    }
  }

  onDestroy(): void {
    EventBus.off('trial-spec-ready', this.specHandler);
    EventBus.off(BattleEvents.RESULT, this.resultHandler);
  }

  private build(): void {
    const root = this.node;

    // ——— 背景：暗黑火焰径向 + 山影剪影 + 火星 ———
    this.buildBackdrop(root);
    // 场景层（在 UI 之前建，才能被 UI 压住）：会转的金环 → 压暗层
    this.buildScene(root);

    /**
     * v56 大厅布局：按用户给的截图 1:1 还原**按钮与文字**，背景不动。
     * 所有交互回调保持原样，只换皮与位置。
     */

    // 1 顶部：印章 / 名号 / 香火功德 / 右上角 ··· 与 ◎ / 天工阁胶囊
    box(root, 'Avatar', L.seal.w, L.seal.h, PX(L.seal.x), PY(L.seal.y), LobbyStyle.avatar);
    this.avatarGlyph = text(root, 'AvatarGlyph', '悟', 42,
      LobbyHex.cinnabar, PX(L.seal.x), PY(L.seal.y) - 2, L.seal.w - 8);
    this.playerName = text(root, 'PlayerName', '齐天大圣 · 行者', 19,
      LobbyHex.goldL, PX(L.title.x), PY(L.title.y), L.title.w);
    this.currencyLabel = text(root, 'Currency', '', 12,
      LobbyHex.paperD, PX(L.stats.x), PY(L.stats.y), L.stats.w);
    text(root, 'Dots3', '•••', 22, LobbyHex.paper, PX(L.dotsTop.x), PY(L.dotsTop.y), L.dotsTop.w);
    text(root, 'RingDot', '◎', 18, LobbyHex.goldL, PX(L.ringDot.x), PY(L.ringDot.y), L.ringDot.w);

    // 右上天工阁入口
    const forge = box(root, 'Workshop', L.workshop.w, L.workshop.h,
      PX(L.workshop.x), PY(L.workshop.y), LobbyStyle.forge);
    text(forge, 'Label', '天工阁 · 造化炉', 14, LobbyHex.goldL, L.workshop.textX, 0, L.workshop.w - 24);
    tap(forge, () => this.openAtelier());

    // 左侧竖排：法器 / 师徒 / 藏经（截图带红点提示）
    const leftTabs: Array<[string, string, () => void]> = [
      ['法器', LobbyArt.uiIcons.fabao, () => this.openArtifacts()],
      ['师徒', LobbyArt.uiIcons.shitu, () => this.openRoster()],
      ['藏经', LobbyArt.uiIcons.cangjing, () => this.openReliquary()]
    ];
    leftTabs.forEach(([name, icon, fn], i) => {
      this.makeSideTab(root, 'LeftTab' + i, name, icon, L.leftTab, i, fn);
    });

    // 右侧竖排：劫簿 / 试炼 / 同道（截图带红点提示）
    const rightTabs: Array<[string, string, () => void]> = [
      ['劫簿', LobbyArt.uiIcons.jiebu, () => this.openJournal()],
      ['试炼', LobbyArt.uiIcons.shilian, () => this.toast('试炼场即将开放')],
      ['同道', LobbyArt.uiIcons.tongdao, () => this.toast('同道好友即将开放')]
    ];
    rightTabs.forEach(([name, icon, fn], i) => {
      this.makeSideTab(root, 'RightTab' + i, name, icon, L.rightTab, i, fn);
    });

    // ——— 中央主视觉 ———
    this.buildStage(root);

    // 顶部「第 1 章 金蝉遭贬」：使用原始卷轴素材（已去白底），不再用 Graphics 画红框。
    // 素材 2.53:1，参考横幅约 3.3:1 —— 压到 300×88，卷边保留，文字压在卷面中心。
    const chapter = sprite(root, 'ChapterTop', LobbyArt.uiBtn.chapterBanner,
      L.chapter.w, L.chapter.h, PX(L.chapter.x), PY(L.chapter.y));
    this.chapterLabel = text(root, 'ChapterText', '第 1 章', 25, '#f3d99a',
      PX(L.chapter.x - 81), PY(L.chapter.y), 130);
    this.nameLabel = text(root, 'Name', '', 25, '#f7dca0',
      PX(L.chapter.x + 52), PY(L.chapter.y), 170);

    // 模式切换：素材 2.71:1，按目标宽等比（121→高45 / 116→高43）
    this.modeNormal = sprite(root, 'ModeNormal', LobbyArt.uiBtn.modeNormal,
      L.modeN.w, L.modeN.h, PX(L.modeN.x), PY(L.modeN.y));
    this.modeElite = sprite(root, 'ModeElite', LobbyArt.uiBtn.modeElite,
      L.modeE.w, L.modeE.h, PX(L.modeE.x), PY(L.modeE.y));
    this.modeNormal.angle = L.modeN.angle;
    this.modeElite.angle = L.modeE.angle;
    tap(this.modeNormal, () => { this.mode = '普通模式'; this.refresh(); });
    tap(this.modeElite, () => { this.mode = '精英模式'; this.refresh(); });

    // 左右翻页轮：86×86
    const prev = sprite(root, 'Prev', LobbyArt.uiBtn.arrowLeft,
      L.arrowL.w, L.arrowL.h, PX(L.arrowL.x), PY(L.arrowL.y));
    const next = sprite(root, 'Next', LobbyArt.uiBtn.arrowRight,
      L.arrowR.w, L.arrowR.h, PX(L.arrowR.x), PY(L.arrowR.y));
    tap(prev, () => { this.current = this.current === 1 ? 81 : this.current - 1; this.refresh(); });
    tap(next, () => { this.current = this.current === 81 ? 1 : this.current + 1; this.refresh(); });

    // 五张手写纸条：恢复成平贴原始纸片 + 文字，不加卷边/投影/浮动效果
    this.makeNote(root, '西行\n不止于万里\n更在于心', L.noteWest, 2);
    this.makeNote(root, '一路西行\n皆是执念', L.notePath, 1);
    this.makeNote(root, '若见诸相非相\n即见如来', L.noteTruth, 0);
    this.makeNote(root, '这一路\n是取经，也是修心', L.noteThis, 1);
    this.makeNote(root, '踏破凌霄\n方成正果', L.noteBreak, 2);

    // 7 个圆点：首个 208，步距 30.7，y 207.3
    for (let i = 0; i < 7; i++) {
      const d = box(root, 'Dot' + i, L.dots.d, L.dots.d,
        PX(L.dots.x0 + i * L.dots.step), PY(L.dots.y), LobbyStyle.dotOff);
      this.dots.push(d);
      const idx = i;
      tap(d, () => { this.current = idx + 1; this.refresh(); });
    }

    // ——— 三张通关条件卡（v62：一整片合成素材）———
    // 建在纸条之后：卡片压住纸条下沿（和 v61 一致）。
    // 试过反过来让纸条压在卡片上（参考图是那样），但这一版卡片窄、纸条又正好落在
    // 「众生·同行」「造化·收集」两行标题上，字会被压掉一半 —— 宁可纸条被裁，不压字。
    const conds = new Node('Conditions');
    conds.setParent(root);
    conds.addComponent(UITransform).setContentSize(750, 400);
    conds.setPosition(0, 0, 0);
    this.makeCards(conds);

    // ——— 朱红「出发」横幅 ———
    // v62：建在条件卡**之后** —— 横幅要盖住三张卡的下沿（参考图里卡底是被横幅切掉的）
    const start = sprite(root, 'StartButton', LobbyArt.uiBtn.depart,
      L.depart.w, L.depart.h, PX(L.depart.x), PY(L.depart.y));
    // 素材自带「出发」二字，不再叠字
    this.makeDepartChevron(start);
    tap(start, () => this.openStart());

    // ——— 横幅上浮动的火光（粒子）———
    // 放在横幅之后建，火星才飘在横幅前面；区域比横幅左右各宽一点，火光才会"溢出"轮廓
    EmberField.create(root, {
      rect: { x: PX(375), y: PY(990), w: 620, h: 300 },
      count: 34,
      blooms: 3,
      opacity: 235
    });

    // ——— 底部导航：活动 / 行囊 / 队伍 / 启程 / 渡劫 / 商城 / 好友 ———
    // v60：底栏不再画深色底板 —— 整块黑框删掉，只留图标和文字，直接透出背景。
    const tabs: Array<[string, string]> = [
      ['活动', LobbyArt.uiIcons.huodong],
      ['行囊', LobbyArt.uiIcons.xingnang],
      ['队伍', LobbyArt.uiIcons.shitu],
      ['', LobbyArt.uiBtn.start],          // 中间启程圆钮，文字在素材里
      ['渡劫', LobbyArt.uiIcons.shilian],
      ['商城', LobbyArt.uiIcons.shangcheng],
      ['好友', LobbyArt.uiIcons.haoyou]
    ];
    tabs.forEach(([name, icon], i) => {
      const locked = i === 4;              // 渡劫未开放
      const isStart = i === 3;
      const t = new Node('Tab' + i);
      t.setParent(root);
      t.addComponent(UITransform).setContentSize(100, 200);
      t.setPosition(PX(L.tabItem.x0 + i * L.tabItem.step), PY(L.tabBar.y), 0);
      // 底栏元素用「设计 y 绝对值」定位：图标中心 1192，文字中心 1250
      const iconDy = PY(L.tabItem.iconY) - PY(L.tabBar.y);
      const labelDy = PY(L.tabItem.labelY) - PY(L.tabBar.y);
      const [iw, ih] = fit(icon, isStart ? 96 : L.tabItem.icon, isStart ? 106 : L.tabItem.icon);
      sprite(t, 'Icon', icon, iw, ih, 0, iconDy, locked ? 170 : 255);
      if (name) {
        text(t, 'Label', name, L.tabItem.font,
          locked ? LobbyHex.muted : LobbyHex.paperD, 0, labelDy, 100);
      }
      tap(t, () => {
        if (locked) { this.toast('渡劫玩法即将开放'); return; }
        if (name === '活动') { this.toast('活动中心即将开放'); return; }
        if (name === '行囊') { this.openArtifacts(); return; }
        if (name === '队伍') { this.openRoster(); return; }
        if (isStart) { this.openStart(); return; }
        if (name === '商城') { this.toast('商城即将开放'); return; }
        if (name === '好友') { this.toast('好友系统即将开放'); return; }
      });
    });
  }

  /**
   * v61：编辑器可视化布局。
   * `assets/resources/prefab/LobbyUI.prefab` 是上面这些 UI 节点的镜像，名字与层级一一对应。
   * 在 Cocos Creator 里打开这个 Prefab、直接拖拽节点改位置/尺寸/角度并保存，运行时这里会
   * 把 Prefab 里的 transform 套回真实节点 —— 不用改代码、不用重新编译。
   * 找不到 Prefab（例如还没导入）时静默跳过，继续用 L 表的兜底坐标。
   */
  private applyPrefabLayout(): void {
    resources.load('prefab/LobbyUI', Prefab, (err, prefab) => {
      if (err || !prefab || !this.node?.isValid) return;
      const mirror = instantiate(prefab);

      /** 真实节点按完整路径建索引：如 "Note/Paper"、"Cond破境·魔王/Title" */
      const realByPath: Record<string, Node[]> = {};
      const indexReal = (n: Node, path: string): void => {
        const p = path ? path + '/' + n.name : n.name;
        (realByPath[p] ??= []).push(n);
        n.children.forEach(c => indexReal(c, p));
      };
      this.node.children.forEach(c => indexReal(c, ''));

      /** 同一路径下可能有好几个同名兄弟（五张纸条都叫 Note），按遍历顺序依次配对 */
      const hit: Record<string, number> = {};

      /**
       * 递归遍历 Prefab。`__` 开头是参考层（底图/金环），整枝跳过。
       *
       * 坐标系的关键：`Group_*` 是编辑器的分组容器，**真实场景里不存在**，
       * 所以它必须被"烘焙"进它下面那层节点的局部变换里；而普通节点在 Prefab 和真实场景里
       * 是**同一套父子关系**，它的局部值原样写回去就行（父级的旋转/缩放交给引擎算）。
       *
       * 于是这里只维护一个「组累计变换」`gx/gy/gsx/gsy/ga`：
       *   · 遇到组：把组的变换乘进累计量，继续往下传；
       *   · 遇到普通节点：把累计量烘焙到它自己的局部值上写回，然后**把累计量清零**再往下 ——
       *     因为子节点的真实父级就是它，而它已经带上了组的变换，再烘一次就会重复。
       *
       * ⚠️ 三个坑，逐个踩过：
       * ① 节点名带路径前缀（"Group_Notes/Note/Paper"），**只取最后一段**当自己的名字。
       *    拿整串去拼路径永远是 "Group_Notes/Note/Paper"，而真实路径叫 "Note/Paper"，
       *    一个都配不上 —— 整张覆盖表静默失效（v62 修）。判「是不是组」同理。
       * ② 只减位置、不算父级旋转/缩放（v62.1 修）。以前写 `nx - px`，父级一旦有缩放，
       *    卡片上的 Title/Desc/Num 就会整片飞出去 —— 因为局部坐标得再除以父级缩放。
       * ③ 累计值直接当局部值写（v61d–v62）：层级 ≥ 2 的节点会被写成绝对坐标，字跑出卡片。
       */
      const apply = (src: Node, path: string,
                     gx: number, gy: number, gsx: number, gsy: number, ga: number): void => {
        const self = src.name.slice(src.name.lastIndexOf('/') + 1);
        if (self.startsWith('__')) return;
        const rad = ga * Math.PI / 180;
        const cs = Math.cos(rad);
        const sn = Math.sin(rad);
        // 把当前节点自己的局部位置按「组累计量」烘焙一次
        const lx = src.position.x * gsx;
        const ly = src.position.y * gsy;
        const wx = gx + lx * cs - ly * sn;
        const wy = gy + lx * sn + ly * cs;
        const wsx = gsx * src.scale.x;
        const wsy = gsy * src.scale.y;
        const wa = ga + src.angle;

        if (self.startsWith('Group_')) {
          // 组不进路径，变换只往下传
          src.children.forEach(c => apply(c, path, wx, wy, wsx, wsy, wa));
          return;
        }

        const childPath = path ? path + '/' + self : self;
        const candidates = realByPath[childPath];
        const k = hit[childPath] ?? 0;
        hit[childPath] = k + 1;
        const dst = candidates ? candidates[k] : undefined;
        if (dst) {
          dst.setPosition(wx, wy, 0);
          dst.angle = wa;
          dst.setScale(wsx, wsy, 1);
          // **不覆盖 contentSize**：图标的九宫/等比尺寸是代码里 fit() 按原图比例算的，
          // Prefab 里那串数字只够"在编辑器里看着差不多"，写回去就会把立绘/图标拉变形
          // （启程圆钮、纸条、卡片图标首当其冲）。要改大小请在编辑器里改 Scale。
        }
        // 子节点的真实父级就是自己 —— 组的变换已经烘进自己身上了，往下清零
        src.children.forEach(c => apply(c, childPath, 0, 0, 1, 1, 0));
      };
      // 从「零组变换」开始：顶层就是各组，组会把变换往下传
      mirror.children.forEach(c => apply(c, '', 0, 0, 1, 1, 0));
      mirror.destroy();
      this.refresh();
    });
  }

  /** 侧栏一档：图标（原比例）+ 文字，红点提示 */
  private makeSideTab(root: Node, nodeName: string, name: string, icon: string,
                      cfg: { x: number; y0: number; step: number; icon: number; font: number },
                      i: number, fn: () => void): void {
    const n = new Node(nodeName);
    n.setParent(root);
    n.addComponent(UITransform).setContentSize(cfg.icon + 4, cfg.icon + 34);
    n.setPosition(PX(cfg.x), PY(cfg.y0 + i * cfg.step), 0);
    const [iw, ih] = fit(icon, cfg.icon, cfg.icon);
    sprite(n, 'Icon', icon, iw, ih, 0, 9);
    text(n, 'Label', name, cfg.font, LobbyHex.goldL, 0, -cfg.icon / 2 - 3, cfg.icon + 16);
    tap(n, fn);
    box(n, 'Dot', 8, 8, cfg.icon / 2 - 6, cfg.icon / 2 - 2, LobbyStyle.dot).active = true;
  }

  /** 底图版背景：交给 LobbyBackdrop（静态底图 + 雾/光斑/火星/山体闪烁四层动效） */
  private buildBackdrop(root: Node): void {
    LobbyBackdrop.create(root);
  }

  /** 场景静态层：转动的金环 + 压在环上的顶/底压暗层。UI 在它们之后建，所以 UI 永远压在上面 */
  private buildScene(root: Node): void {
    // ① 金环。现在它同时是**切换出战角色的转盘**：环上一档 90°，一档一个人。
    //    档位变化回调里再重建大厅立绘 —— 回调只在吸附落定时触发，拖动途中不重建。
    this.ring = LobbyRing.create(root, {
      count: ROSTER.length,
      index: this.rosterIdx,
      onChange: i => this.selectHero(i)
    });
    // ② 压暗层必须在环**之后**：底图里的旧环是被压暗过的，新环要是压在压暗层下面，
    //    环顶（屏幕 9% 高处正是压暗最狠的地方，alpha≈0.56）会比周围亮一块。
    LobbyBackdrop.createShade(root);
  }

  /** 中央主视觉：站在祭坛顶面的出战角色 */
  private buildStage(root: Node): void {
    // 与战斗场景共用同一套 idle 序列，原地循环播放（不再是静态图标立绘）。
    // 脚底落在祭坛台面中心 54%（667 − 0.54×1334 ≈ −53），显示高度 390 ≈ 占屏 29.2%
    // （上限由圆点行 23.3% 反推：再高头顶就会顶到圆点）。
    //
    // 整块舞台（主角 + 滑动热区）装在一个容器里，换人时连容器一起换掉，
    // 免得热区越叠越多、或者旧节点残留吃手指。
    //
    // **换人不留空档**：旧 stage 不在这里直接 destroy，而是等新角色首帧真的画上去
    // 之后再拆（见下面 onFirstFrame）。否则会有几百毫秒「石台上一个人都没有」——
    // 用户说的「切换太慢」有一半是这段空白。新组件在首帧到之前 sprite 是不 enabled 的，
    // 所以两块同时存在也不会出现两个人。
    const oldStage = this.stage && this.stage.isValid ? this.stage : null;

    const stage = new Node('Stage');
    stage.setParent(root);
    // 新节点默认排在最上层，会压住章节牌 / 圆点 / 模式胶囊 —— 放回第一次建的那个位置
    if (this.stageSibling < 0) this.stageSibling = stage.getSiblingIndex();
    else stage.setSiblingIndex(this.stageSibling);
    this.stage = stage;

    const dropOld = (): void => {
      if (oldStage && oldStage.isValid) oldStage.destroy();
    };
    const hero = LobbyHero.create(
      stage, 'Hero', 0, HERO_FOOT_Y, HERO_HEIGHT, ROSTER[this.rosterIdx].id, dropOld
    );
    this.hero = hero;

    // 滑动热区：主角节点的 contentSize 就是**渲染尺寸**（Sprite 走 CUSTOM，
    // 每帧按画布宽高写），撑不大也撑不得；以前直接把触摸挂在主角身上，
    // 实际只有脚边约 100×100 能滑到。这里单独挂一块透明热区盖住整个人。
    const hit = new Node('HeroSwipe');
    hit.setParent(stage);
    const hut = hit.addComponent(UITransform);
    hut.setAnchorPoint(0.5, 0);
    hut.setContentSize(320, HERO_HEIGHT + 60);
    hit.setPosition(0, HERO_FOOT_Y - 30, 0);
    this.bindSwipe(hit);
  }

  /**
   * 立绘上的横向滑动 / 单击。
   *
   * · 滑动：水平位移 ≥ SWIPE_MIN 且横向分量大于纵向（避免和"上下翻页"抢手势）→ 换一位；
   * · **单击：换下一位**。以前这里只认滑动，玩家点立绘完全没反应（用户反馈
   *   「我点击没有效果」就是这个）—— 点击是最自然的第一动作，必须给它一个结果。
   * 两条路最终都走 `selectHero()`，由它统一落盘 + 重建 + 同步转盘。
   *
   * **让位规则**：按下的那一点如果落在金环的环带上，这一下归转盘，热区全程不参与。
   * 热区是 320×450 的透明矩形，和环带在屏幕中段重叠；Cocos 的触摸会穿透到下层，
   * 两边都收到事件的话，拨一下会同时触发「转盘进一档」和「点击换下一位」→ 一次跳两档。
   * 与其赌谁先收到事件，不如按几何位置定死归属：点在环带上 = 拨环，点在人物身上 = 点人物。
   */
  private bindSwipe(area: Node): void {
    const node = area;
    let sx = 0;
    let sy = 0;
    /** 这一串触摸是否由立绘接管（按下时点在人物身上） */
    let armed = false;
    node.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
      // 按在环带上：让位给转盘，而且这一整串手指动作都不再理会
      armed = !this.ring?.claims(e);
      if (!armed) return;
      const p = e.getUILocation();
      sx = p.x;
      sy = p.y;
    });
    node.on(Node.EventType.TOUCH_END, (e: EventTouch) => {
      if (!armed || !node.isValid) return;
      armed = false;
      const p = e.getUILocation();
      const dx = p.x - sx;
      const dy = p.y - sy;
      const n = ROSTER.length;
      if (n <= 1) {
        this.toast(`切换角色 · 目前只有「${ROSTER[0].name}」`);
        return;
      }
      if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy)) {
        // 没构成滑动：当成点击，换下一位
        if (Math.hypot(dx, dy) < SWIPE_MIN) this.selectHero(this.rosterIdx + 1);
        return;
      }
      this.selectHero(this.rosterIdx + (dx < 0 ? 1 : -1));   // 左滑 → 下一位
    });
    node.on(Node.EventType.TOUCH_CANCEL, () => { armed = false; });
  }

  /**
   * 换出战角色：唯一入口（拨环、点立绘、师徒面板都走这里）。
   *
   * 做四件事，少一件就会出问题：
   *   ① 落盘 `HeroSelect` —— 战斗场景读的是它；
   *   ② 预热门人物 idle 首帧 —— 否则进关时 PlayerAvatar 拿不到同帧可用的图，会先空一帧；
   *   ③ 重建大厅立绘 —— 不同角色的帧数/画布都不一样，热切容易半旧半新；
   *   ④ 同步转盘档位 —— 否则下次拨环会从错位的角度开始。
   */
  private selectHero(i: number): void {
    const n = ROSTER.length;
    if (n <= 0) return;
    const k = ((i % n) + n) % n;
    if (k === this.rosterIdx) return;
    // 往哪个方向换的（1 = 下一位）：新人从滑动那侧甩进来，手感才对
    const step = ((k - this.rosterIdx) % n + n) % n === 1 ? 1 : -1;
    this.rosterIdx = k;
    const picked = ROSTER[k];
    HeroSelect.set(picked.id);
    // 整段 idle 预热（不只是头三帧）：换人时 LobbyHero 重建要 23 帧，
    // 只热三帧的话剩下 20 帧还得现场拉，「切换慢」就是这么来的。
    Preloader.idle(picked.id).catch(() => { /* 预热失败不影响进关，那边会异步补 */ });
    this.buildStage(this.node);
    // 转盘要是被立绘/面板触发的，得跟着转过去（setIndex 不会再回调，避免打乒乓）
    this.ring?.setIndex(k);
    this.hero?.nudge(step * -26);                  // 新人甩进画面，给一下手感
    this.refresh();
    this.toast(`出战 · ${picked.name}`);
  }

  /**
   * v57：纸条 = **原始纸片素材** + 文案，按原比例 contain 进目标框。
   * 不再用 Graphics 画纯色矩形替换纸片；也不把纸片拉成目标框的宽高比
   * （纸片原比例 ≈ 0.69，目标框可能是方的，硬拉就会把缺口和卷边压扁）。
   */
  /** 平贴原始纸片 + Label，不加任何卷边/投影/浮动效果。 */
  private makeNote(parent: Node, msg: string,
                   cfg: { x: number; y: number; w: number; h: number; angle?: number }, paperIdx: number): void {
    const n = new Node('Note');
    n.setParent(parent);
    n.addComponent(UITransform).setContentSize(cfg.w, cfg.h);
    n.setPosition(PX(cfg.x), PY(cfg.y), 0);
    n.angle = cfg.angle ?? 0;
    const path = [LobbyArt.uiBtn.paper0, LobbyArt.uiBtn.paper1, LobbyArt.uiBtn.paper2][paperIdx % 3];
    const key = (path.split('/').pop() || '');
    const nat = NAT[key] ?? [cfg.w, cfg.h];
    const sc = Math.min(cfg.w / nat[0], (cfg.h * 1.45) / nat[1]);
    const pw = nat[0] * sc;
    const ph = nat[1] * sc;
    sprite(n, 'Paper', path, pw, ph, 0, 0);
    const lab = text(n, 'L', msg, 13, '#4a3018', 0, 0, pw - 6, ph - 8);
    lab.lineHeight = 17;
  }

  /**
   * v62：三张通关条件卡 = **一整片合成素材**（`cardsTriple`）+ 三组文字。
   *
   * 为什么不拆成三个 Sprite：用户给的图里三片纸的倾斜（+4.8° / −3.2° / −6.6°）、
   * 缺口、互相叠压的手指印都是**画进图里的**，拆开就得给每片单独补角度和错位，
   * 补出来的永远差一点。这里只贴一次图，字按图里纸面的位置摆上去。
   *
   * 三段文字各自是一个 `Cond*` 节点（Title / Desc / Num / Icon 四个子节点），
   * 名字和 v61 一致 —— Prefab 里按 `Cond破境·魔王/Title` 这种路径配对，别改名。
   * Num 就是参考图里的进度数字 `(0/1)`，`refresh()` 不再往里写字。
   */
  private makeCards(parent: Node): void {
    const c = L.cards;
    sprite(parent, 'Cards', LobbyArt.uiBtn.cardsTriple, c.w, c.h, PX(c.x), PY(c.y));

    const rows: Array<[string, string, string, string, typeof L.card0]> = [
      ['破境·魔王', '击败魔王', '(0/1)', LobbyArt.uiBtn.cardGate, L.card0],
      ['众生·同行', '完成3次助战', '(1/3)', LobbyArt.uiBtn.cardCompanion, L.card1],
      ['造化·收集', '收集50点灵气', '(12/50)', LobbyArt.uiBtn.cardRelic, L.card2]
    ];
    for (const [title, caption, progress, icon, cfg] of rows) {
      this.makeCardText(parent, title, caption, progress, icon, cfg);
    }
  }

  /** 一张卡上的文字层：标题 / 说明 / 进度 / 图标，坐标相对纸面中心 */
  private makeCardText(parent: Node, title: string, caption: string, progress: string,
                       icon: string, cfg: { x: number; y: number; w: number; h: number; angle?: number }): void {
    const c = new Node('Cond' + title);
    c.setParent(parent);
    c.addComponent(UITransform).setContentSize(cfg.w, cfg.h);
    c.setPosition(PX(cfg.x), PY(cfg.y), 0);
    c.angle = cfg.angle ?? 0;
    const tw = cfg.w - 6;
    text(c, 'Title', title, 19, '#3a2610', 0, cfg.h / 2 - 30, tw);
    text(c, 'Desc', caption, 13, '#6b4a20', 0, cfg.h / 2 - 56, tw);
    text(c, 'Num', progress, 13, '#8a6a3a', 0, cfg.h / 2 - 78, tw);
    // 图标：底边对齐纸面下部，宽度不超过纸面可用宽
    const [iw, ih] = fit(icon, cfg.w - 34, 74);
    sprite(c, 'Icon', icon, iw, ih, 0, -cfg.h / 2 + 12 + ih / 2);
  }

  /**
   * 横幅右端的金色 › 箭头。
   *
   * `btn_depart.png` 上只画了「出发」两个字，参考图里二字右边还有一个金色箭头 ——
   * 与其再切一张图（多一份导入 + 多一次缩放误差），不如用 Graphics 画两笔：
   * 圆头圆角描边，位置/粗细都跟横幅尺寸成比例，换尺寸也不用重做素材。
   * 位置按参考图量的：箭头中心在横幅宽度的 +35.7% 处、竖直略高于中线，
   * 高度约横幅的 31%（≈46），笔画粗细约横幅宽的 2.2%。
   */
  private makeDepartChevron(parent: Node): void {
    const w = L.depart.w;
    const n = new Node('Chevron');
    n.setParent(parent);
    n.addComponent(UITransform).setContentSize(46, 52);
    n.setPosition(w * 0.357, 2, 0);
    const g = n.addComponent(Graphics);
    g.lineWidth = 11;
    g.strokeColor = new Color(245, 212, 144, 255);
    g.lineCap = Graphics.LineCap.ROUND;
    g.lineJoin = Graphics.LineJoin.ROUND;
    g.moveTo(-11, 20);
    g.lineTo(11, 0);
    g.lineTo(-11, -20);
    g.stroke();
  }

  private refresh(): void {
    this.chapterLabel.string = `第 ${Math.floor((this.current - 1) / 9) + 1} 章`;
    this.nameLabel.string = trialName(this.current, this.spec);
    // 出战角色：头像单字与称号跟着换人走（顶栏那块印章以前写死「唐 / 取经人 · 玄奘」）
    const who = charDef(ROSTER[this.rosterIdx].id);
    if (this.avatarGlyph) this.avatarGlyph.string = who.glyph;
    if (this.playerName) this.playerName.string = who.title;
    // 7 点分页：按当前难在 7 点环内高亮
    const active = (this.current - 1) % this.dots.length;
    this.dots.forEach((d, i) => repaint(d, 12, 12, i === active ? LobbyStyle.dot : LobbyStyle.dotOff));
    // 模式按钮选中态：素材本身带字，用透明度区分（未选中压暗）
    // 目标图里两个模式按钮都清晰可见：选中全亮、未选中略暗但不能看不见
    (this.modeNormal.getComponent(UIOpacity) ?? this.modeNormal.addComponent(UIOpacity)).opacity =
      this.mode === '普通模式' ? 255 : 205;
    (this.modeElite.getComponent(UIOpacity) ?? this.modeElite.addComponent(UIOpacity)).opacity =
      this.mode === '精英模式' ? 255 : 205;
    // ⚠️ 别往 `Cond破境·魔王/Num` 里写东西。
    // v56 这行曾经把 Num 改成「坚守 Ns」（那时卡片还没进度数字），v62 换成合成素材后
    // Num 的语义已经变成「进度 (0/1)」——继续写就把参考图上的 (0/1) 顶掉了，
    // 实机看到第一张卡多出一行「坚守 20s」、进度数字消失。
    // 坚守秒数在开始面板里本来就有（openStart → 827 行），卡片上不需要再报一遍。
    const p = Progression.data;
    this.currencyLabel.string = `香火 56/50　功德 ${p.coin}　已盖印 ${p.sealed.length}/81`;
  }

  /** 右下角书本：轮回手册（碎片墙 + 八十一难总表） */
  private openStory(): void {
    if (!StoryBookStore.ready) { this.toast('经卷尚未装帧，稍候再翻'); return; }
    const p = new StoryBook(this.node, this.current);
    EventBus.emit('ui:open', p.node);
  }

  /** 天工阁 · 造化炉：搜索点掉落表管理台 */
  private openAtelier(): void {
    const p = new AtelierPanel(this.node, this.current);
    EventBus.emit('ui:open', p.node);
  }

  /** 法器：法宝图鉴 + 升星 / 披挂 */
  private openArtifacts(): void {
    const p = new ArtifactPanel(this.node);
    EventBus.emit('ui:open', p.node);
  }

  /** 藏经阁：乾坤袋 / 披挂 / 符箓 */
  private openReliquary(): void {
    const p = new ReliquaryPanel(this.node);
    EventBus.emit('ui:open', p.node);
  }

  /** 左下劫簿：81 印盖印进度 */
  private openJournal(): void {
    const p = this.makePanel('劫簿', '八十一难 · 一难一印');
    const sealed = Progression.data.sealed;
    text(p, 'SealCount', `已盖 ${sealed.length} / 81 印`, 22, Hex.cinnabar, 0, 190, 500, 44);
    const lines: string[] = [];
    for (let c = 1; c <= 9; c++) {
      const got = sealed.filter(id => Math.floor((id - 1) / 9) + 1 === c).length;
      lines.push(`第 ${c} 章　${'■'.repeat(got)}${'□'.repeat(9 - got)}　${got}/9`);
    }
    text(p, 'Seals', lines.join('\n'), 15, Hex.text, 0, 20, 500, 280);
    this.makeButton(p, '合上劫簿', 0, -250, 250, StyleSet.buttonSecondary, Hex.text,
      () => EventBus.emit('ui:close'));
    EventBus.emit('ui:open', p);
  }

  /** 顶栏/名册等处的「当前出战」高亮：靠重绘卡片描边实现，不重建面板（避免闪一下） */
  private rosterCards: Node[] = [];

  /**
   * 师徒名册：四位取经人，点一张换一出战。
   *
   * 为什么要有这个面板：中央立绘的左右滑动是「藏起来的手势」，玩家不会自己发现；
   * 底部「师徒」页签本来只弹一句「切换到师徒」，正好补成真正的入口。
   * 选中的角色写进 `HeroSelect`，战斗场景与大厅立绘读的是同一处。
   */
  private openRoster(): void {
    const p = this.makePanel('师徒', '四位取经人 · 择一出战');
    this.rosterCards = [];
    const cw = 250, ch = 150;
    ROSTER.forEach((c, i) => {
      const x = i % 2 === 0 ? -cw / 2 - 10 : cw / 2 + 10;
      const y = i < 2 ? 120 : -70;
      const card = box(p, 'Card' + c.id, cw, ch, x, y,
        i === this.rosterIdx ? StyleSet.buttonSecondary : StyleSet.buttonGhost);
      text(card, 'Glyph', c.glyph, 40, c.color, -78, 24, 70);
      text(card, 'Name', c.name, 22, Hex.text, 24, 30, 170);
      text(card, 'Title', c.title, 12, '#756649', 24, 2, 170);
      text(card, 'State', i === this.rosterIdx ? '出战中' : '点选出战', 14,
        i === this.rosterIdx ? Hex.jade : '#8a7a5a', 24, -30, 170);
      tap(card, () => this.pickHero(c.id));
      this.rosterCards.push(card);
    });
    this.makeButton(p, '合上', 0, -250, 250, StyleSet.buttonGhost, Hex.paper,
      () => EventBus.emit('ui:close'));
    EventBus.emit('ui:open', p);
  }

  /** 名册里点选一位：走统一的 selectHero（会自动同步转盘档位），再重绘卡片状态 */
  private pickHero(id: CharId): void {
    const i = ROSTER.findIndex(c => c.id === id);
    if (i < 0 || i === this.rosterIdx) return;
    this.selectHero(i);
    // 卡片状态就地重绘（关掉重开会让面板闪一下）
    this.rosterCards.forEach((card, k) => {
      const on = k === i;
      repaint(card, 250, 150, on ? StyleSet.buttonSecondary : StyleSet.buttonGhost);
      const st = card.getChildByName('State')?.getComponent(Label);
      if (st) {
        st.string = on ? '出战中' : '点选出战';
        st.color = hexColor(on ? Hex.jade : '#8a7a5a');
      }
    });
  }

  private toast(msg: string): void {
    EventBus.emit('ui:toast', msg);
  }

  private makePanel(title: string, sub: string): Node {
    return makePanelUI(this.node, title, sub, 620, 760, () => EventBus.emit('ui:close'));
  }

  private makeButton(
    parent: Node, label: string, x: number, y: number,
    w: number, style: PanelStyle, color: string, fn: () => void
  ): void {
    button(parent, 'Btn' + label, label, x, y, w, 68, style, color, fn);
  }

  private makeSlot(parent: Node, glyph: string, caption: string, q: QualityKey, x: number, y: number): void {
    const s = box(parent, 'Slot' + caption, 120, 120, x, y, slotStyle(q));
    text(s, 'Glyph', glyph, 34, Hex.ink2, 0, 14, 110);
    text(s, 'Caption', caption, 13, '#6B5C3E', 0, -30, 110);
  }

  private openSeven(): void {
    const p = this.makePanel('七日劫难', '连签七牒，可得佛门信物');
    const items: Array<[string, string, QualityKey]> = [
      ['符', '200 功德', 'common'], ['钵', '1 劫印', 'spirit'],
      ['珠', '5 香火', 'common'], ['卷', '200 功德', 'common'],
      ['印', '30 劫印', 'common'], ['灯', '200 功德', 'spirit'],
      ['铃', '灵品法器', 'treasure'], ['牒', '第 8 日', 'common']
    ];
    items.forEach((it, i) => {
      const col = i % 4, row = Math.floor(i / 4);
      this.makeSlot(p, it[0], it[1], it[2], -192 + col * 128, 130 - row * 140);
    });
    this.makeButton(p, '签今日之牒', -145, -210, 250, StyleSet.buttonSecondary, Hex.text, () => {
      EventBus.emit('ui:close'); this.toast('已领取，记得连签');
    });
    this.makeButton(p, '稍后再来', 145, -210, 250, StyleSet.buttonGhost, Hex.paper, () => EventBus.emit('ui:close'));
    text(p, 'Hint', '点击空白处关闭', Type.caption, '#756649', 0, -300, 400);
    EventBus.emit('ui:open', p);
  }

  private openStart(): void {
    const t = findTrial(this.current, this.spec);
    const p = this.makePanel(
      `启程 · 第 ${this.current} 难`,
      `${trialScene(this.current, this.spec)}　｜　消耗香火 5`
    );
    const body = t
      ? [`一、${t.objectives.join(' · ')}`, `二、${t.task}`, `三、${t.extract}`]
      : ['一、剧情必需物待配置', '二、剧情动作待配置', `三、坚守 ${holdSecondsOf(this.current, this.spec)} 秒撤离`];
    text(p, 'Body', body.join('\n'), 19, Hex.text, 0, 90, 540, 200);
    this.makeButton(p, '启程', -145, -180, 250, StyleSet.buttonSecondary, Hex.text, () => {
      EventBus.emit('ui:close');
      EventBus.emit(BattleEvents.START, this.current);
    });
    this.makeButton(p, '再看看', 145, -180, 250, StyleSet.buttonGhost, Hex.paper, () => EventBus.emit('ui:close'));
    EventBus.emit('ui:open', p);
  }
}
