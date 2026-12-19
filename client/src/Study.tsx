import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { WordPhonicsHeader } from "./Phonics";
import {
DecisionBar,
effectiveConfidence,
FamiliarityMarks,
EmptyState,
ErrorState,
Loading,
NavHeader,
PreviousSentence,
ProgressBar,
WordBody,
todayLocal,
useRecallTimer,
tzOffsetMinutes,
type Grade,
type StudyItem,
} from "./shared";

interface SessionEntry {
  item: StudyItem;
  requeues: number;
}

interface HistorySnapshot {
  logId: number;
  label: string;
  entries: SessionEntry[];
  index: number;
  results: Record<Grade, number>;
}


export function StudySession({
  mode,
  nonce,
  extraLimit,
  paused = false,
  onExit,
  onAgain,
  onOpenWord,
  onOpenChunk,
  onOpenPattern,
}: {
  mode: "new" | "review";
  nonce: number;
  extraLimit?: number;
  paused?: boolean;
  onExit: () => void;
  onAgain: (extra: boolean) => void;
  onOpenWord?: (id: number) => void;
  onOpenChunk?: (id: string) => void;
  onOpenPattern?: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const today = todayLocal();
  const queue = useQuery({
    queryKey: ["study", mode, nonce],
    queryFn: () =>
      // Review group size comes from settings.reviewCap on the server
      // （每组复习数） — no client-side cap, so changing it in 「我的」
      // takes effect on the next group.
      api.getStudyQueue({
        mode,
        localDate: today,
        tzOffsetMinutes: tzOffsetMinutes(),
        ...(mode === "new" && extraLimit ? { limit: extraLimit } : {}),
      }),
    staleTime: Infinity,
  });

  const [entries, setEntries] = useState<SessionEntry[] | null>(null);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(mode === "new");
  const [depth, setDepth] = useState<string>("D2");
  const [results, setResults] = useState<Record<Grade, number>>({
    again: 0,
    hard: 0,
    good: 0,
    easy: 0,
  });
  const [notice, setNotice] = useState("");
  const [sentence, setSentence] = useState("");
  const [history, setHistory] = useState<HistorySnapshot[]>([]);
  // Pre-reveal recall latency only: visible card time, locked when the
  // meaning is shown. Background/detail-overlay time and post-reveal
  // sentence typing never count. Preview and grading share this value.
  const timer = useRecallTimer(paused);
  const lockedResponseMs = timer.lockedMs;
  const pendingSnapshot = useRef<Omit<HistorySnapshot, "logId"> | null>(null);

  useEffect(() => {
    if (queue.data && entries === null) {
      const list = queue.data.items.map((item) => ({ item, requeues: 0 }));
      setEntries(list);
      const first = list[0];
      if (first) setDepth(first.item.suggestedDepth);
      timer.reset();
    }
  }, [queue.data, entries]);

  const current = entries?.[index];

  const advance = (next: SessionEntry[]) => {
    setEntries(next);
    const nextIndex = index + 1;
    setIndex(nextIndex);
    setSentence("");
    setRevealed(mode === "new");
    const upcoming = next[nextIndex];
    if (upcoming) setDepth(upcoming.item.suggestedDepth);
    timer.reset();
  };

  const grade = useMutation({
    mutationFn: (g: Grade) => {
      if (entries && current) {
        pendingSnapshot.current = {
          label: current.item.word.word,
          entries,
          index,
          results,
        };
      }
      return api.gradeWord({
        wordId: current?.item.word.id ?? 0,
        grade: g,
        mode: mode === "new" ? "learn" : "review",
        depth: depth as "D1" | "D2" | "D3",
        ...(lockedResponseMs != null ? { responseMs: lockedResponseMs } : {}),
        ...(sentence.trim() ? { sentence: sentence.trim() } : {}),
        ...(current && current.requeues > 0 ? { requeue: true } : {}),
        localDate: today,
        tzOffsetMinutes: tzOffsetMinutes(),
      });
    },
    onSuccess: async (data, g) => {
      if (!entries || !current) return;
      if (pendingSnapshot.current && data.logId > 0) {
        const snap = pendingSnapshot.current;
        setHistory((h) => [...h, { ...snap, logId: data.logId }]);
      }
      pendingSnapshot.current = null;
      setResults((r) => ({ ...r, [g]: r[g] + 1 }));
      let next = [...entries];
      if (g === "again" && current.requeues < 1) {
        // 本组再现一次作巩固；正式抽查仍按按钮写的 1–3 天。再现卡用评分后
        // 的新状态算预览（右上角生标记显示最新置信），保证与下一次实际到期一致。
        next.push({
          item: {
            ...current.item,
            progress: {
              ...data.progress,
              mySentence: sentence.trim() || current.item.progress?.mySentence || null,
            },
            gradePreviews: data.gradePreviews,
          },
          requeues: current.requeues + 1,
        });
      }
      if (g === "easy" && mode === "new") {
        // 秒懂不占学习名额：本组自动补一个新词保持长度。
        try {
          const refill = await api.getStudyQueue({ mode: "new", limit: 6, localDate: today, tzOffsetMinutes: tzOffsetMinutes() });
          const knownIds = new Set(next.map((e) => e.item.word.id));
          const extra = refill.items.find((item) => !knownIds.has(item.word.id));
          if (extra) next = [...next, { item: extra, requeues: 0 }];
        } catch {
          // 补位失败不影响已保存的评分
        }
      }
      advance(next);
      queryClient.invalidateQueries({ queryKey: ["home"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
      queryClient.invalidateQueries({ queryKey: ["library"] });
    },
    onError: (e) => setNotice(`评分保存失败：${e.message}`),
  });

  const undo = useMutation({
    mutationFn: (snap: HistorySnapshot) => api.undoGrade({ logId: snap.logId }),
    onSuccess: (_data, snap) => {
      setHistory((h) => h.slice(0, -1));
      setEntries(snap.entries);
      setIndex(snap.index);
      setResults(snap.results);
      setRevealed(true);
      const item = snap.entries[snap.index]?.item;
      if (item) setDepth(item.suggestedDepth);
      timer.reset();
      setNotice(`已撤销「${snap.label}」的上一步，可以重新选择。`);
      queryClient.invalidateQueries({ queryKey: ["home"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
      queryClient.invalidateQueries({ queryKey: ["library"] });
    },
    onError: (e) => setNotice(`撤销失败：${e.message}`),
  });

  const lastHistory = history[history.length - 1];
  const undoButton = lastHistory ? (
    <button
      type="button"
      disabled={undo.isPending}
      onClick={() => undo.mutate(lastHistory)}
      aria-label={`撤销上一步（${lastHistory.label}）`}
      className="inline-flex min-h-12 items-center gap-1 px-1 text-[15px] font-medium text-[var(--accent)] disabled:opacity-50"
    >
      <Undo2 size={16} /> 撤销
    </button>
  ) : null;

  const header = (
    <NavHeader
      title={mode === "new" ? "学新词" : "复习"}
      backLabel="退出学习"
      onBack={onExit}
      right={undoButton ?? undefined}
    />
  );

  if (queue.isPending || entries === null) {
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 sm:px-6 lg:max-w-[980px] lg:px-8">
        {header}
        <Loading text="正在按价值分排队列…" />
      </div>
    );
  }
  if (queue.error) {
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 sm:px-6 lg:max-w-[980px] lg:px-8">
        {header}
        <ErrorState message={queue.error.message} onRetry={() => queue.refetch()} />
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 sm:px-6 lg:max-w-[980px] lg:px-8">
        {header}
        <EmptyState
          title={mode === "review" ? "没有到期的复习" : "今日新词已学完"}
          hint={
            mode === "review"
              ? "到期词会出现在这里。先学一组新词，或去练词块。"
              : "已经达到今日新词目标。复习和词块更重要，也可以加学一组。"
          }
          action={
            <div className="flex justify-center gap-2">
              <button
                type="button"
                onClick={onExit}
                className="min-h-12 rounded-[14px] bg-[var(--fill)] px-5 py-3 font-semibold"
              >
                回到今日
              </button>
              {mode === "new" && (
                <button
                  type="button"
                  onClick={() => onAgain(true)}
                  className="min-h-12 rounded-[14px] bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--on-accent)]"
                >
                  加学一组
                </button>
              )}
            </div>
          }
        />
      </div>
    );
  }

  if (!current) {
    const done = results.again + results.hard + results.good + results.easy;
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 sm:px-6 lg:max-w-[980px] lg:px-8">
        {header}
        <div className="rounded-[20px] bg-[var(--surface)] p-6 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--green-fill)] text-white">
            <Check size={28} />
          </span>
          <p className="mt-3 text-lg font-semibold">
            {mode === "new" ? "这一组新词学完了" : "这一组复习清完了"}
          </p>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            共评分 {done} 次 · 忘了 {results.again} · 模糊 {results.hard} · 记得 {results.good} ·
            秒懂 {results.easy}
          </p>
          <p className="mt-2 text-sm text-[var(--dim)]">
            下一次复习时间已按你的评分排好，到期会出现在「今日」。
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={onExit}
              className="min-h-12 rounded-[14px] bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--on-accent)]"
            >
              回到今日
            </button>
            <button
              type="button"
              onClick={() => onAgain(mode === "new")}
              className="min-h-12 rounded-[14px] bg-[var(--fill)] px-5 py-3 font-semibold"
            >
              再来一组
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { word } = current.item;
  const busy = grade.isPending;

  return (
    <div className="mx-auto w-full max-w-[720px] px-4 sm:px-6 lg:max-w-[980px] lg:px-8 pb-6 md:pb-10">
      {header}
      <div className="flex items-center gap-3 pt-3" aria-label={`本组进度 ${Math.min(index + 1, entries.length)} / ${entries.length}`}>
        <span className="shrink-0 text-[13px] font-medium tabular-nums text-[var(--dim)]">
          本组 {Math.min(index + 1, entries.length)} / {entries.length}
        </span>
        <div className="flex-1">
          <ProgressBar value={index} total={entries.length} />
        </div>
      </div>
      {notice && (
        <p role="alert" className="mt-3 rounded-[16px] bg-[var(--danger-soft)] p-3.5 text-sm leading-relaxed text-[var(--danger)]">
          {notice}
        </p>
      )}

      <article className="@container mt-3 rounded-[20px] bg-[var(--surface)] p-5 md:p-8">
        <WordPhonicsHeader
          word={word.word}
          ipaUk={word.ipaUk}
          ipaUs={word.ipaUs}
          phonics={word.phonics}
          cefr={word.cefr}
          revealed={revealed}
          marks={
            <FamiliarityMarks
              familiarity={current.item.progress?.familiarity}
              confidence={current.item.progress?.confidence}
              status={current.item.progress?.status}
              dueAt={current.item.progress?.dueAt}
              legacySchedule={current.item.progress?.legacySchedule}
              size="sm"
              caption
            />
          }
        />

        {!revealed ? (
          <div className="hairline-t mt-4 py-10 text-center">
            <p className="text-[15px] text-[var(--dim)]">先在心里说出它的意思和一个搭配</p>
            <button
              type="button"
              onClick={() => {
                timer.lock();
                setRevealed(true);
              }}
              className="mt-5 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[var(--accent)] px-6 py-3 text-[17px] font-semibold text-[var(--on-accent)] sm:w-auto sm:min-w-56"
            >
              <Eye size={18} /> 显示释义
            </button>
          </div>
        ) : (
          <div className="hairline-t mt-4 pt-2">
            <PreviousSentence sentence={current.item.progress?.mySentence} />
            <WordBody
              word={word}
              onOpenWord={onOpenWord}
              onOpenChunk={onOpenChunk}
              onOpenPattern={onOpenPattern}
            />
            <label htmlFor="word-sentence" className="mt-4 block text-sm font-medium">
              用这个词造一个句子（可选，保存后下次抽查回显）
            </label>
            <textarea
              id="word-sentence"
              value={sentence}
              onChange={(e) => setSentence(e.target.value)}
              rows={2}
              placeholder="Type your sentence…"
              className="headword mt-1.5 w-full rounded-[16px] bg-[var(--fill)] p-3.5 text-[16px] outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
            />
          </div>
        )}
      </article>

      {revealed && (
        <div className="material hairline-t sticky bottom-0 -mx-4 mt-3 px-4 pb-safe pt-2.5 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          <DecisionBar
            previews={current.item.gradePreviews}
            disabled={busy}
            lockedResponseMs={lockedResponseMs}
            onGrade={(g) => grade.mutate(g)}
            currentConfidence={effectiveConfidence(
              current.item.progress?.familiarity,
              current.item.progress?.confidence,
              current.item.progress?.status,
            )}
            currentDueAt={current.item.progress?.dueAt}
            hint="忘了本组再现一次 · 点选即进对应本子 · 选错可撤销"
          />
        </div>
      )}
    </div>
  );
}
