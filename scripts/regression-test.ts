#!/usr/bin/env bun
/**
 * 记账不变量回归测试（治理批）。构建前可跑：bun run test
 *
 * 全部用例跑在内存 SQLite 上（按序执行 drizzle 全部迁移），通过
 * 真实 action handler + 纯函数验证，不碰用户数据、不联网。
 * 覆盖：已学口径、到期判定、今日已学、课程进度交集（同词多课
 * 只算一次）、负荷联动（复习日/过载减量/恢复）、周复盘计数、
 * 错误日志分层与每日 3 条、主动点亮、导入/恢复撤销、评分撤销、
 * 题面答案字段、备份覆盖门禁、条目类型回填、索引、旧入口零调用、
 * hooks 静态审计、治理修复（备考唯一在学/弃用下线/session 跨天）。\n * 任一失败退出码非 0。
 *
 * 答案字段口径：诊断/阶段评估/短文主旨服务端判分，题面不含答案
 * 字段（硬断言）；选步/测验/错误重做为客户端即时判分（满长自动判、
 * 先写后揭晓），payload 含判分字段但界面作答前不渲染——测试把这
 * 一例外显式钉住（一致性断言），改判分方式时必须同步改这里与
 * README/DATA-PLAN 的说明。
 */
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { getTableName, is } from "drizzle-orm";
import { SQLiteTable } from "drizzle-orm/sqlite-core";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { Actions } from "../server/src/actions";
import * as schema from "../server/src/schema";
import {
  applyGrade, confidenceOf, dailyAllowance, dueBeforeFor, familiarityForGrade,
  gradePreviews, isDue, isLegacySchedule, isOverdue, isScheduled, shiftDate,
  streakFrom, type AnyProgressRow, type SrsState,
} from "../server/src/core";
import { isLearned, isUnlearned, summarizeRefs, type ProgressMaps } from "../server/src/courses";
import { layerFor, lemmaCandidates, textUsesItem } from "../server/src/p0";
import { classifyCustomItem } from "../server/src/item-types";
import {
  detectSkillChain, oneLineHint, scaffoldLevel,
} from "../server/src/skill-flow";
import { TABLE_REGISTRY, backupCoverageMatrix } from "../server/src/backup";
import { dataset } from "../server/src/dataset";
import { PRESET_COURSES } from "../server/src/preset-courses";
import { BOOK_COURSES } from "../server/src/book-courses";
import { ROOTS_UNITS } from "../server/src/roots-course";
import {
  CONCEPTS, DELETION_CANDIDATES, GUESS_LADDER, registrySections,
  validateConcepts,
} from "../server/src/concepts";

const ROOT = join(import.meta.dir, "..");
const TODAY = "2026-12-21"; // 周一
const TZ = -480; // UTC+8 的 getTimezoneOffset

let passed = 0;
let failed = 0;
const failures: string[] = [];
let currentGroup = "";
function group(name: string) {
  currentGroup = name;
  console.log(`\n## ${name}`);
}
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    passed += 1;
  } else {
    failed += 1;
    failures.push(`${currentGroup} / ${name}${detail ? ` — ${detail}` : ""}`);
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}
function eq<T>(name: string, actual: T, expected: T) {
  check(name, Object.is(actual, expected), `期望 ${String(expected)}，实际 ${String(actual)}`);
}

// ---------- 内存库 + 假 ctx ----------
const migrationFiles = readdirSync(join(ROOT, "drizzle"))
  .filter((f) => f.endsWith(".sql"))
  .sort();
function applyMigrations(sqlite: Database, upto?: string) {
  for (const f of migrationFiles) {
    if (upto && f > upto) continue;
    const sql = readFileSync(join(ROOT, "drizzle", f), "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) sqlite.exec(stmt);
    }
  }
}

interface TestEnv {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ctx: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any;
  sqlite: Database;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  call: (name: string, args?: Record<string, unknown>) => Promise<any>;
}

function makeEnv(upto?: string): TestEnv {
  const sqlite = new Database(":memory:");
  applyMigrations(sqlite, upto);
  const rawDb = drizzle(sqlite, { schema });
  // ctx.db 契约含 batch；bun-sqlite drizzle 无 batch，测试侧补齐语义。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = new Proxy(rawDb, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return async (stmts: any[]) => {
          const out = [];
          for (const s of stmts) out.push(await s);
          return out;
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  const ctx = {
    db: () => db,
    invalidateQueries: () => {},
    slug: "regression-test",
    invocationId: "test",
    spaceDir: ROOT,
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const action = (Actions as Record<string, any>)[name];
    if (!action) throw new Error(`动作不存在: ${name}`);
    const parsed = action.request.parse(args);
    const result = await action.handler(ctx, parsed);
    return action.response.parse(result);
  };
  return { ctx, db, sqlite, call };
}

function progressRow(partial: Partial<AnyProgressRow>): AnyProgressRow {
  return {
    status: "review", ease: 2.5, intervalDays: 30, reps: 1, lapses: 0,
    correctCount: 1, wrongCount: 0, starred: 0, familiarity: "known",
    confidence: "midHigh", dueAt: null, scheduleVersion: 1,
    firstLearnedAt: null, lastReviewedAt: null, updatedAt: new Date(),
    ...partial,
  } as AnyProgressRow;
}

const { words } = await dataset();
const simpleWords = words.filter((w) => /^[a-z]{4,8}$/.test(w.word));
const W = (i: number) => simpleWords[i] as (typeof words)[number];

// ---------- 1. 调度纯函数（表驱动） ----------
group("调度间隔 applyGrade");
{
  const now = new Date("2026-12-21T04:00:00Z");
  const base: SrsState = { ease: 2.5, intervalDays: 0, reps: 0, lapses: 0, wrongCount: 0 };
  const old: SrsState = { ease: 2.5, intervalDays: 30, reps: 3, lapses: 0, wrongCount: 0 };
  const cases: [string, SrsState, "again" | "hard" | "good" | "easy", number | null, string | undefined, number][] = [
    ["新词忘了", base, "again", null, undefined, 3],
    ["新词忘了快答封顶3", base, "again", 2000, undefined, 3],
    ["旧词首错忘了", old, "again", null, undefined, 3],
    ["旧词首错快答封顶3", old, "again", 2000, undefined, 3],
    ["旧词首错慢答", old, "again", 40000, undefined, 2],
    ["有失败史忘了", { ...old, lapses: 1 }, "again", null, undefined, 2],
    ["有失败史慢答", { ...old, lapses: 1 }, "again", 40000, undefined, 1],
    ["屡错慢答C1保底1", { ...old, lapses: 2, wrongCount: 3 }, "again", 40000, "C1", 1],
    ["模糊快答", old, "hard", 2000, undefined, 5],
    ["模糊中速", old, "hard", null, undefined, 4],
    ["模糊慢答", old, "hard", 40000, undefined, 3],
    ["模糊有失败史", { ...old, lapses: 1 }, "hard", null, undefined, 3],
    ["记得首档30", base, "good", null, undefined, 30],
    ["记得30→60", { ...old, intervalDays: 30 }, "good", null, undefined, 60],
    ["记得60→90", { ...old, intervalDays: 60 }, "good", null, undefined, 90],
    ["记得90→135", { ...old, intervalDays: 90 }, "good", null, undefined, 135],
    ["记得封顶180", { ...old, intervalDays: 180 }, "good", null, undefined, 180],
    ["秒懂首档60", base, "easy", null, undefined, 60],
    ["秒懂60→120", { ...old, intervalDays: 60 }, "easy", null, undefined, 120],
    ["秒懂120→180", { ...old, intervalDays: 120 }, "easy", null, undefined, 180],
    ["秒懂封顶180", { ...old, intervalDays: 180 }, "easy", null, undefined, 180],
  ];
  for (const [name, prev, grade, ms, cefr, want] of cases) {
    eq(name, applyGrade({ ...prev }, grade, now, ms, cefr).intervalDays, want);
  }
  eq("忘了进生词本", familiarityForGrade("again"), "new");
  eq("模糊进生词本", familiarityForGrade("hard"), "new");
  eq("记得进熟词本", familiarityForGrade("good"), "known");
  eq("秒懂进熟词本", familiarityForGrade("easy"), "known");
  // 预览与实际同源
  for (const p of gradePreviews(old)) {
    eq(
      `预览一致 ${p.grade}`,
      p.intervalDays,
      applyGrade({ ...old }, p.grade as "again", now, null).intervalDays,
    );
  }
  // 旧行置信推导
  eq("旧行生词learning→low", confidenceOf(progressRow({ confidence: null, familiarity: "new", status: "learning" })), "low");
  eq("旧行生词review→midLow", confidenceOf(progressRow({ confidence: null, familiarity: "new", status: "review" })), "midLow");
  eq("旧行熟词review→midHigh", confidenceOf(progressRow({ confidence: null, familiarity: "known", status: "review" })), "midHigh");
  eq("旧行熟词mastered→high", confidenceOf(progressRow({ confidence: null, familiarity: "known", status: "mastered" })), "high");
  eq("无行置信null", confidenceOf(null), null);
  // 旧排期识别
  check("新模型行非旧排期", !isLegacySchedule(progressRow({ scheduleVersion: 1, intervalDays: 7 })));
  check("旧行间隔不合档=旧排期", isLegacySchedule(progressRow({ scheduleVersion: 0, intervalDays: 7, dueAt: now })));
  check("旧行合档非旧排期", !isLegacySchedule(progressRow({ scheduleVersion: 0, intervalDays: 30, dueAt: now })));
}

// ---------- 2. 到期判定 + 已学口径 ----------
group("到期判定与已学口径");
{
  const dueBefore = dueBeforeFor(TODAY, TZ); // 明天 00:00 CST = 今天 16:00 UTC
  const at = (iso: string) => new Date(iso);
  const cases: [string, AnyProgressRow | null, boolean, boolean][] = [
    // [名称, 行, isDue, isOverdue]
    ["昨日到期", progressRow({ dueAt: at("2026-12-20T04:00:00Z") }), true, true],
    ["今日上午到期", progressRow({ dueAt: at("2026-12-21T02:00:00Z") }), true, false],
    ["今日深夜到期", progressRow({ dueAt: at("2026-12-21T15:59:00Z") }), true, false],
    ["明日零点后到期", progressRow({ dueAt: at("2026-12-21T16:30:00Z") }), false, false],
    ["熟词本待确认 reps0", progressRow({ reps: 0, familiarity: "known", dueAt: at("2026-12-20T04:00:00Z") }), true, true],
    ["生词标记 reps0 不进到期", progressRow({ reps: 0, familiarity: "new", status: "learning", dueAt: at("2026-12-20T04:00:00Z") }), false, false],
    ["status known 不到期", progressRow({ status: "known", reps: 5, dueAt: at("2026-12-20T04:00:00Z") }), false, false],
    ["仅收藏无排期", progressRow({ reps: 0, familiarity: null, confidence: null, starred: 1, dueAt: null }), false, false],
    ["无行", null, false, false],
  ];
  for (const [name, row, wantDue, wantOverdue] of cases) {
    eq(`${name} isDue`, isDue(row, dueBefore), wantDue);
    eq(`${name} isOverdue`, isOverdue(row, TODAY, TZ), wantOverdue);
  }
  check("边界 dueAt==dueBefore 不算到期", !isDue(progressRow({ dueAt: dueBefore }), dueBefore));
  check("isScheduled 熟词本 reps0", isScheduled(progressRow({ reps: 0, familiarity: "known", dueAt: at("2026-12-25T00:00:00Z") })));
  // 已学口径：reps>0 或熟词本
  eq("已学 reps>0", isLearned(progressRow({ reps: 1, familiarity: "new" })), true);
  eq("已学 熟词本 reps0", isLearned(progressRow({ reps: 0, familiarity: "known" })), true);
  eq("未学 生词标记 reps0", isLearned(progressRow({ reps: 0, familiarity: "new" })), false);
  eq("未学 仅收藏", isLearned(progressRow({ reps: 0, familiarity: null, starred: 1 })), false);
  eq("未学 无行", isLearned(undefined), false);
  eq("isUnlearned 与 isLearned 互补", isUnlearned(progressRow({ reps: 0, familiarity: "new" })), true);
  // 日期工具
  eq("shiftDate 跨月", shiftDate("2026-12-31", 1), "2027-01-01");
  eq("streak 含今日", streakFrom(new Set(["2026-12-19", "2026-12-20", "2026-12-21"]), TODAY), 3);
  eq("streak 今日未学从昨日算", streakFrom(new Set(["2026-12-19", "2026-12-20"]), TODAY), 2);
  eq("streak 断档", streakFrom(new Set(["2026-12-18"]), TODAY), 0);
}

// ---------- 3. 每日配额 ----------
group("每日配额 dailyAllowance");
{
  const cases: [string, Parameters<typeof dailyAllowance>, { dueCap: number; freshAllowance: number }][] = [
    ["全新一天", [12, 0, 0, false], { dueCap: 0, freshAllowance: 12 }],
    ["已学5到期3", [12, 5, 3, false], { dueCap: 3, freshAllowance: 4 }],
    ["到期超额新词0", [12, 0, 20, false], { dueCap: 20, freshAllowance: 0 }],
    ["加练一组", [12, 12, 2, true], { dueCap: 2, freshAllowance: 12 }],
    ["每日0只复习", [0, 0, 3, false], { dueCap: 3, freshAllowance: 0 }],
    ["显式limit封顶", [12, 0, 20, false, 10], { dueCap: 10, freshAllowance: 0 }],
    ["显式limit留新词", [12, 0, 3, false, 10], { dueCap: 10, freshAllowance: 7 }],
  ];
  for (const [name, args, want] of cases) {
    const got = dailyAllowance(...args);
    eq(`${name} dueCap`, got.dueCap, want.dueCap);
    eq(`${name} fresh`, got.freshAllowance, want.freshAllowance);
  }
}

// ---------- 4. 条目类型分类（表驱动） ----------
group("条目类型 classifyCustomItem");
{
  const cases: [string, string, string, string | null][] = [
    // [标题, 单元, itemType, taskType]
    ["affect 与 effect", "", "task", "confusable"],
    ["词根 cred", "", "root", "morphology"],
    ["词族树 act", "", "task", "morphology"], // 三面孔：词族树是判分任务不是查阅卡
    ["学术前缀 inter-", "", "rule", "morphology"],
    ["猜词拆解 international", "", "task", "morphology"],
    ["ai / ay", "", "task", "phonics"], // 判型任务，规则讲授在拼读专栏查
    ["a / an", "", "rule", null],
    ["un-", "", "rule", null],
    ["-tion", "", "rule", null],
    ["have / has", "", "rule", null],
    ["It is important to...", "", "frame", null],
    ["look forward to", "", "frame", null],
    ["serendipity", "", "word", null],
    ["闭音节短元音", "", "task", "phonics"],
    ["伪词判型训练", "", "task", "phonics"],
    ["用新词造句", "", "task", "writing"],
    ["长句拆解：找主干", "", "task", "longSentence"],
    ["影子跟读30秒", "", "task", "shadowing"],
    ["话题：我的家乡", "", "task", "speaking"],
    ["1分钟观点表达", "", "task", "speaking"],
    ["PEEL 段落写作", "", "task", "writing"],
    ["精听训练", "", "task", "listening"],
    ["每日复盘清单", "", "task", "generic"],
    ["自由产出", "Unit 3 写作输出", "task", "writing"],
    ["自由产出", "Unit 3 综合", "task", "generic"],
  ];
  for (const [title, unit, itemType, taskType] of cases) {
    const got = classifyCustomItem(title, unit);
    eq(`「${title}」itemType`, got.itemType, itemType);
    eq(`「${title}」taskType`, got.taskType, taskType);
  }
  // 主动词文本匹配
  check("屈折还原 went→go", lemmaCandidates("went").includes("go"));
  check("屈折还原 studies→study", lemmaCandidates("studies").includes("study"));
  check("文本用到词块", textUsesItem("I depend on my friend.", "depend on"));
  check("文本没用到词块", !textUsesItem("I like my friend.", "depend on"));
  // 错误分层
  eq("拼写 C 层", layerFor("spelling", "word"), "C");
  eq("句型 A 层", layerFor("cloze", "pattern"), "A");
  eq("搭配 B 层", layerFor("chunk", "chunk"), "B");
  eq("未知归 B 层", layerFor("whatever", "word"), "B");
}

