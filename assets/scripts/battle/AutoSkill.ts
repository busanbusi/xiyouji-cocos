import { Node, Graphics, Color, UITransform } from 'cc';
import { text } from '../ui/UIKit';
import { hexColor } from '../core/ThemeTokens';
import { BattleState, Enemy, TrialRuntime, isBattleFrozen } from '../core/BattleTypes';
import { SkillDef, SkillKind, skillOf, isSkillFallback } from '../core/Bestiary';
import { HeroSelect } from '../core/Characters';
import { SkillProgress } from '../core/SkillProgress';
import { groundYOf, ladderFor, clampWalkX } from '../core/Terrain';
import { BattleLayout } from '../core/ThemeTokens';
import { CloneAvatar } from './CloneAvatar';

/**
 * 角色远程专属技能 —— 自动释放，与角色动作完全解耦。
 *
 * 两条硬约束（用户 2026-11-26 确认）：
 *  1. 关卡有多层，技能必须能打**屏幕视野内各个方向**的敌人 —— 不再按 e.layer === s.layer 过滤，
 *     改由 BattleScene 传入镜头视口的世界坐标范围（hooks.view）判定，上下层、斜向都算。
 *  2. 悟空的分身不是飞行道具：它是**血量少、个头小的持久召唤物**，发出去不回收，
 *     自己寻敌 / 攻击 / 挨打，直到战死；动作用与本体相同的悟空序列帧（CloneAvatar）。
 *
 * 其余机制不变：按 cd 自动放、不碰 state.castT、命中统一走 AutoCombat.hurt() 结算。
 * 时停：tick 由 BattleScene.update 在冻结判断之后调用，投射物自身再挡一次。
 */
export interface SkillView {
  /** 镜头中心（世界坐标） */
  cx: number;
  cy: number;
  /** 视口半宽 / 半高（世界坐标） */
  halfW: number;
  halfH: number;
}

export interface AutoSkillHooks {
  hurt: (e: Enemy, dmg: number) => void;
  toast: (s: string) => void;
  view: () => SkillView;
  /**
   * 屏幕角标（可缺省）：只在「有活怪却长时间不放技能」时给一句人能看见的话。
   * 控制台日志在手机上根本看不到，而这类问题最需要的就是「当场看见」。
   */
  debug?: (msg: string) => void;
}

interface SlowRec { until: number; speed: number }

interface Shot {
  kind: SkillKind | 'flash';
  node: Node;
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  life: number;
  range: number;
  radius: number;
  dmg: number;
  dps: number;
  slowFactor: number;
  slowSeconds: number;
  hitIds: Set<number>;
  phase: 'out' | 'back';
  originX: number;
  originY: number;
  tickAcc: number;
  /** 追踪的目标敌人 id（0 = 不追踪，直飞） */
  targetId: number;
  /** 每秒最大转向弧度（0 = 不追踪）：决定弧线拐得多急 */
  homeRate: number;
}

interface Clone {
  id: number;
  avatar: CloneAvatar;
  bar: Graphics;
  x: number;
  y: number;
  /** 分身所在楼层（与玩家/怪物同口径），走地贴 groundYOf，换层必须走梯子 */
  layer: number;
  hp: number;
  maxHp: number;
  atkCd: number;
  /** 正在使用的梯子 id（null = 地面行走）；爬到目标层地板线后清空 */
  ladderId: number | null;
  /** 本次换层的目标楼层 */
  climbTo: number;
  /** 无敌人时来回巡逻的方向（+1 右 / -1 左）；碰墙或到巡逻端点掉头 */
  patrolDir: number;
  /** 巡逻速度系数（各分身不同，0.45~0.85），让一群分身不会齐步走 */
  patrolSpeedK: number;
  /** 随机掉头倒计时（秒）：到点掉头，模拟各自为战的巡逻路径 */
  patrolTurnT: number;
}

/** 场上分身上限：cd 6s、每只约活 7s，6 只足够，避免无限叠屏 */
const MAX_CLONES = 6;

/* ---------- 唐僧「碎碎念」参数（v43 按用户要求重做） ----------
   用户原话：不要扇形范围、要自动寻敌、伤害降低数量变多、轨迹要像追踪导弹那样是弧线、
   文字不要「话痨」两个字，用《大话西游》唐僧的经典台词，一次一个字。
   于是：不再一次扇形铺开，改成**一发一个敌人、各自追踪**；单字伤害低、发数多；
   每发先歪着飞出去再拐回来（限速转向），轨迹才是弧而不是直线。 */
/** 单发间隔（秒）：一个字一个字往外蹦，才像话痨在念 */
const TEXT_STAGGER = 0.085;
/** 起手偏角（弧度）：先歪着射出去，再由追踪拐回目标 —— 这是「弧」的来源 */
const TEXT_SWING = 1.2;
/**
 * 转向率是**按飞行时间归一化**算出来的（见 launchText），不是固定值：
 * turn = |起手偏角| / (TEXT_ALIGN × 预计飞行时间)，再夹在 [MIN, MAX] 之间。
 * 好处是近战和远程的弧**比例一致**（都约 1/4 弦长），不会出现近了笔直、远了才弯。
 * 实测（/tmp/arcfinal）：弯曲度 7%~36%，297 例全命中。
 */
