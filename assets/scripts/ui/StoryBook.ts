import { Node, UITransform, Graphics, HorizontalTextAlignment, Color } from 'cc';
import { Hex, StyleSet, hexColor } from '../core/ThemeTokens';
import { box, text, tap, button, clearChildren, wrapCn } from './UIKit';
import { StoryBookStore } from '../story/StoryBookStore';
import { EventBus } from '../core/EventBus';
import { StoryComic } from './StoryComic';
import type { StoryAct, StoryFragment, StoryPage, StoryVolume } from '../story/StoryTypes';

const W = 750;
const H = 1334;
const CARD_W = 316;
const CARD_H = 262;

/** 按段落折行：先按 \n 分段，段内再按字数硬折，段间留空行（wrapCn 会把 \n 当普通字吞掉） */
function wrapParas(s: string, per: number): string {
  return s.split('\n').map(p => (p ? wrapCn(p, per) : '')).join('\n');
}

/** 撕纸卡片：不规则多边形 + 双线 + 朱印，代替美术贴图 */
function tearCard(
  parent: Node, name: string, w: number, h: number, x: number, y: number,
  filled: boolean, seed: number
): Node {
  const n = new Node(name);
  n.setParent(parent);
  n.addComponent(UITransform).setContentSize(w, h);
  n.setPosition(x, y, 0);
  const g = n.addComponent(Graphics);

  // 确定性抖动：同一张卡每次打开长得一样
  let s = seed * 9301 + 49297;
  const rnd = (): number => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };

  const halfW = w / 2, halfH = h / 2;
  const pts: Array<[number, number]> = [];
  const edge = (ax: number, ay: number, bx: number, by: number): void => {
    const len = Math.hypot(bx - ax, by - ay);
    const n2 = Math.max(2, Math.round(len / 34));
    for (let i = 0; i < n2; i++) {
      const t = i / n2;
      const jx = (ax + (bx - ax) * t) + (rnd() - 0.5) * 5;
      const jy = (ay + (by - ay) * t) + (rnd() - 0.5) * 5;
      pts.push([jx, jy]);
    }
  };
  edge(-halfW, halfH, halfW, halfH);
  edge(halfW, halfH, halfW, -halfH);
  edge(halfW, -halfH, -halfW, -halfH);
  edge(-halfW, -halfH, -halfW, halfH);

  // 投影：纸面与卡片同为经卷黄，没有影子就分不出来
  g.fillColor = new Color(24, 30, 33, 62);
  g.moveTo(pts[0][0] + 4, pts[0][1] - 6);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0] + 4, pts[i][1] - 6);
  g.close();
  g.fill();

  g.fillColor = hexColor(filled ? '#F8EED2' : '#2A3A41');
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.close();
  g.fill();
  g.strokeColor = hexColor(filled ? '#B4472F' : '#4A5D65');
  g.lineWidth = 2;
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.close();
  g.stroke();

  // 内框：往里缩 10px 的一道细线
  g.strokeColor = hexColor(filled ? '#C9A227' : '#3C4E56');
  g.lineWidth = 1;
  g.rect(-halfW + 10, -halfH + 10, w - 20, h - 20);
  g.stroke();
  return n;
}

/**
 * 轮回手册（大厅右下角入口）
 * ---------------------------------------------------------------------------
 * 两页：
 *   ① 章回手册 —— 撕纸卡片式碎片墙。未拾得显示「?」，拾得后展开正文与现代对照；
 *      一幕碎片齐了，可「拼合长卷」，把碎片串成一篇读本（复用 StoryComic）。
 *   ② 八十一难 —— 九页总表，每页九难，一难两行：内在映射 / 当下对照。
 */
export class StoryBook {
  private panel: Node;
  private body: Node;
  private detail: Node | null = null;
  private tab: 'cards' | 'index' = 'cards';
  private actIdx = 0;
  private indexPage = 0;

