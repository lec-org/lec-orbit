// AUTO-GENERATED from 24707b1:src/shared/pet.ts by scripts/materialize-legacy.mjs
// 固定旧实现依赖（legacy oracle）；拆分验收通过后请删除本文件。
import { z } from 'zod';
import type { ThemePreference } from './ipc';

export const PetMoodSchema = z.enum(['idle', 'talking', 'eating', 'happy', 'excited', 'alert', 'sleep', 'celebrate', 'dizzy']);
export const PetFoodIdSchema = z.enum(['snack', 'bento', 'feast']);
export const PetDisplayModeSchema = z.enum(['always', 'on_push']);
const CSS_NUM = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const CSS_PCT = `${CSS_NUM}%`;
const CSS_ALPHA = `(?:${CSS_NUM}|${CSS_PCT})`;
const CSS_RGB_CH = `(?:${CSS_NUM}|${CSS_PCT})`;
const CSS_HUE = `${CSS_NUM}(?:deg|rad|grad|turn)?`;
export const SAFE_CSS_COLOR_RE = new RegExp(
  `^(?:`
    + `#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})`
    + `|transparent`
    + `|rgba?\\(\\s*${CSS_RGB_CH}\\s*,\\s*${CSS_RGB_CH}\\s*,\\s*${CSS_RGB_CH}(?:\\s*,\\s*${CSS_ALPHA})?\\s*\\)`
    + `|rgba?\\(\\s*${CSS_RGB_CH}\\s+${CSS_RGB_CH}\\s+${CSS_RGB_CH}(?:\\s*/\\s*${CSS_ALPHA})?\\s*\\)`
    + `|hsla?\\(\\s*${CSS_HUE}\\s*,\\s*${CSS_PCT}\\s*,\\s*${CSS_PCT}(?:\\s*,\\s*${CSS_ALPHA})?\\s*\\)`
    + `|hsla?\\(\\s*${CSS_HUE}\\s+${CSS_PCT}\\s+${CSS_PCT}(?:\\s*/\\s*${CSS_ALPHA})?\\s*\\)`
  + `)$`,
  'i',
);
const SafeCssColorSchema = z.string().trim().max(40).regex(SAFE_CSS_COLOR_RE, '气泡主题仅允许纯 CSS 颜色值');
export const PetBubbleColorsSchema = z.object({
  bg: SafeCssColorSchema, text: SafeCssColorSchema, border: SafeCssColorSchema,
});
const lines = (max: number) => z.array(z.string().max(120)).max(max).optional();
export const PetDialoguesSchema = z.object({
  greeting: lines(12),
  idle: lines(12),
  feed: z.object({ snack: lines(8), bento: lines(8), feast: lines(8) }).optional(),
  levelUp: lines(8),
});
export const OrbitPetPackManifestSchema = z.object({
  manifestVersion: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,47}$/),
  name: z.string().trim().min(1).max(32),
  author: z.string().trim().max(48).optional(),
  version: z.string().trim().max(24).optional(),
  description: z.string().trim().max(160).optional(),
  type: z.enum(['sprite', 'sandbox']).default('sprite'),
  size: z.object({
    width: z.number().int().min(64).max(180).default(120),
    height: z.number().int().min(64).max(180).default(120),
  }).default({ width: 120, height: 120 }),
  anchor: z.object({ bubbleOffsetY: z.number().int().min(-60).max(60).default(-10) }).optional(),
  states: z.object({
    idle: z.string().min(1),
    talking: z.string().optional(),
    eating: z.string().optional(),
    happy: z.string().optional(),
    excited: z.string().optional(),
    alert: z.string().optional(),
    sleep: z.string().optional(),
    celebrate: z.string().optional(),
    dizzy: z.string().optional(),
  }),
  entry: z.string().optional(),
  bubbleTheme: z.object({ light: PetBubbleColorsSchema.optional(), dark: PetBubbleColorsSchema.optional() }).optional(),
  dialogues: PetDialoguesSchema.optional(),
});

export type PetMood = z.infer<typeof PetMoodSchema>;
export type PetFoodId = z.infer<typeof PetFoodIdSchema>;
export type PetDisplayMode = z.infer<typeof PetDisplayModeSchema>;
export type PetBubbleColors = z.infer<typeof PetBubbleColorsSchema>;
export type PetDialogues = z.infer<typeof PetDialoguesSchema>;
export type OrbitPetPackManifest = z.infer<typeof OrbitPetPackManifestSchema>;

export interface InstalledPetPackSummary extends Omit<OrbitPetPackManifest, 'manifestVersion' | 'states' | 'entry'> {
  builtin: boolean;
  stateUrls: Partial<Record<PetMood, string>>;
  previewDataUrl?: string;
  revision?: string;
  sandboxEntryUrl?: string;
  compatibilityNote?: string;
}

