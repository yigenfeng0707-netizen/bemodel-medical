# CHANGELOG

> 按「生产级交付升级方案」的批次（R1–R5）组织。每个条目对应一次线上部署。
> 版本格式 `0.x.y`：`x` 随 R 批次递增，`y` 为同批次内的修订号。
> 构建标识经 `server/.env` 的 `BUILD_SHA` 注入，由 `/api/health` 的 `build` 字段返回。

## 0.5.x — R5 部署韧性（2026-12-07）

生产环境已接入外部托管 PostgreSQL（Neon），本批把镜像自身做薄、做安全。

| 提交 | 日期 | 说明 |
|---|---|---|
| `d03dece` | 2026-12-07 | **R5-1** 生产镜像瘦身降权：拆出 `Dockerfile`（生产，不含 PostgreSQL、`USER node` 非 root 运行）与 `Dockerfile.standalone`（本机/演示，保留内置 PG）；`docker-compose` 改用 standalone 镜像；外部 PG 就绪探测改用 `pg` 驱动（生产镜像不再内置 psql）。 |
| `053f743` | 2026-12-07 | **R5-2** 数据库证书校验：新增 `PG_SSL_ROOT_CERT`（Neon 根证书，作为平台 Secret 注入）时校验服务端证书链（`rejectUnauthorized: true`）；未配置时退回不校验并记 `warn`，fail-soft 不因缺证书拒绝启动。 |
| `e0e2667` | 2026-12-07 | 限流阈值环境变量化：`LOGIN_RATELIMIT_MAX` / `REGISTER_RATELIMIT_MAX` / `GLOBAL_RATELIMIT_MAX` / `MCP_RATELIMIT_MAX`，压测与演练时可调高，默认值不变。 |
| `ea64264` | 2026-12-07 | **R5-4 压测发现并修复**：登录 bcrypt 在主线程连续阻塞事件循环（并发 50 时最大阻塞 10 秒、登录风暴下列表接口仅 1.3 rps）。改为 worker 线程池（`bcryptPool.js`），修复后登录 c50 p95 1.4s / 0 错误，列表接口 78 rps。 |
| `0a06b68` | 2026-12-07 | 线上图谱偶发空白：根因（首帧绘制竞态）与兜底双修。 |

## 0.4.x — R4 前端质量与体验（2026-12-06）

| 提交 | 日期 | 说明 |
|---|---|---|
| `e1516c2` | 2026-12-06 | **R4-2 / R4-4 / R4-5**：Vitest + jsdom 单测（15 项）、ESLint flat config（0 error）、echarts 提示框改 `richText` 渲染消除 HTML 注入面、注册默认关闭（`REGISTRATION_ENABLED=true` 才开放）。首轮 lint 即抓出 `ontology/index.vue` 调用不存在的 `loadGraph()` 这一存量运行时 bug。 |
| `4a35a5a` | 2026-12-06 | **R3 线上复验记录**：17/17 全过、`X-Request-Id` 回带、Monitor 全链路实测并修复两处假绿缺陷。 |
| `985feb7` | 2026-12-06 | **R4 验收记录**：三门禁全过、注册关闭线上实测、richText 提示框验证；线上图谱偶发空白待查。 |

## 0.3.x — R3 可观测与监控（2026-12-06）

| 提交 | 日期 | 说明 |
|---|---|---|
| `427859c` | 2026-12-06 | JSON 行结构化日志（`t`/`lvl`/`msg`/`req`/`err`，敏感字段名自动脱敏，`LOG_LEVEL` 可调）、16 位请求 ID 经 `X-Request-Id` 回带、`trust proxy` 按网段配置（经 `/api/diag/xff` 线上实测定型）、全局限流、Monitor 15 分钟监控告警。 |
| `c04d01b` | 2026-12-06 | Monitor 门控输出写入 `GITHUB_OUTPUT`——此前只 echo 到日志，下游条件读空，检查被静默跳过而工作流假绿。 |
| `6074bc1` | 2026-12-06 | Monitor 告警步幂等自建 `incident` 标签：标签不存在会让 `gh issue create` 整体失败，真实事故时告警发不出去。 |

## 0.2.x — R2 密钥迁移、备份（2026-12-01 ~ 2026-12-06）

