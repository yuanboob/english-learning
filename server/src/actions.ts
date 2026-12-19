import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import * as schema from "./schema";
import {
CEFR_LEVELS,
GOAL_TOPIC_BOOST,
cefrIndex,
dataset,
defaultDepth,
type Chunk,
type SentencePattern,
type Word,
} from "./dataset";

// ---------- shared shapes ----------

/** Precomputed phonics record (see dataset.ts / phonics-data.ts). */
interface PhonicsRecordShape {
  irregular: boolean;
  syllables: {
    text: string;
    kinds: string;
    phonemes: string[];
    stress: number;
    coreStart: number;
    coreEnd: number;
    type: string;
  }[];
  units:
    | {
        grapheme: string;
        phonemes: string[];
        syllable: number;
        kind: "consonant" | "vowel" | "silent";
        rule: string | null;
      }[]
    | null;
  alt: PhonicsRecordShape | null;
}

const phonicsRecordShape: z.ZodType<PhonicsRecordShape> = z.lazy(() =>
  z.object({
    irregular: z.boolean(),
    syllables: z.array(
      z.object({
        text: z.string(),
        kinds: z.string(),
        phonemes: z.array(z.string()),
        stress: z.number(),
        coreStart: z.number(),
        coreEnd: z.number(),
        type: z.string(),
      }),
    ),
    units: z
      .array(
        z.object({
          grapheme: z.string(),
          phonemes: z.array(z.string()),
          syllable: z.number(),
          kind: z.enum(["consonant", "vowel", "silent"]),
          rule: z.string().nullable(),
        }),
      )
      .nullable(),
    alt: phonicsRecordShape.nullable(),
  }),
);

const EMPTY_PHONICS: PhonicsRecordShape = {
  irregular: true,
  syllables: [],
  units: null,
  alt: null,
};

const wordDetail = z.object({
  id: z.number(),
  word: z.string(),
  ipaUk: z.string(),
  ipaUs: z.string(),
  cefr: z.string(),
  topic: z.string(),
  meaningsZh: z.string(),
  definitionEn: z.string(),
  example1En: z.string(),
  example1Zh: z.string(),
  example2En: z.string(),
  example2Zh: z.string(),
  collocations: z.string(),
  wordFamily: z.string(),
  synonyms: z.string(),
  antonyms: z.string(),
  tipZh: z.string(),
  wordType: z.string(),
  methodPrimary: z.string(),
  methodSecondary: z.string(),
  methodNote: z.string(),
  queueNo: z.number(),
  valueScore: z.number(),
  phonics: z.object({ uk: phonicsRecordShape, us: phonicsRecordShape }),
  familyWords: z.array(
    z.object({
      id: z.number(),
      word: z.string(),
      pos: z.string(),
      cefr: z.string(),
      topic: z.string(),
      valueScore: z.number(),
      meaningsZh: z.string(),
    }),
  ),
  synonymsResolved: z.array(
    z.object({ id: z.number(), word: z.string(), cefr: z.string() }),
  ),
  antonymsResolved: z.array(
    z.object({ id: z.number(), word: z.string(), cefr: z.string() }),
  ),
  relatedChunks: z.array(
    z.object({
      id: z.string(),
      chunk: z.string(),
      pattern: z.string(),
      meaningsZh: z.string(),
      cefr: z.string(),
      category: z.string(),
      chunkType: z.string(),
    }),
  ),
  /** Sentence patterns headed by / containing this word (agree -> agree to do). */
  relatedPatterns: z.array(
    z.object({
      id: z.string(),
      pattern: z.string(),
      meaningsZh: z.string(),
      cefr: z.string(),
      category: z.string(),
      group: z.string(),
      subcategory: z.string(),
    }),
  ),
});

const chunkDetail = z.object({
  id: z.string(),
  chunk: z.string(),
  ipaUk: z.string(),
  ipaUs: z.string(),
  cefr: z.string(),
  category: z.string(),
  subcategory: z.string(),
  meaningsZh: z.string(),
  definitionEn: z.string(),
  example1En: z.string(),
  example1Zh: z.string(),
  example2En: z.string(),
  example2Zh: z.string(),
  collocations: z.string(),
  pattern: z.string(),
  synonyms: z.string(),
  antonyms: z.string(),
  tipZh: z.string(),
  chunkType: z.string(),
  variantOf: z.string(),
  /** Main/variant cross-links so near-duplicates are learned once. */
  variants: z.array(
    z.object({
      id: z.string(),
      chunk: z.string(),
      pattern: z.string(),
      meaningsZh: z.string(),
      cefr: z.string(),
      relation: z.enum(["main", "variant"]),
    }),
  ),
  phonics: z.object({
    uk: z.array(
      z.object({ text: z.string(), record: phonicsRecordShape.nullable() }),
    ),
    us: z.array(
      z.object({ text: z.string(), record: phonicsRecordShape.nullable() }),
    ),
  }),
  /** Head words resolved in the 11,000-word library (reverse link). */
  headWords: z.array(
    z.object({ id: z.number(), word: z.string(), cefr: z.string() }),
  ),
});

const patternDetail = z.object({
  id: z.string(),
  pattern: z.string(),
  cefr: z.string(),
  category: z.string(),
  group: z.string(),
  subcategory: z.string(),
  collocations: z.string(),
  meaningsZh: z.string(),
  definitionEn: z.string(),
  example1En: z.string(),
  example1Zh: z.string(),
  example2En: z.string(),
  example2Zh: z.string(),
  tipZh: z.string(),
  phonics: z.object({
    uk: z.array(
      z.object({ text: z.string(), record: phonicsRecordShape.nullable() }),
    ),
    us: z.array(
      z.object({ text: z.string(), record: phonicsRecordShape.nullable() }),
    ),
  }),
  headWords: z.array(
    z.object({ id: z.number(), word: z.string(), cefr: z.string() }),
  ),
});

const progressShape = z.object({
  status: z.string(),
  depth: z.string(),
  ease: z.number(),
  intervalDays: z.number(),
  reps: z.number(),
  lapses: z.number(),
  correctCount: z.number(),
  wrongCount: z.number(),
  starred: z.boolean(),
  familiarity: z.string().nullable(),
  confidence: z.string().nullable(),
  storedConfidence: z.string().nullable(),
  legacySchedule: z.boolean(),
  scheduleVersion: z.number(),
  dueAt: z.string().nullable(),
  lastReviewedAt: z.string().nullable(),
  mySentence: z.string().nullable(),
});

const settingsShape = z.object({
  dailyNew: z.number(),
  dailyMinutes: z.number(),
  reviewCap: z.number(),
  chunkDaily: z.number(),
  patternDaily: z.number(),
  startCefr: z.string(),
  goalProfile: z.string(),
  accent: z.enum(["en-GB", "en-US"]),
  phonicsEnabled: z.boolean(),
});

const gradeEnum = z.enum(["again", "hard", "good", "easy"]);
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Client timezone offset (Date.getTimezoneOffset) for day-boundary due checks. */
const tzOffsetMinutes = z.number().int().min(-840).max(840).optional();

/** Unified 词库 row: words and chunks share one list skeleton. */
const libraryItemShape = z.object({
  kind: z.enum(["word", "chunk", "pattern"]),
  id: z.string(),
  title: z.string(),
  ipaUk: z.string(),
  ipaUs: z.string(),
  cefr: z.string(),
  meaningsZh: z.string(),
  pattern: z.string(),
  facet: z.string(),
  subcategory: z.string(),
  chunkType: z.string(),
  /** 搭配句型 / 语法句型 for pattern rows, "" otherwise. */
  patternGroup: z.string(),
  variantOfTitle: z.string(),
  headVerb: z.string(),
  valueScore: z.number(),
  depth: z.string(),
  status: z.string(),
  familiarity: z.string().nullable(),
  confidence: z.string().nullable(),
  storedConfidence: z.string().nullable(),
  intervalDays: z.number(),
  legacySchedule: z.boolean(),
  dueAt: z.string().nullable(),
  overdue: z.boolean(),
  due: z.boolean(),
});

/** Chunk categories in learning-path order (not alphabetical). */
const CHUNK_CATEGORY_ORDER = [
  "功能表达",
  "动词短语",
  "场景表达",
  "逻辑连接",
  "名词词组",
  "副词词组",
];

/** 语法句型 categories in learning-path order. 搭配句型 reuses the chunk
 *  taxonomy (CHUNK_CATEGORY_ORDER) for its categories. */
const PATTERN_CATEGORY_ORDER = [
  "动词+to do",
  "动词+doing",
  "动词+宾语+to do",
  "动词+宾语+doing",
  "It句型",
  "比较句型",
  "其他句型",
];

/** Core verbs whose chunks aggregate as a family inside a category. */
const CORE_VERBS = new Set([
  "take", "get", "make", "have", "go", "do", "come", "put", "keep",
  "give", "bring", "set", "look", "turn", "run", "break", "hold",
  "pay", "see", "work", "bring", "carry", "catch", "draw", "fall",
  "find", "follow", "leave", "let", "live", "lose", "meet", "move",
  "pass", "pick", "play", "point", "pull", "reach", "read", "send",
  "show", "sit", "speak", "stand", "stay", "stop", "talk", "tell",
  "think", "try", "use", "walk", "watch", "write",
]);

function chunkHeadVerb(chunk: string): string {
  const first = chunk.toLowerCase().match(/[a-z']+/)?.[0] ?? "";
  return CORE_VERBS.has(first) ? first : "";
}

type WordProgressRow = typeof schema.wordProgress.$inferSelect;
type ChunkProgressRow = typeof schema.chunkProgress.$inferSelect;
type PatternProgressRow = typeof schema.patternProgress.$inferSelect;
type AnyProgressRow = WordProgressRow | ChunkProgressRow | PatternProgressRow;

export type Confidence = "low" | "midLow" | "midHigh" | "high";

/** Stored confidence, or a derivation for legacy rows written before tiers. */
function confidenceOf(
  p: AnyProgressRow | undefined | null,
): Confidence | null {
  if (!p) return null;
  if (p.confidence) return p.confidence;
  if (p.familiarity === "new") return p.status === "learning" ? "low" : "midLow";
  if (p.familiarity === "known")
    return p.status === "mastered" || p.status === "known" ? "high" : "midHigh";
  return null;
}

const STANDARD_INTERVALS: Record<Confidence, number[]> = {
  low: [1, 2, 3],
  midLow: [3, 4, 5],
  midHigh: [30, 60, 90, 135, 180],
  high: [60, 120, 180],
};

/**
 * A pre-P1 schedule whose stored interval/confidence does not match the
 * current confidence model. Rows already written by the current model
 * (scheduleVersion 1), and pre-P1 rows that happen to match it exactly
 * (e.g. 记得 30 天 with stored confidence), are not legacy. Nothing is
 * rewritten on read — alignment is an explicit, confirmed action.
 */
function isLegacySchedule(p: AnyProgressRow | undefined | null): boolean {
  if (!p || !p.dueAt || p.scheduleVersion >= 1) return false;
  const interval = Math.round(p.intervalDays);
  if (p.familiarity) {
    if (!p.confidence) return true;
    return !STANDARD_INTERVALS[p.confidence].includes(interval);
  }
  const anyStandard = new Set(Object.values(STANDARD_INTERVALS).flat());
  return !anyStandard.has(interval);
}

function progressOut(
  p: AnyProgressRow | undefined | null,
): z.infer<typeof progressShape> | null {
  if (!p) return null;
  return {
    status: p.status,
    depth: "depth" in p ? p.depth : "D2",
    ease: p.ease,
    intervalDays: p.intervalDays,
    reps: p.reps,
    lapses: p.lapses,
    correctCount: p.correctCount,
    wrongCount: p.wrongCount,
    starred: p.familiarity === "new",
    familiarity: p.familiarity ?? null,
    confidence: confidenceOf(p),
    storedConfidence: p.confidence ?? null,
    legacySchedule: isLegacySchedule(p),
    scheduleVersion: p.scheduleVersion,
    dueAt: p.dueAt ? p.dueAt.toISOString() : null,
    lastReviewedAt: p.lastReviewedAt ? p.lastReviewedAt.toISOString() : null,
    mySentence: null,
  };
}

async function loadSettings(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.settings).where(eq(schema.settings.id, 1));
  if (rows[0]) return rows[0];
  const [inserted] = await db
    .insert(schema.settings)
    .values({ id: 1 })
    .returning();
  if (!inserted) throw new Error("settings 初始化失败");
  return inserted;
}

function settingsOut(s: typeof schema.settings.$inferSelect) {
  return {
    dailyNew: s.dailyNew,
    dailyMinutes: s.dailyMinutes,
    reviewCap: s.reviewCap,
    chunkDaily: s.chunkDaily,
    patternDaily: s.patternDaily,
    startCefr: s.startCefr,
    goalProfile: s.goalProfile,
    accent: s.accent,
    phonicsEnabled: s.phonicsEnabled !== 0,
  };
}

// ---------- confidence-tier scheduling ----------
//
// One decision scale, four confidence tiers, each with its own check
// interval (words and chunks share the rules; existing due dates are never
// rewritten in bulk — new rules apply from the next decision):
//   忘了 again  low    0–30%   生词本        1–3 days
//   模糊 hard   midLow 40–60%  生词本        3–5 days
//   记得   good   midHigh 70–85% 熟词本·待确认 30 → 60 → 90 → ×1.5 (cap 180)
//   秒懂 easy   high   90–100% 熟词本·已确认 60 → 120 → ×1.5 (cap 180)
// Manual 加入生词本 counts as 模糊 (midLow, 3 days). Reaction time is the
// pre-reveal recall latency only; the client locks it at reveal so the
// preview the learner sees is the interval actually scheduled.

interface SrsState {
  ease: number;
  intervalDays: number;
  reps: number;
  lapses: number;
  wrongCount: number;
}

const CONFIDENCE_FOR_GRADE: Record<string, Confidence> = {
  again: "low",
  hard: "midLow",
  good: "midHigh",
  easy: "high",
};

/** 记得 ladder: first 30, then 60, 90, then ~1.5x growth capped at 180. */
function goodInterval(prevInterval: number): number {
  if (prevInterval < 30) return 30;
  if (prevInterval < 60) return 60;
  if (prevInterval < 90) return 90;
  return Math.min(180, Math.round(prevInterval * 1.5));
}

/** 秒懂 ladder: first 60, a passed 60-day check goes to 120, then ×1.5. */
function easyInterval(prevInterval: number): number {
  if (prevInterval < 60) return 60;
  if (prevInterval < 90) return 120;
  return Math.min(180, Math.round(prevInterval * 1.5));
}

function applyGrade(
  prev: SrsState,
  grade: z.infer<typeof gradeEnum>,
  now: Date,
  responseMs?: number | null,
  cefr?: string,
) {
  let { ease, intervalDays, reps, lapses } = prev;
  const isNew = reps === 0;
  const fast = responseMs != null && responseMs <= 6000;
  const slow = responseMs != null && responseMs >= 25000;
  const failureHistory = lapses >= 1 || prev.wrongCount >= 2;
  if (grade === "again") {
    // 1–3 days: slow / repeated failure / hard (C1+) words pull to 1,
    // fast or first failure pushes to 3, otherwise 2.
    let days = 2;
    if (fast) days += 1;
    if (slow) days -= 1;
    if (isNew || (lapses === 0 && prev.wrongCount === 0)) days += 1;
    if (lapses >= 2 || prev.wrongCount >= 3) days -= 1;
    if (cefr === "C1" || cefr === "C2") days -= 1;
    intervalDays = Math.min(3, Math.max(1, days));
    lapses += isNew ? 0 : 1;
    ease = Math.max(1.3, ease - 0.2);
  } else if (grade === "hard") {
    // 3–5 days: fast 5, slow 3, otherwise 4; failure history pulls down.
    let days = fast ? 5 : slow ? 3 : 4;
    if (failureHistory) days -= 1;
    intervalDays = Math.min(5, Math.max(3, days));
    ease = Math.max(1.3, ease - 0.15);
  } else if (grade === "good") {
    intervalDays = goodInterval(prev.intervalDays);
    if (fast) ease = Math.min(3.0, ease + 0.05);
    if (slow) ease = Math.max(1.3, ease - 0.05);
  } else {
    intervalDays = easyInterval(prev.intervalDays);
    ease = Math.min(3.0, ease + 0.15);
  }
  reps += 1;
  const dueAt = new Date(now.getTime() + intervalDays * 24 * 60 * 60 * 1000);
  const status: "learning" | "review" | "mastered" =
    grade === "easy" ? "mastered" : grade === "again" ? "learning" : "review";
  return {
    ease,
    intervalDays,
    reps,
    lapses,
    dueAt,
    status,
    confidence: CONFIDENCE_FOR_GRADE[grade] ?? ("midLow" as Confidence),
  };
}

function intervalLabel(intervalDays: number): string {
  return `${Math.round(intervalDays)} 天后抽查`;
}

/**
 * Preview of the next interval for each grade, shown under the decision
 * buttons. fast/slow variants let the client show the exact interval for
 * the locked pre-reveal reaction time; label/intervalDays are the base
 * (mid-speed or unmeasured) variant. Same applyGrade as the real grading,
 * so preview and actual due date always agree.
 */
function gradePreviews(prev: SrsState, cefr?: string) {
  const now = new Date();
  return (["again", "hard", "good", "easy"] as const).map((g) => {
    const base = applyGrade({ ...prev }, g, now, null, cefr);
    const fast = applyGrade({ ...prev }, g, now, 2000, cefr);
    const slow = applyGrade({ ...prev }, g, now, 40000, cefr);
    return {
      grade: g,
      label: intervalLabel(base.intervalDays),
      fastLabel: intervalLabel(fast.intervalDays),
      slowLabel: intervalLabel(slow.intervalDays),
      intervalDays: base.intervalDays,
      fastIntervalDays: fast.intervalDays,
      slowIntervalDays: slow.intervalDays,
      confidence: base.confidence,
    };
  });
}

const gradePreviewShape = z.array(
  z.object({
    grade: z.string(),
    label: z.string(),
    fastLabel: z.string(),
    slowLabel: z.string(),
    intervalDays: z.number(),
    fastIntervalDays: z.number(),
    slowIntervalDays: z.number(),
    confidence: z.string(),
  }),
);

function srsStateOf(
  p: AnyProgressRow | undefined | null,
): SrsState {
  return p
    ? {
        ease: p.ease,
        intervalDays: p.intervalDays,
        reps: p.reps,
        lapses: p.lapses,
        wrongCount: p.wrongCount,
      }
    : { ease: 2.5, intervalDays: 0, reps: 0, lapses: 0, wrongCount: 0 };
}

// ---------- due determination (single source of truth) ----------
//
// Day-granularity SRS: an item is due when it is scheduled (graded at
// least once, or in 熟词本 awaiting its check) and its check date falls
// before the start of the learner's tomorrow. Home counts, review /
// chunk / pattern queues, library due groups and the 7-day forecast all
// use isDue/isScheduled with the same dueBefore boundary, so the numbers
// can never disagree. Removing an item from its book keeps the scheduled
// check (familiarity null, dueAt kept) — it still enters the queue on
// its date, and list rows show 未标记 + 抽查日 for that state.

function dayStartUtc(dateStr: string, tzOffset = 0): Date {
  return new Date(Date.parse(`${dateStr}T00:00:00Z`) + tzOffset * 60000);
}

/** Start of the learner's tomorrow; due = scheduled with dueAt before it. */
function dueBeforeFor(localDateStr?: string, tzOffset?: number): Date {
  if (!localDateStr) return new Date();
  return dayStartUtc(shiftDate(localDateStr, 1), tzOffset ?? 0);
}

function isScheduled(p: AnyProgressRow | undefined | null): boolean {
  return Boolean(
    p &&
      p.status !== "known" &&
      (p.reps > 0 || p.familiarity === "known") &&
      p.dueAt,
  );
}

function isDue(
  p: AnyProgressRow | undefined | null,
  dueBefore: Date,
): boolean {
  return Boolean(isScheduled(p) && p?.dueAt && p.dueAt < dueBefore);
}

function isOverdue(
  p: AnyProgressRow | undefined | null,
  localDateStr?: string,
  tzOffset?: number,
): boolean {
  if (!isScheduled(p) || !p?.dueAt) return false;
  const todayStart = localDateStr
    ? dayStartUtc(localDateStr, tzOffset ?? 0)
    : new Date();
  return p.dueAt < todayStart;
}

export type LogEventType =
  | "first"
  | "check"
  | "requeue"
  | "practice"
  | "manual"
  | "quiz"
  | "diagnostic";

/** Semantic event for a grading: formal check only when the item was due. */
function gradeEventType(
  prev: AnyProgressRow | undefined | null,
  dueBefore: Date,
  requeue?: boolean,
): LogEventType {
  if (requeue) return "requeue";
  if (prev && isDue(prev, dueBefore)) return "check";
  if (!prev || (prev.reps === 0 && prev.familiarity !== "known"))
    return "first";
  return "practice";
}

async function saveSentence(
  ctx: Ctx,
  kind: "word" | "chunk" | "pattern",
  itemId: string,
  sentence?: string,
): Promise<void> {
  const text = sentence?.trim().slice(0, 500);
  if (!text) return;
  const db = ctx.db<typeof schema>();
  const existing = await db
    .select()
    .from(schema.userSentences)
    .where(
      and(
        eq(schema.userSentences.kind, kind),
        eq(schema.userSentences.itemId, itemId),
      ),
    );
  if (existing[0]) {
    await db
      .update(schema.userSentences)
      .set({ sentence: text, updatedAt: new Date() })
      .where(
        and(
          eq(schema.userSentences.kind, kind),
          eq(schema.userSentences.itemId, itemId),
        ),
      );
  } else {
    await db
      .insert(schema.userSentences)
      .values({ kind, itemId, sentence: text, updatedAt: new Date() });
  }
}

async function sentenceMap(
  ctx: Ctx,
  kind: "word" | "chunk" | "pattern",
): Promise<Map<string, string>> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.userSentences)
    .where(eq(schema.userSentences.kind, kind));
  return new Map(rows.map((r) => [r.itemId, r.sentence]));
}

