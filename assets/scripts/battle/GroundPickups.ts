import { Color, Graphics, Node, UITransform, UIOpacity } from 'cc';
import { text } from '../ui/UIKit';
import { Quality, QualityKey, hexColor } from '../core/ThemeTokens';
import { EquipRoll } from '../core/SkillProgress';

/**
 * 地面拾取物：技能卡 / 装备。
 *
 * 用户要求（2026-11-26）：
 *   · 小怪死亡掉技能卡，玩家走过捡到 → 弹三选一卡牌界面；
 *   · 搜索点按概率掉装备，玩家走过直接装备 → 攻击 / 防御 / 气血即时生效。
 *
 * 两种都是「落在地上、玩家走过自动拾取」的地面实体，和 DropFx 的区别：
 *   DropFx 是纯视觉、落地即淡出、钱币自动飞身；这里是可交互、停留到被拾走为止。
 * 统一挂 World（世界坐标、继承 camZoom），由 BattleScene.update 用游戏 dt 驱动，
 * 时停随主循环早退一起冻结；拾取判定只看「同层 + 水平距离」，与搜索点口径一致。
 */

export type PickupKind = 'card' | 'equip';

export interface PickupHooks {
  /** 取主角当前世界坐标 */
  player: () => { x: number; y: number };
  /** 玩家拾起技能卡：BattleScene 抽 3 张并弹三选一 */
  onCard: () => void;
  /** 玩家拾起装备：BattleScene 调 progress.equip 并刷新 HUD */
  onEquip: (roll: EquipRoll) => void;
  /** 是否已冻结（弹窗 / 暂停）——冻结时不拾取、不浮动 */
  frozen: () => boolean;
}

interface Pickup {
  node: Node;
  op: UIOpacity;
  kind: PickupKind;
  x: number;
  y: number;
  /** 地板基准 y（令牌在此上下浮动） */
  ground: number;
  equip?: EquipRoll;
  /** 存活时长，驱动浮动 / 呼吸；不淡出，一直等到被拾取 */
  t: number;
  phase: number;
}

const PICK_HALF_W = 30;    // 水平拾取半径（世界像素）
const PICK_HALF_H = 48;    // 垂直容差（跨半层不误拾）
const BOB_AMP = 5;         // 上下浮动幅度
const BOB_SPEED = 2.6;
const TOKEN_SIZE = 30;     // 令牌边长（世界像素）
const MAX_PICKUPS = 24;    // 场上上限，防止刷怪过多堆积

const CARD_COLOR = '#7AC4D0';   // 卡牌令牌主色（数量系青色，和技能卡轨道一致）

export class GroundPickups {
  private layer: Node;
  private items: Pickup[] = [];

  constructor(parent: Node, private hooks: PickupHooks) {
    const n = new Node('GroundPickups');
    n.setParent(parent);
    n.addComponent(UITransform).setContentSize(0, 0);
    n.setPosition(0, 0, 0);
    this.layer = n;
  }

  get count(): number { return this.items.length; }

  /** 掉落一张技能卡（小怪死亡调用） */
  spawnCard(x: number, y: number, ground: number): void {
    const node = this.buildCard();
    this.push(node, 'card', x, y, ground);
  }

  /** 掉落一件装备（搜索点结算调用） */
  spawnEquip(roll: EquipRoll, x: number, y: number, ground: number): void {
    const node = this.buildEquip(roll);
    this.push(node, 'equip', x, y, ground, roll);
  }

  private push(
    node: Node, kind: PickupKind, x: number, y: number,
    ground: number, equip?: EquipRoll
  ): void {
    node.setParent(this.layer);
    const groundY = ground + TOKEN_SIZE / 2 + 6;   // 令牌底边略高于地板线
    node.setPosition(x, groundY, 0);
    this.items.push({
      node, op: node.getComponent(UIOpacity)!, kind, x, y: groundY,
      ground: groundY, equip, t: 0, phase: Math.random() * Math.PI * 2
    });
    while (this.items.length > MAX_PICKUPS) {
      const old = this.items.shift();
      if (old && old.node.isValid) old.node.destroy();
    }
  }

