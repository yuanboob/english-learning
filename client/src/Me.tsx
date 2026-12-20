import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Clock, Download, Flame, History, Layers, Split, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
Bar,
BarChart,
CartesianGrid,
ResponsiveContainer,
Tooltip,
XAxis,
} from "recharts";
import { api } from "./api";
import sourceZipUrl from "./assets/english-learning-app-source.zip";
import { FinishPlanner, ReviewCalendar } from "./Dashboard";
import { PlanSection } from "./Modules";
import { useTransientNotice } from "./session";
import {
ACCENT_META,
Badge,
DEPTH_LABELS,
ErrorState,
Loading,
ProgressBar,
SectionTitle,
setPhonicsEnabled,
setPrimaryAccent,
Switch,
STATUS_LABELS,
loadEstimate,
todayLocal,
tzOffsetMinutes,
type Accent,
type Settings,
} from "./shared";

const CEFR = ["A1", "A2", "B1", "B2", "C1", "C2"];
const GOALS = ["未定", "备考", "职场", "口语", "学术"];
type NumericKey = "dailyNew" | "dailyMinutes" | "reviewCap" | "chunkDaily" | "patternDaily";
const FIELD_RANGES: Record<NumericKey, { min: number; max: number; unit: string }> = {
  dailyNew: { min: 1, max: 60, unit: "个" },
  dailyMinutes: { min: 5, max: 300, unit: "分钟" },
  reviewCap: { min: 10, max: 400, unit: "个" },
  chunkDaily: { min: 0, max: 40, unit: "条" },
  patternDaily: { min: 0, max: 40, unit: "条" },
};

function StatCell({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-[20px] bg-[var(--surface)] p-4">
      <p className="text-[28px] font-bold leading-tight tracking-tight">{value}</p>
      <p className="mt-0.5 text-sm text-[var(--dim)]">{label}</p>
      {sub && <p className="text-xs text-[var(--dim)]">{sub}</p>}
    </div>
  );
}


const CONFIDENCE_TEXT: Record<string, string> = {
  low: "忘了 · 置信低",
  midLow: "模糊 · 置信中低",
  midHigh: "记得 · 置信中高",
  high: "秒懂 · 置信高",
};
const KIND_TEXT: Record<string, string> = {
  word: "单词",
  chunk: "词块",
  pattern: "句型",
};

/**
 * 旧排期透明化：preview first, align only after explicit
 * confirmation, whole batch undoable. 源码下载与 JSON 备份在
 * 学习概览正下方的 SourceAndBackup，不埋在页底。
 */
