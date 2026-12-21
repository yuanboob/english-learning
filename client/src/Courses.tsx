// 课程区（第 1.5 批）：货架 / 课程详情（单元 + 遮盖三模式）/ 自定义导入
// 四步向导 / 按课程顺序的混合学习会话。课程只是对基座的有序引用，
// 进度与全局一份，评分走统一通道 gradeItem。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
Archive,
ArrowDown,
ArrowUp,
Blocks,
BookOpen,
Braces,
Check,
ChevronRight,
Compass,
Download,
GraduationCap,
Layers,
Link2,
MoreHorizontal,
Play,
Plus,
Target,
Trash2,
Undo2,
Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { FinishPlanner, finishText, formatDateZh } from "./Dashboard";
import type { PracticeMode } from "./Practice";
import type { QuizScope } from "./Quiz";
import {
FiveStepSession,
fiveStepEntry,
type FiveStepKind,
} from "./FiveStep";
import { storageGet, storageSet } from "./session";
import { StarButton, type StarKind } from "./StarButton";
import {
Badge,
EmptyState,
ErrorState,
Loading,
NavHeader,
OptionSheet,
PickerButton,
ProgressBar,
SectionTitle,
todayLocal,
tzOffsetMinutes,
} from "./shared";

const FIELDS = actionFields<typeof Actions>();

export type Course = ApiResponse<typeof api, "listCourses">["courses"][number];
type CourseDetail = ApiResponse<typeof api, "getCourseDetail">;
type Preview = ApiResponse<typeof api, "previewCourseImport">;

const COVER_COLORS: Record<string, string> = {
  blue: "#0a84ff",
  green: "#30b158",
  teal: "#12a5a5",
  indigo: "#5e5ce6",
  purple: "#bf5af2",
  pink: "#ff375f",
  orange: "#ff9500",
  red: "#ff453a",
};
const COLOR_OPTIONS = Object.keys(COVER_COLORS);
const ICONS: Record<string, typeof BookOpen> = {
  book: BookOpen,
  compass: Compass,
  layers: Layers,
  target: Target,
  blocks: Blocks,
  link: Link2,
  braces: Braces,
  graduation: GraduationCap,
};
const ICON_OPTIONS = Object.keys(ICONS);
const COLOR_LABELS: Record<string, string> = {
  blue: "蓝色",
  green: "绿色",
  teal: "青色",
  indigo: "靛蓝",
  purple: "紫色",
  pink: "粉色",
  orange: "橙色",
  red: "红色",
};
const ICON_LABELS: Record<string, string> = {
  book: "书本",
  compass: "指南针",
  layers: "分层",
  target: "目标",
  blocks: "积木",
  link: "链接",
  braces: "括号",
  graduation: "毕业帽",
};

