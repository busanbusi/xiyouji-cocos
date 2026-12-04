import {
  _decorator, Component, Node, UITransform, Graphics, Label, EventTouch, Vec3, Mask, Color,
  game, Game
} from 'cc';
import { Hex, StyleSet, BattleLayout, AvatarLayout, hexColor } from '../core/ThemeTokens';
import { layerOfY, clampWalkX, groundYOf } from '../core/Terrain';
import { box, circle, text } from '../ui/UIKit';
import { BoxRoomRenderer, BoxRoomOptions } from './BoxRoomRenderer';
import { BoxLevelRenderer } from './BoxLevelRenderer';
import { attachLevelArt, attachLevelForeground, attachOcclusionDebug, hasLevelArt } from './LevelArt';
import type { LevelArtDoorHandle, LevelArtForeground, LevelArtOcclusionDebug } from './LevelArt';
import { paintLevelSplit } from '../level/LevelBoxPainter';
import type { WallFront } from '../level/LevelBoxPainter';
import { LevelStore } from '../level/LevelStore';
import { StoryBookStore } from '../story/StoryBookStore';
import { BattleHUD } from '../ui/BattleHUD';
import { BattlePopup, ArtifactOption } from '../ui/BattlePopup';
import {
  BattleState, TrialRuntime, BattleResult, BattleEvents, createBattleState, Point,
  isBattleFrozen
} from '../core/BattleTypes';
import { buildBattleTrial, BattleContext } from '../core/BattleConfig';
import { EventBus } from '../core/EventBus';
import { Progression } from '../core/Progression';
import { SaveStore } from '../core/SaveStore';
import { MoveController } from './MoveController';
import { RoomUnlock } from './RoomUnlock';
import { LootSystem } from './LootSystem';
import { DropFx } from './DropFx';
import { SpotFx } from './SpotFx';
import { AutoCombat } from './AutoCombat';
import { AutoSkill } from './AutoSkill';
import { EnvironmentBackdrop } from './EnvironmentBackdrop';
import { EnvPreset, envForTrial } from './EnvPreset';
import { ObjectiveGuide } from './ObjectiveGuide';
import { SceneAtmosphere } from './SceneAtmosphere';
import { NarrativeLayer } from './NarrativeLayer';
import { GroundPickups } from './GroundPickups';
import { SkillProgress, EquipRoll, SkillCardDef } from '../core/SkillProgress';
import { ExtractSiege } from './ExtractSiege';
import { HazardClock } from './HazardClock';
import { ExtractionController } from './ExtractionController';
import { BattleCamera } from './BattleCamera';
import { FogOfWar } from './FogOfWar';
import { PlayerAvatar } from './PlayerAvatar';
import { HeroSelect } from '../core/Characters';
import { WallFrontLayer } from './LevelWallOverlay';
import { OcclusionSystem } from './OcclusionSystem';
import { pic } from '../ui/ItemIcon';
import { MAIN_SLOTS } from '../core/GameData';

const { ccclass } = _decorator;

const LAYER_NAMES = ['上层', '中层', '下层', '底层'];

/**
 * 箱体房间尺寸（与 `箱体简图-拼接验证-立体.html` v4.0 同一口径）：
 * 墙厚 = 墙面 45° 斜切后的可见宽度；地板深必须比墙脚更深，地板才有纵深。
 * 改这里会同时影响所有房间，正式美术接入后由素材覆盖。
 */
const BOX_SIZE = { wallThickness: 34, floorDepth: 54 };

/**
 * 箱体关卡的取景参数（与搭建平台「一间房 = 一屏」的验收口径一致）。
 *
 * 房间的视觉宽度 = 后墙宽 roomWidth + 纵深斜边 depth，
 * 把世界放大 viewW / (roomWidth + depth) 倍后，一间房正好铺满 750 竖屏。
 */
const LEVEL_PLAYER_SCREEN_Y = 0.70;   // 主角「从上往下」的位置：0.70 → 上 7 : 下 3，脚下留出平台与背景
const LEVEL_AVATAR_SCALE = 0.58;      // 一间房 = 一屏后，角色相对层高的比例（原尺寸会占半间屋）
const LEVEL_SPOT_RADIUS = 8;          // 同屏取景下只比人物头部略大（原 15/22 太大）

/** 局内三选一 Build，仅本局生效；三张卡共用 slotStyle 品质底板 */
const ARTIFACT_OPTIONS: ArtifactOption[] = [
  { glyph: '符', name: '雷符咒', desc: '召落雷\n雷系伤害 +4', quality: 'spirit', damageBonus: 4 },
  { glyph: '瓶', name: '燃符瓶', desc: '投掷爆裂\n生成火焰地带', quality: 'treasure', damageBonus: 5 },
  { glyph: '钵', name: '净水钵', desc: '回护一息\n伤害 +2 · 回气 20', quality: 'buddhist', damageBonus: 2 }
];

/**
 * 战斗场景总控（2D 正交剖面侧视 · 大世界 + 跟随镜头）。
 *
 * 节点层级：
 *   Battle
 *     ├─ Background              750×1334 画布底
 *     ├─ Viewport               750×1000 视口（触摸只绑这一层）
 *     │    └─ World             整张非对称大地图，按相机中心取反位移
 *     │         ├─ L1 远景视差 / 山崖剪影
 *     │         ├─ L2 房间 / 地板线 / 梯子 / 功德封门
 *     │         └─ L3 搜索点 / 撤离点 / 怪潮 / 主角 / 飘字
 *     └─ L4 HUD（顶部、底部、小地图、坚守胶囊、横幅、法器槽、弹窗）
 *
 * 视角仍是「正交剖面侧视」（无透视、无消失线），但世界尺寸远大于视口：
 * 相机以主角为中心做指数平滑并按世界边界钳制，一屏只看得到 1~1.6 层；
 * 房间随主角推进逐一点亮迷雾，小地图负责保持方位感。
 *
 * 所有玩法子系统只认「世界坐标」；触摸时由 BattleCamera.toWorld() 把视口局部坐标反算成世界坐标，
 * 因此移动 / 搜索 / 战斗 / 撤离完全不感知镜头在哪，服务端也只需按结算摘要复核。
 */
@ccclass('BattleScene')
export class BattleScene extends Component {
  private trial!: TrialRuntime;
  private state!: BattleState;
  private viewport!: Node;
  private world!: Node;
  private camera!: BattleCamera;
  /** 前段墙层：z > STAND_Z 的墙面/门框画在角色之上，后段墙与端面留在底图。 */
  private frames: WallFrontLayer | null = null;
  /** v38k：前景柱层（由底图实测的柱子矩形做 stencil），有底图时取代几何遮挡 */
  private fgPosts: LevelArtForeground | null = null;
  /** v39：遮挡统一管理器（注册 → 统一 sync）；箱体关卡用 FIXED_DEPTH，自由纵深场景切 Y_SORT */
  private readonly occlusion = new OcclusionSystem();
  private playerNode!: Node;
  private avatar!: PlayerAvatar;
  private enemyLayer!: Node;
  private doorNode!: Node;
  private doorCaption!: Label;
  /** v38g：搭建平台的贴图门（开关动画 / 门血条 / 小兵破坏） */
  private doorHandles: LevelArtDoorHandle[] = [];
  /** v38g：技能/分身层，位于角色之上、前墙之下，防止武器/分身压过墙体 */
  private fxLayer!: Node;
  private spotNodes: Node[] = [];
  private spotLabels: Label[] = [];
  private roomNodes: Node[] = [];
  private roomOpts: BoxRoomOptions[] = [];
  private cullNodes: Node[] = [];
  /** true = 本局用箱体关卡（v6.8 分层箱体），房子整体一次画完，不再逐间拼接 */
  private levelMode = false;
  /** true = 本关有整关底图；前墙遮挡用同一张底图裁切，不画程序化褐墙 */
  private levelUsesArt = false;
  /** true = 本关带 artFg（手标遮挡矩形）；fgOnly 时几何前墙层让位 */
  private levelUsesFg = false;
  /** 遮挡调试层（只画线，不参与遮挡）；null = 本关没底图或已关掉 localStorage.gk.occlDebug */
  private occlDebug: LevelArtOcclusionDebug | null = null;
  /** 关卡数据在、但绘制抛异常（多见于 JSON 被写坏）—— 降级原因要和「没数据」分开说 */
  private levelPainFailed = false;
  /** 取景：镜头倍率（箱体关卡 = 一间房铺满屏宽；老地图 = BattleLayout.cameraZoom） */
  private camZoom: number = BattleLayout.cameraZoom;
  /** 取景被「纵向红线」顶住了没有（日志用：告诉人为什么改 levelViewRooms 没反应） */
  private camZoomByHeight = false;
  /** 取景：主角相对视口中心的偏移，正值把主角压到屏幕上方 */
  private camOffsetY = 0;
  /** 取景：横向吸附到主角所在房间中心（一间房 = 一屏时必须开） */
  private camSnap = false;
  /** 取景：相机视口高（箱体关卡 = 整块画布高，老地图 = viewH） */
  private camViewH: number = BattleLayout.viewH;
  /** 角色额外缩放（箱体关卡缩小，老地图保持 1） */
  private avatarScale = 1;
  /** 搜索点半径（箱体关卡收小） */
  private spotR: number = BattleLayout.spotRadius;

