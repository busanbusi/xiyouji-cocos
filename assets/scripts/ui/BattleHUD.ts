import { Node, Label, Color, Graphics, UITransform, EventTouch, Vec3 } from 'cc';
import {
  box, circle, text, tap, repaint, repaintCircle, button, progressBar, ProgressHandle
} from './UIKit';
import { Hex, StyleSet, BattleLayout, hexColor } from '../core/ThemeTokens';
import { EventBus } from '../core/EventBus';
import { BattleState, Point, TrialRuntime } from '../core/BattleTypes';
import { SkillProgress } from '../core/SkillProgress';
import { SiegeInfo } from '../battle/ExtractSiege';
import { HeroSelect } from '../core/Characters';
import { MiniMap } from './MiniMap';

export interface BattleHudHooks {
  onPause: () => void;
  onSpeed: () => void;
  onBuff: () => void;
  onBag: () => void;
  onEarlyExtract: () => void;
  /**
   * 撤出战场回大厅（不放结算、不带任何东西）。
   * 和 `onEarlyExtract` 是两件事：那条路走 settle(false)，功德入账只是不盖文牒；
   * 这条路是「弃局」，什么都不带走 —— 所以按钮必须常驻可见，不能像撤离那样藏进胶囊面板。
   */
  onExit: () => void;
  /** 摇杆方向变化；范围 [-1,1]，y 向上为正；(0,0) 表示松杆 */
  onMoveAxis: (x: number, y: number) => void;
}

interface ObjectiveCard { node: Node; label: Label; name: string; done: boolean; w: number; h: number }

/** HUD 版式：老地图用「顶部 / 底部两条带」，箱体关卡用「左右下角两个胶囊 + 点击展开」 */
export interface BattleHudLayout {
  /** true = 全屏关卡版式：场上不压任何常驻文字，只留左右下角两个胶囊 */
  compact?: boolean;
  /** 视口高，缺省 BattleLayout.viewH（箱体关卡铺满整屏时传 canvasH） */
  viewH?: number;
  /** 视口中心在画布里的 y，缺省 BattleLayout.mapCenterY */
  viewY?: number;
}

/**
 * 战斗内 HUD：顶部（功德 / 难名 / 计时 / 劫气 / 胶囊 / 暂停倍速增益），
 * 底部（血条 / 四层任务条件 / 行囊 / 紧急撤离），以及坚守胶囊、横幅、法器槽、飘字。
 * 全部取自 ThemeTokens + UIKit，与大厅共用一个视觉真源。
 */
export class BattleHUD {
  private coinLabel!: Label;
  private timerLabel!: Label;
  private hazardLabel!: Label;
  private hazardNode!: Node;
  private hpBar!: ProgressHandle;
  private hpLabel!: Label;
  private cards: ObjectiveCard[] = [];
  private bagBadge!: Label;
  private speedLabel!: Label;
  private holdPill!: Node;
  private holdLabel!: Label;
  private bannerNode!: Node;
  private bannerBig!: Label;
  private bannerNum!: Label;
  private artifactLayer!: Node;
  private minimap!: MiniMap;
  /** 局内 Build 胶囊：技能等级 + 装备攻击 / 防御，按需刷新 */
  private buildNode: Node | null = null;
  private buildLabel: Label | null = null;
  private buildSignature = '?';
  /** 撤离攻坚达标度摘要（由 BattleScene 每帧写入，显示于坚守胶囊） */
  private siegeText = '';
  private artSignature = '?';
  private hazardHot = false;
  private lastHpRatio = -1;
  private freezeVeil!: Node;
  private bannerTtl = 0;
  private damageQueue: Array<{ node: Node; ttl: number }> = [];
  private joyBase!: Node;
  private joyKnob!: Node;
  private joyZone!: Node;
  private joyPointer = -1;
  private joyOriginX = 0;      // 本次按下点（视口局部坐标）
  private joyOriginY = 0;
  private joyMoved = false;    // 本次手势是否产生过有效拖动
  private lastGesture: { id: number; moved: boolean } | null = null;
  private frozen = false;
  /** 全屏版式 */
  private readonly compact: boolean;
  /** 视口高 / 视口中心 y */
  private readonly vh: number;
  private readonly vpY: number;
  /** 左下角目标胶囊 / 右下角状态胶囊，以及各自展开的面板 */
  private objChip!: Node;
  private objChipLabel!: Label;
  private objPanel!: Node;
  private statChip!: Node;
  private statChipLabel!: Label;
  private statPanel!: Node;
  private mapBtn!: Node;
  private hazardR: number = 26;
  private objOpen = false;
  private statOpen = false;

