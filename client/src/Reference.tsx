// 知识五表（查+练一体）：拼读法/构词法/造句法/功能词表/连接词表。
// 查：搜索 + 分组对照（服务端单份真值；拼读/造句课文正文取
// modules-data 单份真值合并渲染，不复制第二份）。
// 练：顶部判分卡（到期数 + 已学徽章 + 开始判分），训练区容器
// 货架不列课，进度与条目同一份账。易混是构词法附录，方法说明已删。
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Play, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import {
FiveStepSession,
fiveStepEntry,
type FiveStepKind,
} from "./FiveStep";
import { GRAMMAR_LESSONS, PHONICS_LESSONS, type ModuleKind } from "./modules-data";
import {
EmptyState,
ErrorState,
Loading,
NavHeader,
SectionTitle,
todayLocal,
tzOffsetMinutes,
} from "./shared";

export type ReferenceKind =
  | "phonics"
  | "wordform"
  | "syntax"
  | "function"
  | "connectors";

export const REFERENCE_TITLES: Record<ReferenceKind, string> = {
  phonics: "拼读法",
  wordform: "构词法",
  syntax: "造句法",
  function: "功能词表",
  connectors: "连接词表",
};

export function ReferenceView({
  kind,
  anchor,
  onBack,
  backLabel = "返回课程知识段",
  onOpenCourseByName,
  onStartPractice,
  onOpenModuleLesson,
  onOpenPhonemeChart,
}: {
  kind: ReferenceKind;
  /** 错题回链锚点：section id（如 confusable），打开后滚动定位。 */
  anchor?: string | null;
  onBack: () => void;
  backLabel?: string;
  onOpenCourseByName: (name: string) => void;
  onStartPractice: (kind: ReferenceKind | "confusable") => void;
  onOpenModuleLesson: (moduleKind: ModuleKind, lessonId: string) => void;
  onOpenPhonemeChart: () => void;
}) {
  const [filter, setFilter] = useState("");
  const data = useQuery({
    queryKey: ["reference-table", kind, todayLocal()],
    queryFn: () =>
      api.getReferenceTable({
        kind,
        localDate: todayLocal(),
        tzOffsetMinutes: tzOffsetMinutes(),
      }),
  });
  const anchorRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (anchor && data.data) {
      anchorRef.current?.scrollIntoView({ block: "start" });
    }
  }, [anchor, data.data]);

  const q = filter.trim().toLowerCase();
  const sections = useMemo(() => {
    const all = data.data?.sections ?? [];
    if (!q) return all;
    return all
      .map((section) => ({
        ...section,
        rows: section.rows.filter(
          (row) =>
            row.term.toLowerCase().includes(q) ||
            row.note.toLowerCase().includes(q) ||
            row.example.toLowerCase().includes(q),
        ),
      }))
      .filter((section) => section.rows.length > 0);
  }, [data.data, q]);

  const lessons =
    kind === "phonics"
      ? PHONICS_LESSONS.map((l) => ({ moduleKind: "phonics" as ModuleKind, lesson: l }))
      : kind === "syntax"
        ? GRAMMAR_LESSONS.map((l) => ({ moduleKind: "grammar" as ModuleKind, lesson: l }))
        : [];
  const visibleLessons = q
    ? lessons.filter(
        ({ lesson }) =>
          lesson.title.toLowerCase().includes(q) ||
          lesson.group.toLowerCase().includes(q),
      )
    : lessons;
  const practice = data.data?.practice;

  return (
    <div className="mx-auto w-full max-w-[760px] px-4 pb-16 sm:px-6 lg:px-8">
      <NavHeader
        title={data.data?.title ?? REFERENCE_TITLES[kind]}
        backLabel={backLabel}
        onBack={onBack}
      />
      {data.isPending ? (
        <Loading text="正在打开…" />
      ) : data.error || !data.data ? (
        <ErrorState
          message={data.error?.message ?? "打开失败"}
          onRetry={() => data.refetch()}
        />
      ) : (
        <>
          <h1 className="large-title pt-2">{data.data.title}</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">{data.data.subtitle}</p>

          {practice && (
            <div className="mt-4 flex items-center gap-3 rounded-[16px] bg-[var(--surface)] px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-semibold">
                  练 · {practice.practiceLabel}
                </p>
                <p className="text-[13px] text-[var(--dim)]">
                  {practice.due > 0 ? `到期 ${practice.due} · ` : ""}
                  已学 {practice.learned}/{practice.total}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onStartPractice(kind)}
                aria-label={`开始${data.data.title}判分练习，${practice.practiceLabel}`}
                className="flex min-h-11 shrink-0 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-4 py-2 font-semibold text-[var(--accent)]"
              >
                <Play size={16} /> 开始判分
              </button>
            </div>
          )}
          {kind === "wordform" && (
            <button
              type="button"
              onClick={() => onStartPractice("confusable")}
              aria-label="开始易混辨析判分，一组 6 组语境选择"
              className="mt-2 flex min-h-12 w-full items-center justify-between rounded-[14px] bg-[var(--surface)] px-4 py-3 text-left font-semibold text-[var(--accent)]"
            >
              <span>附录 · 易混辨析判分</span>
              <ChevronRight size={17} className="shrink-0" />
            </button>
          )}
          {kind === "phonics" && (
            <button
              type="button"
              onClick={onOpenPhonemeChart}
              aria-label="打开互动音标表，44 音素点读"
              className="mt-2 flex min-h-12 w-full items-center justify-between rounded-[14px] bg-[var(--surface)] px-4 py-3 text-left font-semibold text-[var(--accent)]"
            >
              <span>互动音标表 · 44 音素</span>
              <ChevronRight size={17} className="shrink-0" />
            </button>
          )}
          {kind === "connectors" && (
            <button
              type="button"
              onClick={() => onOpenCourseByName("写作课")}
              aria-label="去写作课连接词单元"
              className="mt-2 flex min-h-12 w-full items-center justify-between rounded-[14px] bg-[var(--surface)] px-4 py-3 text-left font-semibold text-[var(--accent)]"
            >
              <span>写作课 · 连接词单元（双引用）</span>
              <ChevronRight size={17} className="shrink-0" />
            </button>
          )}

          <label className="mt-4 flex min-h-11 items-center gap-2 rounded-[12px] bg-[var(--fill)] px-3">
            <Search size={16} className="shrink-0 text-[var(--dim)]" aria-hidden="true" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label={`在${data.data.title}里查找`}
              placeholder="查找…"
              className="min-h-11 w-full bg-transparent text-[16px] outline-none"
            />
          </label>

          {visibleLessons.length > 0 && (
            <section className="mt-6" aria-label="课文">
              <SectionTitle>课文</SectionTitle>
              <div className="overflow-hidden rounded-[16px] bg-[var(--surface)]">
                {visibleLessons.map(({ moduleKind, lesson }, i) => (
                  <button
                    key={lesson.id}
                    type="button"
                    onClick={() => onOpenModuleLesson(moduleKind, lesson.id)}
                    aria-label={`打开课文 ${lesson.title}`}
                    className={`flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left ${i > 0 ? "hairline-t" : ""}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[16px]">{lesson.title}</span>
                      <span className="block truncate text-[13px] text-[var(--dim)]">
                        {lesson.group}
                      </span>
                    </span>
                    <ChevronRight size={17} className="shrink-0 text-[var(--tertiary)]" />
                  </button>
                ))}
              </div>
            </section>
          )}

          {sections.length === 0 && visibleLessons.length === 0 && (
            <EmptyState title="没有匹配的条目" hint="换个关键词试试" />
          )}
          {sections.map((section) => (
            <section
              key={section.id}
              ref={anchor === section.id ? anchorRef : undefined}
              className="mt-6 scroll-mt-4"
              aria-label={section.title}
            >
              <SectionTitle>{section.title}</SectionTitle>
              {section.note && (
                <p className="-mt-1 mb-2 text-[13px] leading-relaxed text-[var(--dim)]">
                  {section.note}
                </p>
              )}
              <ul className="divide-y-[0.5px] divide-[var(--border)] rounded-[16px] bg-[var(--surface)] px-4">
                {section.rows.map((row, i) => (
                  <li key={`${row.term}-${i}`} className="py-2.5">
                    <p className="flex flex-wrap items-baseline gap-x-2">
                      <span className="headword font-semibold">{row.term}</span>
                      {row.note && (
                        <span className="text-sm text-[var(--dim)]">{row.note}</span>
                      )}
                    </p>
                    {row.example && (
                      <p className="mt-0.5 text-[13px] leading-relaxed text-[var(--tertiary)]">
                        {row.example}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
}

/** 五表判分会话：训练区的「练」面，结算走 gradeItem 一本账。 */
export function ReferenceSession({
  kind,
  nonce,
  paused = false,
  onExit,
  onAgain,
}: {
  kind: ReferenceKind | "confusable";
  nonce: number;
  paused?: boolean;
  onExit: () => void;
  onAgain: () => void;
}) {
  const today = todayLocal();
  const title = kind === "confusable" ? "易混辨析" : `${REFERENCE_TITLES[kind]}判分`;
  const queue = useQuery({
    queryKey: ["reference-practice", kind, nonce],
    queryFn: () =>
      api.getReferencePractice({
        kind,
        localDate: today,
        tzOffsetMinutes: tzOffsetMinutes(),
        limit: kind === "confusable" ? 6 : 8,
      }),
    staleTime: Infinity,
  });
  if (queue.error) {
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 sm:px-6">
        <NavHeader title={title} backLabel="返回知识表" onBack={onExit} />
        <ErrorState message={queue.error.message} onRetry={() => queue.refetch()} />
      </div>
    );
  }
  return (
    <FiveStepSession
      key={nonce}
      sessionKey={`five-reference-${kind}-v1`}
      title={title}
      backLabel="返回知识表"
      paused={paused}
      initialEntries={
        queue.data
          ? queue.data.items.map((item) =>
              fiveStepEntry({
                kind: item.kind as FiveStepKind,
                id: item.itemId,
                title: item.title,
                meaningsZh: item.meaningsZh,
                ipaUk: item.ipaUk,
                ipaUs: item.ipaUs,
                cefr: item.cefr,
                facet: item.facet,
                unitTitle: item.unitTitle,
                note: item.note,
                itemType: item.itemType,
                taskType: item.taskType,
                skillChain: (item as { skillChain?: string | null }).skillChain ?? null,
                payloadJson: item.payloadJson,
                exampleEn: item.exampleEn,
                exampleZh: item.exampleZh,
                example2En: item.example2En,
                example2Zh: item.example2Zh,
                isNew: item.isNew,
                suggestedDepth: item.suggestedDepth,
                progress: item.progress,
                gradePreviews: item.gradePreviews,
                detail: null,
              }),
            )
          : null
      }
      emptyState={
        <EmptyState
          title="这一组暂时没有判分条目"
          hint="先查表"
          action={
            <button
              type="button"
              onClick={onExit}
              className="min-h-12 rounded-[14px] bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--on-accent)]"
            >
              回知识表
            </button>
          }
        />
      }
      doneTitle="这一组判分完了"
      doneHint=""
      againLabel="再来一组"
      onExit={onExit}
      onAgain={onAgain}
      onGrade={(entry, grade, sentence, responseMs, depth, extra) =>
        api.gradeItem({
          kind: entry.item.kind,
          id: entry.item.id,
          grade,
          mode: "course",
          depth,
          ...(responseMs != null ? { responseMs } : {}),
          ...(sentence ? { sentence } : {}),
          ...(entry.requeues > 0 ? { requeue: true } : {}),
          ...(extra?.spokeCorrect ? { spokeCorrect: true } : {}),
          ...(extra?.mistakes?.length ? { mistakes: extra.mistakes } : {}),
          ...(extra?.taskMeta ? { taskMeta: extra.taskMeta } : {}),
          ...(extra?.taskErrors?.length ? { taskErrors: extra.taskErrors } : {}),
          localDate: today,
          tzOffsetMinutes: tzOffsetMinutes(),
        })
      }
    />
  );
}

/** 易混辨析判分会话（构词法附录）：兼容旧入口名。 */
export function ConfusableSession(props: {
  nonce: number;
  paused?: boolean;
  onExit: () => void;
  onAgain: () => void;
}) {
  return <ReferenceSession kind="confusable" {...props} />;
}
