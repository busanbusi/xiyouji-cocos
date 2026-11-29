import {
  _decorator, Component, Node, UITransform, Graphics, Label, Sprite, SpriteFrame,
  UIOpacity, Mask, Vec3, resources, BlockInputEvents, HorizontalTextAlignment,
  VerticalTextAlignment
} from 'cc';
import { Hex, StyleSet, hexColor } from '../core/ThemeTokens';
import { box, text, tap, button, wrapCn } from './UIKit';
import type { StoryAct, StoryPage } from '../story/StoryTypes';

const { ccclass } = _decorator;

const W = 750;
const H = 1334;
/** 一页的默认停留时长：4 页 ≈ 10.4 秒 */
const HOLD = 2.6;
const FADE = 0.42;

interface PageRuntime {
  page: StoryPage;
  layer: Node;
  art: Node;
  opacity: UIOpacity;
  t: number;          // 本页已播时间
  shown: number;      // 已打出的字数
}

/**
 * 进关前的动态漫画（10 余秒 · 可跳过）
 * ---------------------------------------------------------------------------
 * 一页 = 一张底图 + 一次镜头运动 + 一句逐字打出的短句 + 一行小字注解。
 * 底图走 `resources/story/art/<page.id>`；美术未到位时用程序化「纸本 + 水墨剪影」占位，
 * 占位图会把 `page.art` 原文排在角落 —— 既是可看的画面，也是给美术的需求单。
 *
 * 交互：点屏幕 → 下一张；右上「跳过」→ 直接结束；播完自动回调。
 * 用法：
 *   StoryComic.playAct(this.root, act, () => …)        // 一幕（页 + 落款）
 *   StoryComic.playPages(this.root, title, pages, cb)  // 任意页组（拼合长卷复用）
 */
export class StoryComic {
  private root: Node;
  private pages: PageRuntime[] = [];
  private index = -1;
  private elapsedAll = 0;
  private totalHold = 0;
  private done = false;
  private onDone: () => void;
  private titleLabel!: Label;
  private dotG!: Graphics;
  private barG!: Graphics;
  private caption!: Label;
  private noteLabel!: Label;
  private pageNo!: Label;
  private hostTitle = '';

  /**
   * 「行者手记」：漫画播完的一页速览 —— 本难内核 + 过关要点 + 入关按钮。
   * 放在播片和进关之间，让玩家带着一句「这一难在讲什么」进场。
   */
  static showBrief(
    root: Node, act: StoryAct,
    opts: { onStart: () => void; onReplay?: () => void }
  ): void {
    const n = new Node('StoryBrief');
    n.setParent(root);
    n.addComponent(UITransform).setContentSize(W, H);
    n.setPosition(0, 0, 0);
    n.setSiblingIndex(900);
    n.addComponent(BlockInputEvents);

    box(n, 'Dim', W, H, 0, 0, StyleSet.modalMask);
    const plate = box(n, 'Paper', 640, 780, 0, 0, StyleSet.storyPlate);
    text(plate, 'K', '行 者 手 记', 13, Hex.cinnabarInk, 0, 330, 400, 24);
    text(plate, 'T', act.title, 21, Hex.text, 0, 288, 560, 32);
    text(plate, 'S', act.subtitle, 12, '#6B5C3E', 0, 256, 560, 22);
    text(plate, 'Core', wrapCn(`「${act.core}」`, 16), 17, Hex.cinnabarInk, 0, 190, 540, 70)
      .lineHeight = 30;

    const y0 = 96;
    act.tips.slice(0, 4).forEach((t, i) => {
      const l = text(plate, 'Tip' + i, `○ ${t}`, 13, '#3A3428', 0, y0 - i * 40, 540, 34);
      l.horizontalAlign = HorizontalTextAlignment.LEFT;
    });

    text(plate, 'Frag', '碎片散在关内搜索点里 · 走到道具下停留即可拾得',
      11.5, '#6B5C3E', 0, -108, 560, 22);

    button(plate, 'Start', '入 关', 0, -210, 340, 72,
      StyleSet.buttonPrimary, Hex.light, () => {
        if (n.isValid) n.destroy();
        opts.onStart();
      });
    if (opts.onReplay) {
      button(plate, 'Replay', '回 看', 0, -292, 220, 52,
        StyleSet.buttonSecondary, Hex.text, () => {
          if (n.isValid) n.destroy();
          opts.onReplay?.();
        });
    }
  }

