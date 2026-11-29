export type Handler = (...args: unknown[]) => void;

/** 轻量事件总线：大厅与弹窗之间解耦，避免 UI 组件互相 import 形成循环依赖 */
export class EventBus {
  private static map = new Map<string, Set<Handler>>();
  /** 全局时停标志：BattleScene 写入，Framework 的 Toast 计时读取；放这里可避免循环 import */
  private static frozen = false;

  static setFrozen(v: boolean): void { this.frozen = v; }
  static isFrozen(): boolean { return this.frozen; }

  static on(key: string, handler: Handler): void {
    if (!this.map.has(key)) this.map.set(key, new Set());
    this.map.get(key)!.add(handler);
  }

  static off(key: string, handler: Handler): void {
    this.map.get(key)?.delete(handler);
  }

  static emit(key: string, ...args: unknown[]): void {
    this.map.get(key)?.forEach(h => h(...args));
  }

  static clear(): void {
    this.map.clear();
  }
}
