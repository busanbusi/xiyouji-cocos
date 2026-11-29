#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
视频 → 序列帧：白底转透明 + 逐帧对位 + 固定画布。

为什么不直接 ffmpeg 抽帧就完事：图生视频模型一定会让角色轻微左右漂、上下浮，
若按"整张 alpha bbox 居中"对位，举武器的那几帧 bbox 会突然变宽变高，人物就跟着
左摇右晃 + 忽大忽小 —— 这就是「人物漂移」。

本脚本的对位锚点刻意避开武器：
  垂直：alpha 最底行（脚底 / 靴底）
  水平：**底部 BOTTOM_BAND 区域**的 alpha 水平重心（脚和裙摆，武器通常在上方/侧方）
并且**不做逐帧缩放**（一缩就会呼吸式抖动），角色本体高度靠首帧图和提示词锁。

用法：
  python3 tools/frames_from_video.py in.mp4 --char wukong --action atk1 \
      --fps 12 --canvas 448 --body-h 218 --baseline 11

依赖：ffmpeg（/usr/local/bin/ffmpeg）、Pillow、numpy
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image

from imgutil import (close_gaps, components, erode, flood_from_border,
                     resize_rgba_premultiplied)

FFMPEG = '/usr/local/bin/ffmpeg' if os.path.exists('/usr/local/bin/ffmpeg') else 'ffmpeg'
BOTTOM_BAND = 0.18      # 取画面底部 18% 区域算水平重心
ALPHA_MIN = 2           # 认定"有像素"的 alpha 下限（阈值取大会让脚底锚点偏高，整帧下移）

# ── 抠图判据（按连通性，不按颜色）──────────────────────────────────────
# 216 是实测出来的甜点，不是拍的：
#   · 背景白实测落在 245~251（不是纯 255，压缩和柔光会让它掉下来）；
#   · 脚下那片地面投影是 215~240 的淡灰，**它没有墨线保护**，阈值高于它就灌不掉，
#     投影会在两腿之间围出一圈"围墙"，把腿间的背景白困在里面 → 变成一块白色实心块；
#   · 阈值再降到 204 以下，角色自己的轮廓会被当成可灌区，洪水直接灌进身体，
#     白毛边、麻布裙摆全部消失（实测角色近白 5218 → 381，断崖）。
NEAR_WHITE_MN = 216     # 三通道都 >= 此值才算「可能是背景」
NEAR_WHITE_SAT = 26     # 且饱和度低（排除淡黄/淡粉的高光）
EDGE_R = 2              # 软边带宽度（px）。边缘带内的像素才做反混合，内部的白一律保留

# 黑底专有：背景候选的亮度上限。实测黑底视频背景 RGB≈0~2、亮度中位数 1，
# 取 10 留出压缩噪声的余量；悟空靴子那种深灰亮度在 40~70，不会被误判。
DARK_BG_LUM = 10

# 「大面积纯白口袋」判据：被困在轮廓里的背景白
# 角色的白总有明暗过渡，不会成片是 mn≈248、sat≈4 的纯色；投影围出来的口袋会。
PURE_WHITE_MN = 240     # 极白
PURE_WHITE_SAT = 18     # 且几乎无色偏
PURE_WHITE_FRAC = 0.0025  # 连通块面积 >= 画布的 0.25% 才算「口袋」（640² 上是 1024px）


def extract(video: str, fps: float, tmp: str,
            t_from: float = 0.0, t_to: float = 0.0) -> list[str]:
    """抽帧。t_from/t_to 只截取动作区间（秒），0 表示不限制。"""
    out = os.path.join(tmp, 'f%04d.png')
    args = []
    if t_from > 0:
        args += ['-ss', f'{t_from:.3f}']
    if t_to > t_from > 0:
        args += ['-t', f'{t_to - t_from:.3f}']
    cmd = [FFMPEG, '-y', '-loglevel', 'error'] + args + ['-i', video,
           '-vf', f'fps={fps}', '-vsync', '0', out]
    subprocess.run(cmd, check=True)
    files = sorted(f for f in os.listdir(tmp) if f.endswith('.png'))
    return [os.path.join(tmp, f) for f in files]


