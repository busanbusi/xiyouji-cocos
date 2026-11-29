import { Node, Label, Graphics, Color, UITransform } from 'cc';
import { repaintCircle, text } from '../ui/UIKit';
import { Hex, StyleSet, PanelStyle, BattleLayout, hexColor } from '../core/ThemeTokens';
import { layerOfY } from '../core/Terrain';
import { BattleState, TrialRuntime, Point, isBattleFrozen } from '../core/BattleTypes';
import { DropEntry, GainRecord } from '../core/GameData';
import { LootTableStore } from '../core/LootTable';
import { Progression } from '../core/Progression';
import { SPOT_GRADES, gradeOfQuality, rainbowAt, SpotGrade, GradeStyle } from '../core/SpotGrade';
import { SkillProgress, rollEquip, EquipRoll } from '../core/SkillProgress';

export interface LootHooks {
  onArtifact: () => void;
  onChange: () => void;
  toast: (s: string) => void;
  /** 某个搜索点刚完成一次解锁（i = 点位下标），故事碎片在这里发 */
  onSpotComplete?: (i: number) => void;
  /**
   * 一次解锁的掉落动画：rec 为结算记录，x/y 为搜索点世界坐标。
   * 物件弹出落地、钱币飞向主角，由 DropFx 实现；不接也不影响结算。
   */
  onDrop?: (rec: GainRecord, x: number, y: number) => void;
  /**
   * 搜索点按品质概率掉一件装备：roll 为已掷好的装备（含属性 / 数值 / 品质），
   * x/y 为搜索点世界坐标。BattleScene 收到后在地面生成装备令牌，玩家走过自动装备。
   */
  onEquipDrop?: (roll: EquipRoll, x: number, y: number) => void;
}

const SEARCH_SECONDS = 0.75;

/**
 * 进度环沿弧的渐变取色（对齐搭建平台 v6.34 的 SVG linearGradient）。
 *   null    = 停留预备阶段（还没预掷骰），暗金；
 *   幻色    = 彩虹流光：随游戏时间 t 滚色，弧位置 u 再叠一段相位差，
 *             让同一瞬间弧上也能看到 2~3 种颜色，而不是整圈一个色；
 *   赤 / 金 = 暗 → 亮 → 暗 的圆柱金属高光，color 作基色往白里提。
 * u ∈ [0,1] 是「已走过的进度弧」上的归一化位置。
 */
function ringColor(style: GradeStyle | null, u: number, t: number): Color {
  if (!style) return new Color(150, 118, 42, 255);
  if (style.rainbow) return rainbowAt(style, t + u * 1.8);
  const w = 0.5 - 0.5 * Math.cos(u * Math.PI * 2);      // 0 → 1 → 0
  const b = style.color;
  const k = 0.42 + 0.58 * w;                             // 最暗 42%，最亮 100%
  const lift = (1 - k) * 0.12 * 255;                      // 暗部略微去饱和提亮
  return new Color(
    Math.min(255, Math.round(b.r * k + lift)),
    Math.min(255, Math.round(b.g * k + lift)),
    Math.min(255, Math.round(b.b * k + lift)),
    255
  );
}

/**
 * 搜索点 → 掉落表结算。
 *
 * 一个点**不是一次性**的：每个点带一条 SpotRule（unlockCount / respawnSeconds / drops），
 * 由大厅「天工阁 · 造化炉」配置。每次解锁独立按确定性 seed 掷一次掉落表，
 * 可反复搜出功德钱 / 法宝 / 灵丹 / 真言 / 符箓 / 信物；次数耗尽或冷却中不再响应。
 *
 * 操作门槛不变：走到道具下、松杆停住 0.6s 自动开始解锁；点击仍是立即触发的快捷方式。
 * 停留、搜索、冷却全部由 tick(dt) 的游戏时间驱动，时停时随 BattleScene.update 一起冻结。
 */