const TEXT_ALIGN = 0.9;
const TEXT_TURN_MIN = 1.2;
const TEXT_TURN_MAX = 7;
/** 末端转向增强：距离小于 BOOST_R 时转向倍率线性拉高，防止「绕着目标转圈打不中」 */
const TEXT_BOOST_R = 240;
const TEXT_BOOST_MAX = 3;
/** 命中判定半径（世界像素）：单字飞得快，给一点宽容 */
const TEXT_HIT_R = 30;
/** 配置里没写 chars 时的兜底台词（《大话西游》唐僧话痨语录，运行时拆成单字） */
const DEFAULT_NAG_LINES = [
  '人是人他妈生的，妖是妖他妈生的',
  '你想要啊？你想要说清楚就行了嘛，你不说我怎么知道你想要呢',
  '大家不要生气，生气会犯了嗔戒的',
  '打雷啦！下雨收衣服啊',
  '悟空你也真调皮呀'
];

interface QueuedSpawn { t: number; run: () => void }

export class AutoSkill {
  private def: SkillDef | null = null;
  private cd = 0;
  private shots: Shot[] = [];
  private clones: Clone[] = [];
  private cloneSeq = 0;
  private slows = new Map<Enemy, SlowRec>();
  private announced = false;
  /** 待发射队列：碎碎念是一个字一个字往外蹦，不是一次全喷出去 */
  private spawnQueue: QueuedSpawn[] = [];
  /** 台词游标：跨次施法连续往下念，一局读下来是完整一段话 */
  private charCursor = 0;
  /** 拆好的单字池（配置只读一次，缓存住避免每发都重拆） */
  private nagCache: string[] | null = null;
  /** 已经因为「拿不到技能定义」告过警没有（只告一次，别刷屏） */
  private warnedNoDef = false;
  /** 连续静默计时：有活怪却一发没放，超时就往控制台吐一次诊断 */
  private stallT = 0;
  /** 角标当前显示的内容（避免每帧重复写 Label） */
  private diagMsg = '';
  /** 角标刷新节流 */
  private diagAcc = 0;

  constructor(
    private state: BattleState,
    private trial: TrialRuntime,
    private fxLayer: Node,
    private hooks: AutoSkillHooks,
    private progress: SkillProgress,
    /** v38g：本体在世界里的视觉缩放（AvatarLayout.scale × 关卡 avatarScale），分身必须乘它 */
    private playerVisualScale = 1
  ) {
    // 技能定义统一走 ensureDef：图鉴没就绪 / 没打进包时退到内置兜底并告警一次，
    // 进场先等片刻再放第一发，避免刚落地几个技能一起炸在屏幕上
    this.cd = 0;
    this.ensureDef();
  }

  /**
   * 取技能定义。图鉴（bestiary.json）是异步预载的，AutoSkill 有可能在它落地之前
   * 就构造完成——旧代码这时把 cd 写成 999，表现就是「整局 16 分钟一个技能都不放，
   * 而且一句提示都没有」，是一处完全静默的失败路径（排查「唐僧不放技能」时踩了坑）。
   * 现在改成每帧重试一次：图鉴晚到也能自己恢复。
   */
  private ensureDef(): SkillDef | null {
    if (this.def) return this.def;
    this.def = skillOf(HeroSelect.id);
    if (this.def) {
      this.cd = Math.min(1.4, this.effectiveCd(this.def) * 0.5);
      // 走的是内置兜底 → 数值是写死的，管理台改 bestiary.json 不会生效，提醒一句
      if (isSkillFallback(HeroSelect.id)) {
        console.warn('[AutoSkill] 图鉴未加载，技能改用内置兜底数值：'
          + `${this.def.name}（cd ${this.def.cd}s / 射程 ${this.def.range}）。`
          + '管理台改的资源没进包时会出现这种情况');
      }
    } else this.warnNoDef();
    return this.def;
  }

  private warnNoDef(): void {
    if (this.warnedNoDef) return;
    this.warnedNoDef = true;
    console.warn('[AutoSkill] 没拿到技能定义（图鉴 bestiary 未就绪）：先不放技能，加载完自动恢复。'
      + `角色=${HeroSelect.id}；若始终不恢复，检查 resources/config/bestiary.json 有没有打进包`);
  }

  /** 速度卡累计的冷却缩减：下限 0.6s，避免连抽速度卡后一帧一发 */
  private effectiveCd(d: SkillDef): number {
    return Math.max(0.6, d.cd - this.progress.effective('speed'));
  }

  /** 伤害卡累计加成，叠加到每种技能的每次伤害 / 每秒伤害上 */
  private bonusDamage(): number { return this.progress.effective('damage'); }

  /** 数量卡累计加成：文字弹多发、分身多只、耙多把、流沙多处 */
  private bonusCount(): number { return this.progress.effective('count'); }

  /**
   * 分身体型：初始 1/4 本体，满级 1/2。
   * 三轨道各 3 档 → Lv1~(1+9)=Lv10，线性铺满 [0.25, 0.5]。
   * 场上已有分身也会随新等级一起长大（tick 里同步）。
   */
  private cloneScale(): number {
    const lv = this.progress.levelOf('wukong');
    const t = Math.max(0, Math.min(1, (lv - 1) / 9));
    // v38g：0.25~0.5 是相对「未缩放本体」的比例；战斗本体还有 avatarScale=0.58
    // 与 AvatarLayout.scale=0.85，不乘这两个系数分身满级就会和本体一样大。
    return (0.25 + t * 0.25) * this.playerVisualScale;
  }

