# AGENTS.md · 智卷（zhijuan）

面向接手开发的人与 AI 编码代理的仓库指南。先读这一页，再按需深入 [README.md](README.md) 与 [docs/architecture.md](docs/architecture.md)。

## 1. 这是什么

「智卷」是单机 / 局域网形态的在线测评系统：管理员建教师并统一导入全校班级与学生名册 → 教师用 Word 或 AI 录入试卷、从已配置班级中选择应考范围 → 学生在线作答 → 客观题自动判分、代码题跑测试点 → 教师逐题校准 → 发布成绩与学情看板。

- 技术栈：React 19 + antd v6 + Tailwind v4 + ECharts 6（Vite 构建）｜ Fastify 5 + TypeScript（tsx 直跑）｜ SQLite（`node:sqlite`）｜ 内置 Python 运行时。
- 单进程、单 SQLite 文件、无 Redis / Docker / CDN / 外网依赖；目标环境是学校机房或教师机。
- 版本：`package.json` 当前为 `0.7.0`；侧边栏显示 `v0.7`。

## 2. 常用命令

```bash
pnpm install
pnpm dev          # Vite :5173 + tsx watch :8787
pnpm build        # 前端构建到 dist/
pnpm start        # 生产模式，默认 8787
pnpm typecheck    # 前端 + 后端 + shared + tests 全量类型检查
pnpm lint         # Oxlint 静态检查
pnpm test         # Node 内置测试运行器（tests/）
pnpm check        # typecheck + lint + test
```

自检脚本按「是否需要服务运行 / 是否需要构建 / 是否使用临时库」区分，详见第 8 节。不要用生产 `data/app.db` 跑会改数据的演示脚本。

## 3. 仓库地图

```text
server/                 后端（Fastify）
  index.ts              启动、静态托管、SPA 兜底、错误处理、路由注册
  db.ts                 schema、ensureColumn / user_version 一次性迁移、默认管理员、查询辅助
  auth.ts / password.ts 签名 Cookie 会话、scrypt 口令
  http.ts               角色守卫、考试归属校验、audit()
  exam-lifecycle.ts     发布名单快照、批量进度统计、收卷排队、服务端时长校验
  serialize.ts          DB 行 → 教师/学生 DTO（`toQuestionTeacher` / `toQuestionStudent`）
  papers.ts             试卷资产：内容快照、版本、使用记录、从资产建考试
  paper-import.ts       Word / AI 试卷解析预览（不写库）
  question-content.ts   题型与整卷校验 schema（考试 / 试卷编辑共用）
  resources.ts          内置教学资源登记、文件读取
  media.ts              data URI 图片外置、内容哈希落盘
  ai.ts                 AI 配置加解密、连接测试、callTeacherModel
  import/               docx（格式分发 + 模板格式）、paper（真实卷）、ai-paper（AI 试卷录入）、ai-images（AI 图片回填）、legacy-doc（旧版 .doc）、html、students、type-map
  runner/run.ts         子进程执行器（Python / Node，环境变量白名单）
  grading/worker.ts     400ms 轮询评分队列、自动定分、AI 初评调度
  grading/ai-grade.ts   主观题 AI 初评：提示词、JSON 校验、失败回退
  grading/review.ts     待人工复核 / 未定分的统一 SQL 口径
  routes/               auth admin teacher classes analytics papers paper-import resources media ai ai-import student
shared/                 前后端共享：types.ts、grading.ts、exam-time.ts、ai.ts、roster-preview.ts
src/                    React 前端
  App.tsx               路由与三端工作台壳（页面级懒加载）
  auth.tsx / api.ts     会话上下文、fetch 封装（401 统一失效）
  ErrorBoundary.tsx     顶层渲染错误恢复
  theme.ts / tokens.css 设计令牌与 antd 主题映射
  appearance.tsx        浅色 / 深色 / 跟随系统
  ui.tsx / format.ts    页面壳、通用组件、展示格式化
  pages/{Login,admin,teacher,student}
scripts/                解析自检、演示数据、接口与浏览器回归
tests/                  单测与解析回归（判分、名册解析、时长、密码、旧版 .doc）
templates/              题目模板 + 真实试卷样例（试卷 / 参考答案）
docs/                   架构、Word 语法、UI 规范、界面截图
.github/workflows/      CI（Node 22.23.5：check + build + 临时库自检）
data/                   运行时数据（gitignored）：app.db / .secret / media / resources
runtime/                内置 Python（gitignored，可选）
```

