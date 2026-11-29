import { BattleState, TrialRuntime, isBattleFrozen } from '../core/BattleTypes';

export interface ClockHooks {
  spawnWave: (extra: number) => number;
  spawnBoss: () => void;
  banner: (title: string, num: string | number) => void;
}

/** 劫气 / 因果压力源：替代《无限轮回》的血月；满级召劫主、怪潮跃升 */
export class HazardClock {
  constructor(
    private state: BattleState,
    private trial: TrialRuntime,
    private hooks: ClockHooks
  ) {}

  tick(dt: number): void {
    const s = this.state;
    if (isBattleFrozen(s)) return;    // 时停期间劫气 / 波次倒计时 / 召 Boss 全部冻结
    if (this.trial.hazardEnabled) {
      s.hazard = Math.min(100, s.hazard + dt * this.trial.hazardRate);
    }
    if (s.hazard >= 100 && !s.bossSpawned) {
      s.bossSpawned = true;
      this.hooks.spawnBoss();
    }

    // 撤离阶段的怪潮交给 ExtractSiege（围攻怪 + 精英 + 战力缺口伤害）统一接管，
    // 常规波次停刷，避免两套机制叠加导致场面失控 / 双重扣血。
    if (s.phase === 'extracting') return;

    s.nextWaveIn -= dt;
    if (s.nextWaveIn <= 0) {
      const n = this.hooks.spawnWave(0);
      // v38g：波次更密，下限从 2.6s 降到 1.8s
      s.nextWaveIn = Math.max(1.8, this.trial.waveInterval - s.hazard * 0.06);
      this.hooks.banner('下一波敌人', n);
    }
  }
}
