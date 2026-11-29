import { BattleState, TrialRuntime, isBattleFrozen } from '../core/BattleTypes';
import { SkillProgress } from '../core/SkillProgress';
import { HeroSelect, CHARACTERS } from '../core/Characters';
import {
  chapterSiege, powerScore, powerRatio, deficitOf, rawSiegeDps, mitigate,
  SiegeChapter, SiegeDoc, siegeDoc, PowerInput
} from '../core/SiegeConfig';

/**
 * 撤离攻坚（站桩守关）。
 *
 * 用户要求：每关最后撤离时大量怪 + 精英怪围攻，设计伤害系统迫使玩家
 * 捡到足够装备 / 升到足够技能等级才能通过；无操作，站着不动撑过
 * seconds（默认 20s，按章可配）即可撤离。
 *
 * 核心是「战力达标度 → 围攻伤害」这条确定性链路（公式在 SiegeConfig）：
 *   ratio >= 1  缺口 0 → 围攻只按基础 DPS，玩家自动战斗 + 防御能站桩撑满倒计时
 *   ratio <  1  缺口放大 DPS（每点缺口 ×deficitGain）→ 血条撑不到撤离就阵亡
 *
 * 围攻怪由 AutoCombat.spawnSiegeWave 在玩家周围刷出，只作为「看得见的压迫感」和
 * 自动战斗/四远程技能的靶子；它们 damage=0，真正扣血全走这里的 siegeDps，
 * 保证运行时与 SiegeConfig.survivalSeconds() 的验证结果一致，不做 emergent 双重结算。
 */
export interface SiegeHooks {
  /** 在玩家周围刷围攻怪潮（普通 + 精英） */
  spawnWave: (mob: number, elite: number, hpMul: number) => void;
  toast: (s: string) => void;
  banner: (title: string, num: string | number) => void;
}

export interface SiegeInfo {
  active: boolean;
  power: number;
  required: number;
  ratio: number;
  seconds: number;
  hpPool: number;
  /** 估算站桩生存时间（秒），Infinity 表示基本无压力 */
  survival: number;
  enough: boolean;
}

export class ExtractSiege {
  private cfg: SiegeChapter;
  private doc: SiegeDoc;
  private active = false;
  private ratio = 0;
  private power = 0;
  private hpPool = 100;
  private defense = 0;
  private respawnT = 0;
  private lastHintSec = -1;

  constructor(
    private state: BattleState,
    private trial: TrialRuntime,
    private progress: SkillProgress,
    private hooks: SiegeHooks
  ) {
    this.doc = siegeDoc();
    this.cfg = chapterSiege(trial.id, this.doc);
  }

  get info(): SiegeInfo {
    const survival = this.estimateSurvival();
    return {
      active: this.active,
      power: this.power,
      required: this.cfg.requiredPower,
      ratio: this.ratio,
      seconds: this.cfg.seconds,
      hpPool: this.hpPool,
      survival,
      enough: this.ratio >= 1
    };
  }

  /** 战力快照：装备属性（SkillProgress）+ 四技能等级（levelOf） */
  private snapshotPower(): PowerInput {
    const p = this.progress;
    return {
      attack: p.attack,
      defense: p.defense,
      maxHpBonus: p.maxHpBonus,
      crit: p.crit,
      searchBoost: p.searchBoost,
      skillLevels: CHARACTERS.map(c => p.levelOf(c.id))
    };
  }

  private estimateSurvival(): number {
    const raw = rawSiegeDps(this.cfg, deficitOf(this.ratio), this.doc);
    const final = mitigate(raw, this.defense);
    return final <= 0 ? Infinity : this.hpPool / final;
  }

  /**
   * 撤离开始调用：锁定战力快照，覆盖坚守秒数（可配置），刷第一波围攻怪。
   * 返回本关配置的坚守秒数，交给 ExtractionController 写进 state.holdLeft。
   */
  begin(): number {
    const s = this.state;
    this.power = powerScore(this.snapshotPower(), this.doc);
    this.ratio = powerRatio(this.power, this.cfg.requiredPower, this.doc);
    // s.maxHp 在 equipGroundItem 里已加过装备的气血加成，这里直接用，勿再叠加 progress.maxHpBonus
    this.hpPool = s.maxHp;
    this.defense = this.progress.defense;
    this.active = true;
    this.respawnT = this.doc.siege.respawnEvery;
    this.lastHintSec = -1;

    // 围攻怪血量倍率：缺口越大越肉，未达标玩家清不完；达标玩家战力高也能慢慢清
    const deficit = deficitOf(this.ratio);
    const hpMul = 1 + deficit * 1.4;
    this.hooks.spawnWave(this.cfg.mobCount, this.doc.siege.eliteCount, hpMul);

    const enough = this.ratio >= 1;
    this.hooks.toast(
      `${enough ? this.doc.siege.hintOk : this.doc.siege.hintBelow}`
      + ` · 战力 ${this.power}/${this.cfg.requiredPower}`
    );
    this.hooks.banner(enough ? '守备充足 · 迎敌' : '守备不足 · 凶险',
      `${Math.round(this.ratio * 100)}%`);
    return this.cfg.seconds;
  }

  /** 由 BattleScene.update 在 extracting 阶段驱动；伤害在此时停早退之后 */
  tick(dt: number): void {
    const s = this.state;
    if (!this.active || isBattleFrozen(s) || s.phase !== 'extracting') return;

    // 确定性围攻伤害：缺口放大 → 防御减免 → 扣血（站着不动也会掉，逼出战力门槛）
    const raw = rawSiegeDps(this.cfg, deficitOf(this.ratio), this.doc);
    const final = mitigate(raw, this.defense);
    if (final > 0) s.hp = Math.max(0, s.hp - final * dt);

    // 定期补怪：保持围攻压迫感；达标玩家靠自动战斗能边打边撑
    this.respawnT -= dt;
    if (this.respawnT <= 0) {
      this.respawnT = this.doc.siege.respawnEvery;
      const live = s.enemies.filter(e => e.siege && e.hp > 0).length;
      const want = this.cfg.mobCount + this.doc.siege.eliteCount;
      if (live < want) {
        this.hooks.spawnWave(
          Math.min(2, want - live), 0, 1 + deficitOf(this.ratio) * 1.4
        );
      }
    }

    // 每 5 秒把「生存预估 vs 剩余时间」的风险提示一次，避免刷屏
    const sec = Math.ceil(s.holdLeft);
    if (sec > 0 && sec % 5 === 0 && sec !== this.lastHintSec) {
      this.lastHintSec = sec;
      const life = this.estimateSurvival();
      if (life < s.holdLeft) {
        this.hooks.toast(`告警 · 按当前守备约 ${life.toFixed(0)}s 后力竭，撑不到撤离`);
      }
    }
  }

  /** 撤离结束 / 离场：停表（怪潮由 AutoCombat.clear 统一清） */
  end(): void { this.active = false; }
}