## 4. 请求与权限模型

- 所有接口在 `/api` 下；`server/index.ts` 统一注册，静态资源与 SPA 兜底在其后。
- 三种角色：`admin`、`teacher`、`student`。守卫在 `server/http.ts`：`requireAdmin` / `requireTeacher` / `requireStudent`，只放行对应角色。
- 教师资源必须按归属校验：考试用 `loadOwnedExam(teacherId, examId)`；试卷资产用 `getPaperRow(teacherId, paperId)`；提交通过 `teacher_id` 校验。新接口不要只凭 id 取数据。
- 管理员负责教师账号与全校班级 / 学生资产（唯一写入口），不参与出卷、阅卷，也没有读取教师 AI Key 的接口；教师只能读取班级与学生的只读单表（仅已分班且启用的学生和有启用学生的班级）、选择应考班级，不能新增、改名、导入或删除班级 / 学生。学情筛选项以 `GET /teacher/analytics` 返回的本场名单快照 `scope` 为准；`GET /teacher/analytics/meta` 仍提供考试列表与兼容的全局班级 / 学生全集，不属于班级资产页的可见范围。
- 学生会话是「姓名 + 学号」课堂信任模式；学生可见性由 `exam-lifecycle.ts` 的 `hasAudienceAccess` / `studentCanAccess` 决定。
- 会话是 HMAC 签名 Cookie（httpOnly, sameSite=lax, 7 天）；`currentUser` 每请求回查 `users.is_active`，停用立即生效。

## 5. 数据与关键不变量

表：`classes`、`users`、`exams`、`exam_audiences`、`exam_participants`、`questions`、`test_cases`、`submissions`、`answers`、`grading_tasks`、`audit_logs`、`papers`、`paper_versions`、`paper_usages`、`teaching_resources`、`teacher_ai_configs`。

改动代码时必须守住这些不变量：

