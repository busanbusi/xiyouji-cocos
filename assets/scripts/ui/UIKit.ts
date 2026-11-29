import {
  Node, UITransform, Graphics, Label, Sprite, SpriteFrame, resources, UIOpacity,
  HorizontalTextAlignment, VerticalTextAlignment
} from 'cc';
import {
  Hex, PanelStyle, StyleSet, Type,
  hexColor, drawPanel, drawCircle
} from '../core/ThemeTokens';

/**
 * 大厅与战斗共用的绘制助手。
 * 所有面板 / 按钮 / 圆形节点 / 文字一律经此创建，且样式只来自 ThemeTokens。
 * 正式接入九宫格图集时，只需替换本文件的 drawPanel / drawCircle 实现。
 */

export function box(
  parent: Node, name: string, w: number, h: number,
  x: number, y: number, style: PanelStyle
): Node {
  const n = new Node(name);
  n.setParent(parent);
  const t = n.addComponent(UITransform);
  t.setContentSize(w, h);
  t.setAnchorPoint(0.5, 0.5);
  n.setPosition(x, y, 0);
  drawPanel(n.addComponent(Graphics), w, h, style);
  return n;
}

export function circle(
  parent: Node, name: string, radius: number,
  x: number, y: number, style: PanelStyle
): Node {
  const n = new Node(name);
  n.setParent(parent);
  const t = n.addComponent(UITransform);
  t.setContentSize(radius * 2, radius * 2);
  t.setAnchorPoint(0.5, 0.5);
  n.setPosition(x, y, 0);
  drawCircle(n.addComponent(Graphics), radius, style);
  return n;
}

export function repaint(n: Node, w: number, h: number, style: PanelStyle): void {
  const g = n.getComponent(Graphics);
  if (g) drawPanel(g, w, h, style);
}

export function repaintCircle(n: Node, radius: number, style: PanelStyle): void {
  const g = n.getComponent(Graphics);
  if (g) drawCircle(g, radius, style);
}

export function text(
  parent: Node, name: string, value: string, size: number,
  color: string, x: number, y: number, w = 500, h = 0
): Label {
  const n = new Node(name);
  n.setParent(parent);
  n.addComponent(UITransform).setContentSize(w, h || size + 14);
  n.setPosition(x, y, 0);
  const l = n.addComponent(Label);
  l.string = value;
  l.fontSize = size;
  l.lineHeight = size + 8;
  l.color = hexColor(color);
  l.horizontalAlign = HorizontalTextAlignment.CENTER;
  l.verticalAlign = VerticalTextAlignment.CENTER;
  return l;
}

export function tap(n: Node, fn: () => void): void {
  n.on(Node.EventType.TOUCH_END, fn);
}

/**
 * 异步贴图：先建好节点与尺寸，图到了再塞 SpriteFrame（兼容 `xx/spriteFrame` 与 `xx` 两种导出）。
 * 图未到时透明，图到后淡入；节点已销毁则直接丢弃回调。拉伸由调用方给的 w/h 决定。
 */
export function sprite(
  parent: Node, name: string, path: string,
  w: number, h: number, x: number, y: number,
  opacity = 255
): Node {
  const n = new Node(name);
  n.setParent(parent);
  n.addComponent(UITransform).setContentSize(w, h);
  n.setPosition(x, y, 0);
  const sp = n.addComponent(Sprite);
  sp.sizeMode = Sprite.SizeMode.CUSTOM;
  sp.type = Sprite.Type.SIMPLE;
  const op = n.addComponent(UIOpacity);
  op.opacity = 0;
  const apply = (sf: SpriteFrame): void => {
    if (!n.isValid) return;
    sp.spriteFrame = sf;
    op.opacity = opacity;
  };
  resources.load(`${path}/spriteFrame`, SpriteFrame, (err, sf) => {
    if (!err && sf) { apply(sf); return; }
    resources.load(path, SpriteFrame, (e2, sf2) => { if (!e2 && sf2) apply(sf2); });
  });
  return n;
}

/** 中文按字数硬折行：原型阶段不依赖 Label.overflow，多行文本一律先折好再塞进 Label */
export function wrapCn(s: string, perLine: number): string {
  const out: string[] = [];
  let line = '';
  for (const ch of s) {
    line += ch;
    if (line.length >= perLine) { out.push(line); line = ''; }
  }
  if (line) out.push(line);
  return out.join('\n');
}

/** 面板内容重绘：清掉内容节点的全部子节点，保留节点本身（避免重复挂事件） */
export function clearChildren(n: Node): void {
  for (let i = n.children.length - 1; i >= 0; i--) {
    const c = n.children[i];
    if (c && c.isValid) c.destroy();
  }
}

export function button(
  parent: Node, name: string, label: string,
  x: number, y: number, w: number, h: number,
  style: PanelStyle, color: string, fn: () => void
): Node {
  const b = box(parent, name, w, h, x, y, style);
  text(b, 'Label', label, Type.body + 2, color, 0, 0, w - 10, h);
  tap(b, fn);
  return b;
}

/** 血条 / 进度条：底槽来自 StyleSet，填充色统一取朱砂 */
export interface ProgressHandle {
  node: Node;
  set: (ratio: number) => void;
}

export function progressBar(
  parent: Node, name: string, w: number, h: number,
  x: number, y: number, back: PanelStyle = StyleSet.hpBack,
  fillColor: string = Hex.cinnabar
): ProgressHandle {
  const node = box(parent, name, w, h, x, y, back);
  const fill = new Node('Fill');
  fill.setParent(node);
  fill.addComponent(UITransform).setContentSize(w, h);
  fill.setPosition(0, 0, 0);
  const g = fill.addComponent(Graphics);
  const set = (ratio: number): void => {
    const r = Math.max(0, Math.min(1, ratio));
    g.clear();
    if (r <= 0) return;
    g.fillColor = hexColor(fillColor);
    g.rect(-w / 2, -h / 2, w * r, h);
    g.fill();
  };
  set(1);
  return { node, set };
}

/** 面板标题 + 副标题 + 分隔线 + 关闭按钮，大厅弹窗与战斗弹窗共用 */
export function makePanel(
  parent: Node, title: string, sub: string, w: number, h: number,
  onClose: () => void
): Node {
  const p = box(parent, 'Popup', w, h, 0, 0, StyleSet.panel);
  const top = h / 2;
  text(p, 'Title', title, Type.title + 4, Hex.text, 0, top - 60, w - 60, 44);
  text(p, 'Sub', sub, Type.caption, '#756649', 0, top - 100, w - 60, 30);
  box(p, 'Rule', w - 100, 2, 0, top - 124, StyleSet.slot);
  const close = box(p, 'Close', 46, 46, w / 2 - 34, top - 34, StyleSet.buttonPrimary);
  text(close, 'X', '×', 22, Hex.light, 0, 0, 46, 46);
  tap(close, onClose);
  return p;
}
