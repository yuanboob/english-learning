# 英语单词学习应用 — 源码说明

一个面向安卓手机与平板（响应式，手机单栏底部导航 / 平板左侧导航栏 + 双栏）的
英语学习应用：11,000 词词库、1,100 条词块、400 条句型（搭配 300 + 语法 100），
生词本/熟词本统一生熟模型、四格评分（忘了/模糊/记得/秒懂）驱动抽查间隔，
另有入口诊断、测验中心、拼读/句法知识专栏、弹性 180 天参考计划与统计。

本源码包由应用内「我的 → 学习概览下方「源码与数据备份」→ 下载应用源码 ZIP」提供，
打包脚本为 `scripts/pack-source.py`。包内**不含**任何个人学习数据与数据库内容
（无 `app.db`、无进度/日志/诊断记录）、不含密钥/令牌/环境变量、
不含 `node_modules` 与构建产物。个人数据备份请用应用内的
「导出进度数据备份（JSON 下载）」，与源码包是两回事。

## 技术栈

- 前端：React 19 + TypeScript（strict）+ Tailwind CSS v4 + TanStack Query
  + lucide-react 图标 + Recharts（统计图）
- 后端：TypeScript server actions（`server/src/actions.ts`，类型化 RPC，
  请求/响应以 Zod schema 校验），运行于 Bun
- 数据库：SQLite + Drizzle ORM（schema 在 `server/src/schema.ts`，
  迁移在 `drizzle/*.sql`）
- 宿主：本应用原本运行在 Muse 的 web artifact 平台上，客户端与服务端
  通过 `@hatch/space-sdk`（平台私有 SDK，版本 0.21.1，未随包提供）
  通信：`createActionClient`（客户端）、`defineAction` / `ctx.db`
  （服务端）、`SafeAreaTopScrim` / `spaceQueryClient` 等宿主组件。
  发音用浏览器 Web Speech API（`speechSynthesis`，英音/美音双音标双发音），
  无第三方音频服务、无外部 API 调用。

## 目录结构

```
.
├── README.md                  本文件
├── package.json               依赖与构建脚本（见下方说明，已做脱敏）
├── space.json                 平台元信息（名称、入口、运行时）
├── tsconfig.base.json         TypeScript 基础配置（strict 等）
├── client/
│   ├── index.html             入口页
│   ├── build.mjs              客户端打包（调用 SDK 的 buildClient）
│   ├── tsconfig.json
│   └── src/
│       ├── main.tsx           React 挂载 + QueryClientProvider
│       ├── App.tsx            四页导航（今日/词库/内容/我的）+ 路由与详情栈
│       ├── api.ts             类型化 RPC 客户端（类型来自 server actions）
│       ├── shared.tsx         共享组件/类型/生熟标记/发音/负荷估算
│       ├── Study.tsx          学新词与到期复习卡
│       ├── Chunks.tsx         词块练习与详情
│       ├── Patterns.tsx       句型练习（槽位填空造句）与详情
│       ├── Library.tsx        词库页（单词|词块|句型三分段、搜索筛选）+ 单词详情
│       ├── Content.tsx        内容页（知识专栏/测验中心/入口诊断入口）
│       ├── Modules.tsx        知识专栏与弹性计划/周复盘
│       ├── modules-data.ts    拼读 13 条 + 句法 30 项干货内容（静态数据）
│       ├── story-data.ts      拼读故事《字母王国大冒险》内容（静态数据）
│       ├── Phonics.tsx        自然拼读拆分渲染（音节分色/字母块/逐节拼读）
│       ├── Quiz.tsx           测验中心（基础/输入输出/冲刺总测，错题回流生词本）
│       ├── Diagnostic.tsx     入口诊断（断点续做、三档落库）
│       ├── Me.tsx             我的（设置/统计/旧排期对齐/数据导出/源码下载）
│       ├── theme.css          iOS 风格设计令牌（浅色/深色跟随系统）
│       └── globals.d.ts       静态资源模块声明
├── server/
│   ├── tsconfig.json
│   └── src/
│       ├── actions.ts         全部服务端动作（队列/评分/诊断/测验/统计/导出等）
│       ├── schema.ts          数据库表结构（Drizzle）
│       ├── dataset.ts         数据集解码与类型（词/词块/句型）
│       ├── data.ts            内置数据集：11,000 词 + 1,100 词块 + 400 句型
│       │                      （base64 编码的压缩 JSON，DATA_B64）
│       └── phonics-data.ts    自然拼读静态数据（英/美各一份，PHONICS_B64，
│                              离线批处理生成，手机端查表渲染）
├── drizzle/
│   ├── 0001_*.sql … 0014_*.sql   数据库迁移（按序执行）
│   └── meta/_journal.json        迁移日志
└── scripts/
    ├── pack-source.py         生成本源码包（白名单打包 + package.json 脱敏）
    ├── phonics-core.ts        拼读/音节划分核心规则
    └── generate-phonics.ts    由词库 IPA 离线生成 phonics-data.ts
```

未随包提供：个人数据库与学习数据、平台私有 SDK（`@hatch/space-sdk`）、
`node_modules`、构建产物（`client/dist`、`server/dist`）、审计截图与缓存、
数据导入/审计的中间报告、原始上传文件。

## 本地运行 / 构建

原环境（Muse 平台）中的命令（见 `package.json` 的 scripts）：

```bash
bun install            # 安装依赖
bun run typecheck      # tsc --noEmit（client + server）
bun run build          # build:server（bun build actions.ts）+ build:client
```

