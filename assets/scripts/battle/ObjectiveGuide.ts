import { Color, Graphics, Label, Node, UITransform } from 'cc';
import { BattleState, TrialRuntime } from '../core/BattleTypes';
import { BattleLayout, Hex, hexColor } from '../core/ThemeTokens';
import { text } from '../ui/UIKit';

/**
 * 目标指引（v52）—— 让玩家一眼知道「下一步该去哪」，避免满楼乱转。
 *
 * 两级提示，口径与 AutoSkill 的视野判定一致（都来自 BattleScene 的镜头视口）：
 *   ① 目标在镜头内 → 目标点上方画**闪烁光环 + 向下箭头**，呼吸频率 2.2Hz；
 *   ② 目标在镜头外 → 视口边缘画**方向箭头 + 汉字标签**，箭头指向目标，
 *      距离按世界距离分三档（近/中/远），颜色区分。
 *
 * 目标优先级（自动推进，不需要玩家手动切换）：
 *   1. 必需物：spots 里 type=objective 且还有剩余次数的点（对应 required 三件）
 *   2. 剧情动作：type=action 且未 done
 *   3. 开封门功德：未解锁且 coin < doorCost → 指向 type=coin / merit 的点
 *   4. 撤离点：封门已开 → 指向屋顶撤离点
 * 全部完成则整个指引收起。
 *
 * 层级：世界光环挂 World 末尾（在主角之上，保证看得见）；
 * 屏幕箭头挂 Viewport 末尾（在 World 之上、HUD 之下，HUD 是 BattleScene 的另一棵子树）。
 */

export interface GuideView {
  cx: number; cy: number; halfW: number; halfH: number;
}

interface Target {
  x: number;
  y: number;
  label: string;
  color: Color;
}

const PULSE_HZ = 2.2;
const EDGE_PAD = 62;          // 箭头离视口边缘的设计像素
const LABEL_TOP = 108;        // 给顶部 HUD 留出的高度

function objectiveSpots(trial: TrialRuntime, s: BattleState): number[] {
  const out: number[] = [];
  trial.spots.forEach((sp, i) => {
    if (sp.type !== 'objective' || (s.spotRemaining[i] || 0) <= 0) return;
    out.push(i);
  });
  return out;
}

export class ObjectiveGuide {
  private worldFx: Node;
  private screenFx: Node;
  private worldG: Graphics;
  private screenG: Graphics;
  private labelNode: Label;
  private t = 0;

  constructor(world: Node, viewport: Node, vh: number) {
    this.worldFx = new Node('ObjectiveGuideWorld');
    this.worldFx.setParent(world);
    this.worldFx.addComponent(UITransform).setContentSize(160, 160);
    this.worldG = this.worldFx.addComponent(Graphics);

    this.screenFx = new Node('ObjectiveGuideScreen');
    this.screenFx.setParent(viewport);
    this.screenFx.addComponent(UITransform).setContentSize(BattleLayout.viewW, vh);
    this.screenFx.setPosition(0, 0, 0);
    this.screenG = this.screenFx.addComponent(Graphics);
    this.labelNode = text(this.screenFx, 'GuideLabel', '', 13, Hex.gold, 0, 0, 240, 26);
    this.labelNode.node.active = false;
  }

  /** 当前首要目标的坐标与文字；没有目标返回 null（指引收起） */
  private target(s: BattleState): Target | null {
    const t = this.trialRuntime;
    if (!t) return null;

    // 1) 必需物
    const objs = objectiveSpots(t, s);
    if (objs.length) {
      const i = objs[0];
      const sp = t.spots[i];
      return { x: sp.x, y: sp.y, label: sp.label || sp.item || '信物', color: hexColor(Hex.gold) };
    }
    // 2) 剧情动作
    if (!s.actionDone) {
      const i = t.spots.findIndex(sp => sp.type === 'action' && (s.spotRemaining[t.spots.indexOf(sp)] || 0) > 0);
      if (i >= 0) {
        const sp = t.spots[i];
        return { x: sp.x, y: sp.y, label: sp.label || '剧情', color: hexColor(Hex.jade) };
      }
    }
    // 3) 开封门功德
    if (!s.unlocked && s.coin < this.doorCost) {
      const i = t.spots.findIndex((sp, k) =>
        (sp.type === 'coin' || sp.type === 'supply')
        && (s.spotRemaining[k] || 0) > 0);
      if (i >= 0) {
        const sp = t.spots[i];
        return { x: sp.x, y: sp.y, label: `功德 ${Math.floor(s.coin)}/${this.doorCost}`, color: hexColor(Hex.gold) };
      }
    }
    // 4) 撤离点（封门开了才指，否则玩家去了也上不去）
    if (s.unlocked) {
      const ex = t.terrain.extract;
      return { x: ex.x, y: ex.y, label: '撤离点', color: hexColor(Hex.jade) };
    }
    return null;
  }

  private trialRuntime: TrialRuntime | null = null;
  private doorCost = 60;

