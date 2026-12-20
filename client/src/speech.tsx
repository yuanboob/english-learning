// 发音域（地基拆分自 shared.tsx）：主攻口音、拼读开关、TTS 与发音行组件。
import { Volume2 } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";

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
  // 部分 WebView 的 speechSynthesis 存在但调用会抛错；朗读失败绝不能
  // 拖垮页面（自动朗读在 effect 里触发，抛错会整页白屏）。
  try {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang;
    utter.rate = rate;
    const voice = pickVoice(lang);
    if (voice) utter.voice = voice;
    window.speechSynthesis.speak(utter);
  } catch {
    // 无声降级
  }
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
  try {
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
  } catch {
    onDone?.();
  }
}

export function speechSupported(): boolean {
  try {
    return "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  } catch {
    return false;
  }
}

export interface SpeechPart {
  text: string;
  /** BCP-47 lang; English uses the primary accent when omitted. */
  lang?: string;
  rate?: number;
  /** Silence after this part before the next one starts. */
  pauseAfterMs?: number;
  /** UI label for the part now playing （单词/释义/例句…）. */
  label?: string;
}

/**
 * Sequential speech player for 随身听/听写： plays parts one by one with
 * pauses, reporting each part as it starts. Returns a cancel function.
 * Every failure path still advances the queue — no TTS, a throwing
 * WebView, or an utterance whose onend never fires (a known Chrome
 * bug) falls back to a timed silent walk-through, so the caller's
 * state machine can never wedge and the page can never white-screen.
 */
export function speakSequence(
  parts: SpeechPart[],
  opts: {
    onPart?: (index: number, part: SpeechPart) => void;
    onDone?: () => void;
  } = {},
): () => void {
  let cancelled = false;
  let timer: number | null = null;
  const clearTimer = () => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };
  const cancel = () => {
    cancelled = true;
    clearTimer();
    stopSpeaking();
  };
  const queue = parts.filter((p) => p.text.trim());
  if (queue.length === 0) {
    timer = window.setTimeout(() => {
      if (!cancelled) opts.onDone?.();
    }, 60);
    return cancel;
  }
  const estimateMs = (part: SpeechPart) => {
    const rate = part.rate ?? 0.92;
    const perChar = part.lang?.startsWith("zh") ? 260 : 95;
    return Math.min(20000, Math.max(700, (part.text.length * perChar) / rate + 500));
  };
  const playFrom = (index: number) => {
    if (cancelled) return;
    if (index >= queue.length) {
      opts.onDone?.();
      return;
    }
    const part = queue[index] as SpeechPart;
    opts.onPart?.(index, part);
    const advance = () => {
      if (cancelled) return;
      clearTimer();
      const pause = part.pauseAfterMs ?? 350;
      timer = window.setTimeout(() => playFrom(index + 1), pause);
    };
    if (!speechSupported()) {
      // 静默走位：按估算时长推进，界面明示无语音合成。
      timer = window.setTimeout(advance, Math.min(estimateMs(part), 2600));
      return;
    }
    try {
      const lang = part.lang ?? primaryAccent;
      const utter = new SpeechSynthesisUtterance(part.text);
      utter.lang = lang;
      utter.rate = part.rate ?? 0.92;
      const voice = lang.startsWith("zh")
        ? window.speechSynthesis
            .getVoices()
            .find((v) => v.lang.replace("_", "-").toLowerCase().startsWith("zh"))
        : pickVoice(lang as Accent);
      if (voice) utter.voice = voice;
      let settled = false;
      const settle = () => {
        if (settled || cancelled) return;
        settled = true;
        advance();
      };
      utter.onend = settle;
      utter.onerror = settle;
      window.speechSynthesis.speak(utter);
      // Safety net: onend sometimes never fires; don't hang the queue.
      timer = window.setTimeout(() => {
        if (settled || cancelled) return;
        settled = true;
        stopSpeaking();
        advance();
      }, estimateMs(part) + 3500);
    } catch {
      timer = window.setTimeout(advance, Math.min(estimateMs(part), 2600));
    }
  };
  try {
    if (speechSupported()) window.speechSynthesis.cancel();
  } catch {
    // 忽略，playFrom 的守卫会兜底
  }
  playFrom(0);
  return cancel;
}

export function stopSpeaking() {
  try {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  } catch {
    // 忽略
  }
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

