// 课程区核心（第 1.5 批）：词库是基座，课程只是对基座条目的有序引用。
// 内置课程由规则生成引用清单（与自定义课程同构呈现），自定义课程的引用
// 落在 course_units/course_items。进度永远只有全局一份：课程进度 =
// 引用与全局 progress 的交集实时计算，同词多课只学一次、各课都算数。
import type { Ctx } from "@hatch/space-sdk";
import { asc, eq } from "drizzle-orm";
import {
CHUNK_CATEGORY_ORDER,
PATTERN_CATEGORY_ORDER,
confidenceOf,
isDue,
loadSettings,
shiftDate,
type AnyProgressRow,
} from "./core";
import { CEFR_LEVELS, GOAL_TOPIC_BOOST, cefrIndex, dataset } from "./dataset";
import * as schema from "./schema";

export type RefKind = "word" | "chunk" | "pattern" | "custom";

export interface CourseRef {
kind: RefKind;
itemId: string;
unitId: string;
unitTitle: string;
sortOrder: number;
note: string | null;
meaningOverride: string | null;
}

export type CourseRow = typeof schema.courses.$inferSelect;

const UNIT_SIZE = 20;

interface BuiltinDef {
id: string;
name: string;
group: string;
coverColor: string;
coverIcon: string;
daily: (s: typeof schema.settings.$inferSelect) => number;
}

export const BUILTIN_COURSES: BuiltinDef[] = [
{
id: "builtin-default",
name: "我的当前队列",
group: "默认",
coverColor: "blue",
coverIcon: "compass",
daily: (s) => s.dailyNew,
},
...CEFR_LEVELS.map((level, i) => ({
id: `cefr-${level}`,
name: `CEFR ${level} 词层`,
group: "CEFR 分层",
coverColor: ["green", "teal", "blue", "indigo", "purple", "pink"][i]?? "blue",
coverIcon: "layers",
daily: (s: typeof schema.settings.$inferSelect) => s.dailyNew,
})),
...["备考", "职场", "口语", "学术"].map((goal, i) => ({
id: `goal-${goal}`,
name: `${goal}目标课`,
group: "目标画像",
coverColor: ["orange", "blue", "green", "purple"][i]?? "blue",
coverIcon: "target",
daily: (s: typeof schema.settings.$inferSelect) => s.dailyNew,
})),
{
id: "builtin-chunks",
name: "词块课",
group: "词块与句型",
coverColor: "teal",
coverIcon: "blocks",
daily: (s) => s.chunkDaily || 5,
},
{
id: "patterns-collocation",
name: "搭配句型课",
group: "词块与句型",
coverColor: "indigo",
coverIcon: "link",
daily: (s) => s.patternDaily || 5,
},
{
id: "patterns-grammar",
name: "语法句型课",
group: "词块与句型",
coverColor: "purple",
coverIcon: "braces",
daily: (s) => s.patternDaily || 5,
},
];

/** 内置课程行懒创建（只增不改）：老用户无感，当前 CEFR 队列即默认课。 */
export async function ensureBuiltinCourses(ctx: Ctx): Promise<void> {
const db = ctx.db<typeof schema>();
const settings = await loadSettings(ctx);
const existing = await db.select({ id: schema.courses.id}).from(schema.courses);
const have = new Set(existing.map((r) => r.id));
const now = new Date();
for (const [i, def] of BUILTIN_COURSES.entries()) {
if (have.has(def.id)) continue;
await db.insert(schema.courses).values({
id: def.id,
name: def.name,
type: "builtin",
builtinKey: def.id,
coverColor: def.coverColor,
coverIcon: def.coverIcon,
dailyAmount: Math.max(1, def.daily(settings)),
mode: "quota",
sortOrder: i,
archived: 0,
active: def.id === "builtin-default"? 1: 0,
createdAt: now,
updatedAt: now,
});
}
// 起始层/目标画像与所选课程对齐（只读展示的真值）：当前课是
// CEFR/目标课时同步对应字段；画像未定但已有在学目标课时与之对齐。
// 只在不一致时写，不动学习数据。
{
const rows = await db.select().from(schema.courses);
const patch: { startCefr?: string; goalProfile?: string } = {};
const currentId = settings.currentCourseId ?? "";
if (currentId.startsWith("cefr-")) {
const level = currentId.slice(5);
if (level && settings.startCefr !== level) patch.startCefr = level;
}
if (currentId.startsWith("goal-")) {
const goal = currentId.slice(5);
if (goal && settings.goalProfile !== goal) patch.goalProfile = goal;
} else if (settings.goalProfile === "未定") {
const activeGoal = ["备考", "职场", "口语", "学术"].find((goal) =>
rows.some(
(r) => r.id === `goal-${goal}` && r.active !== 0 && r.archived === 0,
),
);
if (activeGoal) patch.goalProfile = activeGoal;
}
if (patch.startCefr || patch.goalProfile) {
await db
.update(schema.settings)
.set({ ...patch, updatedAt: new Date() })
.where(eq(schema.settings.id, 1));
}
}
}

