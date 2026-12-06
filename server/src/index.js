import express from 'express';
import fs from 'node:fs';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { logger, requestLogger, errorHandler, errorFields } from './logger.js';
import { platform, ensureDatabases, closeAllPools } from './db.js';
import { createShutdown } from './lifecycle.js';
import { authRouter, requireAuth, authorize, seedUsers, registrationEnabled } from './auth.js';
import { llmRouter, llmEnabled } from './llm.js';
import { probeRouter } from './health.js';
import { ontologyRouter } from './ontology.js';
import { releaseRouter, owlRouter } from './release.js';
import { metricRouter } from './metric.js';
import { datasourceRouter } from './datasource.js';
import { knowledgeRouter, backfillEmbeddings, embeddingEndpointReachable } from './knowledge.js';
import { csRouter } from './cs.js';
import { govRouter, reconcileRouter } from './gov.js';
import { linkRouter, traceRouter } from './link.js';
import { flowRouter, clinicalRouter } from './flow.js';
import { rcaRouter } from './rca.js';
import { archRouter, searchRouter, noticeRouter, valueRouter, labRouter, simRouter, mcpHandler, mcpLimiter } from './misc.js';
import { seedDemoDbs } from './seed/demo.js';
import { seedPlatformData } from './seed/platform.js';
import { runInspect } from './misc.js';
import { mountFrontend } from './static.js';

export const app = express();
app.use(express.json({ limit: '20mb' }));

// ---------- 请求 ID 与请求日志（R3-1）----------
// 每个请求分配短随机 ID，响应头 X-Request-Id 回带（前端可上报排障），结构化日志按它串联。
// 挂在解析器之后、鉴权之前：401/403 的请求同样有 ID 与日志。
app.use(requestLogger());

// ---------- 安全中间件 ----------
// 魔搭创空间以跨域 iframe 嵌入本站：frameguard 与 CSP frame-ancestors 必须放行平台域名
app.use(helmet({
  frameguard: false,
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      'frame-ancestors': ["'self'", 'https://www.modelscope.cn', 'https://modelscope.cn', 'https://*.ms.show'],
    },
  },
}));
app.use(cors({ origin: config.corsOrigins }));
// 反向代理信任链（R3-2）：按网段信任魔搭网关（线上实测结论见 config.js parseTrustProxy），
// 使限流与审计里的 IP 是真实客户端地址，而不是网关的 21.0.0.1
app.set('trust proxy', config.trustProxy);
// 登录接口限流：15 次/分钟（LOGIN_RATELIMIT_MAX 可覆盖，压测/演练时调高，默认不变）
const loginLimiter = rateLimit({ windowMs: 60 * 1000, max: parseInt(process.env.LOGIN_RATELIMIT_MAX || '15', 10), standardHeaders: true, legacyHeaders: false, message: '登录请求过于频繁，请稍后再试' });
// 注册接口限流：5 次/小时/IP（防批量注册；REGISTER_RATELIMIT_MAX 可覆盖）
const registerLimiter = rateLimit({ windowMs: 3600 * 1000, max: parseInt(process.env.REGISTER_RATELIMIT_MAX || '5', 10), standardHeaders: true, legacyHeaders: false, message: '注册请求过于频繁，请稍后再试' });
// 全局限流：每 IP 每分钟 600 次（R3-2）——只拦滥用，不误伤同一出口的机构用户；
// 超限返回 429 + 信封，前端拦截器按 body.msg 提示（GLOBAL_RATELIMIT_MAX 可覆盖，压测时调高）
const globalLimiter = rateLimit({ windowMs: 60 * 1000, max: parseInt(process.env.GLOBAL_RATELIMIT_MAX || '600', 10), standardHeaders: true, legacyHeaders: false, message: '请求过于频繁，请稍后再试' });
app.use(globalLimiter);