  constructor(
    private root: Node,
    private worldLayer: Node,   // 大世界容器：飘字必须挂在这里才能跟着镜头走
    private viewport: Node,     // 摇杆输入层挂视口内，避免盖住 root 上的 HUD 按钮
    private trial: TrialRuntime,
    private hooks: BattleHudHooks,
    layout: BattleHudLayout = {}
  ) {
    this.compact = !!layout.compact;
    this.vh = layout.viewH ?? BattleLayout.viewH;
    this.vpY = layout.viewY ?? BattleLayout.mapCenterY;
    // 先建时停蒙层：它盖住 Viewport，但位于随后创建的 HUD 元素之下，
    // 弹窗遮罩（siblingIndex 900）又会在它之上，三层互不干扰。
    this.buildFreezeVeil();
    if (this.compact) {
      this.buildCompactTop(hooks);
      this.buildCompactBottom(hooks);
    } else {
      this.buildTop(hooks);
      this.buildBottom(hooks);
    }
    this.buildOverlays();
    this.minimap = new MiniMap(this.root, this.trial.terrain);
    if (this.compact) {
      this.minimap.place(238, 400);
      this.minimap.setVisible(false);
    }
    this.buildJoystick();   // 放最后，保证摇杆底盘盖在底部 HUD 之上（仅激活时可见）
  }

  private buildFreezeVeil(): void {
    const n = new Node('FreezeVeil');
    n.setParent(this.root);
    n.addComponent(UITransform).setContentSize(BattleLayout.viewW, this.vh);
    n.setPosition(0, this.vpY, 0);
    const g = n.addComponent(Graphics);
    g.fillColor = new Color(6, 16, 20, 170);
    g.rect(-BattleLayout.viewW / 2, -this.vh / 2, BattleLayout.viewW, this.vh);
    g.fill();
    text(n, 'FreezeTitle', '时 停', 46, Hex.gold, 0, 34, 600, 70);
    text(n, 'FreezeSub', '返回游戏后继续 · 怪物 / 劫气 / 倒计时全部冻结',
      15, Hex.paper2, 0, -40, 660, 40);
    n.active = false;
    this.freezeVeil = n;
  }

  /** 由 BattleScene 每帧按统一 isBattleFrozen() 同步；不自己判断，避免状态漂移 */
  setFrozen(v: boolean): void {
    if (this.freezeVeil && this.freezeVeil.isValid) this.freezeVeil.active = v;
    if (v && !this.frozen) {
      this.lastGesture = null;
      this.resetJoystick();   // 冻结瞬间松杆并收起底盘，避免恢复后自动走
    }
    this.frozen = v;
  }

  /**
   * BattleScene.onMapTouch 开头调用：本次手势若是「按住拖动」就吞掉地图交互，
   * 避免松杆误触搜索点 / 封门 / 撤离点；短点击返回 false，交互照常执行。
   * 两个节点都监听 TOUCH_END，分发顺序不保证，因此兼容「END 已处理 / 尚未处理」两种情况。
   */
  consumeTap(e: EventTouch): boolean {
    const id = e.getID();
    if (this.lastGesture && this.lastGesture.id === id) {
      const moved = this.lastGesture.moved;
      this.lastGesture = null;
      return moved;
    }
    if (this.joyPointer === id) {
      const moved = this.joyMoved;
      this.resetJoystick();
      return moved;
    }
    return false;
  }