export async function getCourseRow(
ctx: Ctx,
courseId: string,
): Promise<CourseRow> {
await ensureBuiltinCourses(ctx);
const db = ctx.db<typeof schema>();
const rows = await db
.select()
.from(schema.courses)
.where(eq(schema.courses.id, courseId));
const row = rows[0];
if (!row) throw new Error("没有这门课程");
return row;
}

function withUnits(
refs: { kind: RefKind; itemId: string}[],
unitSize = UNIT_SIZE,
): CourseRef[] {
return refs.map((r, i) => {
const unitIndex = Math.floor(i / unitSize);
const start = unitIndex * unitSize + 1;
const end = Math.min(refs.length, start + unitSize - 1);
return {
...r,
unitId: `u${unitIndex}`,
unitTitle: `第 ${unitIndex + 1} 单元 · ${start}–${end}`,
sortOrder: i,
note: null,
meaningOverride: null,
};
});
}

/** 内置课引用清单：规则生成，顺序即学习顺序。 */
export async function builtinRefs(
key: string,
settings: typeof schema.settings.$inferSelect,
): Promise<CourseRef[]> {
const { words, chunks, patterns} = await dataset();
if (key === "builtin-default") {
const startIdx = cefrIndex(settings.startCefr);
const boost = new Set(GOAL_TOPIC_BOOST[settings.goalProfile]?? []);
const list = words
.filter((w) => cefrIndex(w.cefr) >= startIdx)
.sort(
(a, b) =>
cefrIndex(a.cefr) - cefrIndex(b.cefr) ||
b.valueScore + (boost.has(b.topic)? 2: 0) -
(a.valueScore + (boost.has(a.topic)? 2: 0)) ||
a.queueNo - b.queueNo,
);
return withUnits(list.map((w) => ({ kind: "word" as const, itemId: String(w.id)})));
}
if (key.startsWith("cefr-")) {
const level = key.slice(5);
const list = words
.filter((w) => w.cefr === level)
.sort((a, b) => b.valueScore - a.valueScore || a.queueNo - b.queueNo);
return withUnits(list.map((w) => ({ kind: "word" as const, itemId: String(w.id)})));
}
if (key.startsWith("goal-")) {
const goal = key.slice(5);
const topics = new Set(GOAL_TOPIC_BOOST[goal]?? []);
const list = words
.filter((w) => topics.has(w.topic))
.sort(
(a, b) =>
cefrIndex(a.cefr) - cefrIndex(b.cefr) ||
b.valueScore - a.valueScore ||
a.queueNo - b.queueNo,
);
return withUnits(list.map((w) => ({ kind: "word" as const, itemId: String(w.id)})));
}
if (key === "builtin-chunks") {
const rank = (c: string) => {
const i = CHUNK_CATEGORY_ORDER.indexOf(c);
return i < 0? CHUNK_CATEGORY_ORDER.length: i;
};
const list = [...chunks].sort(
(a, b) =>
rank(a.category) - rank(b.category) ||
(a.variantOf? 1: 0) - (b.variantOf? 1: 0) ||
cefrIndex(a.cefr) - cefrIndex(b.cefr) ||
a.chunk.localeCompare(b.chunk),
);
return withUnits(list.map((c) => ({ kind: "chunk" as const, itemId: c.id})));
}
if (key === "patterns-collocation" || key === "patterns-grammar") {
const group = key === "patterns-collocation"? "搭配句型": "语法句型";
const order = group === "搭配句型"? CHUNK_CATEGORY_ORDER: PATTERN_CATEGORY_ORDER;
const rank = (c: string) => {
const i = order.indexOf(c);
return i < 0? order.length: i;
};
const list = patterns
.filter((p) => p.group === group)
.sort(
(a, b) =>
rank(a.category) - rank(b.category) ||
cefrIndex(a.cefr) - cefrIndex(b.cefr) ||
a.pattern.localeCompare(b.pattern),
);
return withUnits(list.map((p) => ({ kind: "pattern" as const, itemId: p.id})));
}
return [];
}