// ---------- 路由 ----------
app.use(requireAuth);
app.use(authorize);
// 登录限流仅作用于登录端点
app.use('/api/auth/login', loginLimiter);
app.use('/api/auth/register', registerLimiter);
app.use('/api/auth', authRouter);
app.use('/api/llm', llmRouter);
app.use('/api/ontology', ontologyRouter);
app.use('/api', ontologyRouter); // 原版 DomainController/ConceptController 等直接挂 /api 根（/api/domain/list 等）
app.use('/api/ontology', owlRouter); // OWL 导入（owlRouter 内部路由为 /import/preview，与前端 /api/ontology/import/preview 对齐）
app.use('/api/release', releaseRouter);
app.use('/api/metric', metricRouter);
app.use('/api/datasource', datasourceRouter);
app.use('/api', datasourceRouter); // /api/mapping/* 与 /api/instance/* 挂根（与原版 MappingController 一致）
app.use('/api/knowledge', knowledgeRouter);
app.use('/api/cs', csRouter);
app.use('/api/recon', (req, res, next) => { req.url = '/recon' + req.url; csRouter(req, res, next); }); // /api/recon/diffs → csRouter /recon/diffs
app.use('/api/gov', govRouter);
app.use('/api/reconcile', reconcileRouter);
app.use('/api/link', linkRouter);
app.use('/api', linkRouter); // /api/impact/analyze 挂根
app.use('/api/trace', traceRouter);
app.use('/api/rca', rcaRouter);
app.use('/api/flow', flowRouter);
app.use('/api', clinicalRouter);          // 质控 /api/qc/* 与 RDF/SHACL /api/rdf/*
app.use('/api/architecture', archRouter);
app.use('/api/search', searchRouter);
app.use('/api/notice', noticeRouter);
app.use('/api/value', valueRouter);
app.use('/api/lab', labRouter);
app.use('/api/simulation', simRouter);
// MCP：限流在前（密钥暴力尝试的减速带），再进入 API Key 校验
app.use('/mcp', mcpLimiter, mcpHandler);

// 探针（存活 / 就绪 / 转发链诊断，实现在 health.js）。health 的 build 供部署工作流确认本次 commit 的实例已在线
app.use('/api', probeRouter({
  llmConfigured: llmEnabled,
  dbProbe: (sql) => platform.prepare(sql).get(),
  trustProxy: () => app.get('trust proxy'),
  registrationEnabled,
}));

// ---------- 统一错误处理（HTTP 200 + code 信封，与原版一致） ----------
app.use(errorHandler());

// ---------- 巡检定时器（每 30 分钟，等价 cron 0 0/30 * * * *） ----------
setInterval(() => {
  try { runInspect().catch(e => logger.error('inspect failed', errorFields(e))); } catch (e) { logger.error('inspect failed', errorFields(e)); }
}, config.inspectIntervalMs);

// ---------- 审计日志保留策略（每日清理，启动即执行，对应清单 P1-8 运维项） ----------
// 注意：必须等 ensureDatabases/initSchema 之后再执行——外部托管 PG（Neon/RDS）首次部署时平台库尚不存在，
// 提前清理只会得到「database does not exist」的误导性错误日志。
const { cleanupLoginAudit } = await import('./auth.js');
async function runAuditCleanup() {
  try {
    const deleted = await cleanupLoginAudit(config.auditRetentionDays);
    if (deleted) logger.info('login audit cleanup', { deleted, retention_days: config.auditRetentionDays });
  } catch (e) { logger.error('login audit cleanup failed', errorFields(e));
  }
}