| 提交 | 日期 | 说明 |
|---|---|---|
| `da6bef9` | 2026-12-06 | 运行时密钥迁移到魔搭「空间 Secrets」，CI 不再向 `server/.env` 写密钥；`server/.env` 只保留 `BUILD_SHA` 构建标识。 |
| `adcac59` | 2026-12-06 | 密钥迁移、轮换、每日备份与恢复演练记录。 |
| `506b89a` | 2026-11-30 | 支持外部托管 PostgreSQL（Neon/RDS），注册/写入数据跨部署持久。 |
| `636eaa0` | 2026-11-30 | 修复容器重建导致种子弱口令复活 + 预置账号 UPSERT（`SECURITY_CREATE_USERS`）。 |
| `2a47f61` | 2026-11-30 | `deploy.yml` 补齐 `SECURITY_CREATE_USERS` 注入。 |
| `62b0b8f` | 2026-11-30 | Secrets 驱动的启动时账号轮换与删除（`SECURITY_ROTATE_HASHES` / `SECURITY_DELETE_USERS`）。 |
| `149d174` | 2026-11-30 | GitHub Secrets 经 CI 注入 `server/.env` 实现全自动账号轮换。 |
| `e98fd5b` | 2026-11-20 | 加固登录与会话安全（bcrypt cost=12、失败锁定、口令策略、2 小时 JWT + 登出吊销）。 |

## 0.1.x — R1 速效加固（2026-12-05）

| 提交 | 日期 | 说明 |
|---|---|---|
| `2ddf545` | 2026-12-05 | 就绪探针 `/api/ready`（对平台库 `SELECT 1`，2 秒预算，与存活分开）、`/api/diag/xff` 转发链诊断、连接/查询超时、优雅停机（SIGTERM 后最多等 20 秒）、MCP 限流。 |
| `7830bfa` | 2026-12-05 | 就绪探针超时定时器去掉 `unref`——Linux 上事件循环会提前排空，定时器被跳过。 |
| `cd581bd` | 2026-12-06 | R1 完成记录：测试门禁首战拦截 Linux 专属 bug（`unref` 定时器）。 |
| `edceef0` | 2026-12-05 | 服务端测试作为部署门禁（PostgreSQL 服务容器），失败不部署。 |
| `3bfc457` | 2026-12-05 | 安全审计每周运行，`high` 及以上公告即失败告警；保活健康检查断言 `code: 0`。 |
| `a16c488` | 2026-12-05 | `ws` 移入 `devDependencies`（仅测试脚本引用，不进生产镜像）；`embed` 锁文件钉住 `tar`/`sharp` 高危公告的修复版本。 |

## 更早（R0，功能对齐，2026-11-04 ~ 2026-11-30）

| 提交 | 日期 | 说明 |
|---|---|---|
| `5b92d62` | 2026-11-04 | 初始提交：Vue/Vite 前端 + Express/SQLite 后端，本体建模、指标、数据源、知识库、发布、溯源、RCA 等模块。 |
| `95a97e2` | 2026-11-19 | SQLite → PostgreSQL 存储层；`20e4d40` 全业务模块适配异步 PG；`a2d8fbc` 测试套件适配（110 用例全绿）。 |
| `9c0b10f` | 2026-11-19 | Docker 单镜像与魔搭创空间部署适配；`a02b0a9` GitHub Actions 自动部署 + 6 小时保活。 |
| `a9b78f5` | 2026-11-19 | 内置本地向量服务 `bge-small-zh-v1.5`（ONNX 量化，512 维）。 |
| `5ba6e9f` | 2026-11-19 | 重建前端产物启用 `X-Token`，修复魔搭线上登录后 403。 |
| `067ca78` | 2026-12-01 | 向量探活改用真实 embeddings 调用；静态资源预压缩与长缓存。 |
| `295102c` | 2026-12-01 | 三端自适应布局（手机/平板/电脑，同一套代码，不按 UA 判断）。 |
| `8f99044` | 2026-11-30 | 审计日志 90 天自动清理 + 月度依赖审计。 |
| `856a9df` | 2026-11-30 | 邮箱自助注册即登录（R4-5 已默认关闭）。 |