/** 一门课程的全部有序引用（内置规则生成 / 自定义读 course_items）。 */
export async function courseRefs(
ctx: Ctx,
course: CourseRow,
): Promise<CourseRef[]> {
if (course.type === "builtin" && course.builtinKey) {
const settings = await loadSettings(ctx);
return builtinRefs(course.builtinKey, settings);
}
const db = ctx.db<typeof schema>();
const units = await db
.select()
.from(schema.courseUnits)
.where(eq(schema.courseUnits.courseId, course.id))
.orderBy(asc(schema.courseUnits.sortOrder));
const unitTitle = new Map(units.map((u) => [u.id, u.title]));
const items = await db
.select()
.from(schema.courseItems)
.where(eq(schema.courseItems.courseId, course.id))
.orderBy(asc(schema.courseItems.sortOrder), asc(schema.courseItems.id));
return items.map((it) => ({
kind: it.kind,
itemId: it.itemId,
unitId: it.unitId?? "u0",
unitTitle: (it.unitId && unitTitle.get(it.unitId)) || "全部条目",
sortOrder: it.sortOrder,
note: it.note,
meaningOverride: it.meaningOverride,
}));
}

export interface ProgressMaps {
word: Map<number, AnyProgressRow>;
chunk: Map<string, AnyProgressRow>;
pattern: Map<string, AnyProgressRow>;
custom: Map<string, AnyProgressRow>;
customItems: Map<string, typeof schema.customItems.$inferSelect>;
}

export async function loadProgressMaps(ctx: Ctx): Promise<ProgressMaps> {
const db = ctx.db<typeof schema>();
const [wp, cp, pp, xp, xi] = await Promise.all([
db.select().from(schema.wordProgress),
db.select().from(schema.chunkProgress),
db.select().from(schema.patternProgress),
db.select().from(schema.customProgress),
db.select().from(schema.customItems),
]);
return {
word: new Map(wp.map((p) => [p.wordId, p])),
chunk: new Map(cp.map((p) => [p.chunkId, p])),
pattern: new Map(pp.map((p) => [p.patternId, p])),
custom: new Map(xp.map((p) => [p.customId, p])),
customItems: new Map(xi.map((p) => [p.id, p])),
};
}

export function progressOf(
ref: { kind: RefKind; itemId: string},
maps: ProgressMaps,
): AnyProgressRow | undefined {
if (ref.kind === "word") return maps.word.get(Number(ref.itemId));
if (ref.kind === "chunk") return maps.chunk.get(ref.itemId);
if (ref.kind === "pattern") return maps.pattern.get(ref.itemId);
return maps.custom.get(ref.itemId);
}

export const isLearned = (p: AnyProgressRow | undefined): boolean =>
Boolean(p && (p.reps > 0 || p.familiarity === "known"));
export const isUnlearned = (p: AnyProgressRow | undefined): boolean =>
!p || (p.reps === 0 && p.familiarity!== "known");

export interface CourseSummary {
total: number;
learned: number;
known: number;
mastered: number;
newBook: number;
due: number;
remaining: number;
percent: number;
unitCount: number;
finishDate: string | null;
kinds: Record<RefKind, number>;
}

