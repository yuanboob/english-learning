import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import * as schema from "./schema";
import {
CEFR_LEVELS,
cefrIndex,
dataset,
defaultDepth,
type Chunk,
type SentencePattern,
type Word,
} from "./dataset";
import {
type AnyProgressRow,
CHUNK_CATEGORY_ORDER,
type Confidence,
PATTERN_CATEGORY_ORDER,
applyGrade,
applyManualMark,
chunkDetail,
chunkHeadVerb,
chunkOut,
confidenceOf,
dailyAllowance,
dayStartUtc,
displayChunkMeanings,
dueBeforeFor,
enrichWord,
familiarityForGrade,
formalCheckRows,
gradeEnum,
gradeEventType,
gradePreviewShape,
gradePreviews,
intervalLabel,
isDue,
isLegacySchedule,
isScheduled,
legacyAlignmentPlan,
libraryItemShape,
loadSettings,
localDate,
manualPreviews,
newWordCandidates,
patternDetail,
patternOut,
progressOut,
progressShape,
saveSentence,
sentenceMap,
settingsOut,
settingsShape,
shiftDate,
shuffle,
srsStateOf,
streakFrom,
todayCounts,
tzOffsetMinutes,
withSentence,
wordDetail
} from "./core";
import {
BUILTIN_COURSES,
courseRefs,
courseSummary,
ensureBuiltinCourses,
getCourseRow,
importCommit,
importPreview,
loadProgressMaps,
progressOf,
resolveRefDisplay,
summarizeRefs,
type CourseRef,
type CourseRow,
type CourseSummary,
} from "./courses";


// ---------- 统一评分通道（地基）：四类条目共用调度/日志/撤销 ----------
// gradeWord/gradeChunk/gradePattern 是薄封装；课程学习与自定义词条
// 直接走 gradeItem。所有结果写同一生熟模型 + review_log，一本账。
export type GradeKind = "word" | "chunk" | "pattern" | "custom";

async function gradeItemCore(
  ctx: Ctx,
  args: {
    kind: GradeKind;
    id: string;
    grade: z.infer<typeof gradeEnum>;
    mode: string;
    depth?: "D1" | "D2" | "D3";
    responseMs?: number;
    sentence?: string;
    requeue?: boolean;
    localDate: string;
    tzOffsetMinutes?: number;
  },
) {
  const db = ctx.db<typeof schema>();
  const { wordById, chunkById, patternById } = await dataset();
  let cefr: string | undefined;
  let wordDepth: "D1" | "D2" | "D3" = "D2";
  if (args.kind === "word") {
    const word = wordById.get(Number(args.id));
    if (!word) throw new Error("词库中没有这个词");
    cefr = word.cefr;
    wordDepth = defaultDepth(word.valueScore);
  } else if (args.kind === "chunk") {
    const chunk = chunkById.get(args.id);
    if (!chunk) throw new Error("词块库中没有这一条");
    cefr = chunk.cefr;
  } else if (args.kind === "pattern") {
    const pattern = patternById.get(args.id);
    if (!pattern) throw new Error("句型库中没有这一条");
    cefr = pattern.cefr;
  } else {
    const rows = await db
      .select()
      .from(schema.customItems)
      .where(eq(schema.customItems.id, args.id));
    if (!rows[0]) throw new Error("自定义词条不存在");
  }
  const prevRows =
    args.kind === "word"
      ? await db.select().from(schema.wordProgress).where(eq(schema.wordProgress.wordId, Number(args.id)))
      : args.kind === "chunk"
        ? await db.select().from(schema.chunkProgress).where(eq(schema.chunkProgress.chunkId, args.id))
        : args.kind === "pattern"
          ? await db.select().from(schema.patternProgress).where(eq(schema.patternProgress.patternId, args.id))
          : await db.select().from(schema.customProgress).where(eq(schema.customProgress.customId, args.id));
  const prev = prevRows[0] as AnyProgressRow | undefined;
  const now = new Date();
  const srs = applyGrade(srsStateOf(prev), args.grade, now, args.responseMs ?? null, cefr);
  const correct = args.grade === "again" ? 0 : 1;
  const common = {
    status: srs.status,
    ease: srs.ease,
    intervalDays: srs.intervalDays,
    reps: srs.reps,
    lapses: srs.lapses,
    correctCount: (prev?.correctCount ?? 0) + correct,
    wrongCount: (prev?.wrongCount ?? 0) + (1 - correct),
    starred: prev?.starred ?? 0,
    familiarity: familiarityForGrade(args.grade),
    confidence: srs.confidence,
    dueAt: srs.dueAt,
    scheduleVersion: 1,
    firstLearnedAt: prev?.firstLearnedAt ?? now,
    lastReviewedAt: now,
    updatedAt: now,
  };
  let saved: AnyProgressRow | undefined;
  if (args.kind === "word") {
    const values = {
      wordId: Number(args.id),
      depth: args.depth ?? (prev && "depth" in prev ? prev.depth : wordDepth),
      ...common,
    };
    [saved] = prev
      ? await db.update(schema.wordProgress).set(values).where(eq(schema.wordProgress.wordId, Number(args.id))).returning()
      : await db.insert(schema.wordProgress).values(values).returning();
  } else if (args.kind === "chunk") {
    const values = { chunkId: args.id, ...common };
    [saved] = prev
      ? await db.update(schema.chunkProgress).set(values).where(eq(schema.chunkProgress.chunkId, args.id)).returning()
      : await db.insert(schema.chunkProgress).values(values).returning();
  } else if (args.kind === "pattern") {
    const values = { patternId: args.id, ...common };
    [saved] = prev
      ? await db.update(schema.patternProgress).set(values).where(eq(schema.patternProgress.patternId, args.id)).returning()
      : await db.insert(schema.patternProgress).values(values).returning();
  } else {
    const values = { customId: args.id, ...common };
    [saved] = prev
      ? await db.update(schema.customProgress).set(values).where(eq(schema.customProgress.customId, args.id)).returning()
      : await db.insert(schema.customProgress).values(values).returning();
  }
  const [log] = await db
    .insert(schema.reviewLog)
    .values({
      kind: args.kind,
      itemId: args.id,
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
  await saveSentence(ctx, args.kind, args.id, args.sentence);
  ctx.invalidateQueries();
  return {
    progress: progressOut(saved) as z.infer<typeof progressShape>,
    nextLabel: intervalLabel(srs.intervalDays),
    logId: log?.id ?? 0,
    gradePreviews: gradePreviews(srsStateOf(saved), cefr),
  };
}



/**
 * 起始层/目标画像随选课同步：选 CEFR 课同步 startCefr，选目标课
 * 同步 goalProfile。「我的」只读展示，不再有第二套开关。
 */
function profileSyncForCourse(courseId: string): {
  startCefr?: string;
  goalProfile?: string;
} {
  if (courseId.startsWith("cefr-")) {
    const level = courseId.slice(5);
    if ((CEFR_LEVELS as readonly string[]).includes(level)) {
      return { startCefr: level };
    }
  }
  if (courseId.startsWith("goal-")) {
    const goal = courseId.slice(5);
    if (["备考", "职场", "口语", "学术"].includes(goal)) {
      return { goalProfile: goal };
    }
  }
  return {};
}

const courseOutShape = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  group: z.string(),
  coverColor: z.string(),
  coverIcon: z.string(),
  dailyAmount: z.number(),
  mode: z.string(),
  archived: z.boolean(),
  active: z.boolean(),
  total: z.number(),
  learned: z.number(),
  known: z.number(),
  mastered: z.number(),
  newBook: z.number(),
  due: z.number(),
  remaining: z.number(),
  percent: z.number(),
  unitCount: z.number(),
  finishDate: z.string().nullable(),
  kinds: z.object({
    word: z.number(),
    chunk: z.number(),
    pattern: z.number(),
    custom: z.number(),
  }),
});

function courseOut(course: CourseRow, summary: CourseSummary) {
  return {
    id: course.id,
    name: course.name,
    type: course.type,
    group:
      course.type === "builtin"
        ? (BUILTIN_COURSES.find((b) => b.id === course.builtinKey)?.group ?? "内置课程")
        : "我的课程",
    coverColor: course.coverColor,
    coverIcon: course.coverIcon,
    dailyAmount: course.dailyAmount,
    mode: course.mode,
    archived: course.archived !== 0,
    active: course.active !== 0,
    ...summary,
  };
}

// ---------- 音素详情卡 / 互动音标表（内容批，只读） ----------
// canonical 符号为英式 RP 44 音素；美式按对应关系检索：/ɒ/→/ɑː/、
// /əʊ/→/oʊ/、/ɜː/→/ɝː/、弱读 -er→/ɚ/，英式三合元音类 /ɪə eə ʊə/
// 在美式是元音 + 卷舌 /r/ 的序列。例词真值来自 phonicsByWordId 的
// 音节音素序列，位置按该序列的首/中/尾判定，不靠拼写猜。
const PHONEME_SYMBOLS = [
  "iː", "ɪ", "e", "æ", "ɑː", "ɒ", "ɔː", "ʊ", "uː", "ʌ", "ɜː", "ə",
  "eɪ", "aɪ", "ɔɪ", "aʊ", "əʊ", "ɪə", "eə", "ʊə",
  "p", "b", "t", "d", "k", "ɡ", "tʃ", "dʒ", "f", "v", "θ", "ð",
  "s", "z", "ʃ", "ʒ", "h", "m", "n", "ŋ", "l", "r", "w", "j",
] as const;

function phonemePatterns(
  symbol: string,
  accent: "en-GB" | "en-US",
): string[][] {
  if (accent === "en-US") {
    switch (symbol) {
      case "ɒ": return [["ɑː"], ["ɑ"]];
      case "əʊ": return [["oʊ"], ["əʊ"]];
      case "ɜː": return [["ɝː"], ["ɝ"], ["ɜː"]];
      case "ə": return [["ə"], ["ɚ"]];
      case "ɑː": return [["ɑː"], ["ɑ"]];
      case "ɔː": return [["ɔː"], ["ɔ"]];
      case "ɪə": return [["ɪ", "r"], ["ɪə"]];
      case "eə": return [["e", "r"], ["eə"]];
      case "ʊə": return [["ʊ", "r"], ["ʊə"]];
      default: return [[symbol]];
    }
  }
  return [[symbol]];
}

/** 词的扁平音素序列（主口音记录；无音节时回退另一口音）。 */
function wordPhonemeSeq(
  phonics: { uk: { syllables: { phonemes: string[] }[] }; us: { syllables: { phonemes: string[] }[] } } | undefined,
  accent: "en-GB" | "en-US",
): string[] {
  if (!phonics) return [];
  const primary = accent === "en-GB" ? phonics.uk : phonics.us;
  const other = accent === "en-GB" ? phonics.us : phonics.uk;
  const record = primary.syllables.length > 0 ? primary : other;
  return record.syllables.flatMap((s) => s.phonemes);
}

/** 命中位置集合：0 词首 / 1 词中 / 2 词尾（单音素词首尾同现）。 */
function phonemePositions(seq: string[], patterns: string[][]): Set<number> {
  const out = new Set<number>();
  for (const pattern of patterns) {
    for (let i = 0; i + pattern.length <= seq.length; i++) {
      if (pattern.every((p, j) => seq[i + j] === p)) {
        if (i === 0) out.add(0);
        if (i + pattern.length === seq.length) out.add(2);
        if (i > 0 && i + pattern.length < seq.length) out.add(1);
      }
    }
  }
  return out;
}

