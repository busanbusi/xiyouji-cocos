import { Node, UITransform, Graphics, Label } from 'cc';
import { box, text } from './UIKit';
import { Hex, StyleSet, BattleLayout, hexColor } from '../core/ThemeTokens';
import { TerrainDef } from '../core/Terrain';
import { BattleState, Point } from '../core/BattleTypes';

/**
 * 小地图：镜头聚焦主角后，用它保持方位感。
 *
 * 地形世界是「中心原点 / y 向上」，小地图 Graphics 也是中心原点，
 * 因此世界坐标乘统一缩放 k 即可直接落点，不需要再做左右 / 上下翻转。
 * 每帧重绘约 20 个矩形，原型阶段开销可忽略；正式版可换成 RenderTexture。
 */
export class MiniMap {
  private g: Graphics;
  private caption: Label;
  private k: number;
  private frame!: Node;
  private shown = true;

  constructor(parent: Node, private terrain: TerrainDef) {
    const w = BattleLayout.miniMapW;
    const h = BattleLayout.miniMapH;
    const frame = box(parent, 'MiniMap', w, h, -250, 390, StyleSet.miniMap);
    this.frame = frame;
    this.caption = text(parent, 'MiniCaption', '劫簿 · 已探 0%', 10, Hex.gold,
      -250, 390 + h / 2 + 12, w, 20);

    const canvas = new Node('MiniCanvas');
    canvas.setParent(frame);
    canvas.addComponent(UITransform).setContentSize(w - 8, h - 8);
    canvas.setPosition(0, 0, 0);
    this.g = canvas.addComponent(Graphics);
    this.k = Math.min((w - 14) / terrain.worldW, (h - 14) / terrain.worldH);
  }

  /** 显隐整块小地图（底板 + 标题） */
  setVisible(v: boolean): void {
    this.shown = v;
    if (this.frame && this.frame.isValid) this.frame.active = v;
    if (this.caption && this.caption.isValid) this.caption.node.active = v;
  }

  get visible(): boolean { return this.shown; }

  /** 挪位置：全屏关卡版式把它收到右上角 */
  place(x: number, y: number): void {
    if (this.frame && this.frame.isValid) this.frame.setPosition(x, y, 0);
    if (this.caption && this.caption.isValid) {
      this.caption.node.setPosition(x, y + BattleLayout.miniMapH / 2 + 12, 0);
    }
  }

  draw(center: Point, s: BattleState): void {
    const g = this.g;
    const k = this.k;
    const t = this.terrain;
    const w = BattleLayout.miniMapW;
    const h = BattleLayout.miniMapH;
    g.clear();

    g.fillColor = hexColor('#0B1A20');
    g.rect(-w / 2, -h / 2, w, h);
    g.fill();

    // 楼层线
    g.fillColor = hexColor(Hex.paper3);
    t.floorLines.forEach(fy => {
      g.rect(-t.worldW * k / 2, fy * k - 0.8, t.worldW * k, 1.6);
      g.fill();
    });

    // 房间：已探索亮石绿，未探索暗石青
    t.rooms.forEach((r, i) => {
      g.fillColor = hexColor(s.explored[i] ? Hex.jade : Hex.ink3);
      g.rect(r.x * k - r.w * k / 2, r.y * k - r.h * k / 2,
        Math.max(2, r.w * k), Math.max(2, r.h * k));
      g.fill();
    });

    // 梯子与封门
    g.fillColor = hexColor(Hex.gold);
    t.ladders.forEach(l => {
      g.rect(l.x * k - 1, l.yBottom * k, 2, (l.yTop - l.yBottom) * k);
      g.fill();
    });
    g.fillColor = hexColor(s.unlocked ? Hex.jade : Hex.cinnabar);
    g.rect(t.gate.x * k - 3, t.gate.y * k - 3, 6, 6);
    g.fill();

    // 撤离点
    g.fillColor = hexColor(Hex.jade);
    g.circle(t.extract.x * k, t.extract.y * k, 4);
    g.fill();

    // 当前视口框：镜头拉近后，一屏对应的世界尺寸要除以 cameraZoom
    const viewWorldW = BattleLayout.viewW / BattleLayout.cameraZoom;
    const viewWorldH = BattleLayout.viewH / BattleLayout.cameraZoom;
    g.strokeColor = hexColor(Hex.light);
    g.lineWidth = 1.5;
    g.rect(center.x * k - viewWorldW * k / 2,
      center.y * k - viewWorldH * k / 2,
      viewWorldW * k, viewWorldH * k);
    g.stroke();

    // 主角
    g.fillColor = hexColor(Hex.paper);
    g.circle(s.player.x * k, s.player.y * k, 4.5);
    g.fill();
    g.strokeColor = hexColor(Hex.cinnabar);
    g.lineWidth = 1.5;
    g.circle(s.player.x * k, s.player.y * k, 4.5);
    g.stroke();

    const lit = s.explored.reduce((n, v) => n + (v ? 1 : 0), 0);
    const pct = t.rooms.length ? Math.round(lit / t.rooms.length * 100) : 100;
    this.caption.string = `劫簿 · 已探 ${pct}%`;
  }
}
