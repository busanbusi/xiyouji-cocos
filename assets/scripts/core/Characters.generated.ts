/**
 * ⚠️ 本文件由「游戏配置管理平台」从 config/charAnim.json 生成，请勿手改。
 * 改配置：http://localhost:7470/config/ → 人物动作 → 角色动作 → 保存 → 生成客户端数据。
 */
import type { CharDef } from './Characters';

export const CHARACTERS_DATA: readonly CharDef[] = [
  {
    "id": "tangseng",
    "name": "唐僧",
    "title": "取经人 · 玄奘",
    "glyph": "唐",
    "color": "#C9A227",
    "bodyH": 218,
    "idle": {
      "seq": "idle",
      "count": 25,
      "w": 0,
      "h": 0,
      "pad": 0,
      "dxTable": true
    },
    "walk": {
      "seq": "walk",
      "count": 25,
      "w": 0,
      "h": 0,
      "pad": 0,
      "dxTable": true
    },
    "attacks": [
      {
        "seq": "cast",
        "count": 25,
        "w": 0,
        "h": 0,
        "pad": 0,
        "dxTable": true
      }
    ],
    "pray": "art/frames/tangseng-pray"
  },
  {
    "id": "wukong",
    "name": "孙悟空",
    "title": "齐天大圣 · 行者",
    "glyph": "悟",
    "color": "#D9822B",
    "bodyH": 158,
    "idle": {
      "seq": "idle",
      "count": 95,
      "w": 147,
      "h": 172,
      "pad": 8,
      "contentH": 161,
      "fps": 24
    },
    "walk": {
      "seq": "walk",
      "count": 23,
      "w": 159,
      "h": 177,
      "pad": 8,
      "contentH": 161
    },
    "attacks": [
      {
        "seq": "atk4",
        "count": 32,
        "w": 416,
        "h": 225,
        "pad": 8,
        "from": 17,
        "to": 25,
        "contentH": 161
      }
    ]
  },
  {
    "id": "bajie",
    "name": "猪八戒",
    "title": "天蓬元帅 · 八戒",
    "glyph": "戒",
    "color": "#B85C6E",
    "bodyH": 158,
    "idle": {
      "seq": "idle",
      "count": 72,
      "w": 148,
      "h": 171,
      "pad": 7,
      "fps": 18
    },
    "walk": {
      "seq": "walk",
      "count": 25,
      "w": 171,
      "h": 172,
      "pad": 8,
      "stridePx": 6.4
    },
    "attacks": [
      {
        "seq": "atk2",
        "count": 21,
        "w": 244,
        "h": 192,
        "pad": 8,
        "from": 15,
        "to": 21
      },
      {
        "seq": "atk3",
        "count": 27,
        "w": 392,
        "h": 187,
        "pad": 8,
        "from": 2,
        "to": 10
      }
    ]
  },
  {
    "id": "shaseng",
    "name": "沙和尚",
    "title": "卷帘大将 · 悟净",
    "glyph": "净",
    "color": "#3E8E7E",
    "bodyH": 158,
    "idle": {
      "seq": "idle",
      "count": 23,
      "w": 179,
      "h": 173,
      "pad": 8
    },
    "walk": {
      "seq": "walk",
      "count": 23,
      "w": 256,
      "h": 191,
      "pad": 8
    },
    "attacks": [
      {
        "seq": "atk1",
        "count": 32,
        "w": 262,
        "h": 192,
        "pad": 8,
        "from": 4,
        "to": 13
      }
    ]
  }
];
