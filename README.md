# 英语单词学习应用 — 源码说明

一个面向安卓手机与平板（响应式，手机单栏底部导航 / 平板左侧导航栏 + 双栏）的
英语学习应用：11,000 词词库、1,100 条词块、400 条句型（搭配 300 + 语法 100），
生词本/熟词本统一生熟模型、四格评分（忘了/模糊/记得/秒懂）驱动抽查间隔，
另有入口诊断、测验中心、专项练习、拼读/句法知识专栏与统计。

## 架构：词库是底座，课程是练习的组织单位

- **词库 = 数据底座**：浏览/搜索/筛选/生熟本/收藏/详情/音素，只看不练；
  全局进度只有一份（`word_progress` / `chunk_progress` / `pattern_progress` /
  `custom_progress`），同词在多门课里只学一次、各课都算数。
- **课程 = 对底座条目的有序引用**，不复制词条与进度。内置课（默认队列 /
  CEFR 分层 / 目标画像 / 词块 / 搭配句型 / 语法句型）由规则生成引用清单，
  自定义课程可粘贴/上传词表导入（未匹配可建自定义词条入基座扩展），
  课程进度 = 引用与全局进度的交集实时计算。
- **底栏四项：今日 / 课程 / 词库 / 我的**（课程在词库前）。原「内容」页已
  并入课程页：当前课程卡常驻顶部，其下分段「课程 | 练习 | 知识」——
  测验中心与专项练习（随身听/听写/对对碰）是练习段两个独立区，默认当前
  课程范围；拼读专栏、互动音标表、句法专栏在知识段；入口诊断在课程段底部。
- **今日只答「今天学什么」**：当前课程卡 / 今日任务一行 / 大「开始学习」/
  本课复习日历，全部当前课程口径。
- **三态**：当前 = 今日主课；在学 = 计入负荷；归档 = 隐藏。

## 设置口径（真值归一）

- **每日量只认课程**（`courses.daily_amount`，在课程详情改，含完成日期
  双向推算）。「我的」只显示一行只读汇总（当前课每日量 · 在学合计 ·
  负荷约 X/每日分钟），点按跳课程详情。旧全局字段
  `settings.daily_new / chunk_daily / pattern_daily` 保留兼容旧备份导入，
  不再是真值、界面不再编辑。
- **负荷估算按课程口径**：本课今日新词 + 其他在学课程每日量 + 本课到期，
  按深度系数加权（D1/D2/D3、词块、句型各有系数）；今日页与「我的」共用
  同一算法、同一数字，超载时可一键对齐当前课每日量。
- **起始层 / 目标画像随选课同步**：选 CEFR 课同步起始层、选目标课同步
  目标画像（加入在学或设为当前都同步），「我的」只读展示。
- **单组复习上限默认 40**（一次复习组取到期项的上限，课程队列与复习队列
  都受此约束）；每日分钟预算、主攻口音、自然拼读、五步强度、读步、
  学步自动朗读在「我的」学习设置里即时保存。
- 弹性 180 天计划降为统计区折叠参考（周复盘调量直接写当前课每日量），
  不与课程完成推算并列；源码备份 / 旧排期对齐 / 危险区收在「我的」底部
  「数据与维护」折叠区（旧排期为 0 时整块隐藏）。
- 全应用选择控件统一为一行轻量文字按钮 + 底部弹层，无原生下拉框。

本源码由应用内「我的 → 数据与维护 → 下载应用源码 ZIP」打包提供
（脚本 `scripts/pack-source.py`），也同步推送到 GitHub 仓库
`yuanboob/english-learning`。包内/仓库内**不含**任何个人学习数据与数据库
内容（无 `app.db`、无进度/日志/诊断记录）、不含密钥/令牌/环境变量、
不含 `node_modules` 与构建产物。二进制文件不随源码推送：应用图标
`icon.webp` 与源码 ZIP 本身（`client/src/assets/english-learning-app-source.zip`，
由打包脚本在本地生成）不在仓库里。个人数据备份请用应用内的
「导出进度备份 JSON」，与源码是两回事。

## 技术栈

- 前端：React 19 + TypeScript（strict）+ Tailwind CSS v4 + TanStack Query
  + lucide-react 图标 + Recharts（统计图）
- 后端：TypeScript server actions（`server/src/actions.ts`，类型化 RPC，
  请求/响应以 Zod schema 校验），运行于 Bun
- 数据库：SQLite + Drizzle ORM（schema 在 `server/src/schema.ts`，
  迁移在 `drizzle/*.sql`）
