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
  /** 封门所在的地形层（撤离层的下一层） */
  private gateLayer: number;

  constructor(
    private state: BattleState,
    private trial: TrialRuntime,
    private doorNode: Node,
    private doorCaption: Label,
    private onUnlocked: () => void,
    private toast: (s: string) => void
  ) {
    // 封门钉在「上撤离层」那道梯子的脚下，所以层号 = 撤离层 + 1
    this.gateLayer = Math.min(
      Math.max(0, this.trial.extractLayer + 1),
      this.trial.terrain.floorLines.length - 1
    );
  }

  /**
   * v50：把「功德够不够、门能不能开」实时写在门牌上，并在功德足够时走近自动开封。
   *
   * 之前只有点击「封」牌才能解锁，而牌子上只写死「功德 60 开封门」：
   * 玩家站在楼梯口既看不到自己攒了多少，也不知道要点那块小牌子，
   * 表现就是「最顶层的楼梯上不去」。现在牌面实时显示 x/60，
   * 功德够了走到门口就自动开，点击方式仍然保留。
   */
  tick(): void {
    const s = this.state;
    if (isBattleFrozen(s)) return;
    if (s.unlocked) return;
    const cost = this.trial.doorCost;
    const have = Math.floor(s.coin);
    const g = this.trial.terrain.gate;
    const near = s.layer === this.gateLayer && Math.abs(s.player.x - g.x) < 46;
    const msg = have >= cost
      ? (near ? '功德足 · 正在开封' : `功德 ${have}/${cost} · 走到楼梯口开封`)
      : `功德 ${have}/${cost} · 还差 ${cost - have}`;
    if (this.doorCaption.string !== msg) this.doorCaption.string = msg;
    if (have >= cost && near) this.tryUnlock();
  }

  /** 命中测试由 BattleScene 统一做，p 为相机反算后的世界坐标 */
  hit(p: Point): boolean {
    // v51：封门已开就别再吞点击 —— 撤离点就在梯口旁边，
    // 旧版这里仍返回 true，onMapTouch 第一个判断就命中并 return，
    // 于是「点撤离点没有反应」。
    if (this.state.unlocked) return false;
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
    this.doorCaption.string = '封门已开 · 可上屋顶撤离';
    this.onUnlocked();
    this.toast('封门开启，可通往撤离层');
  }
}
