import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Clock, Download, Flame, History, Layers, Split, Volume2 } from "lucide-react";
import { useEffect, useState } from "react";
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
import { PlanSection } from "./Modules";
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
            没有旧排期：全部抽查间隔都已是当前模型（忘了 1–3 天 · 模糊 3–5 天 · 记得
            30 天起 · 秒懂 60 天起）。
          </p>
        ) : (
          <>
            <p className="text-sm leading-relaxed text-[var(--dim)]">
              有 <strong className="text-[var(--text)]">{preview.data.total} 条</strong>
              旧排期（单词 {preview.data.words} · 词块 {preview.data.chunks} · 句型{" "}
              {preview.data.patterns}）：这是新模型前的间隔，词库与详情已标「旧排期」，
              实际抽查日以列表日期为准，不会静默改写。对齐会保留原决策日，只把间隔换算为
              当前置信档标准间隔：抽查日延后 {preview.data.later} 条、提前{" "}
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
                预览已确认，对齐这 {preview.data.total} 条旧排期
              </button>
            ) : (
              <div
                className="rounded-[14px] bg-[var(--amber-soft)] p-3.5 text-sm leading-relaxed text-[var(--amber)]"
                role="alert"
              >
                确认对齐 {preview.data.total} 条？每条会写日志保存对齐前快照，
                整批可撤销；设置与其它进度不动。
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
        `备份已下载：单词进度 ${data.counts.wordProgress} · 词块 ${data.counts.chunkProgress} · 句型 ${data.counts.patternProgress} · 日志 ${data.counts.reviewLog} 条。`,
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
            onNotice("源码包下载已开始（ZIP，含 README 与全部源码，不含学习数据）。")
          }
          className="flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[var(--accent)] px-4 py-3 text-[17px] font-semibold text-[var(--on-accent)]"
        >
          <Download size={18} aria-hidden="true" />
          下载应用源码 ZIP
        </a>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          前端与服务端源码、数据库迁移、构建配置、内置词库/词块/句型数据集
          与自然拼读静态数据，附 README。不含你的学习进度与数据库内容、
          不含任何密钥，也不含 node_modules 与构建产物。
        </p>
        <button
          type="button"
          disabled={exportData.isPending}
          onClick={() => exportData.mutate()}
          className="mt-3 min-h-12 w-full rounded-[14px] bg-[var(--fill)] px-4 py-2.5 font-semibold disabled:opacity-50"
        >
          {exportData.isPending ? "正在生成备份…" : "导出进度数据备份（JSON 下载）"}
        </button>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          全部个人数据备份：设置、单词/词块/句型进度、复习日志、诊断、
          造句、弹性计划与知识专栏状态（不含内置词库）。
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

  const [form, setForm] = useState<Settings>(settings);
  const [raw, setRaw] = useState<Record<NumericKey, string>>({
    dailyNew: String(settings.dailyNew),
    dailyMinutes: String(settings.dailyMinutes),
    reviewCap: String(settings.reviewCap),
    chunkDaily: String(settings.chunkDaily),
    patternDaily: String(settings.patternDaily),
  });
  const [notice, setNotice] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);

  // Accent saves immediately (below) and refreshes the settings prop;
  // sync only the accent so unsaved edits in other fields survive it.
  useEffect(() => {
    setForm((f) => ({ ...f, accent: settings.accent }));
  }, [settings.accent]);
  useEffect(() => {
    setForm((f) => ({ ...f, phonicsEnabled: settings.phonicsEnabled }));
  }, [settings.phonicsEnabled]);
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

  const save = useMutation({
    mutationFn: () =>
      api.updateSettings({
        dailyNew: form.dailyNew,
        dailyMinutes: form.dailyMinutes,
        reviewCap: form.reviewCap,
        chunkDaily: form.chunkDaily,
        patternDaily: form.patternDaily,
        startCefr: form.startCefr as (typeof CEFR)[number] as "A1",
        goalProfile: form.goalProfile as "未定",
        accent: form.accent,
      }),
    onSuccess: () => {
      setNotice("设置已保存，新词队列会按新参数排。");
      queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: (e) => setNotice(`保存失败：${e.message}`),
  });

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
            if (/^\d+$/.test(text.trim())) {
              setForm((f) => ({ ...f, [key]: value }));
            }
          }}
          className={`w-16 shrink-0 bg-transparent text-right text-[17px] outline-none ${error ? "font-semibold text-[var(--danger)]" : "text-[var(--dim)]"}`}
        />
      </div>
    );
  };

  return (
    <div className="px-4 pb-28 sm:px-6 md:pb-12 lg:px-8">
      <h1 className="large-title pt-3">我的</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">学习概览 · 源码与备份 · 学习设置 · 弹性计划 · 统计</p>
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
          {numberField("每日新词", "dailyNew", "45 分钟约 12 个，宁可慢而不断", <BookOpen size={17} />, "bg-[#007aff]")}
          <div className="hairline-t ml-[58px]" aria-hidden="true" />
          {numberField("每日分钟", "dailyMinutes", `扣除词块/句型后建议新词约 ${suggestedNew} 个`, <Clock size={17} />, "bg-[#ff9500]")}
          <div className="hairline-t ml-[58px]" aria-hidden="true" />
          {numberField("每组复习数（复习上限）", "reviewCap", "单次复习最多取多少个到期词，保存后下一组立即生效", <History size={17} />, "bg-[#34c759]")}
          <div className="hairline-t ml-[58px]" aria-hidden="true" />
          {numberField("每日词块", "chunkDaily", "每日目标条数，队列扣今日已练；设为 0 只练到期", <Layers size={17} />, "bg-[#af52de]")}
          <div className="hairline-t ml-[58px]" aria-hidden="true" />
          {numberField("每日句型", "patternDaily", "每日目标条数，队列扣今日已练（到期优先，新学搭配:语法约 2:1）；设为 0 只练到期", <Split size={17} />, "bg-[#ff2d55]")}
        </div>
        <div className="mt-4 space-y-5 rounded-[16px] bg-[var(--surface)] p-4">
          <div className="text-[13px] leading-relaxed text-[var(--dim)]">
            <p>
              负荷估算：新词 {form.dailyNew} 个（约 2.75 分钟/个，{load.newMinutes} 分钟）+ 词块{" "}
              {form.chunkDaily} 条（约 1.5 分钟/条）+ 句型 {form.patternDaily} 条（约 2
              分钟/条，词块/句型共 {load.chunkPatternMinutes} 分钟）+ 今日到期复习 {dueToday} 项（约
              0.75 分钟/项，{load.reviewMinutes} 分钟）≈ {load.estimatedMinutes}{" "}
              分钟/天，你设的每日分钟是 {form.dailyMinutes} 分钟。参考节奏 12/3/2
              加少量到期复习约 45 分钟。
            </p>
            {(load.overloaded || load.underloaded) && (
              <p className="mt-1.5 rounded-[12px] bg-[var(--amber-soft)] px-3 py-2 font-medium text-[var(--amber)]">
                {load.overloaded
                  ? `负荷提醒：估算 ${load.estimatedMinutes} 分钟超过每日 ${form.dailyMinutes} 分钟。若词块/句型保持现量、只降新词，建议约 ${suggestedNew} 个；参考节奏新词 12 · 词块 3 · 句型 2 加少量到期复习约 45 分钟，可在下方弹性计划一键对齐，也可以忽略。设置不会自动改，你确认后再保存。`
                  : `负荷提醒：估算 ${load.estimatedMinutes} 分钟低于每日 ${form.dailyMinutes} 分钟；想用满时间可把每日新词提到约 ${suggestedNew} 个。`}
              </p>
            )}
            {form.dailyNew !== suggestedNew && (
              <button
                type="button"
                onClick={() => {
                  setForm((f) => ({ ...f, dailyNew: suggestedNew }));
                  setRaw((r) => ({ ...r, dailyNew: String(suggestedNew) }));
                }}
                className="mt-1 min-h-11 text-[15px] font-medium text-[var(--accent)]"
              >
                把每日新词填为建议值 {suggestedNew}（改表单，保存后生效）›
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
              切换立即生效并保存：学新词、复习、词块与详情卡面高亮主攻一侧，例句与搭配朗读用主攻口音；另一口音的音标和发音按钮仍在卡面上，可点按对比。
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
                按主攻口音的音标把单词拆成音节：词头分色、字母块对音素、点按逐音节拼读。复习卡展开释义后才显示，不剧透回忆。切换立即生效并保存；开关只在「我的」这里，卡面不设开关。
              </p>
            </div>
            <Switch
              checked={form.phonicsEnabled}
              label="自然拼读拆分开关"
              onChange={choosePhonics}
            />
          </div>
          <div>
            <p className="text-[15px] font-medium">起始层（新词从这一层往上排）</p>
            <div className="mt-2 grid grid-cols-6 gap-[2px] rounded-[10px] bg-[var(--fill)] p-[2px]">
              {CEFR.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={form.startCefr === c}
                  onClick={() => setForm((f) => ({ ...f, startCefr: c }))}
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
            <p className="text-[15px] font-medium">目标画像（影响同层内主题排序）</p>
            <div className="mt-2 grid grid-cols-5 gap-[2px] rounded-[10px] bg-[var(--fill)] p-[2px]">
              {GOALS.map((g) => (
                <button
                  key={g}
                  type="button"
                  aria-pressed={form.goalProfile === g}
                  onClick={() => setForm((f) => ({ ...f, goalProfile: g }))}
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
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
              备考偏教育/科学/思维，职场偏工作/经济/科技，口语偏日常/情感/旅行，学术偏科学/教育/政府。
            </p>
          </div>
          <button
            type="button"
            disabled={save.isPending || hasFieldErrors}
            onClick={() => save.mutate()}
            className="min-h-12 w-full rounded-[14px] bg-[var(--accent)] py-3 text-[17px] font-semibold text-[var(--on-accent)] disabled:opacity-50"
          >
            {save.isPending ? "保存中…" : hasFieldErrors ? "先修正标红的设置" : "保存设置"}
          </button>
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
              <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
                只算到期正式抽查，不含首学、同组再现巩固、手动流转与测验。通过 = 抽查时评「记得/秒懂」留在熟词本；评「模糊/忘了」移回生词本按 3–5 / 1–3
                天重排。30 天抽查通过率偏低说明「记得」评得偏乐观，可据此回调间隔。
              </p>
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
              <p className="mt-1.5 text-xs text-[var(--dim)]">
                新词/复习/词块/句型按条目去重，同组再现巩固不重复计；测验按题数。
              </p>
            </div>
          </div>

          <div className="mt-7 md:mt-0">
            <SectionTitle>未来 7 天到期预测</SectionTitle>
            <div className="grid grid-cols-7 gap-1.5">
              {stats.data.forecast7.map((d, i) => (
                <div key={d.date} className="rounded-[14px] bg-[var(--surface)] p-2.5 text-center">
                  <p className="text-lg font-bold">{d.due}</p>
                  <p className="text-[11px] text-[var(--dim)]">
                    {i === 0 ? "今天" : d.date.slice(5)}
                  </p>
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
              今天一列含逾期与今天到期，与今日到期同一口径。复习量涨太快时，先减每日新词，不要欠复习账——调度原则是复习优先。
            </p>
          </div>

        </>
      )}

      <LegacyAndExport onNotice={setNotice} />

      <div className="mt-8 rounded-[16px] bg-[var(--surface)] p-4 md:mt-0">
        <p className="flex items-center gap-1.5 font-semibold">
          <Flame size={16} className="text-[var(--danger-fill)]" fill="currentColor" /> 危险区
        </p>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          清空全部学习进度、日志与诊断记录，词库和设置保留。此操作不可恢复。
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