/** 课程进度 = 引用 ∩ 全局进度，实时计算，不落任何副本。 */
export function summarizeRefs(
refs: CourseRef[],
maps: ProgressMaps,
dailyAmount: number,
localDate: string,
dueBefore: Date,
): CourseSummary {
let learned = 0;
let known = 0;
let mastered = 0;
let newBook = 0;
let due = 0;
const kinds: Record<RefKind, number> = { word: 0, chunk: 0, pattern: 0, custom: 0};
const units = new Set<string>();
for (const ref of refs) {
kinds[ref.kind] += 1;
units.add(ref.unitId);
const p = progressOf(ref, maps);
if (isLearned(p)) learned += 1;
if (p?.familiarity === "known") known += 1;
if (p?.familiarity === "known" && p.status === "mastered") mastered += 1;
if (p?.familiarity === "new") newBook += 1;
if (isDue(p, dueBefore)) due += 1;
}
const total = refs.length;
const remaining = total - learned;
// 完成日期口径（与客户端 Dashboard 推算共用）：今天算第 1 天，
// 还需天数 = ceil(剩余未学 / 每日量)，预计学完日 = 今天 + 天数 - 1。
// 每日量为 0（暂停推进）不推算，finishDate 为 null 由界面明示。
const days =
remaining <= 0 || dailyAmount <= 0
? 0
: Math.ceil(remaining / dailyAmount);
return {
total,
learned,
known,
mastered,
newBook,
due,
remaining,
percent: total > 0? Math.round((learned / total) * 1000) / 10: 0,
unitCount: units.size,
finishDate:
total === 0 || dailyAmount <= 0
? null
: remaining <= 0
? localDate
: shiftDate(localDate, days - 1),
kinds,
};
}

export async function courseSummary(
ctx: Ctx,
course: CourseRow,
maps: ProgressMaps,
localDate: string,
dueBefore: Date,
): Promise<CourseSummary> {
const refs = await courseRefs(ctx, course);
return summarizeRefs(refs, maps, course.dailyAmount, localDate, dueBefore);
}

export interface RefDisplay {
title: string;
ipaUk: string;
ipaUs: string;
cefr: string;
meaningsZh: string;
exampleEn: string;
exampleZh: string;
example2En: string;
example2Zh: string;
facet: string;
valueScore: number;
}

/** 引用 → 基座条目展示（自定义词条读基座扩展区）。 */
export async function resolveRefDisplay(
ref: CourseRef,
maps: ProgressMaps,
): Promise<RefDisplay | null> {
const { wordById, chunkById, patternById} = await dataset();
if (ref.kind === "word") {
const w = wordById.get(Number(ref.itemId));
if (!w) return null;
return {
title: w.word,
ipaUk: w.ipaUk,
ipaUs: w.ipaUs,
cefr: w.cefr,
meaningsZh: ref.meaningOverride || w.meaningsZh,
exampleEn: w.example1En,
exampleZh: w.example1Zh,
example2En: w.example2En,
example2Zh: w.example2Zh,
facet: w.topic,
valueScore: w.valueScore,
};
}
if (ref.kind === "chunk") {
const c = chunkById.get(ref.itemId);
if (!c) return null;
return {
title: c.chunk,
ipaUk: c.ipaUk,
ipaUs: c.ipaUs,
cefr: c.cefr,
meaningsZh: ref.meaningOverride || c.meaningsZh,
exampleEn: c.example1En,
exampleZh: c.example1Zh,
example2En: c.example2En,
example2Zh: c.example2Zh,
facet: c.category,
valueScore: 0,
};
}
if (ref.kind === "pattern") {
const p = patternById.get(ref.itemId);
if (!p) return null;
return {
title: p.pattern,
ipaUk: "",
ipaUs: "",
cefr: p.cefr,
meaningsZh: ref.meaningOverride || p.meaningsZh,
exampleEn: p.example1En,
exampleZh: p.example1Zh,
example2En: p.example2En,
example2Zh: p.example2Zh,
facet: `${p.group} · ${p.category}`,
valueScore: 0,
};
}
const x = maps.customItems.get(ref.itemId);
if (!x) return null;
return {
title: x.word,
ipaUk: x.ipaUk,
ipaUs: x.ipaUs,
cefr: "自定义",
meaningsZh: ref.meaningOverride || x.meaningsZh,
exampleEn: x.exampleEn,
exampleZh: x.exampleZh,
example2En: "",
example2Zh: "",
facet: "自定义词条",
valueScore: 0,
};
}

// ---------- 自定义导入：解析 → 预览 → 处理未匹配 → 生成 ----------

export interface ImportEntry {
index: number;
unitTitle: string;
term: string;
meaning: string;
kindHint: string;
itemIdHint: string;
status: "matched" | "unmatched" | "duplicate";
matchedKind: RefKind | null;
matchedId: string | null;
matchedTitle: string;
learned: boolean;
inOtherCourses: number;
candidates: { id: number; word: string; cefr: string; meaningsZh: string}[];
}

