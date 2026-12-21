// 概念注册表（2026-12-21 内容有机整合批 0）：五表与课程的唯一内容真值。
//
// 此前同一概念在多处平行维护：un- 在构词法单条、启蒙10词缀、
// 学术前缀、否定辨析、⭐优先清单里重复 4 次，-tion 出现 5 处，
// 36 词根按图谱来源排序，造句/功能靠标题关键词硬切，连接词在
// 写作课与连接词表各存一份。本文件把每个概念登记为一条
// canonical：名称/类型/归属表/查面/练面/用面/依赖/对照组/
// 例句/错题锚点。五表（referenceTable）只引用注册表渲染，
// 课程单元顺序与判分池归属也只认这里的显式 owner，不再平行清单。
//
// 原则：条目 id 与进度不动（注册表只管内容组织，不建新条目）；
// 重复引用可去重，内容删除只列候选（DELETION_CANDIDATES）保留
// 归档，不静默删。⭐优先是注册表上的筛选视图，单真值。
import { ARTICLES } from "./articles";
import { BOOK_COURSES } from "./book-courses";
import { PRESET_COURSES } from "./preset-courses";
import { ROOTS, WORD_TREES, type RootDef } from "./roots-data";

export type TableKind = "phonics" | "wordform" | "syntax" | "function" | "connectors";

export type ConceptType =
  | "prefix" | "suffix" | "root" | "rule" | "task" | "frame"
  | "connector" | "confusable" | "phoneme" | "passage" | "method";

export interface Concept {
  /** 全局唯一 canonical id，如 wf:prefix:un / ph:syllable:closed。 */
  id: string;
  name: string;
  type: ConceptType;
  /** 归属表（owner）；跨表只引用不复制。 */
  table: TableKind | "reading" | "listening" | "speaking" | "writing" | "guide";
  /** 查面：分组（五表 section）。 */
  section: string;
  /** 查面说明（规则/核心义）。 */
  lookup: string;
  /** 练面：判分/任务形式。 */
  practice: string;
  /** 用面：产出场景（说/写/读）。 */
  use: string;
  dependsOn: string[];
  contrast: string[];
  example: string;
  /** 错题锚点：错误日志回链 section id。 */
  errorAnchor: string;
  priority?: boolean;
  /** 筛选视图标签（启蒙/进阶/学术/高频），只筛选不复制。 */
  views?: string[];
}

const slug = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";

// ---------- 批 1：词缀 canonical（功能分组 + 词性变换） ----------

export interface AffixDef {
  affix: string;
  kind: "prefix" | "suffix";
  /** 前缀功能组 / 后缀词性变换组。 */
  group: string;
  meaning: string;
  example: string;
  priority?: boolean;
  views: string[];
  contrast?: string;
}

/** 前缀按功能：否定 / 时间顺序 / 位置方向 / 程度数量 / 关系立场。 */
export const PREFIX_GROUPS = [
  "否定与反向", "时间与顺序", "位置与方向", "程度与数量", "关系与立场",
] as const;
/** 后缀按词性变换：→名词 / →形容词 / →动词 / →副词。 */
export const SUFFIX_GROUPS = [
  "变名词", "变形容词", "变动词", "变副词",
] as const;