def to_rgba(im: Image.Image, bg_mode: str = 'light') -> np.ndarray:
    """背景 → 透明。**按连通性判背景，不按颜色判。**

    老版本是「够白就是背景」：`alpha = (252 - max)/8`，只有一个 8 级斜坡。两个后果：

    1. **角色身上的白被抠穿。** 悟空靴口是白的、裙摆麻布是米白的，一亮就被判成背景，
       抠出一个个洞。洞的形状逐帧变，播起来就是用户说的「鞋子上有白色在闪」。
    2. **轮廓白边。** 244 以下一律 alpha=1，于是抗锯齿边缘那些被白底冲淡成浅灰的
       像素被整片留下来 —— 一圈浅色描边。

    新做法利用一个物理事实：**背景和画布边界连通，角色身上的白被墨线轮廓包住、不连通。**
    从四边灌进去能灌到的才是背景；灌不进去的白（靴口、麻布）留在角色里。

    边缘带再单独处理：那里的像素是「角色色 ↔ 背景色」的混合，色值不可信，但**邻近内部的
    角色色可信**。所以直接把边缘色换成邻近内部色，用混合比例反解出覆盖率 α：

        白底：C = α·F + (1-α)·255   →   α_c = (255 - C_c) / (255 - F_c)
        黑底：C = α·F + (1-α)·0     →   α_c = C_c / F_c           ← 纯除法，数值更稳

    这就是为什么黑底更省心：白底的公式里有个 255-F 做分母，角色色本身就接近白时
    （白毛边、米白麻布）分母趋零、α 完全不可信；黑底没有这个问题 —— 黑底最难的只是
    「角色身上的黑」，而悟空只有靴子那点深灰，实测亮度 40~70，和背景（0~2）差得很远。
    """
    rgb = np.asarray(im.convert('RGB'), dtype=np.float32)
    mn = rgb.min(axis=2)
    mx = rgb.max(axis=2)
    sat = mx - mn
    lum = rgb.mean(axis=2)

    if bg_mode == 'dark':
        # ① 背景候选：接近纯黑（实测背景 RGB≈0~2，取 10 留一点压缩噪声余量）
        cand = lum <= DARK_BG_LUM
    else:
        # ① 背景候选：中性、接近白
        cand = (mn >= NEAR_WHITE_MN) & (sat <= NEAR_WHITE_SAT)

    # ② 焊上轮廓的细断口，免得洪水漏进角色内部把该保留的部分啃空
    solid = close_gaps(~cand, 2)
    # ③ 从画布四边灌：灌得到 = 真背景
    bg = flood_from_border(~solid)
    chara = ~bg
    if chara.sum() < 50:                       # 整张几乎全背景：异常帧，原样返回不透明
        return np.dstack([rgb, np.full(mn.shape, 255.0)]).astype(np.uint8)

    # ③.5 白底专有的「大面积纯白口袋」清理
    #
    # 为什么需要：脚下那片地面投影（淡灰，没墨线保护）有时会在两腿之间围成一圈
    # **墙**，把腿间的背景白困住。连通性判据只认"连不连得到边界"，于是把这块白当成
    # 角色留了下来 —— 打包后就是两腿之间一块白色实心，循环播放时特别扎眼。
    #
    # 凭什么敢删：角色的白（靴口毛边、麻布裙摆）**永远有明暗过渡和阴影**，不会出现
    # 大片 sat≈0、min≈248 的纯色。实测这块口袋是 4800+px、值 246~248、饱和度 <8；
    # 而靴口毛边里满足"极白+无色偏"的部分只有几十 px、且碎成小片。
    #
    # 黑底不需要这一步：黑底没有地面投影，腿间的黑和外面的黑直接连通，洪水一次就走完了。
    if bg_mode == 'light':
        pure = chara & (mn >= PURE_WHITE_MN) & (sat <= PURE_WHITE_SAT)
        min_blob = max(400, int(mn.size * PURE_WHITE_FRAC))
        for blob in components(pure, min_size=min_blob):
            for y, x in blob:
                chara[y, x] = False            # 变回背景
        bg = ~chara

    # ④ 边缘带 = 轮廓往里 EDGE_R 像素（内部的白完全不在这一带里，所以不受影响）
    edge = chara & ~erode(chara, EDGE_R)

    out_rgb = rgb.copy()
    alpha = np.ones(mn.shape, dtype=np.float32)
    alpha[bg] = 0.0

    H, W = mn.shape
    for y, x in zip(*np.nonzero(edge)):
        y0, y1 = max(0, y - EDGE_R), min(H, y + EDGE_R + 1)
        x0, x1 = max(0, x - EDGE_R), min(W, x + EDGE_R + 1)
        inner = chara[y0:y1, x0:x1] & ~edge[y0:y1, x0:x1]
        if not inner.any():                    # 细长武器尖：附近没有可信内部色
            alpha[y, x] = 1.0
            continue
        f = rgb[y0:y1, x0:x1][inner].mean(axis=0)
        out_rgb[y, x] = f                     # 边缘色直接用角色色 → 白边/黑边就此消失

        if bg_mode == 'dark':
            # C = α·F（黑底），α = C/F。只信 F 不接近黑的通道。
            good = f > 25.0
            if not good.any():
                alpha[y, x] = 1.0
                continue
            a = rgb[y, x][good] / f[good]
            alpha[y, x] = float(np.clip(np.max(a), 0.0, 1.0))
        else:
            denom = 255.0 - f
            good = denom > 20.0               # 该通道离白够远，才有反解价值
            if not good.any():                # 内部本身也是白的（靴口）→ 整块保持不透明
                alpha[y, x] = 1.0
                continue
            a = (255.0 - rgb[y, x][good]) / denom[good]
            alpha[y, x] = float(np.clip(np.median(a), 0.0, 1.0))

    return np.dstack([out_rgb, np.clip(alpha * 255.0, 0, 255)]).astype(np.uint8)