  tick(dt: number): void {
    if (isBattleFrozen(this.state)) return;
    this.restoreSlows();
    const d = this.ensureDef();
    this.cd -= dt;
    // NaN 兜底：cd 一旦被算成 NaN，`NaN <= 0` 恒为假 —— 技能会永久哑火且毫无报错
    if (!Number.isFinite(this.cd)) this.cd = d ? this.effectiveCd(d) : 0.5;
    if (this.cd <= 0 && d && this.cast(d)) {
      this.cd = this.effectiveCd(d);
      this.stallT = 0;
      this.setDiag('');
    }
    this.diagnoseStall(dt, d);
    this.tickQueue(dt);
    for (let i = this.shots.length - 1; i >= 0; i--) {
      if (!this.step(this.shots[i], dt)) {
        if (this.shots[i].node.isValid) this.shots[i].node.destroy();
        this.shots.splice(i, 1);
      }
    }
    this.tickClones(dt);
  }

  /**
   * 静默诊断（不改任何战斗行为，只负责「说出来」）。
   *
   * 场上明明有活怪、却连续好几秒一发都没放出去时，把「卡在哪一步」摊开：
   * 活怪多少 / 视野内多少 / 射程内多少 / 玩家在哪层 / 镜头中心与半视口。
   * 三个出口一起给：
   *   · 屏幕角标（3 秒起，手机上也能当场看见，这是主入口）；
   *   · 控制台 warn（8 秒一条，带坐标，方便回帖）；
   *   · 恢复施法后角标立刻清掉，不留残渣。
   */
  private diagnoseStall(dt: number, d: SkillDef | null): void {
    if (!d) return;
    const s = this.state;
    // 分身满员属于「正常满编」，不是哑火，别报
    if (d.kind === 'clone' && this.clones.length >= MAX_CLONES) {
      this.stallT = 0; this.setDiag(''); return;
    }
    let alive = 0;
    for (const e of s.enemies) if (e.hp > 0) alive++;
    if (!alive) { this.stallT = 0; this.setDiag(''); return; }
    this.stallT += dt;
    if (this.stallT < 3) return;

    // 角标每 0.5 秒刷一次（计数会变，但不用每帧写 Label）
    this.diagAcc += dt;
    if (this.diagAcc >= 0.5) {
      this.diagAcc = 0;
      let seen = 0, near = 0;
      for (const e of s.enemies) {
        if (e.hp <= 0) continue;
        if (this.inView(e.x, e.y)) seen++;
        if (Math.hypot(e.x - s.player.x, e.y - s.player.y) <= d.range) near++;
      }
      this.setDiag(`技能未释放 ｜ 怪 ${alive} · 视野内 ${seen} · 射程内 ${near}`);
    }

    if (this.stallT < 8) return;
    this.stallT = 0;
    let seen = 0, near = 0;
    for (const e of s.enemies) {
      if (e.hp <= 0) continue;
      if (this.inView(e.x, e.y)) seen++;
      if (Math.hypot(e.x - s.player.x, e.y - s.player.y) <= d.range) near++;
    }
    const v = this.hooks.view();
    console.warn(`[AutoSkill]「${d.name}」已静默 8 秒：活怪 ${alive} · 视野内 ${seen} · 射程内 ${near}`
      + `｜玩家(${Math.round(s.player.x)},${Math.round(s.player.y)}) 层${s.layer}`
      + `｜镜头(${Math.round(v.cx)},${Math.round(v.cy)}) 半视口 ${Math.round(v.halfW)}×${Math.round(v.halfH)}`
      + `｜cd=${this.cd.toFixed(2)}`);
  }

  /** 写屏幕角标（同样的内容不重复写 Label） */
  private setDiag(msg: string): void {
    if (msg === this.diagMsg) return;
    this.diagMsg = msg;
    this.hooks.debug?.(msg);
  }

  /** 排队发射：碎碎念按 TEXT_STAGGER 的节奏一个字一个字出膛 */
  private tickQueue(dt: number): void {
    if (!this.spawnQueue.length) return;
    for (let i = this.spawnQueue.length - 1; i >= 0; i--) {
      const q = this.spawnQueue[i];
      q.t -= dt;
      if (q.t > 0) continue;
      this.spawnQueue.splice(i, 1);
      q.run();
    }
  }

  /** 视野判定：世界坐标落在镜头视口内（留 margin 给体积大的怪） */
  private inView(x: number, y: number, margin = 40): boolean {
    const v = this.hooks.view();
    return Math.abs(x - v.cx) <= v.halfW + margin
        && Math.abs(y - v.cy) <= v.halfH + margin;
  }

  /** 视野内、射程内、离参考点最近的敌人（不限楼层、不限方向） */
  private nearest(range: number, fromX: number, fromY: number, skip?: Set<number>): Enemy | null {
    let best: Enemy | null = null, bd = Infinity;
    for (const e of this.state.enemies) {
      if (e.hp <= 0 || (skip && skip.has(e.id))) continue;
      if (!this.inView(e.x, e.y)) continue;
      const d = Math.hypot(e.x - fromX, e.y - fromY);
      if (d <= range && d < bd) { best = e; bd = d; }
    }
    return best;
  }