export const AFFIXES: AffixDef[] = [
  // 否定与反向（in-/im-/il-/ir- 同一前缀变体，只登记一条）
  { affix: "un-", kind: "prefix", group: "否定与反向", meaning: "不；相反（多接形容词/动词）", example: "unhappy · unlock", priority: true, views: ["启蒙", "进阶", "高频"], contrast: "in- 多接拉丁来源形容词" },
  { affix: "in-/im-/il-/ir-", kind: "prefix", group: "否定与反向", meaning: "不；非（l 前 il-、r 前 ir-、b/m/p 前 im-）", example: "incorrect · impossible · illegal · irregular", priority: true, views: ["进阶", "高频"], contrast: "与 un- 分工见上；in- 另有「进入」义（input）" },
  { affix: "dis-", kind: "prefix", group: "否定与反向", meaning: "不；分离；消除", example: "disagree · disappear", priority: true, views: ["进阶", "高频"] },
  { affix: "non-", kind: "prefix", group: "否定与反向", meaning: "非；不（中性分类）", example: "nonstop · nonfiction", views: ["高频"] },
  { affix: "mis-", kind: "prefix", group: "否定与反向", meaning: "错误地", example: "misread · misunderstand", views: ["启蒙", "高频"] },
  { affix: "de-", kind: "prefix", group: "否定与反向", meaning: "向下；去除；反向", example: "deforest · decode", views: ["学术"] },
  { affix: "anti-", kind: "prefix", group: "否定与反向", meaning: "反对；抗", example: "antibiotic · antiwar", views: ["高频", "学术"] },
  // 时间与顺序
  { affix: "pre-", kind: "prefix", group: "时间与顺序", meaning: "预先；在前", example: "preview · predict", priority: true, views: ["启蒙", "高频", "学术"], contrast: "post- 在后" },
  { affix: "post-", kind: "prefix", group: "时间与顺序", meaning: "在…之后", example: "postgraduate · postpone", views: ["学术"], contrast: "pre- 在前" },
  { affix: "re-", kind: "prefix", group: "时间与顺序", meaning: "再；回", example: "rewrite · return", priority: true, views: ["启蒙", "进阶", "高频"] },
  // 位置与方向
  { affix: "over-", kind: "prefix", group: "位置与方向", meaning: "在上；过度", example: "overwork · overhead", views: ["启蒙", "高频"], contrast: "under- 在下/不足" },
  { affix: "under-", kind: "prefix", group: "位置与方向", meaning: "在下；不足", example: "underground · underestimate", views: ["高频"], contrast: "over- 在上/过度" },
  { affix: "sub-", kind: "prefix", group: "位置与方向", meaning: "在…下；次级", example: "subway · subordinate", priority: true, views: ["高频", "学术"] },
  { affix: "super-", kind: "prefix", group: "位置与方向", meaning: "超过；更高级", example: "superior · supermarket", views: ["学术"] },
  { affix: "inter-", kind: "prefix", group: "位置与方向", meaning: "在…之间；相互", example: "international · interact", priority: true, views: ["高频", "学术"] },
  { affix: "trans-", kind: "prefix", group: "位置与方向", meaning: "穿越；转变", example: "transport · transform", priority: true, views: ["高频", "学术"], contrast: "trans- 是前缀，transport 是 trans-+port 整词" },
  // 程度与数量
  { affix: "multi-", kind: "prefix", group: "程度与数量", meaning: "多个", example: "multicultural · multimedia", views: ["学术"], contrast: "mono- 单一" },
  { affix: "mono-", kind: "prefix", group: "程度与数量", meaning: "单一", example: "monologue · monotone", views: ["学术"], contrast: "multi- 多个" },
  { affix: "micro-", kind: "prefix", group: "程度与数量", meaning: "微小（兼词根，双身份）", example: "microscope · microchip", views: ["学术"], contrast: "macro- 宏大" },
  { affix: "macro-", kind: "prefix", group: "程度与数量", meaning: "宏大", example: "macroscopic · macroeconomics", views: ["学术"], contrast: "micro- 微小" },
  { affix: "hyper-", kind: "prefix", group: "程度与数量", meaning: "过度；超级", example: "hypertension · hyperactive", views: ["学术"], contrast: "hypo- 低下/缺乏" },
  { affix: "hypo-", kind: "prefix", group: "程度与数量", meaning: "低下；缺乏", example: "hypothesis · hypothermia", views: ["学术"], contrast: "hyper- 过度" },
  // 关系与立场
  { affix: "co-/com-/con-", kind: "prefix", group: "关系与立场", meaning: "共同；一起（变体按后接字母）", example: "cooperate · combine · conclude", views: ["高频", "学术"] },
  { affix: "auto-", kind: "prefix", group: "关系与立场", meaning: "自己；自动", example: "autonomous · autobiography", views: ["学术"] },
  { affix: "tele-", kind: "prefix", group: "关系与立场", meaning: "远距离（兼词根，双身份）", example: "telephone · television", views: ["学术"] },
  // 后缀·变名词
  { affix: "-tion/-sion", kind: "suffix", group: "变名词", meaning: "行为；过程；结果（动→名）", example: "action · decision", priority: true, views: ["进阶", "高频", "学术"], contrast: "-sion 多接以 d/s 结尾词干（decide→decision）" },
  { affix: "-ment", kind: "suffix", group: "变名词", meaning: "结果；状态（动→名）", example: "development · movement", priority: true, views: ["进阶", "高频"] },
  { affix: "-ness", kind: "suffix", group: "变名词", meaning: "性质；状态（形→名）", example: "happiness · kindness", views: ["高频"] },
  { affix: "-ity/-ty", kind: "suffix", group: "变名词", meaning: "性质；状态（形→名）", example: "activity · safety", priority: true, views: ["高频", "学术"] },
  { affix: "-er/-or", kind: "suffix", group: "变名词", meaning: "做…的人/物（动→名）", example: "teacher · actor", priority: true, views: ["启蒙", "高频"] },
  { affix: "-ist", kind: "suffix", group: "变名词", meaning: "人；专家；主义者", example: "scientist · artist", views: ["高频", "学术"] },
  { affix: "-ism", kind: "suffix", group: "变名词", meaning: "主义；体系；现象", example: "tourism · mechanism", views: ["高频", "学术"] },
  { affix: "-ship", kind: "suffix", group: "变名词", meaning: "关系；身份；技能", example: "friendship · leadership", views: ["高频"] },
  { affix: "-ence/-ance", kind: "suffix", group: "变名词", meaning: "性质；状态", example: "difference · importance", views: ["高频"] },
  { affix: "-logy", kind: "suffix", group: "变名词", meaning: "学科；研究（兼词根 log，双身份）", example: "biology · psychology", views: ["学术"] },
  { affix: "-graphy", kind: "suffix", group: "变名词", meaning: "记录；描述（兼词根 graph，双身份）", example: "photography · geography", views: ["学术"] },
  // 后缀·变形容词
  { affix: "-able/-ible", kind: "suffix", group: "变形容词", meaning: "可…的；能…的", example: "readable · possible", priority: true, views: ["进阶", "高频", "学术"] },
  { affix: "-ive", kind: "suffix", group: "变形容词", meaning: "有…性的", example: "active · creative", priority: true, views: ["进阶", "高频", "学术"] },
  { affix: "-al", kind: "suffix", group: "变形容词", meaning: "…的（与…有关）", example: "natural · national", views: ["学术"] },
  { affix: "-ic", kind: "suffix", group: "变形容词", meaning: "…的（学术；重音前移）", example: "scientific · economic", views: ["学术"], contrast: "重音规则见拼读法" },
  { affix: "-ous", kind: "suffix", group: "变形容词", meaning: "充满…的", example: "dangerous · famous", views: ["高频", "学术"] },
  { affix: "-ful", kind: "suffix", group: "变形容词", meaning: "充满…的", example: "helpful · careful", priority: true, views: ["启蒙", "高频"], contrast: "-less 无…的（反义对）" },
  { affix: "-less", kind: "suffix", group: "变形容词", meaning: "无…的", example: "helpless · careless", priority: true, views: ["启蒙", "高频"], contrast: "-ful 充满…的（反义对）" },
  { affix: "-y", kind: "suffix", group: "变形容词", meaning: "有…的；多…的", example: "sunny · healthy", views: ["启蒙", "高频"] },
  // 后缀·变动词
  { affix: "-ize/-ise", kind: "suffix", group: "变动词", meaning: "使…化", example: "organize · modernize", views: ["高频", "学术"] },
  { affix: "-ify", kind: "suffix", group: "变动词", meaning: "使…；变成…", example: "simplify · identify", views: ["高频", "学术"] },
  { affix: "-ate", kind: "suffix", group: "变动词", meaning: "使；成为", example: "activate · educate", views: ["学术"] },
  { affix: "-en", kind: "suffix", group: "变动词", meaning: "使…；变得…", example: "widen · strengthen", views: ["高频", "学术"] },
  // 后缀·变副词
  { affix: "-ly", kind: "suffix", group: "变副词", meaning: "…地（形→副）", example: "slowly · happily", priority: true, views: ["启蒙", "高频", "学术"] },
  { affix: "-ward/-wards", kind: "suffix", group: "变副词", meaning: "向…（方向）", example: "forward · upward", views: ["学术"] },
];

// ---------- 批 1：36 词根语义场 + 频率序 ----------

/** 语义场（学习顺序）：动作过程→感知言说→持有移动→生命自然→学科工具。 */
export const ROOT_FIELDS = [
  "动作与过程", "感知与言说", "持有与移动", "生命与自然", "学科与工具",
] as const;

