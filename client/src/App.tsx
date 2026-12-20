import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
BookOpen,
Flame,
GraduationCap,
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
import { CourseDetailView, CourseImportWizard, CourseShelf, CourseStudy } from "./Courses";
import { Content, saveQuizScope } from "./Content";
import {
DueDayPanel,
DueDaySession,
ReviewCalendar,
finishText,
} from "./Dashboard";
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
import { PhonemeCard } from "./PhonemeCard";
import { PhonemeChart } from "./PhonemeChart";
import { PracticeSession, type PracticeMode } from "./Practice";
import { QuizSession, type QuizScope, type QuizType } from "./Quiz";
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
todayLocal,
tzOffsetMinutes,
type Home,
} from "./shared";

type Tab = "today" | "library" | "courses" | "content" | "me";
type Route =
  | { name: "tab" }
  | { name: "study"; mode: "new" | "review"; nonce: number; extraLimit?: number }
  | { name: "chunkSession"; nonce: number; extra?: boolean }
  | { name: "patternSession"; nonce: number; extra?: boolean }
  | { name: "diagnostic" }
  | { name: "phonemeChart" }
  | { name: "modules"; kind: ModuleKind }
  | { name: "moduleLesson"; id: string }
  | { name: "quiz"; type: QuizType; nonce: number; scope?: QuizScope }
  | {
      name: "practice";
      mode: PracticeMode;
      nonce: number;
      scope?: QuizScope;
      from: "content" | "today" | "course";
      courseId?: string;
    }
  | { name: "dueDay"; date: string; nonce: number }
  | { name: "courseDetail"; id: string }
  | { name: "courseImport" }
  | { name: "courseStudy"; id: string; nonce: number }
  | { name: "word"; id: number }
  | { name: "chunk"; id: string }
  | { name: "pattern"; id: string };

