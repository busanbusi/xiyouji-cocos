import { Node } from 'cc';
import { box, text, tap, button } from './UIKit';
import { renderGrid } from './InventoryGrid';
import { Hex, StyleSet, Type, PanelStyle, slotStyle, QualityKey } from '../core/ThemeTokens';
import { BattleResult, LootItem } from '../core/BattleTypes';
import { SkillCardDef } from '../core/SkillProgress';

export interface ArtifactOption {
  glyph: string;
  name: string;
  desc: string;
  quality: QualityKey;
  damageBonus: number;
}

interface PopButton {
  label: string;
  style: PanelStyle;
  color: string;
  onClick: () => void;
}

/**
 * 战斗内弹窗（法器二选一 / 行囊 / 重振旗鼓 / 结算）。
 * 复用大厅同一套 StyleSet / Quality / 格子网格，只把挂载点换到战斗根节点。
 */
export class BattlePopup {
  private mask: Node;
  private overlay: Node | null = null;

  constructor(private root: Node, private setPaused: (v: boolean) => void) {
    this.mask = box(root, 'BattleMask', 750, 1334, 0, 0, StyleSet.modalMask);
    this.mask.active = false;
  }

  get isOpen(): boolean { return this.overlay !== null; }

  private panel(title: string, sub: string, w: number, h: number): Node {
    const p = box(this.root, 'BattlePopup', w, h, 0, 0, StyleSet.panel);
    const top = h / 2;
    text(p, 'Title', title, Type.title + 6, Hex.text, 0, top - 60, w - 60, 46);
    text(p, 'Sub', sub, Type.caption, '#756649', 0, top - 100, w - 60, 30);
    box(p, 'Rule', w - 100, 2, 0, top - 124, StyleSet.slot);
    return p;
  }

  private open(build: (p: Node) => void, buttons: PopButton[], panelNode: Node): void {
    this.mask.active = true;
    this.mask.setSiblingIndex(900);
    panelNode.setSiblingIndex(901);
    this.overlay = panelNode;
    this.setPaused(true);
    build(panelNode);
    const count = buttons.length;
    const bw = count > 1 ? 250 : 280;
    buttons.forEach((b, i) => {
      const x = (i - (count - 1) / 2) * (bw + 24);
      button(panelNode, 'PopBtn' + i, b.label, x, -330, bw, 76, b.style, b.color, () => {
        this.close();
        b.onClick();
      });
    });
  }

  close(): void {
    if (this.overlay && this.overlay.isValid) this.overlay.destroy();
    this.overlay = null;
    this.mask.active = false;
    this.setPaused(false);
  }

  showArtifactChoice(opts: ArtifactOption[], onPick: (o: ArtifactOption) => void): void {
    const p = this.panel('法器选择', '搜得法器，择其一（仅本局生效）', 620, 760);
    this.open(node => {
      const cw = Math.floor((560 - (opts.length - 1) * 20) / opts.length);
      const ch = 340;
      opts.forEach((o, i) => {
        const x = (i - (opts.length - 1) / 2) * (cw + 20);
        const card = box(node, 'Card' + i, cw, ch, x, 40, slotStyle(o.quality));
        text(card, 'Glyph', o.glyph, 64, Hex.ink2, 0, 78, cw, 100);
        text(card, 'Name', o.name, 20, Hex.text, 0, -6, cw - 12, 40);
        text(card, 'Desc', o.desc, 14, '#6B5C3E', 0, -80, cw - 12, 110);
        tap(card, () => {
          this.close();
          onPick(o);
        });
      });
    }, [], p);
  }

  /**
   * 技能卡三选一：走过地面卡牌触发，暂停战斗，选一张把升级记进 SkillProgress。
   * 卡片用轨道色作底框，卡面写「技能·轨道」「档位」与效果描述，点击即选。
   */
  showSkillCardChoice(cards: SkillCardDef[], onPick: (c: SkillCardDef) => void): void {
    const p = this.panel('技能卡 · 三选一', '拾得秘卷，择其一强化本局远程技能', 660, 800);
    this.open(node => {
      if (!cards.length) {
        text(node, 'Empty', '手气不佳，此处无卡可择', 16, Hex.text, 0, 40, 560, 60);
        return;
      }
      const cw = Math.min(196, Math.floor((600 - (cards.length - 1) * 16) / cards.length));
      const ch = 380;
      const tierName = ['', '初阶', '中阶', '高阶'];
      cards.forEach((card, i) => {
        const x = (i - (cards.length - 1) / 2) * (cw + 16);
        const style = {
          fill: '#F3E8CB', border: card.color, lineWidth: 3, radius: 6
        };
        const c = box(node, 'Card' + i, cw, ch, x, 30, style);
        // 轨道色大徽记
        text(c, 'Glyph', card.glyph, 60, card.color, 0, 108, cw, 100);
        // 档位角标（右上）
        text(c, 'Tier', tierName[card.tier] ?? `${card.tier}阶`, 12, '#8A6A2E',
          cw / 2 - 46, ch / 2 - 22, 84, 22);
        // 技能名 + 轨道
        text(c, 'Title', card.title, 17, Hex.text, 0, 6, cw - 12, 40);
        // 稀有度星标
        text(c, 'Stars', '★'.repeat(card.tier), 13, card.color, 0, -30, cw - 12, 26);
        // 效果描述（中文按字数手动折行）
        const desc = card.desc.length > 10
          ? card.desc.slice(0, 10) + '\n' + card.desc.slice(10)
          : card.desc;
        text(c, 'Desc', desc, 14, '#6B5C3E', 0, -90, cw - 16, 120);
        text(c, 'Pick', '点击选取', 12, '#8A6A2E', 0, -ch / 2 + 26, cw - 12, 24);
        tap(c, () => {
          this.close();
          onPick(card);
        });
      });
    }, [], p);
  }

