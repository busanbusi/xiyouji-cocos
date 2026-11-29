import {
  _decorator, Color, Component, Graphics, Node, Sprite, SpriteFrame, UIOpacity,
  UITransform, resources
} from 'cc';
import { LobbyArt, LobbyHex, hexColor } from '../core/ThemeTokens';

const { ccclass } = _decorator;

/**
 * 大厅动态背景：**直接播用户给的那段 AI 视频抽出来的 24 帧**，4 秒无缝循环。
 *
 * 为什么最后选了抽帧，而不是之前那套「静态底图 + 程序化雾/光/火星」：
 *   · 视频就是为这个界面做的（机位固定不动，要求里写明「1 加光影 2 雾气飘动 3 粒子特效 4 远处山体光影闪烁」），
 *     抽帧播放是**像素级还原**；程序化叠出来的雾是一层均匀灰雾，观感差得远（用户原话「好乱」）。
 *   · 关键前提实测过：这段 4 秒的视频**本身就是一个闭环**——首帧 vs 末帧的平均亮度差 1.21/255，
 *     跟相邻两帧的 0.88 一个量级，所以 24 帧接回第 0 帧不会跳。
 *   · 体积反而更小：24 张 480×854 JPEG 合计约 1.2MB，原视频 2.8MB。
 *
 * 代价只有一个：显存 24 × 480×854×4 ≈ 39MB（每帧解码后都是 RGBA 纹理）。
 * 觉得重就动这两个常量：FRAME_COUNT 减半（8fps→6fps 掐一半帧会变速，所以改 FPS 要同步改帧数）
 * 或者把 bg-frames 这批 jpg 降到 360×640（≈22MB）。
 *
 * 层次（自下而上）只有三层，比程序化那版少一半：
 *   BgBase  纯色兜底
 *   BgArt   视频帧（24 帧循环）
 * （BgShade 顶/底压暗**不在这里建**，见下面 createShade 的说明）
 */
@ccclass('LobbyBackdrop')
export class LobbyBackdrop extends Component {
  /** 帧数 = 视频 4 秒 × 6fps（与 BattleLayout.idleFps 同速，人物和背景的呼吸感一致） */
  private static readonly FRAME_COUNT = 24;
  private static readonly FPS = 6;

  private sprite: Sprite | null = null;
  private frames: Array<SpriteFrame | null> = new Array(LobbyBackdrop.FRAME_COUNT).fill(null);
  /** 帧游标，按 dt × FPS 累加取模 */
  private cursor = 0;
  private shown = -1;
  /** 兜底静帧节点：只要有任意一帧到位就关掉它 */
  private poster: Node | null = null;

  static create(parent: Node): LobbyBackdrop {
    const n = new Node('Backdrop');
    n.setParent(parent);
    n.addComponent(UITransform).setContentSize(750, 1334);
    const bg = n.addComponent(LobbyBackdrop);
    bg.build(n);
    return bg;
  }

  private build(root: Node): void {
    // ① 纯色兜底（帧没到时也不是纯黑）
    const base = new Node('BgBase');
    base.setParent(root);
    base.addComponent(UITransform).setContentSize(750, 1334);
    const g0 = base.addComponent(Graphics);
    g0.fillColor = hexColor(LobbyHex.bg0);
    g0.rect(-375, -667, 750, 1334);
    g0.fill();

    // ② 兜底静帧：一帧都没到时先铺这张，避免「黑屏 → 画面砸下来」
    this.poster = new Node('BgPoster');
    this.poster.setParent(root);
    this.poster.addComponent(UITransform).setContentSize(750, 1334);
    const psp = this.poster.addComponent(Sprite);
    psp.sizeMode = Sprite.SizeMode.CUSTOM;
    psp.type = Sprite.Type.SIMPLE;
    const pop = this.poster.addComponent(UIOpacity);
    pop.opacity = 0;
    resources.load(`${LobbyArt.bgAltar}/spriteFrame`, SpriteFrame, (err, sf) => {
      if (err || !sf || !this.poster || !this.poster.isValid) return;
      psp.spriteFrame = sf;
      pop.opacity = 255;
    });

    // ③ 视频帧
    const art = new Node('BgArt');
    art.setParent(root);
    art.addComponent(UITransform).setContentSize(750, 1334);
    const sp = art.addComponent(Sprite);
    sp.sizeMode = Sprite.SizeMode.CUSTOM;
    sp.type = Sprite.Type.SIMPLE;
    sp.enabled = false;                    // 第一帧到手前不显示
    this.sprite = sp;

    this.loadFrames();
  }

