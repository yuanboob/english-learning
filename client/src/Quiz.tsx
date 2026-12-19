import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Play, Timer, Volume2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { KNOWLEDGE_QUESTIONS } from "./modules-data";
import {
ErrorState,
Loading,
NavHeader,
ProgressBar,
speak,
todayLocal,
type QuizQuestion,
} from "./shared";

export type QuizType =
  | "meaning"
  | "spelling"
  | "cloze"
  | "chunk"
  | "listening"
  | "reading"
  | "speaking"
  | "writing"
  | "mixed";

export const QUIZ_META: Record<
  QuizType,
  { title: string; hint: string; group: "基础测验" | "输入输出" | "冲刺总测" }
> = {
  meaning: { title: "释义选择", hint: "看英文选中文意思", group: "基础测验" },
  spelling: { title: "拼写", hint: "看释义和音标拼出单词", group: "基础测验" },
  cloze: { title: "例句填空", hint: "在真实例句里选词", group: "基础测验" },
  chunk: { title: "词块句型", hint: "句型补全 · 情景回应 · 选词块", group: "基础测验" },
  listening: { title: "听力跟读", hint: "听例句选意思，再跟读一遍", group: "输入输出" },
  reading: { title: "阅读理解", hint: "读例句抓主干，选中文理解", group: "输入输出" },
  speaking: { title: "口语复述", hint: "中文提示开口说，展开参考句自评", group: "输入输出" },
  writing: { title: "写作造句", hint: "槽位造句保存，展开参考句自评", group: "输入输出" },
  mixed: {
    title: "冲刺总测",
    hint: "词汇 + 词块句型 + 拼读 + 句法混合卷，可选限时",
    group: "冲刺总测",
  },
};

type Question = QuizQuestion & { moduleId?: string };

function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j] as T, arr[i] as T];
  }
  return arr;
}

async function fetchMixed(): Promise<{ scopeNote: string; questions: Question[] }> {
  const [meaning, chunk, cloze] = await Promise.all([
    api.getQuiz({ type: "meaning", count: 4 }),
    api.getQuiz({ type: "chunk", count: 4 }),
    api.getQuiz({ type: "cloze", count: 3 }),
  ]);
  const knowledge: Question[] = [
    ...shuffle(KNOWLEDGE_QUESTIONS.filter((q) => q.section === "拼读")).slice(0, 2),
    ...shuffle(KNOWLEDGE_QUESTIONS.filter((q) => q.section === "句法")).slice(0, 2),
  ].map((q) => {
    // Dedupe option texts and shuffle: the bank stores the answer first.
    const answerText = q.options[q.answerIndex] ?? "";
    const options = shuffle([...new Set(q.options)]);
    return {
      kind: "knowledge",
      itemId: q.moduleId,
      moduleId: q.moduleId,
      prompt: q.prompt,
      promptSub: `${q.section}要点`,
      options,
      answerIndex: options.indexOf(answerText),
      answerText,
      explanation: q.explanation,
      section: q.section,
      speakText: "",
      referenceText: "",
    };
  });
  return {
    scopeNote:
      "混合卷：词汇 7 题（释义+填空）· 词块句型 4 题 · 拼读 2 题 · 句法 2 题。词汇/词块/句型答错自动进生词本；拼读/句法知识题计入今日测验与统计测验正确率，错题链回知识专栏对应条目查阅（不进生词本）。",
    questions: shuffle([
      ...meaning.questions,
      ...chunk.questions,
      ...cloze.questions,
      ...knowledge,
    ]),
  };
}