const ROOT_FIELD_OF: Record<string, string> = {
  act: "动作与过程", form: "动作与过程", struct: "动作与过程",
  tract: "动作与过程", ject: "动作与过程", gen: "动作与过程",
  rupt: "动作与过程", press: "动作与过程", "fac/fect": "动作与过程",
  "vert/vers": "动作与过程", "grad/gress": "动作与过程",
  "vis/vid": "感知与言说", spect: "感知与言说", dict: "感知与言说",
  script: "感知与言说", cred: "感知与言说", "sens/sent": "感知与言说",
  psych: "感知与言说", phon: "感知与言说", "log/-logy": "感知与言说",
  port: "持有与移动", "mot/move": "持有与移动", "ten/tain": "持有与移动",
  fer: "持有与移动", "mit/miss": "持有与移动", "duc/duct": "持有与移动",
  "pos/pon": "持有与移动",
  bio: "生命与自然", geo: "生命与自然", therm: "生命与自然",
  photo: "生命与自然", chron: "生命与自然",
  micro: "学科与工具", graph: "学科与工具", tele: "学科与工具",
  scope: "学科与工具",
};

/** 同义/近义根对照卡（此前互不对照）。 */
export const ROOT_CONTRASTS: { title: string; note: string }[] = [
  { title: "vis/vid · spect · scope 都表「看」", note: "vis/vid 看见本身（visible/video）；spect 观察审视（inspect/respect）；scope 观察工具（microscope/telescope）。" },
  { title: "port · fer 都表「带」", note: "port 搬运货物（transport/import）；fer 携带抽象义（transfer/refer/prefer）。" },
  { title: "act · fac/fect 都表「做」", note: "act 行动本身（action/react）；fac/fect 做成制造（factory/effect/perfect）。" },
  { title: "dict · log 都表「说」", note: "dict 说出断言（predict/contradict）；log 言说成学科（logic/dialogue/-logy）。" },
  { title: "script · graph 都表「写」", note: "script 书写文本（describe/manuscript）；graph 记录成图（graphic/paragraph/photograph）。" },
  { title: "mot/move · grad/gress 都表「移动」", note: "mot/move 移动位置（motion/remove）；grad/gress 步进等级（progress/graduate）。" },
];

/** 根缀双身份：既是词根又是词缀，只登记一条并标注。 */
export const DUAL_IDENTITY = ["micro", "tele", "photo", "graph", "log/-logy", "phon"];

/** 变体规则集中讲（此前散在各卡）。 */
export const VARIANT_RULES: { title: string; note: string }[] = [
  { title: "否定前缀变体", note: "in- 在 l 前变 il-、r 前变 ir-、b/m/p 前变 im-（illegal/irregular/impossible）；un-/dis-/non- 不变体。" },
  { title: "共同前缀变体", note: "co-/com-/con- 按后接字母选形（cooperate/combine/conclude），义同「共同」。" },
  { title: "词根变体（斜杠双形）", note: "vis/vid、ten/tain、vert/vers、mit/miss、duc/duct、pos/pon、fac/fect、sens/sent、grad/gress、mot/move：同源双形，见一认一。" },
  { title: "拼写调整", note: "happy→happiness（y→i）、decide→decision（d→s）、possible→possibility（-le→-il-）：拆词时还原词干再判义。" },
  { title: "重音随后缀移", note: "-tion/-ic/-ity/-graphy/-ology 把重音拉到后缀前一音节（photograph→photography），与拼读法重音节互链。" },
];

/** 词根学习序：语义场内 ⭐高频前移，其余按阶段（启蒙→进阶→学术→补全）。 */
export function orderedRoots(): (RootDef & { field: string })[] {
  const stageRank: Record<string, number> = { 启蒙: 0, 进阶: 1, 学术: 2, 高频补全: 3 };
  return ROOTS.map((r) => ({ ...r, field: ROOT_FIELD_OF[r.root] ?? "动作与过程" })).sort(
    (a, b) =>
      ROOT_FIELDS.indexOf(a.field as (typeof ROOT_FIELDS)[number]) -
        ROOT_FIELDS.indexOf(b.field as (typeof ROOT_FIELDS)[number]) ||
      Number(b.priority ?? false) - Number(a.priority ?? false) ||
      (stageRank[a.stage] ?? 9) - (stageRank[b.stage] ?? 9),
  );
}

// ---------- 批 1：易混分类（词形类留附录，用法类与写作共用一份） ----------

export const CONFUSABLE_FORM = [
  "affect 与 effect", "beside 与 besides", "later 与 latter",
  "economic 与 economical", "historic 与 historical",
] as const;
export const CONFUSABLE_USAGE = [
  "borrow 与 lend", "say 与 tell", "hear 与 listen to", "look / see / watch",
  "bring 与 take", "come 与 go", "job 与 work", "house 与 home",
  "travel 与 trip", "price 与 cost", "win 与 beat", "remember 与 remind",
  "learn 与 study", "speak 与 talk", "arrive / reach / get to",
] as const;

// ---------- 批 3：连接词三维（逻辑 + 语法身份 + 位置标点） ----------

export interface ConnectorMeta {
  /** 语法身份：连词接句 / 介词接名词 / 副词独立。 */
  grammar: string;
  /** 位置与标点。 */
  punctuation: string;
}

const CONJ = "连词·接完整句";
const PREP = "介词短语·接名词/动名词";
const ADV = "副词·独立成句成分";
const ADV_PUNCT = "句首后加逗号；句中前后逗号";
const CONJ_PUNCT = "连接两分句，不单独加逗号（although 句首从句后加逗号）";
const PREP_PUNCT = "后接名词短语，不接完整句";

