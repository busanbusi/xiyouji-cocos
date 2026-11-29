#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""序列帧管线共用的小工具：预乘缩放 + 形态学 + 边界洪水。

这里的两个函数各自修一个具体的老 bug，注释里写清了「不这么写会怎样」。

────────────────────────────────────────────────────────────────────
1. resize_rgba_premultiplied —— 为什么要预乘
────────────────────────────────────────────────────────────────────
抠完图的 RGBA 里，透明像素的 RGB 往往还是**白的**（255,255,255）。直接
`Image.resize` 做 LANCZOS，是**四个通道各自独立**插值的 —— RGB 通道完全不知道
alpha 的存在，于是那些"看不见的白色"会被混进边缘像素里：

    边缘一个 50% 覆盖的像素，正确颜色应该是 (角色色 + 白) / 2 再按 α 反算，
    但直接插值的结果是 (角色色 + 255) / 2，等于凭空多掺了一半白。

缩得越狠、透明区离边缘越近，白圈越明显 —— 而且每帧角色位移不同，白圈浓度也跟着
变，播起来就是**逐帧白色闪烁**。这就是悟空头发和靴口那圈白的来源。

预乘的做法：先把 RGB 乘上 α 再插值（此时透明像素的 RGB 已经是 0，不参与混色），
插完再除回去。这样边缘色只由真正有覆盖的像素决定。

────────────────────────────────────────────────────────────────────
2. flood_from_border —— 为什么"连通性"比"颜色"可靠
────────────────────────────────────────────────────────────────────
白底棚拍的抠图，如果只看"这个像素够不够白"，就会把**角色自己身上的白**也抠掉：
悟空的靴口是白的、裙摆的麻布是米白的，一亮就被判成背景，抠出一个个洞。洞的形状
随帧变，播起来就是"鞋子上有白色在闪"。

但物理上有个铁律：**背景和画布边界是连通的，角色身上的白被墨线轮廓包住，不连通。**
所以从画布四边往里灌，能灌到的才是背景；灌不进去的白（靴口、裙摆）留在角色里。

