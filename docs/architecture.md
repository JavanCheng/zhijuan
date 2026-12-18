# 架构设计

## 1. 目标与约束

- **单机可用**：一台机器、一个进程、一个 SQLite 文件即可完成全部教学流程。
- **零外部依赖**：不需要数据库服务、Redis、Docker、CDN、外网。
- **答错不冤枉、改分可追溯**：自动评分给出证据（每空命中、每个测试点输入/输出/耗时），人工改分写审计。
- **两端同源**：题型定义、答案校验、判分规则只维护一份。

非目标（当前版本）：多租户、公网高并发、容器级代码沙箱、题库组卷。

---

## 2. 总体架构

```text
┌──────────────────────────── 浏览器 ────────────────────────────┐
│  管理员 /admin/*   教师端 /teacher/*   学生端 /student/*         │
│  React 19 + antd v6 + Tailwind CSS v4 + ECharts 6              │
└───────────────┬────────────────────────────────────────────────┘
                │ fetch /api/*（同源，Cookie 会话）
┌───────────────▼────────────────────────────────────────────────┐
│ Fastify 5（server/index.ts）                                    │
│  ├─ 静态托管 dist/ + SPA 兜底（非 /api 全部回 index.html）        │
│  ├─ routes/auth       管理员/教师/学生登录、退出、me、runtime      │
│  ├─ routes/admin      教师账号：新增、编辑、启停、批量             │
│  ├─ routes/teacher    考试、批改、发布；历史兼容解析与题目编辑    │
│  ├─ routes/classes    管理员班级/名册/导入；教师只读 overview      │
│  ├─ routes/analytics  学情看板、学生画像                          │
│  ├─ routes/papers     试卷资产：新增、内容编辑、版本、使用记录     │
│  ├─ routes/paper-import 试卷库 Word / AI 解析预览（不写库）        │
│  ├─ routes/resources  教学资源：内置模板、上传、下载              │
│  ├─ routes/media      题目图片读取（内容哈希文件名）              │
│  ├─ routes/ai         教师 AI 配置                                │
│  ├─ routes/ai-import  历史兼容：考试侧 AI 解析（产品入口已移试卷库）│
│  └─ routes/student    取卷、草稿、提交、成绩                      │
└───────┬───────────────────────┬────────────────────────────────┘
        │                       │
┌───────▼────────┐      ┌───────▼────────────────────────────────┐
│ node:sqlite    │      │ grading worker（同进程，400ms 轮询）    │
│ data/app.db    │      │  ├─ shared/grading.ts（纯函数，客观题） │
│ WAL 模式       │      │  └─ runner/run.ts（子进程跑代码）       │
└────────────────┘      └────────────────────────────────────────┘
```

设计取舍：

| 选择 | 原因 |
| --- | --- |
| Fastify 而非 Next.js | 前后端职责清晰，SSR 对本场景无收益 |
| SQLite（`node:sqlite`）而非 Postgres | 单机形态零运维；SQL 兼容，量大可平滑迁 PG |
| DB 表当队列而非 Redis | 少一个常驻服务；单机几十人规模完全够用 |
| 评分 worker 后台轮询而非请求内同步 | 代码题可能跑数秒，不阻塞提交请求；同进程实现，少一个常驻服务 |
| 自托管 Python 运行时 | 内网无外网也能评测；可用 `PYTHON_BIN` 覆盖 |

---

## 3. 关键流程

### 3.0 登录、名册与教师账号

```text
管理员 /admin/login
  → POST /auth/admin/login { username, password }
  → 校验 role = admin + scrypt 口令 + is_active
  → 签发 HttpOnly Cookie

教师 /teacher/login
  → POST /auth/teacher/login { username = 手机号/账号, password }
  → 校验 role = teacher + scrypt 口令 + is_active
  → 新教师由管理员创建：username = phone，初始 password = phone
  → 签发 HttpOnly Cookie

学生 /student/login
  → POST /auth/student/login { name, studentNo }
  → 校验 role = student、student_no + name 与名册完全匹配、is_active = 1
  → 未在名册中 / 已停用 → 401 / 403
  → 签发 HttpOnly Cookie

管理员创建教师
  → POST /admin/teachers { name, phone }
  → 手机号唯一，写入 users.role = teacher、username = phone、password_hash = scrypt(phone)

管理员导入名册
  → POST /admin/students/import/preview（multipart：.xlsx / .xls / .csv）
  → server/import/students.ts 解析表头、兼容「工作表名=班级」
  → 行级校验（必填、长度、文件内学号唯一）
  → 有错误：整批不写入，返回 errors[]
  → 无错误：返回 summary 与预检令牌（HMAC 绑定管理员、文件哈希与当前名册快照，15 分钟有效）
  → POST /admin/students/import + x-roster-preview
  → 事务内创建缺失班级、按学号新增/更新学生、is_active = 1
  → 返回 summary（读取行数、新建/更新/调动/恢复人数）
```

> 权限边界：`requireAdmin` 只放行 `role='admin'`，`requireTeacher` 只放行 `role='teacher'`。
> 管理员与教师互不越权；教师接口不接受管理员会话，管理员接口也不接受教师会话。
> 班级与学生资产只有管理员写接口。教师端班级页和发布范围读取 `GET /teacher/classes/overview`，只返回已分班且启用的学生和有启用学生的班级；批改台名单读取 `/teacher/exams/:id/roster`，学情筛选项以 `/teacher/analytics` 响应中的本场 `scope` 为准，`/teacher/analytics/meta` 仍提供考试与兼容的全局班级 / 学生全集。后两者用途不同：`roster` 含发布快照中的未开始学生，`analytics/meta` 为保留历史成绩对比仍包含停用学生与空班级，不能当作“教师班级资产页”的可见范围。