export const BUILTIN_DEFAULT_PET_PACK_ID = 'orbit-default';
export const BUILTIN_DEFAULT_PET_PACK = {
  id: BUILTIN_DEFAULT_PET_PACK_ID,
  name: 'Orbit 默认精灵',
  description: '复用 Orbit 动态精灵，支持视线跟随、消息气泡与乐币喂食互动',
  type: 'sprite',
  builtin: true,
  size: { width: 112, height: 112 },
  stateUrls: {},
  dialogues: {
    greeting: ['你来啦！今天也一起加油吧。', '见到你真好，我来帮你留意新消息。'],
    idle: ['忙了好一会儿，喝口水吧。', '你安心忙，我在这里陪你。'],
    feed: {
      snack: ['咔嚓！小饼干真香，谢谢你！'],
      bento: ['便当还热着呢，记得你也要好好吃饭呀。'],
      feast: ['好丰盛呀！谢谢你请我吃大餐！'],
    },
    levelUp: ['我升级啦！谢谢你一直陪着我。'],
  },
} satisfies InstalledPetPackSummary;

export function pickPetDialogue(pack: InstalledPetPackSummary, category: keyof PetDialogues, foodId: PetFoodId = 'snack'): string {
  const getLines = (d?: PetDialogues) => category === 'feed' ? d?.feed?.[foodId] : d?.[category];
  const custom = getLines(pack.dialogues)?.filter(line => line.trim());
  const choices = custom?.length ? custom : getLines(BUILTIN_DEFAULT_PET_PACK.dialogues)!;
  return choices[Math.floor(Math.random() * choices.length)];
}

export const DesktopPetMessageSchema = z.object({
  id: z.string().max(128).optional(),
  title: z.string().trim().min(1).max(100),
  body: z.string().max(2000).optional(),
  bubbleText: z.string().max(120).optional(),
  level: z.enum(['info', 'success', 'warning', 'error']).optional(),
  mood: PetMoodSchema.optional(),
  url: z.string().max(2048).refine(value => {
    const url = URL.parse(value);
    return Boolean(url && url.protocol === 'https:' && !url.username && !url.password);
  }).transform(value => new URL(value).href).optional(),
  silent: z.boolean().optional(),
  createdAt: z.string().max(64).optional(),
});
export interface DesktopPetMessageEvent extends z.infer<typeof DesktopPetMessageSchema> {}
export interface DesktopPetCursorEvent {
  screenX: number;
  screenY: number;
  winX: number;
  winY: number;
  winWidth: number;
  winHeight: number;
}

export interface DesktopPetSandboxFrame {
  type: 'orbit:pet:frame';
  mood: PetMood;
  action: 'none' | 'nibble' | 'jump' | 'spin' | 'walk' | 'run' | 'sit' | 'wave' | 'pet' | 'dizzy' | 'drag' | 'land';
  facing: 1 | -1;
  walkPhase: number;
  velocityX: number;
  velocityY: number;
  dragging: boolean;
  gazeX: number;
  gazeY: number;
  theme: 'light' | 'dark';
  speaking: boolean;
  timestamp: number;
}

export interface DesktopPetWindowState {
  roamEnabled: boolean;
  anchorX: number;
  enabled: boolean;
  displayMode: PetDisplayMode;
  pack: InstalledPetPackSummary;
  theme: ThemePreference;
  scale: number;
  petTheme: ThemePreference;
  visible: boolean;
}
export interface ImportPetPackResult {
  ok: boolean;
  canceled?: boolean;
  pack?: InstalledPetPackSummary;
  message?: string;
}
export interface UserBotTokenItemDTO {
  id: string;
  name: string;
  tokenPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
export interface PetFoodItemDTO {
  id: PetFoodId;
  name: string;
  description: string;
  costCoins: number;
  satietyGain: number;
  affectionGain: number;
  expGain: number;
  mood: PetMood;
  action: 'nibble' | 'jump' | 'spin';
  defaultSpeech: string;
}
export interface PetProfileDTO {
  userId: string;
  level: number;
  exp: number;
  currentLevelExp: number;
  nextLevelExp: number;
  progress: number;
  affection: number;
  satiety: number;
  totalFedCoins: number;
  feedCount: number;
  lastFedAt: string | null;
  updatedAt: string;
}
export interface PetProfileResponseDTO {
  profile: PetProfileDTO;
  coinBalance: number;
  foods: PetFoodItemDTO[];
}
export interface PetFeedResponseDTO extends Omit<PetProfileResponseDTO, 'foods'> {
  alreadyProcessed: boolean;
  reaction: {
    foodId: PetFoodId;
    foodName: string;
    costCoins: number;
    mood: PetMood;
    action: PetFoodItemDTO['action'];
    leveledUp: boolean;
    speech: string;
  };
}

/** Plain data travels across Electron IPC without losing the submission outcome. */
export type OfficialPetFeedResult =
  | { status: 'ok'; receipt: PetFeedResponseDTO }
  | { status: 'notSubmitted' | 'cancelled' | 'insufficientBalance' | 'priceChanged' | 'rejected' | 'unknown' };