1. **答案不下发**：学生 DTO 只给题干、选项、空数、公开 / 零分样例，绝不包含 `answer_json`、解析、隐藏测试点。新增学生接口时复用 `serialize.ts` 的 `toQuestionStudent`（当前取卷路由已直接调用），不要另写一套裁剪逻辑。
2. **角色与归属**：每个新路由先选守卫；教师数据再校验 `teacher_id`；不要信任前端传入的角色或教师 id。班级与学生资产只允许管理员写（`/admin/classes*`、`/admin/students*`），教师端只保留 `GET /teacher/classes/overview` 只读入口。
3. **发布名单是快照**：发布时写 `exam_audiences` + `exam_participants`；发布后新增 / 调班学生不会自动加入。没有 `exam_audiences` 的历史考试对所有启用学生开放。学生取卷、保存草稿、提交都要走 `studentCanAccess`。撤回发布时必须清空这两张表，避免残留名单。
4. **试卷版本不可变**：`paper_versions` 只追加；内容相同不重复建版本（`content_hash`）。考试是资产的一次实例化，编辑考试不得反向改历史版本。
5. **试卷库是题目内容唯一入口**：新增、Word / AI 解析、手动录入、逐题编辑都在试卷库完成；新考试必须从试卷库选择试卷并复制当前版本。`capturePaperFromExam` 只为未关联试卷的历史考试在发布时兜底，已关联试卷的发布不得改写试卷版本；编辑试卷只追加 `paper_versions`，不得回写已创建考试。试卷不再有维护 / 归档状态；删除试卷只清理试卷、版本与使用关系，不得改动历史考试或成绩。
6. **审计留痕**：人工改分、考试信息修改 / 发布 / 撤回 / 结束 / 删除 / 发布成绩、名册导入、账号增删改 / 重置密码、AI 配置增删改都应写 `audit_logs`。自动确认与 AI 初评的 provenance 写入 `answers.auto_detail_json`（`aiGraded` / `aiScore` / `aiComment`）；新增敏感写操作时补 `audit()`。
7. **事务边界**：一次请求内多表写入用 `tx()`；`queueSubmission`（改提交状态 + 补空答案 + 入队）必须与调用方在同一事务。
8. **迁移可重入**：新增列走 `ensureColumn()`，新增表用 `CREATE TABLE IF NOT EXISTS`，一次性数据修复走 `DATA_MIGRATION_VERSION` + `PRAGMA user_version`，不要在每次启动时无条件扫描历史表。旧演示数据清理只在 `db.ts` 的严格条件下执行。
9. **图片外置**：HTML 中的 `data:image/...` 在录入预览、整卷保存、单题编辑时都要经 `externalizeHtmlImages` / `externalizeQuestionImages` 落到 `data/media/`，数据库只存 `/api/media/<hash>.<ext>`。
10. **录入先预览**：Word / AI 解析阶段不写库；确认后只进入试卷库本地编辑状态，保存试卷时才写入版本。名册导入必须「预检 → 确认」，确认要校验 `x-roster-preview` 令牌；任何行错误整批不写入。
11. **密钥只进不出**：AI Key 用 AES-256-GCM 加密，密钥由 `data/.secret` 派生；接口与日志只允许出现末四位提示。不要打印、回显或把密文写进审计快照。
12. **评分口径单一**：客观题判分只在 `shared/grading.ts`，代码评测、自动确认与主观题 AI 初评只在 `server/grading/worker.ts` / `server/grading/ai-grade.ts`；「待复核」只在 `server/grading/review.ts` 的 `reviewRequired` 定义，批改台 / 进度 / 发布门槛共用。不要在前端重新计算待复核；代码题部分分仍按现有规则待复核，AI 初评成功的题因已有最终分不再进入待复核。
13. **学生代码不可信**：执行器已使用环境变量白名单，但仍与服务同用户，无网络 / 内存 / 容器隔离；不要在此基础上扩大权限或暴露到公网。
14. **AI 输出不可信**：AI 录入的题目必须经过 JSON/题型/答案/HTML 校验并进入预览，确认后只进入试卷库编辑状态，保存试卷时才写版本；主观题 AI 初评同样要解析 JSON、按题号匹配、把分数夹到合法区间，失败时保留人工评分，不能把 AI 失败当成 0 分。AI 理由只写入教师端 `autoDetail.aiComment`，不要当作 `answers.comment` 直接展示给学生。新增 AI 功能时复用 `callTeacherModel`，并处理未配置、超时、坏 JSON 与错误信息脱敏。
15. **术语统一**：教师端题目 / 试卷相关文案统一用「录入」（如「录入题目」「AI 智能录入」「确认录入」），不要用「导入」；班级学生名册仍称「导入名单」。
16. **学情口径**：应考 / 已交 / 已评 / 待批改 / 待校准 / 未交来自本场应考名单与提交状态；成绩、题目、班级均分只统计 `graded`。待校准是已评答卷内的复核标记，不是额外人数。班级横向比较和学生画像的班级基准必须使用开考时 `exam_participants` 快照，不能使用学生当前班级；筛选项使用响应中的 `scope`。

## 6. 编码约定

- TypeScript `strict`，ESM，导入带 `.ts` / `.tsx` 后缀（`allowImportingTsExtensions`）。后端用 `tsx` 直跑，无编译产物。
- 静态检查使用 Oxlint（`pnpm lint`）；项目当前是 TypeScript 7，`typescript-eslint` 尚未支持，不要再引入 ESLint 解析器。
- 类型先行：任何题型、答案结构、DTO 的变化先改 `shared/types.ts`，再改后端与前端。
- 入参校验用 `zod`，错误抛 `HttpError(status, '中文提示')`；错误提示面向教师 / 学生，写清楚「发生了什么、怎么处理」。
- 数据库访问用 `db.ts` 的 `all/get/run/tx`；SQL 参数化，不拼字符串（IN 占位符用现成模式）。
- 前端数据获取用 `src/api.ts` 的 `api/post/put/patch/del`，不引入新的状态库；UI 组件只用 antd v6 + `src/ui.tsx` 既有封装。
- 颜色、圆角、间距走 `src/tokens.css` 的语义变量（`text-ui-primary`、`bg-ui-surface` 等），不要在业务页面写十六进制色值；新增样式优先放对应页面的 CSS 文件。
- 卡片 / 面板内的表格必须用 `src/ui.tsx` 的 `TableSurface` 包住，保留 12–16px 内边距和圆角描边，不能把 `Table` 直接放进 `body padding: 0` 的卡片或 `bodyClassName="px-0 pb-0"` 的面板。抽屉正文已有内边距，可不加。
- 图表和进度必须有圆角/圆头：柱状图和饼图用 `Chart.tsx` 的统一圆角默认值，折线保留 `cap/join: 'round'`，水平进度条用胶囊圆角，环形进度用 SVG `stroke-linecap="round"`；不要新增直角截断的进度弧或硬切分段。实时监控列表超量时用面板内滚动条，按关键指标降序，自动轮巡 30 秒并在悬停/聚焦时暂停。设计规则同步维护在 `docs/ui-design.md`。
- 文案用中文；日期用 `src/format.ts`；金额 / 分数保留两位用 `round2`。
- 注释用中文，解释「为什么」而不是复述代码；与实现不一致的注释视为缺陷，改动行为时同步更新。