  private constructor(root: Node, title: string, pages: StoryPage[], onDone: () => void) {
    this.root = root;
    this.hostTitle = title;
    this.onDone = onDone;
    this.totalHold = pages.reduce((a, p) => a + (p.hold ?? HOLD), 0);
    this.build(pages);
    this.next();
  }

  static playAct(root: Node, act: StoryAct, onDone: () => void): void {
    const pages = act.pages.length ? act.pages : [{
      id: act.id + '-fallback',
      art: act.subtitle,
      line: act.core,
      note: act.title
    } as StoryPage];
    new StoryComic(root, act.title, pages, onDone);
  }

  static playPages(root: Node, title: string, pages: StoryPage[], onDone: () => void): void {
    new StoryComic(root, title, pages, onDone);
  }

  /* ------------------------------------------------------------------ */

  private build(pages: StoryPage[]): void {
    const n = new Node('StoryComic');
    n.setParent(this.root);
    n.addComponent(UITransform).setContentSize(W, H);
    n.setPosition(0, 0, 0);
    n.setSiblingIndex(900);
    n.addComponent(BlockInputEvents);
    this.root = n;

    // 底：墨色
    box(n, 'ComicBg', W, H, 0, 0, StyleSet.modalMask);

    // 页容器（一次建好，逐页显隐；避免每页重建 Graphics）
    pages.forEach((p, i) => {
      const layer = new Node('Page' + i);
      layer.setParent(n);
      layer.addComponent(UITransform).setContentSize(W, H);

      // 画面区：上限留出字幕带
      const frame = new Node('ArtFrame');
      frame.setParent(layer);
      frame.addComponent(UITransform).setContentSize(W, H - 300);
      frame.setPosition(0, 96, 0);
      const m = frame.addComponent(Mask);
      m.type = Mask.Type.GRAPHICS_RECT;

      const art = new Node('Art');
      art.setParent(frame);
      art.addComponent(UITransform).setContentSize(W, H - 300);
      this.paintPlaceholder(art, p, i);

      const op = layer.addComponent(UIOpacity);
      op.opacity = 0;
      layer.active = false;

      this.pages.push({ page: p, layer, art, opacity: op, t: 0, shown: 0 });
    });

    // 字幕带：半透明压暗 + 主文案 + 小字
    const band = new Node('CaptionBand');
    band.setParent(n);
    band.addComponent(UITransform).setContentSize(W, 300);
    band.setPosition(0, -517, 0);
    const bg = band.addComponent(Graphics);
    bg.fillColor = hexColor('#0B1418');
    bg.rect(-W / 2, -150, W, 300);
    bg.fill();
    bg.fillColor = hexColor('#B4472F');
    bg.rect(-W / 2, 142, W, 2);
    bg.fill();

    this.caption = text(band, 'Line', '', 26, Hex.light, 0, 26, 660, 90);
    this.caption.lineHeight = 40;
    this.caption.horizontalAlign = HorizontalTextAlignment.CENTER;
    this.noteLabel = text(band, 'Note', '', 13, Hex.paper3, 0, -52, 640, 40);
    this.pageNo = text(band, 'No', '', 11, Hex.paper3, 300, -120, 80, 20);

    // 顶部：标题 + 跳过
    text(n, 'ComicTitle', this.hostTitle, 15, Hex.paper2, -260, 620, 380, 26)
      .horizontalAlign = HorizontalTextAlignment.LEFT;
    const skip = box(n, 'Skip', 108, 44, 306, 620, StyleSet.iconButton);
    text(skip, 'L', '跳过 ▸▸', 14, Hex.paper, 0, 0, 108, 44);
    skip.on(Node.EventType.TOUCH_END, () => this.finish());

    // 页码点 + 底部进度条
    const dots = new Node('Dots');
    dots.setParent(n);
    dots.addComponent(UITransform).setContentSize(400, 24);
    dots.setPosition(0, -628, 0);
    this.dotG = dots.addComponent(Graphics);
    this.dotsTotal = pages.length;
    this.paintDots(-1);

    const bar = new Node('Progress');
    bar.setParent(n);
    bar.addComponent(UITransform).setContentSize(W, 3);
    bar.setPosition(0, -664, 0);
    this.barG = bar.addComponent(Graphics);

    // 整屏点击 → 下一张
    n.on(Node.EventType.TOUCH_END, () => this.next());

    const driver = n.addComponent(StoryComicDriver);
    driver.host = this;
  }