export class LootSystem {
  private progress = 0;
  /** 本次搜索总时长（按预掷骰品质：1.5 / 2.5 / 5 秒），替代原来固定 0.75s */
  private searchDuration = SEARCH_SECONDS;
  /** 预掷骰结果：搜索开始就算出来（seed 确定，complete 复用同一份，不改掉落） */
  private pendingEntry: DropEntry | null = null;
  private pendingGrade: SpotGrade = 'iridescent';
  /** 每个点最近一次解锁的等级（未搜过为 null），供 SpotFx 常驻染色 */
  private spotGrades: (SpotGrade | null)[] = [];
  private active = -1;
  private nearFlags: boolean[];
  /** 停留自动拾取状态 */
  private dwellIndex = -1;
  private dwellTime = 0;
  private lastX = 0;
  private lastY = 0;
  private dwellBars: Graphics[] = [];
  private countLabels: Label[] = [];
  private paintedIndex = -1;
  private paintedRatio = -1;
  private countTicker = 0;

  constructor(
    private state: BattleState,
    private trial: TrialRuntime,
    private spotNodes: Node[],
    private spotLabels: Label[],
    private hooks: LootHooks,
    private skillProgress: SkillProgress,
    private spotR: number = BattleLayout.spotRadius
  ) {
    this.nearFlags = trial.spots.map(() => false);
    this.spotGrades = trial.spots.map(() => null);
    this.lastX = state.player.x;
    this.lastY = state.player.y;
    spotNodes.forEach((n, i) => {
      const bar = new Node('DwellBar');
      bar.setParent(n);
      // 精致圆环最外到 R+9.2（刻度），画布留足，避免节点边界小于绘制范围
      const barBox = (this.spotR + 14) * 2;
      bar.addComponent(UITransform).setContentSize(barBox, barBox);
      this.dwellBars.push(bar.addComponent(Graphics));
      // 剩余次数角标：×3 表示还能再搜 3 次，耗尽显示「空」
      this.countLabels.push(
        text(n, 'Count', '', 10, Hex.paper3, 0, -this.spotR - 16, 54, 16)
      );
    });
    this.paintCounts();
  }

  private baseStyle(type: string): PanelStyle {
    return type === 'action' ? StyleSet.spotAction : StyleSet.spot;
  }

