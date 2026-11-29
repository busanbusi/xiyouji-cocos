import { Node, UITransform } from 'cc';
import { Hex, StyleSet } from '../core/ThemeTokens';
import { box, text, tap, button, makePanel, wrapCn, clearChildren } from './UIKit';
import { StoryStore } from '../core/Story';
import { Progression } from '../core/Progression';
import { EventBus } from '../core/EventBus';
import { StoryTrial } from '../core/GameData';
import { chapterOf } from '../core/TrialConfig';

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];

/**
 * 章回故事（大厅右下角「章回」书本）。
 * 9 章 × 9 难逐关可看：回目 / 劫主 / 正文 / 信物 / 过关提示。
 * 未盖印上一难的回目只显示引子，避免剧透；已读回目写进局外档案。
 */
export class StoryPanel {
  private panel: Node;
  private content: Node;
  private chapter = 1;
  private selected = 1;

  constructor(private root: Node, trialId: number) {
    this.chapter = chapterOf(trialId);
    this.selected = trialId;
    this.panel = makePanel(
      this.root, '西游释厄传 · 章回',
      '九九八十一难 · 一难一回 · 盖印后解锁下一回', 620, 840,
      () => EventBus.emit('ui:close')
    );
    this.content = new Node('StoryContent');
    this.content.setParent(this.panel);
    this.content.addComponent(UITransform).setContentSize(580, 650);
    this.content.setPosition(0, -20, 0);
    this.render();
  }

  get node(): Node { return this.panel; }

  private render(): void {
    const c = this.content;
    clearChildren(c);
    const ch = StoryStore.chapter(this.chapter);
    if (!ch) {
      text(c, 'Empty', '章回故事尚未载入', 18, '#6B5C3E', 0, 0, 520, 60);
      return;
    }

    // 1 九章切换
    CN_NUM.forEach((n, i) => {
      const on = i + 1 === this.chapter;
      const b = box(c, 'Chapter' + (i + 1), 56, 44, -252 + i * 63, 292,
        on ? StyleSet.buttonPrimary : StyleSet.buttonGhost);
      text(b, 'Label', n, 18, on ? Hex.light : Hex.paper2, 0, 0, 56, 44);
      tap(b, () => {
        this.chapter = i + 1;
        const first = StoryStore.chapter(this.chapter)?.trials[0];
        this.selected = first ? first.id : (this.chapter - 1) * 9 + 1;
        this.render();
      });
    });

    // 2 章引
    text(c, 'ChapterTitle', `第 ${CN_NUM[this.chapter - 1]} 章 · ${ch.title}`,
      18, Hex.text, 0, 240, 560, 34);
    text(c, 'ChapterIntro', wrapCn(ch.intro, 30), 13, '#6B5C3E', 0, 196, 560, 64);

    // 3 本章九难
    ch.trials.forEach((t, i) => {
      const on = t.id === this.selected;
      const x = -220 + (i % 5) * 110;
      const y = 118 - Math.floor(i / 5) * 62;
      const b = box(c, 'Trial' + t.id, 102, 52, x, y,
        on ? StyleSet.buttonPrimary : StyleSet.tab);
      const unlocked = StoryStore.isUnlocked(t.id);
      text(b, 'No', String(t.id), 11, on ? Hex.gold : Hex.paper3, 0, 14, 100, 20);
      text(b, 'Name', unlocked ? t.title.slice(0, 4) : '未 解', 12,
        on ? Hex.light : (unlocked ? Hex.paper2 : Hex.muted), 0, -10, 100, 24);
      tap(b, () => {
        this.selected = t.id;
        if (StoryStore.isUnlocked(t.id)) StoryStore.open(t.id);
        this.render();
      });
    });

    // 4 回目正文
    const t: StoryTrial | undefined = StoryStore.trial(this.selected);
    if (!t) return;
    const unlocked = StoryStore.isUnlocked(this.selected);
    if (unlocked) StoryStore.open(this.selected);
    box(c, 'BodyPlate', 560, 290, 0, -92, StyleSet.storyPlate);
    text(c, 'Quote', `「${t.quote}」`, 17, Hex.cinnabarInk, 0, 8, 540, 32);
    text(c, 'Meta', `第 ${t.id} 回 · ${t.title}　｜　${t.scene}`, 13, Hex.text, 0, -30, 540, 28);
    const body = unlocked
      ? wrapCn(t.body, 26)
      : wrapCn('此回尚未解锁。先在上一难盖下通关文牒一印，方可展开这一页经卷。', 26);
    text(c, 'Body', body, 14, Hex.text, 0, -108, 520, 130);
    text(c, 'Foe', `劫主 · ${t.foe}`, 12, Hex.cinnabarInk, 0, -186, 520, 24);
    text(c, 'Relics', `信物 · ${t.relics}`, 12, Hex.text, 0, -216, 520, 24);
    text(c, 'Tip', unlocked ? `过关提示 · ${t.tip}` : '过关提示 · 盖印后可见',
      12, '#6B5C3E', 0, -246, 520, 24);

    // 5 翻回
    button(c, 'PrevBack', '‹ 上一回', -160, -308, 200, 56,
      StyleSet.buttonSecondary, Hex.text, () => this.step(-1));
    button(c, 'NextBack', '下一回 ›', 160, -308, 200, 56,
      StyleSet.buttonSecondary, Hex.text, () => this.step(1));

    // 6 进度
    text(c, 'Progress',
      `已盖印 ${Progression.data.sealed.length} / 81　·　已读章回 ${Progression.data.storyRead.length} / 81`,
      12, '#6B5C3E', 0, -348, 560, 24);
  }

  private step(dir: number): void {
    let id = this.selected + dir;
    if (id < 1) id = 81;
    if (id > 81) id = 1;
    this.selected = id;
    this.chapter = chapterOf(id);
    if (StoryStore.isUnlocked(id)) StoryStore.open(id);
    this.render();
  }
}
