#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
产物新鲜度自检：源码改了，跑起来的是不是新代码？

为什么要这个：Cocos Creator 的脚本编译是**编辑器后台**干的，编辑器没重编的时候，
`.ts` 明明改了、预览里跑的还是旧逻辑 —— 现象是「我明明加了功能，点着却没反应」，
而且在编辑器里看资源管理器、看代码都完全正常，非常难自查。
这个坑已经踩过一次（大厅金环改转盘，用户点了没反应，实际是预览产物比源码旧 5 天）。

两道检查：
  ① mtime —— 最新源码 vs 最新预览 chunk / 各构建包，谁新；
  ② canary —— 拿几个「只有新版才有的标识符」去编译产物里找，
     源码有、产物没有 → 产物肯定是旧的（比分时间更硬，防止编辑器只重编了一半）。

用法：
  python3 tools/check_build_fresh.py
  python3 tools/check_build_fresh.py --canary LobbyRing.ts=nearestTarget
退出码 0 = 产物是新的，1 = 旧了（该重编 / 重新构建）。
"""
from __future__ import annotations

import argparse
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(ROOT, 'assets/scripts')
PREVIEW = os.path.join(ROOT, 'temp/programming/packer-driver/targets/preview')
BUILDS = ['build/web-desktop', 'build/web-mobile', 'build/wechatgame']
# 各平台的「入口文件」：web 是 index.html，微信小游戏是 game.js（没有 index.html）
ENTRIES = ['index.html', 'game.js']

# 默认 canary：源文件 = 只有「这一版」才有的标识符（改功能时顺手换一下）
DEFAULT_CANARY = {
    'ui/LobbyRing.ts': 'nearestTarget',   # 转盘角度状态机（自转版本里没有）
    'ui/LobbyView.ts': 'selectHero',      # 换人唯一入口
    'battle/PlayerAvatar.ts': 'placeArt',  # 位置写入收口
    # 换人时 crash 的修复：异步回调的存活判断收口到 `alive`，旧版是裸写 node.isValid
    'ui/LobbyHero.ts': 'nodeAlive',
    # 大厅/战场共用同一个横向收窄系数（旧版只有战场收窄，大厅等比 → 大厅里人胖 11%）
    'core/Characters.ts': 'ART_SLIM_X',
}


def newest_ts() -> tuple[float, str]:
    best, path = 0.0, ''
    for d, _, fs in os.walk(SCRIPTS):
        for f in fs:
            if not f.endswith('.ts'):
                continue
            p = os.path.join(d, f)
            m = os.path.getmtime(p)
            if m > best:
                best, path = m, p
    return best, path


def newest_chunk() -> tuple[float, str]:
    best, path = 0.0, ''
    for d, _, fs in os.walk(PREVIEW):
        for f in fs:
            if not f.endswith('.js'):
                continue
            p = os.path.join(d, f)
            m = os.path.getmtime(p)
            if m > best:
                best, path = m, p
    return best, path


def ts(t: float) -> str:
    return time.strftime('%m-%d %H:%M', time.localtime(t))


def all_preview_text() -> str:
    """预览产物全文拼一起 —— canary 在里面找得到就算编进去了"""
    buf: list[str] = []
    for d, _, fs in os.walk(PREVIEW):
        for f in fs:
            if f.endswith('.js'):
                try:
                    buf.append(open(os.path.join(d, f), encoding='utf-8', errors='ignore').read())
                except OSError:
                    pass
    return '\n'.join(buf)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--canary', action='append', default=[],
                    help='额外的 canary，格式 相对 assets/scripts 的路径=标识符')
    args = ap.parse_args()

    canary = dict(DEFAULT_CANARY)
    for item in args.canary:
        k, _, v = item.partition('=')
        canary[k] = v

    s_m, s_p = newest_ts()
    c_m, c_p = newest_chunk()

    print('── 预览产物 ──')
    print(f'  最新源码    {ts(s_m)}  {os.path.relpath(s_p, ROOT)}')
    print(f'  最新 chunk  {ts(c_m)}  {os.path.relpath(c_p, ROOT) if c_p else "(无)"}')
    lag = (s_m - c_m) / 60
    stale_mtime = s_m > c_m
    print(f'  {"⛔ 源码比产物新 %.0f 分钟" % lag if stale_mtime else "✅ 产物比源码新"}')

    print('\n── 构建包 ──')
    for b in BUILDS:
        idx = ''
        for e in ENTRIES:
            p = os.path.join(ROOT, b, e)
            if os.path.exists(p):
                idx = p
                break
        if not idx:
            print(f'  {b:22s} (无入口文件)')
            continue
        m = os.path.getmtime(idx)
        flag = '⛔ 旧' if m < s_m else '✅'
        print(f'  {b:22s} {ts(m)}  {os.path.basename(idx):10s} {flag}')

    print('\n── canary（只有新版才有的标识符）──')
    blob = all_preview_text()
    src_blob = ''
    for d, _, fs in os.walk(SCRIPTS):
        for f in fs:
            if f.endswith('.ts'):
                src_blob += open(os.path.join(d, f), encoding='utf-8', errors='ignore').read()
    missing: list[str] = []
    for rel, token in canary.items():
        in_src = token in src_blob
        in_out = token in blob
        if not in_src:
            print(f'  {rel:26s} `{token}`  源码里都没有（canary 该换了）—')
            continue
        ok = in_src and in_out
        print(f'  {rel:26s} `{token}`  {"✅" if ok else "⛔ 产物里找不到"}')
        if not ok:
            missing.append(rel)

    print()
    if stale_mtime or missing:
        print('结论：跑起来的不是新代码。')
        if missing:
            print('  重开一次 Cocos Creator（或 开发者 → 重新编译脚本）让它重编，')
        print('  再把 platform 重新 Build 一次；纯预览只要重编就能生效。')
        return 1
    print('结论：产物是新的，可以放心预览。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