  /**
   * 同上，但**不看视野**，只按「活着 + 射程 + 最近」。
   *
   * 为什么需要这条兜底：`inView` 是为了「看不见的怪不打」加的礼貌限制，但它把
   * 「有没有目标」和「镜头有没有照到」绑在了一起——镜头稍偏、怪被迷雾/前景柱挡住、
   * 或 v47 的敌人出生点正好落在视口边缘时，`nearest()` 会一直返回 null，
   * 表现就是技能静默哑火（连冷却都不消耗，看起来像坏了）。
   * 技能的本意是「自动参战」，所以视野只用来**优先**选目标，不该用来否决放不放。
   */
  private nearestAny(range: number, fromX: number, fromY: number): Enemy | null {
    let best: Enemy | null = null, bd = Infinity;
    for (const e of this.state.enemies) {
      if (e.hp <= 0) continue;
      const d = Math.hypot(e.x - fromX, e.y - fromY);
      if (d <= range && d < bd) { best = e; bd = d; }
    }
    return best;
  }

  /** 视野内、射程内、离参考点由近到远的 n 个敌人（碎碎念按这个顺序分派目标） */
  private nearestList(range: number, fromX: number, fromY: number, n: number): Enemy[] {
    const list: Array<{ e: Enemy; d: number }> = [];
    for (const e of this.state.enemies) {
      if (e.hp <= 0) continue;
      if (!this.inView(e.x, e.y)) continue;
      const d = Math.hypot(e.x - fromX, e.y - fromY);
      if (d <= range) list.push({ e, d });
    }
    list.sort((a, b) => a.d - b.d);
    return list.slice(0, Math.max(1, n)).map(it => it.e);
  }

  /** 按 id 取还活着的目标；死了 / 被移出战场就返回 null（调用方会重新索敌） */
  private targetOf(id: number): Enemy | null {
    if (!id) return null;
    for (const e of this.state.enemies) {
      if (e.id === id && e.hp > 0) return e;
    }
    return null;
  }

  /** 减速到期恢复：Enemy.speed 是共享对象，恢复错会永久卡住怪 */
  private restoreSlows(): void {
    const now = this.state.elapsed;
    this.slows.forEach((rec, e) => {
      if (!e.node.isValid || now >= rec.until) {
        if (e.node.isValid) e.speed = rec.speed;
        this.slows.delete(e);
      }
    });
  }

  private slow(e: Enemy, factor: number, seconds: number): void {
    if (factor >= 1 || seconds <= 0) return;
    let rec = this.slows.get(e);
    if (!rec) { rec = { until: 0, speed: e.speed }; this.slows.set(e, rec); }
    rec.until = Math.max(rec.until, this.state.elapsed + seconds);
    e.speed = rec.speed * factor;
  }

  private cast(d: SkillDef): boolean {
    const s = this.state;
    if (d.kind !== 'clone') {
      // 先挑看得见的；一个都看不见才退到「射程内最近」的兜底（见 nearestAny 注释）
      const target = this.nearest(d.range, s.player.x, s.player.y)
        ?? this.nearestAny(d.range, s.player.x, s.player.y);
      if (!target) return false;                       // 射程里确实没怪，才不放、也不消耗冷却
      if (!this.announced) {
        this.hooks.toast(`${d.name} · 自动释放（优先打视野内的怪，视野里没有就打射程内最近的）`);
        this.announced = true;
      }
      this.flashName(d);
      switch (d.kind) {
        case 'textProjectile': return this.spawnText(d);
        case 'boomerang':      return this.spawnBoomerang(d, target);
        case 'field':          return this.spawnField(d, target);
      }
      return false;
    }
    // 分身不要求主角身边有怪：拔毛就放，放出去了自己找视野内的敌人
    if (this.clones.length >= MAX_CLONES) return false;
    if (!this.announced) {
      this.hooks.toast(`${d.name} · 自动释放（低血小体型，战死才消散）`);
      this.announced = true;
    }
    this.flashName(d);
    return this.spawnClones(d);
  }

  private base(d: SkillDef): Omit<Shot, 'kind' | 'node' | 'x' | 'y' | 'vx' | 'vy'> {
    const bonus = this.bonusDamage();
    return {
      speed: d.speed ?? 260, life: 1.6, range: d.range, radius: d.radius ?? 0,
      dmg: (d.damage ?? 0) + bonus, dps: (d.dps ?? 0) + bonus,
      slowFactor: d.debuff ? (1 - (d.debuff.slow ?? 0)) : (d.slow != null ? 1 - d.slow : 1),
      slowSeconds: d.debuff?.seconds ?? 0.3,
      hitIds: new Set<number>(), phase: 'out',
      originX: 0, originY: 0, tickAcc: 0, targetId: 0, homeRate: 0
    };
  }