export interface ParsedImport {
name: string;
entries: { unitTitle: string; term: string; meaning: string; kindHint: string; itemIdHint: string}[];
}

function parseTextLine(line: string): { term: string; meaning: string} | null {
const raw = line.trim().replace(/^[-*•\d.)、\s]+/, "").trim();
if (!raw) return null;
// 制表符 / 逗号分隔（CSV 首个逗号；引号包裹简单处理）
const tabParts = raw.split("\t").map((s) => s.trim()).filter(Boolean);
if (tabParts.length >= 2) {
return { term: (tabParts[0]?? "").replace(/^"|"$/g, ""), meaning: tabParts.slice(1).join(" ")};
}
const comma = raw.match(/^"?([^",]+)"?\s*,\s*(.+)$/);
if (comma && /[一-鿿]/.test(comma[2]?? "")) {
return { term: (comma[1]?? "").trim(), meaning: (comma[2]?? "").trim()};
}
const dash = raw.match(/^(.+?)\s+[-—–:：]\s+(.+)$/);
if (dash && /[一-鿿]/.test(dash[2]?? "")) {
return { term: (dash[1]?? "").trim(), meaning: (dash[2]?? "").trim()};
}
// 英文词/短语 + 空格 + 中文释义
const mixed = raw.match(/^([A-Za-z][^一-鿿]*?)\s+([一-鿿].*)$/);
if (mixed) {
return { term: (mixed[1]?? "").trim(), meaning: (mixed[2]?? "").trim()};
}
return { term: raw, meaning: ""};
}

export function parseImportText(text: string): ParsedImport {
const trimmed = text.trim();
if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
try {
const data = JSON.parse(trimmed) as unknown;
const root = (Array.isArray(data)? { items: data}: data) as {
name?: string;
title?: string;
units?: { title?: string; name?: string; items?: unknown[]}[];
items?: unknown[];
};
const entries: ParsedImport["entries"] = [];
const pushItem = (unitTitle: string, item: unknown) => {
if (typeof item === "string") {
const parsed = parseTextLine(item);
if (parsed) entries.push({ unitTitle, term: parsed.term, meaning: parsed.meaning, kindHint: "", itemIdHint: ""});
return;
}
if (item && typeof item === "object") {
const o = item as Record<string, unknown>;
const term = String(o.term?? o.word?? o.title?? o.chunk?? o.pattern?? "").trim();
if (!term) return;
entries.push({
unitTitle,
term,
meaning: String(o.meaning?? o.meaningsZh?? o.zh?? "").trim(),
kindHint: String(o.kind?? "").trim(),
itemIdHint: String(o.itemId?? o.id?? "").trim(),
});
}
};
for (const unit of root.units?? []) {
const title = String(unit.title?? unit.name?? "单元").trim() || "单元";
for (const item of unit.items?? []) pushItem(title, item);
}
for (const item of root.items?? []) pushItem("", item);
return { name: String(root.name?? root.title?? "").trim(), entries};
} catch {
// 不是合法 JSON 就按文本解析，不静默失败
}
}
const entries: ParsedImport["entries"] = [];
let unitTitle = "";
for (const line of text.split(/\r?\n/)) {
const t = line.trim();
if (!t) continue;
const heading =
t.match(/^#{1,3}\s+(.+)$/)??
t.match(/^(unit\s*\d+.*)$/i)??
t.match(/^$/);
if (heading) {
unitTitle = (heading[1]?? "").trim();
continue;
}
const parsed = parseTextLine(t);
if (parsed && parsed.term) {
entries.push({ unitTitle, term: parsed.term, meaning: parsed.meaning, kindHint: "", itemIdHint: ""});
}
}
return { name: "", entries};
}

function editDistance(a: string, b: string): number {
const m = a.length;
const n = b.length;
if (Math.abs(m - n) > 2) return 99;
const dp = Array.from({ length: m + 1}, (_, i) => i);
for (let j = 1; j <= n; j++) {
let prev = dp[0]?? 0;
dp[0] = j;
for (let i = 1; i <= m; i++) {
const cur = dp[i]?? 0;
dp[i] = Math.min(
(dp[i]?? 0) + 1,
(dp[i - 1]?? 0) + 1,
prev + (a[i - 1] === b[j - 1]? 0: 1),
);
prev = cur;
}
}
return dp[m]?? 99;
}

