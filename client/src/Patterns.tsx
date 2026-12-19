import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { ChunkPhonicsTitle } from "./Phonics";
import {
Badge,
DecisionBar,
effectiveConfidence,
EmptyState,
ErrorState,
FamiliarityMarks,
Loading,
NavHeader,
PatternBody,
PatternText,
PreviousSentence,
ProgressBar,
SlotChips,
SpeakButtons,
STATUS_LABELS,
todayLocal,
tzOffsetMinutes,
useRecallTimer,
type Grade,
type PatternItem,
} from "./shared";

interface Entry {
  item: PatternItem;
  requeues: number;
}

/**
 * 句型练习（搭配句型 300 + 语法句型 100）：槽位替换训练，不只认释义。
 * 到期抽查不分家优先，新学搭配:语法约 2:1 混排（服务端队列）。新句型
 * 正面给框架（槽位高亮）+中文，按中文提示填槽造句；到期句型正面只给
 * 中文，先回忆框架再展开。展开后看双例句、搭配与提示验证，底部四格
 * 评分（忘了/模糊进生词本，记得/秒懂进熟词本，间隔与单词一致），可撤销。
 */
export function PatternSession({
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
    queryKey: ["pattern-queue", nonce],
    queryFn: () =>
      api.getPatternQueue({ localDate: today, tzOffsetMinutes: tzOffsetMinutes(), extra }),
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
      setEntries(queue.data.items.map((item) => ({ item, requeues: 0 })));
      timer.reset();
    }
  }, [queue.data, entries]);

  const current = entries?.[index];

  const advance = (next: Entry[]) => {
    setEntries(next);
    setIndex(index + 1);
    setRevealed(false);
    setRecallLocked(false);
    setSentence("");
    timer.reset();
  };

  const grade = useMutation({
    mutationFn: (g: Grade) => {
      if (entries && current) {
        pendingSnapshot.current = {
          label: current.item.pattern.pattern,
          entries,
          index,
          results,
        };
      }
      return api.gradePattern({
        patternId: current?.item.pattern.id ?? "",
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
      title="句型练习"
      backLabel="退出句型练习"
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
  const wrap = "mx-auto w-full max-w-[720px] px-4 sm:px-6 lg:max-w-[980px] lg:px-8";

  if (queue.isPending || entries === null) {
    return (
      <div className={wrap}>
        {header}
        <Loading />
      </div>
    );
  }
  if (queue.error) {
    return (
      <div className={wrap}>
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
      <div className={wrap}>
        {header}
        <EmptyState
          title={
            dailyDone
              ? "今日句型目标已达成"
              : queue.data.dailySetting === 0 && !extra
                ? "每日句型设为 0"
                : "句型都练完了"
          }
          hint={
            dailyDone
              ? `今日已练 ${queue.data.todayDone}/${queue.data.dailySetting} 条，且没有到期句型。想多练就明确加练一组，不会悄悄超量。`
              : queue.data.dailySetting === 0 && !extra
                ? "你在「我的」把每日句型设成了 0，所以只练到期句型；现在没有到期的。想练新句型，点加练一组（5 条），或去「我的」改每日量。"
                : "400 个句型（搭配 300 + 语法 100）已全部进入复习队列，到期后会再出现。"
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
      <div className={wrap}>
        {header}
        <div className="rounded-[20px] bg-[var(--surface)] p-6 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--green-fill)] text-white">
            <Check size={28} />
          </span>
          <p className="mt-3 text-lg font-semibold">这一组句型练完了</p>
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

  const { pattern } = current.item;
  const isNew = current.item.isNew;
  return (
    <div className={`${wrap} pb-6 md:pb-10`}>
      {header}
      <div
        className="flex items-center gap-3 pt-3"
        aria-label={`本组进度 ${Math.min(index + 1, entries.length)} / ${entries.length}`}
      >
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
            {isNew || revealed ? (
              <h1 className="headword break-words text-[30px] font-bold leading-[1.2] tracking-tight @xl:text-[40px]">
                <PatternText pattern={pattern.pattern} />
              </h1>
            ) : (
              <h1 className="break-words text-[26px] font-bold leading-[1.3] tracking-tight @xl:text-[32px]">
                {pattern.meaningsZh}
              </h1>
            )}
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
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <Badge>{pattern.cefr}</Badge>
          <Badge tone="accent">{pattern.group}</Badge>
          <Badge>{pattern.category}</Badge>
          {pattern.subcategory && <Badge>{pattern.subcategory}</Badge>}
          {isNew && current.item.progress?.familiarity !== "new" && (
            <Badge tone="amber">新{pattern.group}</Badge>
          )}
          {!isNew && !revealed && <Badge tone="danger">到期抽查</Badge>}
          {(isNew || revealed) && (
            <span className="ml-auto">
              <SpeakButtons text={pattern.pattern.replace(/\.\.\./g, "")} small />
            </span>
          )}
        </div>

        {!revealed ? (
          <div className="mt-5">
            {isNew ? (
              <>
                <p className="text-[17px] font-medium leading-relaxed">{pattern.meaningsZh}</p>
                <div className="mt-3">
                  <SlotChips pattern={pattern.pattern} />
                </div>
              </>
            ) : (
              <p className="text-[15px] leading-relaxed text-[var(--dim)]">
                先回忆这个意思对应的句型框架，再填槽造句。
              </p>
            )}
            <div className="mt-4 rounded-[16px] bg-[var(--amber-soft)] p-4">
              <p className="text-[13px] font-semibold uppercase tracking-wide text-[var(--amber)]">
                中文提示 · 填槽造句
              </p>
              <p className="mt-1 text-[16px] leading-relaxed">{pattern.example1Zh}</p>
            </div>
            {!recallLocked ? (
              <div className="py-4 text-center">
                <button
                  type="button"
                  onClick={() => {
                    timer.lock();
                    setRecallLocked(true);
                  }}
                  className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[var(--accent)] px-6 py-3 text-[17px] font-semibold text-[var(--on-accent)] sm:w-auto sm:min-w-56"
                >
                  想好了，开始造句
                </button>
                <p className="mt-2 text-xs text-[var(--dim)]">
                  点选即锁定回忆时间，之后打字不计入快慢
                </p>
              </div>
            ) : (
              <>
                <label htmlFor="pattern-sentence" className="mt-4 block text-sm font-medium">
                  {isNew
                    ? "把槽位填上，造一个完整的句子（写下来或默念，不强制打字）"
                    : "用回忆出的框架造句（写下来或默念）"}
                </label>
                <textarea
                  id="pattern-sentence"
                  value={sentence}
                  onChange={(e) => setSentence(e.target.value)}
                  rows={2}
                  placeholder="Type your sentence…"
                  className="headword mt-1.5 w-full rounded-[16px] bg-[var(--fill)] p-3.5 text-[16px] outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
                />
                <button
                  type="button"
                  onClick={() => setRevealed(true)}
                  className="mt-3 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[var(--accent)] px-6 py-3 text-[17px] font-semibold text-[var(--on-accent)] sm:w-auto sm:min-w-56"
                >
                  <Eye size={18} /> 对照框架与例句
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
            <div className="mb-4">
              <ChunkPhonicsTitle
                chunk={pattern.pattern}
                phonics={pattern.phonics}
                compact
              />
            </div>
            <PatternBody pattern={pattern} onOpenWord={onOpenWord} />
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
            hint="能填槽造句再点记得/秒懂 · 选错可撤销"
          />
        </div>
      )}
    </div>
  );
}

export function PatternDetail({
  patternId,
  onBack,
  onOpenWord,
}: {
  patternId: string;
  onBack: () => void;
  onOpenWord?: (id: number) => void;
}) {
  const queryClient = useQueryClient();
  const data = useQuery({
    queryKey: ["pattern", patternId],
    queryFn: () => api.getPattern({ patternId }),
  });
  const [notice, setNotice] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [lastLog, setLastLog] = useState<{ logId: number; label: string } | null>(null);
  const setState = useMutation({
    mutationFn: (action: "known" | "master" | "star" | "unstar" | "unmark" | "reset" | "unknown" | "unsure") =>
      api.setPatternState({ patternId, action, localDate: todayLocal(), context: "manual" }),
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
      queryClient.invalidateQueries({ queryKey: ["pattern", patternId] });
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
      queryClient.invalidateQueries({ queryKey: ["pattern", patternId] });
      queryClient.invalidateQueries({ queryKey: ["library"] });
      queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: (e) => setNotice(`撤销失败：${e.message}`),
  });

  return (
    <div className="px-4 pb-10 sm:px-6 md:pb-12 lg:px-8">
      <NavHeader title="句型详情" backLabel="返回" onBack={onBack} />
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
                  chunk={data.data.pattern.pattern}
                  phonics={data.data.pattern.phonics}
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
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <SpeakButtons text={data.data.pattern.pattern.replace(/\.\.\./g, "")} />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <Badge>{data.data.pattern.cefr}</Badge>
              <Badge tone="accent">{data.data.pattern.group}</Badge>
              <Badge>{data.data.pattern.category}</Badge>
              {data.data.pattern.subcategory && (
                <Badge>{data.data.pattern.subcategory}</Badge>
              )}
              {!data.data.progress?.familiarity && (
                <Badge>{STATUS_LABELS[data.data.progress?.status ?? "new"]}</Badge>
              )}
            </div>
            <div className="mt-4">
              <PatternBody pattern={data.data.pattern} onOpenWord={onOpenWord} />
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
          <div className="mt-6">
            <h2 className="mb-2 px-0.5 text-xl font-bold tracking-tight">学习记录</h2>
            <p className="text-sm leading-relaxed text-[var(--dim)]">
              {data.data.progress
                ? `练习 ${data.data.progress.reps} 次 · 答对 ${data.data.progress.correctCount} · 答错 ${data.data.progress.wrongCount} · 当前间隔 ${data.data.progress.intervalDays} 天${
                    data.data.progress.dueAt
                      ? ` · 下次抽查 ${new Date(data.data.progress.dueAt).toLocaleDateString("zh-CN")}`
                      : ""
                  }${data.data.progress.legacySchedule ? " · 旧排期：这是新模型前的间隔，实际抽查日以上面日期为准；可在「我的」预览后一次性对齐新模型" : ""}`
                : `还没有练过这个${data.data.pattern.group}。`}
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