  /** 技能卡令牌：青底圆角牌 + 光晕 + 「卡」字 + 上浮的 ? 提示 */
  private buildCard(): Node {
    const n = new Node('PickupCard');
    n.addComponent(UITransform).setContentSize(TOKEN_SIZE, TOKEN_SIZE);
    n.addComponent(UIOpacity);
    const g = n.addComponent(Graphics);
    const c = hexColor(CARD_COLOR);
    // 光晕
    g.circle(0, 0, TOKEN_SIZE * 0.92);
    g.fillColor = new Color(c.r, c.g, c.b, 52);
    g.fill();
    // 牌身
    g.roundRect(-TOKEN_SIZE / 2, -TOKEN_SIZE / 2, TOKEN_SIZE, TOKEN_SIZE, 5);
    g.fillColor = new Color(18, 40, 48, 245);
    g.fill();
    g.lineWidth = 2;
    g.strokeColor = c;
    g.stroke();
    text(n, 'Glyph', '卡', 15, '#EADCB8', 0, 0, TOKEN_SIZE, TOKEN_SIZE);
    text(n, 'Hint', '?', 11, CARD_COLOR, 0, TOKEN_SIZE * 0.78, 20, 16);
    return n;
  }

  /** 装备令牌：品质色圆环 + 属性字 + 品质角标 */
  private buildEquip(roll: EquipRoll): Node {
    const n = new Node('PickupEquip');
    n.addComponent(UITransform).setContentSize(TOKEN_SIZE, TOKEN_SIZE);
    n.addComponent(UIOpacity);
    const g = n.addComponent(Graphics);
    const qc = hexColor(Quality[roll.quality].border);
    // 光晕
    g.circle(0, 0, TOKEN_SIZE * 0.92);
    g.fillColor = new Color(qc.r, qc.g, qc.b, 52);
    g.fill();
    // 装备身（圆形，和卡牌的方牌区分开）
    g.circle(0, 0, TOKEN_SIZE / 2);
    g.fillColor = new Color(22, 30, 34, 245);
    g.fill();
    g.lineWidth = 2;
    g.strokeColor = qc;
    g.stroke();
    text(n, 'Glyph', roll.glyph, 15, '#F6ECD2', 0, 0, TOKEN_SIZE, TOKEN_SIZE);
    text(n, 'Q', Quality[roll.quality].corner, 9, Quality[roll.quality].border,
      TOKEN_SIZE * 0.62, TOKEN_SIZE * 0.62, 16, 14);
    return n;
  }

  /** 由 BattleScene.update 驱动；内部再挡一次时停，避免暂停时仍浮动 / 拾取 */
  tick(dt: number): void {
    if (this.hooks.frozen() || !this.items.length) return;
    const p = this.hooks.player();
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      if (!it.node.isValid) { this.items.splice(i, 1); continue; }
      it.t += dt;
      // 上下浮动 + 呼吸
      it.y = it.ground + Math.sin(it.t * BOB_SPEED + it.phase) * BOB_AMP;
      it.node.setPosition(it.x, it.y, 0);
      it.op.opacity = Math.round(205 + 50 * Math.sin(it.t * BOB_SPEED * 0.7 + it.phase));

      // 拾取判定：同层高度容差内、水平贴近即拾走
      if (Math.abs(p.y - it.ground) <= PICK_HALF_H
          && Math.abs(p.x - it.x) <= PICK_HALF_W) {
        const kind = it.kind;
        const roll = it.equip;
        if (it.node.isValid) it.node.destroy();
        this.items.splice(i, 1);
        if (kind === 'card') {
          // 卡牌会弹三选一并暂停战斗：这一帧不再拾其它物件，避免装备在弹窗背后被偷装
          this.hooks.onCard();
          break;
        } else if (roll) this.hooks.onEquip(roll);
      }
    }
  }

  /** 换关 / 复活 / 结算时清空 */
  clear(): void {
    this.items.forEach(it => { if (it.node.isValid) it.node.destroy(); });
    this.items = [];
  }
}
