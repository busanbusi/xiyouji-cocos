import { Node, Label } from 'cc';
import { repaint } from '../ui/UIKit';
import { StyleSet } from '../core/ThemeTokens';
import { BattleState, TrialRuntime, Point, isBattleFrozen } from '../core/BattleTypes';

/**
 * 功德开封门（大地图版）：封门位置、尺寸、所属梯子全部来自 terrain.json 的 gate，
 * 不再是写死在屏幕中轴上的固定门。开封门后由 BattleScene 统一重刷房间样式
 * （迷雾 / 撤离层锁定 / 已探索），避免各子系统各自持有房间几何。
 */
export class RoomUnlock {
  constructor(
    private state: BattleState,
    private trial: TrialRuntime,
    private doorNode: Node,
    private doorCaption: Label,
    private onUnlocked: () => void,
    private toast: (s: string) => void
  ) {}

  /** 命中测试由 BattleScene 统一做，p 为相机反算后的世界坐标 */
  hit(p: Point): boolean {
    const g = this.trial.terrain.gate;
    return Math.abs(p.x - g.x) <= g.w / 2 + 12
      && Math.abs(p.y - g.y) <= g.h / 2 + 12;
  }

  tryUnlock(): void {
    const s = this.state;
    if (isBattleFrozen(s)) return;
    if (s.unlocked) { this.toast('封门已开'); return; }
    if (s.coin < this.trial.doorCost) {
      this.toast(`还需 ${this.trial.doorCost - Math.floor(s.coin)} 功德解锁通道`);
      return;
    }
    s.coin -= this.trial.doorCost;
    s.unlocked = true;
    const g = this.trial.terrain.gate;
    repaint(this.doorNode, g.w, g.h, StyleSet.doorOpen);
    this.doorCaption.string = '封门已开 · 可下到撤离层';
    this.onUnlocked();
    this.toast('封门开启，可通往撤离层');
  }
}
