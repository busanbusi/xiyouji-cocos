import { Node, Graphics, UITransform } from 'cc';
import { circle, text } from '../ui/UIKit';
import { Hex, StyleSet, BattleLayout, hexColor } from '../core/ThemeTokens';
import { groundYOf, ladderFor, ladderXAt, clampWalkX } from '../core/Terrain';
import type { TerrainLadder } from '../core/Terrain';
import { BattleState, Enemy, TrialRuntime, isBattleFrozen } from '../core/BattleTypes';
import { bossOf, minionForTheme } from '../core/Bestiary';
import { SkillProgress } from '../core/SkillProgress';
import { MinionAvatar } from './MinionAvatar';
import type { LevelArtDoorHandle } from './LevelArt';

/** 小怪贴梯子走一步的结果：到位（done）/ 这一帧有没有动 / 朝哪边横向移动 */
interface WalkResult { done: boolean; moving: boolean; vx: number }

export interface CombatHooks {
  damage: (x: number, y: number, v: number) => void;
  toast: (s: string) => void;
  onChange: () => void;
  /** 小怪死亡：按概率掉技能卡（x/y 为死亡世界坐标）。Boss 必掉 */
  onMonsterDie?: (x: number, y: number, boss: boolean) => void;
  /** v38g：小兵面前是否有正在挡路的关闭门 */
  doorBlock?: (x: number, y: number) => LevelArtDoorHandle | null;
  /** v38g：小兵持续攻击门，直到门血条清空 */
  damageDoor?: (door: LevelArtDoorHandle, amount: number) => void;
}

/** 图鉴缺失只提示一次（每个进程一条），免得刷屏 */
let warnedNoBestiary = false;

/**
 * 自动索敌（大地图剖面版）：敌人吸附在楼层地板上，跨层时走到最近的可达梯子再爬，
 * 不会穿楼层飞。怪潮刷在主角附近而非世界另一端，保证跟随镜头下能看见来敌。
 * 刷新层与位置用 trial.seed 做确定性随机，同一关可复现。
 */
export class AutoCombat {
  private nextId = 0;
  private rndState: number;
  /** 小兵立绘播放器：按敌人 id 索引，随敌人死亡 / clear 一起回收 */
  private avatars = new Map<number, MinionAvatar>();
  /**
   * 自动攻击当前锁定目标。左右都有怪时若每 0.45s 重选「水平最近」，谁抖一下就换边，
   * 角色朝向跟着 attackFace 左右翻。锁定后只在目标死亡 / 离开可打范围时才换。
   */
  private lockedTargetId: number | null = null;

  constructor(
    private state: BattleState,
    private trial: TrialRuntime,
    private enemyLayer: Node,
    private hooks: CombatHooks,
    private progress: SkillProgress
  ) {
    this.rndState = trial.seed >>> 0;
  }

  private rnd(): number {
    this.rndState = (Math.imul(this.rndState, 1664525) + 1013904223) >>> 0;
    return this.rndState / 4294967296;
  }