  /**
   * 唐僧「碎碎念」（v43 重做）：
   *   · 不再扇形铺开 —— 每一发**各自锁定一个敌人**，飞出去后持续追踪；
   *   · 一次一个字，按 TEXT_STAGGER 的节奏依次出膛，读起来像在念经；
   *   · 单字伤害低、发数多（配置 count + 数量卡），靠密度和弧线压制。
   * 目标优先按距离挑最近的几个，敌人不够就轮着打同一只 —— 但每一发都独立追踪。
   */
  private spawnText(d: SkillDef): boolean {
    const s = this.state;
    // Number() 兜一层：管理台手填数可能存成字符串，"6"+0 会拼成 "60"
    const count = Math.max(1, Math.round(Number(d.count ?? 5) || 5) + this.bonusCount());
    const targets = this.nearestList(d.range, s.player.x, s.player.y, count);
    // 视野里一只都没有时，退到「射程内最近的」——与 cast 的兜底口径保持一致
    if (!targets.length) {
      const alt = this.nearestAny(d.range, s.player.x, s.player.y);
      if (!alt) return false;
      targets.push(alt);
    }
    for (let i = 0; i < count; i++) {
      const tgt = targets[i % targets.length];
      this.spawnQueue.push({
        t: i * TEXT_STAGGER,
        run: () => this.launchText(d, tgt.id, i)
      });
    }
    return true;
  }

  /** 真正出膛一个字：起手偏一个角度，飞行中由 step() 限速转向拐回目标 */
  private launchText(d: SkillDef, targetId: number, seq: number): void {
    const s = this.state;
    const y0 = s.player.y + 30;
    const px = s.player.x;
    const tgt = this.targetOf(targetId);
    // 目标在排队期间被打死了 → 就地重挑一个（先视野内、再射程内），挑不到就直着飞出去
    const aimAt = tgt ?? this.nearest(d.range, px, y0) ?? this.nearestAny(d.range, px, y0);
    const aim = aimAt ? Math.atan2(aimAt.y - y0, aimAt.x - px) : 0;
    const dist = aimAt ? Math.hypot(aimAt.x - px, aimAt.y - y0) : 480;
    // 左右交替 + 每发微差：同一个目标被打多发时不会叠成一条线
    const side = seq % 2 === 0 ? 1 : -1;
    const jitter = 0.6 + 0.4 * ((seq * 0.37) % 1);
    const swing = TEXT_SWING * side * jitter;
    const ang = aim + swing;
    // 转向率按飞行时间归一化：不管远近，都在「飞到目标的那段时间里」把偏角拐回来
    // → 每发全程都在弯，弧的饱满度与距离无关（离线实测 297 例全命中，弯曲 7%~36%）
    const speed = d.speed ?? 330;
    const flight = Math.max(0.12, dist / speed);
    const turn = Math.max(TEXT_TURN_MIN, Math.min(TEXT_TURN_MAX, Math.abs(swing) / (TEXT_ALIGN * flight)));

    const n = new Node('Skill_TextShot' + seq);
    n.setParent(this.fxLayer);
    n.addComponent(UITransform).setContentSize(84, 34);
    n.setPosition(px, y0, 0);
    text(n, 'T', this.nextNagChar(d), 22, d.color, 0, 0, 84, 34);

    const b = this.base(d);
    b.life = d.life ?? 3.2;
    b.targetId = aimAt ? aimAt.id : 0;
    b.homeRate = turn;
    this.shots.push({
      ...b, kind: 'textProjectile', node: n, x: px, y: y0,
      vx: Math.cos(ang) * b.speed, vy: Math.sin(ang) * b.speed
    });
  }

  /**
   * 台词池：配置里可以写**整句**（运行时拆成单字），也可以直接写一行一个字。
   * 只保留汉字 —— 标点、空格、英文一律丢掉，飞出去的都是能念的字。
   */
  private nagPool(d: SkillDef): string[] {
    if (this.nagCache) return this.nagCache;
    const src = d.chars && d.chars.length ? d.chars : DEFAULT_NAG_LINES;
    const out: string[] = [];
    for (const line of src) {
      for (const ch of String(line ?? '')) {
        if (/[\u3400-\u4dbf\u4e00-\u9fff]/.test(ch)) out.push(ch);
      }
    }
    this.nagCache = out.length ? out : ['念'];
    return this.nagCache;
  }

  /** 取下一位台词（跨次施法连续往下念，一局读下来是完整一段话） */
  private nextNagChar(d: SkillDef): string {
    const pool = this.nagPool(d);
    const ch = pool[this.charCursor % pool.length];
    this.charCursor = (this.charCursor + 1) % pool.length;
    return ch;
  }

  /** 悟空：拔毛变出小悟空 —— 低血、小个、走地爬梯、自动寻敌、不回收；数量卡多唤 */
  private spawnClones(d: SkillDef): boolean {
    const s = this.state;
    const terrain = this.trial.terrain;
    const want = Math.round(Number(d.count ?? 2) || 2) + this.bonusCount();
    const n = Math.min(want, MAX_CLONES - this.clones.length);
    const scale = this.cloneScale();
    // 用玩家权威 layer（playerYOf 带 playerRadius 偏移，layerOfY 反推会错层）
    const layer = s.layer;
    for (let i = 0; i < n; i++) {
      const px = clampWalkX(terrain, layer, s.player.x + (i - (n - 1) / 2) * 26);
      const py = groundYOf(terrain, layer);
      const avatar = new CloneAvatar(this.fxLayer, px, py, scale);
      const bar = avatar.node.addComponent(Graphics);
      const hp = d.hp ?? 18;
      const c: Clone = {
        id: ++this.cloneSeq, avatar, bar, x: px, y: py, layer,
        hp, maxHp: hp, atkCd: 0, ladderId: null, climbTo: layer,
        // v37：巡逻方向/速度/掉头时机全部随机，各分身各走各的；有敌人时索敌逻辑不变。
        patrolDir: Math.random() < 0.5 ? 1 : -1,
        patrolSpeedK: 0.45 + Math.random() * 0.4,
        patrolTurnT: 0.8 + Math.random() * 1.8
      };
      this.paintCloneBar(c);
      this.clones.push(c);
    }
    return n > 0;
  }

