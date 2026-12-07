# BeModel 医疗本体平台（复现版）

对开源项目 [bemodel-java](https://github.com/yueyezhufeng/bemodel-java)（Java 21 + Spring Boot 3.3 + MySQL 8）的**完整功能复现**。

本机无 Java/MySQL 环境，复现版保持**架构、数据模型、API 设计、功能与演示数据完全对齐**，技术栈换为 **Node.js 22（Express 5 + PostgreSQL 15）+ Vue 3 + Element Plus + ECharts**。PostgreSQL 随单镜像内置（自装 + 自举建库建表），也可无缝切到外部 RDS；镜像可直接部署魔搭创空间或任意 Docker 环境。

```
物理自治 · 逻辑统一 —— 九套医院业务库数据不搬家，通过「本体 + 映射」建统一语义层
```

## 快速开始

要求：Docker（推荐）或 Node.js ≥ 22 + PostgreSQL ≥ 14。

### 方式一：Docker Compose（推荐）

```bash
# 前端产物不入库，构建镜像前先在本地构建（CI 部署时会自动构建）
cd web && npm ci && npm run build && cd ..
# 生产环境必须显式提供密钥（容器入口也会在数据卷内自动生成一份）
JWT_SECRET=请替换 APP_SECRET_KEY=请替换 docker compose up -d --build
# → http://127.0.0.1:7860（前端由后端直接托管，单端口）
```

镜像内自动：初始化 PostgreSQL → 创建平台库与九个业务库 → 建表 → 播种演示数据 → 启动后端并托管前端。

### 方式二：本地开发

```bash
# 1. 准备 PostgreSQL（示例：库 bemodel_platform + 九个业务库由后端自动创建）
#    需一个具备建库权限的账号，默认 bemodel/bemodel@127.0.0.1:5432，可用 PG_* 环境变量覆盖

# 2. 后端（首次启动自动建库建表 + 播种）
cd server && npm install && npm start
# → http://127.0.0.1:7860（PORT 可覆盖，默认 7860）

# 3. 前端开发模式（可选；生产由后端托管 web/dist）
cd web && npm install && npm run dev
# → http://127.0.0.1:5173（/api 已代理到 7860）
```

### 方式三：魔搭创空间

单镜像即可运行，无需外部数据库：

- 端口暴露 `7860`（`PORT` 可覆盖）；
- 持久化目录需挂载到 `/var/lib/postgresql/data`（否则每次重启演示数据与自举密钥会重建）；
- `JWT_SECRET` / `APP_SECRET_KEY` 可不配，入口脚本会在数据卷 `app-secrets/` 下生成并复用。

**线上演示（已部署）**

- 空间主页：https://modelscope.cn/studios/gsym236998/bemodel-medical
- 公网直连：https://gsym236998-bemodel-medical.ms.show
- LLM 主备密钥通过空间 Secrets 注入（`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`，备路 `LLM_BACKUP_*`），**不写入仓库**；`/api/health` 返回 `llm: configured`
- 魔搭网关禁止 `Authorization` 请求头，应用统一使用 `X-Token` 传递登录令牌
- 探针：`/api/health`（存活，带 `build` 构建标识）、`/api/ready`（就绪，对平台库执行 `SELECT 1`，2 秒预算，失败 503——与存活分开才能区分「进程挂了」和「数据库连不上」）、`/api/diag/xff`（仅在配置了 `DIAG_TOKEN` 时存在，令牌不匹配 403；返回网关对客户端地址头的改写实况，用于实测确定 `trust proxy` 跳数，避免把访客 IP 写进公开日志）
- 可观测（R3）：日志为结构化 JSON 行（每行一个对象，`t`/`lvl`/`msg`/`req`/`err` 字段，敏感字段名自动脱敏，`LOG_LEVEL` 可调）；每个请求分配 16 位请求 ID 并在响应头 `X-Request-Id` 回带，请求日志记录方法/路径/状态/耗时/真实客户端 IP，错误日志按请求 ID 串联
- 真实客户端 IP（R3）：经 `/api/diag/xff` 线上实测——魔搭网关整体覆盖 `X-Forwarded-For` 与 `X-Real-IP`（伪造头被丢弃），链路为「客户端 → 内网跳（172.16/12）→ CGNAT 跳（100.64/10）→ 容器（对端 21.0.0.1）」。`trust proxy` 按网段信任（`TRUST_PROXY` 可覆盖：`false` 关闭 / 正整数按跳数 / 逗号分隔网段），设错方向只会「少信」——限流退化为共用桶，不会把伪造头当真
- 限流（R3）：全局限流每 IP 每分钟 600 次（只拦滥用）；登录 15 次/分钟、注册 5 次/小时、MCP 60 次/分钟（trust proxy 生效后从 120 收紧）；超限返回 429，前端拦截器按信封 `msg` 提示
- 优雅停机：容器收到 SIGTERM/SIGINT 后停止接收新请求，等待进行中的请求最多 20 秒，再关闭连接池退出；入口脚本载入 `server/.env` 时会记录每个配置项来自容器环境变量还是 .env 文件（只记名字不记值），供密钥迁移核对
- 镜像内前端使用本地预构建 `web/dist`，构建机只装服务端依赖（npm 走 npmmirror，apt 走阿里云）

**CI/CD（GitHub → 魔搭自动部署）**

push 到 `main` 触发 `.github/workflows/deploy.yml`：先跑 `server-test`（PostgreSQL 服务容器里的服务端全量测试，失败则不部署），再由 CI `npm ci && npm run build` 重建前端（校验 X-Token 拦截器，杜绝 dist 漏重建）→ 组装部署子集（Dockerfile / server / embed / web/dist，保留平台 meta）→ 推送创空间 master → `POST /openapi/v1/studios/.../deploy` 触发构建 → 轮询状态，直到线上入口 hash 与 `/api/health` 返回的 `build`（本次 commit，经 `server/.env` 的 `BUILD_SHA` 注入）都与本次构建一致——纯后端改动的入口 hash 不变，只比对入口 hash 会让旧实例立刻满足条件、CI 在平台重建期间就报成功。需在仓库 Secrets 配置 `MODELSCOPE_TOKEN`（魔搭访问令牌，写权限）；`monitor.yml` 每 15 分钟监控（取代原 keepalive）：首页可用、入口脚本仅 gzip 协商返回 `Content-Encoding: gzip`、`/api/health` 的 `build` 等于 main 最新 commit（发现意外回退）、每 6 小时一次 `/api/ready`（避免高频访问唤醒托管库）；部署进行中不判定（部署工作流 in_progress 或平台状态非 Running 即视为重建窗口），连续 2 次失败才创建/更新带 `incident` 标签的 Issue 并指派仓库主，恢复后自动关闭；`security-audit.yml` 每周对 server / web / embed 跑 `npm audit --omit=dev --audit-level=high`，高危（high）及以上公告即失败告警。改前端后无需手动 build——CI 会重建；本地直推创空间时仍须先 `cd web && npm run build`。

运行时密钥：全部来自魔搭「空间 Secrets」（平台在容器启动时注入环境变量，入口脚本日志会打印每项来源）。`server/.env` 只携带 `BUILD_SHA` 构建标识，**不含有任何密钥**；创空间仓库历史中的旧 `.env` 明文已全部轮换失效（PG 密码经 Neon API 重置，JWT / APP_SECRET_KEY 换新并重加密数据源密文，账号口令直更数据库）。账号对齐（`SECURITY_*`）已停止注入——账号已落库，后续变更直接改数据库或经空间 Secrets 配置。

**邮箱注册**：登录页支持「邮箱注册」，注册即创建 `VIEWER`（只读）账号并自动登录（`POST /api/auth/register`，bcrypt cost=12、邮箱格式与唯一性校验、注册限流 5 次/小时/IP、密码策略 ≥12 位且不含邮箱/弱口令）。**R4-5（D3 决策，2026-12-06）：试用期默认关闭自助注册**——仅 `REGISTRATION_ENABLED=true` 时开放，账号由管理员建号；注册入口随 `/api/health` 的 `registration` 字段显隐，需要开放时在空间 Secrets 配置该变量即可，无需改前端。

> **部署数据生命周期（重要）**：魔搭创空间每次部署会重建容器，容器内 PostgreSQL（`/var/lib/postgresql/data`，无外部持久卷）随之重置——业务演示库由启动播种重建，但**用户注册/写入的数据不跨部署持久**。因此生产环境**不**播种演示口令账号（`admin123` 等）；若要长期保留注册账号/业务数据，需接入外部持久化 PostgreSQL。

**外部持久化 PostgreSQL（长期保留数据，可选）**：默认容器内 PG 每次部署重置。要长期保留注册账号/业务数据，接入外部托管 PG（推荐 Neon 免费版，支持多 database）即可，应用代码零改动：
1. Neon（https://neon.tech）新建项目，取得连接信息（host/port/user/password/admin 库名）
2. 在魔搭创空间「空间 Secrets」配置 `PG_HOST` `PG_PORT` `PG_USER` `PG_PASSWORD` `PG_ADMIN_DB`（默认 `neondb`）`PG_SSL=true` `JWT_SECRET` `APP_SECRET_KEY`（密钥可用 `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` 生成；`APP_SECRET_KEY` 一旦用于加密数据源凭据不可随意轮换）；可选 `PG_POOL_MAX`（每个连接池的上限，默认 5）、`PG_IDLE_TIMEOUT_MS`（空闲连接保留时长，默认 60000，见「生产验收」第 8 节）、`PG_CONNECT_TIMEOUT_MS`（获取连接超时，默认 10000）与 `PG_QUERY_TIMEOUT_MS`（单条查询超时，默认 120000）
3. push 触发部署；`entrypoint.sh` 检测到 `PG_HOST` 非本地即跳过容器内 PG 自举，直接连外部 PG，并自动建库/播种
4. 验收：注册一个账号 → 再触发一次部署 → 该账号仍能登录（即持久化成功）

**每日备份与恢复（R2）**：私有仓库 [bemodel-backup](https://github.com/yigenfeng0707-netizen/bemodel-backup) 的 `Daily Backup` 工作流每天北京时间 02:30 用 pg_dump 18（与服务端 PG 18 同版本）导出 Neon 生产分支全部非模板库，AES-256 加密后上传到该私有仓库的 Release；保留最近 14 个每日 + 8 个每周备份，包内 `manifest.txt` 记录各表行数供恢复后比对。恢复步骤见该仓库 README；恢复演练的实测记录见「生产验收」第 9 节。

演示账号（仅用于本地复现环境，与原版 V26/V29 一致）：

> 公网实例不得沿用下表口令。公网账号由仓库 Secrets `SECURITY_CREATE_USERS` 预置（`admin`=ADMIN 强随机口令、`demo`=VIEWER 固定口令），另支持邮箱自助注册（默认 VIEWER）；上表仅为本地复现默认种子。

| 账号 | 密码 | 角色 |
|---|---|---|
| admin | admin123 | ADMIN 全部能力 |
| modeler | model123 | EDITOR 建模写操作 |
| reviewer | reviewer123 | REVIEWER 评审/发布（防自审） |
| viewer | viewer123 | VIEWER 只读 |

## 测试（node:test + PostgreSQL）

```bash
cd server && npm test   # 178 个测试，需可连接的 PostgreSQL（PG_HOST/PG_PORT/PG_USER/PG_PASSWORD）
```

- 测试按套件通过 `DATA_DIR` 追加库名后缀（如 `bemodel_platform_data_test_xxx`），自动建库建表、互不污染，可重复运行。
- 并行套件会占用较多连接，PG 建议 `max_connections ≥ 200`（本地验证使用 400）。
  **建议加 `--test-concurrency=2`**，否则并行跑会撞 PG 连接上限（错误 53300）。
- 覆盖：纯函数（JSON 容错解析/余弦/切分/状态机/脱敏/密钥常量时间比较）、本体集成（16 域 44 概念种子、继承防环、传递闭包、自检）、lab 沙箱（16 表克隆、裂缝数字契约 5 笔/¥205、工具契约）、向量端点探活（生产同款「仅 /v1/embeddings」契约）、静态资源托管回归（预压缩协商 / `Vary` 合并 / 缓存策略 / `..` 路径 403 / SPA 回退，`test/staticAssets.test.js`）、健康检查与探针路由（存活 / 就绪 / 转发链诊断，`test/health.test.js`）、连接池参数与超时（`test/pgPool.test.js`）、优雅停机（`test/lifecycle.test.js`）、MCP 限流与鉴权（`test/mcpLimiter.test.js`）、以及 auth/cs/flow/gov/knowledge/link/release 各模块集成测试。
- CI 门禁：`deploy.yml` 的 `server-test` 作业在 PostgreSQL 16 服务容器里跑同一套测试（`--test-concurrency=2`），通过后才执行部署。

**前端单测与 lint（R4-2）**：`web/` 引入 Vitest（2.x，适配 vite 5）+ jsdom 与 ESLint（flat config + eslint-plugin-vue）。`cd web && npm test` 覆盖登录态存储（pinia user store 持久化/角色 getters/登出清理）、请求拦截器（X-Token 注入、code 信封解包、401 清登录态）、断点判断（<768 / 768-991 / ≥992 与 resize 响应）、全局加载态（在途计数与收尾）；`npm run lint` 0 error（排版类规则按存量风格关闭，语义类全开——首轮 lint 即抓出 openDetail 引用未定义 `loadGraph` 的存量运行时 bug）。CI 新增 `web-test` 作业作为部署门禁。

## 前端：三端适配与生产验收

前端（`web/`）是**同一套代码服务手机 / 平板 / 电脑**的，不靠 UA 判断，也不做三套模板。

### 断点约定（沿用 Element Plus 原生语义）

| 档位 | 视口 | 侧栏 | 栅格 | 宽表 |
|---|---|---|---|---|
| 手机 | < 768px | 抽屉导航（78% 宽） | 单列 `:xs="24"` | 转卡片列表 |
| 平板 | 768 ~ 991px | 64px 图标栏 | 折半 `:sm="12"`（主从布局纵向堆叠） | 保持表格 |
| 电脑 | ≥ 992px | 240px 完整侧栏 | 原样 `:md="N"` | 保持表格 |

断点状态集中在 `web/src/composables/useBreakpoint.js`（全局单例，组件共享）；
侧栏在 `web/src/layout/SideMenu.vue`；手机端卡片列表组件为 `web/src/components/DataCards.vue`。

### 生产化要点

- **动态视口高度**：布局用 `100dvh`（不支持则回落 `100vh`），避免移动端地址栏收放导致跳动。
- **安全区避让**：顶栏/输入栏/底部分页用 `env(safe-area-inset-*)` 避让刘海屏与手势条。
- **触控目标**：触屏设备（`pointer: coarse`）下按钮 ≥44px、小按钮 ≥40px、菜单项 48px（WCAG 2.5.5）。
- **动效降级**：遵循系统 `prefers-reduced-motion`，ECharts 动画同步关闭。
- **无障碍**：图标按钮带 `aria-label`，手机端可点卡片支持键盘（`role="button"` + Enter/Space）。
- **按需引入**：Element Plus 只注册真实使用的组件、ECharts 只引入关系图所需模块，首屏 JS+CSS **831.6KB → 507KB（gzip）**。
  > Element Plus 中 `ElAside/ElHeader/ElMain/ElCheckboxGroup/ElCollapseItem/ElDescriptionsItem/ElDropdownItem/ElDropdownMenu/ElFormItem/ElMenuItem/ElOption/ElRadioButton/ElRadioGroup/ElStep/ElTabPane/ElTableColumn/ElTimelineItem` 是 `withNoopInstall`（install 为空函数），必须由父组件连带注册；漏注册时 Vue 会渲染成 `<el-xxx>` 原生标签。
- **全局加载态（R4-1）**：`web/src/api/progress.js` 按请求在途计数驱动顶部进度条（渐近 95%、完成推满后淡出），在 axios 拦截器统一挂接，页面局部 loading 不受影响。
- **图表提示框 XSS 缓解（R4-4）**：ECharts 5.6.0 有中危 XSS 公告（HTML 提示框注入面）。`GraphCanvas` 的 tooltip 改 `renderMode: 'richText'`——提示框在 canvas 内绘制、不生成 DOM，数据值不再拼进 HTML（换行用 `\n`）；6.x 升级另开一轮并以 54 项回归加人工看图验收。

### 静态资源压缩与缓存（生产形态）

生产是「后端同端口托管前端静态资源」，前面**没有 nginx 做 gzip**，因此：

- `npm run build` 会接着跑 `web/scripts/precompress.mjs`，为产物生成 `.br` / `.gz` 副本；
- 服务端（`server/src/static.js` 的 `mountFrontend`，挂在全部 API 路由之后）按 `Accept-Encoding` 优先返回 `.br`，其次 `.gz`，都不可用时回落原文件；
  `.gz` 副本以标准编码名 `Content-Encoding: gzip` 返回（早期版本误标为 `gz`，仅支持 gzip 的客户端无法解码）；
- `/assets/*`（内容哈希文件名）→ `Cache-Control: public, max-age=31536000, immutable`；`index.html` → `no-cache`；
- `Vary` 只追加不覆盖：静态资源响应同时带 `Vary: Origin, Accept-Encoding`（`Origin` 来自 cors 中间件）；
- 含 `..` 段的路径（含 `%2e` 编码、反斜杠写法）统一 403，不会穿过静态层落进 SPA 回退被当成深链。

实测：主 JS 622KB → **181KB（brotli，-71%）**，主 CSS 365KB → **38KB（-90%）**；复访命中 immutable 缓存后传输量为 0。

### 响应式回归验收（CI 可用）

```bash
cd web && npx playwright install chromium   # devDependency 已含 playwright，钉 1.64.0（chromium-1248）
cd web && npm run dev            # 另开终端（dev 模式服务端同时跑在 18080，vite 代理 /api）
cd web && npm run test:responsive # 18 路由 × 3 档视口 = 54 项检查
```

检查项：页面级横向溢出、越界元素（已排除 Element Plus 自管的 transform 滚动容器，避免误报）、
未注册组件、页面空白、控制台错误。任一不通过退出码为 1。
CI 的 `web-responsive` 作业（R4-3）跑同一套检查作为部署门禁：起 dev 模式服务端（PostgreSQL 服务容器）
与 vite dev server，Playwright 全量扫完才允许部署。
截图与度量报告输出到 `web/test/responsive/report/`（不入库）。

## 生产验收（实测记录）

以下均为**真实执行**结果，非推演。容器验证使用项目自身的 `Dockerfile` 与 `docker-compose.yml` 同款环境变量。

### 1. 镜像构建与运行（DockerEngine / WSL2）

```bash
wsl -d DockerEngine -- docker build -t bemodel:latest /mnt/d/Apps/本体bemodel医疗
wsl -d DockerEngine -- docker run -d --name bemodel-prod -p 17860:7860 --env-file <env> bemodel:latest
```

| 项 | 实测值 |
|---|---|
| 镜像构建 | 成功（含 bge-small-zh-v1.5 ONNX 模型下载 23MB） |
| 镜像体积 | 1.13GB |
| 容器内 PG 自举 | 通过（initdb → 九库 → 建表 → 播种） |
| 内置向量服务 | `/health` 200，`/v1/embeddings` 返回真实 512 维向量 |
| 向量补齐 | **6 / 6 分块已向量化**（探活命中内置端点，未走降级） |
| 后端就绪耗时 | 19~20s |
| 本体规模 | 44 概念 / 38 关系 / 12 规则 |

### 2. 静态资源（容器内实测）

| 项 | 实测值 |
|---|---|
| `Content-Encoding` | `br`（协商 gzip 时为 `gzip`；2026-12-05 前的版本误标为 `gz`，见第 7 节） |
| `Vary` | `Origin, Accept-Encoding`（追加不覆盖；2026-12-05 前的版本会冲掉 `Origin`，见第 7 节） |
| `Cache-Control` | `/assets/*` → `public, max-age=31536000, immutable`；`index.html` → `no-cache` |
| 主 JS 传输量 | 622,624 → **180,965**（brotli，−71%）／212,533（gzip） |
| 预压缩产物 | 镜像内 27 个 `.br` + 27 个 `.gz` |
| SPA 深链回退 | `/ontology?concept=X` → 200 |

### 3. 生产账号供给（生产模式不播种演示账号）

生产容器**不含任何默认账号**（`admin123` 等仅本地复现环境有），账号必须由 `SECURITY_CREATE_USERS`
（UPSERT，Secret 为真相源）在每次启动时对齐：

```
[BeModel][security] 已创建/对齐账号：opsadmin（ADMIN）
[BeModel][security] 当前账号：opsadmin(ADMIN)
```

容器内 `admin/admin123` 登录被正确拒绝（`{"code":500,"msg":"用户名或密码错误"}`）——这是安全默认，不是缺陷。

### 4. UI 冒烟（容器实际服务，12 条路由）

| 项 | 实测值 |
|---|---|
| 登录 | 成功（用 `SECURITY_CREATE_USERS` 注入的账号） |
| 横向溢出 | 0（全部路由） |
| 未注册组件 | 0 |
| 控制台错误 | 0 |

### 5. CI 等价构建（node:22 官方容器，原生文件系统）

```bash
docker run --rm -v <repo>:/src:ro node:22-bookworm-slim bash -c 'cp -r /src/web /app/web && cd /app/web && npm ci && npm run build && ...'
```

| CI 断言 | 结果 |
|---|---|
| `npm ci` | OK |
| `npm run build`（含预压缩） | OK，27 个文件 1683.5KB → 422.7KB（−74.9%） |
| `grep -q "X-Token" dist/assets/*.js` | PASS |
| 演示口令泄漏检查 | PASS |
| 入口文件名 | 与本地构建一致（构建可复现） |

> 预压缩产物为 `.js.br` / `.js.gz`，不匹配 `dist/assets/*.js` glob，**不影响 CI 的 X-Token 与口令泄漏断言**。

### 6. 已知环境约束（非代码缺陷）

- **WSL 发行版无 systemd**：`wsl.exe` 会话结束即发行版停机，容器随之被杀（退出码 255，日志无异常）。
  需在会话内完成校验，或用常驻会话保持发行版存活。
- **Windows 目录挂载不支持 npm 的 unlink 语义**：在 `/mnt/d/...` 上跑 `npm ci` 会报 `EIO`；
  CI 的 ubuntu-latest 为原生 ext4，不受影响。
- **本地 `.env` 的 `EMBEDDING_BASE_URL` 指向未运行的 Ollama**：启动不再被拖死（探活降级为关键词检索）；
  镜像内用的是内置 11435 端点，向量能力正常。
- **魔搭网关拒绝 HEAD 请求**：`*.ms.show` 入口对任何路径的 HEAD 一律 403（`X-Fc-Error-Type: FCCommonError`，
  响应里没有应用层的 helmet 头，说明请求未到达应用）。浏览器加载静态资源只用 GET，功能不受影响；探活请用 GET。
- **魔搭网关先行处理 `..` 段路径**：明文与 `%2e` 编码写法在到达应用前即被网关规范化（越出根路径直接 400；
  如 `/ontology/../api/health` 实际命中的是健康检查），带反斜杠的写法（`..%5c`）原样到达应用，由 `static.js` 的守卫返回 403。
  线上探测 `..` 路径看到 200 / 400 不代表守卫失效，应用层行为以单测与容器实测为准。

### 7. 静态资源托管修复前后对比（容器实测，2026-12-05）

同一份 `web/dist`、同一台机器：修复前 = 旧镜像挂载 `git archive HEAD` 导出的 `server/src` 并传入修复前 `docker-compose.yml` 的默认环境；
修复后 = `docker compose up --build` 的工作区镜像。探针在容器内用 `node:http` 原样发送请求行（不做 URL 规范化）。

| 项 | 修复前 | 修复后 |
|---|---|---|
| 仅 gzip 协商的 `Content-Encoding` | `gz`（非标准编码名） | `gzip` |
| 静态资源 `Vary` | `Accept-Encoding`（冲掉了 cors 的 `Origin`） | `Origin, Accept-Encoding` |
| `/assets/../../dist-evil/secret.js`（明文、`%2e` 编码） | 200，发出同前缀兄弟目录里的 `.gz` 文件 | 403 |
| `/assets/..%5c..%5cdist-evil/secret.js`（反斜杠） | 200，被 SPA 回退当成深链返回 index.html | 403 |
| compose 默认向量化端点 | `localhost:11434` 不可达，启动日志「跳过启动时向量补齐」 | 内置 `127.0.0.1:11435`，「向量补齐完成：新增 6 个分块，仍缺 0」 |
| 容器内 HEAD 请求 | 200 | 200（线上的 HEAD 403 来自魔搭网关，见第 6 节） |

> 旧实现的越界检查是 `startsWith(root)` 字符串前缀比较，会放行 `dist-evil` 这类同前缀兄弟目录；生产镜像内 `/app/web/` 下只有 `dist`，未被实际利用，属纵深防御加固。

线上复验（部署 `6d83e22` 后实测）：

- 仅 gzip 协商：主 JS、懒加载分块、主 CSS 均为 `Content-Encoding: gzip`，解码后与本地构建一致；`Vary: Origin, Accept-Encoding`。
- 真实浏览器（Edge 158，经魔搭 wrapper 的 iframe）：默认编码下 51 个 `/assets` 请求全部 200（`br` 39、未压缩 12）；
  强制 `Accept-Encoding: gzip` 时为 `gzip` 39、未压缩 12，以只读账号登录后 4 条懒加载路由均正常渲染。
- `..` 段路径：明文与 `%2e` 编码写法被网关先行处理（见第 6 节），反斜杠写法到达应用返回 403；均未泄露。

> 本次部署时 CI 的 wait 步只比对前端入口 hash：纯后端改动的入口 hash 不变，旧实例会立刻满足条件，CI 在平台重建镜像期间即报成功
> （作业 45 秒即转绿，线上约 6 分钟后才切换）。此后 wait 步改为同时比对 `/api/health` 的 `build` 与本次 commit，
> 会等到本次 commit 的实例真正在线才通过——实测（`e8adf41` 那次部署）wait 步运行 5 分 51 秒，
> 其日志第 1 轮平台已在重建、旧实例入口 hash 相同但 `build` 为空，正是旧逻辑的误报点。

### 8. 请求时延与连接池空闲保留（线上实测，2026-12-05）

起因：重新部署后约 1 分钟做浏览器复验时，本体管理页的表格短暂为空（该页要等约 11 个接口返回才出表格，且没有加载态指示）。
该现象未再复现，但顺着它量出了两类慢请求（只读账号，列表接口 `GET /api/domain/list`）：

| 测量 | 耗时 |
|---|---|
| 热请求（间隔 1.5s 连续请求，n=24） | 中位数 446ms |
| 空闲 20s 后的首个请求（4 次循环） | 中位数 1634ms（1221–2154ms） |
| 空闲约 4 分钟后的首次登录 → 紧接着再登录 | 1928ms → 801ms |
| 空闲 7.5 分钟后的首次登录 → 紧接着再登录 | 3251ms → 824ms |
| 热序列中的偶发值 | 单次 5404ms（前后两次均 < 800ms） |
| `/api/health`（不走数据库） | 315–342ms |

原因：连接池此前沿用 node-postgres 默认的 10s 空闲超时，而数据库在境外（Neon），重建一次连接要数个跨境往返；
用户在页面间的停留常超过 10s，每次停顿后的首个请求都要重新建连（20s 空闲对照即这一项）。
更长的空闲会叠加托管库的唤醒（推断：空闲时长已超过常见的 5 分钟自动休眠窗口），跨境链路本身还有偶发的多秒抖动。

改动：`server/src/pg.js` 新增纯函数 `poolOptions`——长期缓存的连接池（平台库、业务库）保留空闲连接 60s
（`PG_IDLE_TIMEOUT_MS` 可调）；测试进程与一次性连接池（启动建库、未注册的库）沿用驱动默认，用完即断。
60s 远小于托管库的自动休眠窗口，不会让数据库因空闲连接而保持唤醒。

容器实测（发一次请求后空闲 16 秒，超过驱动的 10s 默认值）：改动前应用到数据库的连接 1 → 0，改动后保持 1。

### 9. 每日备份与恢复演练（R2，2026-12-06）

**备份机制**：私有仓库 [bemodel-backup](https://github.com/yigenfeng0707-netizen/bemodel-backup) 的 `Daily Backup` 工作流每天北京时间 02:30 运行——在 `postgres:18-alpine` 容器里用 pg_dump 18（与服务端 PG 18 同版本）导出 Neon 生产分支全部非模板库（平台库 + 九个业务库 + neondb），gpg AES-256 加密打包上传到该私有仓库的 Release，包内 `manifest.txt` 记录每张表的行数。保留最近 14 个每日 + 8 个每周（周日）备份，过期自动删除。备份工作流跑在备份仓库自身、用其 `GITHUB_TOKEN` 上传，不依赖任何跨仓库令牌；加密口令在仓库 Secrets `BACKUP_PASSPHRASE`，另存于本地账号清单。

**恢复演练（2026-12-06 实测）**：取当日备份 `daily-20261206`，解密解包后恢复到本地 PG 18 容器（postgres:18-alpine），逐库 `pg_restore`：

- 恢复库数量：13（平台库 + 10 业务库 + neondb + postgres）
- 行数比对：manifest 中 92 张表逐一 `SELECT count(*)` 核对，**不一致 0 张**（`bm_user` 比对时 4→6 是演练应用以开发模式启动补种了 modeler/reviewer 两个演示账号，`ON CONFLICT DO NOTHING` 不覆盖原 4 个账号；3 张 charge 表首次查询失败为容器刚启动 PostgreSQL 未就绪，复查全部一致）
- 应用验证：以恢复库启动服务端（新 `APP_SECRET_KEY`），`/api/health` 正常，admin 以轮换后口令登录成功（code=0, role=ADMIN）

结论：备份可解密、可恢复、数据完整，应用能直接在恢复库上运行。

**独立复验（2026-12-06 第二次演练）**：另起容器从同一份 `daily-20261206` 重做全流程（下载 → 解密 → 逐库恢复 → 比对 → 启动应用），92/92 行数全部一致（本次先比对后启动应用，应用判定「演示业务库已存在且数据达标，跳过播种」）；除登录外另验了 `/api/domain/list`、`/api/concept/list`、`/api/datasource/list` 均正常返回恢复数据。两次演练结论一致。

### 10. 可观测与限流（R3，2026-12-06）

**转发链实测（`/api/diag/xff`，两次请求 + 伪造头对照）**：`X-Forwarded-For` 为「客户端, 172.18.x, 100.116.x」三段，socket 对端恒为 `21.0.0.1`，`X-Real-IP` 与 XFF 首位一致；携带伪造 `X-Forwarded-For: 6.6.6.6` 与 `X-Real-IP: 9.9.9.9` 请求后两个头均被网关整体覆盖——客户端无法注入。据此 `trust proxy` 按网段信任（loopback/linklocal/uniquelocal + 100.64.0.0/10 + 21.0.0.1），单测验证该配置下 `req.ip` 解析为真实客户端。

**结构化日志**：全部 console 输出（7 个文件 30 处）替换为 JSON 行日志器（零依赖约 80 行）；请求日志含 `req.id/method/path/status/duration_ms/ip`，敏感字段名（password/token/secret/api-key/authorization/credential）递归脱敏为 `[redacted]`；每请求 16 位请求 ID 经 `X-Request-Id` 响应头回带，错误日志按 ID 串联。

**测试**：新增 `test/observability.test.js` 10 项（JSON 行形状、脱敏、请求 ID 回带、错误信封、业务异常不记 error 日志、trust proxy 网段解析、全局限流 429）；MCP 限流用例同步收紧到 60。本地全量 188/188 通过（CI 门禁在 ubuntu + PostgreSQL 16 服务容器复跑同一套件）。

**线上复验（2026-12-06）**：`scripts/verify/live-verify.mjs` 17/17 通过（`build` 与提交一致）；`/api/health` 与登录响应均回带 `X-Request-Id`（16 位十六进制）；登录限流头 `Ratelimit-Limit: 15` 正常。Monitor 工作流手动触发实测：门控（部署进行中跳过）、`checks ok: home / gzip / health code:0 build=<HEAD>`、就绪检查按 6 小时门控跳过，全链路符合设计；告警链路以演练 Issue 验证（incident 标签 + 指派 + 关闭 + 删除）。浏览器层（独立 CDP 实例）：default 与 gzip 两种协商模式登录后访问懒加载路由，表格出数据、截图存档。

**Monitor 首轮实测抓出并修复的两个假绿/哑警报缺陷**：① 门控步把输出只 echo 到日志而未写入 `$GITHUB_OUTPUT`，下游条件全部读空、检查被静默跳过而工作流仍然变绿；② 仓库不存在 `incident` 标签时 `gh issue create --label` 整体失败，真实事故时告警发不出去（现告警步先幂等自建标签，仓库也已建好该标签）。

### 11. 前端质量与体验（R4，2026-12-06）

- **全局加载态**：请求在途计数驱动顶部进度条（渐近 95% → 完成推满 → 淡出），axios 拦截器统一挂接；线上实测登录请求期间进度条正常出现。
- **注册策略（D3）**：试用期关闭自助注册——`REGISTRATION_ENABLED` 改为显式 `=true` 才开放；`/api/health` 下发 `registration` 字段，登录页据此显隐注册入口。线上实测：`registration:false`、注册接口返回「注册功能未开放」、登录页无注册入口且显示关闭说明。
- **echarts 提示框 XSS 缓解**：`renderMode: 'richText'`（canvas 内绘制，不生成 DOM）。同构建本地实测：悬停节点不产生任何含图表提示文案的 HTML 弹层。
- **测试门禁**：web-test（ESLint 0 error + Vitest 15 项）与 web-responsive（Playwright 54 项三端回归）进入 CI 部署门禁，与本批 server-test 一起通过后部署。首轮 lint 抓出并修复 `openDetail` 引用未定义 `loadGraph` 的存量运行时 bug。
- **已知问题（待查，非 R4 引入）**：线上（经魔搭 wrapper 的 iframe）图谱画布偶发空白——同一构建本地生产模式 4/4 正常渲染、线上同一账号重复访问结果不稳定，与角色无关；zrender 根节点存在但 canvas 层未创建，疑似首帧绘制竞态，另开排查（R4 前的线上验证从未打开过图谱 tab，故此前未暴露）。

## 线上复验脚本（scripts/verify/）

每次部署后的三层复验。账号口令一律从环境变量读取（`BEMODEL_DEMO_PASSWORD`，只读演示账号），不写入任何文件：

```bash
# 1) 部署等待逻辑干跑：改 deploy.yml 的 wait 步后先跑这个，不用真实部署（需要 python3 + pyyaml）
bash scripts/verify/wait-dryrun.sh

# 2) 响应头层 + API 层：本地 web/dist 须与线上同一构建（先 cd web && npm run build）
BEMODEL_DEMO_PASSWORD=... node scripts/verify/live-verify.mjs [期望的build commit，完整或短 SHA]

# 3) 真实浏览器层：CDP 驱动本机 Edge/Chrome，经魔搭 wrapper 的 iframe 登录并访问懒加载路由
BEMODEL_DEMO_PASSWORD=... python scripts/verify/browser-verify.py [default|gzip|all]
```

- 目标实例可覆盖：`live-verify.mjs` 用 `MS_SHOW_HOST`，`browser-verify.py` 用 `MS_SHOW_URL` 与 `BEMODEL_CDP`（调试口）。
- 判定口径：静态资源以「解码后与本地构建一致」为准；`..` 路径以「被网关或应用拒绝且不泄露」为准——线上网关会先规范化明文与 `%2e` 写法（见「生产验收」第 6 节），不能只看状态码。
- 浏览器层截图落盘 `.tmp-verify/shots/`（已 gitignore）。

## LLM 配置（server/.env，已接实测可用源）

当前主备（均为推理模型，单次 25~60s，链路全程 1~3 分钟属正常）：

```ini
LLM_BASE_URL=https://discovery-api.intern-ai.org.cn/v1   # 书生 internAI
LLM_API_KEY=sk-0fec...
LLM_MODEL=intern-s2                                       # 主路（实测 25s/次，JSON 稳定）
LLM_BACKUP_BASE_URL=https://maas-api.cn-huabei-1.xf-yun.com/v2  # 讯飞星火（OpenAI 兼容 /v2）
LLM_BACKUP_API_KEY=ak-...
LLM_BACKUP_MODEL=spark-x2.6                               # 备路
LLM_TIMEOUT_SECONDS=150
```

其余可用资源与状态：阶跃星辰 step_plan 两把 key 均无额度；internAI 另两把 key 无效、fyg199 上 glm-5.3/minimax/deepseek/qwen 配额耗尽（intern-s2 与 Agents-A1 可用，Agents-A1 推理过长弃用）；SenseNova glm-5.2 可用但 RPM/TPM 限制极紧（留作手动备用）；阿里云 token-plan 全模型未购。网关能力：主备路由 + 连续 2 次失败熔断 5 分钟 + 429 退避重试 + 每次尝试落审计表（页面"版本与LLM"可查）。

**镜像内置本地向量端点（默认启用，无需任何外部 Key）**：`embed/` 是一个 OpenAI 兼容 `/v1/embeddings` 微服务（`@huggingface/transformers` + `bge-small-zh-v1.5` ONNX 量化，512 维，CLS pooling + normalize）；模型在镜像构建时下载，容器入口自动拉起并监听 `127.0.0.1:11435`，镜像默认 `EMBEDDING_BASE_URL=http://127.0.0.1:11435/v1`、`EMBEDDING_MODEL=bge-small-zh-v1.5`、`EMBEDDING_TIMEOUT_MS=20000`。要改指外部 embedding 端点，覆盖这三个环境变量即可（此时内置服务不影响主流程）。`docker-compose.yml` 里这三个变量的默认值与镜像 ENV 保持一致：compose 的 `environment` 会盖掉镜像 ENV，默认值若留外部端点，按「方式一」起的容器会探活失败、跳过向量补齐。

外部 embedding 端点同样可用（OpenAI 兼容 /embeddings，已实测接通：书生开发机 A100 上的 bge-m3 fp16，1024 维）：

```bash
# 向量路启动顺序（三件套）：
# 1) 克隆 Chrome（含书生登录态）+ CDP 调试口，会话 1 小时过期后由 relay 自动重铸
#    chrome.exe --remote-debugging-port=9223 --user-data-dir=".chrome-clone/User Data"
# 2) 本机反向代理（监听 11434，经 Jupyter 终端 PTY 隧道转发到开发机 11434）
python scripts/relay_server.py
# 3) 平台后端（EMBEDDING_TIMEOUT_MS=60000，走隧道预留）
cd server && npm start
```

隧道要点（踩坑实录）：Jupyter 终端 WS 直连 URL 少斜杠会 404；PTY 规范模式单行上限 4096（请求 b64 分块写入）；61KB+ 单行长输出会被终端 scrollback 丢头（响应落盘后 base64+fold 成短行回传）；fold 末行可能与 RDONE 粘行（解析时剥离）；会话失效（403）自动调 `scripts/refresh_session.py` 重载控制台页重铸 JWT。知识库启动时自动补齐 NULL 分块向量（`backfillEmbeddings`，重启/重建实例后向量检索依然可用），并提供 `POST /api/knowledge/documents/revectorize` 手动重嵌端点。**向量路不可用时全链路诚实降级**为 PG 关键词路（bm_llm_log 可查 EMBED_INGEST/EMBED_QUERY 审计），功能不受损。

**无 Key 或限流时全链路诚实降级**为规则/模板（客服关键词路由、映射规则匹配、问数口径卡兜底、RCA 固定结论模板），与原版"绝不编造"的设计一致。

## 复现的功能清单（对应原版模块）

| 模块 | 端点前缀 | 说明 |
|---|---|---|
| 本体建模 | `/api/domain /concept /term /rule /action /axiom /ontology` | 16 域 44 概念、多父继承（防环 DFS）、六类结构公理（对称/传递/函数/逆函数/反对称/互逆）、互斥、传递闭包查询、概念状态机 DRAFT→REVIEW→PUBLISHED→DEPRECATED |
| 发布门禁 | `/api/release` | 10 类自检缺陷（6 BLOCKER + 4 WARN）一票否决、发布快照、传递闭包物化（发布时推理，查询零推理）、审批留痕（approved_by）、OWL/Turtle 导入、版本变更 |
| 数据源绑定 | `/api/datasource /mapping /instance` | 库注册（AES-256-GCM 密文）、物理快照扫描、映射生命周期 PROPOSED→ACTIVE→DEPRECATED + 留痕、AI 推荐绑定（Top-K 预筛 + miss 回流）、概念实例投影（值字典反解 + 姓名脱敏） |
| AI 客服 | `/api/cs` | 意图路由（LLM + 关键词兜底 + 错例反馈回路）、工单 RCA 七步诊断（本体遍历→患者账单→跨库核实→字典裂缝定位→影响面→变更留痕→报告）、一键处置退费、跨库核对六语义档、澄清任务（2 轮封顶回流缺口）、评议 |
| 智能问数 | `/api/cs/ask scene=ANALYTICS` | Ontology2SQL：LLM 生成 SQL → 表/列白名单沙箱 → LIMIT 钳制 → 真执行 → LLM 组织答案；口径卡（口径/公式/探针/阈值/巡检）；UNANSWERABLE 分 A 型歧义（建澄清任务）/ V 型词表缺口（回流 miss） |
| 知识双轨 | `/api/knowledge` | 文档摄取（md/txt/docx/pdf 内置解析）、500/50 切分、向量化（可选）、PG 中文 bigram 关键词 + 向量余弦 → RRF(k=60) 混合检索；知识条目"改一条走审批" |
| 数据治理 | `/api/gov` | 五类规则探针（PK_UNIQUE/NOT_NULL/DICT_CONSISTENT/REF_INTACT/STOCK_BALANCE）、质量分=加权规则通过率、问题转客服工单 |
| 对账 | `/api/reconcile` | 对账组（多口径实测 + 差额）、归因桶（±sign，matchesDiff=账对上）、下钻钳制、认领/裁决状态机、重跑非零差额自动打回 |
| 链路追溯 | `/api/link /impact` | 节点/边、双向 BFS 追溯、五条种子故事线、自动检测转工单、变更影响多跳分析 |
| 证据链 | `/api/trace` | QA 五段证据（提问→计划→校验→执行→作答）/ 概念全生命周期 / 映射留痕，锚点全平台内可达 |
| 医嘱闭环 | `/api/flow` | 跨九库装配时间线，闭环状态机（CLOSED/CLOSED_CANCELED/BROKEN/PENDING）、门诊同构、人员下钻 |
| 临床质控 | `/api/qc /alert /rdf` | 六类 QC 表达式引擎、SHACL 六 Shape 语义校验（复现版内置实现）、RDF Turtle ABox 导出（姓名脱敏）、危急值预警 |
| 演化闭环 | `/api/ontology/misses /proposal /drift` | 缺口池（4 类来源 upsert 计数）、AI 归类/提案（PENDING→ADOPTED/REJECTED 条件更新防竞态）、语义漂移（术语分叉 + 口径演进快照对比） |
| 实验与沙盘 | `/api/lab /simulation /value` | 三臂同题对照（A=工具循环 JSON 协议 / B=裸 SQL 沙盒 / C=固定功能）、账本审计探针、库存断供传导推演（BFS 波及链 + BLOCKED_GAP 断链诚实呈现）。A 臂工具：qc_check（过敏/剂量/儿童禁忌核查）、patient_search（按姓名找住院号）、drug_dict、fee_gap_scan（取消未退费统计）、status_gap（LIS/HIS 字典裂缝定位）、action_list、exec_refund。四态终态 DONE/BUDGET_CUT/FORMAT_FAILED/LLM_UNAVAILABLE，另有空证据防护 NO_EVIDENCE（未调任何工具就出结论不可信） |
| 巡检告警 | `/api/notice` | 30 分钟定时巡检（幂等告警）、对账组每日巡检、LLM 主备健康 |
| MCP | `POST /mcp` | JSON-RPC，2 个只读工具：ask_data_question / get_metric_card |

## 预埋演示故事（与原版一致）

- **数据裂缝**：LIS v5.2 升级（2026-08-15）撤销码 X→C，HIS 适配器 status_map 缺 C 行 → 5 笔"取消未退费"（¥205）。三处消费口径数字必然一致：QC 探针 / RCA 影响面 / fee_gap_scan。对照组：升级前 X 码 2 笔已正常退费；药品线退药退费联动正常。
- **质控矛盾**：CRP 异常未处置、男性卵巢囊肿（AX-003）、术前缺凝血四项、糖尿病无血糖检验。
- **用药安全**：陈芳头孢过敏开头孢（GATE 实验）、冯雪布洛芬 3g>2.4g 超限、儿童韩小梅开布洛芬缓释胶囊（SHACL Shape3）。
- **链路故事线**：DISPENSE 完整闭环 / 病案有变更无用例 / 危急值闭环 / 退费无立项 / LIS 变更 CAUSES→ 客诉工单。

## 目录结构

```
server/src/
├── index.js          # 装配（安全头/限流/路由挂载 + 巡检定时器 + 前端静态托管）
├── config.js db.js pg.js schema.pg.sql common.js auth.js llm.js
├── ontology.js       # 本体建模 + 自检 + 缺口/提案/漂移
├── release.js        # 发布门禁 + 闭包物化 + OWL 导入
├── metric.js datasource.js knowledge.js cs.js
├── gov.js            # 治理 + 对账组
├── link.js           # 链路 + 影响 + 证据链
├── flow.js           # 医嘱闭环 + 质控 + RDF/SHACL
├── rca.js misc.js    # RCA / 架构 / 搜索 / 巡检 / lab / 沙盘 / MCP
├── seed/             # demo.js（九库 41 患者全闭环）platform.js（本体种子）
└── docker/entrypoint.sh  # 容器入口：初始化 PG → 自举密钥 → 启动后端
server/test/          # node:test：10 个文件 110 个测试（按 DATA_DIR 后缀隔离库）
web/src/              # Vue3：18 组页面 + api + store + router
Dockerfile            # 生产镜像：不含 PostgreSQL，USER node 非 root
Dockerfile.standalone # 本机/演示镜像：含内置 PostgreSQL 自举
docker-compose.yml    # 单服务编排（端口 7860 + 数据卷）
_reference/           # 原仓库源码（研究用）
```

## 与原版的差异（诚实声明）

1. **技术栈**：Java/Spring/MySQL/Jena → Node/Express/PostgreSQL/内置校验；PG 多库实例替代 MySQL 多库，探针 SQL 已改写为 PostgreSQL 方言。
2. **SHACL**：Apache Jena SHACL → 按原版 6 个 Shape 语义等价的内置校验器（返回结构一致）。
3. **全文检索**：MySQL ngram 全文索引 → PostgreSQL 中文 bigram + `ILIKE` 子串召回（可选 trgm GIN 索引加速），与向量检索做 RRF 融合。
4. **对比实验室/沙盘**：沙盒为独立 PG 库克隆（16 张表：HIS 医嘱/费用/映射、LIS 字典、药房、收费、EMR 过敏），工具循环协议与四态诚实终态（DONE/BUDGET_CUT/FORMAT_FAILED/LLM_UNAVAILABLE）一致。已验证：GATE 三臂同题全 DONE（A=工具循环 3 步 / B=裸 SQL 9 步 / C=固定系统诚实边界），SILO 裂缝定位可复现 5 笔/¥205。
5. 定时任务（30 分钟巡检 / 每日对账）用 setInterval 表达。
6. 原版 45 个 Flyway 迁移整合为单 schema + 运行时 DataSeeder（幂等、确定性、无 Random）。

## 许可证、安全与接口文档

- [LICENSE](./LICENSE) — Apache License 2.0
- [CHANGELOG.md](./CHANGELOG.md) — 按 R1–R5 批次编排的变更记录，每个条目含提交 SHA、日期与摘要
- [SECURITY.md](./SECURITY.md) — 漏洞报告渠道、代码已有的缓解措施、以及「我们不做的事」
- [docs/mcp-api.md](./docs/mcp-api.md) — `POST /mcp` 端点的 JSON-RPC 契约（鉴权、限流、两个只读工具的入参出参）

运行环境：Node.js ≥ 22（`server/package.json` 的 `engines.node`），Express 5 + PostgreSQL 15。

## 安全提示

生产环境缺少 `JWT_SECRET` / `APP_SECRET_KEY` / `PG_USER` / `PG_PASSWORD` 时后端拒绝启动；容器入口会在数据卷内自动生成并持久化 JWT/APP 密钥（重建镜像不失效，清卷则换新）。已启用 Helmet 安全响应头、登录接口限流（15 次/分钟）与 CORS 白名单（`CORS_ORIGINS`）；`MCP_API_KEY` 为 MCP 端点必填项：未配置时端点一律拒绝，配置后请求需携带 `X-Api-Key: <key>`（或 `Authorization: Bearer <key>`）。公网部署建议再加传输层加密。