  /**
   * 顶/底压暗层（保证 UI 文字可读，与 HTML 的 .ridge 对应）。
   *
   * **为什么不跟底图一起建**：底图 24 帧里那个金环是被压暗过的（环在像素里），
   * 而现在金环是单独一层贴在底图上面 —— 压暗层要是留在 Backdrop 里面，
   * 它就只压背景、不压新环，环顶（屏幕 9.4% 高处、那正是压暗最狠的地方，alpha≈0.56）
   * 会明显比周围亮一块。
   * 所以由 LobbyView 在「环 + 祭坛前脸都建完、人物还没建」的位置调用这里，
   * 让压暗层正好夹在中间：BgArt → Ring → AltarFront → **BgShade** → Hero。
   */
  static createShade(parent: Node): Node {
    const shade = new Node('BgShade');
    shade.setParent(parent);
    shade.addComponent(UITransform).setContentSize(750, 1334);
    const g = shade.addComponent(Graphics);
    const bandH = 1334 / 24;
    for (let i = 0; i < 24; i++) {
      const t = i / 23;
      const edge = Math.abs(t - 0.5) * 2;
      const alpha = Math.round(18 + Math.pow(edge, 2.2) * 200);
      g.fillColor = new Color(0x0a, 0x06, 0x05, alpha);
      g.rect(-375, 667 - (i + 1) * bandH, 750, bandH + 1);
      g.fill();
    }
    return shade;
  }

  /**
   * 24 帧全部拉进内存（不按需：6fps 循环播放 + 文件都很小，缺帧会卡顿/跳帧）。
   * 第 0 帧先发，到手就出场，不等齐 24 张。
   */
  private loadFrames(): void {
    for (let i = 0; i < LobbyBackdrop.FRAME_COUNT; i++) this.loadOne(i);
  }

  private loadOne(i: number): void {
    const path = `${LobbyArt.bgFrame}-${String(i).padStart(2, '0')}`;
    const put = (sf: SpriteFrame): void => {
      // 两道守卫缺一不可，原因见 LobbyHero.loadOne：组件 destroy 后 `_node` 被置 null，
      // 只判断 `this.node.isValid` 会读到 null 而抛 TypeError；
      // 而 `isValid(null)` 在 cc 里返回 true，包一层也挡不住。
      if (!this.node || !this.node.isValid) return;
      this.frames[i] = sf;
      if (this.shown < 0 && i === 0) this.apply(0);
    };
    resources.load(`${path}/spriteFrame`, SpriteFrame, (err, sf) => {
      if (!err && sf) { put(sf); return; }
      resources.load(path, SpriteFrame, (e2, sf2) => { if (!e2 && sf2) put(sf2); });
    });
  }

  private apply(idx: number): void {
    const sf = this.frames[idx];
    if (!sf || !this.sprite) return;
    this.shown = idx;
    this.sprite.spriteFrame = sf;
    if (!this.sprite.enabled) this.sprite.enabled = true;
    // 24 帧尺寸完全一致（除了帧内容什么都没变），所以不碰 contentSize / position：
    // 节点钉死在 (0,0)、750×1334，不存在任何逐帧重排 → 不可能漂移。
    if (this.poster && this.poster.isValid) {
      const op = this.poster.getComponent(UIOpacity);
      if (op) op.opacity = 0;
    }
  }

  update(dt: number): void {
    if (!this.sprite || !this.sprite.enabled) return;
    this.cursor = (this.cursor + dt * LobbyBackdrop.FPS) % LobbyBackdrop.FRAME_COUNT;
    const idx = Math.floor(this.cursor);
    // 该帧还没到就保持当前帧，绝不跳到"下一个已就绪"的帧（那会看出跳帧）
    if (idx !== this.shown && this.frames[idx]) this.apply(idx);
  }
}
