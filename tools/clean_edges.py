#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
序列帧「白边 / 脚下灰影」修复 —— **只改调色板索引，不动像素格式**。

── 为什么非要这么写 ──
这批帧是 `pack_frames.py` 出的 **P 模式（256 色）+ 单透明索引** PNG，全 326 帧合计 ~4.7MB。
第一版直接按 RGBA 修边再 `save()`，PIL 会写成 32 位 RGBA，体积立刻从 4.7MB 涨到 12MB ——
H5 上这是不能接受的。而且 P 模式本来就**表达不了半透明**，写软边也是白写。
所以这里全程在「索引空间」操作：只把某些像素的索引换成另一个调色板项（或换成透明索引），
调色板本身一个字节都不改，体积和原来完全一致。

── 白边是怎么来的 ──
`frames_from_video.py` 的白底抠图用的是 `alpha = clip((252-max(r,g,b))/8, 0, 1)`，
斜坡只有 8 级：亮度低于 244 的一律当成不透明前景。
而抗锯齿边缘像素正是「白底 + 角色色」的混合，亮度普遍在 190~244 —— 于是被原样留成
一圈**被白底冲淡的浅色边**，放到深色祭坛上就是角色外面套了个白圈。

── 脚下灰影是更大的那一坨 ──
白底棚拍的地面投影也被一起抠了进来：亮度 158~235、饱和度极低（实测 p50 = 9~17）、
贴着画面底部一条扁带。阈值只砍 244 以上，根本拦不住。实测 `bajie-atk2/atk3`、
`wukong-idle/walk/atk4` 共 112 帧中招，合计 6.8 万像素 —— 这才是「白边好多」的主体。

── 两道误伤护栏（都踩过） ──
① 八戒耙击、悟空挥棒自带**白色弧线**（一整片亮像素）。若只看「亮」，会把特效一起削掉。
   判据加一条：邻域亮像素占比 > 45% 就当特效，不动。
② 悟空的**米白衬裙**在腰下，一亮一窄，跟灰影长得像。靠两个量分开：
   饱和度（灰影 p50 = 9~17，衬裙 p50 = 45）+ 位置（灰影永远在画面下 14%）。
   搜索带一开始取「下 28%」时，衬裙被啃出一个洞 —— 这就是 SHADOW_BAND 定 0.86 的原因。

用法：
  python3 tools/clean_edges.py --report-shadow     # 只报告灰影命中，不改素材
  python3 tools/clean_edges.py --dry-run           # 出对比图，不改素材
  python3 tools/clean_edges.py                     # 就地修（自动备份到 tools/_backup_frames）
  python3 tools/clean_edges.py --restore           # 从备份还原