  private hud!: BattleHUD;
  private popup!: BattlePopup;
  private move!: MoveController;
  private unlock!: RoomUnlock;
  private loot!: LootSystem;
  /** 掉落动画：物件弹出落地、钱币飞向主角 */
  private dropFx!: DropFx;
  /** 搜索点光晕 + 上升光点：2D 粒子，与 spotNodes 同源，时停随本类 update 早退 */
  private spotFx: SpotFx | null = null;
  private combat!: AutoCombat;
  /** 角色远程专属技能：按冷却自动放，不触发角色动作帧 */
  private autoSkill: AutoSkill | null = null;
  /** v49 整栋楼背后的环境层（天幕 / 远景 / 中景 / 呼吸光 / 氛围粒子） */
  private env: EnvironmentBackdrop | null = null;
  private envPreset: EnvPreset | null = null;
  /** 局内技能升级 + 装备属性（卡牌三选一 / 地面装备都写这里，随战斗节点回收） */
  private progression!: SkillProgress;
  /** 地面拾取物：技能卡 / 装备，玩家走过自动拾取 */
  private pickups: GroundPickups | null = null;
  /** 撤离攻坚：战力门槛 + 围攻怪潮 + 缺口伤害 */
  private siege: ExtractSiege | null = null;
  private clock!: HazardClock;
  private extractCtl!: ExtractionController;
  /** v51 撤离点停留进度环（搜索点同款） */
  private extractBar: Graphics | null = null;
  private extractProgress = -1;
  /** v52 目标指引：屏外方向箭头 + 屏内闪烁光环 */
  private guide: ObjectiveGuide | null = null;
  /** v52 场景氛围：灯光呼吸 / 雾带漂移 / 横向风粒子 */
  private atmo: SceneAtmosphere | null = null;
  /** v55 叙事层：房间 NPC / 台词气泡 / 情节横幅 / 文牒结语（不参与玩法判定） */
  private narrative: NarrativeLayer | null = null;
  private fog!: FogOfWar;
  private earlyArmedAt = 0;

  /** H5 / 小游戏页面可见性兜底；Game.EVENT_HIDE 在 Web 上不保证 100% 触发 */
  private visibilityHandler = (): void => {
    if (typeof document === 'undefined') return;
    this.state.suspended = document.hidden;
    this.applyFreeze();
  };