function withSentence<T extends { mySentence: string | null }>(
  progress: T | null,
  sentence: string | undefined,
): T | null {
  if (!progress) return progress;
  return { ...progress, mySentence: sentence ?? null };
}

// ---------- word enrichment: family / syn-ant links / related chunks ----------

interface WordIndex {
  byName: Map<string, Word>;
  chunksByToken: Map<string, Chunk[]>;
  patternsByToken: Map<string, SentencePattern[]>;
}

/** Slot / function tokens never count as a pattern's head word. */
const HEAD_SKIP = new Set([
  "something", "somebody", "someone", "doing", "do", "adj", "a", "b",
  "one's", "oneself", "be", "is", "are", "was", "were", "it", "there",
  "the", "an", "to", "of", "for", "with", "on", "in", "at", "by", "from",
  "as", "that", "than",
]);

function phraseTokens(phrase: string): string[] {
  return phrase
    .toLowerCase()
    .split(/[^a-z'-]+/)
    .filter((tok) => tok.length >= 2);
}

let wordIndexCache: Promise<WordIndex> | null = null;

function wordIndex(): Promise<WordIndex> {
  if (!wordIndexCache) {
    wordIndexCache = dataset().then(({ words, chunks, patterns }) => {
      const byName = new Map<string, Word>();
      for (const w of words) {
        const key = w.word.toLowerCase();
        if (!byName.has(key)) byName.set(key, w);
      }
      const chunksByToken = new Map<string, Chunk[]>();
      for (const c of chunks) {
        const tokens = new Set(
          `${c.chunk} ${c.pattern}`
            .toLowerCase()
            .split(/[^a-z'-]+/)
            .filter((t) => t.length >= 2),
        );
        for (const t of tokens) {
          const list = chunksByToken.get(t) ?? [];
          list.push(c);
          chunksByToken.set(t, list);
        }
      }
      const patternsByToken = new Map<string, SentencePattern[]>();
      for (const pat of patterns) {
        for (const tok of new Set(phraseTokens(pat.pattern))) {
          const list = patternsByToken.get(tok) ?? [];
          list.push(pat);
          patternsByToken.set(tok, list);
        }
      }
      return { byName, chunksByToken, patternsByToken };
    });
  }
  return wordIndexCache;
}

/** Attach resolved word-family links, syn/ant links and related chunks. */
async function enrichWord(word: Word): Promise<z.infer<typeof wordDetail>> {
  const { byName, chunksByToken, patternsByToken } = await wordIndex();
  const { phonicsByWordId } = await dataset();
  const familyWords: z.infer<typeof wordDetail>["familyWords"] = [];
  for (const part of word.wordFamily.split(";")) {
    const m = part.trim().match(/^([A-Za-z][A-Za-z' -]*?)(?:\s*\(([^)]+)\))?$/);
    if (!m) continue;
    const name = (m[1] ?? "").trim();
    const linked = byName.get(name.toLowerCase());
    if (!linked || linked.id === word.id) continue;
    if (familyWords.some((f) => f.id === linked.id)) continue;
    familyWords.push({
      id: linked.id,
      word: linked.word,
      pos: (m[2] ?? "").trim(),
      cefr: linked.cefr,
      topic: linked.topic,
      valueScore: linked.valueScore,
      meaningsZh: linked.meaningsZh,
    });
  }
  const resolveList = (raw: string) =>
    raw
      .split(/[,;]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .flatMap((name) => {
        const linked = byName.get(name.toLowerCase());
        return linked && linked.id !== word.id
          ? [{ id: linked.id, word: linked.word, cefr: linked.cefr }]
          : [];
      })
      .slice(0, 8);
  const related = (chunksByToken.get(word.word.toLowerCase()) ?? [])
    .slice()
    .sort((a, b) => {
      const score = (c: Chunk) =>
        (c.chunk.toLowerCase().startsWith(word.word.toLowerCase()) ? 0 : 1) +
        cefrIndex(c.cefr) / 10;
      return score(a) - score(b);
    })
    .slice(0, 6)
    .map((c) => ({
      id: c.id,
      chunk: c.chunk,
      pattern: c.pattern,
      meaningsZh: displayChunkMeanings(c.meaningsZh),
      cefr: c.cefr,
      category: c.category,
      chunkType: c.chunkType,
    }));
  // Patterns headed by this word first (agree -> agree with / agree on
  // something [搭配句型], agree to do [语法句型]), then patterns merely
  // containing it. Cap each group separately so the 300 搭配 never crowd
  // out the 100 语法 (and vice versa) in the word-detail tab.
  const patternScore = (pat: SentencePattern) =>
    (phraseTokens(pat.pattern).find((tok) => !HEAD_SKIP.has(tok)) ===
    word.word.toLowerCase()
      ? 0
      : 1) +
    cefrIndex(pat.cefr) / 10;
  const sortedPatterns = (patternsByToken.get(word.word.toLowerCase()) ?? [])
    .slice()
    .sort(
      (a, b) =>
        patternScore(a) - patternScore(b) ||
        a.pattern.localeCompare(b.pattern),
    );
  const relatedPatterns = [
    ...sortedPatterns.filter((pat) => pat.group === "搭配句型").slice(0, 5),
    ...sortedPatterns.filter((pat) => pat.group === "语法句型").slice(0, 5),
  ]
    .sort(
      (a, b) =>
        patternScore(a) - patternScore(b) ||
        a.pattern.localeCompare(b.pattern),
    )
    .map((pat) => ({
      id: pat.id,
      pattern: pat.pattern,
      meaningsZh: displayChunkMeanings(pat.meaningsZh),
      cefr: pat.cefr,
      category: pat.category,
      group: pat.group,
      subcategory: pat.subcategory,
    }));
  return {
    ...word,
    phonics: phonicsByWordId.get(word.id) ?? {
      uk: EMPTY_PHONICS,
      us: EMPTY_PHONICS,
    },
    familyWords,
    synonymsResolved: resolveList(word.synonyms),
    antonymsResolved: resolveList(word.antonyms),
    relatedChunks: related,
    relatedPatterns,
  };
}

/**
 * Head words of a chunk/pattern phrase, resolved in the word library for
 * the reverse link (keep an eye out for something -> keep, eye). Slot and
 * function tokens are skipped; at most two, in phrase order.
 */
async function headWordsOf(
  phrase: string,
): Promise<{ id: number; word: string; cefr: string }[]> {
  const { byName } = await wordIndex();
  const out: { id: number; word: string; cefr: string }[] = [];
  for (const tok of phraseTokens(phrase)) {
    if (HEAD_SKIP.has(tok)) continue;
    const linked = byName.get(tok);
    if (!linked || out.some((h) => h.id === linked.id)) continue;
    out.push({ id: linked.id, word: linked.word, cefr: linked.cefr });
    if (out.length >= 2) break;
  }
  return out;
}

/**
 * Chunk meanings carry inconsistent POS prefixes in the source library
 * (phr. 754 / n. 86 / adv. 75 / none 184). The data keeps the original for
 * traceability; every display surface strips the prefix and shows the
 * chunk type instead, so 句型框/社交套话 never read as "phr. …".
 */
function displayChunkMeanings(meaningsZh: string): string {
  return meaningsZh
    .split("|")
    .map((sense) => sense.trim().replace(/^(phr|n|adv|prep|adj|v)\.\s+/, ""))
    .join(" | ");
}

/** Chunk detail with phonics parts and main/variant cross-links attached. */
async function chunkOut(
  chunk: Chunk,
): Promise<z.infer<typeof chunkDetail>> {
  const { phonicsByChunkId, chunks, chunkById } = await dataset();
  const variants: z.infer<typeof chunkDetail>["variants"] = [];
  if (chunk.variantOf) {
    const main = chunkById.get(chunk.variantOf);
    if (main) {
      variants.push({
        id: main.id,
        chunk: main.chunk,
        pattern: main.pattern,
        meaningsZh: displayChunkMeanings(main.meaningsZh),
        cefr: main.cefr,
        relation: "main",
      });
    }
  }
  for (const c of chunks) {
    if (c.variantOf === chunk.id) {
      variants.push({
        id: c.id,
        chunk: c.chunk,
        pattern: c.pattern,
        meaningsZh: displayChunkMeanings(c.meaningsZh),
        cefr: c.cefr,
        relation: "variant",
      });
    }
  }
  return {
    ...chunk,
    meaningsZh: displayChunkMeanings(chunk.meaningsZh),
    variants,
    phonics: phonicsByChunkId.get(chunk.id) ?? { uk: [], us: [] },
    headWords: await headWordsOf(chunk.chunk),
  };
}

/** Sentence-pattern detail with phonics parts and head-word links. */
async function patternOut(
  pattern: SentencePattern,
): Promise<z.infer<typeof patternDetail>> {
  const { phonicsByPatternId } = await dataset();
  return {
    ...pattern,
    meaningsZh: displayChunkMeanings(pattern.meaningsZh),
    phonics: phonicsByPatternId.get(pattern.id) ?? { uk: [], us: [] },
    headWords: await headWordsOf(pattern.pattern),
  };
}

// ---------- date helpers (localDate strings from the client) ----------

function shiftDate(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function streakFrom(dates: Set<string>, today: string): number {
  let cursor = dates.has(today) ? today : shiftDate(today, -1);
  let streak = 0;
  while (dates.has(cursor)) {
    streak += 1;
    cursor = shiftDate(cursor, -1);
  }
  return streak;
}

async function todayCounts(ctx: Ctx, today: string) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.reviewLog)
    .where(eq(schema.reviewLog.localDate, today));
  // Distinct items per category: a same-session requeue （同组巩固） is a
  // second grade on the same item and must not inflate today's counts.
  const newWords = new Set<string>();
  const reviewWords = new Set<string>();
  const chunkItems = new Set<string>();
  const patternItems = new Set<string>();
  let quiz = 0;
  let quizCorrect = 0;
  for (const r of rows) {
    if (r.eventType === "manual" || r.eventType === "diagnostic") continue;
    if (r.mode === "learn" && r.kind === "word") newWords.add(r.itemId);
    else if (r.mode === "review") reviewWords.add(r.itemId);
    else if (r.mode === "chunk") chunkItems.add(r.itemId);
    else if (r.mode === "pattern") patternItems.add(r.itemId);
    else if (r.mode.startsWith("quiz")) {
      quiz += 1;
      if (r.correct === 1) quizCorrect += 1;
    }
  }
  return {
    newLearned: newWords.size,
    reviews: reviewWords.size,
    chunks: chunkItems.size,
    patterns: patternItems.size,
    quiz,
    quizCorrect,
  };
}

/**
 * Daily chunk/pattern allowance (P1 closure): due checks always come
 * first and may exceed the daily target when there is a backlog; new
 * items only fill what is left of today's target after today's
 * practice and the due queue. `extra` is the explicit 加练一组 entry
 * (one more group beyond the target); an explicit `limit` caps the
 * whole group. Daily setting 0 means due-only unless extra is chosen.
 */
function dailyAllowance(
  dailySetting: number,
  todayDone: number,
  dueCount: number,
  extra: boolean,
  limit?: number,
): { dueCap: number; freshAllowance: number; dailyRemaining: number } {
  const dailyRemaining = Math.max(0, dailySetting - todayDone);
  if (limit !== undefined) {
    return {
      dueCap: limit,
      freshAllowance: Math.max(0, limit - Math.min(dueCount, limit)),
      dailyRemaining,
    };
  }
  if (extra) {
    return {
      dueCap: dueCount,
      freshAllowance: dailySetting > 0 ? dailySetting : 5,
      dailyRemaining,
    };
  }
  return {
    dueCap: dueCount,
    freshAllowance: Math.max(0, dailySetting - todayDone - dueCount),
    dailyRemaining,
  };
}

/**
 * New-word candidates. A word is still "new" when it has no progress row, or
 * when its row is only a 生词本 mark / depth choice (reps 0, no due date) —
 * marking a word as 生词 must never bury it from the queue. Unlearned 生词本
 * words come first, then the CEFR-layer + value-score queue.
 */
function newWordCandidates(
  words: Word[],
  progress: Map<number, WordProgressRow>,
  startCefr: string,
  goalProfile: string,
): Word[] {
  const startIdx = cefrIndex(startCefr);
  const boost = new Set(GOAL_TOPIC_BOOST[goalProfile] ?? []);
  const isUnlearned = (w: Word) => {
    const p = progress.get(w.id);
    // reps 0 = never graded. A manual 生词本 mark carries a 3-day check
    // date but must still be learned first, so dueAt does not exclude it;
    // 熟词本 words are the only reps-0 rows kept out of the new queue.
    return !p || (p.reps === 0 && p.familiarity !== "known");
  };
  return words
    .filter((w) => isUnlearned(w) && (progress.get(w.id)?.familiarity === "new" || cefrIndex(w.cefr) >= startIdx))
    .sort((a, b) => {
      const aBook = progress.get(a.id)?.familiarity === "new" ? 0 : 1;
      const bBook = progress.get(b.id)?.familiarity === "new" ? 0 : 1;
      if (aBook !== bBook) return aBook - bBook;
      const layer = cefrIndex(a.cefr) - cefrIndex(b.cefr);
      if (layer !== 0) return layer;
      const score = (w: Word) => w.valueScore + (boost.has(w.topic) ? 2 : 0);
      return score(b) - score(a) || a.queueNo - b.queueNo;
    });
}

/** Familiarity transition shared by grading and manual marking. */
function familiarityForGrade(grade: string): "new" | "known" {
  return grade === "again" || grade === "hard" ? "new" : "known";
}

interface ManualState {
  status: "learning" | "review" | "mastered" | "known";
  intervalDays: number;
  reps: number;
  starred: number;
  familiarity: "new" | "known" | null;
  confidence: Confidence | null;
  dueAt: Date | null;
  scheduleVersion: number;
  firstLearnedAt: Date | null;
}

/**
 * Manual marks write the same confidence tiers as grading — the detail
 * page's bottom four grades map here: unknown = 忘了 (low, 1–3 days),
 * unsure = 模糊 (midLow, 3–5 days), known = 记得 (midHigh, 30-day
 * ladder), master = 秒懂 (high, 60-day ladder). Boundary rules (P1):
 *  - tapping the current tier again extends the schedule from today
 *    (next ladder step / at least the current interval);
 *  - upgrading never shortens the existing check date （秒懂 cannot
 *    cut a long interval back to 60 days);
 *  - downgrading never postpones the existing check date.
 * Removing a mark (unstar/unmark) never moves the scheduled check and
 * keeps scheduleVersion, so a legacy schedule stays labelled legacy.
 */
const CONFIDENCE_RANK: Record<Confidence, number> = {
  low: 0,
  midLow: 1,
  midHigh: 2,
  high: 3,
};

function applyManualMark(
  base: ManualState & { ease: number; lapses: number; wrongCount: number },
  action: "star" | "unstar" | "known" | "master" | "unmark" | "unknown" | "unsure",
  now: Date,
  cefr?: string,
): void {
  const day = 24 * 60 * 60 * 1000;
  if (action === "unstar" || action === "unmark") {
    base.familiarity = null;
    base.starred = 0;
    base.confidence = null;
    if (base.status === "mastered" || base.status === "known") base.status = "review";
    // dueAt / intervalDays / scheduleVersion deliberately unchanged.
    return;
  }
  const targetConfidence: Confidence =
    action === "unknown"
      ? "low"
      : action === "unsure" || action === "star"
        ? "midLow"
        : action === "known"
          ? "midHigh"
          : "high";
  const prevConfidence = base.confidence;
  const prevInterval = base.intervalDays;
  const prevDueAt = base.dueAt;
  let targetInterval: number;
  if (action === "unknown" || action === "unsure") {
    targetInterval = applyGrade(
      {
        ease: base.ease,
        intervalDays: base.intervalDays,
        reps: base.reps,
        lapses: base.lapses,
        wrongCount: base.wrongCount,
      },
      action === "unknown" ? "again" : "hard",
      now,
      null,
      cefr,
    ).intervalDays;
  } else if (action === "star") {
    targetInterval = 3;
  } else if (action === "known") {
    targetInterval = goodInterval(prevInterval);
  } else {
    targetInterval = easyInterval(prevInterval);
  }
  let dueAt = new Date(now.getTime() + targetInterval * day);
  const prevRank = prevConfidence ? CONFIDENCE_RANK[prevConfidence] : null;
  const targetRank = CONFIDENCE_RANK[targetConfidence];
  if (prevDueAt && prevRank !== null) {
    if (targetRank >= prevRank) {
      // Same tier （延排期） or upgrade: never move the check earlier,
      // and same-tier keeps at least the current interval length.
      if (targetRank === prevRank) {
        dueAt = new Date(
          Math.max(dueAt.getTime(), now.getTime() + prevInterval * day),
        );
      }
      if (prevDueAt > dueAt) dueAt = prevDueAt;
    } else if (prevDueAt > now && prevDueAt < dueAt) {
      // Downgrade: keep the sooner existing check date.
      dueAt = prevDueAt;
    }
  }
  base.familiarity = targetRank <= 1 ? "new" : "known";
  base.starred = base.familiarity === "new" ? 1 : 0;
  base.confidence = targetConfidence;
  base.status =
    action === "master"
      ? "mastered"
      : action === "unknown"
        ? "learning"
        : base.reps > 0 || base.familiarity === "known"
          ? "review"
          : "learning";
  base.dueAt = dueAt;
  base.intervalDays = Math.max(
    1,
    Math.ceil((dueAt.getTime() - now.getTime()) / day),
  );
  base.scheduleVersion = 1;
  if (base.familiarity === "known") {
    base.firstLearnedAt = base.firstLearnedAt ?? now;
  }
}

/**
 * Exact manual-transition previews for the detail page's four tiles,
 * simulated with applyManualMark so the days shown (including
 * current-tier extension and downgrade caps) are the days scheduled.
 */
function manualPreviews(
  prev: AnyProgressRow | undefined | null,
  cefr?: string,
) {
  const now = new Date();
  const actions = [
    ["again", "unknown"],
    ["hard", "unsure"],
    ["good", "known"],
    ["easy", "master"],
  ] as const;
  return actions.map(([grade, action]) => {
    const base: ManualState & { ease: number; lapses: number; wrongCount: number } = {
      status: prev?.status ?? "learning",
      intervalDays: prev?.intervalDays ?? 0,
      reps: prev?.reps ?? 0,
      starred: prev?.starred ?? 0,
      familiarity: prev?.familiarity ?? null,
      confidence: confidenceOf(prev),
      dueAt: prev?.dueAt ?? null,
      scheduleVersion: prev?.scheduleVersion ?? 0,
      firstLearnedAt: prev?.firstLearnedAt ?? null,
      ease: prev?.ease ?? 2.5,
      lapses: prev?.lapses ?? 0,
      wrongCount: prev?.wrongCount ?? 0,
    };
    applyManualMark(base, action, now, cefr);
    const label = intervalLabel(base.intervalDays);
    return {
      grade,
      label,
      fastLabel: label,
      slowLabel: label,
      intervalDays: base.intervalDays,
      fastIntervalDays: base.intervalDays,
      slowIntervalDays: base.intervalDays,
      confidence: base.confidence ?? "midLow",
    };
  });
}

const shuffle = <T,>(arr: T[]): T[] => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = a[i] as T;
    a[i] = a[j] as T;
    a[j] = tmp;
  }
  return a;
};

type ReviewLogRow = typeof schema.reviewLog.$inferSelect;

/**
 * Formal checks only — the single口径 shared by stats and the weekly
 * review. New rows carry eventType; legacy rows are inferred from the
 * previous scheduling event's due date, which excludes first learning,
 * same-session requeues, early practice, manual marks, diagnostics and
 * quizzes. Passing means 记得/秒懂； 模糊 does not pass.
 */
function formalCheckRows(log: ReviewLogRow[], tzOffsetMinutes: number): ReviewLogRow[] {
  const formalCheckIds = new Set<number>();
  const prevDueByItem = new Map<string, number>();
  const chronological = [...log].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id,
  );
  for (const r of chronological) {
    const key = `${r.kind}:${r.itemId}`;
    const isGrade =
      (r.mode === "review" || r.mode === "chunk" || r.mode === "pattern") &&
      ["again", "hard", "good", "easy"].includes(r.grade);
    if (isGrade) {
      if (r.eventType) {
        if (r.eventType === "check") formalCheckIds.add(r.id);
      } else {
        const prevDue = prevDueByItem.get(key);
        const dayEnd = dayStartUtc(shiftDate(r.localDate, 1), tzOffsetMinutes).getTime();
        if (prevDue != null && prevDue < dayEnd && (r.prevIntervalDays ?? 0) > 0) {
          formalCheckIds.add(r.id);
        }
      }
    }
    const schedules =
      (r.intervalDays ?? 0) > 0 &&
      !["unstar", "unmark", "reset", "depth"].includes(r.grade) &&
      !(r.mode.startsWith("quiz") && r.correct === 1);
    if (schedules) {
      prevDueByItem.set(
        key,
        r.createdAt.getTime() + (r.intervalDays ?? 0) * 24 * 60 * 60 * 1000,
      );
    }
  }
  return log.filter(
    (r) =>
      formalCheckIds.has(r.id) &&
      r.prevConfidence != null &&
      ["again", "hard", "good", "easy"].includes(r.grade),
  );
}


interface LegacyPlanEntry {
  kind: "word" | "chunk" | "pattern";
  itemId: string;
  title: string;
  row: AnyProgressRow;
  confidence: Confidence;
  alignedFamiliarity: "new" | "known" | null;
  alignedIntervalDays: number;
  alignedDueAt: Date;
}

/**
 * One-time legacy alignment plan (never applied silently): each legacy
 * row keeps its original decision date (lastReviewedAt, else
 * dueAt - interval) and only the interval is re-expressed in the
 * current confidence model — e.g. 熟词本 2 天 -> 记得 30 天，
 * 已确认 45 天 -> 秒懂 60 天. Familiarity follows the stored/effective
 * confidence; rows removed from their book stay removed.
 */
async function legacyAlignmentPlan(ctx: Ctx): Promise<LegacyPlanEntry[]> {
  const db = ctx.db<typeof schema>();
  const { wordById, chunkById, patternById } = await dataset();
  const day = 24 * 60 * 60 * 1000;
  const entries: LegacyPlanEntry[] = [];
  const add = (
    kind: LegacyPlanEntry["kind"],
    itemId: string,
    title: string,
    row: AnyProgressRow,
    cefr?: string,
  ) => {
    if (!isLegacySchedule(row) || !row.dueAt) return;
    const confidence: Confidence =
      confidenceOf(row) ??
      (row.intervalDays >= 30 ? "high" : row.intervalDays >= 3 ? "midLow" : "low");
    const prevInterval = Math.round(row.intervalDays);
    let alignedIntervalDays: number;
    if (STANDARD_INTERVALS[confidence].includes(prevInterval)) {
      alignedIntervalDays = prevInterval;
    } else if (confidence === "low" || confidence === "midLow") {
      alignedIntervalDays = applyGrade(
        srsStateOf(row),
        confidence === "low" ? "again" : "hard",
        new Date(),
        null,
        cefr,
      ).intervalDays;
    } else {
      alignedIntervalDays =
        STANDARD_INTERVALS[confidence].find((n) => n >= prevInterval) ??
        STANDARD_INTERVALS[confidence][STANDARD_INTERVALS[confidence].length - 1] ??
        prevInterval;
    }
    const decisionAt =
      row.lastReviewedAt ??
      new Date(row.dueAt.getTime() - prevInterval * day);
    entries.push({
      kind,
      itemId,
      title,
      row,
      confidence,
      alignedFamiliarity: row.familiarity
        ? confidence === "low" || confidence === "midLow"
          ? "new"
          : "known"
        : null,
      alignedIntervalDays,
      alignedDueAt: new Date(decisionAt.getTime() + alignedIntervalDays * day),
    });
  };
  for (const row of await db.select().from(schema.wordProgress)) {
    const w = wordById.get(row.wordId);
    if (w) add("word", String(row.wordId), w.word, row, w.cefr);
  }
  for (const row of await db.select().from(schema.chunkProgress)) {
    const c = chunkById.get(row.chunkId);
    if (c) add("chunk", row.chunkId, c.chunk, row, c.cefr);
  }
  for (const row of await db.select().from(schema.patternProgress)) {
    const pat = patternById.get(row.patternId);
    if (pat) add("pattern", row.patternId, pat.pattern, row, pat.cefr);
  }
  return entries.sort(
    (a, b) => (a.row.dueAt?.getTime() ?? 0) - (b.row.dueAt?.getTime() ?? 0),
  );
}

export const Actions = {
  getHome: defineAction({
    description:
      "今日总览：到期复习数（含词块/句型到期）、今日新词/复习/词块/句型/测验完成量、连续学习天数、学习总量（含句型生/熟计数）、诊断状态与下一批新词预览。",
    request: z.object({ localDate, tzOffsetMinutes }),
    response: z.object({
      settings: settingsShape,
      dueWords: z.number(),
      dueChunks: z.number(),
      duePatterns: z.number(),
      newRemainingToday: z.number(),
      today: z.object({
        newLearned: z.number(),
        reviews: z.number(),
        chunks: z.number(),
        patterns: z.number(),
        quiz: z.number(),
        quizCorrect: z.number(),
      }),
      streak: z.number(),
      learnedWords: z.number(),
      knownWords: z.number(),
      masteredWords: z.number(),
      newBookWords: z.number(),
      knownBookWords: z.number(),
      newBookChunks: z.number(),
      knownBookChunks: z.number(),
      chunksStarted: z.number(),
      newBookPatterns: z.number(),
      knownBookPatterns: z.number(),
      patternsStarted: z.number(),
      collocationPatternsStarted: z.number(),
      grammarPatternsStarted: z.number(),
      totalWords: z.number(),
      totalChunks: z.number(),
      totalPatterns: z.number(),
      totalCollocationPatterns: z.number(),
      totalGrammarPatterns: z.number(),
      diagnostic: z
        .object({
          takenLocalDate: z.string(),
          correct: z.number(),
          total: z.number(),
          estimatedKnown: z.number(),
          suggestedStart: z.string(),
        })
        .nullable(),
      diagnosticInProgress: z.number(),
      nextNew: z.array(
        z.object({
          id: z.number(),
          word: z.string(),
          ipaUk: z.string(),
          ipaUs: z.string(),
          cefr: z.string(),
          topic: z.string(),
          meaningsZh: z.string(),
          valueScore: z.number(),
          depth: z.string(),
          familiarity: z.string().nullable(),
          confidence: z.string().nullable(),
          legacySchedule: z.boolean(),
          dueAt: z.string().nullable(),
        }),
      ),
      chunkDailyRemaining: z.number(),
      patternDailyRemaining: z.number(),
      legacyScheduleTotal: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes);
      const wp = await db.select().from(schema.wordProgress);
      const { words, chunks, chunkById, patterns, patternById } = await dataset();
      // Progress rows for chunks removed from the library (old 588-only ids)
      // never count toward books/due/started; overlapping ids keep theirs.
      const cp = (await db.select().from(schema.chunkProgress)).filter((p) =>
        chunkById.has(p.chunkId),
      );
      const dueWords = wp.filter(
        (p) => isDue(p, dueBefore),
      ).length;
      const dueChunks = cp.filter(
        (p) => isDue(p, dueBefore),
      ).length;
      const pp = (await db.select().from(schema.patternProgress)).filter((p) =>
        patternById.has(p.patternId),
      );
      const duePatterns = pp.filter(
        (p) => isDue(p, dueBefore),
      ).length;
      const today = await todayCounts(ctx, args.localDate);
      const logDates = await db
        .select({ localDate: schema.reviewLog.localDate, mode: schema.reviewLog.mode })
        .from(schema.reviewLog)
        .orderBy(desc(schema.reviewLog.localDate))
        .limit(2000);
      const streak = streakFrom(
        new Set(logDates.filter((r) => r.mode !== "manual" && r.mode !== "diagnostic").map((r) => r.localDate)),
        args.localDate,
      );
      const diagRows = await db
        .select()
        .from(schema.diagnosticResults)
        .orderBy(desc(schema.diagnosticResults.id))
        .limit(1);
      const stateRows = await db
        .select()
        .from(schema.diagnosticState)
        .where(eq(schema.diagnosticState.id, 1));
      let inProgress = 0;
      if (stateRows[0]) {
        try {
          const parsed = JSON.parse(stateRows[0].answersJson) as unknown[];
          inProgress = Array.isArray(parsed) ? parsed.length : 0;
        } catch {
          inProgress = 0;
        }
      }
      const candidates = newWordCandidates(
        words,
        new Map(wp.map((p) => [p.wordId, p])),
        settings.startCefr,
        settings.goalProfile,
      );
      return {
        settings: settingsOut(settings),
        dueWords,
        dueChunks,
        duePatterns,
        newRemainingToday: Math.max(0, settings.dailyNew - today.newLearned),
        today,
        streak,
        learnedWords: wp.filter((p) => p.reps > 0 || p.familiarity === "known").length,
        knownWords: wp.filter((p) => p.familiarity === "known").length,
        masteredWords: wp.filter((p) => p.familiarity === "known" && p.status === "mastered").length,
        newBookWords: wp.filter((p) => p.familiarity === "new").length,
        knownBookWords: wp.filter((p) => p.familiarity === "known").length,
        newBookChunks: cp.filter((p) => p.familiarity === "new").length,
        knownBookChunks: cp.filter((p) => p.familiarity === "known").length,
        chunksStarted: cp.filter((p) => p.reps > 0 || p.familiarity === "known").length,
        newBookPatterns: pp.filter((p) => p.familiarity === "new").length,
        knownBookPatterns: pp.filter((p) => p.familiarity === "known").length,
        patternsStarted: pp.filter((p) => p.reps > 0 || p.familiarity === "known").length,
        collocationPatternsStarted: pp.filter(
          (p) =>
            patternById.get(p.patternId)?.group === "搭配句型" &&
            (p.reps > 0 || p.familiarity === "known"),
        ).length,
        grammarPatternsStarted: pp.filter(
          (p) =>
            patternById.get(p.patternId)?.group === "语法句型" &&
            (p.reps > 0 || p.familiarity === "known"),
        ).length,
        totalWords: words.length,
        totalChunks: chunks.length,
        totalPatterns: patterns.length,
        totalCollocationPatterns: patterns.filter((pat) => pat.group === "搭配句型").length,
        totalGrammarPatterns: patterns.filter((pat) => pat.group === "语法句型").length,
        diagnostic: diagRows[0]
          ? {
              takenLocalDate: diagRows[0].takenLocalDate,
              correct: diagRows[0].correct,
              total: diagRows[0].total,
              estimatedKnown: diagRows[0].estimatedKnown,
              suggestedStart: diagRows[0].suggestedStart,
            }
          : null,
        diagnosticInProgress: inProgress,
        nextNew: candidates.slice(0, 6).map((w) => ({
          id: w.id,
          word: w.word,
          ipaUk: w.ipaUk,
          ipaUs: w.ipaUs,
          cefr: w.cefr,
          topic: w.topic,
          meaningsZh: w.meaningsZh,
          valueScore: w.valueScore,
          depth: defaultDepth(w.valueScore),
          familiarity: wp.find((p) => p.wordId === w.id)?.familiarity ?? null,
          confidence: confidenceOf(wp.find((p) => p.wordId === w.id)),
          legacySchedule: isLegacySchedule(wp.find((p) => p.wordId === w.id)),
          dueAt: wp.find((p) => p.wordId === w.id)?.dueAt?.toISOString() ?? null,
        })),
        chunkDailyRemaining: Math.max(0, settings.chunkDaily - today.chunks),
        patternDailyRemaining: Math.max(0, settings.patternDaily - today.patterns),
        legacyScheduleTotal:
          wp.filter(isLegacySchedule).length +
          cp.filter(isLegacySchedule).length +
          pp.filter(isLegacySchedule).length,
      };
    },
  }),

  updateSettings: defineAction({
    description:
      "更新学习设置：每日新词数、每日分钟、每组复习数（复习上限，单次复习取到期词的上限，改后下一组立即生效）、每日词块数、每日句型数、起始 CEFR 层、目标画像、主攻口音（en-GB 英音 / en-US 美音）与自然拼读拆分开关。",
    request: z.object({
      dailyNew: z.number().int().min(1).max(60).optional(),
      dailyMinutes: z.number().int().min(5).max(300).optional(),
      reviewCap: z.number().int().min(10).max(400).optional(),
      chunkDaily: z.number().int().min(0).max(40).optional(),
      patternDaily: z.number().int().min(0).max(40).optional(),
      startCefr: z.enum(CEFR_LEVELS).optional(),
      goalProfile: z.enum(["未定", "备考", "职场", "口语", "学术"]).optional(),
      accent: z.enum(["en-GB", "en-US"]).optional(),
      phonicsEnabled: z.boolean().optional(),
    }),
    response: z.object({ settings: settingsShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await loadSettings(ctx);
      const { phonicsEnabled, ...rest } = args;
      const [updated] = await db
        .update(schema.settings)
        .set({
          ...rest,
          ...(phonicsEnabled !== undefined
            ? { phonicsEnabled: phonicsEnabled ? 1 : 0 }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.settings.id, 1))
        .returning();
      ctx.invalidateQueries();
      return { settings: settingsOut(updated ?? (await loadSettings(ctx))) };
    },
  }),

  getStudyQueue: defineAction({
    description:
      "取一组学习卡：mode=new 按起始层与价值分（叠加目标画像主题权重）取未学新词；mode=review 按到期时间取到期词。",
    request: z.object({
      mode: z.enum(["new", "review"]),
      limit: z.number().int().min(1).max(400).optional(),
      localDate,
      tzOffsetMinutes,
    }),
    response: z.object({
      items: z.array(
        z.object({
          word: wordDetail,
          progress: progressShape.nullable(),
          suggestedDepth: z.string(),
          gradePreviews: gradePreviewShape,
        }),
      ),
      dueTotal: z.number(),
      newRemainingToday: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const wp = await db.select().from(schema.wordProgress);
      const byId = new Map(wp.map((p) => [p.wordId, p]));
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes);
      const due = wp
        .filter((p) => isDue(p, dueBefore))
        .sort(
          (a, b) =>
            (a.familiarity === "new" ? 0 : 1) - (b.familiarity === "new" ? 0 : 1) ||
            (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0),
        );
      const today = await todayCounts(ctx, args.localDate);
      const newRemainingToday = Math.max(0, settings.dailyNew - today.newLearned);
      const { wordById } = await dataset();
      let picked: Word[] = [];
      if (args.mode === "review") {
        const limit = args.limit ?? settings.reviewCap;
        picked = due
          .slice(0, limit)
          .map((p) => wordById.get(p.wordId))
          .filter((w): w is Word => Boolean(w));
      } else {
        const limit = args.limit ?? Math.max(newRemainingToday, 0);
        picked = newWordCandidates(
          (await dataset()).words,
          new Map(wp.map((p) => [p.wordId, p])),
          settings.startCefr,
          settings.goalProfile,
        ).slice(0, limit);
      }
      const sentences = await sentenceMap(ctx, "word");
      return {
        items: await Promise.all(
          picked.map(async (w) => {
            const p = byId.get(w.id);
            return {
              word: await enrichWord(w),
              progress: withSentence(progressOut(p), sentences.get(String(w.id))),
              suggestedDepth: p?.depth ?? defaultDepth(w.valueScore),
              gradePreviews: gradePreviews(srsStateOf(p), w.cefr),
            };
          }),
        ),
        dueTotal: due.length,
        newRemainingToday,
      };
    },
  }),

  gradeWord: defineAction({
    description:
      "给一个单词评分：忘了（低置信，进生词本，1–3 天后抽查）/模糊（中低，进生词本，3–5 天）/记得（中高，进熟词本待确认，30 天起）/秒懂（高，进熟词本已确认，60 天起）。responseMs 只计展开释义前的回忆时间。",
    request: z.object({
      wordId: z.number().int().positive(),
      grade: gradeEnum,
      mode: z.enum(["learn", "review"]),
      depth: z.enum(["D1", "D2", "D3"]).optional(),
      responseMs: z.number().int().min(0).max(3600000).optional(),
      sentence: z.string().max(500).optional(),
      requeue: z.boolean().optional(),
      localDate,
      tzOffsetMinutes,
    }),
    response: z.object({
      progress: progressShape,
      nextLabel: z.string(),
      logId: z.number(),
      gradePreviews: gradePreviewShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { wordById } = await dataset();
      const word = wordById.get(args.wordId);
      if (!word) throw new Error("词库中没有这个词");
      const existing = await db
        .select()
        .from(schema.wordProgress)
        .where(eq(schema.wordProgress.wordId, args.wordId));
      const prev = existing[0];
      const now = new Date();
      const srs = applyGrade(
        srsStateOf(prev),
        args.grade,
        now,
        args.responseMs ?? null,
        word.cefr,
      );
      const correct = args.grade === "again" ? 0 : 1;
      const values = {
        wordId: args.wordId,
        status: srs.status,
        depth: args.depth ?? prev?.depth ?? defaultDepth(word.valueScore),
        ease: srs.ease,
        intervalDays: srs.intervalDays,
        reps: srs.reps,
        lapses: srs.lapses,
        correctCount: (prev?.correctCount ?? 0) + correct,
        wrongCount: (prev?.wrongCount ?? 0) + (1 - correct),
        starred: familiarityForGrade(args.grade) === "new" ? 1 : 0,
        familiarity: familiarityForGrade(args.grade),
        confidence: srs.confidence,
        dueAt: srs.dueAt,
        scheduleVersion: 1,
        firstLearnedAt: prev?.firstLearnedAt ?? now,
        lastReviewedAt: now,
        updatedAt: now,
      };
      const [saved] = prev
        ? await db
            .update(schema.wordProgress)
            .set(values)
            .where(eq(schema.wordProgress.wordId, args.wordId))
            .returning()
        : await db.insert(schema.wordProgress).values(values).returning();
      const [log] = await db
        .insert(schema.reviewLog)
        .values({
          kind: "word",
          itemId: String(args.wordId),
          mode: args.mode,
          grade: args.grade,
          correct,
          responseMs: args.responseMs ?? null,
          prevIntervalDays: prev?.intervalDays ?? 0,
          intervalDays: srs.intervalDays,
          prevConfidence: confidenceOf(prev),
          confidence: srs.confidence,
          prevStateJson: JSON.stringify(prev ?? null),
          eventType: gradeEventType(
            prev,
            dueBeforeFor(args.localDate, args.tzOffsetMinutes),
            args.requeue,
          ),
          prevDueAt: prev?.dueAt ?? null,
          localDate: args.localDate,
        })
        .returning({ id: schema.reviewLog.id });
      await saveSentence(ctx, "word", String(args.wordId), args.sentence);
      ctx.invalidateQueries();
      return {
        progress: progressOut(saved) as z.infer<typeof progressShape>,
        nextLabel: intervalLabel(srs.intervalDays),
        logId: log?.id ?? 0,
        gradePreviews: gradePreviews(srsStateOf(saved), word.cefr),
      };
    },
  }),

  setWordState: defineAction({
    description:
      "统一生熟度标识（详情页底部四格）：unknown 忘了进生词本（低置信，1–3 天后抽查）、unsure 模糊进生词本（中低，3–5 天）、known 记得进熟词本待确认（中高，30 天起）、master 秒懂进熟词本已确认（高，60 天起）、star 旧版生词标记（中低，3 天）、unstar/unmark 移出本子不改变已排抽查日、depth 调深度、reset 重置。流转记日志可撤销。",
    request: z.object({
      wordId: z.number().int().positive(),
      action: z.enum(["known", "master", "star", "unstar", "unmark", "reset", "depth", "unknown", "unsure"]),
      depth: z.enum(["D1", "D2", "D3"]).optional(),
      localDate: localDate.optional(),
      context: z.enum(["learn", "review", "manual"]).optional(),
    }),
    response: z.object({
      progress: progressShape.nullable(),
      logId: z.number(),
      gradePreviews: gradePreviewShape,
      manualPreviews: gradePreviewShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { wordById } = await dataset();
      const word = wordById.get(args.wordId);
      if (!word) throw new Error("词库中没有这个词");
      const existing = await db
        .select()
        .from(schema.wordProgress)
        .where(eq(schema.wordProgress.wordId, args.wordId));
      const prev = existing[0];
      const now = new Date();
      const logTransition = async (
        grade: string,
        next?: { intervalDays: number; confidence: Confidence | null },
      ) => {
        if (!args.localDate) return 0;
        const [log] = await db
          .insert(schema.reviewLog)
          .values({
            kind: "word",
            itemId: String(args.wordId),
            mode: args.context ?? "manual",
            grade,
            correct: grade === "master" || grade === "known" ? 1 : 0,
            prevIntervalDays: prev?.intervalDays ?? 0,
            intervalDays: next?.intervalDays ?? prev?.intervalDays ?? 0,
            prevConfidence: confidenceOf(prev),
            confidence: next?.confidence ?? null,
            prevStateJson: JSON.stringify(prev ?? null),
            eventType: "manual",
            prevDueAt: prev?.dueAt ?? null,
            localDate: args.localDate,
          })
          .returning({ id: schema.reviewLog.id });
        return log?.id ?? 0;
      };
      if (args.action === "reset") {
        const logId = await logTransition("reset", {
          intervalDays: 0,
          confidence: null,
        });
        await db
          .delete(schema.wordProgress)
          .where(eq(schema.wordProgress.wordId, args.wordId));
        ctx.invalidateQueries();
        return {
          progress: null,
          logId,
          gradePreviews: gradePreviews(srsStateOf(null), word.cefr),
          manualPreviews: manualPreviews(null, word.cefr),
        };
      }
      const base = {
        wordId: args.wordId,
        status: prev?.status ?? ("learning" as const),
        depth: prev?.depth ?? defaultDepth(word.valueScore),
        ease: prev?.ease ?? 2.5,
        intervalDays: prev?.intervalDays ?? 0,
        reps: prev?.reps ?? 0,
        lapses: prev?.lapses ?? 0,
        correctCount: prev?.correctCount ?? 0,
        wrongCount: prev?.wrongCount ?? 0,
        starred: prev?.starred ?? 0,
        familiarity: prev?.familiarity ?? null,
        confidence: confidenceOf(prev),
        dueAt: prev?.dueAt ?? null,
        scheduleVersion: prev?.scheduleVersion ?? 0,
        firstLearnedAt: prev?.firstLearnedAt ?? null,
        lastReviewedAt: prev?.lastReviewedAt ?? null,
        updatedAt: now,
      };
      if (args.action === "depth") {
        if (args.depth) base.depth = args.depth;
      } else {
        applyManualMark(base, args.action, now, word.cefr);
      }
      const [saved] = prev
        ? await db
            .update(schema.wordProgress)
            .set(base)
            .where(eq(schema.wordProgress.wordId, args.wordId))
            .returning()
        : await db.insert(schema.wordProgress).values(base).returning();
      const logId =
        args.action === "depth"
          ? 0
          : await logTransition(args.action, {
              intervalDays: base.intervalDays,
              confidence: base.confidence,
            });
      ctx.invalidateQueries();
      return {
        progress: progressOut(saved),
        logId,
        gradePreviews: gradePreviews(srsStateOf(saved), word.cefr),
        manualPreviews: manualPreviews(saved, word.cefr),
      };
    },
  }),

  getWord: defineAction({
    description: "取一个单词的完整词条（释义、双例句、搭配、词族、方法处方）、学习进度与底部四格间隔预览。",
    request: z.object({ wordId: z.number().int().positive() }),
    response: z.object({
      word: wordDetail,
      progress: progressShape.nullable(),
      gradePreviews: gradePreviewShape,
      manualPreviews: gradePreviewShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { wordById } = await dataset();
      const word = wordById.get(args.wordId);
      if (!word) throw new Error("词库中没有这个词");
      const rows = await db
        .select()
        .from(schema.wordProgress)
        .where(eq(schema.wordProgress.wordId, args.wordId));
      const sentences = await sentenceMap(ctx, "word");
      return {
        word: await enrichWord(word),
        progress: withSentence(progressOut(rows[0]), sentences.get(String(args.wordId))),
        gradePreviews: gradePreviews(srsStateOf(rows[0]), word.cefr),
        manualPreviews: manualPreviews(rows[0], word.cefr),
      };
    },
  }),

  browseLibrary: defineAction({
    description:
      "统一词库浏览：单词 11,000 / 词块 1,100 / 句型 400 共用骨架。句型分搭配句型 300（沿用词块分类）与语法句型 100 两组，patternGroup 可只看一组。section 为空返回三库生熟/到期计数（含句型两组拆分）与分组统计（单词按 CEFR 层、词块按六大类别、句型按组别+类别）；section=group 返回某分组内分页条目（词块按核心动词家族聚合）；section=flat 按生熟本、跨库搜索（英文框架/中文/pattern）、CEFR、主题/类别、词块类型、句型组别、状态、深度与排序筛选分页，生词本/熟词本默认按抽查日临近排序、逾期置顶。",
    request: z.object({
      kind: z.enum(["word", "chunk", "pattern"]),
      book: z.enum(["all", "newbook", "knownbook"]).default("all"),
      query: z.string().max(80).default(""),
      cefr: z.string().max(4).default(""),
      facet: z.string().max(30).default(""),
      status: z
        .enum(["all", "new", "learning", "review", "unmarked", "due", "pending"])
        .default("all"),
      depth: z.enum(["", "D1", "D2", "D3"]).default(""),
      chunkType: z.string().max(10).default(""),
      patternGroup: z.enum(["", "搭配句型", "语法句型"]).default(""),
      sort: z.enum(["queue", "due", "alpha", "value"]).default("queue"),
      section: z.enum(["", "group", "flat"]).default(""),
      groupKey: z.string().max(40).default(""),
      localDate: localDate.optional(),
      tzOffsetMinutes,
      page: z.number().int().min(0).max(1000).default(0),
      pageSize: z.number().int().min(5).max(60).default(30),
    }),
    response: z.object({
      startCefr: z.string(),
      counts: z.object({
        wordTotal: z.number(),
        wordNewBook: z.number(),
        wordKnownBook: z.number(),
        wordDue: z.number(),
        wordPending: z.number(),
        chunkTotal: z.number(),
        chunkNewBook: z.number(),
        chunkKnownBook: z.number(),
        chunkDue: z.number(),
        chunkPending: z.number(),
        patternTotal: z.number(),
        patternNewBook: z.number(),
        patternKnownBook: z.number(),
        patternDue: z.number(),
        patternPending: z.number(),
        collocationPatternTotal: z.number(),
        collocationPatternNewBook: z.number(),
        collocationPatternKnownBook: z.number(),
        collocationPatternDue: z.number(),
        collocationPatternPending: z.number(),
        grammarPatternTotal: z.number(),
        grammarPatternNewBook: z.number(),
        grammarPatternKnownBook: z.number(),
        grammarPatternDue: z.number(),
        grammarPatternPending: z.number(),
      }),
      groups: z.array(
        z.object({
          key: z.string(),
          label: z.string(),
          total: z.number(),
          newBook: z.number(),
          knownBook: z.number(),
          learned: z.number(),
          due: z.number(),
        }),
      ),
      total: z.number(),
      items: z.array(libraryItemShape),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const wp = await db.select().from(schema.wordProgress);
      const cp = await db.select().from(schema.chunkProgress);
      const pp = await db.select().from(schema.patternProgress);
      const wordProgress = new Map(wp.map((p) => [p.wordId, p]));
      const chunkProgress = new Map(cp.map((p) => [p.chunkId, p]));
      const patternProgress = new Map(pp.map((p) => [p.patternId, p]));
      const { words, chunks, chunkById, patterns } = await dataset();
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes);

      interface Entry {
        kind: "word" | "chunk" | "pattern";
        id: string;
        title: string;
        ipaUk: string;
        ipaUs: string;
        cefr: string;
        meaningsZh: string;
        pattern: string;
        facet: string;
        subcategory: string;
        chunkType: string;
        patternGroup: string;
        variantOfTitle: string;
        headVerb: string;
        valueScore: number;
        depth: string;
        queueNo: number;
        status: string;
        reps: number;
        familiarity: string | null;
        confidence: string | null;
        storedConfidence: string | null;
        intervalDays: number;
        legacySchedule: boolean;
        dueAt: Date | null;
        due: boolean;
      }
      const entryDue = (p: AnyProgressRow | undefined): boolean =>
        isDue(p, dueBefore);
      const wordEntries: Entry[] = words.map((w) => {
        const p = wordProgress.get(w.id);
        return {
          kind: "word",
          id: String(w.id),
          title: w.word,
          ipaUk: w.ipaUk,
          ipaUs: w.ipaUs,
          cefr: w.cefr,
          meaningsZh: w.meaningsZh,
          pattern: "",
          facet: w.topic,
          subcategory: w.wordType,
          chunkType: "",
          patternGroup: "",
          variantOfTitle: "",
          headVerb: "",
          valueScore: w.valueScore,
          depth: p?.depth ?? defaultDepth(w.valueScore),
          queueNo: w.queueNo,
          status: p?.status ?? "new",
          reps: p?.reps ?? 0,
          familiarity: p?.familiarity ?? null,
          confidence: confidenceOf(p),
          storedConfidence: p?.confidence ?? null,
          intervalDays: p?.intervalDays ?? 0,
          legacySchedule: isLegacySchedule(p),
          dueAt: p?.dueAt ?? null,
          due: entryDue(p),
        };
      });
      const chunkEntries: Entry[] = chunks.map((c) => {
        const p = chunkProgress.get(c.id);
        return {
          kind: "chunk",
          id: c.id,
          title: c.chunk,
          ipaUk: c.ipaUk,
          ipaUs: c.ipaUs,
          cefr: c.cefr,
          meaningsZh: displayChunkMeanings(c.meaningsZh),
          pattern: c.pattern,
          facet: c.category,
          subcategory: c.subcategory,
          chunkType: c.chunkType,
          patternGroup: "",
          variantOfTitle: c.variantOf
            ? (chunkById.get(c.variantOf)?.chunk ?? "")
            : "",
          headVerb: chunkHeadVerb(c.chunk),
          valueScore: 0,
          depth: "",
          queueNo: 0,
          status: p?.status ?? "new",
          reps: p?.reps ?? 0,
          familiarity: p?.familiarity ?? null,
          confidence: confidenceOf(p),
          storedConfidence: p?.confidence ?? null,
          intervalDays: p?.intervalDays ?? 0,
          legacySchedule: isLegacySchedule(p),
          dueAt: p?.dueAt ?? null,
          due: entryDue(p),
        };
      });
      const patternEntries: Entry[] = patterns.map((pat) => {
        const p = patternProgress.get(pat.id);
        return {
          kind: "pattern",
          id: pat.id,
          title: pat.pattern,
          ipaUk: "",
          ipaUs: "",
          cefr: pat.cefr,
          meaningsZh: displayChunkMeanings(pat.meaningsZh),
          pattern: pat.pattern,
          facet: pat.category,
          subcategory: pat.subcategory,
          chunkType: "",
          patternGroup: pat.group,
          variantOfTitle: "",
          headVerb: "",
          valueScore: 0,
          depth: "",
          queueNo: 0,
          status: p?.status ?? "new",
          reps: p?.reps ?? 0,
          familiarity: p?.familiarity ?? null,
          confidence: confidenceOf(p),
          storedConfidence: p?.confidence ?? null,
          intervalDays: p?.intervalDays ?? 0,
          legacySchedule: isLegacySchedule(p),
          dueAt: p?.dueAt ?? null,
          due: entryDue(p),
        };
      });
      const entriesOf = (kind: "word" | "chunk" | "pattern") =>
        kind === "word"
          ? wordEntries
          : kind === "chunk"
            ? chunkEntries
            : patternEntries;
      const countOf = (list: Entry[]) => ({
        total: list.length,
        newBook: list.filter((e) => e.familiarity === "new").length,
        knownBook: list.filter((e) => e.familiarity === "known").length,
        due: list.filter((e) => e.due).length,
        pending: list.filter((e) => e.familiarity === "new" && !e.due).length,
      });
      const wordCounts = countOf(wordEntries);
      const chunkCounts = countOf(chunkEntries);
      const patternCounts = countOf(patternEntries);
      const collocationCounts = countOf(
        patternEntries.filter((e) => e.patternGroup === "搭配句型"),
      );
      const grammarCounts = countOf(
        patternEntries.filter((e) => e.patternGroup === "语法句型"),
      );

      const groupStats = (list: Entry[]) => ({
        total: list.length,
        newBook: list.filter((e) => e.familiarity === "new").length,
        knownBook: list.filter((e) => e.familiarity === "known").length,
        learned: list.filter(
          (e) => e.reps > 0 || e.familiarity === "known",
        ).length,
        due: list.filter((e) => e.due).length,
      });
      const groups =
        args.kind === "word"
          ? CEFR_LEVELS.map((level) => ({
              key: level,
              label: level,
              ...groupStats(wordEntries.filter((e) => e.cefr === level)),
            }))
          : args.kind === "pattern"
            ? (
                [
                  ["搭配句型", CHUNK_CATEGORY_ORDER],
                  ["语法句型", PATTERN_CATEGORY_ORDER],
                ] as const
              )
                .filter(
                  ([group]) => !args.patternGroup || args.patternGroup === group,
                )
                .flatMap(([group, order]) =>
                  [
                    ...order,
                    ...[
                      ...new Set(
                        patterns
                          .filter((pat) => pat.group === group)
                          .map((pat) => pat.category),
                      ),
                    ].filter((name) => !order.includes(name)),
                  ].map((name) => ({
                    key: `${group}|${name}`,
                    label: args.patternGroup ? name : `${group} · ${name}`,
                    ...groupStats(
                      patternEntries.filter(
                        (e) => e.patternGroup === group && e.facet === name,
                      ),
                    ),
                  })),
                )
                .filter((g) => g.total > 0)
            : [
              ...CHUNK_CATEGORY_ORDER,
              ...[...new Set(chunks.map((c) => c.category))].filter(
                (name) => !CHUNK_CATEGORY_ORDER.includes(name),
              ),
            ]
              .map((name) => ({
                key: name,
                label: name,
                ...groupStats(chunkEntries.filter((e) => e.facet === name)),
              }))
              .filter((g) => g.total > 0);

      const rawQuery = args.query.trim();
      const q = rawQuery.toLowerCase();
      const facetValid =
        args.facet !== "" &&
        entriesOf(args.kind).some(
          (e) =>
            e.facet === args.facet &&
            (args.kind !== "pattern" ||
              !args.patternGroup ||
              e.patternGroup === args.patternGroup),
        );
      const matches = (e: Entry): boolean => {
        if (args.book === "newbook" && e.familiarity !== "new") return false;
        if (args.book === "knownbook" && e.familiarity !== "known")
          return false;
        if (args.cefr && e.cefr !== args.cefr) return false;
        if (facetValid && e.facet !== args.facet) return false;
        if (args.depth && e.kind === "word" && e.depth !== args.depth)
          return false;
        if (args.chunkType && e.kind === "chunk" && e.chunkType !== args.chunkType)
          return false;
        if (
          args.patternGroup &&
          e.kind === "pattern" &&
          e.patternGroup !== args.patternGroup
        )
          return false;
        if (args.status === "new") {
          if (!(e.reps === 0 && e.familiarity !== "known")) return false;
        } else if (args.status === "unmarked") {
          if (e.familiarity) return false;
        } else if (args.status === "due") {
          if (!e.due) return false;
        } else if (args.status === "pending") {
          if (!(e.familiarity === "new" && !e.due)) return false;
        } else if (args.status !== "all") {
          if (e.status !== args.status) return false;
        }
        if (q) {
          const hit =
            e.title.toLowerCase().includes(q) ||
            e.pattern.toLowerCase().includes(q) ||
            e.meaningsZh.includes(rawQuery) ||
            e.facet.includes(rawQuery) ||
            e.subcategory.includes(rawQuery) ||
            e.chunkType.includes(rawQuery) ||
            e.patternGroup.includes(rawQuery);
          if (!hit) return false;
        }
        return true;
      };

      const categoryRank = (name: string) => {
        const i = CHUNK_CATEGORY_ORDER.indexOf(name);
        return i < 0 ? CHUNK_CATEGORY_ORDER.length : i;
      };
      const queueCompare = (a: Entry, b: Entry): number => {
        if (a.kind === "word") return a.queueNo - b.queueNo;
        if (a.kind === "pattern") {
          const groupRank = (e: Entry) =>
            e.patternGroup === "搭配句型" ? 0 : 1;
          const rank = (e: Entry) => {
            const order =
              e.patternGroup === "搭配句型"
                ? CHUNK_CATEGORY_ORDER
                : PATTERN_CATEGORY_ORDER;
            const i = order.indexOf(e.facet);
            return i < 0 ? order.length : i;
          };
          return (
            groupRank(a) - groupRank(b) ||
            rank(a) - rank(b) ||
            cefrIndex(a.cefr) - cefrIndex(b.cefr) ||
            a.title.localeCompare(b.title)
          );
        }
        // Chunks: category order, then core-verb family aggregation so
        // take/get/make… chunks sit together, then CEFR, then title.
        return (
          categoryRank(a.facet) - categoryRank(b.facet) ||
          (a.headVerb ? 0 : 1) - (b.headVerb ? 0 : 1) ||
          a.headVerb.localeCompare(b.headVerb) ||
          cefrIndex(a.cefr) - cefrIndex(b.cefr) ||
          a.title.localeCompare(b.title)
        );
      };
      // Inside a book the main line is the check date: overdue first.
      const effectiveSort =
        args.book !== "all" && args.sort === "queue" ? "due" : args.sort;
      const compare = (a: Entry, b: Entry): number => {
        if (q && effectiveSort === "queue") {
          const rank = (e: Entry) =>
            e.title.toLowerCase() === q
              ? 0
              : e.title.toLowerCase().startsWith(q)
                ? 1
                : 2;
          const d = rank(a) - rank(b);
          if (d !== 0) return d;
        }
        if (effectiveSort === "due") {
          const at = a.dueAt?.getTime() ?? Number.POSITIVE_INFINITY;
          const bt = b.dueAt?.getTime() ?? Number.POSITIVE_INFINITY;
          return at - bt || queueCompare(a, b);
        }
        if (effectiveSort === "alpha")
          return a.title.toLowerCase().localeCompare(b.title.toLowerCase());
        if (effectiveSort === "value" && a.kind === "word")
          return b.valueScore - a.valueScore || a.queueNo - b.queueNo;
        return queueCompare(a, b);
      };

      let matched: Entry[] = [];
      if (args.section === "group") {
        matched = entriesOf(args.kind)
          .filter((e) => {
            const inGroup =
              args.kind === "word"
                ? e.cefr === args.groupKey
                : args.kind === "pattern"
                  ? `${e.patternGroup}|${e.facet}` === args.groupKey
                  : e.facet === args.groupKey;
            return inGroup && matches(e);
          })
          .sort(compare);
      } else if (args.section === "flat") {
        matched = entriesOf(args.kind).filter(matches).sort(compare);
      }
      const page = matched.slice(
        args.page * args.pageSize,
        (args.page + 1) * args.pageSize,
      );
      return {
        startCefr: settings.startCefr,
        counts: {
          wordTotal: wordCounts.total,
          wordNewBook: wordCounts.newBook,
          wordKnownBook: wordCounts.knownBook,
          wordDue: wordCounts.due,
          wordPending: wordCounts.pending,
          chunkTotal: chunkCounts.total,
          chunkNewBook: chunkCounts.newBook,
          chunkKnownBook: chunkCounts.knownBook,
          chunkDue: chunkCounts.due,
          chunkPending: chunkCounts.pending,
          patternTotal: patternCounts.total,
          patternNewBook: patternCounts.newBook,
          patternKnownBook: patternCounts.knownBook,
          patternDue: patternCounts.due,
          patternPending: patternCounts.pending,
          collocationPatternTotal: collocationCounts.total,
          collocationPatternNewBook: collocationCounts.newBook,
          collocationPatternKnownBook: collocationCounts.knownBook,
          collocationPatternDue: collocationCounts.due,
          collocationPatternPending: collocationCounts.pending,
          grammarPatternTotal: grammarCounts.total,
          grammarPatternNewBook: grammarCounts.newBook,
          grammarPatternKnownBook: grammarCounts.knownBook,
          grammarPatternDue: grammarCounts.due,
          grammarPatternPending: grammarCounts.pending,
        },
        groups,
        total: matched.length,
        items: page.map((e) => ({
          kind: e.kind,
          id: e.id,
          title: e.title,
          ipaUk: e.ipaUk,
          ipaUs: e.ipaUs,
          cefr: e.cefr,
          meaningsZh: e.meaningsZh,
          pattern: e.pattern,
          facet: e.facet,
          subcategory: e.subcategory,
          chunkType: e.chunkType,
          patternGroup: e.patternGroup,
          variantOfTitle: e.variantOfTitle,
          headVerb: e.headVerb,
          valueScore: e.valueScore,
          depth: e.depth,
          status: e.status,
          familiarity: e.familiarity,
          confidence: e.confidence,
          storedConfidence: e.storedConfidence,
          intervalDays: e.intervalDays,
          legacySchedule: e.legacySchedule,
          dueAt: e.dueAt ? e.dueAt.toISOString() : null,
          // Overdue/due follow the shared scheduled definition even when
          // the item was removed from its book (familiarity null).
          overdue: Boolean(
            e.due &&
              e.dueAt &&
              e.dueAt <
                (args.localDate
                  ? dayStartUtc(args.localDate, args.tzOffsetMinutes ?? 0)
                  : new Date()),
          ),
          due: e.due,
        })),
      };
    },
  }),

  getChunkQueue: defineAction({
    description:
      "取一组词块练习卡：到期词块优先，新词块只补今日每日目标的剩余量（扣今日已练与到期数）；达标后只剩到期，extra=true 为明确的加练一组。",
    request: z.object({
      limit: z.number().int().min(1).max(60).optional(),
      extra: z.boolean().optional(),
      localDate,
      tzOffsetMinutes,
    }),
    response: z.object({
      dailySetting: z.number(),
      todayDone: z.number(),
      dailyRemaining: z.number(),
      extra: z.boolean(),
      items: z.array(
        z.object({
          chunk: chunkDetail,
          progress: progressShape.nullable(),
          isNew: z.boolean(),
          gradePreviews: gradePreviewShape,
        }),
      ),
      dueTotal: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const { chunks, chunkById } = await dataset();
      const cp = (await db.select().from(schema.chunkProgress)).filter((p) =>
        chunkById.has(p.chunkId),
      );
      const byId = new Map(cp.map((p) => [p.chunkId, p]));
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes);
      const due = cp
        .filter((p) => isDue(p, dueBefore))
        .sort(
          (a, b) =>
            (a.familiarity === "new" ? 0 : 1) - (b.familiarity === "new" ? 0 : 1) ||
            (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0),
        );
      const today = await todayCounts(ctx, args.localDate);
      const allowance = dailyAllowance(
        settings.chunkDaily,
        today.chunks,
        due.length,
        args.extra ?? false,
        args.limit,
      );
      const picked: { chunk: Chunk; isNew: boolean }[] = [];
      for (const p of due.slice(0, allowance.dueCap)) {
        const c = chunkById.get(p.chunkId);
        if (c) picked.push({ chunk: c, isNew: false });
      }
      if (allowance.freshAllowance > 0) {
        const startIdx = cefrIndex(settings.startCefr);
        const fresh = chunks
          .filter((c) => {
            const p = byId.get(c.id);
            return !p || (p.reps === 0 && p.familiarity !== "known");
          })
          .sort(
            (a, b) =>
              (byId.get(a.id)?.familiarity === "new" ? 0 : 1) -
                (byId.get(b.id)?.familiarity === "new" ? 0 : 1) ||
              (a.variantOf ? 1 : 0) - (b.variantOf ? 1 : 0) ||
              Math.abs(cefrIndex(a.cefr) - startIdx) - Math.abs(cefrIndex(b.cefr) - startIdx) ||
              cefrIndex(a.cefr) - cefrIndex(b.cefr) ||
              a.chunk.localeCompare(b.chunk),
          );
        for (const c of fresh.slice(0, allowance.freshAllowance)) {
          picked.push({ chunk: c, isNew: (byId.get(c.id)?.reps ?? 0) === 0 });
        }
      }
      const sentences = await sentenceMap(ctx, "chunk");
      return {
        dailySetting: settings.chunkDaily,
        todayDone: today.chunks,
        dailyRemaining: allowance.dailyRemaining,
        extra: args.extra ?? false,
        items: await Promise.all(
          picked.map(async ({ chunk, isNew }) => {
            const p = byId.get(chunk.id);
            return {
              chunk: await chunkOut(chunk),
              progress: withSentence(progressOut(p), sentences.get(chunk.id)),
              isNew,
              gradePreviews: gradePreviews(srsStateOf(p), chunk.cefr),
            };
          }),
        ),
        dueTotal: due.length,
      };
    },
  }),

  gradeChunk: defineAction({
    description: "给一个词块评分，与单词同一套置信度规则：忘了 1–3 天/模糊 3–5 天进生词本，记得 30 天起进熟词本待确认，秒懂 60 天起已确认。responseMs 只计展开释义前的时间。",
    request: z.object({
      chunkId: z.string().min(1).max(80),
      grade: gradeEnum,
      responseMs: z.number().int().min(0).max(3600000).optional(),
      sentence: z.string().max(500).optional(),
      requeue: z.boolean().optional(),
      localDate,
      tzOffsetMinutes,
    }),
    response: z.object({
      progress: progressShape,
      nextLabel: z.string(),
      logId: z.number(),
      gradePreviews: gradePreviewShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { chunkById } = await dataset();
      const chunk = chunkById.get(args.chunkId);
      if (!chunk) throw new Error("词块库中没有这一条");
      const existing = await db
        .select()
        .from(schema.chunkProgress)
        .where(eq(schema.chunkProgress.chunkId, args.chunkId));
      const prev = existing[0];
      const now = new Date();
      const srs = applyGrade(
        srsStateOf(prev),
        args.grade,
        now,
        args.responseMs ?? null,
        chunk.cefr,
      );
      const correct = args.grade === "again" ? 0 : 1;
      const values = {
        chunkId: args.chunkId,
        status: srs.status,
        ease: srs.ease,
        intervalDays: srs.intervalDays,
        reps: srs.reps,
        lapses: srs.lapses,
        correctCount: (prev?.correctCount ?? 0) + correct,
        wrongCount: (prev?.wrongCount ?? 0) + (1 - correct),
        starred: familiarityForGrade(args.grade) === "new" ? 1 : 0,
        familiarity: familiarityForGrade(args.grade),
        confidence: srs.confidence,
        dueAt: srs.dueAt,
        scheduleVersion: 1,
        firstLearnedAt: prev?.firstLearnedAt ?? now,
        lastReviewedAt: now,
        updatedAt: now,
      };
      const [saved] = prev
        ? await db
            .update(schema.chunkProgress)
            .set(values)
            .where(eq(schema.chunkProgress.chunkId, args.chunkId))
            .returning()
        : await db.insert(schema.chunkProgress).values(values).returning();
      const [log] = await db
        .insert(schema.reviewLog)
        .values({
          kind: "chunk",
          itemId: args.chunkId,
          mode: "chunk",
          grade: args.grade,
          correct,
          responseMs: args.responseMs ?? null,
          prevIntervalDays: prev?.intervalDays ?? 0,
          intervalDays: srs.intervalDays,
          prevConfidence: confidenceOf(prev),
          confidence: srs.confidence,
          prevStateJson: JSON.stringify(prev ?? null),
          eventType: gradeEventType(
            prev,
            dueBeforeFor(args.localDate, args.tzOffsetMinutes),
            args.requeue,
          ),
          prevDueAt: prev?.dueAt ?? null,
          localDate: args.localDate,
        })
        .returning({ id: schema.reviewLog.id });
      await saveSentence(ctx, "chunk", args.chunkId, args.sentence);
      ctx.invalidateQueries();
      return {
        progress: progressOut(saved) as z.infer<typeof progressShape>,
        nextLabel: intervalLabel(srs.intervalDays),
        logId: log?.id ?? 0,
        gradePreviews: gradePreviews(srsStateOf(saved), chunk.cefr),
      };
    },
  }),

  setChunkState: defineAction({
    description:
      "统一词块生熟度标识（详情页底部四格，与单词同一套置信度规则）：unknown 忘了进生词本（低，1–3 天）、unsure 模糊进生词本（中低，3–5 天）、known 记得进熟词本待确认（中高，30 天起）、master 秒懂已确认（高，60 天起）、star 旧版生词标记（中低，3 天）、unstar/unmark 移出不改变已排抽查日、reset 重置。流转记日志可撤销。",
    request: z.object({
      chunkId: z.string().min(1).max(80),
      action: z.enum(["known", "master", "star", "unstar", "unmark", "reset", "unknown", "unsure"]),
      localDate: localDate.optional(),
      context: z.enum(["chunk", "manual"]).optional(),
    }),
    response: z.object({
      progress: progressShape.nullable(),
      logId: z.number(),
      gradePreviews: gradePreviewShape,
      manualPreviews: gradePreviewShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { chunkById } = await dataset();
      const chunk = chunkById.get(args.chunkId);
      if (!chunk) throw new Error("词块库中没有这一条");
      const existing = await db
        .select()
        .from(schema.chunkProgress)
        .where(eq(schema.chunkProgress.chunkId, args.chunkId));
      const prev = existing[0];
      const now = new Date();
      const logTransition = async (
        grade: string,
        next?: { intervalDays: number; confidence: Confidence | null },
      ) => {
        if (!args.localDate) return 0;
        const [log] = await db
          .insert(schema.reviewLog)
          .values({
            kind: "chunk",
            itemId: args.chunkId,
            mode: args.context ?? "manual",
            grade,
            correct: grade === "master" || grade === "known" ? 1 : 0,
            prevIntervalDays: prev?.intervalDays ?? 0,
            intervalDays: next?.intervalDays ?? prev?.intervalDays ?? 0,
            prevConfidence: confidenceOf(prev),
            confidence: next?.confidence ?? null,
            prevStateJson: JSON.stringify(prev ?? null),
            eventType: "manual",
            prevDueAt: prev?.dueAt ?? null,
            localDate: args.localDate,
          })
          .returning({ id: schema.reviewLog.id });
        return log?.id ?? 0;
      };
      if (args.action === "reset") {
        const logId = await logTransition("reset", {
          intervalDays: 0,
          confidence: null,
        });
        await db
          .delete(schema.chunkProgress)
          .where(eq(schema.chunkProgress.chunkId, args.chunkId));
        ctx.invalidateQueries();
        return {
          progress: null,
          logId,
          gradePreviews: gradePreviews(srsStateOf(null), chunk.cefr),
          manualPreviews: manualPreviews(null, chunk.cefr),
        };
      }
      const base = {
        chunkId: args.chunkId,
        status: prev?.status ?? ("learning" as const),
        ease: prev?.ease ?? 2.5,
        intervalDays: prev?.intervalDays ?? 0,
        reps: prev?.reps ?? 0,
        lapses: prev?.lapses ?? 0,
        correctCount: prev?.correctCount ?? 0,
        wrongCount: prev?.wrongCount ?? 0,
        starred: prev?.starred ?? 0,
        familiarity: prev?.familiarity ?? null,
        confidence: confidenceOf(prev),
        dueAt: prev?.dueAt ?? null,
        scheduleVersion: prev?.scheduleVersion ?? 0,
        firstLearnedAt: prev?.firstLearnedAt ?? null,
        lastReviewedAt: prev?.lastReviewedAt ?? null,
        updatedAt: now,
      };
      applyManualMark(base, args.action, now, chunk.cefr);
      const [saved] = prev
        ? await db
            .update(schema.chunkProgress)
            .set(base)
            .where(eq(schema.chunkProgress.chunkId, args.chunkId))
            .returning()
        : await db.insert(schema.chunkProgress).values(base).returning();
      const logId = await logTransition(args.action, {
        intervalDays: base.intervalDays,
        confidence: base.confidence,
      });
      ctx.invalidateQueries();
      return {
        progress: progressOut(saved),
        logId,
        gradePreviews: gradePreviews(srsStateOf(saved), chunk.cefr),
        manualPreviews: manualPreviews(saved, chunk.cefr),
      };
    },
  }),

  getChunk: defineAction({
    description: "取一个词块的完整条目（pattern、双例句、搭配、提示）、学习进度与底部四格间隔预览。",
    request: z.object({ chunkId: z.string().min(1).max(80) }),
    response: z.object({
      chunk: chunkDetail,
      progress: progressShape.nullable(),
      gradePreviews: gradePreviewShape,
      manualPreviews: gradePreviewShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { chunkById } = await dataset();
      const chunk = chunkById.get(args.chunkId);
      if (!chunk) throw new Error("词块库中没有这一条");
      const rows = await db
        .select()
        .from(schema.chunkProgress)
        .where(eq(schema.chunkProgress.chunkId, args.chunkId));
      const sentences = await sentenceMap(ctx, "chunk");
      return {
        chunk: await chunkOut(chunk),
        progress: withSentence(progressOut(rows[0]), sentences.get(args.chunkId)),
        gradePreviews: gradePreviews(srsStateOf(rows[0]), chunk.cefr),
        manualPreviews: manualPreviews(rows[0], chunk.cefr),
      };
    },
  }),

  getPatternQueue: defineAction({
    description:
      "取一组句型练习卡（搭配句型 300 + 语法句型 100）：到期抽查不分家优先（先回忆框架），新学按 CEFR 与类别顺序、搭配:语法约 2:1 交错，只补今日每日目标的剩余量（扣今日已练与到期数）；达标后只剩到期，extra=true 为明确的加练一组。",
    request: z.object({
      limit: z.number().int().min(1).max(60).optional(),
      extra: z.boolean().optional(),
      localDate,
      tzOffsetMinutes,
    }),
    response: z.object({
      dailySetting: z.number(),
      todayDone: z.number(),
      dailyRemaining: z.number(),
      extra: z.boolean(),
      items: z.array(
        z.object({
          pattern: patternDetail,
          progress: progressShape.nullable(),
          isNew: z.boolean(),
          gradePreviews: gradePreviewShape,
        }),
      ),
      dueTotal: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const { patterns, patternById } = await dataset();
      const pp = (await db.select().from(schema.patternProgress)).filter((p) =>
        patternById.has(p.patternId),
      );
      const byId = new Map(pp.map((p) => [p.patternId, p]));
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes);
      const due = pp
        .filter((p) => isDue(p, dueBefore))
        .sort(
          (a, b) =>
            (a.familiarity === "new" ? 0 : 1) - (b.familiarity === "new" ? 0 : 1) ||
            (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0),
        );
      const today = await todayCounts(ctx, args.localDate);
      const allowance = dailyAllowance(
        settings.patternDaily,
        today.patterns,
        due.length,
        args.extra ?? false,
        args.limit,
      );
      const picked: { pattern: SentencePattern; isNew: boolean }[] = [];
      for (const p of due.slice(0, allowance.dueCap)) {
        const pat = patternById.get(p.patternId);
        if (pat) picked.push({ pattern: pat, isNew: false });
      }
      if (allowance.freshAllowance > 0) {
        const startIdx = cefrIndex(settings.startCefr);
        const categoryRank = (pat: SentencePattern) => {
          const order =
            pat.group === "搭配句型"
              ? CHUNK_CATEGORY_ORDER
              : PATTERN_CATEGORY_ORDER;
          const i = order.indexOf(pat.category);
          return i < 0 ? order.length : i;
        };
        const freshOf = (group: SentencePattern["group"]) =>
          patterns
            .filter((pat) => {
              if (pat.group !== group) return false;
              const p = byId.get(pat.id);
              return !p || (p.reps === 0 && p.familiarity !== "known");
            })
            .sort(
              (a, b) =>
                (byId.get(a.id)?.familiarity === "new" ? 0 : 1) -
                  (byId.get(b.id)?.familiarity === "new" ? 0 : 1) ||
                Math.abs(cefrIndex(a.cefr) - startIdx) - Math.abs(cefrIndex(b.cefr) - startIdx) ||
                cefrIndex(a.cefr) - cefrIndex(b.cefr) ||
                categoryRank(a) - categoryRank(b) ||
                a.pattern.localeCompare(b.pattern),
            );
        // New items interleave 搭配:语法 ≈ 2:1 (C G C C G …; a 5-card
        // group is 3搭配 + 2语法） so the 300 collocations never drown
        // the 100 grammar frames. Due checks above ignore the ratio.
        const freshCollocation = freshOf("搭配句型");
        const freshGrammar = freshOf("语法句型");
        let ci = 0;
        let gi = 0;
        let freshPicked = 0;
        while (freshPicked < allowance.freshAllowance && (ci < freshCollocation.length || gi < freshGrammar.length)) {
          const wantCollocation =
            ci < freshCollocation.length &&
            (gi >= freshGrammar.length ||
              ci < Math.round(((freshPicked + 1) * 2) / 3));
          const pat = wantCollocation
            ? freshCollocation[ci++]
            : freshGrammar[gi++];
          if (!pat) break;
          picked.push({ pattern: pat, isNew: (byId.get(pat.id)?.reps ?? 0) === 0 });
          freshPicked += 1;
        }
      }
      const sentences = await sentenceMap(ctx, "pattern");
      return {
        dailySetting: settings.patternDaily,
        todayDone: today.patterns,
        dailyRemaining: allowance.dailyRemaining,
        extra: args.extra ?? false,
        items: await Promise.all(
          picked.map(async ({ pattern, isNew }) => {
            const p = byId.get(pattern.id);
            return {
              pattern: await patternOut(pattern),
              progress: withSentence(progressOut(p), sentences.get(pattern.id)),
              isNew,
              gradePreviews: gradePreviews(srsStateOf(p), pattern.cefr),
            };
          }),
        ),
        dueTotal: due.length,
      };
    },
  }),

  gradePattern: defineAction({
    description: "给一个句型评分，与单词/词块同一套置信度规则：忘了 1–3 天/模糊 3–5 天进生词本，记得 30 天起进熟词本待确认，秒懂 60 天起已确认。responseMs 只计展开例句前的时间。",
    request: z.object({
      patternId: z.string().min(1).max(80),
      grade: gradeEnum,
      responseMs: z.number().int().min(0).max(3600000).optional(),
      sentence: z.string().max(500).optional(),
      requeue: z.boolean().optional(),
      localDate,
      tzOffsetMinutes,
    }),
    response: z.object({
      progress: progressShape,
      nextLabel: z.string(),
      logId: z.number(),
      gradePreviews: gradePreviewShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { patternById } = await dataset();
      const pattern = patternById.get(args.patternId);
      if (!pattern) throw new Error("句型库中没有这一条");
      const existing = await db
        .select()
        .from(schema.patternProgress)
        .where(eq(schema.patternProgress.patternId, args.patternId));
      const prev = existing[0];
      const now = new Date();
      const srs = applyGrade(
        srsStateOf(prev),
        args.grade,
        now,
        args.responseMs ?? null,
        pattern.cefr,
      );
      const correct = args.grade === "again" ? 0 : 1;
      const values = {
        patternId: args.patternId,
        status: srs.status,
        ease: srs.ease,
        intervalDays: srs.intervalDays,
        reps: srs.reps,
        lapses: srs.lapses,
        correctCount: (prev?.correctCount ?? 0) + correct,
        wrongCount: (prev?.wrongCount ?? 0) + (1 - correct),
        starred: familiarityForGrade(args.grade) === "new" ? 1 : 0,
        familiarity: familiarityForGrade(args.grade),
        confidence: srs.confidence,
        dueAt: srs.dueAt,
        scheduleVersion: 1,
        firstLearnedAt: prev?.firstLearnedAt ?? now,
        lastReviewedAt: now,
        updatedAt: now,
      };
      const [saved] = prev
        ? await db
            .update(schema.patternProgress)
            .set(values)
            .where(eq(schema.patternProgress.patternId, args.patternId))
            .returning()
        : await db.insert(schema.patternProgress).values(values).returning();
      const [log] = await db
        .insert(schema.reviewLog)
        .values({
          kind: "pattern",
          itemId: args.patternId,
          mode: "pattern",
          grade: args.grade,
          correct,
          responseMs: args.responseMs ?? null,
          prevIntervalDays: prev?.intervalDays ?? 0,
          intervalDays: srs.intervalDays,
          prevConfidence: confidenceOf(prev),
          confidence: srs.confidence,
          prevStateJson: JSON.stringify(prev ?? null),
          eventType: gradeEventType(
            prev,
            dueBeforeFor(args.localDate, args.tzOffsetMinutes),
            args.requeue,
          ),
          prevDueAt: prev?.dueAt ?? null,
          localDate: args.localDate,
        })
        .returning({ id: schema.reviewLog.id });
      await saveSentence(ctx, "pattern", args.patternId, args.sentence);
      ctx.invalidateQueries();
      return {
        progress: progressOut(saved) as z.infer<typeof progressShape>,
        nextLabel: intervalLabel(srs.intervalDays),
        logId: log?.id ?? 0,
        gradePreviews: gradePreviews(srsStateOf(saved), pattern.cefr),
      };
    },
  }),

  setPatternState: defineAction({
    description:
      "统一句型生熟度标识（详情页底部四格，与单词/词块同一套置信度规则）：unknown 忘了进生词本（低，1–3 天）、unsure 模糊进生词本（中低，3–5 天）、known 记得进熟词本待确认（中高，30 天起）、master 秒懂已确认（高，60 天起）、star 旧版生词标记（中低，3 天）、unstar/unmark 移出不改变已排抽查日、reset 重置。流转记日志可撤销。",
    request: z.object({
      patternId: z.string().min(1).max(80),
      action: z.enum(["known", "master", "star", "unstar", "unmark", "reset", "unknown", "unsure"]),
      localDate: localDate.optional(),
      context: z.enum(["pattern", "manual"]).optional(),
    }),
    response: z.object({
      progress: progressShape.nullable(),
      logId: z.number(),
      gradePreviews: gradePreviewShape,
      manualPreviews: gradePreviewShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { patternById } = await dataset();
      const pattern = patternById.get(args.patternId);
      if (!pattern) throw new Error("句型库中没有这一条");
      const existing = await db
        .select()
        .from(schema.patternProgress)
        .where(eq(schema.patternProgress.patternId, args.patternId));
      const prev = existing[0];
      const now = new Date();
      const logTransition = async (
        grade: string,
        next?: { intervalDays: number; confidence: Confidence | null },
      ) => {
        if (!args.localDate) return 0;
        const [log] = await db
          .insert(schema.reviewLog)
          .values({
            kind: "pattern",
            itemId: args.patternId,
            mode: args.context ?? "manual",
            grade,
            correct: grade === "master" || grade === "known" ? 1 : 0,
            prevIntervalDays: prev?.intervalDays ?? 0,
            intervalDays: next?.intervalDays ?? prev?.intervalDays ?? 0,
            prevConfidence: confidenceOf(prev),
            confidence: next?.confidence ?? null,
            prevStateJson: JSON.stringify(prev ?? null),
            eventType: "manual",
            prevDueAt: prev?.dueAt ?? null,
            localDate: args.localDate,
          })
          .returning({ id: schema.reviewLog.id });
        return log?.id ?? 0;
      };
      if (args.action === "reset") {
        const logId = await logTransition("reset", {
          intervalDays: 0,
          confidence: null,
        });
        await db
          .delete(schema.patternProgress)
          .where(eq(schema.patternProgress.patternId, args.patternId));
        ctx.invalidateQueries();
        return {
          progress: null,
          logId,
          gradePreviews: gradePreviews(srsStateOf(null), pattern.cefr),
          manualPreviews: manualPreviews(null, pattern.cefr),
        };
      }
      const base = {
        patternId: args.patternId,
        status: prev?.status ?? ("learning" as const),
        ease: prev?.ease ?? 2.5,
        intervalDays: prev?.intervalDays ?? 0,
        reps: prev?.reps ?? 0,
        lapses: prev?.lapses ?? 0,
        correctCount: prev?.correctCount ?? 0,
        wrongCount: prev?.wrongCount ?? 0,
        starred: prev?.starred ?? 0,
        familiarity: prev?.familiarity ?? null,
        confidence: confidenceOf(prev),
        dueAt: prev?.dueAt ?? null,
        scheduleVersion: prev?.scheduleVersion ?? 0,
        firstLearnedAt: prev?.firstLearnedAt ?? null,
        lastReviewedAt: prev?.lastReviewedAt ?? null,
        updatedAt: now,
      };
      applyManualMark(base, args.action, now, pattern.cefr);
      const [saved] = prev
        ? await db
            .update(schema.patternProgress)
            .set(base)
            .where(eq(schema.patternProgress.patternId, args.patternId))
            .returning()
        : await db.insert(schema.patternProgress).values(base).returning();
      const logId = await logTransition(args.action, {
        intervalDays: base.intervalDays,
        confidence: base.confidence,
      });
      ctx.invalidateQueries();
      return {
        progress: progressOut(saved),
        logId,
        gradePreviews: gradePreviews(srsStateOf(saved), pattern.cefr),
        manualPreviews: manualPreviews(saved, pattern.cefr),
      };
    },
  }),

  getPattern: defineAction({
    description: "取一个句型的完整条目（搭配句型/语法句型组别、框架、双例句、搭配、提示、头词链接）、学习进度与底部四格间隔预览。",
    request: z.object({ patternId: z.string().min(1).max(80) }),
    response: z.object({
      pattern: patternDetail,
      progress: progressShape.nullable(),
      gradePreviews: gradePreviewShape,
      manualPreviews: gradePreviewShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { patternById } = await dataset();
      const pattern = patternById.get(args.patternId);
      if (!pattern) throw new Error("句型库中没有这一条");
      const rows = await db
        .select()
        .from(schema.patternProgress)
        .where(eq(schema.patternProgress.patternId, args.patternId));
      const sentences = await sentenceMap(ctx, "pattern");
      return {
        pattern: await patternOut(pattern),
        progress: withSentence(progressOut(rows[0]), sentences.get(args.patternId)),
        gradePreviews: gradePreviews(srsStateOf(rows[0]), pattern.cefr),
        manualPreviews: manualPreviews(rows[0], pattern.cefr),
      };
    },
  }),

  getDiagnostic: defineAction({
    description:
      "取入口诊断题：180 个分层抽样词（每 CEFR 层 30 个）与 30 条词块 pattern 题，并带回已保存的作答进度。",
    request: z.object({}),
    response: z.object({
      items: z.array(
        z.object({
          wordId: z.number(),
          word: z.string(),
          ipaUk: z.string(),
          ipaUs: z.string(),
          cefr: z.string(),
          topic: z.string(),
          meaningsZh: z.string(),
        }),
      ),
      savedAnswers: z.array(
        z.object({
          wordId: z.number(),
          rating: z.string(),
          correct: z.boolean().nullable(),
        }),
      ),
      lastChunkCheck: z
        .object({
          takenLocalDate: z.string(),
          can: z.number(),
          total: z.number(),
          suggestedChunkDaily: z.number(),
        })
        .nullable(),
      chunkItems: z.array(
        z.object({
          chunkId: z.string(),
          chunk: z.string(),
          category: z.string(),
          chunkType: z.string(),
          pattern: z.string(),
          meaningsZh: z.string(),
          example1En: z.string(),
          example1Zh: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const { wordById, chunkById, diagnosticWordIds, diagnosticChunkIds } = await dataset();
      const items = diagnosticWordIds
        .map((id) => wordById.get(id))
        .filter((w): w is Word => Boolean(w))
        .map((w) => ({
          wordId: w.id,
          word: w.word,
          ipaUk: w.ipaUk,
          ipaUs: w.ipaUs,
          cefr: w.cefr,
          topic: w.topic,
          meaningsZh: w.meaningsZh,
        }));
      const chunkItems = diagnosticChunkIds
        .map((id) => chunkById.get(id))
        .filter((c): c is Chunk => Boolean(c))
        .map((c) => ({
          chunkId: c.id,
          chunk: c.chunk,
          category: c.category,
          chunkType: c.chunkType,
          pattern: c.pattern,
          meaningsZh: displayChunkMeanings(c.meaningsZh),
          example1En: c.example1En,
          example1Zh: c.example1Zh,
        }));
      const stateRows = await db
        .select()
        .from(schema.diagnosticState)
        .where(eq(schema.diagnosticState.id, 1));
      let savedAnswers: { wordId: number; rating: string; correct: boolean | null }[] = [];
      if (stateRows[0]) {
        try {
          const parsed = JSON.parse(stateRows[0].answersJson) as typeof savedAnswers;
          if (Array.isArray(parsed)) savedAnswers = parsed;
        } catch {
          savedAnswers = [];
        }
      }
      const chunkCheckRows = await db
        .select()
        .from(schema.diagnosticChunkResults)
        .orderBy(desc(schema.diagnosticChunkResults.id))
        .limit(1);
      const last = chunkCheckRows[0];
      return {
        items,
        savedAnswers,
        chunkItems,
        lastChunkCheck: last
          ? {
              takenLocalDate: last.takenLocalDate,
              can: last.can,
              total: last.total,
              suggestedChunkDaily: last.suggestedChunkDaily,
            }
          : null,
      };
    },
  }),

  saveDiagnosticProgress: defineAction({
    description: "保存入口诊断的作答进度，中断后可继续。",
    request: z.object({
      answers: z
        .array(
          z.object({
            wordId: z.number().int().positive(),
            rating: z.enum(["会", "眼熟", "不会"]),
            correct: z.boolean().nullable(),
          }),
        )
        .max(180),
    }),
    response: z.object({ saved: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const existing = await db
        .select()
        .from(schema.diagnosticState)
        .where(eq(schema.diagnosticState.id, 1));
      if (existing[0]) {
        await db
          .update(schema.diagnosticState)
          .set({ answersJson: JSON.stringify(args.answers), updatedAt: now })
          .where(eq(schema.diagnosticState.id, 1));
      } else {
        await db.insert(schema.diagnosticState).values({
          id: 1,
          answersJson: JSON.stringify(args.answers),
          updatedAt: now,
        });
      }
      return { saved: args.answers.length };
    },
  }),

  submitDiagnostic: defineAction({
    description:
      "提交入口诊断：按 CEFR 层算正确率、估算已识词量、给出建议起始层；markKnown 开启时按文案落库——会且答对进熟词本待确认（中高，30 天后抽查），眼熟或会但没说对进生词本（模糊，3–5 天），不会进生词本（忘了，1–3 天）；已评分过的词不覆盖。",
    request: z.object({
      answers: z
        .array(
          z.object({
            wordId: z.number().int().positive(),
            rating: z.enum(["会", "眼熟", "不会"]),
            correct: z.boolean(),
          }),
        )
        .min(1)
        .max(180),
      markKnown: z.boolean().default(true),
      localDate,
    }),
    response: z.object({
      total: z.number(),
      correct: z.number(),
      estimatedKnown: z.number(),
      suggestedStart: z.string(),
      perLevel: z.array(
        z.object({
          cefr: z.string(),
          total: z.number(),
          correct: z.number(),
          accuracy: z.number(),
          libraryTotal: z.number(),
          estimatedKnown: z.number(),
        }),
      ),
      markedKnown: z.number(),
      markedNew: z.number(),
      skipped: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { words, wordById } = await dataset();
      const libraryTotals = new Map<string, number>();
      for (const w of words) libraryTotals.set(w.cefr, (libraryTotals.get(w.cefr) ?? 0) + 1);
      const perLevelMap = new Map<string, { total: number; correct: number }>();
      let correctTotal = 0;
      for (const a of args.answers) {
        const w = wordById.get(a.wordId);
        if (!w) continue;
        const entry = perLevelMap.get(w.cefr) ?? { total: 0, correct: 0 };
        entry.total += 1;
        if (a.correct) {
          entry.correct += 1;
          correctTotal += 1;
        }
        perLevelMap.set(w.cefr, entry);
      }
      const perLevel = CEFR_LEVELS.map((cefr) => {
        const entry = perLevelMap.get(cefr) ?? { total: 0, correct: 0 };
        const libraryTotal = libraryTotals.get(cefr) ?? 0;
        const accuracy = entry.total ? entry.correct / entry.total : 0;
        return {
          cefr,
          total: entry.total,
          correct: entry.correct,
          accuracy: Math.round(accuracy * 1000) / 1000,
          libraryTotal,
          estimatedKnown: Math.round(accuracy * libraryTotal),
        };
      });
      const estimatedKnown = perLevel.reduce((sum, l) => sum + l.estimatedKnown, 0);
      const suggested =
        perLevel.find((l) => l.total > 0 && l.accuracy < 0.85)?.cefr ?? "C2";
      await db.insert(schema.diagnosticResults).values({
        takenLocalDate: args.localDate,
        total: args.answers.length,
        correct: correctTotal,
        estimatedKnown,
        suggestedStart: suggested,
        perLevelJson: JSON.stringify(perLevel),
      });
      let markedKnown = 0;
      let markedNew = 0;
      let skipped = 0;
      if (args.markKnown) {
        const now = new Date();
        for (const a of args.answers) {
          const w = wordById.get(a.wordId);
          if (!w) continue;
          const existing = await db
            .select()
            .from(schema.wordProgress)
            .where(eq(schema.wordProgress.wordId, a.wordId));
          const prev = existing[0];
          // Already graded through study: diagnostic never overwrites a
          // live schedule. Un-graded marks are refreshed by the fresher
          // diagnostic evidence.
          if (prev && prev.reps > 0) {
            skipped += 1;
            continue;
          }
          const grade =
            a.rating === "会" && a.correct
              ? ("good" as const)
              : a.rating === "不会"
                ? ("again" as const)
                : ("hard" as const);
          const srs = applyGrade(srsStateOf(prev), grade, now, null, w.cefr);
          const values = {
            wordId: a.wordId,
            status: srs.status,
            depth: prev?.depth ?? defaultDepth(w.valueScore),
            ease: prev?.ease ?? 2.5,
            intervalDays: srs.intervalDays,
            // Not yet studied: reps stays 0 so 生词本 words still enter
            // the new-word queue first and 熟词本 words wait for check.
            reps: 0,
            lapses: prev?.lapses ?? 0,
            correctCount: prev?.correctCount ?? 0,
            wrongCount: prev?.wrongCount ?? 0,
            starred: familiarityForGrade(grade) === "new" ? 1 : 0,
            familiarity: familiarityForGrade(grade),
            confidence: srs.confidence,
            dueAt: srs.dueAt,
            scheduleVersion: 1,
            firstLearnedAt:
              grade === "good" ? (prev?.firstLearnedAt ?? now) : (prev?.firstLearnedAt ?? null),
            lastReviewedAt: now,
            updatedAt: now,
          };
          if (prev) {
            await db
              .update(schema.wordProgress)
              .set(values)
              .where(eq(schema.wordProgress.wordId, a.wordId));
          } else {
            await db.insert(schema.wordProgress).values(values);
          }
          await db.insert(schema.reviewLog).values({
            kind: "word",
            itemId: String(a.wordId),
            mode: "diagnostic",
            grade,
            correct: a.correct ? 1 : 0,
            prevIntervalDays: prev?.intervalDays ?? 0,
            intervalDays: srs.intervalDays,
            prevConfidence: confidenceOf(prev),
            confidence: srs.confidence,
            prevStateJson: JSON.stringify(prev ?? null),
            eventType: "diagnostic",
            prevDueAt: prev?.dueAt ?? null,
            localDate: args.localDate,
          });
          if (grade === "good") markedKnown += 1;
          else markedNew += 1;
        }
      }
      await db
        .update(schema.diagnosticState)
        .set({ answersJson: "[]", updatedAt: new Date() })
        .where(eq(schema.diagnosticState.id, 1));
      ctx.invalidateQueries();
      return {
        total: args.answers.length,
        correct: correctTotal,
        estimatedKnown,
        suggestedStart: suggested,
        perLevel,
        markedKnown,
        markedNew,
        skipped,
      };
    },
  }),

  submitChunkDiagnostic: defineAction({
    description:
      "保存词块 pattern 自检（30 条）结果并给出每日词块建议；还不能造句且未练过的词块进生词本（模糊，3–5 天）优先排进词块队列，已练过的不覆盖。",
    request: z.object({
      answers: z
        .array(z.object({ chunkId: z.string().min(1).max(80), can: z.boolean() }))
        .min(1)
        .max(30),
      localDate,
    }),
    response: z.object({
      can: z.number(),
      total: z.number(),
      suggestedChunkDaily: z.number(),
      currentChunkDaily: z.number(),
      markedNew: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const { chunkById } = await dataset();
      const valid = args.answers.filter((a) => chunkById.has(a.chunkId));
      const can = valid.filter((a) => a.can).length;
      const total = valid.length;
      const suggestedChunkDaily = can <= 9 ? 8 : can <= 19 ? 5 : 3;
      await db.insert(schema.diagnosticChunkResults).values({
        takenLocalDate: args.localDate,
        can,
        total,
        suggestedChunkDaily,
        answersJson: JSON.stringify(valid),
      });
      let markedNew = 0;
      const now = new Date();
      for (const a of valid) {
        if (a.can) continue;
        const chunk = chunkById.get(a.chunkId);
        if (!chunk) continue;
        const existing = await db
          .select()
          .from(schema.chunkProgress)
          .where(eq(schema.chunkProgress.chunkId, a.chunkId));
        const prev = existing[0];
        if (prev && (prev.reps > 0 || prev.familiarity === "known")) continue;
        const srs = applyGrade(srsStateOf(prev), "hard", now, null, chunk.cefr);
        const values = {
          chunkId: a.chunkId,
          status: "learning" as const,
          ease: prev?.ease ?? 2.5,
          intervalDays: srs.intervalDays,
          reps: 0,
          lapses: prev?.lapses ?? 0,
          correctCount: prev?.correctCount ?? 0,
          wrongCount: prev?.wrongCount ?? 0,
          starred: 1,
          familiarity: "new" as const,
          confidence: srs.confidence,
          dueAt: srs.dueAt,
          scheduleVersion: 1,
          firstLearnedAt: prev?.firstLearnedAt ?? null,
          lastReviewedAt: now,
          updatedAt: now,
        };
        if (prev) {
          await db
            .update(schema.chunkProgress)
            .set(values)
            .where(eq(schema.chunkProgress.chunkId, a.chunkId));
        } else {
          await db.insert(schema.chunkProgress).values(values);
        }
        await db.insert(schema.reviewLog).values({
          kind: "chunk",
          itemId: a.chunkId,
          mode: "diagnostic",
          grade: "hard",
          correct: 0,
          prevIntervalDays: prev?.intervalDays ?? 0,
          intervalDays: srs.intervalDays,
          prevConfidence: confidenceOf(prev),
          confidence: srs.confidence,
          prevStateJson: JSON.stringify(prev ?? null),
          eventType: "diagnostic",
          prevDueAt: prev?.dueAt ?? null,
          localDate: args.localDate,
        });
        markedNew += 1;
      }
      ctx.invalidateQueries();
      return {
        can,
        total,
        suggestedChunkDaily,
        currentChunkDaily: settings.chunkDaily,
        markedNew,
      };
    },
  }),

  getQuiz: defineAction({
    description:
      "生成一组测验题：释义选择、拼写、例句填空、词块句型（词块 1,100 与句型 400 混排），或输入输出组——听力跟读（TTS 读例句选中文）、阅读理解（例句选中文理解）、口语复述与写作造句（中文提示+框架，参考句展开后自评、造句保存）；已学池含评分过的与诊断/手动进熟词本的，不足时用起始层队列热身；题面音标随主攻口音。冲刺总测由客户端混排本动作多组题与知识题。",
    request: z.object({
      type: z.enum([
        "meaning",
        "spelling",
        "cloze",
        "chunk",
        "listening",
        "reading",
        "speaking",
        "writing",
      ]),
      count: z.number().int().min(3).max(30).default(10),
    }),
    response: z.object({
      scopeNote: z.string(),
      questions: z.array(
        z.object({
          kind: z.string(),
          itemId: z.string(),
          prompt: z.string(),
          promptSub: z.string(),
          options: z.array(z.string()),
          answerIndex: z.number(),
          answerText: z.string(),
          explanation: z.string(),
          section: z.string(),
          speakText: z.string(),
          referenceText: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const { words, wordById, chunks, chunkById, patterns, patternById } = await dataset();
      const primaryIpa = (w: Word) =>
        settings.accent === "en-US" ? w.ipaUs || w.ipaUk : w.ipaUk || w.ipaUs;
      const firstSense = (m: string) => (m.split("|")[0] ?? m).trim();
      // Option texts are deduplicated after normalization: two identical
      // options with only one marked correct must never appear.
      const normalizeOption = (t: string) =>
        t.trim().toLowerCase().replace(/\s+/g, " ").replace(/[。.!！?？]+$/, "");
      const uniqueDistractors = (answer: string, candidates: string[], count = 3) => {
        const seen = new Set([normalizeOption(answer)]);
        const out: string[] = [];
        for (const c of candidates) {
          const key = normalizeOption(c);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          out.push(c);
          if (out.length >= count) break;
        }
        return out;
      };
      const questions: {
        kind: string;
        itemId: string;
        prompt: string;
        promptSub: string;
        options: string[];
        answerIndex: number;
        answerText: string;
        explanation: string;
        section: string;
        speakText: string;
        referenceText: string;
      }[] = [];
      const sectionOf = (kind: string) =>
        args.type === "listening"
          ? "听力"
          : args.type === "reading"
            ? "阅读"
            : args.type === "speaking"
              ? "口语"
              : args.type === "writing"
                ? "写作"
                : kind === "word"
                  ? "词汇"
                  : "词块句型";
      let scopeNote = "";

      if (args.type === "chunk") {
        const cp = await db.select().from(schema.chunkProgress);
        const pp = await db.select().from(schema.patternProgress);
        const isLearned = (p: AnyProgressRow) =>
          p.reps > 0 || p.familiarity === "known";
        const learnedChunks = cp
          .filter(isLearned)
          .map((p) => chunkById.get(p.chunkId))
          .filter((c): c is Chunk => Boolean(c));
        const learnedPatterns = pp
          .filter((p) => patternById.has(p.patternId) && isLearned(p))
          .map((p) => patternById.get(p.patternId))
          .filter((pat): pat is SentencePattern => Boolean(pat));
        const learnedTotal = learnedChunks.length + learnedPatterns.length;
        const useLearned = learnedTotal >= 8;
        const chunkPool = useLearned ? learnedChunks : chunks;
        const patternPool = useLearned ? learnedPatterns : patterns;
        scopeNote = useLearned
          ? `从你已学的 ${learnedChunks.length} 个词块与 ${learnedPatterns.length} 个句型中出题（已学含诊断/手动进熟词本），答错自动进生词本提前抽查`
          : "已学词块/句型还少，先从词块库与句型库（搭配 300 + 语法 100）混排热身，答错自动进生词本";
        // Guarantee both kinds appear when both pools are available, so
        // 「词块句型」 never degenerates into chunk-only questions.
        let patternCount = Math.round(
          (args.count * patternPool.length) /
            Math.max(1, chunkPool.length + patternPool.length),
        );
        if (patternPool.length > 0 && chunkPool.length > 0 && args.count >= 5) {
          patternCount = Math.min(args.count - 2, Math.max(2, patternCount));
        } else if (patternPool.length === 0) {
          patternCount = 0;
        } else if (chunkPool.length === 0) {
          patternCount = args.count;
        }
        patternCount = Math.min(patternCount, patternPool.length);
        const chunkCount = Math.min(args.count - patternCount, chunkPool.length);
        // Within patterns keep both groups present in warmup pools.
        const pickedPatterns: SentencePattern[] = [];
        if (patternCount > 0) {
          const collocation = shuffle(patternPool.filter((pat) => pat.group === "搭配句型"));
          const grammar = shuffle(patternPool.filter((pat) => pat.group === "语法句型"));
          if (collocation.length && grammar.length && patternCount >= 2) {
            pickedPatterns.push(collocation[0] as SentencePattern, grammar[0] as SentencePattern);
          }
          const rest = shuffle(
            patternPool.filter((pat) => !pickedPatterns.includes(pat)),
          );
          pickedPatterns.push(...rest.slice(0, patternCount - pickedPatterns.length));
        }
        const pickedChunks = shuffle(chunkPool).slice(0, chunkCount);
        type Picked =
          | { kind: "chunk"; chunk: Chunk }
          | { kind: "pattern"; pattern: SentencePattern };
        const picked: Picked[] = shuffle([
          ...pickedChunks.map((chunk): Picked => ({ kind: "chunk", chunk })),
          ...pickedPatterns.map((pattern): Picked => ({ kind: "pattern", pattern })),
        ]);
        for (const item of picked) {
          if (item.kind === "pattern") {
            const pat = item.pattern;
            const usable = (x: SentencePattern) =>
              x.id !== pat.id &&
              firstSense(displayChunkMeanings(x.meaningsZh)) !==
                firstSense(displayChunkMeanings(pat.meaningsZh));
            const distractors = uniqueDistractors(pat.pattern, [
              ...shuffle(patterns.filter((x) => usable(x) && x.group === pat.group && x.category === pat.category)),
              ...shuffle(patterns.filter((x) => usable(x) && x.group === pat.group && x.category !== pat.category)),
              ...shuffle(patterns.filter((x) => usable(x) && x.group !== pat.group)),
            ].map((x) => x.pattern));
            if (distractors.length < 3) continue;
            const options = shuffle([pat.pattern, ...distractors]);
            questions.push({
              kind: "pattern",
              itemId: pat.id,
              prompt: firstSense(displayChunkMeanings(pat.meaningsZh)),
              promptSub: `${pat.group} · ${pat.category} · 例：${pat.example1Zh}`,
              options,
              answerIndex: options.indexOf(pat.pattern),
              answerText: pat.pattern,
              explanation: `${pat.pattern}：${displayChunkMeanings(pat.meaningsZh)}。${pat.example1En}（${pat.example1Zh}）${pat.tipZh ? ` ${pat.tipZh}` : ""}`,
              section: sectionOf("pattern"),
              speakText: "",
              referenceText: pat.example1En,
            });
            continue;
          }
          const c = item.chunk;
          // Distractors: same learning type first, then same category;
          // never the item's own main/variant (a little vs a little bit
          // would both be right) and never an identical meaning.
          const related = new Set(
            [c.variantOf, ...chunks.filter((x) => x.variantOf === c.id).map((x) => x.id)].filter(Boolean),
          );
          const usable = (x: Chunk) =>
            x.id !== c.id &&
            !related.has(x.id) &&
            firstSense(displayChunkMeanings(x.meaningsZh)) !==
              firstSense(displayChunkMeanings(c.meaningsZh));
          const distractors = uniqueDistractors(c.chunk, [
            ...shuffle(chunks.filter((x) => usable(x) && x.chunkType === c.chunkType)),
            ...shuffle(
              chunks.filter(
                (x) => usable(x) && x.chunkType !== c.chunkType && x.category === c.category,
              ),
            ),
            ...shuffle(chunks.filter((x) => usable(x))),
          ].map((x) => x.chunk));
          if (distractors.length < 3) continue;
          const options = shuffle([c.chunk, ...distractors]);
          // Question form follows the chunk type: frames are completed,
          // social formulas are chosen for a situation, the rest are
          // meaning -> chunk with the pattern as the production cue.
          const promptSub =
            c.chunkType === "句型框"
              ? `补全句型：${c.pattern}`
              : c.chunkType === "社交套话"
                  ? `情景回应 · 例：${c.example1Zh}`
                  : `句型：${c.pattern}`;
          questions.push({
            kind: "chunk",
            itemId: c.id,
            prompt: firstSense(displayChunkMeanings(c.meaningsZh)),
            promptSub,
            options,
            answerIndex: options.indexOf(c.chunk),
            answerText: c.chunk,
            explanation: `${c.chunk}：${displayChunkMeanings(c.meaningsZh)}。${c.example1En}（${c.example1Zh}）`,
            section: sectionOf("chunk"),
            speakText: "",
            referenceText: c.example1En,
          });
        }
        return { scopeNote, questions };
      }


      if (args.type === "speaking" || args.type === "writing") {
        // 输入输出·输出组：中文提示 + 词块/句型框架，参考句展开后自评。
        // 只保存造句与自评，不假装自动批改（客户端明示）。
        const cp = await db.select().from(schema.chunkProgress);
        const pp = await db.select().from(schema.patternProgress);
        const isLearned = (row: AnyProgressRow) =>
          row.reps > 0 || row.familiarity === "known";
        const learnedChunks = cp
          .filter(isLearned)
          .map((row) => chunkById.get(row.chunkId))
          .filter((c): c is Chunk => Boolean(c));
        const learnedPatterns = pp
          .filter((row) => patternById.has(row.patternId) && isLearned(row))
          .map((row) => patternById.get(row.patternId))
          .filter((pat): pat is SentencePattern => Boolean(pat));
        const useLearned = learnedChunks.length + learnedPatterns.length >= 6;
        const chunkPool = useLearned ? learnedChunks : chunks;
        const patternPool = useLearned ? learnedPatterns : patterns;
        scopeNote = useLearned
          ? `从你已学的词块与句型中出题：${args.type === "speaking" ? "看中文提示，先开口说，再展开参考句自评" : "看中文提示与框架，写一句自己的句子，再展开参考句自评"}。只保存造句与自评，不自动批改；自评「还不能」会进生词本提前抽查`
          : `已学词块/句型还少，先从词块库与句型库热身：${args.type === "speaking" ? "看中文提示，先开口说，再展开参考句自评" : "看中文提示与框架，写一句自己的句子，再展开参考句自评"}。只保存造句与自评，不自动批改`;
        type Picked =
          | { kind: "chunk"; chunk: Chunk }
          | { kind: "pattern"; pattern: SentencePattern };
        const patternCount = Math.min(
          patternPool.length,
          Math.max(1, Math.round(args.count / 2)),
        );
        const picked: Picked[] = shuffle([
          ...shuffle(chunkPool)
            .slice(0, Math.max(0, args.count - patternCount))
            .map((chunk): Picked => ({ kind: "chunk", chunk })),
          ...shuffle(patternPool)
            .slice(0, patternCount)
            .map((pattern): Picked => ({ kind: "pattern", pattern })),
        ]);
        for (const item of picked) {
          if (questions.length >= args.count) break;
          const isPattern = item.kind === "pattern";
          const frame = isPattern ? item.pattern.pattern : item.chunk.chunk;
          const patternText = isPattern ? item.pattern.pattern : item.chunk.pattern;
          const meaning = isPattern
            ? displayChunkMeanings(item.pattern.meaningsZh)
            : displayChunkMeanings(item.chunk.meaningsZh);
          const exampleEn = isPattern ? item.pattern.example1En : item.chunk.example1En;
          const exampleZh = isPattern ? item.pattern.example1Zh : item.chunk.example1Zh;
          questions.push({
            kind: item.kind,
            itemId: isPattern ? item.pattern.id : item.chunk.id,
            prompt: exampleZh,
            promptSub: `${args.type === "speaking" ? "用这个框架开口说" : "用这个框架写一句"}：${patternText}（${firstSense(meaning)}）`,
            options: [],
            answerIndex: -1,
            answerText: exampleEn,
            explanation: `${frame}：${meaning}。参考句 ${exampleEn}（${exampleZh}）`,
            section: sectionOf(item.kind),
            speakText: exampleEn,
            referenceText: exampleEn,
          });
        }
        return { scopeNote, questions };
      }

      const wp = await db.select().from(schema.wordProgress);
      const learnedWords = wp
        .filter((p) => p.reps > 0 || p.familiarity === "known")
        .sort((a, b) => b.wrongCount - a.wrongCount)
        .map((p) => wordById.get(p.wordId))
        .filter((w): w is Word => Boolean(w));
      let pool: Word[];
      if (learnedWords.length >= 12) {
        pool = learnedWords;
        scopeNote = `从你已学的 ${learnedWords.length} 个词中出题（含诊断/手动进熟词本），错得多的优先；答错自动进生词本提前抽查，音标为${settings.accent === "en-US" ? "美音" : "英音"}（主攻口音）`;
      } else {
        pool = newWordCandidates(
          words,
          new Map(wp.map((p) => [p.wordId, p])),
          settings.startCefr,
          settings.goalProfile,
        ).slice(0, 300);
        scopeNote = `已学词还少，先从 ${settings.startCefr} 层队列前段出题热身；答错自动进生词本，音标为${settings.accent === "en-US" ? "美音" : "英音"}（主攻口音）`;
      }

      const blankOut = (sentence: string, word: string): string | null => {
        const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(`\\b${escaped}(s|es|ed|ing|d)?\\b`, "gi");
        if (!re.test(sentence)) return null;
        const blanked = sentence.replace(re, "＿＿＿＿");
        // Answer must not remain visible elsewhere in the sentence.
        return new RegExp(`\\b${escaped}\\b`, "i").test(blanked) ? null : blanked;
      };

      for (const w of shuffle(pool)) {
        if (questions.length >= args.count) break;
        if (args.type === "meaning") {
          const distractors = uniqueDistractors(
            firstSense(w.meaningsZh),
            shuffle(
              words.filter(
                (x) => x.cefr === w.cefr && x.id !== w.id && firstSense(x.meaningsZh) !== firstSense(w.meaningsZh),
              ),
            ).map((x) => firstSense(x.meaningsZh)),
          );
          if (distractors.length < 3) continue;
          const options = shuffle([firstSense(w.meaningsZh), ...distractors]);
          questions.push({
            kind: "word",
            itemId: String(w.id),
            prompt: w.word,
            promptSub: `${primaryIpa(w)} · ${w.cefr}`,
            options,
            answerIndex: options.indexOf(firstSense(w.meaningsZh)),
            answerText: firstSense(w.meaningsZh),
            explanation: `${w.word} ${w.meaningsZh}。${w.example1En}（${w.example1Zh}）`,
            section: sectionOf("word"),
            speakText: "",
            referenceText: w.example1En,
          });
        } else if (args.type === "spelling") {
          if (!/^[a-zA-Z][a-zA-Z'-]*$/.test(w.word)) continue;
          const blanked = blankOut(w.example1En, w.word);
          questions.push({
            kind: "word",
            itemId: String(w.id),
            prompt: firstSense(w.meaningsZh),
            promptSub: `${primaryIpa(w)} · ${w.cefr}${blanked ? `\n${blanked}` : ""}`,
            options: [],
            answerIndex: -1,
            answerText: w.word,
            explanation: `${w.word} ${primaryIpa(w)}：${w.meaningsZh}`,
            section: sectionOf("word"),
            speakText: "",
            referenceText: w.example1En,
          });
        } else if (args.type === "listening" || args.type === "reading") {
          // 输入组：听力只给音频（题面不露英文），阅读给例句选中文理解。
          // 材料就是词库例句，不假装有分级读物/听力材料库。
          if (!w.example1En || !w.example1Zh) continue;
          const distractors = uniqueDistractors(
            w.example1Zh,
            shuffle(
              words.filter(
                (x) =>
                  x.id !== w.id &&
                  x.example1Zh &&
                  x.example1Zh !== w.example1Zh &&
                  Math.abs(x.example1Zh.length - w.example1Zh.length) <= 12,
              ),
            ).map((x) => x.example1Zh),
          );
          if (distractors.length < 3) continue;
          const options = shuffle([w.example1Zh, ...distractors]);
          questions.push({
            kind: "word",
            itemId: String(w.id),
            prompt:
              args.type === "listening"
                ? "听例句，选最贴切的中文意思"
                : w.example1En,
            promptSub:
              args.type === "listening"
                ? `${w.cefr} · 先听整句抓主干，可重播；跟读一遍再选`
                : `${w.cefr} · 先抓主干（谁做什么），再看细节；生词 ${w.word} ${primaryIpa(w)}`,
            options,
            answerIndex: options.indexOf(w.example1Zh),
            answerText: w.example1Zh,
            explanation: `${w.example1En}（${w.example1Zh}）${w.word}：${w.meaningsZh}`,
            section: sectionOf("word"),
            speakText: w.example1En,
            referenceText: w.example1En,
          });
        } else {
          const blanked1 = blankOut(w.example1En, w.word);
          const blanked2 = blanked1 ? null : blankOut(w.example2En, w.word);
          const blanked = blanked1 ?? blanked2;
          if (!blanked) continue;
          // Chinese hint must translate the sentence actually blanked.
          const blankedZh = blanked1 ? w.example1Zh : w.example2Zh;
          const blankedEn = blanked1 ? w.example1En : w.example2En;
          const distractors = uniqueDistractors(
            w.word,
            shuffle(
              words.filter((x) => x.cefr === w.cefr && x.wordType === w.wordType && x.id !== w.id),
            ).map((x) => x.word),
          );
          if (distractors.length < 3) continue;
          const options = shuffle([w.word, ...distractors]);
          questions.push({
            kind: "word",
            itemId: String(w.id),
            prompt: blanked,
            promptSub: blankedZh,
            options,
            answerIndex: options.indexOf(w.word),
            answerText: w.word,
            explanation: `${w.word}：${w.meaningsZh}。${blankedEn}（${blankedZh}）${w.tipZh ? ` ${w.tipZh}` : ""}`,
            section: sectionOf("word"),
            speakText: "",
            referenceText: blankedEn,
          });
        }
      }
      return { scopeNote, questions };
    },
  }),

  logQuiz: defineAction({
    description:
      "记录一道测验题（单词/词块/句型/冲刺知识题，含输入输出自评）：答对只记对错计数、不延长间隔；单词/词块/句型答错自动进生词本提前抽查，知识题计入今日测验与统计测验正确率但不进生词本（错题回专栏查阅）；口语写作造句随题保存。",
    request: z.object({
      kind: z.enum(["word", "chunk", "pattern", "knowledge"]),
      itemId: z.string().min(1).max(80),
      quizType: z.string().min(1).max(20),
      correct: z.boolean(),
      localDate,
      sentence: z.string().max(500).optional(),
    }),
    response: z.object({ ok: z.boolean(), reflow: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.kind === "knowledge") {
        if (!/^(phonics-([1-9]|1[0-3])|grammar-([1-9]|[12][0-9]|30))$/.test(args.itemId)) {
          throw new Error("知识题条目不在专栏中");
        }
        await db.insert(schema.reviewLog).values({
          kind: "knowledge",
          itemId: args.itemId,
          mode: `quiz:${args.quizType}`,
          grade: args.correct ? "good" : "again",
          correct: args.correct ? 1 : 0,
          prevIntervalDays: null,
          intervalDays: null,
          prevConfidence: null,
          confidence: null,
          prevStateJson: null,
          eventType: "quiz",
          prevDueAt: null,
          localDate: args.localDate,
        });
        ctx.invalidateQueries();
        return {
          ok: true,
          reflow: args.correct
            ? "知识题已计入测验统计"
            : "知识题已计入测验统计，错题回专栏对应条目查阅（不进生词本）",
        };
      }
      const { wordById, chunkById, patternById } = await dataset();
      const cefr =
        args.kind === "word"
          ? wordById.get(Number(args.itemId))?.cefr
          : args.kind === "chunk"
            ? chunkById.get(args.itemId)?.cefr
            : patternById.get(args.itemId)?.cefr;
      if (!cefr) throw new Error("测验条目不在库中");
      if (args.sentence?.trim()) {
        await saveSentence(ctx, args.kind, args.itemId, args.sentence);
      }
      const prev =
        args.kind === "word"
          ? (
              await db
                .select()
                .from(schema.wordProgress)
                .where(eq(schema.wordProgress.wordId, Number(args.itemId)))
            )[0]
          : args.kind === "chunk"
            ? (
                await db
                  .select()
                  .from(schema.chunkProgress)
                  .where(eq(schema.chunkProgress.chunkId, args.itemId))
              )[0]
            : (
                await db
                  .select()
                  .from(schema.patternProgress)
                  .where(eq(schema.patternProgress.patternId, args.itemId))
              )[0];
      const now = new Date();
      let reflow = "";
      let nextInterval = prev?.intervalDays ?? 0;
      let nextConfidence: Confidence | null = confidenceOf(prev);
      let grade = args.correct ? "good" : "again";
      if (args.correct) {
        // Correct: counter only, interval/familiarity untouched. No row
        // is created for a warmup guess.
        if (prev) {
          if (args.kind === "word") {
            await db
              .update(schema.wordProgress)
              .set({ correctCount: sql`${schema.wordProgress.correctCount} + 1` })
              .where(eq(schema.wordProgress.wordId, Number(args.itemId)));
          } else if (args.kind === "chunk") {
            await db
              .update(schema.chunkProgress)
              .set({ correctCount: sql`${schema.chunkProgress.correctCount} + 1` })
              .where(eq(schema.chunkProgress.chunkId, args.itemId));
          } else {
            await db
              .update(schema.patternProgress)
              .set({ correctCount: sql`${schema.patternProgress.correctCount} + 1` })
              .where(eq(schema.patternProgress.patternId, args.itemId));
          }
        }
      } else {
        const unlearned = !prev || (prev.reps === 0 && prev.familiarity !== "known");
        grade = unlearned || prev?.familiarity === "known" ? "hard" : "again";
        const srs = applyGrade(
          srsStateOf(prev),
          grade as "again" | "hard",
          now,
          null,
          cefr,
        );
        nextInterval = srs.intervalDays;
        nextConfidence = srs.confidence;
        const common = {
          status: unlearned ? ("learning" as const) : srs.status,
          ease: srs.ease,
          intervalDays: srs.intervalDays,
          // Unlearned warmup items keep reps 0 so they still go through
          // the learning queue; learned items count this as a check.
          reps: unlearned ? 0 : srs.reps,
          lapses:
            (prev?.lapses ?? 0) +
            (!unlearned && prev?.familiarity === "known" ? 1 : 0) +
            (!unlearned && grade === "again" && prev?.familiarity !== "known" ? 1 : 0),
          correctCount: prev?.correctCount ?? 0,
          wrongCount: (prev?.wrongCount ?? 0) + 1,
          starred: 1,
          familiarity: "new" as const,
          confidence: srs.confidence,
          dueAt: srs.dueAt,
          scheduleVersion: 1,
          firstLearnedAt: prev?.firstLearnedAt ?? (unlearned ? null : now),
          lastReviewedAt: now,
          updatedAt: now,
        };
        if (args.kind === "word") {
          const values = {
            wordId: Number(args.itemId),
            depth:
              prev && "depth" in prev
                ? prev.depth
                : defaultDepth(wordById.get(Number(args.itemId))?.valueScore ?? 0),
            ...common,
          };
          if (prev) {
            await db
              .update(schema.wordProgress)
              .set(values)
              .where(eq(schema.wordProgress.wordId, Number(args.itemId)));
          } else {
            await db.insert(schema.wordProgress).values(values);
          }
        } else if (args.kind === "chunk") {
          const values = { chunkId: args.itemId, ...common };
          if (prev) {
            await db
              .update(schema.chunkProgress)
              .set(values)
              .where(eq(schema.chunkProgress.chunkId, args.itemId));
          } else {
            await db.insert(schema.chunkProgress).values(values);
          }
        } else {
          const values = { patternId: args.itemId, ...common };
          if (prev) {
            await db
              .update(schema.patternProgress)
              .set(values)
              .where(eq(schema.patternProgress.patternId, args.itemId));
          } else {
            await db.insert(schema.patternProgress).values(values);
          }
        }
        reflow = `已进生词本（${grade === "hard" ? "模糊" : "忘了"}），${Math.round(srs.intervalDays)} 天后抽查`;
      }
      await db.insert(schema.reviewLog).values({
        kind: args.kind,
        itemId: args.itemId,
        mode: `quiz:${args.quizType}`,
        grade,
        correct: args.correct ? 1 : 0,
        prevIntervalDays: prev?.intervalDays ?? 0,
        intervalDays: nextInterval,
        prevConfidence: confidenceOf(prev),
        confidence: nextConfidence,
        prevStateJson: JSON.stringify(prev ?? null),
        eventType: "quiz",
        prevDueAt: prev?.dueAt ?? null,
        localDate: args.localDate,
      });
      ctx.invalidateQueries();
      return { ok: true, reflow };
    },
  }),

  getStats: defineAction({
    description:
      "学习统计：各 CEFR 层进度、状态分布、近 14 天活动（按条目去重，同组再现不重复计）、未来 7 天到期预测（与今日到期同一判定）、各置信档正式抽查通过率（不含首学/同组再现/手动/测验）与诊断记录。",
    request: z.object({ localDate, tzOffsetMinutes }),
    response: z.object({
      perCefr: z.array(
        z.object({
          cefr: z.string(),
          total: z.number(),
          started: z.number(),
          knownOrMastered: z.number(),
        }),
      ),
      statusCounts: z.array(z.object({ status: z.string(), count: z.number() })),
      depthCounts: z.array(z.object({ depth: z.string(), count: z.number() })),
      last14Days: z.array(
        z.object({
          date: z.string(),
          learn: z.number(),
          review: z.number(),
          chunk: z.number(),
          pattern: z.number(),
          quiz: z.number(),
        }),
      ),
      forecast7: z.array(z.object({ date: z.string(), due: z.number() })),
      totals: z.object({
        learnedWords: z.number(),
        knownWords: z.number(),
        masteredWords: z.number(),
        starredWords: z.number(),
        newBookWords: z.number(),
        knownBookWords: z.number(),
        newBookChunks: z.number(),
        knownBookChunks: z.number(),
        chunksStarted: z.number(),
        totalChunks: z.number(),
        chunksKnownOrMastered: z.number(),
        newBookPatterns: z.number(),
        knownBookPatterns: z.number(),
        patternsStarted: z.number(),
        totalPatterns: z.number(),
        collocationPatternsStarted: z.number(),
        totalCollocationPatterns: z.number(),
        grammarPatternsStarted: z.number(),
        totalGrammarPatterns: z.number(),
        patternsKnownOrMastered: z.number(),
        totalReviews: z.number(),
        reviewAccuracy: z.number().nullable(),
        quizAccuracy: z.number().nullable(),
        streak: z.number(),
      }),
      diagnostics: z.array(
        z.object({
          takenLocalDate: z.string(),
          correct: z.number(),
          total: z.number(),
          estimatedKnown: z.number(),
          suggestedStart: z.string(),
        }),
      ),
      checkStats: z.array(
        z.object({
          key: z.string(),
          label: z.string(),
          total: z.number(),
          passed: z.number(),
          rate: z.number().nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { words, wordById, chunkById, patterns, patternById } = await dataset();
      const wp = await db.select().from(schema.wordProgress);
      const cp = (await db.select().from(schema.chunkProgress)).filter((p) =>
        chunkById.has(p.chunkId),
      );
      const pp = (await db.select().from(schema.patternProgress)).filter((p) =>
        patternById.has(p.patternId),
      );
      const perCefr = CEFR_LEVELS.map((cefr) => {
        const total = words.filter((w) => w.cefr === cefr).length;
        let started = 0;
        let knownOrMastered = 0;
        for (const p of wp) {
          if (wordById.get(p.wordId)?.cefr !== cefr) continue;
          started += 1;
          if (p.familiarity === "known") knownOrMastered += 1;
        }
        return { cefr, total, started, knownOrMastered };
      });
      const statusCounts = ["learning", "review", "mastered"].map((status) => ({
        status,
        count: wp.filter((p) => p.status === status).length,
      }));
      const depthCounts = ["D1", "D2", "D3"].map((depth) => ({
        depth,
        count: wp.filter((p) => p.depth === depth).length,
      }));
      const log = await db
        .select()
        .from(schema.reviewLog)
        .orderBy(asc(schema.reviewLog.localDate));
      const last14Days = Array.from({ length: 14 }, (_, i) => {
        const date = shiftDate(args.localDate, i - 13);
        const rows = log.filter(
          (r) =>
            r.localDate === date &&
            r.eventType !== "manual" &&
            r.eventType !== "diagnostic" &&
            r.mode !== "manual" &&
            r.mode !== "diagnostic",
        );
        const distinct = (mode: string) =>
          new Set(rows.filter((r) => r.mode === mode).map((r) => `${r.kind}:${r.itemId}`)).size;
        return {
          date,
          learn: distinct("learn"),
          review: distinct("review"),
          chunk: distinct("chunk"),
          pattern: distinct("pattern"),
          quiz: rows.filter((r) => r.mode.startsWith("quiz")).length,
        };
      });
      const tz = args.tzOffsetMinutes ?? 0;
      const localDateOf = (d: Date) =>
        new Date(d.getTime() - tz * 60000).toISOString().slice(0, 10);
      const forecast7 = Array.from({ length: 7 }, (_, i) => {
        const date = shiftDate(args.localDate, i);
        const countDue = (p: AnyProgressRow) => {
          if (!isScheduled(p) || !p.dueAt) return false;
          const dueLocalDate = localDateOf(p.dueAt);
          // Today bucket = overdue + due today, exactly the home due
          // count (same isScheduled + day boundary definition).
          return i === 0 ? dueLocalDate <= date : dueLocalDate === date;
        };
        return {
          date,
          due:
            wp.filter(countDue).length +
            cp.filter(countDue).length +
            pp.filter(countDue).length,
        };
      });
      const quizRows = log.filter((r) => r.mode.startsWith("quiz"));
      const accuracy = (rows: typeof log) =>
        rows.length
          ? Math.round((rows.filter((r) => r.correct === 1).length / rows.length) * 1000) / 1000
          : null;
      const checkRows = formalCheckRows(log, tz);
      const bucket = (key: string, label: string, rows: typeof checkRows) => ({
        key,
        label,
        total: rows.length,
        passed: rows.filter((r) => r.grade === "good" || r.grade === "easy").length,
        rate: rows.length
          ? Math.round(
              (rows.filter((r) => r.grade === "good" || r.grade === "easy").length /
                rows.length) *
                1000,
            ) / 1000
          : null,
      });
      const checkStats = [
        bucket("low", "低置信抽查（忘了 · 1–3 天）", checkRows.filter((r) => r.prevConfidence === "low")),
        bucket("midLow", "中低置信抽查（模糊/手动生词 · 3–5 天）", checkRows.filter((r) => r.prevConfidence === "midLow")),
        bucket("midHigh", "中高置信抽查（记得 · 30 天起）", checkRows.filter((r) => r.prevConfidence === "midHigh")),
        bucket(
          "known30",
          "其中：熟词本 30 天抽查",
          checkRows.filter((r) => r.prevConfidence === "midHigh" && r.prevIntervalDays === 30),
        ),
        bucket("high", "高置信抽查（秒懂 · 60 天起）", checkRows.filter((r) => r.prevConfidence === "high")),
      ];
      const diagnostics = await db
        .select()
        .from(schema.diagnosticResults)
        .orderBy(desc(schema.diagnosticResults.id))
        .limit(10);
      return {
        perCefr,
        statusCounts,
        depthCounts,
        last14Days,
        forecast7,
        totals: {
          learnedWords: wp.filter((p) => p.reps > 0 || p.familiarity === "known").length,
          knownWords: wp.filter((p) => p.familiarity === "known").length,
          masteredWords: wp.filter((p) => p.familiarity === "known" && p.status === "mastered").length,
          starredWords: wp.filter((p) => p.familiarity === "new").length,
          newBookWords: wp.filter((p) => p.familiarity === "new").length,
          knownBookWords: wp.filter((p) => p.familiarity === "known").length,
          newBookChunks: cp.filter((p) => p.familiarity === "new").length,
          knownBookChunks: cp.filter((p) => p.familiarity === "known").length,
          chunksStarted: cp.filter((p) => p.reps > 0 || p.familiarity === "known").length,
          totalChunks: chunkById.size,
          chunksKnownOrMastered: cp.filter((p) => p.familiarity === "known").length,
          newBookPatterns: pp.filter((p) => p.familiarity === "new").length,
          knownBookPatterns: pp.filter((p) => p.familiarity === "known").length,
          patternsStarted: pp.filter((p) => p.reps > 0 || p.familiarity === "known").length,
          totalPatterns: patternById.size,
          collocationPatternsStarted: pp.filter(
            (p) =>
              patternById.get(p.patternId)?.group === "搭配句型" &&
              (p.reps > 0 || p.familiarity === "known"),
          ).length,
          totalCollocationPatterns: patterns.filter((pat) => pat.group === "搭配句型").length,
          grammarPatternsStarted: pp.filter(
            (p) =>
              patternById.get(p.patternId)?.group === "语法句型" &&
              (p.reps > 0 || p.familiarity === "known"),
          ).length,
          totalGrammarPatterns: patterns.filter((pat) => pat.group === "语法句型").length,
          patternsKnownOrMastered: pp.filter((p) => p.familiarity === "known").length,
          // totalReviews/reviewAccuracy now mean formal checks and their
          // pass rate （记得/秒懂占比）, matching the checkStats口径.
          totalReviews: checkRows.length,
          reviewAccuracy: checkRows.length
            ? Math.round(
                (checkRows.filter((r) => r.grade === "good" || r.grade === "easy").length /
                  checkRows.length) *
                  1000,
              ) / 1000
            : null,
          quizAccuracy: accuracy(quizRows),
          streak: streakFrom(
            new Set(
              log
                .filter((r) => r.mode !== "manual" && r.mode !== "diagnostic")
                .map((r) => r.localDate),
            ),
            args.localDate,
          ),
        },
        checkStats,
        diagnostics: diagnostics.map((d) => ({
          takenLocalDate: d.takenLocalDate,
          correct: d.correct,
          total: d.total,
          estimatedKnown: d.estimatedKnown,
          suggestedStart: d.suggestedStart,
        })),
      };
    },
  }),


  undoGrade: defineAction({
    description:
      "撤销一次评分：按日志里保存的评分前快照恢复该词/词块/句型进度，并删除这条学习日志。",
    request: z.object({ logId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.reviewLog)
        .where(eq(schema.reviewLog.id, args.logId));
      const log = rows[0];
      if (!log || log.prevStateJson == null) throw new Error("这条评分无法撤销");
      const prev = JSON.parse(log.prevStateJson) as Record<string, unknown> | null;
      const revive = (v: unknown) =>
        typeof v === "string" || typeof v === "number" ? new Date(v) : null;
      if (log.kind === "word") {
        const wordId = Number(log.itemId);
        await db
          .delete(schema.wordProgress)
          .where(eq(schema.wordProgress.wordId, wordId));
        if (prev) {
          await db.insert(schema.wordProgress).values({
            wordId,
            status: prev.status as "learning" | "review" | "mastered" | "known",
            depth: prev.depth as "D1" | "D2" | "D3",
            ease: prev.ease as number,
            intervalDays: prev.intervalDays as number,
            reps: prev.reps as number,
            lapses: prev.lapses as number,
            correctCount: prev.correctCount as number,
            wrongCount: prev.wrongCount as number,
            starred: prev.starred as number,
            familiarity: (prev.familiarity as "new" | "known" | null) ?? null,
            confidence: (prev.confidence as Confidence | null) ?? null,
            dueAt: revive(prev.dueAt),
            scheduleVersion: (prev.scheduleVersion as number) ?? 0,
            firstLearnedAt: revive(prev.firstLearnedAt),
            lastReviewedAt: revive(prev.lastReviewedAt),
            updatedAt: revive(prev.updatedAt) ?? new Date(),
          });
        }
      } else if (log.kind === "pattern") {
        await db
          .delete(schema.patternProgress)
          .where(eq(schema.patternProgress.patternId, log.itemId));
        if (prev) {
          await db.insert(schema.patternProgress).values({
            patternId: log.itemId,
            status: prev.status as "learning" | "review" | "mastered" | "known",
            ease: prev.ease as number,
            intervalDays: prev.intervalDays as number,
            reps: prev.reps as number,
            lapses: prev.lapses as number,
            correctCount: prev.correctCount as number,
            wrongCount: prev.wrongCount as number,
            starred: prev.starred as number,
            familiarity: (prev.familiarity as "new" | "known" | null) ?? null,
            confidence: (prev.confidence as Confidence | null) ?? null,
            dueAt: revive(prev.dueAt),
            scheduleVersion: (prev.scheduleVersion as number) ?? 0,
            firstLearnedAt: revive(prev.firstLearnedAt),
            lastReviewedAt: revive(prev.lastReviewedAt),
            updatedAt: revive(prev.updatedAt) ?? new Date(),
          });
        }
      } else {
        await db
          .delete(schema.chunkProgress)
          .where(eq(schema.chunkProgress.chunkId, log.itemId));
        if (prev) {
          await db.insert(schema.chunkProgress).values({
            chunkId: log.itemId,
            status: prev.status as "learning" | "review" | "mastered" | "known",
            ease: prev.ease as number,
            intervalDays: prev.intervalDays as number,
            reps: prev.reps as number,
            lapses: prev.lapses as number,
            correctCount: prev.correctCount as number,
            wrongCount: prev.wrongCount as number,
            starred: prev.starred as number,
            familiarity: (prev.familiarity as "new" | "known" | null) ?? null,
            confidence: (prev.confidence as Confidence | null) ?? null,
            dueAt: revive(prev.dueAt),
            scheduleVersion: (prev.scheduleVersion as number) ?? 0,
            firstLearnedAt: revive(prev.firstLearnedAt),
            lastReviewedAt: revive(prev.lastReviewedAt),
            updatedAt: revive(prev.updatedAt) ?? new Date(),
          });
        }
      }
      await db.delete(schema.reviewLog).where(eq(schema.reviewLog.id, args.logId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getCourse: defineAction({
    description:
      "弹性 180 天计划与知识专栏状态：计划起始日（可空、不锁天）与已进行天数、拼读 13 课/句法 30 项已看/已练状态、近 14 天每日正式抽查通过数（模糊不算通过，不含首学/同组再现/测验，与统计页同口径）与到期/逾期积压（周复盘红黄绿建议）、已学词/词块/句型累计（对照阶段目标约 1900/460/310）。",
    request: z.object({ localDate, tzOffsetMinutes }),
    response: z.object({
      startedLocalDate: z.string().nullable(),
      currentDay: z.number().nullable(),
      recentDaily: z.array(
        z.object({
          localDate: z.string(),
          answered: z.number(),
          correct: z.number(),
        }),
      ),
      dueTotal: z.number(),
      overdueTotal: z.number(),
      learnedWords: z.number(),
      chunksStarted: z.number(),
      patternsStarted: z.number(),
      modules: z.array(
        z.object({
          moduleId: z.string(),
          // unseen | seen | practiced.
          status: z.string(),
          practicedLocalDate: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const stateRows = await db
        .select()
        .from(schema.courseState)
        .where(eq(schema.courseState.id, 1));
      const startedLocalDate = stateRows[0]?.startedLocalDate ?? null;
      let currentDay: number | null = null;
      if (startedLocalDate) {
        const start = new Date(`${startedLocalDate}T00:00:00Z`).getTime();
        const today = new Date(`${args.localDate}T00:00:00Z`).getTime();
        const diff = Math.floor((today - start) / 86400000) + 1;
        currentDay = Math.max(1, diff);
      }
      // Weekly review口径 = stats口径: formal checks only, passing =
      // 记得/秒懂 (模糊 does not pass); first learning, same-session
      // requeues, quizzes, manual marks and diagnostics never mix in.
      const logRows = await db.select().from(schema.reviewLog);
      const checks = formalCheckRows(logRows, args.tzOffsetMinutes ?? 0);
      const recentDaily = Array.from({ length: 14 }, (_, i) => {
        const date = shiftDate(args.localDate, i - 13);
        const rows = checks.filter((r) => r.localDate === date);
        return {
          localDate: date,
          answered: rows.length,
          correct: rows.filter((r) => r.grade === "good" || r.grade === "easy").length,
        };
      });
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes);
      const { chunkById, patternById } = await dataset();
      const wp = await db.select().from(schema.wordProgress);
      const cp = (await db.select().from(schema.chunkProgress)).filter((p) =>
        chunkById.has(p.chunkId),
      );
      const pp = (await db.select().from(schema.patternProgress)).filter((p) =>
        patternById.has(p.patternId),
      );
      return {
        startedLocalDate,
        currentDay,
        recentDaily,
        dueTotal:
          wp.filter((p) => isDue(p, dueBefore)).length +
          cp.filter((p) => isDue(p, dueBefore)).length +
          pp.filter((p) => isDue(p, dueBefore)).length,
        overdueTotal: (() => {
          const todayStart = dayStartUtc(args.localDate, args.tzOffsetMinutes ?? 0);
          const overdue = (p: AnyProgressRow) =>
            isScheduled(p) && p.dueAt != null && p.dueAt < todayStart;
          return (
            wp.filter(overdue).length +
            cp.filter(overdue).length +
            pp.filter(overdue).length
          );
        })(),
        learnedWords: wp.filter(
          (p) => p.reps > 0 || p.familiarity === "known",
        ).length,
        chunksStarted: cp.filter(
          (p) => p.reps > 0 || p.familiarity === "known",
        ).length,
        patternsStarted: pp.filter(
          (p) => p.reps > 0 || p.familiarity === "known",
        ).length,
        modules: (await db.select().from(schema.moduleProgress))
          .filter((r) => r.moduleId !== "phonics-14")
          .map((r) => ({
          moduleId: r.moduleId,
          // Migration 0013 normalized legacy values
          // (completed->practiced, skipped/partial->seen).
          status:
            r.status === "practiced"
              ? "practiced"
              : r.status === "seen"
                ? "seen"
                : "unseen",
          practicedLocalDate: r.completedLocalDate,
        })),
      };
    },
  }),

  startCourse: defineAction({
    description:
      "记录弹性 180 天参考计划起始日（已有则保持原起始日；不锁课时、不催补课，只作节奏参考）。",
    request: z.object({ localDate }),
    response: z.object({
      startedLocalDate: z.string(),
      alreadyStarted: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.courseState)
        .where(eq(schema.courseState.id, 1));
      if (existing[0]) {
        return {
          startedLocalDate: existing[0].startedLocalDate,
          alreadyStarted: true,
        };
      }
      await db.insert(schema.courseState).values({
        id: 1,
        startedLocalDate: args.localDate,
      });
      ctx.invalidateQueries();
      return { startedLocalDate: args.localDate, alreadyStarted: false };
    },
  }),

  setModuleProgress: defineAction({
    description:
      "记录知识专栏一课（拼读 phonics-1..13 / 句法 grammar-1..30）的轻量状态：seen=打开看过，practiced=练过（朗读词表或启动练习时自动记录）；只升级不降级，任意顺序，不影响单词/词块/句型进度。",
    request: z.object({
      moduleId: z
        .string()
        .regex(/^(phonics-([1-9]|1[0-3])|grammar-([1-9]|[12][0-9]|30))$/),
      event: z.enum(["seen", "practiced"]),
      localDate,
    }),
    response: z.object({
      moduleId: z.string(),
      status: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.moduleProgress)
        .where(eq(schema.moduleProgress.moduleId, args.moduleId));
      const prev = existing[0];
      // Only upgrade: practiced never falls back to seen.
      const status =
        prev?.status === "practiced" || args.event === "practiced"
          ? "practiced"
          : "seen";
      const completedLocalDate =
        status === "practiced"
          ? (prev?.completedLocalDate ?? args.localDate)
          : (prev?.completedLocalDate ?? null);
      if (prev) {
        if (prev.status !== status) {
          await db
            .update(schema.moduleProgress)
            .set({ status, completedLocalDate, updatedAt: new Date() })
            .where(eq(schema.moduleProgress.moduleId, args.moduleId));
        }
      } else {
        await db.insert(schema.moduleProgress).values({
          moduleId: args.moduleId,
          status,
          completedLocalDate,
        });
      }
      ctx.invalidateQueries();
      return { moduleId: args.moduleId, status };
    },
  }),

  resetPlanStart: defineAction({
    description:
      "重置弹性 180 天参考计划的起始日记录（只清起始日，知识专栏已看/已练状态与全部学习进度保留）。",
    request: z.object({}),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.courseState);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getLegacySchedulePreview: defineAction({
    description:
      "预览旧排期（新模型前的间隔/置信度）对齐新模型的影响：总条数、按单词/词块/句型拆分、抽查日提前/延后/不变/立即到期条数、换本条数与示例。只预览，不改任何数据。",
    request: z.object({ localDate, tzOffsetMinutes }),
    response: z.object({
      total: z.number(),
      words: z.number(),
      chunks: z.number(),
      patterns: z.number(),
      earlier: z.number(),
      later: z.number(),
      same: z.number(),
      immediateDue: z.number(),
      bookMoves: z.number(),
      samples: z.array(
        z.object({
          kind: z.string(),
          itemId: z.string(),
          title: z.string(),
          confidence: z.string(),
          familiarity: z.string().nullable(),
          alignedFamiliarity: z.string().nullable(),
          currentIntervalDays: z.number(),
          currentDueAt: z.string(),
          alignedIntervalDays: z.number(),
          alignedDueAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const plan = await legacyAlignmentPlan(ctx);
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes);
      const count = (kind: string) => plan.filter((e) => e.kind === kind).length;
      return {
        total: plan.length,
        words: count("word"),
        chunks: count("chunk"),
        patterns: count("pattern"),
        earlier: plan.filter(
          (e) => e.row.dueAt && e.alignedDueAt < e.row.dueAt,
        ).length,
        later: plan.filter(
          (e) => e.row.dueAt && e.alignedDueAt > e.row.dueAt,
        ).length,
        same: plan.filter(
          (e) =>
            e.row.dueAt && e.alignedDueAt.getTime() === e.row.dueAt.getTime(),
        ).length,
        immediateDue: plan.filter((e) => e.alignedDueAt < dueBefore).length,
        bookMoves: plan.filter(
          (e) => e.alignedFamiliarity !== (e.row.familiarity ?? null),
        ).length,
        samples: plan.slice(0, 8).map((e) => ({
          kind: e.kind,
          itemId: e.itemId,
          title: e.title,
          confidence: e.confidence,
          familiarity: e.row.familiarity ?? null,
          alignedFamiliarity: e.alignedFamiliarity,
          currentIntervalDays: e.row.intervalDays,
          currentDueAt: (e.row.dueAt as Date).toISOString(),
          alignedIntervalDays: e.alignedIntervalDays,
          alignedDueAt: e.alignedDueAt.toISOString(),
        })),
      };
    },
  }),

  alignLegacySchedules: defineAction({
    description:
      "用户确认后一次性把旧排期对齐新模型：保留原决策日，只把间隔换算为当前置信档标准间隔；每条写手动日志保存对齐前快照，可整批撤销。confirm 必须为 true。",
    request: z.object({ localDate, confirm: z.literal(true) }),
    response: z.object({
      aligned: z.number(),
      batchId: z.string(),
      logIds: z.array(z.number()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const plan = await legacyAlignmentPlan(ctx);
      const now = new Date();
      const batchId = `legacy-${now.getTime()}`;
      const logIds: number[] = [];
      for (const e of plan) {
        const common = {
          status:
            e.confidence === "high"
              ? ("mastered" as const)
              : e.confidence === "low"
                ? ("learning" as const)
                : ("review" as const),
          intervalDays: e.alignedIntervalDays,
          starred: e.alignedFamiliarity === "new" ? 1 : 0,
          familiarity: e.alignedFamiliarity,
          confidence: e.alignedFamiliarity ? e.confidence : null,
          dueAt: e.alignedDueAt,
          scheduleVersion: 1,
          updatedAt: now,
        };
        if (e.kind === "word") {
          await db
            .update(schema.wordProgress)
            .set(common)
            .where(eq(schema.wordProgress.wordId, Number(e.itemId)));
        } else if (e.kind === "chunk") {
          await db
            .update(schema.chunkProgress)
            .set(common)
            .where(eq(schema.chunkProgress.chunkId, e.itemId));
        } else {
          await db
            .update(schema.patternProgress)
            .set(common)
            .where(eq(schema.patternProgress.patternId, e.itemId));
        }
        const [log] = await db
          .insert(schema.reviewLog)
          .values({
            kind: e.kind,
            itemId: e.itemId,
            mode: "manual",
            grade: `align-legacy:${batchId}`,
            correct:
              e.confidence === "midHigh" || e.confidence === "high" ? 1 : 0,
            prevIntervalDays: e.row.intervalDays,
            intervalDays: e.alignedIntervalDays,
            prevConfidence: e.row.confidence ?? null,
            confidence: common.confidence,
            prevStateJson: JSON.stringify(e.row),
            eventType: "manual",
            prevDueAt: e.row.dueAt,
            localDate: args.localDate,
          })
          .returning({ id: schema.reviewLog.id });
        if (log) logIds.push(log.id);
      }
      ctx.invalidateQueries();
      return { aligned: plan.length, batchId, logIds };
    },
  }),

  undoLegacyAlignment: defineAction({
    description:
      "整批撤销一次旧排期对齐：按对齐日志的快照逐条恢复；对齐后已被重新评分/流转的条目跳过不覆盖，并报告跳过条数。",
    request: z.object({
      logIds: z.array(z.number().int().positive()).max(5000),
    }),
    response: z.object({ restored: z.number(), skipped: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let restored = 0;
      let skipped = 0;
      for (const logId of args.logIds) {
        const rows = await db
          .select()
          .from(schema.reviewLog)
          .where(eq(schema.reviewLog.id, logId));
        const log = rows[0];
        if (!log || !log.grade.startsWith("align-legacy:")) {
          skipped += 1;
          continue;
        }
        const later = await db
          .select({ id: schema.reviewLog.id })
          .from(schema.reviewLog)
          .where(
            and(
              eq(schema.reviewLog.kind, log.kind),
              eq(schema.reviewLog.itemId, log.itemId),
              gt(schema.reviewLog.id, log.id),
            ),
          );
        if (later.length > 0 || !log.prevStateJson) {
          skipped += 1;
          continue;
        }
        let prev: Record<string, unknown> | null = null;
        try {
          prev = JSON.parse(log.prevStateJson) as Record<string, unknown> | null;
        } catch {
          prev = null;
        }
        if (!prev) {
          skipped += 1;
          continue;
        }
        const revive = (v: unknown) =>
          typeof v === "string" ? new Date(v) : null;
        const common = {
          status: prev.status as "learning" | "review" | "mastered" | "known",
          ease: prev.ease as number,
          intervalDays: prev.intervalDays as number,
          reps: prev.reps as number,
          lapses: prev.lapses as number,
          correctCount: prev.correctCount as number,
          wrongCount: prev.wrongCount as number,
          starred: prev.starred as number,
          familiarity: (prev.familiarity as "new" | "known" | null) ?? null,
          confidence: (prev.confidence as Confidence | null) ?? null,
          dueAt: revive(prev.dueAt),
          scheduleVersion: (prev.scheduleVersion as number) ?? 0,
          firstLearnedAt: revive(prev.firstLearnedAt),
          lastReviewedAt: revive(prev.lastReviewedAt),
          updatedAt: revive(prev.updatedAt) ?? new Date(),
        };
        if (log.kind === "word") {
          await db
            .update(schema.wordProgress)
            .set({
              ...common,
              depth: (prev.depth as "D1" | "D2" | "D3") ?? "D2",
            })
            .where(eq(schema.wordProgress.wordId, Number(log.itemId)));
        } else if (log.kind === "chunk") {
          await db
            .update(schema.chunkProgress)
            .set(common)
            .where(eq(schema.chunkProgress.chunkId, log.itemId));
        } else if (log.kind === "pattern") {
          await db
            .update(schema.patternProgress)
            .set(common)
            .where(eq(schema.patternProgress.patternId, log.itemId));
        } else {
          skipped += 1;
          continue;
        }
        await db.delete(schema.reviewLog).where(eq(schema.reviewLog.id, log.id));
        restored += 1;
      }
      ctx.invalidateQueries();
      return { restored, skipped };
    },
  }),

  exportProgressData: defineAction({
    description:
      "导出全部个人学习数据为 JSON 备份（设置、单词/词块/句型进度、复习日志、诊断、造句、弹性计划与知识专栏状态；不含内置词库）。",
    request: z.object({ localDate }),
    response: z.object({
      filename: z.string(),
      json: z.string(),
      counts: z.object({
        wordProgress: z.number(),
        chunkProgress: z.number(),
        patternProgress: z.number(),
        reviewLog: z.number(),
      }),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const wordProgress = await db.select().from(schema.wordProgress);
      const chunkProgress = await db.select().from(schema.chunkProgress);
      const patternProgress = await db.select().from(schema.patternProgress);
      const reviewLog = await db
        .select()
        .from(schema.reviewLog)
        .orderBy(asc(schema.reviewLog.id));
      const payload = {
        app: "ying-yu-dan-ci-xue-xi-ying-yong",
        exportedLocalDate: args.localDate,
        exportedAt: new Date().toISOString(),
        settings: settingsOut(settings),
        wordProgress,
        chunkProgress,
        patternProgress,
        reviewLog,
        diagnosticState: await db.select().from(schema.diagnosticState),
        diagnosticResults: await db.select().from(schema.diagnosticResults),
        diagnosticChunkResults: await db
          .select()
          .from(schema.diagnosticChunkResults),
        userSentences: await db.select().from(schema.userSentences),
        courseState: await db.select().from(schema.courseState),
        courseLessons: await db.select().from(schema.courseLessons),
        moduleProgress: (await db.select().from(schema.moduleProgress)).filter(
          (r) => r.moduleId !== "phonics-14",
        ),
      };
      return {
        filename: `english-learning-backup-${args.localDate}.json`,
        json: JSON.stringify(payload, null, 2),
        counts: {
          wordProgress: wordProgress.length,
          chunkProgress: chunkProgress.length,
          patternProgress: patternProgress.length,
          reviewLog: reviewLog.length,
        },
      };
    },
  }),

  resetProgress: defineAction({
    description:
      "清空全部学习进度、日志、诊断记录、知识专栏已看/已练状态与弹性计划起始日（保留学习设置与词库本身）。",
    request: z.object({ confirm: z.literal(true) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.wordProgress),
        db.delete(schema.chunkProgress),
        db.delete(schema.patternProgress),
        db.delete(schema.reviewLog),
        db.delete(schema.diagnosticResults),
        db.delete(schema.diagnosticState),
        db.delete(schema.userSentences),
        db.delete(schema.diagnosticChunkResults),
        db.delete(schema.courseLessons),
        db.delete(schema.courseState),
        db.delete(schema.moduleProgress),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
