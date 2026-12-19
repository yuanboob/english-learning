import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

// The 11,000-word / 1,100-chunk / 400-pattern （搭配 300 + 语法 100) libraries
// ship as a built-in dataset (server/src/data.ts). These tables hold only
// the learner's own state.

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  dailyNew: integer("daily_new").notNull().default(12),
  dailyMinutes: integer("daily_minutes").notNull().default(45),
  reviewCap: integer("review_cap").notNull().default(80),
  chunkDaily: integer("chunk_daily").notNull().default(5),
  // 每日句型练习条数。Column added in 0008_pattern_progress.
  patternDaily: integer("pattern_daily").notNull().default(5),
  startCefr: text("start_cefr").notNull().default("A1"),
  goalProfile: text("goal_profile").notNull().default("未定"),
  // 主攻口音：en-GB 英音 / en-US 美音。Column added in 0004_settings_accent;
  // drives card highlighting and the default TTS voice for examples.
  accent: text("accent", { enum: ["en-GB", "en-US"] })
    .notNull()
    .default("en-GB"),
  // 自然拼读拆分层开关：1 开（默认）/ 0 关。Column added in
  // 0007_settings_phonics_toggle; off restores the plain headword.
  phonicsEnabled: integer("phonics_enabled").notNull().default(1),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const wordProgress = sqliteTable("word_progress", {
  wordId: integer("word_id").primaryKey(),
  status: text("status", { enum: ["learning", "review", "mastered", "known"] })
    .notNull()
    .default("learning"),
  depth: text("depth", { enum: ["D1", "D2", "D3"] }).notNull().default("D2"),
  ease: real("ease").notNull().default(2.5),
  intervalDays: real("interval_days").notNull().default(0),
  reps: integer("reps").notNull().default(0),
  lapses: integer("lapses").notNull().default(0),
  correctCount: integer("correct_count").notNull().default(0),
  wrongCount: integer("wrong_count").notNull().default(0),
  starred: integer("starred").notNull().default(0),
  // Unified familiarity: "new" = 生词本， "known" = 熟词本， null = 未定/普通待学.
  // Grading and manual marking write this same field; starred mirrors
  // familiarity === "new" for backward compatibility.
  familiarity: text("familiarity", { enum: ["new", "known"] }),
  // Confidence tier tied to the last decision: low（不认识）/ midLow（不确定·手动生词）
  // / midHigh（认识）/ high（太熟了）. Null on legacy rows; derived on read.
  confidence: text("confidence", { enum: ["low", "midLow", "midHigh", "high"] }),
  dueAt: integer("due_at", { mode: "timestamp_ms" }),
  // 0 = pre-P1 schedule (may be legacy), 1 = written by current model.
  scheduleVersion: integer("schedule_version").notNull().default(0),
  firstLearnedAt: integer("first_learned_at", { mode: "timestamp_ms" }),
  lastReviewedAt: integer("last_reviewed_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const chunkProgress = sqliteTable("chunk_progress", {
  chunkId: text("chunk_id").primaryKey(),
  status: text("status", { enum: ["learning", "review", "mastered", "known"] })
    .notNull()
    .default("learning"),
  ease: real("ease").notNull().default(2.5),
  intervalDays: real("interval_days").notNull().default(0),
  reps: integer("reps").notNull().default(0),
  lapses: integer("lapses").notNull().default(0),
  correctCount: integer("correct_count").notNull().default(0),
  wrongCount: integer("wrong_count").notNull().default(0),
  starred: integer("starred").notNull().default(0),
  familiarity: text("familiarity", { enum: ["new", "known"] }),
  confidence: text("confidence", { enum: ["low", "midLow", "midHigh", "high"] }),
  dueAt: integer("due_at", { mode: "timestamp_ms" }),
  // 0 = pre-P1 schedule (may be legacy), 1 = written by current model.
  scheduleVersion: integer("schedule_version").notNull().default(0),
  firstLearnedAt: integer("first_learned_at", { mode: "timestamp_ms" }),
  lastReviewedAt: integer("last_reviewed_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Patterns （搭配句型 300 + 语法句型 100, one table) share the exact
// familiarity/confidence model with words and chunks （生词本/熟词本，
// four grades, same check intervals). Migration 0009 moved the 300
// collocations' progress here from chunk_progress.
export const patternProgress = sqliteTable("pattern_progress", {
  patternId: text("pattern_id").primaryKey(),
  status: text("status", { enum: ["learning", "review", "mastered", "known"] })
    .notNull()
    .default("learning"),
  ease: real("ease").notNull().default(2.5),
  intervalDays: real("interval_days").notNull().default(0),
  reps: integer("reps").notNull().default(0),
  lapses: integer("lapses").notNull().default(0),
  correctCount: integer("correct_count").notNull().default(0),
  wrongCount: integer("wrong_count").notNull().default(0),
  starred: integer("starred").notNull().default(0),
  familiarity: text("familiarity", { enum: ["new", "known"] }),
  confidence: text("confidence", { enum: ["low", "midLow", "midHigh", "high"] }),
  dueAt: integer("due_at", { mode: "timestamp_ms" }),
  // 0 = pre-P1 schedule (may be legacy), 1 = written by current model.
  scheduleVersion: integer("schedule_version").notNull().default(0),
  firstLearnedAt: integer("first_learned_at", { mode: "timestamp_ms" }),
  lastReviewedAt: integer("last_reviewed_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const reviewLog = sqliteTable("review_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: ["word", "chunk", "pattern", "knowledge"] }).notNull(),
  itemId: text("item_id").notNull(),
  mode: text("mode").notNull(),
  grade: text("grade").notNull(),
  correct: integer("correct").notNull().default(0),
  responseMs: integer("response_ms"),
  // Interval/confidence before and after this decision, for per-tier
  // check pass-rate stats (e.g. the 30-day 熟词本 check).
  prevIntervalDays: real("prev_interval_days"),
  intervalDays: real("interval_days"),
  prevConfidence: text("prev_confidence"),
  confidence: text("confidence"),
  prevStateJson: text("prev_state_json"),
  // Semantic event: first 首学 / check 正式抽查 / requeue 同组巩固 /
  // practice 提前练习 / manual 手动流转 / quiz 测验 / diagnostic 诊断.
  // Null on legacy rows; stats infer formal checks for those.
  eventType: text("event_type"),
  prevDueAt: integer("prev_due_at", { mode: "timestamp_ms" }),
  localDate: text("local_date").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const diagnosticResults = sqliteTable("diagnostic_results", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  takenLocalDate: text("taken_local_date").notNull(),
  total: integer("total").notNull(),
  correct: integer("correct").notNull(),
  estimatedKnown: integer("estimated_known").notNull(),
  suggestedStart: text("suggested_start").notNull(),
  perLevelJson: text("per_level_json").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const diagnosticState = sqliteTable("diagnostic_state", {
  id: integer("id").primaryKey(),
  answersJson: text("answers_json").notNull().default("[]"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// The learner's own sentence for a word/chunk/pattern, saved at grading
// time and echoed back at the next check (after reveal).
export const userSentences = sqliteTable("user_sentences", {
  kind: text("kind", { enum: ["word", "chunk", "pattern"] }).notNull(),
  itemId: text("item_id").notNull(),
  sentence: text("sentence").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Elastic 180-day reference plan: course_state records only an optional
// start date (no day locking, no make-up debt). course_lessons is the
// legacy day-lesson table kept for provenance; live module status lives
// in module_progress below. Curriculum content is static client data
// (client/src/modules-data.ts); only progress is stored.
export const courseState = sqliteTable("course_state", {
  id: integer("id").primaryKey(),
  startedLocalDate: text("started_local_date").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const courseLessons = sqliteTable("course_lessons", {
  day: integer("day").primaryKey(),
  status: text("status", { enum: ["completed", "skipped", "pending"] })
    .notNull()
    .default("pending"),
  // JSON array of checked self-check item indices for this lesson.
  selfCheckJson: text("self_check_json").notNull().default("[]"),
  completedLocalDate: text("completed_local_date"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const diagnosticChunkResults = sqliteTable("diagnostic_chunk_results", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  takenLocalDate: text("taken_local_date").notNull(),
  can: integer("can").notNull(),
  total: integer("total").notNull(),
  suggestedChunkDaily: integer("suggested_chunk_daily").notNull(),
  answersJson: text("answers_json").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Knowledge columns （拼读 13 课 / 句法 30 项）: standalone modules, any
// order, no day/week gating. Status is lightweight only: unseen -> seen
// (lesson opened) -> practiced (drill words read or practice launched);
// no manual check-in. Migration 0012 carried legacy course-lesson rows
// in; 0013 mapped completed->practiced, skipped/partial->seen,
// pending->unseen, preserving every row. self_check_json is a legacy
// column kept for provenance, no longer read or written.
export const moduleProgress = sqliteTable("module_progress", {
  moduleId: text("module_id").primaryKey(),
  status: text("status", { enum: ["practiced", "seen", "unseen"] })
    .notNull()
    .default("unseen"),
  selfCheckJson: text("self_check_json").notNull().default("[]"),
  // First practiced local date (legacy column name).
  completedLocalDate: text("completed_local_date"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