  private paintCloneBar(c: Clone): void {
    const g = c.bar;
    g.clear();
    // v38g：血条高度跟着分身实际显示高度走。分身长到 1/2 本体时血条也随之上移。
    const visualH = 90 * this.cloneScale();
    const y = Math.max(12, visualH + 6);
    const w = Math.max(10, 22 * (0.6 + this.cloneScale() * 2));
    g.fillColor = new Color(16, 26, 30, 210);
    g.rect(-w / 2, y, w, 4); g.fill();
    const p = Math.max(0, Math.min(1, c.hp / c.maxHp));
    g.fillColor = new Color(217, 130, 43, 240);
    g.rect(-w / 2, y, w * p, 4); g.fill();
  }

  /**
   * 分身自主行为（人物逻辑，绝不飞天）：
   *   视野内寻敌 → 同层沿地板走过去 / 异层先走到梯子再爬到目标层 → 挥棍 →
   *   被贴身怪打，血尽消散。移动全程贴 groundYOf(layer)，换层只走 ladderFor，
   *   不直接改 y 去追斜上方敌人。体型随技能等级同步长大（1/4 → 1/2）。
   */
  private tickClones(dt: number): void {
    const d = this.def;
    if (!d || d.kind !== 'clone') return;
    const t = this.trial.terrain;
    const speed = d.speed ?? 130;
    const scale = this.cloneScale();
    for (let i = this.clones.length - 1; i >= 0; i--) {
      const c = this.clones[i];
      c.avatar.setScaleFactor(scale);
      this.paintCloneBar(c);   // 体型变化时血条同步上移
      const target = this.nearest(d.range, c.x, c.y);
      let vx = 0;
      let moving = false;

      // —— 正在爬梯：先走到梯子口，再沿梯子垂直换层；y 由梯子两端插值 ——
      if (c.ladderId !== null) {
        const ladder = t.ladders[c.ladderId];
        if (!ladder) {
          c.ladderId = null;
          c.y = groundYOf(t, c.layer);
        } else {
          const dx = ladder.x - c.x;
          if (Math.abs(dx) > 6) {
            // 走向梯子口（沿本层地板）
            vx = Math.sign(dx) * Math.min(Math.abs(dx), speed * dt);
            c.x += vx;
            c.y = groundYOf(t, c.layer);
            moving = true;
          } else {
            // 到梯子口，垂直移动：y 朝目标层地板线推进（克隆体与玩家同口径）
            c.x = ladder.x;
            const destY = groundYOf(t, c.climbTo);
            const dy = destY - c.y;
            const climbSpeed = BattleLayout.playerClimbSpeed;
            if (Math.abs(dy) > 3) {
              c.y += Math.sign(dy) * Math.min(Math.abs(dy), climbSpeed * dt);
            } else {
              c.y = destY;
              c.layer = c.climbTo;
              c.ladderId = null;                       // 到达目标层，恢复正常行走
            }
            moving = true;                              // 爬梯用 walk 帧（与本体爬梯一致）
          }
          c.x = clampWalkX(t, c.layer, c.x);
          c.avatar.node.setPosition(c.x, c.y, 0);
        }
      } else if (target) {
        // —— 地面追敌：敌人自带 layer（权威字段，不要用 layerOfY 反推 ——
        // playerYOf 加了 playerRadius，站在下层地板上的 y 会被 layerOfY 误判成上层）。
        // 同层水平走，异层找梯子换层。
        const targetLayer = target.layer;
        if (targetLayer !== c.layer) {
          const dir = targetLayer < c.layer ? -1 : 1;  // 楼层号小 = 上层
          const ladder = ladderFor(t, c.layer, dir, c.x);
          if (ladder) {
            c.ladderId = ladder.id;
            c.climbTo = targetLayer;
          }
        }
        if (c.ladderId === null) {
          // 同层（或没有梯子可换）：只沿地板线水平接近，y 绝不脱离地面
          const dx = target.x - c.x;
          if (Math.abs(dx) > 20) {
            vx = Math.sign(dx) * Math.min(Math.abs(dx), speed * dt);
            c.x += vx;
            moving = true;
          }
          c.y = groundYOf(t, c.layer);
          c.x = clampWalkX(t, c.layer, c.x);
          c.avatar.node.setPosition(c.x, c.y, 0);
        }
      } else {
        // 视野内没目标：沿本层地板线来回巡逻，不再站着不动。
        // 巡逻范围 = 当前层连通可走区间（clampWalkX 自动卡房间/外墙），碰壁掉头。
        // v37：每只分身巡逻速度、方向、掉头时机都不同（见 spawnClones），
        // 不再齐步走；有敌人时走上面的 target 分支统一索敌。
        const patrolSpeed = speed * c.patrolSpeedK;
        const nx = clampWalkX(t, c.layer, c.x + c.patrolDir * patrolSpeed * dt);
        // 撞墙掉头，或随机倒计时到点掉头（各自为战）
        c.patrolTurnT -= dt;
        if (Math.abs(nx - c.x) < 0.5 || c.patrolTurnT <= 0) {
          c.patrolDir = -c.patrolDir;
          c.patrolTurnT = 0.8 + Math.random() * 1.8;
        } else { c.x = nx; vx = c.patrolDir * patrolSpeed; moving = true; }
        c.y = groundYOf(t, c.layer);
        c.avatar.node.setPosition(c.x, c.y, 0);
      }

      // 攻击判定：同层、贴身且不在爬梯中（用敌人权威 layer，不用 y 反推）
      if (target && c.ladderId === null && target.layer === c.layer) {
        c.atkCd -= dt;
        if (Math.hypot(target.x - c.x, target.y - c.y) < 36 && c.atkCd <= 0) {
          c.atkCd = d.atkCd ?? 0.8;
          c.avatar.attack();                           // 与孙悟空同一套攻击帧
          this.hooks.hurt(target, (d.damage ?? 6) + this.bonusDamage());
        }
      }
      c.avatar.tick(dt, moving ? 'walk' : 'idle', vx);

      // 挨打：贴身敌人按自身伤害扣分身血（dt 连续结算，不会一帧秒杀）
      let hurt = 0;
      for (const e of this.state.enemies) {
        if (e.hp <= 0) continue;
        if (Math.hypot(e.x - c.x, e.y - c.y) < 36) hurt += e.damage * dt * 0.8;
      }
      if (hurt > 0) {
        c.hp -= hurt;
        this.paintCloneBar(c);
      }
      if (c.hp <= 0) {
        c.avatar.destroy();                            // 战死消散，不回收、不重置
        this.clones.splice(i, 1);
      }
    }
  }

