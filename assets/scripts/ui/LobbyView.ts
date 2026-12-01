import { _decorator, Component, EventTouch, Node, UITransform, Label, UIOpacity, Graphics, Color } from 'cc';
import {
  Hex, StyleSet, Type, QualityKey, PanelStyle,
  slotStyle, LobbyHex, LobbyStyle, LobbyArt, hexColor
} from '../core/ThemeTokens';
import { box, text, tap, button, sprite, repaint, makePanel as makePanelUI } from './UIKit';
import { LobbyHero } from './LobbyHero';
import { LobbyBackdrop } from './LobbyBackdrop';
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
const HERO_FOOT_Y = -53;
const HERO_HEIGHT = 390;
/** 滑动手势判定阈值（UI 像素） */
const SWIPE_MIN = 60;

/**
 * v56b：大厅 UI 精确布局表（设计像素 750×1334，原点左上）。
 * 数值由目标截图 1080×1920 等比缩放到 750×1334 后逐元素量取，
 * 再转为 Cocos 中心坐标（x-375, 667-y）。**不要目测改这些数**。
 */
const L = {
  seal:      { x: -285, y: 590, w: 92,  h: 102 },
  title:     { x: -120, y: 614, w: 190, h: 34  },
  stats:     { x:  -90, y: 575, w: 250, h: 25  },
  capsule:   { x:  300, y: 620, w: 110, h: 35  },
  workshop:  { x:  128, y: 565, w: 205, h: 36  },
  chapter:   { x:  -60, y: 513, w: 300, h: 52  },
  // 模式：目标宽123，素材内容比例≈2.71 → 高≈45；箭头接近1:1
  modeN:     { x: -144, y: 461, w: 123, h: 45  },
  modeE:     { x:   24, y: 461, w: 123, h: 47  },
  dots:      { x:  -60, y: 428, w: 230, h: 10  },
  arrowL:    { x: -328, y: 410, w:  85, h: 84  },
  arrowR:    { x:  208, y: 410, w:  85, h: 84  },
  // 侧栏：截图只有文字（图标融在底图里），这里用抠好的图标 + 文字
  leftTab:   { x: -325, y0: 355, step: 95, icon: 46, labelH: 24 },
  rightTab:  { x:  325, y0: 355, step: 95, icon: 46, labelH: 24 },
  // 纸条：位置/尺寸/倾斜角按目标图逐张量取（angle 正数=逆时针，Cocos node.angle 同向）
  noteWest:  { x:  168, y: 417, w: 112, h: 82,  angle: -4 },
  // 这两张在角色腰侧：设计 y≈570 → Cocos y≈97
  notePath:  { x:  132, y:  97, w:  82, h: 58,  angle:  4 },
  noteTruth: { x:  238, y:  92, w:  92, h: 56,  angle:  8 },
  // 「这一路 / 踏破凌霄」在角色脚下石台处（设计 y≈775/758 → Cocos y≈-108/-91）
  noteThis:  { x:  -75, y:-108, w: 172, h: 56,  angle: -3 },
  noteBreak: { x:   40, y: -91, w: 128, h: 74,  angle:  3 },
  // 三张卡：目标图里第一张左倾、第二张略右倾、第三张右倾
  // 设计 y≈900/885/890 → Cocos y≈-233/-218/-223
  card0:     { x: -246, y:-233, w: 152, h: 186, angle: -8 },
  card1:     { x:  -55, y:-218, w: 152, h: 186, angle: -2 },
  card2:     { x:  136, y:-223, w: 152, h: 186, angle:  7 },
  // 出发按钮：目标截图宽约450，素材内容比例 1943:781≈2.49 → 高=450/2.49≈181
  // 设计 y≈1030 → Cocos y≈-363
  depart:    { x:  -60, y:-363, w: 450, h: 181 },
  cost:      { x:  253, y:-432, w: 145, h: 35  },
  tabBar:    { x:    0, y:-525, w: 750, h: 284 },
  tabStep:   { x0: -315, x1: 315, n: 7 }
};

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

    // 1 顶部：按 v56b 量取的精确坐标
    box(root, 'Avatar', L.seal.w, L.seal.h, L.seal.x, L.seal.y, LobbyStyle.avatar);
    this.avatarGlyph = text(root, 'AvatarGlyph', '悟', Type.plaqueTitle + 16,
      LobbyHex.cinnabar, L.seal.x, L.seal.y + 2, L.seal.w - 8);
    this.playerName = text(root, 'PlayerName', '齐天大圣 · 行者', Type.body + 4,
      LobbyHex.goldL, L.title.x + 30, L.title.y, L.title.w);
    this.currencyLabel = text(root, 'Currency', '', Type.caption,
      LobbyHex.paperD, L.stats.x + 5, L.stats.y, L.stats.w);
    text(root, 'Capsule', '•••　◎', Type.body, LobbyHex.paper,
      L.capsule.x, L.capsule.y, L.capsule.w);

    // 右上天工阁入口
    const forge = box(root, 'Workshop', L.workshop.w, L.workshop.h,
      L.workshop.x, L.workshop.y, LobbyStyle.forge);
    text(forge, 'Label', '天工阁 · 造化炉', 14, LobbyHex.goldL, -12, 0, L.workshop.w - 20);
    tap(forge, () => this.openAtelier());

    // 左侧竖排：法器 / 师徒 / 藏经（截图带红点提示）
    const leftTabs: Array<[string, string, () => void]> = [
      ['法器', LobbyArt.uiIcons.fabao, () => this.openArtifacts()],
      ['师徒', LobbyArt.uiIcons.shitu, () => this.openRoster()],
      ['藏经', LobbyArt.uiIcons.cangjing, () => this.openReliquary()]
    ];
    leftTabs.forEach(([name, icon, fn], i) => {
      const n = new Node('LeftTab' + i);
      n.setParent(root);
      n.addComponent(UITransform).setContentSize(L.leftTab.icon, L.leftTab.icon + L.leftTab.labelH);
      n.setPosition(L.leftTab.x, L.leftTab.y0 - i * L.leftTab.step, 0);
      sprite(n, 'Icon', icon, L.leftTab.icon, L.leftTab.icon, 0, 10);
      text(n, 'Label', name, 15, LobbyHex.goldL, 0, -L.leftTab.icon / 2 + 2, L.leftTab.icon + 8);
      tap(n, fn);
      box(n, 'Dot', 8, 8, L.leftTab.icon / 2 - 4, L.leftTab.icon / 2 - 2, LobbyStyle.dot).active = true;
    });

    // 右侧竖排：劫簿 / 试炼 / 同道（截图带红点提示）
    const rightTabs: Array<[string, string, () => void]> = [
      ['劫簿', LobbyArt.uiIcons.jiebu, () => this.openJournal()],
      ['试炼', LobbyArt.uiIcons.shilian, () => this.toast('试炼场即将开放')],
      ['同道', LobbyArt.uiIcons.tongdao, () => this.toast('同道好友即将开放')]
    ];
    rightTabs.forEach(([name, icon, fn], i) => {
      const n = new Node('RightTab' + i);
      n.setParent(root);
      n.addComponent(UITransform).setContentSize(L.rightTab.icon, L.rightTab.icon + L.rightTab.labelH);
      n.setPosition(L.rightTab.x, L.rightTab.y0 - i * L.rightTab.step, 0);
      sprite(n, 'Icon', icon, L.rightTab.icon, L.rightTab.icon, 0, 10);
      text(n, 'Label', name, 15, LobbyHex.goldL, 0, -L.rightTab.icon / 2 + 2, L.rightTab.icon + 8);
      tap(n, fn);
      box(n, 'Dot', 8, 8, L.rightTab.icon / 2 - 4, L.rightTab.icon / 2 - 2, LobbyStyle.dot).active = true;
    });

    // ——— 中央主视觉 ———
    this.buildStage(root);

    // 顶部「第 1 章 金蝉遭贬」横幅：精确 300×52 @(-60,513)
    const chapter = box(root, 'ChapterTop', L.chapter.w, L.chapter.h,
      L.chapter.x, L.chapter.y, LobbyStyle.chapter);
    this.chapterLabel = text(chapter, 'Chapter', '第 1 章', Type.plaqueTitle - 2, '#f3d99a', -82, 1, 130);
    this.nameLabel = text(chapter, 'Name', '', Type.plaqueTitle - 2, '#f7dca0', 52, 1, 170);

    // 模式切换：精确 123×39，两枚中心分别在 (-144,461) 与 (24,461)
    this.modeNormal = sprite(root, 'ModeNormal', LobbyArt.uiBtn.modeNormal,
      L.modeN.w, L.modeN.h, L.modeN.x, L.modeN.y);
    this.modeElite = sprite(root, 'ModeElite', LobbyArt.uiBtn.modeElite,
      L.modeE.w, L.modeE.h, L.modeE.x, L.modeE.y);
    tap(this.modeNormal, () => { this.mode = '普通模式'; this.refresh(); });
    tap(this.modeElite, () => { this.mode = '精英模式'; this.refresh(); });

    // 左右翻页箭头：精确 85×85 @(±268,410)
    const prev = sprite(root, 'Prev', LobbyArt.uiBtn.arrowLeft,
      L.arrowL.w, L.arrowL.h, L.arrowL.x, L.arrowL.y);
    const next = sprite(root, 'Next', LobbyArt.uiBtn.arrowRight,
      L.arrowR.w, L.arrowR.h, L.arrowR.x, L.arrowR.y);
    tap(prev, () => { this.current = this.current === 1 ? 81 : this.current - 1; this.refresh(); });
    tap(next, () => { this.current = this.current === 81 ? 1 : this.current + 1; this.refresh(); });
    // 截图里的五张手写纸条：位置/尺寸按 v56b 量表，纯文案装饰不参与交互
    this.makeNote(root, '西行\n不止于万里\n更在于心', L.noteWest, 2);
    this.makeNote(root, '一路西行\n皆是执念', L.notePath, 1);
    this.makeNote(root, '若见诸相非相\n即见如来', L.noteTruth, 0);
    this.makeNote(root, '这一路\n是取经，也是修心', L.noteThis, 1);
    this.makeNote(root, '踏破凌霄\n方成正果', L.noteBreak, 2);

    // 7 个圆点：整行宽 230，居中 x=-60，y=428（精确测量）
    for (let i = 0; i < 7; i++) {
      const d = box(root, 'Dot' + i, 10, 10,
        L.dots.x - L.dots.w / 2 + 12 + i * 34, L.dots.y, LobbyStyle.dotOff);
      this.dots.push(d);
      const idx = i;
      tap(d, () => { this.current = idx + 1; this.refresh(); });
    }

    // ——— 三张通关条件卡：截图「破境·魔王 / 众生·同行 / 造化·收集」———
    // 底纸用素材里的羊皮纸，图标与文案按截图 1:1
    const conds = new Node('Conditions');
    conds.setParent(root);
    conds.addComponent(UITransform).setContentSize(750, 400);
    conds.setPosition(0, 0, 0);   // 卡片 cfg.y 已是世界坐标，容器归零避免叠加
    // 三张卡片精确 155×180，中心 x 分别 -248 / -58 / +133
    this.makeCondition(conds, '破境·魔王', '击败魔王', '(0/1)', LobbyArt.uiBtn.cardGate, L.card0, 0);
    this.makeCondition(conds, '众生·同行', '完成3次助战', '(1/3)', LobbyArt.uiBtn.cardCompanion, L.card1, 1);
    this.makeCondition(conds, '造化·收集', '收集50点灵气', '(12/50)', LobbyArt.uiBtn.cardRelic, L.card2, 2);

    // ——— 朱红「出发」横幅：精确 450×95 @(-60,-236) ———
    const start = sprite(root, 'StartButton', LobbyArt.uiBtn.depart,
      L.depart.w, L.depart.h, L.depart.x, L.depart.y);
    // 出发按钮素材自带「出发」二字与箭头，不再叠加文字
    text(root, 'Cost', '⚡ 消耗5香火', 18, LobbyHex.goldL,
      L.cost.x, L.cost.y, L.cost.w);
    tap(start, () => this.openStart());

    // ——— 底部导航：截图 1:1「活动 / 行囊 / 队伍 / 启程 / 渡劫 / 商城 / 好友」———
    // 中间「启程」是突出的朱红圆形按钮（素材图自带字），其余为图标 + 文字
    box(root, 'TabBar', L.tabBar.w, L.tabBar.h, L.tabBar.x, L.tabBar.y, LobbyStyle.tabBar);
    const tabs: Array<[string, string]> = [
      ['活动', LobbyArt.uiIcons.huodong],
      ['行囊', LobbyArt.uiIcons.xingnang],
      ['队伍', LobbyArt.uiIcons.shitu],
      ['', LobbyArt.uiBtn.start],          // 中间启程圆钮，文字在素材里
      ['渡劫', LobbyArt.uiIcons.shilian],
      ['商城', LobbyArt.uiIcons.shangcheng],
      ['好友', LobbyArt.uiIcons.haoyou]
    ];
    const tabStep = (L.tabStep.x1 - L.tabStep.x0) / (L.tabStep.n - 1);
    tabs.forEach(([name, icon], i) => {
      const locked = i === 4;              // 渡劫未开放
      const isStart = i === 3;
      const t = new Node('Tab' + i);
      t.setParent(root);
      t.addComponent(UITransform).setContentSize(isStart ? 116 : 100, 140);
      // 底栏垂直范围 1050~1334（设计），中心 y=-525；图标在上、文字在下
      t.setPosition(L.tabStep.x0 + i * tabStep, L.tabBar.y + (isStart ? 26 : 0), 0);
      // 素材比例不破坏：普通图标统一 54×54 等比；启程圆钮按原比例 0.90 → 106×118
      if (isStart) sprite(t, 'Icon', icon, 106, 118, 0, 6, 255);
      else sprite(t, 'Icon', icon, 54, 54, 0, 24, locked ? 130 : 255);
      if (name) {
        text(t, 'Label', name, 17,
          locked ? LobbyHex.muted : LobbyHex.paperD, 0, -34, 96);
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
   * v56c：纸条 = **原始纸片素材** + 文案。
   * 关键修正：不再用 Graphics 画纯色矩形替换用户的纸片素材！
   * 用 paper0/1/2 三张带缺口、卷边、污渍、投影的原图，按原图宽高比等比缩放，
   * 文字叠在纸面上。三张纸条轮换用三张纸片，避免每张长得一样。
   */
  private makeNote(parent: Node, msg: string,
                   box_: { x: number; y: number; w: number; h: number; angle?: number }, paperIdx: number): void {
    const n = new Node('Note');
    n.setParent(parent);
    n.addComponent(UITransform).setContentSize(box_.w, box_.h);
    n.setPosition(box_.x, box_.y, 0);
    n.angle = box_.angle ?? 0;   // 目标截图里每张纸条都带倾角
    // 原始纸片，按目标宽度等比缩放（原图约 350×510，比例 ~0.69）
    const paperW = box_.w, paperH = box_.h * 1.35;   // 纸片比纸条高，露出上下细节
    sprite(n, 'Paper', [LobbyArt.uiBtn.paper0, LobbyArt.uiBtn.paper1, LobbyArt.uiBtn.paper2][paperIdx % 3],
      paperW, paperH, 0, 0);
    const lab = text(n, 'L', msg, 13, '#4a3018', 0, 0, box_.w - 12, box_.h - 6);
    lab.lineHeight = 17;
  }

  /**
   * v56c：三张通关条件卡 = **原始羊皮纸素材** + 文案 + 图标。
   * 用 paper0/1/2 原图（保留缺口/卷边/污渍/投影），只做等比缩放 + 白底透明，
   * 不用代码重绘；图标保持其素材原始宽高比。
   */
  private makeCondition(parent: Node, title: string, caption: string, progress: string, icon: string,
                        cfg: { x: number; y: number; w: number; h: number; angle?: number }, paperIdx: number): void {
    const c = new Node('Cond' + title);
    c.setParent(parent);
    c.addComponent(UITransform).setContentSize(cfg.w, cfg.h);
    c.setPosition(cfg.x, cfg.y, 0);
    c.angle = cfg.angle ?? 0;   // 目标图三张卡各自带不同倾角
    // 原始纸片按目标卡片尺寸等比铺满（纸片原比例 350:510 ≈ 0.686，卡片 155:180 ≈ 0.861，
    // 这里按高度对齐、宽度让纸片自然溢出一点点，保住缺口细节不变形）
    const paperH = cfg.h * 1.06, paperW = paperH * (350 / 510);
    sprite(c, 'Paper', [LobbyArt.uiBtn.paper0, LobbyArt.uiBtn.paper1, LobbyArt.uiBtn.paper2][paperIdx % 3],
      paperW, paperH, 0, 0);
    text(c, 'Title', title, 16, '#3a2610', 0, cfg.h / 2 - 30, cfg.w - 16);
    text(c, 'Desc', caption, 12, '#6b4a20', 0, cfg.h / 2 - 56, cfg.w - 16);
    text(c, 'Num', progress, 12, '#8a6a3a', 0, cfg.h / 2 - 76, cfg.w - 16);
    // 图标按素材原始宽高比缩放（各图标比例不同，取原图比例）
    const ir = { card_gate: 800/663, icon_relic: 880/998, icon_companion: 558/365 };
    const rh = 76;
    const rw = rh * (ir[(icon.split('/').pop() || '') as keyof typeof ir] ?? 1);
    sprite(c, 'Icon', icon, Math.min(rw, cfg.w - 20), rh, 0, -cfg.h / 2 + 62);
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
    // 撤离秒数跟随当前关（v56 卡片标题换成「破境·魔王」，进度数字仍在 Num 上）
    const conds = this.node.getChildByName('Conditions');
    const bossCard = conds?.getChildByName('Cond破境·魔王');
    if (bossCard) {
      const num = bossCard.getChildByName('Num')?.getComponent(Label);
      if (num) num.string = `坚守 ${holdSecondsOf(this.current)}s`;
    }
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