  /** 浮动摇杆：底盘初始隐藏，玩家在视口任意位置按下时移动到该点；输入层铺满视口 */
  private buildJoystick(): void {
    const R = BattleLayout.joystickRadius;

    const base = new Node('JoystickBase');
    base.setParent(this.root);
    base.addComponent(UITransform).setContentSize(R * 2, R * 2);
    base.active = false;   // 没有固定位置，按下时才定位并显示
    const g = base.addComponent(Graphics);
    g.fillColor = new Color(234, 220, 184, 34);
    g.circle(0, 0, R); g.fill();
    g.strokeColor = new Color(201, 162, 39, 120);
    g.lineWidth = 2; g.circle(0, 0, R); g.stroke();
    g.strokeColor = new Color(234, 220, 184, 48);
    g.lineWidth = 1; g.circle(0, 0, R * 0.6); g.stroke();
    this.joyBase = base;

    const knob = new Node('JoystickKnob');
    knob.setParent(base);
    knob.addComponent(UITransform).setContentSize(BattleLayout.joystickKnob * 2, BattleLayout.joystickKnob * 2);
    knob.setPosition(0, 0, 0);
    const kg = knob.addComponent(Graphics);
    kg.fillColor = new Color(201, 162, 39, 150);
    kg.circle(0, 0, BattleLayout.joystickKnob); kg.fill();
    kg.strokeColor = new Color(246, 236, 210, 200);
    kg.lineWidth = 2; kg.circle(0, 0, BattleLayout.joystickKnob); kg.stroke();
    this.joyKnob = knob;

    // 输入层挂在 Viewport 内、铺满 750×1000 地图区：
    // 既让屏幕任意位置都能呼出摇杆，又不会盖住挂在 root 上的暂停/行囊/撤离等 HUD 按钮。
    const zone = new Node('JoystickZone');
    zone.setParent(this.viewport);
    zone.addComponent(UITransform).setContentSize(BattleLayout.viewW, this.vh);
    zone.setPosition(0, 0, 0);
    zone.on(Node.EventType.TOUCH_START, this.onJoyStart, this);
    zone.on(Node.EventType.TOUCH_MOVE, this.onJoyMove, this);
    zone.on(Node.EventType.TOUCH_END, this.onJoyEnd, this);
    zone.on(Node.EventType.TOUCH_CANCEL, this.onJoyEnd, this);
    this.joyZone = zone;
  }

  /** UI 坐标 → 视口局部坐标（摇杆输入层的节点空间） */
  private joyLocal(e: EventTouch): { x: number; y: number } {
    const ui = e.getUILocation();
    const v = this.joyZone.getComponent(UITransform)!
      .convertToNodeSpaceAR(new Vec3(ui.x, ui.y, 0));
    return { x: v.x, y: v.y };
  }

  private onJoyStart(e: EventTouch): void {
    if (this.frozen || this.joyPointer !== -1) return;
    this.joyPointer = e.getID();
    const p = this.joyLocal(e);
    this.joyOriginX = p.x;
    this.joyOriginY = p.y;
    this.joyMoved = false;
    this.lastGesture = null;
    // Viewport 整体位于 (0, vpY)，底盘挂在 root 上，故 y 需补回偏移
    this.joyBase.setPosition(p.x, p.y + this.vpY, 0);
    this.joyBase.active = true;
    this.joyKnob.setPosition(0, 0, 0);
    this.hooks.onMoveAxis(0, 0);
  }

  private onJoyMove(e: EventTouch): void {
    if (this.frozen || e.getID() !== this.joyPointer) return;
    const p = this.joyLocal(e);
    const dx = p.x - this.joyOriginX;
    const dy = p.y - this.joyOriginY;
    if (Math.hypot(dx, dy) > BattleLayout.joystickTapSlop) this.joyMoved = true;
    this.applyJoy(dx, dy);
  }