  /** 八戒：钉耙朝视野内任意方向飞出再回旋，去回各扫一遍；数量卡扇形多飞几把 */
  private spawnBoomerang(d: SkillDef, target: Enemy): boolean {
    const s = this.state;
    const count = 1 + this.bonusCount();
    const y0 = s.player.y + 20;
    const baseAng = Math.atan2(target.y - s.player.y, target.x - s.player.x);
    const spread = 0.22 * (count - 1);
    const b = this.base(d);
    b.life = d.life ?? 5;
    for (let i = 0; i < count; i++) {
      const ang = baseAng + (count === 1 ? 0 : -spread / 2 + spread * i / (count - 1));
      const node = new Node('Skill_Rake' + i);
      node.setParent(this.fxLayer);
      node.addComponent(UITransform).setContentSize(44, 30);
      const g = node.addComponent(Graphics);
      g.lineWidth = 4;
      g.strokeColor = hexColor(d.color);
      g.moveTo(-17, 0); g.lineTo(17, 0); g.stroke();
      g.lineWidth = 2;
      for (let k = -2; k <= 2; k++) {
        g.moveTo(k * 7, -9); g.lineTo(k * 7, 9); g.stroke();
      }
      node.setPosition(s.player.x, y0, 0);
      node.angle = ang * 180 / Math.PI;
      const shot = { ...b };
      shot.originX = s.player.x; shot.originY = y0;
      this.shots.push({
        ...shot, kind: d.kind, node, x: shot.originX, y: shot.originY,
        vx: Math.cos(ang) * b.speed, vy: Math.sin(ang) * b.speed
      });
    }
    return true;
  }

  /** 沙僧：在视野内目标处插杖掀起流沙领域，不限楼层；数量卡围绕目标多布几处 */
  private spawnField(d: SkillDef, target: Enemy): boolean {
    const count = 1 + this.bonusCount();
    // 主领域落在目标身上，多的沿半径均匀铺开，覆盖一片而不是叠在同一点
    const r = d.radius ?? 90;
    const b = this.base(d);
    b.life = d.life ?? 3.5;
    b.radius = r;
    for (let i = 0; i < count; i++) {
      const a = count === 1 ? 0 : i * Math.PI * 2 / count;
      const dist = i === 0 ? 0 : r * 0.8;
      const px = target.x + Math.cos(a) * dist;
      const py = target.y + Math.sin(a) * dist;
      const node = new Node('Skill_Quicksand' + i);
      node.setParent(this.fxLayer);
      node.addComponent(UITransform).setContentSize(r * 2, r * 2);
      const g = node.addComponent(Graphics);
      const c = hexColor(d.color);
      g.fillColor = new Color(c.r, c.g, c.b, 44);
      g.circle(0, 0, r); g.fill();
      g.lineWidth = 3;
      g.strokeColor = new Color(c.r, c.g, c.b, 190);
      g.circle(0, 0, r); g.stroke();
      g.lineWidth = 1.5;
      g.strokeColor = new Color(255, 255, 255, 70);
      g.circle(0, 0, r * 0.62); g.stroke();
      node.setPosition(px, py, 0);
      this.shots.push({ ...b, kind: d.kind, node, x: px, y: py, vx: 0, vy: 0 });
    }
    return true;
  }