  constructor(private root: Node, trialId: number) {
    this.panel = new Node('StoryBook');
    this.panel.setParent(root);
    this.panel.addComponent(UITransform).setContentSize(W, H);
    this.panel.setPosition(0, 0, 0);
    this.panel.setSiblingIndex(880);

    box(this.panel, 'Mask', W, H, 0, 0, StyleSet.modalMask);
    const plate = box(this.panel, 'Plate', 706, 1268, 0, 0, StyleSet.panel);
    text(plate, 'Title', StoryBookStore.title, 20, Hex.text, 0, 592, 520, 30);
    text(plate, 'Sub', '碎片散在关卡里 · 拾得方能展开', 12, '#6B5C3E', 0, 562, 520, 22);

    const close = box(plate, 'Close', 56, 44, 316, 596, StyleSet.iconButton);
    text(close, 'X', '×', 22, Hex.paper, 0, 0, 56, 44);
    tap(close, () => this.close());

    this.body = new Node('Body');
    this.body.setParent(plate);
    this.body.addComponent(UITransform).setContentSize(660, 1080);
    this.body.setPosition(0, -20, 0);

    // 打开时对齐到当前难所在幕
    const act = StoryBookStore.actForTrial(trialId);
    if (act) {
      const all = StoryBookStore.allActs();
      this.actIdx = Math.max(0, all.indexOf(act));
    }
    this.render();
  }

  get node(): Node { return this.panel; }

  /**
   * 关闭手册。
   *
   * ⚠ 以前这里直接 `panel.destroy()` —— 绕过了 UIManager 的栈：
   *   `UIManager.open()` 会把面板塞进 popupLayer 并点亮一层不透明的遮罩，
   *   面板被就地销毁之后，**遮罩还亮着、栈里还留着这个死节点**，
   *   于是点 × 就成了满屏黑（用户报的「关闭按钮有概率黑屏、没回大厅」）。
   *   之所以「有概率」：点在遮罩上走的是 UIManager.close()，那条路是对的。
   *
   * 现在统一走 `ui:close`，由 UIManager 出栈 + 销毁 + 收遮罩，和别的面板一致。
   */
  close(): void {
    EventBus.emit('ui:close');
  }

  /* ------------------------------------------------------------------ */

  private render(): void {
    clearChildren(this.body);
    this.detail = null;
    this.renderTabs();
    if (this.tab === 'cards') this.renderCards();
    else this.renderIndex();
  }

  private renderTabs(): void {
    const mk = (label: string, key: 'cards' | 'index', x: number): void => {
      const on = this.tab === key;
      const b = box(this.body, 'Tab' + key, 200, 48, x, 520,
        on ? StyleSet.buttonPrimary : StyleSet.buttonGhost);
      text(b, 'L', label, 15, on ? Hex.light : Hex.paper2, 0, 0, 200, 48);
      tap(b, () => { this.tab = key; this.render(); });
    };
    mk('章回手册', 'cards', -110);
    mk('八十一难', 'index', 110);

    const t = StoryBookStore.total();
    text(this.body, 'Total',
      `已拾碎片 ${t.fragHave} / ${t.fragTotal}　·　已启幕 ${t.actSeen} / ${t.actTotal}`,
      12, '#6B5C3E', 0, 480, 560, 22);
  }

  /* ---------------- ① 碎片墙 ---------------- */

