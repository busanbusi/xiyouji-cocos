#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
给序列帧 PNG 批量写 Cocos `.meta`。

为什么必须手写：Cocos 默认 `trimType: auto` 会按 alpha 把透明边裁掉，
而我们的帧是**靠固定画布 + 固定脚底基线**做对位的 —— 一旦被裁，锚点就跑了，
切帧时人物会上下跳。所以这里强制 `trimType: none` + `packable: false`。

meta 结构完全照抄项目里已有的 `tangseng-*-00.png.meta`（Cocos 3.8.8 的真实产物），
只替换 uuid / 名字 / 尺寸，避免手搓格式导致导入失败。

**支持非正方形画布**：pack_frames.py 产出的裁剪框是按各自动作内容算的，
宽高比五花八门（161x180、416x225、392x187…）。trimType=none 下
contentSize 就等于图片原始宽高，所以 w/h 必须各取各的。

用法：
  python3 tools/make_frame_meta.py assets/resources/art/frames/wukong-*.png
  python3 tools/make_frame_meta.py --force-square path/to/frames/*.png
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import sys
import uuid as _uuid

from PIL import Image

TEXTURE_SID = '6c48a'
SPRITE_SID = 'f9941'
VERT_VER = '1.0.12'


def build(w: int, h: int, name: str, uid: str) -> dict:
    """w×h 全画布 spriteFrame（未 trim）。"""
    hw = w / 2.0
    hh = h / 2.0
    return {
        'ver': '1.0.27',
        'importer': 'image',
        'imported': True,
        'uuid': uid,
        'files': ['.json', '.png'],
        'subMetas': {
            TEXTURE_SID: {
                'importer': 'texture',
                'uuid': f'{uid}@{TEXTURE_SID}',
                'displayName': name,
                'id': TEXTURE_SID,
                'name': 'texture',
                'userData': {
                    'wrapModeS': 'clamp-to-edge',
                    'wrapModeT': 'clamp-to-edge',
                    'imageUuidOrDatabaseUri': uid,
                    'isUuid': True,
                    'visible': False,
                    'minfilter': 'linear',
                    'magfilter': 'linear',
                    'mipfilter': 'none',
                    'anisotropy': 0,
                },
                'ver': '1.0.22',
                'imported': True,
                'files': ['.json'],
                'subMetas': {},
            },
            SPRITE_SID: {
                'importer': 'sprite-frame',
                'uuid': f'{uid}@{SPRITE_SID}',
                'displayName': name,
                'id': SPRITE_SID,
                'name': 'spriteFrame',
                'userData': {
                    'trimThreshold': 1,
                    'rotated': False,
                    'offsetX': 0,
                    'offsetY': 0,
                    'trimX': 0,
                    'trimY': 0,
                    'width': w,
                    'height': h,
                    'rawWidth': w,
                    'rawHeight': h,
                    'borderTop': 0,
                    'borderBottom': 0,
                    'borderLeft': 0,
                    'borderRight': 0,
                    'packable': False,
                    'pixelsToUnit': 100,
                    'pivotX': 0.5,
                    'pivotY': 0.5,
                    'meshType': 0,
                    'vertices': {
                        # 左下、右下、左上、右上（y 轴向上）
                        'rawPosition': [
                            -hw, -hh, 0,
                            hw, -hh, 0,
                            -hw, hh, 0,
                            hw, hh, 0,
                        ],
                        'indexes': [0, 1, 2, 2, 1, 3],
                        'uv': [0, h, w, h, 0, 0, w, 0],
                        'nuv': [0, 0, 1, 0, 0, 1, 1, 1],
                        'minPos': [-hw, -hh, 0],
                        'maxPos': [hw, hh, 0],
                    },
                    'isUuid': True,
                    'imageUuidOrDatabaseUri': f'{uid}@{TEXTURE_SID}',
                    'atlasUuid': '',
                    'trimType': 'none',
                },
                'ver': VERT_VER,
                'imported': True,
                'files': ['.json'],
                'subMetas': {},
            },
        },
        'userData': {
            'type': 'sprite-frame',
            'fixAlphaTransparencyArtifacts': False,
            'hasAlpha': True,
            'redirect': f'{uid}@{TEXTURE_SID}',
        },
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('pngs', nargs='+')
    ap.add_argument('--only-square', action='store_true',
                    help='只处理正方形帧（老行为）；默认允许非正方形')
    args = ap.parse_args()

    files: list[str] = []
    for pat in args.pngs:
        files.extend(sorted(glob.glob(pat)))
    if not files:
        print('没找到 png', file=sys.stderr)
        return 1

    n = 0
    sizes: dict[tuple[int, int], int] = {}
    for p in files:
        if not p.endswith('.png'):
            continue
        with Image.open(p) as im:
            pw, ph = im.size
        if args.only_square and pw != ph:
            print(f'跳过（非正方形）{p} {pw}x{ph}', file=sys.stderr)
            continue
        name = os.path.basename(p)[:-4]
        uid = str(_uuid.uuid4())
        with open(p + '.meta', 'w', encoding='utf-8') as f:
            json.dump(build(pw, ph, name, uid), f, ensure_ascii=False, indent=2)
            f.write('\n')
        sizes[(pw, ph)] = sizes.get((pw, ph), 0) + 1
        n += 1

    for (w, h), c in sorted(sizes.items(), key=lambda kv: -kv[1]):
        print(f'  {w}×{h}  ×{c}')
    print(f'✅ 写入 {n} 个 .meta（trimType=none, packable=false）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
