import express from 'express';
import fs from 'node:fs';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { platform, ensureDatabases, closeAllPools } from './db.js';
import { createShutdown } from './lifecycle.js';
import { authRouter, requireAuth, authorize, seedUsers } from './auth.js';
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
// 登录接口限流：15 次/分钟
const loginLimiter = rateLimit({ windowMs: 60 * 1000, max: 15, standardHeaders: true, legacyHeaders: false, message: '登录请求过于频繁，请稍后再试' });
// 注册接口限流：5 次/小时/IP（防批量注册）
const registerLimiter = rateLimit({ windowMs: 3600 * 1000, max: 5, standardHeaders: true, legacyHeaders: false, message: '注册请求过于频繁，请稍后再试' });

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
}));

// ---------- 统一错误处理（HTTP 200 + code 信封，与原版一致） ----------
app.use((err, req, res, next) => {
  if (err) {
    const msg = err.name === 'BizException' || err.type === 'entity.parse.failed' ? (err.message || '请求错误') : `系统异常: ${err.message}`;
    if (err.name !== 'BizException') console.error('[BeModel] ERROR', req.method, req.url, err);
    res.status(200).json({ code: 500, msg, data: null });
  }
});

// ---------- 巡检定时器（每 30 分钟，等价 cron 0 0/30 * * * *） ----------
setInterval(() => {
  try { runInspect().catch(e => console.error('[BeModel] 巡检失败', e.message)); } catch (e) { console.error('[BeModel] 巡检失败', e.message); }
}, config.inspectIntervalMs);

// ---------- 审计日志保留策略（每日清理，启动即执行，对应清单 P1-8 运维项） ----------
// 注意：必须等 ensureDatabases/initSchema 之后再执行——外部托管 PG（Neon/RDS）首次部署时平台库尚不存在，
// 提前清理只会得到「database does not exist」的误导性错误日志。
const { cleanupLoginAudit } = await import('./auth.js');
async function runAuditCleanup() {
  try {
    const deleted = await cleanupLoginAudit(config.auditRetentionDays);
    if (deleted) console.log(`[BeModel] 审计日志清理完成：删除 ${deleted} 条超过 ${config.auditRetentionDays} 天的记录`);
  } catch (e) { console.error('[BeModel] 审计日志清理失败', e.message); }
}

// ---------- 启动流程（异步：建库 → 建表 → 播种 → 监听） ----------
async function bootstrap() {
  // 1. 创建平台库与各业务库
  await ensureDatabases();
  // 2. 平台元数据库建表
  await platform.initSchema();
  console.log('[BeModel] 平台元数据库表结构已就绪');

  // 2.5 审计日志保留策略：建表后才可清理，并启动每日定时任务
  await runAuditCleanup();
  setInterval(runAuditCleanup, 24 * 3600 * 1000);

  // 3. 播种（确定性 + 幂等）；演示种子与演示账号仅开发环境执行，生产走独立初始化
  if (!config.isProd) {
    console.log('[BeModel] 正在初始化演示数据（确定性、幂等）…');
    const demoSeeded = await seedDemoDbs();
    if (demoSeeded) console.log('[BeModel] 九个演示业务库已生成（41 名患者住院医嘱全闭环，预埋 LIS 撤销码裂缝）');
    else console.log('[BeModel] 演示业务库已存在且数据达标，跳过播种');
    await seedUsers();
    if (await seedPlatformData()) console.log('[BeModel] 平台本体种子已写入（16 域 / 概念 / 关系公理 / 指标 / 规则 / 映射 / 治理规则 / 链路故事线 / 知识条目）');
    else console.log('[BeModel] 平台本体种子已存在，跳过');
  } else {
    // 云上生产实例（魔搭/演示环境）默认也播业务演示库：问数/临床闭环依赖九库数据。
    // 真生产可用 DEMO_SEED=0 显式关闭（届时业务问题诚实降级为语义缺口，不误报库错误）。
    if (process.env.DEMO_SEED !== '0') {
      const demoSeeded = await seedDemoDbs();
      console.log(demoSeeded ? '[BeModel] 生产演示模式：九个业务演示库已生成' : '[BeModel] 生产演示模式：业务库数据达标，跳过播种');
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
        console.log(`[BeModel] 向量补齐完成：新增 ${updated} 个分块，仍缺 ${remaining}`);
      } catch (e) {
        console.log(`[BeModel] 向量补齐跳过：${e.message}`);
      }
    } else {
      console.log(`[BeModel] 向量端点不可达（${config.embedding.baseUrl}），跳过启动时向量补齐；知识检索降级为关键词路`);
    }
  }

  // 4. 托管前端静态资源（预压缩产物优先 + SPA history 回退，实现见 static.js）
  const webDist = config.webDist;
  if (fs.existsSync(webDist)) {
    mountFrontend(app, webDist);
    console.log(`[BeModel] 前端静态资源托管：${webDist}`);
  }

  // 5. 监听
  const server = app.listen(config.port, config.host, () => {
    // 生产环境不打印演示账号密码，避免凭据进入平台日志
    const demoHint = config.isProd ? '' : '（演示账号 admin/admin123 · modeler/model123 · reviewer/reviewer123 · viewer/viewer123）';
    console.log(`[BeModel] 后端已启动 http://${config.host}:${config.port}${demoHint}`);
    console.log(`[BeModel] LLM 网关：${llmEnabled() ? '已配置（主备路由+熔断）' : '未配置 API Key，全链路规则/模板降级'}`);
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
  console.error('[BeModel] 未捕获异常，进程退出：', err);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  console.error('[BeModel] 未处理的 Promise 拒绝，进程退出：', reason);
  process.exit(1);
});

bootstrap().catch(err => {
  console.error('[BeModel] 启动失败：', err);
  process.exit(1);
});