  /**
   * 敌人外观 / 属性从图鉴取：Boss 按难号（81 个各不相同），小兵按本关主题复用。
   * 图鉴没加载时退回原来的通用数值，断资源也不会开天窗。
   *
   * opts 用于撤离攻坚的围攻怪潮：可指定落点 / 楼层 / 血量倍率 / 伤害，
   * 围攻怪 damage=0（伤害由 ExtractSiege 按战力缺口统一结算，避免双重扣血）。
   */
  private makeEnemy(boss: boolean, opts?: {
    x?: number; layer?: number; hpMul?: number; damage?: number;
    elite?: boolean; siege?: boolean
  }): void {
    const s = this.state;
    const t = this.trial.terrain;
    const bd = boss ? bossOf(this.trial.id) : minionForTheme(this.trial.theme);
    const dir = this.rnd() > 0.5 ? 1 : -1;
    // v37：小兵默认生成在玩家当前层，保证和角色走同一条地板线（用户反馈「小怪不在同一行走路线」）。
    // 只有显式传 layer 的场景（围攻/精英布置）才允许跨层。
    const layer = opts?.layer ?? s.layer;
    // v38f：刷怪落点必须落在本层可走区间内。旧 clampWorldX 只卡整幅地图边界，
    // 箱体关卡里会把怪刷到楼体外墙 / 房间隔墙之外，看起来就是穿墙。
    const rawX = s.player.x + dir * (220 + this.rnd() * 200);
    const x = clampWalkX(t, layer, opts?.x ?? rawX, 18);
    const y = groundYOf(t, layer);
    const baseHp = bd ? bd.hp : (boss ? 260 : 20);
    const hpMul = opts?.hpMul ?? 1;
    const hp = (boss ? baseHp : baseHp + s.hazard * 0.35) * hpMul;
    const glyph = boss ? (bd?.glyph ?? '劫') : (bd?.glyph ?? '妖');
    const color = bd?.color ?? Hex.cinnabarLight;
    const id = ++this.nextId;

    // 小兵走立绘播放器：容器节点只承载坐标（脚底贴 y），立绘与动作由 MinionAvatar 负责。
    // Boss 仍是「专属配色圆 + 字标」——体量大、图鉴逐关不同，保留矢量呈现更醒目。
    //
    // v42：以前这里是 `if (!boss && bd)` —— 图鉴没加载成功（bd 为 null）时，
    // 小兵会掉到下面的「圆 + 妖字」分支，满屏都是妖字，看起来像素材丢了。
    // 现在只要是小兵就走立绘播放器：id 用图鉴的，图鉴缺失时退到通用妖兵 id，
    // 立绘/序列帧照样能加载，外观不再取决于图鉴有没有 load 成功。
    let node: Node;
    if (!boss) {
      node = new Node('Minion' + id);
      node.setParent(this.enemyLayer);
      node.addComponent(UITransform).setContentSize(40, 62);
      node.setPosition(x, y, 0);
      if (!bd && !warnedNoBestiary) {
        warnedNoBestiary = true;
        console.warn('[AutoCombat] 图鉴（bestiary）未加载：小兵数值走默认值、外观退到通用妖兵。'
          + '检查 resources/config/bestiary.json 是否打进包、启动流水线「正清点八十一难」那一步是否报错');
      }
      this.avatars.set(id, new MinionAvatar(node, bd ? String(bd.id) : 'yaobing', glyph, color));
    } else {
      const radius = boss ? 22 : 13;
      node = circle(this.enemyLayer, boss ? 'Boss' : 'Enemy' + id,
        radius, x, y, boss ? StyleSet.boss : StyleSet.enemy);
      if (bd) {
        const g = node.getComponent(Graphics);
        if (g) {
          g.lineWidth = boss ? 3 : 2;
          g.strokeColor = hexColor(bd.color);
          g.circle(0, 0, radius - 1);
          g.stroke();
        }
      }
      const elite = !!opts?.elite;
      text(node, 'G', glyph, elite ? 24 : (boss ? 20 : 12), color,
        0, 0, (radius + (elite ? 4 : 0)) * 2, (radius + (elite ? 4 : 0)) * 2);
      if (elite) {
        // 精英加一圈金色外环，和普通围攻怪 / 本关真 Boss 区分开
        const g = node.getComponent(Graphics);
        if (g) {
          g.lineWidth = 1.5;
          g.strokeColor = hexColor(Hex.gold);
          g.circle(0, 0, radius + 2);
          g.stroke();
        }
      }
    }

    const e: Enemy = {
      id, x, y, layer, hp, maxHp: hp, boss,
      speed: bd ? bd.speed : (boss ? 46 : 68),
      damage: opts?.damage ?? (bd ? bd.damage : (boss ? 9 : 3)),
      node,
      ladderId: null,
      ladderFrom: layer,
      siege: opts?.siege ?? false,
      elite: opts?.elite ?? false
    };
    s.enemies.push(e);
  }