## 7. 常见改动路线

### 新增一个接口

1. 选路由文件（`server/routes/*.ts`），加守卫（`requireTeacher` 等）。
2. `zod` 校验入参；需要归属校验就 `loadOwnedExam` / `getPaperRow`。
3. 多表写入用 `tx()`；敏感操作补 `audit()`。
4. 返回 DTO，不要在路由里泄漏答案 / 密文 / 文件路径。
5. 同步 README「接口一览」；如改变数据模型，更新 `docs/architecture.md` 第 4 节。

### 新增一种题型

1. `shared/types.ts`：`QuestionType`、`AnswerSpec`、`QUESTION_TYPE_LABEL`。
2. `shared/grading.ts`：`gradeObjective` 分支（可自动判分时）。
3. `server/import/type-map.ts`：别名与默认分值；`docx.ts` / `paper.ts` 补解析与校验；`ai-paper.ts` 的提示词与转换分支同步。
4. `src/pages/student/Exam.tsx` 的 `QuestionInput`、`src/format.ts` 的展示函数、`src/ui.tsx` 的 `TYPE_LABEL` / `TYPE_TONE`。
5. `server/question-content.ts` 的 `questionSchema` 与 `server/routes/teacher.ts` 的手动新增校验；`needs_manual` 判定。
6. 补一份录入样例 / 自检，并更新 `docs/word-template.md`。

### 新增数据库列

1. `server/db.ts` 建表语句加列（新库）。
2. `ensureColumn('表', '列', '定义')`（老库）。
3. `server/serialize.ts` 与 `shared/types.ts` 同步 DTO。
4. 更新 `docs/architecture.md` 数据模型表。

### 改判分 / 评分规则

1. 只改 `shared/grading.ts`（客观题）或 `server/grading/worker.ts`（代码题编排）。
2. 检查 `reviewRequired`、`needs_manual`、发布门槛是否仍一致。
3. 跑 `pnpm typecheck`、`pnpm smoke`、`node scripts/e2e-real-paper.mjs`，必要时补 `scripts/*-check.ts`。

### 改主题 / 样式

1. 令牌改 `src/tokens.css`，antd 映射改 `src/theme.ts`，交互容器改 `src/appearance.tsx`。
2. 不在页面里写死颜色；三端角色色通过 `[data-ui-role]` 覆盖。
3. 跑 `node scripts/ui-design-check.mjs`，并更新 `docs/ui-design.md`。

## 8. 自检与测试

| 目标 | 命令 | 前置条件 |
| --- | --- | --- |
| 全量检查 | `pnpm check` | 无（typecheck + Oxlint + 单测） |
| 类型 | `pnpm typecheck` | 无 |
| 静态检查 | `pnpm lint` | 无 |
| 单元与解析测试 | `pnpm test` | 无 |
| Word 解析 | `pnpm import:test`（可带两份 Word 文件，支持 `.docx` / `.doc`） | 无 |
| AI 配置加密 / 连接 | `pnpm ai:check` | 无（临时库 + 本地 mock） |
| AI 试卷录入 | `pnpm ai:import-check` | 无（临时库 + 本地 mock，:8797 / :8803） |
| AI 主观题初评 | `pnpm ai:grading-check` | 无（临时库 + 本地 mock） |
| 管理员接口 | `pnpm exec tsx scripts/admin-api-check.ts` | 无（临时库） |
| 考试生命周期 / 试卷新增、编辑与删除 | `pnpm exec tsx scripts/exam-lifecycle-check.ts` | 无（临时库） |
| 名册预检 | `pnpm exec tsx scripts/roster-preview-check.ts` | 无（临时库） |
| 真实卷端到端 | `node scripts/e2e-real-paper.mjs` | 无（临时 DATA_DIR + :8799） |
| 真实卷视觉 | `node scripts/visual-check-real-paper.mjs` | `pnpm build` + 本机 Edge（临时 DATA_DIR + :8799） |
| 管理员浏览器回归 | `node scripts/admin-ui-check.mjs` | `pnpm build` + 本机 Edge |
| 班级发布 / 收卷 UI | `node scripts/exam-lifecycle-ui-check.mjs` | `pnpm build` + 本机 Edge |
| UI 规范 / 无障碍 | `node scripts/ui-design-check.mjs` | Vite + 本机 Edge（拦截 API） |
| 接口冒烟 | `pnpm smoke` | 服务运行中（默认 :8787；Windows PowerShell 或 `pwsh`） |
| 教师端全流程 UI | `node scripts/ui-check.mjs` | 服务运行 + 构建 + Edge |
| 看板 / 响应式 | `node scripts/analytics-check.mjs` | 服务运行 + 构建 + Edge + 演示数据 |
| 页面截图巡检 | `node scripts/visual-audit.mjs` | 服务运行 + 构建 + Edge |

