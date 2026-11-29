#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
关卡数据同步自检：管理台配的场地，游戏里跑的是不是同一份？

为什么要这个：
  关卡搭建平台（http://localhost:7458）写的是 assets/resources/levels/ch1.json，
  而游戏运行时只认这份数据 —— 但只要它**没被打进构建包**，LevelStore 就会
  `failed = true` 然后**静默退回** assets/resources/config/terrain.json 的旧模板地形
  （见 LevelStore.ensure / use 的注释）。

  这时候现象极其迷惑：管理台里门和梯子摆得好好的，游戏里却是另一套场地，
  而且在编辑器里看资源管理器、看 JSON 都完全正常 —— 因为两边读的根本不是同一份数据。
  这个坑已经踩过一次（构建 11-18，关卡 11-21，晚了 3 天）。

三道检查：
  ① 打包 —— 每个 build 的 resources bundle 索引里有没有 levels/<章>；
  ② 时序 —— 源 ch1.json 的 mtime 比构建产物新，就说明这次构建没带上它；
  ③ 覆盖 —— 第 N 难没有独立关卡时，LevelStore 会按 (N-1)%关卡数 循环借场景，
     借来的场地和这一难的剧情对不上（第 5~9 难都在借第 1~4 难）。

用法：
  python3 tools/check_level_sync.py
  python3 tools/check_level_sync.py --chapter ch1 --trials 1-9
"""

import argparse
import json
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LEVELS_DIR = os.path.join(ROOT, "assets", "resources", "levels")
BUILD_DIR = os.path.join(ROOT, "build")


def mtime(path):
    try:
        return os.path.getmtime(path)
    except OSError:
        return None


def fmt_time(ts):
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(ts)) if ts else "—"


def bundle_paths(config_file):
    """把 resources bundle 的 uuid→path 索引拍平成 ['levels/ch1', 'config/terrain', ...]"""
    try:
        with open(config_file, "r", encoding="utf-8") as f:
            doc = json.load(f)
    except Exception as e:
        return None, str(e)
    out = []
    for v in (doc.get("paths") or {}).values():
        if isinstance(v, list):
            # 末位是导入类型（数字/字符串），去掉才是真实路径
            out.append("/".join(str(x) for x in v[:-1]) if len(v) > 1 else str(v[0]))
        else:
            out.append(str(v))
    return out, None


def level_chapters(chapter):
    """读源章包，返回里面各关的 chapter 号（= 第几难）"""
    file = os.path.join(LEVELS_DIR, chapter + ".json")
    if not os.path.exists(file):
        return None, None
    try:
        with open(file, "r", encoding="utf-8") as f:
            doc = json.load(f)
    except Exception as e:
        return None, str(e)
    lv = doc.get("levels") or []
    return [int(l.get("chapter") or 0) for l in lv], doc


def parse_range(text):
    if "-" in text:
        a, b = text.split("-", 1)
        return list(range(int(a), int(b) + 1))
    return [int(x) for x in text.split(",") if x.strip()]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--chapter", default="ch1")
    ap.add_argument("--trials", default="1-9", help="要检查覆盖的难号范围，如 1-9")
    args = ap.parse_args()

    problems = []
    warnings = []

    print("")
    print("关卡数据同步自检")
    print("=" * 64)

    # ---------- 源 ----------
    src = os.path.join(LEVELS_DIR, args.chapter + ".json")
    src_t = mtime(src)
    chapters, doc = level_chapters(args.chapter)
    print("\n① 源章包")
    if chapters is None:
        print(f"   ✗ {os.path.relpath(src, ROOT)} 读不到：{doc}")
        problems.append("源章包缺失")
        chapters = []
    else:
        lv = doc.get("levels") or []
        print(f"   {os.path.relpath(src, ROOT)}  {fmt_time(src_t)}  {len(lv)} 关")
        print(f"   覆盖的难号：{sorted(chapters) or '（空）'}")
        for l in lv:
            rooms = sum(int(x.get("count") or 0) for x in (l.get("layers") or []))
            stairs = len(l.get("stairs") or [])
            flag = ""
            # LevelStore.use 的几何体检：房间>=2、梯>=1、楼层线>=3
            if rooms < 2 or stairs < 1 or len(l.get("layers") or []) < 1:
                flag = "  ⚠ 几何不完整（游戏会退回 terrain.json）"
                warnings.append(f"{l.get('id')} 几何不完整")
            print(f"     · {l.get('id'):8s} 第{l.get('chapter')}难  rooms={rooms:2d} stairs={stairs}{flag}")

    # ---------- 构建包 ----------
    print("\n② 构建产物里有没有这份关卡")
    builds = []
    if os.path.isdir(BUILD_DIR):
        for name in sorted(os.listdir(BUILD_DIR)):
            cfg = os.path.join(BUILD_DIR, name, "assets", "resources", "config.json")
            if os.path.exists(cfg):
                builds.append((name, cfg))
    if not builds:
        print("   （没有找到任何构建产物）")
        warnings.append("没有构建产物")
    for name, cfg in builds:
        paths, err = bundle_paths(cfg)
        bt = mtime(cfg)
        if paths is None:
            print(f"   ✗ {name}: 索引解析失败 {err}")
            problems.append(f"{name} 索引损坏")
            continue
        hit = [p for p in paths if p.startswith("levels/")]
        want = "levels/" + args.chapter
        has = any(p == want for p in hit)
        newer = "，但源比它新 %.1f 天" % ((src_t - bt) / 86400.0) if src_t and bt and src_t > bt else ""
        if has:
            print(f"   ✓ {name:14s} {fmt_time(bt)}  已含 {want}{newer}")
            if newer:
                problems.append(f"{name} 含关卡但比源旧{newer}")
        else:
            print(f"   ✗ {name:14s} {fmt_time(bt)}  **不含任何 levels/**{newer}")
            print(f"      该包加载关卡会失败 → 静默退回 config/terrain.json（旧模板地形）")
            problems.append(f"{name} 缺 levels/")

    # ---------- 覆盖 ----------
    print("\n③ 章节覆盖（缺的会被循环借用别的场地）")
    trials = parse_range(args.trials)
    n = len(chapters)
    missing = []
    if n:
        for t in trials:
            if t in chapters:
                continue
            borrowed = chapters[(max(1, t) - 1) % n]
            missing.append((t, borrowed))
    if not missing:
        print(f"   第 {trials[0]}~{trials[-1]} 难全部有独立关卡 ✓")
    else:
        for t, b in missing:
            print(f"   ⚠ 第 {t} 难无独立关卡 → 运行时借用第 {b} 难的场地")
        warnings.append(f"{len(missing)} 关在借场地")

    # ---------- 结论 ----------
    print("\n" + "=" * 64)
    if problems:
        print("结论：**管理台和游戏现在不是同一份场地**，原因在上面 ✗ 处")
        print("")
        print("修复：")
        print("  1. Cocos Creator 打开工程，等右下角资源导入完成（library 里要有这批关卡）")
        print("  2. 构建一次（web-mobile / wechatgame）")
        print("  3. 重跑本脚本，② 全部 ✓ 才说明打进去了")
        for p in problems:
            print(f"     · {p}")
    elif warnings:
        print("结论：打包这条链通了，但覆盖有空缺（见 ③）——门和梯子会对不上")
    else:
        print("结论：管理台配的场地 = 游戏跑的地形，两边一致 ✓")
    print("")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