### 3.1 试卷库与出卷

试卷库（`/teacher/papers`）是题目内容的唯一产品入口。

```text
新增试卷
  → POST /teacher/papers/import（Word：标准 / 题目答案分开）或 /ai-import（AI）
  → 只返回 ImportResult 预览，不写库
  → 前端逐题核对；错误阻断确认、警告提示
  → 手动新增 / 编辑单题
  → POST /teacher/papers（试卷信息 + 题目）写 papers / paper_versions v1
编辑试卷
  → PUT /teacher/papers/:id/content（内容变化时追加不可变版本）
新建考试
  → POST /teacher/papers/:id/exams（复制当前版本；写 paper_usages，固定 paper_version_id）
  → POST /teacher/exams/:id/publish { audience }
       → snapshotAudience：应考学生快照到 exam_participants
       → 已关联试卷的考试不再改写试卷版本
  → POST /teacher/exams/:id/withdraw（仅 published 且无 submission）
       → 清空 exam_audiences / exam_participants，回到 draft
  → POST /teacher/exams/:id/close { action: 'collect' | 'discard' }
  → POST /teacher/exams/:id/publish-results（全部答卷定稿后）
  → DELETE /teacher/exams/:id（任意状态，连同答卷与评分任务）
```

未发布时可用 `PATCH /teacher/exams/:id` 修改标题、说明、时长与开始 / 结束时间；题目内容由试卷库管理，不在考试端修改。发布后必须先把无人作答的考试撤回为 draft 才能继续改考试信息。撤回不会删除创建时已有的试卷版本；删除考试会级联清理题目、应考名单、答卷与评分任务，但同样保留试卷库中的试卷资产。

发布范围的两种形态：`{ type: 'classes', classIds }` 按班圈选启用学生，`{ type: 'school' }` 圈选全部启用学生；名单在发布瞬间固定，之后新增或调班的学生不会自动加入。未带发布范围的历史考试没有 `exam_audiences` 记录，对所有启用学生可见（兼容旧数据）。

考试创建时固定所选试卷版本；发布只固定应考名单，不再重新生成试卷版本。为兼容历史数据，未关联试卷的旧考试在发布时仍会兜底沉淀为试卷资产。

解析阶段不写库，避免半成品污染试卷；只有保存试卷时才写入版本。`.docx` 由 mammoth 转 HTML 并保留图片，旧版 `.doc` 由 word-extractor 读取正文文字；两种格式接入同一套模板 / 真实卷解析器，预览会提示 `.doc` 不保留图片与复杂版式。图片按内容哈希去重写入 `data/media/`，试卷内容只保存引用地址，避免题干、试卷版本和学生取卷接口被 base64 撑大。试卷资产保存的是**不可变内容快照**，考试是快照的一次实例化：创建考试时复制当前版本；在试卷库编辑只追加版本，不改动已创建考试。

### 3.2 作答与评分

```text
学生 GET /student/exams/:id
  → 无记录则创建 submission(in_progress)，返回裁剪后的题目（无答案、无隐藏用例）
  → 前端 900ms 防抖自动保存 PUT /student/submissions/:id/draft
  → 提交 POST .../submit（幂等；已提交直接返回当前状态）
       → 补齐未作答题目的空记录
       → submission.status = grading
       → grading_tasks 插入 pending
  → worker 轮询取任务 → 逐题判分 → 写 answers.auto_*
       → 客观题自动确认（final_score = auto_score）；代码题未满分保留复核
       → 主观题调用教师配置的 AI 初评，写 final_score + autoDetail.aiGraded
       → AI 未配置 / 调用失败 / 返回非法 JSON：保留人工评分
       → submission.status = graded
       → 失败时 task = failed、submission 回到 submitted，教师可重试
  → 学生端轮询 /student/submissions/:id 直到 graded
```

主观题 AI 初评按「一份答卷一次批量请求」执行（每批最多 8 题），只发送题号、题型、题干纯文本、参考答案、学生作答与本次需要评价的分数上限，不发送学生姓名。模型输出按不可信输入处理：解析 JSON、按 seq / questionId 匹配、分数夹到 `[0, maxScore]`。AI 初评分直接写入 `answers.final_score` 并在 `auto_detail_json` 标记 `aiGraded`、`aiComment`、`aiBaseScore`；教师改分后以 `final_score` 为准，原始 AI 标记保留。

考试结束时教师选择未交草稿的处理方式：`collect` 用最后保存的答案排队评分，`discard` 把答卷标记为 `discarded`（保留草稿便于审计，但不计入成绩与看板）。学生端倒计时取「开始时间 + 时长」与 `end_at` 的较早者；服务端在取卷、保存草稿和提交时都校验同一截止时间，留 60 秒网络宽限，避免只靠前端计时器。

### 3.3 校准与发布

```text
教师 GET /teacher/exams/:id/roster（考试进行中每 3.5 秒刷新）
  → 发布时固定的完整应考名单，LEFT JOIN submissions；未开始学生也显示
  → 打开单份答卷：题目 + 学生答案 + 自动评分证据
  → PATCH /teacher/answers/:id { finalScore, comment }
       → 更新 answers.final_score
       → 重算 submission.final_score = Σ COALESCE(final, auto)
       → 写 audit_logs
  → 自动分与 AI 初评分已由 worker 定分；GET/POST /teacher/exams/:id/confirm-auto 仅保留为补确认接口
  → GET /teacher/exams/:id/progress（未开始 / 进行中 / 评分中 / 异常 / 待复核 / 已定稿）
  → POST /teacher/submissions/:id/retry-grading（仅评分失败时）
  → POST /teacher/exams/:id/publish-results
       → 必须已结束、有已交卷成绩，且没有进行中 / 评分中 / 异常 / 待复核的答卷
```

