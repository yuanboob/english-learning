import { useQuery } from "@tanstack/react-query";
import {
BookOpen,
Flame,
Home as HomeIcon,
LayoutGrid,
Library as LibraryIcon,
Play,
User,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";
import { ChunkDetail, ChunkSession } from "./Chunks";
import { Content } from "./Content";
import {
ModuleLessonView,
ModulesHome,
PlanCard,
} from "./Modules";
import type { ModuleKind } from "./modules-data";
import { Diagnostic } from "./Diagnostic";
import { Library, WordDetail } from "./Library";
import { Me } from "./Me";
import { PatternDetail, PatternSession } from "./Patterns";
import { QuizSession, type QuizType } from "./Quiz";
import { StudySession } from "./Study";
import {
Badge,
BookBadge,
DEPTH_LABELS,
FamiliarityMarks,
ErrorState,
Loading,
ProgressBar,
SectionTitle,
loadEstimate,
setPhonicsEnabled,
setPrimaryAccent,
TOPIC_LABELS,
todayLocal,
tzOffsetMinutes,
type Home,
} from "./shared";

type Tab = "today" | "library" | "content" | "me";
type Route =
  | { name: "tab" }
  | { name: "study"; mode: "new" | "review"; nonce: number; extraLimit?: number }
  | { name: "chunkSession"; nonce: number; extra?: boolean }
  | { name: "patternSession"; nonce: number; extra?: boolean }
  | { name: "diagnostic" }
  | { name: "modules"; kind: ModuleKind }
  | { name: "moduleLesson"; id: string }
  | { name: "quiz"; type: QuizType; nonce: number }
  | { name: "word"; id: number }
  | { name: "chunk"; id: string }
  | { name: "pattern"; id: string };

const TABS: { tab: Tab; label: string; icon: typeof HomeIcon }[] = [
  { tab: "today", label: "今日", icon: HomeIcon },
  { tab: "library", label: "词库", icon: LibraryIcon },
  { tab: "content", label: "内容", icon: LayoutGrid },
  { tab: "me", label: "我的", icon: User },
];

function dateLine(): string {
  const d = new Date();
  const weekday = ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 · 星期${weekday}`;
}

function Today({
  home,
  go,
  openBook,
  openChunkBook,
  openPatternBook,
  onOpenMe,
}: {
  home: Home;
  go: (route: Route) => void;
  openBook: (status: string) => void;
  openChunkBook: (status: string) => void;
  openPatternBook: (status: string) => void;
  onOpenMe: () => void;
}) {
  const dueTotal = home.dueWords + home.dueChunks + home.duePatterns;
  const newDone = home.today.newLearned;
  const newGoal = home.settings.dailyNew;
  const load = loadEstimate(home.settings, dueTotal);
  return (
    <div className="px-4 pb-28 pt-safe sm:px-6 md:pb-12 lg:px-8">
      <div className="pt-1">
        <div className="flex items-baseline justify-between">
          <p className="text-[13px] font-semibold uppercase tracking-wide text-[var(--dim)]">
            {dateLine()}
          </p>
          {home.streak > 0 && (
            <p className="flex items-center gap-1 text-sm font-semibold text-[var(--amber-fill)]">
              <Flame size={16} fill="currentColor" /> 连续 {home.streak} 天
            </p>
          )}
        </div>
        <h1 className="large-title mt-0.5">今日</h1>
      </div>

      <div className="md:mt-5 md:grid md:grid-cols-12 md:items-start md:gap-4 lg:gap-5">
      <PlanCard home={home} />

      {(load.overloaded || load.underloaded) && (
        <section className="mt-4 rounded-[20px] bg-[var(--amber-soft)] p-4 md:col-span-12 md:mt-0" role="status">
          <p className="text-sm leading-relaxed text-[var(--amber)]">
            {load.overloaded
              ? `负荷提醒：新词约 ${load.newMinutes} 分钟 + 词块/句型约 ${load.chunkPatternMinutes} 分钟 + 今日到期复习 ${dueTotal} 项约 ${load.reviewMinutes} 分钟，合计约 ${load.estimatedMinutes} 分钟，超过你设的每日 ${home.settings.dailyMinutes} 分钟。若词块/句型保持现量、只降新词，建议约 ${load.suggestedNew} 个；参考节奏新词 12 · 词块 3 · 句型 2 加少量到期复习约 45 分钟，可用上方小卡一键对齐，也可以忽略。设置不会自动改。`
              : `负荷提醒：新词约 ${load.newMinutes} 分钟 + 词块/句型约 ${load.chunkPatternMinutes} 分钟 + 今日到期复习约 ${load.reviewMinutes} 分钟，合计约 ${load.estimatedMinutes} 分钟，低于你设的每日 ${home.settings.dailyMinutes} 分钟；想用满时间可把每日新词提到约 ${load.suggestedNew} 个。`}
          </p>
          <button
            type="button"
            onClick={onOpenMe}
            className="mt-2 min-h-11 text-sm font-semibold text-[var(--amber)] underline underline-offset-4"
          >
            去「我的」调整学习设置 ›
          </button>
        </section>
      )}

      <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5 md:col-span-7 md:mt-0 md:p-6">
        <div className="flex items-end justify-between">
          <div>
            <p className="text-sm text-[var(--dim)]">到期复习</p>
            <p className="mt-0.5 text-5xl font-bold leading-none">
              {home.dueWords}
              <span className="ml-1 text-base font-medium text-[var(--dim)]">词</span>
            </p>
            {(home.dueChunks > 0 || home.duePatterns > 0) && (
              <p className="mt-1.5 text-sm text-[var(--dim)]">
                另有
                {home.dueChunks > 0 && ` ${home.dueChunks} 个词块`}
                {home.dueChunks > 0 && home.duePatterns > 0 && " ·"}
                {home.duePatterns > 0 && ` ${home.duePatterns} 个句型`}
                到期
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={home.dueWords === 0}
            onClick={() => go({ name: "study", mode: "review", nonce: Date.now() })}
            className="inline-flex min-h-12 items-center gap-1.5 rounded-[14px] bg-[var(--danger-fill)] px-5 py-3 font-semibold text-white disabled:bg-[var(--fill)] disabled:text-[var(--tertiary)]"
          >
            <Play size={17} /> 开始复习
          </button>
        </div>
        {dueTotal === 0 && (
          <p className="mt-3 text-sm text-[var(--dim)]">
            今天没有到期项。学新词、练词块或句型，到期后这里会提醒你。
          </p>
        )}
        {home.dueWords > home.settings.reviewCap && (
          <p className="mt-3 text-sm text-[var(--dim)]">
            每组复习取 {home.settings.reviewCap} 个（每组复习数，在「我的」可改，改后下一组生效），清完一组再来一组。
          </p>
        )}
        <div className="mt-4 grid grid-cols-5 gap-2 hairline-t pt-3 text-center">
          <div>
            <p className="font-bold">
              {newDone >= newGoal ? "已达成" : `${newDone}/${newGoal}`}
            </p>
            <p className="text-xs text-[var(--dim)]">
              {newDone >= newGoal ? `今日新词 · 已学 ${newDone}` : "今日新词"}
            </p>
          </div>
          <div>
            <p className="font-bold">{home.today.reviews}</p>
            <p className="text-xs text-[var(--dim)]">已复习</p>
          </div>
          <div>
            <p className="font-bold">{home.today.chunks}</p>
            <p className="text-xs text-[var(--dim)]">词块练习</p>
          </div>
          <div>
            <p className="font-bold">{home.today.patterns}</p>
            <p className="text-xs text-[var(--dim)]">句型练习</p>
          </div>
          <div>
            <p className="font-bold">
              {home.today.quiz > 0 ? `${home.today.quizCorrect}/${home.today.quiz}` : "—"}
            </p>
            <p className="text-xs text-[var(--dim)]">测验答对</p>
          </div>
        </div>
      </section>

      <section className="mt-3 grid grid-cols-2 gap-2.5 md:col-span-5 md:mt-0 md:grid-cols-1 lg:grid-cols-2" aria-label="生词本与熟词本">
        <div className="rounded-[20px] bg-[var(--surface)] p-4">
          <button
            type="button"
            onClick={() => openBook("newbook")}
            aria-label={`打开生词本，${home.newBookWords} 个单词`}
            className="w-full text-left"
          >
            <p className="flex items-center gap-2 font-semibold text-[var(--amber)]">
              <FamiliarityMarks familiarity="new" confidence="midLow" size="sm" />
              生词本
            </p>
            <p className="mt-1 text-3xl font-bold leading-none">
              {home.newBookWords}
              <span className="ml-1 text-sm font-medium text-[var(--dim)]">词</span>
            </p>
            <p className="mt-1.5 text-xs text-[var(--dim)]">忘了 1–3 天 · 模糊 3–5 天后抽查（生标记粉/黄）</p>
          </button>
          <button
            type="button"
            onClick={() => openChunkBook("newbook")}
            aria-label={`打开词块生词本，${home.newBookChunks} 条`}
            className="mt-2 block text-sm font-medium text-[var(--amber)]"
          >
            词块生词本 {home.newBookChunks} 条 ›
          </button>
          <button
            type="button"
            onClick={() => openPatternBook("newbook")}
            aria-label={`打开句型生词本，${home.newBookPatterns} 条`}
            className="block text-sm font-medium text-[var(--amber)]"
          >
            句型生词本 {home.newBookPatterns} 条 ›
          </button>
        </div>
        <div className="rounded-[20px] bg-[var(--surface)] p-4">
          <button
            type="button"
            onClick={() => openBook("knownbook")}
            aria-label={`打开熟词本，${home.knownBookWords} 个单词`}
            className="w-full text-left"
          >
            <p className="flex items-center gap-2 font-semibold text-[var(--green)]">
              <FamiliarityMarks familiarity="known" confidence="midHigh" size="sm" />
              熟词本
            </p>
            <p className="mt-1 text-3xl font-bold leading-none">
              {home.knownBookWords}
              <span className="ml-1 text-sm font-medium text-[var(--dim)]">词</span>
            </p>
            <p className="mt-1.5 text-xs text-[var(--dim)]">记得 30 天 · 秒懂 60 天后抽查（熟标记蓝/绿）</p>
          </button>
          <button
            type="button"
            onClick={() => openChunkBook("knownbook")}
            aria-label={`打开词块熟词本，${home.knownBookChunks} 条`}
            className="mt-2 block text-sm font-medium text-[var(--green)]"
          >
            词块熟词本 {home.knownBookChunks} 条 ›
          </button>
          <button
            type="button"
            onClick={() => openPatternBook("knownbook")}
            aria-label={`打开句型熟词本，${home.knownBookPatterns} 条`}
            className="block text-sm font-medium text-[var(--green)]"
          >
            句型熟词本 {home.knownBookPatterns} 条 ›
          </button>
        </div>
      </section>

      <section className="mt-7 md:col-span-12 md:mt-0">
        <SectionTitle
          right={
            <span className="text-sm text-[var(--dim)]">
              {home.settings.startCefr} 层起 · 价值分排序
            </span>
          }
        >
          今日新词队列
        </SectionTitle>
        <div className="rounded-[20px] bg-[var(--surface)] px-4 py-4">
          <div className="flex items-center justify-between text-sm">
            <span className="text-[var(--dim)]">
              {home.newRemainingToday > 0
                ? `今日已学 ${newDone} 个，目标 ${newGoal} 个，还剩 ${home.newRemainingToday} 个`
                : `今日目标 ${newGoal} 个已达成（实际已学 ${newDone} 个）`}
            </span>
            <span className="text-[var(--dim)]">约 {home.settings.dailyMinutes} 分钟/天</span>
          </div>
          <div className="mt-2">
            <ProgressBar value={newDone} total={newGoal} />
          </div>
          {home.nextNew.length > 0 ? (
            <ul className="mt-3 divide-y-[0.5px] divide-[var(--border)] lg:grid lg:grid-cols-2 lg:gap-x-8">
              {home.nextNew.map((w) => (
                <li key={w.id}>
                  <button
                    type="button"
                    onClick={() => go({ name: "word", id: w.id })}
                    className="flex w-full items-center gap-2 py-2.5 text-left"
                    aria-label={`查看单词 ${w.word}`}
                  >
                    <span className="headword text-[17px] font-semibold">{w.word}</span>
                    <span className="ipa text-sm text-[var(--dim)]">
                      {home.settings.accent === "en-US" ? w.ipaUs || w.ipaUk : w.ipaUk}
                    </span>
                    <span className="min-w-0 flex-1">
                      <BookBadge familiarity={w.familiarity} confidence={w.confidence} dueAt={w.dueAt} legacySchedule={w.legacySchedule} />
                    </span>
                    <Badge>{w.cefr}</Badge>
                    <Badge tone="accent">{DEPTH_LABELS[w.depth] ?? w.depth}</Badge>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-[var(--dim)]">
              这一层往上已经没有未学词了，去「我的」里调整起始层。
            </p>
          )}
          <button
            type="button"
            onClick={() =>
              go({
                name: "study",
                mode: "new",
                nonce: Date.now(),
                ...(home.newRemainingToday === 0 ? { extraLimit: 12 } : {}),
              })
            }
            className="mt-4 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[var(--accent)] py-3 text-[17px] font-semibold text-[var(--on-accent)]"
          >
            <BookOpen size={18} />
            {home.newRemainingToday > 0
              ? `学今日新词（${home.newRemainingToday} 个）`
              : "加学一组新词"}
          </button>
          <p className="mt-2 text-center text-xs text-[var(--dim)]">
            队列按词族带词力、搭配数与词块中心度算出的价值分排，主题：{home.settings.goalProfile}
          </p>
        </div>
      </section>


      <section className="mt-7 rounded-[20px] bg-[var(--surface)] p-4 md:col-span-12 md:mt-0 lg:col-span-7">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-semibold">词块练习</p>
            <p className="mt-0.5 text-sm text-[var(--dim)]">
              已启动 {home.chunksStarted} / {home.totalChunks} · {home.settings.chunkDaily === 0 ? "每日词块设为 0（只练到期）" : `今日已练 ${home.today.chunks}/${home.settings.chunkDaily} 条${home.chunkDailyRemaining > 0 ? `，还剩 ${home.chunkDailyRemaining} 条` : "，今日目标已达成"}`}
              {home.dueChunks > 0 && ` · ${home.dueChunks} 条到期`}
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              go({
                name: "chunkSession",
                nonce: Date.now(),
                extra:
                  home.dueChunks === 0 && home.chunkDailyRemaining === 0,
              })
            }
            aria-label={
              home.dueChunks === 0 && home.chunkDailyRemaining === 0
                ? "加练一组词块"
                : "开始词块练习"
            }
            className="min-h-11 shrink-0 rounded-[14px] bg-[var(--accent-soft)] px-4 py-2.5 font-semibold text-[var(--accent)]"
          >
            {home.dueChunks === 0 && home.chunkDailyRemaining === 0
              ? "加练一组"
              : "开始练习"}
          </button>
        </div>
        <div className="mt-3">
          <ProgressBar value={home.chunksStarted} total={home.totalChunks} />
        </div>
        <div className="mt-4 flex items-center justify-between gap-3 hairline-t pt-4">
          <div className="min-w-0">
            <p className="font-semibold">句型练习</p>
            <p className="mt-0.5 text-sm text-[var(--dim)]">
              已启动 {home.patternsStarted} / {home.totalPatterns}（搭配 {home.collocationPatternsStarted}/{home.totalCollocationPatterns} · 语法 {home.grammarPatternsStarted}/{home.totalGrammarPatterns}）· {home.settings.patternDaily === 0 ? "每日句型设为 0（只练到期）" : `今日已练 ${home.today.patterns}/${home.settings.patternDaily} 条${home.patternDailyRemaining > 0 ? `，还剩 ${home.patternDailyRemaining} 条` : "，今日目标已达成"}`}
              {home.duePatterns > 0 && ` · ${home.duePatterns} 条到期`} · 新学搭配:语法约 2:1
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              go({
                name: "patternSession",
                nonce: Date.now(),
                extra:
                  home.duePatterns === 0 && home.patternDailyRemaining === 0,
              })
            }
            aria-label={
              home.duePatterns === 0 && home.patternDailyRemaining === 0
                ? "加练一组句型"
                : "开始句型练习"
            }
            className="min-h-11 shrink-0 rounded-[14px] bg-[var(--accent-soft)] px-4 py-2.5 font-semibold text-[var(--accent)]"
          >
            {home.duePatterns === 0 && home.patternDailyRemaining === 0
              ? "加练一组"
              : "开始练习"}
          </button>
        </div>
        <div className="mt-3">
          <ProgressBar value={home.patternsStarted} total={home.totalPatterns} />
        </div>
      </section>

      <div className="md:col-span-12 lg:col-span-5 lg:self-center">
      <p className="mt-6 text-center text-xs leading-relaxed text-[var(--dim)] md:mt-0">
        词库 {home.totalWords.toLocaleString()} 词 · 词块 {home.totalChunks.toLocaleString()} · 句型 {home.totalPatterns}（搭配 {home.totalCollocationPatterns} + 语法 {home.totalGrammarPatterns}）· 已学 {home.learnedWords.toLocaleString()} ·
        生词本 {home.newBookWords.toLocaleString()} 词 + {home.newBookChunks} 词块 + {home.newBookPatterns} 句型 · 熟词本 {home.knownBookWords.toLocaleString()} 词（已确认 {home.masteredWords.toLocaleString()}）+ {home.knownBookChunks} 词块 + {home.knownBookPatterns} 句型
        {home.diagnostic &&
          ` · 上次诊断估识 ${home.diagnostic.estimatedKnown.toLocaleString()} 词（${home.diagnostic.takenLocalDate}）`}
      </p>
      <p className="mt-1 text-center text-xs text-[var(--dim)]">
        主题分布示例：{Object.values(TOPIC_LABELS).slice(0, 5).join(" · ")} 等 19 类，在词库里筛选
      </p>
      </div>
      </div>
    </div>
  );
}

type Detail =
  | { kind: "word"; id: number; fromLibrary: boolean }
  | { kind: "chunk"; id: string; fromLibrary: boolean }
  | { kind: "pattern"; id: string; fromLibrary: boolean }
  | { kind: "module"; id: string; fromLibrary: boolean };

/** Tablet window (>=840px): navigation rail + master-detail. Width-driven,
 *  so split-screen / foldable resizing switches layout without losing the
 *  current word, filters or session state. */
function useIsTablet(): boolean {
  const [isTablet, setIsTablet] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(min-width: 840px)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 840px)");
    const onChange = () => setIsTablet(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return isTablet;
}

export function App() {
  const [tab, setTab] = useState<Tab>("today");
  const [libraryPreset, setLibraryPreset] = useState<{
    kind: "word" | "chunk" | "pattern";
    book: string;
    nonce: number;
  }>({ kind: "word", book: "all", nonce: 0 });
  const [route, setRoute] = useState<Route>({ name: "tab" });
  // Detail navigation is a stack: agree -> agree to do -> head word pops
  // back one level at a time, restoring each level's scroll position.
  const [detailStack, setDetailStack] = useState<
    { detail: Detail; scrollY: number; paneScroll: number }[]
  >([]);
  const detail = detailStack[detailStack.length - 1]?.detail ?? null;
  const isTablet = useIsTablet();
  const savedScrollRef = useRef(0);
  const prevStackLenRef = useRef(0);
  const today = todayLocal();
  const home = useQuery({
    queryKey: ["home", today],
    queryFn: () => api.getHome({ localDate: today, tzOffsetMinutes: tzOffsetMinutes() }),
  });
  // 主攻口音：settings is the source of truth; mirror it into the shared
  // store so every pronunciation row / example follows the same accent.
  const savedAccent = home.data?.settings.accent;
  useEffect(() => {
    setPrimaryAccent(savedAccent);
  }, [savedAccent]);
  const savedPhonics = home.data?.settings.phonicsEnabled;
  useEffect(() => {
    setPhonicsEnabled(savedPhonics);
  }, [savedPhonics]);

  const goTab = (next: Tab) => {
    setTab(next);
    setRoute({ name: "tab" });
    setDetailStack([]);
  };
  const backToToday = () => goTab("today");
  const exitSession = backToToday;
  const openLibrary = (kind: "word" | "chunk" | "pattern", book: string) => {
    setLibraryPreset({ kind, book, nonce: Date.now() });
    goTab("library");
  };
  // Detail stack is separate from the session route: on a phone (and
  // over a study session) it overlays the origin, which stays mounted
  // hidden so search/filters/scroll and the current card survive; on a
  // tablet opened from the library it fills the right pane instead, and
  // resizing across 840px moves the same stack between the two.
  const paneScrollTop = () =>
    document.getElementById("detail-pane")?.scrollTop ?? 0;
  const pushDetail = (next: Detail) => {
    setDetailStack((stack) => {
      if (stack.length === 0) savedScrollRef.current = window.scrollY;
      const updated = stack.map((entry, i) =>
        i === stack.length - 1
          ? { ...entry, scrollY: window.scrollY, paneScroll: paneScrollTop() }
          : entry,
      );
      return [...updated, { detail: next, scrollY: 0, paneScroll: 0 }];
    });
  };
  const openWord = (id: number, fromLibrary = false) =>
    pushDetail({ kind: "word", id, fromLibrary });
  const openChunk = (id: string, fromLibrary = false) =>
    pushDetail({ kind: "chunk", id, fromLibrary });
  const openPattern = (id: string, fromLibrary = false) =>
    pushDetail({ kind: "pattern", id, fromLibrary });
  const openModule = (id: string) =>
    pushDetail({ kind: "module", id, fromLibrary: false });
  // 词卡字母块规则标签 -> 拼读专栏对应课（详情栈覆盖，返回原卡）。
  useEffect(() => {
    const handler = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (typeof id === "string" && id.startsWith("phonics-")) {
        pushDetail({ kind: "module", id, fromLibrary: false });
      }
    };
    window.addEventListener("open-module-lesson", handler);
    return () => window.removeEventListener("open-module-lesson", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const backFromDetail = () => {
    setDetailStack((stack) => stack.slice(0, -1));
  };
  const detailInPane =
    detail?.fromLibrary === true && isTablet && route.name === "tab";
  useEffect(() => {
    const prevLen = prevStackLenRef.current;
    const len = detailStack.length;
    prevStackLenRef.current = len;
    if (len === prevLen) return;
    if (len > prevLen) {
      // Pushed a new level: start at its top (pane scrolls itself).
      if (!detailInPane) window.scrollTo(0, 0);
      const pane = document.getElementById("detail-pane");
      if (pane && detailInPane) pane.scrollTop = 0;
    } else if (len > 0) {
      // Popped back to the previous detail: restore its scroll.
      const entry = detailStack[len - 1];
      if (entry) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (detailInPane) {
              const pane = document.getElementById("detail-pane");
              if (pane) pane.scrollTop = entry.paneScroll;
            } else {
              window.scrollTo(0, entry.scrollY);
            }
          }),
        );
      }
    } else if (!isTablet || route.name !== "tab") {
      // Stack emptied: back to the origin (list / today / study card).
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          window.scrollTo(0, savedScrollRef.current),
        ),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailStack.length]);

  let sessionContent: React.ReactNode = null;
  if (route.name === "study") {
    sessionContent = (
      <StudySession
        key={`${route.mode}-${route.nonce}`}
        mode={route.mode}
        nonce={route.nonce}
        extraLimit={route.extraLimit}
        paused={detail !== null}
        onExit={exitSession}
        onOpenWord={(id) => openWord(id)}
        onOpenChunk={(id) => openChunk(id)}
        onOpenPattern={(id) => openPattern(id)}
        onAgain={(extra) =>
          setRoute({
            name: "study",
            mode: route.mode,
            nonce: Date.now(),
            ...(extra ? { extraLimit: 12 } : {}),
          })
        }
      />
    );
  } else if (route.name === "chunkSession") {
    sessionContent = (
      <ChunkSession
        key={route.nonce}
        nonce={route.nonce}
        extra={route.extra ?? false}
        paused={detail !== null}
        onExit={exitSession}
        onOpenWord={(id) => openWord(id)}
        onAgain={(extra) =>
          setRoute({ name: "chunkSession", nonce: Date.now(), extra })
        }
      />
    );
  } else if (route.name === "patternSession") {
    sessionContent = (
      <PatternSession
        key={route.nonce}
        nonce={route.nonce}
        extra={route.extra ?? false}
        paused={detail !== null}
        onExit={exitSession}
        onOpenWord={(id) => openWord(id)}
        onAgain={(extra) =>
          setRoute({ name: "patternSession", nonce: Date.now(), extra })
        }
      />
    );
  } else if (route.name === "diagnostic") {
    sessionContent = (
      <Diagnostic
        onExit={() => goTab("content")}
        onStartLearning={() =>
          setRoute({ name: "study", mode: "new", nonce: Date.now() })
        }
      />
    );
  } else if (route.name === "quiz") {
    sessionContent = (
      <QuizSession
        key={`${route.type}-${route.nonce}`}
        type={route.type}
        nonce={route.nonce}
        onExit={() => goTab("content")}
        onAgain={() => setRoute({ name: "quiz", type: route.type, nonce: Date.now() })}
        onOpenModule={(id) => openModule(id)}
      />
    );
  } else if (route.name === "modules") {
    sessionContent = (
      <ModulesHome
        key={route.kind}
        initialKind={route.kind}
        onBack={() => goTab("content")}
        onOpenLesson={(id) => openModule(id)}
      />
    );
  } else if (route.name === "moduleLesson") {
    const moduleId = route.id;
    sessionContent = (
      <ModuleLessonView
        key={moduleId}
        moduleId={moduleId}
        onBack={() =>
          setRoute({
            name: "modules",
            kind: moduleId.startsWith("grammar") ? "grammar" : "phonics",
          })
        }
        onOpenLesson={(id) => setRoute({ name: "moduleLesson", id })}
        onOpenWord={(id) => openWord(id)}
        onOpenPattern={(id) => openPattern(id)}
      />
    );
  }

  const detailContent = detail ? (
    detail.kind === "word" ? (
      <WordDetail
        key={`word-${detail.id}`}
        wordId={detail.id}
        onBack={backFromDetail}
        onOpenWord={(id) => openWord(id, detail.fromLibrary)}
        onOpenChunk={(id) => openChunk(id, detail.fromLibrary)}
        onOpenPattern={(id) => openPattern(id, detail.fromLibrary)}
      />
    ) : detail.kind === "chunk" ? (
      <ChunkDetail
        key={`chunk-${detail.id}`}
        chunkId={detail.id}
        onBack={backFromDetail}
        onOpenChunk={(id) => openChunk(id, detail.fromLibrary)}
        onOpenWord={(id) => openWord(id, detail.fromLibrary)}
      />
    ) : detail.kind === "module" ? (
      <ModuleLessonView
        key={`module-${detail.id}`}
        moduleId={detail.id}
        onBack={backFromDetail}
        onOpenLesson={(id) => openModule(id)}
        onOpenWord={(id) => openWord(id, detail.fromLibrary)}
        onOpenPattern={(id) => openPattern(id, detail.fromLibrary)}
      />
    ) : (
      <PatternDetail
        key={`pattern-${detail.id}`}
        patternId={detail.id}
        onBack={backFromDetail}
        onOpenWord={(id) => openWord(id, detail.fromLibrary)}
      />
    )
  ) : null;

  let tabContent: React.ReactNode;
  if (home.isPending) {
    tabContent = (
      <div className="px-4 pt-safe sm:px-6 lg:px-8">
        <Loading text="正在打开你的词库…" />
      </div>
    );
  } else if (home.error) {
    tabContent = (
      <div className="px-4 pt-safe sm:px-6 lg:px-8">
        <ErrorState message={home.error.message} onRetry={() => home.refetch()} />
      </div>
    );
  } else if (tab === "today") {
    tabContent = (
      <Today
        home={home.data}
        go={(next) => {
          if (next.name === "word") openWord(next.id);
          else if (next.name === "chunk") openChunk(next.id);
          else if (next.name === "pattern") openPattern(next.id);
          else setRoute(next);
        }}
        openBook={(status) => openLibrary("word", status)}
        openChunkBook={(status) => openLibrary("chunk", status)}
        openPatternBook={(status) => openLibrary("pattern", status)}
        onOpenMe={() => goTab("me")}
      />
    );
  } else if (tab === "library") {
    tabContent = (
      <div className="pt-safe">
        <Library
          key={libraryPreset.nonce}
          initialKind={libraryPreset.kind}
          initialBook={libraryPreset.book}
          onOpenWord={(id) => openWord(id, true)}
          onOpenChunk={(id) => openChunk(id, true)}
          onOpenPattern={(id) => openPattern(id, true)}
          onStartChunkSession={() =>
            setRoute({ name: "chunkSession", nonce: Date.now() })
          }
          onStartPatternSession={() =>
            setRoute({ name: "patternSession", nonce: Date.now() })
          }
          detail={detailInPane ? detailContent : undefined}
          selectedKey={detail ? `${detail.kind}-${detail.id}` : undefined}
        />
      </div>
    );
  } else if (tab === "content") {
    tabContent = (
      <Content
        home={home.data}
        onOpenModules={(kind) => setRoute({ name: "modules", kind })}
        onOpenQuiz={(type) => setRoute({ name: "quiz", type, nonce: Date.now() })}
        onOpenDiagnostic={() => setRoute({ name: "diagnostic" })}
      />
    );
  } else {
    tabContent = (
      <div className="pt-safe">
        <Me settings={home.data.settings} />
      </div>
    );
  }

  // One due口径： the 今日 badge counts every due item （单词+词块+句型）;
  // other tabs carry no badge so the same backlog is never split.
  const navBadge = (t: Tab) =>
    t === "today"
      ? (home.data?.dueWords ?? 0) +
        (home.data?.dueChunks ?? 0) +
        (home.data?.duePatterns ?? 0)
      : 0;
  const navLabel = (t: Tab, label: string) => {
    const badge = navBadge(t);
    return badge > 0 && home.data
      ? `${label}，${badge} 项到期抽查（单词 ${home.data.dueWords} · 词块 ${home.data.dueChunks} · 句型 ${home.data.duePatterns}）`
      : label;
  };
  const badgeChip = (t: Tab) => {
    const badge = navBadge(t);
    return badge > 0 ? (
      <span className="absolute -right-3 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--danger-fill)] px-1 text-[10px] font-bold leading-none text-white">
        {badge > 99 ? "99+" : badge}
      </span>
    ) : null;
  };

  const showTabBar = route.name === "tab" && !detail;
  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {/* Tablet navigation rail (>=840px), replaces the bottom bar */}
      <nav
        aria-label="主导航"
        className="material fixed inset-y-0 left-0 z-20 hidden w-[92px] flex-col items-center gap-1.5 border-r border-[var(--border)] pb-safe pl-safe pt-safe md:flex"
      >
        <div className="flex flex-col items-center gap-1.5 pt-6">
          {TABS.map(({ tab: t, label, icon: Icon }) => (
            <button
              key={t}
              type="button"
              aria-pressed={tab === t && route.name === "tab"}
              aria-label={navLabel(t, label)}
              onClick={() => goTab(t)}
              className={`flex min-h-16 w-[72px] flex-col items-center justify-center gap-1 rounded-[16px] text-xs font-medium ${
                tab === t && route.name === "tab"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--dim)]"
              }`}
            >
              <span className="relative">
                <Icon size={26} strokeWidth={tab === t ? 2.2 : 1.8} />
                {badgeChip(t)}
              </span>
              {label}
            </button>
          ))}
        </div>
      </nav>
      <main className="mx-auto w-full sm:max-w-[640px] md:max-w-none md:pl-[92px] lg:max-w-[1292px]">
        {sessionContent ? (
          <>
            {/* Session stays mounted under a detail overlay so the
                current card, reveal state and typed sentence survive
                a trip into a linked detail and back. */}
            <div className={detail ? "hidden" : undefined}>{sessionContent}</div>
            {detail && (
              <div className="mx-auto w-full max-w-[760px] pt-safe">{detailContent}</div>
            )}
          </>
        ) : (
          <>
            <div className={detail && !detailInPane ? "hidden" : undefined}>
              {tabContent}
            </div>
            {detail && !detailInPane && (
              <div className="mx-auto w-full max-w-[760px]">{detailContent}</div>
            )}
          </>
        )}
      </main>
      {showTabBar && (
        <nav
          aria-label="主导航"
          className="material hairline-t fixed inset-x-0 bottom-0 z-10 pb-safe md:hidden"
        >
          <div className="mx-auto grid grid-cols-4 sm:max-w-[640px]">
            {TABS.map(({ tab: t, label, icon: Icon }) => (
              <button
                key={t}
                type="button"
                aria-pressed={tab === t}
                aria-label={navLabel(t, label)}
                onClick={() => goTab(t)}
                className={`flex min-h-14 flex-col items-center justify-center gap-0.5 pb-1 pt-2 text-[10px] font-medium ${
                  tab === t ? "text-[var(--accent)]" : "text-[var(--dim)]"
                }`}
              >
                <span className="relative">
                  <Icon size={25} strokeWidth={tab === t ? 2.2 : 1.8} />
                  {badgeChip(t)}
                </span>
                {label}
              </button>
            ))}
          </div>
        </nav>
      )}
    </div>
  );
}
