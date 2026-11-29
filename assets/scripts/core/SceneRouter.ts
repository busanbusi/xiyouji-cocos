import { Node, UITransform } from 'cc';
import { EventBus } from './EventBus';
import { TrialSpec, chapterOf, trialName } from './TrialConfig';
import { BattleContext } from './BattleConfig';
import { TerrainStore, loadTerrainDoc } from './Terrain';
import { LootTableStore } from './LootTable';
import { BattleEvents, BattleResult } from './BattleTypes';
import { BattleScene } from '../battle/BattleScene';
import { LevelStore } from '../level/LevelStore';
import { StoryBookStore } from '../story/StoryBookStore';
import { StoryComic } from '../ui/StoryComic';
import { SplashScreen, SplashTask } from '../ui/SplashScreen';
import { Preloader } from './Preload';

/**
 * 大厅 ↔ 战斗的唯一切换入口（无 director.loadScene，避免小游戏平台加载黑屏）。
 * 战斗根节点销毁即回收全部局内状态；大厅只切 active，不重建。
 */
export class SceneRouter {
  private battle: Node | null = null;
  /** 进关卡时那张经卷：连点「启程」时用它挡重复进场 */
  private splash: SplashScreen | null = null;
  private spec: TrialSpec | null = null;
  private lastResult: BattleResult | null = null;
  /** 上一次离场的缘由：'exit' = 局内紧急撤出（弃局），'' = 正常结算返回 */
  private exitReason = '';

  private specHandler = (...args: unknown[]): void => {
    this.spec = args[0] as TrialSpec;
  };

  private startHandler = (...args: unknown[]): void => {
    this.enter(Number(args[0]));
  };

  private resultHandler = (...args: unknown[]): void => {
    this.lastResult = args[0] as BattleResult;
  };

  private returnHandler = (...args: unknown[]): void => {
    this.exitReason = (args[0] as string) || '';
    this.back();
  };

  constructor(private root: Node, private lobby: Node) {
    EventBus.on('trial-spec-ready', this.specHandler);
    EventBus.on(BattleEvents.START, this.startHandler);
    EventBus.on(BattleEvents.RESULT, this.resultHandler);
    EventBus.on(BattleEvents.RETURN, this.returnHandler);
  }

  private enter(id: number): void {
    if (this.battle && this.battle.isValid) return;
    // 上一局的结算摘要必须清掉：局内「紧急撤出」不发 RESULT，
    // 留着旧的会让回大厅时的提示错报成「第 X 难 · 文牒盖印」。
    this.lastResult = null;
    // 故事书先就位：首见这一难时，先放 10 余秒动态漫画 + 行者手记，再进关
    StoryBookStore.ensure().then(() => {
      const act = StoryBookStore.actForTrial(id);
      if (act && !StoryBookStore.seen(act.id)) {
        StoryComic.playAct(this.root, act, () => {
          StoryBookStore.markSeen(act.id);
          // 漫画之后给一页「行者手记」：情节内核 + 本难过关要点
          StoryComic.showBrief(this.root, act, {
            onStart: () => this.load(id),
            onReplay: () => StoryComic.playAct(this.root, act, () => {
              StoryComic.showBrief(this.root, act, { onStart: () => this.load(id) });
            })
          });
        });
        return;
      }
      this.load(id);
    });
  }

  /**
   * 真正的装载：先落过场，再等地形 / 掉落表 / 关卡图卷到齐，最后把战场拼出来。
   *
   * 为什么过场要从这里起，而不是在点「启程」的时候：`enter()` 前面可能还夹着
   * 首见这一难要放的动态漫画 + 行者手记（十几秒），过场要是先立起来会把漫画盖住。
   * 真正的「一下卡住 + 旧画面冻在原地」就发生在这儿 —— 等图卷的那几帧、
   * 以及 `spawn()` 里 BattleScene 首帧那几百条 Graphics 指令的一次性构建。
   * 现在这些全在经卷后面做完，玩家只看到一次翻页。
   */
  private load(id: number): void {
    if (this.battle && this.battle.isValid) return;
    if (this.splash && this.splash.alive) return;      // 连点启程：只认第一张经卷

    this.splash = SplashScreen.create(this.root, {
      sub: `第 ${id} 难　·　${trialName(id, this.spec)}`,
      minSeconds: 0.7,      // 图卷都在缓存里时也别一闪而过，否则「有过渡」会变成「闪一下」
      capSeconds: 6         // 任何一份资源卡住都不许把玩家关在场里
    });

    const tasks: SplashTask[] = [];
    // 地形 / 掉落表没到才等：宁可晚几十毫秒进局，也不要一开局拿到兜底地图或旧掉落次数
    if (!TerrainStore.doc) {
      tasks.push({
        label: '正在铺开山河舆图',
        run: () => loadTerrainDoc(),
        fail: '未找到 terrain.json，使用兜底非对称大地图'
      });
    }
    if (!LootTableStore.ready) {
      tasks.push({
        label: '正在清点八百里行囊',
        run: () => LootTableStore.load(),
        fail: '未找到掉落表，使用内置兜底掉落'
      });
    }
    // 箱体关卡（v6.8）：载到就用它当本局地图，载不到自动退回 terrain.json
    tasks.push({
      label: '正在展开难境图卷',
      run: () => LevelStore.ensure(),
      fail: '未找到箱体关卡，退回地形模板'
    });
    // 主角序列首帧：**必须在 spawn 之前**。PlayerAvatar 一建出来就等着 idle-00 接管，
    // 图没在缓存里的话，玩家第一眼看到的就是那个红袍黄圈的矢量占位人（用户报的「旧角色 UI」）。
    tasks.push({
      label: '正在描摹取经人',
      run: () => Preloader.avatar(),
      fail: ''
    });
    // 最后一步就是真正吃帧的那一下：spawn 是同步的，整座战场在这条 await 之前建完
    tasks.push({
      label: '正在拼装八百里山河',
      run: () => { this.spawn(id); return Promise.resolve(); },
      fail: ''
    });

    void this.splash.runAll(tasks).then(fails => {
      if (fails.length) EventBus.emit('ui:toast', fails[0]);
    });
  }

  private spawn(id: number): void {
    if (this.battle && this.battle.isValid) return;
    BattleContext.trialId = id;
    BattleContext.spec = this.spec;
    LevelStore.clear();
    LevelStore.use(id);
    EventBus.emit('res:preload', chapterOf(id));

    this.lobby.active = false;
    const b = new Node('Battle');
    b.setParent(this.root);
    b.addComponent(UITransform).setContentSize(750, 1334);
    b.setSiblingIndex(1);          // 在大厅(0) 之上、弹窗层(999) 之下
    b.addComponent(BattleScene);
    this.battle = b;
  }

  private back(): void {
    if (this.battle && this.battle.isValid) this.battle.destroy();
    this.battle = null;
    this.lobby.active = true;
    const r = this.lastResult;
    const why = this.exitReason;
    this.exitReason = '';
    EventBus.emit('ui:toast', why === 'exit'
      ? '已撤出战场 · 本局收获未带走'
      : (r && r.ok ? `第 ${r.id} 难 · 文牒盖印` : '未盖文牒，可再来一局'));
  }

  destroy(): void {
    if (this.splash && this.splash.alive) this.splash.node.destroy();
    this.splash = null;
    EventBus.off('trial-spec-ready', this.specHandler);
    EventBus.off(BattleEvents.START, this.startHandler);
    EventBus.off(BattleEvents.RESULT, this.resultHandler);
    EventBus.off(BattleEvents.RETURN, this.returnHandler);
  }
}