「待复核」由 SQL 表达式统一判定（`server/grading/review.ts` 的 `reviewRequired`）：`needs_manual`、简答题、自动分为空、代码题未拿满分、AI 初评失败（`needsManual`）、或运行时异常（`runtimeError`）的答题记录。代码题部分分仍保留人工复核；AI 初评成功的题因已有最终分，不会再进入待复核。发布成绩前的门槛与批改台、进度统计使用同一口径，避免前端各算一套。

未作答的主观题在评分时直接记 0 分，不进入 AI 初评，也不阻塞发布。未配置 AI 时，主观题保留为人工评分；批改台会提示配置入口。

服务启动时还会对历史答卷做一次幂等补确认：把无需复核的 `auto_score` 补写为 `final_score`，避免升级后因为「确认全部自动分」入口消失而卡住旧数据；需要人工处理的题不受影响。

### 3.4 图片与媒体

- 标准 Word 录入中，`.docx` 里的图片由 mammoth 转成 `data:image/...`，录入接口在返回预览前统一外置为 `/api/media/<32位哈希>.<ext>`，并返回「已提取并保留 N 张题目图片」提示。AI 录入也保留 `.docx` 图片：抽取时原位变成 `[[IMG_n]]` 占位符，解析后再回填为站内地址；EMF/WMF 先转成白底 JPEG。旧版 `.doc` 只提取正文文字，不包含图片。
- `data/media/` 与 `data/app.db` 同级；文件名取内容哈希，同一张图跨试卷/版本只存一份。`GET /api/media/:name` 只接受哈希文件名，命中后返回 `immutable` 长缓存。
- 题干、答案解析、大题材料中的 `<img>` 都走同一套外置逻辑；保存整卷、单题编辑时也会再次外置，兼容旧客户端直接提交 data URI。
- 手动新增题目可上传图片，编辑题干支持粘贴截图；题目列表对大题/小题图片显示缩略图，点击可放大。

### 3.5 试卷资产与教学资源

```text
试卷库 /teacher/papers
  → GET /teacher/papers（列表；含使用考试关联，页面按使用情况筛选与搜索）
  → POST /teacher/papers（新增试卷：试卷信息 + 题目内容）
  → POST /teacher/papers/import（Word 解析预览，不写库）
  → POST /teacher/papers/ai-import（AI 解析预览，不写库）
  → GET /teacher/papers/:id（当前内容 + 版本历史 + 使用记录）
  → PUT /teacher/papers/:id/content（保存编辑后的内容；写不可变版本）
  → POST /teacher/papers/:id/exams { title, durationMin }
       → 复制当前版本到新考试（questions / test_cases / sections）
       → 写 paper_usages，固定 paper_version_id
  → PATCH /teacher/papers/:id（名称、学科、年级、标签）
  → DELETE /teacher/papers/:id（删除试卷；历史考试与成绩保留，版本与使用记录随之清理）

教学资源 /teacher/resources
  → GET  /teacher/resources（内置模板 + 教师上传；支持 includeInactive）
  → POST /teacher/resources（multipart，落盘 data/resources/，元数据入库）
  → PATCH/DELETE /teacher/resources/:id
  → GET  /teacher/resources/:id/download（明确下载才累计次数）
```

设计取舍：

- **版本不可变**：每次保存写入 `paper_versions`，不覆盖旧版本；考试使用记录固定到具体版本，保证“这份成绩用的是哪一版试卷”可追溯。
- **考试是实例**：从试卷库新建考试时复制当前版本；考试端不编辑题目，试卷库后续编辑只追加版本，不改动已经创建的考试。
- **试卷库是题目内容唯一入口**：新增、Word / AI 解析、手动录入与试卷编辑都在试卷库完成。新考试必须从试卷库选择试卷，发布只固定应考名单，不再改写已关联的试卷版本；未关联试卷的旧考试发布时仍保留兜底沉淀逻辑。考试创建时固定所选版本，发布后在试卷库修改不会影响它；历史考试与成绩不随试卷删除而改变。
- **资源与模板同源**：题目模板、名册模板、真实卷样例都登记为教学资源；下载统一走资源接口，页面只负责展示说明与明确的下载动作。

### 3.6 学情看板

```text
教师 GET /teacher/analytics/meta
  → 可选考试（已发布 / 已结束，带 gradedCount）、全部班级、全部学生（兼容回退）
教师 GET /teacher/analytics?examId=&classIds=&studentIds=
  → loadExamRoster() 与批改台共用：发布名单快照 / 历史回退 → 本场 scope
  → 班级、学生筛选先按 scope 裁剪，再用于所有统计
  → 进度：应考 / 作答中 / 已交 / 已评 / 待批改 / 评分异常 / 待校准 / 未交
  → 成绩：KPI、分数段；仅 submissions.status = 'graded'
  → 题目：得分率、满分率、零分率、未作答、选项分布、大题摘要、题型摘要
  → 学生：已评成绩 / 排名 / 待校准，叠加完整应考名单状态
  → 历史：最近 8 场平均得分率趋势、按班级拆分的趋势线
教师 GET /teacher/students/:id/profile
  → 学生历次成绩；班级平均 / 排名按该场开考时班级快照；最近一次逐题对比
教师 GET /teacher/classes/overview
  → 教师班级页 + 发布范围：已分班且启用的学生、有启用学生的班级
  → 不返回停用、未分班、空班级
教师 GET /teacher/exams/:id/roster
  → 批改台完整应考名单：有发布快照时以 exam_participants 为准（含未开始）；
    无快照的历史考试回退为当前启用学生 + 已有提交的停用学生
管理员 GET /admin/classes/overview
  → 完整班级 + 全部学生（含停用、未分班和空班级，仅管理员管理页使用）
管理员 POST/PATCH/DELETE /admin/classes、/admin/students
  → 班级与学生 CRUD；有作答记录的学生删除时转为停用
```