  private onJoyEnd(e: EventTouch): void {
    if (e.getID() !== this.joyPointer) return;
    this.lastGesture = { id: this.joyPointer, moved: this.joyMoved };
    this.resetJoystick();
  }

  /** 把相对按下点的偏移归一化成方向并同步手柄；y 向上为正 */
  private applyJoy(dx: number, dy: number): void {
    const R = BattleLayout.joystickRadius;
    const len = Math.hypot(dx, dy);
    const mag = len > 0 ? Math.min(1, len / R) : 0;
    const nx = len > 0 ? dx / len * mag : 0;
    const ny = len > 0 ? dy / len * mag : 0;
    this.joyKnob.setPosition(nx * R, ny * R, 0);
    this.hooks.onMoveAxis(nx, ny);
  }

  private resetJoystick(): void {
    this.joyPointer = -1;
    this.joyMoved = false;
    if (this.joyBase && this.joyBase.isValid) this.joyBase.active = false;
    if (this.joyKnob && this.joyKnob.isValid) this.joyKnob.setPosition(0, 0, 0);
    this.hooks.onMoveAxis(0, 0);
  }

  /** 横幅与飘字改由游戏 dt 驱动：时停时完全静止，不再用真实时间 setTimeout */
  tick(dt: number): void {
    if (this.bannerTtl > 0) {
      this.bannerTtl -= dt;
      if (this.bannerTtl <= 0 && this.bannerNode.isValid) this.bannerNode.active = false;
    }
    for (let i = this.damageQueue.length - 1; i >= 0; i--) {
      const d = this.damageQueue[i];
      d.ttl -= dt;
      if (d.ttl <= 0) {
        if (d.node.isValid) d.node.destroy();
        this.damageQueue.splice(i, 1);
      }
    }
  }

  /* ======================================================================
   * 全屏关卡版式：场上不压常驻文字，一切信息收进左右下角两个胶囊，点一下才展开。
   * 这样「一间房 = 一屏」的楼体不会被 HUD 吃掉上下两条，也不挡搜索点与楼梯。
   * ==================================================================== */

  private buildCompactTop(hooks: BattleHudHooks): void {
    // 左上角只留三个小按钮：暂停 / 倍速 / 增益
    const mk = (name: string, gx: string, x: number, cb: () => void): Label => {
      const b = box(this.root, name, 56, 44, x, 620, StyleSet.iconButton);
      const l = text(b, 'L', gx, 18, Hex.paper, 0, 0, 56, 44);
      tap(b, cb);
      return l;
    };
    mk('Pause', 'Ⅱ', -320, hooks.onPause);
    this.speedLabel = mk('Speed', '×1', -256, hooks.onSpeed);
    mk('Buff', '↗', -192, hooks.onBuff);

    // 右上角：地图开关（小地图默认收起，点开才出现）
    this.mapBtn = box(this.root, 'MapBtn', 56, 44, 320, 620, StyleSet.iconButton);
    text(this.mapBtn, 'L', '图', 16, Hex.paper, 0, 0, 56, 44);
    tap(this.mapBtn, () => {
      if (this.minimap) this.minimap.setVisible(!this.minimap.visible);
    });

    // 右上角第二个：撤出战场（常驻，不折叠）
    this.buildExitButton(hooks, 256, 620);
  }

  /**
   * 「撤出」按钮：常驻在右上角，两套版式都调这里。
   * 必须**直接挂在 root 上、不折叠进胶囊面板** —— 全屏版式把「紧急撤离」收在右下角状态面板里，
   * 玩家在局内根本找不到出口（用户报的「没有退出按钮」就是这个）。
   */
  private buildExitButton(hooks: BattleHudHooks, x: number, y: number): void {
    const b = box(this.root, 'Exit', 56, 44, x, y, StyleSet.iconQuit);
    text(b, 'L', '撤', 18, Hex.cinnabarLight, 0, 0, 56, 44);
    tap(b, hooks.onExit);
  }

