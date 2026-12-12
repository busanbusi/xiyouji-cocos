import { BattleState, TrialRuntime, isBattleFrozen } from '../core/BattleTypes';
import { DEV } from 'cc/env';
import { BattleLayout } from '../core/ThemeTokens';
import { playerYOf, layerOfY, ladderFor, ladderXAt, clampWorldX, clampWalkX } from '../core/Terrain';

/**
 * 水平移动速度（世界像素/秒）。
 *
 * 走路的「飘不飘」有两个等价旋钮：提高步频（`Clip.stridePx` 调小）或降低移动速度。
 * 打滑量 = 每循环走过的距离 − 素材每循环真实步幅，两者怎么组合结果都一样，
 * 区别只在「动观感」还是「动手感」。这里留一个 DEV 开关，方便现场对比：
 *
 *   预览地址加 `?wspeed=190`（默认 210）→ 只降速、不改步频
 *   预览地址加 `?wstride=5.5`         → 只提步频、不改速
 *   两个一起加也能叠加，用来找手感与贴地的平衡点
 */
function devSpeedOverride(): number {
  if (!DEV) return 0;
  try {
    const q = (globalThis as { location?: { search?: string } }).location?.search ?? '';
    if (!q) return 0;
    const v = Number(new URLSearchParams(q).get('wspeed'));
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

const MOVE_SPEED = devSpeedOverride() || BattleLayout.playerSpeed;

/**
 * 虚拟摇杆连续移动（剖面侧视 · 大地图版）。
 *
 * - 水平分量：角色沿当前层地板线连续左右移动，松杆即停；带死区防手抖漂移。
 * - 垂直分量：自动寻「离自己最近的可达梯子」→ 走过去 → 垂直换层 → 自动结束。
 *   换层完成后有短暂冷却，避免一直推着摇杆连爬多层；冷却期内仍可左右走。
 * - v5.2：爬梯途中松手不再掉落回地板，而是停在当前高度；再次推垂直方向
 *   从梯段中途继续上/下，横向推才脱离梯子并吸附回就近楼层。
 * - 爬梯途中横向猛推可取消换层；通往撤离层的梯子在功德封门未开时被拦截。
 * - 所有分支都走 isBattleFrozen()：时停 / 弹窗 / 搜索中一律不推进。
 * 梯子位置由地形模板给出，每难完全不同。
 */
export class MoveController {
  constructor(
    private state: BattleState,
    private trial: TrialRuntime,
    private toast: (s: string) => void,
    /** v37d：搜索中收到行走输入时调用，用于打断搜索；返回 true 表示已取消 */
    private onWalkInterruptSearch?: () => boolean
  ) {}

  /** 由 BattleHUD 的摇杆触摸事件写入；x/y 均为 [-1,1]，y 向上为正 */
  setAxis(x: number, y: number): void {
    const s = this.state;
    if (s.searching) {
      // v37d：搜索中推摇杆 = 用行走打断搜索，打断成功后继续正常处理这次输入。
      const moving = Math.hypot(x, y) > BattleLayout.joystickDead;
      if (moving && this.onWalkInterruptSearch && this.onWalkInterruptSearch()) {
        // 搜索已取消，下面照常写入 moveAxis
      } else {
        this.clearAxis();
        return;
      }
    }
    // v52b：撤离坚守阶段（extracting）也要能走位躲怪，只是不能搜索 / 换层
    if (isBattleFrozen(s) || (s.phase !== 'explore' && s.phase !== 'extracting')) {
      this.clearAxis();
      return;
    }
    // v5.2：松杆不掉落——停在梯子当前高度，再次推垂直方向可继续上/下
    if (x === 0 && y === 0 && s.climbDir !== 0) this.pauseClimb();
    const len = Math.hypot(x, y);
    const k = len > 1 ? 1 / len : 1;
    s.moveAxis.x = x * k;
    s.moveAxis.y = y * k;
  }

  /** 松杆 / 时停 / 结算时调用：方向归零；若正在爬梯则停在梯子当前高度（不掉落） */
  clearAxis(): void {
    const s = this.state;
    s.moveAxis.x = 0;
    s.moveAxis.y = 0;
    if (s.climbDir !== 0) this.pauseClimb();
    s.climbArmed = true;
  }

  tick(dt: number): void {
    const s = this.state;
    // v52b：撤离坚守时允许行走躲怪；爬梯仍只允许 explore（撤离点在屋顶，没必要中途换层）
    if (isBattleFrozen(s) || (s.phase !== 'explore' && s.phase !== 'extracting') || s.searching) return;
    const t = this.trial.terrain;
    const ax = s.moveAxis;

    if (s.climbCooldown > 0) s.climbCooldown = Math.max(0, s.climbCooldown - dt);
    const wantClimb = Math.abs(ax.y) > BattleLayout.joystickClimb;
    if (!wantClimb) s.climbArmed = true;   // 松开垂直方向才重新武装，一次推只换一层

    // v5.2：松杆 → 停在梯子当前高度（保留 ladderId，不再吸附回地板线）
    if (s.climbDir !== 0 && Math.abs(ax.x) < 0.05 && Math.abs(ax.y) < 0.05) {
      this.pauseClimb();
      return;
    }
    // v52b：撤离坚守时只走地面，禁止重新发起换层（否则会爬离撤离区）
    if (s.phase === 'extracting' && s.climbDir === 0 && Math.abs(ax.y) > BattleLayout.joystickClimb) {
      ax.y = 0;
    }
    // 爬梯中横向猛推 → 取消换层，角色立刻回到当前层地板线
    if (s.climbDir !== 0 && Math.abs(ax.x) > 0.6 && Math.abs(ax.y) < 0.2) {
      this.stopClimb(true);
      return;
    }

    if (s.climbDir !== 0) {
      this.tickClimb(dt);
      // 爬梯途中用宽边界：梯子可能正好在连通区边缘，按房间卡会把人从梯子上拽下来
      s.player.x = clampWorldX(t, s.player.x);
      return;
    }

    // v5.2：停在梯子上（松手后不掉落）—— y 保持当前高度，只沿梯子中轴
    if (s.ladderId !== null) {
      const ladder = t.ladders[s.ladderId];
      if (!ladder) {
        s.ladderId = null;
      } else {
        // 横向推 → 脱离梯子，吸附回就近楼层
        if (Math.abs(ax.x) > BattleLayout.joystickDead) {
          // 按当前 y 就近吸附楼层，而不是掉回出发层（可能已爬到接近目标层）
          s.layer = layerOfY(t, s.player.y);
          this.stopClimb(true);
          s.player.x += ax.x * MOVE_SPEED * dt;
          s.player.x = clampWalkX(t, s.layer, s.player.x);
          return;
        }
        // 垂直推 → 从当前高度继续上/下换层（仍需松开再推，一次一段）
        if (wantClimb && s.climbArmed && s.climbCooldown <= 0) {
          this.resumeClimb(ax.y > 0 ? -1 : 1);
        }
        // v62.2：停在梯子上时，x 按**当前高度**取 —— 斜梯的两端 x 不同，
        // 统一写 ladder.x 会把人拽回梯段中点，看起来就是浮在半空。
        // 梯子上不按房间卡边（和 tickClimb 一致），否则梯子贴着墙时会被拽下来。
        s.player.x = ladderXAt(ladder, s.player.y - BattleLayout.playerRadius);
        return;   // 停留期间 y 不吸附地板线
      }
    }

    // 垂直推 → 发起一次自动寻梯换层；失败也不再重试，避免刷「封门未开」
    if (wantClimb && s.climbArmed && s.climbCooldown <= 0) {
      s.climbArmed = false;
      this.startClimb(ax.y > 0 ? -1 : 1);
      if (s.climbDir !== 0) return;
    }

    // 水平连续位移；死区内不动
    // v37e：移除「搜索点磁吸辅助」——它会把玩家钉死在搜索点 x，导致走不过搜索点、
    // 且停留搜索与行走打断反复触发（用户反馈「人物走不动、搜索也停止」）。
    // v38b：只在靠近可用搜索点时降低水平速度，帮玩家停稳；不吸附、不钉位、不改
    // player.x 目标值，玩家仍能正常走过搜索点。能否停下仍由玩家松杆时机决定。
    if (Math.abs(ax.x) > BattleLayout.joystickDead) {
      const speed = MOVE_SPEED * this.searchBrakeFactor();
      s.player.x += ax.x * speed * dt;
    }
    s.player.y = playerYOf(t, s.layer);
    s.player.x = clampWalkX(t, s.layer, s.player.x);
  }

  /**
   * v38b：靠近搜索点的软减速系数。
   *
   * 只影响水平位移速度，不写 player.x 的目标值、不做吸附、不拦截输入：
   * 玩家从任意方向都能正常走过搜索点，松杆时机决定最终停在哪里。
   * 已搜尽 / 冷却中的点不减速，避免变成无意义的泥地。
   */
  private searchBrakeFactor(): number {
    const s = this.state;
    let factor = 1;
    for (let i = 0; i < this.trial.spots.length; i++) {
      if (s.spotRemaining[i] <= 0 || s.spotCooldown[i] > 0) continue;
      const sp = this.trial.spots[i];
      if (sp.layer !== s.layer) continue;
      const d = Math.abs(sp.x - s.player.x);
      if (d >= BattleLayout.spotBrakeRange) continue;
      const closeness = 1 - d / BattleLayout.spotBrakeRange;
      factor = Math.min(factor, 1 - closeness * BattleLayout.spotBrakeStrength);
    }
    return Math.max(0.35, factor);
  }

  private startClimb(dir: number): void {
    const s = this.state;
    const t = this.trial.terrain;
    const dest = s.layer + dir;
    if (dest < 0 || dest >= t.floorLines.length) {
      this.toast(dir < 0 ? '已在最高层' : '已在最底层');
      s.climbCooldown = 0.4;
      return;
    }
    if (dest === this.trial.extractLayer && !s.unlocked) {
      this.toast(`封门未开，先攒够 ${this.trial.doorCost} 功德`);
      s.climbCooldown = 0.4;
      return;
    }
    const ladder = ladderFor(t, s.layer, dir, s.player.x);
    if (!ladder) {
      this.toast('这一侧没有梯子，换个方向走');
      s.climbCooldown = 0.4;
      return;
    }
    /**
     * 只自动走一小段到梯脚。以前不管差多远都自动跑过去，
     * 于是在房间另一头按「下」，人会以 1.4 倍步速横穿几间房钻进另一个梯口 ——
     * 用户眼里就是「从楼梯上直接掉下来、瞬移到另一个梯子口」。
     * 超出这个距离就明确提示，由玩家自己走到梯口再按。
     */
    const entryX = ladder.from === s.layer ? (ladder.xBottom ?? ladder.x) : (ladder.xTop ?? ladder.x);
    if (Math.abs(entryX - s.player.x) > BattleLayout.autoClimbReach) {
      this.toast('离梯口太远，先走到梯子旁再换层');
      s.climbCooldown = 0.35;
      return;
    }
    s.ladderId = ladder.id;
    s.ladderFrom = s.layer;
    s.climbDir = dir;
    // 爬梯朝向按梯段走向给 PlayerAvatar 用（右梯向上 = 向右，向下 = 向左）
    const xLo = ladder.path ? ladder.path[0].x : (ladder.xBottom ?? ladder.x);
    const xHi = ladder.path ? ladder.path[ladder.path.length - 1].x : (ladder.xTop ?? ladder.x);
    s.faceHint = (xHi - xLo) >= 0 ? (dir < 0 ? 1 : -1) : (dir < 0 ? -1 : 1);
  }

  /** 先横向走到梯子口，再沿梯子垂直移动到目标层地板线 */
  private tickClimb(dt: number): void {
    const s = this.state;
    const t = this.trial.terrain;
    const ladder = s.ladderId !== null ? t.ladders[s.ladderId] : null;
    if (!ladder) { this.stopClimb(true); return; }

    // v5.2：目标层由梯子的 from/to 决定（from=上层、to=下层），
    // 这样从梯段中途恢复时也能正确上/下，不依赖 s.layer + dir
    const dest = s.climbDir < 0 ? Math.min(ladder.from, ladder.to) : Math.max(ladder.from, ladder.to);
    if (dest === this.trial.extractLayer && !s.unlocked) {
      this.toast(`封门未开，先攒够 ${this.trial.doorCost} 功德`);
      this.stopClimb(true);
      return;
    }

    /**
     * v51：沿**斜线**爬，不再「先走到梯脚再直上直下」。
     *
     * 旧版两阶段：横向先走到 ladder.x（踏面中心的投影 x），再垂直升到目标层。
     * 画面上楼梯是从梯脚斜着架到上层洞口的，于是人物看起来像贴着墙直上直下，
     * 与底图画出来的楼梯完全不重合。
     *
     * 现在每一帧同时朝 (ladder.x, 目标层地板线) 推进，x/y 按同一个比例走，
     * 轨迹就是一条斜线；中途松手 / 恢复（resumeClimb）也从当前位置直接接着斜着走。
     */
    const destY = playerYOf(t, dest);
    // 上行到 xTop（上层落点）、下行到 xBottom（下层梯脚）；旧档没有这两字段就退回中点
    const up = dest < s.layer;             // 地形层号小 = 更高层
    // 有贴素材折线时，两端也按折线取（折线末点通常就在上层梯口，不能再用几何中点）
    const path = ladder.path;
    const xLo = path ? path[0].x : (ladder.xBottom ?? ladder.x);
    const xHi = path ? path[path.length - 1].x : (ladder.xTop ?? ladder.x);
    const destX = up ? xHi : xLo;
    const footX = up ? xLo : xHi;

    /**
     * v52b：先走到**本层梯脚**再沿斜梯爬。
     * 上一版从当前位置直接斜向落点，玩家站在墙根时连线就变成「反斜线」；
     * 现在只要还站在地板线上，就先水平走到 footX，脚一离开地板才按斜线推进。
     * 中途松手停在斜面上时 y 已离开地板，恢复后直接接着爬，不会退回梯脚。
     */
    const onFloor = Math.abs(s.player.y - playerYOf(t, s.layer)) < 8;
    // 「先走到梯脚」只适用于刚从地板发起攀爬；中途停在梯上再往下时，
    // 人本来就在梯线上，继续按这段逻辑会让他沿地板又走回另一端的梯口。
    const onLadderLine = Math.abs(s.player.x - ladderXAt(ladder, s.player.y - BattleLayout.playerRadius)) < 8;
    if (onFloor && !onLadderLine && Math.abs(footX - s.player.x) > 6) {
      const d = footX - s.player.x;
      s.player.x += Math.sign(d) * Math.min(Math.abs(d), MOVE_SPEED * 1.4 * dt);
      return;
    }

    /**
     * v62.2：x 每帧都贴回梯子线，不再「从当前位置斜拉向落点」。
     *
     * 旧版是 x/y 同时朝 (destX, destY) 推进 —— 只要起点不在梯脚正上方
     * （比如中途松手后恢复、或者从梯子侧面走进来），连线就会偏离楼梯，
     * 人看起来悬在踏面外面。现在 y 照常推进，x 直接由当前高度算出
     * （斜梯插值 / 直梯常数），轨迹恒等于梯子的投影线。
     *
     * 速度仍按整段斜线的长度折算，节奏和旧版一致。
     */
    /**
     * 斜率必须按**梯子自身的两端**算，不能用 (destY − playerYOf(t,s.layer))。
     * 中途松手后往下走时 dest === s.layer（还没换层），那个式子恒等于 0，
     * stepY 就永远是 0 —— 人卡在梯段半空，按「下」完全没反应。
     */
    const spanX = destX - footX;
    const spanY = ladder.yTop - ladder.yBottom;
    const slope = Math.hypot(spanX, spanY) > 1 ? Math.abs(spanY) / Math.hypot(spanX, spanY) : 1;
    const dy = destY - s.player.y;
    if (Math.abs(dy) > 4) {
      const stepY = Math.min(Math.abs(dy), BattleLayout.playerClimbSpeed * dt * slope);
      s.player.y += Math.sign(dy) * stepY;
      s.player.x = ladderXAt(ladder, s.player.y - BattleLayout.playerRadius);
      return;
    }
    s.player.x = destX;
    s.player.y = destY;
    s.layer = dest;
    this.stopClimb(false);
    s.climbCooldown = 0.4;
  }

  /**
   * v5.2：松手停在梯子上——只清 climbDir，保留 ladderId / ladderFrom 与当前 y。
   * 再次推垂直方向时由 resumeClimb() 从当前高度继续，不再吸附回地板线。
   */
  private pauseClimb(): void {
    const s = this.state;
    if (s.climbDir === 0) return;
    s.climbDir = 0;
  }

  /** v5.2：从梯段中途继续往上（dir=-1）/ 往下（dir=+1）爬到该端楼层 */
  private resumeClimb(dir: number): void {
    const s = this.state;
    const t = this.trial.terrain;
    const ladder = s.ladderId !== null ? t.ladders[s.ladderId] : null;
    if (!ladder) return;
    const dest = dir < 0 ? Math.min(ladder.from, ladder.to) : Math.max(ladder.from, ladder.to);
    if (dest === this.trial.extractLayer && !s.unlocked) {
      this.toast(`封门未开，先攒够 ${this.trial.doorCost} 功德`);
      s.climbCooldown = 0.4;
      return;
    }
    s.climbArmed = false;
    s.climbDir = dir;
    const xLo = ladder.path ? ladder.path[0].x : (ladder.xBottom ?? ladder.x);
    const xHi = ladder.path ? ladder.path[ladder.path.length - 1].x : (ladder.xTop ?? ladder.x);
    s.faceHint = (xHi - xLo) >= 0 ? (dir < 0 ? 1 : -1) : (dir < 0 ? -1 : 1);
  }

  private stopClimb(snap: boolean): void {
    const s = this.state;
    s.climbDir = 0;
    s.ladderId = null;
    if (snap) s.player.y = playerYOf(this.trial.terrain, s.layer);
  }
}