  /**
   * 撤离攻坚：在玩家所在层、视口两侧刷一圈围攻怪 + 精英怪。
   * 全部 damage=0 —— 围攻伤害由 ExtractSiege 按战力缺口统一结算；
   * 这里的怪负责「看得见的压迫感」+ 给自动战斗/远程技能当靶子（击杀照常掉钱掉卡）。
   * 血量按配置倍率放大（精英更肉），保证未达标玩家清不完、场面被淹没。
   */
  spawnSiegeWave(mobCount: number, eliteCount: number, hpMul: number): number {
    if (isBattleFrozen(this.state)) return 0;
    const t = this.trial.terrain;
    const layer = this.state.layer;
    const px = this.state.player.x;
    let made = 0;
    for (let i = 0; i < mobCount; i++) {
      const dir = i % 2 === 0 ? -1 : 1;
      const rank = Math.floor(i / 2) + 1;
      const x = clampWalkX(t, layer, px + dir * (110 + rank * 46 + this.rnd() * 30), 18);
      this.makeEnemy(false, { x, layer, hpMul, damage: 0, siege: true });
      made++;
    }
    for (let i = 0; i < eliteCount; i++) {
      const dir = i % 2 === 0 ? 1 : -1;
      const x = clampWalkX(t, layer, px + dir * (150 + i * 40), 18);
      // 精英用本关 Boss 形态，血量额外放大、伤害仍为 0（统一结算）
      this.makeEnemy(true, {
        x, layer, hpMul: hpMul * 0.6, damage: 0, siege: true, elite: true
      });
      made++;
    }
    return made;
  }

  spawnWave(extra = 0): number {
    const s = this.state;
    if (isBattleFrozen(s)) return 0;   // 时停期间不生成任何怪物
    s.wave++;
    // v38g：原先每波 2~8 只太稀疏；提高到 5~12 只，截图里的围攻压迫感才成立。
    const n = Math.min(12, 5 + Math.floor(s.hazard / 18) + extra);
    /* v47：关卡里配了「敌人出生点」就用它当锚点。
       只取玩家当前层的锚点 —— 跨层投放会让整波怪从楼上慢慢爬下来，节奏反而变空；
       本层没配锚点就退回「玩家两侧随机」，和旧版完全一致。 */
    const anchors = (this.trial.terrain.enemySlots || [])
      .filter(a => a.layer === s.layer && Number.isFinite(a.x));
    for (let i = 0; i < n; i++) {
      if (anchors.length) {
        const a = anchors[(s.wave + i) % anchors.length];
        // 一队人沿地板排开：v47 最初是「全落同一个 x」，10 只怪叠成一个像素，
        // 看上去只有一只、被打时一起掉血，索敌也只认得出一个目标。
        const rank = (i - (n - 1) / 2) * 34;
        this.makeEnemy(false, { x: a.x + rank + (this.rnd() - 0.5) * 16, layer: s.layer });
      } else {
        this.makeEnemy(false);
      }
    }
    return n;
  }

  spawnBoss(): void {
    if (isBattleFrozen(this.state)) return;
    this.makeEnemy(true);
    this.hooks.toast(`劫气满 · ${this.trial.bossName}现身！`);
  }

