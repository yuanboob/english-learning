import { ChevronLeft, Volume2 } from "lucide-react";
import {
useCallback,
useEffect,
useRef,
useState,
useSyncExternalStore,
type ReactNode,
} from "react";
import { api, type ApiResponse } from "./api";

export type Home = ApiResponse<typeof api, "getHome">;
export type Settings = Home["settings"];
export type StudyItem = ApiResponse<typeof api, "getStudyQueue">["items"][number];
export type Word = StudyItem["word"];
export type ChunkItem = ApiResponse<typeof api, "getChunkQueue">["items"][number];
export type Chunk = ChunkItem["chunk"];
export type PatternItem = ApiResponse<typeof api, "getPatternQueue">["items"][number];
export type SentencePattern = PatternItem["pattern"];
export type Progress = NonNullable<StudyItem["progress"]>;
export type QuizQuestion = ApiResponse<typeof api, "getQuiz">["questions"][number];
export type Stats = ApiResponse<typeof api, "getStats">;
export type Grade = "again" | "hard" | "good" | "easy";

export function tzOffsetMinutes(): number {
  return new Date().getTimezoneOffset();
}

export function todayLocal(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/**
 * Daily load estimate, calibrated so the 180-day reference rhythm
 * （新词 12 · 词块 3 · 句型 2) plus a typical due-review queue lands at
 * ≈45 minutes: new word ≈2.75 min, chunk ≈1.5, pattern ≈2, due check
 * ≈0.75 each. 12/3/2 alone ≈42 min; with ~4 due checks ≈45.
 * Used only to warn when settings drift apart — never to change them.
 */
export const LOAD_MINUTES = { newWord: 2.75, chunk: 1.5, pattern: 2, review: 0.75 };
export function loadEstimate(
  settings: {
    dailyNew: number;
    dailyMinutes: number;
    chunkDaily: number;
    patternDaily: number;
  },
  dueCount = 0,
) {
  const newMinutes = settings.dailyNew * LOAD_MINUTES.newWord;
  const chunkPatternMinutes =
    settings.chunkDaily * LOAD_MINUTES.chunk +
    settings.patternDaily * LOAD_MINUTES.pattern;
  const reviewMinutes = dueCount * LOAD_MINUTES.review;
  const estimatedMinutes = Math.round(newMinutes + chunkPatternMinutes + reviewMinutes);
  const suggestedNew = Math.max(
    1,
    Math.round(
      (settings.dailyMinutes - chunkPatternMinutes - reviewMinutes) /
        LOAD_MINUTES.newWord,
    ),
  );
  const overloaded = estimatedMinutes > settings.dailyMinutes * 1.15;
  const underloaded =
    settings.dailyMinutes >= 30 &&
    estimatedMinutes < settings.dailyMinutes * 0.65 &&
    settings.dailyNew < suggestedNew;
  return {
    estimatedMinutes,
    suggestedNew,
    overloaded,
    underloaded,
    newMinutes: Math.round(newMinutes),
    chunkPatternMinutes: Math.round(chunkPatternMinutes),
    reviewMinutes: Math.round(reviewMinutes),
    dueCount,
  };
}

/**
 * Recall timer: accumulates only while the card is visible and not
 * covered by a detail overlay (`paused`). Backgrounding the app or
 * opening a linked detail never counts toward fast/slow; sentence
 * typing happens after `lock()` and is never counted.
 */
export function useRecallTimer(paused: boolean) {
  const accumulatedRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);
  const lockedRef = useRef<number | null>(null);
  const [lockedMs, setLockedMs] = useState<number | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const running = useCallback(
    () =>
      lockedRef.current === null &&
      !pausedRef.current &&
      (typeof document === "undefined" || document.visibilityState === "visible"),
    [],
  );
  const settle = useCallback(() => {
    if (startedAtRef.current !== null) {
      accumulatedRef.current += Date.now() - startedAtRef.current;
      startedAtRef.current = null;
    }
  }, []);
  const resume = useCallback(() => {
    if (running() && startedAtRef.current === null) {
      startedAtRef.current = Date.now();
    }
  }, [running]);

  useEffect(() => {
    if (paused) settle();
    else resume();
  }, [paused, settle, resume]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible") resume();
      else settle();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [resume, settle]);

  const reset = useCallback(() => {
    accumulatedRef.current = 0;
    lockedRef.current = null;
    setLockedMs(null);
    startedAtRef.current = null;
    resume();
  }, [resume]);
  const lock = useCallback(() => {
    if (lockedRef.current !== null) return lockedRef.current;
    settle();
    lockedRef.current = Math.round(accumulatedRef.current);
    setLockedMs(lockedRef.current);
    return lockedRef.current;
  }, [settle]);
  return { lockedMs, reset, lock };
}

export const TOPIC_LABELS: Record<string, string> = {
  daily: "日常",
  society: "社会",
  thinking: "思维",
  nature: "自然",
  health: "健康",
  emotion: "情感",
  work: "工作",
  economy: "经济",
  government: "政府",
  science: "科学",
  education: "教育",
  travel: "旅行",
  technology: "科技",
  arts: "艺术",
  city: "城市",
  sport: "运动",
  media: "媒体",
  environment: "环境",
  history: "历史",
};

export const STATUS_LABELS: Record<string, string> = {
  new: "未学",
  learning: "学习中",
  review: "复习中",
  mastered: "熟词·已确认",
  known: "熟词·已确认",
};

export const CONFIDENCE_LABELS: Record<string, string> = {
  low: "置信低 0–30%",
  midLow: "置信中低 40–60%",
  midHigh: "置信中高 70–85%",
  high: "置信高 90–100%",
};

export const CONFIDENCE_SHORT: Record<string, string> = {
  low: "置信低",
  midLow: "置信中低",
  midHigh: "置信中高",
  high: "置信高",
};

/**
 * The four bottom grades, left to right in one row, all two characters:
 * 忘了（粉）· 模糊（黄）· 记得（蓝）· 秒懂（绿）.
 * The same pastel colors fill the 生/熟 marks, so button and mark agree.
 */
export const QUADRANT_META: {
  grade: Grade;
  label: string;
  book: string;
  confidence: string;
  tileCls: string;
  markCls: string;
}[] = [
  {
    grade: "again",
    label: "忘了",
    book: "生词本",
    confidence: "low",
    tileCls: "quad-again",
    markCls: "mark-again",
  },
  {
    grade: "hard",
    label: "模糊",
    book: "生词本",
    confidence: "midLow",
    tileCls: "quad-hard",
    markCls: "mark-hard",
  },
  {
    grade: "good",
    label: "记得",
    book: "熟词本",
    confidence: "midHigh",
    tileCls: "quad-good",
    markCls: "mark-good",
  },
  {
    grade: "easy",
    label: "秒懂",
    book: "熟词本",
    confidence: "high",
    tileCls: "quad-easy",
    markCls: "mark-easy",
  },
];

