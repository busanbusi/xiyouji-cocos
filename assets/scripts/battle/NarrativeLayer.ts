import { Color, Graphics, JsonAsset, Label, Node, UITransform, resources } from 'cc';
import { TerrainDef, clampWalkX } from '../core/Terrain';
import { BattleState } from '../core/BattleTypes';
import type { LevelEntity } from '../level/LevelTypes';
import { STAND_Z } from '../level/LevelBoxLayout';
import { planNpcPlacements } from './NpcPlacement';
import type { NpcSlotRow } from './NpcPlacement';
import { Hex, hexColor } from '../core/ThemeTokens';
import { text } from '../ui/UIKit';

/**
 * 叙事层（v55）—— **只讲故事，不碰玩法**。
 *
 * 数据来自 resources/config/storyNarrative.json（81 关的情节主线 / NPC 台词 / 结语），
 * **站位**则优先取 resources/config/npcSlots.json —— 后者是「游戏配置管理平台」
 * 里那张「NPC 站位」表，策划改完即时生效，不用动叙事文本。
 *
 * 每层楼放几个「有身份的人」：求助者、知情人、目标者、旁观者。
 * 玩家走近 90px 才显示头顶气泡，走开就收起；他们不参战、不挡路、不可攻击、
 * 不进入任何判定数组（state.enemies / spots / doors 一律不碰）。
 *
 * 另外两件事：
 *   · 进关横幅显示本关「情节主线」（一句话说清这关在演什么）；
 *   · 撤离成功时显示结语 + 通关文牒盖印（纯 UI）。
 *
 * v62.2：整层容器插到主角节点**之前** —— 以前是建完主角才建这一层，
 * 结果 NPC 画在主角上面，用户反馈「人和 NPC 重叠时人被挡住」。现在主角永远压着 NPC。
 */

const NARRATIVE_PATH = 'config/storyNarrative';
const NPC_SLOTS_PATH = 'config/npcSlots';

interface NarrativeNpcDef {
  layer: number;      // 搭建平台行号（0=底层 … 2=顶层）
  u: number;          // 房间内横向比例
  /** 房间内纵深比例（0=贴后墙，1=最前沿）；缺省 = 站立线 STAND_Z */
  v?: number;
  role: string;
  name: string;
  line: string;
}

/** 管理台「NPC 站位」表的一行 */
interface NpcSlotDef {
  trial: number;
  role: string;
  name?: string;
  line?: string;
  layer: number;
  /** 该层第几间房（从 0 数）；留空 / null = 不指定房间，按 u 在整层里落 */
  room?: number | string | null;
  u: number;
}

interface NpcSlotDoc { version: number; slots: NpcSlotDef[] }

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
  /** 头顶常驻名字（气泡一出来就让位，避免两个字叠在一起糊成一片） */
  nameNode: Node | null;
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

/**
 * 估算一行文字宽度（Label 还没排版时的兜底）：中文 / 全角按 1em，西文按 0.56em。
 * 只在 `updateRenderData` 没算出尺寸（节点刚建、还没进渲染批次）时用到。
 */