function LegacyAndExport({ onNotice }: { onNotice: (text: string) => void }) {
  const queryClient = useQueryClient();
  const today = todayLocal();
  const preview = useQuery({
    queryKey: ["legacy-preview", today],
    queryFn: () =>
      api.getLegacySchedulePreview({
        localDate: today,
        tzOffsetMinutes: tzOffsetMinutes(),
      }),
  });
  const [confirmAlign, setConfirmAlign] = useState(false);
  const [alignedLogIds, setAlignedLogIds] = useState<number[]>([]);
  const align = useMutation({
    mutationFn: () =>
      api.alignLegacySchedules({ localDate: today, confirm: true }),
    onSuccess: (data) => {
      setConfirmAlign(false);
      setAlignedLogIds(data.logIds);
      onNotice(
        `已把 ${data.aligned} 条旧排期对齐新模型（保留原决策日，只换算间隔）。整批可撤销，之后重新评分的条目撤销时会跳过。`,
      );
      queryClient.invalidateQueries();
    },
    onError: (e) => onNotice(`对齐失败：${e.message}`),
  });
  const undoAlign = useMutation({
    mutationFn: () => api.undoLegacyAlignment({ logIds: alignedLogIds }),
    onSuccess: (data) => {
      setAlignedLogIds([]);
      onNotice(
        `已撤销对齐：恢复 ${data.restored} 条${data.skipped ? `，跳过 ${data.skipped} 条（对齐后已重新评分/流转，不覆盖新进度）` : ""}。`,
      );
      queryClient.invalidateQueries();
    },
    onError: (e) => onNotice(`撤销对齐失败：${e.message}`),
  });
  const dateText = (iso: string) =>
    new Date(iso).toLocaleDateString("zh-CN", {
      year: "numeric",
      month: "numeric",
      day: "numeric",
    });
  return (
    <div className="mt-8 md:mt-0">
      <SectionTitle>旧排期对齐</SectionTitle>
      <div className="space-y-4 rounded-[16px] bg-[var(--surface)] p-4">
        {preview.isPending ? (
          <p className="text-sm text-[var(--dim)]">正在核对旧排期…</p>
        ) : preview.error ? (
          <p className="text-sm text-[var(--danger)]">
            旧排期核对失败：{preview.error.message}
            <button
              type="button"
              onClick={() => preview.refetch()}
              className="ml-2 min-h-11 font-semibold underline underline-offset-4"
            >
              重试
            </button>
          </p>
        ) : preview.data.total === 0 ? (
          <p className="text-sm leading-relaxed text-[var(--dim)]">
            没有旧排期
          </p>
        ) : (
          <>
            <p className="text-sm leading-relaxed text-[var(--dim)]">
              有 <strong className="text-[var(--text)]">{preview.data.total} 条</strong>
              旧排期（单词 {preview.data.words} · 词块 {preview.data.chunks} · 句型{" "}
              {preview.data.patterns}）。对齐后抽查日延后 {preview.data.later} 条、提前{" "}
              {preview.data.earlier} 条、不变 {preview.data.same} 条
              {preview.data.immediateDue > 0
                ? `，其中 ${preview.data.immediateDue} 条对齐后立即到期`
                : ""}
              {preview.data.bookMoves > 0
                ? `，${preview.data.bookMoves} 条会按置信档换本`
                : "，不换本"}
              。
            </p>
            <ul className="divide-y-[0.5px] divide-[var(--border)] text-sm">
              {preview.data.samples.map((sample) => (
                <li key={`${sample.kind}-${sample.itemId}`} className="py-2">
                  <span className="headword font-semibold">{sample.title}</span>
                  <span className="text-[var(--dim)]">
                    {" "}
                    · {KIND_TEXT[sample.kind] ?? sample.kind} ·{" "}
                    {CONFIDENCE_TEXT[sample.confidence] ?? sample.confidence} ·
                    现间隔 {sample.currentIntervalDays} 天（{dateText(sample.currentDueAt)}
                    抽查）→ 对齐 {sample.alignedIntervalDays} 天（
                    {dateText(sample.alignedDueAt)}抽查）
                  </span>
                </li>
              ))}
            </ul>
            {!confirmAlign ? (
              <button
                type="button"
                onClick={() => setConfirmAlign(true)}
                className="min-h-12 w-full rounded-[14px] bg-[var(--accent-soft)] px-4 py-2.5 font-semibold text-[var(--accent)]"
              >
                对齐这 {preview.data.total} 条
              </button>
            ) : (
              <div
                className="rounded-[14px] bg-[var(--amber-soft)] p-3.5 text-sm leading-relaxed text-[var(--amber)]"
                role="alert"
              >
                确认对齐 {preview.data.total} 条？整批可撤销。
                <span className="mt-2 flex gap-2">
                  <button
                    type="button"
                    disabled={align.isPending}
                    onClick={() => align.mutate()}
                    className="min-h-11 flex-1 rounded-[10px] bg-[var(--accent)] px-3 py-2 font-semibold text-[var(--on-accent)] disabled:opacity-50"
                  >
                    {align.isPending ? "对齐中…" : "确认对齐"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAlign(false)}
                    className="min-h-11 flex-1 rounded-[10px] bg-[var(--surface)] px-3 py-2 font-semibold text-[var(--text)]"
                  >
                    取消
                  </button>
                </span>
              </div>
            )}
          </>
        )}
        {alignedLogIds.length > 0 && (
          <button
            type="button"
            disabled={undoAlign.isPending}
            onClick={() => undoAlign.mutate()}
            className="min-h-12 w-full rounded-[14px] bg-[var(--fill)] px-4 py-2.5 font-semibold disabled:opacity-50"
          >
            {undoAlign.isPending ? "撤销中…" : "撤销刚才的整批对齐"}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * 源码与数据备份：紧贴学习概览下方、设置区顶部，手机首屏或一次
 * 滚动内可见（此前埋在页底统计之后，用户找不到）。源码 ZIP 为
 * 构建时打包的静态资源；JSON 备份走 exportProgressData。
 */
function SourceAndBackup({ onNotice }: { onNotice: (text: string) => void }) {
  const today = todayLocal();
  const exportData = useMutation({
    mutationFn: () => api.exportProgressData({ localDate: today }),
    onSuccess: (data) => {
      const blob = new Blob([data.json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = data.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotice(
        `备份已下载 · 日志 ${data.counts.reviewLog} 条`,
      );
    },
    onError: (e) => onNotice(`导出失败：${e.message}`),
  });
  return (
    <div className="mt-6 md:mt-0">
      <SectionTitle>源码与数据备份</SectionTitle>
      <div className="rounded-[16px] bg-[var(--surface)] p-4">
        <a
          href={sourceZipUrl}
          download="english-learning-app-source.zip"
          aria-label="下载应用源码 ZIP"
          onClick={() =>
            onNotice("下载已开始")
          }
          className="flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[var(--accent)] px-4 py-3 text-[17px] font-semibold text-[var(--on-accent)]"
        >
          <Download size={18} aria-hidden="true" />
          下载应用源码 ZIP
        </a>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          含源码与词库数据集，不含学习数据与密钥。
        </p>
        <button
          type="button"
          disabled={exportData.isPending}
          onClick={() => exportData.mutate()}
          className="mt-3 min-h-12 w-full rounded-[14px] bg-[var(--fill)] px-4 py-2.5 font-semibold disabled:opacity-50"
        >
          {exportData.isPending ? "生成中…" : "导出进度备份 JSON"}
        </button>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          设置、进度、日志、诊断与造句（不含词库）。
        </p>
      </div>
    </div>
  );
}

/**
 * 「我的」只答三件事：怎么设（学习设置）、节奏如何（弹性计划与周复盘）、
 * 学得怎样（统计）。知识专栏、测验、诊断的入口都在「内容」页，
 * 生熟本入口在今日与词库，这里不再重复放。
 */
export function Me({ settings }: { settings: Settings }) {
  const queryClient = useQueryClient();
  const today = todayLocal();
  const stats = useQuery({
    queryKey: ["stats", today],
    queryFn: () => api.getStats({ localDate: today, tzOffsetMinutes: tzOffsetMinutes() }),
  });
  const coursesQuery = useQuery({
    queryKey: ["courses", today],
    queryFn: () =>
      api.listCourses({ localDate: today, tzOffsetMinutes: tzOffsetMinutes() }),
  });
  const currentCourse = coursesQuery.data?.courses.find(
    (c) => c.id === coursesQuery.data?.currentCourseId,
  );
  // 全局每日新词与当前词课每日量同步，今日页/课程页完成日期同一口径。
  const syncCourseDaily = useMutation({
    mutationFn: (args: { courseId: string; dailyAmount: number }) =>
      api.updateCourse(args),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["courses"] });
      queryClient.invalidateQueries({ queryKey: ["course-detail"] });
    },
  });
  const courseDailyTimer = useRef<number | null>(null);

  const [form, setForm] = useState<Settings>(settings);
  const [raw, setRaw] = useState<Record<NumericKey, string>>({
    dailyNew: String(settings.dailyNew),
    dailyMinutes: String(settings.dailyMinutes),
    reviewCap: String(settings.reviewCap),
    chunkDaily: String(settings.chunkDaily),
    patternDaily: String(settings.patternDaily),
  });
  const [notice, setNotice] = useTransientNotice();
  const [confirmReset, setConfirmReset] = useState(false);

  // Accent saves immediately (below) and refreshes the settings prop;
  // sync only the accent so unsaved edits in other fields survive it.
  useEffect(() => {
    setForm((f) => ({ ...f, accent: settings.accent }));
  }, [settings.accent]);
  useEffect(() => {
    setForm((f) => ({ ...f, phonicsEnabled: settings.phonicsEnabled }));
  }, [settings.phonicsEnabled]);
  useEffect(() => {
    setForm((f) => ({ ...f, learningIntensity: settings.learningIntensity }));
  }, [settings.learningIntensity]);
  useEffect(() => {
    setForm((f) => ({ ...f, readStepEnabled: settings.readStepEnabled }));
  }, [settings.readStepEnabled]);
  useEffect(() => {
    setForm((f) => ({ ...f, autoReadEnabled: settings.autoReadEnabled }));
  }, [settings.autoReadEnabled]);
  // Numeric settings can change outside this form （弹性计划一键对齐）:
  // sync form + raw inputs when the saved values actually change.
  useEffect(() => {
    setForm((f) => ({
      ...f,
      dailyNew: settings.dailyNew,
      dailyMinutes: settings.dailyMinutes,
      reviewCap: settings.reviewCap,
      chunkDaily: settings.chunkDaily,
      patternDaily: settings.patternDaily,
    }));
    setRaw({
      dailyNew: String(settings.dailyNew),
      dailyMinutes: String(settings.dailyMinutes),
      reviewCap: String(settings.reviewCap),
      chunkDaily: String(settings.chunkDaily),
      patternDaily: String(settings.patternDaily),
    });
  }, [
    settings.dailyNew,
    settings.dailyMinutes,
    settings.reviewCap,
    settings.chunkDaily,
    settings.patternDaily,
  ]);

  // Every setting saves itself: switches/segments immediately, numeric
  // fields debounced after typing/stepping. No 保存 button anywhere.
  const saveTimers = useRef<Record<string, number>>({});
  const instantSave = useMutation({
    mutationFn: (args: Parameters<typeof api.updateSettings>[0]) =>
      api.updateSettings(args),
    onSuccess: () => {
      setNotice("设置已自动保存，新词队列会按新参数排。");
      queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: (e) => setNotice(`保存失败：${e.message}`),
  });
  const saveNumericSoon = (key: NumericKey, value: number) => {
    window.clearTimeout(saveTimers.current[key]);
    saveTimers.current[key] = window.setTimeout(() => {
      instantSave.mutate({ [key]: value });
    }, 650);
  };

  // 主攻口音 switches take effect immediately everywhere (shared store)
  // and persist right away — no need to tap 保存设置. On failure the
  // previous accent is restored so UI and stored setting never disagree.
  const saveAccent = useMutation({
    mutationFn: (accent: Accent) => api.updateSettings({ accent }),
    onSuccess: (data) => {
      setPrimaryAccent(data.settings.accent);
      queryClient.invalidateQueries({ queryKey: ["home"] });
      setNotice(
        `主攻口音已切换为${data.settings.accent === "en-GB" ? "英音" : "美音"}，卡面高亮与例句朗读已跟随。`,
      );
    },
    onError: (e, accent) => {
      const previous = accent === "en-GB" ? "en-US" : "en-GB";
      setPrimaryAccent(previous);
      setForm((f) => ({ ...f, accent: previous }));
      setNotice(`口音保存失败，已恢复原设置：${e.message}`);
    },
  });

  const chooseAccent = (accent: Accent) => {
    if (accent === form.accent || saveAccent.isPending) return;
    setForm((f) => ({ ...f, accent }));
    setPrimaryAccent(accent);
    saveAccent.mutate(accent);
  };

  // 自然拼读开关同样立即生效并保存（开关只在这里，卡面不放）。
  const savePhonics = useMutation({
    mutationFn: (next: boolean) => api.updateSettings({ phonicsEnabled: next }),
    onSuccess: (data) => {
      setPhonicsEnabled(data.settings.phonicsEnabled);
      queryClient.invalidateQueries({ queryKey: ["home"] });
      setNotice(
        data.settings.phonicsEnabled
          ? "自然拼读已打开：学新词、复习展开后、详情与词块卡显示音节拆分。"
          : "自然拼读已关闭：词头恢复普通显示。",
      );
    },
    onError: (e, next) => {
      setPhonicsEnabled(!next);
      setForm((f) => ({ ...f, phonicsEnabled: !next }));
      setNotice(`自然拼读开关保存失败，已恢复原设置：${e.message}`);
    },
  });

  const choosePhonics = (next: boolean) => {
    if (next === form.phonicsEnabled || savePhonics.isPending) return;
    setForm((f) => ({ ...f, phonicsEnabled: next }));
    setPhonicsEnabled(next);
    savePhonics.mutate(next);
  };

  // 五步强度与读步开关同样立即保存，负荷估算随表单实时重算。
  const saveIntensity = useMutation({
    mutationFn: (learningIntensity: Settings["learningIntensity"]) =>
      api.updateSettings({ learningIntensity }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["home"] });
      setNotice(
        data.settings.learningIntensity === "auto"
          ? "学习强度已设为自动按深度：D1 学+选、D2 学读选拼、D3 五步+造句。"
          : `学习强度已固定为 ${data.settings.learningIntensity}，学习卡上仍可单题改档。`,
      );
    },
    onError: (e, next) => {
      setForm((f) => ({ ...f, learningIntensity: settings.learningIntensity }));
      setNotice(`学习强度保存失败，已恢复原设置：${e.message}`);
      void next;
    },
  });
  const chooseIntensity = (next: Settings["learningIntensity"]) => {
    if (next === form.learningIntensity || saveIntensity.isPending) return;
    setForm((f) => ({ ...f, learningIntensity: next }));
    saveIntensity.mutate(next);
  };
  const saveReadStep = useMutation({
    mutationFn: (readStepEnabled: boolean) =>
      api.updateSettings({ readStepEnabled }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["home"] });
      setNotice(
        data.settings.readStepEnabled
          ? "读步已打开：D2/D3 会进入跟读评分（不支持识别时录音回放+自评）。"
          : "读步已关闭：D2/D3 自动跳过读步且不计跳步惩罚，负荷估算已下调。",
      );
    },
    onError: (e, next) => {
      setForm((f) => ({ ...f, readStepEnabled: !next }));
      setNotice(`读步开关保存失败，已恢复原设置：${e.message}`);
    },
  });
  const chooseReadStep = (next: boolean) => {
    if (next === form.readStepEnabled || saveReadStep.isPending) return;
    setForm((f) => ({ ...f, readStepEnabled: next }));
    saveReadStep.mutate(next);
  };

  const saveAutoRead = useMutation({
    mutationFn: (autoReadEnabled: boolean) =>
      api.updateSettings({ autoReadEnabled }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["home"] });
      setNotice(
        data.settings.autoReadEnabled
          ? "学步自动朗读已打开：进入学步或展开时自动读一遍整词。"
          : "学步自动朗读已关闭：点整词或发音按钮手动听。",
      );
    },
    onError: (e, next) => {
      setForm((f) => ({ ...f, autoReadEnabled: !next }));
      setNotice(`自动朗读开关保存失败，已恢复原设置：${e.message}`);
    },
  });
  const chooseAutoRead = (next: boolean) => {
    if (next === form.autoReadEnabled || saveAutoRead.isPending) return;
    setForm((f) => ({ ...f, autoReadEnabled: next }));
    saveAutoRead.mutate(next);
  };

  const reset = useMutation({
    mutationFn: () => api.resetProgress({ confirm: true }),
    onSuccess: () => {
      setConfirmReset(false);
      setNotice("进度已清空，可以重新诊断、重新开始。");
      queryClient.invalidateQueries();
    },
    onError: (e) => setNotice(`清空失败：${e.message}`),
  });

  const fieldError = (key: NumericKey): string => {
    const text = raw[key].trim();
    const range = FIELD_RANGES[key];
    if (!text) return `不能为空，请输入 ${range.min}–${range.max} 的整数`;
    if (!/^\d+$/.test(text)) return `请输入 ${range.min}–${range.max} 的整数`;
    const value = Number(text);
    if (value < range.min || value > range.max)
      return `范围 ${range.min}–${range.max} ${range.unit}，当前 ${value} 超出`;
    return "";
  };
  const numericKeys = Object.keys(FIELD_RANGES) as NumericKey[];
  const hasFieldErrors = numericKeys.some((key) => fieldError(key));
  const dueToday = stats.data?.forecast7[0]?.due ?? 0;
  const load = loadEstimate(form, dueToday);
  const suggestedNew = load.suggestedNew;
  const numberField = (
    label: string,
    key: NumericKey,
    hint: string,
    icon: React.ReactNode,
    iconCls: string,
  ) => {
    const range = FIELD_RANGES[key];
    const error = fieldError(key);
    return (
      <div className="flex min-h-[56px] items-center gap-3 px-4 py-2">
        <span
          className={`flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] text-white ${iconCls}`}
          aria-hidden="true"
        >
          {icon}
        </span>
        <label htmlFor={`set-${key}`} className="min-w-0 flex-1">
          <span className="block text-[17px] leading-snug">{label}</span>
          <span
            className={`block text-[13px] leading-snug ${error ? "font-medium text-[var(--danger)]" : "text-[var(--dim)]"}`}
            role={error ? "alert" : undefined}
          >
            {error || `${hint}（${range.min}–${range.max}）`}
          </span>
        </label>
        <input
          id={`set-${key}`}
          aria-label={label}
          aria-invalid={Boolean(error)}
          type="number"
          inputMode="numeric"
          min={range.min}
          max={range.max}
          step={1}
          value={raw[key]}
          onChange={(e) => {
            const text = e.target.value;
            setRaw((r) => ({ ...r, [key]: text }));
            const value = Number(text);
            if (/^\d+$/.test(text.trim()) && value >= range.min && value <= range.max) {
              setForm((f) => ({ ...f, [key]: value }));
              saveNumericSoon(key, value);
            }
          }}
          className={`w-14 shrink-0 bg-transparent text-right text-[17px] outline-none ${error ? "font-semibold text-[var(--danger)]" : "text-[var(--dim)]"}`}
        />
        <span className="flex shrink-0 flex-col">
          <button
            type="button"
            aria-label={`${label}增加`}
            onClick={() => {
              const value = Math.min(range.max, form[key] + 1);
              setForm((f) => ({ ...f, [key]: value }));
              setRaw((r) => ({ ...r, [key]: String(value) }));
              saveNumericSoon(key, value);
            }}
            className="flex min-h-7 min-w-9 items-center justify-center rounded-t-[8px] bg-[var(--fill)] text-[var(--accent)]"
          >
            +
          </button>
          <button
            type="button"
            aria-label={`${label}减少`}
            onClick={() => {
              const value = Math.max(range.min, form[key] - 1);
              setForm((f) => ({ ...f, [key]: value }));
              setRaw((r) => ({ ...r, [key]: String(value) }));
              saveNumericSoon(key, value);
            }}
            className="flex min-h-7 min-w-9 items-center justify-center rounded-b-[8px] bg-[var(--fill)] text-[var(--accent)]"
          >
            −
          </button>
        </span>
      </div>
    );
  };

  return (
    <div className="px-4 pb-28 sm:px-6 md:pb-12 lg:px-8">
      <h1 className="large-title pt-3">我的</h1>
      
      <div className="md:grid md:grid-cols-2 md:items-start md:gap-x-6 md:gap-y-7 lg:gap-x-8">
      {notice && (
        <p role="status" className="mt-3 rounded-[14px] bg-[var(--green-soft)] p-3.5 text-sm text-[var(--green)] md:col-span-2 md:mt-5">
          {notice}
        </p>
      )}

      {stats.isPending ? (
        <div className="md:col-span-2">
          <Loading />
        </div>
      ) : stats.error ? (
        <div className="md:col-span-2">
          <ErrorState message={stats.error.message} onRetry={() => stats.refetch()} />
        </div>
      ) : (
        <div className="mt-6 md:col-span-2 md:mt-5">
          <SectionTitle>学习概览</SectionTitle>
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-5">
            <StatCell
              label="连续学习"
              value={`${stats.data.totals.streak} 天`}
              sub="含复习、词块、句型与测验"
            />
            <StatCell
              label="已学单词"
              value={stats.data.totals.learnedWords.toLocaleString()}
              sub={`生词本 ${stats.data.totals.newBookWords} · 熟词本 ${stats.data.totals.knownBookWords}（已确认 ${stats.data.totals.masteredWords}）`}
            />
            <StatCell
              label="词块进度"
              value={`${stats.data.totals.chunksStarted} / ${stats.data.totals.totalChunks.toLocaleString()}`}
              sub={`生词本 ${stats.data.totals.newBookChunks} · 熟词本 ${stats.data.totals.knownBookChunks}`}
            />
            <StatCell
              label="句型进度"
              value={`${stats.data.totals.patternsStarted} / ${stats.data.totals.totalPatterns}`}
              sub={`搭配 ${stats.data.totals.collocationPatternsStarted}/${stats.data.totals.totalCollocationPatterns} · 语法 ${stats.data.totals.grammarPatternsStarted}/${stats.data.totals.totalGrammarPatterns} · 生词本 ${stats.data.totals.newBookPatterns} · 熟词本 ${stats.data.totals.knownBookPatterns}`}
            />
            <StatCell
              label="抽查通过率"
              value={
                stats.data.totals.reviewAccuracy === null
                  ? "—"
                  : `${Math.round(stats.data.totals.reviewAccuracy * 100)}%`
              }
              sub={
                stats.data.totals.quizAccuracy === null
                  ? `累计正式抽查 ${stats.data.totals.totalReviews} 次`
                  : `测验正确率 ${Math.round(stats.data.totals.quizAccuracy * 100)}% · 累计正式抽查 ${stats.data.totals.totalReviews} 次`
              }
            />
          </div>

        </div>
      )}

      <div className="md:col-span-2">
        <SourceAndBackup onNotice={setNotice} />
      </div>

      <div className="mt-8 md:mt-0">
        <SectionTitle>学习设置</SectionTitle>
        <div className="overflow-hidden rounded-[16px] bg-[var(--surface)]">
          {numberField("每日新词", "dailyNew", "", <BookOpen size={17} />, "bg-[#007aff]")}
          <div className="px-4 pb-3 pl-[58px]">
            {currentCourse ? (
              <>
                <p className="mb-1 text-[13px] text-[var(--dim)]">
                  「{currentCourse.name}」完成推算
                </p>
                <FinishPlanner
                  remaining={currentCourse.remaining}
                  daily={form.dailyNew}
                  minDaily={1}
                  maxDaily={60}
                  unitLabel="个"
                  onDailyChange={(daily) => {
                    setForm((f) => ({ ...f, dailyNew: daily }));
                    setRaw((r) => ({ ...r, dailyNew: String(daily) }));
                    saveNumericSoon("dailyNew", daily);
                    if (
                      currentCourse.kinds.chunk + currentCourse.kinds.pattern ===
                      0
                    ) {
                      if (courseDailyTimer.current)
                        window.clearTimeout(courseDailyTimer.current);
                      const courseId = currentCourse.id;
                      courseDailyTimer.current = window.setTimeout(() => {
                        syncCourseDaily.mutate({
                          courseId,
                          dailyAmount: daily,
                        });
                      }, 700);
                    }
                  }}
                />
              </>
            ) : (
              <p className="text-[13px] text-[var(--dim)]">
                读取中…
              </p>
            )}
          </div>
          <div className="hairline-t ml-[58px]" aria-hidden="true" />
          {numberField("每日分钟", "dailyMinutes", `建议新词约 ${suggestedNew} 个`, <Clock size={17} />, "bg-[#ff9500]")}
          <div className="hairline-t ml-[58px]" aria-hidden="true" />
          {numberField("每组复习数", "reviewCap", "下一组生效", <History size={17} />, "bg-[#34c759]")}
          <div className="hairline-t ml-[58px]" aria-hidden="true" />
          {numberField("每日词块", "chunkDaily", "0 = 只练到期", <Layers size={17} />, "bg-[#af52de]")}
          <div className="hairline-t ml-[58px]" aria-hidden="true" />
          {numberField("每日句型", "patternDaily", "0 = 只练到期", <Split size={17} />, "bg-[#ff2d55]")}
        </div>
        <div className="mt-4 space-y-5 rounded-[16px] bg-[var(--surface)] p-4">
          <div className="text-[13px] leading-relaxed text-[var(--dim)]">
            <p>
              负荷约 {load.estimatedMinutes} 分钟/天 · 每日设定 {form.dailyMinutes} 分钟
            </p>
            {(load.overloaded || load.underloaded) && (
              <p className="mt-1.5 rounded-[12px] bg-[var(--amber-soft)] px-3 py-2 font-medium text-[var(--amber)]">
                {load.overloaded
                  ? `超过设定，建议新词约 ${suggestedNew} 个`
                  : `低于设定，新词可提到约 ${suggestedNew} 个`}
              </p>
            )}
            {form.dailyNew !== suggestedNew && (
              <button
                type="button"
                onClick={() => {
                  setForm((f) => ({ ...f, dailyNew: suggestedNew }));
                  setRaw((r) => ({ ...r, dailyNew: String(suggestedNew) }));
                  instantSave.mutate({ dailyNew: suggestedNew });
                }}
                className="mt-1 min-h-11 text-[15px] font-medium text-[var(--accent)]"
              >
                设为建议值 {suggestedNew} ›
              </button>
            )}
          </div>
          <div>
            <p className="flex items-center gap-2 text-[15px] font-medium">
              <span
                className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] bg-[#5856d6] text-white"
                aria-hidden="true"
              >
                <Volume2 size={17} />
              </span>
              主攻口音
            </p>
            <div
              className="mt-2 grid grid-cols-2 gap-[2px] rounded-[10px] bg-[var(--fill)] p-[2px]"
              role="group"
              aria-label="主攻口音选择"
            >
              {ACCENT_META.map(({ accent, label }) => (
                <button
                  key={accent}
                  type="button"
                  aria-pressed={form.accent === accent}
                  aria-label={`主攻口音${label}`}
                  disabled={saveAccent.isPending}
                  onClick={() => chooseAccent(accent)}
                  className={`min-h-11 rounded-[8px] px-1 py-1.5 text-[15px] disabled:opacity-60 ${
                    form.accent === accent
                      ? "bg-[var(--segmented-selected)] font-semibold shadow-[0_3px_8px_rgba(0,0,0,0.12),0_1px_1px_rgba(0,0,0,0.04)]"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
              卡面高亮主攻一侧，朗读用主攻口音
            </p>
          </div>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-[15px] font-medium">
                <span
                  className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] bg-[#ff9500] text-white"
                  aria-hidden="true"
                >
                  <Split size={17} />
                </span>
                自然拼读拆分
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
                拆音节、字母块对音素；复习展开后才显示
              </p>
            </div>
            <Switch
              checked={form.phonicsEnabled}
              label="自然拼读拆分开关"
              onChange={choosePhonics}
            />
          </div>
          <div>
            <p className="flex items-center gap-2 text-[15px] font-medium">
              <span
                className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] bg-[#30b158] text-white"
                aria-hidden="true"
              >
                <Layers size={17} />
              </span>
              五步学习强度
            </p>
            <div
              className="mt-2 grid grid-cols-4 gap-[2px] rounded-[10px] bg-[var(--fill)] p-[2px]"
              role="group"
              aria-label="五步学习强度选择"
            >
              {(
                [
                  ["auto", "自动"],
                  ["D1", "D1 识别"],
                  ["D2", "D2 理解"],
                  ["D3", "D3 深学"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={form.learningIntensity === value}
                  aria-label={`学习强度${label}`}
                  disabled={saveIntensity.isPending}
                  onClick={() => chooseIntensity(value)}
                  className={`min-h-11 rounded-[8px] px-1 py-1.5 text-sm disabled:opacity-60 ${
                    form.learningIntensity === value
                      ? "bg-[var(--segmented-selected)] font-semibold shadow-[0_3px_8px_rgba(0,0,0,0.12),0_1px_1px_rgba(0,0,0,0.04)]"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
              D1 学+选 · D2 学+读+选+拼 · D3 五步+造句
            </p>
          </div>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-[15px] font-medium">
                <span
                  className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] bg-[#ff375f] text-white"
                  aria-hidden="true"
                >
                  <Volume2 size={17} />
                </span>
                读步（跟读评分）
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
                D2/D3 跟读评分；关闭自动跳过不惩罚
              </p>
            </div>
            <Switch
              checked={form.readStepEnabled}
              label="读步开关"
              onChange={chooseReadStep}
            />
          </div>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-[15px] font-medium">
                <span
                  className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] bg-[#0a84ff] text-white"
                  aria-hidden="true"
                >
                  <Volume2 size={17} />
                </span>
                学步自动朗读
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
                进入学步自动读一遍
              </p>
            </div>
            <Switch
              checked={form.autoReadEnabled}
              label="学步自动朗读开关"
              onChange={chooseAutoRead}
            />
          </div>
          <div>
            <p className="text-[15px] font-medium">起始层</p>
            <div className="mt-2 grid grid-cols-6 gap-[2px] rounded-[10px] bg-[var(--fill)] p-[2px]">
              {CEFR.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={form.startCefr === c}
                  onClick={() => {
                    setForm((f) => ({ ...f, startCefr: c }));
                    instantSave.mutate({ startCefr: c as "A1" });
                  }}
                  className={`min-h-11 rounded-[8px] px-1 py-1.5 text-sm ${
                    form.startCefr === c
                      ? "bg-[var(--segmented-selected)] font-semibold shadow-[0_3px_8px_rgba(0,0,0,0.12),0_1px_1px_rgba(0,0,0,0.04)]"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="text-[15px] font-medium">目标画像</p>
            <div className="mt-2 grid grid-cols-5 gap-[2px] rounded-[10px] bg-[var(--fill)] p-[2px]">
              {GOALS.map((g) => (
                <button
                  key={g}
                  type="button"
                  aria-pressed={form.goalProfile === g}
                  onClick={() => {
                    setForm((f) => ({ ...f, goalProfile: g }));
                    instantSave.mutate({ goalProfile: g as "未定" });
                  }}
                  className={`min-h-11 rounded-[8px] px-1 py-1.5 text-sm ${
                    form.goalProfile === g
                      ? "bg-[var(--segmented-selected)] font-semibold shadow-[0_3px_8px_rgba(0,0,0,0.12),0_1px_1px_rgba(0,0,0,0.04)]"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>
          <p className="text-center text-sm text-[var(--dim)]" aria-live="polite">
            {hasFieldErrors
              ? "标红设置超出范围"
              : instantSave.isPending
                ? "保存中…"
                : ""}
          </p>
        </div>
      </div>

      <div className="mt-8 md:mt-0">
        <SectionTitle>弹性计划与周复盘</SectionTitle>
        <PlanSection settings={settings} />
      </div>

      {stats.data && (
        <>
          <div className="mt-7 md:mt-0">
            <SectionTitle>各层进度</SectionTitle>
            <div className="space-y-3.5 rounded-[20px] bg-[var(--surface)] p-4">
              {stats.data.perCefr.map((level) => (
                <div key={level.cefr}>
                  <div className="mb-1 flex items-baseline justify-between text-sm">
                    <span className="font-semibold">
                      {level.cefr}
                      {level.cefr === settings.startCefr && (
                        <span className="ml-2 text-xs font-medium text-[var(--accent)]">当前起始层</span>
                      )}
                    </span>
                    <span className="text-[var(--dim)]">
                      已启动 {level.started.toLocaleString()} / {level.total.toLocaleString()} ·
                      熟词本 {level.knownOrMastered.toLocaleString()}
                    </span>
                  </div>
                  <ProgressBar value={level.started} total={level.total} />
                </div>
              ))}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {stats.data.statusCounts.map((s) => (
                  <Badge key={s.status}>
                    {STATUS_LABELS[s.status] ?? s.status} {s.count}
                  </Badge>
                ))}
                {stats.data.depthCounts.map((d) => (
                  <Badge key={d.depth} tone="accent">
                    {DEPTH_LABELS[d.depth] ?? d.depth} {d.count}
                  </Badge>
                ))}
              </div>
            </div>
          </div>

          <div className="mt-7 md:mt-0">
            <SectionTitle>各档抽查通过率</SectionTitle>
            <div className="rounded-[20px] bg-[var(--surface)] p-4">
              <ul className="divide-y-[0.5px] divide-[var(--border)]">
                {stats.data.checkStats.map((c) => (
                  <li
                    key={c.key}
                    className={`flex items-center justify-between gap-3 py-2.5 text-sm ${
                      c.key === "known30" ? "font-semibold text-[var(--green)]" : ""
                    }`}
                  >
                    <span className="min-w-0">{c.label}</span>
                    <span className="shrink-0 tabular-nums">
                      {c.rate === null
                        ? "暂无抽查"
                        : `${Math.round(c.rate * 100)}%（${c.passed}/${c.total} 通过）`}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-[var(--dim)]">只算到期正式抽查</p>
            </div>
          </div>

          <div className="mt-7 md:mt-0">
            <SectionTitle>近 14 天活动</SectionTitle>
            <div className="rounded-[20px] bg-[var(--surface)] p-4">
              <div className="h-44 md:h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={stats.data.last14Days.map((d) => ({
                      ...d,
                      label: d.date.slice(5),
                    }))}
                    margin={{ top: 4, right: 4, bottom: 0, left: -24 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} interval={1} />
                    <Tooltip
                      formatter={(value: number, name: string) => [
                        value,
                        { learn: "新词", review: "复习", chunk: "词块", pattern: "句型", quiz: "测验" }[name] ?? name,
                      ]}
                    />
                    <Bar dataKey="learn" stackId="a" fill="#007aff" />
                    <Bar dataKey="review" stackId="a" fill="#34c759" />
                    <Bar dataKey="chunk" stackId="a" fill="#ff9500" />
                    <Bar dataKey="pattern" stackId="a" fill="#af52de" />
                    <Bar dataKey="quiz" stackId="a" fill="#ff3b30" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <p className="mt-2 flex flex-wrap gap-3 text-xs text-[var(--dim)]">
                <span><span className="mr-1 inline-block h-2 w-2 rounded-sm bg-[#007aff]" />新词</span>
                <span><span className="mr-1 inline-block h-2 w-2 rounded-sm bg-[#34c759]" />复习</span>
                <span><span className="mr-1 inline-block h-2 w-2 rounded-sm bg-[#ff9500]" />词块</span>
                <span><span className="mr-1 inline-block h-2 w-2 rounded-sm bg-[#af52de]" />句型</span>
                <span><span className="mr-1 inline-block h-2 w-2 rounded-sm bg-[#ff3b30]" />测验</span>
              </p>
            </div>
          </div>

          <div className="mt-7 md:mt-0">
            <SectionTitle>未来 7 天到期预测</SectionTitle>
            <div className="rounded-[16px] bg-[var(--surface)] p-3">
              <ReviewCalendar days={stats.data.forecast7} />
            </div>
          </div>

        </>
      )}

      <LegacyAndExport onNotice={setNotice} />

      <div className="mt-8 rounded-[16px] bg-[var(--surface)] p-4 md:mt-0">
        <p className="flex items-center gap-1.5 font-semibold">
          <Flame size={16} className="text-[var(--danger-fill)]" fill="currentColor" /> 危险区
        </p>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          清空进度、日志与诊断，不可恢复。
        </p>
        {!confirmReset ? (
          <button
            type="button"
            onClick={() => setConfirmReset(true)}
            className="mt-3 min-h-12 w-full rounded-[14px] bg-[var(--danger-soft)] px-4 py-2.5 text-[17px] font-medium text-[var(--danger)]"
          >
            清空全部进度
          </button>
        ) : (
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              disabled={reset.isPending}
              onClick={() => reset.mutate()}
              className="min-h-12 flex-1 rounded-[14px] bg-[var(--danger-fill)] px-4 py-2.5 font-semibold text-white disabled:opacity-50"
            >
              确认清空
            </button>
            <button
              type="button"
              onClick={() => setConfirmReset(false)}
              className="min-h-12 flex-1 rounded-[14px] bg-[var(--fill)] px-4 py-2.5 font-semibold"
            >
              取消
            </button>
          </div>
        )}
      </div>
      </div>
    </div>
  );
}