/** Confidence tier -> the two-character grade that stamps it. */
export const GRADE_LABEL_BY_CONFIDENCE: Record<string, string> = {
  low: "忘了",
  midLow: "模糊",
  midHigh: "记得",
  high: "秒懂",
};

/** Stored confidence, or the same derivation the server uses for legacy rows. */
export function effectiveConfidence(
  familiarity?: string | null,
  confidence?: string | null,
  status?: string,
): string | null {
  if (confidence) return confidence;
  if (familiarity === "new") return status === "learning" ? "low" : "midLow";
  if (familiarity === "known")
    return status === "mastered" || status === "known" ? "high" : "midHigh";
  return null;
}

function dueShortLabel(dueAt?: string | null): string {
  if (!dueAt) return "";
  const d = new Date(dueAt);
  const days = Math.round((d.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
  const date = `${d.getMonth() + 1}/${d.getDate()}`;
  return days <= 0 ? `${date} 已到期` : `${date} 抽查`;
}

/**
 * 生 / 熟 state marks (pure indicator, never a button). The marked side is
 * filled with its grade color — pink/yellow for 生词本 （忘了/模糊）,
 * blue/green for 熟词本 （记得/秒懂） — the other side stays pale;
 * unmarked items show both pale.
 */
export function FamiliarityMarks({
  familiarity,
  confidence,
  status,
  dueAt,
  legacySchedule = false,
  size = "md",
  caption = false,
}: {
  familiarity?: string | null;
  confidence?: string | null;
  status?: string;
  dueAt?: string | null;
  legacySchedule?: boolean;
  size?: "sm" | "md";
  caption?: boolean;
}) {
  const conf = effectiveConfidence(familiarity, confidence, status);
  const meta = QUADRANT_META.find((q) => q.confidence === conf);
  const box =
    size === "sm"
      ? "h-6 w-6 rounded-[8px] text-xs"
      : "h-8 w-8 rounded-[10px] text-[15px]";
  const pale =
    "bg-[var(--fill)] text-[var(--tertiary)]";
  const shengCls =
    familiarity === "new" && meta ? meta.markCls : pale;
  const shuCls =
    familiarity === "known" && meta ? meta.markCls : pale;
  const legacyNote = legacySchedule ? "，旧排期（新模型前的间隔，实际抽查日为准）" : "";
  const label = !familiarity
    ? dueAt
      ? `未标记生熟，${dueDateLabel(dueAt)}，到期仍进复习队列${legacyNote}`
      : "未标记生熟"
    : `${familiarity === "new" ? "生词本" : "熟词本"}${meta ? `，评为${meta.label}` : ""}，${conf ? CONFIDENCE_LABELS[conf] : ""}${dueAt ? `，${dueDateLabel(dueAt)}` : ""}${legacyNote}`;
  // Unmarked normally needs no caption, but an item removed from its
  // book keeps its scheduled check — that date must stay visible.
  const captionText = !familiarity
    ? dueAt
      ? `未标记 · ${legacySchedule ? "旧排期 · " : ""}${dueShortLabel(dueAt)}`
      : ""
    : [
        legacySchedule ? "旧排期" : "",
        conf ? CONFIDENCE_SHORT[conf] : "",
        dueShortLabel(dueAt),
      ]
        .filter(Boolean)
        .join(" · ");
  return (
    <span
      role="img"
      aria-label={label}
      className="inline-flex shrink-0 flex-col items-end"
    >
      <span className="inline-flex gap-1.5" aria-hidden="true">
        <span
          className={`flex items-center justify-center font-bold leading-none ${box} ${shengCls}`}
        >
          生
        </span>
        <span
          className={`flex items-center justify-center font-bold leading-none ${box} ${shuCls}`}
        >
          熟
        </span>
      </span>
      {caption && captionText && (
        <span className="mt-1 whitespace-nowrap text-[11px] leading-tight text-[var(--dim)]">
          {captionText}
        </span>
      )}
    </span>
  );
}

export function dueDateLabel(dueAt?: string | null): string {
  if (!dueAt) return "";
  const d = new Date(dueAt);
  const days = Math.round((d.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
  const date = d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  return days <= 0 ? `${date}抽查（已到期）` : `${date}抽查（${days} 天后）`;
}

/**
 * List-row state: 生/熟 marks in grade colors + book, grade, confidence and
 * check date in text. Unmarked items render nothing here (cards show the
 * pale pair at the top right instead).
 */
export function BookBadge({
  familiarity,
  status,
  dueAt,
  confidence,
  legacySchedule = false,
}: {
  familiarity?: string | null;
  status?: string;
  dueAt?: string | null;
  confidence?: string | null;
  legacySchedule?: boolean;
}) {
  if (!familiarity) {
    if (!dueAt) return null;
    return (
      <span className="inline-flex max-w-full flex-wrap items-center gap-1.5">
        <FamiliarityMarks
          familiarity={null}
          dueAt={dueAt}
          legacySchedule={legacySchedule}
          size="sm"
        />
        <span className="text-xs font-medium leading-snug text-[var(--dim)]">
          未标记{legacySchedule ? " · 旧排期" : ""} · {dueDateLabel(dueAt)} · 到期仍进复习队列
        </span>
      </span>
    );
  }
  const conf = effectiveConfidence(familiarity, confidence, status);
  const confLabel = conf ? CONFIDENCE_LABELS[conf] : "";
  const due = dueDateLabel(dueAt);
  const suffix = [legacySchedule ? "旧排期" : "", confLabel, due]
    .filter(Boolean)
    .join(" · ");
  const gradeLabel = conf ? GRADE_LABEL_BY_CONFIDENCE[conf] : "";
  const bookLabel =
    familiarity === "new"
      ? `生词本${gradeLabel ? `·${gradeLabel}` : ""}`
      : `熟词本·${status === "mastered" || status === "known" ? "已确认" : "待确认"}${gradeLabel ? `·${gradeLabel}` : ""}`;
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1.5">
      <FamiliarityMarks
        familiarity={familiarity}
        confidence={confidence}
        status={status}
        dueAt={dueAt}
        legacySchedule={legacySchedule}
        size="sm"
      />
      <span className="text-xs font-medium leading-snug text-[var(--dim)]">
        {bookLabel}
        {suffix ? ` · ${suffix}` : ""}
      </span>
    </span>
  );
}

/** The learner's own saved sentence, echoed after reveal at a check. */
export function PreviousSentence({ sentence }: { sentence?: string | null }) {
  if (!sentence?.trim()) return null;
  return (
    <p className="headword mb-3 rounded-[16px] bg-[var(--accent-soft)] p-3.5 text-[15px] leading-relaxed">
      <span className="font-sans text-xs font-semibold text-[var(--accent)]">
        上次你的句子
      </span>
      <span className="mt-0.5 block">{sentence.trim()}</span>
    </p>
  );
}

export const DEPTH_LABELS: Record<string, string> = {
  D1: "D1 识别",
  D2: "D2 理解",
  D3: "D3 深学",
};

export type Accent = "en-GB" | "en-US";

export const ACCENT_META: { accent: Accent; short: string; label: string }[] = [
  { accent: "en-GB", short: "英", label: "英音" },
  { accent: "en-US", short: "美", label: "美音" },
];

/**
 * 主攻口音 (primary accent) — one global value, persisted in settings and
 * mirrored here so every card, example and collocation reads the same
 * accent without prop drilling. App syncs it from getHome; 「我的」 sets it
 * the moment the segmented control changes (before the save returns), so
 * highlighting flips instantly everywhere.
 */
let primaryAccent: Accent = "en-GB";
const accentListeners = new Set<() => void>();

export function setPrimaryAccent(next: string | null | undefined) {
  if (next !== "en-GB" && next !== "en-US") return;
  if (next === primaryAccent) return;
  primaryAccent = next;
  accentListeners.forEach((fn) => fn());
}

export function usePrimaryAccent(): Accent {
  return useSyncExternalStore(
    (onChange) => {
      accentListeners.add(onChange);
      return () => accentListeners.delete(onChange);
    },
    () => primaryAccent,
    () => primaryAccent,
  );
}

/**
 * 自然拼读拆分开关 — same pattern as the primary accent: persisted in
 * settings, mirrored here so every card flips together. App syncs it
 * from getHome; the card panel and 「我的」 set it optimistically.
 */
let phonicsEnabled = true;
const phonicsListeners = new Set<() => void>();

export function setPhonicsEnabled(next: boolean | null | undefined) {
  if (typeof next !== "boolean" || next === phonicsEnabled) return;
  phonicsEnabled = next;
  phonicsListeners.forEach((fn) => fn());
}

export function usePhonicsEnabled(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      phonicsListeners.add(onChange);
      return () => phonicsListeners.delete(onChange);
    },
    () => phonicsEnabled,
    () => phonicsEnabled,
  );
}

function pickVoice(lang: Accent): SpeechSynthesisVoice | undefined {
  const norm = (v: string) => v.replace("_", "-").toLowerCase();
  const voices = window.speechSynthesis.getVoices();
  return (
    voices.find((v) => norm(v.lang) === norm(lang)) ??
    voices.find((v) => norm(v.lang).startsWith(norm(lang))) ??
    voices.find((v) => norm(v.lang).startsWith("en"))
  );
}

export function speak(text: string, lang: Accent = primaryAccent, rate = 0.92) {
  if (!("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = lang;
  utter.rate = rate;
  const voice = pickVoice(lang);
  if (voice) utter.voice = voice;
  window.speechSynthesis.speak(utter);
}

/**
 * Speak a sequence back-to-back （逐音节拼读 → 整词）, calling onStart as
 * each part begins so the UI can highlight in sync. A later speak() or
 * speakQueue() cancels the rest of the sequence.
 */
export function speakQueue(
  parts: { text: string; rate?: number; onStart?: () => void }[],
  lang: Accent = primaryAccent,
  onDone?: () => void,
) {
  if (!("speechSynthesis" in window) || parts.length === 0) {
    onDone?.();
    return;
  }
  window.speechSynthesis.cancel();
  const voice = pickVoice(lang);
  parts.forEach((part, i) => {
    const utter = new SpeechSynthesisUtterance(part.text);
    utter.lang = lang;
    utter.rate = part.rate ?? 0.8;
    if (voice) utter.voice = voice;
    utter.onstart = () => part.onStart?.();
    if (i === parts.length - 1) {
      utter.onend = () => onDone?.();
      utter.onerror = () => onDone?.();
    }
    window.speechSynthesis.speak(utter);
  });
}

export function stopSpeaking() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}

/**
 * One accent side of the pronunciation row: 「英 /ˈælfəbet/ [🔊 英]」.
 * The primary （主攻） side is a tinted blue pill with heavier text; the
 * other side stays a quiet gray pill for comparison listening.
 */
function AccentSide({
  text,
  accent,
  ipa,
  primary,
  showIpa = true,
}: {
  text: string;
  accent: Accent;
  ipa?: string;
  primary: boolean;
  showIpa?: boolean;
}) {
  const meta = ACCENT_META.find((m) => m.accent === accent) ?? ACCENT_META[0]!;
  const canSpeak = "speechSynthesis" in window;
  return (
    <span className="inline-flex items-center gap-2">
      <span
        className={`text-[15px] leading-snug ${
          primary
            ? "font-semibold text-[var(--text)]"
            : "font-medium text-[var(--dim)]"
        }`}
      >
        {meta.short}
        {showIpa && ipa ? (
          <span className="ipa ml-1.5 font-normal">{ipa}</span>
        ) : null}
      </span>
      {canSpeak && (
        <button
          type="button"
          aria-label={`${meta.label}发音 ${text}${primary ? "（主攻口音）" : ""}`}
          onClick={() => speak(text, accent)}
          className={`inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full px-3.5 py-1.5 text-sm ${
            primary
              ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
              : "bg-[var(--fill)] font-medium text-[var(--dim)]"
          }`}
        >
          <Volume2 size={15} strokeWidth={2.2} /> {meta.short}
        </button>
      )}
    </span>
  );
}

/**
 * Dual-accent pronunciation row under the headword, per the reference:
 * 「英 /ipa/ [🔊 英]　美 /ipa/ [🔊 美]」 with the primary side highlighted.
 * Both IPAs show even when identical (the two accents still sound
 * different); when the dataset has only one IPA, that one shows once with
 * both speak buttons. Wraps to two lines on narrow screens instead of
 * truncating. `trailing` (e.g. the CEFR badge) sits at the row's end.
 */
export function PronunciationRow({
  text,
  ipaUk,
  ipaUs,
  trailing,
}: {
  text: string;
  ipaUk?: string;
  ipaUs?: string;
  trailing?: ReactNode;
}) {
  const primary = usePrimaryAccent();
  const uk = ipaUk?.trim() ?? "";
  const us = ipaUs?.trim() ?? "";
  const singleIpa = !uk || !us ? uk || us : "";
  if (!uk && !us) {
    // No source IPA （句型：搭配/语法均无源音标）: never invent one — just the two
    // speak pills, primary accent highlighted.
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <SpeakButtons text={text} />
        {trailing && <span className="ml-auto shrink-0">{trailing}</span>}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {singleIpa ? (
        <>
          <span className="ipa text-[15px] text-[var(--dim)]">{singleIpa}</span>
          <AccentSide
            text={text}
            accent="en-GB"
            primary={primary === "en-GB"}
            showIpa={false}
          />
          <AccentSide
            text={text}
            accent="en-US"
            primary={primary === "en-US"}
            showIpa={false}
          />
        </>
      ) : (
        <>
          <AccentSide
            text={text}
            accent="en-GB"
            ipa={uk}
            primary={primary === "en-GB"}
          />
          <AccentSide
            text={text}
            accent="en-US"
            ipa={us}
            primary={primary === "en-US"}
          />
        </>
      )}
      {trailing && <span className="ml-auto shrink-0">{trailing}</span>}
    </div>
  );
}

/** Dual speak pills without IPA (primary highlighted), for compact spots. */
export function SpeakButtons({ text, small }: { text: string; small?: boolean }) {
  const primary = usePrimaryAccent();
  if (!("speechSynthesis" in window)) return null;
  return (
    <span className="inline-flex gap-1.5">
      {ACCENT_META.map(({ accent, short, label }) => (
        <button
          key={accent}
          type="button"
          aria-label={`${label}发音 ${text}${primary === accent ? "（主攻口音）" : ""}`}
          onClick={() => speak(text, accent)}
          className={`inline-flex min-h-11 items-center gap-1 rounded-full py-1 ${
            small ? "px-3 text-[13px]" : "px-3.5 text-sm"
          } ${
            primary === accent
              ? "bg-[var(--accent)] font-semibold text-[var(--on-accent)]"
              : "bg-[var(--fill)] font-medium text-[var(--dim)]"
          }`}
        >
          <Volume2 size={small ? 13 : 15} strokeWidth={2.2} /> {short}
        </button>
      ))}
    </span>
  );
}

/** Single pill pronunciation button in the primary accent. */
export function SpeakButton({ text }: { text: string }) {
  const primary = usePrimaryAccent();
  if (!("speechSynthesis" in window)) return null;
  const label = primary === "en-GB" ? "英音" : "美音";
  return (
    <button
      type="button"
      aria-label={`${label}发音 ${text}（主攻口音）`}
      onClick={() => speak(text, primary)}
      className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-sm font-semibold text-[var(--on-accent)]"
    >
      <Volume2 size={16} strokeWidth={2.2} /> 发音
    </button>
  );
}

export function Badge({ children, tone }: { children: ReactNode; tone?: "accent" | "danger" | "amber" }) {
  const styles =
    tone === "danger"
      ? "bg-[var(--danger-soft)] text-[var(--danger)]"
      : tone === "amber"
        ? "bg-[var(--amber-soft)] text-[var(--amber)]"
        : tone === "accent"
          ? "bg-[var(--accent-soft)] text-[var(--accent)]"
          : "bg-[var(--fill)] text-[var(--dim)]";
  return (
    <span className={`inline-flex max-w-full items-center whitespace-normal rounded-md px-1.5 py-0.5 text-left text-xs font-semibold leading-snug ${styles}`}>
      {children}
    </span>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-2 flex items-baseline justify-between px-0.5">
      <h2 className="text-xl font-bold tracking-tight">{children}</h2>
      {right}
    </div>
  );
}

function parseCollocations(raw: string): { en: string; zh: string }[] {
  return raw
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [en, zh] = part.split("｜");
      return { en: (en ?? part).trim(), zh: (zh ?? "").trim() };
    });
}