export const CONNECTOR_META: Record<string, ConnectorMeta> = {
  first: { grammar: ADV, punctuation: ADV_PUNCT },
  then: { grammar: ADV, punctuation: "句首可加逗号" },
  next: { grammar: ADV, punctuation: ADV_PUNCT },
  "after that": { grammar: ADV, punctuation: ADV_PUNCT },
  finally: { grammar: ADV, punctuation: ADV_PUNCT },
  "in the end": { grammar: ADV, punctuation: ADV_PUNCT },
  meanwhile: { grammar: ADV, punctuation: ADV_PUNCT },
  "at the same time": { grammar: ADV, punctuation: ADV_PUNCT },
  because: { grammar: CONJ, punctuation: CONJ_PUNCT },
  since: { grammar: CONJ, punctuation: "表原因时同 because；另表时间「自从」" },
  "because of...": { grammar: PREP, punctuation: PREP_PUNCT },
  "due to...": { grammar: PREP, punctuation: PREP_PUNCT },
  therefore: { grammar: ADV, punctuation: ADV_PUNCT },
  "as a result": { grammar: ADV, punctuation: ADV_PUNCT },
  so: { grammar: CONJ, punctuation: "前加逗号连接结果分句" },
  thus: { grammar: ADV, punctuation: ADV_PUNCT },
  consequently: { grammar: ADV, punctuation: ADV_PUNCT },
  but: { grammar: CONJ, punctuation: "前加逗号" },
  however: { grammar: ADV, punctuation: "句首后逗号；两句之间用分号+逗号" },
  yet: { grammar: CONJ, punctuation: "前加逗号（表转折）" },
  nevertheless: { grammar: ADV, punctuation: ADV_PUNCT },
  instead: { grammar: ADV, punctuation: "句首后逗号或句尾" },
  "in contrast": { grammar: ADV, punctuation: ADV_PUNCT },
  "on the other hand": { grammar: ADV, punctuation: ADV_PUNCT },
  whereas: { grammar: CONJ, punctuation: CONJ_PUNCT },
  although: { grammar: CONJ, punctuation: CONJ_PUNCT },
  "even though...": { grammar: CONJ, punctuation: CONJ_PUNCT },
  though: { grammar: CONJ, punctuation: "可放句尾表补充转折" },
  despite: { grammar: PREP, punctuation: PREP_PUNCT },
  "in spite of...": { grammar: PREP, punctuation: PREP_PUNCT },
  "even if...": { grammar: CONJ, punctuation: "假设让步，接完整句" },
  admittedly: { grammar: ADV, punctuation: ADV_PUNCT },
  to: { grammar: "不定式标记·表目的", punctuation: "to + 动词原形；归功能词表 to 系统，此处只作目的引用" },
  "in order to...": { grammar: "不定式短语·表目的", punctuation: "in order to + 动词原形，句首后加逗号" },
  "so that...": { grammar: CONJ, punctuation: "表目的/结果，接完整句（常含 can/will）" },
  "as long as...": { grammar: CONJ, punctuation: "条件从句，句首后加逗号" },
  unless: { grammar: CONJ, punctuation: "否定条件，接完整句" },
  "in case...": { grammar: CONJ, punctuation: "预防条件，接完整句" },
  if: { grammar: CONJ, punctuation: "条件从句；归造句法从句，此处只作条件引用" },
  when: { grammar: CONJ, punctuation: "时间从句；归造句法从句，此处只作时间引用" },
  "in conclusion": { grammar: ADV, punctuation: ADV_PUNCT },
  "to sum up": { grammar: ADV, punctuation: ADV_PUNCT },
  "in short": { grammar: ADV, punctuation: ADV_PUNCT },
  overall: { grammar: ADV, punctuation: ADV_PUNCT },
  "in addition": { grammar: ADV, punctuation: ADV_PUNCT },
  "what's more": { grammar: ADV, punctuation: ADV_PUNCT },
  moreover: { grammar: ADV, punctuation: ADV_PUNCT },
  furthermore: { grammar: ADV, punctuation: ADV_PUNCT },
  "for example": { grammar: ADV, punctuation: "举例独立组：句首后逗号" },
  "such as...": { grammar: PREP, punctuation: "举例独立组：后接名词列举，不接完整句" },
};

// ---------- 批 2/3：显式 owner（废弃标题关键词切分） ----------

/**
 * 句法与造句容器单元的显式归属：造句法 / 功能词表。
 * 含旧单元名（重组前）与新单元名（有机整合后），判分池只认此表。
 */
export const SYNTAX_UNIT_TITLES = new Set([
  "Unit 1 底层公式与五大句型", "Unit 6 动词系统：时态语态情态",
  "Unit 12 否定疑问与特殊结构", "Unit 13 句子扩展与修饰语序",
  "Unit 14 三大从句与非谓语", "Unit 15 长句拆解与造句六步",
  "Unit 16 中式表达专项", "Unit 18 30项清单与六问自查",
  "Unit 1 30项地图与六问", "Unit 2 骨架·五大句型",
  "Unit 7 动词系统·时态语态", "Unit 13 否定疑问与特殊结构",
  "Unit 14 扩展·修饰语序", "Unit 15 从句与非谓语",
  "Unit 16 长句拆解与造句六步", "Unit 17 中式表达重组",
]);
export const FUNCTION_UNIT_TITLES = new Set([
  "Unit 2 be 系统", "Unit 3 have 系统", "Unit 4 do 系统",
  "Unit 5 情态动词", "Unit 7 冠词", "Unit 8 介词·时间地点",
  "Unit 9 介词搭配整块", "Unit 10 代词与限定词",
  "Unit 11 the/a/of/to 深度", "Unit 17 功能词造句整合",
  "Unit 3 动词零件·be", "Unit 4 动词零件·have",
  "Unit 5 动词零件·do", "Unit 6 动词零件·情态",
  "Unit 8 名词零件·冠词", "Unit 9 名词零件·介词时间地点",
  "Unit 10 名词零件·介词搭配", "Unit 11 名词零件·代词限定词",
  "Unit 12 归位·the/a/of/to", "Unit 18 整合·功能词骨架造句",
]);

/** 句子生成链（批 3）：骨架→动词系统→名词系统→扩展→篇章连接。 */
export const SENTENCE_CHAIN = [
  "骨架 S+V+(O/C)+M", "动词系统 be/have/do·情态·时态语态",
  "名词系统 冠词·介词·代词", "扩展 修饰语序·从句非谓语",
  "篇章连接 连接词逻辑（查连接词表）",
] as const;

/** 拼读一条链（批 2）：音素→拼写→音节→重音→连读弱读。 */
export const PHONICS_CHAIN = [
  "44 音素", "拼写对应", "六大音节", "重音（后缀互链构词法）",
  "连读弱读", "例外整记",
] as const;

// ---------- 注册表构建 ----------

function presetEntries(course: string, unitTitle?: string) {
  const def = PRESET_COURSES.find((c) => c.name === course);
  const book = BOOK_COURSES.find((c) => c.name === course);
  const units = [...(def?.units ?? []), ...(book?.units ?? [])];
  return units
    .filter((u) => !unitTitle || u.title === unitTitle)
    .flatMap((u) => u.entries.map((e) => ({ unit: u.title, ...e })));
}

const base = (
  partial: Partial<Concept> & Pick<Concept, "id" | "name" | "type" | "table" | "section" | "lookup">,
): Concept => ({
  practice: "判分练习（到期优先）",
  use: "阅读猜词与写作产出引用",
  dependsOn: [],
  contrast: [],
  example: "",
  errorAnchor: partial.section,
  ...partial,
});