- 宿主：本应用原本运行在 Muse 的 web artifact 平台上，客户端与服务端
  通过 `@hatch/space-sdk`（平台私有 SDK，未随包提供）通信：
  `createActionClient`（客户端）、`defineAction` / `ctx.db`（服务端）、
  `SafeAreaTopScrim` / `spaceQueryClient` 等宿主组件。发音用浏览器
  Web Speech API（`speechSynthesis`，英音/美音双音标双发音；读步跟读
  评分用 `SpeechRecognition`，不支持时诚实降级为录音回放 + 自评），
  无第三方音频服务、无外部 API 调用。

## 目录结构

```
.
├── README.md                  本文件
├── package.json               依赖与构建脚本（见下方说明，已做脱敏）
├── space.json                 平台元信息（名称、入口、运行时）
├── tsconfig.base.json         TypeScript 基础配置（strict 等）
├── client/
│   ├── index.html             入口页（含加载兜底）
│   ├── build.mjs              客户端打包（调用 SDK 的 buildClient）
│   ├── tsconfig.json
│   └── src/
│       ├── main.tsx           React 挂载 + QueryClientProvider + 错误边界
│       ├── App.tsx            底栏四项（今日/课程/词库/我的）+ 路由与详情栈；今日四块
│       ├── api.ts             类型化 RPC 客户端（类型来自 server actions）
│       ├── shared.tsx         共享组件/类型/生熟标记/课程口径负荷估算/轻量弹层
│       ├── speech.tsx         发音与顺序朗读（英/美口音、随身听队列）
│       ├── session.ts         会话快照持久化（刷新可续）与安全存储
│       ├── Courses.tsx        课程货架/详情/导入向导/课程学习会话
│       ├── CourseAreas.tsx    课程页练习段（测验中心+专项练习）/知识段/诊断入口
│       ├── FiveStep.tsx       五步学习闭环（学/读/选/拼/写+造句，D1/D2/D3）
│       ├── Dashboard.tsx      完成推算、复习日历与到期日清单
│       ├── Library.tsx        词库（单词|词块|句型、搜索筛选）+ 单词详情
│       ├── AddToCourse.tsx    词库详情「加入课程」
│       ├── StarButton.tsx     收藏星标（与生熟独立）
│       ├── Study.tsx          学新词与到期复习卡（旧队列组件）
│       ├── Chunks.tsx         词块详情
│       ├── Patterns.tsx       句型详情（槽位填空造句）
│       ├── Phonics.tsx        自然拼读拆分渲染（音节分色/字母块/逐节拼读）
│       ├── PhonemeCard.tsx    音素详情卡（44 音素，要领/口型示意/举一反三）
│       ├── PhonemeChart.tsx   互动音标表
│       ├── phonemes-data.ts   44 音素内容库（原创要领/巧记/英美差异）
│       ├── Quiz.tsx           测验中心（认/听/说/写/综合，错题回流生词本）
│       ├── Practice.tsx       专项练习（随身听/听写/对对碰）
│       ├── Diagnostic.tsx     入口诊断（断点续做、推荐 CEFR 课）
│       ├── Modules.tsx        知识专栏与弹性计划参考/周复盘
│       ├── modules-data.ts    拼读 13 条 + 句法 30 项干货内容（静态数据）
│       ├── story-data.ts      拼读故事《字母王国大冒险》内容（静态数据）
│       ├── Me.tsx             我的（设置只读汇总/偏好/统计/数据与维护折叠区）
│       ├── theme.css          iOS 风格设计令牌（浅色/深色跟随系统）
│       └── globals.d.ts       静态资源模块声明
├── server/
│   ├── tsconfig.json
│   └── src/
│       ├── actions.ts         全部服务端动作（队列/评分/课程/诊断/测验/统计/导出等）
│       ├── core.ts            调度/队列/形状等核心逻辑
│       ├── courses.ts         课程引用生成/汇总/导入导出
│       ├── schema.ts          数据库表结构（Drizzle）
│       ├── dataset.ts         数据集解码与类型（词/词块/句型）
│       ├── data.ts            内置数据集入口（拼接 data-part1…8）
│       ├── data-part1…8.ts    11,000 词 + 1,100 词块 + 400 句型
│       │                      （base64 编码的压缩 JSON 分片）
│       └── phonics-data.ts    自然拼读静态数据（英/美各一份，PHONICS_B64，
│                              离线批处理生成，手机端查表渲染）
├── drizzle/
│   ├── 0001_*.sql … 0018_*.sql   数据库迁移（按序执行；0018 为设置真值归一）
│   └── meta/_journal.json        迁移日志
└── scripts/
    ├── pack-source.py         生成源码 ZIP（白名单打包 + package.json 脱敏）
    ├── phonics-core.ts        拼读/音节划分核心规则
    └── generate-phonics.ts    由词库 IPA 离线生成 phonics-data.ts
```