  onLoad(): void {
    this.trial = buildBattleTrial(BattleContext.trialId, BattleContext.spec);
    this.state = createBattleState(this.trial);
    this.applyLoadout();
    // 局内 Build：技能卡三选一 + 地面装备属性都落这里，局外存档不受影响
    this.progression = new SkillProgress(HeroSelect.id);
    this.fog = new FogOfWar(this.state, this.trial);

    box(this.node, 'Background', 750, 1334, 0, 0, StyleSet.hudTop);
    this.buildWorld();

    this.camera = new BattleCamera(
      this.world, this.trial.terrain, this.cullNodes,
      (i: number) => this.onExplore(i),
      {
        zoom: this.camZoom, offsetY: this.camOffsetY, snapRoom: this.camSnap,
        viewW: BattleLayout.viewW, viewH: this.camViewH
      }
    );
    this.camera.snap(this.state);
    this.syncWallFronts();

    this.popup = new BattlePopup(this.node, (v: boolean) => { this.state.paused = v; });

    const s = this.state;
    this.hud = new BattleHUD(this.node, this.world, this.viewport, this.trial, {
      onPause: () => {
        s.manualPaused = !s.manualPaused;
        this.hud.toast(s.manualPaused ? '时停 · 已暂停' : '继续');
        this.applyFreeze();
      },
      onSpeed: () => {
        if (isBattleFrozen(s)) return;
        // v38g：锁定恒定速度，避免 ×2 时玩家一帧冲过多间房 / 搜索点难以停稳
        s.speed = 1;
        this.hud.toast('速度锁定 ×1');
      },
      onBuff: () => {
        if (isBattleFrozen(s)) return;
        s.damageBonus += 6;
        s.artifacts.push({ glyph: '增', name: '伤害增幅', level: 1, damageBonus: 6 });
        this.hud.toast('法器强化：伤害 +6');
        this.hud.render(s, this.camera.center);
      },
      onBag: () => {
        if (isBattleFrozen(s)) return;
        this.popup.showBag(s.bag.slice(0, BattleLayout.backpackSlots));
      },
      onEarlyExtract: () => {
        if (isBattleFrozen(s)) return;
        const now = Date.now();
        if (now - this.earlyArmedAt > 3000) {
          this.earlyArmedAt = now;
          this.hud.toast('再点一次确认提前撤离（只带走功德，不盖文牒）');
          return;
        }
        this.settle(false);
      },
      onMoveAxis: (x: number, y: number) => { this.move.setAxis(x, y); },
      /**
       * 撤出战场：先弹确认，确认后直接回大厅。
       * 确认框里会把「撤出（弃局）」和「紧急撤离（带功德走、不盖文牒）」的区别写给玩家看。
       */
      onExit: () => {
        if (this.popup.isOpen) return;          // 结算 / 失败 / 行囊已经开着，别叠第二层
        const t = Math.floor(s.elapsed);
        const mm = String(Math.floor(t / 60)).padStart(2, '0');
        const ss = String(t % 60).padStart(2, '0');
        const explored = s.explored.reduce((n: number, v: boolean) => n + (v ? 1 : 0), 0);
        this.popup.showExitConfirm(
          [
            `第 ${this.trial.id} 难 · ${this.trial.name}`,
            `用时 ${mm}:${ss}　波次 ${s.wave}　已探 ${explored}/${s.explored.length} 房`,
            `功德 ${Math.floor(s.coin)}　行囊 ${s.bag.length} 件　信物 ${s.objectives.length}/${this.trial.required.length}`,
            '',
            '确认后以上全部弃置，直接回劫簿大厅。'
          ].join('\n'),
          () => this.leave()
        );
      }
    }, {
      // 箱体关卡：场地铺满整屏，HUD 收进左右下角两个胶囊
      compact: this.levelMode,
      viewH: this.camViewH,
      viewY: this.levelMode ? 0 : BattleLayout.mapCenterY
    });

    this.buildSystems();
    this.refreshRooms();   // 初始绘制：迷雾房只画色块，探明后由 BoxRoomRenderer 重绘为 2.5D 箱体
    this.extractCtl.onComplete = () => this.settle(true);
    this.hud.render(s, this.camera.center);
    this.hud.renderBuild(this.progression);   // 局内 Build 胶囊初始态（Lv1 / 攻+0）

    // 关卡搭建平台的地图没接上时，别静默降级——实机看起来就是「配好的场景丢了」。
    // 这里把原因说清楚（多见：构建产物早于 levels/*.json，包里没有关卡数据）。
    if (!this.levelMode) {
      console.warn('[Battle] 未使用关卡数据，已退回 terrain.json 旧模板地形 ·', LevelStore.reason || '原因未知');
      this.hud.toast(this.levelPainFailed
        ? '关卡数据有误 · 已退回备用地形'
        : '关卡数据未载入 · 已退回备用地形');
    }

    // 平台级时停：微信 / 原生切后台走 Game.EVENT_HIDE，H5 切标签用 visibilitychange 兜底
    game.on(Game.EVENT_HIDE, this.onSuspend, this);
    game.on(Game.EVENT_SHOW, this.onResume, this);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.visibilityHandler);
      if (document.hidden) { s.suspended = true; }
    }
    this.applyFreeze();
    EventBus.emit(BattleEvents.READY, this.trial.id);
  }

  /**
   * 局外披挂 → 局内起手数值。
   * 只落在既有的 damageBonus / maxHp 两个字段上：战斗逻辑不为装备新增分支，
   * 暴击在 loadout() 里已经折进伤害，搜索提速目前只影响搜刮手感（lod 提示文案）。
   */
  private applyLoadout(): void {
    const l = Progression.loadout();
    const s = this.state;
    if (l.maxHp > 0) {
      s.maxHp += l.maxHp;
      s.hp = s.maxHp;
    }
    if (l.damage > 0) s.damageBonus += l.damage;

    // 已装披挂直接进「本局法器」列表，HUD 与结算都能看到这局带了什么
    Progression.equipped().forEach(({ slot, item }) => {
      if (MAIN_SLOTS.indexOf(slot) < 0) return;
      s.artifacts.push({
        glyph: item.glyph,
        name: item.name,
        level: Progression.levelOf(item.id),
        damageBonus: item.stat === 'hp' ? 0 : Progression.powerOf(item)
      });
    });
    this.buildLoadoutStrip(l.damage, l.maxHp, l.crit);
  }

  /** 左上角四件披挂的图标条：进关一眼看到这局带了什么 */
  private buildLoadoutStrip(damage: number, maxHp: number, crit: number): void {
    const eq = Progression.equipped().filter(e => MAIN_SLOTS.indexOf(e.slot) >= 0);
    if (!eq.length) return;

    const strip = new Node('Loadout');
    strip.setParent(this.node);
    strip.addComponent(UITransform).setContentSize(228, 62);
    strip.setPosition(-252, 556, 0);
    strip.setSiblingIndex(120);
    box(strip, 'Back', 214, 54, 4, 6, { fill: '#0B1418', border: '#33474F', lineWidth: 1, radius: 27 });

    eq.slice(0, 4).forEach(({ item }, i) => {
      const x = -72 + i * 48;
      pic(strip, 'Eq' + i, item.icon ?? '', 44, x, 8);
      if (!item.icon) text(strip, 'G' + i, item.glyph, 20, Hex.paper, x, 8, 44, 40);
      const lv = Progression.levelOf(item.id);
      if (lv > 1) {
        // 小徽章压在图标右下角，避免数字直接浮在画面上
        box(strip, 'LvBg' + i, 26, 14, x + 12, -7,
          { fill: '#0B1418', border: '#5A6B72', lineWidth: 1, radius: 4 });
        text(strip, 'Lv' + i, `Lv${lv}`, 9, '#E8C96A', x + 12, -7, 26, 12);
      }
    });

    text(strip, 'Sum',
      `起手 伤害+${damage}${maxHp ? ` · 气血+${maxHp}` : ''}${crit ? ` · 暴伤+${crit}%` : ''}`,
      11, '#8FA6AE', 4, -32, 250, 18);
  }

  onDestroy(): void {
    if (this.viewport && this.viewport.isValid) {
      this.viewport.off(Node.EventType.TOUCH_END, this.onMapTouch, this);
    }
    game.off(Game.EVENT_HIDE, this.onSuspend, this);
    game.off(Game.EVENT_SHOW, this.onResume, this);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
    this.combat?.clear();
    this.autoSkill?.destroy();   // 清投射物 + 恢复减速过的敌人速度，节点随 world 一起回收
    this.autoSkill = null;
    this.pickups?.clear();       // 清地面卡牌 / 装备令牌
    this.pickups = null;
    this.siege?.end();           // 撤离攻坚停表
    this.siege = null;
    this.spotFx?.destroy();      // 停掉粒子发射器，节点随 world 一起回收
    this.spotFx = null;
    this.env?.destroy();         // 环境层：停掉视差 / 呼吸光 / 氛围粒子
    this.env = null;
    this.guide?.destroy();       // 目标指引
    this.guide = null;
    this.atmo?.destroy();        // 氛围层
    this.atmo = null;
    this.narrative?.destroy();   // 叙事层
    this.narrative = null;
    EventBus.setFrozen(false);   // 离场复位，避免大厅 Toast 被上一局的时停卡住
  }

  private onSuspend(): void {
    this.state.suspended = true;
    this.applyFreeze();
  }

  private onResume(): void {
    // visibilitychange 可能晚于 EVENT_SHOW，仍隐藏时不提前解冻
    if (typeof document !== 'undefined' && document.hidden) return;
    this.state.suspended = false;
    this.applyFreeze();
  }

  private applyFreeze(): void {
    const frozen = isBattleFrozen(this.state);
    this.hud?.setFrozen(frozen);
    this.spotFx?.setFrozen(frozen);
    this.atmo?.setFrozen(frozen);   // v52：时停时停掉风粒子
    EventBus.setFrozen(frozen);   // 局外 Toast 计时同步冻结
  }

  /** 按本难地形模板铺一张非对称大地图；视口负责裁切，世界负责承载全部世界坐标 */
  private buildWorld(): void {
    const t = this.trial.terrain;
    const level = LevelStore.current;
    this.levelMode = !!level;

    // ——— 取景：箱体关卡「一间房 = 一屏」且铺满整块竖屏，其它地图沿用跟随镜头 ———
    const vh = level ? BattleLayout.canvasH : BattleLayout.viewH;
    const vpY = level ? 0 : BattleLayout.mapCenterY;
    if (level) {
      // v38g：不再「一间房 = 一屏」硬切镜头。保留箱体关卡的放大感，镜头连续跟随玩家。
      //
      // v48c 取景改由两个约束取小值（用户反馈「摄像机视角太大」）：
      //  ① 横向：一屏想看多少间房 —— BattleLayout.levelViewRooms（旧值 1.6，现在 1.15）；
      //  ② 纵向红线：站在最底层时，屋顶也必须还在画面里。
      //     主角被压在屏幕 70% 处（camOffsetY），镜头中心 = 脚下 y + camOffsetY/zoom，
      //     要让「中心 + 半屏」够到屋顶，就得 zoom ≤ (camOffsetY + canvasH/2) / (屋顶y − 最底层y)。
      //     ch1 算出来是 1.71 —— 也就是说按 1.15 间房的取景会被这条红线顶回 1.71，
      //     这正是「再近就会把屋顶裁掉」的临界点，不用手调。
      const footprint = level.box.roomWidth + level.box.depth;
      this.camOffsetY = (LEVEL_PLAYER_SCREEN_Y - 0.5) * vh;   // 先算，纵向红线要用
      const byRooms = BattleLayout.viewW / (footprint * BattleLayout.levelViewRooms);
      const fl = t.floorLines;
      const roofY = fl && fl.length ? Math.max(...fl) : t.worldH / 2;
      const lowY = fl && fl.length ? Math.min(...fl) : -t.worldH / 2;
      const byHeight = roofY > lowY
        ? (this.camOffsetY + BattleLayout.canvasH / 2) / (roofY - lowY)
        : BattleLayout.levelMaxZoom;
      this.camZoom = Math.min(BattleLayout.levelMaxZoom, byRooms, byHeight);
      this.camZoomByHeight = byHeight < byRooms && byHeight < BattleLayout.levelMaxZoom;
      this.camSnap = false;
      // 角色按原尺寸会占满半间屋，缩到与层高相称（旧地图不动）
      this.avatarScale = LEVEL_AVATAR_SCALE;
      this.spotR = LEVEL_SPOT_RADIUS;
    }
    this.camViewH = vh;

    // ——— 视口：老地图 750×1000（上下留给 HUD 带）；箱体关卡直接铺满 750×1334 ———
    const vp = new Node('Viewport');
    vp.setParent(this.node);
    const vt = vp.addComponent(UITransform);
    vt.setContentSize(BattleLayout.viewW, vh);
    vt.setAnchorPoint(0.5, 0.5);
    vp.setPosition(0, vpY, 0);
    // 关键：UITransform 的 contentSize 只用于布局，并不会裁剪子节点。
    // 不挂 cc.Mask 的话，World 里整张大地图会直接溢出到整个画布，
    // 相机虽然在平移，玩家看到的仍是「一屏全览」。
    const mask = vp.addComponent(Mask);
    mask.type = Mask.Type.GRAPHICS_RECT;   // 按 vp 自己的矩形（750×vh）做 stencil 裁剪
    vp.on(Node.EventType.TOUCH_END, this.onMapTouch, this);
    this.viewport = vp;

    // 视口底色放在 Mask 之内、World 之下，随视口一起被裁剪
    box(vp, 'ViewportBg', BattleLayout.viewW, vh, 0, 0, StyleSet.parallax);

    // ——— 大世界：相机只平移这个节点，子节点全部用世界中心坐标 ———
    // camZoom 把世界放大，等效「镜头拉近」：一屏只看得到 viewW/zoom 世界像素
    const world = new Node('World');
    world.setParent(vp);
    world.addComponent(UITransform).setContentSize(t.worldW, t.worldH);
    world.setScale(this.camZoom, this.camZoom, 1);
    world.setPosition(0, 0, 0);
    this.world = world;

    // ——— L1 远景视差：正式版替换为敦煌石窟 / 山崖剪影贴图 ———
    // 背景按「相机可达范围」铺，镜头越过楼体轮廓时不会露出黑边
    box(world, 'Parallax', t.cameraW ?? t.worldW, t.cameraH ?? t.worldH, 0, 0, StyleSet.parallax);
    /**
     * v49 环境层：整栋楼背后的天幕 / 远景 / 中景 + 呼吸光 + 氛围粒子。
     * 插在 Parallax 之后、Cliff / 底图之前，所以它是「楼整体后面」那一层。
     * 有 artBase 的关卡底图不透明，背后看不到东西，改在底图之上叠 wash 模式（见下方 useArt 分支）。
     */
    const ep = envForTrial(
      this.trial.id,
      String((this.trial as any).name || (level && level.name) || ''),
      String((this.trial as any).bossName || '')
    );
    this.envPreset = ep;
    if (!(level && hasLevelArt(level))) {
      this.env = new EnvironmentBackdrop(world, ep, t.cameraW ?? t.worldW, t.cameraH ?? t.worldH);
      this.env.useImages(ep);
      console.log(`[Battle][v49-ENV] 第 ${this.trial.id} 难 · 环境预设 ${ep.id}（${ep.name}）`
        + ` · 视差 ${ep.parallax} · 氛围 ${ep.atmosphere} · 程序化占位${ep.skyImg ? ' + 天空贴图' : ''}`);
    }
    t.cliffs.forEach((c, i) => {
      const n = box(world, 'Cliff' + i, c.w, c.h, c.x, c.y, StyleSet.floorLocked);
      this.cullNodes.push(n);
    });

    // ——— L2 剖切主体：箱体关卡整张一次画完；没有关卡数据时退回旧的逐间拼接 ———
    /** 每面墙的前段：主角建好之后叠在他之上（后段墙与端面已在底图里） */
    let wallFronts: WallFront[] = [];
    if (level) {
      // 画不出来也不能让整局崩掉：出错就退回逐间拼接
      try {
        // —— 搭建平台替换的美术素材：有整关底图时底图就是唯一的墙体表现 ——
        // v34：底图里已经画好了墙/地板/门洞/柱子，程序化后墙(split.back)和前墙
        // (split.front)一起关掉，否则就是「新素材 + 旧褐色墙块」双层并存。
        // 人物遮挡改由底图自身的柱子完成；程序化墙只在没有底图时兜底。
        const useArt = hasLevelArt(level);
        this.levelUsesArt = useArt;
        let backCmdCount = 0;
        console.log('[Battle][v35-ART] 关卡素材判定：artBase=' +
          (level.artBase || '(空)') + ' · artDoors=' + (level.artDoors || []).length +
          ' → ' + (useArt ? '素材底图 + 底图裁切遮挡' : '程序化墙'));
        // 前墙分层两种模式都要：有底图时它只作为「底图裁切遮挡」的裁剪形状，
        // 没底图时才作为程序化褐墙画出来。
        const split = paintLevelSplit(level);
        wallFronts = split.front;
        if (useArt) {
          const art = attachLevelArt(world, level, t.worldW, t.worldH);
          art.nodes.forEach(n => this.cullNodes.push(n));
          // v49：底图不透明 → 背后那层看不见，改为「氛围洗色」叠在底图之上、
          // 门 / 搜索点 / 敌人之下。没有美术图也能看到呼吸光 + 飘动的尘埃/火星。
          if (this.envPreset) {
            this.env = new EnvironmentBackdrop(
              world, this.envPreset, t.cameraW ?? t.worldW, t.cameraH ?? t.worldH, true);
            const baseIdx = art.nodes.length ? art.nodes[0].getSiblingIndex() : 0;
            this.env.root.setSiblingIndex(baseIdx + 1);
            console.log(`[Battle][v49-ENV] 第 ${this.trial.id} 难 · 底图关卡启用氛围洗色`
              + ` · 预设 ${this.envPreset.id}（${this.envPreset.name}）`);
          }
          this.doorHandles = art.doors;
          this.doorHandles.forEach(d => { d.layer = layerOfY(t, d.y); });
          const archCount = (level.artDoors || []).filter((d: any) => Number(d.arch) > 0).length;
          console.log(`[Battle] 关卡美术素材已接入：底图 ${level.artBase} · 贴图门 ${(level.artDoors || []).length} 扇 · 圆顶门 ${archCount} 扇`);
        } else {
          backCmdCount = split.back.length;
          const n = BoxLevelRenderer.build(world, split.back, t.worldW, t.worldH);
          this.cullNodes.push(n);
        }
        // 一行自检：房间全黑 / 整栋楼不见时，先看这里是不是 0 条指令
        // 版本号用于确认预览是否吃到新代码；
        //   v24 = z 固定面（门洞侧壁 + 前后端面）改用主墙色，消除门楣方板色差；
        //   v25 = 普通迷雾格去掉 fogEdge 描边；
        //   v26 = 底图补全前段墙，非人物楼层的墙不再「只画一半」；
        //   v27 = 梯子顶端伸进楼板洞口（洞外被后画的楼板盖住、洞内露出）；
        //   v28 = 描边只给门洞左右两根柱子（wallEdge），门洞上方横墙不描；
        //   v29 = 柱子轮廓改用独立 line 画在最后，不再被后画的端面盖住右边缘。
        //   v30 = 柱子只留内侧竖边（误删了整条竖线和外侧）——已废弃；
        //   v31 = 4 条竖线全截半（错）——已废弃；
        //   v32 = 4 条竖线按内侧/外侧区分：外沿(z=0/1)完整到墙顶、内沿(z1/z2)到门洞顶；门楣横线沿门洞上沿。全部由门洞参数实时算，调门宽自动跟随。
        //   v35 = 有底图时前墙不再画程序化褐墙，改用同一张底图按前墙多边形裁切遮挡人物。
        // 跟逻辑无关，重启预览（或清 H5 缓存）即可。
        const wallLayers = Array.from(new Set(wallFronts.map(f => f.layer))).sort().join('/');
        console.log(`[Battle] 箱体关卡「${level.name}」程序化后墙 ${backCmdCount} 条指令 · ${wallFronts.length} 面前墙(层 ${wallLayers}) · 世界 ${Math.round(t.worldW)}×${Math.round(t.worldH)} · 镜头 ${this.camZoom.toFixed(2)}× (${Math.round(BattleLayout.viewW / this.camZoom)}×${Math.round(BattleLayout.canvasH / this.camZoom)} 世界像素${this.camZoomByHeight ? ' · 受「屋顶不得出画」限制' : ''}) · 墙/门 v35-ART`);
      } catch (e) {
        console.error('[BattleScene] 箱体关卡绘制失败，退回逐间拼接：', e);
        this.levelMode = false;
        this.levelPainFailed = true;
      }
    }
    if (!this.levelMode) {
      t.rooms.forEach((r, i) => {
        // Cocos 内直接绘制 2.5D 箱体：单房拼接、相邻共用一道 45° 斜墙、内墙才开门、外墙无门
        const opts = BoxRoomRenderer.optionsFor(t.rooms as any, i, BOX_SIZE);
        const n = BoxRoomRenderer.create(world, 'Room' + i, r.w, r.h, r.x, r.y, opts);
        text(n, 'Label', r.name, 14, Hex.paper3, -r.w / 2 + 56, r.h / 2 - 22, 110, 26);
        this.roomNodes.push(n);
        this.roomOpts.push(opts);
        this.cullNodes.push(n);
      });

      t.floorLines.forEach((fy, i) => {
        box(world, 'FloorLine' + i, t.worldW, 4, 0, fy, StyleSet.floorLine);
        text(world, 'FloorCaption' + i, LAYER_NAMES[i] ?? `第 ${i + 1} 层`,
          11, Hex.paper3, -t.worldW / 2 + 40, fy + 16, 90, 22);
      });

      t.ladders.forEach((l, i) => {
        const h = l.yTop - l.yBottom;
        const n = new Node('Ladder' + i);
        n.setParent(world);
        n.addComponent(UITransform).setContentSize(26, h);
        n.setPosition(l.x, (l.yTop + l.yBottom) / 2, 0);
        const g = n.addComponent(Graphics);
        g.strokeColor = hexColor(Hex.paper3);
        g.lineWidth = 2;
        const hw = 13;
        g.moveTo(-hw, -h / 2); g.lineTo(-hw, h / 2);
        g.moveTo(hw, -h / 2); g.lineTo(hw, h / 2);
        for (let y = -h / 2 + 14; y < h / 2; y += 22) {
          g.moveTo(-hw, y); g.lineTo(hw, y);
        }
        g.stroke();
      });
    }

    const gt = t.gate;
    this.doorNode = box(world, 'Door', gt.w, gt.h, gt.x, gt.y, StyleSet.door);
    text(this.doorNode, 'Glyph', '封', 14, Hex.text, 0, 0, 40, 56);
    this.doorCaption = text(world, 'DoorCaption', `功德 ${this.trial.doorCost} 开封门`,
      12, Hex.gold, gt.x, gt.y + 52, 240, 26);

    // ——— L3 角色与交互层 ———
    this.trial.spots.forEach((sp, i) => {
      const style = sp.type === 'action' ? StyleSet.spotAction : StyleSet.spot;
      const n = circle(world, 'Spot' + i, this.spotR, sp.x, sp.y, style);
      const l = text(n, 'G', sp.glyph, 16,
        sp.type === 'action' ? Hex.jade : Hex.gold,
        0, 0, this.spotR * 2, this.spotR * 2);
      this.spotNodes.push(n);
      this.spotLabels.push(l);
    });

    const ex = t.extract;
    const exNode = circle(world, 'Extract', this.trial.extractRadius,
      ex.x, ex.y, StyleSet.extract);
    text(exNode, 'L', '撤离点', 16, Hex.jade, 0, 0,
      this.trial.extractRadius * 2, this.trial.extractRadius * 2);
    /** v51：撤离点的停留进度环，位置和搜索点一致，画在圆牌外圈 */
    const eb = new Node('ExtractDwell');
    eb.setParent(exNode);
    eb.addComponent(UITransform).setContentSize(2, 2);
    this.extractBar = eb.addComponent(Graphics);

    const layer = new Node('Enemies');
    layer.setParent(world);
    layer.addComponent(UITransform).setContentSize(t.worldW, t.worldH);
    layer.setPosition(0, 0, 0);
    this.enemyLayer = layer;

    // 迷雾层：盖住未解锁房间里的搜索点 / 撤离点 / 敌人，但主角在其之上始终可见；
    // 暗角层挂在 Viewport 内，固定屏幕、不随镜头移动。两者都由游戏 dt 驱动。
    this.fog.build(world, vp, vh);

    // 主角：出战角色的 Q 版序列帧（脚底对齐地板线），角色来自大厅的名册选择。
    // 四个角色共用同一套驱动代码，差异全在 core/Characters.ts 的注册表里。
    this.avatar = new PlayerAvatar(world, t.start.x, t.start.y, HeroSelect.id);
    // 一间房 = 一屏后原尺寸角色会占掉半间屋，箱体关卡统一缩一档
    this.avatar.bodyScale = this.avatarScale;
    this.playerNode = this.avatar.node;

    // v38g：分身/弹道挂这一层——在角色之上，但在前墙遮挡层之下，
    // 避免长武器和分身画到墙外（之前直接挂 world，新节点总排在前墙之后）。
    const fx = new Node('FxLayer');
    fx.setParent(world);
    fx.addComponent(UITransform).setContentSize(t.worldW, t.worldH);
    fx.setPosition(0, 0, 0);
    this.fxLayer = fx;

    /**
     * 前段墙层（下）：z > STAND_Z 的墙面、门框与 z=1 的近端端面画在角色之上；
     * z < STAND_Z 的后段留在底图。
     * 节点按当前楼层和已探明房间启用，防止跨楼层遮挡或前段墙越过迷雾。
     *
     * v38l 纠错：v38k 为了让柱子对齐美术，把这一层整个停掉了 —— 结果「柱子」是准了，
     * 但门垛/墙垛/端面这些**前置的墙**彻底没人遮，人物直接漏出来。
     *
     * v41c 定论（有调试层截图佐证）：**有 artFg 就只留美术遮挡**。
     *
     * 调试层实测：artFg 的彩色框贴着底图柱子，位置是对的；而本层的多边形是按箱体几何
     * 算的墙体正面，和 AI 底图系统性错开——画面上表现为「房间中间凭空冒出几片墙」，
     * 完全不是墙壁和柱子该在的地方（用户截图红框圈的就是这些）。
     * 所以本层只在「没有 artFg」时兜底；有 artFg 的关卡不再叠加。
     * 反过来留一个逃生阀：关卡 JSON 写 "wallFront": true 可以强制保留本层
     * （万一某个关卡美术矩形漏标了墙根，又不想马上补数据）。
     */
    const fgRects = level && this.levelUsesArt && Array.isArray(level.artFg) ? level.artFg.length : 0;
    this.levelUsesFg = fgRects > 0;
    const keepWallFront = !!(level && (level as any).wallFront === true);
    const useWallFront = wallFronts.length > 0 && (!this.levelUsesFg || keepWallFront);
    if (useWallFront) {
      const texture = this.levelUsesArt && level && level.artBase
        ? {
            base: level.artBase,
            levelBox: {
              plateThickness: level.box.plateThickness,
              artFit: level.artFit
            },
            worldW: t.worldW,
            worldH: t.worldH
          }
        : null;
      this.frames = new WallFrontLayer(world, wallFronts, t.worldW, t.worldH, texture);
      console.log('[Battle][v38l] 前墙遮挡层：' +
        (texture ? '同底图裁切（墙挡人）' : '程序化墙') + ' · ' + wallFronts.length + ' 面');
    } else if (wallFronts.length && this.levelUsesFg) {
      console.log(`[Battle][v41c] 几何前墙 ${wallFronts.length} 面不画（本关有 artFg ${fgRects} 条）：` +
        `几何墙体与底图系统性错位，画出来就是「房间中间凭空多出几片墙」`);
    }

    /**
     * v38k 前景柱层（业界 Foreground Layer），排在墙层之后 = 最上面。
     *
     * 有整关底图时，柱子的遮挡区域改由「底图实测的柱子矩形」决定，而不是几何墙深：
     * 几何前墙只把墙厚前 1/2（~17px）当遮罩，底图柱子实际有 35px，且底图柱位与
     * 几何墙位系统性错位几十像素 —— 这就是「人物站在柱子旁却不被挡」的根因。
     * 柱层用同一张底图 + 柱子矩形 stencil 盖在角色之上，遮挡区域 = 美术实际区域。
     *
     * 放在墙层之上：柱矩形边界是实测的精确边界，让它压住几何墙那条粗边界。
     * 没有 artFg 数据的关卡返回 null，只靠墙层兜底。
     */
    if (level && this.levelUsesArt) {
      // v44：把各层地面线一起传下去 —— 前景层改按「矩形纵向位置」判层，不再信行号
      // （行号整体反了的情况见 resolveFgLayer 注释：那一层会一条都不亮）
      this.fgPosts = attachLevelForeground(world, level, t.worldW, t.worldH, t.floorLines);
      if (this.fgPosts) {
        this.cullNodes.push(this.fgPosts.node);
        const n = (level.artFg || []).length;
        console.log(`[Battle][v38l] 前景柱层已接入：${n} 根柱子 · 按人物楼层启用 · 叠加在前墙层之上`);
      }
      // 调试层：把 artFg 矩形（按地形层配色、标「行→层」）描出来；
      // 几何前墙只在「本关真的还在用它」时才描，免得画一堆不参与遮挡的线反而看不懂。
      // 只画线不参与遮挡，压在最上面；localStorage.gk.occlDebug = 0 可关。
      const dbg = attachOcclusionDebug(world, level, t.worldW, t.worldH, wallFronts, useWallFront,
        { limits: t.walkLimits || [], floorLines: t.floorLines });
      if (dbg) this.occlDebug = dbg;   // 不进 cullNodes：调试层要一直看得见，别被视锥剔除掉
    }

    /**
     * ——— v39 遮挡统一管理器 ———
     *
     * 以前「谁在人物前面」散在三处：LevelBoxPainter 手写纵深拆分、
     * WallFrontLayer 自己判楼层、LevelArtForeground 自己判楼层，
     * 每加一种遮挡物都要回 BattleScene 再加一条 sync 调用。
     * 现在统一成：**注册参与者 → 每帧一次 sync**，顺序由注册先后决定（后注册的盖在上面）。
     *
     * 新增遮挡物（树、家具、机关、前景屋檐）时只需要：
     *   1. 在关卡数据里给它加一条记录（纵深区间或美术矩形）；
     *   2. 在这里 register 一个 updater，决定它什么时候显示。
     * 不再需要改排序公式，也不需要每次让程序员重新判断「该在人物前还是后」。
     */
    this.occlusion.bindWorld(world);
    this.occlusion.register('occl-debug', ctx => {
      this.occlDebug?.sync(ctx.playerLayer);
    });
    this.occlusion.register('wall-fronts', ctx => {
      this.frames?.sync(ctx.playerLayer, ctx.playerX, ctx.rooms, ctx.explored);
    });
    this.occlusion.register('art-foreground', ctx => {
      this.fgPosts?.sync(ctx.playerLayer, ctx.rooms, ctx.explored);
    });
    console.log(`[Battle][v39] 遮挡管理器就绪：${this.occlusion.participantCount} 个参与者 · ` +
      `模式 ${this.occlusion.mode} · 主角/小兵/分身脚底已统一（差 0px）`);

    /**
     * v51：删掉 World 内那两条 ForegroundTop/Bottom 压边。
     *
     * 它们画在 worldH/2 ± 11，而屋顶地板线是 floorLines[0] ≈ worldH/2 − 32，
     * 角色站上屋顶后腰部正好落进这条 22px 的深色带里；又因为它在 World 子节点末尾
     * 创建、z 序高于主角，表现就是「楼顶一条黑边遮住了人物」。
     * 屏幕级的 EdgeTop / EdgeBottom 仍然存在，负责视口上下收边；
     * 世界外的空白现在由 v49 环境层（cameraW × cameraH）铺满，不需要这两条兜底。
     */
    box(vp, 'EdgeTop', BattleLayout.viewW, 22, 0, vh / 2 - 11, StyleSet.foreground);
    box(vp, 'EdgeBottom', BattleLayout.viewW, 22, 0, -vh / 2 + 11, StyleSet.foreground);

    // 箱体关卡：屏幕下方是一条平台（不是房子）——压低地平线，把下层楼体挡在前景之后
    if (level) this.buildApron(vp, vh);

    // v52 目标指引：世界光环挂在 World 末尾，屏幕箭头挂在 Viewport 末尾
    this.guide = new ObjectiveGuide(world, vp, vh);
    this.guide.bind(this.trial, this.trial.doorCost);

    // v52 氛围：灯光配色跟随本关环境预设（寺夜暖灯 / 龙窟冷光）
    this.atmo = new SceneAtmosphere(world, t,
      (this.envPreset && this.envPreset.light) || '#F2B45C',
      (this.envPreset && this.envPreset.skyBottom) || '#3A4E52');

    // v55 叙事层：只讲故事，不改判定。NPC 挂在主角之前，不进任何玩法数组。
    this.narrative = new NarrativeLayer(world, vp, t, this.trial.id, vh,
      level ? (level.entities || []).filter(e => e.type === 'npc') : []);
  }

  /**
   * 屏幕下方的前景平台。
   *
   * 箱体关卡「一间房 = 一屏」后，主角脚底恒定落在视口高度的 30% 处，
   * 再往下就是更低的楼层 —— 但玩家不需要看见它们（会误以为还能往下走）。
   * 这里在脚底下方压一块台子：一条亮台面 + 崖壁剪影，
   * 视觉上「人是站在平台上往楼里看」，与参考图的构图一致。
   *
   * 挂在 Viewport 内 → 固定屏幕、不随镜头移动；同一帧里最后绘制 → 盖住世界与迷雾。
   */
  private buildApron(vp: Node, vh: number): void {
    const half = vh / 2;
    // v38i：旧值 floor=-vh*0.2、top=floor-44 → 台面顶边在视口底往上约 356px，
    // 折合 ~269 世界单位 ≈ 1.5 层楼高，把最底层房间下半截整层盖住（用户截图反馈
    // 「地形把一层都遮挡住了」）。apron 固定在视口，本不该随人上移，但盖住的范围太大。
    // 现在把台面压到视口最底部一条窄边（底往上约 96px），只做收边装饰，
    // 不再遮挡任何房间楼层，也不随人物上楼改变覆盖范围。
    const top = -half + 96;           // 台面顶边：距视口底 96px（约 72 世界单位）
    const n = new Node('Apron');
    n.setParent(vp);
    n.addComponent(UITransform).setContentSize(BattleLayout.viewW, vh);
    n.setPosition(0, 0, 0);
    const g = n.addComponent(Graphics);
    const hx = hexColor;
    const W = BattleLayout.viewW;

    // ——— 台体（前景剪影）———
    g.fillColor = hx('#191410');
    g.rect(-W / 2, -half, W, top + half);
    g.fill();

    // ——— 台面：45° 斜铺的石板面，越靠下越暗 ———
    // 上沿一条亮线勾出台阶边，读起来才像「站在台子上」而不是掉进黑块里
    g.fillColor = hx('#6B5232');
    g.rect(-W / 2, top, W, 3);
    g.fill();
    g.fillColor = hx('#3A2C1B');
    g.rect(-W / 2, top - 26, W, 26);
    g.fill();
    g.fillColor = hx('#2A2015');
    g.rect(-W / 2, top - 34, W, 8);
    g.fill();

    // 石板缝：斜向短线，暗示台面朝观察者铺出来
    g.strokeColor = hx('#171310');
    g.lineWidth = 2;
    for (let x = -W / 2; x < W / 2; x += 46) {
      g.moveTo(x, top - 26);
      g.lineTo(x + 22, top);
    }
    g.stroke();

    // ——— 崖壁剪影：错落石块，让台沿不是一条死直线 ———
    const rock = (cx: number, w: number, h: number): void => {
      g.fillColor = hx('#1E1810');
      g.moveTo(cx - w / 2, top - 30);
      g.lineTo(cx - w * 0.18, top + h);
      g.lineTo(cx + w * 0.22, top + h * 0.66);
      g.lineTo(cx + w / 2, top - 30);
      g.close();
      g.fill();
    };
    rock(-356, 168, 30);
    rock(-196, 88, 13);
    rock(148, 74, 10);
    rock(342, 186, 34);

    // 台体深处再压一层更暗的块，形成前后两级（近处更黑）
    g.fillColor = hx('#120E0A');
    g.rect(-W / 2, -half, W, 44);
    g.fill();
  }

  /**
   * 每帧（以及换层 / 探明 / 开门后）用同一份上下文刷新全部遮挡层。
   *
   * v39：不再逐个 `frames?.sync(...)` / `fgPosts?.sync(...)` —— 顺序与参数口径
   * 由 OcclusionSystem 统一收口，这里只负责喂一次「人站在哪一层、哪一边」。
   */
  private syncWallFronts(): void {
    this.occlusion.sync({
      playerLayer: this.state.layer,
      playerX: this.state.player.x,
      rooms: this.trial.terrain.rooms,
      explored: this.state.explored
    });
  }

  /** 房间样式三态：未探索迷雾 / 撤离层锁定 / 已点亮 */
  private refreshRooms(): void {
    // 箱体关卡是整张一次画完的，房间不单独重绘；迷雾由 FogOfWar 自己那层负责
    if (this.levelMode) return;
    const s = this.state;
    this.trial.terrain.rooms.forEach((r, i) => {
      const fogged = !s.explored[i];
      const locked = r.layer === this.trial.extractLayer && !s.unlocked;
      const style = fogged ? StyleSet.floorFog : (locked ? StyleSet.floorLocked : StyleSet.floor);
      const opts = this.roomOpts[i];
      if (opts) opts.plain = fogged || locked;
      const g = this.roomNodes[i].getComponent(Graphics);
      if (g && opts) BoxRoomRenderer.paint(g, r.w, r.h, opts, style);
    });
  }

  private onExplore(i: number): void {
    this.refreshRooms();
    if (this.hud) this.hud.toast('探明 · ' + this.trial.terrain.rooms[i].name);
  }

  private buildSystems(): void {
    const s = this.state;
    const toast = (msg: string): void => this.hud.toast(msg);
    const render = (): void => this.hud.render(s, this.camera.center);

    // 掉落动画层：与搜索点 / 主角同挂 World、共用世界坐标，落地高度取自本层地板线
    this.dropFx = new DropFx(this.world, this.trial.terrain.floorLines,
      () => ({ x: s.player.x, y: s.player.y }));

    // 搜索点光晕 + 光点：挂在已有 spotNodes 下，不碰 LootSystem 的三态重绘逻辑
    this.spotFx = new SpotFx(this.world, this.spotNodes, this.trial, this.spotR);

    this.move = new MoveController(s, this.trial, toast,
      // v37d：行走打断搜索（回调运行时 loot 已创建）
      () => this.loot ? this.loot.cancelSearch() : false);
    this.unlock = new RoomUnlock(s, this.trial, this.doorNode, this.doorCaption,
      () => this.refreshRooms(), toast);
    this.combat = new AutoCombat(s, this.trial, this.enemyLayer, {
      damage: (x, y, v) => this.hud.damage(x, y, v),
      toast,
      onChange: render,
      // v38g：小兵被关闭的门挡住时改为砸门
      doorBlock: (x, y) => this.blockingDoor(x, y),
      damageDoor: (d, amount) => this.damageDoor(d, amount),
      // 小怪死亡掉技能卡（Boss 必掉 / 小兵概率）
      // v37d：落点必须夹到「可走区间内侧」，否则敌人死在房间外时卡牌掉出房间、
      // 玩家永远走不到（用户截图反馈）。层取敌人所在层，越界回退玩家当前层。
      onMonsterDie: (x, y) => {
        const t = this.trial.terrain;
        let layer = layerOfY(t, y);
        if (layer < 0 || layer >= t.floorLines.length) layer = s.layer;
        const safeX = clampWalkX(t, layer, x, 24);   // 内缩 24px，令牌不贴墙/不掉出房间
        const ground = groundYOf(t, layer);
        this.pickups?.spawnCard(safeX, ground, ground);
      }
    }, this.progression);
    // 远程技能挂在 world（世界坐标）下，命中统一回 AutoCombat.hurt 结算
    /**
     * v48b：技能静默角标。
     * 「某个角色不放技能」这类问题，光看画面永远分不清是没怪、没视野还是没拿到技能定义；
     * 控制台日志在手机上又看不见。这块小字只在「有活怪却 3 秒没放」时出现，
     * 顺手把活怪 / 视野内 / 射程内三个计数写在屏幕上，施法一恢复就自己消失。
     */
    const skillDiag = text(this.viewport, 'SkillDiag', '', 12, '#FF7A6A',
      0, this.camViewH / 2 - 132, 700, 20);
    skillDiag.node.active = false;
    this.autoSkill = new AutoSkill(s, this.trial, this.fxLayer, {
      hurt: (e, dmg) => this.combat.hurt(e, dmg),
      toast,
      debug: (msg: string) => {
        if (!skillDiag.node.isValid) return;
        skillDiag.string = msg;
        skillDiag.node.active = !!msg;
      },
      // 镜头视口 → 世界坐标范围：远程技能按「看得见」索敌，上下层、左右斜向都能打
      view: () => {
        const c = this.camera.center;
        return {
          cx: c.x, cy: c.y,
          halfW: BattleLayout.viewW / (2 * this.camZoom),
          halfH: this.camViewH / (2 * this.camZoom)
        };
      }
    }, this.progression, AvatarLayout.scale * this.avatarScale);
    this.clock = new HazardClock(s, this.trial, {
      spawnWave: extra => this.combat.spawnWave(extra),
      spawnBoss: () => this.combat.spawnBoss(),
      banner: (title, num) => this.hud.banner(title, num)
    });
    // 撤离攻坚：战力不足会被围攻压垮，达标可站桩撑满倒计时
    this.siege = new ExtractSiege(s, this.trial, this.progression, {
      spawnWave: (mob, elite, hpMul) => this.combat.spawnSiegeWave(mob, elite, hpMul),
      toast,
      banner: (title, num) => this.hud.banner(title, num)
    });

    this.extractCtl = new ExtractionController(s, this.trial, {
      banner: (title, num) => this.hud.banner(title, num),
      toast,
      progress: (ratio) => this.paintExtractProgress(ratio),
      onSiegeBegin: () => {
        const seconds = this.siege!.begin();
        this.hud.renderBuild(this.progression);
        return seconds;
      }
    });
    this.loot = new LootSystem(s, this.trial, this.spotNodes, this.spotLabels, {
      onArtifact: () => this.openArtifactChoice(),
      onChange: render,
      toast,
      // 每次搜索完成，顺手发一片本难的故事碎片（发完即止，不重复）
      onSpotComplete: (i: number) => this.pickStoryFragment(i),
      // 搜完瞬间的掉落动画：物件落地、钱币飞身
      onDrop: (rec, x, y) => this.dropFx.spawn(rec, x, y),
      // 搜完按品质概率掉装备，落地面等玩家走过自动装备
      // v37d：同样夹到可走区间，避免装备掉出房间拿不到
      onEquipDrop: (roll: EquipRoll, x: number, y: number) => {
        const t = this.trial.terrain;
        let layer = layerOfY(t, y);
        if (layer < 0 || layer >= t.floorLines.length) layer = s.layer;
        const safeX = clampWalkX(t, layer, x, 24);
        const ground = groundYOf(t, layer);
        this.pickups?.spawnEquip(roll, safeX, ground, ground);
      }
    }, this.progression, this.spotR);

    // 地面拾取物系统：技能卡 / 装备共用，玩家走过自动拾取
    this.pickups = new GroundPickups(this.world, {
      player: () => ({ x: s.player.x, y: s.player.y }),
      frozen: () => isBattleFrozen(s),
      onCard: () => this.openSkillCardChoice(),
      onEquip: (roll: EquipRoll) => this.equipGroundItem(roll)
    });
  }

  /** 取不高于 y 的最高一条地板线（掉落令牌的落地基准） */
  private groundUnder(y: number): number {
    const floors = this.trial.terrain.floorLines;
    let best = -Infinity;
    for (const fy of floors) if (fy <= y + 4 && fy > best) best = fy;
    return best === -Infinity ? y - 26 : best;
  }

  /** 走过地面技能卡：抽三张互不相同的卡，弹三选一（弹窗时停由 BattlePopup 统一处理） */
  private openSkillCardChoice(): void {
    const cards = this.progression.draw(Math.random, 3);
    if (!cards.length) { this.hud.toast('技能已臻圆满，无卡可升'); return; }
    this.popup.showSkillCardChoice(cards, (card: SkillCardDef) => {
      this.progression.pick(card);
      const lv = this.progression.levelOf(card.skill);
      this.hud.toast(`习得 ${card.title} · ${card.desc}（Lv${lv}）`);
      this.hud.renderBuild(this.progression);
      this.hud.render(this.state, this.camera.center);
    });
  }

  /** 走过地面装备：即时加到局内 Build，气血上限同步加到战斗状态 */
  private equipGroundItem(roll: EquipRoll): void {
    const summary = this.progression.equip(roll.stat, roll.amount, roll.name);
    const s = this.state;
    if (roll.stat === 'hp') {
      s.maxHp += roll.amount;
      s.hp = Math.min(s.maxHp, s.hp + roll.amount);
    }
    this.hud.toast(`拾得 ${summary}`);
    this.hud.renderBuild(this.progression);
    this.hud.render(s, this.camera.center);
  }

  /**
   * 搜索点 → 故事碎片。
   * 本难一幕有 3~4 片碎片，按点位轮流发：第 i 个点先试第 (i%n) 片，
   * 已被拾过就顺延到下一片未拾的；全齐后不再发，避免重复弹提示。
   */
  private pickStoryFragment(i: number): void {
    const act = StoryBookStore.actForTrial(this.trial.id);
    if (!act || !act.fragments.length) return;
    const list = act.fragments;
    let target: { id: string; title: string } | null = null;
    for (let k = 0; k < list.length; k++) {
      const f = list[(i + k) % list.length];
      if (!StoryBookStore.hasFrag(f.id)) { target = f; break; }
    }
    if (!target) return;
    if (!StoryBookStore.collect(target.id)) return;
    const c = StoryBookStore.fragsOf(act);
    const full = c.have >= c.total;
    this.hud.toast(full
      ? `碎片齐了 · ${target.title}（${c.have}/${c.total}）· 手册里可拼合长卷`
      : `拾得故事碎片 · ${target.title}（${c.have}/${c.total}）`);
  }

  private openArtifactChoice(): void {
    this.popup.showArtifactChoice(ARTIFACT_OPTIONS, o => {
      const s = this.state;
      s.artifacts.push({ glyph: o.glyph, name: o.name, level: 1, damageBonus: o.damageBonus });
      s.damageBonus += o.damageBonus;
      if (o.name === '净水钵') s.hp = Math.min(s.maxHp, s.hp + 20);
      this.hud.toast('获得 ' + o.name);
      this.hud.render(s, this.camera.center);
    });
  }

  /**
   * 地图点击只负责「交互」（封门 / 搜索点 / 撤离点）。
   * 搜索点已支持「走到下方停留即自动拾取」，这里的点击只是立即触发的快捷方式；
   * 移动改由浮动摇杆连续驱动，点空白处不再设定移动目标。
   */
  private onMapTouch(e: EventTouch): void {
    const s = this.state;
    if (isBattleFrozen(s)) return;   // 时停期间一切局内输入都不响应
    // 摇杆手势（按住拖动过）在这里被吞掉，短点击仍放行去做交互
    if (this.hud.consumeTap(e)) return;
    const ui = e.getUILocation();
    const local = this.viewport.getComponent(UITransform)!
      .convertToNodeSpaceAR(new Vec3(ui.x, ui.y, 0));
    // 视口局部坐标 → 世界坐标；命中判定全部用世界坐标
    const p: Point = this.camera.toWorld({ x: local.x, y: local.y });

    if (this.unlock.hit(p)) {
      this.unlock.tryUnlock();
      this.hud.render(s, this.camera.center);
      return;
    }
    const spotIndex = this.loot.hit(p);
    if (spotIndex >= 0 && this.loot.trySearch(spotIndex)) return;
    if (this.extractCtl.hit(p) && this.extractCtl.beginHold()) {
      this.hud.render(s, this.camera.center);
    }
  }

  update(dt: number): void {
    const s = this.state;
    if (!s) return;

    // 统一时停：弹窗 / 手动暂停 / 页面隐藏 / 失败 / 结算，任一成立整个战斗世界冻结。
    // 所有子系统都是普通类、只靠这里驱动，因此一次早退即可停掉刷怪、怪物移动与攻击、
    // 劫气、波次倒计时、坚守倒计时、搜索进度、角色移动、相机、计时与 HUD 动画。
    const frozen = isBattleFrozen(s);
    this.hud.setFrozen(frozen);
    EventBus.setFrozen(frozen);   // 弹窗暂停 / 手动暂停 / 切后台时，Toast 也一起停
    this.spotFx?.setFrozen(frozen); // 粒子由引擎自跑，冻结那帧显式 stopSystem
    if (frozen) return;

    s.speed = 1;   // v38g：玩法速度恒定，x2 按钮不再生效
    const step = Math.min(0.05, dt);
    s.elapsed += step;

    this.move.tick(step);
    this.tickDoors(step);                 // 近门自动开 / 离开关门 / 门血条同步
    this.camera.tick(step, s);            // 平滑跟随 + 探索点亮 + 视锥剔除
    // v49：环境层必须在相机 tick 之后拿中心点 —— 视差按镜头位移反向补偿
    if (this.env && this.envPreset) {
      this.env.tick(step, this.camera.center.x, this.camera.center.y, this.envPreset);
    }
    this.atmo?.tick(step);
    this.narrative?.tick(step, s);
    // v52：目标指引与镜头同一帧，保证「屏内/屏外」判定用的是刚更新过的视口
    if (this.guide) {
      this.guide.tick(step, s, {
        cx: this.camera.center.x, cy: this.camera.center.y,
        halfW: BattleLayout.viewW / (2 * this.camZoom),
        halfH: this.camViewH / (2 * this.camZoom)
      });
    }
    this.syncWallFronts();                // 换层/探明后更新前段墙，只切 active、不重画
    this.fog.tick(step);                  // 迷雾漂移 / 淡出 + 视口暗角（时停时随本函数一起冻结）
    this.loot.tick(step);
    this.dropFx.tick(step);               // 掉落动画：物件落地淡出 / 钱币吸附到主角身上
    // 搜索点光晕呼吸 + 三态同步：loot.tick 之后三态已算完；粒子由引擎自跑，这里只推光晕相位
    // 等级色按每点最近掉落品质（正在搜的用本次预掷结果），光晕/粒子跟着染色
    const grades = this.trial.spots.map((_, i) => this.loot.gradeOf(i));
    this.spotFx?.sync(s.spotRemaining, s.spotCooldown, this.spotR, grades);
    this.spotFx?.tick(step, this.spotR);
    // 搜索完成可能弹出法器二选一 / 结算（都会置 paused），后续子系统本帧不再推进
    if (isBattleFrozen(s)) {
      this.hud.render(s, this.camera.center);
      this.applyFreeze();
      return;
    }

    this.combat.tick(step);
    this.autoSkill?.tick(step);              // 远程专属技能：自动释放，与角色动作互不干扰
    this.pickups?.tick(step);                // 地面卡牌 / 装备：玩家走过自动拾取
    this.siege?.tick(step);                  // 撤离攻坚：缺口围攻伤害（站桩也会掉血）
    // 施法动作计时同样只走游戏时间；时停时本函数已早退，帧与计时一起冻结
    if (s.castT > 0) s.castT = Math.max(0, s.castT - step);
    if (s.hp <= 0) { this.siege?.end(); this.fail(); return; }
    this.clock.tick(step);
    this.extractCtl.tick(step);

    this.loot.refreshNear();
    this.playerNode.setPosition(s.player.x, s.player.y, 0);
    this.avatar.tick(step, s);          // 唐僧部件动画：游戏 dt 驱动，时停时由本函数早退冻结
    if (this.siege) this.hud.setSiegeInfo(this.siege.info);
    this.hud.render(s, this.camera.center);
    this.hud.tick(step);                  // 横幅 / 飘字也按游戏时间推进
  }


  /**
   * v51：撤离点停留进度环 —— 与搜索点同款「暗底轨道 + 金色进度弧 + 末端光点」。
   * ratio=0 时清空，避免撤离结束后留一圈残影。
   */
  private paintExtractProgress(ratio: number): void {
    const g = this.extractBar;
    if (!g || !g.isValid) return;
    const p = Math.max(0, Math.min(1, ratio));
    if (p === this.extractProgress) return;   // 没变化就不重画（空闲帧每帧都会收到 0）
    this.extractProgress = p;
    g.clear();
    if (p <= 0) return;
    const R = this.trial.extractRadius + 12;
    const start = -Math.PI / 2;
    const end = start + Math.PI * 2 * p;
    g.lineWidth = 5;
    g.strokeColor = new Color(7, 22, 28, 200);
    g.arc(0, 0, R, 0, Math.PI * 2, false); g.stroke();
    g.lineWidth = 3;
    g.strokeColor = hexColor(Hex.gold);
    g.arc(0, 0, R, start, end, false); g.stroke();
    g.fillColor = hexColor(Hex.gold);
    g.circle(Math.cos(end) * R, Math.sin(end) * R, 4); g.fill();
  }

  /**
   * v54：门修复 —— 玩家站在门前不动 4 秒，破损门恢复满血、清除裂纹；
   * 未破损但掉过血的门按比例回血。进度环画在门上方，离开 / 移动即清零。
   */
  private tickDoorRepair(dt: number): void {
    const s = this.state;
    if (s.phase !== 'explore' && s.phase !== 'extracting') return;
    const still = Math.hypot(s.moveAxis.x, s.moveAxis.y) < 0.05;
    const REPAIR_SECONDS = 4;
    // 同时只修最近的一扇门，避免一次给整层楼回血
    let near: LevelArtDoorHandle | null = null;
    let nd = 40;
    for (const d of this.doorHandles) {
      if (!d.repairBar.isValid) continue;
      if (s.layer !== d.layer || Math.abs(s.player.x - d.x) > 40) continue;
      // 完好门不需要修
      if (!d.broken && d.hp >= d.maxHp) continue;
      const dist = Math.abs(s.player.x - d.x);
      if (dist < nd) { nd = dist; near = d; }
    }
    for (const d of this.doorHandles) {
      if (!d.repairBar.isValid) continue;
      if (d !== near || !still) { d.repairT = 0; d.repairBar.node.active = false; continue; }
      d.repairT += dt;
      const ratio = Math.min(1, d.repairT / REPAIR_SECONDS);
      d.repairBar.node.active = true;
      this.paintDoorRepairBar(d, ratio);
      if (d.repairT < REPAIR_SECONDS) continue;

      // 修好
      d.repairT = 0;
      d.repairBar.node.active = false;
      d.hp = d.maxHp;
      d.broken = false;
      d.targetFactor = 1;
      this.paintDoorCrack(d, 0);
      this.hud.toast('门已修好 · 重新挡住妖怪');
    }
  }

  /** v54 门修复进度环：与撤离点同款金色弧，画在门上方 */
  private paintDoorRepairBar(d: LevelArtDoorHandle, ratio: number): void {
    const g = d.repairBar;
    g.clear();
    const p = Math.max(0, Math.min(1, ratio));
    const R = 17;
    g.lineWidth = 4;
    g.strokeColor = new Color(7, 22, 28, 190);
    g.arc(0, 0, R, 0, Math.PI * 2, false); g.stroke();
    g.lineWidth = 2.4;
    g.strokeColor = hexColor(Hex.gold);
    g.arc(0, 0, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p, false); g.stroke();
  }

  /** v38g：玩家靠近开门、离开关门；v53：门被打烂后变成「半掩的破门」，不再缩没 */
  private tickDoors(dt: number): void {
    const s = this.state;
    // v50：封门牌实时显示功德进度；攒够 60 走到楼梯口自动开封
    this.unlock.tick();
    this.tickDoorRepair(dt);
    for (const d of this.doorHandles) {
      if (!d.leaf.isValid) continue;
      if (d.broken) {
        // 破门留在门框里：半掩 + 歪斜，看得见碎裂痕迹，但不再挡人 / 挡怪
        d.targetFactor = 0.62;
      } else {
        const near = s.layer === d.layer && Math.abs(s.player.x - d.x) < 34;
        d.targetFactor = near ? 0.08 : 1;
      }
      d.openFactor += (d.targetFactor - d.openFactor) * Math.min(1, dt * 7);
      const f = Math.max(0.08, Math.min(1, d.openFactor));
      // swing<0 的右铰链门：从右侧收起，视觉上不会像平移穿墙
      d.leaf.setScale(f, 1, 1);
      d.leaf.setPosition(d.swing < 0 ? 1 - f : 0, 0, 0);
      // 破损门微微歪斜（贴着切口挂住），完好门归零
      d.leaf.angle = d.broken ? (d.swing < 0 ? -7 : 7) : 0;
      this.paintDoorBar(d);
    }
  }

  /**
   * v53：程序化门板破损 —— 在 1×1 的 inner 局部坐标里画裂纹与破洞，
   * 会随门的仿射（斜门 / 圆顶门）一起变形，不需要额外贴图。
   *
   * @param stage 0=完好、1~2=掉血裂纹、3=彻底破损（大破洞 + 焦边）
   */
  private paintDoorCrack(d: LevelArtDoorHandle, stage: number): void {
    const g = d.crack;
    if (!g || !g.isValid) return;
    g.clear();
    if (stage <= 0) return;

    // 焦黑底：随破损加深，覆盖整扇门但保持半透明，木纹仍看得见
    g.fillColor = new Color(24, 14, 10, stage >= 3 ? 104 : (stage === 2 ? 54 : 24));
    g.rect(0, 0, 1, 1); g.fill();

    // 主裂纹：从门板中上部斜劈下来，逐段折线才有「裂」的感觉
    const cracks: Array<Array<[number, number]>> = [
      [[0.30, 0.94], [0.44, 0.72], [0.36, 0.58], [0.58, 0.36], [0.50, 0.14]],
      [[0.72, 0.88], [0.58, 0.66], [0.68, 0.48], [0.52, 0.26]],
      [[0.16, 0.62], [0.34, 0.50], [0.28, 0.34]]
    ];
    const n = stage >= 3 ? 3 : (stage === 2 ? 2 : 1);
    for (let k = 0; k < n; k++) {
      const pts = cracks[k];
      // 深色宽底 + 亮色细芯，做出裂缝的立体感
      g.lineWidth = 0.036;
      g.strokeColor = new Color(18, 10, 8, 230);
      g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
      g.stroke();
      g.lineWidth = 0.012;
      g.strokeColor = new Color(226, 176, 110, 150);
      g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
      g.stroke();
    }

    // 彻底破损：门板中部一个不规则破洞，露出后面的暗色（用深色多边形模拟）
    if (stage >= 3) {
      g.fillColor = new Color(10, 8, 7, 235);
      const hole: Array<[number, number]> = [
        [0.38, 0.62], [0.56, 0.66], [0.66, 0.52], [0.60, 0.36], [0.44, 0.30], [0.32, 0.46]
      ];
      g.moveTo(hole[0][0], hole[0][1]);
      for (let i = 1; i < hole.length; i++) g.lineTo(hole[i][0], hole[i][1]);
      g.lineTo(hole[0][0], hole[0][1]);
      g.fill();
      // 破洞边缘的木刺
      g.lineWidth = 0.014;
      g.strokeColor = new Color(198, 142, 84, 210);
      g.moveTo(hole[0][0], hole[0][1]);
      for (let i = 1; i < hole.length; i++) g.lineTo(hole[i][0], hole[i][1]);
      g.lineTo(hole[0][0], hole[0][1]);
      g.stroke();
    }
  }

  private paintDoorBar(d: LevelArtDoorHandle): void {
    if (!d.bar.node.isValid) return;
    const g = d.bar;
    g.clear();
    if (d.hp >= d.maxHp && !d.broken) { d.bar.node.active = false; return; }
    d.bar.node.active = true;
    const p = Math.max(0, Math.min(1, d.hp / d.maxHp));
    g.fillColor = new Color(16, 26, 30, 220);
    g.rect(-19, -3, 38, 6); g.fill();
    g.fillColor = d.broken ? new Color(120, 120, 120, 240) : new Color(217, 130, 43, 240);
    g.rect(-19, -3, 38 * p, 6); g.fill();
  }

  /** 小兵面前是否为「挡路的关闭门」 */
  private blockingDoor(x: number, y: number): LevelArtDoorHandle | null {
    const layer = layerOfY(this.trial.terrain, y);
    let best: LevelArtDoorHandle | null = null;
    let bd = 26;
    for (const d of this.doorHandles) {
      if (d.broken || d.openFactor < 0.6 || d.layer !== layer) continue;
      const dx = Math.abs(d.x - x);
      if (dx < bd) { bd = dx; best = d; }
    }
    return best;
  }

  private damageDoor(d: LevelArtDoorHandle, amount: number): void {
    if (d.broken || amount <= 0) return;
    d.hp = Math.max(0, d.hp - amount);
    if (d.hp === 0) {
      d.broken = true;
      d.targetFactor = 0.62;
      this.hud.toast('门被妖怪攻破！');
    }
    // 裂纹随掉血逐步出现：>66% 一道、33~66% 两道、破损 → 破洞 + 焦边
    const ratio = d.hp / d.maxHp;
    const stage = d.broken ? 3 : (ratio <= 1 / 3 ? 2 : (ratio <= 2 / 3 ? 1 : 0));
    this.paintDoorCrack(d, stage);
    this.paintDoorBar(d);
  }

  private fail(): void {
    const s = this.state;
    s.phase = 'failed';
    s.paused = true;
    this.popup.showFail(s.bag.slice(0, 10),
      () => this.settle(false),
      () => {
        s.phase = 'explore';
        s.hp = 60;
        s.reviveCount++;
        this.combat.clear();
        this.pickups?.clear();      // 复活清场：地面卡 / 装备令牌一并收掉，避免叠物
        this.siege?.end();          // 撤离失败复活：攻坚停表，回探索态
        s.bag = s.bag.slice(0, 3);
        this.hud.toast('复活：保留 3 件带出物');
        this.hud.render(s, this.camera.center);
      });
  }

  /**
   * 紧急撤出：直接回大厅，**不结算、不写档、不上报**。
   * 走 BattleEvents.RETURN → SceneRouter.back()，销毁战斗根节点即回收全部局内状态。
   *
   * 与 `settle(false)`（紧急撤离 / 阵亡放弃）的区别就在这三句：
   * 那条路会 Progression.commit + SaveStore.queueRun + 发 RESULT（功德入账、带出物归档），
   * 这条路一句都不做 —— 所以大厅的功德 / 已盖印 / 乾坤袋不会被这一局动到。
   */
  private leave(): void {
    EventBus.emit(BattleEvents.RETURN, 'exit');
  }

  private settle(success: boolean): void {
    const s = this.state;
    if (s.phase === 'settle') return;
    s.phase = 'settle';
    s.paused = true;
    if (success) this.narrative?.showOutro();   // v55：通关结语 + 文牒盖印（只展示）
    this.siege?.end();
    const ok = success && s.actionDone
      && this.trial.required.every(r => s.objectives.includes(r));
    const runId = SaveStore.newRunId(this.trial.id);
    const result: BattleResult = {
      id: this.trial.id,
      runId,
      ok,
      coin: Math.floor(s.coin),
      objectives: [...s.objectives],
      required: [...this.trial.required],
      actionDone: s.actionDone,
      wave: s.wave,
      elapsed: Math.floor(s.elapsed),
      items: s.bag.slice(0, 10),
      gains: [...s.gains],
      terrain: this.trial.terrain.name,
      explored: s.explored.reduce((n, v) => n + (v ? 1 : 0), 0),
      roomCount: this.trial.terrain.rooms.length
    };
    // 带出物写进局外档案：乾坤袋 / 披挂 / 符箓，并盖印解锁下一回章回故事
    Progression.commit(result);
    // 结算先按 runId 入本地待确认队列；接数据库后由上报器逐条 POST /run/settle，
    // 服务端以 runId 做唯一约束，重试 / 断网重传都不会重复发放。
    SaveStore.queueRun(runId, result);
    EventBus.emit(BattleEvents.RESULT, result);
    this.popup.showSettle(result, () => EventBus.emit(BattleEvents.RETURN));
  }
}
