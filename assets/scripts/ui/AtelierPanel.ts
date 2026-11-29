import { Node, UITransform } from 'cc';
import { Hex, StyleSet, Type } from '../core/ThemeTokens';
import { box, text, tap, button, makePanel, clearChildren } from './UIKit';
import { LootTableStore } from '../core/LootTable';
import { EventBus } from '../core/EventBus';
import { DropEntry, DropKind, DropKindNames, DropKindHints, SpotRule } from '../core/GameData';

/** 与 BattleConfig.buildBattleTrial() 的 8 个槽位顺序一一对应 */
const SLOT_DESCS: Array<{ id: string; name: string; type: string }> = [
  { id: 'spot-0', name: '信物龛 · 一', type: 'objective' },
  { id: 'spot-1', name: '信物龛 · 二', type: 'objective' },
  { id: 'spot-2', name: '信物龛 · 三', type: 'objective' },
  { id: 'spot-3', name: '剧情动作', type: 'action' },
  { id: 'spot-4', name: '功德龛', type: 'coin' },
  { id: 'spot-5', name: '法器龛', type: 'artifact' },
  { id: 'spot-6', name: '补给龛 · 一', type: 'supply' },
  { id: 'spot-7', name: '补给龛 · 二', type: 'supply' }
];

const KINDS: DropKind[] = ['coin', 'treasure', 'elixir', 'charm', 'rune', 'relic', 'material'];
const PRESET: Record<DropKind, DropEntry> = {
  coin: { kind: 'coin', itemId: '功德钱', amount: 80, weight: 3 },
  treasure: { kind: 'treasure', itemId: '九环锡杖', amount: 12, weight: 3 },
  elixir: { kind: 'elixir', itemId: '金疮丹', amount: 35, weight: 3 },
  charm: { kind: 'charm', itemId: '金刚真言', amount: 6, weight: 3 },
  rune: { kind: 'rune', itemId: '伏魔符', amount: 5, weight: 3 },
  relic: { kind: 'relic', itemId: '随身信物', amount: 1, weight: 3 },
  material: { kind: 'material', itemId: '玉简', amount: 1, weight: 3 }
};
const COOLDOWNS = [0, 0.5, 1, 2, 3];

/**
 * 天工阁 · 造化炉（大厅管理台）。
 * 逐点配置「可解锁次数 / 主掉落种类 / 解锁间隔」，改动即时写入本地存档，
 * 下一局 buildBattleTrial() 就会读到新规则；「复归天条」清空全部覆盖。
 */
export class AtelierPanel {
  private panel: Node;
  private content: Node;

  constructor(private root: Node, private trialId: number) {
    this.panel = makePanel(
      this.root, '天工阁 · 造化炉',
      `第 ${trialId} 难 · 八处机缘的解锁次数与掉落（改动即时存档）`, 620, 840,
      () => EventBus.emit('ui:close')
    );
    this.content = new Node('AtelierContent');
    this.content.setParent(this.panel);
    this.content.addComponent(UITransform).setContentSize(580, 650);
    this.content.setPosition(0, -20, 0);
    this.render();
  }

  get node(): Node { return this.panel; }

  private key(id: string): string { return `${this.trialId}:${id}`; }

  private ruleOf(d: { id: string; type: string }): SpotRule {
    return LootTableStore.ruleFor(this.trialId, d.id, d.type);
  }

  private mainKind(r: SpotRule): DropKind {
    return (r.guaranteed?.[0]?.kind ?? r.drops[0]?.kind ?? 'coin') as DropKind;
  }

  private patch(d: { id: string; type: string }, change: Partial<SpotRule>): void {
    const cur = this.ruleOf(d);
    LootTableStore.patchOverride(this.key(d.id), { ...cur, ...change });
    this.render();
  }

  private render(): void {
    const c = this.content;
    clearChildren(c);
    text(c, 'Head', '机缘　│　解锁次数　│　主掉落　│　间隔',
      12, '#6B5C3E', 0, 302, 560, 24);

    SLOT_DESCS.forEach((d, i) => {
      const r = this.ruleOf(d);
      const kind = this.mainKind(r);
      const y = 250 - i * 68;
      const row = box(c, 'Row' + i, 560, 60, 0, y,
        i % 2 === 0 ? StyleSet.slot : StyleSet.buttonSecondary);
      text(row, 'Name', d.name, 13, Hex.text, -218, 0, 120, 40);

      // 次数 − / 值 / +
      const minus = box(row, 'Minus', 38, 38, -142, 0, StyleSet.buttonGhost);
      text(minus, 'L', '−', 20, Hex.paper, 0, 0, 38, 38);
      tap(minus, () => this.patch(d, {
        unlockCount: Math.max(1, r.unlockCount - 1)
      }));
      text(row, 'Count', `×${r.unlockCount}`, 17, Hex.cinnabarInk, -96, 0, 52, 40);
      const plus = box(row, 'Plus', 38, 38, -50, 0, StyleSet.buttonGhost);
      text(plus, 'L', '+', 20, Hex.paper, 0, 0, 38, 38);
      tap(plus, () => this.patch(d, {
        unlockCount: Math.min(9, r.unlockCount + 1)
      }));

      // 主掉落种类循环
      const kb = box(row, 'Kind', 156, 40, 68, 0, StyleSet.tab);
      text(kb, 'Label', DropKindNames[kind], 13, Hex.gold, 0, 0, 150, 40);
      tap(kb, () => {
        const next = KINDS[(KINDS.indexOf(kind) + 1) % KINDS.length];
        const drops: DropEntry[] = [{ ...PRESET[next] },
          { kind: 'coin', itemId: '功德钱', amount: 40, weight: 1 }];
        this.patch(d, { drops, ...(r.guaranteed ? { guaranteed: r.guaranteed } : {}) });
        EventBus.emit('ui:toast', `${d.name}：主掉落改为「${DropKindNames[next]}」`);
      });

      // 解锁间隔循环
      const cb = box(row, 'Cooldown', 92, 40, 214, 0, StyleSet.tab);
      text(cb, 'Label', `${r.respawnSeconds}s`, 13, Hex.paper2, 0, 0, 88, 40);
      tap(cb, () => {
        const idx = COOLDOWNS.findIndex(v => Math.abs(v - r.respawnSeconds) < 0.01);
        const next = COOLDOWNS[(idx + 1 + COOLDOWNS.length) % COOLDOWNS.length];
        this.patch(d, { respawnSeconds: next });
      });
    });

    text(c, 'Hint',
      '主掉落权重 3，另附 1 份功德钱保底　·　信物龛首次必掉剧情必需物',
      11, '#6B5C3E', 0, -278, 560, 24);
    text(c, 'KindHint',
      `当前主掉落说明：${DropKindHints[this.mainKind(this.ruleOf(SLOT_DESCS[4]))]}`,
      11, '#6B5C3E', 0, -302, 560, 24);

    button(c, 'Reset', '复归天条', -150, -340, 220, 54,
      StyleSet.buttonGhost, Hex.paper, () => {
        LootTableStore.clearOverrides();
        EventBus.emit('ui:toast', '已清空所有覆盖，掉落回归配置默认');
        this.render();
      });
    button(c, 'Save', '存 档', 150, -340, 220, 54,
      StyleSet.buttonPrimary, Hex.light, () => {
        EventBus.emit('ui:toast', `第 ${this.trialId} 难掉落表已存档，下一局生效`);
        EventBus.emit('ui:close');
      });
  }
}