def anchor(rgba: np.ndarray) -> tuple[float, int]:
    """返回 (底部区域水平重心 x, 脚底行 y)。找不到像素时返回画面中心。"""
    a = rgba[..., 3]
    rows = np.where(a.max(axis=1) > ALPHA_MIN)[0]
    if rows.size == 0:
        return rgba.shape[1] / 2.0, rgba.shape[0] - 1
    bottom = int(rows[-1])
    band_top = int(bottom - rgba.shape[0] * BOTTOM_BAND)
    band = a[max(0, band_top):bottom + 1, :]
    col = band.sum(axis=0).astype(np.float64)
    total = col.sum()
    if total <= 0:
        return rgba.shape[1] / 2.0, bottom
    cx = float((col * np.arange(col.size)).sum() / total)
    return cx, bottom


def span(rgba: np.ndarray) -> int:
    """alpha 最高行到最底行的像素跨度（含武器；仅用于估计统一缩放系数）。"""
    rows = np.where(rgba[..., 3].max(axis=1) > ALPHA_MIN)[0]
    return 0 if rows.size == 0 else int(rows[-1] - rows[0])


def scale_frame(rgba: np.ndarray, k: float) -> np.ndarray:
    """按**全局固定系数**缩放。绝不能按每帧自己的 bbox 缩放 —— 那样举武器时人会缩小。

    缩放走预乘 alpha（`resize_rgba_premultiplied`）：直接对 RGBA 做 LANCZOS 会让
    透明区的白色混进边缘，缩得越狠白圈越重，而且逐帧浓度不同 → 播放时白色闪烁。
    """
    if abs(k - 1.0) < 1e-6:
        return rgba
    img = Image.fromarray(rgba, 'RGBA')
    nw = max(1, int(round(img.width * k)))
    nh = max(1, int(round(img.height * k)))
    return np.asarray(resize_rgba_premultiplied(img, (nw, nh), Image.LANCZOS))


