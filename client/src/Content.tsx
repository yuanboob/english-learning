import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
ArrowLeftRight,
AudioLines,
AudioWaveform,
Blocks,
BookOpen,
ChevronRight,
Ear,
GraduationCap,
Headphones,
Keyboard,
Languages,
ListTree,
Mic,
NotebookPen,
PenLine,
Puzzle,
SpellCheck,
SquarePen,
Target,
type LucideIcon,
} from "lucide-react";
import { api } from "./api";
import type { ModuleKind } from "./modules-data";
import { GRAMMAR_LESSONS, PHONICS_LESSONS } from "./modules-data";
import { PRACTICE_META, type PracticeMode } from "./Practice";
import { QUIZ_META, type QuizScope, type QuizType } from "./Quiz";
import { storageGet, storageSet } from "./session";
import { SectionTitle, todayLocal, tzOffsetMinutes, type Home } from "./shared";

/** 测验范围记忆：上次选的范围下次打开测验中心还在。 */
export function loadQuizScope(): QuizScope {
  try {
    const raw = storageGet("quiz-scope");
    if (!raw) return { kind: "all" };
    const parsed = JSON.parse(raw) as QuizScope;
    if (
      parsed.kind === "all" ||
      parsed.kind === "newbook" ||
      parsed.kind === "knownbook" ||
      (parsed.kind === "course" && parsed.courseId)
    ) {
      return parsed;
    }
  } catch {
    // 存坏了就回全部词库
  }
  return { kind: "all" };
}

export function saveQuizScope(scope: QuizScope): void {
  storageSet("quiz-scope", JSON.stringify(scope));
}

/**
 * 内容页：学什么、练什么。知识专栏、测验中心、入口诊断的唯一入口，
 * 全从「我的」和今日页搬来——「我的」只留设置、计划与统计，
 * 今日只留今日任务。分组列表行，不堆卡片。
 */

const QUIZ_ICONS: Record<QuizType, { icon: LucideIcon; cls: string }> = {
  meaning: { icon: Languages, cls: "bg-[#007aff]" },
  zh2en: { icon: ArrowLeftRight, cls: "bg-[#00a2a8]" },
  readfill: { icon: Keyboard, cls: "bg-[#7d7aff]" },
  spelling: { icon: SpellCheck, cls: "bg-[#5856d6]" },
  cloze: { icon: SquarePen, cls: "bg-[#34c759]" },
  chunk: { icon: Blocks, cls: "bg-[#af52de]" },
  listening: { icon: Headphones, cls: "bg-[#ff9500]" },
  reading: { icon: BookOpen, cls: "bg-[#32ade6]" },
  speaking: { icon: Mic, cls: "bg-[#ff2d55]" },
  writing: { icon: PenLine, cls: "bg-[#ff6482]" },
  mixed: { icon: Target, cls: "bg-[#ff3b30]" },
};

function Row({
  icon: Icon,
  iconCls,
  title,
  subtitle,
  ariaLabel,
  onClick,
  first,
}: {
  icon: LucideIcon;
  iconCls: string;
  title: string;
  subtitle: string;
  ariaLabel: string;
  onClick: () => void;
  first?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      className={`flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left ${first ? "" : "hairline-t"}`}
    >
      <span
        className={`flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] text-white ${iconCls}`}
        aria-hidden="true"
      >
        <Icon size={17} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[17px] leading-snug">{title}</span>
        <span className="block text-[13px] leading-snug text-[var(--dim)]">
          {subtitle}
        </span>
      </span>
      <ChevronRight size={17} className="shrink-0 text-[var(--tertiary)]" />
    </button>
  );
}