  private flashName(d: SkillDef): void {
    const s = this.state;
    const node = new Node('Skill_CastName');
    node.setParent(this.fxLayer);
    node.addComponent(UITransform).setContentSize(120, 28);
    const y0 = s.player.y + 48;
    node.setPosition(s.player.x, y0, 0);
    text(node, 'T', d.name, 14, d.color, 0, 0, 120, 28);
    const b = this.base(d);
    b.life = 0.85;
    this.shots.push({ ...b, kind: 'flash', node, x: s.player.x, y: y0, vx: 0, vy: 46 });
  }

  /** 投射物 / 领域推进；命中判定不再看楼层，只看世界坐标与视野 */
  private step(sh: Shot, dt: number): boolean {
    sh.life -= dt;
    if (sh.life <= 0) return false;

    switch (sh.kind) {
      case 'flash':
        sh.y += sh.vy * dt;
        sh.node.setPosition(sh.x, sh.y, 0);
        return true;

      case 'textProjectile': {
        // 追踪转向：每秒最多转 homeRate 弧度，先歪出去再拐回来 → 轨迹是平滑的弧，不是直线。
        // 目标中途死了就重新锁最近的；一个都锁不到就保持当前方向飞完剩余寿命。
        let tg = this.targetOf(sh.targetId);
        if (!tg && sh.life > 0.25) {
          const alt = this.nearest(520, sh.x, sh.y);
          if (alt) { tg = alt; sh.targetId = alt.id; }
        }
        if (tg && sh.homeRate > 0) {
          const want = Math.atan2(tg.y - sh.y, tg.x - sh.x);
          const cur = Math.atan2(sh.vy, sh.vx);
          let diff = want - cur;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          // 末端增强：快贴上去时把转向倍率拉满，否则转向半径≈距离时会绕着怪转圈打不中
          const dd = Math.hypot(tg.x - sh.x, tg.y - sh.y);
          const boost = Math.max(1, Math.min(TEXT_BOOST_MAX, TEXT_BOOST_R / Math.max(40, dd)));
          const maxTurn = sh.homeRate * boost * dt;
          const ang = cur + Math.max(-maxTurn, Math.min(maxTurn, diff));
          sh.vx = Math.cos(ang) * sh.speed;
          sh.vy = Math.sin(ang) * sh.speed;
          // 字顺着弹道微微倾一下：看得出它在拐弯，又不至于倒着念
          const deg = Math.max(-16, Math.min(16, -ang * 57.2958 * 0.22));
          sh.node.angle = deg;
        }
        sh.x += sh.vx * dt; sh.y += sh.vy * dt;
        sh.node.setPosition(sh.x, sh.y, 0);
        for (const e of this.state.enemies) {
          if (e.hp <= 0 || sh.hitIds.has(e.id)) continue;
          if (Math.hypot(e.x - sh.x, e.y - sh.y) < TEXT_HIT_R) {
            sh.hitIds.add(e.id);
            this.hooks.hurt(e, sh.dmg);
            const db = this.def?.debuff;
            if (db) this.slow(e, 1 - (db.slow ?? 0), db.seconds ?? 2);
            return false;
          }
        }
        return true;
      }

      case 'boomerang': {
        sh.x += sh.vx * dt; sh.y += sh.vy * dt;
        sh.node.setPosition(sh.x, sh.y, 0);
        sh.node.angle += 900 * dt;
        const gone = Math.hypot(sh.x - sh.originX, sh.y - sh.originY);
        if (sh.phase === 'out' && gone >= sh.range) {
          sh.phase = 'back';
          sh.vx = -sh.vx; sh.vy = -sh.vy;
          sh.hitIds.clear();
        } else if (sh.phase === 'back' && gone < 10) {
          return false;
        }
        for (const e of this.state.enemies) {
          if (e.hp <= 0 || sh.hitIds.has(e.id)) continue;
          if (Math.hypot(e.x - sh.x, e.y - sh.y) < 30) {
            this.hooks.hurt(e, sh.dmg);
            sh.hitIds.add(e.id);
          }
        }
        return true;
      }

      case 'field': {
        sh.tickAcc += dt;
        const pulse = 1 + 0.05 * Math.sin(sh.tickAcc * 8);
        sh.node.setScale(pulse, pulse, 1);
        if (sh.tickAcc >= 0.5) {
          const dmg = sh.dps * sh.tickAcc;
          sh.tickAcc = 0;
          for (const e of this.state.enemies) {
            if (e.hp <= 0) continue;
            if (Math.hypot(e.x - sh.x, e.y - sh.y) <= sh.radius) {
              this.slow(e, sh.slowFactor, sh.slowSeconds);
              if (dmg > 0) this.hooks.hurt(e, dmg);
            }
          }
        }
        return true;
      }

      case 'clone':
        return true;                                   // 分身走 tickClones，不进 shots
    }
    return true;
  }

  destroy(): void {
    this.spawnQueue.length = 0;
    this.shots.forEach(sh => { if (sh.node.isValid) sh.node.destroy(); });
    this.shots = [];
    this.clones.forEach(c => c.avatar.destroy());
    this.clones = [];
    this.slows.forEach((rec, e) => { if (e.node.isValid) e.speed = rec.speed; });
    this.slows.clear();
  }
}