def place(rgba: np.ndarray, canvas: int, baseline: int) -> Image.Image:
    """按锚点裁出 canvas×canvas 窗口：脚底落在 bottom-baseline，底部区域重心落在中线。
    PIL 的 crop 允许越界，越界处自动填透明，所以武器出框也不会报错。"""
    cx, bottom = anchor(rgba)
    left = cx - canvas / 2.0
    top = bottom - (canvas - baseline)
    src = Image.fromarray(rgba, 'RGBA')
    return src.crop((int(round(left)), int(round(top)),
                     int(round(left)) + canvas, int(round(top)) + canvas))


META = """{{
  "ver": "1.0.27",
  "importer": "image",
  "imported": true,
  "uuid": "{uuid}",
  "files": [".json", ".png"],
  "subMetas": {{
    "{sid}": {{
      "importer": "texture",
      "uuid": "{uuid}@{sid}",
      "displayName": "{name}",
      "id": "{sid}",
      "name": "texture",
      "userData": {{
        "wrapModeS": "clamp-to-edge",
        "wrapModeT": "clamp-to-edge",
        "imageUuidOrDatabaseUri": "{uuid}",
        "isUuid": true,
        "visible": false,
        "minfilter": "linear",
        "magfilter": "linear",
        "mipfilter": "none",
        "anisotropy": 0
      }},
      "ver": "1.0.22",
      "imported": true,
      "files": [".json", ".png"],
      "subMetas": {{}},
      "userData": {{
        "type": "sprite-frame",
        "fixAlphaTransparencyArtifacts": true,
        "hasAlpha": true,
        "redirect": "{uuid}@6c48a",
        "borderTop": 0, "borderBottom": 0, "borderLeft": 0, "borderRight": 0,
        "offsetX": 0, "offsetY": 0,
        "trimX": 0, "trimY": 0,
        "width": {w}, "height": {h},
        "rawWidth": {w}, "rawHeight": {h},
        "trimType": "none",
        "packable": false,
        "isUuid": true
      }}
    }}
  }},
  "userData": {{}}
}}
"""