  private buildCompactBottom(hooks: BattleHudHooks): void {
    // ——— 左下角：目标胶囊 ———
    this.objChip = box(this.root, 'ObjChip', 214, 60, -240, -600, StyleSet.objective);
    this.objChipLabel = text(this.objChip, 'L', '目标 0/0  ▴', 15, Hex.paper2, 0, 0, 206, 56);
    tap(this.objChip, () => this.togglePanel('obj'));

    // ——— 右下角：状态胶囊 ———
    this.statChip = box(this.root, 'StatChip', 214, 60, 240, -600, StyleSet.objective);
    this.statChipLabel = text(this.statChip, 'L', '气血 100 · 劫 0 · 00:00',
      13, Hex.paper2, 0, 0, 206, 56);
    tap(this.statChip, () => this.togglePanel('stat'));

    // ——— 左面板：目标清单 + 地形说明 ———
    this.objPanel = box(this.root, 'ObjPanel', 300, 360, -218, -392, StyleSet.objective);
    text(this.objPanel, 'T', '战 果 目 标', 15, Hex.gold, 0, 150, 280, 28);
    const names = [...this.trial.required, this.trial.actionName];
    names.forEach((name, i) => {
      const y = 104 - i * 52;
      const node = box(this.objPanel, 'Obj' + i, 262, 44, 0, y, StyleSet.objective);
      const label = text(node, 'L', '○ ' + name, 13, Hex.paper2, 0, 0, 254, 40);
      this.cards.push({ node, label, name, done: false, w: 262, h: 44 });
    });
    text(this.objPanel, 'Terrain',
      `${this.trial.terrain.name}`, 11, Hex.gold, 0, -132, 268, 24);
    text(this.objPanel, 'Tip',
      '按住任意处呼出摇杆 · 推上下自动爬梯\n走到道具下停留即搜刮',
      11, Hex.paper2, 0, -158, 268, 44);
    this.objPanel.active = false;

    // ——— 右面板：血条 / 劫气 / 计时 / 行囊 / 撤离 ———
    this.statPanel = box(this.root, 'StatPanel', 300, 360, 218, -392, StyleSet.objective);
    text(this.statPanel, 'T', '行 装 与 劫 气', 15, Hex.gold, 0, 150, 280, 28);
    this.hpBar = progressBar(this.statPanel, 'HP', 262, 22, 0, 112);
    this.hpLabel = text(this.statPanel, 'HPText', '100 / 100', 13, Hex.light, 0, 82, 220, 24);
    this.hazardR = 24;
    this.hazardNode = circle(this.statPanel, 'Hazard', 24, -96, 92, StyleSet.hazard);
    this.hazardLabel = text(this.hazardNode, 'Num', '0', 18, Hex.light, 0, 0, 48, 48);
    text(this.statPanel, 'HCap', '劫气', 11, Hex.paper2, -96, 62, 60, 20);
    this.timerLabel = text(this.statPanel, 'Timer', '00:00', 16, Hex.paper2, 60, 92, 120, 26);
    this.coinLabel = text(this.statPanel, 'Coin', '◈ 0', 16, Hex.gold, 60, 60, 140, 26);

    const bag = box(this.statPanel, 'Bag', 96, 52, -96, 12, StyleSet.buttonSecondary);
    text(bag, 'Glyph', '囊', 20, Hex.ink2, 0, 0, 96, 52);
    tap(bag, hooks.onBag);
    const badge = circle(this.statPanel, 'BagBadge', 17, -56, 34, StyleSet.buttonPrimary);
    this.bagBadge = text(badge, 'N', '0', 12, Hex.light, 0, 0, 34, 34);

    button(this.statPanel, 'EarlyExtract', '紧急撤离', 46, 12, 168, 52,
      StyleSet.buttonPrimary, Hex.light, hooks.onEarlyExtract);
    this.statPanel.active = false;
  }

