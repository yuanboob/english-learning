import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
ChevronDown,
ChevronRight,
Flame,
GraduationCap,
Home as HomeIcon,
Library as LibraryIcon,
Play,
User,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";
import { ChunkDetail } from "./Chunks";
import {
CourseDetailView,
CourseImportWizard,
CourseShelf,
CourseStudy,
type CoursesSegment,
} from "./Courses";
import {
DiagnosticEntry,
KnowledgeArea,
OptionSheet,
PracticeArea,
} from "./CourseAreas";
import {
DueDayPanel,
DueDaySession,
ReviewCalendar,
finishText,
} from "./Dashboard";
import { ModuleLessonView, ModulesHome } from "./Modules";
import type { ModuleKind } from "./modules-data";
import { Diagnostic } from "./Diagnostic";
import { Library, WordDetail } from "./Library";
import { Me } from "./Me";
import { PatternDetail } from "./Patterns";
import { PhonemeCard } from "./PhonemeCard";
import { PhonemeChart } from "./PhonemeChart";
import { PracticeSession, type PracticeMode } from "./Practice";
import { QuizSession, type QuizScope, type QuizType } from "./Quiz";
import {
ErrorState,
Loading,
ProgressBar,
courseLoadEstimate,
setPhonicsEnabled,
setPrimaryAccent,
todayLocal,
tzOffsetMinutes,
type Home,
} from "./shared";

type Tab = "today" | "courses" | "library" | "me";
// 练习统一以课程为准：没有独立于课程的新词/词块/句型队列路由，
// 五步只从课程队列（courseStudy）或本课到期日（dueDay）进入。
type Route =
  | { name: "tab" }
  | { name: "diagnostic" }
  | { name: "phonemeChart" }
  | { name: "modules"; kind: ModuleKind }
  | { name: "moduleLesson"; id: string }
  | { name: "quiz"; type: QuizType; nonce: number; scope?: QuizScope; from?: "today" | "courses" }
  | {
      name: "practice";
      mode: PracticeMode;
      nonce: number;
      scope?: QuizScope;
      from: "courses" | "today" | "course";
      courseId?: string;
    }
  | { name: "dueDay"; date: string; courseId?: string; nonce: number }
  | { name: "courseDetail"; id: string; from?: "today" | "courses" | "me" }
  | { name: "courseImport" }
  | {
      name: "courseStudy";
      id: string;
      nonce: number;
      from?: "today" | "courses" | "courseDetail";
    }
  | { name: "word"; id: number }
  | { name: "chunk"; id: string }
  | { name: "pattern"; id: string };

// 底栏四项：练习以课程为准、词库是底座，故课程排在词库前；
// 原「内容」页已拆入课程页练习/知识段，不再占一栏。
const TABS: { tab: Tab; label: string; icon: typeof HomeIcon }[] = [
  { tab: "today", label: "今日", icon: HomeIcon },
  { tab: "courses", label: "课程", icon: GraduationCap },
  { tab: "library", label: "词库", icon: LibraryIcon },
  { tab: "me", label: "我的", icon: User },
];