未随源码提供：个人数据库与学习数据、平台私有 SDK（`@hatch/space-sdk`）、
`node_modules`、构建产物（`client/dist`、`server/dist`）、审计截图与缓存、
应用图标与源码 ZIP 二进制、数据导入/审计的中间报告、原始上传文件。

## 本地运行 / 构建

原环境（Muse 平台）中的命令（见 `package.json` 的 scripts）：

```bash
bun install            # 安装依赖
bun run typecheck      # tsc --noEmit（client + server）
bun run build          # build:server（bun build actions.ts）+ build:client
```

**重要**：脱离平台后不能直接 `bun install && bun run build` 跑起来，
原因有二：

1. `@hatch/space-sdk` 是平台私有包，不在 npm 公共注册表上，源码中
   `package.json` 已将其写为占位 `file:./space-sdk.tgz`（未随源码提供）。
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
- 数据库：新建空 SQLite 库后按序执行 `drizzle/0001…0018_*.sql`
  （或用 drizzle-kit 按 `server/src/schema.ts` 生成），即得全部表结构；
  词库/词块/句型/拼读数据是内置静态数据，不需要预置数据行，
  首次打开会自动建默认设置行与内置课程行。
- 其余依赖均为 npm 公共包，版本见 `package.json`
  （lucide-react 已由平台内部路径改为公共版本 0.469.0）。

## 数据说明

### 内置静态数据集（随源码提供，非个人数据）

- `server/src/data.ts` + `data-part1…8.ts`：11,000 词（词形、英/美音标、
  CEFR 层、主题、中英释义、例句、搭配、词族、同反义、记忆提示、价值分与
  学习队列序）、1,100 词块（类型/分类、音标、释义、例句、变体主从关系）、
  400 句型（搭配 300 + 语法 100，框架、槽位、例句）。
  `server/src/dataset.ts` 负责解码并给出 `Word` / `Chunk` / `Pattern` 类型。
- `server/src/phonics-data.ts`（`PHONICS_B64`）：每词英/美两份拼读拆分
  （音节拼写 + IPA 片段 + 重音 + 核心组合范围 + 音节类型 + 字母块），
  由 `scripts/generate-phonics.ts` + `scripts/phonics-core.ts`
  以词库 IPA 为真值离线生成；音形不规则词标为特例词、整音记不硬拆。
- `client/src/modules-data.ts` / `story-data.ts` / `phonemes-data.ts`：
  拼读专栏 13 条、句法专栏 30 项、拼读故事与 44 音素的干货内容。

### 数据库表（只存学习者个人状态，源码内无数据行）

| 表 | 用途 |
| --- | --- |
| `settings` | 学习设置单行：每日分钟预算、单组复习上限（默认 40）、起始 CEFR 层、目标画像、主攻口音、自然拼读/读步/自动朗读开关、五步强度、当前课程；旧全局每日量字段仅兼容旧备份 |
| `courses` / `course_units` / `course_items` | 课程（内置/自定义、每日量真值、模式、封面、在学/归档三态）与自定义课程的单元/引用（课内备注与释义覆盖只在本课显示） |
| `custom_items` / `custom_progress` | 导入时新建的自定义词条（基座扩展）及其进度（同构生熟模型） |
| `import_batches` | 导入批次（支持整批撤销，不动已有进度） |
| `session_state` | 学习/复习/测验会话快照（队列+位置+已答，刷新可续） |
| `word_progress` | 单词进度：生熟本（`familiarity` new=生词本/known=熟词本，互斥）、置信档、抽查日 `due_at`、间隔、计数、收藏 `starred`（与生熟独立） |
| `chunk_progress` / `pattern_progress` | 词块 / 句型进度（同上模型） |
| `review_log` | 评分/流转日志：事件类型（首学/正式抽查/同组巩固/提前练习/手动/测验/诊断）、评分、反应时、间隔与置信度前后值、撤销快照 |
| `diagnostic_state` / `diagnostic_results` / `diagnostic_chunk_results` | 入口诊断断点答案、诊断结果与词块自检结果 |
| `user_sentences` | 学习者为词/词块/句型自造的句子（下次抽查回显） |
| `course_state` / `course_lessons` | 弹性 180 天参考计划起始日；旧课时表（保留溯源） |
| `module_progress` | 知识专栏条目状态（unseen/seen/practiced） |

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
