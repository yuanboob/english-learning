import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { ChunkPhonicsTitle } from "./Phonics";
import {
Badge,
ChunkBody,
DecisionBar,
PatternText,
PreviousSentence,
effectiveConfidence,
FamiliarityMarks,
EmptyState,
ErrorState,
Loading,
NavHeader,
ProgressBar,
PronunciationRow,
SectionTitle,
STATUS_LABELS,
todayLocal,
tzOffsetMinutes,
useRecallTimer,
type ChunkItem,
type Grade,
} from "./shared";

interface Entry {
  item: ChunkItem;
  requeues: number;
}

export function ChunkSession({
  nonce,
  extra = false,
  paused = false,
  onExit,
  onAgain,
  onOpenWord,
}: {
  nonce: number;
  extra?: boolean;
  paused?: boolean;
  onExit: () => void;
  onAgain: (extra: boolean) => void;
  onOpenWord?: (id: number) => void;
}) {
  const queryClient = useQueryClient();
  const today = todayLocal();
  const queue = useQuery({
    queryKey: ["chunk-queue", nonce],
    queryFn: () =>
      api.getChunkQueue({ localDate: today, tzOffsetMinutes: tzOffsetMinutes(), extra }),
    staleTime: Infinity,
  });
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [sentence, setSentence] = useState("");
  const [results, setResults] = useState<Record<Grade, number>>({
    again: 0,
    hard: 0,
    good: 0,
    easy: 0,
  });
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<
    { logId: number; label: string; entries: Entry[]; index: number; results: Record<Grade, number> }[]
  >([]);
  const timer = useRecallTimer(paused);
  const lockedResponseMs = timer.lockedMs;
  const [recallLocked, setRecallLocked] = useState(false);
  const pendingSnapshot = useRef<{
    label: string;
    entries: Entry[];
    index: number;
    results: Record<Grade, number>;
  } | null>(null);

  useEffect(() => {
    if (queue.data && entries === null) {
      const list = queue.data.items.map((item) => ({ item, requeues: 0 }));
      setEntries(list);
      timer.reset();
    }
  }, [queue.data, entries]);

  const current = entries?.[index];

  const advance = (next: Entry[]) => {
    setEntries(next);
    const nextIndex = index + 1;
    setIndex(nextIndex);
    setRevealed(false);
    setRecallLocked(false);
    setSentence("");
    timer.reset();
  };

  const grade = useMutation({
    mutationFn: (g: Grade) => {
      if (entries && current) {
        pendingSnapshot.current = {
          label: current.item.chunk.chunk,
          entries,
          index,
          results,
        };
      }
      return api.gradeChunk({
        chunkId: current?.item.chunk.id ?? "",
        grade: g,
        ...(lockedResponseMs != null ? { responseMs: lockedResponseMs } : {}),
        ...(sentence.trim() ? { sentence: sentence.trim() } : {}),
        ...(current && current.requeues > 0 ? { requeue: true } : {}),
        localDate: today,
        tzOffsetMinutes: tzOffsetMinutes(),
      });
    },
    onSuccess: (data, g) => {
      if (!entries || !current) return;
      if (pendingSnapshot.current && data.logId > 0) {
        const snap = pendingSnapshot.current;
        setHistory((h) => [...h, { ...snap, logId: data.logId }]);
      }
      pendingSnapshot.current = null;
      setResults((r) => ({ ...r, [g]: r[g] + 1 }));
      const next = [...entries];
      if (g === "again" && current.requeues < 1) {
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
      advance(next);
      queryClient.invalidateQueries({ queryKey: ["home"] });
      queryClient.invalidateQueries({ queryKey: ["library"] });
    },
    onError: (e) => setNotice(`评分保存失败：${e.message}`),
  });

  const undo = useMutation({
    mutationFn: (snap: (typeof history)[number]) => api.undoGrade({ logId: snap.logId }),
    onSuccess: (_d, snap) => {
      setHistory((h) => h.slice(0, -1));
      setEntries(snap.entries);
      setIndex(snap.index);
      setResults(snap.results);
      setRevealed(true);
      setRecallLocked(true);
      timer.reset();
      setNotice(`已撤销「${snap.label}」的上一步，可以重新选择。`);
      queryClient.invalidateQueries({ queryKey: ["home"] });
      queryClient.invalidateQueries({ queryKey: ["library"] });
    },
    onError: (e) => setNotice(`撤销失败：${e.message}`),
  });

  const lastSnap = history[history.length - 1];
  const header = (
    <NavHeader
      title="词块练习"
      backLabel="退出词块练习"
      onBack={onExit}
      right={
        lastSnap ? (
          <button
            type="button"
            disabled={undo.isPending}
            onClick={() => undo.mutate(lastSnap)}
            aria-label={`撤销上一步（${lastSnap.label}）`}
            className="inline-flex min-h-12 items-center gap-1 px-1 text-[15px] font-medium text-[var(--accent)] disabled:opacity-50"
          >
            <Undo2 size={16} /> 撤销
          </button>
        ) : undefined
      }
    />
  );

  if (queue.isPending || entries === null) {
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 sm:px-6 lg:max-w-[980px] lg:px-8">
        {header}
        <Loading />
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
    const dailyDone =
      queue.data.dailySetting > 0 &&
      queue.data.todayDone >= queue.data.dailySetting &&
      queue.data.dueTotal === 0 &&
      !extra;
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 sm:px-6 lg:max-w-[980px] lg:px-8">
        {header}
        <EmptyState
          title={
            dailyDone
              ? "今日词块目标已达成"
              : queue.data.dailySetting === 0 && !extra
                ? "每日词块设为 0"
                : "词块都练完了"
          }
          hint={
            dailyDone
              ? `今日已练 ${queue.data.todayDone}/${queue.data.dailySetting} 条，且没有到期词块。想多练就明确加练一组，不会悄悄超量。`
              : queue.data.dailySetting === 0 && !extra
                ? "你在「我的」把每日词块设成了 0，所以只练到期词块；现在没有到期的。想练新词块，点加练一组（5 条），或去「我的」改每日量。"
                : "1,100 个词块已全部进入复习队列，到期后会再出现。搭配句型在句型练习里。"
          }
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={onExit}
                className="min-h-12 rounded-[14px] bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--on-accent)]"
              >
                回到今日
              </button>
              {(dailyDone || (queue.data.dailySetting === 0 && !extra)) && (
                <button
                  type="button"
                  onClick={() => onAgain(true)}
                  className="min-h-12 rounded-[14px] bg-[var(--fill)] px-5 py-3 font-semibold"
                >
                  加练一组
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
          <p className="mt-3 text-lg font-semibold">这一组词块练完了</p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            共评分 {done} 次 · 忘了 {results.again} · 模糊 {results.hard} · 记得 {results.good} ·
            秒懂 {results.easy}
          </p>
          <div className="mt-5 flex justify-center gap-2">
            <button
              type="button"
              onClick={onExit}
              className="min-h-12 rounded-[14px] bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--on-accent)]"
            >
              回到今日
            </button>
            <button
              type="button"
              onClick={() => onAgain(true)}
              className="min-h-12 rounded-[14px] bg-[var(--fill)] px-5 py-3 font-semibold"
            >
              加练一组
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { chunk } = current.item;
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
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <ChunkPhonicsTitle
              chunk={chunk.chunk}
              phonics={chunk.phonics}
              revealed={revealed}
            />
          </div>
          <div className="shrink-0 pt-1.5">
            <FamiliarityMarks
              familiarity={current.item.progress?.familiarity}
              confidence={current.item.progress?.confidence}
              status={current.item.progress?.status}
              dueAt={current.item.progress?.dueAt}
              legacySchedule={current.item.progress?.legacySchedule}
              size="sm"
              caption
            />
          </div>
        </div>
        {(revealed || current.item.isNew) && (
          <div className="mt-2">
            <PronunciationRow text={chunk.chunk} ipaUk={chunk.ipaUk} ipaUs={chunk.ipaUs} />
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <Badge>{chunk.cefr}</Badge>
          <Badge>{chunk.category}</Badge>
          <Badge>{chunk.subcategory}</Badge>
          {chunk.chunkType !== chunk.category && (
            <Badge tone="accent">{chunk.chunkType}</Badge>
          )}
          {chunk.variantOf && <Badge>变体</Badge>}
          {current.item.isNew && current.item.progress?.familiarity !== "new" && (
            <Badge tone="amber">新词块</Badge>
          )}
        </div>

        {!revealed ? (
          <div className="mt-5">
            {current.item.isNew && (
              <div className="rounded-[16px] bg-[var(--amber-soft)] p-4">
                <p className="text-[13px] font-semibold uppercase tracking-wide text-[var(--amber)]">
                  {chunk.chunkType === "社交套话" ? "常用说法" : "句型 Pattern"}
                </p>
                <p className="headword mt-1 text-[17px] font-semibold leading-relaxed">
                  <PatternText pattern={chunk.pattern} />
                </p>
              </div>
            )}
            {!recallLocked ? (
              <div className="py-6 text-center">
                <p className="text-[15px] text-[var(--dim)]">
                  {current.item.isNew
                    ? "先在心里想一想它的意思和用法"
                    : "先在心里说出它的意思、句型和一个搭配"}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    timer.lock();
                    setRecallLocked(true);
                  }}
                  className="mt-5 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[var(--accent)] px-6 py-3 text-[17px] font-semibold text-[var(--on-accent)] sm:w-auto sm:min-w-56"
                >
                  想好了，开始造句
                </button>
                <p className="mt-2 text-xs text-[var(--dim)]">
                  点选即锁定回忆时间，之后打字不计入快慢
                </p>
              </div>
            ) : (
              <>
                <label htmlFor="chunk-sentence" className="mt-4 block text-sm font-medium">
                  {chunk.chunkType === "句型框"
                    ? "把这个句型补全，造一个完整的句子（写下来或默念）"
                    : chunk.chunkType === "社交套话"
                        ? "想一想这个情景下你会怎么说（写下来或默念）"
                        : "用这个词块造一个句子（写下来或默念）"}
                </label>
                <textarea
                  id="chunk-sentence"
                  value={sentence}
                  onChange={(e) => setSentence(e.target.value)}
                  rows={2}
                  placeholder={
                    chunk.chunkType === "社交套话"
                      ? "Your response…"
                      : "Type your sentence…"
                  }
                  className="headword mt-1.5 w-full rounded-[16px] bg-[var(--fill)] p-3.5 text-[16px] outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
                />
                <button
                  type="button"
                  onClick={() => setRevealed(true)}
                  className="mt-3 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[var(--accent)] px-6 py-3 text-[17px] font-semibold text-[var(--on-accent)] sm:w-auto sm:min-w-56"
                >
                  <Eye size={18} /> 对照释义与例句
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="mt-4">
            {sentence.trim() && (
              <p className="headword mb-3 rounded-[16px] bg-[var(--fill)] p-3.5 text-[15px] leading-relaxed">
                你的句子：{sentence.trim()}
              </p>
            )}
            <PreviousSentence sentence={current.item.progress?.mySentence} />
            <ChunkBody chunk={chunk} onOpenWord={onOpenWord} />
          </div>
        )}
      </article>

      {revealed && (
        <div className="material hairline-t sticky bottom-0 -mx-4 mt-3 px-4 pb-safe pt-2.5 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          <DecisionBar
            previews={current.item.gradePreviews}
            lockedResponseMs={lockedResponseMs}
            disabled={grade.isPending}
            onGrade={(g) => grade.mutate(g)}
            currentConfidence={effectiveConfidence(
              current.item.progress?.familiarity,
              current.item.progress?.confidence,
              current.item.progress?.status,
            )}
            currentDueAt={current.item.progress?.dueAt}
            hint={
              chunk.chunkType === "社交套话"
                ? "能在情景里自然说出再点记得/秒懂 · 选错可撤销"
                : chunk.chunkType === "句型框"
                  ? "能填槽补全并造句再点记得/秒懂 · 选错可撤销"
                  : "能自然套句型造句再点记得/秒懂 · 选错可撤销"
            }
          />
        </div>
      )}
    </div>
  );
}

export function ChunkDetail({
  chunkId,
  onBack,
  onOpenChunk,
  onOpenWord,
}: {
  chunkId: string;
  onBack: () => void;
  onOpenChunk?: (id: string) => void;
  onOpenWord?: (id: number) => void;
}) {
  const queryClient = useQueryClient();
  const data = useQuery({
    queryKey: ["chunk", chunkId],
    queryFn: () => api.getChunk({ chunkId }),
  });
  const [notice, setNotice] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [lastLog, setLastLog] = useState<{ logId: number; label: string } | null>(null);
  const setState = useMutation({
    mutationFn: (action: "known" | "master" | "star" | "unstar" | "unmark" | "reset" | "unknown" | "unsure") =>
      api.setChunkState({ chunkId, action, localDate: todayLocal(), context: "manual" }),
    onSuccess: (data, action) => {
      const labels: Record<string, string> = {
        unknown: "已进生词本（忘了，置信低）",
        unsure: "已进生词本（模糊，置信中低）",
        star: "已加入生词本（置信中低，3 天后抽查）",
        unstar: "已移出生词本，已排抽查日期不变",
        known: "已进熟词本（记得，待确认，置信中高）",
        master: "已进熟词本（秒懂，已确认，置信高）",
        unmark: "已移出熟词本，已排抽查日期不变",
        reset: "进度已重置，可撤销恢复",
      };
      setNotice(
        data.progress && ["star", "known", "master", "unknown", "unsure"].includes(action)
          ? `${labels[action] ?? "已更新"}（当前间隔 ${data.progress.intervalDays} 天，下次抽查 ${
              data.progress.dueAt
                ? new Date(data.progress.dueAt).toLocaleDateString("zh-CN")
                : "—"
            }）`
          : (labels[action] ?? "已更新"),
      );
      setLastLog(data.logId > 0 ? { logId: data.logId, label: labels[action] ?? "" } : null);
      queryClient.invalidateQueries({ queryKey: ["chunk", chunkId] });
      queryClient.invalidateQueries({ queryKey: ["library"] });
      queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: (e) => setNotice(`操作失败：${e.message}`),
  });
  const undo = useMutation({
    mutationFn: (logId: number) => api.undoGrade({ logId }),
    onSuccess: () => {
      setNotice("已撤销上一步。");
      setLastLog(null);
      queryClient.invalidateQueries({ queryKey: ["chunk", chunkId] });
      queryClient.invalidateQueries({ queryKey: ["library"] });
      queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: (e) => setNotice(`撤销失败：${e.message}`),
  });

  return (
    <div className="px-4 pb-10 sm:px-6 md:pb-12 lg:px-8">
      <NavHeader title="词块详情" backLabel="返回" onBack={onBack} />
      {data.isPending ? (
        <Loading />
      ) : data.error ? (
        <ErrorState message={data.error.message} onRetry={() => data.refetch()} />
      ) : (
        <>
          <article className="@container rounded-[20px] bg-[var(--surface)] p-5 md:p-7">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <ChunkPhonicsTitle
                  chunk={data.data.chunk.chunk}
                  phonics={data.data.chunk.phonics}
                />
              </div>
              <div className="shrink-0 pt-1.5">
                <FamiliarityMarks
                  familiarity={data.data.progress?.familiarity}
                  confidence={data.data.progress?.confidence}
                  status={data.data.progress?.status}
                  dueAt={data.data.progress?.dueAt}
                  legacySchedule={data.data.progress?.legacySchedule}
                  size="sm"
                  caption
                />
              </div>
            </div>
            <div className="mt-2">
              <PronunciationRow
                text={data.data.chunk.chunk}
                ipaUk={data.data.chunk.ipaUk}
                ipaUs={data.data.chunk.ipaUs}
              />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <Badge>{data.data.chunk.cefr}</Badge>
              <Badge>{data.data.chunk.category}</Badge>
              <Badge>{data.data.chunk.subcategory}</Badge>
              {data.data.chunk.chunkType !== data.data.chunk.category && (
                <Badge tone="accent">{data.data.chunk.chunkType}</Badge>
              )}
              {data.data.chunk.variantOf && <Badge>变体</Badge>}
              {!data.data.progress?.familiarity && (
                <Badge>{STATUS_LABELS[data.data.progress?.status ?? "new"]}</Badge>
              )}
            </div>
            <div className="mt-4">
              <ChunkBody chunk={data.data.chunk} showAll onOpenWord={onOpenWord} />
            </div>
          </article>
          {notice && (
            <p role="status" className="mt-3 flex items-center justify-between gap-2 rounded-[14px] bg-[var(--green-soft)] p-3.5 text-sm text-[var(--green)]">
              <span>{notice}</span>
              {lastLog && (
                <button
                  type="button"
                  disabled={undo.isPending}
                  onClick={() => undo.mutate(lastLog.logId)}
                  className="shrink-0 font-semibold underline underline-offset-4 disabled:opacity-50"
                >
                  撤销
                </button>
              )}
            </p>
          )}
          <div className="mt-4">
            <DecisionBar
              previews={data.data.manualPreviews}
              disabled={setState.isPending}
              onGrade={(g) =>
                setState.mutate(
                  g === "again"
                    ? "unknown"
                    : g === "hard"
                      ? "unsure"
                      : g === "good"
                        ? "known"
                        : "master",
                )
              }
              currentConfidence={effectiveConfidence(
                data.data.progress?.familiarity,
                data.data.progress?.confidence,
                data.data.progress?.status,
              )}
              currentDueAt={data.data.progress?.dueAt}
              manualMode
              requeueHint={false}
              hint="点选即改状态 · 点当前档延排期 · 升档不缩短、降档不延后抽查日"
            />
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {data.data.progress?.familiarity && (
              <button
                type="button"
                disabled={setState.isPending}
                onClick={() =>
                  setState.mutate(
                    data.data.progress?.familiarity === "new" ? "unstar" : "unmark",
                  )
                }
                className="min-h-12 rounded-[14px] bg-[var(--surface)] px-4 py-2.5 text-sm font-semibold text-[var(--accent)] disabled:opacity-50"
              >
                移出{data.data.progress.familiarity === "new" ? "生词本" : "熟词本"}（抽查日期不变）
              </button>
            )}
            {data.data.progress && !confirmReset && (
              <button
                type="button"
                disabled={setState.isPending}
                onClick={() => setConfirmReset(true)}
                className="min-h-12 rounded-[14px] bg-[var(--surface)] px-4 py-2.5 text-sm font-semibold text-[var(--danger)] disabled:opacity-50"
              >
                重置进度
              </button>
            )}
            {data.data.progress && confirmReset && (
              <span className="flex flex-wrap items-center gap-2 rounded-[14px] bg-[var(--danger-soft)] px-3 py-2 text-sm text-[var(--danger)]" role="alert">
                确认重置？生熟状态与抽查排期会清空，重置后可撤销。
                <button
                  type="button"
                  disabled={setState.isPending}
                  onClick={() => {
                    setConfirmReset(false);
                    setState.mutate("reset");
                  }}
                  className="min-h-11 rounded-[10px] bg-[var(--danger-fill)] px-3 py-2 font-semibold text-white disabled:opacity-50"
                >
                  确认重置
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="min-h-11 rounded-[10px] bg-[var(--surface)] px-3 py-2 font-semibold text-[var(--text)]"
                >
                  取消
                </button>
              </span>
            )}
          </div>
          {data.data.chunk.variants.length > 0 && (
            <div className="mt-6">
              <SectionTitle>
                {data.data.chunk.variantOf ? "主条" : "变体"}
              </SectionTitle>
              <div className="rounded-[20px] bg-[var(--surface)] px-4 py-1">
                <ul className="divide-y-[0.5px] divide-[var(--border)]">
                  {data.data.chunk.variants.map((v) => (
                    <li key={v.id}>
                      <button
                        type="button"
                        disabled={!onOpenChunk}
                        onClick={() => onOpenChunk?.(v.id)}
                        aria-label={`查看${v.relation === "main" ? "主条" : "变体"}词块 ${v.chunk}`}
                        className="w-full py-3 text-left disabled:cursor-default"
                      >
                        <p className="flex items-center gap-2">
                          <span className="headword text-[16px] font-semibold">{v.chunk}</span>
                          <Badge>{v.cefr}</Badge>
                          <Badge tone="accent">
                            {v.relation === "main" ? "主条 · 先学这个" : "变体"}
                          </Badge>
                        </p>
                        <p className="headword mt-0.5 text-sm text-[var(--amber)]">{v.pattern}</p>
                        <p className="text-sm text-[var(--dim)]">{v.meaningsZh}</p>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
                {data.data.chunk.variantOf
                  ? "这一条是主条的延伸说法，学习队列会先排主条，避免同一内容学两遍。"
                  : "这些是这一条的延伸说法，学习队列会先排主条，变体随后。"}
              </p>
            </div>
          )}
          <div className="mt-6">
            <SectionTitle>学习记录</SectionTitle>
            <p className="text-sm leading-relaxed text-[var(--dim)]">
              {data.data.progress
                ? `练习 ${data.data.progress.reps} 次 · 答对 ${data.data.progress.correctCount} · 答错 ${data.data.progress.wrongCount} · 当前间隔 ${data.data.progress.intervalDays} 天${
                    data.data.progress.dueAt
                      ? ` · 下次抽查 ${new Date(data.data.progress.dueAt).toLocaleDateString("zh-CN")}`
                      : ""
                  }${data.data.progress.legacySchedule ? " · 旧排期：这是新模型前的间隔，实际抽查日以上面日期为准；可在「我的」预览后一次性对齐新模型" : ""}`
                : "还没有练过这个词块。"}
            </p>
            {data.data.progress?.mySentence && (
              <div className="mt-3">
                <PreviousSentence sentence={data.data.progress.mySentence} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