  private renderCards(): void {
    const acts = StoryBookStore.allActs();
    if (!acts.length) {
      text(this.body, 'Empty', '故事书尚未载入', 16, '#6B5C3E', 0, 0, 500, 40);
      return;
    }
    const act = acts[Math.min(this.actIdx, acts.length - 1)];
    const vol = this.volumeOfAct(act);

    text(this.body, 'VolName', vol ? vol.name : '第一卷', 13, Hex.cinnabarInk, 0, 442, 560, 24);

    // 幕条：滑动窗口（全书最终 84 幕，不能一行排完）
    const WIN = 9;
    const n = acts.length;
    const from = n <= WIN ? 0 : Math.max(0, Math.min(this.actIdx - ((WIN - 1) >> 1), n - WIN));
    const chips = acts.slice(from, from + WIN);
    const cw = Math.min(78, Math.floor(540 / Math.max(1, chips.length)) - 6);
    const left = -(chips.length - 1) * (cw + 6) / 2;
    const proOrd = (a: StoryAct): number => StoryBookStore.prologues().indexOf(a) + 1;
    chips.forEach((a, i) => {
      const on = a.id === act.id;
      const done = StoryBookStore.actComplete(a);
      const b = box(this.body, 'Act' + i, cw, 46, left + i * (cw + 6), 396,
        on ? StyleSet.buttonPrimary : StyleSet.tab);
      text(b, 'N', a.kind === 'prologue' ? '序' + proOrd(a) : String(a.no), 13,
        on ? Hex.gold : Hex.paper3, 0, 9, cw, 20);
      const c = StoryBookStore.fragsOf(a);
      text(b, 'C', `${c.have}/${c.total}`, 10,
        done ? Hex.gold : (on ? Hex.light : Hex.paper3), 0, -10, cw, 18);
      tap(b, () => { this.actIdx = StoryBookStore.allActs().indexOf(a); this.render(); });
    });

    // 左右翻幕（窗口外还有内容时才出现）
    const span = Math.abs(left) + cw / 2 + 26;
    const pager = (dir: -1 | 1, show: boolean): void => {
      if (!show) return;
      const pb = box(this.body, 'Page' + dir, 40, 46, dir < 0 ? -span : span, 396,
        StyleSet.iconButton);
      text(pb, 'A', dir < 0 ? '‹' : '›', 20, Hex.paper, 0, 0, 40, 46);
      tap(pb, () => {
        this.actIdx = Math.max(0, Math.min(n - 1, this.actIdx + dir * WIN));
        this.render();
      });
    };
    pager(-1, from > 0);
    pager(1, from + WIN < n);

    // 幕头：内核一句话
    text(this.body, 'ActTitle', act.title, 17, Hex.text, 0, 336, 600, 28);
    text(this.body, 'Core', `「${act.core}」`, 13, Hex.cinnabarInk, 0, 304, 600, 24);

    // 四张卡片：2×2；三片时最后一张居中，不留空位
    const frags = act.fragments.slice(0, 4);
    const odd = frags.length % 2 === 1;
    frags.forEach((f, i) => {
      const last = i === frags.length - 1;
      const x = (odd && last) ? 0 : (i % 2 === 0 ? -1 : 1) * (CARD_W / 2 + 8);
      const y = i < 2 ? 108 : -170;
      this.makeFragCard(act, f, i, x, y);
    });

    // 底部：拼合长卷 + 本幕统计
    const c = StoryBookStore.fragsOf(act);
    const full = c.total > 0 && c.have >= c.total;
    const btn = button(this.body, 'Merge', full ? '拼 合 长 卷' : `线索 ${c.have}/${c.total} · 未齐`,
      0, -370, 420, 62,
      full ? StyleSet.buttonPrimary : StyleSet.buttonGhost,
      full ? Hex.light : Hex.paper3,
      () => { if (full) this.playMerge(act); });
    btn.active = true;

    text(this.body, 'Tip',
      full ? '碎片齐了 —— 点「拼合长卷」，把这一难连起来读一遍'
        : '碎片散在这一难的搜索点里，走到道具下停留即可拾得',
      12, '#6B5C3E', 0, -420, 600, 24);
  }

  private makeFragCard(act: StoryAct, f: StoryFragment, seed: number, x: number, y: number): void {
    const have = StoryBookStore.hasFrag(f.id);
    const card = tearCard(this.body, 'Frag' + seed, CARD_W, CARD_H, x, y, have, seed + act.id.length);
    if (have) {
      text(card, 'T', f.title, 15, Hex.text, 0, 92, CARD_W - 40, 26);
      const body = text(card, 'B', wrapCn(f.body, 15), 11.5, '#4A4438', 0, 8, CARD_W - 46, 130);
      body.lineHeight = 20;
      // 朱印
      const seal = box(card, 'Seal', 46, 46, CARD_W / 2 - 44, -CARD_H / 2 + 44, StyleSet.buttonPrimary);
      text(seal, 'L', '得', 14, Hex.light, 0, 0, 46, 46);
      tap(card, () => this.showDetail(act, f));
    } else {
      text(card, 'Q', '?', 64, '#5C7480', 0, 20, 120, 90);
      text(card, 'L', '未 拾 得', 13, '#7A8F98', 0, -60, CARD_W - 40, 24);
      text(card, 'H', '在这一难里找', 10.5, '#5C7480', 0, -86, CARD_W - 40, 20);
      tap(card, () => this.showLocked(act));
    }
  }

  private showLocked(act: StoryAct): void {
    this.showSheet('尚未拾得',
      '这一片还散在关卡的某个搜索点里。\n走到道具下停留 0.6 秒即可拾得；\n同一难里搜得越多，拼合得越快。',
      act.title + ' · 碎片尚未收齐');
  }

