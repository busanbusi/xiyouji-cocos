/**
 * NPC 摆位清单（纯逻辑，不碰 cc）—— 谁出场、站在哪。
 *
 * 三个来源按优先级合并：
 *   1. 关卡搭建平台里摆的 `npc` 事件（真源，同一关可以摆多个、可以同角色多个）；
 *   2. 叙事文本 storyNarrative.json 里这一关的角色（名字 / 台词 / 兜底位置）；
 *   3. 旧配置台 npcSlots.json 的站位行（只剩兜底作用）。
 *
 * 这里单独拎出来的原因：合并规则以前写在 NarrativeLayer 里，跟着 cc 节点一起建，
 * 想验证「台面摆了 6 个、游戏里出几个」只能开预览点点点。做成纯函数后可以
 * 直接拿 81 关的真实数据跑 —— 同角色两个事件不再互相顶掉。
 */

import type { LevelEntity } from '../level/LevelTypes';

/** 一个要出场的 NPC（placement = 摆在哪） */
export interface NpcPlacement {
  layer: number;
  u: number;
  /** 房间内纵深比例（0=贴后墙，1=最前沿）；缺省 = 站立线 */
  v?: number;
  role: string;
  name: string;
  line: string;
}

/** 旧站位表的一行（npcSlots.json） */
export interface NpcSlotRow {
  role: string;
  layer?: number;
  u?: number;
  name?: string;
  line?: string;
  room?: number | string | null;
}

export interface NpcPlanned {
  def: NpcPlacement;
  /** 明写房号；null = 按 u 在整层里落 */
  room: number | null;
}

const roleOf = (e: LevelEntity): string => String(e.role || '').trim() || 'bystander';

/**
 * @param ruleNpcs  叙事文本里这关的角色（顺序 = 出场顺序）
 * @param slots     旧站位表里这关的行
 * @param ents      搭建平台里这关的 npc 事件
 */
export function planNpcPlacements(
  ruleNpcs: ReadonlyArray<NpcPlacement>,
  slots: ReadonlyArray<NpcSlotRow>,
  ents: ReadonlyArray<LevelEntity>
): NpcPlanned[] {
  const byRole = new Map<string, LevelEntity[]>();
  for (const e of ents) {
    const r = roleOf(e);
    if (!byRole.has(r)) byRole.set(r, []);
    byRole.get(r)!.push(e);
  }
  const slotOf = new Map<string, NpcSlotRow>();
  for (const s of slots) slotOf.set(s.role, s);

  /** 一条事件只配一次：同关摆两个「求助者」，两个都要出场 */
  const taken = new Set<LevelEntity>();
  const take = (role: string): LevelEntity | undefined => {
    const list = byRole.get(role);
    const e = list && list.find(x => !taken.has(x));
    if (e) taken.add(e);
    return e;
  };

  const out: NpcPlanned[] = [];
  const made = new Set<string>();

  // 1) 叙事文本的角色：优先配关卡事件，其次旧站位表，最后用叙事文本自带的位置
  for (const n of ruleNpcs) {
    made.add(n.role);
    const e = take(n.role);
    if (e) {
      // 事件优先；名字 / 台词留空才回退叙事文本
      out.push({
        def: {
          layer: e.layer, u: e.u, v: e.v, role: n.role,
          name: e.name || n.name, line: e.line || n.line
        },
        room: e.room
      });
      continue;
    }
    const s = slotOf.get(n.role);
    if (!s) { out.push({ def: n, room: null }); continue; }
    const room = s.room === '' || s.room == null ? null : Number(s.room);
    out.push({
      def: {
        layer: Number(s.layer ?? n.layer),
        u: Number(s.u ?? n.u),
        role: n.role,
        name: s.name || n.name,
        line: s.line || n.line
      },
      room: Number.isFinite(room as number) ? (room as number) : null
    });
  }

  // 2) 剩下的关卡事件（叙事文本没写这个 role，或同 role 摆了不止一个）
  for (const e of ents) {
    if (taken.has(e)) continue;
    const role = roleOf(e);
    made.add(role);
    out.push({
      def: { layer: e.layer, u: e.u, v: e.v, role, name: e.name || role, line: e.line || '' },
      room: e.room
    });
  }

  // 3) 旧站位表里剩下的角色（叙事文本和事件都没有的）
  for (const [role, s] of slotOf) {
    if (made.has(role)) continue;
    const room = s.room === '' || s.room == null ? null : Number(s.room);
    out.push({
      def: {
        layer: Number(s.layer ?? 0), u: Number(s.u ?? 0.5), role,
        name: s.name || role, line: s.line || ''
      },
      room: Number.isFinite(room as number) ? (room as number) : null
    });
  }

  return out;
}
