import { BattleState, TrialRuntime, Point, isBattleFrozen } from '../core/BattleTypes';
import { layerOfY } from '../core/Terrain';

export interface ExtractHooks {
  banner: (title: string, num: string | number) => void;
  toast: (s: string) => void;
  /**
   * 撤离攻坚开始：由 ExtractSiege.begin() 计算战力门槛、刷围攻怪潮，
   * 返回本关坚守秒数（可配置）。不接则沿用 trial.holdSeconds。
   */
  onSiegeBegin?: () => number;
}

/** 撤离：走到撤离点 → 坚守 N 秒（按章 20~45s）→ 结算；期间怪潮 +2 */
export class ExtractionController {
  onComplete: () => void = () => { /* 由 BattleScene 注入 */ };

  constructor(
    private state: BattleState,
    private trial: TrialRuntime,
    private hooks: ExtractHooks
  ) {}

  /** p 为世界坐标；撤离层由地形模板指定，不再固定为「底层」 */
  hit(p: Point): boolean {
    const ex = this.trial.terrain.extract;
    return layerOfY(this.trial.terrain, p.y) === this.trial.extractLayer
      && Math.abs(p.x - ex.x) <= this.trial.extractRadius + 18;
  }

  beginHold(): boolean {
    const s = this.state;
    if (s.phase !== 'explore' || isBattleFrozen(s)) return false;
    if (s.layer !== this.trial.extractLayer
      || Math.abs(s.player.x - this.trial.terrain.extract.x) > this.trial.extractRadius + 18) {
      this.hooks.toast('先走到撤离层，靠近撤离点');
      return false;
    }
    const missing = this.trial.required.filter(r => !s.objectives.includes(r));
    s.phase = 'extracting';
    // 战力门槛 + 围攻怪潮由 ExtractSiege 接管；它返回的秒数可覆盖 trial.holdSeconds
    const seconds = this.hooks.onSiegeBegin ? this.hooks.onSiegeBegin() : this.trial.holdSeconds;
    s.holdLeft = seconds;
    s.lastShown = 0;
    s.target = null;
    if (missing.length > 0 || !s.actionDone) {
      this.hooks.toast(`尚缺 ${missing.length + (s.actionDone ? 0 : 1)} 项条件，坚守完成也不盖文牒`);
    } else {
      this.hooks.toast(`坚守 ${seconds} 秒，怪潮正在涌来 — 站着稳住即可`);
    }
    return true;
  }

  tick(dt: number): void {
    const s = this.state;
    if (isBattleFrozen(s) || s.phase !== 'extracting') return;
    s.holdLeft -= dt;
    const sec = Math.ceil(s.holdLeft);
    if (sec > 0 && sec % 5 === 0 && sec !== s.lastShown) {
      s.lastShown = sec;
      this.hooks.banner('救援即将到来', sec);
    }
    if (s.holdLeft <= 0) this.onComplete();
  }
}