const phonemeExampleShape = z.object({
  id: z.number(),
  word: z.string(),
  ipaUk: z.string(),
  ipaUs: z.string(),
  cefr: z.string(),
  meaningsZh: z.string(),
  grapheme: z.string(),
  familiarity: z.string().nullable(),
  confidence: z.string().nullable(),
  learned: z.boolean(),
});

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
      // 复习日历：未来 30 天到期（今天含逾期，与到期队列同一判定），
      // 按词/词块/句型拆分；点某天的清单走 getDueDay。
      forecast30: z.array(
        z.object({
          date: z.string(),
          due: z.number(),
          words: z.number(),
          chunks: z.number(),
          patterns: z.number(),
        }),
      ),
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
        forecast30: Array.from({ length: 30 }, (_, i) => {
          const date = shiftDate(args.localDate, i);
          const tz = args.tzOffsetMinutes ?? 0;
          const inBucket = (p: AnyProgressRow) => {
            if (!isScheduled(p) || !p.dueAt) return false;
            const dueLocalDate = new Date(p.dueAt.getTime() - tz * 60000)
              .toISOString()
              .slice(0, 10);
            return i === 0 ? dueLocalDate <= date : dueLocalDate === date;
          };
          const wordsDue = wp.filter(inBucket).length;
          const chunksDue = cp.filter(inBucket).length;
          const patternsDue = pp.filter(inBucket).length;
          return {
            date,
            due: wordsDue + chunksDue + patternsDue,
            words: wordsDue,
            chunks: chunksDue,
            patterns: patternsDue,
          };
        }),
      };
    },
  }),

  updateSettings: defineAction({
    description:
      "更新学习设置：每日分钟预算、单组复习上限（一次复习组取到期项的上限，默认 40，改后下一组立即生效）、主攻口音（en-GB 英音 / en-US 美音）、自然拼读拆分开关、五步闭环学习强度（auto 按深度或固定 D1/D2/D3）、读步开关与学步自动朗读开关（默认开）。每日量只认课程（改课程 dailyAmount），dailyNew/chunkDaily/patternDaily 为旧字段仅兼容旧备份导入；起始层/目标画像随选 CEFR/目标课自动同步。",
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
      currentCourseId: z.string().max(80).nullable().optional(),
      learningIntensity: z.enum(["auto", "D1", "D2", "D3"]).optional(),
      readStepEnabled: z.boolean().optional(),
      autoReadEnabled: z.boolean().optional(),
    }),
    response: z.object({ settings: settingsShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await loadSettings(ctx);
      const { phonicsEnabled, readStepEnabled, autoReadEnabled, ...rest } = args;
      const [updated] = await db
        .update(schema.settings)
        .set({
          ...rest,
          ...(phonicsEnabled !== undefined
            ? { phonicsEnabled: phonicsEnabled ? 1 : 0 }
            : {}),
          ...(readStepEnabled !== undefined
            ? { readStepEnabled: readStepEnabled ? 1 : 0 }
            : {}),
          ...(autoReadEnabled !== undefined
            ? { autoReadEnabled: autoReadEnabled ? 1 : 0 }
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
      "取一组学习卡：mode=new 按起始层与价值分（叠加目标画像主题权重）取未学新词；mode=review 按到期时间取到期词。传 courseId 时新词按课程引用顺序取未学（每日量用课程级），复习默认仍全局到期优先，onlyCourse=true 时只看本课到期。",
    request: z.object({
      mode: z.enum(["new", "review"]),
      limit: z.number().int().min(1).max(400).optional(),
      courseId: z.string().max(80).optional(),
      onlyCourse: z.boolean().optional(),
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
      let dueTotal = due.length;
      if (args.courseId) {
        const course = await getCourseRow(ctx, args.courseId);
        const refs = await courseRefs(ctx, course);
        const wordRefs = refs.filter((r) => r.kind === "word");
        if (args.mode === "review") {
          const inCourse = new Set(wordRefs.map((r) => Number(r.itemId)));
          const scoped = args.onlyCourse ? due.filter((p) => inCourse.has(p.wordId)) : due;
          dueTotal = scoped.length;
          const limit = args.limit ?? settings.reviewCap;
          picked = scoped
            .slice(0, limit)
            .map((p) => wordById.get(p.wordId))
            .filter((w): w is Word => Boolean(w));
        } else {
          const limit = args.limit ?? course.dailyAmount;
          picked = wordRefs
            .filter((r) => {
              const prog = byId.get(Number(r.itemId));
              return !prog || (prog.reps === 0 && prog.familiarity !== "known");
            })
            .slice(0, limit)
            .map((r) => wordById.get(Number(r.itemId)))
            .filter((w): w is Word => Boolean(w));
        }
      } else if (args.mode === "review") {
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
        dueTotal,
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
      return gradeItemCore(ctx, {
        kind: "word",
        id: String(args.wordId),
        grade: args.grade,
        mode: args.mode,
        depth: args.depth,
        responseMs: args.responseMs,
        sentence: args.sentence,
        requeue: args.requeue,
        localDate: args.localDate,
        tzOffsetMinutes: args.tzOffsetMinutes,
      });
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

  getPhonemeExamples: defineAction({
    description:
      "音素详情卡举一反三：按 RP 44 音素符号（accent 决定英/美对应检索，如美式 /ɒ/ 查 /ɑː/、/əʊ/ 查 /oʊ/、/ɪə/ 查 /ɪr/ 序列）从拼读数据检索含该音素的词，按词首/词中/词尾分组、价值分排序，每组至多 5 个，带生熟状态；grapheme 可只看某拼写组合的例词。只读不记账。",
    request: z.object({
      symbol: z.string().min(1).max(4),
      accent: z.enum(["en-GB", "en-US"]).default("en-GB"),
      grapheme: z.string().max(12).optional(),
    }),
    response: z.object({
      symbol: z.string(),
      total: z.number(),
      learned: z.number(),
      groups: z.array(
        z.object({
          position: z.enum(["initial", "medial", "final"]),
          items: z.array(phonemeExampleShape),
        }),
      ),
    }),
    async handler(ctx, args) {
      if (!(PHONEME_SYMBOLS as readonly string[]).includes(args.symbol)) {
        throw new Error("不是 44 音素之一");
      }
      const db = ctx.db<typeof schema>();
      const { words, phonicsByWordId } = await dataset();
      const wp = await db.select().from(schema.wordProgress);
      const progress = new Map(wp.map((p) => [p.wordId, p]));
      const patterns = phonemePatterns(args.symbol, args.accent);
      const variantSet = new Set(patterns.flat());
      // 拼写过滤候选：a-e 的字母块是 a（e 静音）、ve 的是 v、kn 的
      // 可能是 kn 或 n——候选放宽但仍要求该块确实读出目标音素。
      const g = (args.grapheme ?? "").toLowerCase();
      const graphemeCandidates = g
        ? new Set([
            g,
            g.replace(/-/g, ""),
            g.split("-")[0] ?? g,
            // a-e→a、ve→v、our→ou（美式 r 单独成块）、ear→ea
            g.length >= 2 ? g.slice(0, -1) : g,
            g.replace(/[^a-z]/g, "").slice(0, 1),
          ])
        : null;
      interface Hit {
        word: Word;
        positions: Set<number>;
        grapheme: string;
      }
      const hits: Hit[] = [];
      let total = 0;
      let learned = 0;
      for (const w of words) {
        const phonics = phonicsByWordId.get(w.id);
        const seq = wordPhonemeSeq(phonics, args.accent);
        if (seq.length === 0) continue;
        const positions = phonemePositions(seq, patterns);
        if (positions.size === 0) continue;
        const p = progress.get(w.id);
        const isLearned = Boolean(
          p && (p.reps > 0 || p.familiarity === "known"),
        );
        total += 1;
        if (isLearned) learned += 1;
        const record =
          args.accent === "en-GB"
            ? phonics && phonics.uk.syllables.length > 0
              ? phonics.uk
              : phonics?.us
            : phonics && phonics.us.syllables.length > 0
              ? phonics.us
              : phonics?.uk;
        const units = record?.units ?? [];
        const hitUnit = units.find(
          (u) =>
            u.phonemes.some((ph) => variantSet.has(ph)) &&
            (!graphemeCandidates ||
              graphemeCandidates.has(u.grapheme.toLowerCase())),
        );
        if (graphemeCandidates && !hitUnit) continue;
        hits.push({ word: w, positions, grapheme: hitUnit?.grapheme ?? "" });
      }
      hits.sort(
        (a, b) =>
          b.word.valueScore - a.word.valueScore ||
          a.word.queueNo - b.word.queueNo,
      );
      const used = new Set<number>();
      const groupOf = (position: number) =>
        hits
          .filter((h) => h.positions.has(position) && !used.has(h.word.id))
          .slice(0, 5)
          .map((h) => {
            used.add(h.word.id);
            const p = progress.get(h.word.id);
            return {
              id: h.word.id,
              word: h.word.word,
              ipaUk: h.word.ipaUk,
              ipaUs: h.word.ipaUs,
              cefr: h.word.cefr,
              meaningsZh: (h.word.meaningsZh.split("|")[0] ?? "").trim(),
              grapheme: h.grapheme,
              familiarity: p?.familiarity ?? null,
              confidence: confidenceOf(p),
              learned: Boolean(p && (p.reps > 0 || p.familiarity === "known")),
            };
          });
      return {
        symbol: args.symbol,
        total,
        learned,
        groups: [
          { position: "initial" as const, items: groupOf(0) },
          { position: "medial" as const, items: groupOf(1) },
          { position: "final" as const, items: groupOf(2) },
        ],
      };
    },
  }),

  getPhonemeStats: defineAction({
    description:
      "互动音标表已学标记：44 音素各自在词库中出现于多少词、其中已学（reps>0 或熟词本，与课程已学同口径）多少词，按 accent 的英/美对应关系统计。只读不打卡。",
    request: z.object({
      accent: z.enum(["en-GB", "en-US"]).default("en-GB"),
    }),
    response: z.object({
      stats: z.array(
        z.object({
          symbol: z.string(),
          total: z.number(),
          learned: z.number(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { words, phonicsByWordId } = await dataset();
      const wp = await db.select().from(schema.wordProgress);
      const progress = new Map(wp.map((p) => [p.wordId, p]));
      const seqs = words.map((w) => ({
        id: w.id,
        seq: wordPhonemeSeq(phonicsByWordId.get(w.id), args.accent),
      }));
      return {
        stats: PHONEME_SYMBOLS.map((symbol) => {
          const patterns = phonemePatterns(symbol, args.accent);
          let total = 0;
          let learned = 0;
          for (const { id, seq } of seqs) {
            if (seq.length === 0) continue;
            if (phonemePositions(seq, patterns).size === 0) continue;
            total += 1;
            const p = progress.get(id);
            if (p && (p.reps > 0 || p.familiarity === "known")) learned += 1;
          }
          return { symbol, total, learned };
        }),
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
        .enum(["all", "new", "learned", "learning", "review", "unmarked", "due", "pending"])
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
        starred: boolean;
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
          starred: (p?.starred ?? 0) !== 0,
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
          starred: (p?.starred ?? 0) !== 0,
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
          starred: (p?.starred ?? 0) !== 0,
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
        } else if (args.status === "learned") {
          // 已学口径与课程进度/今日数字行一致：评分过或已进熟词本。
          if (!(e.reps > 0 || e.familiarity === "known")) return false;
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
          starred: e.starred,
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
      courseId: z.string().max(80).optional(),
      onlyCourse: z.boolean().optional(),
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
      const course = args.courseId ? await getCourseRow(ctx, args.courseId) : null;
      const courseRefIds = course
        ? (await courseRefs(ctx, course)).filter((r) => r.kind === "chunk").map((r) => r.itemId)
        : null;
      const scopedDue = courseRefIds && args.onlyCourse
        ? due.filter((p) => courseRefIds.includes(p.chunkId))
        : due;
      const allowance = dailyAllowance(
        course ? course.dailyAmount : settings.chunkDaily,
        today.chunks,
        scopedDue.length,
        args.extra ?? false,
        args.limit,
      );
      const picked: { chunk: Chunk; isNew: boolean }[] = [];
      for (const p of scopedDue.slice(0, allowance.dueCap)) {
        const c = chunkById.get(p.chunkId);
        if (c) picked.push({ chunk: c, isNew: false });
      }
      if (allowance.freshAllowance > 0 && courseRefIds) {
        const fresh = courseRefIds
          .map((id) => chunkById.get(id))
          .filter((c): c is Chunk => Boolean(c))
          .filter((c) => {
            const p = byId.get(c.id);
            return !p || (p.reps === 0 && p.familiarity !== "known");
          });
        for (const c of fresh.slice(0, allowance.freshAllowance)) {
          picked.push({ chunk: c, isNew: (byId.get(c.id)?.reps ?? 0) === 0 });
        }
      } else if (allowance.freshAllowance > 0) {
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
        dailySetting: course ? course.dailyAmount : settings.chunkDaily,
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
        dueTotal: scopedDue.length,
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
      return gradeItemCore(ctx, {
        kind: "chunk",
        id: args.chunkId,
        grade: args.grade,
        mode: "chunk",
        responseMs: args.responseMs,
        sentence: args.sentence,
        requeue: args.requeue,
        localDate: args.localDate,
        tzOffsetMinutes: args.tzOffsetMinutes,
      });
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
      courseId: z.string().max(80).optional(),
      onlyCourse: z.boolean().optional(),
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
      const course = args.courseId ? await getCourseRow(ctx, args.courseId) : null;
      const courseRefIds = course
        ? (await courseRefs(ctx, course)).filter((r) => r.kind === "pattern").map((r) => r.itemId)
        : null;
      const scopedDue = courseRefIds && args.onlyCourse
        ? due.filter((p) => courseRefIds.includes(p.patternId))
        : due;
      const allowance = dailyAllowance(
        course ? course.dailyAmount : settings.patternDaily,
        today.patterns,
        scopedDue.length,
        args.extra ?? false,
        args.limit,
      );
      const picked: { pattern: SentencePattern; isNew: boolean }[] = [];
      for (const p of scopedDue.slice(0, allowance.dueCap)) {
        const pat = patternById.get(p.patternId);
        if (pat) picked.push({ pattern: pat, isNew: false });
      }
      if (allowance.freshAllowance > 0 && courseRefIds) {
        const fresh = courseRefIds
          .map((id) => patternById.get(id))
          .filter((pat): pat is SentencePattern => Boolean(pat))
          .filter((pat) => {
            const p = byId.get(pat.id);
            return !p || (p.reps === 0 && p.familiarity !== "known");
          });
        for (const pat of fresh.slice(0, allowance.freshAllowance)) {
          picked.push({ pattern: pat, isNew: (byId.get(pat.id)?.reps ?? 0) === 0 });
        }
      } else if (allowance.freshAllowance > 0) {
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
        dailySetting: course ? course.dailyAmount : settings.patternDaily,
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
        dueTotal: scopedDue.length,
      };
    },
  }),

  gradePattern: defineAction({
    description: "给一个句型评分，与单词同一套置信度规则：忘了 1–3 天/模糊 3–5 天进生词本，记得 30 天起进熟词本待确认，秒懂 60 天起已确认。responseMs 只计展开释义前的时间。",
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
      return gradeItemCore(ctx, {
        kind: "pattern",
        id: args.patternId,
        grade: args.grade,
        mode: "pattern",
        responseMs: args.responseMs,
        sentence: args.sentence,
        requeue: args.requeue,
        localDate: args.localDate,
        tzOffsetMinutes: args.tzOffsetMinutes,
      });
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
            starred: prev?.starred ?? 0,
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
      "保存词块 pattern 自检（30 条）结果并给出词块课每日量建议（currentChunkDaily 为词块课当前每日量）；还不能造句且未练过的词块进生词本（模糊，3–5 天）优先排进词块队列，已练过的不覆盖。",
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
      // 当前每日量只认词块课，不再读旧全局 chunkDaily。
      const chunkCourse = await getCourseRow(ctx, "builtin-chunks");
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
          starred: prev?.starred ?? 0,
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
        currentChunkDaily: chunkCourse.dailyAmount,
        markedNew,
      };
    },
  }),

  getQuiz: defineAction({
    description:
      "生成一组测验题：释义选择、中文选词（看中文选英文，干扰项同层同主题并排除同义/近形）、读词填空（中文释义+发音，键盘补全单词）、拼写、例句填空、词块句型（词块 1,100 与句型 400 混排），或输入输出组——听力跟读、阅读理解、口语复述与写作造句。scope 可限定范围（全部词库/生词本/熟词本/某课程/某课程某单元）：题目只从范围内抽（含课程里的自定义词条），范围太小时干扰项从全库放宽但题目不越界并在 scopeNote 明示；全部词库时已学池不足用起始层队列热身。冲刺总测由客户端混排本动作多组题与知识题。",
    request: z.object({
      type: z.enum([
        "meaning",
        "zh2en",
        "readfill",
        "spelling",
        "cloze",
        "chunk",
        "listening",
        "reading",
        "speaking",
        "writing",
      ]),
      count: z.number().int().min(3).max(30).default(10),
      scope: z
        .object({
          kind: z.enum(["all", "newbook", "knownbook", "course"]),
          courseId: z.string().max(80).optional(),
          unitId: z.string().max(120).optional(),
        })
        .optional(),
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
                : kind === "word" || kind === "custom"
                  ? "词汇"
                  : "词块句型";
      let scopeNote = "";

      // 范围选择：题目只从范围内抽。课程范围含自定义词条；
      // 生/熟词本按 familiarity 过滤；干扰项可放宽到全库（见各题型）。
      const scope = args.scope;
      const scoped = Boolean(scope && scope.kind !== "all");
      let scopeLabel = "全部词库";
      let scopedKeys: Set<string> | null = null;
      if (scope?.kind === "course" && scope.courseId) {
        const course = await getCourseRow(ctx, scope.courseId);
        const refs = await courseRefs(ctx, course);
        const inUnit = scope.unitId
          ? refs.filter((r) => r.unitId === scope.unitId)
          : refs;
        scopedKeys = new Set(inUnit.map((r) => `${r.kind}:${r.itemId}`));
        const unitTitle = inUnit[0]?.unitTitle;
        scopeLabel =
          scope.unitId && unitTitle
            ? `课程「${course.name}」${unitTitle}`
            : `课程「${course.name}」`;
      } else if (scope?.kind === "newbook") {
        scopeLabel = "生词本";
      } else if (scope?.kind === "knownbook") {
        scopeLabel = "熟词本";
      }
      const inScope = (
        kind: string,
        id: string,
        familiarity?: string | null,
      ): boolean => {
        if (!scoped || !scope) return true;
        if (scope.kind === "newbook") return familiarity === "new";
        if (scope.kind === "knownbook") return familiarity === "known";
        return scopedKeys?.has(`${kind}:${id}`) ?? false;
      };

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
        const chunkFam = new Map(cp.map((p) => [p.chunkId, p.familiarity]));
        const patternFam = new Map(pp.map((p) => [p.patternId, p.familiarity]));
        const chunkPool = scoped
          ? chunks.filter((c) => inScope("chunk", c.id, chunkFam.get(c.id)))
          : useLearned
            ? learnedChunks
            : chunks;
        const patternPool = scoped
          ? patterns.filter((pat) =>
              inScope("pattern", pat.id, patternFam.get(pat.id)),
            )
          : useLearned
            ? learnedPatterns
            : patterns;
        if (scoped && chunkPool.length + patternPool.length === 0) {
          return {
            scopeNote: `${scopeLabel} 里没有词块/句型，换个范围`,
            questions: [],
          };
        }
        scopeNote = scoped
          ? `${scopeLabel} · 词块 ${chunkPool.length} · 句型 ${patternPool.length}`
          : useLearned
            ? `已学词块 ${learnedChunks.length} · 句型 ${learnedPatterns.length}`
            : "词块库 + 句型库";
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
              promptSub: pat.example1Zh ? `例：${pat.example1Zh}` : pat.category,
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
          // 句型提示里若含词块本身必须遮掉，否则选项里直接露答案。
          const blankedPattern = c.pattern
            .split(c.chunk)
            .join("＿＿＿＿");
          const promptSub =
            c.chunkType === "社交套话"
              ? c.example1Zh
                ? `例：${c.example1Zh}`
                : ""
              : blankedPattern !== c.chunk
                ? blankedPattern
                : "";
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
        const chunkFam = new Map(cp.map((p) => [p.chunkId, p.familiarity]));
        const patternFam = new Map(pp.map((p) => [p.patternId, p.familiarity]));
        const chunkPool = scoped
          ? chunks.filter((c) => inScope("chunk", c.id, chunkFam.get(c.id)))
          : useLearned
            ? learnedChunks
            : chunks;
        const patternPool = scoped
          ? patterns.filter((pat) =>
              inScope("pattern", pat.id, patternFam.get(pat.id)),
            )
          : useLearned
            ? learnedPatterns
            : patterns;
        if (scoped && chunkPool.length + patternPool.length === 0) {
          return {
            scopeNote: `${scopeLabel} 里没有词块/句型，换个范围`,
            questions: [],
          };
        }
        scopeNote = scoped
          ? `${scopeLabel} · 词块 ${chunkPool.length} · 句型 ${patternPool.length}`
          : useLearned
            ? "已学词块与句型"
            : "词块库 + 句型库";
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
            promptSub: `${patternText}（${firstSense(meaning)}）`,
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

      // 单词类题型统一池：基座词 + 自定义词条（课程范围时自定义词
      // 也能出题，记账走 custom 进度表，与全局一份进度）。
      interface QuizWord {
        kind: "word" | "custom";
        itemId: string;
        word: string;
        ipaUk: string;
        ipaUs: string;
        cefr: string;
        topic: string;
        wordType: string;
        meaningsZh: string;
        example1En: string;
        example1Zh: string;
        example2En: string;
        example2Zh: string;
        tipZh: string;
      }
      const wp = await db.select().from(schema.wordProgress);
      const xp = await db.select().from(schema.customProgress);
      const xi = await db.select().from(schema.customItems);
      const wordProg = new Map(wp.map((row) => [row.wordId, row]));
      const customProg = new Map(xp.map((row) => [row.customId, row]));
      const toQuizWord = (w: Word): QuizWord => ({
        kind: "word",
        itemId: String(w.id),
        word: w.word,
        ipaUk: w.ipaUk,
        ipaUs: w.ipaUs,
        cefr: w.cefr,
        topic: w.topic,
        wordType: w.wordType,
        meaningsZh: w.meaningsZh,
        example1En: w.example1En,
        example1Zh: w.example1Zh,
        example2En: w.example2En,
        example2Zh: w.example2Zh,
        tipZh: w.tipZh,
      });
      const customWords: QuizWord[] = xi
        .filter((x) => firstSense(x.meaningsZh))
        .map((x) => ({
          kind: "custom",
          itemId: x.id,
          word: x.word,
          ipaUk: x.ipaUk,
          ipaUs: x.ipaUs,
          cefr: "自定义",
          topic: "自定义",
          wordType: "",
          meaningsZh: x.meaningsZh,
          example1En: x.exampleEn,
          example1Zh: x.exampleZh,
          example2En: "",
          example2Zh: "",
          tipZh: "",
        }));
      const progOf = (w: QuizWord) =>
        w.kind === "word"
          ? wordProg.get(Number(w.itemId))
          : customProg.get(w.itemId);
      const isLearnedQW = (w: QuizWord) => {
        const row = progOf(w);
        return Boolean(row && (row.reps > 0 || row.familiarity === "known"));
      };

      let pool: QuizWord[];
      if (scoped) {
        const scopedPool = [...words.map(toQuizWord), ...customWords].filter(
          (w) => inScope(w.kind, w.itemId, progOf(w)?.familiarity),
        );
        if (scopedPool.length === 0) {
          return {
            scopeNote: `${scopeLabel} 里没有可出题的单词，换个范围`,
            questions: [],
          };
        }
        // 课程范围已学够多时优先测已学（复习向），否则整课/整单元测
        // （预习向）；生/熟词本本身就是标记池，整池出题。
        const learnedScoped = scopedPool.filter(isLearnedQW);
        const preferLearned =
          scope?.kind === "course" && learnedScoped.length >= 12;
        pool = preferLearned ? learnedScoped : scopedPool;
        const noDistractors =
          args.type === "readfill" || args.type === "spelling";
        scopeNote = `${scopeLabel} · ${scopedPool.length} 词${preferLearned ? ` · 已学 ${learnedScoped.length}` : ""}${scopedPool.length < 4 && !noDistractors ? " · 干扰项放宽" : ""}`;
      } else {
        const learnedWords = wp
          .filter((row) => row.reps > 0 || row.familiarity === "known")
          .sort((a, b) => b.wrongCount - a.wrongCount)
          .map((row) => wordById.get(row.wordId))
          .filter((w): w is Word => Boolean(w));
        if (learnedWords.length >= 12) {
          pool = learnedWords.map(toQuizWord);
          scopeNote = `已学 ${learnedWords.length} 词`;
        } else {
          pool = newWordCandidates(
            words,
            new Map(wp.map((row) => [row.wordId, row])),
            settings.startCefr,
            settings.goalProfile,
          )
            .slice(0, 300)
            .map(toQuizWord);
          scopeNote = `${settings.startCefr} 层队列`;
        }
      }
      const ipaOf = (w: QuizWord) =>
        settings.accent === "en-US" ? w.ipaUs || w.ipaUk : w.ipaUk || w.ipaUs;

      // 干扰项：同层同主题优先、范围内优先；排除同义（任一义项重合）
      // 与近形（编辑距离 ≤1，如 affect/effect 不互为干扰，避免双解）。
      const senseSet = (m: string) =>
        new Set(m.split("|").map((x) => normalizeOption(x)).filter(Boolean));
      const nearForm = (a: string, b: string): boolean => {
        const x = a.toLowerCase();
        const y = b.toLowerCase();
        if (x === y) return true;
        if (Math.abs(x.length - y.length) > 1) return false;
        let i = 0;
        let j = 0;
        let diff = 0;
        while (i < x.length && j < y.length) {
          if (x[i] === y[j]) {
            i += 1;
            j += 1;
          } else {
            diff += 1;
            if (diff > 1) return false;
            if (x.length > y.length) i += 1;
            else if (y.length > x.length) j += 1;
            else {
              i += 1;
              j += 1;
            }
          }
        }
        return diff + (x.length - i) + (y.length - j) <= 1;
      };
      const globalWords = words.map(toQuizWord);
      const wordDistractors = (w: QuizWord): string[] => {
        const senses = senseSet(w.meaningsZh);
        const usable = (x: QuizWord) =>
          !(x.kind === w.kind && x.itemId === w.itemId) &&
          x.word.toLowerCase() !== w.word.toLowerCase() &&
          !nearForm(x.word, w.word) &&
          ![...senseSet(x.meaningsZh)].some((sense) => senses.has(sense));
        return uniqueDistractors(w.word, [
          ...shuffle(pool.filter((x) => usable(x) && x.cefr === w.cefr && x.topic === w.topic)),
          ...shuffle(pool.filter((x) => usable(x))),
          ...shuffle(globalWords.filter((x) => usable(x) && x.cefr === w.cefr && x.topic === w.topic)),
          ...shuffle(globalWords.filter((x) => usable(x) && x.cefr === w.cefr && x.wordType === w.wordType && w.wordType !== "")),
          ...shuffle(globalWords.filter((x) => usable(x) && x.cefr === w.cefr)),
          ...shuffle(globalWords.filter(usable)),
        ].map((x) => x.word));
      };
      const meaningDistractors = (w: QuizWord): string[] => {
        const senses = senseSet(w.meaningsZh);
        const usable = (x: QuizWord) =>
          !(x.kind === w.kind && x.itemId === w.itemId) &&
          firstSense(x.meaningsZh) !== firstSense(w.meaningsZh) &&
          !senses.has(normalizeOption(firstSense(x.meaningsZh)));
        return uniqueDistractors(firstSense(w.meaningsZh), [
          ...shuffle(pool.filter((x) => usable(x) && x.cefr === w.cefr && x.topic === w.topic)),
          ...shuffle(pool.filter((x) => usable(x))),
          ...shuffle(globalWords.filter((x) => usable(x) && x.cefr === w.cefr && x.topic === w.topic)),
          ...shuffle(globalWords.filter((x) => usable(x) && x.cefr === w.cefr)),
          ...shuffle(globalWords.filter(usable)),
        ].map((x) => firstSense(x.meaningsZh)));
      };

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
        if (!firstSense(w.meaningsZh)) continue;
        if (args.type === "meaning") {
          const distractors = meaningDistractors(w);
          if (distractors.length < 3) continue;
          const options = shuffle([firstSense(w.meaningsZh), ...distractors]);
          questions.push({
            kind: w.kind,
            itemId: w.itemId,
            prompt: w.word,
            promptSub: [ipaOf(w), w.cefr].filter(Boolean).join(" · "),
            options,
            answerIndex: options.indexOf(firstSense(w.meaningsZh)),
            answerText: firstSense(w.meaningsZh),
            explanation: `${w.word} ${w.meaningsZh}。${w.example1En}（${w.example1Zh}）`,
            section: sectionOf(w.kind),
            speakText: "",
            referenceText: w.example1En,
          });
        } else if (args.type === "zh2en") {
          // 中文选词：看中文释义选英文单词。
          const distractors = wordDistractors(w);
          if (distractors.length < 3) continue;
          const options = shuffle([w.word, ...distractors]);
          questions.push({
            kind: w.kind,
            itemId: w.itemId,
            prompt: firstSense(w.meaningsZh),
            promptSub: w.cefr,
            options,
            answerIndex: options.indexOf(w.word),
            answerText: w.word,
            explanation: `${w.word} ${ipaOf(w)}：${w.meaningsZh}。${w.example1En}（${w.example1Zh}）`,
            section: sectionOf(w.kind),
            speakText: w.word,
            referenceText: w.example1En,
          });
        } else if (args.type === "readfill") {
          // 读词填空：中文释义 + 发音键，键盘补全单词（首字母提示
          // 由客户端按难度开关渲染，答案不进题面文本）。
          if (!/^[a-zA-Z][a-zA-Z'-]*$/.test(w.word)) continue;
          questions.push({
            kind: w.kind,
            itemId: w.itemId,
            prompt: firstSense(w.meaningsZh),
            promptSub: `${w.cefr} · ${w.word.replace(/[^a-zA-Z]/g, "").length} 个字母`,
            options: [],
            answerIndex: -1,
            answerText: w.word,
            explanation: `${w.word} ${ipaOf(w)}：${w.meaningsZh}。${w.example1En}（${w.example1Zh}）`,
            section: sectionOf(w.kind),
            speakText: w.word,
            referenceText: w.example1En,
          });
        } else if (args.type === "spelling") {
          if (!/^[a-zA-Z][a-zA-Z'-]*$/.test(w.word)) continue;
          const blanked = w.example1En ? blankOut(w.example1En, w.word) : null;
          questions.push({
            kind: w.kind,
            itemId: w.itemId,
            prompt: firstSense(w.meaningsZh),
            promptSub: `${[ipaOf(w), w.cefr].filter(Boolean).join(" · ")}${blanked ? `\n${blanked}` : ""}`,
            options: [],
            answerIndex: -1,
            answerText: w.word,
            explanation: `${w.word} ${ipaOf(w)}：${w.meaningsZh}`,
            section: sectionOf(w.kind),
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
                  String(x.id) !== w.itemId &&
                  x.example1Zh &&
                  x.example1Zh !== w.example1Zh &&
                  Math.abs(x.example1Zh.length - w.example1Zh.length) <= 12,
              ),
            ).map((x) => x.example1Zh),
          );
          if (distractors.length < 3) continue;
          const options = shuffle([w.example1Zh, ...distractors]);
          questions.push({
            kind: w.kind,
            itemId: w.itemId,
            prompt:
              args.type === "listening" ? "听例句选意思" : w.example1En,
            promptSub: w.cefr,
            options,
            answerIndex: options.indexOf(w.example1Zh),
            answerText: w.example1Zh,
            explanation: `${w.example1En}（${w.example1Zh}）${w.word}：${w.meaningsZh}`,
            section: sectionOf(w.kind),
            speakText: w.example1En,
            referenceText: w.example1En,
          });
        } else {
          const blanked1 = w.example1En ? blankOut(w.example1En, w.word) : null;
          const blanked2 = blanked1 || !w.example2En ? null : blankOut(w.example2En, w.word);
          const blanked = blanked1 ?? blanked2;
          if (!blanked) continue;
          // Chinese hint must translate the sentence actually blanked.
          const blankedZh = blanked1 ? w.example1Zh : w.example2Zh;
          const blankedEn = blanked1 ? w.example1En : w.example2En;
          const distractors = wordDistractors(w);
          if (distractors.length < 3) continue;
          const options = shuffle([w.word, ...distractors]);
          questions.push({
            kind: w.kind,
            itemId: w.itemId,
            prompt: blanked,
            promptSub: blankedZh,
            options,
            answerIndex: options.indexOf(w.word),
            answerText: w.word,
            explanation: `${w.word}：${w.meaningsZh}。${blankedEn}（${blankedZh}）${w.tipZh ? ` ${w.tipZh}` : ""}`,
            section: sectionOf(w.kind),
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
      "记录一道测验或专项练习题（单词/词块/句型/自定义词条/冲刺知识题，含中文选词/读词填空、输入输出自评与随身听/听写/对对碰，quizType 分别为 listen/dictation/match）：答对只记对错计数、不延长间隔；答错自动进生词本提前抽查（自定义词条进其生词本），知识题计入今日测验与统计测验正确率但不进生词本（错题回专栏查阅）；口语写作造句随题保存。",
    request: z.object({
      kind: z.enum(["word", "chunk", "pattern", "custom", "knowledge"]),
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
            : args.kind === "pattern"
              ? patternById.get(args.itemId)?.cefr
              : undefined;
      if (args.kind === "custom") {
        const rows = await db
          .select()
          .from(schema.customItems)
          .where(eq(schema.customItems.id, args.itemId));
        if (!rows[0]) throw new Error("测验条目不在库中");
      } else if (!cefr) {
        throw new Error("测验条目不在库中");
      }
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
            : args.kind === "pattern"
              ? (
                  await db
                    .select()
                    .from(schema.patternProgress)
                    .where(eq(schema.patternProgress.patternId, args.itemId))
                )[0]
              : (
                  await db
                    .select()
                    .from(schema.customProgress)
                    .where(eq(schema.customProgress.customId, args.itemId))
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
          } else if (args.kind === "pattern") {
            await db
              .update(schema.patternProgress)
              .set({ correctCount: sql`${schema.patternProgress.correctCount} + 1` })
              .where(eq(schema.patternProgress.patternId, args.itemId));
          } else {
            await db
              .update(schema.customProgress)
              .set({ correctCount: sql`${schema.customProgress.correctCount} + 1` })
              .where(eq(schema.customProgress.customId, args.itemId));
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
          starred: prev?.starred ?? 0,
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
        } else if (args.kind === "pattern") {
          const values = { patternId: args.itemId, ...common };
          if (prev) {
            await db
              .update(schema.patternProgress)
              .set(values)
              .where(eq(schema.patternProgress.patternId, args.itemId));
          } else {
            await db.insert(schema.patternProgress).values(values);
          }
        } else {
          const values = { customId: args.itemId, ...common };
          if (prev) {
            await db
              .update(schema.customProgress)
              .set(values)
              .where(eq(schema.customProgress.customId, args.itemId));
          } else {
            await db.insert(schema.customProgress).values(values);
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

  getPracticeSet: defineAction({
    description:
      "专项练习取词（随身听/听写/对对碰共用）：按范围（全部词库/生词本/熟词本/某课程/某课程某单元）取条目，顺序为到期优先→生词本→课程顺序（全部词库时其后按新词队列价值分），含自定义词条与词块；句型只进随身听（听写/对对碰不取槽位句型并在说明中明示）。对对碰自动去重同词与同释义。只取词不写进度，记账走 logQuiz（quizType=listen/dictation/match）。",
    request: z.object({
      mode: z.enum(["listen", "dictation", "match"]),
      count: z.number().int().min(2).max(60).default(10),
      shuffle: z.boolean().default(false),
      localDate,
      tzOffsetMinutes,
      scope: z
        .object({
          kind: z.enum(["all", "newbook", "knownbook", "course"]),
          courseId: z.string().max(80).optional(),
          unitId: z.string().max(120).optional(),
        })
        .optional(),
    }),
    response: z.object({
      scopeNote: z.string(),
      scopeLabel: z.string(),
      totalInScope: z.number(),
      items: z.array(
        z.object({
          kind: z.string(),
          itemId: z.string(),
          word: z.string(),
          ipaUk: z.string(),
          ipaUs: z.string(),
          meaningsZh: z.string(),
          meaning: z.string(),
          exampleEn: z.string(),
          exampleZh: z.string(),
          cefr: z.string(),
          familiarity: z.string().nullable(),
          due: z.boolean(),
          syllables: z.array(z.string()),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const { words, wordById, chunkById, patternById, phonicsByWordId } =
        await dataset();
      const firstSense = (m: string) => (m.split("|")[0] ?? m).trim();
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes ?? 0);
      const wp = await db.select().from(schema.wordProgress);
      const cp = await db.select().from(schema.chunkProgress);
      const pp = await db.select().from(schema.patternProgress);
      const xp = await db.select().from(schema.customProgress);
      const xi = await db.select().from(schema.customItems);
      const wordProg = new Map(wp.map((r) => [r.wordId, r]));
      const chunkProg = new Map(cp.map((r) => [r.chunkId, r]));
      const patternProg = new Map(pp.map((r) => [r.patternId, r]));
      const customProg = new Map(xp.map((r) => [r.customId, r]));
      const customById = new Map(xi.map((r) => [r.id, r]));

      interface PracticeItem {
        kind: string;
        itemId: string;
        word: string;
        ipaUk: string;
        ipaUs: string;
        meaningsZh: string;
        meaning: string;
        exampleEn: string;
        exampleZh: string;
        cefr: string;
        familiarity: string | null;
        due: boolean;
        syllables: string[];
        tier: number;
        dueMs: number;
        order: number;
      }
      const progOf = (kind: string, itemId: string): AnyProgressRow | undefined =>
        kind === "word"
          ? wordProg.get(Number(itemId))
          : kind === "chunk"
            ? chunkProg.get(itemId)
            : kind === "pattern"
              ? patternProg.get(itemId)
              : customProg.get(itemId);
      const build = (
        kind: string,
        itemId: string,
        order: number,
        meaningOverride?: string | null,
      ): PracticeItem | null => {
        const prog = progOf(kind, itemId);
        const due = isDue(prog, dueBefore);
        const tier = due ? 0 : prog?.familiarity === "new" ? 1 : 2;
        const base = {
          kind,
          itemId,
          familiarity: prog?.familiarity ?? null,
          due,
          tier,
          dueMs: prog?.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER,
          order,
        };
        if (kind === "word") {
          const w = wordById.get(Number(itemId));
          if (!w || !firstSense(w.meaningsZh)) return null;
          const phonics = phonicsByWordId.get(w.id);
          const record = settings.accent === "en-US" ? phonics?.us : phonics?.uk;
          return {
            ...base,
            word: w.word,
            ipaUk: w.ipaUk,
            ipaUs: w.ipaUs,
            meaningsZh: meaningOverride || w.meaningsZh,
            meaning: firstSense(meaningOverride || w.meaningsZh),
            exampleEn: w.example1En,
            exampleZh: w.example1Zh,
            cefr: w.cefr,
            syllables: (record?.syllables ?? []).map((s) => s.text),
          };
        }
        if (kind === "chunk") {
          const c = chunkById.get(itemId);
          if (!c) return null;
          const meanings = displayChunkMeanings(c.meaningsZh);
          if (!firstSense(meanings)) return null;
          return {
            ...base,
            word: c.chunk,
            ipaUk: c.ipaUk,
            ipaUs: c.ipaUs,
            meaningsZh: meaningOverride || meanings,
            meaning: firstSense(meaningOverride || meanings),
            exampleEn: c.example1En,
            exampleZh: c.example1Zh,
            cefr: c.cefr,
            syllables: [],
          };
        }
        if (kind === "pattern") {
          if (args.mode !== "listen") return null;
          const pat = patternById.get(itemId);
          if (!pat) return null;
          const meanings = displayChunkMeanings(pat.meaningsZh);
          if (!firstSense(meanings)) return null;
          return {
            ...base,
            word: pat.pattern,
            ipaUk: "",
            ipaUs: "",
            meaningsZh: meaningOverride || meanings,
            meaning: firstSense(meaningOverride || meanings),
            exampleEn: pat.example1En,
            exampleZh: pat.example1Zh,
            cefr: pat.cefr,
            syllables: [],
          };
        }
        const x = customById.get(itemId);
        if (!x || !firstSense(x.meaningsZh)) return null;
        return {
          ...base,
          word: x.word,
          ipaUk: x.ipaUk,
          ipaUs: x.ipaUs,
          meaningsZh: meaningOverride || x.meaningsZh,
          meaning: firstSense(meaningOverride || x.meaningsZh),
          exampleEn: x.exampleEn,
          exampleZh: x.exampleZh,
          cefr: "自定义",
          syllables: [],
        };
      };

      const scope = args.scope;
      let scopeLabel = "全部词库";
      let pool: PracticeItem[] = [];
      let skippedPatterns = 0;
      if (scope?.kind === "course" && scope.courseId) {
        const course = await getCourseRow(ctx, scope.courseId);
        const refs = await courseRefs(ctx, course);
        const inUnit = scope.unitId
          ? refs.filter((r) => r.unitId === scope.unitId)
          : refs;
        scopeLabel =
          scope.unitId && inUnit[0]?.unitTitle
            ? `课程「${course.name}」${inUnit[0].unitTitle}`
            : `课程「${course.name}」`;
        const seen = new Set<string>();
        inUnit.forEach((ref, i) => {
          const key = `${ref.kind}:${ref.itemId}`;
          if (seen.has(key)) return;
          seen.add(key);
          if (ref.kind === "pattern" && args.mode !== "listen") {
            skippedPatterns += 1;
            return;
          }
          const item = build(ref.kind, ref.itemId, i, ref.meaningOverride);
          if (item) pool.push(item);
        });
      } else if (scope?.kind === "newbook" || scope?.kind === "knownbook") {
        const want = scope.kind === "newbook" ? "new" : "known";
        scopeLabel = scope.kind === "newbook" ? "生词本" : "熟词本";
        let order = 0;
        for (const r of wp) {
          if (r.familiarity !== want) continue;
          const item = build("word", String(r.wordId), order++);
          if (item) pool.push(item);
        }
        for (const r of xp) {
          if (r.familiarity !== want) continue;
          const item = build("custom", r.customId, order++);
          if (item) pool.push(item);
        }
        for (const r of cp) {
          if (r.familiarity !== want) continue;
          const item = build("chunk", r.chunkId, order++);
          if (item) pool.push(item);
        }
        if (args.mode === "listen") {
          for (const r of pp) {
            if (r.familiarity !== want) continue;
            const item = build("pattern", r.patternId, order++);
            if (item) pool.push(item);
          }
        } else {
          skippedPatterns = pp.filter((r) => r.familiarity === want).length;
        }
      } else {
        // 全部词库：到期/生词本（含词块句型）打头，其后新词队列顺序，
        // 再补已学词与词块，保证任何阶段都有可练的队列。
        let order = 0;
        const seen = new Set<string>();
        const push = (item: PracticeItem | null) => {
          if (!item) return;
          const key = `${item.kind}:${item.itemId}`;
          if (seen.has(key)) return;
          seen.add(key);
          pool.push(item);
        };
        for (const r of wp) {
          if (isDue(r, dueBefore) || r.familiarity === "new") {
            push(build("word", String(r.wordId), order++));
          }
        }
        for (const r of xp) {
          if (isDue(r, dueBefore) || r.familiarity === "new") {
            push(build("custom", r.customId, order++));
          }
        }
        for (const r of cp) {
          if (isDue(r, dueBefore) || r.familiarity === "new") {
            push(build("chunk", r.chunkId, order++));
          }
        }
        if (args.mode === "listen") {
          for (const r of pp) {
            if (isDue(r, dueBefore) || r.familiarity === "new") {
              push(build("pattern", r.patternId, order++));
            }
          }
        }
        for (const w of newWordCandidates(words, wordProg, settings.startCefr, settings.goalProfile)) {
          push(build("word", String(w.id), order++));
          if (pool.length >= 400) break;
        }
        if (pool.length < args.count) {
          for (const w of words) {
            push(build("word", String(w.id), order++));
            if (pool.length >= 400) break;
          }
        }
      }

      pool.sort(
        (a, b) =>
          a.tier - b.tier ||
          (a.tier === 0 ? a.dueMs - b.dueMs : 0) ||
          a.order - b.order,
      );
      if (args.mode === "match") {
        // 对对碰一局内同词/同释义只能出现一次，否则配对有双解。
        const seenWord = new Set<string>();
        const seenMeaning = new Set<string>();
        pool = pool.filter((item) => {
          const w = item.word.trim().toLowerCase();
          const m = item.meaning.trim().toLowerCase();
          if (seenWord.has(w) || seenMeaning.has(m)) return false;
          seenWord.add(w);
          seenMeaning.add(m);
          return true;
        });
      }
      const totalInScope = pool.length;
      const picked = (args.shuffle ? shuffle(pool) : pool).slice(0, args.count);
      const modeLabel =
        args.mode === "listen" ? "随身听" : args.mode === "dictation" ? "听写" : "对对碰";
      const scopeNote =
        totalInScope === 0
          ? `${scopeLabel} 里没有可练条目，换个范围`
          : `${scopeLabel} · ${totalInScope} 条${skippedPatterns > 0 ? ` · ${skippedPatterns} 条句型不进${modeLabel}` : ""}`;
      return {
        scopeNote,
        scopeLabel,
        totalInScope,
        items: picked.map(({ tier: _tier, dueMs: _dueMs, order: _order, ...rest }) => rest),
      };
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
          starredWords: wp.filter((p) => p.starred !== 0).length,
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
      } else if (log.kind === "custom") {
        await db
          .delete(schema.customProgress)
          .where(eq(schema.customProgress.customId, log.itemId));
        if (prev) {
          await db.insert(schema.customProgress).values({
            customId: log.itemId,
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
          starred: e.row.starred,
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
        courses: await db.select().from(schema.courses),
        courseUnits: await db.select().from(schema.courseUnits),
        courseItems: await db.select().from(schema.courseItems),
        customItems: await db.select().from(schema.customItems),
        customProgress: await db.select().from(schema.customProgress),
        importBatches: await db.select().from(schema.importBatches),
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
        db.delete(schema.customProgress),
        db.delete(schema.sessionState),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
  // ---------- 地基：统一评分 / 收藏 / 会话持久化 ----------

  gradeItem: defineAction({
    description:
      "统一评分通道：kind=word/chunk/pattern/custom 共用置信调度与日志（忘了 1–3 天/模糊 3–5 天进生词本，记得 30 天起、秒懂 60 天起进熟词本），课程学习与自定义词条走这里，mode 记账来源（learn/review/chunk/pattern/course）。",
    request: z.object({
      kind: z.enum(["word", "chunk", "pattern", "custom"]),
      id: z.string().min(1).max(80),
      grade: gradeEnum,
      mode: z.enum(["learn", "review", "chunk", "pattern", "course"]).default("course"),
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
      return gradeItemCore(ctx, args);
    },
  }),

  setItemStarred: defineAction({
    description:
      "收藏星标开关（与生熟本独立）：只写 starred 列，不改变 familiarity/置信/抽查排期；未学条目收藏会建一条 reps=0 的进度行，不进生熟本、不进到期队列。",
    request: z.object({
      kind: z.enum(["word", "chunk", "pattern", "custom"]),
      id: z.string().min(1).max(80),
      starred: z.boolean(),
    }),
    response: z.object({
      starred: z.boolean(),
      progress: progressShape.nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const value = args.starred ? 1 : 0;
      let saved: AnyProgressRow | undefined;
      if (args.kind === "word") {
        const wordId = Number(args.id);
        const { wordById } = await dataset();
        const word = wordById.get(wordId);
        if (!word) throw new Error("词库中没有这个词");
        const prev = (await db.select().from(schema.wordProgress).where(eq(schema.wordProgress.wordId, wordId)))[0];
        [saved] = prev
          ? await db.update(schema.wordProgress).set({ starred: value, updatedAt: now }).where(eq(schema.wordProgress.wordId, wordId)).returning()
          : await db.insert(schema.wordProgress).values({ wordId, depth: defaultDepth(word.valueScore), starred: value, updatedAt: now }).returning();
      } else if (args.kind === "chunk") {
        const prev = (await db.select().from(schema.chunkProgress).where(eq(schema.chunkProgress.chunkId, args.id)))[0];
        [saved] = prev
          ? await db.update(schema.chunkProgress).set({ starred: value, updatedAt: now }).where(eq(schema.chunkProgress.chunkId, args.id)).returning()
          : await db.insert(schema.chunkProgress).values({ chunkId: args.id, starred: value, updatedAt: now }).returning();
      } else if (args.kind === "pattern") {
        const prev = (await db.select().from(schema.patternProgress).where(eq(schema.patternProgress.patternId, args.id)))[0];
        [saved] = prev
          ? await db.update(schema.patternProgress).set({ starred: value, updatedAt: now }).where(eq(schema.patternProgress.patternId, args.id)).returning()
          : await db.insert(schema.patternProgress).values({ patternId: args.id, starred: value, updatedAt: now }).returning();
      } else {
        const prev = (await db.select().from(schema.customProgress).where(eq(schema.customProgress.customId, args.id)))[0];
        [saved] = prev
          ? await db.update(schema.customProgress).set({ starred: value, updatedAt: now }).where(eq(schema.customProgress.customId, args.id)).returning()
          : await db.insert(schema.customProgress).values({ customId: args.id, starred: value, updatedAt: now }).returning();
      }
      ctx.invalidateQueries();
      return { starred: args.starred, progress: progressOut(saved) };
    },
  }),

  getSessionState: defineAction({
    description: "取学习/复习/测验会话快照（队列+位置+已答），刷新后恢复原位置；无快照返回 null。",
    request: z.object({ key: z.string().min(1).max(80) }),
    response: z.object({
      stateJson: z.string().nullable(),
      updatedAt: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.sessionState)
        .where(eq(schema.sessionState.key, args.key));
      const row = rows[0];
      return {
        stateJson: row?.stateJson ?? null,
        updatedAt: row ? row.updatedAt.toISOString() : null,
      };
    },
  }),

  saveSessionState: defineAction({
    description: "保存学习/复习/测验会话快照（队列+位置+已答），供刷新恢复。",
    request: z.object({
      key: z.string().min(1).max(80),
      stateJson: z.string().max(2500000),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const existing = await db
        .select({ key: schema.sessionState.key })
        .from(schema.sessionState)
        .where(eq(schema.sessionState.key, args.key));
      if (existing[0]) {
        await db
          .update(schema.sessionState)
          .set({ stateJson: args.stateJson, updatedAt: now })
          .where(eq(schema.sessionState.key, args.key));
      } else {
        await db.insert(schema.sessionState).values({
          key: args.key,
          stateJson: args.stateJson,
          updatedAt: now,
        });
      }
      return { ok: true };
    },
  }),

  clearSessionState: defineAction({
    description: "清除会话快照（学完一组或明确开始新一组时）。",
    request: z.object({ key: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.sessionState)
        .where(eq(schema.sessionState.key, args.key));
      return { ok: true };
    },
  }),


  getStepOptions: defineAction({
    description:
      "五步闭环「选」步出题：单词/词块/自定义词条看英文选中文（干扰项同 CEFR 同主题或同类优先），句型按中文与例句提示选正确槽位框架（同组同类优先）。只出题不记账，结算统一走 gradeItem。",
    request: z.object({
      kind: z.enum(["word", "chunk", "pattern", "custom"]),
      id: z.string().min(1).max(80),
      answerMeaning: z.string().max(500).optional(),
    }),
    response: z.object({
      prompt: z.string(),
      promptSub: z.string(),
      options: z.array(z.string()),
      answerIndex: z.number(),
      answerText: z.string(),
      explanation: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { words, wordById, chunks, chunkById, patterns, patternById } =
        await dataset();
      const firstSense = (m: string) => (m.split("|")[0] ?? m).trim();
      const normalize = (t: string) =>
        t.trim().toLowerCase().replace(/\s+/g, " ").replace(/[。.!！?？]+$/, "");
      const uniqueDistractors = (answer: string, candidates: string[]) => {
        const seen = new Set([normalize(answer)]);
        const out: string[] = [];
        for (const c of candidates) {
          const key = normalize(c);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          out.push(c);
          if (out.length >= 3) break;
        }
        return out;
      };
      const finish = (
        prompt: string,
        promptSub: string,
        answer: string,
        distractors: string[],
        explanation: string,
      ) => {
        const options = shuffle([answer, ...distractors]);
        return {
          prompt,
          promptSub,
          options,
          answerIndex: options.indexOf(answer),
          answerText: answer,
          explanation,
        };
      };

      if (args.kind === "word") {
        const w = wordById.get(Number(args.id));
        if (!w) throw new Error("词库中没有这个词");
        const answer = firstSense(args.answerMeaning?.trim() || w.meaningsZh);
        // A distractor that matches another sense of the same word would
        // also be correct — exclude every sense of the target.
        const targetSenses = new Set(
          w.meaningsZh.split("|").map((s) => normalize(s)),
        );
        const usable = (x: Word) =>
          x.id !== w.id &&
          firstSense(x.meaningsZh) !== answer &&
          !targetSenses.has(normalize(firstSense(x.meaningsZh)));
        const distractors = uniqueDistractors(answer, [
          ...shuffle(words.filter((x) => usable(x) && x.cefr === w.cefr && x.topic === w.topic)),
          ...shuffle(words.filter((x) => usable(x) && x.cefr === w.cefr && x.topic !== w.topic)),
          ...shuffle(words.filter((x) => usable(x) && x.cefr !== w.cefr)),
        ].map((x) => firstSense(x.meaningsZh)));
        return finish(
          w.word,
          w.cefr,
          answer,
          distractors,
          `${w.word}：${args.answerMeaning?.trim() || w.meaningsZh}。${w.example1En}（${w.example1Zh}）`,
        );
      }
      if (args.kind === "chunk") {
        const c = chunkById.get(args.id);
        if (!c) throw new Error("词块库中没有这一条");
        const answer = firstSense(
          displayChunkMeanings(args.answerMeaning?.trim() || c.meaningsZh),
        );
        const related = new Set(
          [c.variantOf, ...chunks.filter((x) => x.variantOf === c.id).map((x) => x.id)].filter(Boolean),
        );
        const targetSenses = new Set(
          displayChunkMeanings(c.meaningsZh)
            .split("|")
            .map((s) => normalize(s)),
        );
        const usable = (x: Chunk) =>
          x.id !== c.id &&
          !related.has(x.id) &&
          firstSense(displayChunkMeanings(x.meaningsZh)) !== answer &&
          !targetSenses.has(
            normalize(firstSense(displayChunkMeanings(x.meaningsZh))),
          );
        const distractors = uniqueDistractors(answer, [
          ...shuffle(chunks.filter((x) => usable(x) && x.category === c.category && x.subcategory === c.subcategory)),
          ...shuffle(chunks.filter((x) => usable(x) && x.category === c.category && x.subcategory !== c.subcategory)),
          ...shuffle(chunks.filter((x) => usable(x) && x.cefr === c.cefr)),
          ...shuffle(chunks.filter(usable)),
        ].map((x) => firstSense(displayChunkMeanings(x.meaningsZh))));
        return finish(
          c.chunk,
          `${c.cefr} · ${c.category}`,
          answer,
          distractors,
          `${c.chunk}：${displayChunkMeanings(args.answerMeaning?.trim() || c.meaningsZh)}。${c.example1En}（${c.example1Zh}）`,
        );
      }
      if (args.kind === "pattern") {
        const pat = patternById.get(args.id);
        if (!pat) throw new Error("句型库中没有这一条");
        const meaning = displayChunkMeanings(args.answerMeaning?.trim() || pat.meaningsZh);
        const usable = (x: SentencePattern) =>
          x.id !== pat.id &&
          firstSense(displayChunkMeanings(x.meaningsZh)) !== firstSense(meaning);
        const distractors = uniqueDistractors(pat.pattern, [
          ...shuffle(patterns.filter((x) => usable(x) && x.group === pat.group && x.category === pat.category)),
          ...shuffle(patterns.filter((x) => usable(x) && x.group === pat.group && x.category !== pat.category)),
          ...shuffle(patterns.filter((x) => usable(x) && x.group !== pat.group)),
        ].map((x) => x.pattern));
        return finish(
          firstSense(meaning),
          pat.example1Zh ? `例：${pat.example1Zh}` : "",
          pat.pattern,
          distractors,
          `${pat.pattern}：${meaning}。${pat.example1En}（${pat.example1Zh}）`,
        );
      }
      const customRows = await db.select().from(schema.customItems);
      const item = customRows.find((x) => x.id === args.id);
      if (!item) throw new Error("自定义词条不存在");
      const answer = firstSense(args.answerMeaning?.trim() || item.meaningsZh);
      if (!answer) {
        return {
          prompt: item.word,
          promptSub: "",
          options: [],
          answerIndex: -1,
          answerText: "",
          explanation: "",
        };
      }
      const distractors = uniqueDistractors(answer, [
        ...shuffle(customRows.filter((x) => x.id !== item.id && firstSense(x.meaningsZh) !== answer)).map((x) => firstSense(x.meaningsZh)),
        ...shuffle(words.filter((x) => firstSense(x.meaningsZh) !== answer)).map((x) => firstSense(x.meaningsZh)),
      ]);
      return finish(
        item.word,
        "自定义",
        answer,
        distractors,
        `${item.word}：${args.answerMeaning?.trim() || item.meaningsZh}${item.exampleEn ? `。${item.exampleEn}（${item.exampleZh}）` : ""}`,
      );
    },
  }),

  getDueDay: defineAction({
    description:
      "复习日历某一天的到期清单与练习队列：今天含逾期、未来某天只含当天到期（与今日到期/forecast30 同一判定）；传 courseId 时只看该课程引用内的到期项（今日页日历口径随当前课程），不传为全局。items 为分组清单（上限 120 条，truncated 明示），queue 为五步练习卡（上限 80 条，今天走正式复习、未来为提前练习，结算重排下次抽查、不算正式抽查）。",
    request: z.object({
      date: localDate,
      courseId: z.string().min(1).max(80).optional(),
      localDate,
      tzOffsetMinutes,
    }),
    response: z.object({
      date: z.string(),
      isToday: z.boolean(),
      counts: z.object({
        words: z.number(),
        chunks: z.number(),
        patterns: z.number(),
        custom: z.number(),
        total: z.number(),
      }),
      truncated: z.boolean(),
      items: z.array(
        z.object({
          kind: z.string(),
          itemId: z.string(),
          title: z.string(),
          meaningsZh: z.string(),
          cefr: z.string(),
          familiarity: z.string().nullable(),
          confidence: z.string().nullable(),
          dueAt: z.string().nullable(),
        }),
      ),
      queue: z.array(
        z.object({
          kind: z.string(),
          itemId: z.string(),
          title: z.string(),
          ipaUk: z.string(),
          ipaUs: z.string(),
          cefr: z.string(),
          meaningsZh: z.string(),
          exampleEn: z.string(),
          exampleZh: z.string(),
          example2En: z.string(),
          example2Zh: z.string(),
          facet: z.string(),
          note: z.string().nullable(),
          unitTitle: z.string(),
          isNew: z.boolean(),
          suggestedDepth: z.string(),
          progress: progressShape.nullable(),
          gradePreviews: gradePreviewShape,
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const maps = await loadProgressMaps(ctx);
      const tz = args.tzOffsetMinutes ?? 0;
      const isToday = args.date <= args.localDate;
      const inBucket = (row: AnyProgressRow) => {
        if (!isScheduled(row) || !row.dueAt) return false;
        const dueLocalDate = new Date(row.dueAt.getTime() - tz * 60000)
          .toISOString()
          .slice(0, 10);
        return isToday ? dueLocalDate <= args.localDate : dueLocalDate === args.date;
      };
      type Ref = { kind: "word" | "chunk" | "pattern" | "custom"; itemId: string };
      let refs: Ref[];
      if (args.courseId) {
        // 课程口径：只取本课引用内的到期项，与今日任务/日历同一范围。
        const course = await getCourseRow(ctx, args.courseId);
        const courseRefList = await courseRefs(ctx, course);
        const seen = new Set<string>();
        refs = [];
        for (const ref of courseRefList) {
          const key = `${ref.kind}:${ref.itemId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const row = progressOf(ref, maps);
          if (row && inBucket(row)) refs.push({ kind: ref.kind, itemId: ref.itemId });
        }
      } else {
        refs = [
          ...[...maps.word.entries()]
            .filter(([, row]) => inBucket(row))
            .map(([id]): Ref => ({ kind: "word", itemId: String(id) })),
          ...[...maps.chunk.entries()]
            .filter(([, row]) => inBucket(row))
            .map(([id]): Ref => ({ kind: "chunk", itemId: id })),
          ...[...maps.pattern.entries()]
            .filter(([, row]) => inBucket(row))
            .map(([id]): Ref => ({ kind: "pattern", itemId: id })),
          ...[...maps.custom.entries()]
            .filter(([, row]) => inBucket(row))
            .map(([id]): Ref => ({ kind: "custom", itemId: id })),
        ];
      }
      const progOf = (ref: Ref) => progressOf(ref, maps);
      // 与复习队列同序：生词本优先，再按到期时间。
      refs.sort(
        (a, b) =>
          (progOf(a)?.familiarity === "new" ? 0 : 1) -
            (progOf(b)?.familiarity === "new" ? 0 : 1) ||
          (progOf(a)?.dueAt?.getTime() ?? 0) -
            (progOf(b)?.dueAt?.getTime() ?? 0),
      );
      const counts = {
        words: refs.filter((r) => r.kind === "word").length,
        chunks: refs.filter((r) => r.kind === "chunk").length,
        patterns: refs.filter((r) => r.kind === "pattern").length,
        custom: refs.filter((r) => r.kind === "custom").length,
        total: refs.length,
      };
      const items = [];
      for (const ref of refs.slice(0, 120)) {
        const display = await resolveRefDisplay(
          { ...ref, unitId: "", unitTitle: "", sortOrder: 0, note: null, meaningOverride: null },
          maps,
        );
        if (!display) continue;
        const row = progOf(ref);
        items.push({
          kind: ref.kind,
          itemId: ref.itemId,
          title: display.title,
          meaningsZh: display.meaningsZh,
          cefr: display.cefr,
          familiarity: row?.familiarity ?? null,
          confidence: confidenceOf(row),
          dueAt: row?.dueAt ? row.dueAt.toISOString() : null,
        });
      }
      const sentenceRows = await db.select().from(schema.userSentences);
      const sentenceByKey = new Map(
        sentenceRows.map((r) => [`${r.kind}:${r.itemId}`, r.sentence]),
      );
      const queue = [];
      for (const ref of refs.slice(0, 80)) {
        const display = await resolveRefDisplay(
          { ...ref, unitId: "", unitTitle: "", sortOrder: 0, note: null, meaningOverride: null },
          maps,
        );
        if (!display) continue;
        const row = progOf(ref);
        queue.push({
          kind: ref.kind,
          itemId: ref.itemId,
          title: display.title,
          ipaUk: display.ipaUk,
          ipaUs: display.ipaUs,
          cefr: display.cefr,
          meaningsZh: display.meaningsZh,
          exampleEn: display.exampleEn,
          exampleZh: display.exampleZh,
          example2En: display.example2En,
          example2Zh: display.example2Zh,
          facet: display.facet,
          note: null,
          unitTitle: isToday ? "今日到期" : `${args.date} 到期 · 提前练习`,
          isNew: false,
          suggestedDepth:
            row && "depth" in row && typeof row.depth === "string"
              ? row.depth
              : ref.kind === "word"
                ? defaultDepth(display.valueScore)
                : "D2",
          progress: withSentence(
            progressOut(row),
            sentenceByKey.get(`${ref.kind}:${ref.itemId}`),
          ),
          gradePreviews: gradePreviews(srsStateOf(row), display.cefr),
        });
      }
      return {
        date: args.date,
        isToday,
        counts,
        truncated: refs.length > 120,
        items,
        queue,
      };
    },
  }),

  listCourseUnits: defineAction({
    description:
      "某课程的单元清单（测验范围选单元用）：单元 id/标题/总数/已学，口径与课程详情一致。",
    request: z.object({ courseId: z.string().min(1).max(80) }),
    response: z.object({
      courseName: z.string(),
      units: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          total: z.number(),
          learned: z.number(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const course = await getCourseRow(ctx, args.courseId);
      const refs = await courseRefs(ctx, course);
      const maps = await loadProgressMaps(ctx);
      const unitMap = new Map<
        string,
        { id: string; title: string; total: number; learned: number }
      >();
      for (const ref of refs) {
        const unit = unitMap.get(ref.unitId) ?? {
          id: ref.unitId,
          title: ref.unitTitle,
          total: 0,
          learned: 0,
        };
        unit.total += 1;
        const row = progressOf(ref, maps);
        if (row && (row.reps > 0 || row.familiarity === "known")) {
          unit.learned += 1;
        }
        unitMap.set(ref.unitId, unit);
      }
      return { courseName: course.name, units: [...unitMap.values()] };
    },
  }),

  // ---------- 课程区：货架 / 详情 / 队列 / 导入导出 ----------

  listCourses: defineAction({
    description:
      "课程货架：内置课（默认队列/CEFR 分层/目标画像/词块/句型）与自定义课程，含总数/已学/已掌握/生词本/到期/进度%/预计完成日期（引用与全局进度交集实时计算）、当前课程与在学课程每日量汇总。",
    request: z.object({ localDate, tzOffsetMinutes }),
    response: z.object({
      courses: z.array(courseOutShape),
      currentCourseId: z.string(),
      activeDailyTotal: z.number(),
    }),
    async handler(ctx, args) {
      await ensureBuiltinCourses(ctx);
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      const rows = await db
        .select()
        .from(schema.courses)
        .orderBy(asc(schema.courses.sortOrder), asc(schema.courses.createdAt));
      const maps = await loadProgressMaps(ctx);
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes);
      const courses = [];
      for (const row of rows) {
        const summary = await courseSummary(ctx, row, maps, args.localDate, dueBefore);
        courses.push(courseOut(row, summary));
      }
      const currentCourseId = settings.currentCourseId ?? "builtin-default";
      return {
        courses,
        currentCourseId,
        activeDailyTotal: rows
          .filter((r) => r.active !== 0 && r.archived === 0)
          .reduce((sum, r) => sum + r.dailyAmount, 0),
      };
    },
  }),

  getCourseDetail: defineAction({
    description:
      "课程详情：课程汇总、单元列表（每单元总数/已学/到期）与选中单元的条目（基座引用+生熟/收藏/到期状态，课内释义覆盖只在本课显示）。",
    request: z.object({
      courseId: z.string().min(1).max(80),
      unitId: z.string().max(120).optional(),
      localDate,
      tzOffsetMinutes,
    }),
    response: z.object({
      course: courseOutShape,
      units: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          total: z.number(),
          learned: z.number(),
          due: z.number(),
        }),
      ),
      selectedUnitId: z.string(),
      items: z.array(
        z.object({
          kind: z.string(),
          itemId: z.string(),
          title: z.string(),
          ipaUk: z.string(),
          ipaUs: z.string(),
          cefr: z.string(),
          meaningsZh: z.string(),
          note: z.string().nullable(),
          familiarity: z.string().nullable(),
          confidence: z.string().nullable(),
          starred: z.boolean(),
          learned: z.boolean(),
          dueAt: z.string().nullable(),
        }),
      ),
      importBatchId: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const course = await getCourseRow(ctx, args.courseId);
      const refs = await courseRefs(ctx, course);
      const maps = await loadProgressMaps(ctx);
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes);
      const summary = summarizeRefs(refs, maps, course.dailyAmount, args.localDate, dueBefore);
      const unitMap = new Map<string, { id: string; title: string; total: number; learned: number; due: number }>();
      for (const ref of refs) {
        const unit = unitMap.get(ref.unitId) ?? {
          id: ref.unitId, title: ref.unitTitle, total: 0, learned: 0, due: 0,
        };
        unit.total += 1;
        const p = progressOf(ref, maps);
        if (p && (p.reps > 0 || p.familiarity === "known")) unit.learned += 1;
        if (isDue(p, dueBefore)) unit.due += 1;
        unitMap.set(ref.unitId, unit);
      }
      const units = [...unitMap.values()];
      // 默认选第一个还有未学条目的单元（同步推进的当前单元）
      const defaultUnit =
        units.find((u) => u.learned < u.total)?.id ?? units[0]?.id ?? "";
      const selectedUnitId =
        args.unitId && unitMap.has(args.unitId) ? args.unitId : defaultUnit;
      const items = [];
      for (const ref of refs.filter((r) => r.unitId === selectedUnitId).slice(0, 500)) {
        const display = await resolveRefDisplay(ref, maps);
        if (!display) continue;
        const p = progressOf(ref, maps);
        items.push({
          kind: ref.kind,
          itemId: ref.itemId,
          title: display.title,
          ipaUk: display.ipaUk,
          ipaUs: display.ipaUs,
          cefr: display.cefr,
          meaningsZh: display.meaningsZh,
          note: ref.note,
          familiarity: p?.familiarity ?? null,
          confidence: confidenceOf(p),
          starred: (p?.starred ?? 0) !== 0,
          learned: Boolean(p && (p.reps > 0 || p.familiarity === "known")),
          dueAt: p?.dueAt ? p.dueAt.toISOString() : null,
        });
      }
      const db = ctx.db<typeof schema>();
      const batches = await db
        .select()
        .from(schema.importBatches)
        .where(eq(schema.importBatches.courseId, course.id))
        .orderBy(desc(schema.importBatches.createdAt));
      const batch = batches.find((b) => b.undone === 0);
      return {
        course: courseOut(course, summary),
        units,
        selectedUnitId,
        items,
        importBatchId: batch?.id ?? null,
      };
    },
  }),

  updateCourse: defineAction({
    description:
      "更新课程设置：名称/每日量（每日量真值在此）/学习模式（sync 按单元同步推进、quota 按每日量队列推进）/封面颜色与图标/归档/在学标记。加入在学 CEFR/目标课时自动同步起始层/目标画像。内置课不可改名。",
    request: z.object({
      courseId: z.string().min(1).max(80),
      name: z.string().trim().min(1).max(60).optional(),
      dailyAmount: z.number().int().min(0).max(200).optional(),
      mode: z.enum(["sync", "quota"]).optional(),
      coverColor: z.string().max(20).optional(),
      coverIcon: z.string().max(20).optional(),
      archived: z.boolean().optional(),
      active: z.boolean().optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const course = await getCourseRow(ctx, args.courseId);
      const db = ctx.db<typeof schema>();
      const { courseId, archived, active, name, ...rest } = args;
      // 加入在学 CEFR/目标课时同步起始层/目标画像（只读展示的真值）。
      if (active === true) {
        const sync = profileSyncForCourse(courseId);
        if (sync.startCefr || sync.goalProfile) {
          await loadSettings(ctx);
          await db
            .update(schema.settings)
            .set({ ...sync, updatedAt: new Date() })
            .where(eq(schema.settings.id, 1));
        }
      }
      await db
        .update(schema.courses)
        .set({
          ...rest,
          ...(name !== undefined && course.type === "custom" ? { name } : {}),
          ...(archived !== undefined ? { archived: archived ? 1 : 0 } : {}),
          ...(active !== undefined ? { active: active ? 1 : 0 } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.courses.id, courseId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  reorderCourse: defineAction({
    description: "课程货架排序：与相邻课程交换位置（direction=up/down）。",
    request: z.object({
      courseId: z.string().min(1).max(80),
      direction: z.enum(["up", "down"]),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ensureBuiltinCourses(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.courses)
        .orderBy(asc(schema.courses.sortOrder), asc(schema.courses.createdAt));
      const index = rows.findIndex((r) => r.id === args.courseId);
      const swapIndex = args.direction === "up" ? index - 1 : index + 1;
      const current = rows[index];
      const neighbor = rows[swapIndex];
      if (!current || !neighbor) return { ok: true };
      const now = new Date();
      await db.batch([
        db.update(schema.courses).set({ sortOrder: neighbor.sortOrder, updatedAt: now }).where(eq(schema.courses.id, current.id)),
        db.update(schema.courses).set({ sortOrder: current.sortOrder, updatedAt: now }).where(eq(schema.courses.id, neighbor.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteCourse: defineAction({
    description:
      "删除自定义课程：只删课程与引用，不删全局进度与自定义词条。内置课程请用归档。",
    request: z.object({ courseId: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const course = await getCourseRow(ctx, args.courseId);
      if (course.type === "builtin") throw new Error("内置课程不能删除，可以归档");
      const db = ctx.db<typeof schema>();
      const settings = await loadSettings(ctx);
      await db.batch([
        db.delete(schema.courseItems).where(eq(schema.courseItems.courseId, course.id)),
        db.delete(schema.courseUnits).where(eq(schema.courseUnits.courseId, course.id)),
        db.delete(schema.courses).where(eq(schema.courses.id, course.id)),
      ]);
      if (settings.currentCourseId === course.id) {
        await db
          .update(schema.settings)
          .set({ currentCourseId: null, updatedAt: new Date() })
          .where(eq(schema.settings.id, 1));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setCurrentCourse: defineAction({
    description: "切换当前课程（今日主课，今日页顶部课程卡）；选 CEFR 课同步起始层、选目标课同步目标画像，并自动加入在学、取消归档；传 null 回到默认内置队列课。",
    request: z.object({ courseId: z.string().max(80).nullable() }),
    response: z.object({ currentCourseId: z.string() }),
    async handler(ctx, args) {
      if (args.courseId) await getCourseRow(ctx, args.courseId);
      const db = ctx.db<typeof schema>();
      await loadSettings(ctx);
      await db
        .update(schema.settings)
        .set({
          currentCourseId: args.courseId,
          // 选 CEFR/目标课为当前课时同步起始层/目标画像。
          ...(args.courseId ? profileSyncForCourse(args.courseId) : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.settings.id, 1));
      if (args.courseId) {
        await db
          .update(schema.courses)
          .set({ active: 1, archived: 0, updatedAt: new Date() })
          .where(eq(schema.courses.id, args.courseId));
      }
      ctx.invalidateQueries();
      return { currentCourseId: args.courseId ?? "builtin-default" };
    },
  }),

  getCourseQueue: defineAction({
    description:
      "按课程顺序取一组混合学习卡（词/词块/句型/自定义）：本课到期抽查优先，再按引用顺序取未学新条目（每日量为课程级；sync 模式只从当前单元取）。onlyCourseReview=false 时全局到期项排在最前。",
    request: z.object({
      courseId: z.string().min(1).max(80),
      limit: z.number().int().min(1).max(200).optional(),
      onlyCourseReview: z.boolean().optional(),
      localDate,
      tzOffsetMinutes,
    }),
    response: z.object({
      courseName: z.string(),
      dailyAmount: z.number(),
      dueInCourse: z.number(),
      dueGlobal: z.number(),
      items: z.array(
        z.object({
          kind: z.string(),
          itemId: z.string(),
          title: z.string(),
          ipaUk: z.string(),
          ipaUs: z.string(),
          cefr: z.string(),
          meaningsZh: z.string(),
          exampleEn: z.string(),
          exampleZh: z.string(),
          example2En: z.string(),
          example2Zh: z.string(),
          facet: z.string(),
          note: z.string().nullable(),
          unitTitle: z.string(),
          isNew: z.boolean(),
          suggestedDepth: z.string(),
          progress: progressShape.nullable(),
          gradePreviews: gradePreviewShape,
        }),
      ),
    }),
    async handler(ctx, args) {
      const course = await getCourseRow(ctx, args.courseId);
      const refs = await courseRefs(ctx, course);
      const maps = await loadProgressMaps(ctx);
      const db = ctx.db<typeof schema>();
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes);
      const inCourse = new Set(refs.map((r) => `${r.kind}:${r.itemId}`));
      const dueRefs = refs.filter((r) => isDue(progressOf(r, maps), dueBefore));
      // 全局到期（不在本课）：可选排在最前
      const globalDue: CourseRef[] = [];
      if (args.onlyCourseReview === false) {
        const pushGlobal = (kind: CourseRef["kind"], id: string, p: AnyProgressRow) => {
          if (!inCourse.has(`${kind}:${id}`) && isDue(p, dueBefore)) {
            globalDue.push({ kind, itemId: id, unitId: "", unitTitle: "全局到期", sortOrder: -1, note: null, meaningOverride: null });
          }
        };
        for (const [id, p] of maps.word) pushGlobal("word", String(id), p);
        for (const [id, p] of maps.chunk) pushGlobal("chunk", id, p);
        for (const [id, p] of maps.pattern) pushGlobal("pattern", id, p);
        for (const [id, p] of maps.custom) pushGlobal("custom", id, p);
        globalDue.sort(
          (a, b) =>
            (progressOf(a, maps)?.dueAt?.getTime() ?? 0) -
            (progressOf(b, maps)?.dueAt?.getTime() ?? 0),
        );
      }
      let fresh = refs.filter((r) => {
        const p = progressOf(r, maps);
        return !p || (p.reps === 0 && p.familiarity !== "known");
      });
      if (course.mode === "sync" && fresh.length > 0) {
        const currentUnit = fresh[0]?.unitId;
        fresh = fresh.filter((r) => r.unitId === currentUnit);
      }
      const freshLimit = args.limit ?? course.dailyAmount;
      // 单组复习上限（默认 40）：一组队列里到期项（全局+本课）封顶，
      // 超出的到期项留到下一组，不再一组塞满。
      const settings = await loadSettings(ctx);
      const dueBudget = Math.max(1, settings.reviewCap);
      const globalPicked = globalDue.slice(0, dueBudget);
      const courseDuePicked = dueRefs.slice(
        0,
        Math.max(0, dueBudget - globalPicked.length),
      );
      const picked = [
        ...globalPicked.map((r) => ({ ref: r, isNew: false })),
        ...courseDuePicked.map((r) => ({ ref: r, isNew: false })),
        ...fresh.slice(0, freshLimit).map((r) => ({ ref: r, isNew: true })),
      ];
      const sentenceRows = await db.select().from(schema.userSentences);
      const sentenceByKey = new Map(
        sentenceRows.map((r) => [`${r.kind}:${r.itemId}`, r.sentence]),
      );
      const items = [];
      for (const { ref, isNew } of picked) {
        const display = await resolveRefDisplay(ref, maps);
        if (!display) continue;
        const p = progressOf(ref, maps);
        items.push({
          kind: ref.kind,
          itemId: ref.itemId,
          title: display.title,
          ipaUk: display.ipaUk,
          ipaUs: display.ipaUs,
          cefr: display.cefr,
          meaningsZh: display.meaningsZh,
          exampleEn: display.exampleEn,
          exampleZh: display.exampleZh,
          example2En: display.example2En,
          example2Zh: display.example2Zh,
          facet: display.facet,
          note: ref.note,
          unitTitle: ref.unitTitle,
          isNew,
          suggestedDepth:
            p && "depth" in p && typeof p.depth === "string"
              ? p.depth
              : ref.kind === "word"
                ? defaultDepth(display.valueScore)
                : "D2",
          progress: withSentence(
            progressOut(p),
            sentenceByKey.get(`${ref.kind}:${ref.itemId}`),
          ),
          gradePreviews: gradePreviews(srsStateOf(p), display.cefr),
        });
      }
      const dueGlobal =
        [...maps.word.values(), ...maps.chunk.values(), ...maps.pattern.values(), ...maps.custom.values()]
          .filter((p) => isDue(p, dueBefore)).length;
      return {
        courseName: course.name,
        dailyAmount: course.dailyAmount,
        dueInCourse: dueRefs.length,
        dueGlobal,
        items,
      };
    },
  }),


  getCourseToday: defineAction({
    description:
      "今日页课程口径：当前课程今日新词数（与课程队列同一取法：sync 只看当前单元、每日量封顶）、本课到期数、今日已学（本课条目今日五步结算去重，不含测验/手动）、本课未来 30 天到期预测。词库是底座、练习以课程为准，今日数字全部只算本课引用与全局进度的交集。",
    request: z.object({
      courseId: z.string().min(1).max(80),
      localDate,
      tzOffsetMinutes,
    }),
    response: z.object({
      courseId: z.string(),
      courseName: z.string(),
      todayNew: z.number(),
      due: z.number(),
      todayLearned: z.number(),
      forecast30: z.array(
        z.object({
          date: z.string(),
          due: z.number(),
          words: z.number(),
          chunks: z.number(),
          patterns: z.number(),
          custom: z.number(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const course = await getCourseRow(ctx, args.courseId);
      const refs = await courseRefs(ctx, course);
      const maps = await loadProgressMaps(ctx);
      const dueBefore = dueBeforeFor(args.localDate, args.tzOffsetMinutes);
      const summary = summarizeRefs(refs, maps, course.dailyAmount, args.localDate, dueBefore);
      // 今日新词与 getCourseQueue 同一取法，保证任务行数字与点开的队列一致。
      let fresh = refs.filter((r) => {
        const p = progressOf(r, maps);
        return !p || (p.reps === 0 && p.familiarity !== "known");
      });
      if (course.mode === "sync" && fresh.length > 0) {
        const currentUnit = fresh[0]?.unitId;
        fresh = fresh.filter((r) => r.unitId === currentUnit);
      }
      const todayNew = Math.min(course.dailyAmount, fresh.length);
      // 今日已学：本课条目今日五步结算（首学/复习/课程/词块/句型）去重。
      const inCourse = new Set(refs.map((r) => `${r.kind}:${r.itemId}`));
      const db = ctx.db<typeof schema>();
      const logs = await db
        .select()
        .from(schema.reviewLog)
        .where(eq(schema.reviewLog.localDate, args.localDate));
      const learnedToday = new Set<string>();
      for (const log of logs) {
        if (!["learn", "course", "review", "chunk", "pattern"].includes(log.mode)) continue;
        const key = `${log.kind}:${log.itemId}`;
        if (inCourse.has(key)) learnedToday.add(key);
      }
      // 本课 30 天到期预测（今天含逾期，与 getDueDay courseId 同一判定）。
      const tz = args.tzOffsetMinutes ?? 0;
      const seen = new Set<string>();
      const dueRows: { kind: string; dueLocalDate: string }[] = [];
      for (const ref of refs) {
        const key = `${ref.kind}:${ref.itemId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const row = progressOf(ref, maps);
        if (!row || !isScheduled(row) || !row.dueAt) continue;
        dueRows.push({
          kind: ref.kind,
          dueLocalDate: new Date(row.dueAt.getTime() - tz * 60000)
            .toISOString()
            .slice(0, 10),
        });
      }
      const forecast30 = Array.from({ length: 30 }, (_, i) => {
        const date = shiftDate(args.localDate, i);
        const inDay = dueRows.filter((r) =>
          i === 0 ? r.dueLocalDate <= date : r.dueLocalDate === date,
        );
        return {
          date,
          due: inDay.length,
          words: inDay.filter((r) => r.kind === "word").length,
          chunks: inDay.filter((r) => r.kind === "chunk").length,
          patterns: inDay.filter((r) => r.kind === "pattern").length,
          custom: inDay.filter((r) => r.kind === "custom").length,
        };
      });
      return {
        courseId: course.id,
        courseName: course.name,
        todayNew,
        due: summary.due,
        todayLearned: learnedToday.size,
        forecast30,
      };
    },
  }),

  createCustomCourse: defineAction({
    description:
      "新建一门我的课程（可同时把词库详情里的一条加入）：只写课程与引用，不动全局进度。词库详情「加入课程」无现成课程时用。",
    request: z.object({
      name: z.string().trim().min(1).max(60),
      item: z
        .object({
          kind: z.enum(["word", "chunk", "pattern", "custom"]),
          itemId: z.string().min(1).max(80),
        })
        .optional(),
    }),
    response: z.object({ courseId: z.string(), added: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const courseId = `course-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const rows = await db.select().from(schema.courses);
      await db.insert(schema.courses).values({
        id: courseId,
        name: args.name,
        type: "custom",
        builtinKey: null,
        coverColor: "blue",
        coverIcon: "book",
        dailyAmount: 12,
        mode: "quota",
        sortOrder: rows.length + 100,
        archived: 0,
        active: 1,
        createdAt: now,
        updatedAt: now,
      });
      let added = false;
      if (args.item) {
        const unitId = `${courseId}-unit-1`;
        await db.insert(schema.courseUnits).values({
          id: unitId,
          courseId,
          title: "未分组",
          sortOrder: 0,
        });
        await db.insert(schema.courseItems).values({
          courseId,
          unitId,
          kind: args.item.kind,
          itemId: args.item.itemId,
          sortOrder: 0,
        });
        added = true;
      }
      ctx.invalidateQueries();
      return { courseId, added };
    },
  }),

  addItemToCourse: defineAction({
    description:
      "把词库里的一条（单词/词块/句型/自定义）加入一门我的课程：只加引用、去重，不复制词条与进度；内置课程按规则生成不可手动加入。词库详情「加入课程」用。",
    request: z.object({
      courseId: z.string().min(1).max(80),
      kind: z.enum(["word", "chunk", "pattern", "custom"]),
      itemId: z.string().min(1).max(80),
    }),
    response: z.object({
      ok: z.boolean(),
      alreadyIn: z.boolean(),
      courseName: z.string(),
    }),
    async handler(ctx, args) {
      const course = await getCourseRow(ctx, args.courseId);
      if (course.type !== "custom") {
        throw new Error("内置课程按规则生成，请加入我的课程");
      }
      // 校验条目真实存在于底座，避免悬空引用。
      const { wordById, chunkById, patternById } = await dataset();
      const db = ctx.db<typeof schema>();
      const exists =
        args.kind === "word"
          ? wordById.has(Number(args.itemId))
          : args.kind === "chunk"
            ? chunkById.has(args.itemId)
            : args.kind === "pattern"
              ? patternById.has(args.itemId)
              : (await db.select().from(schema.customItems).where(eq(schema.customItems.id, args.itemId))).length > 0;
      if (!exists) throw new Error("词库中没有这一条");
      const items = await db
        .select()
        .from(schema.courseItems)
        .where(eq(schema.courseItems.courseId, course.id));
      if (items.some((i) => i.kind === args.kind && i.itemId === args.itemId)) {
        return { ok: true, alreadyIn: true, courseName: course.name };
      }
      const units = await db
        .select()
        .from(schema.courseUnits)
        .where(eq(schema.courseUnits.courseId, course.id))
        .orderBy(asc(schema.courseUnits.sortOrder));
      let unitId = units[units.length - 1]?.id;
      if (!unitId) {
        unitId = `${course.id}-unit-${Date.now().toString(36)}`;
        await db.insert(schema.courseUnits).values({
          id: unitId,
          courseId: course.id,
          title: "未分组",
          sortOrder: 0,
        });
      }
      await db.insert(schema.courseItems).values({
        courseId: course.id,
        unitId,
        kind: args.kind,
        itemId: args.itemId,
        sortOrder: items.length,
      });
      ctx.invalidateQueries();
      return { ok: true, alreadyIn: false, courseName: course.name };
    },
  }),

  previewCourseImport: defineAction({
    description:
      "导入向导第 2 步解析预览：支持纯词表、# Unit 标题分单元、词行带释义（空格/逗号/制表符）、结构化 JSON。返回总数/匹配基座/未匹配/课内重复/已学过/已在其他课程计数与逐条状态，未匹配带基座候选（词族/近形/词形变化）。",
    request: z.object({ text: z.string().min(1).max(400000) }),
    response: z.object({
      name: z.string(),
      summary: z.object({
        total: z.number(),
        matched: z.number(),
        unmatched: z.number(),
        duplicate: z.number(),
        learned: z.number(),
        inOtherCourses: z.number(),
        units: z.number(),
      }),
      entries: z.array(
        z.object({
          index: z.number(),
          unitTitle: z.string(),
          term: z.string(),
          meaning: z.string(),
          kindHint: z.string(),
          itemIdHint: z.string(),
          status: z.string(),
          matchedKind: z.string().nullable(),
          matchedId: z.string().nullable(),
          matchedTitle: z.string(),
          learned: z.boolean(),
          inOtherCourses: z.number(),
          candidates: z.array(
            z.object({
              id: z.number(),
              word: z.string(),
              cefr: z.string(),
              meaningsZh: z.string(),
            }),
          ),
        }),
      ),
    }),
    async handler(ctx, args) {
      return importPreview(ctx, args.text);
    },
  }),

  commitCourseImport: defineAction({
    description:
      "导入向导确认生成：按逐条决策（自动匹配/跳过/建自定义词条/手动匹配候选）与单元切分（按标题/每 N 条/不分）生成自定义课程，只写引用与新建自定义词条，不动已有进度；返回导入报告与可撤销的批次 id。",
    request: z.object({
      name: z.string().trim().min(1).max(60),
      coverColor: z.string().max(20).default("blue"),
      coverIcon: z.string().max(20).default("book"),
      dailyAmount: z.number().int().min(1).max(200).default(12),
      mode: z.enum(["sync", "quota"]).default("quota"),
      unitMode: z.enum(["headings", "everyN", "none"]).default("headings"),
      unitSize: z.number().int().min(1).max(200).default(20),
      setCurrent: z.boolean().default(true),
      decisions: z
        .array(
          z.object({
            term: z.string().min(1).max(200),
            meaning: z.string().max(500).default(""),
            unitTitle: z.string().max(120).default(""),
            action: z.enum(["auto", "skip", "custom", "match"]),
            matchKind: z.string().max(20).optional(),
            matchId: z.string().max(80).optional(),
            ipaUk: z.string().max(80).optional(),
            exampleEn: z.string().max(500).optional(),
            exampleZh: z.string().max(500).optional(),
          }),
        )
        .min(1)
        .max(8000),
    }),
    response: z.object({
      courseId: z.string(),
      batchId: z.string(),
      report: z.object({
        total: z.number(),
        imported: z.number(),
        matched: z.number(),
        createdCustom: z.number(),
        reusedCustom: z.number(),
        skipped: z.number(),
        units: z.number(),
      }),
    }),
    async handler(ctx, args) {
      const result = await importCommit(ctx, args);
      ctx.invalidateQueries();
      return result;
    },
  }),

  undoCourseImport: defineAction({
    description:
      "撤销一次导入：删除该课程与引用；本次新建的自定义词条若未被其他课程引用且没有学习进度一并删除，已有进度保留。全局进度不动。",
    request: z.object({ batchId: z.string().min(1).max(80) }),
    response: z.object({
      ok: z.boolean(),
      removedCustom: z.number(),
      keptCustom: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const batches = await db
        .select()
        .from(schema.importBatches)
        .where(eq(schema.importBatches.id, args.batchId));
      const batch = batches[0];
      if (!batch) throw new Error("没有这个导入批次");
      if (batch.undone !== 0) throw new Error("这次导入已经撤销过了");
      const createdIds = JSON.parse(batch.createdCustomIdsJson) as string[];
      await db.batch([
        db.delete(schema.courseItems).where(eq(schema.courseItems.courseId, batch.courseId)),
        db.delete(schema.courseUnits).where(eq(schema.courseUnits.courseId, batch.courseId)),
        db.delete(schema.courses).where(eq(schema.courses.id, batch.courseId)),
      ]);
      const settings = await loadSettings(ctx);
      if (settings.currentCourseId === batch.courseId) {
        await db
          .update(schema.settings)
          .set({ currentCourseId: null, updatedAt: new Date() })
          .where(eq(schema.settings.id, 1));
      }
      let removedCustom = 0;
      let keptCustom = 0;
      const remainingRefs = await db.select().from(schema.courseItems);
      for (const customId of createdIds) {
        const referenced = remainingRefs.some(
          (r) => r.kind === "custom" && r.itemId === customId,
        );
        const progress = (
          await db
            .select()
            .from(schema.customProgress)
            .where(eq(schema.customProgress.customId, customId))
        )[0];
        if (!referenced && (!progress || progress.reps === 0)) {
          await db.delete(schema.customProgress).where(eq(schema.customProgress.customId, customId));
          await db.delete(schema.customItems).where(eq(schema.customItems.id, customId));
          removedCustom += 1;
        } else {
          keptCustom += 1;
        }
      }
      await db
        .update(schema.importBatches)
        .set({ undone: 1 })
        .where(eq(schema.importBatches.id, batch.id));
      ctx.invalidateQueries();
      return { ok: true, removedCustom, keptCustom };
    },
  }),

  exportCourse: defineAction({
    description:
      "导出课程为 JSON：只含引用（kind+条目+单元顺序）与自定义词条内容，不含个人进度；导出文件可直接再导入得到同构课程。",
    request: z.object({ courseId: z.string().min(1).max(80) }),
    response: z.object({ filename: z.string(), json: z.string() }),
    async handler(ctx, args) {
      const course = await getCourseRow(ctx, args.courseId);
      const refs = await courseRefs(ctx, course);
      const maps = await loadProgressMaps(ctx);
      const units: { title: string; items: Record<string, string>[] }[] = [];
      const byUnit = new Map<string, (typeof units)[number]>();
      for (const ref of refs) {
        let unit = byUnit.get(ref.unitId);
        if (!unit) {
          unit = { title: ref.unitTitle, items: [] };
          byUnit.set(ref.unitId, unit);
          units.push(unit);
        }
        const display = await resolveRefDisplay(ref, maps);
        if (!display) continue;
        const item: Record<string, string> = {
          kind: ref.kind,
          itemId: ref.itemId,
          term: display.title,
        };
        if (ref.kind === "custom") {
          const custom = maps.customItems.get(ref.itemId);
          if (custom) {
            item.meaning = custom.meaningsZh;
            if (custom.ipaUk) item.ipaUk = custom.ipaUk;
            if (custom.exampleEn) item.exampleEn = custom.exampleEn;
            if (custom.exampleZh) item.exampleZh = custom.exampleZh;
          }
        } else if (ref.meaningOverride) {
          item.meaning = ref.meaningOverride;
        }
        unit.items.push(item);
      }
      const payload = {
        app: "ying-yu-dan-ci-xue-xi-ying-yong",
        kind: "course",
        version: 1,
        name: course.name,
        units,
      };
      return {
        filename: `course-${course.id}.json`,
        json: JSON.stringify(payload, null, 2),
      };
    },
  }),

} satisfies ActionsModule;
