#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
序列帧入库的最后一道工序：统一裁剪 → 等比缩放 → 调色板量化。

三件事各自解决一个问题：

1. **统一裁剪框**（同一套动作所有帧共用）—— 去掉大片透明边。因为框是共用的，
   相对位置一点没变，逐帧对位关系完整保留。两条线必须守住：
     · 水平：以原画布中线为轴对称扩展 → 角色水平中心不动；
     · 垂直：底边留 baseline 像素 → 脚底基线不动。
2. **缩放到本体高 target**—— 游戏里角色只显示 90 设计像素，218 的源像素是 2.4 倍超采样，
   白占体积。降到 160（1.78 倍）肉眼几乎无差，体积按面积比降到 ~54%。
3. **调色板量化 + 二值 alpha**（P 模式，和项目里唐僧帧一致）—— 体积再降 6 倍，
   这是最大的一刀。代价是边缘抗锯齿变成硬边；在 Q 版粗描边风格 + 缩放到 90px 显示后
   基本看不出来（放大对比过）。

用法：
  python3 tools/pack_frames.py --src /tmp/lvtest/out --dst assets/resources/art/frames \
      wukong-idle wukong-walk bajie-atk3
  # 不想量化（保留 RGBA 软边，体积约 3 倍）：
  python3 tools/pack_frames.py --no-quantize wukong-idle
"""
from __future__ import annotations

import argparse
import glob
import os
import sys

import numpy as np
from PIL import Image, ImageFilter

from imgutil import resize_rgba_premultiplied


def body_h(im: Image.Image) -> int:
    """本体高（腐蚀掉细长武器后的顶部到脚底）。"""
    a = np.asarray(im.convert('RGBA'))[:, :, 3]
    m = Image.fromarray(((a > 128) * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(11))
    rows = np.where(np.asarray(m).max(axis=1) > 0)[0]
    bb = im.split()[3].getbbox()
    if rows.size == 0 or not bb:
        return 0
    return int(bb[3] - rows[0] + 5)


def union_box(masks: list[np.ndarray], baseline: int, pad: int) -> tuple[int, int, int, int]:
    H, W = masks[0].shape[:2]
    l, t, r, b = W, H, 0, 0
    for a in masks:
        rows = np.where(a.max(axis=1) > 8)[0]
        cols = np.where(a.max(axis=0) > 8)[0]
        if rows.size == 0:
            continue
        l = min(l, cols[0]); r = max(r, cols[-1])
        t = min(t, rows[0]); b = max(b, rows[-1])
    if r <= l:
        return 0, 0, W, H
    half = max(W / 2 - l, r - W / 2) + pad
    return (max(0, int(round(W / 2 - half))), max(0, t - pad),
            min(W, int(round(W / 2 + half))), min(H, b + baseline))


def to_palette(im: Image.Image, alpha_cut: int = 110) -> Image.Image:
    """RGBA → P（index 0 为透明）。255 色足够，保留调色板里那一项给透明。

    调色板**只用不透明像素的颜色**来构建。老版本对整个画布（含透明区）量化，透明区
    的 RGB 往往是白的，会白占掉一批调色板槽位，真正需要的角色色被挤掉。
    """
    a = np.asarray(im)
    rgb, al = a[:, :, :3], a[:, :, 3]
    opaque = al >= alpha_cut
    if not opaque.any():
        out = Image.new('P', im.size, 0)
        out.putpalette([0, 0, 0] * 256)
        out.info['transparency'] = 0
        return out

    # ① 用一个「只装不透明像素」的假图求出 255 色调色板
    px = rgb[opaque]
    strip = Image.new('RGB', (px.shape[0], 1))
    strip.putdata([tuple(int(v) for v in p) for p in px])
    q = strip.quantize(colors=255, method=Image.FASTOCTREE)
    pal_img = Image.new('P', (1, 1))
    pal_img.putpalette(q.getpalette()[:765] + [0, 0, 0])

    # ② 全图按这套调色板映射（dither 关掉，否则半透明边缘会撒噪点）
    full = Image.fromarray(rgb.astype(np.uint8), 'RGB')
    idx = np.asarray(full.quantize(palette=pal_img, dither=Image.NONE)).astype(np.int16)

    out_idx = idx + 1                          # 0 留给透明
    out_idx[~opaque] = 0
    out = Image.fromarray(out_idx.astype(np.uint8), 'P')
    out.putpalette([0, 0, 0] + list(pal_img.getpalette())[:765])
    out.info['transparency'] = 0
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('groups', nargs='+', help='形如 wukong-idle 的组名')
    ap.add_argument('--src', default='/tmp/lvtest/out')
    ap.add_argument('--dst', default='assets/resources/art/frames')
    ap.add_argument('--baseline', type=int, default=11)
    ap.add_argument('--pad', type=int, default=3)
    ap.add_argument('--target-body', type=int, default=160,
                    help='目标本体高（源像素）；0 = 不缩放')
    ap.add_argument('--no-quantize', action='store_true')
    args = ap.parse_args()

    tb = ta = 0
    for g in args.groups:
        files = sorted(glob.glob(os.path.join(args.src, f'{g}-*.png')))
        if not files:
            print(f'跳过 {g}：{args.src} 里没有 {g}-*.png', file=sys.stderr)
            continue
        ims = [Image.open(p).convert('RGBA') for p in files]
        masks = [np.asarray(im)[:, :, 3] for im in ims]
        box = union_box(masks, args.baseline, args.pad)

        k = 1.0
        if args.target_body > 0:
            b = float(np.median([body_h(im) for im in ims]))
            if b > 0:
                k = args.target_body / b

        for p, im in zip(files, ims):
            c = im.crop(box)
            if abs(k - 1) > 1e-3:
                # 预乘缩放：直接对 RGBA 做 LANCZOS 会把透明区的白混进边缘，
                # 这是大厅里那圈「逐帧闪烁的白边」的主要来源之一。
                c = resize_rgba_premultiplied(
                    c, (max(1, round(c.width * k)), max(1, round(c.height * k))), Image.LANCZOS)
            out = os.path.join(args.dst, os.path.basename(p))
            if args.no_quantize:
                c.save(out, optimize=True, compress_level=9)
            else:
                q = to_palette(c)
                q.save(out, optimize=True, transparency=0)

        b0 = sum(os.path.getsize(p) for p in files)
        a0 = sum(os.path.getsize(os.path.join(args.dst, os.path.basename(p))) for p in files)
        tb += b0; ta += a0
        print(f'{g:<14} {len(files):>2}帧  画布 {round((box[2]-box[0])*k)}×{round((box[3]-box[1])*k)}'
              f'  缩放 {k:.3f}  {b0/1048576:.2f}MB → {a0/1048576:.2f}MB')

    print(f'合计 {tb/1048576:.2f}MB → {ta/1048576:.2f}MB'
          + (f'（压缩 {100*(1-ta/max(1,tb)):.0f}%）' if tb else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main())