补充：

- `pnpm demo:data` / `pnpm demo:reset` 会直接写 `data/app.db`，只对演示库使用；`--force` 会覆盖提交。
- `pwsh scripts/demo-setup.ps1` 会通过接口创建演示教师、导入模板并发布（该教师已有考试时跳过），同样依赖运行中的服务。
- `ui-check.mjs`、`analytics-check.mjs`、`visual-audit.mjs`、`smoke.ps1`、`demo-setup.ps1` 都会向正在运行的服务写入演示教师 / 考试 / 提交；只对测试实例执行，不要指向真实部署。
- 浏览器脚本使用 `playwright-core` + 本机 Microsoft Edge（`channel: 'msedge'`），不会下载浏览器；CI 或新机器需先安装 Edge。`smoke.ps1` 在 macOS / Linux 需要 `pwsh`。
- 需要隔离时设置 `DATA_DIR` 指向临时目录；`e2e-real-paper.mjs`、`visual-check-real-paper.mjs`、`*-check.ts` 已内置临时库。

## 9. 常见坑

- **端口冲突**：默认 8787；`ai:check` 用 8796 / 8802，`ai:import-check` 用 8797 / 8803，真实卷脚本用 8799。被占用时先停旧进程，不要改脚本里的端口期望。
- **先构建再跑 UI 脚本**：`server/index.ts` 只托管 `dist/`；除 `ui-design-check.mjs`（走 Vite）外，浏览器脚本都需要先 `pnpm build`。未构建时访问 8787 会看到「前端尚未构建」。
- **开发模式代理**：`pnpm dev` 的 Vite 只代理 `/api` 到 8787；直接开 5173 才是开发入口。
- **`data/` 是运行时真相**：删除 `data/` 等于清库；`data/.secret` 丢失会导致已保存的 AI Key 无法解密。
- **上传上限**：请求体 55MB、multipart 单文件 50MB / 最多 6 个文件；AI 试卷最多 6 份、合计 50MB，标准试卷与资源 20MB，名册 10MB、图片 10MB。改上限时同步路由与文档。
- **考试状态机**：`draft ↔ published → closed`；draft 可改考试信息，题目内容统一在试卷库维护；`published` 且没有任何 submission 时可撤回为 draft，撤回清空 `exam_audiences` / `exam_participants`；只有 closed 且全部答卷定稿才能发成绩；已发布考试不能再改发布范围。
- **删除考试**：任意状态都可删，级联清理题目、测试点、应考名单、答卷、答案与 `grading_tasks`；`paper_usages` 随考试删除，但 `papers` / `paper_versions` 保留。
- **试卷录入**：产品入口是试卷库的「新增试卷」；Word / AI 解析只进入预览，确认后保存到试卷库。考试端的旧解析、题目编辑接口仅用于兼容脚本，不要再接回考试页。
- **未交草稿**：结束考试时必须选 `collect` 或 `discard`；`discarded` 保留草稿但不计成绩，不要把它算进「未开始」。
- **自动定分**：worker 在客观题评分后自动写入 `final_score`；代码题未满分仍按 `reviewRequired` 待复核。不要再加回「确认全部自动分」按钮；`confirm-auto` 仅保留为补确认接口。
- **主观题 AI 初评**：AI 初评分直接计入最终分并在批改台标注「AI 初评」；教师改分优先。未配置模型或调用失败时自动回退人工评分，不要把失败当成 0 分。
- **批改台名单**：表格数据源是 `/teacher/exams/:id/roster`，包含发布时固定的全部应考学生（含未开始）；不要再只渲染 `/submissions` 的已开始记录。
- **AI 录入依赖教师配置**：没有配置模型时接口返回 400；接入新 AI 功能时用 `callTeacherModel`，不要绕过 AI 设置或读明文 Key。
- **DeepSeek 思考模式**：官方 `deepseek-flash` / `deepseek-v4-pro` 默认先输出 `reasoning_content` 并占用 `max_tokens`；AI 试卷录入与主观题初评只读 `content`，要传 `thinking: 'disabled'`（仅官方 DeepSeek、仅这两个模型），否则可能空正文或截断 JSON。
- **AI 输出不可直接信任**：AI 录入只生成预览，必须人工核对；改解析规则时补 `ai-import-check`，不要在路由里直接写库或跳过 `sanitize`。AI 初评同样只写教师端初评分，失败回退人工；改评分提示词或解析逻辑时补 `ai-grading-check`。
- **AI 录入两段式**：`POST /teacher/papers/ai-import` 只出首轮结果和 `sourceText`，前端随后必须调用 `POST /teacher/papers/ai-validate`（`{ text, result }`），把校验后的结果交给预览；校验请求返回的仍是初解析 raw schema，必须重新走 `parseAiPaperResponse`，不要信任模型直接回传的 DTO。校验期间保留两段过程文案，校验失败不要回退显示初稿。
- **`memoryLimitMb` 未生效**：执行器只限制时长与输出；不要把它当作安全边界。
- **代码执行环境**：执行器已清洗环境变量，但仍与服务同用户且无网络隔离；新增运行时环境变量不要放进 runner 白名单，公网部署前仍需容器或系统级隔离。
- **管理员密码**：右上角账户菜单支持修改管理员自己的密码；仍没有新增管理员入口。
- **Node 版本**：使用 Node 22.23.5（`.nvmrc`）；Node 20 既跑不了 `node:sqlite`，Vite 8 也可能无法构建。
- **名册 CSV**：CSV 先按 UTF-8 解码，失败再按 GBK 重试；不要改回直接把 CSV 当二进制交给 SheetJS，否则中文表头会乱码并把表头当成学生。
- **登录限流**：认证接口按「IP + 接口 + 登录身份」限流；浏览器回归里大量重复登录可能触发 429，测试时注意换临时实例或降低次数。
- **旧演示数据清理**：`db.ts` 只在「无考试、无提交、班级与学生恰好是旧演示种子」时清理；不要恢复自动灌入演示班级的逻辑。
- **旧版 .doc**：由 `word-extractor` 读正文文字再接入统一的模板 / 真实卷解析器；不支持提取图片与复杂版式，预览必须提示。不要改成依赖本机 Office / LibreOffice 转换。
- **AI 录入的 .docx 图片**：抽取时原位转成 `[[IMG_n]]`，模型只负责把占位符写回题干 / 选项，服务端随后外置到 `/api/media/`；EMF/WMF 用 `emf-converter` 转白底 JPEG。不要把 `.docx` AI 流程改回只调 `extractRawText`。
- **不要提交**：`data/`、`runtime/`、`dist/`、`shots/`、`audit/`、`*.log`（见 `.gitignore`）。