一个必须处理的坑：轮廓可能有 1~2px 的断口，灌的时候会漏进去把内部啃空。
所以灌之前先对"非背景候选"做一次闭运算（先膨胀后腐蚀），把细断口焊上。
"""

from __future__ import annotations

from collections import deque

import numpy as np
from PIL import Image


def resize_channel(arr: np.ndarray, size: tuple[int, int], resample) -> np.ndarray:
    """单通道 float32 缩放。用 PIL 的 'F' 模式，避免 8bit 量化损失（低 α 时很致命）。"""
    im = Image.fromarray(arr.astype(np.float32), mode='F')
    return np.asarray(im.resize(size, resample), dtype=np.float32)


def resize_rgba_premultiplied(img: Image.Image, size: tuple[int, int],
                              resample=Image.LANCZOS) -> Image.Image:
    """按预乘 alpha 缩放 RGBA，消除"透明区的白色渗进边缘"。

    size = (宽, 高) 目标尺寸。
    """
    a = np.asarray(img.convert('RGBA'), dtype=np.float32)
    rgb = a[:, :, :3]
    al = a[:, :, 3] / 255.0
    pm = rgb * al[:, :, None]              # 预乘：透明处 RGB → 0

    chans = [resize_channel(pm[:, :, c], size, resample) for c in range(3)]
    ala = np.clip(resize_channel(al, size, resample), 0.0, 1.0)

    safe = np.maximum(ala, 1e-4)[:, :, None]
    rgb2 = np.clip(np.dstack(chans) / safe, 0.0, 255.0)      # 反预乘
    out = np.dstack([rgb2, ala * 255.0])
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), 'RGBA')


def _roll_neighbors(mask: np.ndarray) -> np.ndarray:
    """8 邻域里只要有一个 True，结果就是 True（一轮膨胀）。边界外按 False 处理。"""
    n = mask.copy()
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx == 0 and dy == 0:
                continue
            n |= np.roll(np.roll(mask, dy, axis=0), dx, axis=1)
    return n


def dilate(mask: np.ndarray, r: int = 1) -> np.ndarray:
    for _ in range(r):
        mask = _roll_neighbors(mask)
    return mask


def erode(mask: np.ndarray, r: int = 1) -> np.ndarray:
    """腐蚀 = 对背景做膨胀再取反。比逐邻居取与更快，也避免边界符号的坑。"""
    for _ in range(r):
        mask = ~_roll_neighbors(~mask)
    return mask


def close_gaps(mask: np.ndarray, r: int = 2) -> np.ndarray:
    """闭运算：先膨胀再腐蚀，焊上细断口但基本不改外轮廓大小。"""
    return erode(dilate(mask, r), r)


def flood_from_border(passable: np.ndarray) -> np.ndarray:
    """在 passable=True 的区域里，从画布四边向内 4 邻域洪水，返回被灌到的位置。"""
    H, W = passable.shape
    seen = np.zeros((H, W), bool)
    dq: deque[tuple[int, int]] = deque()

    for x in range(W):
        for y in (0, H - 1):
            if passable[y, x] and not seen[y, x]:
                seen[y, x] = True
                dq.append((y, x))
    for y in range(H):
        for x in (0, W - 1):
            if passable[y, x] and not seen[y, x]:
                seen[y, x] = True
                dq.append((y, x))

    while dq:
        y, x = dq.popleft()
        if y > 0 and passable[y - 1, x] and not seen[y - 1, x]:
            seen[y - 1, x] = True; dq.append((y - 1, x))
        if y + 1 < H and passable[y + 1, x] and not seen[y + 1, x]:
            seen[y + 1, x] = True; dq.append((y + 1, x))
        if x > 0 and passable[y, x - 1] and not seen[y, x - 1]:
            seen[y, x - 1] = True; dq.append((y, x - 1))
        if x + 1 < W and passable[y, x + 1] and not seen[y, x + 1]:
            seen[y, x + 1] = True; dq.append((y, x + 1))
    return seen


def components(mask: np.ndarray, min_size: int = 1) -> list[list[tuple[int, int]]]:
    """4 邻域连通块。返回每个块的像素坐标列表，只返回像素数 >= min_size 的。"""
    H, W = mask.shape
    seen = np.zeros((H, W), bool)
    out: list[list[tuple[int, int]]] = []
    ys, xs = np.nonzero(mask)
    for sy, sx in zip(ys, xs):
        if seen[sy, sx]:
            continue
        seen[sy, sx] = True
        dq = deque([(int(sy), int(sx))])
        pix = []
        while dq:
            y, x = dq.popleft()
            pix.append((y, x))
            if y > 0 and mask[y - 1, x] and not seen[y - 1, x]:
                seen[y - 1, x] = True; dq.append((y - 1, x))
            if y + 1 < H and mask[y + 1, x] and not seen[y + 1, x]:
                seen[y + 1, x] = True; dq.append((y + 1, x))
            if x > 0 and mask[y, x - 1] and not seen[y, x - 1]:
                seen[y, x - 1] = True; dq.append((y, x - 1))
            if x + 1 < W and mask[y, x + 1] and not seen[y, x + 1]:
                seen[y, x + 1] = True; dq.append((y, x + 1))
        if len(pix) >= min_size:
            out.append(pix)
    return out


def nearest_color_from(rgb: np.ndarray, source: np.ndarray, radius: int = 4) -> np.ndarray:
    """把 `source` 区域的像素色扩散到 `source` 以外（就近取值）。

    用途：抠完图后，让**透明像素的 RGB 也填上相邻角色的颜色**（alpha bleed）。
    有了它，哪怕将来有人忘了用预乘缩放，也不会再出现白边 —— 因为透明区里根本没有白。
    """
    H, W = source.shape
    col = rgb.astype(np.float32).copy()
    filled = source.copy()
    # 逐轮向外扩散，每轮吃掉一圈；轮数上限防止全空输入死循环
    for _ in range(max(H, W)):
        if filled.all():
            break
        grew = False
        # 四个方向 + 对角，一次性算出"邻居里已填充的均值"
        acc = np.zeros_like(col)
        cnt = np.zeros((H, W), np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dx == 0 and dy == 0:
                    continue
                sf = np.roll(np.roll(filled, dy, axis=0), dx, axis=1)
                sc = np.roll(np.roll(col, dy, axis=0), dx, axis=1)
                acc += sc * sf[:, :, None]
                cnt += sf.astype(np.float32)
        can = (~filled) & (cnt > 0)
        if not can.any():
            break
        col[can] = acc[can] / cnt[can][:, None]
        filled |= can
        grew = True
        if not grew:
            break
    return np.clip(col, 0, 255)