export function QuizSession({
  type,
  nonce,
  onExit,
  onAgain,
  onOpenModule,
}: {
  type: QuizType;
  nonce: number;
  onExit: () => void;
  onAgain: () => void;
  onOpenModule?: (moduleId: string) => void;
}) {
  const queryClient = useQueryClient();
  const today = todayLocal();
  const data = useQuery({
    queryKey: ["quiz", type, nonce],
    queryFn: () =>
      type === "mixed" ? fetchMixed() : api.getQuiz({ type, count: 10 }),
    staleTime: Infinity,
  });
  const [started, setStarted] = useState(type !== "mixed");
  const [limitSec, setLimitSec] = useState(0);
  const [remainSec, setRemainSec] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [typed, setTyped] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [checked, setChecked] = useState<boolean | null>(null);
  const [score, setScore] = useState(0);
  const [answered, setAnswered] = useState(0);
  const [notice, setNotice] = useState("");
  const [reflow, setReflow] = useState("");
  const [sections, setSections] = useState<
    Record<string, { correct: number; total: number }>
  >({});
  const [wrongModules, setWrongModules] = useState<string[]>([]);
  const finishedRef = useRef(false);

  const questions = useMemo<Question[]>(
    () => (data.data?.questions ?? []) as Question[],
    [data.data],
  );
  const current = questions[index];
  const finished = started && (index >= questions.length && questions.length > 0 || remainSec === 0);

  useEffect(() => {
    if (!started || limitSec === 0 || finishedRef.current) return;
    setRemainSec(limitSec);
    const timer = window.setInterval(() => {
      setRemainSec((prev) => {
        if (prev === null) return prev;
        if (prev <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [started, limitSec]);

  useEffect(() => {
    if (finished) finishedRef.current = true;
  }, [finished]);

  const log = useMutation({
    mutationFn: (args: { q: Question; correct: boolean; sentence?: string }) =>
      api.logQuiz({
        kind:
          args.q.kind === "chunk"
            ? "chunk"
            : args.q.kind === "pattern"
              ? "pattern"
              : args.q.kind === "knowledge"
                ? "knowledge"
                : "word",
        itemId: args.q.itemId,
        quizType: type,
        correct: args.correct,
        localDate: today,
        ...(args.sentence?.trim() ? { sentence: args.sentence.trim() } : {}),
      }),
    onSuccess: (res) => {
      setReflow(res.reflow);
      queryClient.invalidateQueries({ queryKey: ["home"] });
      queryClient.invalidateQueries({ queryKey: ["library"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
      queryClient.invalidateQueries({ queryKey: ["course"] });
    },
    onError: () => setNotice("答题记录保存失败，不影响继续。"),
  });

  const header = (
    <NavHeader
      title={QUIZ_META[type].title}
      backLabel="退出测验"
      onBack={onExit}
      right={
        data.data && started
          ? `${Math.min(index + 1, questions.length)} / ${questions.length} · 对 ${score}${
              remainSec !== null
                ? ` · ${Math.floor(remainSec / 60)}:${String(remainSec % 60).padStart(2, "0")}`
                : ""
            }`
          : undefined
      }
    />
  );
  const wrap = "mx-auto w-full max-w-[720px] px-4 sm:px-6 lg:max-w-[840px] lg:px-8";

  if (data.isPending) {
    return (
      <div className={wrap}>
        {header}
        <Loading text="正在出题…" />
      </div>
    );
  }
  if (data.error) {
    return (
      <div className={wrap}>
        {header}
        <ErrorState message={data.error.message} onRetry={() => data.refetch()} />
      </div>
    );
  }

  if (!started) {
    return (
      <div className={wrap}>
        {header}
        <div className="rounded-[20px] bg-[var(--surface)] p-6">
          <p className="flex items-center gap-2 text-lg font-semibold">
            <Timer size={20} className="text-[var(--accent)]" /> 冲刺总测 · {questions.length} 题
          </p>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
            {data.data.scopeNote}
          </p>
          <p className="mt-4 text-sm font-medium">限时（可选）</p>
          <div className="mt-2 grid grid-cols-3 gap-[2px] rounded-[10px] bg-[var(--fill)] p-[2px]" role="group" aria-label="总测限时选择">
            {[
              { sec: 0, label: "不限时" },
              { sec: 600, label: "10 分钟" },
              { sec: 900, label: "15 分钟" },
            ].map(({ sec, label }) => (
              <button
                key={sec}
                type="button"
                aria-pressed={limitSec === sec}
                aria-label={`限时${label}`}
                onClick={() => setLimitSec(sec)}
                className={`min-h-11 rounded-[8px] px-1 py-1.5 text-[15px] ${
                  limitSec === sec
                    ? "bg-[var(--segmented-selected)] font-semibold shadow-[0_3px_8px_rgba(0,0,0,0.12),0_1px_1px_rgba(0,0,0,0.04)]"
                    : "text-[var(--dim)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setStarted(true)}
            aria-label="开始冲刺总测"
            className="mt-5 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[var(--accent)] py-3 text-[17px] font-semibold text-[var(--on-accent)]"
          >
            <Play size={17} /> 开始总测
          </button>
        </div>
      </div>
    );
  }

  if (finished || !current) {
    const sectionRows = Object.entries(sections);
    return (
      <div className={wrap}>
        {header}
        <div className="rounded-[20px] bg-[var(--surface)] p-6">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--green-fill)] text-white">
            <Check size={28} />
          </span>
          <p className="mt-3 text-center text-lg font-semibold">
            {score} / {answered} 答对
            {remainSec === 0 && answered < questions.length
              ? `（时间到，未答 ${questions.length - answered} 题）`
              : ""}
          </p>
          <p className="mt-1 text-center text-sm leading-relaxed text-[var(--dim)]">
            {answered > 0 && score / answered >= 0.9
              ? "保持率很好，可以适当加大每日新词或推进起始层。"
              : answered > 0 && score / answered >= 0.7
                ? "在健康区间。答错的词汇/词块/句型已自动进生词本并提前抽查。"
                : "错得有点多——答错的已自动进生词本提前抽查；先把到期复习清掉，新词可以暂时减量。"}
          </p>
          {sectionRows.length > 0 && (
            <div className="mt-5 space-y-3" aria-label="各板块正确率">
              {sectionRows.map(([name, row]) => (
                <div key={name}>
                  <div className="flex items-baseline justify-between text-sm">
                    <span className="font-medium">{name}</span>
                    <span className="tabular-nums text-[var(--dim)]">
                      {row.correct}/{row.total} ·{" "}
                      {row.total > 0 ? Math.round((row.correct / row.total) * 100) : 0}%
                    </span>
                  </div>
                  <div className="mt-1">
                    <ProgressBar value={row.correct} total={row.total} />
                  </div>
                </div>
              ))}
            </div>
          )}
          {wrongModules.length > 0 && onOpenModule && (
            <div className="mt-5">
              <p className="text-sm font-medium">拼读/句法错题回专栏查这一条：</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {[...new Set(wrongModules)].map((moduleId) => (
                  <button
                    key={moduleId}
                    type="button"
                    onClick={() => onOpenModule(moduleId)}
                    aria-label={`打开知识专栏 ${moduleId}`}
                    className="min-h-11 rounded-full bg-[var(--accent-soft)] px-4 py-2 text-sm font-semibold text-[var(--accent)]"
                  >
                    {moduleId.startsWith("phonics") ? "拼读" : "句法"}第{" "}
                    {moduleId.split("-")[1]} 条 ›
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="mt-6 flex justify-center gap-2">
            <button
              type="button"
              onClick={onExit}
              className="min-h-12 rounded-[14px] bg-[var(--accent)] px-5 py-2.5 font-semibold text-[var(--on-accent)]"
            >
              完成
            </button>
            <button
              type="button"
              onClick={onAgain}
              className="min-h-12 rounded-[14px] bg-[var(--fill)] px-5 py-2.5 font-semibold"
            >
              再来一组
            </button>
          </div>
        </div>
      </div>
    );
  }

  const settle = (correct: boolean, sentence?: string) => {
    if (checked !== null) return;
    setChecked(correct);
    setAnswered((n) => n + 1);
    if (correct) setScore((n) => n + 1);
    setSections((prev) => {
      const row = prev[current.section] ?? { correct: 0, total: 0 };
      return {
        ...prev,
        [current.section]: {
          correct: row.correct + (correct ? 1 : 0),
          total: row.total + 1,
        },
      };
    });
    if (current.kind === "knowledge" && !correct && current.moduleId) {
      setWrongModules((prev) => [...prev, current.moduleId as string]);
    }
    // Knowledge questions are logged too, so 今日测验 / 统计测验正确率 /
    // 冲刺结算 share one口径 (server keeps them out of the生词本）.
    log.mutate({ q: current, correct, sentence });
  };

  const next = () => {
    setIndex((i) => i + 1);
    setPicked(null);
    setTyped("");
    setRevealed(false);
    setChecked(null);
    setReflow("");
  };

  const isOutput = type === "speaking" || type === "writing";

  return (
    <div className={`${wrap} pb-10 md:pb-12`}>
      {header}
      <ProgressBar value={index} total={questions.length} />
      <p className="mt-2 text-xs text-[var(--dim)]">{data.data.scopeNote}</p>
      {notice && (
        <p role="alert" className="mt-2 rounded-[14px] bg-[var(--amber-soft)] p-3.5 text-sm text-[var(--amber)]">
          {notice}
        </p>
      )}

      <article className="mt-3 rounded-[20px] bg-[var(--surface)] p-5 md:p-8">
        <p className="text-[13px] font-semibold text-[var(--accent)]">
          {current.section}
        </p>
        <p
          className={
            type === "meaning"
              ? "headword mt-1 text-3xl font-bold md:text-4xl"
              : type === "cloze" || type === "reading"
                ? "headword mt-1 text-[19px] font-medium leading-relaxed"
                : "mt-1 text-[19px] font-semibold leading-relaxed"
          }
        >
          {current.prompt}
        </p>
        {current.promptSub && (
          <p className="headword mt-2 whitespace-pre-line text-[15px] leading-relaxed text-[var(--dim)]">
            {current.promptSub}
          </p>
        )}

        {type === "listening" && current.speakText && (
          <button
            type="button"
            onClick={() => speak(current.speakText)}
            aria-label="播放例句发音"
            className="mt-4 inline-flex min-h-12 items-center gap-2 rounded-[14px] bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--on-accent)]"
          >
            <Volume2 size={18} /> 播放例句
          </button>
        )}

        {current.options.length > 0 ? (
          <div className="mt-5 grid gap-2 md:grid-cols-2 md:gap-3">
            {current.options.map((option, i) => {
              const isAnswer = i === current.answerIndex;
              const isPicked = picked === i;
              const cls =
                checked === null
                  ? "bg-[var(--fill)]"
                  : isAnswer
                    ? "bg-[var(--green-soft)] text-[var(--green)]"
                    : isPicked
                      ? "bg-[var(--danger-soft)] text-[var(--danger)]"
                      : "bg-[var(--fill)] opacity-50";
              return (
                <button
                  key={i}
                  type="button"
                  disabled={checked !== null}
                  aria-label={`选项 ${option}`}
                  onClick={() => {
                    setPicked(i);
                    settle(isAnswer);
                  }}
                  className={`flex min-h-[52px] w-full items-center gap-2 rounded-[14px] px-4 py-3 text-left text-[16px] font-medium ${cls}`}
                >
                  <span className="flex-1">{option}</span>
                  {checked !== null && isAnswer && (
                    <Check size={19} strokeWidth={2.6} className="text-[var(--green)]" />
                  )}
                  {checked !== null && isPicked && !isAnswer && (
                    <X size={17} className="text-[var(--danger)]" />
                  )}
                </button>
              );
            })}
          </div>
        ) : isOutput ? (
          <div className="mt-5">
            <label htmlFor="output-input" className="text-sm font-medium">
              {type === "speaking"
                ? "先开口说出来；愿意的话把你说的写下来保存（可选）"
                : "写一句自己的句子（会保存，下次抽查回显）"}
            </label>
            <textarea
              id="output-input"
              value={typed}
              disabled={checked !== null}
              onChange={(e) => setTyped(e.target.value)}
              rows={3}
              autoCapitalize="sentences"
              placeholder={
                type === "speaking" ? "I said…" : "Write your sentence…"
              }
              className="headword mt-1.5 w-full rounded-[12px] bg-[var(--fill)] px-4 py-3 text-[17px] leading-relaxed outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
            />
            {!revealed && checked === null && (
              <button
                type="button"
                disabled={type === "writing" && !typed.trim()}
                onClick={() => setRevealed(true)}
                aria-label="展开参考句"
                className="mt-3 min-h-12 w-full rounded-[14px] bg-[var(--accent)] py-3 font-semibold text-[var(--on-accent)] disabled:opacity-40"
              >
                {type === "speaking" ? "说完了，展开参考句" : "写完了，展开参考句"}
              </button>
            )}
            {revealed && checked === null && (
              <div className="mt-4 rounded-[14px] bg-[var(--fill)] p-4">
                <p className="text-sm text-[var(--dim)]">参考句（自评，不自动批改）</p>
                <p className="headword mt-1 text-[17px] font-medium leading-relaxed">
                  {current.referenceText}
                </p>
                <button
                  type="button"
                  onClick={() => speak(current.referenceText)}
                  aria-label="朗读参考句"
                  className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-[var(--accent)]"
                >
                  <Volume2 size={16} /> 朗读参考句
                </button>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => settle(false, typed)}
                    aria-label="自评还不能，进生词本提前抽查"
                    className="min-h-12 rounded-[14px] bg-[var(--amber-soft)] px-3 py-2.5 font-semibold text-[var(--amber)]"
                  >
                    还不能
                  </button>
                  <button
                    type="button"
                    onClick={() => settle(true, typed)}
                    aria-label="自评能说能写"
                    className="min-h-12 rounded-[14px] bg-[var(--green-soft)] px-3 py-2.5 font-semibold text-[var(--green)]"
                  >
                    {type === "speaking" ? "能说出来" : "能写出来"}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <form
            className="mt-5"
            onSubmit={(e) => {
              e.preventDefault();
              if (checked !== null) return;
              const ok =
                typed.trim().toLowerCase() === current.answerText.toLowerCase();
              settle(ok);
            }}
          >
            <label htmlFor="spelling-input" className="text-sm font-medium">
              拼出这个单词
            </label>
            <input
              id="spelling-input"
              value={typed}
              disabled={checked !== null}
              onChange={(e) => setTyped(e.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
              placeholder="type the word…"
              className="headword mt-1.5 w-full rounded-[12px] bg-[var(--fill)] px-4 py-3 text-lg outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
            />
            {checked === null && (
              <button
                type="submit"
                disabled={!typed.trim()}
                className="mt-3 min-h-12 w-full rounded-[14px] bg-[var(--accent)] py-3 font-semibold text-[var(--on-accent)] disabled:opacity-40"
              >
                检查
              </button>
            )}
          </form>
        )}

        {checked !== null && (
          <div className="mt-5 hairline-t pt-4">
            <p className={`font-semibold ${checked ? "text-[var(--green)]" : "text-[var(--danger)]"}`}>
              {checked
                ? isOutput
                  ? "自评通过，造句已保存"
                  : "答对了"
                : isOutput
                  ? "已记为还不能，进生词本提前抽查"
                  : `正确答案：${current.answerText}`}
            </p>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              {current.explanation}
            </p>
            {(type === "listening" || type === "reading") && current.speakText && (
              <button
                type="button"
                onClick={() => speak(current.speakText)}
                aria-label="跟读例句"
                className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-[var(--accent)]"
              >
                <Volume2 size={16} /> 跟读一遍
              </button>
            )}
            {!checked && reflow && (
              <p className="mt-2 rounded-[12px] bg-[var(--amber-soft)] px-3 py-2 text-sm font-medium text-[var(--amber)]">
                {reflow}
              </p>
            )}
            {checked && current.kind !== "knowledge" && (
              <p className="mt-2 text-sm text-[var(--dim)]">
                答对只记计数，不延长抽查间隔。
              </p>
            )}
            {!checked && current.kind === "knowledge" && current.moduleId && onOpenModule && (
              <button
                type="button"
                onClick={() => onOpenModule(current.moduleId as string)}
                aria-label="打开知识专栏对应条目"
                className="mt-2 block min-h-11 text-sm font-semibold text-[var(--accent)]"
              >
                去知识专栏查这一条 ›
              </button>
            )}
            <button
              type="button"
              onClick={next}
              className="mt-4 min-h-12 w-full rounded-[14px] bg-[var(--accent)] py-3 font-semibold text-[var(--on-accent)]"
            >
              {index + 1 >= questions.length ? "查看结果" : "下一题"}
            </button>
          </div>
        )}
      </article>
    </div>
  );
}
