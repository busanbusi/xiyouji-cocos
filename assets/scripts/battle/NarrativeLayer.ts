import { Color, Graphics, JsonAsset, Label, Node, UITransform, resources } from 'cc';
import { TerrainDef } from '../core/Terrain';
import { BattleState } from '../core/BattleTypes';
import { Hex, hexColor } from '../core/ThemeTokens';
import { text } from '../ui/UIKit';

/**
 * 叙事层（v55）—— **只讲故事，不碰玩法**。
 *
 * 数据来自 resources/config/storyNarrative.json（81 关的情节主线 / NPC 台词 / 结语）。
 * 每层楼放几个「有身份的人」：求助者、知情人、目标者、旁观者。
 * 玩家走近 90px 才显示头顶气泡，走开就收起；他们不参战、不挡路、不可攻击、
 * 不进入任何判定数组（state.enemies / spots / doors 一律不碰）。
 *
 * 另外两件事：
 *   · 进关横幅显示本关「情节主线」（一句话说清这关在演什么）；
 *   · 撤离成功时显示结语 + 通关文牒盖印（纯 UI）。
 *
 * 所有节点挂在 World 下、主角之前创建，因此人物不会被 NPC 盖住。
 */

const NARRATIVE_PATH = 'config/storyNarrative';

interface NarrativeNpcDef {
  layer: number;      // 搭建平台行号（0=底层 … 2=顶层）
  u: number;          // 房间内横向比例
  role: string;
  name: string;
  line: string;
}

interface NarrativeRule {
  id: number;
  title: string;
  scene: string;
  quote: string;
  chapter: number;
  archetype: string;
  archetypeName: string;
  opening: string;
  plot: string;
  npcs: NarrativeNpcDef[];
  relics: string[];
  outro: string;
  seal: string;
}

interface NarrativeDoc { version: number; rules: Record<string, NarrativeRule>; }

interface NpcView {
  def: NarrativeNpcDef;
  node: Node;
  bubble: Node;
  label: Label;
  x: number;
  y: number;
  /** 运行时地形层（已在 placeNpc 里换算过），与 s.layer 直接比较 */
  layer: number;
  shown: boolean;
}

/** 不同身份用不同颜色，一眼能分「求助 / 知情 / 目标 / 旁观」 */
const ROLE_COLOR: Record<string, string> = {
  seeker: '#E8C96A',     // 金 —— 求助者
  witness: '#7AC4D0',    // 青 —— 知情人
  target: '#C9A227',     // 深金 —— 目标者
  bystander: '#9CA69F'   // 灰 —— 旁观者
};

function colorOf(hex: string): Color {
  const h = hex.replace('#', '');
  return new Color(
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16)
  );
}

export class NarrativeLayer {
  private root: Node | null = null;
  private banner: Node | null = null;
  private bannerLabel: Label | null = null;
  private bannerT = 0;
  private npcs: NpcView[] = [];
  private rule: NarrativeRule | null = null;
  private doc: NarrativeDoc | null = null;
  private readonly trialId: number;

  constructor(world: Node, viewport: Node, terrain: TerrainDef, trialId: number, viewH: number) {
    this.trialId = trialId;

    // 数据异步加载：到了再布置 NPC，没到就只缺叙事，不影响战斗
    resources.load(NARRATIVE_PATH, JsonAsset, (err, asset) => {
      if (err || !asset) {
        console.warn('[Narrative] 叙事配置未载入，本关只跑玩法：', err && (err as Error).message);
        return;
      }
      this.doc = asset.json as NarrativeDoc;
      this.rule = this.doc.rules[String(trialId)] || null;
      if (!this.rule || !this.root || !this.root.isValid) return;
      this.buildNpcs(terrain);
      this.showBanner(this.rule.plot, 6);
      console.log(`[Narrative] 第 ${trialId} 难 · ${this.rule.archetypeName} · NPC ${this.rule.npcs.length} 位 · ${this.rule.title}`);
    });

    // 世界层容器（主角之前 → 人物不会盖住主角）
    this.root = new Node('NarrativeLayer');
    this.root.setParent(world);
    this.root.addComponent(UITransform).setContentSize(terrain.worldW, terrain.worldH);

    // 顶部横幅（视口固定，叠在 World 之上、HUD 之下）
    this.banner = new Node('StoryBanner');
    this.banner.setParent(viewport);
    this.banner.addComponent(UITransform).setContentSize(700, 54);
    this.banner.setPosition(0, viewH / 2 - 168, 0);
    this.bannerLabel = text(this.banner, 'L', '', 15, Hex.paper2, 0, 0, 700, 54);
    this.banner.active = false;
  }