**重要**：脱离平台后不能直接 `bun install && bun run build` 跑起来，
原因有二：

1. `@hatch/space-sdk` 是平台私有包，不在 npm 公共注册表上，包内
   `package.json` 中已将其写为占位 `file:./space-sdk.tgz`（未随包提供）。
   客户端的 `createActionClient` / `spaceQueryClient` / `SafeAreaTopScrim`、
   服务端的 `defineAction` / `ctx.db` / `ctx.invalidateQueries`、
   `client/build.mjs` 的 `buildClient` 都来自它。
2. 服务端动作的宿主（HTTP 路由、SQLite 数据库文件、迁移执行）由平台提供，
   源码里没有独立的 HTTP server 入口。

移植到独立环境（例如做成离线 APK / 自建 Web 服务）需要替换这层胶水，
业务代码本身可复用：

- 客户端：把 `api.ts` 的 `createActionClient` 换成普通 `fetch` 封装
  （或本地直调），`main.tsx` 换普通 `QueryClient`，去掉
  `SafeAreaTopScrim`（或用 CSS `env(safe-area-inset-*)` 代替）；
  打包可用 Vite / Bun.build + Tailwind v4 插件，入口 `client/index.html`。
- 服务端：`actions.ts` 中每个 `defineAction` 是一个
  `(ctx, args) => response` 处理器，请求/响应都有 Zod schema；
  把它们挂到任意 HTTP 路由（如 Hono / Express 的 `POST /actions/:name`），
  `ctx.db<typeof schema>()` 换成 Drizzle + better-sqlite3（或 bun:sqlite）
  的实例即可，`ctx.invalidateQueries` 可做空实现（前端靠 React Query
  主动失效）。
- 数据库：新建空 SQLite 库后按序执行 `drizzle/0001…0014_*.sql`
  （或用 drizzle-kit 按 `server/src/schema.ts` 生成），即得全部表结构；
  词库/词块/句型/拼读数据是内置静态数据（`data.ts` / `phonics-data.ts`），
  不需要预置数据行，首次打开会自动建默认设置行。
- 其余依赖均为 npm 公共包，版本见 `package.json`
  （lucide-react 已由平台内部路径改为公共版本 0.469.0）。

## 数据说明

### 内置静态数据集（随源码提供，非个人数据）

- `server/src/data.ts`（`DATA_B64`）：11,000 词（词形、英/美音标、CEFR 层、
  主题、中英释义、例句、搭配、词族、同反义、记忆提示、价值分与学习队列序）、
  1,100 词块（类型/分类、音标、释义、例句、变体主从关系）、
  400 句型（搭配 300 + 语法 100，框架、槽位、例句）。
  `server/src/dataset.ts` 负责解码并给出 `Word` / `Chunk` / `Pattern` 类型。
- `server/src/phonics-data.ts`（`PHONICS_B64`）：每词英/美两份拼读拆分
  （音节拼写 + IPA 片段 + 重音 + 核心组合范围 + 音节类型 + 字母块），
  由 `scripts/generate-phonics.ts` + `scripts/phonics-core.ts`
  以词库 IPA 为真值离线生成；音形不规则词标为特例词、整音记不硬拆。
- `client/src/modules-data.ts` / `story-data.ts`：拼读专栏 13 条、
  句法专栏 30 项与拼读故事的干货内容（规则、公式、例句与互链）。

### 数据库表（只存学习者个人状态，包内无数据行）

| 表 | 用途 |
| --- | --- |
| `settings` | 学习设置单行：每日新词/分钟/每组复习数/每日词块/每日句型、起始 CEFR 层、目标画像、主攻口音（en-GB/en-US）、自然拼读开关 |
| `word_progress` | 单词进度：生熟本（`familiarity` new=生词本/known=熟词本，互斥）、置信档（low/midLow/midHigh/high）、抽查日 `due_at`、间隔、计数、排期版本 |
| `chunk_progress` | 词块进度（同上模型，`chunk_id` 为文本 id） |
| `pattern_progress` | 句型进度（搭配+语法同表，同上模型） |
| `review_log` | 评分/流转日志：事件类型（首学/正式抽查/同组巩固/提前练习/手动/测验/诊断）、评分、反应时、间隔与置信度前后值、撤销快照 |
| `diagnostic_state` / `diagnostic_results` / `diagnostic_chunk_results` | 入口诊断断点答案、诊断结果与词块自检结果 |
| `user_sentences` | 学习者为词/词块/句型自造的句子（下次抽查回显） |
| `course_state` / `course_lessons` | 弹性 180 天参考计划起始日；旧课时表（保留溯源） |
| `module_progress` | 知识专栏条目状态（unseen/seen/practiced，不打卡展示） |

生熟模型一句话：每个词/词块/句型只有一个生熟状态、两本互斥流转——
忘了（低置信）进生词本 1–3 天后抽查、模糊（中低）进生词本 3–5 天、
记得（中高）进熟词本 30 天起抽查、秒懂（高）进熟词本 60 天起抽查，
区间内按反应时/失败史取天数；正式抽查评模糊/忘了移回生词本重排。

## 重新打包源码

在应用源码根目录执行：

```bash
python3 scripts/pack-source.py
```

脚本以白名单方式把上列源码文件打成
`client/src/assets/english-learning-app-source.zip`
（应用内下载按钮指向该静态文件），并对 `package.json` 做脱敏
（内部文件路径依赖改为公共版本/占位）。改完代码后重跑脚本再构建，
下载到的就是最新源码。