  /** 返回被点中的搜索点下标；必须同层、水平几乎对齐、且点在搜索点下方。 */
  hit(p: Point): number {
    const L = layerOfY(this.trial.terrain, p.y);
    let best = -1, bestD = this.spotR + 6;
    this.trial.spots.forEach((sp, i) => {
      if (!this.available(i) || sp.layer !== L) return;
      const below = sp.y - p.y;
      if (below < 0 || below > BattleLayout.searchVerticalRange) return;
      const d = Math.abs(sp.x - p.x);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  /**
   * 玩家是否站在搜索点下方（搜索/停留共用，避免隔着半间房触发）。
   * v38b：恢复严格 12px 判定；帮玩家停稳改由 MoveController 的近点软减速负责，
   * 这里不移动、不吸附、也不放宽规则。
   */
  private underSpot(i: number): boolean {
    const sp = this.trial.spots[i];
    const p = this.state.player;
    if (sp.layer !== this.state.layer) return false;
    if (Math.abs(sp.x - p.x) > BattleLayout.searchRange) return false;
    const above = sp.y - p.y;
    return above >= 0 && above <= BattleLayout.searchVerticalRange;
  }

  /** 次数未耗尽且不在冷却中 */
  private available(i: number): boolean {
    const s = this.state;
    return s.spotRemaining[i] > 0 && s.spotCooldown[i] <= 0;
  }

  /** 兼容旧调用：true 表示这个点已经搜尽 */
  isDone(i: number): boolean { return this.state.spotRemaining[i] <= 0; }

  /** 当前搜索点的等级色（正在搜的用本次预掷结果，其余用上次结果），供光晕同步 */
  gradeOf(i: number): SpotGrade | null {
    if (this.state.searching && this.active === i) return this.pendingGrade;
    return this.spotGrades[i] || null;
  }

  /** 点击 / 停留自动触发都会走这里；条件校验与搜索流程保持原样 */
  trySearch(i: number): boolean {
    const s = this.state;
    if (i < 0 || s.phase !== 'explore' || isBattleFrozen(s) || s.searching) return false;
    const sp = this.trial.spots[i];
    if (this.isDone(i)) { this.hooks.toast('此处已搜尽'); return false; }
    if (s.spotCooldown[i] > 0) {
      this.hooks.toast(`灵气未复 · ${s.spotCooldown[i].toFixed(1)} 秒后可再搜`);
      return false;
    }
    if (sp.layer !== s.layer) {
      this.hooks.toast('先沿梯子走到这一层');
      return false;
    }
    if (!this.underSpot(i)) {
      this.hooks.toast('站到搜索点正下方再搜索');
      return false;
    }
    if (sp.type === 'action' && !this.trial.required.every(r => s.objectives.includes(r))) {
      this.hooks.toast('先集齐信物，再完成剧情动作');
      return false;
    }
    this.dwellIndex = -1;
    this.dwellTime = 0;
    s.searching = true;
    s.target = null;
    this.active = i;
    // 预掷骰拿品质 → 决定等级色与搜索时长（seed 确定，complete 复用同结果）
    this.pendingEntry = this.rollFor(i);
    const item = LootTableStore.itemOf(this.pendingEntry!);
    this.pendingGrade = gradeOfQuality(item.quality);
    this.spotGrades[i] = this.pendingGrade;
    // 装备的「搜索提速」缩短搜索时长（下限 40%）
    this.searchDuration = SPOT_GRADES[this.pendingGrade].seconds * this.skillProgress.searchFactor();
    this.progress = this.searchDuration;
    this.spotLabels[i].string = '…';
    this.hooks.toast(SPOT_GRADES[this.pendingGrade].label + '光 · 解锁中…');
    return true;
  }

  /** 范围内、未完成、冷却结束、前置条件满足的最近搜索点；重叠时只累计最近的一个 */
  private findDwellTarget(): number {
    const s = this.state;
    let best = -1, bestD = Number.POSITIVE_INFINITY;
    this.trial.spots.forEach((sp, i) => {
      if (!this.available(i) || !this.underSpot(i)) return;
      // 剧情动作需先集齐信物：不累计停留，避免玩家干等一个必然失败的目标
      if (sp.type === 'action' && !this.trial.required.every(r => s.objectives.includes(r))) return;
      const d = Math.abs(sp.x - s.player.x);
      if (d <= bestD) { bestD = d; best = i; }
    });
    return best;
  }

  /**
   * 每帧推进：搜索进度 + 冷却 + 停留自动拾取。
   * 全部由游戏 dt 驱动，时停时随 BattleScene.update 早退一起冻结。
   */
  tick(dt: number): void {
    const s = this.state;
    if (isBattleFrozen(s)) return;

    // —— 冷却推进：冷却结束的点重新变亮，可以继续解锁 ——
    let cooling = false;
    for (let i = 0; i < s.spotCooldown.length; i++) {
      if (s.spotCooldown[i] > 0) {
        cooling = true;
        s.spotCooldown[i] = Math.max(0, s.spotCooldown[i] - dt);
        if (s.spotCooldown[i] === 0) this.repaintSpot(i);
      }
    }
    // 冷却读秒每 0.1s 刷一次角标，不必每帧重绘 Graphics
    this.countTicker += dt;
    if (cooling && this.countTicker >= 0.1) {
      this.countTicker = 0;
      this.paintCounts();
    }

    // —— 搜索进行中：按品质时长推进（幻色1.5 / 红色2.5 / 金色5s）——
    if (s.searching && this.active >= 0) {
      this.progress -= dt;
      this.paintProgress(this.active, 1 - Math.max(0, this.progress) / this.searchDuration);
      if (this.progress > 0) return;
      this.complete(this.active);
      this.clearDwell();
      return;
    }

    // —— 停留自动拾取 ——
    const dx = s.player.x - this.lastX;
    const dy = s.player.y - this.lastY;
    this.lastX = s.player.x;
    this.lastY = s.player.y;
    const still = Math.hypot(dx, dy) <= BattleLayout.dwellMoveTol
      && Math.hypot(s.moveAxis.x, s.moveAxis.y) < 0.05;

    const i = this.findDwellTarget();
    if (i < 0 || !still || s.phase !== 'explore') {
      this.clearDwell();
      return;
    }
    if (i !== this.dwellIndex) {
      this.dwellIndex = i;
      this.dwellTime = 0;
    }
    this.dwellTime += dt;
    const ratio = Math.min(1, this.dwellTime / BattleLayout.dwellSeconds);
    this.paintProgress(i, ratio);
    if (this.dwellTime >= BattleLayout.dwellSeconds) {
      const target = i;
      this.clearDwell();
      this.trySearch(target);   // 复用既有条件校验 + 搜索流程
    }
  }

  /** 装备掷骰用的确定性随机源：seed + 点位 + 解锁序号，同关同点同次结果一致 */
  private seededRnd(i: number, unlockIndex: number): () => number {
    let state = (this.trial.seed ^ (i * 2654435761) ^ (unlockIndex * 1013904223)) >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }

  /** 该点本次解锁会掉什么（纯函数、seed 确定）—— trySearch 预掷一次，
   *  complete 再掷必然同结果，所以「提前用品质决定搜索时长」不会改变掉落。 */
  private rollFor(i: number): DropEntry {
    const sp = this.trial.spots[i];
    const unlockIndex = this.state.spotUnlocked[i];
    // 剧情必需物：首次解锁必掉本难指定的信物（用 sp.item 覆盖通用掉落名）
    if (sp.type === 'objective' && unlockIndex === 0) {
      return { kind: 'relic', itemId: sp.item || sp.label, amount: 1 };
    }
    let entry = LootTableStore.roll(sp.rule, this.trial.id, i, unlockIndex);
    // 信物只在首次必掉，后续掷到 relic 时降级为功德，避免塞进错误的必需物
    if (entry.kind === 'relic') entry = { kind: 'coin', itemId: '功德钱', amount: 40 };
    return entry;
  }

  /** 一次解锁完成：扣次数、起冷却、结算到局内状态（掉落用预掷结果，品质与进度环一致） */
  private complete(i: number): void {
    const s = this.state;
    const sp = this.trial.spots[i];
    const unlockIndex = s.spotUnlocked[i];

    s.spotRemaining[i] = Math.max(0, s.spotRemaining[i] - 1);
    s.spotUnlocked[i] = unlockIndex + 1;
    s.spotCooldown[i] = sp.rule.respawnSeconds;

    const entry = this.pendingEntry ?? this.rollFor(i);
    const rec = Progression.applyDrop(s, entry, sp.id, unlockIndex);
    // 掉落动画：物件从箱里弹出落到地上，钱币飞向主角（纯视觉，不影响结算）
    this.hooks.onDrop?.(rec, sp.x, sp.y);

    // 装备掉落：按本次掉落品质掷一件，落地面等玩家走过自动装备
    if (this.hooks.onEquipDrop) {
      const rnd = this.seededRnd(i, unlockIndex);
      const roll = rollEquip(rnd, rec.quality);
      if (roll) this.hooks.onEquipDrop(roll, sp.x, sp.y);
    }

    if (sp.type === 'action') s.actionDone = true;
    // 法器龛首次开启仍保留「二选一」局内 Build，作为掉落之外的额外选择
    if (sp.type === 'artifact' && unlockIndex === 0) this.hooks.onArtifact();

    s.searching = false;
    this.active = -1;
    this.pendingEntry = null;
    this.dwellBars[i]?.clear();   // 搜索完成，圆环收掉（下次搜索重新走满）
    this.paintedIndex = -1; this.paintedRatio = -1;
    this.spotLabels[i].string = s.spotRemaining[i] > 0 ? sp.glyph : '空';
    this.repaintSpot(i);
    this.paintCounts();
    this.hooks.toast(rec.kind === 'relic'
      ? `获得信物 · ${rec.name}`
      : `获得 ${rec.name} · ${Progression.dropSummary(rec)}`);
    this.hooks.onChange();
    this.hooks.onSpotComplete?.(i);
  }

  /** 只重绘当前目标点的进度条；进度变化不明显或目标未变时跳过，避免每帧刷 Graphics */
  /** 精致搜索进度圆环（对齐搭建平台 v6.34 的六层画法）：
   *   ① 轨道凹槽（暗底粗环 + 内外细描边） ② 12 道刻度 ③ 外发光粗环
   *   ④ 分段渐变主体弧 ⑤ 内芯高光细白弧 ⑥ 进度末端光点
   *  颜色按等级：幻色=彩虹流光、红色=朱砂、金色=泥金；停留预备用暗金。
   *  Cocos Graphics 的 stroke 不支持渐变，用 N 段独立 arc 逐段取色模拟，
   *  每段先 moveTo 开新子路径，避免段与段之间连出多余直线。 */
  private paintProgress(i: number, ratio: number): void {
    if (i === this.paintedIndex && Math.abs(ratio - this.paintedRatio) < 0.008) return;
    if (this.paintedIndex >= 0 && this.paintedIndex !== i) {
      this.dwellBars[this.paintedIndex]?.clear();
    }
    const g = this.dwellBars[i];
    if (!g) return;
    g.clear();
    const R = this.spotR + 4;
    const searching = this.state.searching && this.active === i;
    const style = searching ? SPOT_GRADES[this.pendingGrade] : null;
    const t = this.state.elapsed;
    const base = style ? style.color : hexColor(Hex.gold);
    const p = Math.max(0, Math.min(1, ratio));
    const start = -Math.PI / 2;                                   // 12 点方向
    const end = start + Math.PI * 2 * p;

    // ① 轨道凹槽：暗底 + 外圈主色细描边 + 内圈白色细描边
    g.lineWidth = 6.4;
    g.strokeColor = new Color(7, 22, 28, 210);
    g.arc(0, 0, R, 0, Math.PI * 2, false);
    g.stroke();
    g.lineWidth = 1;
    g.strokeColor = new Color(base.r, base.g, base.b, 82);
    g.arc(0, 0, R + 3.4, 0, Math.PI * 2, false);
    g.stroke();
    g.strokeColor = new Color(255, 255, 255, 36);
    g.arc(0, 0, R - 3.4, 0, Math.PI * 2, false);
    g.stroke();

    // ② 12 道刻度（每 3 道加长加粗，做出仪表感）
    for (let k = 0; k < 12; k++) {
      const ang = (k - 3) * Math.PI / 6;
      const major = k % 3 === 0;
      const ro = R + 4, ri = ro + (major ? 5.2 : 3.6);
      g.lineWidth = major ? 1.3 : 0.9;
      g.strokeColor = new Color(base.r, base.g, base.b, major ? 140 : 71);
      g.moveTo(Math.cos(ang) * ro, Math.sin(ang) * ro);
      g.lineTo(Math.cos(ang) * ri, Math.sin(ang) * ri);
      g.stroke();
    }

    if (p > 0.001) {
      // 段数随进度弧长度自适应：短弧不浪费、长弧渐变够平滑
      const SEG = Math.max(8, Math.min(28, Math.ceil(28 * p)));
      const da = (end - start) / SEG;
      // ③ 外发光：粗、半透明，与主体同色，模拟 bloom
      g.lineWidth = 9;
      for (let k = 0; k < SEG; k++) {
        const a0 = start + da * k, a1 = a0 + da;
        const c = ringColor(style, (k + 0.5) / SEG, t);
        g.strokeColor = new Color(c.r, c.g, c.b, 61);
        g.moveTo(Math.cos(a0) * R, Math.sin(a0) * R);
        g.arc(0, 0, R, a0, a1, false);
        g.stroke();
      }
      // ④ 主体渐变进度弧
      g.lineWidth = 4.6;
      for (let k = 0; k < SEG; k++) {
        const a0 = start + da * k, a1 = a0 + da;
        const c = ringColor(style, (k + 0.5) / SEG, t);
        g.strokeColor = new Color(c.r, c.g, c.b, 245);
        g.moveTo(Math.cos(a0) * R, Math.sin(a0) * R);
        g.arc(0, 0, R, a0, a1, false);
        g.stroke();
      }
      // ⑤ 内芯高光：贴内侧的细白弧，给环一圈立体厚度
      g.lineWidth = 1;
      g.strokeColor = new Color(255, 255, 255, 97);
      g.moveTo(Math.cos(start) * (R - 1.6), Math.sin(start) * (R - 1.6));
      g.arc(0, 0, R - 1.6, start, end, false);
      g.stroke();

      // ⑥ 端点光点：外柔光 + 中亮 + 白芯，跟着进度末端走
      const ex = Math.cos(end) * R, ey = Math.sin(end) * R;
      g.fillColor = new Color(base.r, base.g, base.b, 110);
      g.circle(ex, ey, 5.2);
      g.fill();
      const hc = ringColor(style, 1, t);
      g.fillColor = new Color(hc.r, hc.g, hc.b, 165);
      g.circle(ex, ey, 2.9);
      g.fill();
      g.fillColor = new Color(255, 255, 255, 235);
      g.circle(ex, ey, 1.5);
      g.fill();
    }
    this.paintedIndex = i;
    this.paintedRatio = ratio;
  }

  private clearDwell(): void {
    if (this.paintedIndex >= 0) this.dwellBars[this.paintedIndex]?.clear();
    this.paintedIndex = -1;
    this.paintedRatio = -1;
    this.dwellIndex = -1;
    this.dwellTime = 0;
  }

  /**
   * 行走打断搜索（v37d）：玩家推摇杆离开时取消当前解锁，不结算、不扣次数、不进冷却。
   * 只恢复 searching 状态与进度环/文本，让 MoveController 立刻能继续移动。
   */
  cancelSearch(): boolean {
    const s = this.state;
    if (!s.searching || this.active < 0) return false;
    const i = this.active;
    const sp = this.trial.spots[i];
    s.searching = false;
    this.active = -1;
    this.pendingEntry = null;
    this.searchDuration = 0;
    this.progress = 0;
    this.dwellBars[i]?.clear();
    this.paintedIndex = -1;
    this.paintedRatio = -1;
    this.clearDwell();
    this.spotLabels[i].string = s.spotRemaining[i] > 0 ? (sp?.glyph ?? '') : '空';
    this.repaintSpot(i);
    this.hooks.toast('搜索已中断');
    return true;
  }

  /** 剩余次数角标 + 搜尽 / 冷却时的置灰态 */
  private paintCounts(): void {
    const s = this.state;
    this.trial.spots.forEach((_, i) => {
      const left = s.spotRemaining[i];
      const cd = s.spotCooldown[i];
      const l = this.countLabels[i];
      if (!l) return;
      l.string = left <= 0 ? '已尽' : cd > 0 ? `灵气 ${cd.toFixed(1)}s` : `×${left}`;
      l.color = hexColor(left <= 0 ? Hex.muted : cd > 0 ? Hex.paper3 : Hex.gold);
    });
  }

  private repaintSpot(i: number): void {
    const s = this.state;
    const sp = this.trial.spots[i];
    if (s.spotRemaining[i] <= 0) {
      repaintCircle(this.spotNodes[i], this.spotR, StyleSet.spotDone);
    } else if (s.spotCooldown[i] > 0) {
      repaintCircle(this.spotNodes[i], this.spotR, {
        ...this.baseStyle(sp.type), lineWidth: 1
      });
    } else {
      repaintCircle(this.spotNodes[i], this.spotR, this.baseStyle(sp.type));
    }
    this.paintCounts();
  }

  /** 靠近搜索点时加粗描边，只在状态变化时重绘，避免每帧刷 Graphics */
  refreshNear(): void {
    const s = this.state;
    this.trial.spots.forEach((sp, i) => {
      if (s.spotRemaining[i] <= 0) return;
      const near = s.phase === 'explore' && this.underSpot(i);
      if (near === this.nearFlags[i]) return;
      this.nearFlags[i] = near;
      const base = this.baseStyle(sp.type);
      repaintCircle(this.spotNodes[i], this.spotR,
        near ? { ...base, lineWidth: 4 } : base);
    });
  }
}
