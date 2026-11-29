#!/usr/bin/env python3
"""帧序列「脚底锚定」对齐工具 —— 修掉循环播放时人物上下跳的那一下。

## 这工具解决什么

AI 生成的视频里，镜机不是完全锁死的：同一段 idle，前半段人物可能整体偏低 4px、
后半段整体偏高 4px。抽成帧之后，每一帧都被 `pack_frames` 按「所有帧 alpha 并集」
套进同一个画布 —— 画布是对的（帧间没有相对错位），但**人物在画布里的位置**继承了
源视频的漂移。

于是循环播放时：第 22 帧（头顶在行 7）跳回第 0 帧（头顶在行 11），人物"咯噔"往下
掉 4px，大厅里放大 2.47 倍就是 10px 的跳。用户说的"悟空的各帧间有明显偏移"就是它。

## 怎么判定「是平移漂移」而不是「真在动」

关键看**轮廓高**：

    整段平移 → 头顶行变、脚底行跟着变、但「脚底 - 头顶」不变
    真在动   → 蹲下/起跳时轮廓高本身就在变

实测悟空 idle 23 帧：头顶 7~11、脚底 166~170、轮廓高 159~161（只抖 2px）
→ 头脚同步移动、身高不变 → 是平移，不是动作。修。

实测八戒 idle 23 帧：头顶 2~7、脚底 163~164、轮廓高 158~163（抖 5px）
→ 脚基本钉住、只有上半身在动 → 那是走路/扭身，不该硬拉。跳过。
   （顺带说明：这段素材本就是走路循环，见 README 里 `bajie-idle` 的说明）

## 为什么锚脚底而不是锚轮廓中心

idle 的物理事实是**脚踩在地上不动，身体上下呼吸**。锚脚底 = 保留呼吸、杀掉漂移，
观感正确。锚轮廓中心会把呼吸也一起抹平，人物变成一尊滑动的雕像。

## 用法

    python3 tools/align_frames.py                 # 只报告，不改素材
    python3 tools/align_frames.py --apply         # 落盘（只处理 idle 序列）
    python3 tools/align_frames.py --apply --all   # 连非 idle 序列也处理（需平移判据通过）
    python3 tools/align_frames.py --seq wukong-idle --apply

注意顺序：**先 clean_edges.py 再 align_frames.py**。
clean_edges 会从 `tools/_backup_frames` 覆盖还原，一旦 --restore 就会把对齐结果冲掉，
还原后必须重跑两者。
"""

from __future__ import annotations

import argparse
import os
import re
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FRAMES = os.path.join(ROOT, 'assets/resources/art/frames')

# ── 判据 ───────────────────────────────────────────────────────────────
# 轮廓高的允许抖动。超过它说明有真正的肢体动作（蹲、跳、挥），不是纯平移。
MAX_H_SPREAD = 6
# 脚底行至少差这么多像素才算「有漂移要修」。1px 属于亚像素抖动，修了反而加噪。
MIN_DRIFT = 2
# 目标地面线取「整段最靠下的脚底」，向下平移永不裁切（画布下方还有 PACKED_PAD 的余量）。
# 若某帧需要的位移超过可用行数，会夹住并在报告里标裁切。


def lum(c) -> float:
    return (c[0] + c[1] + c[2]) / 3.0


def frame_stats(path: str):
    """返回 (top, bottom, height, cx)，都是不透明像素的统计。全透明返回 None。"""
    im = Image.open(path)
    if im.mode != 'P':
        return None
    W, H = im.size
    t = im.info.get('transparency', 0)
    ti = t if isinstance(t, int) else 0
    flat = list(im.tobytes())
    top = bot = None
    xs: list[int] = []
    for y in range(H):
        row = flat[y * W:(y + 1) * W]
        idxs = [x for x, i in enumerate(row) if i != ti]
        if idxs:
            if top is None:
                top = y
            bot = y
            xs.extend(idxs)
    if top is None:
        return None
    return top, bot, bot - top + 1, sum(xs) / len(xs)


_seq_re = re.compile(r'^(.*)-(\d+)\.png$')


def group_sequences(files: list[str]) -> dict[str, list[tuple[int, str]]]:
    """把 `wukong-idle-07.png` 归到 `wukong-idle` 序列。按帧号排序。"""
    out: dict[str, list[tuple[int, str]]] = {}
    for f in files:
        m = _seq_re.match(f)
        if not m:
            continue
        out.setdefault(m.group(1), []).append((int(m.group(2)), f))
    for v in out.values():
        v.sort()
    return out