function dateLine(): string {
  const d = new Date();
  const weekday = ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 · 星期${weekday}`;
}

/**
 * 今日只答一件事：今天学什么。词库是数据底座，练习统一以课程为准——
 * 自上而下仅四块：当前课程卡 / 今日任务一行 / 开始学习大按钮 /
 * 本课复习日历。生熟本在词库、弹性计划在我的、词块句型本身是课程，
 * 不再在今日重复堆卡与数字。全部数字只算当前课程引用 ∩ 全局进度。
 */
function Today({
  home,
  onOpenItem,
  onOpenCourses,
  onImportCourse,
  onStartCourse,
  onOpenCourse,
  onStartDueDay,
  onOpenPracticeArea,
}: {
  home: Home;
  onOpenItem: (kind: "word" | "chunk" | "pattern", id: string) => void;
  onOpenCourses: () => void;
  onImportCourse: () => void;
  onStartCourse: (courseId: string) => void;
  onOpenCourse: (courseId: string) => void;
  onStartDueDay: (date: string, courseId: string) => void;
  onOpenPracticeArea: () => void;
}) {
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [switchOpen, setSwitchOpen] = useState(false);
  const queryClient = useQueryClient();
  const today = todayLocal();
  const coursesQuery = useQuery({
    queryKey: ["courses", today],
    queryFn: () =>
      api.listCourses({
        localDate: today,
        tzOffsetMinutes: tzOffsetMinutes(),
      }),
  });
  const currentCourse = coursesQuery.data?.courses.find(
    (c) => c.id === coursesQuery.data?.currentCourseId && !c.archived,
  );
  const currentCourseId = currentCourse?.id;
  const courseToday = useQuery({
    queryKey: ["course-today", currentCourseId ?? "", today],
    queryFn: () =>
      api.getCourseToday({
        courseId: currentCourseId as string,
        localDate: today,
        tzOffsetMinutes: tzOffsetMinutes(),
      }),
    enabled: Boolean(currentCourseId),
  });
  // 切换课程后日历展开项随之重置，数字/队列/日历全部换成本课口径。
  useEffect(() => {
    setSelectedDay(null);
  }, [currentCourseId]);
  const switchCourse = useMutation({
    mutationFn: (courseId: string) => api.setCurrentCourse({ courseId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["courses"] });
      queryClient.invalidateQueries({ queryKey: ["course-today"] });
      queryClient.invalidateQueries({ queryKey: ["home"] });
    },
  });
  const alignDaily = useMutation({
    mutationFn: (args: { courseId: string; dailyAmount: number }) =>
      api.updateCourse(args),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["courses"] });
      queryClient.invalidateQueries({ queryKey: ["course-today"] });
      queryClient.invalidateQueries({ queryKey: ["course-detail"] });
    },
  });

  const todayNew = courseToday.data?.todayNew ?? 0;
  const due = courseToday.data?.due ?? currentCourse?.due ?? 0;
  const todayLearned = courseToday.data?.todayLearned ?? 0;
  // 负荷课程口径：本课今日新词 + 其他在学课每日量 + 本课到期，
  // 与「我的」负荷汇总同一算法、同一数字。
  const load = courseLoadEstimate(home.settings, {
    currentId: currentCourseId ?? null,
    currentTodayNew: todayNew,
    due,
    courses: coursesQuery.data?.courses ?? [],
  });
  const taskTotal = todayNew + due;
  const courseFinished =
    currentCourse !== undefined &&
    currentCourse.remaining <= 0 &&
    due === 0;

  return (
    <div className="px-4 pb-28 pt-safe sm:px-6 md:pb-12 lg:px-8">
      <div className="mx-auto w-full max-w-[760px]">
        <div className="flex items-baseline justify-between pt-1">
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

        {coursesQuery.isPending ? (
          <Loading text="正在打开当前课程…" />
        ) : coursesQuery.error ? (
          <ErrorState
            message={coursesQuery.error.message}
            onRetry={() => coursesQuery.refetch()}
          />
        ) : !currentCourse ? (
          <section
            className="mt-4 rounded-[20px] bg-[var(--surface)] p-5 text-center"
            aria-label="选择课程"
          >
            <p className="text-lg font-bold">选一门课程开始</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              练习以课程为准，选好后今日只显示这门课的任务
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={onOpenCourses}
                className="min-h-12 rounded-[14px] bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--on-accent)]"
              >
                选课程
              </button>
              <button
                type="button"
                onClick={onImportCourse}
                className="min-h-12 rounded-[14px] bg-[var(--fill)] px-5 py-3 font-semibold"
              >
                导入课程
              </button>
            </div>
          </section>
        ) : (
          <>
            {/* 1 当前课程卡 */}
            <section
              className="mt-4 rounded-[20px] bg-[var(--surface)] p-5"
              aria-label="当前课程"
            >
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-[var(--dim)]">当前课程</p>
                  <button
                    type="button"
                    onClick={() => onOpenCourse(currentCourse.id)}
                    aria-label={`打开课程详情 ${currentCourse.name}`}
                    className="flex min-h-11 max-w-full items-center gap-1 text-left text-xl font-bold"
                  >
                    <span className="truncate">{currentCourse.name}</span>
                    <ChevronRight
                      size={18}
                      className="shrink-0 text-[var(--tertiary)]"
                    />
                  </button>
                </div>
                <button
                  type="button"
                  aria-label={`切换当前课程，当前 ${currentCourse.name}`}
                  aria-haspopup="dialog"
                  onClick={() => setSwitchOpen(true)}
                  className="flex min-h-11 shrink-0 items-center gap-1 rounded-full bg-[var(--fill)] px-3.5 py-2 text-[15px] font-semibold"
                >
                  切换
                  <ChevronDown size={15} className="text-[var(--dim)]" />
                </button>
                {switchOpen && (
                  <OptionSheet
                    title="切换当前课程"
                    value={currentCourse.id}
                    options={(coursesQuery.data?.courses ?? [])
                      .filter((c) => !c.archived)
                      .map((c) => ({
                        value: c.id,
                        label: c.name,
                        hint: `已学 ${c.learned.toLocaleString()}/${c.total.toLocaleString()} · ${c.percent}%`,
                      }))}
                    onPick={(id) => {
                      if (id !== currentCourse.id) switchCourse.mutate(id);
                    }}
                    onClose={() => setSwitchOpen(false)}
                  />
                )}
              </div>
              <div className="mt-2">
                <ProgressBar
                  value={currentCourse.learned}
                  total={currentCourse.total}
                />
              </div>
              <p className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                <span>
                  已学{" "}
                  <span className="font-bold tabular-nums">
                    {currentCourse.learned.toLocaleString()}/
                    {currentCourse.total.toLocaleString()}
                  </span>
                  <span className="ml-1.5 font-semibold text-[var(--accent)]">
                    {currentCourse.percent}%
                  </span>
                </span>
                <span className="text-[var(--dim)]">
                  每日 {currentCourse.dailyAmount} 条 ·{" "}
                  {finishText(
                    currentCourse.remaining,
                    currentCourse.dailyAmount,
                  )}
                </span>
              </p>
            </section>

            {/* 2 今日任务一行 + 3 开始学习 */}
            <section
              className="mt-3 rounded-[20px] bg-[var(--surface)] p-5"
              aria-label="今日任务"
            >
              <p
                className="whitespace-nowrap text-center text-[15px] sm:text-[17px]"
                aria-label={`今日任务：新词 ${todayNew}，到期复习 ${due}，今日已学 ${todayLearned}，约 ${load.estimatedMinutes} 分钟`}
              >
                新词{" "}
                <span className="font-bold tabular-nums">{todayNew}</span>
                <span className="mx-1.5 text-[var(--tertiary)]">·</span>
                到期复习{" "}
                <span className="font-bold tabular-nums">{due}</span>
                <span className="mx-1.5 text-[var(--tertiary)]">·</span>
                今日已学{" "}
                <span className="font-bold tabular-nums">{todayLearned}</span>
                <span className="ml-2 text-sm text-[var(--dim)]">
                  约 {load.estimatedMinutes} 分
                </span>
              </p>
              {load.overloaded && (
                <p
                  className="mt-1.5 text-center text-sm text-[var(--amber)]"
                  role="status"
                >
                  含其他在学约 {load.estimatedMinutes} 分，超过每日{" "}
                  {home.settings.dailyMinutes} 分钟
                  {load.alignable &&
                    load.suggestedCurrentDaily < currentCourse.dailyAmount ? (
                    <button
                      type="button"
                      disabled={alignDaily.isPending}
                      onClick={() =>
                        alignDaily.mutate({
                          courseId: currentCourse.id,
                          dailyAmount: load.suggestedCurrentDaily,
                        })
                      }
                      aria-label={`一键对齐本课每日量到 ${load.suggestedCurrentDaily} 条`}
                      className="ml-1.5 min-h-11 font-semibold underline underline-offset-4 disabled:opacity-50"
                    >
                      一键对齐到每日 {load.suggestedCurrentDaily} 条
                    </button>
                  ) : (
                    <span>，需调低其他在学每日量或移出在学</span>
                  )}
                </p>
              )}
              {alignDaily.error && (
                <p className="mt-1 text-center text-sm text-[var(--danger)]">
                  对齐失败：{alignDaily.error.message}
                </p>
              )}
              <button
                type="button"
                onClick={() =>
                  courseFinished
                    ? onOpenCourses()
                    : onStartCourse(currentCourse.id)
                }
                aria-label={
                  courseFinished
                    ? "本课已学完，选下一门课程"
                    : `开始学习当前课程，新词 ${todayNew} 条加到期复习 ${due} 条`
                }
                className="mt-3 flex min-h-14 w-full items-center justify-center gap-2 rounded-[16px] bg-[var(--accent)] py-3.5 text-[17px] font-semibold text-[var(--on-accent)]"
              >
                <Play size={18} />
                {courseFinished
                  ? "本课已学完 · 选下一门"
                  : taskTotal > 0
                    ? "开始学习"
                    : "继续学习"}
              </button>
              <div className="mt-1 flex items-center justify-center">
                {due > 0 && (
                  <button
                    type="button"
                    onClick={() => onStartDueDay(today, currentCourse.id)}
                    aria-label={`只复习本课到期 ${due} 条`}
                    className="min-h-11 flex-1 px-2 text-sm font-semibold text-[var(--danger)]"
                  >
                    复习到期 {due}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenPracticeArea}
                  aria-label={`专项练习，范围为当前课程 ${currentCourse.name}`}
                  className="min-h-11 flex-1 px-2 text-sm font-semibold text-[var(--accent)]"
                >
                  专项练习
                </button>
                <button
                  type="button"
                  onClick={onOpenCourses}
                  aria-label="全部课程"
                  className="min-h-11 flex-1 px-2 text-sm font-semibold text-[var(--dim)]"
                >
                  全部课程
                </button>
              </div>
            </section>

            {/* 4 本课复习日历 */}
            <section
              className="mt-3 rounded-[20px] bg-[var(--surface)] p-5"
              aria-label="复习日历"
            >
              <p className="mb-2 text-sm font-semibold">
                复习日历
                <span className="ml-1.5 text-xs font-normal text-[var(--dim)]">
                  本课未来 30 天
                </span>
              </p>
              {courseToday.isPending ? (
                <p className="py-2 text-sm text-[var(--dim)]">读取中…</p>
              ) : courseToday.error ? (
                <p className="py-2 text-sm text-[var(--danger)]">
                  读取失败：{courseToday.error.message}
                  <button
                    type="button"
                    onClick={() => courseToday.refetch()}
                    className="ml-2 min-h-11 font-semibold underline underline-offset-4"
                  >
                    重试
                  </button>
                </p>
              ) : (
                <>
                  <ReviewCalendar
                    days={courseToday.data.forecast30}
                    selectedDate={selectedDay}
                    onSelect={setSelectedDay}
                  />
                  {selectedDay && (
                    <div className="mt-2">
                      <DueDayPanel
                        date={selectedDay}
                        courseId={currentCourse.id}
                        onOpenItem={(kind, itemId) => {
                          if (kind !== "custom") onOpenItem(kind, itemId);
                        }}
                        onStart={(date) =>
                          onStartDueDay(date, currentCourse.id)
                        }
                      />
                    </div>
                  )}
                </>
              )}
            </section>
          </>
        )}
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
  // 课程页分段与练习范围：状态留在 App，进练习/专栏/诊断会话时
  // 课程页卸载，返回仍落回原分段、原范围、原滚动位置。
  // 范围 null = 当前课程；课程详情带单元进来时显式指定。
  const [coursesSegment, setCoursesSegment] =
    useState<CoursesSegment>("shelf");
  const [practiceScope, setPracticeScope] = useState<QuizScope | null>(null);
  const [focusPracticeNonce, setFocusPracticeNonce] = useState(0);
  // 今日页直达练习区时记来源：从那里开始的会话退出回今日，不回课程页。
  const [practiceOrigin, setPracticeOrigin] = useState<"today" | null>(null);
  const coursesScrollRef = useRef(0);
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
  const courses = useQuery({
    queryKey: ["courses", today],
    queryFn: () =>
      api.listCourses({ localDate: today, tzOffsetMinutes: tzOffsetMinutes() }),
  });
  const currentCourse = courses.data?.courses.find(
    (c) => c.id === courses.data?.currentCourseId && !c.archived,
  );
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
    setPracticeOrigin(null);
  };
  // 从课程页进会话前记滚动位置；返回课程页原分段并恢复位置。
  const captureCoursesScroll = () => {
    coursesScrollRef.current = window.scrollY;
  };
  const returnToCourses = (segment: CoursesSegment) => {
    setCoursesSegment(segment);
    goTab("courses");
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        window.scrollTo(0, coursesScrollRef.current),
      ),
    );
  };
  const backToToday = () => goTab("today");
  const exitSession = backToToday;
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
  if (route.name === "diagnostic") {
    sessionContent = (
      <Diagnostic
        onExit={() => returnToCourses("shelf")}
        onStartLearning={() =>
          setRoute({
            name: "courseStudy",
            id: currentCourse?.id ?? "builtin-default",
            nonce: Date.now(),
            from: "today",
          })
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
        onExit={() =>
          route.from === "today" ? goTab("today") : returnToCourses("practice")
        }
        onAgain={() =>
          setRoute({
            name: "quiz",
            type: route.type,
            nonce: Date.now(),
            scope: route.scope,
            from: route.from,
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
            returnToCourses("practice");
          }
        }}
        onOpenWord={(id) => openWord(id)}
      />
    );
  } else if (route.name === "dueDay") {
    const dueDate = route.date;
    const dueCourseId = route.courseId;
    sessionContent = (
      <DueDaySession
        key={`${dueCourseId ?? "all"}-${dueDate}-${route.nonce}`}
        date={dueDate}
        courseId={dueCourseId}
        paused={detail !== null}
        onExit={exitSession}
        onAgain={() =>
          setRoute({
            name: "dueDay",
            date: dueDate,
            courseId: dueCourseId,
            nonce: Date.now(),
          })
        }
        onOpenWord={(id) => openWord(id)}
        onOpenChunk={(id) => openChunk(id)}
        onOpenPattern={(id) => openPattern(id)}
      />
    );
  } else if (route.name === "phonemeChart") {
    sessionContent = <PhonemeChart onBack={() => returnToCourses("knowledge")} />;
  } else if (route.name === "modules") {
    sessionContent = (
      <ModulesHome
        key={route.kind}
        initialKind={route.kind}
        onBack={() => returnToCourses("knowledge")}
        onOpenLesson={(id) => openModule(id)}
      />
    );
  } else if (route.name === "courseDetail") {
    const courseId = route.id;
    const detailFrom = route.from;
    sessionContent = (
      <div className="pt-safe">
        <CourseDetailView
          key={courseId}
          courseId={courseId}
          onBack={() =>
            goTab(
              detailFrom === "today"
                ? "today"
                : detailFrom === "me"
                  ? "me"
                  : "courses",
            )
          }
          onStart={(id) =>
            setRoute({
              name: "courseStudy",
              id,
              nonce: Date.now(),
              from: "courseDetail",
            })
          }
          onOpenWord={(id) => openWord(id)}
          onOpenChunk={(id) => openChunk(id)}
          onOpenPattern={(id) => openPattern(id)}
          onQuizScope={(scope) => {
            setPracticeScope(scope);
            setCoursesSegment("practice");
            goTab("courses");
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
    const studyFrom = route.from;
    sessionContent = (
      <CourseStudy
        key={`${courseId}-${route.nonce}`}
        courseId={courseId}
        nonce={route.nonce}
        paused={detail !== null}
        onExit={() =>
          studyFrom === "today"
            ? goTab("today")
            : studyFrom === "courses"
              ? goTab("courses")
              : setRoute({ name: "courseDetail", id: courseId })
        }
        onAgain={() =>
          setRoute({
            name: "courseStudy",
            id: courseId,
            nonce: Date.now(),
            from: studyFrom,
          })
        }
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
        onOpenItem={(kind, id) => {
          if (kind === "word") openWord(Number(id));
          else if (kind === "chunk") openChunk(id);
          else openPattern(id);
        }}
        onOpenCourses={() => goTab("courses")}
        onImportCourse={() => setRoute({ name: "courseImport" })}
        onStartCourse={(id) =>
          setRoute({
            name: "courseStudy",
            id,
            nonce: Date.now(),
            from: "today",
          })
        }
        onOpenCourse={(id) =>
          setRoute({ name: "courseDetail", id, from: "today" })
        }
        onStartDueDay={(date, courseId) =>
          setRoute({ name: "dueDay", date, courseId, nonce: Date.now() })
        }
        onOpenPracticeArea={() => {
          setPracticeScope(null);
          setCoursesSegment("practice");
          setFocusPracticeNonce(Date.now());
          goTab("courses");
          setPracticeOrigin("today");
        }}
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
          detail={detailInPane ? detailContent : undefined}
          selectedKey={detail ? `${detail.kind}-${detail.id}` : undefined}
        />
      </div>
    );
  } else if (tab === "courses") {
    tabContent = (
      <CourseShelf
        segment={coursesSegment}
        onSegmentChange={setCoursesSegment}
        practiceArea={
          <PracticeArea
            home={home.data}
            scopeOverride={practiceScope}
            onScopeChange={setPracticeScope}
            focusPracticeNonce={focusPracticeNonce}
            onFocusHandled={() => setFocusPracticeNonce(0)}
            onOpenQuiz={(type, scope) => {
              captureCoursesScroll();
              setRoute({
                name: "quiz",
                type,
                nonce: Date.now(),
                scope,
                from: practiceOrigin === "today" ? "today" : "courses",
              });
            }}
            onOpenPractice={(mode, scope) => {
              captureCoursesScroll();
              setRoute({
                name: "practice",
                mode,
                nonce: Date.now(),
                scope,
                from: practiceOrigin === "today" ? "today" : "courses",
              });
            }}
          />
        }
        knowledgeArea={
          <KnowledgeArea
            onOpenModules={(kind) => {
              captureCoursesScroll();
              setRoute({ name: "modules", kind });
            }}
            onOpenPhonemeChart={() => {
              captureCoursesScroll();
              setRoute({ name: "phonemeChart" });
            }}
          />
        }
        diagnosticEntry={
          <DiagnosticEntry
            home={home.data}
            onOpenDiagnostic={() => {
              captureCoursesScroll();
              setRoute({ name: "diagnostic" });
            }}
          />
        }
        onOpenCourse={(id) => setRoute({ name: "courseDetail", id })}
        onStartCourse={(id) =>
          setRoute({
            name: "courseStudy",
            id,
            nonce: Date.now(),
            from: "courses",
          })
        }
        onImport={() => setRoute({ name: "courseImport" })}
      />
    );
  } else {
    tabContent = (
      <div className="pt-safe">
        <Me
          settings={home.data.settings}
          onOpenCourse={(id) =>
            setRoute({ name: "courseDetail", id, from: "me" })
          }
        />
      </div>
    );
  }

  // 今日角标与今日页同一口径：只数当前课程内的到期项。
  const navBadge = (t: Tab) =>
    t === "today" ? (currentCourse?.due ?? 0) : 0;
  const navLabel = (t: Tab, label: string) => {
    const badge = navBadge(t);
    return badge > 0 && currentCourse
      ? `${label}，当前课程 ${currentCourse.name} 有 ${badge} 项到期复习`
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