function stemCandidates(term: string): string[] {
const t = term.toLowerCase();
const out = new Set<string>();
const rules: [RegExp, string][] = [
[/ies$/, "y"],
[/ied$/, "y"],
[/ing$/, ""],
[/ing$/, "e"],
[/ed$/, ""],
[/ed$/, "e"],
[/es$/, ""],
[/s$/, ""],
[/er$/, ""],
[/est$/, ""],
[/ly$/, ""],
[/ness$/, ""],
[/ment$/, ""],
[/tion$/, "te"],
[/ation$/, "ate"],
];
for (const [re, rep] of rules) {
if (re.test(t)) out.add(t.replace(re, rep));
}
// 双写辅音还原 running -> run
const dbl = t.match(/^(.+)([bcdfghjklmnpqrstvwxz])\2(ing|ed|er|est)$/);
if (dbl) out.add(`${dbl[1]}${dbl[2]}`);
return [...out].filter((s) => s.length >= 2);
}

export async function importPreview(
ctx: Ctx,
text: string,
): Promise<{ name: string; entries: ImportEntry[]; summary: { total: number; matched: number; unmatched: number; duplicate: number; learned: number; inOtherCourses: number; units: number } }> {
const parsed = parseImportText(text);
const { words, chunks, patterns} = await dataset();
const maps = await loadProgressMaps(ctx);
const db = ctx.db<typeof schema>();
const existingItems = await db.select().from(schema.courseItems);
const refCount = new Map<string, number>();
for (const it of existingItems) {
const key = `${it.kind}:${it.itemId}`;
refCount.set(key, (refCount.get(key)?? 0) + 1);
}
const wordByName = new Map<string, (typeof words)[number]>();
for (const w of words) {
const k = w.word.toLowerCase();
if (!wordByName.has(k)) wordByName.set(k, w);
}
const chunkByName = new Map(chunks.map((c) => [c.chunk.toLowerCase(), c]));
const patternByName = new Map(patterns.map((p) => [p.pattern.toLowerCase(), p]));
const customByName = new Map(
[...maps.customItems.values()].map((x) => [x.word.toLowerCase(), x]),
);
const seen = new Set<string>();
const entries: ImportEntry[] = [];
let candidateBudget = 300;
for (const [index, e] of parsed.entries.entries()) {
const termKey = e.term.toLowerCase();
let matchedKind: RefKind | null = null;
let matchedId: string | null = null;
let matchedTitle = "";
// 导出 JSON 带 kind+itemId 时按引用精确匹配
if (e.kindHint && e.itemIdHint) {
if (e.kindHint === "word" && words.some((w) => String(w.id) === e.itemIdHint)) {
matchedKind = "word"; matchedId = e.itemIdHint;
} else if (e.kindHint === "chunk" && chunks.some((c) => c.id === e.itemIdHint)) {
matchedKind = "chunk"; matchedId = e.itemIdHint;
} else if (e.kindHint === "pattern" && patterns.some((p) => p.id === e.itemIdHint)) {
matchedKind = "pattern"; matchedId = e.itemIdHint;
} else if (e.kindHint === "custom" && maps.customItems.has(e.itemIdHint)) {
matchedKind = "custom"; matchedId = e.itemIdHint;
}
if (matchedKind) matchedTitle = e.term;
}
if (!matchedKind) {
const w = wordByName.get(termKey);
const c = chunkByName.get(termKey);
const p = patternByName.get(termKey);
const x = customByName.get(termKey);
if (w && e.kindHint!== "chunk" && e.kindHint!== "pattern") {
matchedKind = "word"; matchedId = String(w.id); matchedTitle = w.word;
} else if (c) {
matchedKind = "chunk"; matchedId = c.id; matchedTitle = c.chunk;
} else if (p) {
matchedKind = "pattern"; matchedId = p.id; matchedTitle = p.pattern;
} else if (x) {
matchedKind = "custom"; matchedId = x.id; matchedTitle = x.word;
}
}
const dedupeKey = matchedKind && matchedId? `${matchedKind}:${matchedId}`: `term:${termKey}`;
const duplicate = seen.has(dedupeKey);
seen.add(dedupeKey);
const learned =
matchedKind && matchedId
? isLearned(progressOf({ kind: matchedKind, itemId: matchedId}, maps))
: false;
const candidates: ImportEntry["candidates"] = [];
if (!matchedKind && candidateBudget > 0) {
candidateBudget -= 1;
const found = new Map<number, (typeof words)[number]>();
for (const stem of stemCandidates(e.term)) {
const w = wordByName.get(stem);
if (w) found.set(w.id, w);
}
// 词族包含该词形 / 拼写相近（同首字母，编辑距离 ≤2）
const first = termKey[0]?? "";
for (const w of words) {
if (found.size >= 5) break;
const name = w.word.toLowerCase();
if (name[0]!== first) continue;
if (w.wordFamily.toLowerCase().includes(termKey) || editDistance(termKey, name) <= 2) {
found.set(w.id, w);
}
}
for (const w of [...found.values()].slice(0, 5)) {
candidates.push({ id: w.id, word: w.word, cefr: w.cefr, meaningsZh: w.meaningsZh});
}
}
entries.push({
index,
unitTitle: e.unitTitle,
term: e.term,
meaning: e.meaning,
kindHint: e.kindHint,
itemIdHint: e.itemIdHint,
status: duplicate? "duplicate": matchedKind? "matched": "unmatched",
matchedKind,
matchedId,
matchedTitle,
learned,
inOtherCourses:
matchedKind && matchedId
? (refCount.get(`${matchedKind}:${matchedId}`)?? 0)
: 0,
candidates,
});
}
const summary = {
total: entries.length,
matched: entries.filter((e) => e.status === "matched").length,
unmatched: entries.filter((e) => e.status === "unmatched").length,
duplicate: entries.filter((e) => e.status === "duplicate").length,
learned: entries.filter((e) => e.learned && e.status!== "duplicate").length,
inOtherCourses: entries.filter((e) => e.inOtherCourses > 0 && e.status!== "duplicate").length,
units: new Set(entries.map((e) => e.unitTitle).filter(Boolean)).size,
};
return { name: parsed.name, entries, summary};
}

