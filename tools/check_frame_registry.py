#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
注册表 ↔ 磁盘帧 对账。

`assets/scripts/core/Characters.ts` 里每条 `Clip` 都写死了 seq / count / w / h。
这四样任何一个和磁盘上的 PNG 对不上，运行时就是「缺帧 → 一直停在第 0 帧」或者
「画布尺寸套错 → 人物被拉扁」，而在编辑器里看资源管理器是完全看不出来的。
所以每次加完素材都跑一遍这个脚本。

用法：
  python3 tools/check_frame_registry.py
退出码 0 = 全对，1 = 有偏差（逐条列出来）。
"""
from __future__ import annotations

import glob
import os
import re
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REG = os.path.join(ROOT, 'assets/scripts/core/Characters.ts')
FRAMES = os.path.join(ROOT, 'assets/resources/art/frames')

# Clip 字面量：{ seq: 'idle', count: 23, w: 161, h: 180, pad: 8, ... }
CLIP_RE = re.compile(
    r"seq:\s*'([\w]+)'\s*,\s*count:\s*(\d+)\s*,\s*w:\s*(\d+)\s*,\s*h:\s*(\d+)")
ID_RE = re.compile(r"id:\s*'(\w+)'")


def parse() -> list[tuple[str, str, int, int, int]]:
    """按出现顺序解析出 [(charId, seq, count, w, h), ...]"""
    out: list[tuple[str, str, int, int, int]] = []
    cur = None
    for line in open(REG, encoding='utf-8'):
        m = ID_RE.search(line)
        if m:
            cur = m.group(1)
        for c in CLIP_RE.finditer(line):
            if cur is None:
                continue
            out.append((cur, c.group(1), int(c.group(2)), int(c.group(3)), int(c.group(4))))
    return out


def main() -> int:
    clips = parse()
    if not clips:
        print('没从注册表里解析出任何 Clip，检查正则是否过期', file=sys.stderr)
        return 1

    bad = 0
    print(f'{"角色":10s}{"序列":7s}{"帧数":>6s}{"画布":>12s}  结论')
    for cid, seq, count, w, h in clips:
        files = sorted(glob.glob(os.path.join(FRAMES, f'{cid}-{seq}-*.png')))
        note = []
        if len(files) != count:
            note.append(f'磁盘 {len(files)} 帧 ≠ 注册表 {count}')
        # 编号必须连续 00..count-1，缺一个就是播放时卡帧
        want = {f'{cid}-{seq}-{i:02d}.png' for i in range(count)}
        have = {os.path.basename(p) for p in files}
        missing = sorted(want - have)
        if missing:
            note.append('缺 ' + ','.join(missing[:4]) + ('…' if len(missing) > 4 else ''))
        # 画布尺寸：w/h 写 0 的是 trim 帧，跳过比对（唐僧那套由 Cocos 裁）
        size = 'trim' if w == 0 else f'{w}×{h}'
        if w > 0:
            for p in files:
                with Image.open(p) as im:
                    if im.size != (w, h):
                        note.append(f'{os.path.basename(p)} 实际 {im.size[0]}×{im.size[1]}')
                        break
        ok = not note
        bad += 0 if ok else 1
        print(f'{cid:10s}{seq:7s}{count:>6d}{size:>12s}  ' + ('✅' if ok else '❌ ' + '; '.join(note)))

    total = sum(c[2] for c in clips)
    allpng = len(glob.glob(os.path.join(FRAMES, '*.png')))
    print(f'\n注册表合计 {total} 帧；frames 目录共 {allpng} 张 png')
    if bad:
        print(f'❌ {bad} 个片段对不上', file=sys.stderr)
        return 1
    print('✅ 全部对齐')
    return 0


if __name__ == '__main__':
    sys.exit(main())