// ---------- 启动流程（异步：建库 → 建表 → 播种 → 监听） ----------
async function bootstrap() {
  // 1. 创建平台库与各业务库
  await ensureDatabases();
  // 2. 平台元数据库建表
  await platform.initSchema();
  logger.info('platform schema ready');

  // 2.5 审计日志保留策略：建表后才可清理，并启动每日定时任务
  await runAuditCleanup();
  setInterval(runAuditCleanup, 24 * 3600 * 1000);

  // 3. 播种（确定性 + 幂等）；演示种子与演示账号仅开发环境执行，生产走独立初始化
  if (!config.isProd) {
    logger.info('seeding demo data');
    const demoSeeded = await seedDemoDbs();
    if (demoSeeded) logger.info('demo business dbs generated');
    else logger.info('demo business dbs already sufficient, skipped');
    await seedUsers();
    if (await seedPlatformData()) logger.info('platform seed written');
    else logger.info('platform seed already exists, skipped');
  } else {
    // 云上生产实例（魔搭/演示环境）默认也播业务演示库：问数/临床闭环依赖九库数据。
    // 真生产可用 DEMO_SEED=0 显式关闭（届时业务问题诚实降级为语义缺口，不误报库错误）。
    if (process.env.DEMO_SEED !== '0') {
      const demoSeeded = await seedDemoDbs();
      logger.info(demoSeeded ? 'prod demo mode: business demo dbs generated' : 'prod demo mode: business dbs sufficient, skipped');
    }
    // 演示账号（admin123 等）不在生产种子：魔搭每次部署重建容器、容器内 PG 数据重置，
    // 种默认口令会导致弱口令每次复活。生产账号统一由 SECURITY_CREATE_USERS(UPSERT) 驱动，
    // 需要复现演示账号时显式 SEED_DEMO_USERS=true。
    if (process.env.SEED_DEMO_USERS === 'true' || process.env.SEED_DEMO_USERS === '1') await seedUsers();
    await seedPlatformData();
  }

  // 3.25 账号运维覆盖（Secrets 驱动的密码轮换/账号删除，见 docs/账号安全加固清单.md P0-1/P0-2）
  const { applySecurityOverrides } = await import('./userAdmin.js');
  await applySecurityOverrides();

  // 3.5 向量补齐：embedding 端点可用时把种子文档的分块补上向量（失败保持 NULL，检索降级为关键词路）
  if (config.embedding.baseUrl) {
    if (await embeddingEndpointReachable()) {
      try {
        const { updated, remaining } = await backfillEmbeddings();
        logger.info('embedding backfill done', { updated, remaining });
      } catch (e) {
        logger.warn('embedding backfill skipped', errorFields(e));
      }
    } else {
      logger.warn('embedding endpoint unreachable, knowledge search degrades to keyword', { baseUrl: config.embedding.baseUrl });
    }
  }

  // 4. 托管前端静态资源（预压缩产物优先 + SPA history 回退，实现见 static.js）
  const webDist = config.webDist;
  if (fs.existsSync(webDist)) {
    mountFrontend(app, webDist);
    logger.info('frontend static hosting mounted', { webDist });
  }

  // 5. 监听
  const server = app.listen(config.port, config.host, () => {
    // 生产环境不打印演示账号密码，避免凭据进入平台日志
    const demoHint = config.isProd ? '' : '（演示账号 admin/admin123 · modeler/model123 · reviewer/reviewer123 · viewer/viewer123）';
    logger.info('server started', { host: config.host, port: config.port, hint: demoHint || undefined });
    logger.info('llm gateway', { state: llmEnabled() ? 'configured' : 'degraded' });
  });

  // 6. 优雅停机：平台重建替换容器时，进行中的请求有机会完成后再退出
  const shutdown = createShutdown({ server, close: closeAllPools });
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

// ---------- 进程级兜底 ----------
// 未捕获的异常与未处理的 Promise 拒绝：记录后以非零码退出，由平台重启。
// 进程状态已不可信，不带着未知状态继续服务；显式处理是为了留下明确的日志行而不是默认的堆栈打印
process.on('uncaughtException', (err) => {
  logger.error('uncaught exception, exiting', errorFields(err));
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  logger.error('unhandled rejection, exiting', errorFields(reason instanceof Error ? reason : new Error(String(reason))));
  process.exit(1);
});

bootstrap().catch(err => {
  logger.error('bootstrap failed', errorFields(err));
  process.exit(1);
});