function buildConcepts(): Concept[] {
  const out: Concept[] = [];
  const seen = new Set<string>();
  const add = (c: Concept) => {
    // 中文标题 slug 为空时以序号保唯一（概念唯一性由 validate 按
    // 表+名称查重，id 只作锚点）。
    let id = c.id;
    let n = 2;
    while (seen.has(id)) id = `${c.id}-${n++}`;
    seen.add(id);
    out.push({ ...c, id });
  };

  // 词缀 canonical
  for (const a of AFFIXES) {
    add(base({
      id: `wf:${a.kind}:${slug(a.affix)}`,
      name: a.affix,
      type: a.kind,
      table: "wordform",
      section: a.kind === "prefix" ? `前缀·${a.group}` : `后缀·${a.group}`,
      lookup: a.meaning,
      practice: "词族判分：给词干选派生/判词性",
      example: a.example,
      priority: a.priority,
      views: a.views,
      contrast: a.contrast ? [a.contrast] : [],
      errorAnchor: "wordform-affix",
    }));
  }
  // 36 词根（语义场序）
  for (const r of orderedRoots()) {
    add(base({
      id: `wf:root:${slug(r.root)}`,
      name: r.root,
      type: "root",
      table: "wordform",
      section: `词根·${r.field}`,
      lookup: `${r.meaning}${DUAL_IDENTITY.includes(r.root) ? "（根缀双身份）" : ""}`,
      practice: "同根词判分 + 猜词拆解",
      example: r.family.map(([w, zh]) => `${w} ${zh}`).join(" · "),
      priority: r.priority,
      views: [r.stage],
      errorAnchor: "wordform-root",
    }));
  }
  // 词族树
  for (const t of WORD_TREES) {
    add(base({
      id: `wf:tree:${slug(t.base)}`,
      name: `词族树 ${t.base}`,
      type: "task",
      table: "wordform",
      section: "词族树",
      lookup: `${t.base} ${t.baseMeaning} → ${t.branches.map((b) => b.word).join(" / ")}`,
      practice: "给词干+词缀选派生词",
      example: t.branches.map((b) => `${b.word} ${b.meaning}`).join(" · "),
      errorAnchor: "wordform-tree",
    }));
  }
  // 易混（词形/用法两类，同一份）
  for (const e of presetEntries("构词法课", "Unit 3 易混词辨析")) {
    const form = (CONFUSABLE_FORM as readonly string[]).includes(e.term);
    add(base({
      id: `wf:confusable:${slug(e.term)}`,
      name: e.term,
      type: "confusable",
      table: "wordform",
      section: form ? "附录·易混词形类" : "附录·易混用法类（与写作共用）",
      lookup: e.note,
      practice: "语境辨析判分",
      use: form ? "阅读辨形" : "写作纠错共用同一条",
      example: e.exampleEn ?? "",
      errorAnchor: "confusable",
    }));
  }
  // 连接词（owner=连接词表，写作只引用）
  for (const unit of [
    "Unit 4 连接词·顺序", "Unit 5 连接词·因果", "Unit 6 连接词·转折对比",
    "Unit 7 连接词·让步", "Unit 8 连接词·目的与条件", "Unit 9 连接词·总结与递进",
    "Unit 11 连接词位置与标点",
  ]) {
    for (const e of presetEntries("构词法课", unit)) {
      const meta = CONNECTOR_META[e.term];
      const logic = unit.replace(/^Unit \d+ 连接词·?/, "").replace("位置与标点", "位置与标点");
      const section =
        e.term === "for example" || e.term === "such as..."
          ? "举例（独立组）"
          : `逻辑·${logic}`;
      add(base({
        id: `cn:${slug(e.term)}`,
        name: e.term,
        type: "connector",
        table: "connectors",
        section,
        lookup: meta ? `${e.note}｜${meta.grammar}｜${meta.punctuation}` : e.note,
        practice: "逻辑串段判分",
        use: "写作课产出引用（不复制清单）",
        example: e.exampleEn ?? "",
        errorAnchor: "connectors",
      }));
    }
  }
  // 拼读链概念（查面规则，任务行只进练面）
  const phonicsSections: [string, string][] = [
    ["Unit 8 音素与拼写对应总览", "1 音素与拼写对应"],
    ["Unit 1 元音组判型", "2 拼写对应·元音组"],
    ["Unit 2 辅音组与不发音字母", "2 拼写对应·辅音组"],
    ["Unit 9 六大音节类型", "3 六大音节"],
    ["Unit 3 重音后缀", "4 重音（互链构词后缀）"],
    ["Unit 10 七步解码流程", "5 解码流程"],
    ["Unit 4 ough 九词", "6 例外整记·ough"],
    ["Unit 5 高频不规则词", "6 例外整记·不规则词"],
    ["Unit 6 切分训练", "练面·切分判型"],
    ["Unit 7 错题归因", "练面·错题归因"],
    ["Unit 11 拼读自测与结业标准", "练面·自测达标"],
  ];
  for (const [unit, section] of phonicsSections) {
    for (const e of presetEntries("拼读解码课", unit)) {
      const isTask = section.startsWith("练面") || e.term.startsWith("练习");
      add(base({
        id: `ph:${slug(unit)}:${slug(e.term)}`,
        name: e.term,
        type: isTask ? "task" : "rule",
        table: "phonics",
        section,
        lookup: e.note,
        practice: "判型/切分/重音判分（生词本真词优先）",
        use: "听力连读弱读与朗读",
        example: e.exampleEn ?? "",
        errorAnchor: "phonics",
      }));
    }
  }
  // 连读弱读归位拼读链末端（内容在听力课，owner 拼读法、听力引用）
  for (const e of presetEntries("听力课", "Unit 4 连读弱读规律")) {
    add(base({
      id: `ph:connected:${slug(e.term)}`,
      name: e.term,
      type: e.term.startsWith("练习") ? "task" : "rule",
      table: "phonics",
      section: "5 连读与弱读",
      lookup: e.note,
      practice: "连读标注朗读判分",
      use: "听力精听与影子跟读",
      example: e.exampleEn ?? "",
      errorAnchor: "phonics-connected",
    }));
  }
  // 造句法 + 功能词表（显式 owner 按单元登记）
  const syntaxUnits: [string, string][] = [
    ["Unit 8 30项清单与六问自查", "0 30项地图与六问"],
    ["Unit 1 底层公式与五大句型", "1 骨架·五大句型"],
    ["Unit 2 动词系统：时态语态情态", "2 动词系统"],
    ["Unit 3 否定疑问与特殊结构", "3 否定疑问与特殊结构"],
    ["Unit 4 句子扩展与修饰语序", "4 扩展·修饰语序"],
    ["Unit 5 三大从句与非谓语", "5 从句与非谓语"],
    ["Unit 6 长句拆解与造句六步", "6 长句拆解与造句六步"],
    ["Unit 7 中式表达专项", "7 中式表达重组"],
  ];
  for (const [unit, section] of syntaxUnits) {
    for (const e of presetEntries("句法骨架课", unit)) {
      add(base({
        id: `sy:${slug(e.term)}`,
        name: e.term,
        type: e.term.startsWith("练习") ? "task" : "rule",
        table: "syntax",
        section,
        lookup: e.note,
        practice: "长句拆解/造句判分",
        use: "写作句子产出",
        example: e.exampleEn ?? "",
        errorAnchor: "syntax",
      }));
    }
  }
  const functionUnits: [string, string][] = [
    ["Unit 1 be 系统", "动词零件·be"],
    ["Unit 2 have 系统", "动词零件·have"],
    ["Unit 3 do 系统", "动词零件·do"],
    ["Unit 4 情态动词", "动词零件·情态"],
    ["Unit 5 冠词", "名词零件·冠词"],
    ["Unit 6 介词·时间地点", "名词零件·介词"],
    ["Unit 7 介词搭配整块", "名词零件·介词搭配"],
    ["Unit 8 代词与限定词", "名词零件·代词限定词"],
    ["Unit 9 the/a/of/to 深度", "归位·the/a/of/to"],
    ["Unit 10 功能词造句整合", "整合·骨架造句"],
  ];
  for (const [unit, section] of functionUnits) {
    for (const e of presetEntries("功能词课", unit)) {
      add(base({
        id: `fn:${slug(e.term)}`,
        name: e.term,
        type: e.term.startsWith("练习") ? "task" : "rule",
        table: "function",
        section,
        lookup: e.note,
        practice: "填空整合判分",
        use: "造句法骨架填充",
        example: e.exampleEn ?? "",
        errorAnchor: "function",
      }));
    }
  }
  // 阅读 24 篇（阶梯：等级→词数，技能焦点标注）
  const focusOf = (level: string) =>
    level === "入门" ? "精读·逐句+复述" : level === "进阶" ? "泛读·主旨+猜词" : "篇章·逻辑+长句";
  for (const a of ARTICLES) {
    const words = a.sentences.reduce((n, [en]) => n + en.split(/\s+/).length, 0);
    add(base({
      id: `rd:passage:${a.id}`,
      name: `${a.title} · ${a.titleZh}`,
      type: "passage",
      table: "reading",
      section: `${a.level}短文`,
      lookup: `${a.level} · ${a.topic} · 约${words}词 · 焦点：${focusOf(a.level)}（覆盖率推荐排序）`,
      practice: "精读复述四格 / 泛读主旨 / 影子跟读",
      use: "口语复述与写作素材",
      example: a.sentences[0]?.[0] ?? "",
      errorAnchor: "reading",
    }));
  }
  return out;
}