export function Content({
  home,
  onOpenModules,
  onOpenPhonemeChart,
  onOpenQuiz,
  onOpenPractice,
  onOpenDiagnostic,
}: {
  home: Home;
  onOpenModules: (kind: ModuleKind) => void;
  onOpenPhonemeChart: () => void;
  onOpenQuiz: (type: QuizType, scope: QuizScope) => void;
  onOpenPractice: (mode: PracticeMode, scope?: QuizScope) => void;
  onOpenDiagnostic: () => void;
}) {
  const [scope, setScope] = useState<QuizScope>(() => loadQuizScope());
  const coursesQuery = useQuery({
    queryKey: ["courses", todayLocal()],
    queryFn: () =>
      api.listCourses({
        localDate: todayLocal(),
        tzOffsetMinutes: tzOffsetMinutes(),
      }),
  });
  const courseOptions = (coursesQuery.data?.courses ?? []).filter(
    (c) => !c.archived,
  );
  // 记住的课程已被删除/归档时回全部词库，不出无解的题。
  const effectiveScope: QuizScope =
    scope.kind === "course" &&
    coursesQuery.data &&
    !courseOptions.some((c) => c.id === scope.courseId)
      ? { kind: "all" }
      : scope;
  const unitsQuery = useQuery({
    queryKey: ["course-units", effectiveScope.courseId ?? ""],
    queryFn: () =>
      api.listCourseUnits({ courseId: effectiveScope.courseId as string }),
    enabled: effectiveScope.kind === "course" && Boolean(effectiveScope.courseId),
  });
  const chooseScope = (next: QuizScope) => {
    setScope(next);
    saveQuizScope(next);
  };
  const scopeValue =
    effectiveScope.kind === "course"
      ? `course:${effectiveScope.courseId}`
      : effectiveScope.kind;
  const diagnosticSubtitle = home.diagnosticInProgress > 0
    ? `上次已答 ${home.diagnosticInProgress} / 180，接着做`
    : home.diagnostic
      ? `上次估识 ${home.diagnostic.estimatedKnown.toLocaleString()} 词（${home.diagnostic.takenLocalDate}）· 建议从 ${home.diagnostic.suggestedStart} 开始，可重测`
      : "180 词测起步层";
  return (
    <div className="px-4 pb-28 pt-safe sm:px-6 md:pb-12 lg:px-8">
      <div className="mx-auto w-full max-w-[760px]">
        <h1 className="large-title pt-3">内容</h1>

        <section className="mt-7" aria-label="知识专栏">
          <SectionTitle>知识专栏</SectionTitle>
          <div className="overflow-hidden rounded-[16px] bg-[var(--surface)]">
            <Row
              first
              icon={AudioWaveform}
              iconCls="bg-[#007aff]"
              title="拼读"
              subtitle={`${PHONICS_LESSONS.length - 1} 条 · 44 音素`}
              ariaLabel={`打开拼读专栏，巧记故事总览加 ${PHONICS_LESSONS.length - 1} 条干货`}
              onClick={() => onOpenModules("phonics")}
            />
            <Row
              icon={AudioLines}
              iconCls="bg-[#ff6482]"
              title="互动音标表"
              subtitle="44 音素 · 点格看要领"
              ariaLabel="打开互动音标表，44 音素分组网格"
              onClick={onOpenPhonemeChart}
            />
            <Row
              icon={ListTree}
              iconCls="bg-[#5856d6]"
              title="句法"
              subtitle={`${GRAMMAR_LESSONS.length} 项`}
              ariaLabel={`打开句法专栏，共 ${GRAMMAR_LESSONS.length} 项`}
              onClick={() => onOpenModules("grammar")}
            />
          </div>
        </section>

        <section className="mt-7" aria-label="测验中心">
          <SectionTitle
            right={
              home.today.quiz > 0 ? (
                <span className="text-sm text-[var(--dim)]">
                  今日答对 {home.today.quizCorrect}/{home.today.quiz}
                </span>
              ) : undefined
            }
          >
            测验中心
          </SectionTitle>
          <div className="mb-4 rounded-[16px] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="quiz-scope" className="text-sm font-medium">
                测验范围
              </label>
              <select
                id="quiz-scope"
                aria-label="测验范围"
                value={scopeValue}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith("course:")) {
                    chooseScope({ kind: "course", courseId: v.slice(7) });
                  } else {
                    chooseScope({
                      kind: v as "all" | "newbook" | "knownbook",
                    });
                  }
                }}
                className="min-h-11 min-w-0 flex-1 rounded-[12px] bg-[var(--fill)] px-3 py-2.5 text-[15px] outline-none"
              >
                <option value="all">全部词库</option>
                <option value="newbook">生词本</option>
                <option value="knownbook">熟词本</option>
                {courseOptions.map((c) => (
                  <option key={c.id} value={`course:${c.id}`}>
                    课程：{c.name}
                  </option>
                ))}
              </select>
              {effectiveScope.kind === "course" && (
                <select
                  aria-label="测验单元"
                  value={effectiveScope.unitId ?? ""}
                  onChange={(e) =>
                    chooseScope({
                      kind: "course",
                      courseId: effectiveScope.courseId,
                      ...(e.target.value ? { unitId: e.target.value } : {}),
                    })
                  }
                  className="min-h-11 min-w-0 flex-1 rounded-[12px] bg-[var(--fill)] px-3 py-2.5 text-[15px] outline-none"
                >
                  <option value="">全部单元</option>
                  {(unitsQuery.data?.units ?? []).map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.title}（已学 {u.learned}/{u.total}）
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
          {(["基础测验", "输入输出", "冲刺总测"] as const).map((group) => (
            <div key={group} className="mb-4 last:mb-0">
              <p className="mb-1.5 text-[13px] font-semibold text-[var(--dim)]">
                {group}
              </p>
              <div className="overflow-hidden rounded-[16px] bg-[var(--surface)]">
                {(Object.keys(QUIZ_META) as QuizType[])
                  .filter((type) => QUIZ_META[type].group === group)
                  .map((type, i) => (
                    <Row
                      key={type}
                      first={i === 0}
                      icon={QUIZ_ICONS[type].icon}
                      iconCls={QUIZ_ICONS[type].cls}
                      title={QUIZ_META[type].title}
                      subtitle={`${QUIZ_META[type].hint} · ${type === "mixed" ? 15 : 10} 题`}
                      ariaLabel={`开始${QUIZ_META[type].title}测验`}
                      onClick={() => onOpenQuiz(type, effectiveScope)}
                    />
                  ))}
              </div>
            </div>
          ))}
        </section>

        <section className="mt-7" aria-label="专项练习">
          <SectionTitle>专项练习</SectionTitle>
          <div className="overflow-hidden rounded-[16px] bg-[var(--surface)]">
            <Row
              first
              icon={Ear}
              iconCls="bg-[#5e5ce6]"
              title={PRACTICE_META.listen.title}
              subtitle={`${PRACTICE_META.listen.hint} · 默认听生词本`}
              ariaLabel="开始随身听"
              onClick={() =>
                onOpenPractice(
                  "listen",
                  effectiveScope.kind === "all" ? undefined : effectiveScope,
                )
              }
            />
            <Row
              icon={NotebookPen}
              iconCls="bg-[#bf5af2]"
              title={PRACTICE_META.dictation.title}
              subtitle={`${PRACTICE_META.dictation.hint} · 屏幕输入/纸笔自检`}
              ariaLabel="开始听写"
              onClick={() => onOpenPractice("dictation", effectiveScope)}
            />
            <Row
              icon={Puzzle}
              iconCls="bg-[#ff9f0a]"
              title={PRACTICE_META.match.title}
              subtitle={`${PRACTICE_META.match.hint} · 计时计步`}
              ariaLabel="开始对对碰"
              onClick={() => onOpenPractice("match", effectiveScope)}
            />
          </div>
        </section>

        <section className="mt-7" aria-label="入口诊断">
          <SectionTitle>入口诊断</SectionTitle>
          <div className="overflow-hidden rounded-[16px] bg-[var(--surface)]">
            <Row
              first
              icon={GraduationCap}
              iconCls="bg-[#34c759]"
              title={home.diagnosticInProgress > 0 ? "继续入口诊断" : "入口诊断"}
              subtitle={diagnosticSubtitle}
              ariaLabel={
                home.diagnosticInProgress > 0
                  ? `继续入口诊断，已答 ${home.diagnosticInProgress} / 180`
                  : "开始入口诊断"
              }
              onClick={onOpenDiagnostic}
            />
          </div>
        </section>
      </div>
    </div>
  );
}
