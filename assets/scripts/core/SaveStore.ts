import { sys } from 'cc';
import { SAVE_KEYS } from './GameData';

/**
 * 存档仓储层：全工程唯一的持久化入口。
 *
 * 现状（原型 / 单机验证阶段）：LocalSaveAdapter，落到 sys.localStorage。
 *   H5 = window.localStorage；微信小游戏 = wx.setStorageSync（单 key 1MB / 总量 10MB）；
 *   抖音小游戏同理。存档按「用户 + 小游戏」隔离，清代码包 / 换设备 / 换账号即丢。
 *
 * 接数据库时：只需在 GameApp.onLoad() 里 SaveStore.use(new HttpSaveAdapter(...))，
 *   业务层（Progression / LootTable / Story / 各面板）一行都不用改。
 *
 * 关键设计：
 *   1) load/save 必须同步 —— 本地镜像立即返回，游戏启动与结算绝不等待网络；
 *   2) 本地格式保持「裸 JSON + 原 key」不变，老存档与浏览器原型 100% 兼容；
 *   3) rev / deviceId / updatedAt 单独存一个 meta key，作为将来服务端合并与冲突判定依据；
 *   4) 结算用 runId 幂等键 + pending 队列，防止断网重传时重复发放带出物。
 */

export interface SaveMeta {
  rev: number;
  updatedAt: number;
  deviceId: string;
}

/** 外部注入的网络通道：H5 用 fetch 包一层，微信小游戏用 wx.request 包一层（小游戏无 fetch） */
export type SaveTransport = (path: string, body: Record<string, unknown>) => Promise<unknown>;

export interface SaveAdapter {
  /** 同步读本地镜像 */
  load<T>(key: string, fallback: T): T;
  /** 同步写本地镜像 */
  save<T>(key: string, data: T): void;
  drop(key: string): void;
  /** 可选：从权威端拉取 / 推送。纯本地实现没有这两个方法 */
  pull?<T>(key: string): Promise<T | null>;
  push?<T>(key: string, data: T, meta: SaveMeta): Promise<void>;
}

/** 默认适配器：只写本机，离线可玩，零依赖 */
export class LocalSaveAdapter implements SaveAdapter {
  load<T>(key: string, fallback: T): T {
    try {
      const raw = sys.localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch { return fallback; }
  }
  save<T>(key: string, data: T): void {
    try { sys.localStorage.setItem(key, JSON.stringify(data)); }
    catch { /* 无写盘权限 / 配额满时降级为本次会话生效 */ }
  }
  drop(key: string): void {
    try { sys.localStorage.removeItem(key); } catch { /* ignore */ }
  }
}

/**
 * 服务端适配器骨架（默认未启用）。
 * 读写仍先落本地镜像，网络只做「启动时拉权威档 / 结算后推权威档」。
 * 服务端把 data 落到 MySQL，rev 做乐观锁，runId 做幂等，Redis 只缓存在线态与排行榜。
 */
export class HttpSaveAdapter implements SaveAdapter {
  private local = new LocalSaveAdapter();

  constructor(
    private baseUrl: string,
    private token: string,
    private transport: SaveTransport
  ) {}

  load<T>(key: string, fallback: T): T { return this.local.load(key, fallback); }
  save<T>(key: string, data: T): void { this.local.save(key, data); }
  drop(key: string): void { this.local.drop(key); }

  async pull<T>(key: string): Promise<T | null> {
    const r = await this.transport(`${this.baseUrl}/save/get`, { key, token: this.token });
    return ((r as { data?: T })?.data ?? null) as T | null;
  }

  async push<T>(key: string, data: T, meta: SaveMeta): Promise<void> {
    await this.transport(`${this.baseUrl}/save/put`, {
      key, data, rev: meta.rev, updatedAt: meta.updatedAt,
      deviceId: meta.deviceId, token: this.token
    });
  }
}

interface PendingRun { runId: string; payload: unknown; at: number }

function newDeviceId(): string {
  return 'd-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
}

export class SaveStore {
  private static adapter: SaveAdapter = new LocalSaveAdapter();
  private static meta: SaveMeta = { rev: 0, updatedAt: 0, deviceId: '' };

  static use(adapter: SaveAdapter): void { this.adapter = adapter; }
  static get current(): SaveAdapter { return this.adapter; }

  /** 启动时调用一次，必须在 Progression.load() 之前 */
  static init(): void {
    const m = this.adapter.load<SaveMeta>(SAVE_KEYS.meta, { rev: 0, updatedAt: 0, deviceId: '' });
    this.meta = {
      rev: Number(m?.rev) || 0,
      updatedAt: Number(m?.updatedAt) || 0,
      deviceId: m?.deviceId || newDeviceId()
    };
    this.adapter.save(SAVE_KEYS.meta, this.meta);
  }

  static load<T>(key: string, fallback: T): T { return this.adapter.load(key, fallback); }

  /** 所有业务写档都走这里：写数据 + 递增修订号 */
  static save<T>(key: string, data: T): void {
    this.adapter.save(key, data);
    this.meta.rev += 1;
    this.meta.updatedAt = Date.now();
    this.adapter.save(SAVE_KEYS.meta, this.meta);
  }

  static drop(key: string): void { this.adapter.drop(key); }

  static get rev(): number { return this.meta.rev; }
  static get deviceId(): string { return this.meta.deviceId; }

  /** 启动拉权威档：本地适配器直接返回 null；接数据库后由远端覆盖本地 */
  static async sync<T>(key: string): Promise<T | null> {
    if (!this.adapter.pull) return null;
    const remote = await this.adapter.pull<T>(key);
    if (remote != null) this.adapter.save(key, remote);
    return remote;
  }

  /** 结算 / 设置变更后推权威档（fire-and-forget，失败留在 pending 队列下次重传） */
  static async upload<T>(key: string, data: T): Promise<void> {
    if (!this.adapter.push) return;
    await this.adapter.push(key, data, this.meta);
  }

  /** 一局一个全局唯一 id，服务端据此做结算幂等 */
  static newRunId(trialId: number): string {
    return `${trialId}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  }

  /** 待确认结算队列：断网 / 切后台时先落本地，恢复后按 runId 逐条上报 */
  static queueRun(runId: string, payload: unknown): void {
    const q = this.load<PendingRun[]>(SAVE_KEYS.pendingResults, []);
    if (q.some(x => x.runId === runId)) return;
    q.push({ runId, payload, at: Date.now() });
    while (q.length > 20) q.shift();
    this.save(SAVE_KEYS.pendingResults, q);
  }

  static ackRun(runId: string): void {
    const q = this.load<PendingRun[]>(SAVE_KEYS.pendingResults, []);
    const next = q.filter(x => x.runId !== runId);
    if (next.length !== q.length) this.save(SAVE_KEYS.pendingResults, next);
  }

  static pendingRuns(): PendingRun[] {
    return this.load<PendingRun[]>(SAVE_KEYS.pendingResults, []);
  }
}
