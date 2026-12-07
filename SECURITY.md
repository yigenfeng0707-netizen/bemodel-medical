# Security Policy

## 报告漏洞

如果你发现 BeModel 的安全问题，请通过 GitHub 的**私有漏洞报告**渠道（仓库首页 → Security → Report a vulnerability）或邮件 `yigenfeng0707@163.com` 联系我们。

**请勿**在公开 Issue、讨论或 PR 中披露漏洞细节，以免在修复完成前被利用。

我们会在 3 个工作日内确认收到，并在确认后 15 个工作日内给出修复计划或补丁。

## 不在本策略范围内

- 魔搭创空间平台本身的配置（Secrets 管理、容器网络、FC 网关）——见 [ModelScope 安全说明](https://modelscope.cn/docs)。
- 第三方服务（Neon PostgreSQL、讯飞星火 / 书生 LLM 网关、Hugging Face 镜像）——向其各自安全团队报告。

## 已知缓解措施（代码事实）

| 方面 | 现状 | 位置 |
|---|---|---|
| 口令 | `bcrypt` cost=12；生产环境**不播种**任何默认账号 | `server/src/auth.js`、`seed/` |
| 生产账号 | 由 `SECURITY_CREATE_USERS`（Secrets 驱动）在每次启动时 UPSERT 对齐，哈希不进仓库、不落盘、不打日志 | `server/src/userAdmin.js` |
| 密钥 | 全部运行时密钥（`JWT_SECRET`、`APP_SECRET_KEY`、`PG_*`、`DIAG_TOKEN`）来自魔搭「空间 Secrets」；`server/.env` 只含 `BUILD_SHA`，不含密钥 | `server/src/config.js`、`server/docker/entrypoint.sh` |
| 会话 | JWT HS256，2 小时有效，支持按 `jti` 登出吊销 | `server/src/auth.js` |
| 登录防爆破 | 15 次/分钟；同账号连续失败 5 次锁定 15 分钟 | `server/src/auth.js`、`server/src/index.js` |
| 注册 | 默认关闭自助注册（`REGISTRATION_ENABLED=true` 才开放）；注册限流 5 次/小时/IP；密码 ≥12 位且不含邮箱/弱口令 | `server/src/auth.js` |
| 传输 | 生产建议加 TLS；数据库连接支持 `PG_SSL` + `PG_SSL_ROOT_CERT` 校验证书链 | `server/src/config.js` |
| 响应头 | Helmet + CSP；生产拒绝 CORS 通配（`CORS_ORIGINS` 含 `*` 时拒绝启动） | `server/src/index.js`、`server/src/config.js` |
| 注入 | 参数化查询（`pg` 占位符），无字符串拼接 SQL；上传白名单 + 10MB 上限；静态资源路径穿越防护（`..` 段返回 403） | 各模块、`server/src/static.js` |
| MCP 端点 | 限流 60 次/分钟/IP + API Key 校验（常量时间比较，未配置即拒绝） | `server/src/misc.js` |
| 日志 | 结构化 JSON 行，字段名自动脱敏（不把凭据写进日志）；`LOG_LEVEL` 可调 | `server/src/logger.js` |
| 依赖 | 每周 `npm audit --omit=dev --audit-level=high`（`security-audit.yml`），高危即失败告警 | `.github/workflows/security-audit.yml` |
| 容器 | 生产镜像 `USER node` 非 root 运行 | `Dockerfile` |

## 我们不做的事

- **不把密钥写进仓库。** `.env`、`账号密码清单.csv` 已在 `.gitignore` 中排除，且从未进入 git 历史。如果你看到任何明文凭据，请按上方渠道报告。
- **不自行实现加密原语。** 口令用 `bcryptjs`，数据源凭据用 Node 内置 `crypto` 的 AES-256-GCM。
- **不依赖 `trust proxy` 做安全边界。** 魔搭网关会覆盖客户端地址头，`TRUST_PROXY` 设错只会「少信」（限流退化为共用桶），不会把伪造头当真。

## 版本与 Node

- 运行时：Node.js ≥ 22（`server/package.json` 的 `engines.node`）。
- 当前版本：见 `CHANGELOG.md`（`0.x.y`，按 R1–R5 批次递增）。