  private showDetail(act: StoryAct, f: StoryFragment): void {
    this.showSheet(f.title,
      `${f.body}\n\n【今日对照】${f.now}${f.extra ? '\n\n【补一笔】' + f.extra : ''}`,
      act.title);
  }

  /** 详情浮层：一张纸，盖在手册上 */
  private showSheet(title: string, body: string, foot: string): void {
    if (this.detail && this.detail.isValid) this.detail.destroy();
    const sheet = new Node('Sheet');
    sheet.setParent(this.panel);
    sheet.addComponent(UITransform).setContentSize(W, H);
    sheet.setSiblingIndex(890);
    this.detail = sheet;

    box(sheet, 'Dim', W, H, 0, 0, StyleSet.modalMask);

    // 纸面高度跟着内容走：短碎片不留大片空白，长碎片不被截
    const wrapped = wrapParas(body, 20);
    const nLines = wrapped.split('\n').length;
    const ph = Math.max(430, Math.min(760, 132 + nLines * 24 + 96));
    const top = ph / 2;

    const plate = box(sheet, 'Paper', 620, ph, 0, 0, StyleSet.storyPlate);
    text(plate, 'T', title, 19, Hex.text, 0, top - 58, 540, 30);
    const t = text(plate, 'B', wrapped, 13.5, '#3A3428', 0, 14, 548, ph - 216);
    t.lineHeight = 24;
    text(plate, 'F', foot, 11.5, '#6B5C3E', 0, -top + 124, 540, 22);
    button(plate, 'Ok', '收 起', 0, -top + 66, 260, 56,
      StyleSet.buttonPrimary, Hex.light, () => {
        if (sheet.isValid) sheet.destroy();
        this.detail = null;
      });
    // 点纸外也关
    tap(sheet, () => {});
  }

  private playMerge(act: StoryAct): void {
    const pages: StoryPage[] = act.fragments.map((f, i) => ({
      id: `${act.id}-m${i}`,
      art: f.title,
      line: f.body + (f.extra ? ' ' + f.extra : ''),
      note: f.now,
      shot: (i % 2 === 0 ? 'in' : 'out') as 'in' | 'out',
      hold: 3.4
    }));
    StoryComic.playPages(this.panel, `${act.title} · 拼合长卷`, pages, () => {
      StoryBookStore.markSeen(act.id);
    });
  }

  /* ---------------- ② 八十一难总表 ---------------- */

  private renderIndex(): void {
    const per = 9;
    const pages = Math.max(1, Math.ceil(StoryBookStore.index.length / per));
    this.indexPage = Math.max(0, Math.min(pages - 1, this.indexPage));
    const slice = StoryBookStore.index.slice(this.indexPage * per, this.indexPage * per + per);

    text(this.body, 'Head', `第 ${this.indexPage + 1} / ${pages} 页　·　一难两行：内里 / 今日`,
      12, '#6B5C3E', 0, 440, 600, 22);

    slice.forEach((e, i) => {
      const y = 372 - i * 88;
      const row = box(this.body, 'Row' + i, 610, 84, 0, y, StyleSet.slot);
      const no = text(row, 'N', `${e.id}`, 12, Hex.cinnabarInk, -282, 26, 40, 20);
      no.horizontalAlign = HorizontalTextAlignment.LEFT;
      const ti = text(row, 'T', e.title, 14, Hex.text, -150, 26, 240, 22);
      ti.horizontalAlign = HorizontalTextAlignment.LEFT;
      const inner = text(row, 'I', wrapCn(`内里　${e.inner}`, 34), 10.5, '#4A4438', 0, -4, 570, 34);
      inner.lineHeight = 15;
      const now = text(row, 'W', wrapCn(`今日　${e.now}`, 34), 10.5, '#6B5C3E', 0, -26, 570, 34);
      now.lineHeight = 15;
    });

    button(this.body, 'Prev', '‹ 上页', -160, -430, 220, 56,
      StyleSet.buttonSecondary, Hex.text, () => { this.indexPage--; this.render(); });
    button(this.body, 'Next', '下页 ›', 160, -430, 220, 56,
      StyleSet.buttonSecondary, Hex.text, () => { this.indexPage++; this.render(); });
  }

  private volumeOfAct(act: StoryAct): StoryVolume | undefined {
    return StoryBookStore.volumes.find(v => v.acts.some(a => a.id === act.id));
  }
}