export const CONCEPTS: Concept[] = buildConcepts();

export function conceptsForTable(table: TableKind): Concept[] {
  return CONCEPTS.filter((c) => c.table === table);
}

/** ⭐优先筛选视图（单真值派生，不再五份清单）。 */
export function priorityView(view: string): string[] {
  return CONCEPTS.filter((c) => c.priority && c.views?.includes(view)).map((c) => c.name);
}

// ---------- 五表渲染（只引用注册表） ----------

export interface RegistrySection {
  id: string;
  title: string;
  note: string;
  rows: { term: string; note: string; example: string }[];
}

const SECTION_NOTES: Record<string, string> = {
  "拆词五步": "一套方法走天下：识别前缀→找词根→认后缀→判词性→推义代入语境。猜词阶梯与阅读猜词共用。",
  "变体规则": "变体只在这里集中讲一次，各卡不再重复。",
  "同义根对照": "同义根分工不同，混记是猜词错因之一。",
  "猜词阶梯": "透明（拆得开义合）→半透明（拆得开义漂移）→假拆解警示（拆得开但词源不对，整记）。优先抽生词本真词练。",
  "附录·易混词形类": "形近义异，靠构词辨形。",
  "附录·易混用法类（与写作共用）": "用法辨析与写作纠错共用同一条，不复制。",
  "举例（独立组）": "举例不表逻辑推进，独立成组：for example 接句、such as 接名词。",
  "0 30项地图与六问": "先看地图再学零件；六问与写作自查同一份，互链不复制。",
  "归位·the/a/of/to": "to 归功能词（方向/不定式），连接词表只引用；if/when 归造句法从句。",
  "5 连读与弱读": "拼读链末端：认得音→听得懂连读。听力课引用此处规则练精听/影子。",
  "6 例外整记·ough": "ough 无规则，逐词整记，不硬套判型。",
};