  tick(dt: number): void {
    const s = this.state;
    if (isBattleFrozen(s)) return;     // 时停期间已生成的怪物也不移动 / 不攻击
    const t = this.trial.terrain;
    let hurt = 0;
    /** 玩家脚底高度（玩家根节点带 playerRadius 的碰撞中心，脚底要减掉） */
    const footY = s.player.y - BattleLayout.playerRadius;
    /**
     * v62.2：小怪贴着梯子走 —— 先横向走到梯子在自己当前高度处的投影 x，
     * 再纵向朝目标高度爬。斜梯（left/right）两端 x 不同，只改 y 会让怪横着飘上去。
     */
    const walkLadder = (e: Enemy, ladder: TerrainLadder, targetY: number): WalkResult => {
      const tx = ladderXAt(ladder, e.y);
      const dx = tx - e.x;
      if (Math.abs(dx) > 5) {
        e.x += Math.sign(dx) * Math.min(Math.abs(dx), e.speed * dt);
        return { done: false, moving: true, vx: Math.sign(dx) };
      }
      const dy = targetY - e.y;
      if (Math.abs(dy) > 4) {
        e.y += Math.sign(dy) * Math.min(Math.abs(dy), BattleLayout.climbSpeed * dt);
        e.x = ladderXAt(ladder, e.y);
        return { done: false, moving: true, vx: 0 };
      }
      e.x = tx;
      return { done: true, moving: false, vx: 0 };
    };
    s.enemies.forEach(e => {
      const avatar = this.avatars.get(e.id);
      let moving = false;
      let vx = 0;
      if (e.layer !== s.layer) {
        const dir = Math.sign(s.layer - e.layer);
        if (e.ladderId === null || e.ladderFrom !== e.layer) {
          const l = ladderFor(t, e.layer, dir, e.x);
          if (!l) { e.ladderFrom = e.layer; return; }
          e.ladderId = l.id;
          e.ladderFrom = e.layer;
        }
        const ladder = t.ladders[e.ladderId];
        if (!ladder) { e.ladderId = null; return; }
        const dest = e.layer + dir;
        const r = walkLadder(e, ladder, groundYOf(t, dest));
        moving = r.moving; vx = r.vx;
        if (r.done) {
          e.layer = dest;
          e.ladderId = null;
        }
      } else if (s.ladderId !== null && (Math.abs(footY - e.y) > 10 || e.ladderId !== null)) {
        /**
         * v62.2：玩家挂在梯子上 —— 同层不代表够得着。
         * 旧版只看 layer，玩家爬到半空时地面上的小怪照样贴上来近战，
         * 表现就是「隔着半层楼在打」。现在怪必须自己走到梯子、爬到玩家同高，
         * 高度对上了才进入攻击判定。
         *
         * 条件里那个 `e.ladderId !== null` 不能省：怪已经爬上梯子、刚好和玩家同高时，
         * 高度差已经 < 10px，若因此落回普通分支就会被当成「还在梯子上的怪」爬回地板 ——
         * 正好在能打到人的那一刻掉头走开。
         */
        const ladder = t.ladders[s.ladderId];
        if (ladder) {
          e.ladderId = ladder.id;
          e.ladderFrom = e.layer;
          const r = walkLadder(e, ladder, footY);
          moving = r.moving; vx = r.vx;
          if (!r.done) {
            // 还在上梯 / 爬梯的路上，这帧什么都打不了
          } else {
            // 已经爬到玩家同高：按普通近战走位，别让一群怪全叠在梯子同一个点上
            const dx = s.player.x - e.x;
            if (Math.abs(dx) > BattleLayout.enemyAttackRange) {
              const step = Math.min(Math.abs(dx) - BattleLayout.enemyAttackRange, e.speed * dt);
              e.x += Math.sign(dx) * step;
              moving = true; vx = Math.sign(dx);
            } else {
              hurt += e.damage * dt;
              if (avatar) avatar.attack();
            }
          }
        }
      } else if (e.ladderId !== null && Math.abs(e.y - groundYOf(t, e.layer)) > 3) {
        // 玩家已经离开梯子：还在梯子上的怪自己爬回本层地板
        const ladder = t.ladders[e.ladderId];
        if (!ladder) { e.ladderId = null; }
        else {
          const r = walkLadder(e, ladder, groundYOf(t, e.layer));
          moving = r.moving; vx = r.vx;
          if (r.done) e.ladderId = null;
        }
      } else {
        e.ladderId = null;
        e.y = groundYOf(t, e.layer);
        const dx = s.player.x - e.x;
        const door = this.hooks.doorBlock?.(e.x, e.y);
        if (door) {
          // v38g：门关着时小兵先砸门，不再隔门追玩家 / 穿门而过
          this.hooks.damageDoor?.(door, Math.max(e.damage, 2) * dt);
          if (avatar) avatar.attack();
        } else if (Math.abs(dx) > BattleLayout.enemyAttackRange) {
          const step = Math.min(Math.abs(dx) - BattleLayout.enemyAttackRange, e.speed * dt);
          e.x += Math.sign(dx) * step;
          moving = true; vx = Math.sign(dx);
        } else {
          hurt += e.damage * dt;
          if (avatar) avatar.attack();   // 贴身持续攻击，窗口内不会重复起手
        }
      }
      e.node.setPosition(e.x, e.y, 0);
      if (avatar) avatar.tick(dt, moving, vx);
    });
    // 局内装备的防御力减免贴身伤害（每点 2.5%，下限保留 30% 原伤害）
    if (hurt > 0) s.hp = Math.max(0, s.hp - this.progress.mitigate(hurt));

    // 自动攻击：每 0.45s 打同层水平距离最近的目标
    s.atkCd -= dt;
    /**
     * 自动挥杖：只打**同一层、同一高度**的小兵。
     *
     * 以前只比 e.layer === s.layer，而爬梯途中 s.layer 还是出发层，
     * 人已经悬在梯段半空，脚下的怪还在它那一层 —— 看着就是「没敌人也在空中挥杖」。
     * 玩家脚底 = player.y − playerRadius，怪站在地板线上，两者差 16px；
     * 限制在 2.5 倍半径内，人爬到梯段高处时脚下的怪自然不再命中。
     * 注意**不能**因为人在梯子上就一律不挥杖：贴着梯脚的怪照样要打，
     * 否则玩家站在梯口被围殴却还不了手（用户实测反馈）。
     */
    const myFootY = s.player.y - BattleLayout.playerRadius;
    const candidates = s.enemies.filter(e =>
      e.layer === s.layer && Math.abs(e.y - myFootY) <= BattleLayout.playerRadius * 2.5
    );
    if (s.atkCd <= 0 && candidates.length > 0) {
      s.atkCd = 0.45;
      let nearest = candidates[0];
      const locked = this.lockedTargetId !== null
        ? candidates.find(e => e.id === this.lockedTargetId)
        : undefined;
      if (locked) {
        // 沿用当前目标，除非另一只怪明显更近；纯粹的距离抖动不换边。
        nearest = locked;
        const keepD = Math.abs(locked.x - s.player.x);
        for (const e of candidates) {
          if (Math.abs(e.x - s.player.x) + BattleLayout.targetLockHysteresis < keepD) {
            nearest = e;
            break;
          }
        }
      } else {
        candidates.forEach(e => {
          if (Math.abs(e.x - s.player.x) < Math.abs(nearest.x - s.player.x)) nearest = e;
        });
      }
      this.lockedTargetId = nearest.id;
      const nd = Math.abs(nearest.x - s.player.x);
      if (nd <= BattleLayout.playerAttackRange) {
        // attack = 本局走过捡到的装备攻击加成；与局外 damageBonus 叠加
        const dmg = 12 + s.damageBonus + this.progress.attack;
        // 只有小兵真的进入攻击圈才挥杖；圈外不再乱触发角色动作
        s.castT = 0.42;
        this.hurt(nearest, dmg);
      }
    }
  }

