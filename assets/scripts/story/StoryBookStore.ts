import { JsonAsset, resources } from 'cc';
import { SaveStore } from '../core/SaveStore';
import type {
  StoryAct, StoryBookDoc, StoryFragment, StoryIndexEntry, StoryVolume
} from './StoryTypes';

/**
 * 故事书仓库（局外进度 + 数据源）
 * ---------------------------------------------------------------------------
 * 数据：`resources/story/book`（场景包 = 卷 → 幕 → 页 / 碎片，另附八十一难总表）。
 * 进度：一张极小的存档 `{ acts: 看过哪些幕, frags: 收过哪些碎片 }`，
 *       走 SaveStore 的同一套适配器 —— 将来接服务端不用改这里。
 *
 * 设计原则：**数据永远完整，可见性由进度决定**。
 *   - 幕没看过 → 手册里只露「第 N 难 + 一句引子」，页与碎片全部打码；
 *   - 碎片没收到 → 撕纸卡片显示「?」；
 *   - 碎片齐了 → 解锁「拼合长卷」，把这一难的三四片拼成一篇完整的读本。
 */

const PATH = 'story/book';
const KEY = 'xiyouji:storybook:v1';

interface StoryProgress {
  /** 已看过的幕 id（进关前播过 / 手册里重播过） */
  acts: string[];
  /** 已收集的碎片 id */
  frags: string[];
}

function emptyProgress(): StoryProgress { return { acts: [], frags: [] }; }

export class StoryBookStore {
  private static doc: StoryBookDoc | null = null;
  private static loading: Promise<void> | null = null;
  private static failed = false;
  private static prog: StoryProgress = emptyProgress();
  /** 碎片 id → 所属幕，用于反查 */
  private static fragAct: Record<string, string> = {};

  static get ready(): boolean { return this.doc !== null; }
  static get title(): string { return this.doc?.title ?? '西游释厄传 · 轮回手册'; }
  static get volumes(): StoryVolume[] { return this.doc?.volumes ?? []; }
  static get index(): StoryIndexEntry[] { return this.doc?.index ?? []; }

  static load(): Promise<void> {
    if (this.doc) return Promise.resolve();
    if (this.loading) return this.loading;
    this.prog = SaveStore.load<StoryProgress>(KEY, emptyProgress());
    if (!Array.isArray(this.prog.acts)) this.prog.acts = [];
    if (!Array.isArray(this.prog.frags)) this.prog.frags = [];
    this.loading = new Promise<void>((resolve) => {
      resources.load(PATH, JsonAsset, (err, asset) => {
        if (err || !asset) {
          this.failed = true;
          console.warn('[StoryBookStore] 故事书未载入：', err && err.message);
          resolve();
          return;
        }
        this.doc = asset.json as StoryBookDoc;
        this.indexFragments();
        console.log(`[StoryBookStore] 载入 ${this.doc.volumes.length} 卷 / ${this.allActs().length} 幕`);
        resolve();
      });
    }).then(() => { this.loading = null; });
    return this.loading;
  }

  /** 确认数据到齐（GameApp 启动时 await 一次；失败不阻塞游戏） */
  static ensure(): Promise<void> {
    return this.doc || this.failed ? Promise.resolve() : this.load();
  }

  private static indexFragments(): void {
    this.fragAct = {};
    for (const v of this.volumes) {
      for (const a of v.acts) for (const f of a.fragments) this.fragAct[f.id] = a.id;
    }
  }

  static allActs(): StoryAct[] {
    const out: StoryAct[] = [];
    for (const v of this.volumes) out.push(...v.acts);
    return out;
  }

  static volumeOf(no: number): StoryVolume | undefined {
    return this.volumes.find(v => v.no === no);
  }

  /** 某一难对应的幕（没有则 undefined → 该关不播片） */
  static actForTrial(id: number): StoryAct | undefined {
    for (const a of this.allActs()) if (a.kind === 'trial' && a.no === id) return a;
    return undefined;
  }

  static act(id: string): StoryAct | undefined {
    return this.allActs().find(a => a.id === id);
  }

  static prologues(): StoryAct[] {
    return this.allActs().filter(a => a.kind === 'prologue');
  }

  /** 八十一难总表的一行 */
  static entry(id: number): StoryIndexEntry | undefined {
    return this.index.find(e => e.id === id);
  }

  /* ---------------- 进度 ---------------- */

  static seen(actId: string): boolean { return this.prog.acts.includes(actId); }

  static markSeen(actId: string): void {
    if (this.seen(actId)) return;
    this.prog.acts.push(actId);
    this.flush();
  }

  static hasFrag(fragId: string): boolean { return this.prog.frags.includes(fragId); }

  /** 收一片碎片；返回 true = 这次是新拿到的 */
  static collect(fragId: string): boolean {
    if (!fragId || this.hasFrag(fragId)) return false;
    this.prog.frags.push(fragId);
    this.flush();
    return true;
  }

  static fragsOf(act: StoryAct): { have: number; total: number } {
    const have = act.fragments.filter(f => this.hasFrag(f.id)).length;
    return { have, total: act.fragments.length };
  }

  static actComplete(act: StoryAct): boolean {
    const c = this.fragsOf(act);
    return c.total > 0 && c.have >= c.total;
  }

  /** 某一难所在幕是否碎片齐了（手册里画「拼合」按钮用） */
  static completeForTrial(id: number): boolean {
    const a = this.actForTrial(id);
    return !!a && this.actComplete(a);
  }

  /** 全局进度：已收碎片 / 总数、已看幕 / 总幕 —— 手册首页用 */
  static total(): { fragHave: number; fragTotal: number; actSeen: number; actTotal: number } {
    const acts = this.allActs();
    let fragTotal = 0;
    for (const a of acts) fragTotal += a.fragments.length;
    return {
      fragHave: this.prog.frags.length,
      fragTotal,
      actSeen: this.prog.acts.length,
      actTotal: acts.length
    };
  }

  /** 碎片属于哪一幕 */
  static actOfFrag(fragId: string): string | null {
    return this.fragAct[fragId] ?? null;
  }

  private static flush(): void {
    SaveStore.save(KEY, this.prog);
  }

  /** 调试 / 重置用 */
  static reset(): void {
    this.prog = emptyProgress();
    this.flush();
  }

  /** 单测与编辑器外挂：直接注入数据 */
  static inject(doc: StoryBookDoc): void {
    this.doc = doc;
    this.indexFragments();
  }
}