  private dotsTotal = 0;

  private paintDots(active: number): void {
    const g = this.dotG;
    if (!g) return;
    g.clear();
    const step = 22;
    const x0 = -((this.dotsTotal - 1) * step) / 2;
    for (let i = 0; i < this.dotsTotal; i++) {
      const on = i === active;
      g.fillColor = hexColor(on ? Hex.gold : Hex.paper3);
      g.circle(x0 + i * step, 0, on ? 4.6 : 3);
      g.fill();
    }
  }

  private paintBar(ratio: number): void {
    const g = this.barG;
    if (!g) return;
    g.clear();
    g.fillColor = hexColor('#23343B');
    g.rect(-W / 2, -1.5, W, 3);
    g.fill();
    g.fillColor = hexColor(Hex.gold);
    g.rect(-W / 2, -1.5, Math.max(0, Math.min(1, ratio)) * W, 3);
    g.fill();
  }

  /* ------------------------------------------------------------------ */

  /** 占位图：纸本底 + 水墨剪影 + 撕纸边 + 画面需求小字（真图来了 replaceArt 会盖掉） */
  private paintPlaceholder(art: Node, p: StoryPage, i: number): void {
    const g = art.addComponent(Graphics);
    const h = H - 300;

    // 纸底：三段色带，略带暖冷差
    const bands = ['#1A2A31', '#20343C', '#16242A'];
    for (let k = 0; k < 3; k++) {
      g.fillColor = hexColor(bands[k]);
      g.rect(-W / 2, -h / 2 + (k * h) / 3, W, h / 3 + 1);
      g.fill();
    }

    // 撕纸边：上下两条锯齿，露出更深的底
    g.fillColor = hexColor('#0B1418');
    for (let x = -W / 2; x < W / 2; x += 60) {
      const d1 = 10 + ((i * 7 + x) % 17);
      g.moveTo(x, h / 2);
      g.lineTo(x + 30, h / 2 - d1);
      g.lineTo(x + 60, h / 2);
      g.close();
      g.fill();
      const d2 = 8 + ((i * 11 + x) % 15);
      g.moveTo(x, -h / 2);
      g.lineTo(x + 30, -h / 2 + d2);
      g.lineTo(x + 60, -h / 2);
      g.close();
      g.fill();
    }

    // 水墨剪影：远山 / 塔 / 树，随页码轮换，避免每页一样
    g.fillColor = hexColor('#0E1C22');
    const base = -h / 2 + 40;
    const kind = i % 3;
    if (kind === 0) {
      g.moveTo(-W / 2, base);
      g.lineTo(-W / 2 + 180, base + 210);
      g.lineTo(-40, base);
      g.close(); g.fill();
      g.moveTo(-120, base);
      g.lineTo(90, base + 150);
      g.lineTo(300, base);
      g.close(); g.fill();
    } else if (kind === 1) {
      // 塔
      g.rect(-60, base, 120, 40); g.fill();
      g.rect(-44, base + 40, 88, 32); g.fill();
      g.rect(-30, base + 72, 60, 26); g.fill();
      g.rect(-16, base + 98, 32, 22); g.fill();
    } else {
      // 江 + 舟
      g.rect(-W / 2, base - 10, W, 10); g.fill();
      g.moveTo(-40, base + 8);
      g.lineTo(60, base + 8);
      g.lineTo(30, base - 4);
      g.lineTo(-20, base - 4);
      g.close(); g.fill();
    }

    // 一点灯火：朱砂小圆
    g.fillColor = hexColor('#B4472F');
    g.circle(W / 2 - 120, 40, 7);
    g.fill();

    // 左侧竖排细线（经卷感）
    g.strokeColor = hexColor('#3B4E56');
    g.lineWidth = 1;
    g.moveTo(-W / 2 + 46, -h / 2 + 90);
    g.lineTo(-W / 2 + 46, h / 2 - 90);
    g.stroke();

    // 四角经折角标：让占位图看起来是「有版式设计」的，而不是画糊了
    g.strokeColor = hexColor('#4E6874');
    g.lineWidth = 2;
    const cx0 = -W / 2 + 28, cx1 = W / 2 - 28;
    const cy0 = -h / 2 + 28, cy1 = h / 2 - 28;
    const arm = 34;
    const corner = (x: number, y: number, sx: number, sy: number): void => {
      g.moveTo(x + sx * arm, y); g.lineTo(x, y); g.lineTo(x, y + sy * arm); g.stroke();
    };
    corner(cx0, cy1, 1, -1);
    corner(cx1, cy1, -1, -1);
    corner(cx0, cy0, 1, 1);
    corner(cx1, cy0, -1, 1);

    // 画面需求：美术未到位时，这里就是需求单本身
    const spec = text(art, 'Spec', wrapCn(p.art, 16), 12, '#7C97A2', 0, -h / 2 + 78, W - 120, 60);
    spec.horizontalAlign = HorizontalTextAlignment.RIGHT;
    spec.verticalAlign = VerticalTextAlignment.BOTTOM;

    // 尝试加载真图（有就盖掉占位）
    this.loadArt(p.id, art);
  }

