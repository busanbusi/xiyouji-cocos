import {
  _decorator, Component, Node, UITransform, Graphics, Label,
  AssetManager, assetManager, HorizontalTextAlignment, VerticalTextAlignment,
  view, ResolutionPolicy
} from 'cc';
import { Hex, StyleSet, Type, hexColor, drawPanel } from './ThemeTokens';
import { EventBus } from './EventBus';
import { loadTrialSpec } from './TrialConfig';
import { loadTerrainDoc } from './Terrain';
import { LootTableStore } from './LootTable';
import { loadBestiary } from './Bestiary';
import { loadSkillCards } from './SkillProgress';
import { loadSiegeConfig } from './SiegeConfig';
import { loadMinionAnims } from '../battle/MinionAvatar';
import { StoryStore } from './Story';
import { StoryBookStore } from '../story/StoryBookStore';
import { Progression } from './Progression';
import { HeroSelect } from './Characters';
import { SaveStore } from './SaveStore';
import { PlayerProfile, SAVE_KEYS } from './GameData';
import { SceneRouter } from './SceneRouter';
import { LobbyView } from '../ui/LobbyView';
import { Preloader } from './Preload';
import { SplashScreen, SplashTask } from '../ui/SplashScreen';

const { ccclass } = _decorator;

/**
 * 第几帧才允许掀掉 HTML 启动遮罩。
 * 2 是「画完两帧」的最小值，留一点余量挡掉首帧的贴图上传抖动。
 */
const LIFT_COVER_FRAME = 3;

/** UI 层级栈：大厅 → 弹窗 → 遮罩 → Toast，所有弹窗走同一入口 */
export class UIManager {
  private static popupLayer: Node;
  private static stack: Node[] = [];
  private static toasts: Array<{ node: Node; ttl: number }> = [];

  static init(root: Node): void {
    const layer = new Node('PopupLayer');
    layer.setParent(root);
    layer.addComponent(UITransform).setContentSize(750, 1334);
    layer.setSiblingIndex(999);
    this.popupLayer = layer;
  }

  private static ensureMask(): void {
    if (this.popupLayer.getChildByName('Mask')) return;
    const mask = new Node('Mask');
    mask.setParent(this.popupLayer);
    mask.addComponent(UITransform).setContentSize(750, 1334);
    const g = mask.addComponent(Graphics);
    g.fillColor = hexColor('#081014');
    g.rect(-375, -667, 750, 1334);
    g.fill();
    g.node.on(Node.EventType.TOUCH_END, () => UIManager.close());
  }

  static open(panel: Node): void {
    this.prune();
    this.ensureMask();
    const mask = this.popupLayer.getChildByName('Mask')!;
    mask.active = true;
    panel.setParent(this.popupLayer);
    panel.setSiblingIndex(1000);
    this.stack.push(panel);
  }

  static close(): void {
    const panel = this.stack.pop();
    if (panel && panel.isValid) panel.destroy();
    this.prune();
    this.syncMask();
  }

  /**
   * 把已经死掉的节点从栈里剔掉。
   *
   * 有的面板（历史上的 StoryBook）会自己 destroy 而不通知这里，栈里就留下一个空壳。
   * 不清掉的话：下一次 close() 弹的是死节点、真正打开的面板留在屏幕上，
   * 而且栈永远回不到 0 —— 遮罩也就永远不关，表现就是整屏黑。
   */
  private static prune(): void {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      if (!this.stack[i] || !this.stack[i].isValid) this.stack.splice(i, 1);
    }
  }

  /** 遮罩跟着栈走：有面板就亮，没面板就关（唯一真源，别处不要再单独改它） */
  private static syncMask(): void {
    const mask = this.popupLayer && this.popupLayer.getChildByName('Mask');
    if (mask) mask.active = this.stack.length > 0;
  }

  static toast(text: string): void {
    const n = new Node('Toast');
    n.setParent(this.popupLayer);
    const t = n.addComponent(UITransform);
    t.setContentSize(420, 56);
    n.setPosition(0, -420, 0);
    const g = n.addComponent(Graphics);
    drawPanel(g, 420, 56, StyleSet.buttonGhost);
    const l = n.addComponent(Label);
    l.string = text;
    l.fontSize = Type.body;
    l.color = hexColor(Hex.paper);
    l.horizontalAlign = HorizontalTextAlignment.CENTER;
    l.verticalAlign = VerticalTextAlignment.CENTER;
    n.setSiblingIndex(2000);
    this.toasts.push({ node: n, ttl: 1.6 });
  }

  /** Toast 也走游戏时间：切后台 / 系统时停 / 弹窗时不会自行消失 */
  static tick(dt: number): void {
    if (EventBus.isFrozen()) return;
    for (let i = this.toasts.length - 1; i >= 0; i--) {
      const t = this.toasts[i];
      t.ttl -= dt;
      if (t.ttl <= 0) {
        if (t.node.isValid) t.node.destroy();
        this.toasts.splice(i, 1);
      }
    }
  }
}