看板数据全部由服务端按当前筛选口径计算，前端只负责渲染 ECharts 选项。应考 / 已交 / 已评等进度统计使用名单与提交状态，成绩类统计只使用已评答卷；待校准属于已评答卷的复核标记。班级比较与学生画像的班级基准都使用开考时快照，不受之后调班影响。

### 3.7 教师 AI 配置

```text
教师 /teacher/ai
  → GET    /teacher/ai/config      读取自己的协议、地址、模型与 Key 末四位
  → PUT    /teacher/ai/config      保存配置（协议类型 + 地址 + 模型；API Key 可选，留空沿用旧 Key）
  → POST   /teacher/ai/test        测试连接；可提交未保存的表单值
  → DELETE /teacher/ai/config      清除配置

其他 AI 功能
  → callTeacherModel(teacherId, messages, options)
       → resolveAiConfig(teacherId) 解密 Key
       → aiChatCompletionsUrl(baseUrl) 归一地址后 POST（OpenAI 兼容）
```

设计取舍：

- **按教师隔离**：`teacher_ai_configs.teacher_id` 是主键，每位教师只读写自己的配置；管理员没有读取 Key 的接口。
- **Key 不明文落库**：API Key 用 AES-256-GCM 加密，密钥由 `data/.secret` 派生；接口和页面只返回末四位提示，保存/测试都不回显 Key。
- **统一调用入口**：其他功能只依赖 `callTeacherModel`，不直接拼 HTTP 或读表；未配置时返回可展示的「请先在 AI 设置中配置」错误。
- **协议可选**：支持 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages、Google Gemini GenerateContent 四种协议；协议决定请求地址、鉴权头和响应解析方式。
- **DeepSeek 思考模式**：官方 `deepseek-flash` / `deepseek-v4-pro` 默认开启思考模式，`reasoning_content` 会先消耗 `max_tokens`，导致正文为空或 JSON 截断。AI 试卷录入与主观题初评只读取 `content`，因此只对官方 DeepSeek 的这两个模型显式传 `thinking: { type: 'disabled' }`；其他协议不带该字段。
- **自定义地址**：不预置服务商，教师直接填写地址和模型；OpenAI 兼容协议同时覆盖 Ollama、vLLM、学校自建网关等。
- **地址归一**：`baseUrl` 去掉末尾斜杠后，按协议补全 `/chat/completions`、`/responses`、`/v1/messages` 或 `/v1beta/models/<model>:generateContent`；只接受 http/https，且拒绝带账号密码、查询参数或锚点。
- **测试连接**：发送一条最小对话请求（20 秒超时），失败时展示服务端返回的错误；只有与已保存配置一致时才记录测试状态。
- **消费者已接入**：AI 试卷录入（3.8）与主观题 AI 初评（3.2）都通过 `callTeacherModel` 调用教师自己的模型；后续 AI 功能也应复用该入口，不要各自拼 HTTP 或读明文 Key。
- **安全边界**：地址由教师填写、由本机服务端发起请求；公网部署时应在反向代理或网络层限制不必要的出站访问。

### 3.8 AI 试卷录入

```text
教师上传一份或多份 .doc / .docx / .txt / .md 试卷文件（题目、参考答案可分开）
  → POST /teacher/papers/ai-import
  → 提取文本与图片占位符（.docx 用 mammoth.convertToHtml；.doc 用 word-extractor 读正文；.txt / .md 按 UTF-8）
  → 多文件时按文件名标注边界后合并（一次最多 6 份、合计 ≤ 50MB）
  → callTeacherModel(system prompt + 数据围栏内的试卷文本)
       → 首次输出不是合法 JSON 时，附上模型输出要求修正一次
  → parseAiPaperResponse：
       JSON 解析 → 题型/选项/答案/测试点校验 → HTML 清洗 → ImportResult
  → 回填 `[[IMG_n]]` 为 `/api/media/...`，写入 `data/media/`（EMF/WMF 先转白底 JPEG）
  → 返回 ImportResult + sourceText（原卷文本只供前端把它交给第二轮校验）
  → 前端提示「AI 正在校验导入结果…」，POST /teacher/papers/ai-validate（text + 当前 result）
  → callTeacherModel(VALIDATION_PROMPT + 原卷文本 + 当前可编辑字段快照)
       → 仍返回初解析的 raw schema；parseAiPaperResponse 再做类型/答案/分值/测试点/HTML 校验
  → 对比校验前后字段，把遗漏直接补进同一份 ImportResult，附「AI 校验完成」说明
  → 前端复用录入预览（错误阻断、警告提示）
  → POST /teacher/papers / PUT /teacher/papers/:id/content（确认后保存到试卷库）
```

设计取舍：