export function registrySections(kind: TableKind): RegistrySection[] {
  const concepts = conceptsForTable(kind).filter(
    (c) => !c.section.startsWith("练面"),
  );
  const order: string[] = [];
  const bySection = new Map<string, Concept[]>();
  for (const c of concepts) {
    if (!bySection.has(c.section)) {
      bySection.set(c.section, []);
      order.push(c.section);
    }
    bySection.get(c.section)?.push(c);
  }
  const sections: RegistrySection[] = order.map((title, i) => ({
    id: `${slug(title)}-${i}`,
    title,
    note: SECTION_NOTES[title] ?? "",
    rows: (bySection.get(title) ?? []).map((c) => ({
      term: `${c.name}${c.priority ? " ⭐" : ""}`,
      note: c.lookup,
      example: c.example,
    })),
  }));

  if (kind === "wordform") {
    const head: RegistrySection[] = [
      {
        id: "wordform-steps",
        title: "拆词五步",
        note: SECTION_NOTES["拆词五步"] ?? "",
        rows: [
          { term: "1 识别前缀", note: "看方向：否定/时间/位置/程度", example: "un- · pre- · inter-" },
          { term: "2 找词根", note: "定核心义（语义场定位）", example: "spect 看 · struct 建" },
          { term: "3 认后缀", note: "定词性变换", example: "-tion 名词 · -ive 形容词" },
          { term: "4 判词性", note: "名/动/形/副，核对句中位置", example: "credibility 是名词" },
          { term: "5 推义验证", note: "代入语境，不合则查假拆解", example: "understand ≠ under+stand" },
        ],
      },
      {
        id: "wordform-variants",
        title: "变体规则",
        note: SECTION_NOTES["变体规则"] ?? "",
        rows: VARIANT_RULES.map((v) => ({ term: v.title, note: v.note, example: "" })),
      },
      {
        id: "wordform-contrast",
        title: "同义根对照",
        note: SECTION_NOTES["同义根对照"] ?? "",
        rows: ROOT_CONTRASTS.map((v) => ({ term: v.title, note: v.note, example: "" })),
      },
    ];
    const ladder: RegistrySection = {
      id: "wordform-ladder",
      title: "猜词阶梯",
      note: SECTION_NOTES["猜词阶梯"] ?? "",
      rows: GUESS_LADDER.map((g) => ({
        term: `${g.level} · ${g.word}`,
        note: `${g.parts} → ${g.meaning}（${g.pos}）`,
        example: g.explain,
      })),
    };
    const priority: RegistrySection = {
      id: "wordform-priority",
      title: "⭐优先（筛选视图）",
      note: "启蒙/进阶/高频/学术只是筛选视图，⭐单真值在注册表，不再五份清单。",
      rows: ["启蒙", "进阶", "高频", "学术"].map((v) => ({
        term: `${v}⭐`,
        note: priorityView(v).join(" · "),
        example: "",
      })),
    };
    // 顺序：五步→前缀→词根→后缀→变体→对照→词族→阶梯→易混→⭐
    const pick = (pred: (s: RegistrySection) => boolean) => sections.filter(pred);
    return [
      ...head.slice(0, 1),
      ...pick((s) => s.title.startsWith("前缀·")),
      ...pick((s) => s.title.startsWith("词根·")),
      ...pick((s) => s.title.startsWith("后缀·")),
      ...head.slice(1),
      ...pick((s) => s.title === "词族树"),
      ladder,
      ...pick((s) => s.title.startsWith("附录·")),
      priority,
    ];
  }
  sections.sort((a, b) => {
    const na = parseInt(a.title, 10);
    const nb = parseInt(b.title, 10);
    return (Number.isNaN(na) ? 99 : na) - (Number.isNaN(nb) ? 99 : nb);
  });
  if (kind === "phonics") {
    const chain: RegistrySection = {
      id: "phonics-chain",
      title: "拼读一条链",
      note: "44 音素→拼写对应→六大音节→重音→连读弱读→例外整记。查面只规则对照，判型切分任务只进练面。",
      rows: PHONICS_CHAIN.map((s, i) => ({
        term: `${i + 1} ${s}`,
        note: ["互动音标表点读", "元音组/辅音组对照", "判型先于出声", "-tion/-ic/-ity 拉重音，互链构词法", "听力精听引用", "ough/不规则逐词记"][i] ?? "",
        example: "",
      })),
    };
    const phonemes: RegistrySection = {
      id: "phonics-phonemes",
      title: "44 音素总览",
      note: "12 单元音 + 8 双元音 + 24 辅音；点开互动音标表逐音看口型与拼写。",
      rows: [
        { term: "12 单元音", note: "/iː ɪ e æ ɑː ɒ ɔː ʊ uː ʌ ɜː ə/", example: "see · sit · ten · cat" },
        { term: "8 双元音", note: "/eɪ aɪ ɔɪ əʊ aʊ ɪə eə ʊə/", example: "day · my · boy · go" },
        { term: "24 辅音", note: "清浊配对 8 组 + 鼻音/近音", example: "p/b · t/d · k/g · f/v" },
      ],
    };
    return [chain, phonemes, ...sections];
  }
  if (kind === "syntax") {
    const chain: RegistrySection = {
      id: "syntax-chain",
      title: "句子生成链",
      note: "骨架→动词系统→名词系统（查功能词表）→扩展→篇章连接（查连接词表）。零件只登记一次。",
      rows: SENTENCE_CHAIN.map((s, i) => ({ term: `${i + 1} ${s}`, note: "", example: "" })),
    };
    return [chain, ...sections];
  }
  if (kind === "connectors") {
    const head: RegistrySection = {
      id: "connectors-grammar",
      title: "先分语法身份",
      note: "连词接完整句、介词短语接名词、副词独立加逗号——标点错误多半是身份没分清。to 归功能词表，if/when 归造句法从句，此表只引用。",
      rows: [
        { term: "连词", note: "because / although / if / when：接完整句", example: "because it rained" },
        { term: "介词短语", note: "because of / despite / due to：接名词", example: "because of the rain" },
        { term: "副词", note: "however / therefore / in addition：独立，逗号隔开", example: "However, ..." },
      ],
    };
    return [head, ...sections];
  }
  return sections;
}

// ---------- 猜词阶梯（透明→半透明→假拆解警示） ----------

export interface GuessLadderItem {
  word: string;
  level: "透明" | "半透明" | "假拆解警示";
  parts: string;
  pos: string;
  meaning: string;
  explain: string;
}

