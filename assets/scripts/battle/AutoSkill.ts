import { Node, Graphics, Color, UITransform } from 'cc';
import { text } from '../ui/UIKit';
import { hexColor } from '../core/ThemeTokens';
import { BattleState, Enemy, TrialRuntime, isBattleFrozen } from '../core/BattleTypes';
import { SkillDef, SkillKind, skillOf } from '../core/Bestiary';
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

export class AutoSkill {
  private def: SkillDef | null = null;
  private cd = 0;
  private shots: Shot[] = [];
  private clones: Clone[] = [];
  private cloneSeq = 0;
  private slows = new Map<Enemy, SlowRec>();
  private announced = false;

  constructor(
    private state: BattleState,
    private trial: TrialRuntime,
    private fxLayer: Node,
    private hooks: AutoSkillHooks,
    private progress: SkillProgress,
    /** v38g：本体在世界里的视觉缩放（AvatarLayout.scale × 关卡 avatarScale），分身必须乘它 */
    private playerVisualScale = 1
  ) {
    this.def = skillOf(HeroSelect.id);
    // 进场稍等片刻再放第一发，避免刚落地几个技能一起炸在屏幕上
    this.cd = this.def ? Math.min(1.4, this.effectiveCd(this.def) * 0.5) : 999;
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
    this.cd -= dt;
    if (this.cd <= 0 && this.def && this.cast(this.def)) this.cd = this.effectiveCd(this.def);
    for (let i = this.shots.length - 1; i >= 0; i--) {
      if (!this.step(this.shots[i], dt)) {
        if (this.shots[i].node.isValid) this.shots[i].node.destroy();
        this.shots.splice(i, 1);
      }
    }
    this.tickClones(dt);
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
      const target = this.nearest(d.range, s.player.x, s.player.y);
      if (!target) return false;                       // 视野里没怪就不空放，也不消耗冷却
      if (!this.announced) {
        this.hooks.toast(`${d.name} · 自动释放（视野内索敌，不打断动作）`);
        this.announced = true;
      }
      this.flashName(d);
      switch (d.kind) {
        case 'textProjectile': return this.spawnText(d, target);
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
      originX: 0, originY: 0, tickAcc: 0
    };
  }

  /** 唐僧：文字弹飞向视野内任意方向的敌人，命中附加说教减速；数量卡扇形多发 */
  private spawnText(d: SkillDef, target: Enemy): boolean {
    const s = this.state;
    const count = 1 + this.bonusCount();
    const y0 = s.player.y + 30;
    const baseAng = Math.atan2(target.y - y0, target.x - s.player.x);
    const b = this.base(d);
    b.life = d.life ?? 2.2;
    // 扇形张开：总跨度随弹数增长，单发间隔 0.16rad（约 9°），中间那发直指目标
    const spread = 0.16 * (count - 1);
    for (let i = 0; i < count; i++) {
      const ang = baseAng + (count === 1 ? 0 : -spread / 2 + spread * i / (count - 1));
      const n = new Node('Skill_TextShot' + i);
      n.setParent(this.fxLayer);
      n.addComponent(UITransform).setContentSize(84, 34);
      n.setPosition(s.player.x, y0, 0);
      text(n, 'T', d.glyph ?? d.name, 19, d.color, 0, 0, 84, 34);
      this.shots.push({
        ...b, kind: d.kind, node: n, x: s.player.x, y: y0,
        vx: Math.cos(ang) * b.speed, vy: Math.sin(ang) * b.speed
      });
    }
    return true;
  }

  /** 悟空：拔毛变出小悟空 —— 低血、小个、走地爬梯、自动寻敌、不回收；数量卡多唤 */
  private spawnClones(d: SkillDef): boolean {
    const s = this.state;
    const terrain = this.trial.terrain;
    const want = (d.count ?? 2) + this.bonusCount();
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
        sh.x += sh.vx * dt; sh.y += sh.vy * dt;
        sh.node.setPosition(sh.x, sh.y, 0);
        for (const e of this.state.enemies) {
          if (e.hp <= 0 || sh.hitIds.has(e.id)) continue;
          if (Math.hypot(e.x - sh.x, e.y - sh.y) < 26) {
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
    this.shots.forEach(sh => { if (sh.node.isValid) sh.node.destroy(); });
    this.shots = [];
    this.clones.forEach(c => c.avatar.destroy());
    this.clones = [];
    this.slows.forEach((rec, e) => { if (e.node.isValid) e.speed = rec.speed; });
    this.slows.clear();
  }
}