## 10. 完成定义

一次改动完成前，至少确认：

- `pnpm check` 通过；
- 受影响的接口 / 解析 / 判分至少跑一条对应自检；
- 涉及 UI 的改动跑过 `ui-design-check` 或对应浏览器脚本（并检查截图）；
- README（功能 / 命令 / 接口 / 限制）、`docs/architecture.md`（流程 / 模型）、`docs/word-template.md`（解析规则）、`docs/ui-design.md`（样式规范）中受影响的文档已同步；
- 没有把运行时数据、密钥、日志或临时截图带进提交。
- 推送必须双远端：每次推送同一分支都要同时更新 GitHub（`origin`，`git@github.com:JavanCheng/zhijuan.git`）和 Gitee（`gitee`，`https://gitee.com/aplee/zhijuan.git`），两边都成功才算完成；只推一边或任一边失败都不算完成，推送后核对两边远端的提交一致。新环境缺少 `gitee` 远端时先执行 `git remote add gitee https://gitee.com/aplee/zhijuan.git`，常用推送命令为 `git push origin <branch>` 和 `git push gitee <branch>`。

文档地图：用户向 → [README.md](README.md)；架构 → [docs/architecture.md](docs/architecture.md)；Word 语法 → [docs/word-template.md](docs/word-template.md)；UI → [docs/ui-design.md](docs/ui-design.md)。