  bind(trial: TrialRuntime, doorCost: number): void {
    this.trialRuntime = trial;
    this.doorCost = doorCost;
  }

  tick(dt: number, s: BattleState, view: GuideView): void {
    this.t += dt;
    const target = this.target(s);
    if (!target) {
      this.worldG.clear();
      this.screenG.clear();
      this.labelNode.node.active = false;
      this.worldFx.active = false;
      this.screenFx.active = false;
      return;
    }
    this.worldFx.active = true;
    this.screenFx.active = true;
    this.labelNode.node.active = false;

    // 屏内判定留 40px 余量：目标贴着边缘时也按「快出屏」处理，给箭头提示
    const inside = Math.abs(target.x - view.cx) <= view.halfW - 40
      && Math.abs(target.y - view.cy) <= view.halfH - 60;

    if (inside) {
      this.worldG.clear();
      this.paintWorld(target);
      this.screenG.clear();
      this.labelNode.node.active = false;
    } else {
      this.worldG.clear();
      this.paintScreen(target, s, view);
    }
  }

  /** 镜头内：目标正上方的呼吸光环 + 指示线，像搜索点光晕但更亮、更大 */
  private paintWorld(target: Target): void {
    const g = this.worldG;
    g.clear();
    const wave = 0.5 + 0.5 * Math.sin(this.t * PULSE_HZ * Math.PI * 2);
    const c = target.color;
    this.worldFx.setPosition(target.x, target.y + 46, 0);
    const R = 22 + wave * 8;
    g.fillColor = new Color(c.r, c.g, c.b, Math.round(28 + wave * 34));
    g.circle(0, 0, R + 10); g.fill();
    g.lineWidth = 2.4;
    g.strokeColor = new Color(c.r, c.g, c.b, Math.round(150 + wave * 90));
    g.circle(0, 0, R); g.stroke();
    // 向下的小箭头，明确「目标在下面」
    g.fillColor = new Color(c.r, c.g, c.b, 220);
    g.moveTo(-7, -R - 4); g.lineTo(7, -R - 4); g.lineTo(0, -R - 15);
    g.lineTo(-7, -R - 4); g.fill();
  }

  /** 镜头外：把方向夹到视口边框上的箭头 + 文字（3 档距离决定大小） */
  private paintScreen(target: Target, s: BattleState, view: GuideView): void {
    const g = this.screenG;
    g.clear();
    const dx = target.x - s.player.x;
    const dy = target.y - s.player.y;
    const dist = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    const halfW = BattleLayout.viewW / 2;
    const halfH = this.screenFx.getComponent(UITransform)!.contentSize.height / 2;
    // 射线与内缩矩形求交：取两个方向比例里较小的一个
    const kx = (halfW - EDGE_PAD) / Math.max(1e-3, Math.abs(Math.cos(ang)));
    const ky = (halfH - LABEL_TOP - 34) / Math.max(1e-3, Math.abs(Math.sin(ang)));
    const k = Math.min(kx, ky);
    const ax = Math.cos(ang) * k;
    const ay = Math.sin(ang) * k;
    const pulse = 0.72 + 0.28 * Math.sin(this.t * PULSE_HZ * Math.PI * 2);
    const c = target.color;
    const size = dist > 1200 ? 17 : (dist > 600 ? 14 : 11);

    // 旋转的三角箭头（Graphics 不能设变换，手工按 ang 算三个顶点）
    const pts: Array<[number, number]> = [
      [size * 1.5, 0],
      [-size, size * 0.8],
      [-size, -size * 0.8]
    ];
    g.fillColor = new Color(c.r, c.g, c.b, Math.round(150 + pulse * 100));
    g.moveTo(ax + pts[0][0], ay + pts[0][1]);
    g.lineTo(ax + pts[1][0], ay + pts[1][1]);
    g.lineTo(ax + pts[2][0], ay + pts[2][1]);
    g.lineTo(ax + pts[0][0], ay + pts[0][1]);
    g.fill();

    // 距离条：三段短线，越远亮得越多
    const seg = dist > 1200 ? 3 : (dist > 600 ? 2 : 1);
    for (let i = 0; i < 3; i++) {
      g.fillColor = new Color(c.r, c.g, c.b, i < seg ? 220 : 60);
      g.rect(ax - 15 + i * 12, ay - size - 14, 8, 3); g.fill();
    }
    // 标签放在箭头靠屏幕中心的一侧，避免顶到边缘被裁掉
    const lx = ax - Math.cos(ang) * 46;
    const ly = ay - Math.sin(ang) * 40;
    this.labelNode.node.setPosition(lx, ly, 0);
    this.labelNode.string = `${target.label} · ${Math.round(dist)}px`;
    this.labelNode.color = new Color(c.r, c.g, c.b, 230);
    this.labelNode.node.active = true;
  }

  destroy(): void {
    if (this.worldFx.isValid) this.worldFx.destroy();
    if (this.screenFx.isValid) this.screenFx.destroy();
  }
}
