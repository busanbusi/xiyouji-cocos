import { JsonAsset, resources } from 'cc';
import { StoryChapter, StoryDoc, StoryTrial } from './GameData';
import { Progression } from './Progression';

export const STORY_PATH = 'config/story';

/** 章回故事仓库：9 章 × 9 难，大厅右下角「章回」书本入口的数据源 */
export class StoryStore {
  private static doc: StoryDoc | null = null;

  static get ready(): boolean { return this.doc !== null; }
  static get chapters(): StoryChapter[] { return this.doc?.chapters ?? []; }
  static get meta(): Record<string, unknown> { return this.doc?.meta ?? {}; }

  static load(): Promise<StoryDoc> {
    return new Promise((resolve, reject) => {
      resources.load(STORY_PATH, JsonAsset, (err, asset) => {
        if (err || !asset) { reject(err ?? new Error('story 未找到')); return; }
        this.doc = asset.json as StoryDoc;
        resolve(this.doc);
      });
    });
  }

  static inject(doc: StoryDoc): void { this.doc = doc; }

  static chapter(n: number): StoryChapter | undefined {
    return this.chapters.find(c => c.chapter === n);
  }

  static trial(id: number): StoryTrial | undefined {
    for (const c of this.chapters) {
      const t = c.trials.find(x => x.id === id);
      if (t) return t;
    }
    return undefined;
  }

  /** 已盖印 / 已读 / 第一回默认开放；未解锁只给回目与引子 */
  static isUnlocked(id: number): boolean {
    if (id <= 1) return true;
    const p = Progression.data;
    return p.sealed.includes(id - 1) || p.storyRead.includes(id);
  }

  static open(id: number): StoryTrial | undefined {
    const t = this.trial(id);
    if (t) Progression.markStoryRead(id);
    return t;
  }
}