  /** 资源有图就换成 Sprite；没有就保持占位，不报错、不阻塞 */
  private loadArt(id: string, art: Node): void {
    const done = (sf: SpriteFrame | null): void => {
      if (!sf || !art.isValid) return;
      const sp = art.addComponent(Sprite);
      sp.spriteFrame = sf;
      sp.sizeMode = Sprite.SizeMode.CUSTOM;
      art.getComponent(UITransform)?.setContentSize(W, H - 300);
      // 占位图的 Graphics 留在下面被完全覆盖，不用删：换图失败时还能看见需求文字
    };
    resources.load(`story/art/${id}/spriteFrame`, SpriteFrame, (err, sf) => {
      if (!err && sf) { done(sf); return; }
      resources.load(`story/art/${id}`, SpriteFrame, (e2, sf2) => done(e2 ? null : sf2));
    });
  }

  /* ------------------------------------------------------------------ */

  private next(): void {
    if (this.done) return;
    if (this.index >= 0) {
      const cur = this.pages[this.index];
      if (cur) cur.layer.active = false;
    }
    this.index++;
    if (this.index >= this.pages.length) { this.finish(); return; }
    const rt = this.pages[this.index];
    rt.layer.active = true;
    rt.t = 0;
    rt.shown = 0;
    rt.opacity.opacity = 0;
    rt.art.setScale(1, 1, 1);
    rt.art.setPosition(0, 0, 0);
    this.caption.string = '';
    this.noteLabel.string = rt.page.note ?? '';
    this.pageNo.string = `${this.index + 1} / ${this.pages.length}`;
    this.paintDots(this.index);
  }

  tick(dt: number): void {
    if (this.done) return;
    const rt = this.pages[this.index];
    if (!rt) return;
    rt.t += dt;
    this.elapsedAll += dt;

    const hold = rt.page.hold ?? HOLD;
    // 淡入淡出
    const a = rt.t < FADE ? rt.t / FADE
      : rt.t > hold - FADE ? Math.max(0, (hold - rt.t) / FADE)
        : 1;
    rt.opacity.opacity = Math.round(Math.max(0, Math.min(1, a)) * 255);

    // 镜头：推 / 拉 / 摇
    const k = Math.min(1, rt.t / hold);
    const shot = rt.page.shot ?? 'in';
    if (shot === 'in') {
      const s = 1 + 0.075 * k;
      rt.art.setScale(s, s, 1);
    } else if (shot === 'out') {
      const s = 1.075 - 0.075 * k;
      rt.art.setScale(s, s, 1);
    } else {
      const s = 1.05;
      rt.art.setScale(s, s, 1);
      rt.art.setPosition((shot === 'panL' ? 1 : -1) * 34 * (0.5 - k) * 2, 0, 0);
    }

    // 逐字打出
    const chars = [...rt.page.line];
    const reveal = Math.min(chars.length, Math.floor(rt.t / 0.055));
    if (reveal !== rt.shown) {
      rt.shown = reveal;
      this.caption.string = wrapCn(chars.slice(0, reveal).join(''), 18);
    }

    this.paintBar(this.elapsedAll / this.totalHold);

    if (rt.t >= hold) this.next();
  }

  finish(): void {
    if (this.done) return;
    this.done = true;
    const node = this.root;
    const cb = this.onDone;
    if (node && node.isValid) node.destroy();
    cb?.();
  }
}

/** 逐帧驱动：StoryComic 不是组件，借一个空组件拿 update(dt) */
@ccclass('StoryComicDriver')
export class StoryComicDriver extends Component {
  host: StoryComic | null = null;
  update(dt: number): void {
    this.host?.tick(dt);
  }
}
