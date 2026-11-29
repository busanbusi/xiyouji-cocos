import { _decorator, Component, EventTouch, Node, UITransform, Label } from 'cc';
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

    // 1 顶部：身份 + 三种货币（纸底印章头像 + 亮字）
    box(root, 'Avatar', 96, 100, -286, 578, LobbyStyle.avatar);
    this.avatarGlyph = text(root, 'AvatarGlyph', '唐', 42, LobbyHex.cinnabar, -286, 582, 88);
    this.playerName = text(root, 'PlayerName', '取经人 · 玄奘', Type.body + 2, LobbyHex.light, -160, 604, 260);
    this.currencyLabel = text(root, 'Currency', '', Type.caption, LobbyHex.paperD, -160, 566, 300);
    text(root, 'Capsule', '•••　◎', Type.body, LobbyHex.paper, 296, 580, 130);

    // 右上天工阁入口（造化炉 → 原有 Atelier 面板）：上移到顶栏正下方，独占一行，
    // 避免与居中的「第 X 章 · 关卡名」标签争位（对应 HTML 的 top:9.8%）
    const forge = box(root, 'Workshop', 240, 48, 226, 512, LobbyStyle.forge);
    text(forge, 'Label', '天工阁 · 造化炉', 14, LobbyHex.goldL, -12, 0, 210);
    tap(forge, () => this.openAtelier());

    // ——— 中央主视觉 ———
    this.buildStage(root);

    // 顶部「第 X 章 · 关卡名」标签：独占一行、水平居中（对应 HTML 13.9%~18.2%）
    const chapter = box(root, 'ChapterTop', 300, 56, 0, 452, LobbyStyle.chapter);
    this.chapterLabel = text(chapter, 'Chapter', '第 1 章', Type.plaqueTitle, '#f3d99a', -62, 1, 130);
    this.nameLabel = text(chapter, 'Name', '', Type.plaqueTitle, '#f7dca0', 56, 1, 170);

    // 模式切换：参考图深色小胶囊（对应 HTML 18.7%~21.8%）
    this.modeNormal = box(root, 'ModeNormal', 110, 42, -60, 397, LobbyStyle.modeOn);
    text(this.modeNormal, 'Label', '普通模式', 19, '#eaf6ee', 0, 0, 104);
    this.modeElite = box(root, 'ModeElite', 110, 42, 60, 397, LobbyStyle.modeOff);
    text(this.modeElite, 'Label', '精英模式', 19, '#b8a98f', 0, 0, 104);
    tap(this.modeNormal, () => { this.mode = '普通模式'; this.refresh(); });
    tap(this.modeElite, () => { this.mode = '精英模式'; this.refresh(); });

    // 左右翻页箭头 + 圆点分页（7 点）
    const prev = box(root, 'Prev', 59, 59, -337, 394, LobbyStyle.tab);
    text(prev, 'Label', '‹', 34, LobbyHex.goldL, 0, -2, 60);
    const next = box(root, 'Next', 59, 59, 337, 394, LobbyStyle.tab);
    text(next, 'Label', '›', 34, LobbyHex.goldL, 0, -2, 60);
    tap(prev, () => { this.current = this.current === 1 ? 81 : this.current - 1; this.refresh(); });
    tap(next, () => { this.current = this.current === 81 ? 1 : this.current + 1; this.refresh(); });
    for (let i = 0; i < 7; i++) {
      const d = box(root, 'Dot' + i, 12, 12, -60 + i * 20, 360, LobbyStyle.dotOff);
      this.dots.push(d);
      const idx = i;
      tap(d, () => { this.current = idx + 1; this.refresh(); });
    }

    // ——— 通关条件：整体缩小为 1/3，下移贴住底栏（对应 HTML action-zone 72.5%）———
    const conds = new Node('Conditions');
    conds.setParent(root);
    conds.addComponent(UITransform).setContentSize(700, 92);
    conds.setPosition(0, -315, 0);
    conds.setScale(0.3333, 0.3333, 1);
    this.makeCondition(conds, '信物', '集齐全套信物', LobbyArt.coin, -226, 0);
    this.makeCondition(conds, '行', '完成剧情', LobbyArt.book, 0, 0);
    this.makeCondition(conds, '撤离', `坚守 ${holdSecondsOf(this.current)}s`, LobbyArt.portal, 226, 0);

    // ——— 朱红出发按钮：约 45% 宽 + 闪电消耗（对应 HTML 76.7%~86.8%）———
    const start = box(root, 'StartButton', 342, 94, 0, -403, LobbyStyle.depart);
    text(start, 'Label', '出 发', 36, '#f7e6b8', -22, 4, 280);
    text(start, 'Chev', '›', 34, LobbyHex.goldL, 146, 4, 40);
    text(root, 'Cost', '⚡ 5　消耗香火', 19, LobbyHex.goldL, 0, -475, 320);
    tap(start, () => this.openStart());

    // ——— 底部共用长条：7 个按钮共用一个长方形，无独立方框（参考图样式）———
    box(root, 'TabBar', 730, 152, 0, -572, LobbyStyle.tabBar);
    const tabs: Array<[string, string]> = [
      ['法器', LobbyArt.sword], ['师徒', LobbyArt.pair], ['藏经', LobbyArt.book],
      ['启程', LobbyArt.depart], ['劫簿', LobbyArt.frame], ['试炼', LobbyArt.incense],
      ['同道', LobbyArt.pair]
    ];
    tabs.forEach(([name, icon], i) => {
      const locked = i >= 5;
      const on = i === 3;
      // 透明节点：只承载图标+文字，不画独立方框
      const t = new Node('Tab' + i);
      t.setParent(root);
      t.addComponent(UITransform).setContentSize(100, 140);
      t.setPosition(-315 + i * 105, -572, 0);
      sprite(t, 'Icon', icon, 54, 54, 0, 20, locked ? 120 : 255);
      const label = text(t, 'Label', name, 17,
        on ? '#f7dca0' : (locked ? LobbyHex.muted : LobbyHex.paperD), 0, -40, 96);
      label.node.setPosition(0, -40, 0);
      tap(t, () => {
        if (locked) { this.toast('该入口尚未解锁'); return; }
        if (name === '法器') { this.openArtifacts(); return; }
        if (name === '师徒') { this.openRoster(); return; }
        if (name === '藏经') { this.openReliquary(); return; }
        if (name === '启程') { this.openStart(); return; }
        if (name === '劫簿') { this.openJournal(); return; }
        this.toast(`切换到「${name}」`);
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

  private makeCondition(parent: Node, title: string, caption: string, icon: string, x: number, y: number): void {
    const c = box(parent, 'Cond' + title, 216, 92, x, y, LobbyStyle.cond);
    sprite(c, 'Icon', icon, 54, 54, -70, 2);
    const t = text(c, 'Title', title, 20, '#3a2610', 20, 16, 110);
    t.node.setPosition(20, 16, 0);
    const d = text(c, 'Desc', caption, 12, '#8a6a3a', 20, -18, 118);
    d.node.setPosition(20, -18, 0);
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
    // 模式按钮选中态重绘（小胶囊 110×42）
    repaint(this.modeNormal, 110, 42, this.mode === '普通模式' ? LobbyStyle.modeOn : LobbyStyle.modeOff);
    repaint(this.modeElite, 110, 42, this.mode === '精英模式' ? LobbyStyle.modeOn : LobbyStyle.modeOff);
    // 撤离条件秒数跟随当前关（条件卡现在挂在 Conditions 节点下）
    const conds = this.node.getChildByName('Conditions');
    const extractDesc = conds?.getChildByName('Cond撤离');
    if (extractDesc) {
      const d = extractDesc.getChildByName('Desc')?.getComponent(Label);
      if (d) d.string = `坚守 ${holdSecondsOf(this.current)}s`;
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