/** 按章预拉场景资源：主包只留大厅与通用框架，81 关走 Asset Bundle / CDN */
export class ResManager {
  private static bundles = new Map<number, AssetManager.Bundle>();

  /**
   * 已建好的章节 Bundle 白名单。
   * 原型阶段九章 Bundle 尚未产出，未配置的章直接跳过，
   * 避免每次进局都向 assets/chapter-XX/ 发 404 请求、弹「资源包未就绪」。
   * 正式美术接入后，把已导出的章号填进这里（或传 remoteBase 走 CDN）即可自动启用。
   */
  static readonly AVAILABLE_CHAPTERS: ReadonlySet<number> = new Set<number>();

  static preloadChapter(chapter: number, remoteBase = ''): Promise<void> {
    if (this.bundles.has(chapter)) return Promise.resolve();
    if (!remoteBase && !this.AVAILABLE_CHAPTERS.has(chapter)) return Promise.resolve();
    const name = `chapter-${String(chapter).padStart(2, '0')}`;
    const url = remoteBase ? `${remoteBase}/${name}` : name;
    return new Promise((resolve, reject) => {
      assetManager.loadBundle(url, (err, bundle) => {
        if (err || !bundle) { reject(err ?? new Error(`bundle ${name} 未找到`)); return; }
        this.bundles.set(chapter, bundle);
        resolve();
      });
    });
  }

  static bundleOf(chapter: number): AssetManager.Bundle | undefined {
    return this.bundles.get(chapter);
  }

  static releaseChapter(chapter: number): void {
    const b = this.bundles.get(chapter);
    if (b) { assetManager.removeBundle(b); this.bundles.delete(chapter); }
  }
}

/** 挂在场景 Canvas 上的入口；不依赖 prefab，纯代码构建 UI，便于原型阶段零素材启动 */
@ccclass('GameApp')
export class GameApp extends Component {
  private router!: SceneRouter;
  /** 渲染帧计数：只用来决定什么时候掀启动遮罩 */
  private frame = 0;