/** 课程设置/导入向导的轻量选择：文字按钮 + 底部弹层，无原生下拉。 */
function SheetPicker({
  label,
  value,
  options,
  onPick,
  ariaLabel,
}: {
  label: string;
  value: string;
  options: { value: string; label: string; hint?: string }[];
  onPick: (value: string) => void;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const valueLabel =
    options.find((o) => o.value === value)?.label ?? value;
  return (
    <div className="block text-sm font-medium">
      <span className="mb-1 block">{label}</span>
      <PickerButton
        valueLabel={valueLabel}
        ariaLabel={ariaLabel ?? `${label}：${valueLabel}，点按切换`}
        onClick={() => setOpen(true)}
      />
      {open && (
        <OptionSheet
          title={ariaLabel ?? label}
          value={value}
          options={options}
          onPick={onPick}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

function Cover({ course, size = 52 }: { course: Course; size?: number }) {
  const Icon = ICONS[course.coverIcon] ?? BookOpen;
  return (
    <span
      aria-hidden="true"
      className="flex shrink-0 items-center justify-center rounded-[14px] text-white"
      style={{
        width: size,
        height: size,
        backgroundColor: COVER_COLORS[course.coverColor] ?? COVER_COLORS.blue,
      }}
    >
      <Icon size={Math.round(size * 0.52)} />
    </span>
  );
}

function finishLabel(course: Course): string {
  if (course.total === 0) return "暂无条目";
  if (course.remaining <= 0) return "已全部学完";
  if (course.dailyAmount <= 0) return "每日 0 · 不推算完成日期";
  return `每日 ${course.dailyAmount} · ${finishText(course.remaining, course.dailyAmount)}${course.finishDate ? `（${formatDateZh(course.finishDate)}）` : ""}`;
}

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// 删除课程改撤销提示：先隐藏、6 秒后才真正删引用，期间可撤销。
// 注册表在模块级，详情页删除后回货架仍能撤销；不弹二次确认。
const pendingDeletes = new Map<string, { id: string; name: string; timer: number }>();
const pendingListeners = new Set<() => void>();
function notifyPendingDeletes() {
  pendingListeners.forEach((fn) => fn());
}
function scheduleCourseDelete(
  course: { id: string; name: string },
  after: () => void,
) {
  if (pendingDeletes.has(course.id)) return;
  const timer = window.setTimeout(() => {
    pendingDeletes.delete(course.id);
    notifyPendingDeletes();
    void api
      .deleteCourse({ courseId: course.id })
      .catch(() => undefined)
      .then(after);
  }, 6000);
  pendingDeletes.set(course.id, { id: course.id, name: course.name, timer });
  notifyPendingDeletes();
}
function cancelCourseDelete(id: string) {
  const pending = pendingDeletes.get(id);
  if (!pending) return;
  window.clearTimeout(pending.timer);
  pendingDeletes.delete(id);
  notifyPendingDeletes();
}
function usePendingDeletes() {
  const [, force] = useState(0);
  useEffect(() => {
    const listener = () => force((n) => n + 1);
    pendingListeners.add(listener);
    return () => {
      pendingListeners.delete(listener);
    };
  }, []);
  return [...pendingDeletes.values()];
}

// ---------- 货架 ----------
// 对标视频的教材货架：一屏一个主任务。当前课程大卡 + 大按钮继续学习；
// 我的课程是简单列表行，管理动作收进行尾 … 菜单；内置课程分段小行，
// 未加入只显示「加入」。每日量/完成日期/掌握数等数字移到课程详情设置。

const BUILTIN_TABS = [
  { key: "level", label: "分层", groups: ["默认", "CEFR 分层"] },
  { key: "goal", label: "目标", groups: ["目标画像"] },
  { key: "chunk", label: "词块句型", groups: ["词块与句型"] },
] as const;

/** 课程页三段：课程（货架+诊断）/ 练习（测验+专项）/ 知识（专栏+音标表）。
 *  当前课程卡常驻顶部为一屏主任务，分段在其下切换，每段滚动都短。 */
export type CoursesSegment = "shelf" | "practice" | "knowledge";
const COURSES_SEGMENTS: { key: CoursesSegment; label: string }[] = [
  { key: "shelf", label: "课程" },
  { key: "practice", label: "练习" },
  { key: "knowledge", label: "知识" },
];

export function CourseShelf({
  segment,
  onSegmentChange,
  practiceArea,
  knowledgeArea,
  diagnosticEntry,
  onOpenCourse,
  onStartCourse,
  onImport,
}: {
  segment: CoursesSegment;
  onSegmentChange: (segment: CoursesSegment) => void;
  practiceArea: ReactNode;
  knowledgeArea: ReactNode;
  diagnosticEntry: ReactNode;
  onOpenCourse: (courseId: string) => void;
  onStartCourse: (courseId: string) => void;
  onImport: () => void;
}) {
  const queryClient = useQueryClient();
  const today = todayLocal();
  const data = useQuery({
    queryKey: ["courses", today],
    queryFn: () =>
      api.listCourses({ localDate: today, tzOffsetMinutes: tzOffsetMinutes() }),
  });
  const [showArchived, setShowArchived] = useState(false);
  const [notice, setNotice] = useState("");
  const [menuId, setMenuId] = useState<string | null>(null);
  const [undoAction, setUndoAction] = useState<{ label: string; run: () => void } | null>(null);
  useEffect(() => {
    if (!notice || undoAction || /失败/.test(notice)) return;
    const timer = window.setTimeout(() => setNotice(""), 3200);
    return () => window.clearTimeout(timer);
  }, [notice, undoAction]);
  const pending = usePendingDeletes();
  const [builtinTab, setBuiltinTab] = useState<(typeof BUILTIN_TABS)[number]["key"]>("level");
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["courses"] });
    queryClient.invalidateQueries({ queryKey: ["home"] });
  };
  const setCurrent = useMutation({
    mutationFn: (courseId: string) => api.setCurrentCourse({ courseId }),
    onSuccess: () => {
      setNotice("已设为当前课程");
      setMenuId(null);
      invalidate();
    },
    onError: (e) => setNotice(`切换失败：${e.message}`),
  });
  const update = useMutation({
    mutationFn: (args: Parameters<typeof api.updateCourse>[0]) =>
      api.updateCourse(args),
    onSuccess: invalidate,
    onError: (e) => setNotice(`更新失败：${e.message}`),
  });
  const reorder = useMutation({
    mutationFn: (args: { courseId: string; direction: "up" | "down" }) =>
      api.reorderCourse(args),
    onSuccess: invalidate,
  });
  const exportCourse = useMutation({
    mutationFn: (courseId: string) => api.exportCourse({ courseId }),
    onSuccess: (res) => downloadText(res.filename, res.json),
    onError: (e) => setNotice(`导出失败：${e.message}`),
  });
  const archiveWithUndo = (course: Course) => {
    const next = !course.archived;
    update.mutate(
      { courseId: course.id, archived: next },
      {
        onSuccess: () => {
          setNotice(next ? `已归档「${course.name}」。` : `已取消归档「${course.name}」。`);
          setUndoAction({
            label: "撤销",
            run: () => {
              update.mutate({ courseId: course.id, archived: !next });
              setUndoAction(null);
              setNotice("");
            },
          });
        },
      },
    );
  };

  if (data.isPending) {
    return (
      <div className="px-4 pb-28 pt-safe sm:px-6 md:pb-12 lg:px-8">
        <Loading text="正在打开课程…" />
      </div>
    );
  }
  if (data.error) {
    return (
      <div className="px-4 pb-28 pt-safe sm:px-6 md:pb-12 lg:px-8">
        <ErrorState message={data.error.message} onRetry={() => data.refetch()} />
      </div>
    );
  }
  const courses = data.data.courses.filter(
    (c) => !pending.some((p) => p.id === c.id),
  );
  const current =
    courses.find((c) => c.id === data.data.currentCourseId && !c.archived) ??
    courses.find((c) => !c.archived);
  const mine = courses.filter(
    (c) => !c.archived && c.id !== current?.id && (c.type === "custom" || c.active),
  );
  const tab = BUILTIN_TABS.find((t) => t.key === builtinTab) ?? BUILTIN_TABS[0];
  const builtin = courses.filter(
    (c) =>
      !c.archived &&
      c.type === "builtin" &&
      c.id !== current?.id &&
      !c.active &&
      (tab.groups as readonly string[]).includes(c.group),
  );
  const archived = courses.filter((c) => c.archived);

  const menuButton =
    "inline-flex min-h-11 items-center gap-1 rounded-[10px] bg-[var(--fill)] px-3 py-2 text-sm font-medium";
  const rowMenu = (course: Course) =>
    menuId === course.id ? (
      <div
        className="flex flex-wrap gap-2 px-4 pb-3.5"
        role="group"
        aria-label={`${course.name} 的管理菜单`}
      >
        <button type="button" className={menuButton} aria-label={`开始学习 ${course.name}`} onClick={() => onStartCourse(course.id)}>
          <Play size={14} /> 开始学习
        </button>
        {course.id !== current?.id && !course.archived && (
          <button type="button" className={menuButton} aria-label={`把 ${course.name} 设为当前课程`} onClick={() => setCurrent.mutate(course.id)}>
            设为当前
          </button>
        )}
        <button
          type="button"
          className={menuButton}
          aria-pressed={course.active}
          aria-label={`${course.active ? "移出在学" : "加入在学"} ${course.name}`}
          onClick={() => update.mutate({ courseId: course.id, active: !course.active })}
        >
          {course.active ? "移出在学" : "加入在学"}
        </button>
        <button type="button" className={menuButton} aria-label={`上移课程 ${course.name}`} onClick={() => reorder.mutate({ courseId: course.id, direction: "up" })}>
          <ArrowUp size={14} /> 上移
        </button>
        <button type="button" className={menuButton} aria-label={`下移课程 ${course.name}`} onClick={() => reorder.mutate({ courseId: course.id, direction: "down" })}>
          <ArrowDown size={14} /> 下移
        </button>
        <button
          type="button"
          className={menuButton}
          aria-label={`${course.archived ? "取消归档" : "归档"}课程 ${course.name}`}
          onClick={() => archiveWithUndo(course)}
        >
          <Archive size={14} /> {course.archived ? "取消归档" : "归档"}
        </button>
        <button type="button" className={menuButton} aria-label={`导出课程 ${course.name} 为 JSON`} onClick={() => exportCourse.mutate(course.id)}>
          <Download size={14} /> 导出
        </button>
        {course.type === "custom" && (
          <button
            type="button"
            className="inline-flex min-h-11 items-center gap-1 rounded-[10px] bg-[var(--danger-soft)] px-3 py-2 text-sm font-medium text-[var(--danger)]"
            aria-label={`删除课程 ${course.name}，可撤销`}
            onClick={() => {
              setMenuId(null);
              scheduleCourseDelete(course, invalidate);
            }}
          >
            <Trash2 size={14} /> 删除
          </button>
        )}
      </div>
    ) : null;

  const listRow = (course: Course) => (
    <li key={course.id}>
      <div className="flex items-center gap-1 pr-1">
        <button
          type="button"
          onClick={() => onOpenCourse(course.id)}
          aria-label={`查看课程 ${course.name}，已学 ${course.learned}/${course.total}，进度 ${course.percent}%`}
          className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left"
        >
          <Cover course={course} size={42} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 font-semibold">
              <span className="truncate">{course.name}</span>
              {course.active && !course.archived && (
                <Badge tone="accent">在学</Badge>
              )}
              {course.archived && <Badge>已归档</Badge>}
            </span>
            <span className="mt-1.5 block">
              <ProgressBar value={course.learned} total={course.total} />
            </span>
          </span>
          <span className="shrink-0 text-sm font-semibold tabular-nums text-[var(--dim)]">
            {course.percent}%
          </span>
          <ChevronRight size={17} className="shrink-0 text-[var(--tertiary)]" />
        </button>
        <button
          type="button"
          aria-label={`直接开始学习 ${course.name}`}
          onClick={() => onStartCourse(course.id)}
          className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]"
        >
          <Play size={18} />
        </button>
        <button
          type="button"
          aria-label={`${course.name} 的更多操作`}
          aria-expanded={menuId === course.id}
          onClick={() => setMenuId(menuId === course.id ? null : course.id)}
          className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-[var(--dim)]"
        >
          <MoreHorizontal size={20} />
        </button>
      </div>
      {rowMenu(course)}
    </li>
  );

  return (
    <div className="mx-auto w-full max-w-[860px] px-4 pb-28 pt-safe sm:px-6 md:pb-12 lg:px-8">
      <div className="flex items-end justify-between gap-3 pt-1">
        <h1 className="large-title">课程</h1>
        <button
          type="button"
          onClick={onImport}
          className="inline-flex min-h-12 shrink-0 items-center gap-1 rounded-[14px] bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)]"
        >
          <Plus size={17} /> 导入课程
        </button>
      </div>
      {pending.map((p) => (
        <p
          key={p.id}
          role="status"
          className="mt-3 flex items-center gap-3 rounded-[14px] bg-[var(--danger-soft)] px-3.5 py-2.5 text-sm text-[var(--danger)]"
        >
          <span className="min-w-0 flex-1">
            已删除「{p.name}」
          </span>
          <button
            type="button"
            aria-label={`撤销删除课程 ${p.name}`}
            onClick={() => cancelCourseDelete(p.id)}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 font-semibold"
          >
            <Undo2 size={15} /> 撤销删除
          </button>
        </p>
      ))}
      {notice && (
        <p role="status" className="mt-3 flex items-center gap-3 rounded-[14px] bg-[var(--accent-soft)] px-3.5 py-2.5 text-sm text-[var(--accent)]">
          <span className="min-w-0 flex-1">{notice}</span>
          {undoAction && (
            <button
              type="button"
              onClick={undoAction.run}
              className="inline-flex min-h-11 shrink-0 items-center gap-1 font-semibold"
            >
              <Undo2 size={15} /> {undoAction.label}
            </button>
          )}
        </p>
      )}

      {current && (
        <section aria-label="当前课程" className="mt-4 rounded-[20px] bg-[var(--surface)] p-5">
          <button
            type="button"
            onClick={() => onOpenCourse(current.id)}
            aria-label={`当前课程 ${current.name}，查看详情`}
            className="flex w-full items-center gap-3.5 text-left"
          >
            <Cover course={current} size={58} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-lg font-bold">{current.name}</span>
              <span className="mt-0.5 block text-sm text-[var(--dim)]">
                已学 {current.learned.toLocaleString()} / {current.total.toLocaleString()} · {current.percent}%
                {current.due > 0 && ` · 到期 ${current.due}`}
              </span>
            </span>
            <ChevronRight size={18} className="shrink-0 text-[var(--tertiary)]" />
          </button>
          <div className="mt-3.5">
            <ProgressBar value={current.learned} total={current.total} />
          </div>
          <button
            type="button"
            onClick={() => onStartCourse(current.id)}
            aria-label={`继续学习 ${current.name}`}
            className="mt-4 flex min-h-14 w-full items-center justify-center gap-1.5 rounded-[16px] bg-[var(--accent)] px-5 py-3 text-[17px] font-semibold text-[var(--on-accent)]"
          >
            <Play size={18} /> 继续学习
          </button>
        </section>
      )}

      <div
        className="mt-5 flex rounded-[12px] bg-[var(--fill)] p-1"
        role="group"
        aria-label="课程页分区"
      >
        {COURSES_SEGMENTS.map((t) => (
          <button
            key={t.key}
            type="button"
            aria-pressed={segment === t.key}
            aria-label={`课程页${t.label}区`}
            onClick={() => onSegmentChange(t.key)}
            className={`min-h-11 flex-1 rounded-[9px] px-2 py-1.5 text-[15px] font-medium ${
              segment === t.key
                ? "bg-[var(--segmented-selected)] font-semibold shadow-sm"
                : "text-[var(--dim)]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {segment === "practice" && practiceArea}
      {segment === "knowledge" && knowledgeArea}
      {segment === "shelf" && (
        <>
      <p className="mt-4 text-[13px] text-[var(--dim)]">
        当前 = 今日主课 · 在学 = 计入负荷 · 归档 = 隐藏
      </p>
      <section aria-label="我的课程" className="mt-4">
        <SectionTitle>我的课程</SectionTitle>
        {mine.length > 0 ? (
          <ul className="divide-y-[0.5px] divide-[var(--border)] rounded-[20px] bg-[var(--surface)]">
            {mine.map(listRow)}
          </ul>
        ) : (
          <p className="rounded-[20px] bg-[var(--surface)] px-4 py-4 text-sm text-[var(--dim)]">
            暂无课程
          </p>
        )}
      </section>

      <section aria-label="内置课程" className="mt-7">
        <SectionTitle>内置课程</SectionTitle>
        <div className="mb-2.5 flex rounded-[12px] bg-[var(--fill)] p-1" role="group" aria-label="内置课程分类">
          {BUILTIN_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={builtinTab === t.key}
              onClick={() => setBuiltinTab(t.key)}
              className={`min-h-11 flex-1 rounded-[9px] px-2 py-1.5 text-sm font-medium ${
                builtinTab === t.key ? "bg-[var(--segmented-selected)] font-semibold shadow-sm" : "text-[var(--dim)]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {builtin.length > 0 ? (
          <ul className="divide-y-[0.5px] divide-[var(--border)] rounded-[20px] bg-[var(--surface)]">
            {builtin.map((course) => (
              <li key={course.id} className="flex items-center gap-1 pr-2">
                <button
                  type="button"
                  onClick={() => onOpenCourse(course.id)}
                  aria-label={`查看课程 ${course.name}，共 ${course.total} 条，进度 ${course.percent}%`}
                  className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left"
                >
                  <Cover course={course} size={38} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{course.name}</span>
                    <span className="block text-[13px] text-[var(--dim)]">
                      {course.total.toLocaleString()} 条 · 已学 {course.percent}%
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`直接开始学习 ${course.name}`}
                  onClick={() => onStartCourse(course.id)}
                  className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]"
                >
                  <Play size={18} />
                </button>
                <button
                  type="button"
                  aria-label={`加入在学 ${course.name}`}
                  onClick={() => update.mutate({ courseId: course.id, active: true })}
                  className="min-h-11 shrink-0 rounded-full bg-[var(--accent-soft)] px-4 py-2 text-sm font-semibold text-[var(--accent)]"
                >
                  加入
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-[20px] bg-[var(--surface)] px-4 py-4 text-sm text-[var(--dim)]">
            已全部加入
          </p>
        )}
      </section>

      {archived.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            aria-expanded={showArchived}
            className="mt-7 min-h-11 text-sm font-semibold text-[var(--accent)]"
          >
            {showArchived ? "隐藏已归档" : `已归档（${archived.length}）`}
          </button>
          {showArchived && (
            <ul className="divide-y-[0.5px] divide-[var(--border)] rounded-[20px] bg-[var(--surface)]">
              {archived.map(listRow)}
            </ul>
          )}
        </>
      )}
      {diagnosticEntry}
        </>
      )}
    </div>
  );
}

// ---------- 课程详情 ----------

type MaskMode = "none" | "word" | "meaning";
const MASK_LABELS: { value: MaskMode; label: string }[] = [
  { value: "none", label: "无遮盖" },
  { value: "word", label: "遮单词" },
  { value: "meaning", label: "遮中文" },
];

export function CourseDetailView({
  courseId,
  onBack,
  onStart,
  onOpenWord,
  onOpenChunk,
  onOpenPattern,
  onQuizScope,
  onOpenPractice,
}: {
  courseId: string;
  onBack: () => void;
  onStart: (courseId: string) => void;
  onOpenWord: (id: number) => void;
  onOpenChunk: (id: string) => void;
  onOpenPattern: (id: string) => void;
  onQuizScope?: (scope: QuizScope) => void;
  onOpenPractice?: (mode: PracticeMode, scope: QuizScope) => void;
}) {
  const queryClient = useQueryClient();
  const today = todayLocal();
  const [unitId, setUnitId] = useState<string | undefined>(
    () => storageGet(`course-unit-${courseId}`) ?? undefined,
  );
  const [mask, setMask] = useState<MaskMode>(
    () => (storageGet("course-mask") as MaskMode) || "none",
  );
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [undoAction, setUndoAction] = useState<{ label: string; run: () => void } | null>(null);
  useEffect(() => {
    if (!notice || undoAction || /失败/.test(notice)) return;
    const timer = window.setTimeout(() => setNotice(""), 3200);
    return () => window.clearTimeout(timer);
  }, [notice, undoAction]);
  const data = useQuery({
    queryKey: ["course-detail", courseId, unitId ?? "", today],
    queryFn: () =>
      api.getCourseDetail({
        courseId,
        ...(unitId ? { unitId } : {}),
        localDate: today,
        tzOffsetMinutes: tzOffsetMinutes(),
      }),
  });
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["course-detail"] });
    queryClient.invalidateQueries({ queryKey: ["courses"] });
    queryClient.invalidateQueries({ queryKey: ["home"] });
  };
  const update = useMutation({
    mutationFn: (args: Parameters<typeof api.updateCourse>[0]) =>
      api.updateCourse(args),
    onSuccess: () => {
      setNotice("已保存");
      invalidate();
    },
    onError: (e) => setNotice(`保存失败：${e.message}`),
  });
  const setCurrent = useMutation({
    mutationFn: () => api.setCurrentCourse({ courseId }),
    onSuccess: () => {
      setNotice("已设为当前课程。");
      invalidate();
    },
  });
  const remove = () => {
    if (!course) return;
    scheduleCourseDelete(course, invalidate);
    onBack();
  };
  const undoImport = useMutation({
    mutationFn: (batchId: string) => api.undoCourseImport({ batchId }),
    onSuccess: (res) => {
      setNotice(`导入已撤销 · 删除自定义 ${res.removedCustom} · 保留 ${res.keptCustom}`);
      invalidate();
      onBack();
    },
    onError: (e) => setNotice(`撤销失败：${e.message}`),
  });
  const exportCourse = useMutation({
    mutationFn: () => api.exportCourse({ courseId }),
    onSuccess: (res) => downloadText(res.filename, res.json),
  });

  const detail: CourseDetail | undefined = data.data;
  const course = detail?.course;
  const [dailyLocal, setDailyLocal] = useState<number | null>(null);
  const dailySaveTimer = useRef<number | null>(null);
  const [nameDraft, setNameDraft] = useState<string>("");
  useEffect(() => {
    if (course) {
      setNameDraft(course.name);
    }
    // 只在课程切换时同步草稿
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId]);
  useEffect(() => {
    setDailyLocal(null);
  }, [courseId]);
  const dailyShown = dailyLocal ?? course?.dailyAmount ?? 12;
  const changeDaily = (daily: number) => {
    setDailyLocal(daily);
    if (dailySaveTimer.current) window.clearTimeout(dailySaveTimer.current);
    dailySaveTimer.current = window.setTimeout(() => {
      update.mutate({ courseId, dailyAmount: daily });
    }, 500);
  };

  const openItem = (item: CourseDetail["items"][number]) => {
    if (item.kind === "word") onOpenWord(Number(item.itemId));
    else if (item.kind === "chunk") onOpenChunk(item.itemId);
    else if (item.kind === "pattern") onOpenPattern(item.itemId);
  };

  return (
    <div className="mx-auto w-full max-w-[860px] px-4 pb-16 sm:px-6 lg:px-8">
      <NavHeader
        title="课程"
        backLabel="返回课程"
        onBack={onBack}
        right={
          <button
            type="button"
            aria-label="课程设置"
            aria-expanded={showSettings}
            onClick={() => setShowSettings((v) => !v)}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-[var(--accent)]"
          >
            <MoreHorizontal size={22} />
          </button>
        }
      />
      {data.isPending ? (
        <Loading text="正在打开课程…" />
      ) : data.error || !detail || !course ? (
        <ErrorState
          message={data.error?.message ?? "课程不存在"}
          onRetry={() => data.refetch()}
        />
      ) : (
        <>
          <section aria-label="课程概览" className="mt-4 rounded-[20px] bg-[var(--surface)] p-5">
            <div className="flex items-center gap-3.5">
              <Cover course={course} size={54} />
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-xl font-bold leading-tight">{course.name}</h2>
                <p className="mt-0.5 text-sm text-[var(--dim)]">
                  已学 {course.learned.toLocaleString()} / {course.total.toLocaleString()} · {course.percent}%
                  {course.due > 0 && ` · 到期 ${course.due}`}
                </p>
              </div>
            </div>
            <div className="mt-3.5">
              <ProgressBar value={course.learned} total={course.total} />
            </div>
            <button
              type="button"
              onClick={() => onStart(course.id)}
              aria-label={`开始学习 ${course.name}`}
              className="mt-4 flex min-h-14 w-full items-center justify-center gap-1.5 rounded-[16px] bg-[var(--accent)] px-5 py-3 text-[17px] font-semibold text-[var(--on-accent)]"
            >
              <Play size={18} /> 开始学习
            </button>
            {onQuizScope && (
              <button
                type="button"
                onClick={() =>
                  onQuizScope({
                    kind: "course",
                    courseId: course.id,
                    ...(detail.selectedUnitId
                      ? { unitId: detail.selectedUnitId }
                      : {}),
                  })
                }
                aria-label="按当前单元范围去测验中心"
                className="mt-2 min-h-11 w-full rounded-[14px] bg-[var(--accent-soft)] px-4 py-2.5 text-sm font-semibold text-[var(--accent)]"
              >
                测验当前单元 ›
              </button>
            )}
            {onOpenPractice && (
              <div className="mt-2 flex flex-wrap items-center gap-2" aria-label="专项练习当前单元">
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
                    aria-label={`按当前单元范围${label}`}
                    onClick={() =>
                      onOpenPractice(mode, {
                        kind: "course",
                        courseId: course.id,
                        ...(detail.selectedUnitId
                          ? { unitId: detail.selectedUnitId }
                          : {}),
                      })
                    }
                    className="min-h-11 rounded-full bg-[var(--fill)] px-4 py-2 text-sm font-semibold"
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </section>

          {notice && (
            <p role="status" className="mt-3 flex items-center gap-3 rounded-[16px] bg-[var(--accent-soft)] p-3.5 text-sm text-[var(--accent)]">
              <span className="min-w-0 flex-1">{notice}</span>
              {undoAction && (
                <button
                  type="button"
                  onClick={undoAction.run}
                  className="inline-flex min-h-11 shrink-0 items-center gap-1 font-semibold"
                >
                  <Undo2 size={15} /> {undoAction.label}
                </button>
              )}
            </p>
          )}

          {showSettings && (
          <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5" aria-label="课程设置">
            <h3 className="font-semibold">课程设置</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
              {course.group} · {course.unitCount} 单元
              {course.kinds.custom > 0 && ` · 自定义 ${course.kinds.custom}`} · 已掌握 {course.mastered} ·
              熟词本 {course.known} · 生词本 {course.newBook}
              {course.due > 0 && ` · 到期 ${course.due}`}
              <br />
              {finishLabel(course)} · {course.mode === "sync" ? "按单元同步" : "按每日量队列"}
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {course.type === "custom" && (
                <label className="block text-sm font-medium">
                  课程名
                  <input
                    {...FIELDS.updateCourse.name}
                    aria-label="课程名"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onBlur={() => {
                      const name = nameDraft.trim();
                      if (name && name !== course.name) update.mutate({ courseId, name });
                    }}
                    className="mt-1 min-h-11 w-full rounded-[12px] bg-[var(--fill)] px-3 py-2.5 text-[16px] outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
                  />
                </label>
              )}
              <div className="block text-sm font-medium sm:col-span-2">
                <span className="mb-1 block">每日量与完成推算</span>
                <FinishPlanner
                  remaining={course.remaining}
                  daily={dailyShown}
                  minDaily={0}
                  maxDaily={200}
                  unitLabel="条"
                  onDailyChange={changeDaily}
                />
                <span className="mt-1 block text-xs font-normal text-[var(--dim)]">
                  每日量 0 = 暂停
                </span>
              </div>
              <SheetPicker
                label="学习模式"
                value={course.mode}
                options={[
                  { value: "quota", label: "按每日量队列推进" },
                  { value: "sync", label: "按单元同步推进" },
                ]}
                onPick={(v) =>
                  update.mutate({
                    courseId,
                    mode: v as "sync" | "quota",
                  })
                }
              />
              <SheetPicker
                label="封面颜色"
                value={course.coverColor}
                options={COLOR_OPTIONS.map((c) => ({
                  value: c,
                  label: COLOR_LABELS[c] ?? c,
                }))}
                onPick={(v) => update.mutate({ courseId, coverColor: v })}
              />
              <SheetPicker
                label="封面图标"
                value={course.coverIcon}
                options={ICON_OPTIONS.map((c) => ({
                  value: c,
                  label: ICON_LABELS[c] ?? c,
                }))}
                onPick={(v) => update.mutate({ courseId, coverIcon: v })}
              />
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setCurrent.mutate()}
                className="min-h-11 rounded-[12px] bg-[var(--accent-soft)] px-4 py-2.5 text-sm font-semibold text-[var(--accent)]"
              >
                设为当前课程
              </button>
              <button
                type="button"
                onClick={() => exportCourse.mutate()}
                className="inline-flex min-h-11 items-center gap-1 rounded-[12px] bg-[var(--fill)] px-4 py-2.5 text-sm font-semibold"
              >
                <Download size={15} /> 导出 JSON
              </button>
              <button
                type="button"
                aria-pressed={course.active}
                onClick={() => update.mutate({ courseId, active: !course.active })}
                className="min-h-11 rounded-[12px] bg-[var(--fill)] px-4 py-2.5 text-sm font-medium"
              >
                {course.active ? "移出在学" : "加入在学"}
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = !course.archived;
                  update.mutate(
                    { courseId, archived: next },
                    {
                      onSuccess: () => {
                        setNotice(next ? "已归档这门课程。" : "已取消归档。");
                        setUndoAction({
                          label: "撤销",
                          run: () => {
                            update.mutate({ courseId, archived: !next });
                            setUndoAction(null);
                            setNotice("");
                          },
                        });
                      },
                    },
                  );
                }}
                className="min-h-11 rounded-[12px] bg-[var(--fill)] px-4 py-2.5 text-sm font-medium"
              >
                {course.archived ? "取消归档" : "归档课程"}
              </button>
              {detail.importBatchId && (
                <button
                  type="button"
                  onClick={() => undoImport.mutate(detail.importBatchId as string)}
                  className="inline-flex min-h-11 items-center gap-1 rounded-[12px] bg-[var(--amber-soft)] px-4 py-2.5 text-sm font-medium text-[var(--amber)]"
                >
                  <Undo2 size={15} /> 撤销本次导入
                </button>
              )}
              {course.type === "custom" && (
                <button
                  type="button"
                  onClick={remove}
                  aria-label={`删除课程 ${course.name}，回货架可撤销`}
                  className="inline-flex min-h-11 items-center gap-1 rounded-[12px] bg-[var(--danger-soft)] px-4 py-2.5 text-sm font-medium text-[var(--danger)]"
                >
                  <Trash2 size={15} /> 删除课程
                </button>
              )}
            </div>
          </section>
          )}

          <section className="mt-5" aria-label="单元列表">
            <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
              {detail.units.map((unit) => {
                const selected = unit.id === detail.selectedUnitId;
                return (
                  <button
                    key={unit.id}
                    type="button"
                    aria-pressed={selected}
                    aria-label={`${unit.title}，已学 ${unit.learned}/${unit.total}${unit.due > 0 ? `，到期 ${unit.due}` : ""}`}
                    onClick={() => {
                      setUnitId(unit.id);
                      storageSet(`course-unit-${courseId}`, unit.id);
                      setRevealed(new Set());
                    }}
                    className={`min-h-11 shrink-0 rounded-full px-3.5 py-2 text-[13px] font-medium ${
                      selected
                        ? "bg-[var(--accent)] text-[var(--on-accent)]"
                        : "bg-[var(--surface)]"
                    }`}
                  >
                    {unit.title}
                    <span className={selected ? " opacity-80" : " text-[var(--dim)]"}>
                      {" "}{unit.learned}/{unit.total}
                      {unit.due > 0 && ` · 到期 ${unit.due}`}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="mt-3" aria-label="单元条目">
            <div className="mb-2 flex items-center justify-end">
              <div className="flex rounded-[10px] bg-[var(--fill)] p-[2px]" role="group" aria-label="遮盖模式">
                {MASK_LABELS.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    aria-pressed={mask === m.value}
                    onClick={() => {
                      setMask(m.value);
                      storageSet("course-mask", m.value);
                      setRevealed(new Set());
                    }}
                    className={`min-h-9 rounded-[8px] px-3 py-1 text-[13px] font-medium ${
                      mask === m.value
                        ? "bg-[var(--segmented-selected)] font-semibold shadow-sm"
                        : "text-[var(--dim)]"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
            <ul className="divide-y-[0.5px] divide-[var(--border)] rounded-[20px] bg-[var(--surface)] px-4">
              {detail.items.map((item) => {
                const key = `${item.kind}:${item.itemId}`;
                const isRevealed = mask === "none" || revealed.has(key);
                const hideWord = mask === "word" && !isRevealed;
                const hideMeaning = mask === "meaning" && !isRevealed;
                const dotColor =
                  item.confidence === "high"
                    ? "var(--green-fill)"
                    : item.confidence === "midHigh"
                      ? "var(--accent)"
                      : item.confidence === "midLow"
                        ? "var(--amber-fill)"
                        : item.confidence === "low"
                          ? "var(--danger-fill)"
                          : item.familiarity === "known"
                            ? "var(--green-fill)"
                            : item.familiarity === "new"
                              ? "var(--danger-fill)"
                              : "var(--fill-strong)";
                const stateLabel =
                  item.confidence === "high"
                    ? "太熟了"
                    : item.confidence === "midHigh"
                      ? "认识"
                      : item.confidence === "midLow"
                        ? "不确定"
                        : item.confidence === "low"
                          ? "不认识"
                          : item.familiarity === "known"
                            ? "熟词本"
                            : item.familiarity === "new"
                              ? "生词本"
                              : "未标记";
                return (
                  <li key={key} className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label={
                        hideWord || hideMeaning
                          ? `揭晓 ${hideWord ? "单词" : item.title} 的${hideWord ? "拼写" : "中文"}`
                          : mask !== "none"
                            ? `遮回 ${item.title}`
                            : `查看 ${item.title} 详解，${stateLabel}`
                      }
                      onClick={() => {
                        if (mask !== "none" && !isRevealed) {
                          setRevealed((prev) => new Set(prev).add(key));
                        } else if (mask !== "none" && isRevealed) {
                          setRevealed((prev) => {
                            const next = new Set(prev);
                            next.delete(key);
                            return next;
                          });
                        } else if (item.kind !== "custom") {
                          openItem(item);
                        }
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2.5 py-2.5 text-left"
                    >
                      <span
                        aria-hidden="true"
                        title={stateLabel}
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: dotColor }}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="headword block truncate text-[17px] font-semibold leading-snug">
                          {hideWord ? "••••••" : item.title}
                        </span>
                        {!hideWord && item.ipaUk && (
                          <span className="ipa block truncate text-[12px] leading-snug text-[var(--dim)]">
                            {item.ipaUk}
                          </span>
                        )}
                      </span>
                      <span className="max-w-[44%] shrink-0 text-right">
                        <span className="block truncate text-sm text-[var(--dim)]">
                          {hideMeaning ? "点揭晓" : item.meaningsZh || "（无释义）"}
                        </span>
                        {isRevealed && item.note && (
                          <span className="block truncate text-[12px] text-[var(--tertiary)]">
                            {item.note}
                          </span>
                        )}
                      </span>
                    </button>
                    <StarButton
                      kind={item.kind as StarKind}
                      id={item.itemId}
                      starred={item.starred}
                      title={hideWord ? "•••" : item.title}
                    />
                  </li>
                );
              })}
            </ul>
            {detail.items.length === 0 && (
              <EmptyState title="这个单元还没有条目" />
            )}
          </section>
        </>
      )}
    </div>
  );
}

// ---------- 自定义导入四步向导 ----------

const IMPORT_TEMPLATE = `# Unit 1
protect 保护
earth 地球
save,拯救
# Unit 2
take part in 参加
agree to do 同意做某事
`;

type UnmatchedChoice = { action: "skip" | "custom" | "match"; matchId?: string };

export function CourseImportWizard({
  onBack,
  onDone,
  onStart,
}: {
  onBack: () => void;
  onDone: (courseId: string) => void;
  onStart?: (courseId: string) => void;
}) {
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [filter, setFilter] = useState<"all" | "matched" | "unmatched" | "duplicate">("all");
  const [choices, setChoices] = useState<Record<number, UnmatchedChoice>>({});
  const [name, setName] = useState("");
  const [coverColor, setCoverColor] = useState("blue");
  const [coverIcon, setCoverIcon] = useState("book");
  const [daily, setDaily] = useState("12");
  const [mode, setMode] = useState<"sync" | "quota">("quota");
  const [unitMode, setUnitMode] = useState<"headings" | "everyN" | "none">("headings");
  const [unitSize, setUnitSize] = useState("20");
  const [setCurrent, setSetCurrent] = useState(true);
  const [notice, setNotice] = useState("");
  const [report, setReport] = useState<{
    courseId: string;
    batchId: string;
    report: Record<string, number>;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef("");
  textRef.current = text;

  const previewMutation = useMutation({
    mutationFn: (t: string) => api.previewCourseImport({ text: t }),
    onSuccess: (res, t) => {
      if (t !== textRef.current) return; // stale parse for older text
      setPreview(res);
      if (res.name) setName((prev) => prev || (res.name as string));
      const initial: Record<number, UnmatchedChoice> = {};
      for (const e of res.entries) {
        if (e.status === "unmatched") initial[e.index] = { action: "custom" };
      }
      setChoices(initial);
      setNotice("");
    },
    onError: (e) => setNotice(`解析失败：${e.message}`),
  });

  // Paste/upload -> auto-parse preview. No 「解析」tap: two steps total
  // （粘贴 → 确认创建）, everything else has a sensible default.
  useEffect(() => {
    if (report) return;
    if (text.trim().length === 0) {
      setPreview(null);
      if (text.length > 0) setNotice("词表是空的，粘贴至少一个词后自动解析。");
      return;
    }
    const timer = window.setTimeout(() => previewMutation.mutate(text), 700);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, report]);

  const commit = useMutation({
    mutationFn: () => {
      if (!preview) throw new Error("先粘贴词表");
      const decisions = preview.entries.map((e) => {
        if (e.status === "duplicate") {
          return { term: e.term, meaning: e.meaning, unitTitle: e.unitTitle, action: "skip" as const };
        }
        if (e.status === "matched") {
          return { term: e.term, meaning: e.meaning, unitTitle: e.unitTitle, action: "auto" as const };
        }
        const choice = choices[e.index] ?? { action: "custom" as const };
        if (choice.action === "match" && choice.matchId) {
          return {
            term: e.term, meaning: e.meaning, unitTitle: e.unitTitle,
            action: "match" as const, matchKind: "word", matchId: choice.matchId,
          };
        }
        return {
          term: e.term, meaning: e.meaning, unitTitle: e.unitTitle,
          action: choice.action === "skip" ? ("skip" as const) : ("custom" as const),
        };
      });
      return api.commitCourseImport({
        name: name.trim() || "我的导入课程",
        coverColor,
        coverIcon,
        dailyAmount: Math.max(1, Math.min(200, Number(daily) || 12)),
        mode,
        unitMode,
        unitSize: Math.max(1, Math.min(200, Number(unitSize) || 20)),
        setCurrent,
        decisions,
      });
    },
    onSuccess: (res) => {
      setReport(res);
      queryClient.invalidateQueries({ queryKey: ["courses"] });
      queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: (e) => setNotice(`导入失败：${e.message}`),
  });
  const undo = useMutation({
    mutationFn: (batchId: string) => api.undoCourseImport({ batchId }),
    onSuccess: () => {
      setNotice("本次导入已撤销，课程与引用已删除，已有进度不受影响。");
      setReport(null);
      queryClient.invalidateQueries({ queryKey: ["courses"] });
      queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: (e) => setNotice(`撤销失败：${e.message}`),
  });

  const summary = preview?.summary;
  const unmatched = preview?.entries.filter((e) => e.status === "unmatched") ?? [];
  const importableCount = useMemo(() => {
    if (!preview) return 0;
    return preview.entries.filter((e) => {
      if (e.status === "duplicate") return false;
      if (e.status === "matched") return true;
      return (choices[e.index]?.action ?? "custom") !== "skip";
    }).length;
  }, [preview, choices]);
  const finishDays = Math.ceil(importableCount / Math.max(1, Number(daily) || 12));

  if (report) {
    return (
      <div className="mx-auto w-full max-w-[860px] px-4 pb-16 sm:px-6 lg:px-8">
        <NavHeader title="导入课程" backLabel="返回课程" onBack={onBack} />
        <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-6 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--green-fill)] text-white">
            <Check size={28} />
          </span>
          <p className="mt-3 text-lg font-semibold">课程已生成</p>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            共 {report.report.total} 条 · 导入 {report.report.imported} 条（匹配基座{" "}
            {report.report.matched} · 新建自定义 {report.report.createdCustom} ·
            复用自定义 {report.report.reusedCustom}）· 跳过 {report.report.skipped} ·{" "}
            {report.report.units} 个单元
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {onStart && (
              <button
                type="button"
                onClick={() => onStart(report.courseId)}
                className="inline-flex min-h-12 items-center gap-1.5 rounded-[14px] bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--on-accent)]"
              >
                <Play size={16} /> 直接开始学习
              </button>
            )}
            <button
              type="button"
              onClick={() => onDone(report.courseId)}
              className="min-h-12 rounded-[14px] bg-[var(--fill)] px-5 py-3 font-semibold"
            >
              打开课程
            </button>
            <button
              type="button"
              onClick={() => undo.mutate(report.batchId)}
              className="inline-flex min-h-12 items-center gap-1 rounded-[14px] bg-[var(--amber-soft)] px-4 py-3 font-semibold text-[var(--amber)]"
            >
              <Undo2 size={16} /> 撤销本次导入
            </button>
            <button
              type="button"
              onClick={onBack}
              className="min-h-12 rounded-[14px] bg-[var(--fill)] px-4 py-3 font-semibold"
            >
              回课程货架
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[860px] px-4 pb-16 sm:px-6 lg:px-8">
      <NavHeader title="导入课程" backLabel="返回课程" onBack={onBack} />
      <h2 className="mt-4 text-xl font-bold">导入词表</h2>
      {notice && (
        <p role="alert" className="mt-3 rounded-[16px] bg-[var(--amber-soft)] p-3.5 text-sm text-[var(--amber)]">
          {notice}
        </p>
      )}
      <section className="mt-3 rounded-[20px] bg-[var(--surface)] p-5">
        <details className="mt-1.5 text-sm text-[var(--dim)]">
          <summary className="min-h-11 cursor-pointer py-2 font-medium text-[var(--accent)]">
            格式说明
          </summary>
          <p className="leading-relaxed">
.txt / .csv / .tsv / .json；<code className="mx-1 rounded bg-[var(--fill)] px-1"># Unit 1</code>分单元；词行可带释义。
          </p>
        </details>
        <label htmlFor="import-text" className="mt-3 block text-sm font-medium">
          词表文本
        </label>
        <textarea
          {...FIELDS.previewCourseImport.text}
          id="import-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={10}
          placeholder={"# Unit 1\nprotect 保护\nearth 地球\nsave,拯救"}
          className="headword mt-1.5 w-full rounded-[16px] bg-[var(--fill)] p-3.5 text-[15px] leading-relaxed outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
        />
        <input
          ref={fileRef}
          type="file"
          accept=".txt,.csv,.tsv,.json,text/plain,application/json"
          aria-label="上传词表文件"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            setText(await file.text());
            if (!name) setName(file.name.replace(/\.[^.]+$/, ""));
            setNotice("解析中…");
          }}
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex min-h-12 items-center gap-1.5 rounded-[14px] bg-[var(--fill)] px-4 py-3 font-semibold"
          >
            <Upload size={16} /> 上传文件
          </button>
          <button
            type="button"
            onClick={() => downloadText("course-import-template.txt", IMPORT_TEMPLATE)}
            className="inline-flex min-h-12 items-center gap-1.5 rounded-[14px] bg-[var(--fill)] px-4 py-3 font-semibold"
          >
            <Download size={16} /> 下载模板
          </button>
          <button
            type="button"
            onClick={() => setText(IMPORT_TEMPLATE)}
            className="min-h-12 rounded-[14px] bg-[var(--fill)] px-4 py-3 font-semibold"
          >
            填入示例
          </button>
          {previewMutation.isPending && (
            <span className="inline-flex min-h-12 items-center text-sm text-[var(--dim)]" aria-live="polite">
              解析中…
            </span>
          )}
        </div>
      </section>

      {preview && summary && (
        <>
          <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5" aria-label="导入预览">
            <div className="grid grid-cols-4 gap-2 text-center">
              {[
                ["总数", summary.total],
                ["匹配", summary.matched],
                ["未匹配", summary.unmatched],
                ["重复", summary.duplicate],
              ].map(([label, value]) => (
                <div key={label} className="rounded-[16px] bg-[var(--fill)] px-2 py-3">
                  <p className="text-xl font-bold tabular-nums">{value}</p>
                  <p className="text-xs text-[var(--dim)]">{label}</p>
                </div>
              ))}
            </div>
            <label className="mt-4 block text-sm font-medium">
              课程名
              <input
                {...FIELDS.commitCourseImport.name}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="我的导入课程"
                className="mt-1 min-h-11 w-full rounded-[12px] bg-[var(--fill)] px-3 py-2.5 text-[16px] outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
              />
            </label>
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              导入 {importableCount} 条 · 约 {finishDays} 天 · {summary.units} 单元
              {summary.learned > 0 && ` · 已学 ${summary.learned}`}
              {summary.inOtherCourses > 0 && ` · 已在其他课程 ${summary.inOtherCourses}`}
            </p>
          </section>

          <details className="mt-3 rounded-[20px] bg-[var(--surface)] px-5 py-2">
            <summary className="min-h-11 cursor-pointer py-2.5 font-semibold text-[var(--accent)]">
              条目预览
            </summary>
            <div className="flex flex-wrap gap-2 pb-2" role="group" aria-label="预览筛选">
              {(
                [
                  ["all", "全部"],
                  ["matched", "已匹配"],
                  ["unmatched", "未匹配"],
                  ["duplicate", "重复"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                  className={`min-h-11 rounded-full px-4 py-2 text-sm font-medium ${
                    filter === value
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "bg-[var(--fill)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <ul className="mb-3 max-h-[420px] divide-y-[0.5px] divide-[var(--border)] overflow-y-auto">
              {preview.entries
                .filter((e) => filter === "all" || e.status === filter)
                .slice(0, 500)
                .map((e) => (
                  <li key={e.index} className="flex items-center gap-2 py-2.5">
                    <span className="min-w-0 flex-1">
                      <span className="headword block truncate font-semibold">{e.term}</span>
                      <span className="block truncate text-[13px] text-[var(--dim)]">
                        {e.unitTitle && `${e.unitTitle} · `}
                        {e.meaning || "（无导入释义）"}
                        {e.learned && " · 已学过"}
                        {e.inOtherCourses > 0 && ` · 已在 ${e.inOtherCourses} 门其他课程`}
                      </span>
                    </span>
                    <Badge
                      tone={
                        e.status === "matched"
                          ? "accent"
                          : e.status === "unmatched"
                            ? "amber"
                            : "danger"
                      }
                    >
                      {e.status === "matched"
                        ? `匹配 ${e.matchedKind}`
                        : e.status === "unmatched"
                          ? "未匹配"
                          : "重复"}
                    </Badge>
                  </li>
                ))}
            </ul>
          </details>

          {unmatched.length > 0 && (
            <details className="mt-3 rounded-[20px] bg-[var(--surface)] px-5 py-2">
              <summary className="min-h-11 cursor-pointer py-2.5 font-semibold text-[var(--accent)]">
                未匹配处理
              </summary>
              <div className="flex flex-wrap gap-2 pb-2">
                <button
                  type="button"
                  onClick={() =>
                    setChoices(
                      Object.fromEntries(unmatched.map((e) => [e.index, { action: "custom" as const }])),
                    )
                  }
                  className="min-h-11 rounded-[12px] bg-[var(--accent-soft)] px-4 py-2.5 text-sm font-semibold text-[var(--accent)]"
                >
                  全部建自定义词条
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setChoices(
                      Object.fromEntries(unmatched.map((e) => [e.index, { action: "skip" as const }])),
                    )
                  }
                  className="min-h-11 rounded-[12px] bg-[var(--fill)] px-4 py-2.5 text-sm font-medium"
                >
                  全部跳过
                </button>
              </div>
              <ul className="grid gap-3 pb-4">
                {unmatched.map((e) => {
                  const choice = choices[e.index] ?? { action: "custom" as const };
                  return (
                    <li key={e.index} className="rounded-[16px] bg-[var(--fill)] p-4">
                      <p className="headword font-semibold">
                        {e.term}
                        {e.meaning && (
                          <span className="ml-2 text-sm font-normal text-[var(--dim)]">{e.meaning}</span>
                        )}
                      </p>
                      {e.unitTitle && (
                        <p className="text-[13px] text-[var(--dim)]">{e.unitTitle}</p>
                      )}
                      <div className="mt-2">
                        <SheetPicker
                          label="处理方式"
                          ariaLabel={`${e.term} 的处理方式`}
                          value={choice.action}
                          options={[
                            { value: "custom", label: "建为自定义词条" },
                            { value: "skip", label: "跳过" },
                            ...(e.candidates.length > 0
                              ? [{ value: "match", label: "手动匹配基座候选" }]
                              : []),
                          ]}
                          onPick={(v) => {
                            const action = v as UnmatchedChoice["action"];
                            setChoices((prev) => ({
                              ...prev,
                              [e.index]: {
                                action,
                                matchId:
                                  action === "match"
                                    ? (e.candidates[0] ? String(e.candidates[0].id) : undefined)
                                    : undefined,
                              },
                            }));
                          }}
                        />
                      </div>
                      {choice.action === "match" && e.candidates.length > 0 && (
                        <div className="mt-2">
                          <SheetPicker
                            label="匹配到"
                            ariaLabel={`${e.term} 匹配到的基座词`}
                            value={choice.matchId ?? String(e.candidates[0]?.id ?? "")}
                            options={e.candidates.map((c) => ({
                              value: String(c.id),
                              label: `${c.word}（${c.cefr}）`,
                              hint: c.meaningsZh,
                            }))}
                            onPick={(v) =>
                              setChoices((prev) => ({
                                ...prev,
                                [e.index]: { action: "match", matchId: v },
                              }))
                            }
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </details>
          )}

          <details className="mt-3 rounded-[20px] bg-[var(--surface)] px-5 py-2">
            <summary className="min-h-11 cursor-pointer py-2.5 font-semibold text-[var(--accent)]">
              结构与计划（已给默认值，可改）
            </summary>
            <div className="grid gap-3 pb-4 sm:grid-cols-2">
              <label className="block text-sm font-medium">
                每日量（条）
                <input
                  value={daily}
                  onChange={(e) => setDaily(e.target.value.replace(/[^0-9]/g, ""))}
                  inputMode="numeric"
                  aria-label="每日量"
                  className="mt-1 min-h-11 w-full rounded-[12px] bg-[var(--fill)] px-3 py-2.5 text-[16px] outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
                />
              </label>
              <SheetPicker
                label="单元切分"
                value={unitMode}
                options={[
                  { value: "headings", label: "按 # 标题分单元" },
                  { value: "everyN", label: "每 N 条一单元" },
                  { value: "none", label: "不分单元" },
                ]}
                onPick={(v) => setUnitMode(v as typeof unitMode)}
              />
              {unitMode === "everyN" && (
                <label className="block text-sm font-medium">
                  每单元条数
                  <input
                    value={unitSize}
                    onChange={(e) => setUnitSize(e.target.value.replace(/[^0-9]/g, ""))}
                    inputMode="numeric"
                    aria-label="每单元条数"
                    className="mt-1 min-h-11 w-full rounded-[12px] bg-[var(--fill)] px-3 py-2.5 text-[16px] outline-none"
                  />
                </label>
              )}
              <SheetPicker
                label="学习模式"
                value={mode}
                options={[
                  { value: "quota", label: "按每日量队列推进" },
                  { value: "sync", label: "按单元同步推进" },
                ]}
                onPick={(v) => setMode(v as typeof mode)}
              />
              <SheetPicker
                label="封面颜色"
                value={coverColor}
                options={COLOR_OPTIONS.map((c) => ({
                  value: c,
                  label: COLOR_LABELS[c] ?? c,
                }))}
                onPick={setCoverColor}
              />
              <SheetPicker
                label="封面图标"
                value={coverIcon}
                options={ICON_OPTIONS.map((c) => ({
                  value: c,
                  label: ICON_LABELS[c] ?? c,
                }))}
                onPick={setCoverIcon}
              />
              <label className="flex min-h-11 items-center gap-2.5 text-sm font-medium">
                <input
                  type="checkbox"
                  aria-label="导入后设为当前课程"
                  checked={setCurrent}
                  onChange={(e) => setSetCurrent(e.target.checked)}
                  className="h-5 w-5 accent-[var(--accent)]"
                />
                导入后设为当前课程
              </label>
            </div>
          </details>

          <div className="material hairline-t sticky bottom-0 -mx-4 mt-4 px-4 pb-safe pt-2.5 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
            <button
              type="button"
              disabled={commit.isPending || importableCount === 0}
              onClick={() => commit.mutate()}
              className="min-h-14 w-full rounded-[16px] bg-[var(--accent)] px-5 py-3 text-[17px] font-semibold text-[var(--on-accent)] disabled:opacity-50"
            >
              {commit.isPending
                ? "生成中…"
                : `确认创建课程（${importableCount} 条）`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ---------- 按课程顺序的混合学习会话（五步闭环） ----------

export function CourseStudy({
  courseId,
  nonce,
  paused = false,
  onExit,
  onAgain,
  onOpenWord,
  onOpenChunk,
  onOpenPattern,
}: {
  courseId: string;
  nonce: number;
  paused?: boolean;
  onExit: () => void;
  onAgain: () => void;
  onOpenWord?: (id: number) => void;
  onOpenChunk?: (id: string) => void;
  onOpenPattern?: (id: string) => void;
}) {
  const today = todayLocal();
  const [onlyCourseReview, setOnlyCourseReview] = useState(
    () => storageGet("course-only-review") !== "0",
  );
  const queue = useQuery({
    queryKey: ["course-queue", courseId, nonce, onlyCourseReview],
    queryFn: () =>
      api.getCourseQueue({
        courseId,
        onlyCourseReview,
        localDate: today,
        tzOffsetMinutes: tzOffsetMinutes(),
      }),
    staleTime: Infinity,
  });
  const wrap = "mx-auto w-full max-w-[720px] px-4 sm:px-6 lg:max-w-[980px] lg:px-8";
  if (queue.error) {
    return (
      <div className={wrap}>
        <NavHeader title="课程学习" backLabel="退出课程学习" onBack={onExit} />
        <ErrorState message={queue.error.message} onRetry={() => queue.refetch()} />
      </div>
    );
  }
  return (
    <FiveStepSession
      key={`${courseId}-${nonce}-${onlyCourseReview ? "course" : "global"}`}
      sessionKey={`five-course-${courseId}-${onlyCourseReview ? "course" : "global"}-v2`}
      title="课程学习"
      backLabel="退出课程学习"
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
          title="这门课程暂时没有要学的条目"
          hint="本课已清完"
          action={
            <button
              type="button"
              onClick={onExit}
              className="min-h-12 rounded-[14px] bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--on-accent)]"
            >
              回到课程
            </button>
          }
        />
      }
      doneTitle="这一组学完了"
      doneHint=""
      againLabel="再来一组"
      onExit={onExit}
      onAgain={onAgain}
      onOpenWord={onOpenWord}
      onOpenChunk={onOpenChunk}
      onOpenPattern={onOpenPattern}
      extraControls={({ index, resetSession }) => (
        <label className="mt-2 flex min-h-11 items-center gap-2.5 text-sm text-[var(--dim)]">
          <input
            type="checkbox"
            aria-label="复习只看本课到期"
            checked={onlyCourseReview}
            disabled={index > 0}
            onChange={(event) => {
              resetSession();
              storageSet(
                "course-only-review",
                event.target.checked ? "1" : "0",
              );
              setOnlyCourseReview(event.target.checked);
            }}
            className="h-5 w-5 accent-[var(--accent)]"
          />
          复习只看本课到期
        </label>
      )}
      onGrade={(entry, grade, sentence, responseMs, depth) =>
        api.gradeItem({
          kind: entry.item.kind,
          id: entry.item.id,
          grade,
          mode: "course",
          depth,
          ...(responseMs != null ? { responseMs } : {}),
          ...(sentence ? { sentence } : {}),
          ...(entry.requeues > 0 ? { requeue: true } : {}),
          localDate: today,
          tzOffsetMinutes: tzOffsetMinutes(),
        })
      }
    />
  );
}
