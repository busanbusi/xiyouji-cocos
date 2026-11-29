import { JsonAsset, resources } from 'cc';

/** 把「搜打撤关卡规格.json」放到 assets/resources/config/trialSpec.json 后由框架加载 */
export const SPEC_PATH = 'config/trialSpec';

export type TaskVerb =
  | '取回' | '救出' | '护送' | '识破' | '点亮' | '净化'
  | '封印' | '送还' | '献祭' | '不杀' | '限时' | '真假辨';

export interface TrialConfig {
  id: number;
  chapter: number;
  name: string;
  scene: string;
  theme: string;
  boss: string;
  verb: TaskVerb | string;
  task: string;
  objectives: string[];
  searchPoints: string[];
  extract: string;
  hazard: string;
  risk: string;
  reward: string;
  tutorial?: boolean;
  unlock?: string;
  seal?: boolean;
  finale?: boolean;
  terrain?: string;   // terrain.json 里的模板 id；未配则按主题 / 难号映射
}

export interface ChapterConfig {
  chapter: number;
  trials: string;
  theme: string;
  holdSeconds: number;
  risk: string;
  reward: string;
}

export interface TrialSpec {
  meta: Record<string, unknown>;
  chapters: ChapterConfig[];
  samples: TrialConfig[];
  terrainTemplates?: Array<Record<string, unknown>>;
}

/** 撤离坚守秒数按章递增；未加载配置时的兜底曲线 */
export const HOLD_SECONDS = [20, 25, 28, 30, 32, 35, 38, 40, 45];
export const CHAPTER1_SCENES = [
  '金山寺 · 贬谪夜', '江流 · 苇荡', '金山寺 · 江崖夜', '江州府 · 刘洪宅',
  '双叉岭 · 虎穴', '双叉岭 · 陷坑', '双叉岭 · 妖宴', '五行山 · 揭符处', '鹰愁涧 · 龙窟'
];

export function chapterOf(id: number): number {
  return Math.min(9, Math.floor((id - 1) / 9) + 1);
}

export function holdSecondsOf(id: number, spec?: TrialSpec | null): number {
  const ch = spec?.chapters.find(c => c.chapter === chapterOf(id));
  return ch?.holdSeconds ?? HOLD_SECONDS[chapterOf(id) - 1];
}

export function findTrial(id: number, spec?: TrialSpec | null): TrialConfig | undefined {
  return spec?.samples.find(t => t.id === id);
}

export function trialName(id: number, spec?: TrialSpec | null): string {
  return findTrial(id, spec)?.name ?? (id === 81 ? '通天河（补足）' : `第 ${id} 难`);
}

export function trialScene(id: number, spec?: TrialSpec | null): string {
  return findTrial(id, spec)?.scene ?? (id <= 9 ? CHAPTER1_SCENES[id - 1] : '场景待配置');
}

/** 未实配关卡的占位配置，保证 81 难在框架层可遍历，不会被 UI 判空打断 */
export function buildTrialStub(id: number): TrialConfig {
  return {
    id, chapter: chapterOf(id), name: trialName(id), scene: trialScene(id),
    theme: 'temple', boss: '待配置', verb: '取回', task: '待配置',
    objectives: [], searchPoints: [], extract: `坚守 ${holdSecondsOf(id)} 秒`,
    hazard: '待配置', risk: 'medium', reward: '功德',
    seal: id % 9 === 0 || id === 80 || id === 81
  };
}

export function loadTrialSpec(): Promise<TrialSpec> {
  return new Promise((resolve, reject) => {
    resources.load(SPEC_PATH, JsonAsset, (err, asset) => {
      if (err || !asset) { reject(err ?? new Error('trialSpec 未找到')); return; }
      resolve(asset.json as TrialSpec);
    });
  });
}