  /**
   * 统一伤害入口：近战自动攻击与 AutoSkill 的四种远程技能都走这里，
   * 保证飘字 / 死亡 / 掉钱 / HUD 刷新只有一套逻辑（否则远程击杀会漏掉结算）。
   */
  hurt(e: Enemy, dmg: number): void {
    if (!e || e.hp <= 0) return;
    const s = this.state;
    // 攻击朝向跟着目标：近战 / 技能 / 分身都走这个统一伤害入口，
    // 站桩挨打时 moveAxis=0，角色原来不会翻面，怪摸到背后还在朝前面挥杖。
    s.attackSeq++;
    if (e.x !== s.player.x) {
      s.attackFace = e.x > s.player.x ? 1 : -1;
      s.attackFaceX = e.x;
    }
    e.hp -= dmg;
    this.hooks.damage(e.x, e.y, dmg);
    if (e.hp <= 0) {
      const avatar = this.avatars.get(e.id);
      if (avatar) { avatar.destroy(); this.avatars.delete(e.id); }
      if (e.node.isValid) e.node.destroy();
      const idx = s.enemies.indexOf(e);
      if (idx >= 0) s.enemies.splice(idx, 1);
      // 围攻怪（撤离攻坚）死亡只给小额功德，不走 Boss 大奖，避免撤离阶段刷功德
      const gain = e.siege ? 6 : (e.boss ? 300 : 12);
      s.coin += gain;
      s.bag.push({ glyph: '钱', name: '战利', quality: 'common', value: gain, required: false });
      if (e.boss && !e.siege) this.hooks.toast(`${this.trial.bossName}已退，功德 +300`);
      // 技能卡掉落：真 Boss 必掉 / 围攻精英 50% / 普通小兵 22%（seed 确定，可复现）
      const cardChance = e.siege ? (e.elite ? 0.5 : 0.12) : (e.boss ? 1 : 0.22);
      if (this.hooks.onMonsterDie && this.rnd() < cardChance) {
        this.hooks.onMonsterDie(e.x, e.y, e.boss);
      }
      this.hooks.onChange();
    }
  }

  clear(): void {
    this.state.enemies.forEach(e => { if (e.node.isValid) e.node.destroy(); });
    this.state.enemies = [];
    this.avatars.forEach(a => a.destroy());
    this.avatars.clear();
    this.lockedTargetId = null;
  }
}