  /** 把搭建平台行号 → 地形层，再用该层某个房间的 u 比例算出世界 x */
  private placeNpc(def: NarrativeNpcDef, t: TerrainDef): { x: number; y: number } {
    // 运行时地形层 = 行数 - 用户行号（见 LevelTerrain 的 layerToTerrain）
    const maxLayer = Math.max(...t.floorLines.map((_, i) => i));
    const layer = Math.max(0, Math.min(maxLayer, maxLayer - def.layer));
    const rooms = t.rooms.filter(r => r.layer === layer);
    // 同一行号可能有多个房间：按 u 在整层总宽度上取一个位置，天然分散
    if (!rooms.length) return { x: 0, y: t.floorLines[layer] };
    const sorted = rooms.slice().sort((a, b) => a.x - b.x);
    const lo = sorted[0].x - sorted[0].w / 2;
    const hi = sorted[sorted.length - 1].x + sorted[sorted.length - 1].w / 2;
    return { x: lo + (hi - lo) * def.u, y: t.floorLines[layer] };
  }

  private buildNpcs(t: TerrainDef): void {
    if (!this.rule || !this.root) return;
    for (const def of this.rule.npcs) {
      const p = this.placeNpc(def, t);
      const maxLayer = Math.max(...t.floorLines.map((_, i) => i));
      const npcLayer = Math.max(0, Math.min(maxLayer, maxLayer - def.layer));
      const c = colorOf(ROLE_COLOR[def.role] || ROLE_COLOR.bystander);

      const n = new Node('Npc_' + def.role);
      n.setParent(this.root);
      n.addComponent(UITransform).setContentSize(26, 62);
      n.setPosition(p.x, p.y, 0);

      // 程序化人形：头 + 身 + 底座，不用贴图也能看出「这里站了个人」
      const g = n.addComponent(Graphics);
      g.fillColor = new Color(12, 22, 26, 130);
      g.ellipse(0, -30, 15, 4); g.fill();                    // 脚下影
      g.fillColor = c;
      g.circle(0, 14, 9); g.fill();                          // 头
      g.fillColor = new Color(c.r, c.g, c.b, 210);
      g.rect(-9, -26, 18, 32); g.fill();                     // 身
      g.fillColor = new Color(24, 34, 36, 230);
      g.rect(-9, -26, 18, 6); g.fill();                      // 衣摆

      // 头顶名字（常驻，小字）
      text(n, 'Name', def.name, 10, ROLE_COLOR[def.role] || '#9CA69F', 0, 36, 84, 16);

      // 对话气泡：默认隐藏，走近才显示
      const bubble = new Node('Bubble');
      bubble.setParent(n);
      bubble.addComponent(UITransform).setContentSize(360, 44);
      bubble.setPosition(0, 82, 0);
      const bg = bubble.addComponent(Graphics);
      bg.fillColor = new Color(16, 28, 32, 232);
      bg.rect(-180, -21, 360, 42); bg.fill();
      bg.lineWidth = 1.2;
      bg.strokeColor = c;
      bg.rect(-180, -21, 360, 42); bg.stroke();
      const label = text(bubble, 'Line', def.line, 12, Hex.paper2, 0, 0, 344, 38);
      bubble.active = false;

      this.npcs.push({ def, node: n, bubble, label, x: p.x, y: p.y, layer: npcLayer, shown: false });
    }
  }

  /** 开场 / 撤离横幅（纯展示，6 秒自动收起） */
  showBanner(msg: string, seconds = 4): void {
    if (!this.banner || !this.bannerLabel) return;
    this.bannerLabel.string = msg;
    this.banner.active = true;
    this.bannerT = seconds;
  }

  /** 撤离结语 + 文牒印章 */
  showOutro(): void {
    if (!this.rule) return;
    this.showBanner(`${this.rule.outro}　【通关文牒 · ${this.rule.seal}】`, 8);
  }

  tick(dt: number, s: BattleState): void {
    // 横幅
    if (this.banner && this.banner.active) {
      this.bannerT -= dt;
      if (this.bannerT <= 0) this.banner.active = false;
    }
    // NPC 靠近显示：只看同层 + 水平距离，90px 内出气泡
    for (const v of this.npcs) {
      const near = s.layer === v.layer && Math.abs(s.player.x - v.x) <= 90;
      if (near === v.shown) continue;
      v.shown = near;
      v.bubble.active = near;
    }
  }

  destroy(): void {
    if (this.root && this.root.isValid) this.root.destroy();
    if (this.banner && this.banner.isValid) this.banner.destroy();
    this.npcs.length = 0;
    this.root = null;
    this.banner = null;
  }
}