  private togglePanel(which: 'obj' | 'stat'): void {
    if (which === 'obj') {
      this.objOpen = !this.objOpen;
      this.objPanel.active = this.objOpen;
      if (this.objOpen) { this.statOpen = false; this.statPanel.active = false; }
    } else {
      this.statOpen = !this.statOpen;
      this.statPanel.active = this.statOpen;
      if (this.statOpen) { this.objOpen = false; this.objPanel.active = false; }
    }
  }

  private buildTop(hooks: BattleHudHooks): void {
    box(this.root, 'HUDTop', 750, 200, 0, 567, StyleSet.hudTop);

    const pause = box(this.root, 'Pause', 62, 48, -310, 620, StyleSet.iconButton);
    text(pause, 'L', 'Ⅱ', 22, Hex.paper, 0, 0, 62, 48);
    tap(pause, hooks.onPause);

    const speed = box(this.root, 'Speed', 62, 48, -310, 560, StyleSet.iconButton);
    this.speedLabel = text(speed, 'L', '×1', 18, Hex.paper, 0, 0, 62, 48);
    tap(speed, hooks.onSpeed);

    const buff = box(this.root, 'Buff', 62, 48, -310, 500, StyleSet.iconButton);
    text(buff, 'L', '↗', 20, Hex.paper, 0, 0, 62, 48);
    tap(buff, hooks.onBuff);

    this.coinLabel = text(this.root, 'Coin', '◈ 0', 20, Hex.gold, 0, 640, 300, 32);
    text(this.root, 'TrialName',
      `第 ${this.trial.id} 难 · ${this.trial.name} · ${this.trial.scene}`,
      20, Hex.paper, 0, 605, 460, 34);
    this.timerLabel = text(this.root, 'Timer', '00:00', 18, Hex.paper2, 0, 572, 200, 30);

    this.hazardNode = circle(this.root, 'Hazard', 26, 0, 525, StyleSet.hazard);
    this.hazardLabel = text(this.hazardNode, 'Num', '0', 20, Hex.light, 0, 0, 52, 52);
    text(this.root, 'HazardCaption', '劫气等级', 11, Hex.paper2, 0, 484, 120, 22);

    const capsule = box(this.root, 'Capsule', 120, 44, 290, 620, StyleSet.iconButton);
    text(capsule, 'L', '•••  ◎', 16, Hex.paper, 0, 0, 120, 44);

    // 撤出战场（常驻右上角第二行，不折叠）
    this.buildExitButton(hooks, 290, 560);
  }

  private buildBottom(hooks: BattleHudHooks): void {
    box(this.root, 'HUDBottom', 750, 327, 0, -503, StyleSet.hudBottom);

    this.hpBar = progressBar(this.root, 'HP', 680, 26, 0, -400);
    this.hpLabel = text(this.root, 'HPText', '100 / 100', 14, Hex.light, 0, -400, 200, 26);

    const names = [...this.trial.required, this.trial.actionName];
    const count = names.length;
    const cardW = Math.min(165, Math.floor(680 / count) - 12);
    const step = cardW + 12;
    names.forEach((name, i) => {
      const x = (i - (count - 1) / 2) * step;
      const node = box(this.root, 'Obj' + i, cardW, 76, x, -470, StyleSet.objective);
      const label = text(node, 'L', '○ ' + name, 13, Hex.paper2, 0, 0, cardW - 8, 70);
      this.cards.push({ node, label, name, done: false, w: cardW, h: 76 });
    });

    const bag = box(this.root, 'Bag', 100, 100, -290, -590, StyleSet.buttonSecondary);
    text(bag, 'Glyph', '囊', 34, Hex.ink2, 0, 0, 100, 100);
    tap(bag, hooks.onBag);
    const badge = circle(this.root, 'BagBadge', 20, -245, -545, StyleSet.buttonPrimary);
    this.bagBadge = text(badge, 'N', '0', 14, Hex.light, 0, 0, 40, 40);

    text(this.root, 'Tip',
      '按住屏幕任意处呼出摇杆 · 推上/下自动爬梯\n走到道具下停留即自动解锁 · 一龛可反复搜刮（看 ×N）',
      13, Hex.paper2, -5, -590, 300, 80);
    button(this.root, 'EarlyExtract', '紧急撤离', 265, -590, 190, 80,
      StyleSet.buttonPrimary, Hex.light, hooks.onEarlyExtract);
    text(this.root, 'TerrainDesc',
      `地形 · ${this.trial.terrain.name}　${this.trial.terrain.desc}`,
      11, Hex.gold, 0, -640, 700, 24);
  }