- **预览不写库**：模型只产出 `ImportResult`；确认后在试卷库新增或编辑页统一保存，复用与 Word 录入相同的题目校验。
- **输出视为不可信**：先尝试严格 JSON（允许 Markdown 围栏和首尾说明），再逐题校验题型、选项、答案范围、填空空位与测试点分值；题干/解析/材料统一过 `sanitize`，非法结构记 error 阻断确认。
- **第二轮 AI 校验**：首轮解析只产生初稿；前端拿到 `sourceText` 后自动再调一次模型，把原卷文本与 `title / sections / questions` 的全部可编辑字段对照，补齐漏题、漏选项、漏答案、漏解析、漏分值或测试点。校验返回的仍是初解析的 raw schema（`answer` 为字母/数组/blanks，而不是 DTO），必须再走 `parseAiPaperResponse`；校验前后的字段变化会统计并写入 `notes`。如果校验结果引入新的 error 或比首轮少图片，服务端会拒绝这次结果并返回 422。校验成功前不打开预览，校验失败走统一错误提示，不回退到未经校验的初稿。
- **校验可见**：AI 面板用真实请求阶段驱动过程文案：首轮请求期间显示「AI 正在解析原卷…」，拿到 `sourceText` 后、第二轮请求期间显示「AI 正在校验导入结果…」。过程区是 `role="status" aria-live="polite"`，请求完成后清除。
- **图片占位，不把图片交给模型**：`.docx` 正文图片原位变成 `[[IMG_n]]` 占位符，由模型按位置写回题干、选项、解析或材料；服务端再把占位符换成站内媒体地址。EMF/WMF 流程图会转成白底 JPEG。模型只看到文字与占位符，不识别图片内容；`.doc` / `.txt` / `.md` 仍不提取图片，文本上限 24,000 字。
- **多文件合并**：多份材料按选择顺序合并成同一份试卷，由模型按题号把参考答案匹配回题目；不会产出多份独立试卷。
- **关闭 DeepSeek 思考**：官方 `deepseek-flash` / `deepseek-v4-pro` 默认先输出思考内容；结构化调用显式关闭，否则思考过程可能耗尽 `max_tokens`，正文为空或 JSON 被截断。
- **一次修复**：首次输出不是合法 JSON 时把原输出和修复要求追加到对话再请求一次；仍失败返回 422，不无限重试。
- **分值兜底**：缺失分值按题型默认值处理并给 warning；测试点合计超过题目分值时按比例压缩，少于题目分值时提示剩余分数无法获得。
- **复用配置**：未配置模型时返回「请先在 AI 设置中配置」；模型、Key 与请求都由服务端处理，Key 不出现在响应或日志里。

---

## 4. 数据模型

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| `classes` | name, grade, sort_order | 班级字典，按 sort_order 展示 |
| `users` | username, password_hash, name, role, phone, student_no, class_id, is_active, teacher_password_state | 三类角色同表：admin / teacher / student；教师 username = phone（手机号唯一），学生通过 class_id 归属班级，student_no 唯一，is_active 控制登录；`teacher_password_state` 区分初始密码（手机号）与教师自改密码 |
| `exams` | title, teacher_id, status, duration_min, start_at, end_at, results_published, sections_json | 状态机 draft↔published→closed（published 无人作答可撤回 draft）；大题材料存 `sections_json` |
| `exam_audiences` | exam_id (PK), type, class_ids_json | 发布范围快照：`school` 或 `classes`；没有记录表示旧版考试，对所有启用学生可见 |
| `exam_participants` | exam_id, student_id (PK), class_id, class_name | 发布瞬间固定的应考名单，含当时的班级名，后续调班不影响本场 |
| `questions` | exam_id, seq, type, stem_html, score, options_json, answer_json, explanation_html, code_spec_json, section_index, needs_manual | `options_json` 可带选项图片；答案与代码配置存 JSON；`needs_manual` 在录入/新增时算好 |
| `test_cases` | question_id, seq, stdin, expected_stdout, score, visible | visible=1 学生可见 |
| `submissions` | exam_id, student_id, status, auto_score, final_score, started_at, submitted_at, graded_at | `UNIQUE(exam_id, student_id)`；状态 in_progress / submitted / grading / graded / discarded |
| `answers` | submission_id, question_id, raw_json, auto_score, auto_detail_json, final_score, comment | `UNIQUE(submission_id, question_id)` |
| `grading_tasks` | submission_id, status, attempts, last_error | pending/running/done/failed |
| `audit_logs` | actor_id, entity, entity_id, action, before_json, after_json, reason | 改分留痕 |
| `papers` | teacher_id, title, subject, grade, tags_json, current_version | 试卷资产元数据；删除不影响历史考试与成绩 |
| `paper_versions` | paper_id, version, content_json, content_hash, question_count, total_score | 不可变内容快照；内容哈希用于避免重复版本 |
| `paper_usages` | paper_id, paper_version_id, exam_id, teacher_id | 哪场考试用了试卷的哪个版本，UNIQUE(exam_id) |
| `teaching_resources` | title, category, file_name, storage_kind, builtin_key, storage_name, download_count, is_active | 内置模板与教师上传资源；内置资源删除为停用 |
| `teacher_ai_configs` | teacher_id, protocol, base_url, model, api_key_cipher, api_key_hint, last_test_* | 每位教师自己的模型服务与协议；Key 加密存储，仅返回末四位 |

约定：