  showBag(items: LootItem[]): void {
    const p = this.panel('行囊', '基础 15 格 · 带出物撤离后结算', 620, 760);
    this.open(node => {
      renderGrid(node, items, 5, 96, 0, 130, 15);
      text(node, 'Hint', '一龛可反复解锁 ×N　·　必需物占格不可丢弃，法宝 / 符箓撤离后入藏经阁',
        13, '#756649', 0, -210, 560, 30);
    }, [{ label: '合上行囊', style: StyleSet.buttonSecondary, color: Hex.text, onClick: () => { /* 仅关闭 */ } }], p);
  }

  showFail(items: LootItem[], onGiveUp: () => void, onRevive: () => void): void {
    const p = this.panel('重振旗鼓', '未撤离则本局收获清零，局外养成保留', 620, 760);
    this.open(node => {
      renderGrid(node, items, 5, 96, 0, 160, 10);
      text(node, 'Hint', '复活保留 3 件带出物，清空当前怪潮', 13, '#756649', 0, -200, 560, 30);
    }, [
      { label: '放弃', style: StyleSet.buttonGhost, color: Hex.paper, onClick: onGiveUp },
      { label: '▶ 复活', style: StyleSet.buttonPrimary, color: Hex.light, onClick: onRevive }
    ], p);
  }

  /**
   * 紧急撤出确认。**不走结算**：确认后直接回大厅，本局功德 / 行囊 / 信物一律不带走。
   *
   * 为什么要有这个弹窗：撤出是「弃局」，误触代价是整局白打；
   * 而 `onEarlyExtract`（紧急撤离）是「拿着功德走、只是不盖文牒」，两条路必须让玩家分清。
   * 所以正文里直接把两者摆在一起说，别指望玩家自己猜。
   */
  showExitConfirm(summary: string, onConfirm: () => void): void {
    const p = this.panel('紧急撤出', '弃局回大厅 · 本局所得一律不带走', 620, 760);
    this.open(node => {
      text(node, 'Summary', summary, 15, '#3A2610', 0, 96, 560, 190);
      box(node, 'Rule2', 520, 1, 0, -52, StyleSet.slot);
      text(node, 'Hint',
        '只想「拿着功德走」的话，用场内的「紧急撤离」——\n'
        + '那条路会结算功德、只是不盖文牒；撤出什么都不留。',
        13, '#756649', 0, -150, 560, 70);
    }, [
      // 左「暗」右「亮」与 showFail 同一套：危险动作放左边压低存在感，安全动作在右边吸引手指
      { label: '确认撤出', style: StyleSet.buttonGhost, color: Hex.paper, onClick: onConfirm },
      { label: '继续战斗', style: StyleSet.buttonPrimary, color: Hex.light, onClick: () => { /* 仅关闭 */ } }
    ], p);
  }

  showSettle(result: BattleResult, onBack: () => void): void {
    const title = result.ok ? '通关 · 文牒盖印' : '半途折返 · 未盖印';
    const sub = result.ok
      ? `第 ${result.id} 难完成，解锁下一难`
      : '未满足三层通关条件，功德可带走但不盖文牒';
    const p = this.panel(title, sub, 620, 760);
    this.open(node => {
      renderGrid(node, result.items, 5, 96, 0, 160, 10);
      const summary =
        `带走功德 ${Math.floor(result.coin)}　·　信物 ${result.objectives.length}/${result.required.length}` +
        `　·　剧情动作 ${result.actionDone ? '✓' : '○'}　·　波次 ${result.wave}\n` +
        `地形 ${result.terrain}　·　已探 ${result.explored}/${result.roomCount} 房\n` +
        `解锁 ${result.gains?.length ?? 0} 次　·　带出物已入乾坤袋 / 披挂 / 符箓`;
      text(node, 'Summary', summary, 14, '#6B5C3E', 0, -200, 570, 70);
    }, [{ label: '返回劫簿大厅', style: StyleSet.buttonSecondary, color: Hex.text, onClick: onBack }], p);
  }
}