interface Sense {
  pos: string;
  text: string;
  definition: string;
}

/** meaningsZh / definitionEn are parallel "|"-separated, POS-prefixed. */
function parseSenses(word: Word): Sense[] {
  const defs = word.definitionEn.split("|").map((d) => d.trim());
  return word.meaningsZh
    .split("|")
    .map((part, i) => {
      const m = part.trim().match(/^([a-z]+\.?)\s+(.+)$/);
      return {
        pos: m ? (m[1] ?? "") : "",
        text: m ? (m[2] ?? part.trim()) : part.trim(),
        definition: defs[i] ?? "",
      };
    })
    .filter((sense) => sense.text);
}

/** Highlight the headword (and its common inflections) inside an example. */
function Highlighted({ text, word }: { text: string; word: string }) {
  const base = word.toLowerCase();
  const variants = new Set([
    base,
    `${base}s`,
    `${base}es`,
    `${base}ed`,
    `${base}ing`,
    `${base}d`,
  ]);
  if (base.endsWith("e")) {
    variants.add(`${base.slice(0, -1)}ing`);
    variants.add(`${base.slice(0, -1)}ed`);
  }
  if (base.endsWith("y")) {
    variants.add(`${base.slice(0, -1)}ies`);
    variants.add(`${base.slice(0, -1)}ied`);
  }
  const pattern = new RegExp(
    `\\b(${[...variants].sort((a, b) => b.length - a.length).join("|")})\\b`,
    "gi",
  );
  const parts = text.split(pattern);
  return (
    <>
      {parts.map((part, i) =>
        variants.has(part.toLowerCase()) ? (
          <strong key={i} className="font-bold text-[var(--danger-fill)]">
            {part}
          </strong>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

function ExampleBlock({
  en,
  zh,
  word,
  senseNo,
  showZh,
}: {
  en: string;
  zh: string;
  word?: string;
  senseNo?: number;
  showZh: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <p className="headword text-[16px] leading-[1.55] md:text-[17px]">
          {senseNo !== undefined && (
            <span className="mr-2 font-sans text-[13px] font-semibold text-[var(--tertiary)]">
              {senseNo + 1}
            </span>
          )}
          {word ? <Highlighted text={en} word={word} /> : en}
        </p>
        {showZh && <p className="mt-1 text-[15px] leading-relaxed text-[var(--dim)]">{zh}</p>}
      </div>
      <button
        type="button"
        aria-label={`朗读例句：${en}`}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]"
        onClick={() => speak(en)}
      >
        <Volume2 size={16} strokeWidth={2.2} />
      </button>
    </div>
  );
}

type WordTab = "collocations" | "family" | "synonyms" | "mnemonic" | "chunks";

/**
 * Word card body: numbered senses (POS tag + bold Chinese + italic English
 * definition), an example box (target word highlighted in red, translation
 * toggleable), then pill tabs （搭配 / 词族派生 / 近反义 / 方法助记 / 词块）
 * with the first tab open. Empty tabs never render. Depth is decided
 * automatically server-side and no longer changes the card layout.
 */
export function WordBody({
  word,
  onOpenWord,
  onOpenChunk,
  onOpenPattern,
}: {
  word: Word;
  depth?: string;
  showAll?: boolean;
  onOpenWord?: (id: number) => void;
  onOpenChunk?: (id: string) => void;
  onOpenPattern?: (id: string) => void;
}) {
  const senses = parseSenses(word);
  const collocations = parseCollocations(word.collocations);
  const [showZh, setShowZh] = useState(true);
  const tabs: { key: WordTab; label: string }[] = [
    ...(collocations.length ? [{ key: "collocations" as const, label: "搭配" }] : []),
    ...(word.familyWords.length || word.wordFamily
      ? [{ key: "family" as const, label: "词族派生" }]
      : []),
    ...(word.synonyms || word.antonyms
      ? [{ key: "synonyms" as const, label: "近反义" }]
      : []),
    ...(word.methodNote || word.tipZh
      ? [{ key: "mnemonic" as const, label: "方法助记" }]
      : []),
    ...(word.relatedChunks.length || word.relatedPatterns.length
      ? [
          {
            key: "chunks" as const,
            label: `搭配/句型 ${word.relatedChunks.length + word.relatedPatterns.length}`,
          },
        ]
      : []),
  ];
  const [tab, setTab] = useState<WordTab | null>(tabs[0]?.key ?? null);
  useEffect(() => {
    setShowZh(true);
    setTab(tabs[0]?.key ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [word.id]);

  const tabContent = (key: WordTab) => {
    if (key === "collocations") {
      return (
        <ul className="divide-y-[0.5px] divide-[var(--border)]">
          {collocations.map((c, i) => (
            <li key={i} className="flex min-h-12 items-center gap-3 py-2.5">
              <p className="min-w-0 flex-1 text-[16px]">
                <span className="headword font-semibold">
                  <Highlighted text={c.en} word={word.word} />
                </span>
                {c.zh && <span className="ml-3 text-[15px] text-[var(--dim)]">{c.zh}</span>}
              </p>
              <button
                type="button"
                aria-label={`朗读搭配 ${c.en}`}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]"
                onClick={() => speak(c.en)}
              >
                <Volume2 size={16} strokeWidth={2.2} />
              </button>
            </li>
          ))}
        </ul>
      );
    }
    if (key === "family") {
      return (
        <div>
          <ul className="divide-y-[0.5px] divide-[var(--border)]">
            <li className="flex items-center gap-2 py-2">
              <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
              <span className="headword text-[16px] font-bold">{word.word}</span>
              <span className="min-w-0 flex-1 truncate text-sm text-[var(--dim)]">
                {word.meaningsZh}
              </span>
              <Badge tone="accent">{word.cefr}</Badge>
            </li>
            {word.familyWords.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  disabled={!onOpenWord}
                  onClick={() => onOpenWord?.(f.id)}
                  aria-label={`查看派生词 ${f.word}`}
                  className="flex w-full items-center gap-2 py-2 text-left disabled:cursor-default"
                >
                  <span className="headword text-[16px] font-semibold">{f.word}</span>
                  {f.pos && <span className="text-sm text-[var(--dim)]">{f.pos}</span>}
                  <span className="min-w-0 flex-1 truncate text-sm text-[var(--dim)]">
                    {f.meaningsZh}
                  </span>
                  <Badge>{TOPIC_LABELS[f.topic] ?? f.topic}</Badge>
                  <Badge tone="accent">{f.cefr}</Badge>
                  <Badge>价值 {f.valueScore}</Badge>
                </button>
              </li>
            ))}
          </ul>
          {word.familyWords.length === 0 && word.wordFamily && (
            <p className="headword py-2 text-[15px]">{word.wordFamily}</p>
          )}
        </div>
      );
    }
    if (key === "synonyms") {
      const chips = (
        label: string,
        raw: string,
        resolved: { id: number; word: string; cefr: string }[],
      ) =>
        raw ? (
          <div className="py-1.5">
            <span className="mr-2 text-xs font-semibold text-[var(--dim)]">{label}</span>
            <span className="inline-flex flex-wrap gap-1.5 align-middle">
              {raw
                .split(/[,;]/)
                .map((s) => s.trim())
                .filter(Boolean)
                .map((name) => {
                  const linked = resolved.find(
                    (r) => r.word.toLowerCase() === name.toLowerCase(),
                  );
                  return linked && onOpenWord ? (
                    <button
                      key={name}
                      type="button"
                      onClick={() => onOpenWord(linked.id)}
                      aria-label={`查看单词 ${name}`}
                      className="headword rounded-full bg-[var(--fill)] px-2.5 py-1 text-sm font-medium"
                    >
                      {name} <span className="text-xs text-[var(--dim)]">{linked.cefr}</span>
                    </button>
                  ) : (
                    <span
                      key={name}
                      className="headword rounded-full bg-[var(--fill)] px-2.5 py-1 text-sm"
                    >
                      {name}
                    </span>
                  );
                })}
            </span>
          </div>
        ) : null;
      return (
        <div>
          {chips("近义", word.synonyms, word.synonymsResolved)}
          {chips("反义", word.antonyms, word.antonymsResolved)}
        </div>
      );
    }
    if (key === "mnemonic") {
      return (
        <div className="mt-2 rounded-[16px] bg-[var(--accent-soft)] p-4">
          <p className="text-sm font-semibold text-[var(--accent)]">
            {word.methodPrimary}
            {word.methodSecondary && ` + ${word.methodSecondary}`}
          </p>
          {word.methodNote && (
            <p className="mt-1 text-[15px] leading-relaxed">{word.methodNote}</p>
          )}
          {word.tipZh && (
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">{word.tipZh}</p>
          )}
        </div>
      );
    }
    const patternGroupSection = (group: string) => {
      const items = word.relatedPatterns.filter((pat) => pat.group === group);
      if (items.length === 0) return null;
      return (
        <>
          <p className="pt-2 text-xs font-semibold tracking-wide text-[var(--dim)]">
            相关{group}
          </p>
          <ul className="divide-y-[0.5px] divide-[var(--border)]">
            {items.map((pat) => (
              <li key={pat.id}>
                <button
                  type="button"
                  disabled={!onOpenPattern}
                  onClick={() => onOpenPattern?.(pat.id)}
                  aria-label={`查看${group} ${pat.pattern}`}
                  className="w-full py-2.5 text-left disabled:cursor-default"
                >
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="headword text-[16px] font-semibold">
                      <PatternText pattern={pat.pattern} />
                    </span>
                    <Badge tone="accent">{group}</Badge>
                    <Badge>{pat.subcategory || pat.category}</Badge>
                    <Badge>{pat.cefr}</Badge>
                  </p>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">{pat.meaningsZh}</p>
                </button>
              </li>
            ))}
          </ul>
        </>
      );
    };
    return (
      <div>
        {patternGroupSection("搭配句型")}
        {patternGroupSection("语法句型")}
        {word.relatedChunks.length > 0 && (
          <>
            <p className="pt-3 text-xs font-semibold tracking-wide text-[var(--dim)]">
              相关词块
            </p>
            <ul className="divide-y-[0.5px] divide-[var(--border)]">
              {word.relatedChunks.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    disabled={!onOpenChunk}
                    onClick={() => onOpenChunk?.(c.id)}
                    aria-label={`查看词块 ${c.chunk}`}
                    className="w-full py-2.5 text-left disabled:cursor-default"
                  >
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="headword text-[16px] font-semibold">{c.chunk}</span>
                      {c.chunkType && <Badge tone="accent">{c.chunkType}</Badge>}
                      <Badge>{c.category}</Badge>
                      <Badge>{c.cefr}</Badge>
                    </p>
                    {c.pattern !== c.chunk && (
                      <p className="headword mt-0.5 text-sm text-[var(--amber)]">
                        <PatternText pattern={c.pattern} />
                      </p>
                    )}
                    <p className="text-sm text-[var(--dim)]">{c.meaningsZh}</p>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    );
  };

  return (
    <div>
      {/* Senses as an iOS grouped list: number, POS pill, hairline rows */}
      <div>
        {senses.map((sense, i) => (
          <div
            key={i}
            className={`flex items-start gap-3 py-3.5 ${i > 0 ? "hairline-t" : "pt-1"}`}
          >
            <span
              aria-hidden="true"
              className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--fill)] text-[13px] font-semibold text-[var(--dim)]"
            >
              {i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                {sense.pos && (
                  <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[13px] font-semibold italic leading-snug text-[var(--accent)]">
                    {sense.pos}
                  </span>
                )}
                <span className="text-[17px] font-semibold leading-relaxed">{sense.text}</span>
              </p>
              {sense.definition && (
                <p className="headword mt-1 text-[15px] italic leading-relaxed text-[var(--dim)]">
                  {sense.definition}
                </p>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Example + detail tabs: stacked on phone, two columns on large
          tablet where the card is wide enough for both. */}
      <div className="@3xl:grid @3xl:grid-cols-2 @3xl:items-start @3xl:gap-6">
      <div className="mt-4 rounded-[16px] bg-[var(--surface-alt)] p-4 @3xl:mt-5">
        <div className="mb-2 flex min-h-9 items-center justify-between gap-3">
          <p className="text-[13px] font-semibold uppercase tracking-wide text-[var(--dim)]">例句</p>
          <button
            type="button"
            aria-pressed={!showZh}
            aria-label={showZh ? "隐藏例句中文译文" : "显示例句中文译文"}
            onClick={() => setShowZh((v) => !v)}
            className="-mr-2 px-2 py-1.5 text-[15px] font-medium text-[var(--accent)]"
          >
            {showZh ? "隐藏译文" : "显示译文"}
          </button>
        </div>
        <div>
          <div className="py-2">
            <ExampleBlock
              en={word.example1En}
              zh={word.example1Zh}
              word={word.word}
              senseNo={0}
              showZh={showZh}
            />
          </div>
          {word.example2En && (
            <div className="hairline-t py-2">
              <ExampleBlock
                en={word.example2En}
                zh={word.example2Zh}
                word={word.word}
                senseNo={Math.min(1, senses.length - 1)}
                showZh={showZh}
              />
            </div>
          )}
        </div>
      </div>

      {tabs.length > 0 && (
        <div className="mt-5">
          <div
            className="flex flex-wrap gap-1 rounded-[14px] bg-[var(--fill)] p-1"
            role="tablist"
            aria-label="词条详情页签"
          >
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`min-h-11 flex-[1_1_28%] whitespace-nowrap rounded-[10px] px-3 py-1.5 text-[14px] ${
                  tab === t.key
                    ? "bg-[var(--segmented-selected)] font-semibold text-[var(--text)] shadow-[0_3px_8px_rgba(0,0,0,0.12),0_1px_1px_rgba(0,0,0,0.04)]"
                    : "font-medium text-[var(--dim)]"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {tab && <div className="mt-1.5">{tabContent(tab)}</div>}
        </div>
      )}
      </div>
    </div>
  );
}

export function ChunkBody({
  chunk,
  showAll,
  onOpenWord,
}: {
  chunk: Chunk;
  showAll?: boolean;
  onOpenWord?: (id: number) => void;
}) {
  const collocations = parseCollocations(chunk.collocations);
  return (
    <div className="grid gap-4 @xl:grid-cols-2 @xl:gap-5">
      <div className="@xl:col-span-2">
        {chunk.meaningsZh.split("|").map((sense, i) => (
          <p key={i} className="text-[17px] font-medium leading-relaxed">
            {sense.trim()}
          </p>
        ))}
        <p className="headword mt-1 text-sm italic leading-relaxed text-[var(--dim)]">
          {chunk.definitionEn}
        </p>
      </div>
      <div className="rounded-[16px] bg-[var(--amber-soft)] p-4">
        <p className="text-[13px] font-semibold uppercase tracking-wide text-[var(--amber)]">
          {chunk.chunkType === "社交套话" ? "常用说法" : "句型 Pattern"}
        </p>
        <p className="headword mt-1 text-[17px] font-semibold leading-relaxed">
          <PatternText pattern={chunk.pattern} />
        </p>
      </div>
      <div className="rounded-[16px] bg-[var(--surface-alt)] p-4">
        <p className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-[var(--dim)]">例句</p>
        <div className="py-2">
          <ExampleBlock en={chunk.example1En} zh={chunk.example1Zh} showZh />
        </div>
        {chunk.example2En && (
          <div className="hairline-t py-2">
            <ExampleBlock en={chunk.example2En} zh={chunk.example2Zh} showZh />
          </div>
        )}
      </div>
      {collocations.length > 0 && (
        <div className="@xl:col-span-2 hairline-t pt-3">
          <p className="mb-1.5 text-xs font-semibold tracking-wide text-[var(--dim)]">常见搭配</p>
          <ul className="space-y-1">
            {collocations.map((c, i) => (
              <li key={i} className="text-[15px]">
                <span className="headword font-medium">{c.en}</span>
                {c.zh && <span className="text-[var(--dim)]">　{c.zh}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(chunk.synonyms || chunk.antonyms) && (
        <div className="@xl:col-span-2 space-y-1 hairline-t pt-3 text-[15px]">
          {chunk.synonyms && (
            <p>
              <span className="text-xs font-semibold text-[var(--dim)]">近义　</span>
              <span className="headword">{chunk.synonyms}</span>
            </p>
          )}
          {chunk.antonyms && (
            <p>
              <span className="text-xs font-semibold text-[var(--dim)]">反义　</span>
              <span className="headword">{chunk.antonyms}</span>
            </p>
          )}
        </div>
      )}
      {showAll && chunk.tipZh && (
        <p className="hairline-t pt-3 text-sm leading-relaxed text-[var(--dim)] @xl:col-span-2">
          {chunk.tipZh}
        </p>
      )}
      {!showAll && chunk.tipZh && (
        <p className="text-sm leading-relaxed text-[var(--dim)] @xl:col-span-2">{chunk.tipZh}</p>
      )}
      {chunk.headWords.length > 0 && (
        <div className="@xl:col-span-2 hairline-t pt-3">
          <p className="mb-1.5 text-xs font-semibold tracking-wide text-[var(--dim)]">头词</p>
          <span className="flex flex-wrap gap-1.5">
            {chunk.headWords.map((h) => (
              <button
                key={h.id}
                type="button"
                disabled={!onOpenWord}
                onClick={() => onOpenWord?.(h.id)}
                aria-label={`查看头词 ${h.word}`}
                className="headword min-h-11 rounded-full bg-[var(--fill)] px-3 py-1.5 text-sm font-medium disabled:cursor-default"
              >
                {h.word} <span className="text-xs text-[var(--dim)]">{h.cefr}</span>
              </button>
            ))}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Pattern body （搭配句型 / 语法句型共用）: meaning, frame with slots,
 * examples, collocations （搭配组）, tip, head words.
 */
export function PatternBody({
  pattern,
  onOpenWord,
}: {
  pattern: SentencePattern;
  onOpenWord?: (id: number) => void;
}) {
  const collocations = parseCollocations(pattern.collocations);
  return (
    <div className="grid gap-4 @xl:grid-cols-2 @xl:gap-5">
      <div className="@xl:col-span-2">
        {pattern.meaningsZh.split("|").map((sense, i) => (
          <p key={i} className="text-[17px] font-medium leading-relaxed">
            {sense.trim()}
          </p>
        ))}
        <p className="headword mt-1 text-sm italic leading-relaxed text-[var(--dim)]">
          {pattern.definitionEn}
        </p>
      </div>
      <div className="rounded-[16px] bg-[var(--amber-soft)] p-4">
        <p className="text-[13px] font-semibold uppercase tracking-wide text-[var(--amber)]">
          {pattern.group === "搭配句型" ? "搭配框架 · 槽位填空" : "句型框架 · 槽位填空"}
        </p>
        <p className="headword mt-1 text-[17px] font-semibold leading-relaxed">
          <PatternText pattern={pattern.pattern} />
        </p>
        <span className="mt-2 block">
          <SlotChips pattern={pattern.pattern} />
        </span>
      </div>
      <div className="rounded-[16px] bg-[var(--surface-alt)] p-4">
        <p className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-[var(--dim)]">例句</p>
        <div className="py-2">
          <ExampleBlock en={pattern.example1En} zh={pattern.example1Zh} showZh />
        </div>
        {pattern.example2En && (
          <div className="hairline-t py-2">
            <ExampleBlock en={pattern.example2En} zh={pattern.example2Zh} showZh />
          </div>
        )}
      </div>
      {collocations.length > 0 && (
        <div className="@xl:col-span-2 hairline-t pt-3">
          <p className="mb-1.5 text-xs font-semibold tracking-wide text-[var(--dim)]">常见搭配</p>
          <ul className="space-y-1">
            {collocations.map((c, i) => (
              <li key={i} className="text-[15px]">
                <span className="headword font-medium">{c.en}</span>
                {c.zh && <span className="text-[var(--dim)]">　{c.zh}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {pattern.tipZh && (
        <p className="text-sm leading-relaxed text-[var(--dim)] @xl:col-span-2">
          {pattern.tipZh}
        </p>
      )}
      {pattern.headWords.length > 0 && (
        <div className="@xl:col-span-2 hairline-t pt-3">
          <p className="mb-1.5 text-xs font-semibold tracking-wide text-[var(--dim)]">头词</p>
          <span className="flex flex-wrap gap-1.5">
            {pattern.headWords.map((h) => (
              <button
                key={h.id}
                type="button"
                disabled={!onOpenWord}
                onClick={() => onOpenWord?.(h.id)}
                aria-label={`查看头词 ${h.word}`}
                className="headword min-h-11 rounded-full bg-[var(--fill)] px-3 py-1.5 text-sm font-medium disabled:cursor-default"
              >
                {h.word} <span className="text-xs text-[var(--dim)]">{h.cefr}</span>
              </button>
            ))}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Slot tokens inside a pattern frame: something / someone / doing / do /
 * adj. / ... / A / B / one's. Rendered as amber pills so the frame reads
 * as "fixed part + fill-in slots" at a glance.
 */
const SLOT_TOKEN_RE =
  /^(something|somebody|someone|doing|do|adj\.?|one's|oneself|A|B|\.\.\.|\+)$/i;

export function isSlotToken(token: string): boolean {
  return SLOT_TOKEN_RE.test(token);
}

export function patternSlots(pattern: string): string[] {
  const seen: string[] = [];
  for (const tok of pattern.split(/\s+/)) {
    const clean = tok.replace(/^[("']|[)"',.?!]+$/g, "");
    if (isSlotToken(clean) && !seen.includes(clean.toLowerCase()))
      seen.push(clean.toLowerCase());
  }
  return seen;
}

export const SLOT_HINTS: Record<string, string> = {
  something: "填某物/某事",
  somebody: "填某人",
  someone: "填某人",
  doing: "填动词-ing",
  do: "填动词原形",
  adj: "填形容词",
  "adj.": "填形容词",
  "...": "补全内容",
  a: "填 A 项",
  b: "填 B 项",
  "one's": "填 one's（某人的）",
  oneself: "填 oneself（自己）",
};

export function PatternText({
  pattern,
  className = "",
}: {
  pattern: string;
  className?: string;
}) {
  const parts = pattern.split(/(\s+)/);
  return (
    <span className={className}>
      {parts.map((part, i) => {
        const clean = part.replace(/^[("']|[)"',.?!]+$/g, "");
        if (part.trim() && isSlotToken(clean)) {
          const lead = part.slice(0, part.indexOf(clean));
          const tail = part.slice(part.indexOf(clean) + clean.length);
          return (
            <span key={i}>
              {lead}
              <span className="mx-0.5 inline-block rounded-[7px] bg-[var(--amber-soft)] px-1.5 py-px font-bold text-[var(--amber)]">
                {clean}
              </span>
              {tail}
            </span>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </span>
  );
}

/** Slot chips: what to fill into each slot of the frame. */
export function SlotChips({ pattern }: { pattern: string }) {
  const slots = patternSlots(pattern);
  if (slots.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1.5">
      {slots.map((slot) => (
        <span
          key={slot}
          className="rounded-full bg-[var(--amber-soft)] px-2.5 py-1 text-[13px] font-medium text-[var(--amber)]"
        >
          <span className="headword font-bold">{slot}</span>
          {SLOT_HINTS[slot] ? ` · ${SLOT_HINTS[slot]}` : ""}
        </span>
      ))}
    </span>
  );
}

export interface GradePreview {
  grade: string;
  label: string;
  fastLabel: string;
  slowLabel: string;
  intervalDays: number;
  fastIntervalDays: number;
  slowIntervalDays: number;
  confidence: string;
}

/** Exact preview for the locked pre-reveal reaction time (null = unmeasured). */
export function previewFor(
  previews: GradePreview[],
  grade: string,
  lockedResponseMs?: number | null,
): { label: string; intervalDays: number; confidence: string } | null {
  const preview = previews.find((p) => p.grade === grade);
  if (!preview) return null;
  if (lockedResponseMs != null && lockedResponseMs <= 6000)
    return { label: preview.fastLabel, intervalDays: preview.fastIntervalDays, confidence: preview.confidence };
  if (lockedResponseMs != null && lockedResponseMs >= 25000)
    return { label: preview.slowLabel, intervalDays: preview.slowIntervalDays, confidence: preview.confidence };
  return { label: preview.label, intervalDays: preview.intervalDays, confidence: preview.confidence };
}

/**
 * Bottom four-grade bar — the only grading/marking control. One row of
 * four equal pastel tiles, each a two-character label over the exact
 * interval （忘了 2天后 · 模糊 4天后 · 记得 30天后 · 秒懂 60天后）:
 * tapping grades, files the item into its book （生词本/熟词本）, stamps
 * the confidence tier and schedules the check in one action; there are
 * no separate 加入生词本 / 进熟词本 buttons. Book and confidence live in
 * the aria-label and the 生/熟 marks, keeping the tiles clean. The
 * interval is locked at reveal time (lockedResponseMs), so the days
 * shown are the days actually scheduled. The tile matching the current
 * state is ringed; on detail pages (manualMode) tapping the current
 * tier extends its schedule, and previews are the exact manual
 * transition days (upgrade never shortens, downgrade never postpones).
 * On tablet the row is
 * width-capped and centered.
 */
export function DecisionBar({
  previews,
  onGrade,
  disabled,
  lockedResponseMs,
  currentConfidence,
  currentDueAt,
  manualMode = false,
  requeueHint = true,
  hint,
}: {
  previews: GradePreview[];
  onGrade: (grade: Grade) => void;
  disabled?: boolean;
  lockedResponseMs?: number | null;
  currentConfidence?: string | null;
  currentDueAt?: string | null;
  manualMode?: boolean;
  requeueHint?: boolean;
  hint: string;
}) {
  return (
    <div className="mx-auto w-full md:max-w-[640px]">
      <div
        className="grid grid-cols-4 gap-2 sm:gap-2.5"
        role="group"
        aria-label="底部评分：忘了、模糊、记得、秒懂，点选即进对应本子并标记置信度"
      >
        {QUADRANT_META.map(({ grade, label, book, confidence, tileCls }) => {
          const preview = previewFor(previews, grade, lockedResponseMs);
          const interval = preview?.label ?? "";
          const intervalShort = interval.replace(/\s/g, "").replace("抽查", "");
          const isCurrent = currentConfidence === confidence;
          const isDisabled = disabled;
          const sub =
            manualMode && isCurrent ? `当前·${intervalShort}` : intervalShort;
          return (
            <button
              key={grade}
              type="button"
              disabled={isDisabled}
              aria-pressed={isCurrent}
              aria-label={
                manualMode && isCurrent
                  ? `${label}，当前状态，点选延排期至${interval}，进${book}，${CONFIDENCE_LABELS[confidence]}${currentDueAt ? `，现${dueDateLabel(currentDueAt)}` : ""}`
                  : `${label}，进${book}，${interval}，${CONFIDENCE_LABELS[confidence]}${grade === "again" && requeueHint && !manualMode ? "，本组内再现一次" : ""}`
              }
              onClick={() => onGrade(grade)}
              className={`flex h-[68px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-[16px] px-1 py-2 text-center active:scale-[0.97] active:brightness-[0.96] disabled:opacity-60 md:h-[76px] ${tileCls} ${
                isCurrent ? "quad-current" : ""
              }`}
            >
              <span className="whitespace-nowrap text-[17px] font-bold leading-tight md:text-[19px]">
                {label}
              </span>
              <span className="whitespace-nowrap text-[13px] font-medium leading-tight tabular-nums opacity-80">
                {sub}
              </span>
            </button>
          );
        })}
      </div>
      {hint && (
        <p className="mt-2 text-center text-xs leading-relaxed text-[var(--dim)]">{hint}</p>
      )}
    </div>
  );
}

export function ProgressBar({ value, total }: { value: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;
  return (
    <div
      className="h-[4px] w-full overflow-hidden rounded-full bg-[var(--fill-strong)]"
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className="h-full rounded-full bg-[var(--accent)] transition-all"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="rounded-[20px] bg-[var(--surface)] p-6 text-center">
      <p className="font-semibold">{title}</p>
      {hint && <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{hint}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Loading({ text = "加载中…" }: { text?: string }) {
  return (
    <div className="flex flex-col items-center gap-3 py-16" role="status" aria-label={text}>
      <span className="ios-spinner" aria-hidden="true" />
      <p className="text-sm text-[var(--dim)]">{text}</p>
    </div>
  );
}

/**
 * iOS navigation bar: plain blue back chevron on the left, centered
 * semibold title, optional right-side content (count / action).
 */
export function NavHeader({
  title,
  backLabel,
  onBack,
  right,
}: {
  title: string;
  backLabel: string;
  onBack: () => void;
  right?: ReactNode;
}) {
  return (
    <div className="material hairline-b sticky top-0 z-20 -mx-4 px-4 pt-safe sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
      <div className="relative flex min-h-[52px] items-center">
        <button
          type="button"
          aria-label={backLabel}
          onClick={onBack}
          className="-ml-2 inline-flex min-h-12 items-center gap-0.5 px-1 py-1 text-[17px] text-[var(--accent)]"
        >
          <ChevronLeft size={24} strokeWidth={2.2} className="-mr-1" />
          返回
        </button>
        <p className="pointer-events-none absolute inset-x-20 truncate text-center text-[17px] font-semibold">
          {title}
        </p>
        {right && (
          <span className="ml-auto flex items-center text-[15px] tabular-nums text-[var(--dim)]">
            {right}
          </span>
        )}
      </div>
    </div>
  );
}

/** iOS switch (role=switch) for boolean settings. */
export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="ios-switch"
    />
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="rounded-[20px] bg-[var(--surface)] p-6 text-center">
      <p className="font-semibold text-[var(--danger)]">加载失败</p>
      <p className="mt-1 text-sm text-[var(--dim)]">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 rounded-[14px] bg-[var(--accent)] px-5 py-2.5 font-semibold text-[var(--on-accent)]"
      >
        重试
      </button>
    </div>
  );
}
