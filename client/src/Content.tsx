import {
AudioWaveform,
Blocks,
BookOpen,
ChevronRight,
GraduationCap,
Headphones,
Languages,
ListTree,
Mic,
PenLine,
SpellCheck,
SquarePen,
Target,
type LucideIcon,
} from "lucide-react";
import type { ModuleKind } from "./modules-data";
import { GRAMMAR_LESSONS, PHONICS_LESSONS } from "./modules-data";
import { QUIZ_META, type QuizType } from "./Quiz";
import { SectionTitle, type Home } from "./shared";

/**
 * 内容页：学什么、练什么。知识专栏、测验中心、入口诊断的唯一入口，
 * 全从「我的」和今日页搬来——「我的」只留设置、计划与统计，
 * 今日只留今日任务。分组列表行，不堆卡片。
 */

const QUIZ_ICONS: Record<QuizType, { icon: LucideIcon; cls: string }> = {
  meaning: { icon: Languages, cls: "bg-[#007aff]" },
  spelling: { icon: SpellCheck, cls: "bg-[#5856d6]" },
  cloze: { icon: SquarePen, cls: "bg-[#34c759]" },
  chunk: { icon: Blocks, cls: "bg-[#af52de]" },
  listening: { icon: Headphones, cls: "bg-[#ff9500]" },
  reading: { icon: BookOpen, cls: "bg-[#32ade6]" },
  speaking: { icon: Mic, cls: "bg-[#ff2d55]" },
  writing: { icon: PenLine, cls: "bg-[#ff6482]" },
  mixed: { icon: Target, cls: "bg-[#ff3b30]" },
};

function Row({
  icon: Icon,
  iconCls,
  title,
  subtitle,
  ariaLabel,
  onClick,
  first,
}: {
  icon: LucideIcon;
  iconCls: string;
  title: string;
  subtitle: string;
  ariaLabel: string;
  onClick: () => void;
  first?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      className={`flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left ${first ? "" : "hairline-t"}`}
    >
      <span
        className={`flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] text-white ${iconCls}`}
        aria-hidden="true"
      >
        <Icon size={17} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[17px] leading-snug">{title}</span>
        <span className="block text-[13px] leading-snug text-[var(--dim)]">
          {subtitle}
        </span>
      </span>
      <ChevronRight size={17} className="shrink-0 text-[var(--tertiary)]" />
    </button>
  );
}

export function Content({
  home,
  onOpenModules,
  onOpenQuiz,
  onOpenDiagnostic,
}: {
  home: Home;
  onOpenModules: (kind: ModuleKind) => void;
  onOpenQuiz: (type: QuizType) => void;
  onOpenDiagnostic: () => void;
}) {
  const diagnosticSubtitle = home.diagnosticInProgress > 0
    ? `上次已答 ${home.diagnosticInProgress} / 180，接着做`
    : home.diagnostic
      ? `上次估识 ${home.diagnostic.estimatedKnown.toLocaleString()} 词（${home.diagnostic.takenLocalDate}）· 建议从 ${home.diagnostic.suggestedStart} 开始，可重测`
      : "180 个分层抽样词测出起步层，新词队列从对的地方排";
  return (
    <div className="px-4 pb-28 pt-safe sm:px-6 md:pb-12 lg:px-8">
      <div className="mx-auto w-full max-w-[760px]">
        <h1 className="large-title pt-3">内容</h1>
        <p className="mt-1 text-sm text-[var(--dim)]">
          学什么、练什么都在这里，随时来
        </p>

        <section className="mt-7" aria-label="知识专栏">
          <SectionTitle>知识专栏</SectionTitle>
          <div className="overflow-hidden rounded-[16px] bg-[var(--surface)]">
            <Row
              first
              icon={AudioWaveform}
              iconCls="bg-[#007aff]"
              title="拼读"
              subtitle={`巧记故事总览 · ${PHONICS_LESSONS.length - 1} 条干货 · 44 音素、音节划分与拼读规则`}
              ariaLabel={`打开拼读专栏，巧记故事总览加 ${PHONICS_LESSONS.length - 1} 条干货`}
              onClick={() => onOpenModules("phonics")}
            />
            <Row
              icon={ListTree}
              iconCls="bg-[#5856d6]"
              title="句法"
              subtitle={`${GRAMMAR_LESSONS.length} 项 · 结构公式、对照示例与相关句型`}
              ariaLabel={`打开句法专栏，共 ${GRAMMAR_LESSONS.length} 项`}
              onClick={() => onOpenModules("grammar")}
            />
          </div>
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            基础知识，随时翻看；不排课、不打卡，词卡上的规则标签也能跳回对应条目。
          </p>
        </section>

        <section className="mt-7" aria-label="测验中心">
          <SectionTitle
            right={
              home.today.quiz > 0 ? (
                <span className="text-sm text-[var(--dim)]">
                  今日答对 {home.today.quizCorrect}/{home.today.quiz}
                </span>
              ) : undefined
            }
          >
            测验中心
          </SectionTitle>
          {(["基础测验", "输入输出", "冲刺总测"] as const).map((group) => (
            <div key={group} className="mb-4 last:mb-0">
              <p className="mb-1.5 text-[13px] font-semibold text-[var(--dim)]">
                {group}
              </p>
              <div className="overflow-hidden rounded-[16px] bg-[var(--surface)]">
                {(Object.keys(QUIZ_META) as QuizType[])
                  .filter((type) => QUIZ_META[type].group === group)
                  .map((type, i) => (
                    <Row
                      key={type}
                      first={i === 0}
                      icon={QUIZ_ICONS[type].icon}
                      iconCls={QUIZ_ICONS[type].cls}
                      title={QUIZ_META[type].title}
                      subtitle={`${QUIZ_META[type].hint} · ${type === "mixed" ? 15 : 10} 题`}
                      ariaLabel={`开始${QUIZ_META[type].title}测验`}
                      onClick={() => onOpenQuiz(type)}
                    />
                  ))}
              </div>
            </div>
          ))}
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            输入输出用词库例句与词块句型出题；口语写作只保存造句与自评，不自动批改。答错自动进生词本提前抽查。
          </p>
        </section>

        <section className="mt-7" aria-label="入口诊断">
          <SectionTitle>入口诊断</SectionTitle>
          <div className="overflow-hidden rounded-[16px] bg-[var(--surface)]">
            <Row
              first
              icon={GraduationCap}
              iconCls="bg-[#34c759]"
              title={home.diagnosticInProgress > 0 ? "继续入口诊断" : "入口诊断"}
              subtitle={diagnosticSubtitle}
              ariaLabel={
                home.diagnosticInProgress > 0
                  ? `继续入口诊断，已答 ${home.diagnosticInProgress} / 180`
                  : "开始入口诊断"
              }
              onClick={onOpenDiagnostic}
            />
          </div>
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            含词块自检；答对进熟词本、眼熟与不会进生词本，断点续做不丢进度。
          </p>
        </section>
      </div>
    </div>
  );
}