def write_meta(png: str, size: int) -> None:
    import uuid as _uuid
    base = os.path.basename(png)
    meta = META.format(uuid=str(_uuid.uuid4()), sid='6c48a', name=base[:-4], w=size, h=size)
    with open(png + '.meta', 'w', encoding='utf-8') as f:
        f.write(meta)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('video')
    ap.add_argument('--char', required=True, help='wukong / bajie / shaseng')
    ap.add_argument('--action', required=True, help='idle / walk / atk1 / hurt ...')
    ap.add_argument('--fps', type=float, default=12)
    ap.add_argument('--canvas', type=int, default=448)
    ap.add_argument('--body-h', type=int, default=218, help='目标画布里的角色跨度（px）')
    ap.add_argument('--src-h', type=int, default=0,
                    help='源视频里角色的像素跨度（头顶到脚底）。给了就用它算缩放，'
                         '**同一角色的所有动作必须传同一个值**，否则跨动作尺寸会不一致')
    ap.add_argument('--baseline', type=int, default=11, help='脚底距画布底部的像素')
    ap.add_argument('--out', default='assets/resources/art/frames')
    ap.add_argument('--keep', type=int, default=0, help='只保留前 N 帧（0=全部）')
    ap.add_argument('--from', dest='t_from', type=float, default=0.0, help='动作起始秒（截取区间）')
    ap.add_argument('--to', dest='t_to', type=float, default=0.0, help='动作结束秒')
    ap.add_argument('--drop-last', action='store_true',
                    help='丢掉末帧：循环动作（idle/walk）用，末帧≈首帧，留着会多停一帧')
    ap.add_argument('--no-meta', action='store_true')
    ap.add_argument('--bg', choices=['light', 'dark'], default='light',
                    help='视频背景：light=纯白底（默认） / dark=纯黑底。'
                         '黑底更省心：白底里「角色身上的白 vs 白色背景」是最难的歧义，'
                         '换黑底之后最难的只剩「角色身上的黑」，而这类素材里黑的地方很少。')
    args = ap.parse_args()

    os.makedirs(args.out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix='v2f_')
    try:
        files = extract(args.video, args.fps, tmp, args.t_from, args.t_to)
        if not files:
            print('没抽到帧，检查 fps 或视频路径', file=sys.stderr)
            return 1
        if args.keep > 0:
            files = files[:args.keep]
        if args.drop_last and len(files) > 2:
            files = files[:-1]

        heights, drifts, spans = [], [], []
        raw = [to_rgba(Image.open(f), args.bg) for f in files]

        # 一次算定缩放系数：全帧共用，绝不逐帧缩放
        spans = [span(r) for r in raw]
        src_h = args.src_h if args.src_h > 0 else float(np.median([s for s in spans if s > 0] or [1]))
        k = args.body_h / max(1.0, src_h)

        for i, rgba in enumerate(raw):
            rgba = scale_frame(rgba, k)
            cx, bottom = anchor(rgba)
            top_row = np.where(rgba[..., 3].max(axis=1) > ALPHA_MIN)[0]
            heights.append(bottom - int(top_row[0]) if top_row.size else 0)
            drifts.append(cx)
            img = place(rgba, args.canvas, args.baseline)
            name = f'{args.char}-{args.action}-{i:02d}.png'
            path = os.path.join(args.out, name)
            img.save(path, optimize=True)
            if not args.no_meta:
                write_meta(path, args.canvas)

        hs = np.array(heights, dtype=np.float64)
        ds = np.array(drifts, dtype=np.float64)
        sp = np.array([s for s in spans if s > 0], dtype=np.float64)
        jitter = (sp.max() - sp.min()) / max(1.0, sp.mean()) if sp.size else 0.0
        print(f'✅ {len(files)} 帧 → {args.out}/{args.char}-{args.action}-NN.png')
        rng = (f'{args.t_from:.2f}–{args.t_to:.2f}s' if args.t_to > args.t_from > 0
               else (f'{args.t_from:.2f}s 起' if args.t_from > 0 else '全段'))
        print(f'   画布 {args.canvas}×{args.canvas}　脚底基线 {args.baseline}px　抽帧 {args.fps}fps　区间 {rng}')
        print(f'   源跨度 {"(指定)" if args.src_h else "中位数"} {src_h:.0f}px → 缩放 {k:.4f}'
              f'　成片跨度 {hs.min():.0f}~{hs.max():.0f}px（目标 {args.body_h}）')
        print(f'   源视频尺寸抖动 {jitter * 100:.1f}%（缩放在此之前统一做掉，不随帧变化）')
        print(f'   对位前水平重心漂移 {ds.max()-ds.min():.1f}px（已逐帧吃掉）')
        if jitter > 0.08:
            print('   ⚠️ 源视频尺寸抖动超过 8%：模型有推拉/缩放漂移，这组帧仍会"忽大忽小"，'
                  '建议重出并加强"镜头固定、角色不缩放"', file=sys.stderr)
        if not args.src_h:
            print(f'   ⚠️ 没传 --src-h，缩放按本条视频的中位数算。'
                  f'同角色其它动作请补上 --src-h {src_h:.0f}，否则跨动作尺寸不一致', file=sys.stderr)
        return 0
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main())
