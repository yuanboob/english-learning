import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

// The 11,000-word / 1,100-chunk / 400-pattern （搭配 300 + 语法 100) libraries
// ship as a built-in dataset (server/src/data.ts). These tables hold only
// the learner's own state.

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  // 每日量真值在课程（courses.daily_amount）。dailyNew/chunkDaily/
  // patternDaily 是旧全局字段，只保留兼容旧备份导入与内置课首次
  // 建行时的初始每日量，不再是真值（迁移 0018 起界面不再编辑）。
  dailyNew: integer("daily_new").notNull().default(12),
  dailyMinutes: integer("daily_minutes").notNull().default(45),
  // 单组复习上限：一次复习组最多取多少到期项。默认 40（迁移 0018
  // 把旧默认 80 调为 40，自定义值不动）。
  reviewCap: integer("review_cap").notNull().default(40),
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
  // 当前课程 id（courses.id；null = 默认内置队列课）。Column added in 0015.
  currentCourseId: text("current_course_id"),
  // 五步闭环强度偏好：auto 按价值分 D1/D2/D3，或固定档位。Column added in 0016.
  learningIntensity: text("learning_intensity", {
    enum: ["auto", "D1", "D2", "D3"],
  })
    .notNull()
    .default("auto"),
  // 读步开关：0 时 D2/D3 自动跳过读步且不计跳步惩罚。Column added in 0016.
  readStepEnabled: integer("read_step_enabled").notNull().default(1),
  // 学步自动朗读开关：进入学步（新词）或展开（到期词）时自动读一遍整词，
  // 默认开。Column added in 0017.
  autoReadEnabled: integer("auto_read_enabled").notNull().default(1),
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
  kind: text("kind", { enum: ["word", "chunk", "pattern", "custom", "knowledge"] }).notNull(),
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
  kind: text("kind", { enum: ["word", "chunk", "pattern", "custom"] }).notNull(),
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


// ---------- 课程区（第 1.5 批）：词库是基座，课程只是有序引用 ----------
// 内置课程由规则生成引用清单（builtinKey），自定义课程的引用落在
// course_units/course_items。进度永远只有全局一份：课程进度 =
// 引用与全局 progress 的交集实时计算，同词多课只学一次。

export const courses = sqliteTable("courses", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  type: text("type", { enum: ["builtin", "custom"] }).notNull().default("custom"),
  // 内置课规则键（cefr-A1 / goal-备考 / chunks / patterns-collocation …）；
  // 自定义课为 null，引用在 course_items。
  builtinKey: text("builtin_key"),
  coverColor: text("cover_color").notNull().default("blue"),
  coverIcon: text("cover_icon").notNull().default("book"),
  dailyAmount: integer("daily_amount").notNull().default(12),
  mode: text("mode", { enum: ["sync", "quota"] }).notNull().default("quota"),
  sortOrder: integer("sort_order").notNull().default(0),
  archived: integer("archived").notNull().default(0),
  // 在学标记：今日页负荷汇总只算在学课程。
  active: integer("active").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const courseUnits = sqliteTable("course_units", {
  id: text("id").primaryKey(),
  courseId: text("course_id").notNull(),
  title: text("title").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const courseItems = sqliteTable("course_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  courseId: text("course_id").notNull(),
  unitId: text("unit_id"),
  kind: text("kind", { enum: ["word", "chunk", "pattern", "custom"] }).notNull(),
  itemId: text("item_id").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  // 课内备注 / 释义覆盖，只在本课显示，绝不回写基座。
  note: text("note"),
  meaningOverride: text("meaning_override"),
});

// 基座扩展：导入时基座没有、经用户确认建的自定义词条。
export const customItems = sqliteTable("custom_items", {
  id: text("id").primaryKey(),
  word: text("word").notNull(),
  ipaUk: text("ipa_uk").notNull().default(""),
  ipaUs: text("ipa_us").notNull().default(""),
  meaningsZh: text("meanings_zh").notNull().default(""),
  exampleEn: text("example_en").notNull().default(""),
  exampleZh: text("example_zh").notNull().default(""),
  sourceCourseId: text("source_course_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// 自定义词条进度：与单词/词块/句型同构的生熟模型，kind=custom 进日志。
export const customProgress = sqliteTable("custom_progress", {
  customId: text("custom_id").primaryKey(),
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
  scheduleVersion: integer("schedule_version").notNull().default(0),
  firstLearnedAt: integer("first_learned_at", { mode: "timestamp_ms" }),
  lastReviewedAt: integer("last_reviewed_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// 导入批次：记录本次导入建了什么，支持整批撤销（删课程引用与
// 本次新建且未被其他课程引用的自定义词条，不动已有进度）。
export const importBatches = sqliteTable("import_batches", {
  id: text("id").primaryKey(),
  courseId: text("course_id").notNull(),
  summaryJson: text("summary_json").notNull().default("{}"),
  createdCustomIdsJson: text("created_custom_ids_json").notNull().default("[]"),
  undone: integer("undone").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// 学习/复习/测验会话持久化：队列快照 + 位置 + 已答，刷新可续。
export const sessionState = sqliteTable("session_state", {
  key: text("key").primaryKey(),
  stateJson: text("state_json").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