"""
from __future__ import annotations

import argparse
import os
import shutil
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FRAMES = os.path.join(ROOT, 'assets/resources/art/frames')
BACKUP = os.path.join(ROOT, 'tools/_backup_frames')

# ── 白边判据 ───────────────────────────────────────────────────────────
BRIGHT = 165          # 亮度高于此值算「亮像素」
WHITE_AREA = 0.45     # 邻域亮像素占比高于它 → 白色特效，不动
MARGIN = 14           # 轮廓像素比参考色亮出这么多才判定为白边
RA = 4                # 找参考色的搜索半径（px）

# ── 脚下灰影判据 ───────────────────────────────────────────────────────
SHADOW_LUM = 150      # 淡灰下限（再暗就是衣服）
SHADOW_LUM_HI = 246   # 淡灰上限（接近纯白的已被抠掉）
SHADOW_SAT = 30       # 饱和度上限（灰影 p50 = 9~17，米白衬裙 p50 = 45）
SHADOW_SAT_FLOOD = 40 # 洪水阶段放宽，吃掉灰影的渐变外沿
SHADOW_BAND = 0.86    # 只在画面下 14% 里找 —— 灰影永远贴地
SHADOW_MIN_SPAN = 0.16  # 某行淡灰跨度 ≥ 画布宽 16% 才算「一片」
SHADOW_MIN_CNT = 0.09   # 该行淡灰像素数 ≥ 画布宽 9%
SHADOW_RISE = 4       # 洪水最多比种子行再往上爬 4px


def lum(c) -> float:
    return (c[0] + c[1] + c[2]) / 3.0


def sat(c) -> int:
    return max(c) - min(c)


def pale(c, lim: int = SHADOW_SAT) -> bool:
    return SHADOW_LUM < lum(c) < SHADOW_LUM_HI and sat(c) < lim


def washy(c, lim: int = SHADOW_SAT) -> bool:
    """灰或近纯白、几乎无色偏。近白那类是抠图反混合的残渣（a 很小时 fg 被裁到 255）。"""
    l = lum(c)
    return (SHADOW_LUM < l < SHADOW_LUM_HI or l >= 240) and sat(c) < lim


class SkipFrame(Exception):
    """这帧不是调色板图，本工具不处理（例如 tangseng-pray.png 是单张 RGBA）"""


class Frame:
    """一帧的索引视图：所有编辑都落到 self.idx，最后按原调色板写回。"""

    def __init__(self, path: str):
        self.path = path
        self.im = Image.open(path)
        if self.im.mode != 'P':
            raise SkipFrame(self.im.mode)
        self.W, self.H = self.im.size
        self.pal = self.im.getpalette() or []
        t = self.im.info.get('transparency', 0)
        self.ti = t if isinstance(t, int) else 0          # 透明索引
        flat = list(self.im.tobytes())                     # P 模式：每字节一个索引
        self.idx = [flat[y * self.W:(y + 1) * self.W] for y in range(self.H)]
        self.col = [(self.pal[3 * i], self.pal[3 * i + 1], self.pal[3 * i + 2])
                    for i in range(len(self.pal) // 3)]

    def color(self, x: int, y: int):
        return self.col[self.idx[y][x]]

    def opaque(self, x: int, y: int) -> bool:
        return self.idx[y][x] != self.ti

    def clear(self, x: int, y: int) -> None:
        self.idx[y][x] = self.ti

    def save(self) -> None:
        flat = [v for row in self.idx for v in row]
        out = Image.new('P', (self.W, self.H))
        out.putpalette(self.pal)
        out.putdata(flat)
        out.save(self.path, optimize=True, transparency=self.ti)

    # ── 一步：抹脚下灰影 ────────────────────────────────────────────────
    def drop_shadow(self) -> int:
        W, H = self.W, self.H
        y0 = int(H * SHADOW_BAND)
        seeds: list[tuple[int, int]] = []
        for y in range(y0, H):
            xs = [x for x in range(W) if self.opaque(x, y) and pale(self.color(x, y))]
            if len(xs) >= max(6, W * SHADOW_MIN_CNT) and (xs[-1] - xs[0]) >= W * SHADOW_MIN_SPAN:
                seeds.extend((x, y) for x in xs)
        if not seeds:
            return 0

        kill = set(seeds)
        stack = list(seeds)
        top = min(y for _, y in seeds) - SHADOW_RISE
        while stack:
            x, y = stack.pop()
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    nx, ny = x + dx, y + dy
                    if (nx, ny) in kill or not (0 <= nx < W and top <= ny < H):
                        continue
                    if self.opaque(nx, ny) and pale(self.color(nx, ny), SHADOW_SAT_FLOOD):
                        kill.add((nx, ny))
                        stack.append((nx, ny))
        for x, y in kill:
            self.clear(x, y)
        return len(kill)

    # ── 二步：扫尾（孤立淡色小块）──────────────────────────────────────
    def drop_pale_blobs(self) -> int:
        W, H = self.W, self.H
        y0 = int(H * SHADOW_BAND)
        seen = [[False] * W for _ in range(H)]
        kill: list[tuple[int, int]] = []
        for sy in range(y0, H):
            for sx in range(W):
                if seen[sy][sx] or not self.opaque(sx, sy):
                    continue
                comp = [(sx, sy)]
                seen[sy][sx] = True
                pale_n = 0
                i = 0
                while i < len(comp):
                    x, y = comp[i]; i += 1
                    if washy(self.color(x, y)):
                        pale_n += 1
                    for dx in (-1, 0, 1):
                        for dy in (-1, 0, 1):
                            nx, ny = x + dx, y + dy
                            if 0 <= nx < W and 0 <= ny < H and not seen[ny][nx] and self.opaque(nx, ny):
                                seen[ny][nx] = True
                                comp.append((nx, ny))
                if len(comp) < 600 and pale_n >= len(comp) * 0.85:
                    kill.extend(comp)
        for x, y in kill:
            self.clear(x, y)
        return len(kill)

    # ── 二点五步：画布边缘的细长近白残条 ───────────────────────────────
    def drop_edge_lines(self) -> int:
        """抹掉贴着画布边缘的细白竖条/横条。

        是怎么来的：`pack_frames` 的裁切框按「所有帧的 alpha 并集」算，如果源视频里
        有一列没被抠干净的近白背景（亮度 242~245，正好落在 8 级斜坡之外），这一列会被
        裁进画布里、贴在左右边缘，**和人物完全不相连**。它只有 3~5px 宽、100+px 高，
        放大 2.47 倍后就是大厅里那道一闪一闪的白色竖虚线 —— 悟空 idle 有 14 帧中招。

        为什么要卡「贴着边缘」：八戒耙击、悟空挥棒的白色弧线也是细长近白，
        但它们横在中景（x≈80/392），不贴边。这条规则一个字都不会碰特效。
        """
        W, H = self.W, self.H
        seen = [[False] * W for _ in range(H)]
        kill: list[tuple[int, int]] = []
        for sy in range(H):
            for sx in range(W):
                if seen[sy][sx] or not self.opaque(sx, sy):
                    continue
                comp = [(sx, sy)]
                seen[sy][sx] = True
                i = 0
                while i < len(comp):
                    x, y = comp[i]; i += 1
                    for dx in (-1, 0, 1):
                        for dy in (-1, 0, 1):
                            nx, ny = x + dx, y + dy
                            if 0 <= nx < W and 0 <= ny < H and not seen[ny][nx] and self.opaque(nx, ny):
                                seen[ny][nx] = True
                                comp.append((nx, ny))
                xs = [p[0] for p in comp]; ys = [p[1] for p in comp]
                bw = max(xs) - min(xs) + 1
                bh = max(ys) - min(ys) + 1
                vertical = bh >= 3 * bw and (min(xs) <= 7 or max(xs) >= W - 8)
                horizontal = bw >= 3 * bh and (min(ys) <= 7 or max(ys) >= H - 8)
                if not (vertical or horizontal):
                    continue
                if len(comp) > 2000:                 # 太粗就不是「残条」了
                    continue
                washy_n = sum(1 for x, y in comp if washy(self.color(x, y), 20))
                if washy_n >= len(comp) * 0.7:
                    kill.extend(comp)
        for x, y in kill:
            self.clear(x, y)
        return len(kill)

    # ── 二点六步：边缘残留的零碎近白点 ─────────────────────────────────
    def drop_margin_specks(self, margin: int = 9) -> int:
        """`drop_edge_lines` 只清掉成条的；裁切框边缘还会剩几粒孤立的近白点
        （253,253,253 这种），放大后仍是一闪一闪的白点，看着像信号干扰。

        判据极窄：只有在**画布外圈 9px 内**、亮度 >225 且几乎无饱和、且所在连通块
        < 60 像素才删。人物的白衣服不会只有几十像素，金箍棒/锡杖也不是低饱和近白。
        """
        W, H = self.W, self.H
        seen = [[False] * W for _ in range(H)]
        kill: list[tuple[int, int]] = []
        for sy in range(H):
            for sx in range(W):
                if seen[sy][sx] or not self.opaque(sx, sy):
                    continue
                comp = [(sx, sy)]
                seen[sy][sx] = True
                i = 0
                while i < len(comp):
                    x, y = comp[i]; i += 1
                    for dx in (-1, 0, 1):
                        for dy in (-1, 0, 1):
                            nx, ny = x + dx, y + dy
                            if 0 <= nx < W and 0 <= ny < H and not seen[ny][nx] and self.opaque(nx, ny):
                                seen[ny][nx] = True
                                comp.append((nx, ny))
                if len(comp) >= 60:
                    continue
                if not all(min(x, W - 1 - x, y, H - 1 - y) < margin for x, y in comp):
                    continue
                near_white = sum(1 for x, y in comp
                                 if lum(self.color(x, y)) > 225 and sat(self.color(x, y)) < 22)
                if near_white >= len(comp) * 0.8:
                    kill.extend(comp)
        for x, y in kill:
            self.clear(x, y)
        return len(kill)

    # ── 三步：白边去污染 ───────────────────────────────────────────────
    def decontaminate(self) -> int:
        """把轮廓上「被白底冲淡」的像素，换成附近真正的内景颜色。

        只换索引、不碰 alpha —— 轮廓形状一个像素都不变，所以既不会削瘦人物，
        也不会把 P 模式写坏。参考色取「半径 RA 内、非轮廓、不亮」的像素的
        **加权众数调色板项**：直接落回已有颜色，不需要做最近色搜索。
        """
        W, H = self.W, self.H
        edge = []
        for y in range(H):
            for x in range(W):
                if not self.opaque(x, y):
                    continue
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = x + dx, y + dy
                    if not (0 <= nx < W and 0 <= ny < H) or not self.opaque(nx, ny):
                        edge.append((x, y))
                        break

        changed = 0
        for x, y in edge:
            ic = self.idx[y][x]
            cp = self.col[ic]
            lc = lum(cp)

            # 邻域亮像素占比高 → 白色特效（挥击弧线），放过
            bright_n = tot_n = 0
            for yy in range(max(0, y - 2), min(H, y + 3)):
                for xx in range(max(0, x - 2), min(W, x + 3)):
                    if not self.opaque(xx, yy):
                        continue
                    tot_n += 1
                    if lum(self.color(xx, yy)) > BRIGHT:
                        bright_n += 1
            if tot_n and bright_n / tot_n > WHITE_AREA:
                continue

            weight: dict[int, float] = {}
            for yy in range(max(0, y - RA), min(H, y + RA + 1)):
                for xx in range(max(0, x - RA), min(W, x + RA + 1)):
                    if (xx, yy) == (x, y) or not self.opaque(xx, yy):
                        continue
                    d2 = (xx - x) ** 2 + (yy - y) ** 2
                    if d2 > RA * RA:
                        continue
                    j = self.idx[yy][xx]
                    if lum(self.col[j]) > BRIGHT:      # 亮的不能当参考色
                        continue
                    weight[j] = weight.get(j, 0.0) + 1.0 / (1.0 + d2 ** 0.5)
            if not weight:
                continue                               # 细武器尖：没有可信参考色，原样保留

            ref = max(weight.items(), key=lambda kv: kv[1])[0]
            if ref == ic or lc - lum(self.col[ref]) <= MARGIN:
                continue
            self.idx[y][x] = ref
            changed += 1
        return changed


def sheet(path: str, scale: int = 3, bg=(18, 12, 10, 255)) -> Image.Image:
    im = Image.open(path).convert('RGBA')
    W, H = im.size
    canvas = Image.new('RGBA', (W, H), bg)
    return Image.alpha_composite(canvas, im).resize((W * scale, H * scale), Image.NEAREST).convert('RGB')


def run(fr: Frame) -> tuple[int, int, int, int, int]:
    s = fr.drop_shadow()
    b = fr.drop_pale_blobs()
    l = fr.drop_edge_lines()
    m = fr.drop_margin_specks()
    d = fr.decontaminate()
    return s, b, l, m, d


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true', help='只做对比图，不改素材')
    ap.add_argument('--restore', action='store_true', help='从备份还原')
    ap.add_argument('--only', default='', help='只处理文件名含此子串的帧')
    ap.add_argument('--compare', default='', help='输出这些前缀的前后对比图（逗号分隔）')
    ap.add_argument('--report-shadow', action='store_true', help='只报告灰影命中')
    args = ap.parse_args()

    if args.restore:
        if not os.path.isdir(BACKUP):
            print('没有备份，无法还原'); return 1
        n = 0
        for f in os.listdir(BACKUP):
            if f.endswith('.png'):
                shutil.copy2(os.path.join(BACKUP, f), os.path.join(FRAMES, f))
                n += 1
        print(f'已还原 {n} 张')
        return 0

    files = sorted(f for f in os.listdir(FRAMES) if f.endswith('.png'))
    if args.only:
        files = [f for f in files if args.only in f]
    if not files:
        print('没有匹配的帧'); return 1

    if args.report_shadow:
        hit = []
        for f in files:
            try:
                fr = Frame(os.path.join(FRAMES, f))
            except SkipFrame:
                continue
            n = fr.drop_shadow()          # 只在内存里，不 save
            if n:
                hit.append((n, f))
        hit.sort(reverse=True)
        print(f'{len(hit)} / {len(files)} 帧带脚下灰影，共 {sum(n for n, _ in hit)} 像素')
        for n, f in hit[:15]:
            print(f'  {f:28s} {n:6d}')
        return 0

    if not args.dry_run:
        os.makedirs(BACKUP, exist_ok=True)
        for f in files:
            b = os.path.join(BACKUP, f)
            if not os.path.exists(b):
                shutil.copy2(os.path.join(FRAMES, f), b)

    tot_s = tot_b = tot_l = tot_m = tot_d = 0
    shadowed, worst, lines = [], [], []
    skipped = []
    for f in files:
        p = os.path.join(FRAMES, f)
        try:
            fr = Frame(p)
        except SkipFrame as e:
            skipped.append((f, str(e)))
            continue
        s, b, l, m, d = run(fr)
        tot_s += s; tot_b += b; tot_l += l; tot_m += m; tot_d += d
        if l:
            lines.append((l, f))
        if s:
            shadowed.append((s, f))
        if d:
            worst.append((d, f))
        if not args.dry_run:
            fr.save()

    shadowed.sort(reverse=True); worst.sort(reverse=True)
    print(f'处理 {len(files)} 帧：')
    print(f'  抹掉脚下灰影 {tot_s} 像素（{len(shadowed)} 帧命中）+ 扫尾 {tot_b} 像素')
    print(f'  边缘白竖条 {tot_l} 像素（{len(lines)} 帧命中）+ 边缘白点 {tot_m} 像素')
    print(f'  白边去污染 {tot_d} 像素')
    if shadowed:
        print('  灰影最重的 5 帧：')
        for n, f in shadowed[:5]:
            print(f'    {f:28s} {n:6d}')
    print('  白边最重的 5 帧：')
    for n, f in worst[:5]:
        print(f'    {f:28s} {n:6d}')
    if skipped:
        print(f'  跳过 {len(skipped)} 张非调色板图：' + '、'.join(f for f, _ in skipped))

    if args.compare:
        for pre in args.compare.split(','):
            pre = pre.strip()
            cand = [f for f in files if f.startswith(pre)]
            if not cand:
                continue
            f0 = cand[len(cand) // 2]
            bp = os.path.join(BACKUP, f0)
            src = bp if os.path.exists(bp) else os.path.join(FRAMES, f0)
            if args.dry_run:
                fr = Frame(src); run(fr)
                tmp = os.path.join('/tmp', '_clean_' + f0)
                flat = [v for row in fr.idx for v in row]
                o = Image.new('P', (fr.W, fr.H)); o.putpalette(fr.pal); o.putdata(flat)
                o.save(tmp)
                after = sheet(tmp)
            else:
                after = sheet(os.path.join(FRAMES, f0))
            before = sheet(src)
            combo = Image.new('RGB', (before.width * 2 + 12, before.height), (0, 0, 0))
            combo.paste(before, (0, 0)); combo.paste(after, (before.width + 12, 0))
            outp = os.path.join(ROOT, f'修边对比-{pre}.png')
            combo.save(outp)
            print(f'  对比图（左=原 右=修后）→ {outp}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