- 时间统一存 ISO 字符串（UTC），前端按本地时区展示。
- `answers.raw_json` 按题型存不同结构（`{key}` / `{keys}` / `{value}` / `{blanks}` / `{text}` / `{language,code}`）。
- `auto_detail_json` 保存可解释证据，教师端直接渲染。
- 题目/测试点删除依赖外键 `ON DELETE CASCADE`，并发一致性靠单进程串行写；删除考试前额外清理 `grading_tasks`，避免评分 worker 留下孤儿任务。
- 老库升级：启动时检测 `users.class_id`、`users.is_active`、`users.phone`，缺失则 `ALTER TABLE`；并尝试创建 `student_no` 与教师 `phone` 唯一索引。一次性数据修复由 `DATA_MIGRATION_VERSION` + `PRAGMA user_version` 控制，只执行一次，避免每次启动重写历史答卷。
- SQLite 启动时设置 `busy_timeout = 5000`；为考试列表、评分任务、审计日志与教师名册补了查询索引。
- 班级/名册不再自动种子化：空库只有管理员。旧版本写入的 3 个演示班 + 36 名学生，仅在「无考试、无提交、数据与演示种子完全一致」时被安全清理，避免用户误以为班级是写死的。
- 管理员升级：旧版 `admin` 账号实际是教师角色，启动时升级为 `role='admin'`（姓名 `Admin`）；若其名下有考试，会先创建一个教师账号（用户名 `teacher`，密码沿用旧密码）承接历史考试，避免数据丢失。旧默认密码 `123456` 会升级为 `yby19980523`，管理员自行改过的密码保持不变。
- 学生登录不验证密码：`student_no + name` 命中名册且 `is_active = 1` 即放行；适用于可信课堂，公网部署需加密码或统一身份认证。
- 管理员名册导入按 `student_no` 做幂等 upsert：已存在则更新姓名/班级并重新启用；文件内重复学号直接阻断整批导入。
- 教师账号由管理员逐个新增：手机号唯一，同时作为登录账号和初始密码；管理员改手机号时，只有仍处于初始密码状态的账号会同步新密码。
- 删除教师前检查考试数与试卷资产数：任一大于 0 就拒绝（提示改用停用），不会级联删除成绩；删除时只解除教学资源的上传者关联。
- 应考范围：发布时写 `exam_audiences` + `exam_participants`；学生列表、取卷、提交都通过 `hasAudienceAccess` / `studentCanAccess` 校验。没有 `exam_audiences` 的历史考试视为对全部启用学生开放。
- 评分「待复核」口径集中在 `server/grading/review.ts` 的 `reviewRequired`，批改列表、进度统计、发布门槛共用，避免各处 SQL 漂移。
- 上传上限：请求体 55MB、multipart 单文件 50MB / 最多 6 个文件；AI 试卷多份合计 ≤ 50MB，标准试卷与教学资源单文件 20MB，名册 10MB，单题图片 10MB。超过上限由 Fastify 或路由返回 413 / 400。
- AI 配置：`teacher_ai_configs` 每位教师一行，Key 为 AES-256-GCM 密文 + 末四位提示；加密密钥由 `data/.secret` 派生，换机或删除该文件后旧 Key 无法解密。

---

## 5. 判分设计

### 5.1 分层

```text
shared/grading.ts       纯函数：归一化、客观题判分、未作答判断
server/grading/worker.ts 编排：取任务、代码执行、落库、汇总
server/runner/run.ts     执行器：进程、超时、输出截断、清理
```

客观题判分不依赖数据库与网络，可被前端预览或其他服务复用。

### 5.2 新增一种题型

1. `shared/types.ts`：`QuestionType` 加枚举 + `AnswerSpec` 加分支。
2. `shared/grading.ts`：加 `gradeObjective` 分支（若可自动判分）。
3. `server/import/type-map.ts`：加题型别名；`server/import/docx.ts`（模板格式）与 `server/import/paper.ts`（真实试卷格式）各补答案解析与校验。
4. 前端：`src/pages/student/Exam.tsx` 的 `QuestionInput` 加渲染，`src/format.ts` 的 `formatStudentAnswer` / `formatAnswerSpec` 加展示，`src/ui.tsx` 的 `TYPE_LABEL` / `TYPE_TONE` 补一条。
5. `server/question-content.ts` 的 `questionSchema` / `server/routes/teacher.ts` 手动新增校验补题型分支，`needs_manual` 判定同步。

### 5.3 大题（材料题）与部分分

- 大题存在 `exams.sections_json`，题目只用 `questions.section_index` 引用；材料（含图片、表格）由组内小题共用，学生端与批改台只渲染一次。
- `AnswerSpec` 的可选字段承载真实卷的判分规则：`choice.missedDeduct`（多选漏选扣分）、`fill.blankScores`（逐空分值）、`fill.manualBlanks`（言之有理 → 人工）。
- `questions.needs_manual` 在录入时算好（简答、无测试点的代码题、含人工空的填空），供批改列表统计「待人工复核」。

### 5.4 代码题

- 每个测试点单独一次执行（隔离彻底、互不影响），超时后 `taskkill /T` 结束进程树。
- 时间限制取自 `CodeSpec.timeLimitMs`（默认 2000ms），执行器再夹到 200–15000ms；stdout/stderr 各截断到 256KB，临时目录在结束后异步清理。
- 未作答直接 0 分，不启动进程。
- 运行时缺失时写入 `runtimeError`，题目记 0 分且界面明确提示，不静默失败。
- 输出比对：`\r\n`→`\n`、去行尾空白、去末尾空行、`trim`。
- **隔离现状**：子进程使用环境变量白名单（`PATH` / 临时目录 / 编码等），不再透传服务端配置或密钥；但仍与服务同用户，没有网络隔离、容器隔离，`CodeSpec.memoryLimitMb` 只是预留字段，执行器未强制。仅适用于可信内网，加固方向见「扩展点」。

---

## 6. 前端结构