  onLoad(): void {
    // 竖屏 750×1334 是本项目所有 UI 的设计基准；
    // 工程设置未就绪（或预览 settings.js 仍是默认 1280×720）时在这里兜底，避免界面被裁切。
    view.setDesignResolutionSize(750, 1334, ResolutionPolicy.SHOW_ALL);
    UIManager.init(this.node);

    EventBus.on('ui:toast', (...args) => UIManager.toast(String(args[0])));
    EventBus.on('ui:open', (...args) => UIManager.open(args[0] as Node));
    EventBus.on('ui:close', () => UIManager.close());
    // 进章前预拉该章 Asset Bundle / CDN 资源，失败不阻断进入战斗
    EventBus.on('res:preload', (...args) => {
      ResManager.preloadChapter(Number(args[0])).catch(() => {
        UIManager.toast('本章资源包未就绪，已用占位素材进入');
      });
    });

    // 存档与出战角色必须在建大厅之前就绪：LobbyView 在 addComponent 时就把
    // HeroSelect.id 读进 rosterIdx，晚于这里会出现「大厅显示唐僧、战斗用悟空」。
    SaveStore.init();
    Progression.load();
    HeroSelect.load();

    // ① 过场先立起来。它必须是这一帧第一个铺满屏的东西：
    //    onLoad 在首帧渲染之前跑完，所以哪怕下面大厅建得再慢，玩家第一眼看到的也是经卷。
    const splash = SplashScreen.create(this.node);

    // ② 大厅照旧立刻建、保持 active —— 不延后。
    //    延后（active=false）会让 LobbyView 错过 trial-spec-ready，回来还得补发一次事件，
    //    得不偿失；这一层现在被过场整个盖住，半成品谁也看不见。
    const lobby = new Node('Lobby');
    lobby.setParent(this.node);
    lobby.setSiblingIndex(0);
    lobby.addComponent(UITransform).setContentSize(750, 1334);
    lobby.addComponent(LobbyView);

    this.router = new SceneRouter(this.node, lobby);

    // 启动期间兜底提示先攒着：过场盖着屏的时候弹 toast 只会糊在脸上，
    // 等场散了再补一句，玩家才知道「刚才为什么用的是兜底配置」。
    const pending: string[] = [];
    splash.onClosed(() => { if (pending.length) UIManager.toast(pending[0]); });

    // 云存档**不占进度条**：接数据库后这里会拉起一次网络请求，等它就等于开局先罚站。
    // 纯本地适配器没有 pull，sync 立即返回 null，离线可玩、启动零等待；
    // 云端回来的权威档晚一帧 adopt 也没关系，大厅刷新靠的是 trial-spec-ready。
    SaveStore.sync<PlayerProfile>(SAVE_KEYS.profile)
      .then(p => {
        if (!p) return;
        Progression.adopt(p);
        HeroSelect.syncFromProfile();   // 玩家库的权威角色覆盖本地选择
      })
      .catch(() => { /* 断网时用本地档继续 */ });

    // ③ 六件事排队跑，每跑完一件进度条走一格。
    //    串行而不是 Promise.all：进度条上的话得和真正在等的东西对得上。
    const jobs: SplashTask[] = [
      {
        label: '正在展开劫难名录',
        run: () => loadTrialSpec().then(spec => EventBus.emit('trial-spec-ready', spec)),
        fail: '未找到 trialSpec，使用内置兜底配置'
      },
      {
        // 地形模板与关卡规格分开加载：一份失败不影响另一份，也都能退回内置兜底大地图
        label: '正在铺开山河舆图',
        run: () => loadTerrainDoc().then(doc => EventBus.emit('terrain-ready', doc)),
        fail: '未找到 terrain.json，使用兜底非对称大地图'
      },
      {
        // 掉落表 / 章回故事：两者都只影响内容与数值，失败时走内置兜底，不阻断开局
        label: '正在清点八十一难',
        // 掉落表 + 敌人图鉴 + 小兵动作参数同格加载：都只影响内容与数值，任一失败都不阻断开局
        run: () => Promise.all([
          LootTableStore.load().then(doc => EventBus.emit('loot-table-ready', doc)),
          loadBestiary(),
          loadSkillCards(),
          loadSiegeConfig(),
          loadMinionAnims()
        ]).then(() => undefined),
        fail: '未找到掉落表 / 图鉴 / 技能卡 / 撤离攻坚 / 小兵动作表，使用内置兜底'
      },
      {
        label: '正在誊抄章回故事',
        run: () => StoryStore.load().then(doc => EventBus.emit('story-ready', doc)),
        fail: '未找到章回故事，书本暂不可读'
      },
      {
        // 轮回手册（碎片墙 + 八十一难总表）：大厅右下角要用，启动即载
        label: '正在装帧轮回手册',
        run: () => StoryBookStore.ensure(),
        fail: ''
      },
      {
        // UI 图集与主角立绘：这一格**必须真的拿到图**才算过（不是「试过了」就算过）。
        // 拿不到就重试，重试完还没有才带着占位图进大厅，并把原因告诉玩家。
        label: '正在研磨泥金颜料',
        run: async () => {
          const r = await Preloader.art(undefined, (round, left) => {
            splash.setStage(`正在研磨泥金颜料　·　第 ${round} 次重试，还差 ${left} 张`);
          });
          if (r.failed.length) throw new Error(r.failed.join(','));
        },
        fail: '有 UI 素材没加载出来，先用占位图进入'
      }
    ];
    void splash.runAll(jobs).then(fails => {
      // 场还盖着就攒着等 onClosed 补放；已经散场（硬上限撤掉）就当场说
      if (!fails.length) return;
      if (splash.alive) pending.push(...fails);
      else UIManager.toast(fails[0]);
    });
  }

  update(dt: number): void {
    UIManager.tick(dt);
    this.frame++;
    if (this.frame === LIFT_COVER_FRAME) this.liftBootCover();
  }

  /**
   * 掀掉 HTML 里的启动遮罩（build-templates/web-mobile/index.ejs）。
   *
   * 时机是第 3 帧，不是第 1 帧、更不是「UI 建完那一刻」：
   * 节点建好只代表它在内存里，还要等这一帧提交渲染、真的画到 canvas 上、再上屏。
   * 早掀一帧，露出来的就是黑屏或者上一次留下的残留 —— 那正是「旧 UI 闪一下」。
   * 第 3 帧已经实实在在画过两帧，遮罩下面是什么都确定了，掀开才是无缝的。
   */
  private liftBootCover(): void {
    const g = globalThis as unknown as {
      __XIYOU_READY__?: boolean;
      __XIYOU_LIFT__?: () => void;
    };
    try {
      g.__XIYOU_READY__ = true;
      if (typeof g.__XIYOU_LIFT__ === 'function') g.__XIYOU_LIFT__();
    } catch (e) {
      // 原生 / 小游戏环境没有 window，没有遮罩要掀，忽略
    }
  }

  onDestroy(): void {
    this.router?.destroy();
  }
}
