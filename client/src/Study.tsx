// 今日新词 / 到期复习：五步闭环适配层（队列与评分口径不变）。
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import {
FiveStepSession,
fiveStepEntry,
type FiveStepEntry,
type FiveStepItem,
} from "./FiveStep";
import {
EmptyState,
ErrorState,
NavHeader,
todayLocal,
tzOffsetMinutes,
type StudyItem,
} from "./shared";

function toEntry(item: StudyItem, mode: "new" | "review"): FiveStepEntry {
  const normalized: FiveStepItem = {
    kind: "word",
    id: String(item.word.id),
    title: item.word.word,
    meaningsZh: item.word.meaningsZh,
    ipaUk: item.word.ipaUk,
    ipaUs: item.word.ipaUs,
    cefr: item.word.cefr,
    facet: item.word.topic,
    exampleEn: item.word.example1En,
    exampleZh: item.word.example1Zh,
    example2En: item.word.example2En,
    example2Zh: item.word.example2Zh,
    isNew: mode === "new",
    suggestedDepth: item.suggestedDepth,
    progress: item.progress,
    gradePreviews: item.gradePreviews,
    detail: item.word,
  };
  return fiveStepEntry(normalized);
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
  const today = todayLocal();
  const queue = useQuery({
    queryKey: ["study", mode, nonce],
    queryFn: () =>
      api.getStudyQueue({
        mode,
        localDate: today,
        tzOffsetMinutes: tzOffsetMinutes(),
        ...(mode === "new" && extraLimit ? { limit: extraLimit } : {}),
      }),
    staleTime: Infinity,
  });
  const wrap =
    "mx-auto w-full max-w-[720px] px-4 sm:px-6 lg:max-w-[980px] lg:px-8";
  if (queue.error) {
    return (
      <div className={wrap}>
        <NavHeader
          title={mode === "new" ? "学新词" : "复习"}
          backLabel="退出学习"
          onBack={onExit}
        />
        <ErrorState message={queue.error.message} onRetry={() => queue.refetch()} />
      </div>
    );
  }
  return (
    <FiveStepSession
      sessionKey={`five-study-${mode}-v2`}
      title={mode === "new" ? "学新词" : "复习"}
      backLabel="退出学习"
      paused={paused}
      initialEntries={
        queue.data ? queue.data.items.map((item) => toEntry(item, mode)) : null
      }
      emptyState={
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
      }
      doneTitle={mode === "new" ? "这一组新词学完了" : "这一组复习清完了"}
      doneHint=""
      againLabel="再来一组"
      onExit={onExit}
      onAgain={() => onAgain(mode === "new")}
      onOpenWord={onOpenWord}
      onOpenChunk={onOpenChunk}
      onOpenPattern={onOpenPattern}
      onGrade={(entry, grade, sentence, responseMs, depth) =>
        api.gradeItem({
          kind: "word",
          id: entry.item.id,
          grade,
          mode: mode === "new" ? "learn" : "review",
          depth,
          ...(responseMs != null ? { responseMs } : {}),
          ...(sentence ? { sentence } : {}),
          ...(entry.requeues > 0 ? { requeue: true } : {}),
          localDate: today,
          tzOffsetMinutes: tzOffsetMinutes(),
        })
      }
      onEasyRefill={
        mode === "new"
          ? async (entries) => {
              const refill = await api.getStudyQueue({
                mode: "new",
                limit: 6,
                localDate: today,
                tzOffsetMinutes: tzOffsetMinutes(),
              });
              const known = new Set(entries.map((entry) => entry.item.id));
              const extra = refill.items.find(
                (item) => !known.has(String(item.word.id)),
              );
              return extra ? toEntry(extra, "new") : null;
            }
          : undefined
      }
    />
  );
}