export interface ImportDecision {
term: string;
meaning: string;
unitTitle: string;
action: "auto" | "skip" | "custom" | "match";
matchKind?: string;
matchId?: string;
ipaUk?: string;
exampleEn?: string;
exampleZh?: string;
}

const uid = (prefix: string) =>
`${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** 生成自定义课程：只写引用与新建自定义词条，不动任何已有进度。 */
export async function importCommit(
ctx: Ctx,
args: {
name: string;
coverColor: string;
coverIcon: string;
dailyAmount: number;
mode: "sync" | "quota";
unitMode: "headings" | "everyN" | "none";
unitSize: number;
decisions: ImportDecision[];
setCurrent: boolean;
},
): Promise<{ courseId: string; batchId: string; report: { total: number; imported: number; matched: number; createdCustom: number; reusedCustom: number; skipped: number; units: number } }> {
const db = ctx.db<typeof schema>();
const { words, chunks, patterns} = await dataset();
const maps = await loadProgressMaps(ctx);
const wordByName = new Map(words.map((w) => [w.word.toLowerCase(), w]));
const chunkByName = new Map(chunks.map((c) => [c.chunk.toLowerCase(), c]));
const patternByName = new Map(patterns.map((p) => [p.pattern.toLowerCase(), p]));
const customByName = new Map(
[...maps.customItems.values()].map((x) => [x.word.toLowerCase(), x]),
);
const courseId = uid("course");
const batchId = uid("import");
const now = new Date();
const existingCourses = await db.select({ sortOrder: schema.courses.sortOrder}).from(schema.courses);
const maxSort = existingCourses.reduce((m, r) => Math.max(m, r.sortOrder), 0);
await db.insert(schema.courses).values({
id: courseId,
name: args.name,
type: "custom",
builtinKey: null,
coverColor: args.coverColor,
coverIcon: args.coverIcon,
dailyAmount: args.dailyAmount,
mode: args.mode,
sortOrder: maxSort + 1,
archived: 0,
active: 1,
createdAt: now,
updatedAt: now,
});

// 先解析每条决策为引用（或跳过），再按单元模式切分
interface Resolved { kind: RefKind; itemId: string; unitTitle: string; meaning: string}
const resolved: Resolved[] = [];
const createdCustomIds: string[] = [];
const seenRefs = new Set<string>();
let skipped = 0;
let createdCustom = 0;
let reusedCustom = 0;
let matched = 0;
for (const d of args.decisions) {
if (d.action === "skip") { skipped += 1; continue;}
let kind: RefKind | null = null;
let itemId: string | null = null;
if (d.action === "match" && d.matchKind && d.matchId) {
kind = d.matchKind as RefKind;
itemId = d.matchId;
} else if (d.action === "custom") {
const existing = customByName.get(d.term.toLowerCase());
if (existing) {
kind = "custom"; itemId = existing.id; reusedCustom += 1;
} else {
const id = uid("custom");
await db.insert(schema.customItems).values({
id,
word: d.term,
ipaUk: d.ipaUk?? "",
ipaUs: "",
meaningsZh: d.meaning,
exampleEn: d.exampleEn?? "",
exampleZh: d.exampleZh?? "",
sourceCourseId: courseId,
createdAt: now,
});
createdCustomIds.push(id);
createdCustom += 1;
kind = "custom"; itemId = id;
customByName.set(d.term.toLowerCase(), {
id, word: d.term, ipaUk: d.ipaUk?? "", ipaUs: "",
meaningsZh: d.meaning, exampleEn: d.exampleEn?? "",
exampleZh: d.exampleZh?? "", sourceCourseId: courseId, createdAt: now,
});
}
} else {
const key = d.term.toLowerCase();
const w = wordByName.get(key);
const c = chunkByName.get(key);
const p = patternByName.get(key);
const x = customByName.get(key);
if (w) { kind = "word"; itemId = String(w.id);}
else if (c) { kind = "chunk"; itemId = c.id;}
else if (p) { kind = "pattern"; itemId = p.id;}
else if (x) { kind = "custom"; itemId = x.id;}
else { skipped += 1; continue;}
matched += 1;
}
if (!kind ||!itemId) { skipped += 1; continue;}
const refKey = `${kind}:${itemId}`;
if (seenRefs.has(refKey)) { skipped += 1; continue;}
seenRefs.add(refKey);
resolved.push({ kind, itemId, unitTitle: d.unitTitle, meaning: d.meaning});
}

// 单元切分
const unitTitles: string[] = [];
const unitOf = (r: Resolved, i: number): string => {
if (args.unitMode === "none") return "全部条目";
if (args.unitMode === "everyN") {
const size = Math.max(1, args.unitSize);
const u = Math.floor(i / size);
return `第 ${u + 1} 单元 · ${u * size + 1}–${Math.min(resolved.length, (u + 1) * size)}`;
}
return r.unitTitle.trim() || "未分单元";
};
const unitIdByTitle = new Map<string, string>();
for (const [i, r] of resolved.entries()) {
const title = unitOf(r, i);
if (!unitIdByTitle.has(title)) {
const id = `${courseId}-u${unitTitles.length}`;
unitIdByTitle.set(title, id);
unitTitles.push(title);
await db.insert(schema.courseUnits).values({
id, courseId, title, sortOrder: unitTitles.length - 1,
});
}
}
for (const [i, r] of resolved.entries()) {
await db.insert(schema.courseItems).values({
courseId,
unitId: unitIdByTitle.get(unitOf(r, i))?? null,
kind: r.kind,
itemId: r.itemId,
sortOrder: i,
note: null,
// 导入释义只作课内覆盖（自定义词条已自带释义，不重复覆盖）
meaningOverride: r.kind!== "custom" && r.meaning? r.meaning: null,
});
}
const report = {
total: args.decisions.length,
imported: resolved.length,
matched,
createdCustom,
reusedCustom,
skipped,
units: unitTitles.length,
};
await db.insert(schema.importBatches).values({
id: batchId,
courseId,
summaryJson: JSON.stringify(report),
createdCustomIdsJson: JSON.stringify(createdCustomIds),
undone: 0,
createdAt: now,
});
if (args.setCurrent) {
await loadSettings(ctx);
await db
.update(schema.settings)
.set({ currentCourseId: courseId, updatedAt: now})
.where(eq(schema.settings.id, 1));
}
return { courseId, batchId, report};
}

export { confidenceOf};