const TABS: { tab: Tab; label: string; icon: typeof HomeIcon }[] = [
  { tab: "today", label: "今日", icon: HomeIcon },
  { tab: "library", label: "词库", icon: LibraryIcon },
  { tab: "courses", label: "课程", icon: GraduationCap },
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
  onOpenCourses,
  onStartCourse,
  onOpenCourse,
  onStartDueDay,
  onOpenPractice,
}: {
  home: Home;
  go: (route: Route) => void;
  openBook: (status: string) => void;
  openChunkBook: (status: string) => void;
  openPatternBook: (status: string) => void;
  onOpenMe: () => void;
  onOpenCourses: () => void;
  onStartCourse: (courseId: string) => void;
  onOpenCourse: (courseId: string) => void;
  onStartDueDay: (date: string) => void;
  onOpenPractice: (mode: PracticeMode, scope?: QuizScope) => void;
}) {
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const coursesQuery = useQuery({
    queryKey: ["courses", todayLocal()],
    queryFn: () =>
      api.listCourses({
        localDate: todayLocal(),
        tzOffsetMinutes: tzOffsetMinutes(),
      }),
  });
  const switchCourse = useMutation({
    mutationFn: (courseId: string) => api.setCurrentCourse({ courseId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["courses"] });
      queryClient.invalidateQueries({ queryKey: ["home"] });
    },
  });
  const currentCourse = coursesQuery.data?.courses.find(
    (c) => c.id === coursesQuery.data?.currentCourseId,
  );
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

      <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5 md:col-span-12 md:mt-0" aria-label="当前课程">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm text-[var(--dim)]">当前课程</p>
            <p className="truncate text-lg font-bold">
              {currentCourse ? currentCourse.name : "我的当前队列"}
            </p>
            <p className="text-sm text-[var(--dim)]">
              {currentCourse
                ? `每日 ${currentCourse.dailyAmount} 条 · ${finishText(currentCourse.remaining, currentCourse.dailyAmount)}${currentCourse.due > 0 ? ` · 本课到期 ${currentCourse.due}` : ""} · 在学每日量合计 ${coursesQuery.data?.activeDailyTotal ?? currentCourse.dailyAmount} 条`
                : ""}
            </p>
          </div>
          <label className="text-sm font-medium">
            切换课程
            <select
              aria-label="切换当前课程"
              value={coursesQuery.data?.currentCourseId ?? "builtin-default"}
              onChange={(e) => switchCourse.mutate(e.target.value)}
              className="mt-1 block min-h-11 max-w-[220px] rounded-[12px] bg-[var(--fill)] px-3 py-2.5 text-[15px] outline-none"
            >
              {(coursesQuery.data?.courses ?? [])
                .filter((c) => !c.archived)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        {currentCourse && (
          <div className="mt-3">
            <ProgressBar value={currentCourse.learned} total={currentCourse.total} />
          </div>
        )}
        {/* 仪表盘数字行：口径与课程进度一致，可点跳对应列表 */}
        <div className="mt-3 grid grid-cols-4 gap-2 hairline-t pt-3 text-center" aria-label="当前课程数字">
          <button
            type="button"
            onClick={() => openBook("all")}
            aria-label={`总数 ${currentCourse?.total ?? home.totalWords}，打开词库`}
            className="min-h-11"
          >
            <span className="block text-xl font-bold tabular-nums">
              {(currentCourse?.total ?? home.totalWords).toLocaleString()}
            </span>
            <span className="block text-xs text-[var(--dim)]">总数</span>
          </button>
          <button
            type="button"
            onClick={() => openBook("knownbook")}
            aria-label={`已掌握 ${currentCourse?.mastered ?? home.masteredWords}，打开熟词本`}
            className="min-h-11"
          >
            <span className="block text-xl font-bold tabular-nums text-[var(--green)]">
              {(currentCourse?.mastered ?? home.masteredWords).toLocaleString()}
            </span>
            <span className="block text-xs text-[var(--dim)]">已掌握</span>
          </button>
          <button
            type="button"
            onClick={() => openBook("learned")}
            aria-label={`已学 ${currentCourse?.learned ?? home.learnedWords}，打开词库已学筛选`}
            className="min-h-11"
          >
            <span className="block text-xl font-bold tabular-nums">
              {(currentCourse?.learned ?? home.learnedWords).toLocaleString()}
            </span>
            <span className="block text-xs text-[var(--dim)]">已学</span>
          </button>
          <button
            type="button"
            onClick={() =>
              currentCourse ? onOpenCourse(currentCourse.id) : onOpenCourses()
            }
            aria-label={`进度 ${currentCourse?.percent ?? 0}%，打开课程详情`}
            className="min-h-11"
          >
            <span className="block text-xl font-bold tabular-nums text-[var(--accent)]">
              {currentCourse?.percent ?? 0}%
            </span>
            <span className="block text-xs text-[var(--dim)]">进度</span>
          </button>
        </div>
        <div className="mt-1 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm">
          <button
            type="button"
            onClick={() =>
              dueTotal > 0
                ? go({ name: "study", mode: "review", nonce: Date.now() })
                : go({ name: "study", mode: "new", nonce: Date.now() })
            }
            aria-label={`今日需学 ${home.newRemainingToday + dueTotal} 项，开始今日任务`}
            className="min-h-11 font-medium"
          >
            今日需学{" "}
            <span className="font-bold tabular-nums">
              {home.newRemainingToday + dueTotal}
            </span>{" "}
            <span className="text-[var(--dim)]">
              （新词 {home.newRemainingToday} + 到期 {dueTotal}）
            </span>
          </button>
          <button
            type="button"
            onClick={onOpenMe}
            aria-label="今日已学明细，打开我的统计"
            className="min-h-11 font-medium"
          >
            今日已学{" "}
            <span className="font-bold tabular-nums">
              {home.today.newLearned +
                home.today.reviews +
                home.today.chunks +
                home.today.patterns}
            </span>{" "}
            <span className="text-[var(--dim)]">
              （新词 {home.today.newLearned} · 复习 {home.today.reviews} · 词块{" "}
              {home.today.chunks} · 句型 {home.today.patterns}）
            </span>
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onStartCourse(currentCourse?.id ?? "builtin-default")}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-[12px] bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)]"
          >
            <Play size={15} /> 开始学习
          </button>
          <button
            type="button"
            onClick={() => currentCourse && onOpenCourse(currentCourse.id)}
            className="min-h-11 rounded-[12px] bg-[var(--fill)] px-4 py-2.5 text-sm font-semibold"
          >
            课程详情
          </button>
          <button
            type="button"
            onClick={onOpenCourses}
            className="min-h-11 rounded-[12px] bg-[var(--accent-soft)] px-4 py-2.5 text-sm font-semibold text-[var(--accent)]"
          >
            全部课程
          </button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 hairline-t pt-3" aria-label="专项练习">
          <span className="text-sm font-medium text-[var(--dim)]">专项练习</span>
          {(
            [
              { mode: "listen", label: "随身听" },
              { mode: "dictation", label: "听写" },
              { mode: "match", label: "对对碰" },
            ] as { mode: PracticeMode; label: string }[]
          ).map(({ mode, label }) => (
            <button
              key={mode}
              type="button"
              aria-label={`按当前课程范围${label}`}
              onClick={() =>
                onOpenPractice(
                  mode,
                  currentCourse
                    ? { kind: "course", courseId: currentCourse.id }
                    : undefined,
                )
              }
              className="min-h-11 rounded-full bg-[var(--fill)] px-4 py-2 text-sm font-semibold"
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {(load.overloaded || load.underloaded) && (
        <section className="mt-4 rounded-[20px] bg-[var(--amber-soft)] p-4 md:col-span-12 md:mt-0" role="status">
          <p className="text-sm leading-relaxed text-[var(--amber)]">
            {load.overloaded
              ? `今日约 ${load.estimatedMinutes} 分钟，超过每日 ${home.settings.dailyMinutes} 分钟 · 建议新词约 ${load.suggestedNew} 个`
              : `今日约 ${load.estimatedMinutes} 分钟，低于每日 ${home.settings.dailyMinutes} 分钟 · 新词可提到约 ${load.suggestedNew} 个`}
          </p>
          <button
            type="button"
            onClick={onOpenMe}
            className="mt-2 min-h-11 text-sm font-semibold text-[var(--amber)] underline underline-offset-4"
          >
            调整设置 ›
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
          <p className="mt-3 text-sm text-[var(--dim)]">今天没有到期项</p>
        )}
        {home.dueWords > home.settings.reviewCap && (
          <p className="mt-3 text-sm text-[var(--dim)]">
            每组 {home.settings.reviewCap} 个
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
        <div className="mt-4 hairline-t pt-3">
          <p className="mb-2 text-sm font-semibold">
            复习日历
            <span className="ml-1.5 text-xs font-normal text-[var(--dim)]">
              未来 30 天
            </span>
          </p>
          <ReviewCalendar
            days={home.forecast30}
            selectedDate={selectedDay}
            onSelect={setSelectedDay}
          />
          {selectedDay && (
            <div className="mt-2">
              <DueDayPanel
                date={selectedDay}
                onOpenItem={(kind, itemId) =>
                  kind === "word"
                    ? go({ name: "word", id: Number(itemId) })
                    : kind === "chunk"
                      ? go({ name: "chunk", id: itemId })
                      : go({ name: "pattern", id: itemId })
                }
                onStart={onStartDueDay}
              />
            </div>
          )}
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
            <p className="mt-1.5 text-xs text-[var(--dim)]">忘了 1–3 天 · 模糊 3–5 天</p>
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
            <p className="mt-1.5 text-xs text-[var(--dim)]">记得 30 天 · 秒懂 60 天</p>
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
                ? `已学 ${newDone}/${newGoal} · 还剩 ${home.newRemainingToday}`
                : `已达成 ${newGoal} · 已学 ${newDone}`}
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
              这一层没有未学词了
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
        </div>
      </section>


      <section className="mt-7 rounded-[20px] bg-[var(--surface)] p-4 md:col-span-12 md:mt-0">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-semibold">词块练习</p>
            <p className="mt-0.5 text-sm text-[var(--dim)]">
              {home.chunksStarted} / {home.totalChunks} · {home.settings.chunkDaily === 0 ? "只练到期" : `今日 ${home.today.chunks}/${home.settings.chunkDaily}`}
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
              {home.patternsStarted} / {home.totalPatterns} · {home.settings.patternDaily === 0 ? "只练到期" : `今日 ${home.today.patterns}/${home.settings.patternDaily}`}
              {home.duePatterns > 0 && ` · ${home.duePatterns} 条到期`}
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
  // 音素详情卡：全局弹层覆盖在会话/详情之上，底层不卸载，
  // 关闭即回原学习步或原卡，不丢状态。触发点统一 dispatch
  // open-phoneme（学步/详情字母块、拼读专栏、音标表格子）。
  const [phonemeCard, setPhonemeCard] = useState<{
    symbol: string;
    also: string[];
    accent?: "en-GB" | "en-US";
  } | null>(null);
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          symbol?: unknown;
          also?: unknown;
          accent?: unknown;
        }>
      ).detail;
      if (detail && typeof detail.symbol === "string") {
        setPhonemeCard({
          symbol: detail.symbol,
          also: Array.isArray(detail.also)
            ? detail.also.filter((s): s is string => typeof s === "string")
            : [],
          ...(detail.accent === "en-GB" || detail.accent === "en-US"
            ? { accent: detail.accent }
            : {}),
        });
      }
    };
    window.addEventListener("open-phoneme", handler);
    return () => window.removeEventListener("open-phoneme", handler);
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
        onStartCourse={(id) =>
          setRoute({ name: "courseStudy", id, nonce: Date.now() })
        }
      />
    );
  } else if (route.name === "quiz") {
    sessionContent = (
      <QuizSession
        key={`${route.type}-${route.nonce}`}
        type={route.type}
        nonce={route.nonce}
        scope={route.scope}
        onExit={() => goTab("content")}
        onAgain={() =>
          setRoute({
            name: "quiz",
            type: route.type,
            nonce: Date.now(),
            scope: route.scope,
          })
        }
        onOpenModule={(id) => openModule(id)}
      />
    );
  } else if (route.name === "practice") {
    const practiceRoute = route;
    sessionContent = (
      <PracticeSession
        key={`${practiceRoute.mode}-${practiceRoute.nonce}`}
        mode={practiceRoute.mode}
        scope={practiceRoute.scope}
        paused={detail !== null}
        onExit={() => {
          if (practiceRoute.from === "course" && practiceRoute.courseId) {
            setRoute({ name: "courseDetail", id: practiceRoute.courseId });
          } else if (practiceRoute.from === "today") {
            goTab("today");
          } else {
            goTab("content");
          }
        }}
        onOpenWord={(id) => openWord(id)}
      />
    );
  } else if (route.name === "dueDay") {
    const dueDate = route.date;
    sessionContent = (
      <DueDaySession
        key={`${dueDate}-${route.nonce}`}
        date={dueDate}
        paused={detail !== null}
        onExit={exitSession}
        onAgain={() =>
          setRoute({ name: "dueDay", date: dueDate, nonce: Date.now() })
        }
        onOpenWord={(id) => openWord(id)}
        onOpenChunk={(id) => openChunk(id)}
        onOpenPattern={(id) => openPattern(id)}
      />
    );
  } else if (route.name === "phonemeChart") {
    sessionContent = <PhonemeChart onBack={() => goTab("content")} />;
  } else if (route.name === "modules") {
    sessionContent = (
      <ModulesHome
        key={route.kind}
        initialKind={route.kind}
        onBack={() => goTab("content")}
        onOpenLesson={(id) => openModule(id)}
      />
    );
  } else if (route.name === "courseDetail") {
    const courseId = route.id;
    sessionContent = (
      <div className="pt-safe">
        <CourseDetailView
          key={courseId}
          courseId={courseId}
          onBack={() => goTab("courses")}
          onStart={(id) => setRoute({ name: "courseStudy", id, nonce: Date.now() })}
          onOpenWord={(id) => openWord(id)}
          onOpenChunk={(id) => openChunk(id)}
          onOpenPattern={(id) => openPattern(id)}
          onQuizScope={(scope) => {
            saveQuizScope(scope);
            goTab("content");
          }}
          onOpenPractice={(mode, scope) =>
            setRoute({
              name: "practice",
              mode,
              nonce: Date.now(),
              scope,
              from: "course",
              courseId,
            })
          }
        />
      </div>
    );
  } else if (route.name === "courseImport") {
    sessionContent = (
      <div className="pt-safe">
        <CourseImportWizard
          onBack={() => goTab("courses")}
          onDone={(id) => setRoute({ name: "courseDetail", id })}
          onStart={(id) => setRoute({ name: "courseStudy", id, nonce: Date.now() })}
        />
      </div>
    );
  } else if (route.name === "courseStudy") {
    const courseId = route.id;
    sessionContent = (
      <CourseStudy
        key={`${courseId}-${route.nonce}`}
        courseId={courseId}
        nonce={route.nonce}
        paused={detail !== null}
        onExit={() => setRoute({ name: "courseDetail", id: courseId })}
        onAgain={() => setRoute({ name: "courseStudy", id: courseId, nonce: Date.now() })}
        onOpenWord={(id) => openWord(id)}
        onOpenChunk={(id) => openChunk(id)}
        onOpenPattern={(id) => openPattern(id)}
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
        onOpenCourses={() => goTab("courses")}
        onStartCourse={(id) => setRoute({ name: "courseStudy", id, nonce: Date.now() })}
        onOpenCourse={(id) => setRoute({ name: "courseDetail", id })}
        onStartDueDay={(date) =>
          setRoute({ name: "dueDay", date, nonce: Date.now() })
        }
        onOpenPractice={(mode, scope) =>
          setRoute({
            name: "practice",
            mode,
            nonce: Date.now(),
            scope,
            from: "today",
          })
        }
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
  } else if (tab === "courses") {
    tabContent = (
      <CourseShelf
        onOpenCourse={(id) => setRoute({ name: "courseDetail", id })}
        onStartCourse={(id) => setRoute({ name: "courseStudy", id, nonce: Date.now() })}
        onImport={() => setRoute({ name: "courseImport" })}
      />
    );
  } else if (tab === "content") {
    tabContent = (
      <Content
        home={home.data}
        onOpenModules={(kind) => setRoute({ name: "modules", kind })}
        onOpenQuiz={(type, scope) =>
          setRoute({ name: "quiz", type, nonce: Date.now(), scope })
        }
        onOpenPractice={(mode, scope) =>
          setRoute({
            name: "practice",
            mode,
            nonce: Date.now(),
            scope,
            from: "content",
          })
        }
        onOpenPhonemeChart={() => setRoute({ name: "phonemeChart" })}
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
          <div className="mx-auto grid grid-cols-5 sm:max-w-[640px]">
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
      {phonemeCard && (
        <PhonemeCard
          key={`${phonemeCard.symbol}-${phonemeCard.also.join(",")}-${phonemeCard.accent ?? ""}`}
          symbol={phonemeCard.symbol}
          also={phonemeCard.also}
          initialAccent={phonemeCard.accent}
          onClose={() => setPhonemeCard(null)}
          onOpenWord={(id) => {
            setPhonemeCard(null);
            openWord(id);
          }}
          onOpenLesson={(id) => {
            setPhonemeCard(null);
            openModule(id);
          }}
        />
      )}
    </div>
  );
}