function estimateTextWidth(s: string, fontSize: number): number {
  let w = 0;
  for (const ch of s) w += /[\u2E80-\uFFEF]/.test(ch) ? fontSize : fontSize * 0.56;
  return w;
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
  /** 关卡搭建平台里摆的 npc 事件（真源）；没有就退回配置台 npcSlots.json */
  private readonly npcEnts: LevelEntity[];

  constructor(world: Node, viewport: Node, terrain: TerrainDef, trialId: number, viewH: number,
              npcEnts: LevelEntity[] = []) {
    this.trialId = trialId;
    this.npcEnts = npcEnts;

    // 世界层容器：必须排在主角**之前**，否则 NPC 会盖住主角
    this.root = new Node('NarrativeLayer');
    this.root.setParent(world);
    this.root.addComponent(UITransform).setContentSize(terrain.worldW, terrain.worldH);
    const hero = world.children.find(c => c.name === 'Player');
    if (hero) {
      // 容器是后建的，默认排最后；把它挪到主角那一位，主角及其后的层自然顺延到它上面
      this.root.setSiblingIndex(hero.getSiblingIndex());
    }

    // 顶部横幅（视口固定，叠在 World 之上、HUD 之下）
    this.banner = new Node('StoryBanner');
    this.banner.setParent(viewport);
    this.banner.addComponent(UITransform).setContentSize(700, 54);
    this.banner.setPosition(0, viewH / 2 - 168, 0);
    this.bannerLabel = text(this.banner, 'L', '', 15, Hex.paper2, 0, 0, 700, 54);
    this.banner.active = false;

    // 数据异步加载：到了再布置 NPC，没到就只缺叙事，不影响战斗
    resources.load(NPC_SLOTS_PATH, JsonAsset, (err, slotAsset) => {
      const slots = err || !slotAsset ? null : (slotAsset.json as NpcSlotDoc);
      if (!slots) {
        console.warn('[Narrative] npcSlots.json 未载入，NPC 站位退回 storyNarrative 的默认值');
      }
      resources.load(NARRATIVE_PATH, JsonAsset, (err2, asset) => {
        if (err2 || !asset) {
          console.warn('[Narrative] 叙事配置未载入，本关只跑玩法：', err2 && (err2 as Error).message);
          return;
        }
        this.doc = asset.json as NarrativeDoc;
        this.rule = this.doc.rules[String(trialId)] || null;
        if (!this.rule || !this.root || !this.root.isValid) return;
        this.buildNpcs(terrain, slots);
        this.showBanner(this.rule.plot, 6);
        console.log(`[Narrative] 第 ${trialId} 难 · ${this.rule.archetypeName} · NPC ${this.npcs.length} 位 · ${this.rule.title}`);
      });
    });
  }

  /**
   * 布置一位 NPC：管理台行号 → 地形层，再算出世界 x。
   *
   * 两种落法：
   *   · 站位表里填了 room → 就在那一间房里按 u 定位（最直观，策划要的就是这个）；
   *   · 没填 room → 先按 u 在整层总宽上找到落在哪间房，再在房内按比例定位。
   *     旧版直接用 `lo + (hi−lo)·u`，整层两端是房间**中心**外扩半个房宽，
   *     u 偏大偏小就会站到墙柱上、或者半个身子在楼外 —— 用户截图里「守物人」
   *     挂在右上角墙外、「失物人」压在左柱子上，就是这么来的。
   * 两种落法最后都按本层可走区间夹一次，保证不会站到墙里。
   */
  private placeNpc(def: NarrativeNpcDef, room: number | null, t: TerrainDef): { x: number; y: number; layer: number } {
    // 运行时地形层 = 行数 - 用户行号（见 LevelTerrain 的 layerToTerrain）
    const maxLayer = Math.max(...t.floorLines.map((_, i) => i));
    const layer = Math.max(0, Math.min(maxLayer, maxLayer - def.layer));
    const rooms = t.rooms.filter(r => r.layer === layer).sort((a, b) => a.x - b.x);
    if (!rooms.length) return { x: 0, y: t.floorLines[layer], layer };

    let target: { r: typeof rooms[number]; local: number };
    if (room !== null && room >= 0 && room < rooms.length) {
      target = { r: rooms[room], local: def.u };
    } else {
      const total = rooms.reduce((a, r) => a + r.w, 0);
      let acc = 0;
      const want = def.u * total;
      let hit = rooms[rooms.length - 1];
      let local = 1;
      for (const r of rooms) {
        if (want <= acc + r.w) { hit = r; local = (want - acc) / r.w; break; }
        acc += r.w;
      }
      target = { r: hit, local };
    }
    // 房间中心已是「站立线」口径（LevelTerrain 里减过 STAND_Z·d），这里不要再减
    const x = target.r.x + (Math.max(0, Math.min(1, target.local)) - 0.5) * target.r.w;
    /**
     * 纵深：搭建平台里 v 就是投影 z（0=贴后墙，1=最前沿），0.5 = 人物站立线。
     *
     * 以前这里把 v 直接丢了 —— 台面上把 NPC 拖进房间深处，游戏里还是死死站在
     * 房间前缘，看着就是「放到房间里了，游戏里还在房间外」。投影里 z 差多少，
     * x、y 就各挪 (STAND_Z − z)·d（和搭建平台 pj() 完全同一个口径）。
     */
    const z = Math.max(0, Math.min(1, def.v == null ? STAND_Z : def.v));
    const dz = (STAND_Z - z) * (t.depth ?? 44);
    // 脚底线口径：floorLines 就是「角色脚底 y」，人形图也按脚底画（见 buildNpcs），
    // 所以节点 y 直接落在地板线上，别再叠加 playerRadius（那是主角碰撞中心的口径）。
    const y = t.floorLines[layer] + dz;
    return { x: clampWalkX(t, layer, x) + dz, y, layer };
  }

  private buildNpcs(t: TerrainDef, slotDoc: NpcSlotDoc | null): void {
    if (!this.rule || !this.root) return;
    /** 本关在旧站位表里的行（只剩兜底作用） */
    const rows: NpcSlotRow[] = [];
    for (const s of slotDoc?.slots || []) {
      if (Number(s.trial) === this.trialId) rows.push(s);
    }
    /**
     * 谁出场、站在哪：全交给 planNpcPlacements（纯函数，可离线验证）。
     * 关卡搭建平台里摆的 npc 事件是真源（同一关可以摆多个、同角色也可以多个）；
     * 叙事文本只提供名字 / 台词 / 兜底位置，旧站位表排最后。
     */
    if (this.npcEnts.length) {
      console.log(`[Narrative] 第 ${this.trialId} 难 · 用关卡里的 ${this.npcEnts.length} 个 NPC 事件摆位`);
    }
    const defs = planNpcPlacements(
      this.rule.npcs.map(n => ({ ...n })),
      rows,
      this.npcEnts
    );

    for (const { def, room } of defs) {
      const p = this.placeNpc(def, room, t);
      const c = colorOf(ROLE_COLOR[def.role] || ROLE_COLOR.bystander);

      const n = new Node('Npc_' + def.role);
      n.setParent(this.root);
      n.addComponent(UITransform).setContentSize(26, 62);
      n.setPosition(p.x, p.y, 0);

      // 程序化人形：头 + 身 + 底座，不用贴图也能看出「这里站了个人」。
      // **脚底必须落在节点 y 上**（= 地板线）：人形图以前整块往下压了 26px，
      // 身子底边在 −26、影子在 −30 —— 站着就像陷进地板里 / 站到房间前缘外面。
      // 现在 0 = 脚底，身 0…32，头心 41（顶 50），和 groundYOf 的脚底口径一致。
      const g = n.addComponent(Graphics);
      g.fillColor = new Color(12, 22, 26, 130);
      g.ellipse(0, -3, 15, 4); g.fill();                     // 脚下影
      g.fillColor = c;
      g.circle(0, 41, 9); g.fill();                          // 头
      g.fillColor = new Color(c.r, c.g, c.b, 210);
      g.rect(-9, 0, 18, 32); g.fill();                       // 身
      g.fillColor = new Color(24, 34, 36, 230);
      g.rect(-9, 0, 18, 6); g.fill();                        // 衣摆

      // 头顶名字（常驻，小字）
      text(n, 'Name', def.name, 10, ROLE_COLOR[def.role] || '#9CA69F', 0, 62, 84, 16);
      const nameNode = n.getChildByName('Name');

      /**
       * 对话气泡：默认隐藏，走近才显示。
       *
       * **宽度跟着文字走、贴着人物头顶**（以前写死 360×44、挂在头顶上方 58px，
       * 五个字也拉出半个房间的横条，把整间房挡掉了）。
       * 量宽用 Label 自己的 auto-size：先临时显示、强制排一次版拿到文字尺寸，
       * 再按尺寸画圆角底、最后收起来；拿不到（未排版）就按字数估一个。
       */
      const bubble = new Node('Bubble');
      bubble.setParent(n);
      const bubUi = bubble.addComponent(UITransform);
      bubble.active = true;                       // 量尺寸时得是激活的，否则不排版
      const label = text(bubble, 'Line', def.line, 12, Hex.paper2, 0, 0, 0, 0);
      label.overflow = Label.Overflow.NONE;       // 单行、节点跟着文字长
      label.lineHeight = 16;
      label.updateRenderData(true);
      const txt = label.node.getComponent(UITransform)!;
      let tw = txt.width;
      let th = txt.height;
      if (!(tw > 1) || !(th > 1)) {               // 兜底：按字数估（中文 1em，西文 0.56em）
        tw = estimateTextWidth(def.line, 12);
        th = 16;
      }
      // 太长就折行，别横向铺开
      const MAX_TEXT_W = 150;
      if (tw > MAX_TEXT_W) {
        label.overflow = Label.Overflow.RESIZE_HEIGHT;
        txt.width = MAX_TEXT_W;
        label.updateRenderData(true);
        tw = MAX_TEXT_W;
        th = Math.max(th, txt.height);
      }
      const bw = Math.max(56, tw) + 18;
      const bh = Math.max(22, th) + 8;
      bubUi.setContentSize(bw, bh);
      txt.setContentSize(tw, th);
      // 气泡就在头顶：人形 0…50（见上面的画法），留 6px 再往上
      bubble.setPosition(0, 50 + 6 + bh / 2, 0);

      const bg = bubble.addComponent(Graphics);
      bg.fillColor = new Color(16, 28, 32, 232);
      bg.roundRect(-bw / 2, -bh / 2, bw, bh, 6); bg.fill();
      bg.lineWidth = 1.2;
      bg.strokeColor = c;
      bg.roundRect(-bw / 2, -bh / 2, bw, bh, 6); bg.stroke();
      bubble.active = false;

      this.npcs.push({ def, node: n, nameNode, bubble, label, x: p.x, y: p.y, layer: p.layer, shown: false });
    }
  }

  /** 开场 / 撤离横幅（纯展示，6 秒自动收起；v63.1 起 NPC 落点吃 v 纵深） */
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
      // 气泡贴着脑袋（底部只离头顶 6px），名字正好占着那块地方 —— 说话时先让名字收起来
      if (v.nameNode && v.nameNode.isValid) v.nameNode.active = !near;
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