- 路由按角色分区，`RequireRole` 负责未登录跳转与越权重定向；管理员/教师/学生分别跳转 `/admin/login`、`/teacher/login`、`/student/login`，`/login` 为入口选择页。
- 数据获取用 `fetch` 封装（`src/api.ts`），页面自行管理状态，未引入额外状态库。
- 管理员端：与教师端共用 `WorkspaceShell`，通过 `admin` 分支切换导航（工作台 / 教师账号 / 班级与学生）、角色色与账户菜单；管理员和教师都可以修改自己的密码。
- 页面按路由懒加载，工作台壳保持常驻；顶层 `ErrorBoundary` 捕获渲染异常，`api.ts` 遇到 401 统一清空会话并回到对应登录页。
- 教师端：考试管理、试卷库、学情看板、班级与学生（只读）、教学资源、AI 设置六个一级入口；考试 → 批改列表 → 单份批改的层级导航，学生画像以抽屉呈现。
- 批改台顶部是考试进度监控：环形图展示已收 / 应收进度，旁边显示未开始 / 答题中 / 已交卷人数、进行中平均答题数、已交卷平均完成度；「正在作答」列表按完成度降序、内部滚动并每 30 秒轮巡。下方表格使用 `/roster` 展示发布时固定的完整应考名单（含未开始），显示每名学生完成度，并支持「未开始」「答题中」等筛选。
- 考试详情：题目内容只读展示，顶部标明试卷来源与版本；题目录入、AI 解析和题目编辑已集中到试卷库。已发布 / 已结束的考试可直接进入本场学情分析。
- 学情看板：首屏显示应考 / 已交 / 已评 / 待批改 / 待校准 / 未交、KPI 与「本场结论」；四个页签分别负责总览、班级、学生、题目。班级页支持跨考试趋势，学生页默认展示全部应考名单并按需对比，题目抽屉展示选项分布与班级差异；筛选与页签写入 URL。
- 班级与学生：管理员端使用完整管理页（班级卡片 + 学生名册表格，支持 Excel/CSV 预检后导入、手动增改、启停、软删除、下载名册模板）；教师端只渲染一张只读学生表（学号 / 姓名 / 班级），仅显示已分班且启用的学生和有启用学生的班级，不呈现 KPI 统计卡片、班级卡片、启停状态、启停筛选和写操作。
- 考试管理：新建考试先从试卷库选择一份试卷；多条考试拼成一组，相邻卡片用 1px 负边距重叠边框；仅首张上方和末张下方保留圆角，中间连接处为直角。桌面端右侧操作列固定 340px 宽，题目信息列因此不会随按钮数量左右漂移。
- 卡片 / 面板内的表格统一用 `TableSurface`：外层留 12–16px 内边距（窄屏 8–12px），表格自身带圆角描边，避免贴住容器边框。
- 试卷库：顶部提供新增试卷、使用情况筛选与搜索，下方是试卷表格；新增页集成 Word（标准 / 分开）、AI 解析和手动录入，编辑页支持逐题编辑与重新录入；表格展示题量、使用考试与最近使用，使用考试可直接跳转，行内「操作」使用纯图标下拉菜单；「预览」打开独立预览页并保留列表筛选，不再使用弹窗。
- 教学资源：和试卷库一致的资产表。顶部是分类、搜索与「显示已停用」筛选（写入 URL），下方用 `TableSurface` 展示资源、文件、下载次数、最近更新与行内操作；资源名可打开详情抽屉。内置模板与教师上传资源同表管理，来源（系统内置 / 教师上传）与上传者跟随资源显示，下载必须显式点击。
- 学生端：列表 → 作答（单题 + 答题卡 + 倒计时 + 自动保存）→ 成绩（轮询至发布）。
- 组件全部来自 **antd v6**（Layout / Menu / Table / Form / Upload / Modal / Statistic / Result 等），通过 `ConfigProvider` 统一主题；`src/tokens.css` 是设计令牌的唯一来源，`src/theme.ts` 把令牌映射成 antd token，`src/appearance.tsx` 负责浅色 / 深色 / 跟随系统。
- **三套角色色**：`[data-ui-role='teacher|student|admin']` 在 `src/tokens.css` 中分别覆盖主要操作色（蓝 / 绿 / 紫），页面与登录页都从 `var(--ui-*)` 取色，不再维护三份 antd 主题对象。角色由路由前缀决定，`src/appearance.tsx` 在渲染时写入 `data-ui-role`；`BrandMark` 的 `tone` 只控制品牌图形渐变。
- 品牌名「智卷」的文字也要跟着角色走：它包在 `<a>` 里，会被 antd 全局链接色染色，所以不能只靠继承。浏览器标签图标同理，`useFavicon(tone)`（`src/favicon.ts`）把 `link[rel=icon]` 换成 `favicon.svg`（蓝）、`favicon-green.svg`（绿）或 `favicon-purple.svg`（紫）；`src/brand.ts` 集中品牌名称与描述。
- 登录页左半使用 `--ui-accent-surface`，因此会随角色（蓝 / 绿 / 紫）变化；左侧主视觉是纯 SVG（`src/pages/loginArt.tsx`），管理员入口复用教师端构图。
- 布局与间距使用 **Tailwind CSS v4** 工具类（未引入 preflight，避免覆盖 antd 基础样式；在 `src/styles.css` 中补了边框与盒模型重置）。
- 图表统一走 `src/charts/Chart.tsx`：按需注册 ECharts 模块（Bar / Line / Pie / Radar + Canvas），`ResizeObserver` 跟随容器缩放；学情看板路由使用 `React.lazy` 拆分，首屏不加载 ECharts。
- 少量无法用组件表达的样式（题干 HTML 排版、代码编辑器、深色工具栏、登录渐变主视觉、侧边栏与图表容器）保留在 `src/styles.css`。
- 所有资源随构建产物打包，运行时不依赖 CDN 或外网。