// ---------- 5. 评分记账 + 撤销 + 收藏独立 + 主动点亮 ----------
group("评分记账与撤销");
{
  const env = makeEnv();
  const w1 = W(10);
  const g1 = await env.call("gradeItem", {
    kind: "word", id: String(w1.id), grade: "again", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("忘了进生词本", g1.progress.familiarity, "new");
  eq("忘了低置信", g1.progress.confidence, "low");
  check("忘了间隔1-3天", g1.progress.intervalDays >= 1 && g1.progress.intervalDays <= 3);
  let log = await env.db.select().from(schema.reviewLog);
  eq("首学事件 first", log[0].eventType, "first");
  // 未到期再评记得 = 提前练习，进熟词本 30 天
  const g2 = await env.call("gradeItem", {
    kind: "word", id: String(w1.id), grade: "good", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("记得进熟词本", g2.progress.familiarity, "known");
  eq("记得间隔30", g2.progress.intervalDays, 30);
  log = await env.db.select().from(schema.reviewLog);
  eq("未到期再评 practice", log[1].eventType, "practice");
  // 模拟到期后正式抽查评模糊 → 回生词本
  await env.db.update(schema.wordProgress)
    .set({ dueAt: new Date("2026-12-20T04:00:00Z") });
  const g3 = await env.call("gradeItem", {
    kind: "word", id: String(w1.id), grade: "hard", mode: "review",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("抽查模糊回生词本", g3.progress.familiarity, "new");
  check("模糊间隔3-5天", g3.progress.intervalDays >= 3 && g3.progress.intervalDays <= 5);
  log = await env.db.select().from(schema.reviewLog);
  eq("到期评 check", log[2].eventType, "check");
  // 撤销抽查评分 → 恢复熟词本 30 天，日志删一条
  await env.call("undoGrade", { logId: g3.logId });
  let rows = await env.db.select().from(schema.wordProgress);
  eq("撤销后回熟词本", rows[0].familiarity, "known");
  eq("撤销后间隔30", rows[0].intervalDays, 30);
  eq("撤销后日志2条", (await env.db.select().from(schema.reviewLog)).length, 2);
  let threw = false;
  try { await env.call("undoGrade", { logId: g3.logId }); } catch { threw = true; }
  check("重复撤销报错", threw);
  // 撤销首学 → 进度行消失
  await env.call("undoGrade", { logId: g2.logId });
  await env.call("undoGrade", { logId: g1.logId });
  rows = await env.db.select().from(schema.wordProgress);
  eq("撤销首学后无进度行", rows.length, 0);

  // 收藏与生熟独立
  const w2 = W(11);
  const homeBefore = await env.call("getHome", { localDate: TODAY, tzOffsetMinutes: TZ });
  await env.call("setItemStarred", { kind: "word", id: String(w2.id), starred: true });
  const homeAfter = await env.call("getHome", { localDate: TODAY, tzOffsetMinutes: TZ });
  eq("收藏不算已学", homeAfter.learnedWords, homeBefore.learnedWords);
  eq("收藏不进生词本", homeAfter.newBookWords, homeBefore.newBookWords);
  const g4 = await env.call("gradeItem", {
    kind: "word", id: String(w2.id), grade: "good", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("评分不写收藏", g4.progress.starred, true);

  // 主动点亮：五步造句点亮本条目；写作产出扫描点亮文中已学词，
  // 未学词不点亮。
  const wA = W(12);
  const wB = W(13);
  const wC = W(14);
  await env.call("gradeItem", {
    kind: "word", id: String(wA.id), grade: "good", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  await env.call("gradeItem", {
    kind: "word", id: String(wB.id), grade: "good", mode: "course",
    sentence: `I often ${wB.word} every day.`,
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  let marks = await env.db.select().from(schema.activeMarks);
  check("造句点亮本条目", marks.some((m: { itemId: string }) => m.itemId === String(wB.id)));
  const course = await env.call("commitCourseImport", {
    name: "主动扫描课", dailyAmount: 5, mode: "sync", unitMode: "none",
    setCurrent: false, active: false,
    decisions: [{ term: "PEEL 段落写作", meaning: "说明", unitTitle: "", action: "custom" }],
  });
  void course;
  const writingItem = (await env.db.select().from(schema.customItems))[0];
  await env.call("gradeItem", {
    kind: "custom", id: writingItem.id, grade: "good", mode: "course",
    sentence: `I often ${wA.word} and ${wC.word} every day.`,
    taskMeta: { type: "writing", words: 8, sentences: 1 },
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  marks = await env.db.select().from(schema.activeMarks);
  check("写作扫描点亮已学词", marks.some((m: { itemId: string }) => m.itemId === String(wA.id)));
  check("写作扫描不点亮未学词", !marks.some((m: { itemId: string }) => m.itemId === String(wC.id)));
  // 跟读说对点亮本条目
  const wD = W(15);
  await env.call("gradeItem", {
    kind: "word", id: String(wD.id), grade: "good", mode: "course",
    spokeCorrect: true, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const marks2 = await env.db.select().from(schema.activeMarks);
  check("跟读说对点亮", marks2.some((m: { itemId: string }) => m.itemId === String(wD.id)));
}

// ---------- 6. 课程交集 + 今日已学 ----------
group("课程进度交集与今日已学");
{
  const env = makeEnv();
  const shared = W(20);
  const onlyA = W(21);
  const onlyB = W(22);
  const mk = (name: string, terms: string[]) =>
    env.call("commitCourseImport", {
      name, dailyAmount: 12, mode: "quota", unitMode: "none",
      setCurrent: false, active: true,
      decisions: terms.map((term) => ({ term, meaning: "", unitTitle: "", action: "auto" })),
    });
  const courseA = await mk("测试课A", [shared.word, onlyA.word, shared.word]);
  eq("同课重复引用去重", courseA.report.imported, 2);
  const courseB = await mk("测试课B", [shared.word, onlyB.word]);
  await env.call("gradeItem", {
    kind: "word", id: String(shared.id), grade: "good", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const list = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  const a = list.courses.find((c: { id: string }) => c.id === courseA.courseId);
  const b = list.courses.find((c: { id: string }) => c.id === courseB.courseId);
  eq("同词多课 A 已学1", a.learned, 1);
  eq("同词多课 B 已学1", b.learned, 1);
  const home = await env.call("getHome", { localDate: TODAY, tzOffsetMinutes: TZ });
  eq("全局已学只算一次", home.learnedWords, 1);

  // 今日已学：本课结算去重，同组巩固不重复计，手动标记不计
  await env.call("gradeItem", {
    kind: "word", id: String(onlyA.id), grade: "hard", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  await env.call("gradeItem", {
    kind: "word", id: String(onlyA.id), grade: "good", mode: "course", requeue: true,
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const todayA = await env.call("getCourseToday", {
    courseId: courseA.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("今日已学去重=2", todayA.todayLearned, 2);
  const todayB = await env.call("getCourseToday", {
    courseId: courseB.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("今日已学按本课交集=1", todayB.todayLearned, 1);
  // summarizeRefs 纯函数交集
  const maps: ProgressMaps = {
    word: new Map([[shared.id, progressRow({ reps: 1 })]]),
    chunk: new Map(), pattern: new Map(), custom: new Map(), customItems: new Map(),
  };
  const summary = summarizeRefs(
    [
      { kind: "word", itemId: String(shared.id), unitId: "u1", unitTitle: "U1", sortOrder: 0, note: null, meaningOverride: null },
      { kind: "word", itemId: String(onlyA.id), unitId: "u1", unitTitle: "U1", sortOrder: 1, note: null, meaningOverride: null },
    ],
    maps, 12, TODAY, dueBeforeFor(TODAY, TZ),
  );
  eq("summarizeRefs 已学", summary.learned, 1);
  eq("summarizeRefs 剩余", summary.remaining, 1);
  eq("summarizeRefs 完成日=今天+0", summary.finishDate, TODAY);
}

// ---------- 7. 负荷联动 ----------
group("负荷联动（复习日/过载/恢复）");
{
  const env = makeEnv();
  const terms = Array.from({ length: 60 }, (_, i) => `zztest${i}word`);
  const course = await env.call("commitCourseImport", {
    name: "负荷测试课", dailyAmount: 12, mode: "quota", unitMode: "none",
    setCurrent: true, active: true,
    decisions: terms.map((term) => ({ term, meaning: "测试", unitTitle: "", action: "custom" })),
  });
  const todayOf = () =>
    env.call("getCourseToday", { courseId: course.courseId, localDate: TODAY, tzOffsetMinutes: TZ });
  let t = await todayOf();
  eq("正常日新词12", t.todayNew, 12);
  eq("正常日未减量", t.loadPlan.reduced, false);
  // 复习日（2026-12-21 周一 = 1）
  eq("2026-12-21 是周一", new Date(`${TODAY}T00:00:00Z`).getUTCDay(), 1);
  await env.call("updateSettings", { reviewWeekday: 1 });
  t = await todayOf();
  eq("复习日新词0", t.todayNew, 0);
  eq("复习日标记", t.loadPlan.isReviewDay, true);
  check("复习日原因明示", t.loadPlan.reason.includes("复习日"));
  const queue = await env.call("getCourseQueue", {
    courseId: course.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("复习日队列无新词", queue.items.filter((i: { isNew: boolean }) => i.isNew).length, 0);
  // 一键恢复原量（今日覆盖）
  await env.call("updateSettings", { loadOverrideDate: TODAY });
  t = await todayOf();
  eq("覆盖后恢复12", t.todayNew, 12);
  eq("覆盖标记", t.loadPlan.overridden, true);
  // 过载：单组上限调到 10，造 11 条到期 → 减半；21 条 → 暂停
  await env.call("updateSettings", { reviewWeekday: null, loadOverrideDate: null, reviewCap: 10 });
  const items = await env.db.select().from(schema.customItems);
  const seedDue = async (n: number) => {
    await env.db.delete(schema.customProgress);
    for (const item of items.slice(0, n)) {
      await env.db.insert(schema.customProgress).values({
        customId: item.id, status: "review", reps: 1, familiarity: "new",
        confidence: "midLow", intervalDays: 3,
        dueAt: new Date("2026-12-20T04:00:00Z"), scheduleVersion: 1,
        updatedAt: new Date(),
      });
    }
  };
  await seedDue(11);
  t = await todayOf();
  eq("到期11>上限10 过载", t.loadPlan.overloaded, true);
  eq("过载减半 12→6", t.todayNew, 6);
  await seedDue(21);
  t = await todayOf();
  eq("到期21>2倍上限 暂停新词", t.todayNew, 0);
  check("过载原因明示", t.loadPlan.reason.includes("过载"));
  await env.call("updateSettings", { loadOverrideDate: TODAY });
  t = await todayOf();
  eq("过载可一键恢复", t.todayNew, 12);
  // 每日量本身从未被联动改动
  const courseRow = (await env.db.select().from(schema.courses))[0];
  eq("课程每日量不变", courseRow.dailyAmount, 12);
}

// ---------- 8. 周复盘计数 + 红黄绿 ----------
group("周复盘计数");
{
  const env = makeEnv();
  const db = env.db;
  // 阅读：2 篇共 10 分钟，复述 1 格，语音复述 1 次
  await db.insert(schema.readingRecords).values([
    { articleId: "a1", mode: "intensive", minutes: 6.5, retellJson: JSON.stringify({ who: "x", what: "" }), voiceRetell: 1, localDate: TODAY },
    { articleId: "a2", mode: "extensive", minutes: 3.5, retellJson: "{}", voiceRetell: 0, localDate: "2026-12-22" },
    { articleId: "a3", mode: "intensive", minutes: 99, retellJson: "{}", voiceRetell: 0, localDate: "2026-12-14" },
  ]);
  // 任务产出：口语2 / 写作3句 / 通用2句 / 听力600秒 / 跟读300秒 / 草稿不计
  await db.insert(schema.taskOutputs).values([
    { itemId: "t1", taskType: "speaking", status: "done", seconds: 60, localDate: TODAY },
    { itemId: "t2", taskType: "speaking", status: "done", seconds: 60, localDate: TODAY },
    { itemId: "t3", taskType: "speaking", status: "draft", seconds: 60, localDate: TODAY },
    { itemId: "t4", taskType: "writing", status: "done", sentences: 3, localDate: TODAY },
    { itemId: "t5", taskType: "generic", status: "done", sentences: 2, localDate: TODAY },
    { itemId: "t6", taskType: "listening", status: "done", seconds: 600, localDate: TODAY },
    { itemId: "t7", taskType: "shadowing", status: "done", seconds: 300, localDate: TODAY },
  ]);
  // 测验日志：口语1 / 写作1 / 听力2 / 听写1
  const logRow = (mode: string) => ({
    kind: "word", itemId: "1", mode, grade: "good", correct: 1,
    eventType: "quiz", localDate: TODAY,
  });
  await db.insert(schema.reviewLog).values([
    logRow("quiz:speaking"), logRow("quiz:writing"),
    logRow("quiz:listening"), logRow("quiz:listening"), logRow("quiz:dictation"),
  ]);
  await db.insert(schema.userSentences).values({
    kind: "word", itemId: "1", sentence: "A test sentence.",
    updatedAt: new Date("2026-12-22T04:00:00Z"),
  });
  const center = await env.call("getReviewCenter", { localDate: TODAY });
  eq("周阅读分钟", center.week.readingMinutes, 10);
  eq("周阅读篇数", center.week.readingCount, 2);
  eq("周听力分钟(题1.5+任务15)", center.week.listeningMinutes, 16.5);
  eq("周口语次数(题1+语音1+任务2)", center.week.speakingCount, 4);
  eq("周写作句数(题1+造句1+复述1+任务多出3)", center.week.writingCount, 6);
  eq("周起始周一", center.week.weekStart, TODAY);
}
group("周复盘红黄绿与调量");
{
  const seedWeek = async (correctOf10: number) => {
    const env = makeEnv();
    const course = await env.call("commitCourseImport", {
      name: "周复盘课", dailyAmount: 12, mode: "quota", unitMode: "none",
      setCurrent: true, active: true,
      decisions: [{ term: "zzweekword", meaning: "x", unitTitle: "", action: "custom" }],
    });
    for (let i = 0; i < 10; i++) {
      await env.db.insert(schema.reviewLog).values({
        kind: "word", itemId: String(i), mode: "course",
        grade: i < correctOf10 ? "good" : "again",
        correct: i < correctOf10 ? 1 : 0, eventType: "first", localDate: TODAY,
      });
    }
    return { env, course };
  };
  const green = await seedWeek(9);
  let center = await green.env.call("getReviewCenter", { localDate: TODAY });
  eq("正确率90绿灯", center.week.light, "green");
  eq("绿灯不减量", center.week.suggestedDaily, null);
  let threw = false;
  try { await green.env.call("applyWeeklySuggestion", { localDate: TODAY }); } catch { threw = true; }
  check("绿灯服务端拦截减量", threw);

  const yellow = await seedWeek(8);
  center = await yellow.env.call("getReviewCenter", { localDate: TODAY });
  eq("正确率80黄灯", center.week.light, "yellow");
  eq("黄灯建议减30%→9", center.week.suggestedDaily, 9);
  const applied = await yellow.env.call("applyWeeklySuggestion", { localDate: TODAY });
  eq("应用建议 12→9", applied.newDaily, 9);
  const undone = await yellow.env.call("undoWeeklySuggestion", { adjustmentId: applied.adjustmentId });
  eq("撤销恢复12", undone.restoredDaily, 12);

  const red = await seedWeek(6);
  center = await red.env.call("getReviewCenter", { localDate: TODAY });
  eq("正确率60红灯", center.week.light, "red");
  eq("红灯建议暂停0", center.week.suggestedDaily, 0);

  const none = makeEnv();
  await none.db.insert(schema.readingRecords).values({
    articleId: "a1", mode: "intensive", minutes: 5, retellJson: "{}",
    voiceRetell: 0, localDate: TODAY,
  });
  center = await none.call("getReviewCenter", { localDate: TODAY });
  eq("无答题数据不判灯", center.week.light, "none");
}

// ---------- 9. 错误日志分层/每日3条/重做节奏 ----------
group("错误日志");
{
  const env = makeEnv();
  const w = W(30);
  // 步内错误入日志：拼步 C 层
  await env.call("gradeItem", {
    kind: "word", id: String(w.id), grade: "hard", mode: "course",
    mistakes: ["spell"], localDate: TODAY, tzOffsetMinutes: TZ,
  });
  // 忘了且无步内错误 → again 错误
  const w2 = W(31);
  await env.call("gradeItem", {
    kind: "word", id: String(w2.id), grade: "again", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  // 任务逐题错误：拼读判型 B 层
  const course = await env.call("commitCourseImport", {
    name: "错误日志课", dailyAmount: 5, mode: "sync", unitMode: "none",
    setCurrent: false, active: false,
    decisions: [{ term: "伪词判型训练", meaning: "说明", unitTitle: "", action: "custom" }],
  });
  const custom = (await env.db.select().from(schema.customItems))[0];
  eq("建条目写入 task_type", custom.taskType, "phonics");
  await env.call("gradeItem", {
    kind: "custom", id: custom.id, grade: "hard", mode: "course",
    taskMeta: { type: "phonics", seconds: 120 },
    taskErrors: [{ errorType: "phonics", wrongText: "闭音节", correctText: "开音节 PH-CVC" }],
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  let errors = await env.db.select().from(schema.errorLog);
  eq("错误日志3条", errors.length, 3);
  eq("拼步错误 C 层", errors.find((e: { errorType: string }) => e.errorType === "spell")?.layer, "C");
  eq("判型错误 B 层", errors.find((e: { errorType: string }) => e.errorType === "phonics")?.layer, "B");
  check("错误 due 明日", errors.every((e: { dueDate: string }) => e.dueDate === "2026-12-22"));
  // 同条目同类型重复 → 累 hitCount 不新增
  await env.call("gradeItem", {
    kind: "word", id: String(w.id), grade: "hard", mode: "course",
    mistakes: ["spell"], localDate: TODAY, tzOffsetMinutes: TZ,
  });
  errors = await env.db.select().from(schema.errorLog);
  eq("重复错误不新增行", errors.length, 3);
  eq("重复错误 hitCount=2", errors.find((e: { errorType: string }) => e.errorType === "spell")?.hitCount, 2);
  // 任务产出入账（周复盘听力/口语来源）
  const outs = await env.db.select().from(schema.taskOutputs);
  eq("任务产出1条", outs.filter((o: { status: string }) => o.status === "done").length, 1);
  void course;

  // 每日 3 条排序：到期优先、先 A 后 B
  const env2 = makeEnv();
  const seed = (layer: string, dueDate: string, title: string) =>
    env2.db.insert(schema.errorLog).values({
      kind: "word", itemId: title, title, errorType: "meaning", layer,
      localDate: "2026-12-18", stage: 0, dueDate, resolved: 0, hitCount: 1,
    });
  await seed("A", "2026-12-20", "A到期");
  await seed("B", "2026-12-19", "B到期");
  await seed("C", "2026-12-19", "C到期");
  await seed("A", "2026-12-25", "A未来");
  await seed("B", "2026-12-18", "B更早");
  await env2.db.insert(schema.errorLog).values({
    kind: "word", itemId: "done", title: "已解决", errorType: "meaning",
    layer: "A", localDate: "2026-12-18", stage: 5, dueDate: "2026-12-18",
    resolved: 1, hitCount: 1,
  });
  const center = await env2.call("getReviewCenter", { localDate: TODAY });
  eq("每日3条", center.today3.length, 3);
  eq("每日3条顺序 A→B更早→B到期", center.today3.map((e: { title: string }) => e.title).join(","), "A到期,B更早,B到期");
  eq("分层计数 A", center.layerCounts.A, 2);
  eq("分层计数 resolved", center.layerCounts.resolved, 1);
  const loop = await env2.call("getTodayLoop", { localDate: TODAY });
  eq("今日闭环错误数同口径", loop.errorRedoCount, 3);

  // 重做节奏 1/3/7/14/30 → 解决；改错回第 1 天；未到期门禁（批1）
  const target = center.today3[0];
  const future = center.errors.find((e: { title: string }) => e.title === "A未来");
  let earlyThrew = false;
  try {
    await env2.call("reviewError", { id: future.id, correct: true, localDate: TODAY });
  } catch { earlyThrew = true; }
  check("未到期重做被门禁拒绝", earlyThrew);
  let r = await env2.call("reviewError", { id: target.id, correct: false, localDate: TODAY });
  eq("改错回+1天", r.nextDue, "2026-12-22");
  const dues: (string | null)[] = [];
  let redoDate = "2026-12-22";
  for (let i = 0; i < 5; i++) {
    r = await env2.call("reviewError", { id: target.id, correct: true, localDate: redoDate });
    dues.push(r.nextDue);
    if (r.nextDue) redoDate = r.nextDue;
  }
  eq("改对节奏 +3/+7/+14/+30/解决", dues.join(","), "2026-12-25,2027-01-01,2027-01-15,2027-02-14,");
  eq("走完 resolved", r.resolved, true);
  let resolvedThrew = false;
  try {
    await env2.call("reviewError", { id: target.id, correct: true, localDate: "2027-03-01" });
  } catch { resolvedThrew = true; }
  check("已解决重做被拒绝", resolvedThrew);
}

// ---------- 10. 导入撤销 + 备份恢复撤销 ----------
group("导入与恢复撤销");
{
  const env = makeEnv();
  const w = W(40);
  await env.call("gradeItem", {
    kind: "word", id: String(w.id), grade: "good", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const imported = await env.call("commitCourseImport", {
    name: "撤销测试课", dailyAmount: 5, mode: "quota", unitMode: "none",
    setCurrent: false, active: false,
    decisions: [
      { term: w.word, meaning: "", unitTitle: "", action: "auto" },
      { term: "zzundoone", meaning: "一", unitTitle: "", action: "custom" },
      { term: "zzundotwo", meaning: "二", unitTitle: "", action: "custom" },
    ],
  });
  eq("导入新建自定义2", imported.report.createdCustom, 2);
  // 给一个自定义条目记进度，撤销时应保留
  const customs = await env.db.select().from(schema.customItems);
  const keep = customs.find((c: { word: string }) => c.word === "zzundoone");
  await env.call("gradeItem", {
    kind: "custom", id: keep.id, grade: "good", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const undone = await env.call("undoCourseImport", { batchId: imported.batchId });
  eq("撤销删无进度自定义1", undone.removedCustom, 1);
  eq("撤销留有进度自定义1", undone.keptCustom, 1);
  eq("撤销后课程消失", (await env.db.select().from(schema.courses)).length, 0);
  eq("撤销不动基座进度", (await env.db.select().from(schema.wordProgress)).length, 1);

  // 备份导出覆盖全部登记表（含任务产出/评估/徽章）
  await env.db.insert(schema.taskOutputs).values({
    itemId: "x", taskType: "writing", status: "done", sentences: 2, localDate: TODAY,
  });
  await env.db.insert(schema.stageAssessments).values({
    milestone: 30, localDate: TODAY, activeDays: 30, total: 30, correct: 24,
    scorePct: 80, estimatedKnown: 1200, suggestedStart: "A2",
  });
  await env.db.insert(schema.badges).values({
    id: "c1:u1", courseId: "c1", unitId: "u1", title: "单元徽章", earnedLocalDate: TODAY,
  });
  const exported = await env.call("exportProgressData", { localDate: TODAY });
  const payload = JSON.parse(exported.json) as Record<string, unknown>;
  const backupKeys = TABLE_REGISTRY.filter((t) => t.backup === "backup").map((t) => t.key);
  for (const key of backupKeys) {
    check(`备份含 ${key}`, Array.isArray(payload[key]));
  }
  check("备份含 settings", typeof payload.settings === "object" && payload.settings !== null);
  check("备份不含恢复前快照", !("backupSnapshots" in payload));
  eq("备份 counts 任务产出", exported.counts.taskOutputs, 1);
  eq("备份 counts 阶段评估", exported.counts.stageAssessments, 1);
  eq("备份 counts 徽章", exported.counts.badges, 1);

  // 恢复 skip 不覆盖 / overwrite 覆盖 / 撤销恢复回原状
  await env.db.update(schema.wordProgress).set({ intervalDays: 99, familiarity: "new" });
  const preview = await env.call("previewBackup", { json: exported.json });
  check("预览冲突数>0", preview.totalConflicts > 0);
  const skipped = await env.call("restoreBackup", {
    json: exported.json, strategy: "skip", localDate: TODAY,
  });
  let row = (await env.db.select().from(schema.wordProgress))[0];
  eq("skip 不覆盖现有进度", row.intervalDays, 99);
  const overwritten = await env.call("restoreBackup", {
    json: exported.json, strategy: "overwrite", localDate: TODAY,
  });
  row = (await env.db.select().from(schema.wordProgress))[0];
  eq("overwrite 恢复备份值", row.intervalDays, 30);
  await env.call("undoRestore", { snapshotId: overwritten.snapshotId });
  row = (await env.db.select().from(schema.wordProgress))[0];
  eq("撤销恢复回恢复前原状", row.intervalDays, 99);
  void skipped;

  // 旧版备份（无新表字段/无 version）兼容
  const legacy = { ...payload };
  delete legacy.version;
  for (const k of ["taskOutputs", "stageAssessments", "badges", "sessionState", "errorLog"]) {
    delete legacy[k];
  }
  const legacyPreview = await env.call("previewBackup", { json: JSON.stringify(legacy) });
  eq("旧备份标 legacy", legacyPreview.legacy, true);
  const legacyRestore = await env.call("restoreBackup", {
    json: JSON.stringify(legacy), strategy: "skip", localDate: TODAY,
  });
  check("旧备份可恢复", typeof legacyRestore.snapshotId === "string");
}

// ---------- 11. 备份覆盖门禁 + 清空口径 ----------
group("备份覆盖门禁");
{
  const schemaTables = Object.values(schema)
    .filter((v) => is(v, SQLiteTable))
    .map((v) => getTableName(v as SQLiteTable));
  const registered = TABLE_REGISTRY.map((t) => getTableName(t.table as SQLiteTable));
  eq("schema 表数", schemaTables.length, registered.length);
  for (const name of schemaTables) {
    check(`表 ${name} 已登记`, registered.includes(name));
  }
  for (const t of TABLE_REGISTRY) {
    if (t.backup === "exempt") check(`${t.key} 豁免有理由`, Boolean(t.reason));
    if (t.reset === "keep") check(`${t.key} 清空保留有理由`, Boolean(t.reason));
  }
  console.log("  覆盖矩阵:");
  for (const row of backupCoverageMatrix()) {
    console.log(`    ${row.key.padEnd(24)} 备份=${row.backup.padEnd(8)} 清空=${row.reset.padEnd(5)} ${row.reason}`);
  }
  // 清空口径：clear 表空、keep 表留
  const env = makeEnv();
  const course = await env.call("commitCourseImport", {
    name: "清空测试课", dailyAmount: 5, mode: "quota", unitMode: "none",
    setCurrent: true, active: true,
    decisions: [{ term: "zzresetword", meaning: "x", unitTitle: "", action: "custom" }],
  });
  const w = W(50);
  await env.call("gradeItem", {
    kind: "word", id: String(w.id), grade: "good", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  await env.db.insert(schema.backupSnapshots).values({
    id: "snap-test", label: "t", payloadJson: "{}", undone: 0,
  });
  await env.call("resetProgress", { confirm: true });
  eq("清空后单词进度空", (await env.db.select().from(schema.wordProgress)).length, 0);
  eq("清空后日志空", (await env.db.select().from(schema.reviewLog)).length, 0);
  eq("清空保留课程", (await env.db.select().from(schema.courses)).length, 1);
  eq("清空保留自定义词条", (await env.db.select().from(schema.customItems)).length, 1);
  eq("清空保留导入批次", (await env.db.select().from(schema.importBatches)).length, 1);
  eq("清空保留恢复快照", (await env.db.select().from(schema.backupSnapshots)).length, 1);
  const settings = (await env.db.select().from(schema.settings))[0];
  eq("清空保留当前课程设置", settings.currentCourseId, course.courseId);
}

// ---------- 12. 类型回填 + 索引 + 数据无损 ----------
group("条目类型回填（迁移0023）");
{
  const sqlite = new Database(":memory:");
  applyMigrations(sqlite, "0022_stage_assessment_review_day_badges.sql");
  const entries: { term: string; unit: string }[] = [];
  const addUnits = (units: { title: string; entries: { term: string; custom?: boolean }[] }[]) => {
    for (const u of units) {
      for (const e of u.entries) if (e.custom) entries.push({ term: e.term, unit: u.title });
    }
  };
  for (const c of PRESET_COURSES) addUnits(c.units);
  for (const c of BOOK_COURSES) addUnits(c.units);
  addUnits(ROOTS_UNITS);
  // 合成用户标题
  entries.push(
    { term: "serendipity", unit: "" },
    { term: "look forward to", unit: "" },
    { term: "我的生词本复习", unit: "" },
    { term: "⭐重点句型", unit: "" },
  );
  sqlite.exec(
    "INSERT INTO courses (id, name, type, created_at, updated_at) VALUES ('c-test', '回填测试', 'custom', 0, 0)",
  );
  const unitIds = new Map<string, string>();
  entries.forEach((e, i) => {
    if (!unitIds.has(e.unit)) {
      const uid = `u-${unitIds.size}`;
      unitIds.set(e.unit, uid);
      sqlite.exec(
        `INSERT INTO course_units (id, course_id, title, sort_order) VALUES ('${uid}', 'c-test', '${e.unit.replace(/'/g, "''")}', ${unitIds.size})`,
      );
    }
    sqlite.exec(
      `INSERT INTO custom_items (id, word, meanings_zh, created_at) VALUES ('ci-${i}', '${e.term.replace(/'/g, "''")}', '说明', 0)`,
    );
    sqlite.exec(
      `INSERT INTO course_items (course_id, unit_id, kind, item_id, sort_order) VALUES ('c-test', '${unitIds.get(e.unit)}', 'custom', 'ci-${i}', ${i})`,
    );
  });
  const before = sqlite.query("SELECT COUNT(*) AS n FROM custom_items").get() as { n: number };
  // 应用 0023
  const sql0023 = readFileSync(
    join(ROOT, "drizzle", "0023_custom_item_types_and_indexes.sql"), "utf8",
  );
  for (const stmt of sql0023.split("--> statement-breakpoint")) {
    if (stmt.trim()) sqlite.exec(stmt);
  }
  const after = sqlite.query("SELECT COUNT(*) AS n FROM custom_items").get() as { n: number };
  eq("回填后条目数无损", after.n, before.n);
  const rows = sqlite
    .query("SELECT id, word, item_type, task_type FROM custom_items")
    .all() as { id: string; word: string; item_type: string; task_type: string | null }[];
  const dist = new Map<string, number>();
  let mismatches = 0;
  let reclassified = 0;
  rows.forEach((row, i) => {
    const entry = entries[i] as { term: string; unit: string };
    const want = classifyCustomItem(entry.term, entry.unit);
    if (row.item_type !== want.itemType || row.task_type !== want.taskType) {
      // 三面孔重分类（2026-12-21）：0023 回填是历史口径，词族树/
      // 拆词链/学科词族与拼读判型卡后归 task；存量行由
      // restructureCourses 同步。这类不一致是预期内的，单独计数。
      const isReclassify =
        want.itemType === "task" &&
        ((row.item_type === "root" &&
          (entry.term.startsWith("词族树") ||
            entry.term.startsWith("拆词链") ||
            entry.term.startsWith("学科词族"))) ||
          (row.item_type === "rule" && row.task_type === "phonics"));
      if (isReclassify) {
        reclassified += 1;
      } else {
        mismatches += 1;
        if (mismatches <= 5) {
          console.log(`  回填不一致 「${entry.term}」单元「${entry.unit}」SQL=${row.item_type}/${row.task_type} JS=${want.itemType}/${want.taskType}`);
        }
      }
    }
    const key = `${row.item_type}/${row.task_type ?? "-"}`;
    dist.set(key, (dist.get(key) ?? 0) + 1);
  });
  eq(`回填与分类函数一致（${rows.length} 条，重分类除外）`, mismatches, 0);
  eq("三面孔重分类条数（词族树10+拆词链1+学科1+拼读判型47）", reclassified, 59);
  console.log(`  类型分布: ${[...dist.entries()].sort().map(([k, v]) => `${k}=${v}`).join(" ")}`);
  const indexes = (
    sqlite.query("SELECT name FROM sqlite_master WHERE type='index'").all() as { name: string }[]
  ).map((r) => r.name);
  for (const idx of [
    "course_items_course_idx", "course_items_kind_item_idx",
    "review_log_date_idx", "review_log_kind_item_idx",
    "error_log_resolved_due_idx", "error_log_kind_item_type_idx",
    "task_outputs_item_idx", "task_outputs_date_status_idx",
  ]) {
    check(`索引 ${idx}`, indexes.includes(idx));
  }
}

// ---------- 13. 预置课导入幂等 + 类型落库 ----------
group("预置课导入与类型落库");
{
  const env = makeEnv();
  await env.call("importPresetCourses");
  await env.call("importBookCourses");
  await env.call("importRootsCourse");
  const courses1 = await env.db.select().from(schema.courses);
  eq("预置课共14门", courses1.length, 14);
  check("预置课不加入在学", courses1.every((c: { active: number }) => c.active === 0));
  const settings = (await env.db.select().from(schema.settings))[0];
  eq("预置课不抢当前", settings?.currentCourseId ?? null, null);
  const customs = await env.db.select().from(schema.customItems);
  check("自定义条目都有 itemType", customs.every((c: { itemType: string }) => Boolean(c.itemType)));
  const taskTyped = customs.filter((c: { taskType: string | null }) => c.taskType);
  check("任务条目有 taskType", taskTyped.length > 300, `实际 ${taskTyped.length}`);
  // 幂等复跑
  await env.call("importPresetCourses");
  await env.call("importBookCourses");
  await env.call("importRootsCourse");
  eq("复跑不重复建课", (await env.db.select().from(schema.courses)).length, 14);
  eq("复跑不重复建条目", (await env.db.select().from(schema.customItems)).length, customs.length);
  // 队列下发显式类型
  const roots = courses1.find((c: { name: string }) => c.name === "词根词缀课");
  const queue = await env.call("getCourseQueue", {
    courseId: roots.id, limit: 20, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const customInQueue = queue.items.filter((i: { kind: string }) => i.kind === "custom");
  check(
    "队列自定义条目带类型",
    customInQueue.every((i: { itemType: string | null }) => i.itemType !== null),
  );
  check(
    "查阅条目（rule/root）不进学习队列",
    queue.items.every(
      (i: { itemType: string | null }) =>
        i.itemType !== "rule" && i.itemType !== "root",
    ) && queue.items.length > 0,
  );
}

// ---------- 14. 题面答案字段 ----------
group("题面答案字段");
{
  const env = makeEnv();
  const deepKeys = (value: unknown, acc: string[] = []): string[] => {
    if (Array.isArray(value)) value.forEach((v) => deepKeys(v, acc));
    else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        acc.push(k);
        deepKeys(v, acc);
      }
    }
    return acc;
  };
  const diagnostic = await env.call("getDiagnostic");
  check(
    "诊断题面无答案索引字段（释义为自评后揭晓，界面先遮）",
    !deepKeys([...diagnostic.items, ...diagnostic.chunkItems]).some((k) =>
      /answer|correctIndex/i.test(k),
    ),
  );
  const stage = await env.call("getStageAssessment", { localDate: TODAY });
  check(
    "阶段评估题面无答案字段",
    !deepKeys(stage.questions).some((k) => /answer|correct/i.test(k)),
  );
  const articles = await env.call("getArticles", { localDate: TODAY });
  const first = articles.articles[0];
  const article = await env.call("getArticle", { articleId: first.id });
  check("短文主旨选项下发", article.gistOptions.length >= 2);
  check(
    "短文题面无主旨答案字段",
    !deepKeys(article).some((k) => /gistAnswer|answerIndex|correctIndex/i.test(k)),
  );
  // 客户端即时判分例外（显式钉住一致性，界面作答前不渲染）
  const quiz = await env.call("getQuiz", { type: "meaning", count: 5 });
  check("测验题数", quiz.questions.length > 0);
  check(
    "测验判分字段一致（客户端判分例外）",
    quiz.questions.every(
      (q: { options: string[]; answerIndex: number; answerText: string }) =>
        q.options[q.answerIndex] === q.answerText,
    ),
  );
  const w = W(60);
  const step = await env.call("getStepOptions", { kind: "word", id: String(w.id) });
  check(
    "选步判分字段一致（客户端判分例外）",
    step.options[step.answerIndex] === step.answerText,
  );
}

// ---------- 15. 旧入口客户端零调用 ----------
group("旧入口零调用");
{
  const clientDir = join(ROOT, "client", "src");
  const files = readdirSync(clientDir).filter((f) => /\.tsx?$/.test(f));
  const banned = [
    "api.gradeWord", "api.gradeChunk", "api.gradePattern",
    "api.getStudyQueue", "api.getChunkQueue", "api.getPatternQueue",
    '"getStudyQueue"', '"getChunkQueue"', '"getPatternQueue"',
  ];
  for (const f of files) {
    const text = readFileSync(join(clientDir, f), "utf8");
    for (const b of banned) {
      check(`${f} 无 ${b}`, !text.includes(b));
    }
  }
  check("Study.tsx 已删", !existsSync(join(clientDir, "Study.tsx")));
}

// ---------- 16. hooks 静态审计 ----------
group("hooks 静态审计");
{
  // 规则：hook 调用不得出现在条件/循环/三元/逻辑分支内，也不得
  // 出现在同一函数顶层 early return 之后（React #310 根因类）。
  const HOOK = /^use[A-Z]/;
  const clientDir = join(ROOT, "client", "src");
  const files = readdirSync(clientDir).filter((f) => /\.tsx?$/.test(f));
  let violations = 0;
  let hookCalls = 0;
  for (const f of files) {
    const text = readFileSync(join(clientDir, f), "utf8");
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visitFunction = (fn: ts.FunctionLikeDeclaration) => {
      if (!fn.body || !ts.isBlock(fn.body)) return;
      let sawEarlyReturn = false;
      const walk = (node: ts.Node, conditional: boolean, topLevel: boolean) => {
        if (ts.isCallExpression(node)) {
          const callee = node.expression;
          const name = ts.isIdentifier(callee)
            ? callee.text
            : ts.isPropertyAccessExpression(callee)
              ? callee.name.text
              : "";
          if (HOOK.test(name)) {
            hookCalls += 1;
            if (conditional || (topLevel && sawEarlyReturn)) {
              violations += 1;
              const pos = sf.getLineAndCharacterOfPosition(node.getStart());
              console.log(`  hooks 违规 ${f}:${pos.line + 1} ${name}`);
            }
          }
        }
        const isConditionalNode =
          ts.isIfStatement(node) || ts.isConditionalExpression(node) ||
          ts.isForStatement(node) || ts.isForInStatement(node) ||
          ts.isForOfStatement(node) || ts.isWhileStatement(node) ||
          ts.isDoStatement(node) || ts.isCaseClause(node) ||
          (ts.isBinaryExpression(node) &&
            [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]
              .includes(node.operatorToken.kind));
        node.forEachChild((child) => {
          // 嵌套函数单独审计，不继承外层条件
          if (ts.isFunctionLike(child)) {
            visitFunction(child as ts.FunctionLikeDeclaration);
            return;
          }
          walk(child, conditional || isConditionalNode, false);
        });
      };
      for (const stmt of fn.body.statements) {
        if (ts.isFunctionLike(stmt)) {
          visitFunction(stmt as ts.FunctionLikeDeclaration);
          continue;
        }
        walk(stmt, false, true);
        if (
          ts.isReturnStatement(stmt) ||
          (ts.isIfStatement(stmt) &&
            (ts.isReturnStatement(stmt.thenStatement) ||
              (ts.isBlock(stmt.thenStatement) &&
                stmt.thenStatement.statements.some((s) => ts.isReturnStatement(s)))))
        ) {
          sawEarlyReturn = true;
        }
      }
    };
    const visitAll = (node: ts.Node) => {
      if (ts.isFunctionLike(node)) {
        visitFunction(node as ts.FunctionLikeDeclaration);
        return;
      }
      node.forEachChild(visitAll);
    };
    visitAll(sf);
  }
  check(`hooks 调用 ${hookCalls} 处无条件违规`, violations === 0, `违规 ${violations}`);
}


// ---------- 17. 三面孔重构（三批一次做完） ----------
group("三面孔重构");
{
  const env = makeEnv();
  await env.call("importPresetCourses");
  await env.call("importBookCourses");
  await env.call("importRootsCourse");
  await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  const customsBefore = (await env.db.select().from(schema.customItems)).length;
  const refsBefore = (await env.db.select().from(schema.courseItems)).length;
  eq("重构前自定义条目 483", customsBefore, 483);
  eq("重构前引用 678", refsBefore, 678);
  // 模拟存量旧类型行（0023 回填口径）：词族树 root、拼读判型 rule。
  env.sqlite.exec(
    "UPDATE custom_items SET item_type='root' WHERE word LIKE '词族树%'",
  );
  env.sqlite.exec(
    "UPDATE custom_items SET item_type='rule' WHERE task_type='phonics' AND item_type='task'",
  );
  // 用户现状：备考主课每日 12 在学 + 写作误加在学（首跑收口）。
  env.sqlite.exec(
    "UPDATE courses SET active=1, daily_amount=12 WHERE id='goal-备考'",
  );
  env.sqlite.exec("UPDATE courses SET active=1 WHERE name='写作课'");
  env.sqlite.exec(
    "INSERT INTO settings (id, current_course_id, updated_at) VALUES (1, 'goal-备考', 0) ON CONFLICT(id) DO UPDATE SET current_course_id='goal-备考'",
  );
  // 先学一条易混 + 一条词根锚点词，验证进度映射保留。
  const confusable = (await env.db.select().from(schema.customItems)).find(
    (x: { word: string }) => x.word === "affect 与 effect",
  );
  await env.call("gradeItem", {
    kind: "custom", id: confusable.id, grade: "good", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });

  const report = await env.call("restructureCourses");
  eq("首跑非 already", report.already, false);
  eq("新建合并/导学课 4 门", report.createdCourses.length, 4);
  eq("归档旧课 11 门（含备考导学）", report.archivedCourses.length, 11);
  eq("复制引用 370", report.copiedRefs, 370);
  eq("去重引用 21（连接词20+There be1）", report.dedupedRefs, 21);
  eq("只进参考面 31（易混20+分组词缀11）", report.referenceOnlyRefs, 31);
  check("存量类型重分类 >0", report.reclassified >= 57, `实际 ${report.reclassified}`);
  // 条目级对账：678 = 复制370 + 去重21 + 参考31 + 原技能课220 + 方法36
  eq(
    "引用守恒对账 678",
    report.copiedRefs + report.dedupedRefs + report.referenceOnlyRefs + 220 + 36,
    refsBefore,
  );
  // 五表重构新增单独报账：24 篇短文条目 + 24 引用，存量 483/1048 守恒。
  eq("短文条目新增 24", report.passageItems, 24);
  eq("短文引用新增 24", report.passageRefs, 24);
  eq(
    "自定义条目 483+24",
    (await env.db.select().from(schema.customItems)).length,
    507,
  );
  eq(
    "引用只增不删 1048+24",
    (await env.db.select().from(schema.courseItems)).length,
    1072,
  );
  eq("导学已归档", report.guideArchived, true);
  eq(
    "训练区三容器",
    report.trainingCourses.join(","),
    "拼读解码课,构词与猜词,句法与造句",
  );
  eq("备考唯一在学每日12", report.activeCourses.join(","), "备考目标课·每日12");
  eq("当前课仍备考", report.currentCourseName, "备考目标课");

  const list = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  const byName = new Map(list.courses.map((c: { name: string }) => [c.name, c]));
  for (const name of ["拼读解码课", "构词与猜词", "句法与造句", "阅读课", "听力课", "口语产出", "写作课"]) {
    check(`技能池 ${name} 在架`, Boolean(byName.get(name)) && !byName.get(name).archived);
  }
  eq("构词与猜词队列条目 63", byName.get("构词与猜词").total, 63);
  eq("构词与猜词查阅 67", byName.get("构词与猜词").reference, 67);
  eq("句法与造句 86+查10", byName.get("句法与造句").total + byName.get("句法与造句").reference, 96);
  eq("口语产出 56", byName.get("口语产出").total, 56);
  eq("写作课含连接词 113", byName.get("写作课").total, 113);
  eq("备考导学 55 且已归档", byName.get("备考导学").total, 55);
  eq("备考导学 archived", byName.get("备考导学").archived, true);
  eq("备考导学 role=guide", byName.get("备考导学").courseRole, "guide");
  for (const name of ["拼读解码课", "构词与猜词", "句法与造句"]) {
    eq(`${name} role=training`, byName.get(name).courseRole, "training");
  }
  for (const name of ["阅读课", "听力课", "口语产出", "写作课"]) {
    eq(`${name} role=course`, byName.get(name).courseRole, "course");
  }
  for (const name of ["构词法课", "词根词缀课", "功能词课", "句法骨架课", "口语话题课", "场景应用课", "词汇系统课", "词块句型课", "纠错与错误日志课", "学习方法与复盘课"]) {
    const c = byName.get(name);
    check(`旧课 ${name} 归档且有去向`, Boolean(c?.archived && c?.archivedInto));
  }
  // 进度映射：易混已学在归档课可达，条目进度行未动。
  const archivedDetail = await env.call("getCourseDetail", {
    courseId: byName.get("构词法课").id, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("归档课进度可达（已学1）", archivedDetail.course.learned, 1);
  // 合并课队列无查阅条目、单元顺序正确。
  const merged = byName.get("构词与猜词");
  const queue = await env.call("getCourseQueue", {
    courseId: merged.id, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  check(
    "合并课队列无 rule/root",
    queue.items.length > 0 &&
      queue.items.every((i: { itemType: string | null }) => i.itemType !== "rule" && i.itemType !== "root"),
  );
  const mergedDetail = await env.call("getCourseDetail", {
    courseId: merged.id, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq(
    "合并课单元序",
    mergedDetail.units.map((u: { title: string }) => u.title).join("|"),
    "Unit 1 拆词五步与原理|Unit 2 前缀·功能分组|Unit 3 词根·语义场（上）|Unit 4 词根·语义场（下）|Unit 5 后缀·词性变换|Unit 6 词族树|Unit 7 猜词阶梯实战",
  );
  // 写作课连接词单元在连接逻辑之后。
  const writingDetail = await env.call("getCourseDetail", {
    courseId: byName.get("写作课").id, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const writingTitles = writingDetail.units.map((u: { title: string }) => u.title);
  check(
    "写作阶梯句子→PEEL→连接产出→篇章→纠错→爬坡，连接清单移附录",
    writingTitles.indexOf("Unit 1 句子·先写对一句") === 0 &&
      writingTitles.indexOf("Unit 2 PEEL·段落骨架") === 1 &&
      writingTitles.indexOf("附录·连接词顺序（查连接词表）") >
        writingTitles.indexOf("Unit 10 爬坡·5句到300词"),
    writingTitles.join("|"),
  );
  check(
    "有机整合报告含删除候选清单",
    report.organic.deletionCandidates.length >= 5,
  );
  // 参考表内容单份真值。
  const wordform = await env.call("getReferenceTable", { kind: "wordform" });
  const rootRows = wordform.sections
    .filter((sec: { title: string }) => sec.title.startsWith("词根·"))
    .reduce((n: number, sec: { rows: unknown[] }) => n + sec.rows.length, 0);
  eq("构词总表 36 词根", rootRows, 36);
  const connectors = await env.call("getReferenceTable", { kind: "connectors" });
  eq(
    "连接词表 53 条 + 语法身份头 3 行",
    connectors.sections.reduce((n: number, sec: { rows: unknown[] }) => n + sec.rows.length, 0),
    56,
  );
  const confusableTable = await env.call("getReferenceTable", { kind: "confusable" });
  eq("易混兼容映射构词法", confusableTable.title, "构词法");
  const appendixRows = confusableTable.sections
    .filter((sec: { title: string }) => sec.title.startsWith("附录·易混"))
    .reduce((n: number, sec: { rows: unknown[] }) => n + sec.rows.length, 0);
  eq("易混附录词形+用法 20 组", appendixRows, 20);
  // 五表查+练：每表有分组与判分池，方法说明已删（映射构词法）。
  for (const kind of ["phonics", "wordform", "syntax", "function", "connectors"]) {
    const table = await env.call("getReferenceTable", {
      kind, localDate: TODAY, tzOffsetMinutes: TZ,
    });
    check(`五表 ${kind} 有分组`, table.sections.length > 0);
    check(`五表 ${kind} 判分池非空`, table.practice.total > 0, `total=${table.practice.total}`);
    const items = await env.call("getReferencePractice", {
      kind, localDate: TODAY, tzOffsetMinutes: TZ, limit: 4,
    });
    check(`五表 ${kind} 判分取条`, items.items.length > 0);
  }
  const methodTable = await env.call("getReferenceTable", { kind: "method" });
  eq("方法说明已删（映射构词法）", methodTable.title, "构词法");
  // 阅读课重排：7 单元序 + 短文完成度（旧 reading_records 兼容）。
  const readingDetail = await env.call("getCourseDetail", {
    courseId: byName.get("阅读课").id, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq(
    "阅读课单元序",
    readingDetail.units.map((u: { title: string }) => u.title).join("|"),
    "Unit 1 工具箱·精读示范|Unit 2 入门短文·精读焦点|Unit 3 工具箱·泛读复述猜词|Unit 4 进阶短文·泛读焦点|Unit 5 工具箱·篇章长句|Unit 6 挑战短文·篇章焦点|Unit 7 新闻与技术文档",
  );
  const articles = await env.call("getArticles", { localDate: TODAY });
  await env.call("completeReading", {
    articleId: articles.articles[0].id, mode: "intensive", minutes: 5,
    gistChoice: 0, localDate: TODAY,
  });
  const readingAfter = await env.call("getCourseDetail", {
    courseId: byName.get("阅读课").id, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  check("短文完成计入阅读课进度", readingAfter.course.learned >= 1);
  const practice = await env.call("getReferencePractice", {
    localDate: TODAY, tzOffsetMinutes: TZ, limit: 6,
  });
  eq("易混判分取 6 组", practice.items.length, 6);
  check(
    "易混判分条目类型",
    practice.items.every((i: { taskType: string | null }) => i.taskType === "confusable"),
  );
  // 专项范围选纯查阅单元（高频前缀）取不到题，不拿参考卡出题。
  const prefixUnit = mergedDetail.units.find(
    (u: { title: string }) => u.title === "Unit 2 前缀·功能分组",
  );
  const practiceSet = await env.call("getPracticeSet", {
    mode: "match", count: 8, localDate: TODAY, tzOffsetMinutes: TZ,
    scope: { kind: "course", courseId: merged.id, unitId: prefixUnit.id },
  });
  eq("纯查阅单元专项取词 0", practiceSet.totalInScope, 0);
  // 幂等复跑：不重复复制；用户后加入的支线不被冲掉。
  env.sqlite.exec("UPDATE courses SET active=1 WHERE name='构词与猜词'");
  const rerun = await env.call("restructureCourses");
  eq("复跑 already", rerun.already, true);
  eq("复跑零复制", rerun.copiedRefs, 0);
  check(
    "复跑保留用户支线在学",
    rerun.activeCourses.some((n: string) => n.startsWith("构词与猜词")),
  );
  // 备份格式不变且含合并课。
  const backup = await env.call("exportProgressData", { localDate: TODAY });
  const payload = JSON.parse(backup.json);
  check(
    "备份含合并课与归档课",
    JSON.stringify(payload).includes("构词与猜词") &&
      JSON.stringify(payload).includes("构词法课"),
  );
}


// ---------- 18. 类型化导入六型全链路 ----------
group("类型化导入");
{
  const env = makeEnv();
  await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  const samples: { type: string; text: string; itemType: string }[] = [
    { type: "vocabulary", text: "# Unit 1\nprotect 保护\nearth 地球", itemType: "word" },
    { type: "chunk", text: "# Unit 1\ntake part in | 参加 | We take part in it.", itemType: "frame" },
    { type: "sentence", text: "# Unit 1\nI have lived here for years. | 我在这里住了多年。 | 现在完成时", itemType: "sentence" },
    {
      type: "passage",
      text: "# Unit 1\n## A Trip\nAnna took a train to the sea. She walked and felt calm.\n中文：安娜坐火车去海边。她散步，感到平静。\n主旨题：What is it about?\n选项：A trip | A recipe\n答案：A",
      itemType: "passage",
    },
    {
      type: "dialogue",
      text: "# Unit 1\n## Café\nA: Good morning. | 早上好。\nB: A cup of tea, please. | 请给我一杯茶。",
      itemType: "dialogue",
    },
    {
      type: "mixed",
      text: "# Unit 1\n## 词汇\nprotect 保护\n## 句子\nI have lived here for years. | 我在这里住了多年。",
      itemType: "sentence",
    },
  ];
  for (const sample of samples) {
    const preview = await env.call("previewCourseImport", {
      text: sample.text, courseType: sample.type,
    });
    check(`${sample.type} 预览有条目`, preview.entries.length > 0);
    eq(`${sample.type} 预览无错误`, preview.errors.length, 0);
    check(
      `${sample.type} 条目类型`,
      preview.entries.some((e: { itemType: string }) => e.itemType === sample.itemType),
    );
    const decisions = preview.entries.map((e: any) => ({
      term: e.term, meaning: e.meaning, unitTitle: e.unitTitle,
      action: e.status === "duplicate" ? "skip" : e.status === "matched" ? "auto" : "custom",
      ...(e.matchedKind && e.matchedId
        ? { matchKind: e.matchedKind, matchId: e.matchedId }
        : {}),
      itemType: e.itemType, payloadJson: e.payloadJson,
    }));
    const committed = await env.call("commitCourseImport", {
      name: `样本-${sample.type}`, coverColor: "blue", coverIcon: "book",
      dailyAmount: 5, mode: "quota", unitMode: "headings", unitSize: 20,
      setCurrent: false, active: false, courseType: sample.type, decisions,
    });
    check(`${sample.type} 生成导入条目`, committed.report.imported > 0);
    const list = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
    const course = list.courses.find((c: any) => c.id === committed.courseId);
    eq(`${sample.type} course_type`, course.courseType, sample.type);
    eq(`${sample.type} 不抢主线（未在学）`, course.active, false);
    check(`${sample.type} 负荷系数`, course.loadCoefficient >= 1);
    const queue = await env.call("getCourseQueue", {
      courseId: committed.courseId, localDate: TODAY, tzOffsetMinutes: TZ, limit: 10,
    });
    check(`${sample.type} 队列有条目`, queue.items.length > 0);
    if (sample.type === "passage") {
      const item = queue.items.find((i: any) => i.itemType === "passage");
      check("短文载荷不含主旨答案", Boolean(item) && !String(item.payloadJson).includes("answerIndex"));
      const gist = await env.call("checkItemGist", { itemId: item.itemId, choice: 0 });
      eq("主旨服务端判分", gist.correct, true);
    }
    // 练习记账：结算队列首条（类型化带 taskMeta）。
    const first = queue.items[0];
    const taskType = ["sentence", "passage", "dialogue"].includes(first.itemType)
      ? first.itemType
      : null;
    await env.call("gradeItem", {
      kind: first.kind, id: first.itemId, grade: "good", mode: "course",
      ...(taskType
        ? { taskMeta: { type: taskType, seconds: 60, words: 5, sentences: 2, checklist: [] } }
        : {}),
      localDate: TODAY, tzOffsetMinutes: TZ,
    });
    // 导出 v3 → 再导入 → 撤销。
    const exported = await env.call("exportCourse", { courseId: committed.courseId });
    const payload = JSON.parse(exported.json);
    eq(`${sample.type} 导出 v3`, payload.version, 3);
    eq(`${sample.type} 导出类型`, payload.courseType, sample.type);
    const rePreview = await env.call("previewCourseImport", {
      text: exported.json, courseType: sample.type,
    });
    check(`${sample.type} 再导入预览`, rePreview.entries.length > 0);
    const undo = await env.call("undoCourseImport", { batchId: committed.batchId });
    eq(`${sample.type} 撤销`, undo.ok, true);
  }
  // 校验错误行号 + 自动识别建议 + v1 兼容。
  const bad = await env.call("previewCourseImport", {
    text: "# Unit 1\n## Café\nA: Only one line. | 只有一句。",
    courseType: "dialogue",
  });
  check("对话校验错误带行号", bad.errors.length > 0 && bad.errors[0].line >= 1);
  const suggested = await env.call("previewCourseImport", {
    text: "A: Good morning. | 早上好。\nB: A cup of tea, please. | 请给我一杯茶。",
    courseType: "vocabulary",
  });
  eq("自动识别建议对话", suggested.suggestedType, "dialogue");
  const v1 = JSON.stringify({
    app: "ying-yu-dan-ci-xue-xi-ying-yong", kind: "course", version: 1,
    name: "旧导出", units: [{ title: "Unit 1", items: [{ kind: "word", itemId: "1", term: "protect", meaning: "保护" }] }],
  });
  const v1Preview = await env.call("previewCourseImport", {
    text: v1, courseType: "vocabulary",
  });
  check("v1 导出兼容预览", v1Preview.entries.length === 1);
  // 备份含新列。
  const backup = await env.call("exportProgressData", { localDate: TODAY });
  check(
    "备份含 courseType/payload 字段",
    backup.json.includes("courseType") || backup.json.includes("course_type"),
  );
}


// ---------- 19. 内容有机整合门禁（批 0–5） ----------
group("内容有机整合门禁");
{
  const issues = validateConcepts();
  check("概念注册表门禁零问题", issues.length === 0, issues.join("；"));
  check("概念总数 >300", CONCEPTS.length > 300, `实际 ${CONCEPTS.length}`);
  eq("删除候选清单不静默删", DELETION_CANDIDATES.length >= 5, true);
  for (const level of ["透明", "半透明", "假拆解警示"]) {
    check(
      `猜词阶梯含${level}`,
      GUESS_LADDER.some((g) => g.level === level),
    );
  }
  // 五表结构：链头 + 无重复行（validate 已查），此处钉关键分组。
  const wf = registrySections("wordform").map((x) => x.title);
  check("构词法前缀功能分组", wf.includes("前缀·否定与反向") && wf.includes("前缀·关系与立场"));
  check("构词法后缀词性分组", wf.includes("后缀·变名词") && wf.includes("后缀·变副词"));
  check("构词法词根语义场", wf.some((t) => t.startsWith("词根·")));
  check("构词法⭐筛选视图单份", wf.filter((t) => t.includes("⭐")).length === 1);
  const ph = registrySections("phonics").map((x) => x.title);
  check("拼读一条链顺序", ph[0] === "拼读一条链" && ph.some((t) => t.includes("连读")));
  const sy = registrySections("syntax").map((x) => x.title);
  check("造句法30项地图前置", sy[1]?.startsWith("0 30项") === true, sy.join("|"));
  const cn = registrySections("connectors");
  check("连接词举例独立组", cn.some((x) => x.title === "举例（独立组）"));
  check(
    "连接词三维标注",
    cn.flatMap((x) => x.rows).some((r) => r.note.includes("语法") || r.note.includes("连词·") || r.note.includes("介词短语·")),
  );

  // 课程阶梯实走：听力/口语/句法单元序 + 判分池显式 owner。
  const env = makeEnv();
  await env.call("importPresetCourses");
  await env.call("importBookCourses");
  await env.call("importRootsCourse");
  await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  env.sqlite.exec("UPDATE courses SET active=1, daily_amount=12 WHERE id='goal-备考'");
  const report = await env.call("restructureCourses");
  eq("有机整合备考唯一在学每日12", report.activeCourses.join(","), "备考目标课·每日12");
  const list = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  const byName = new Map(list.courses.map((c: { name: string }) => [c.name, c]));
  const detailOf = async (name: string) =>
    env.call("getCourseDetail", {
      courseId: byName.get(name).id, localDate: TODAY, tzOffsetMinutes: TZ,
    });
  const listening = await detailOf("听力课");
  eq(
    "听力阶梯精听→连读→影子→泛听→自测",
    listening.units.map((u: { title: string }) => u.title).join("|"),
    "Unit 1 精听|Unit 2 连读弱读（查拼读法）|Unit 3 影子跟读|Unit 4 泛听|Unit 5 自测",
  );
  const speaking = await detailOf("口语产出");
  const speakingTitles = speaking.units.map((u: { title: string }) => u.title);
  check(
    "口语爬坡主轴+话题场景交错",
    speakingTitles[0].includes("爬坡主轴") &&
      speakingTitles[1].includes("话题") &&
      speakingTitles[2].includes("场景"),
    speakingTitles.join("|"),
  );
  const syntaxDetail = await detailOf("句法与造句");
  eq(
    "句法30项地图第一单元",
    syntaxDetail.units[0].title,
    "Unit 1 30项地图与六问",
  );
  // 判分池显式 owner：造句/功能两池不重叠且合计=容器判分条目。
  const syntaxTable = await env.call("getReferenceTable", {
    kind: "syntax", localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const functionTable = await env.call("getReferenceTable", {
    kind: "function", localDate: TODAY, tzOffsetMinutes: TZ,
  });
  check("造句判分池非空", syntaxTable.practice.total > 0);
  check("功能判分池非空", functionTable.practice.total > 0);
  // 幂等复跑：有机整合零改名零去重，引用守恒。
  const refsBefore = (await env.db.select().from(schema.courseItems)).length;
  const rerun = await env.call("restructureCourses");
  eq("有机复跑零改名", rerun.organic.renamedUnits, 0);
  eq("有机复跑引用守恒", (await env.db.select().from(schema.courseItems)).length, refsBefore);
  // 备份恢复不破：导出含新单元名。
  const backup = await env.call("exportProgressData", { localDate: TODAY });
  check("备份含有机整合单元名", backup.json.includes("词根·语义场"));
}


// ---------- 技能流程自动化（四/五步，方法嵌入流程） ----------
group("技能流程自动化");
{
  const item = (partial: Record<string, unknown>) => ({
    kind: "custom", id: "x", title: "", meaningsZh: "", exampleEn: "",
    itemType: null, taskType: null, unitTitle: null, ...partial,
  }) as never;
  eq("阅读方法条目→阅读链", detectSkillChain(item({ title: "精读五步", taskType: "generic" })), "reading");
  eq("短文条目→阅读链", detectSkillChain(item({ title: "短文", itemType: "passage" })), "reading");
  eq("听力方法条目→听力链", detectSkillChain(item({ title: "精听流程", taskType: "listening" })), "listening");
  eq("口语爬坡→口语链", detectSkillChain(item({ title: "爬坡四级标准", taskType: "speaking" })), "speaking");
  eq("对话条目→口语链", detectSkillChain(item({ title: "点餐", itemType: "dialogue" })), "speaking");
  eq("写作框架引用→写作链", detectSkillChain(item({
    kind: "pattern", title: "In my opinion, …", unitTitle: "Unit 1 观点文 PEEL",
  })), "writing");
  eq("功能词引用→功能链", detectSkillChain(item({
    kind: "chunk", title: "there is", unitTitle: "be 系统与 there be",
  })), "function");
  eq("连接词引用→连接链", detectSkillChain(item({
    kind: "chunk", title: "however", unitTitle: "Unit 3 转折对比",
  })), "connectors");
  eq("长句→造句链", detectSkillChain(item({ title: "长句主干", taskType: "longSentence" })), "syntax");
  eq("拼读保留原判分", detectSkillChain(item({ title: "拼读判型", taskType: "phonics" })), null);
  eq("构词保留原判分", detectSkillChain(item({ title: "猜词拆解", taskType: "morphology" })), null);
  eq("易混保留原判分", detectSkillChain(item({ title: "易混辨析", taskType: "confusable" })), null);
  eq("主线普通词不误判", detectSkillChain(item({ kind: "word", title: "apple" })), null);
  eq("主线词块不误判", detectSkillChain(item({
    kind: "chunk", title: "a lot of", unitTitle: "Unit 1 日常",
  })), null);
  eq("句子条目→通用题", detectSkillChain(item({ title: "句子", itemType: "sentence" })), "generic");
  eq("脚手架新手完整", scaffoldLevel(0, 0), 0);
  eq("脚手架3次半隐", scaffoldLevel(3, 1), 1);
  eq("脚手架8次自立", scaffoldLevel(8, 2), 2);
  eq("错题压档不自立", scaffoldLevel(8, 5), 0);
  check("方法提示一句话", oneLineHint("第一句。第二句很长很长。", "").length <= 10);
  check("方法提示截断长文", oneLineHint("长".repeat(200), "").length <= 73);

  const env = makeEnv();
  const initial = await env.call("getSkillFlowState");
  eq("技能链状态八链", initial.chains.length, 8);
  check("初始脚手架完整", initial.chains.every((c: { scaffold: number }) => c.scaffold === 0));
  // 主旨服务端判分：题面不含答案，check 只回对错。
  const articles = await env.call("getArticles", { localDate: TODAY });
  const firstArticle = articles.articles[0];
  const detail = await env.call("getArticle", { articleId: firstArticle.id });
  check("短文题面无主旨答案字段", !("gistAnswer" in detail));
  const wrongChoice = (detail.gistOptions.length - 1);
  const gistCheck = await env.call("checkArticleGist", {
    articleId: firstArticle.id, choice: wrongChoice,
  });
  check("主旨判分只回布尔", typeof gistCheck.correct === "boolean");
  // 新 taskMeta/taskErrors 类型入账：产出+错题+主动词+脚手架计数。
  await env.call("importPresetCourses");
  await env.call("importBookCourses");
  await env.call("importRootsCourse");
  await env.call("restructureCourses");
  const courses = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  const readingCourse = courses.courses.find((c: { name: string }) => c.name === "阅读课");
  const queue = await env.call("getCourseQueue", {
    courseId: readingCourse.id, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  check("阅读课首组有条目", queue.items.length > 0);
  eq("阅读课首条即阅读链", detectSkillChain(queue.items[0]), "reading");
  const target = queue.items[0];
  await env.call("gradeItem", {
    kind: target.kind, id: target.itemId, grade: "hard", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
    sentence: "This passage is about learning English every day.",
    taskMeta: {
      type: "reading", seconds: 180, words: 9, sentences: 5,
      checklist: ["读", "选", "查", "述", "收"],
    },
    taskErrors: [{
      errorType: "reading", wrongText: "主旨选错", correctText: "回看首尾句",
    }],
  });
  const outputs = await env.db.select().from(schema.taskOutputs);
  check("阅读产出入账", outputs.some((o: { taskType: string }) => o.taskType === "reading"));
  const errors = await env.db.select().from(schema.errorLog);
  check("阅读错题入日志", errors.some((e: { errorType: string }) => e.errorType === "reading"));
  const after = await env.call("getSkillFlowState");
  const readingChain = after.chains.find((c: { chain: string }) => c.chain === "reading");
  eq("阅读链完成计数", readingChain.done, 1);
  eq("阅读链未解决错题", readingChain.unresolvedErrors, 1);
  // 四门技能课首组第一条都是材料真练习链（非方法说明页）。
  for (const [name, chain] of [
    ["听力课", "listening"], ["口语产出", "speaking"], ["写作课", "writing"],
  ] as const) {
    const course = courses.courses.find((c: { name: string }) => c.name === name);
    const q = await env.call("getCourseQueue", {
      courseId: course.id, localDate: TODAY, tzOffsetMinutes: TZ,
    });
    eq(`${name}首条即${chain}链`, detectSkillChain(q.items[0]), chain);
  }
}

// ---------- 21. 技能课重做 + 七型导入 + 墓碑防复活 ----------
group("技能课重做与七型导入");
{
  const { IMPORT_TYPE_SPECS } = await import("../server/src/import-templates");
  const { parseTypedImport, sanitizePayload } = await import("../server/src/typed-import");
  // 七型模板 txt/md/json 自解析零 error。
  for (const spec of IMPORT_TYPE_SPECS) {
    for (const [ext, text] of [["txt", spec.templateTxt], ["md", spec.templateMd], ["json", spec.templateJson]] as const) {
      const parsed = parseTypedImport(text, spec.value);
      check(`${spec.value} ${ext} 模板自解析零错误`, parsed.errors.length === 0,
        parsed.errors.map((e) => `L${e.line} ${e.message}`).join("；"));
      check(`${spec.value} ${ext} 模板有条目`, parsed.entries.length > 0);
    }
  }
  // 字段修复：词块例句、词汇音标/例句、真 CSV、Markdown 表格。
  const chunkParsed = parseTypedImport(
    "take part in | 参加 | We take part in the game. | 我们参加比赛。", "chunk");
  eq("词块例句落 exampleEn", chunkParsed.entries[0]?.exampleEn, "We take part in the game.");
  const vocabParsed = parseTypedImport(
    "protect | 保护 | /prəˈtekt/ | We protect the earth. | 我们保护地球。", "vocabulary");
  eq("词汇音标字段", vocabParsed.entries[0]?.ipaUk, "/prəˈtekt/");
  eq("词汇例句字段", vocabParsed.entries[0]?.exampleEn, "We protect the earth.");
  const csvParsed = parseTypedImport(
    '"I have lived here, for years.",我住这里多年了', "sentence");
  eq("真 CSV 引号逗号不切分", csvParsed.entries[0]?.term, "I have lived here, for years.");
  const mdParsed = parseTypedImport(
    "| 词 | 释义 |\n| --- | --- |\n| **earth** | 地球 |", "vocabulary");
  check("Markdown 表格解析", mdParsed.entries.some((e) => e.term === "earth"));
  // 技能任务四子型 payload + 显式 chain 分发优先于标题。
  const skillParsed = parseTypedImport(
    IMPORT_TYPE_SPECS.find((s) => s.value === "skill")?.templateTxt ?? "", "skill");
  eq("技能模板四任务", skillParsed.entries.length, 4);
  eq("技能任务链序", skillParsed.entries.map((e) => e.skillChain).join(","),
    "reading,listening,speaking,writing");
  check("口语 payload 提纲词块", Boolean(
    (skillParsed.entries[2]?.payload as { chunks?: string[] })?.chunks?.length));
  check("写作 payload 槽位词数", Boolean(
    (skillParsed.entries[3]?.payload as { targetWords?: number })?.targetWords));
  eq("显式 chain 优先标题", detectSkillChain({
    kind: "custom", title: "话题：随便", unitTitle: "", itemType: "task",
    taskType: "speaking", skillChain: "writing",
  } as never), "writing");
  check("sanitize 递归剥答案",
    !JSON.stringify(sanitizePayload({ gist: { answerIndex: 1 }, a: [{ answerIndex: 2 }] }))
      .includes("answerIndex"));
  // 警告层：无释义/短文无主旨题是警告不是错误。
  const warnParsed = parseTypedImport("zzqqxx", "vocabulary");
  check("无释义警告", warnParsed.warnings.length > 0 && warnParsed.errors.length === 0);

  // 重建四门 + 对账 + 首组真材料 + 主线不变。
  const env = makeEnv();
  await env.call("importPresetCourses");
  await env.call("importBookCourses");
  await env.call("restructureCourses");
  const before = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  const rebuilt = await env.call("rebuildSkillCourses", { localDate: TODAY });
  eq("重建四门", rebuilt.courses.length, 4);
  eq("重建条数 24/24/24/20",
    rebuilt.courses.map((c: { after: number }) => c.after).join(","), "24,24,24,20");
  check("重建快照存在", Boolean(rebuilt.snapshotId));
  eq("重建不改当前课", rebuilt.currentCourseName,
    before.courses.find((c: { id: string }) => c.id === before.currentCourseId)?.name);
  eq("重建不改在学合计", rebuilt.activeDailyTotal, before.activeDailyTotal);
  const after = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  for (const [name, chain] of [
    ["阅读课", "reading"], ["听力课", "listening"],
    ["口语产出", "speaking"], ["写作课", "writing"],
  ] as const) {
    const course = after.courses.find((c: { name: string }) => c.name === name);
    eq(`${name} skillChain`, course.skillChain, chain);
    const q = await env.call("getCourseQueue", {
      courseId: course.id, localDate: TODAY, tzOffsetMinutes: TZ, limit: 5,
    });
    check(`${name} 首组真材料`, q.items.length > 0 &&
      q.items.every((i: { skillChain: string }) => i.skillChain === chain));
    check(`${name} 首组无答案下发`,
      q.items.every((i: { payloadJson: string | null }) =>
        !String(i.payloadJson ?? "").includes("answerIndex")));
    eq(`${name} 首条链`, detectSkillChain(q.items[0]), chain);
  }
  // 重构/全书导入不把旧方法条目塞回重建课。
  await env.call("importBookCourses");
  await env.call("restructureCourses");
  const again = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  eq("重构后阅读仍24",
    again.courses.find((c: { name: string }) => c.name === "阅读课").total, 24);
  eq("重构后写作仍20",
    again.courses.find((c: { name: string }) => c.name === "写作课").total, 20);

  // 七型往返：模板导入→导出 v3→再导入同构。
  for (const spec of IMPORT_TYPE_SPECS) {
    const preview = await env.call("previewCourseImport", {
      text: spec.templateTxt, courseType: spec.value,
    });
    const decisions = preview.entries
      .filter((e: { status: string }) => e.status !== "duplicate")
      .map((e: any) => ({
        term: e.term, meaning: e.meaning, unitTitle: e.unitTitle,
        action: e.status === "matched" ? "auto" : "custom",
        ...(e.matchedKind && e.matchedId
          ? { matchKind: e.matchedKind, matchId: e.matchedId } : {}),
        itemType: e.itemType, taskType: e.taskType ?? undefined,
        skillChain: e.skillChain ?? undefined,
        ipaUk: e.ipaUk || undefined, ipaUs: e.ipaUs || undefined,
        exampleEn: e.exampleEn || undefined, exampleZh: e.exampleZh || undefined,
        note: e.note || undefined, payloadJson: e.payloadJson,
      }));
    const committed = await env.call("commitCourseImport", {
      name: spec.demoName, coverColor: "teal", coverIcon: "book",
      dailyAmount: 2, mode: "sync", unitMode: "headings", unitSize: 20,
      setCurrent: false, active: false, courseType: spec.value,
      skillChain: preview.skillChain ?? undefined, decisions,
    });
    check(`${spec.value} 演示课导入`, committed.report.imported > 0);
    const exported = await env.call("exportCourse", { courseId: committed.courseId });
    const payload = JSON.parse(exported.json);
    eq(`${spec.value} 导出 v3`, payload.version, 3);
    const rePreview = await env.call("previewCourseImport", {
      text: exported.json, courseType: spec.value,
    });
    eq(`${spec.value} 再导入条数同构`, rePreview.entries.length, preview.entries.length);
    const undo = await env.call("undoCourseImport", { batchId: committed.batchId });
    eq(`${spec.value} 演示课可撤销`, undo.ok, true);
  }

  // 墓碑：删除后自动导入/重构不复活，显式重建恢复。
  const listNow = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  const listening = listNow.courses.find((c: { name: string }) => c.name === "听力课");
  await env.call("deleteCourse", { courseId: listening.id });
  await env.call("importPresetCourses");
  await env.call("importBookCourses");
  await env.call("restructureCourses");
  const afterDelete = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  check("删除听力课不复活",
    !afterDelete.courses.some((c: { name: string; archived: boolean }) =>
      c.name === "听力课" && !c.archived));
  const backup = await env.call("exportProgressData", { localDate: TODAY });
  check("备份含删除墓碑", backup.json.includes("deletionTombstones"));
  const rebuilt2 = await env.call("rebuildSkillCourses", { localDate: TODAY });
  check("显式重建清墓碑", rebuilt2.tombstonesCleared >= 1);
  const restored = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  eq("显式重建恢复听力24",
    restored.courses.find((c: { name: string }) => c.name === "听力课")?.total, 24);
}


// ---------- 治理修复：备考唯一在学 + 发布面收口 + 冷启动 ----------
group("治理修复（备考唯一在学/弃用下线/session跨天）");
{
  // 发布面：6 个弃用队列/评分动作已下线，统一走 gradeItem/课程队列。
  for (const name of [
    "getStudyQueue", "gradeWord", "getChunkQueue",
    "gradeChunk", "getPatternQueue", "gradePattern",
  ]) {
    check(`弃用动作已下线 ${name}`, !(name in Actions));
  }
  // 一次性治理/种子动作保留但标内部（新装种子与显式重建链仍需要）。
  const actionsText = readFileSync(join(ROOT, "server", "src", "actions.ts"), "utf8");
  for (const name of [
    "importPresetCourses", "importBookCourses",
    "importRootsCourse", "restructureCourses", "restoreExamSoleActive",
  ]) {
    const at = actionsText.indexOf(`${name}: defineAction`);
    check(`治理动作标内部 ${name}`,
      at >= 0 && actionsText.slice(at, at + 400).includes("内部治理"));
  }
  // 门禁名实：package.json test 指向本脚本，build 前置跑 test。
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  eq("package.json test 脚本", pkg.scripts?.test, "bun scripts/regression-test.ts");
  check("build 前置 test", String(pkg.scripts?.build ?? "").startsWith("bun run test &&"));
  // 冷启动文案与首屏口径标注（静态门禁，防回退）。
  const appText = readFileSync(join(ROOT, "client", "src", "App.tsx"), "utf8");
  const readingText = readFileSync(join(ROOT, "client", "src", "Reading.tsx"), "utf8");
  check("今日短文低覆盖标入门起步", appText.includes("入门起步"));
  check("阅读列表低覆盖标入门起步", readingText.includes("入门起步"));
  check("首屏本课/全局口径标注",
    appText.includes("本课已学") && appText.includes("全局已学单词"));
  check("超载逐门拆分+移出其他在学对齐入口",
    appText.includes("load.breakdown") && appText.includes("移出其他在学（进度保留）"));

  // session 跨天清理实测：昨日与损坏快照清掉，今日快照保留可续。
  const envS = makeEnv();
  await envS.call("saveSessionState", {
    key: "stale", stateJson: JSON.stringify({ localDate: "2026-12-20", pos: 3 }),
  });
  await envS.call("saveSessionState", {
    key: "today", stateJson: JSON.stringify({ localDate: TODAY, pos: 5 }),
  });
  await envS.call("saveSessionState", { key: "corrupt", stateJson: "{not-json" });
  await envS.call("getHome", { localDate: TODAY, tzOffsetMinutes: TZ });
  eq("跨天 session 已清理",
    (await envS.call("getSessionState", { key: "stale" })).stateJson, null);
  eq("损坏 session 已清理",
    (await envS.call("getSessionState", { key: "corrupt" })).stateJson, null);
  check("今日 session 保留",
    String((await envS.call("getSessionState", { key: "today" })).stateJson)
      .includes('"pos":5'));

  // 恢复备考唯一在学：四门在学漂移 → 备考当前唯一在学每日12，
  // 其余移出在学，进度/课程数不变，快照可撤销，复跑幂等。
  const env = makeEnv();
  await env.call("importPresetCourses");
  await env.call("rebuildSkillCourses", { localDate: TODAY });
  const word = W(0);
  await env.call("setWordState", {
    wordId: word.id, action: "known", localDate: TODAY, context: "manual",
  });
  // 真实漂移态：默认队列已移出在学，A1 为当前课。
  await env.call("updateCourse", { courseId: "builtin-default", active: false });
  await env.call("setCurrentCourse", { courseId: "cefr-A1" });
  await env.call("updateCourse", { courseId: "goal-备考", active: true });
  const drift = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  for (const name of ["写作课", "口语产出"]) {
    const c = drift.courses.find((x: { name: string }) => x.name === name);
    await env.call("updateCourse", { courseId: c.id, active: true });
  }
  const before = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  eq("漂移态当前课 A1", before.currentCourseId, "cefr-A1");
  eq("漂移态四门在学",
    before.courses.filter((c: { active: boolean; archived: boolean }) =>
      c.active && !c.archived).length, 4);
  const backupBefore = await env.call("exportProgressData", { localDate: TODAY });
  const preview = await env.call("previewBackup", { json: backupBefore.json });
  check("旧备份仍可预览导入", preview.version >= 1);
  const aligned = await env.call("restoreExamSoleActive", { localDate: TODAY });
  eq("对齐后当前备考", aligned.currentCourseId, "goal-备考");
  eq("备考每日12", aligned.dailyAmount, 12);
  eq("在学合计12", aligned.activeDailyTotal, 12);
  check("对齐存快照", Boolean(aligned.snapshotId));
  eq("移出三门", aligned.deactivated.length, 3);
  check("移出含 A1/写作/口语",
    ["CEFR A1 词层", "写作课", "口语产出"].every((n) =>
      aligned.deactivated.some((d: { name: string }) => d.name === n)));
  const after = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  eq("对齐后当前课备考", after.currentCourseId, "goal-备考");
  const actives = after.courses.filter(
    (c: { active: boolean; archived: boolean }) => c.active && !c.archived);
  eq("唯一在学", actives.length, 1);
  eq("唯一在学是备考", actives[0]?.id, "goal-备考");
  eq("课程数不变", after.courses.length, before.courses.length);
  const wordAfter = await env.call("getWord", { wordId: word.id });
  eq("进度保留（熟词本）", wordAfter.progress?.familiarity, "known");
  const snap = await env.call("getLatestBackupSnapshot");
  eq("最新快照是对齐前快照", snap.snapshot?.id, aligned.snapshotId);
  const rerun = await env.call("restoreExamSoleActive", { localDate: TODAY });
  eq("复跑幂等已对齐", rerun.alreadyAligned, true);
  eq("复跑不存新快照", rerun.snapshotId, "");
}


// ---------- 23. 命名常显 + 换主线含导入课 + 编辑补全 ----------
group("命名/主线/编辑补全");
{
  const { IMPORT_TYPE_SPECS, resolveImportCourseName, DEFAULT_IMPORT_COURSE_NAME } =
    await import("../server/src/import-templates");
  const { parseTypedImport } = await import("../server/src/typed-import");
  // 七型命名：txt/md 首行「课程名：」与 JSON name 一致。
  for (const spec of IMPORT_TYPE_SPECS) {
    const jsonName = JSON.parse(spec.templateJson).name as string;
    eq(`${spec.value} txt 首行课程名`, parseTypedImport(spec.templateTxt, spec.value).name, jsonName);
    eq(`${spec.value} md 首行课程名`, parseTypedImport(spec.templateMd, spec.value).name, jsonName);
    eq(`${spec.value} JSON 课程名`, parseTypedImport(spec.templateJson, spec.value).name, jsonName);
  }
  // 命名四路：手填 > 文件首行 > JSON > 默认。
  eq("命名手填优先", resolveImportCourseName("手填课", "文件课"), "手填课");
  const fileNamed = parseTypedImport("课程名：文件课\n# Unit 1\nprotect 保护", "vocabulary");
  eq("命名文件首行", fileNamed.name, "文件课");
  eq("首行不进条目", fileNamed.entries.length, 1);
  eq("命名文件路", resolveImportCourseName("", fileNamed.name), "文件课");
  eq("命名默认", resolveImportCourseName("", ""), DEFAULT_IMPORT_COURSE_NAME);
  eq("无命名行 name 空", parseTypedImport("protect 保护", "vocabulary").name, "");

  const env = makeEnv();
  const decisionsOf = (preview: any) =>
    preview.entries
      .filter((e: any) => e.status !== "duplicate")
      .map((e: any) => ({
        term: e.term, meaning: e.meaning, unitTitle: e.unitTitle,
        action: e.status === "matched" ? "auto" : "custom",
        ...(e.matchedKind && e.matchedId
          ? { matchKind: e.matchedKind, matchId: e.matchedId } : {}),
        itemType: e.itemType, taskType: e.taskType ?? undefined,
        skillChain: e.skillChain ?? undefined,
        ipaUk: e.ipaUk || undefined, ipaUs: e.ipaUs || undefined,
        exampleEn: e.exampleEn || undefined, exampleZh: e.exampleZh || undefined,
        note: e.note || undefined, payloadJson: e.payloadJson,
      }));
  // 新建空课：不加入在学、默认单元可见。
  const empty = await env.call("createCustomCourse", {
    name: "我的空课", courseType: "vocabulary", active: false,
  });
  const shelf1 = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  const emptyRow = shelf1.courses.find((c: any) => c.id === empty.courseId);
  eq("空课不加入在学", emptyRow.active, false);
  eq("空课总数0", emptyRow.total, 0);
  const detail1 = await env.call("getCourseDetail", {
    courseId: empty.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("空课默认单元", detail1.units.length, 1);
  eq("空课默认单元名", detail1.units[0]?.title, "未分组");
  // 导入追加 + 撤销只删追加。
  const prev = await env.call("previewCourseImport", {
    text: "课程名：不改名\n# Unit 1\nprotect 保护\nearth 地球",
    courseType: "vocabulary",
  });
  const appended = await env.call("appendCourseImport", {
    courseId: empty.courseId, decisions: decisionsOf(prev),
  });
  eq("追加导入2条", appended.report.imported, 2);
  const detail2 = await env.call("getCourseDetail", {
    courseId: empty.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("追加后总数2", detail2.course.total, 2);
  eq("追加不改课名", detail2.course.name, "我的空课");
  const undoAppend = await env.call("undoCourseImport", { batchId: appended.batchId });
  eq("追加可撤销", undoAppend.ok, true);
  const detail3 = await env.call("getCourseDetail", {
    courseId: empty.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("撤销追加回空课", detail3.course.total, 0);
  // 再追加 + 单元改名。
  await env.call("appendCourseImport", {
    courseId: empty.courseId, decisions: decisionsOf(prev),
  });
  const detail4 = await env.call("getCourseDetail", {
    courseId: empty.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const unit = detail4.units.find((u: any) => u.total > 0);
  await env.call("renameCourseUnit", {
    courseId: empty.courseId, unitId: unit.id, title: "环保主题",
  });
  const detail5 = await env.call("getCourseDetail", {
    courseId: empty.courseId, unitId: unit.id, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  check("单元改名生效", detail5.units.some((u: any) => u.title === "环保主题"));
  // 删条目只删引用：全局进度与他课引用保留。
  const protect = words.find((w) => w.word === "protect") as (typeof words)[number];
  await env.call("setWordState", {
    wordId: protect.id, action: "known", localDate: TODAY, context: "manual",
  });
  const other = await env.call("createCustomCourse", { name: "另一门课", active: false });
  await env.call("addItemToCourse", {
    courseId: other.courseId, kind: "word", itemId: String(protect.id),
  });
  const removed = await env.call("removeCourseItem", {
    courseId: empty.courseId, kind: "word", itemId: String(protect.id),
  });
  eq("删条目1条", removed.removed, 1);
  const detail6 = await env.call("getCourseDetail", {
    courseId: empty.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("删后本课剩1", detail6.course.total, 1);
  const wordAfter = await env.call("getWord", { wordId: protect.id });
  eq("删条目进度保留", wordAfter.progress?.familiarity, "known");
  const otherDetail = await env.call("getCourseDetail", {
    courseId: other.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("他课引用保留", otherDetail.course.total, 1);
  eq("他课已学口径保留", otherDetail.course.learned, 1);
  // 撤销恢复原单元。
  await env.call("addItemToCourse", {
    courseId: empty.courseId, kind: "word", itemId: String(protect.id),
    unitId: removed.unitId,
  });
  const detail7 = await env.call("getCourseDetail", {
    courseId: empty.courseId, unitId: unit.id, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("撤销恢复原单元", detail7.items.length, 2);
  // 内置课不可删条目/改单元/追加。
  for (const [label, name, args] of [
    ["内置删条目拒绝", "removeCourseItem", { courseId: "cefr-A1", kind: "word", itemId: String(protect.id) }],
    ["内置单元改名拒绝", "renameCourseUnit", { courseId: "cefr-A1", unitId: "x", title: "y" }],
    ["内置追加拒绝", "appendCourseImport", { courseId: "cefr-A1", decisions: decisionsOf(prev) }],
  ] as const) {
    let threw = false;
    try { await env.call(name, args as Record<string, unknown>); } catch { threw = true; }
    check(label, threw);
  }
  // 导入课设主线：今日口径只算本课。
  const prev2 = await env.call("previewCourseImport", {
    text: "# Unit 1\nprotect 保护\nearth 地球\nsave 拯救",
    courseType: "vocabulary",
  });
  const imported = await env.call("commitCourseImport", {
    name: "导入主线课", dailyAmount: 2, mode: "quota", unitMode: "headings",
    unitSize: 20, setCurrent: false, active: false,
    courseType: "vocabulary", decisions: decisionsOf(prev2),
  });
  await env.call("setCurrentCourse", { courseId: imported.courseId });
  const shelf2 = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  eq("导入课成主线", shelf2.currentCourseId, imported.courseId);
  eq("主线自动在学",
    shelf2.courses.find((c: any) => c.id === imported.courseId).active, true);
  const today = await env.call("getCourseToday", {
    courseId: imported.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("今日口径课名", today.courseName, "导入主线课");
  check("今日新词不超每日量", today.todayNew <= 2, `todayNew=${today.todayNew}`);
}

// ---------- 24. 课内查词添加（词/词块/句型搜索+批量加入+撤销） ----------
group("课内查词添加");
{
  const { chunks, patterns } = await dataset();
  const env = makeEnv();
  const empty = await env.call("createCustomCourse", {
    name: "中考词汇", courseType: "vocabulary", active: false,
  });
  const detail0 = await env.call("getCourseDetail", {
    courseId: empty.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const unitId = detail0.selectedUnitId as string;
  check("空课有落点单元", Boolean(unitId));
  const protect = words.find((w) => w.word === "protect") as (typeof words)[number];
  const chunk0 = chunks[0] as (typeof chunks)[number];
  const pattern0 = patterns[0] as (typeof patterns)[number];

  // 三类英文搜索都命中，且计数分开报。
  const wordSearch = await env.call("searchCourseCandidates", {
    courseId: empty.courseId, query: "protect", kind: "all",
  });
  check("搜词命中", wordSearch.items.some(
    (i: any) => i.kind === "word" && i.itemId === String(protect.id)));
  check("搜词计数", wordSearch.counts.word >= 1);
  const chunkSearch = await env.call("searchCourseCandidates", {
    courseId: empty.courseId, query: chunk0.chunk, kind: "chunk",
  });
  check("搜词块命中", chunkSearch.items.some(
    (i: any) => i.kind === "chunk" && i.itemId === chunk0.id));
  check("词块筛选只出词块",
    chunkSearch.items.every((i: any) => i.kind === "chunk"));
  const patternSearch = await env.call("searchCourseCandidates", {
    courseId: empty.courseId, query: pattern0.pattern, kind: "pattern",
  });
  check("搜句型命中", patternSearch.items.some(
    (i: any) => i.kind === "pattern" && i.itemId === pattern0.id));
  // 中文搜索 + 层级/主题浏览筛选。
  const zh = (protect.meaningsZh.match(/[\u4e00-\u9fff]{2}/) ?? ["保护"])[0];
  const zhSearch = await env.call("searchCourseCandidates", {
    courseId: empty.courseId, query: zh, kind: "word",
  });
  check("中文搜词有结果", zhSearch.total > 0, `zh=${zh} total=${zhSearch.total}`);
  const a1 = await env.call("searchCourseCandidates", {
    courseId: empty.courseId, query: "", kind: "word", cefr: "A1",
  });
  check("A1 浏览有结果", a1.total > 0);
  check("A1 浏览全是 A1", a1.items.every((i: any) => i.cefr === "A1"));
  check("词主题筛选项下发", a1.facets.includes("education"));
  const edu = await env.call("searchCourseCandidates", {
    courseId: empty.courseId, query: "", kind: "word", facet: "education",
  });
  check("主题筛选生效",
    edu.total > 0 && edu.items.every((i: any) => i.facet === "education"));

  // 加入前先有全局进度：批量加入只加引用，进度原样。
  await env.call("setWordState", {
    wordId: protect.id, action: "known", localDate: TODAY, context: "manual",
  });
  const batch = [
    { kind: "word", itemId: String(protect.id) },
    { kind: "chunk", itemId: chunk0.id },
    { kind: "pattern", itemId: pattern0.id },
  ];
  const added = await env.call("addItemsToCourse", {
    courseId: empty.courseId, unitId, items: batch,
  });
  eq("批量加入3条", added.added.length, 3);
  eq("批量加入无跳过", added.skipped, 0);
  eq("加入落当前单元", added.unitId, unitId);
  const detail1 = await env.call("getCourseDetail", {
    courseId: empty.courseId, unitId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("当前单元3条", detail1.items.length, 3);
  eq("已学只算原有进度", detail1.course.learned, 1);
  const wordAfter = await env.call("getWord", { wordId: protect.id });
  eq("加入不动全局进度", wordAfter.progress?.familiarity, "known");

  // 已在课内标示 + 重复加入拦截。
  const again = await env.call("searchCourseCandidates", {
    courseId: empty.courseId, query: "protect", kind: "word",
  });
  eq("已在课内标示",
    again.items.find((i: any) => i.itemId === String(protect.id))?.inCourse,
    true);
  const dup = await env.call("addItemsToCourse", {
    courseId: empty.courseId, unitId, items: batch,
  });
  eq("重复加入全跳过", dup.added.length, 0);
  eq("重复跳过计数", dup.skipped, 3);
  const detail2 = await env.call("getCourseDetail", {
    courseId: empty.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("重复加入总数不变", detail2.course.total, 3);

  // 撤销整批：只删引用，进度保留。
  const undone = await env.call("removeCourseItems", {
    courseId: empty.courseId, items: added.added,
  });
  eq("撤销移除3条", undone.removed, 3);
  const detail3 = await env.call("getCourseDetail", {
    courseId: empty.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("撤销后回空课", detail3.course.total, 0);
  const wordKept = await env.call("getWord", { wordId: protect.id });
  eq("撤销不动进度", wordKept.progress?.familiarity, "known");

  // 内置课不开放 + 不存在条目拒绝。
  for (const [label, name, args] of [
    ["内置查词拒绝", "searchCourseCandidates",
      { courseId: "cefr-A1", query: "protect", kind: "all" }],
    ["内置批量加入拒绝", "addItemsToCourse",
      { courseId: "cefr-A1", items: batch }],
    ["内置批量移除拒绝", "removeCourseItems",
      { courseId: "cefr-A1", items: batch }],
    ["不存在条目拒绝", "addItemsToCourse",
      { courseId: empty.courseId, items: [{ kind: "word", itemId: "99999999" }] }],
  ] as const) {
    let threw = false;
    try { await env.call(name, args as Record<string, unknown>); } catch { threw = true; }
    check(label, threw);
  }
}


// ---------- 25. 底座组课为主 + 导入只做材料（重构） ----------
group("底座组课与导入二分");
{
  const { MATERIAL_TYPE_SPECS, WORDLIST_TYPE_SPECS } = await import(
    "../server/src/import-templates"
  );
  const { GOAL_TOPIC_BOOST } = await import("../server/src/dataset");
  eq("材料五型", MATERIAL_TYPE_SPECS.length, 5);
  eq("词表匹配两型", WORDLIST_TYPE_SPECS.length, 2);
  check(
    "材料不含词汇/词块",
    MATERIAL_TYPE_SPECS.every(
      (s) => s.value !== "vocabulary" && s.value !== "chunk",
    ),
  );

  const env = makeEnv();
  const baseRule = (patch: Record<string, unknown> = {}) => ({
    version: 1, useFilter: true, kinds: ["word"], cefr: [], topics: [],
    categories: [], goals: [], minValue: 0, status: "all", query: "",
    picked: [], excluded: [], unitSize: 20, limit: 0, ...patch,
  });

  // 中考向预设命中数与底座独立计算一致。
  const zhongkaoRule = baseRule({
    cefr: ["A1", "A2", "B1"], goals: ["备考"],
  });
  const expectedZhongkao = words.filter(
    (w) =>
      ["A1", "A2", "B1"].includes(w.cefr) &&
      (GOAL_TOPIC_BOOST["备考"] ?? []).includes(w.topic),
  ).length;
  const preview = await env.call("previewBaseCourse", { rule: zhongkaoRule });
  eq("中考向命中数", preview.total, expectedZhongkao);
  eq("中考向全是词", preview.counts.word, expectedZhongkao);
  check("预览清单有已学标示字段", preview.sample.length > 0 &&
    typeof preview.sample[0].learned === "boolean");
  check("预览下发主题筛选项", preview.topics.length >= 10);
  check("预览下发类别筛选项", preview.categories.length >= 5);

  // 预设卡批量条数与逐条预览同口径（中考/高考/四六级/职场/口语/词块）。
  const presetRules = [
    zhongkaoRule,
    baseRule({ cefr: ["A2", "B1", "B2"], goals: ["备考"] }),
    baseRule({ cefr: ["B1", "B2", "C1"], goals: ["备考", "学术"] }),
    baseRule({ cefr: ["B1", "B2"], goals: ["职场"] }),
    baseRule({ cefr: ["A1", "A2"], goals: ["口语"] }),
    baseRule({ kinds: ["chunk"], cefr: ["A1", "A2", "B1"] }),
  ];
  const presetTotals = await env.call("previewBasePresets", { rules: presetRules });
  eq("预设条数个数", presetTotals.totals.length, presetRules.length);
  eq("预设中考条数同预览", presetTotals.totals[0], expectedZhongkao);
  for (let i = 1; i < presetRules.length; i++) {
    const single = await env.call("previewBaseCourse", { rule: presetRules[i] });
    eq(`预设${i}条数同预览`, presetTotals.totals[i], single.total);
    check(`预设${i}有命中`, single.total > 0);
  }
  // 构成拆解：条件命中 + 勾选额外 − 已排除 = 总数（无上限时）。
  const protectWord = words.find((w) => w.word === "protect") as (typeof words)[number];
  const breakdown = await env.call("previewBaseCourse", {
    rule: baseRule({
      cefr: ["A1", "A2", "B1"], goals: ["备考"],
      picked: [{ kind: "word", itemId: String(protectWord.id) }],
      excluded: [{ kind: "word", itemId: String(protectWord.id) }],
    }),
  });
  eq("拆解条件命中", breakdown.filterTotal, expectedZhongkao);
  check("勾选不被排除", breakdown.sample.some(
    (i: any) => i.kind === "word" && i.itemId === String(protectWord.id),
  ) || breakdown.total >= expectedZhongkao);
  eq("拆解恒等式", breakdown.filterTotal + breakdown.pickedExtra - breakdown.excludedApplied, breakdown.total);

  // 混合类型 + 上限 + 勾选并集 + 排除。
  const protect = words.find((w) => w.word === "protect") as (typeof words)[number];
  const mixed = await env.call("previewBaseCourse", {
    rule: baseRule({
      kinds: ["word", "chunk", "pattern"], cefr: ["A1"], limit: 30,
    }),
  });
  eq("混合上限截取", mixed.total, 30);
  // 自己挑类型筛选（用户实测回归）：默认残留的备考目标只筛词，
  // 绝不整类排除词块/句型；只选词块/句型必须出对应类型，
  // 混合清单样本三类都看得见，搜索按类型过滤、精确命中浮顶。
  {
    const { chunks, patterns } = await dataset();
    const chunkA1B1 = chunks.filter((c) => ["A1", "A2", "B1"].includes(c.cefr)).length;
    const patternA1B1 = patterns.filter((x) => ["A1", "A2", "B1"].includes(x.cefr)).length;
    const addChunk = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["word", "chunk"], cefr: ["A1", "A2", "B1"], goals: ["备考"] }),
    });
    eq("加词块后词仍按备考筛", addChunk.counts.word, expectedZhongkao);
    eq("加词块后词块全出", addChunk.counts.chunk, chunkA1B1);
    check("混合样本含词块", addChunk.sample.some((i: any) => i.kind === "chunk"));
    const onlyChunk = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["chunk"], cefr: ["A1", "A2", "B1"], goals: ["备考"] }),
    });
    eq("只选词块总数", onlyChunk.total, chunkA1B1);
    check("只选词块样本全词块", onlyChunk.sample.length > 0 &&
      onlyChunk.sample.every((i: any) => i.kind === "chunk"));
    const onlyPattern = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["pattern"], cefr: ["A1", "A2", "B1"], goals: ["备考"] }),
    });
    eq("只选句型总数", onlyPattern.total, patternA1B1);
    check("只选句型样本全句型", onlyPattern.sample.length > 0 &&
      onlyPattern.sample.every((i: any) => i.kind === "pattern"));
    const allChunk = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["chunk"] }),
    });
    eq("词块全层级=底座1100", allChunk.total, chunks.length);
    const allPattern = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["pattern"] }),
    });
    eq("句型全层级=底座400", allPattern.total, patterns.length);
    const mixedAll = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["word", "chunk", "pattern"], cefr: ["A1", "A2", "B1"] }),
    });
    eq("混合构成恒等", mixedAll.counts.word + mixedAll.counts.chunk + mixedAll.counts.pattern, mixedAll.total);
    for (const kind of ["word", "chunk", "pattern"]) {
      check(`混合样本含${kind}`, mixedAll.sample.some((i: any) => i.kind === kind));
    }
    // 类别筛选只筛词块/句型，不整类排除词（对称残留）。
    const someCategory = chunks[0]?.category as string;
    const catMixed = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["word", "chunk"], cefr: ["A1"], categories: [someCategory] }),
    });
    check("类别筛选不排除词", catMixed.counts.word > 0);
    check("类别筛选词块只留该类", catMixed.sample
      .filter((i: any) => i.kind === "chunk")
      .every((i: any) => i.facet === someCategory));
    // 混合上限按比例分配，不被词整类挤掉。
    const limited = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["word", "chunk", "pattern"], cefr: ["A1", "A2", "B1"], limit: 100 }),
    });
    eq("混合上限总数", limited.total, 100);
    check("混合上限含词块句型", limited.counts.chunk > 0 && limited.counts.pattern > 0);
    // 搜索按类型过滤 + 精确命中浮顶。
    const searchChunk = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["chunk"], query: "take" }),
    });
    check("搜词块只出词块", searchChunk.total > 0 &&
      searchChunk.sample.every((i: any) => i.kind === "chunk"));
    const searchExact = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["word", "chunk", "pattern"], query: "take off" }),
    });
    eq("搜take off命中词块", searchExact.counts.chunk, 1);
    check("搜take off样本首条即词块", searchExact.sample[0]?.title === "take off");
    // 勾选词块+句型成课引用类型正确。
    const aChunk = chunks[0] as (typeof chunks)[number];
    const aPattern = patterns[0] as (typeof patterns)[number];
    const pickedCourse = await env.call("createBaseCourse", {
      name: "勾选词块句型", mode: "snapshot", dailyAmount: 12,
      rule: baseRule({
        useFilter: false,
        picked: [
          { kind: "chunk", itemId: aChunk.id },
          { kind: "pattern", itemId: aPattern.id },
        ],
      }),
    });
    eq("勾选成课总数", pickedCourse.total, 2);
    // 构成计数含勾选额外条目，三类之和恒等于总数。
    const withPicked = await env.call("previewBaseCourse", {
      rule: baseRule({
        kinds: ["word"], cefr: ["A1"], goals: ["备考"],
        picked: [
          { kind: "chunk", itemId: aChunk.id },
          { kind: "pattern", itemId: aPattern.id },
        ],
      }),
    });
    eq("勾选额外计入构成", withPicked.counts.chunk + withPicked.counts.pattern, 2);
    eq("构成三类和=总数",
      withPicked.counts.word + withPicked.counts.chunk + withPicked.counts.pattern,
      withPicked.total);
    const pickedDetail = await env.call("getCourseDetail", {
      courseId: pickedCourse.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
    });
    check("勾选引用类型正确",
      pickedDetail.items.some((i: any) => i.kind === "chunk" && i.itemId === aChunk.id) &&
      pickedDetail.items.some((i: any) => i.kind === "pattern" && i.itemId === aPattern.id));
  }
  const pickedOnly = await env.call("previewBaseCourse", {
    rule: baseRule({
      useFilter: false,
      picked: [{ kind: "word", itemId: String(protect.id) }],
    }),
  });
  eq("只收勾选", pickedOnly.total, 1);
  eq("勾选条目正确", pickedOnly.sample[0].title, "protect");

  // 选择模型（用户截图回归：自己挑句型搜索勾选 3 条，却显示已选
  // 400）：筛选只决定浏览范围，默认只收勾选；整包显式加入才计入，
  // 勾选已在包内不重复计，撤销整包只留勾选。
  {
    const { patterns } = await dataset();
    const threePatterns = patterns.slice(0, 3).map((x) => ({
      kind: "pattern", itemId: x.id,
    }));
    // 只勾 3 条：合计就是 3，符合条件 400 只作浏览明示不计入。
    const pickedThree = await env.call("previewBaseCourse", {
      rule: baseRule({
        useFilter: false, kinds: ["pattern"], picked: threePatterns,
      }),
    });
    eq("勾选3条合计3", pickedThree.total, 3);
    eq("符合条件句型400不计入", pickedThree.filterTotal, patterns.length);
    eq("符合条件构成句型", pickedThree.filterCounts.pattern, patterns.length);
    eq("未整包加入无已在包内", pickedThree.pickedInPack.length, 0);
    const pickedThreeCourse = await env.call("createBaseCourse", {
      name: "勾选三句型", mode: "snapshot", dailyAmount: 12,
      rule: baseRule({
        useFilter: false, kinds: ["pattern"], picked: threePatterns,
      }),
    });
    eq("只勾3生成3条课", pickedThreeCourse.total, 3);
    // 整包加入 400：勾选的 3 条已在包内，不重复计数。
    const packAll = await env.call("previewBaseCourse", {
      rule: baseRule({
        useFilter: true, kinds: ["pattern"], picked: threePatterns,
      }),
    });
    eq("整包加入400", packAll.total, patterns.length);
    eq("整包内勾选不额外计", packAll.pickedExtra, 0);
    eq("勾选已在包内3条", packAll.pickedInPack.length, 3);
    // 整包 + 包外额外勾选：去重后 401。
    const packPlus = await env.call("previewBaseCourse", {
      rule: baseRule({
        useFilter: true, kinds: ["pattern"],
        picked: [...threePatterns, { kind: "word", itemId: String(protect.id) }],
      }),
    });
    eq("整包加额外勾选401", packPlus.total, patterns.length + 1);
    eq("额外勾选1条", packPlus.pickedExtra, 1);
    eq("包内勾选仍3条", packPlus.pickedInPack.length, 3);
    // 撤销整包：回到只收勾选的 4 条。
    const undoPack = await env.call("previewBaseCourse", {
      rule: baseRule({
        useFilter: false, kinds: ["pattern"],
        picked: [...threePatterns, { kind: "word", itemId: String(protect.id) }],
      }),
    });
    eq("撤销整包只留勾选", undoPack.total, 4);
    // 搜索行已在包内标示：带整包规则时句型行标 inPack，换词包则不标。
    const searchInPack = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["pattern"], query: "agree to do" }),
      packRule: baseRule({ useFilter: true, kinds: ["pattern"] }),
    });
    check("搜索行标示已在包内",
      searchInPack.sample.length > 0 &&
      searchInPack.sample.every((i: any) => i.inPack === true));
    const searchNotInPack = await env.call("previewBaseCourse", {
      rule: baseRule({ kinds: ["pattern"], query: "agree to do" }),
      packRule: baseRule({ useFilter: true, kinds: ["word"], cefr: ["A1"] }),
    });
    check("不在整包内不标示",
      searchNotInPack.sample.length > 0 &&
      searchNotInPack.sample.every((i: any) => i.inPack === false));
    // 预设整包不变：整包加入时符合条件 = 合计（无勾选/排除）。
    eq("预设整包符合条件等于合计", preview.filterTotal, preview.total);
  }
  const excludedPreview = await env.call("previewBaseCourse", {
    rule: baseRule({
      query: "protect",
      excluded: [{ kind: "word", itemId: String(protect.id) }],
    }),
  });
  check(
    "排除生效",
    !excludedPreview.sample.some(
      (i: any) => i.kind === "word" && i.itemId === String(protect.id),
    ),
  );

  // 快照课：只建引用、自动分单元、进度不变、之后条件变化不影响。
  await env.call("setWordState", {
    wordId: protect.id, action: "known", localDate: TODAY, context: "manual",
  });
  const snapshot = await env.call("createBaseCourse", {
    name: "中考词汇", rule: zhongkaoRule, mode: "snapshot", dailyAmount: 12,
  });
  eq("快照总数", snapshot.total, expectedZhongkao);
  check("快照自动分单元", snapshot.units > 1);
  const snapDetail = await env.call("getCourseDetail", {
    courseId: snapshot.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("快照详情总数", snapDetail.course.total, expectedZhongkao);
  eq("快照来源", snapDetail.course.sourceKind, "snapshot");
  eq("快照非规则课", snapDetail.course.isRule, false);
  const protectAfter = await env.call("getWord", { wordId: protect.id });
  eq("组课不动全局进度", protectAfter.progress?.familiarity, "known");
  // 再标一个命中词为生词，快照总数不变（清单已固定）。
  const another = words.find(
    (w) => ["A1", "A2", "B1"].includes(w.cefr) &&
      (GOAL_TOPIC_BOOST["备考"] ?? []).includes(w.topic) && w.id !== protect.id,
  ) as (typeof words)[number];
  await env.call("setWordState", {
    wordId: another.id, action: "unknown", localDate: TODAY, context: "manual",
  });
  const snapDetail2 = await env.call("getCourseDetail", {
    courseId: snapshot.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("快照不变", snapDetail2.course.total, expectedZhongkao);

  // 规则课：生词本动态更新，进度口径同内置（引用∩全局进度）。
  const ruleCourse = await env.call("createBaseCourse", {
    name: "我的生词本",
    rule: baseRule({
      kinds: ["word", "chunk", "pattern"], status: "newBook",
    }),
    mode: "rule", dailyAmount: 12,
  });
  eq("规则课生成", ruleCourse.isRule, true);
  const ruleDetail = await env.call("getCourseDetail", {
    courseId: ruleCourse.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("规则课来源", ruleDetail.course.sourceKind, "rule");
  check("规则课摘要明示", String(ruleDetail.course.ruleSummary).includes("生词本"));
  const ruleTotalBefore = ruleDetail.course.total as number;
  check("生词规则课含刚标生词", ruleTotalBefore >= 1);
  const third = words.find(
    (w) => w.id !== protect.id && w.id !== another.id,
  ) as (typeof words)[number];
  await env.call("setWordState", {
    wordId: third.id, action: "unknown", localDate: TODAY, context: "manual",
  });
  const ruleDetail2 = await env.call("getCourseDetail", {
    courseId: ruleCourse.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("规则课动态更新", ruleDetail2.course.total, ruleTotalBefore + 1);
  // 学会后离开生词规则课（动态增减是预期行为）。
  await env.call("setWordState", {
    wordId: third.id, action: "known", localDate: TODAY, context: "manual",
  });
  const ruleDetail3 = await env.call("getCourseDetail", {
    courseId: ruleCourse.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("规则课学会后减一", ruleDetail3.course.total, ruleTotalBefore);

  // 规则课手动增删/追加被拒；转快照后可编辑且总数不变。
  for (const [label, name, args] of [
    ["规则课查词拒绝", "searchCourseCandidates",
      { courseId: ruleCourse.courseId, query: "protect", kind: "all" }],
    ["规则课批量加入拒绝", "addItemsToCourse",
      { courseId: ruleCourse.courseId, items: [{ kind: "word", itemId: String(protect.id) }] }],
    ["规则课删条目拒绝", "removeCourseItem",
      { courseId: ruleCourse.courseId, kind: "word", itemId: String(another.id) }],
  ] as const) {
    let threw = false;
    try { await env.call(name, args as Record<string, unknown>); } catch { threw = true; }
    check(label, threw);
  }
  const frozen = await env.call("freezeRuleCourse", {
    courseId: ruleCourse.courseId,
  });
  eq("转快照总数不变", frozen.total, ruleTotalBefore);
  const frozenDetail = await env.call("getCourseDetail", {
    courseId: ruleCourse.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("转快照后来源", frozenDetail.course.sourceKind, "snapshot");
  eq("转快照后非规则", frozenDetail.course.isRule, false);
  eq("转快照后总数", frozenDetail.course.total, ruleTotalBefore);

  // 错词状态：答错进错误日志后规则预览命中。
  const wrongWord = words.find(
    (w) => w.id !== protect.id && w.id !== another.id && w.id !== third.id,
  ) as (typeof words)[number];
  await env.call("gradeItem", {
    kind: "word", id: String(wrongWord.id), grade: "again", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const wrongPreview = await env.call("previewBaseCourse", {
    rule: baseRule({ status: "wrong", query: wrongWord.word }),
  });
  check(
    "错词筛选命中",
    wrongPreview.sample.some(
      (i: any) => i.kind === "word" && i.itemId === String(wrongWord.id),
    ),
  );

  // 词表匹配：匹配底座只建引用不建自定义；未匹配建一次、复用不重复。
  const decisionsOf = (preview: any) =>
    preview.entries.map((e: any) => ({
      term: e.term, meaning: e.meaning, unitTitle: e.unitTitle,
      action: e.status === "duplicate" ? "skip" : e.status === "matched" ? "auto" : "custom",
      ...(e.matchedKind && e.matchedId
        ? { matchKind: e.matchedKind, matchId: e.matchedId }
        : {}),
      itemType: e.itemType, payloadJson: e.payloadJson,
    }));
  const listText = "# Unit 1\nprotect 保护\nearth 地球\nzzqqxxnotaword 不存在的词";
  const listPreview = await env.call("previewCourseImport", {
    text: listText, courseType: "vocabulary",
  });
  const matchedCourse = await env.call("commitCourseImport", {
    name: "外部词表", coverColor: "blue", coverIcon: "book",
    dailyAmount: 5, mode: "quota", unitMode: "headings", unitSize: 20,
    setCurrent: false, active: false, courseType: "vocabulary",
    decisions: decisionsOf(listPreview),
  });
  eq("词表匹配底座2条", matchedCourse.report.matched, 2);
  eq("词表未匹配建自定义1条", matchedCourse.report.createdCustom, 1);
  const matchedDetail = await env.call("getCourseDetail", {
    courseId: matchedCourse.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("词表课来源", matchedDetail.course.sourceKind, "wordlist");
  eq("词表课总数", matchedDetail.course.total, 3);
  const customCountBefore = (await env.db.select().from(schema.customItems)).length;
  const listPreview2 = await env.call("previewCourseImport", {
    text: listText, courseType: "vocabulary",
  });
  const matchedCourse2 = await env.call("commitCourseImport", {
    name: "外部词表二", coverColor: "blue", coverIcon: "book",
    dailyAmount: 5, mode: "quota", unitMode: "headings", unitSize: 20,
    setCurrent: false, active: false, courseType: "vocabulary",
    decisions: decisionsOf(listPreview2),
  });
  eq("词表再导入不新建自定义", matchedCourse2.report.createdCustom, 0);
  eq(
    "自定义条目总数不变",
    (await env.db.select().from(schema.customItems)).length,
    customCountBefore,
  );

  // 词表匹配健壮性：大小写/空格/词性音标尾巴/美英拼写/词形变体/
  // 连字符空格/斜杠备选都归一到底座，预览明示 via，落库只建引用。
  const variantText = [
    "# Unit 1",
    "PROTECT v. 保护",
    "education /ˌedʒuˈkeɪʃn/ n. 教育",
    "color 颜色",
    "meter 计价器",
    "arrivals 到达",
    "delayed 延误的",
    "utilities 水电费",
    "check in 入住登记",
    "pick up 取回",
    "level / elevation 标高",
    "baggage claim 行李提取",
    "protect 保护",
  ].join("\n");
  const variantPreview = await env.call("previewCourseImport", {
    text: variantText, courseType: "vocabulary",
  });
  eq("变体预览匹配底座10条", variantPreview.summary.matchedBase, 10);
  eq("变体预览未匹配1条", variantPreview.summary.unmatched, 1);
  eq("变体预览重复1条", variantPreview.summary.duplicate, 1);
  const viaOf = (term: string) =>
    variantPreview.entries.find((e: any) => e.term === term)?.matchVia;
  eq("color美英拼写归一", viaOf("color"), "spelling");
  eq("arrivals词形归一", viaOf("arrivals"), "inflection");
  eq("check in写法归一", viaOf("check in"), "normalized");
  eq("斜杠备选归一", viaOf("level / elevation"), "alternative");
  const customBeforeVariant = (await env.db.select().from(schema.customItems)).length;
  const variantCourse = await env.call("commitCourseImport", {
    name: "变体词表", coverColor: "blue", coverIcon: "book",
    dailyAmount: 5, mode: "quota", unitMode: "headings", unitSize: 20,
    setCurrent: false, active: false, courseType: "vocabulary",
    decisions: decisionsOf(variantPreview),
  });
  eq("变体落库匹配底座10条", variantCourse.report.matched, 10);
  eq("变体落库只建1个扩展", variantCourse.report.createdCustom, 1);
  eq(
    "变体落库自定义只多1",
    (await env.db.select().from(schema.customItems)).length,
    customBeforeVariant + 1,
  );
  const variantItems = (await env.db.select().from(schema.courseItems))
    .filter((r: any) => r.courseId === variantCourse.courseId);
  check(
    "变体引用全指向底座或唯一扩展",
    variantItems.filter((r: any) => r.kind !== "custom").length === 10 &&
      variantItems.filter((r: any) => r.kind === "custom").length === 1,
  );
  check(
    "底座引用无释义覆盖",
    variantItems.every((r: any) => !r.meaningOverride),
  );
  check(
    "词表释义进课内备注",
    variantItems.some((r: any) => (r.note ?? "").includes("词表释义")),
  );
  const variantDetail = await env.call("getCourseDetail", {
    courseId: variantCourse.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  check(
    "详情显示底座释义非词表覆盖",
    variantDetail.items.some(
      (i: any) => i.title === "colour" && i.meaningsZh.includes("颜色") && i.ipaUk.length > 0,
    ),
  );
  // 落库复核：客户端把底座词决策成 custom 也强制转底座引用。
  const rematchCourse = await env.call("commitCourseImport", {
    name: "复核词表", coverColor: "blue", coverIcon: "book",
    dailyAmount: 5, mode: "quota", unitMode: "headings", unitSize: 20,
    setCurrent: false, active: false, courseType: "vocabulary",
    decisions: [
      { term: "environment", meaning: "环境", unitTitle: "U1", action: "custom", itemType: "word" },
      { term: "rules", meaning: "规定", unitTitle: "U1", action: "custom", itemType: "word" },
    ],
  });
  eq("落库复核转底座2条", rematchCourse.report.matched, 2);
  eq("落库复核不建自定义", rematchCourse.report.createdCustom, 0);
  // 追加预览已在课内标记。
  const appendPreview = await env.call("previewCourseImport", {
    text: "environment 环境\nzzqqxx 无",
    courseType: "vocabulary",
    targetCourseId: rematchCourse.courseId,
  });
  eq("追加预览已在课内1条", appendPreview.summary.inCourse, 1);

  // 存量对账：模拟旧逻辑建的重复自定义 + 释义覆盖，修复后改底座、
  // 进度合并，撤销恢复原样，自定义条目不删。
  const legacyCustomId = "custom-legacy-color";
  await env.db.insert(schema.customItems).values({
    id: legacyCustomId, word: "color", meaningsZh: "颜色",
    itemType: "word", sourceCourseId: rematchCourse.courseId,
  });
  await env.db.insert(schema.courseItems).values({
    courseId: rematchCourse.courseId, unitId: null, kind: "custom",
    itemId: legacyCustomId, sortOrder: 99,
  });
  await env.db.insert(schema.customProgress).values({
    customId: legacyCustomId, status: "review", reps: 3,
    correctCount: 3, familiarity: "known", confidence: "midHigh",
    intervalDays: 30,
  });
  const legacyDetail = await env.call("getCourseDetail", {
    courseId: rematchCourse.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("对账计划可匹配1条", legacyDetail.baseRepair.matchable, 1);
  const repair = await env.call("repairCourseBaseRefs", {
    courseId: rematchCourse.courseId,
  });
  eq("对账改回底座1条", repair.repointed, 1);
  eq("对账进度合并1条", repair.progressMerged, 1);
  const colourWord = words.find((w) => w.word === "colour") as (typeof words)[number];
  const colourProgress = (await env.db.select().from(schema.wordProgress))
    .find((r: any) => r.wordId === colourWord.id);
  check(
    "对账后底座进度保留",
    Boolean(colourProgress) && colourProgress.reps >= 3 &&
      colourProgress.familiarity === "known",
  );
  check(
    "对账不删自定义条目",
    (await env.db.select().from(schema.customItems))
      .some((r: any) => r.id === legacyCustomId),
  );
  const undoRepair = await env.call("undoCourseBaseRepair", {
    batchId: repair.batchId,
  });
  check("对账撤销恢复", undoRepair.restored >= 1);
  check(
    "撤销后自定义引用回来",
    (await env.db.select().from(schema.courseItems)).some(
      (r: any) => r.courseId === rematchCourse.courseId && r.kind === "custom" && r.itemId === legacyCustomId,
    ),
  );

  // 旧七型导出兼容：词汇课导出 JSON 再导入走词表匹配同构；
  // 规则课导出带 rule 字段，条目清单可再导入。
  const exported = await env.call("exportCourse", {
    courseId: matchedCourse.courseId,
  });
  const payload = JSON.parse(exported.json);
  eq("导出带来源", payload.sourceKind, "wordlist");
  const rePreview = await env.call("previewCourseImport", {
    text: exported.json, courseType: "vocabulary",
  });
  eq("旧导出再导入条数", rePreview.entries.length, 3);
  const ruleExportCourse = await env.call("createBaseCourse", {
    name: "规则导出课",
    rule: baseRule({ cefr: ["A1"], limit: 5 }),
    mode: "rule", dailyAmount: 5,
  });
  const ruleExported = await env.call("exportCourse", {
    courseId: ruleExportCourse.courseId,
  });
  const rulePayload = JSON.parse(ruleExported.json);
  check("规则课导出带规则", Boolean(rulePayload.rule));
  eq("规则课导出带来源", rulePayload.sourceKind, "rule");

  // 材料课来源标记 + 备份含 rule_json。
  const passagePreview = await env.call("previewCourseImport", {
    text: "# Unit 1\n## A Trip\nAnna took a train to the sea. She walked and felt calm.\n中文：安娜坐火车去海边。她散步，感到平静。",
    courseType: "passage",
  });
  const passageCourse = await env.call("commitCourseImport", {
    name: "我的短文", coverColor: "blue", coverIcon: "book",
    dailyAmount: 2, mode: "quota", unitMode: "headings", unitSize: 20,
    setCurrent: false, active: false, courseType: "passage",
    decisions: decisionsOf(passagePreview),
  });
  const passageDetail = await env.call("getCourseDetail", {
    courseId: passageCourse.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("材料课来源", passageDetail.course.sourceKind, "material");
  const backup = await env.call("exportProgressData", { localDate: TODAY });
  check("备份含 ruleJson", backup.json.includes("ruleJson"));
  check("备份含 sourceKind", backup.json.includes("sourceKind"));
}

// ---------- 批1：P0 账本与泄漏 ----------
group("批1 撤销账本与答错回流");
{
  const env = makeEnv();
  const w = W(300);
  const g = await env.call("gradeItem", {
    kind: "word", id: String(w.id), grade: "hard", mode: "course",
    mistakes: ["spell"], sentence: `I use ${w.word} every day.`,
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("评分产生错误行", (await env.db.select().from(schema.errorLog)).length, 1);
  check("造句点亮主动", (await env.db.select().from(schema.activeMarks)).length >= 1);
  eq("造句已保存", (await env.db.select().from(schema.userSentences)).length, 1);
  await env.call("undoGrade", { logId: g.logId });
  eq("撤销回滚进度", (await env.db.select().from(schema.wordProgress)).length, 0);
  eq("撤销回滚错误日志", (await env.db.select().from(schema.errorLog)).length, 0);
  eq("撤销回滚主动标记", (await env.db.select().from(schema.activeMarks)).length, 0);
  eq("撤销回滚造句", (await env.db.select().from(schema.userSentences)).length, 0);

  // 非最新评分不可撤销
  const w2 = W(301);
  const g1 = await env.call("gradeItem", {
    kind: "word", id: String(w2.id), grade: "good", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  await env.call("gradeItem", {
    kind: "word", id: String(w2.id), grade: "hard", mode: "course",
    localDate: TODAY, tzOffsetMinutes: TZ,
  });
  let threw = false;
  try { await env.call("undoGrade", { logId: g1.logId }); } catch { threw = true; }
  check("非最新评分撤销被拒", threw);
  eq("被拒后进度不变", (await env.db.select().from(schema.wordProgress))[0].confidence, "midLow");

  // kind 白名单：knowledge 日志不可撤销、不误伤词块进度
  await env.db.insert(schema.reviewLog).values({
    kind: "knowledge", itemId: "a01", mode: "reading", grade: "hard",
    correct: 0, prevStateJson: "{}", localDate: TODAY,
  });
  const kLog = (await env.db.select().from(schema.reviewLog)).at(-1);
  threw = false;
  try { await env.call("undoGrade", { logId: kLog.id }); } catch { threw = true; }
  check("knowledge 日志撤销被拒", threw);
  eq("词块进度未被误伤", (await env.db.select().from(schema.chunkProgress)).length, 0);
}
{
  // 到期口径统一计入 custom：今日/统计/课程/日历/队列一致
  const env = makeEnv();
  const course = await env.call("commitCourseImport", {
    name: "到期口径课", dailyAmount: 5, mode: "quota", unitMode: "none",
    setCurrent: false, active: true,
    decisions: [{ term: "zzduecustom", meaning: "到期自定义", unitTitle: "", action: "custom" }],
  });
  const item = (await env.db.select().from(schema.customItems))[0];
  await env.db.insert(schema.customProgress).values({
    customId: item.id, status: "review", reps: 1, familiarity: "new",
    confidence: "midLow", dueAt: new Date("2026-12-20T00:00:00Z"), scheduleVersion: 1,
  });
  const home = await env.call("getHome", { localDate: TODAY, tzOffsetMinutes: TZ });
  eq("今日 dueCustom=1", home.dueCustom, 1);
  eq("forecast30 首日含 custom", home.forecast30[0].custom, 1);
  const stats = await env.call("getStats", { localDate: TODAY, tzOffsetMinutes: TZ });
  check("统计 forecast7 首日含 custom", stats.forecast7[0].due >= 1);
  const list = await env.call("listCourses", { localDate: TODAY, tzOffsetMinutes: TZ });
  eq("课程 due 含 custom", list.courses.find((c: any) => c.id === course.courseId).due, 1);
  const today = await env.call("getCourseToday", {
    courseId: course.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("课程今日 due 含 custom", today.due, 1);
  const day = await env.call("getDueDay", {
    date: TODAY, courseId: course.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("日历 counts.custom=1", day.counts.custom, 1);
  const queue = await env.call("getCourseQueue", {
    courseId: course.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("队列 dueInCourse 含 custom", queue.dueInCourse, 1);
}
{
  // 阅读主旨答错入错误日志、不置 mastered；重复提交防重复
  const env = makeEnv();
  await env.db.insert(schema.customItems).values({
    id: "passage-article-a01-morning-market", word: "清晨的市场",
    itemType: "passage", taskType: "passage", skillChain: "reading",
  });
  const wrong = await env.call("completeReading", {
    articleId: "a01-morning-market", mode: "extensive", minutes: 4,
    gistChoice: 1, localDate: TODAY,
  });
  eq("主旨答错判定", wrong.gistCorrect, false);
  const errs = await env.db.select().from(schema.errorLog);
  eq("主旨答错入错误日志", errs.length, 1);
  const prog = (await env.db.select().from(schema.customProgress))
    .find((p: any) => p.customId === "passage-article-a01-morning-market");
  check("答错不置 mastered", !prog || prog.status !== "mastered");
  const dup = await env.call("completeReading", {
    articleId: "a01-morning-market", mode: "extensive", minutes: 9,
    gistChoice: 1, localDate: TODAY,
  });
  eq("相同提交判重复", dup.duplicate, true);
  eq("重复不新增阅读记录", (await env.db.select().from(schema.readingRecords)).length, 1);
  eq("重复不新增错误行", (await env.db.select().from(schema.errorLog)).length, 1);
  const again = await env.call("completeReading", {
    articleId: "a01-morning-market", mode: "extensive", minutes: 4,
    gistChoice: 0, retell: { topic: "市场", key: "", example: "", conclusion: "" },
    localDate: TODAY,
  });
  eq("不同提交非重复", again.duplicate, false);
  eq("答对后 mastered", (await env.db.select().from(schema.customProgress))
    .find((p: any) => p.customId === "passage-article-a01-morning-market").status, "mastered");
}
{
  // 诊断/词块诊断答错入错误日志
  const env = makeEnv();
  const w = W(310);
  await env.call("submitDiagnostic", {
    answers: [{ wordId: w.id, rating: "会", correct: false }],
    markKnown: false, localDate: TODAY,
  });
  let errs = await env.db.select().from(schema.errorLog);
  eq("诊断答错入错误日志", errs.filter((e: any) => e.sourceMode === "diagnostic").length, 1);
  const { chunks } = await dataset();
  await env.call("submitChunkDiagnostic", {
    answers: [{ chunkId: chunks[0].id, can: false }], localDate: TODAY,
  });
  errs = await env.db.select().from(schema.errorLog);
  eq("词块诊断答错入错误日志", errs.filter((e: any) => e.kind === "chunk").length, 1);
}

// ---------- 批2：口径与流程 ----------
group("批2 今日配额与周复盘口径");
{
  // 今日新词扣今日已学：学满每日量后队列不再给新词
  const env = makeEnv();
  const terms = [W(320), W(321), W(322), W(323)];
  const course = await env.call("commitCourseImport", {
    name: "配额课", dailyAmount: 2, mode: "quota", unitMode: "none",
    setCurrent: false, active: true,
    decisions: terms.map((t) => ({ term: t.word, meaning: "", unitTitle: "", action: "auto" })),
  });
  let queue = await env.call("getCourseQueue", {
    courseId: course.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("首组新词=每日量", queue.items.length, 2);
  for (const t of terms.slice(0, 2)) {
    await env.call("gradeItem", {
      kind: "word", id: String(t.id), grade: "good", mode: "course",
      localDate: TODAY, tzOffsetMinutes: TZ,
    });
  }
  queue = await env.call("getCourseQueue", {
    courseId: course.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("今日已学满后无新词", queue.items.length, 0);
  eq("队列报今日已学新词", queue.todayNewLearned, 2);
  eq("队列剩余新词 0", queue.remainingNew, 0);
  const today = await env.call("getCourseToday", {
    courseId: course.courseId, localDate: TODAY, tzOffsetMinutes: TZ,
  });
  eq("今日行新词 0", today.todayNew, 0);
  eq("今日任务 0", today.taskTotal, 0);
  check("任务 0 明示原因", typeof today.emptyReason === "string" && today.emptyReason.length > 0);
}
{
  // 周复盘：模糊不计答对、单列
  const env = makeEnv();
  const seed = (grade: string, itemId: string) =>
    env.db.insert(schema.reviewLog).values({
      kind: "word", itemId, mode: "course", grade,
      correct: grade === "again" ? 0 : 1, eventType: "check", localDate: TODAY,
    });
  await seed("good", "1"); await seed("easy", "2");
  await seed("hard", "3"); await seed("again", "4");
  const center = await env.call("getReviewCenter", { localDate: TODAY });
  eq("周复盘模糊单列计数", center.week.hardCount, 1);
  check("周复盘正确率不含模糊", center.week.accuracy === 50, `实际 ${center.week.accuracy}`);
}
{
  // 规则课错词只认未解决错误
  const env = makeEnv();
  const w = W(330);
  await env.call("gradeItem", {
    kind: "word", id: String(w.id), grade: "hard", mode: "course",
    mistakes: ["spell"], localDate: TODAY, tzOffsetMinutes: TZ,
  });
  const rule = {
    version: 1, useFilter: true, kinds: ["word"], cefr: [], topics: [],
    categories: [], goals: [], minValue: 0, status: "wrong", query: "",
    picked: [], excluded: [], unitSize: 20, limit: 0,
  };
  const preview1 = await env.call("previewBaseCourse", { rule });
  check("未解决错词进规则课", preview1.total >= 1);
  await env.db.update(schema.errorLog).set({ resolved: 1 });
  const preview2 = await env.call("previewBaseCourse", { rule });
  eq("已解决错词出规则课", preview2.total, 0);
}

// ---------- 批3：连接处治理 ----------
group("批3 会话失效与治理清理");
{
  const env = makeEnv();
  const course = await env.call("createCustomCourse", { name: "会话课", active: false });
  await env.call("saveSessionState", {
    key: `five-course-${course.courseId}-course-v2`,
    stateJson: JSON.stringify({ entries: [], index: 0 }),
  });
  await env.call("saveSessionState", { key: "unrelated-key", stateJson: "{}" });
  await env.call("deleteCourse", { courseId: course.courseId });
  const gone = await env.call("getSessionState", {
    key: `five-course-${course.courseId}-course-v2`,
  });
  eq("删课清对应会话", gone.stateJson, null);
  const kept = await env.call("getSessionState", { key: "unrelated-key" });
  check("无关会话保留", kept.stateJson !== null);
  // 同名新建清墓碑
  check("删课写墓碑", (await env.db.select().from(schema.deletionTombstones)).length >= 1);
  await env.call("createCustomCourse", { name: "会话课", active: false });
  eq("同名新建清墓碑",
    (await env.db.select().from(schema.deletionTombstones))
      .filter((t: any) => t.courseName === "会话课").length, 0);
}
{
  // 恢复校验：会话条目已不在课内则过滤
  const env = makeEnv();
  const wIn = W(340); const wOut = W(341);
  const course = await env.call("commitCourseImport", {
    name: "恢复校验课", dailyAmount: 5, mode: "quota", unitMode: "none",
    setCurrent: false, active: false,
    decisions: [{ term: wIn.word, meaning: "", unitTitle: "", action: "auto" }],
  });
  await env.call("saveSessionState", {
    key: `five-course-${course.courseId}-course-v2`,
    stateJson: JSON.stringify({
      entries: [
        { item: { kind: "word", id: String(wOut.id) }, flow: {} },
        { item: { kind: "word", id: String(wIn.id) }, flow: {} },
      ],
      index: 0, viewingIndex: null,
    }),
  });
  const restored = await env.call("getSessionState", {
    key: `five-course-${course.courseId}-course-v2`,
  });
  const parsed = JSON.parse(restored.stateJson);
  eq("已删条目被过滤", parsed.entries.length, 1);
  eq("保留课内条目", parsed.entries[0].item.id, String(wIn.id));
}
{
  // 治理预览 + 清理 + 撤销；引用中条目永不算孤儿
  const env = makeEnv();
  const course = await env.call("commitCourseImport", {
    name: "治理课", dailyAmount: 5, mode: "quota", unitMode: "none",
    setCurrent: false, active: false,
    decisions: [{ term: "zzkeptcustom", meaning: "保留", unitTitle: "", action: "custom" }],
  });
  void course;
  await env.db.insert(schema.customItems).values({
    id: "orphan-1", word: "zzorphan", meaningsZh: "孤儿",
  });
  await env.db.insert(schema.customProgress).values({
    customId: "orphan-1", status: "review", reps: 2, familiarity: "new",
  });
  await env.db.insert(schema.importBatches).values({
    id: "batch-dead", courseId: "course-gone", summaryJson: "{}",
    createdCustomIdsJson: "[]", undone: 0,
  });
  const preview = await env.call("getGovernancePreview", { localDate: TODAY });
  eq("预览孤儿 1", preview.orphanItems.count, 1);
  eq("预览孤儿带进度 1", preview.orphanItems.withProgress, 1);
  eq("预览已删批次 1", preview.deletedBatches.count, 1);
  const cleaned = await env.call("applyGovernanceCleanup", {
    localDate: TODAY, categories: ["orphans", "deletedBatches"],
  });
  eq("清理孤儿 1", cleaned.orphans, 1);
  eq("清理批次 1", cleaned.deletedBatches, 1);
  check("引用中条目保留",
    (await env.db.select().from(schema.customItems)).some((i: any) => i.word === "zzkeptcustom"));
  check("孤儿已删",
    !(await env.db.select().from(schema.customItems)).some((i: any) => i.id === "orphan-1"));
  await env.call("undoRestore", { snapshotId: cleaned.snapshotId });
  check("撤销恢复孤儿",
    (await env.db.select().from(schema.customItems)).some((i: any) => i.id === "orphan-1"));
  check("撤销恢复批次",
    (await env.db.select().from(schema.importBatches)).some((b: any) => b.id === "batch-dead"));
}
{
  // course_items 唯一约束 + 重复添加不崩
  const env = makeEnv();
  const idx = env.sqlite
    .query("SELECT name FROM sqlite_master WHERE type='index' AND name='course_items_course_kind_item_unique'")
    .all();
  eq("唯一索引存在", idx.length, 1);
  const w = W(350);
  const course = await env.call("createCustomCourse", {
    name: "唯一课", active: false, item: { kind: "word", itemId: String(w.id) },
  });
  await env.db.insert(schema.courseItems).values({
    courseId: course.courseId, kind: "word", itemId: String(w.id), sortOrder: 9,
  }).onConflictDoNothing();
  eq("重复引用不新增",
    (await env.db.select().from(schema.courseItems))
      .filter((r: any) => r.courseId === course.courseId).length, 1);
}
{
  // 导入全 skip 不建空课
  const env = makeEnv();
  let threw = false;
  try {
    await env.call("commitCourseImport", {
      name: "全跳过课", dailyAmount: 5, mode: "quota", unitMode: "none",
      setCurrent: false, active: false,
      decisions: [{ term: "zzskipme", meaning: "", unitTitle: "", action: "skip" }],
    });
  } catch { threw = true; }
  check("全 skip 导入被拒", threw);
  eq("全 skip 不建课", (await env.db.select().from(schema.courses)).length, 0);
}
{
  // 旧备份不绕墓碑 + 自增键自然键重映射
  const envA = makeEnv();
  const course = await envA.call("commitCourseImport", {
    name: "墓碑课", dailyAmount: 5, mode: "quota", unitMode: "none",
    setCurrent: false, active: false,
    decisions: [{ term: W(360).word, meaning: "", unitTitle: "", action: "auto" }],
  });
  void course;
  const exported = await envA.call("exportProgressData", { localDate: TODAY });
  const envB = makeEnv();
  const c2 = await envB.call("createCustomCourse", { name: "墓碑课", active: false });
  await envB.call("deleteCourse", { courseId: c2.courseId });
  await envB.call("restoreBackup", {
    json: exported.json, strategy: "skip", localDate: TODAY,
  });
  eq("旧备份不复活已删课",
    (await envB.db.select().from(schema.courses))
      .filter((c: any) => c.name === "墓碑课").length, 0);
}
{
  // 静态门禁：泄漏遮盖与会话键含范围
  const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
  const five = read("client/src/FiveStep.tsx");
  check("五步回看学读步遮盖", /learn/.test(five) && /read/.test(five) && five.includes("previous"));
  const review = read("client/src/ReviewCenter.tsx");
  check("错误重做详解作答后才现", review.includes("revealed"));
  const practice = read("client/src/Practice.tsx");
  check("纯听 aria 去词形", practice.includes("标记当前条目不熟"));
  check("对对碰会话键含范围", practice.includes("practice-match-"));
  check("听写会话键含范围", practice.includes("practice-dictation-"));
  check("随身听会话键含范围", practice.includes("practice-listen-"));
  const reading = read("client/src/Reading.tsx");
  check("阅读会话按篇保存", reading.includes("reading-${articleId}") || reading.includes("reading-"));
  const quiz = read("client/src/Quiz.tsx");
  check("冲刺计时入快照", quiz.includes("remainSec"));
  const app = read("client/src/App.tsx");
  check("今日行明示多在学口径", app.includes("今日行只算本课"));
  check("到期分批明示", app.includes("分 {dueBatches} 组") || app.includes("dueBatches"));
  const me = read("client/src/Me.tsx");
  check("治理清理 UI 先预览", me.includes("预览清理清单"));
}
{
  // 源码 ZIP 与 README 新鲜度门禁
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  check("README 记最新迁移 0027", readme.includes("0027"));
  const zipPath = join(ROOT, "client/src/assets/english-learning-app-source.zip");
  check("源码 ZIP 存在", existsSync(zipPath));
  if (existsSync(zipPath)) {
    const { execSync } = await import("node:child_process");
    const listing = execSync(`python3 -c "import zipfile,sys; print('\\n'.join(zipfile.ZipFile(sys.argv[1]).namelist()))" "${zipPath}"`, { encoding: "utf8" });
    check("ZIP 含最新迁移", listing.includes("0027"));
    check("ZIP 含回归测试", listing.includes("regression-test"));
    const zipReadme = execSync(`python3 -c "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); n=[x for x in z.namelist() if x.endswith('README.md')][0]; print(z.read(n).decode())" "${zipPath}"`, { encoding: "utf8" });
    check("ZIP 内 README 与工作区一致", zipReadme.trim() === readme.trim());
  }
}

// ---------- 汇总 ----------
console.log(`\n==== 回归测试：通过 ${passed}，失败 ${failed} ====`);
if (failures.length > 0) {
  console.log("失败清单:");
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