export const GUESS_LADDER: GuessLadderItem[] = [
  { word: "unhappy", level: "透明", parts: "un- + happy", pos: "形容词", meaning: "不高兴的", explain: "否定前缀+熟词，义完全透明" },
  { word: "helpful", level: "透明", parts: "help + -ful", pos: "形容词", meaning: "有帮助的", explain: "-ful 充满…的" },
  { word: "predict", level: "透明", parts: "pre- + dict", pos: "动词", meaning: "预测", explain: "预先+说" },
  { word: "transport", level: "透明", parts: "trans- + port", pos: "动词/名词", meaning: "运输", explain: "跨越+搬运" },
  { word: "international", level: "透明", parts: "inter- + nation + -al", pos: "形容词", meaning: "国际的", explain: "之间+国家+形容词后缀" },
  { word: "biology", level: "透明", parts: "bio + -logy", pos: "名词", meaning: "生物学", explain: "生命+学科" },
  { word: "telephone", level: "透明", parts: "tele- + phon", pos: "名词", meaning: "电话", explain: "远距离+声音" },
  { word: "credibility", level: "半透明", parts: "cred + -ible + -ity", pos: "名词", meaning: "可信度", explain: "双后缀叠加，先判词性" },
  { word: "transformation", level: "半透明", parts: "trans- + form + -ation", pos: "名词", meaning: "转变；变革", explain: "form 形状义漂移为形态" },
  { word: "microscopic", level: "半透明", parts: "micro- + scope + -ic", pos: "形容词", meaning: "微观的", explain: "scope 工具义漂移为观察" },
  { word: "impossible", level: "半透明", parts: "im- + possible", pos: "形容词", meaning: "不可能的", explain: "否定变体 im-，先认变体" },
  { word: "careless", level: "半透明", parts: "care + -less", pos: "形容词", meaning: "粗心的", explain: "无小心→粗心，义需转一步" },
  { word: "understand", level: "假拆解警示", parts: "≠ under + stand", pos: "动词", meaning: "理解", explain: "词源与站立无关，整记不拆" },
  { word: "butterfly", level: "假拆解警示", parts: "≠ butter + fly", pos: "名词", meaning: "蝴蝶", explain: "复合形但义不可推，整记" },
  { word: "carpet", level: "假拆解警示", parts: "≠ car + pet", pos: "名词", meaning: "地毯", explain: "假朋友拆分，整记" },
  { word: "candidate", level: "假拆解警示", parts: "≠ can + did + ate", pos: "名词", meaning: "候选人", explain: "源于 candid 白袍，整记" },
  { word: "invaluable", level: "假拆解警示", parts: "in- ≠ 否定", pos: "形容词", meaning: "极宝贵的", explain: "in- 在此表加强，义与 valuable 相反方向，整记" },
  { word: "inflammable", level: "假拆解警示", parts: "in- ≠ 否定", pos: "形容词", meaning: "易燃的", explain: "与 flammable 同义，安全标识整记" },
];

// ---------- 删除候选（不静默删，保留归档待确认） ----------

export const DELETION_CANDIDATES: { item: string; reason: string; keptAs: string }[] = [
  { item: "写作课连接词 7 单元（插入清单）", reason: "与连接词表同条双份清单", keptAs: "引用移至写作课附录单元，查表走连接词表；旧空单元保留" },
  { item: "⭐优先五份清单", reason: "同一⭐五处维护", keptAs: "注册表筛选视图；旧清单条目保留归档" },
  { item: "启蒙10词缀/学术前缀/后缀分组条目", reason: "与词缀 canonical 重复", keptAs: "构词法表功能/词性分组单份；旧条目保留进度" },
  { item: "猜词三步/构词推断五步（第二套拆词法）", reason: "拆词方法两套", keptAs: "统一猜词五步；旧条目保留" },
  { item: "拼读规则讲授行（任务面）", reason: "查/练混排", keptAs: "查面规则对照 + 练面判型，条目不删" },
  { item: "口语场景重复任务（酒店/餐厅/问路多处）", reason: "话题线与场景线同场景重复", keptAs: "场景只留一份任务，话题引用；重复条目保留归档" },
  { item: "导学 55 条", reason: "非技能课占队列", keptAs: "备考详情导学要点极简版；导学课归档保留" },
];

// ---------- 内容门禁（批 5，进回归） ----------

export function validateConcepts(): string[] {
  const issues: string[] = [];
  const ids = new Set<string>();
  for (const c of CONCEPTS) {
    if (ids.has(c.id)) issues.push(`概念 id 重复 ${c.id}`);
    ids.add(c.id);
    if (!c.lookup.trim()) issues.push(`概念 ${c.id} 查面为空`);
    if (!c.practice.trim() || !c.use.trim()) issues.push(`概念 ${c.id} 练/用面为空`);
    if (!c.errorAnchor.trim()) issues.push(`概念 ${c.id} 无错题锚点`);
  }
  const nameKeys = CONCEPTS.map((c) => `${c.table}:${c.name}`);
  const dupNames = [...new Set(nameKeys.filter((k, i) => nameKeys.indexOf(k) !== i))];
  if (dupNames.length > 0) issues.push(`概念同表重名 ${dupNames.join(",")}`);
  const roots = CONCEPTS.filter((c) => c.type === "root");
  if (roots.length !== 36) issues.push(`词根应 36，实际 ${roots.length}`);
  const affixNames = AFFIXES.map((a) => a.affix);
  if (new Set(affixNames).size !== affixNames.length) issues.push("词缀 canonical 重名");
  for (const g of PREFIX_GROUPS) {
    if (!AFFIXES.some((a) => a.kind === "prefix" && a.group === g)) issues.push(`前缀组 ${g} 为空`);
  }
  for (const g of SUFFIX_GROUPS) {
    if (!AFFIXES.some((a) => a.kind === "suffix" && a.group === g)) issues.push(`后缀组 ${g} 为空`);
  }
  const connectors = conceptsForTable("connectors");
  if (connectors.length !== 53) issues.push(`连接词应 53，实际 ${connectors.length}`);
  for (const c of connectors) {
    if (c.name.includes("练习") || /[\u4e00-\u9fff]/.test(c.name)) continue;
    if (!CONNECTOR_META[c.name] && !c.lookup.includes("｜")) {
      issues.push(`连接词 ${c.name} 缺语法身份/标点`);
    }
  }
  const confusables = CONCEPTS.filter((c) => c.type === "confusable");
  if (confusables.length !== 20) issues.push(`易混应 20，实际 ${confusables.length}`);
  const passages = CONCEPTS.filter((c) => c.type === "passage");
  if (passages.length !== 24) issues.push(`短文应 24，实际 ${passages.length}`);
  for (const kind of ["phonics", "wordform", "syntax", "function", "connectors"] as TableKind[]) {
    const sections = registrySections(kind);
    if (sections.length === 0) issues.push(`五表 ${kind} 无分组`);
    const terms = sections.flatMap((s) => s.rows.map((r) => r.term.replace(" ⭐", "")));
    const dup = terms.filter((t, i) => terms.indexOf(t) !== i);
    // 允许的同名：链总览与正文同名步骤行不计；其余重复即平行清单回潮。
    const bad = [...new Set(dup)].filter(
      (t) => !/^\d /.test(t) && t !== "12 单元音" && t !== "8 双元音" && t !== "24 辅音",
    );
    if (bad.length > 0) issues.push(`五表 ${kind} 重复行 ${bad.join(",")}`);
  }
  // instruct 词源修正守恒：struct 系含 instruct，script 系不含。
  const struct = ROOTS.find((r) => r.root === "struct");
  const script = ROOTS.find((r) => r.root === "script");
  if (!struct?.family.some(([w]) => w === "instruct")) issues.push("instruct 应在 struct 系");
  if (script?.family.some(([w]) => w === "instruct")) issues.push("instruct 不应在 script 系");
  return issues;
}