---

## 7. 一致性与安全

| 风险 | 处理 |
| --- | --- |
| 学生偷看答案 | 服务端 DTO 裁剪，`answer`/`explain`/隐藏用例永不下发；提交前接口无答案字段 |
| 改分无凭据 | 每次改分写 `audit_logs`（操作者、原值、新值、理由） |
| 超时后仍提交 | 取卷、保存草稿、提交都校验「开始时间 + 时长」与 `end_at` 的较早者（留 60 秒网络宽限）；前端倒计时只负责体验 |
| 重复提交 | 提交接口幂等：非 `in_progress` 直接返回已提交状态 |
| 草稿丢失 | 前端 900ms 防抖自动保存 + 离开页面二次确认 |
| 重新录入覆盖成绩 | 已存在提交时拒绝重新录入 / 删题 / 改题型相关字段 |
| 未导入学生登录 | 学生登录仅按 `student_no + name` 查 `role='student'` 且 `is_active=1`，无自助注册 |
| 教师账号来源 | 教师不能自行注册，只能由管理员新增；手机号唯一，停用即无法登录 |
| 学生冒用身份 | 当前为课堂信任模式，姓名+学号可被同学知晓；公网部署需加密码 / 验证码 / SSO |
| 弱口令 | 管理员 / 教师口令均为 scrypt 加盐哈希；默认管理员 `admin/yby19980523`，教师初始密码为手机号，上线前应强制改密 |
| 名册导入污染 | 先解析并做行级校验，任何错误整批不写入；确认导入要求预检令牌（HMAC + 快照），学号 / 教师手机号唯一索引兜底 |
| 考试越权访问 | 学生列表、取卷、提交都校验 `exam_audiences` / `exam_participants`；教师接口按 `teacher_id` 校验归属 |
| 代码滥用资源 | 超时（200–15000ms）、输出上限 256KB、临时目录、Python `-I`、子进程环境变量白名单；**仍无容器 / 网络 / 内存隔离，且与服务同用户**，仅限可信内网 |
| AI Key 泄露 | AES-256-GCM 加密存储，接口只返回末四位；加密根密钥在 `data/.secret`，管理员无读取接口 |
| AI 输出不可信 | 强制 JSON + 逐题校验 + HTML 清洗；预览确认后才入库；提示词要求忽略文本内指令，但模型仍可能出错，必须人工核对 |
| 上传体积 | 请求体 55MB、multipart 单文件 50MB / 最多 6 个；AI 试卷合计 ≤ 50MB，标准试卷与资源 20MB，名册 10MB、图片 10MB |
| 会话 | HMAC 签名 Cookie（httpOnly, sameSite=lax, 7 天） |

---

## 8. 扩展点

| 方向 | 落点 |
| --- | --- |
| 沙箱加固（P0） | 环境变量已清洗；继续设置工作目录黑名单、限制网络与内存，或替换为容器执行；保持 `runProgram` 签名不变 |
| Docker 沙箱 | 实现 `CodeRunner` 接口，替换 `server/runner/run.ts` 的调用处 |
| C++ / Java | runner 增加编译步骤与镜像；`CodeSpec.languages` 已支持多语言 |
| AI 初评增强 | 增加批量复核队列、模型 / 成本统计与按题型开关；现有 `server/grading/ai-grade.ts` 已负责初评分与失败回退 |
| AI 录入增强 | 接入 PDF 文本抽取 / OCR / 多模态模型，处理扫描件与题目图片；在现有 `ImportResult` 管线上扩展 |
| 题库 / 组卷 | 在 `paper_versions.content_json` 之上增加知识点/能力标签，或把题目拆成独立题库表再组卷 |
| Excel 导出 | 看板已提供 CSV；新增 xlsx 可复用 `/teacher/analytics` 的学生行数据 |
| 资源权限 | 当前教学资源为教师共享；如需教研组隔离，在 `teaching_resources` 增加 owner/role 过滤 |
| 补考 / 单独授权 | 在 `exam_participants` 基础上增加单独加考与延长时间字段，发布后仍可追加名单 |
| 学生密码 / SSO | 名册导入时生成初始口令，或接入学校统一身份认证；`users.password_hash` 已预留 |
| 限流与审计 | 认证接口已按「IP + 接口 + 登录身份」限流；后续增加登录失败计数、账号锁定与管理员操作导出；`audit_logs` 已覆盖管理、考试、判分与 AI 配置 |
| 更多学情维度 | 在 `questions` 上增加知识点 / 能力标签，看板按标签聚合；跨考试班级趋势已支持，学生长期关注名单仍可继续扩展 |

---

## 9. 性能备忘

- 单班 40 人 × 3 个代码测试点 ≈ 120 次进程启动，每次约 25ms（Python 求和用例），总耗时约 3–5 秒，可接受。
- 评测串行是刻意选择：避免同时启动大量子进程拖垮教师机；如需加速可把 worker 并发提升到 2–4，但会放大资源峰值。
- 考试列表的进度统计已改为批量查询（固定 2 次），不再按考试逐场产生 1 + 2N 次查询；教师名册的启用/分班过滤已下推到 SQL。
- 前端按路由拆包，主入口只保留壳、登录与共享依赖；`dist/assets` 与字体使用 immutable 长缓存，HTML 使用 no-cache，并对文本资源启用 gzip / brotli。
- SQLite 开启 WAL、`busy_timeout = 5000`，读写并发足够单机课堂使用；所有写操作都是短事务。