  private buildOverlays(): void {
    this.holdPill = box(this.root, 'HoldPill', 280, 48, 0, 425, StyleSet.holdPill);
    this.holdLabel = text(this.holdPill, 'L', '坚守撤离', 18, Hex.deep, 0, 0, 270, 48);
    this.holdPill.active = false;

    this.bannerNode = new Node('Banner');
    this.bannerNode.setParent(this.root);
    this.bannerNode.setPosition(0, 250, 0);
    this.bannerBig = text(this.bannerNode, 'Big', '', 30, Hex.gold, 0, 30, 600, 44);
    this.bannerNum = text(this.bannerNode, 'Num', '', 42, Hex.cinnabarLight, 0, -26, 600, 60);
    this.bannerNode.active = false;

    this.artifactLayer = new Node('ArtifactLayer');
    this.artifactLayer.setParent(this.root);
    this.artifactLayer.setPosition(300, 330, 0);
  }

  render(s: BattleState, center?: Point): void {
    this.coinLabel.string = `◈ ${Math.floor(s.coin)}`;
    const total = Math.floor(s.elapsed);
    this.timerLabel.string =
      `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    this.hazardLabel.string = String(Math.floor(s.hazard));
    const hot = s.hazard > 70;
    if (hot !== this.hazardHot) {
      this.hazardHot = hot;
      repaintCircle(this.hazardNode, this.hazardR, hot ? StyleSet.hazardHot : StyleSet.hazard);
    }

    const ratio = s.hp / s.maxHp;
    if (Math.abs(ratio - this.lastHpRatio) > 0.002) {
      this.lastHpRatio = ratio;
      this.hpBar.set(ratio);
      this.hpLabel.string = `${Math.ceil(s.hp)} / ${s.maxHp}`;
    }

    this.cards.forEach((c, i) => {
      const done = i < this.trial.required.length
        ? s.objectives.includes(c.name)
        : s.actionDone;
      if (done === c.done) return;
      c.done = done;
      repaint(c.node, c.w, c.h, done ? StyleSet.objectiveDone : StyleSet.objective);
      c.label.string = `${done ? '✓' : '○'} ${c.name}`;
      c.label.color = hexColor(done ? Hex.gold : Hex.paper2);
    });

    this.bagBadge.string = String(s.bag.length);
    this.speedLabel.string = `×${s.speed}`;
    this.holdPill.active = s.phase === 'extracting';
    if (s.phase === 'extracting') {
      const sec = Math.max(0, Math.ceil(s.holdLeft));
      this.holdLabel.string = `坚守 ${sec}s · ${this.siegeText || '迎敌'}`;
    }

    if (this.compact) this.renderChips(s);
    this.renderArtifacts(s);
    if (center) this.minimap.draw(center, s);
  }

  /** 两个胶囊上的摘要：目标进度 / 气血·劫气·计时 */
  private renderChips(s: BattleState): void {
    if (!this.objChipLabel) return;
    const total = this.trial.required.length + 1;
    const done = s.objectives.length + (s.actionDone ? 1 : 0);
    this.objChipLabel.string = `目标 ${done}/${total}  ${this.objOpen ? '▾' : '▴'}`;
    this.objChipLabel.color = hexColor(done >= total ? Hex.gold : Hex.paper2);
    const t = Math.floor(s.elapsed);
    const mm = String(Math.floor(t / 60)).padStart(2, '0');
    const ss = String(t % 60).padStart(2, '0');
    this.statChipLabel.string =
      `气血 ${Math.ceil(s.hp)} · 劫 ${Math.floor(s.hazard)} · ${mm}:${ss}`;
    this.statChipLabel.color = hexColor(this.statOpen ? Hex.gold : Hex.paper2);
  }

  private renderArtifacts(s: BattleState): void {
    const sig = s.artifacts.map(a => a.glyph + a.level).join('|');
    if (sig === this.artSignature) return;
    this.artSignature = sig;
    this.artifactLayer.destroyAllChildren();
    const list = s.artifacts.slice(0, 4);
    if (list.length === 0) {
      const empty = circle(this.artifactLayer, 'ArtEmpty', 24, 0, 0, StyleSet.artifactSlot);
      text(empty, 'L', '空', 14, Hex.paper2, 0, 0, 48, 48);
      return;
    }
    list.forEach((a, i) => {
      const n = circle(this.artifactLayer, 'Art' + i, 24, 0, -i * 64, StyleSet.artifactOn);
      text(n, 'G', a.glyph, 20, Hex.gold, 0, 0, 48, 48);
      text(n, 'Lv', String(a.level), 10, Hex.light, 18, 16, 24, 18);
    });
  }

  /**
   * 局内 Build 胶囊（技能等级 / 攻击 / 防御 / 暴击 / 搜索提速）。
   * 只在签名变化时重绘文字，避免每帧刷 Label。挂在 root 左上角，与法器槽对称；
   * 卡牌三选一 / 装备拾取后由 BattleScene 调一次。
   */
  renderBuild(p: SkillProgress): void {
    const lv = p.levelOf(HeroSelect.id);
    const sig = [lv, p.attack, p.defense, p.crit, p.searchBoost].join('|');
    if (sig === this.buildSignature) return;
    this.buildSignature = sig;
    if (!this.buildNode) {
      this.buildNode = box(this.root, 'BuildPill', 232, 92, -258, 330, StyleSet.objective);
      this.buildNode.setSiblingIndex(120);
      text(this.buildNode, 'Cap', '本 局 修 为', 12, Hex.gold, 0, 32, 220, 22);
      this.buildLabel = text(this.buildNode, 'Text', '', 13, Hex.paper2, 0, -8, 220, 56);
    }
    if (!this.buildLabel) return;
    const parts = [`Lv${lv}`, `攻+${p.attack}`];
    if (p.defense > 0) parts.push(`御${p.defense}`);
    if (p.crit > 0) parts.push(`暴+${p.crit}%`);
    if (p.searchBoost > 0) parts.push(`疾+${p.searchBoost}%`);
    this.buildLabel.string = parts.join(' · ');
  }

  /** 由 BattleScene 从 ExtractSiege.info 写入：坚守胶囊上的战力达标度摘要 */
  setSiegeInfo(info: SiegeInfo): void {
    if (!info.active) { this.siegeText = ''; return; }
    this.siegeText = `守备 ${Math.round(info.ratio * 100)}%${info.enough ? ' ✓' : ' ✗'}`;
  }

  banner(title: string, num: string | number): void {
    this.bannerBig.string = title;
    this.bannerNum.string = String(num);
    this.bannerNode.active = true;
    this.bannerTtl = 1.4;
  }

  /** 飘字挂在大世界容器里，随镜头一起平移，不会污染弹窗层 */
  damage(x: number, y: number, value: number): void {
    const n = new Node('Damage');
    n.setParent(this.worldLayer);
    n.setPosition(x, y + 26, 0);
    // 飘字挂在 World 里会被 cameraZoom 一起放大，这里反向缩放保持字号
    const inv = 1 / BattleLayout.cameraZoom;
    n.setScale(inv, inv, 1);
    text(n, 'L', `-${value}`, 20, Hex.gold, 0, 0, 90, 30);
    this.damageQueue.push({ node: n, ttl: 0.7 });
  }

  toast(msg: string): void {
    EventBus.emit('ui:toast', msg);
  }
}