def shift_rows(path: str, dy: int) -> tuple[int, int]:
    """整幅画面上下平移 dy 行（正数=向下）。返回 (实际位移, 真正被裁掉的不透明行数)。

    只做行重排 + 用透明索引填空，不碰调色板、不改画布尺寸 —— 所以
    check_frame_registry.py 里 w/h 全部照旧对齐。

    clipped 只统计「被挤出画布且那一行本来有内容」的行数。单纯丢掉几行全透明的
    边距不算裁切 —— 早先版本把空行也算进去，白报了 51 行，害我以为丢了素材。
    """
    im = Image.open(path)
    W, H = im.size
    pal = im.getpalette() or []
    t = im.info.get('transparency', 0)
    ti = t if isinstance(t, int) else 0
    flat = list(im.tobytes())
    rows = [flat[y * W:(y + 1) * W] for y in range(H)]

    def opaque_in(row: list[int]) -> bool:
        return any(v != ti for v in row)

    clipped = 0
    if dy > 0:                                  # 向下：底部溢出
        d = min(dy, H)
        clipped = sum(1 for r in rows[H - d:] if opaque_in(r))
        new = [[ti] * W for _ in range(d)] + rows[:max(0, H - d)]
    elif dy < 0:                                # 向上：顶部溢出
        k = min(-dy, H)
        clipped = sum(1 for r in rows[:k] if opaque_in(r))
        new = rows[k:] + [[ti] * W for _ in range(k)]
    else:
        return 0, 0

    new = new[:H]
    o = Image.new('P', (W, H))
    o.putpalette(pal)
    o.putdata([v for r in new for v in r])
    if 'transparency' in im.info:
        o.info['transparency'] = ti
    o.save(path, optimize=True)
    return dy, clipped


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--apply', action='store_true', help='真正写盘（默认只报告）')
    ap.add_argument('--all', action='store_true', help='连非 idle 序列也处理')
    ap.add_argument('--seq', default='', help='只处理这个序列前缀')
    ap.add_argument('--force', action='store_true', help='跳过「轮廓高抖动」护栏')
    args = ap.parse_args()

    if not os.path.isdir(FRAMES):
        print(f'找不到帧目录：{FRAMES}')
        return 1

    files = sorted(f for f in os.listdir(FRAMES) if f.endswith('.png'))
    seqs = group_sequences(files)
    if args.seq:
        seqs = {k: v for k, v in seqs.items() if k == args.seq}
        if not seqs:
            print(f'没有序列匹配 {args.seq}')
            return 1

    touched = 0
    for name in sorted(seqs):
        items = seqs[name]
        if len(items) < 3:
            continue
        stats = []
        for _, f in items:
            s = frame_stats(os.path.join(FRAMES, f))
            if s:
                stats.append((f, s))
        if len(stats) < 3:
            continue

        tops = [s[0] for _, s in stats]
        bots = [s[1] for _, s in stats]
        hs = [s[2] for _, s in stats]
        cxs = [s[3] for _, s in stats]

        h_spread = max(hs) - min(hs)
        bot_spread = max(bots) - min(bots)
        cx_spread = max(cxs) - min(cxs)
        is_idle = name.endswith('-idle')

        if is_idle:
            eligible = True
            why = 'idle：脚必须钉地，直接锚'
        elif args.force:
            eligible = True
            why = '--force 强制'
        elif h_spread <= MAX_H_SPREAD and bot_spread >= MIN_DRIFT:
            eligible = True
            why = f'平移判据通过（轮廓高抖 {h_spread}px、脚底漂 {bot_spread}px）'
        else:
            eligible = False
            why = f'不处理（轮廓高抖 {h_spread}px > {MAX_H_SPREAD} 或脚底漂 {bot_spread}px < {MIN_DRIFT}）'

        if not args.all and not is_idle and not args.force:
            eligible = False
            why = '非 idle 序列，需 --all'

        print(f'== {name}  ({len(stats)} 帧) ==')
        print(f'   头顶 {min(tops):3d}~{max(tops):3d}  脚底 {min(bots):3d}~{max(bots):3d}  '
              f'轮廓高 {min(hs):3d}~{max(hs):3d}  重心x 漂 {cx_spread:.1f}px')
        print(f'   → {why}')

        if not eligible:
            print()
            continue
        if bot_spread < MIN_DRIFT:
            print(f'   → 脚底已经很稳（只差 {bot_spread}px），无需对齐')
            print()
            continue

        ground = max(bots)
        H = Image.open(os.path.join(FRAMES, stats[0][0])).size[1]
        moves = []
        for f, (top, bot, h, cx) in stats:
            moves.append((f, ground - bot))
        need = [d for _, d in moves]
        print(f'   地面线取行 {ground}（画布高 {H}），逐帧位移 {min(need)}~{max(need)}px')
        if max(need) > H - ground:
            print(f'   ⚠ 最大下移 {max(need)}px 超过下方余量 {H - ground}px，会被夹住')

        if args.apply:
            tot_clip = 0
            for f, d in moves:
                if d == 0:
                    continue
                _, clip = shift_rows(os.path.join(FRAMES, f), d)
                tot_clip += clip
            print(f'   已写盘：{sum(1 for _, d in moves if d)} 帧被移动'
                  + (f'，裁切 {tot_clip} 行' if tot_clip else ''))
            touched += 1

            # 复核
            after = [frame_stats(os.path.join(FRAMES, f)) for f, _ in moves]
            ab = [a[1] for a in after if a]
            print(f'   复核：脚底 {min(ab)}~{max(ab)}（跨度 {max(ab) - min(ab)}px）')
        print()

    if args.apply:
        print(f'完成，{touched} 个序列已对齐。')
        print('下一步：在 Cocos Creator 里重新打开工程让资源刷新，'
              '再跑 python3 tools/check_build_fresh.py 确认产物是新的。')
    else:
        print('（只报告，未改素材。加 --apply 落盘）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
